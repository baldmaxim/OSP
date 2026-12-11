-- Э5b: чтение живых ВОР и срочность опроса. Только закрытая схема Яндекса, без выдач шлюзу.
-- Действующая связь определяется по ВСЕМ актуальным рядам, а не только сохранённому state.
-- Пользовательские функции возвращают строго один тендер/связь в охвате реального auth.uid();
-- read_link — внутренний серверный путь, единственный возвращает один gzip-снимок, не цены в ответ браузеру.
-- Повтор безопасен; откат удаляет только функции и представления (кэш/история остаются).

DO $$
BEGIN
  IF to_regclass('osp_private.estimat_live_sources') IS NULL
     OR to_regclass('osp_private.estimat_vor_bases') IS NULL
     OR to_regprocedure('osp_private.estimat_user_flags()') IS NULL
     OR to_regprocedure('osp_private.estimat_require(text)') IS NULL
     OR to_regprocedure('public.osp_object_scope()') IS NULL THEN
    RAISE EXCEPTION 'Чтение живых ВОР требует каркаса 20270319' USING ERRCODE = '42883';
  END IF;
END
$$;

-- Снимок после обнаруженной порчи хранится как история, но условный GET запрещён до
-- следующего принятого 200. Код очередного сбоя не должен снимать этот флаг.
ALTER TABLE osp_private.estimat_live_sources ADD COLUMN IF NOT EXISTS force_full boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN osp_private.estimat_live_sources.force_full IS 'Нужен безусловный GET content; сбрасывает только принятый 200';
UPDATE osp_private.estimat_live_sources SET force_full = true
  WHERE NOT force_full AND error_code IN ('cache_corrupt','too_large','source_too_large');

-- Представления с правами вызывающего. Без служебной отметки RLS скрывает строки даже от владельца.
-- Опрос, запись результата и пользовательские чтения пользуются одним определением актуальности связи.
CREATE OR REPLACE VIEW osp_private.estimat_live_current_links WITH (security_invoker = true) AS
SELECT l.id AS link_id, l.tender_id, l.slot_id, l.object_id, l.source_vor_id, l.project_id, l.estimate_id,
       t.status AS tender_status
FROM osp_private.estimat_vor_links l
JOIN public.tenders t ON t.id = l.tender_id AND t.object_id = l.object_id
JOIN osp_private.tender_vor_slots s ON s.id = l.slot_id AND s.tender_id = t.id
JOIN osp_private.estimat_bindings b ON b.object_id = t.object_id AND b.project_id = l.project_id AND b.live_enabled
JOIN osp_private.estimat_live_sources x ON x.source_vor_id = l.source_vor_id
  AND x.project_id = l.project_id AND x.estimate_id = l.estimate_id
WHERE l.state = 'active' AND t.tender_type = 'main' AND t.deleted_at IS NULL AND s.archived_at IS NULL
  AND t.status IN ('Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов','Приостановка тендера');

-- Только метаданные: без gzip, цен, raw priceToken и закрытых S3 ключей.
-- Кэш общей ВОР виден как текущий ТОЛЬКО через действующую связь конкретного тендера;
-- frozen/ended несут исходные данные связи и неизменяемую историю выпусков.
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

