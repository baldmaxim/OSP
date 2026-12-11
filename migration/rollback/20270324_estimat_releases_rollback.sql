-- Остановить формирование и уборку выпусков до отката. Таблицы запросов и
-- след незавершённых S3 передач сохраняем: без него невозможно безопасно
-- повторить очистку. Состав, готовые выпуски, КП и файлы не меняются.
-- Для повторной установки удалить запись 20270324_estimat_releases в osp_meta.schema_migrations.
BEGIN;
SET LOCAL lock_timeout='10s';
DROP FUNCTION IF EXISTS osp_private.estimat_release_replay(uuid,text,timestamptz);
DROP FUNCTION IF EXISTS osp_private.estimat_release_download(uuid);
-- Проверку постоянного отказа публикации сохраняем вместе с колонками.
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
    'priceChanged', coalesce(x.price_token <> a.price_token, false),
    'releases', coalesce(rel.items, '[]'::jsonb)
  ) AS meta
FROM osp_private.estimat_vor_links l
LEFT JOIN osp_private.estimat_live_current_links c ON c.link_id = l.id
LEFT JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
  AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
LEFT JOIN osp_private.estimat_vor_bases a ON a.link_id = l.id AND a.id = coalesce(l.ack_basis_id, l.start_basis_id)
LEFT JOIN osp_private.estimat_vor_releases last_release ON last_release.link_id = l.id
  AND last_release.id = l.last_release_id AND last_release.status = 'ready'
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('releaseId', r.id, 'seq', r.seq,
    'contentToken', r.content_token, 'generatorVersion', r.generator_version, 'fileSize', r.file_size,
    'createdAt', r.created_at, 'publishedAt', r.published_at, 'publishedBy', r.published_by,
    's3DocumentId', r.s3_document_id) ORDER BY r.seq DESC) AS items
  FROM osp_private.estimat_vor_releases r WHERE r.link_id = l.id AND r.status = 'ready'
) rel ON true;
COMMIT;
