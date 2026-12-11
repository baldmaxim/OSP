-- Остановить новые publish/load и уборку до отката. Историю выпусков, обычные
-- документы, W и КП не изменяем. Сохраняем guard смешанной законной линии,
-- общий INSERT замок, охват прежних W/КП, закрытие live W участникам,
-- связь файлов снабжения, оба реестра обычных идентификаторов и перенос
-- расценки по RPC; сохраняем захват опубликованных фактов.
-- Удаляем только точки входа новых действий и возвращаем прежнюю проекцию.
BEGIN;
SET LOCAL lock_timeout='10s';
DROP FUNCTION IF EXISTS osp_private.estimat_load_release(uuid,text,text,uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_publication_lock(uuid,text,text);
CREATE OR REPLACE VIEW osp_private.estimat_live_link_meta WITH (security_invoker = true) AS
SELECT l.id AS link_id, l.slot_id, l.tender_id, l.object_id, l.linked_at,
  jsonb_build_object(
    'linkId', l.id, 'slotId', l.slot_id, 'tenderId', l.tender_id, 'objectId', l.object_id,
    'projectId', l.project_id, 'estimateId', l.estimate_id, 'sourceVorId', l.source_vor_id,
    'sourceVorNo', l.source_vor_no, 'sourceName', l.source_name,
    'state', CASE WHEN l.state = 'active' AND c.link_id IS NULL THEN 'frozen' ELSE l.state END,
    'current', c.link_id IS NOT NULL, 'linkedAt', l.linked_at, 'endedAt', l.ended_at, 'endReason', l.end_reason,
    'linkedByName', l.linked_by_name,
    'source', CASE WHEN x.source_vor_id IS NOT NULL THEN jsonb_build_object(
      'status', x.status, 'errorCode', x.error_code, 'forceFull', x.force_full, 'checkedAt', x.checked_at, 'okAt', x.ok_at,
      'nextDueAt', x.next_due_at, 'contentToken', x.content_token, 'hashSchemaVersion', x.hash_schema_version,
      'currentRevisionId', x.current_revision_id, 'name', x.name, 'archived', x.archived,
      'deletionMarked', x.deletion_marked, 'hasPayload', x.payload IS NOT NULL,
      'intervalMultiplier', (SELECT CASE WHEN bool_and(k.tender_status = 'Приостановка тендера') THEN 3 ELSE 1 END
        FROM osp_private.estimat_live_current_links k WHERE k.source_vor_id = x.source_vor_id
          AND k.project_id = x.project_id AND k.estimate_id = x.estimate_id)
      ) ELSE NULL END,
    'acknowledgedToken', a.content_token, 'releasedToken', last_release.content_token,
    'lastReleaseId', last_release.id,
    'acknowledgedAt', CASE WHEN a.kind<>'start' AND l.ack_basis_id=a.id THEN a.created_at ELSE NULL END,
    'acknowledgedByName', CASE WHEN a.kind<>'start' AND l.ack_basis_id=a.id THEN au.full_name ELSE NULL END,
    'priceChanged', coalesce(x.price_token <> a.price_token, false),
    'releases', coalesce(rel.items, '[]'::jsonb)
  ) AS meta
FROM osp_private.estimat_vor_links l
LEFT JOIN osp_private.estimat_live_current_links c ON c.link_id = l.id
LEFT JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
  AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
LEFT JOIN osp_private.estimat_vor_bases a ON a.link_id = l.id AND a.id = coalesce(l.ack_basis_id, l.start_basis_id)
LEFT JOIN public.user_roles au ON au.user_id=a.reviewed_by
LEFT JOIN osp_private.estimat_vor_releases last_release ON last_release.link_id = l.id
  AND last_release.id = l.last_release_id AND last_release.status = 'ready'
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('releaseId', r.id, 'seq', r.seq,
    'contentToken', r.content_token, 'generatorVersion', r.generator_version, 'fileSize', r.file_size,
    'createdAt', r.created_at, 'publishedAt', r.published_at, 'publishedBy', r.published_by,
    's3DocumentId', r.s3_document_id, 'empty', CASE WHEN r.publication_checked THEN r.publication_error IS NOT DISTINCT FROM 'empty' ELSE jsonb_array_length(rb.rows)=0 END,
    'publicationChecked', r.publication_checked, 'publicationError', r.publication_error,
    'createdByName', ru.full_name) ORDER BY r.seq DESC) AS items
  FROM osp_private.estimat_vor_releases r JOIN osp_private.estimat_vor_bases rb ON rb.id=r.basis_id AND rb.link_id=r.link_id
  LEFT JOIN public.user_roles ru ON ru.user_id=r.created_by
  WHERE r.link_id = l.id AND r.status = 'ready'
) rel ON true;