-- STABLE: все запросы проверки прав, охвата и чтения вызывающей STABLE-функции видят
-- один снимок. Не переключаем tx.mark('internal') в пользовательском JS между проверкой и чтением.
CREATE OR REPLACE FUNCTION osp_private.estimat_live_tender_context(p_tender uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    PERFORM osp_private.estimat_require('view');
  EXCEPTION WHEN SQLSTATE 'EM403' THEN
    RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'actor_forbidden';
  END;
  SELECT jsonb_build_object('tenderId', t.id, 'objectId', t.object_id, 'status', t.status, 'deletedAt', t.deleted_at,
    'canEdit', coalesce((osp_private.estimat_user_flags()->>'canEdit')::boolean AND b.live_enabled
       AND t.deleted_at IS NULL AND t.status IN ('Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов'), false),
    'binding', CASE WHEN b.object_id IS NOT NULL THEN jsonb_build_object('projectId', b.project_id, 'liveEnabled', b.live_enabled) ELSE NULL END)
    INTO v_result
    FROM public.tenders t LEFT JOIN osp_private.estimat_bindings b ON b.object_id = t.object_id
    CROSS JOIN (SELECT public.osp_object_scope() AS ids) sc
    WHERE t.id = p_tender AND t.tender_type = 'main'
      AND (sc.ids IS NULL OR t.object_id = ANY(sc.ids));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found'; END IF;
  RETURN v_result;
END
$$;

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

-- Ограничиваем bytea ДО передачи драйверу. Длина отдельно отличает слишком большой снимок
-- от отсутствующего; верхняя граница — 64 МиБ JSON + ограниченный запас для gzip.
DROP FUNCTION IF EXISTS osp_private.estimat_live_read_link(uuid,text);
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

-- Обнаружение порчи при авторизованном чтении: тот же пользователь, конкретная
-- действующая связь, наблюдавшийся отпечаток и ok_at (последняя подтверждённая версия).
-- Сбой опроса может продвинуть checked_at, не заменив плохой снимок. После ожидания источника
-- перепроверяем охват/связь и CAS: нельзя испортить более новый 200 или чужой снимок.
-- Это не проверка EstiMat: checked_at/ok_at, payload, токены, ETag и fail_count не меняем.
DROP FUNCTION IF EXISTS osp_private.estimat_live_flag_corrupt(uuid,text,timestamptz,timestamptz,text);
CREATE OR REPLACE FUNCTION osp_private.estimat_live_flag_corrupt(
  p_link uuid, p_payload_sha256 text, p_ok_at timestamptz, p_now timestamptz, p_error_code text
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_source uuid;
  v_project uuid;
  v_estimate uuid;
BEGIN
  IF p_now IS NULL OR p_error_code IS NULL OR p_error_code NOT IN ('cache_corrupt','too_large') THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  SELECT x.source_vor_id, x.project_id, x.estimate_id INTO v_source, v_project, v_estimate
    FROM osp_private.estimat_live_sources x
    JOIN osp_private.estimat_live_current_links c ON c.source_vor_id = x.source_vor_id
      AND c.project_id = x.project_id AND c.estimate_id = x.estimate_id
    CROSS JOIN (SELECT public.osp_object_scope() AS ids) sc
    WHERE c.link_id = p_link AND (osp_private.estimat_user_flags()->>'canView')::boolean
      AND (sc.ids IS NULL OR c.object_id = ANY(sc.ids))
      AND NOT x.force_full AND x.payload IS NOT NULL AND x.payload_sha256 IS NOT DISTINCT FROM p_payload_sha256
      AND x.ok_at IS NOT DISTINCT FROM p_ok_at
    FOR UPDATE OF x;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Не маскируем последний отказ EstiMat (404, отбор неизвестен, 503 и др.) ошибкой локального кэша.
  -- Срочность ограничена частотой опроса: не раньше минуты после попытки и Retry-After.
  UPDATE osp_private.estimat_live_sources x SET force_full = true,
    status = CASE WHEN x.status = 'ok' THEN 'error' ELSE x.status END,
    error_code = CASE WHEN x.status = 'ok' THEN p_error_code ELSE x.error_code END,
    next_due_at = greatest(p_now, coalesce(x.checked_at + interval '60 seconds', p_now),
      coalesce(x.retry_after_until, p_now))
    WHERE x.source_vor_id = v_source AND x.project_id = v_project AND x.estimate_id = v_estimate
      AND NOT x.force_full AND x.payload IS NOT NULL AND x.payload_sha256 IS NOT DISTINCT FROM p_payload_sha256
      AND x.ok_at IS NOT DISTINCT FROM p_ok_at
      AND EXISTS (SELECT 1 FROM osp_private.estimat_live_current_links c
        CROSS JOIN (SELECT public.osp_object_scope() AS ids) sc
        WHERE c.link_id = p_link AND c.source_vor_id = x.source_vor_id
          AND c.project_id = x.project_id AND c.estimate_id = x.estimate_id
          AND (osp_private.estimat_user_flags()->>'canView')::boolean
          AND (sc.ids IS NULL OR c.object_id = ANY(sc.ids)));
  RETURN FOUND;
END
$$;

-- Срочность допускается по праву просмотра, проверенному под who. Повторно проверяем право/охват
-- в том же запросе, что выбор и запись. Не ждём занятый источник: несколько источников могут
-- удаляться другим каскадом в другом порядке; SKIP LOCKED и повтор при следующем открытии/такте.
CREATE OR REPLACE FUNCTION osp_private.estimat_live_refresh_tender(p_tender uuid, p_now timestamptz) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE v_count integer;
BEGIN
  IF p_now IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid'; END IF;
  PERFORM osp_private.estimat_live_tender_context(p_tender);
  WITH actor AS MATERIALIZED (
    SELECT public.osp_object_scope() AS ids,
      (osp_private.estimat_user_flags()->>'canView')::boolean AS allowed
  ), due AS MATERIALIZED (
    SELECT x.source_vor_id FROM osp_private.estimat_live_sources x
    WHERE (x.checked_at IS NULL OR x.checked_at < p_now - interval '60 seconds')
      AND x.next_due_at > p_now AND (x.retry_after_until IS NULL OR x.retry_after_until <= p_now)
      AND EXISTS (SELECT 1 FROM osp_private.estimat_live_current_links c CROSS JOIN actor a
        WHERE c.tender_id = p_tender AND c.source_vor_id = x.source_vor_id
          AND c.project_id = x.project_id AND c.estimate_id = x.estimate_id
          AND a.allowed AND (a.ids IS NULL OR c.object_id = ANY(a.ids)))
    ORDER BY x.source_vor_id FOR UPDATE OF x SKIP LOCKED
  )
  UPDATE osp_private.estimat_live_sources x SET next_due_at = p_now FROM due
    WHERE x.source_vor_id = due.source_vor_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;