CREATE OR REPLACE FUNCTION osp_private.estimat_live_read_tender(p_tender uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_context jsonb := osp_private.estimat_live_tender_context(p_tender);
  v_scope uuid[] := public.osp_object_scope();
BEGIN
  RETURN v_context || jsonb_build_object('slots', coalesce((
    SELECT jsonb_agg(jsonb_build_object('slotId', s.id, 'name', s.name, 'targetVersion', s.row_version::text,
      'versionGroupId', s.version_group_id, 'estimateName', s.estimate_name, 'archivedAt', s.archived_at,
      'links', coalesce(h.items, '[]'::jsonb)) ORDER BY s.created_at, s.id)
    FROM osp_private.tender_vor_slots s LEFT JOIN LATERAL (
      SELECT jsonb_agg(m.meta ORDER BY m.linked_at DESC, m.link_id) AS items
      FROM osp_private.estimat_live_link_meta m WHERE m.slot_id = s.id
        AND (v_scope IS NULL OR m.object_id = ANY(v_scope))
    ) h ON true
    WHERE s.tender_id = p_tender AND (h.items IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_links l WHERE l.slot_id = s.id))
  ), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_live_read_link(p_link uuid, p_baseline text, p_max_payload integer)
  RETURNS TABLE(meta jsonb, payload bytea, payload_sha256 text, payload_price_token text, payload_length integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_link osp_private.estimat_vor_links%ROWTYPE;
  v_context jsonb;
  v_scope uuid[];
BEGIN
  IF p_baseline IS NULL OR p_baseline NOT IN ('ack','release')
     OR p_max_payload IS NULL OR p_max_payload NOT BETWEEN 1 AND 67174400 THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  BEGIN
    PERFORM osp_private.estimat_require('view');
  EXCEPTION WHEN SQLSTATE 'EM403' THEN
    RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'actor_forbidden';
  END;
  SELECT * INTO v_link FROM osp_private.estimat_vor_links WHERE id = p_link;
  v_scope := public.osp_object_scope();
  IF NOT FOUND OR (v_scope IS NOT NULL AND NOT coalesce(v_link.object_id = ANY(v_scope), false)) THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found';
  END IF;
  v_context := osp_private.estimat_live_tender_context(v_link.tender_id);
  RETURN QUERY SELECT jsonb_build_object('tender', v_context,
    'slot', jsonb_build_object('slotId', s.id, 'name', s.name, 'targetVersion', s.row_version::text,
      'versionGroupId', s.version_group_id, 'estimateName', s.estimate_name, 'archivedAt', s.archived_at),
    'link', m.meta, 'baseline', p_baseline,
    'basis', CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('basisId', a.id, 'kind', a.kind,
      'contentToken', a.content_token, 'priceToken', a.price_token, 'hashSchemaVersion', a.hash_schema_version,
      'sourceName', a.source_name, 'sourceArchived', a.source_archived,
      'sourceDeletionMarked', a.source_deletion_marked, 'filters', a.filters, 'rows', a.rows,
      'reviewedBy', a.reviewed_by, 'createdAt', a.created_at) ELSE NULL END),
    CASE WHEN octet_length(x.payload) <= p_max_payload THEN x.payload ELSE NULL END,
    x.payload_sha256, x.price_token, octet_length(x.payload)
    FROM osp_private.estimat_vor_links l
    JOIN osp_private.tender_vor_slots s ON s.id = l.slot_id AND s.tender_id = l.tender_id
    JOIN osp_private.estimat_live_link_meta m ON m.link_id = l.id
    LEFT JOIN osp_private.estimat_live_current_links c ON c.link_id = l.id
    LEFT JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
      AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
    LEFT JOIN osp_private.estimat_vor_releases r ON r.id = l.last_release_id AND r.link_id = l.id AND r.status = 'ready'
    LEFT JOIN osp_private.estimat_vor_bases a ON a.link_id = l.id
      AND a.id = CASE p_baseline WHEN 'ack' THEN coalesce(l.ack_basis_id, l.start_basis_id)
        ELSE coalesce(r.basis_id, l.start_basis_id) END
    WHERE l.id = p_link;
END
$$;
DROP FUNCTION IF EXISTS osp_private.estimat_current_publication_meta(uuid,uuid[]);
COMMIT;
