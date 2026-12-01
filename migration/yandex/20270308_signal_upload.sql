-- Загрузка файла заявки в SIGNAL с привязкой к договору (только база Яндекса; в supabase/migrations ничего нет).
-- План — .local/signal-upload-plan-2026-12-01.md, решения К-2, К-8–К-11, К-15–К-20 (.local/signal-upload-review/adjudication.md).
--
--  • 1. Журнал загрузок osp_private.signal_uploads — одна строка на ключ повтора: автор, заявка, файл, договор, родитель, цепочка
--    папок (создана / взята существующая), имя, отпечаток запроса, прежняя ссылка, ревизия очереди, id созданного в SIGNAL, статус,
--    шаг и код ошибки, started_at, claimed_until. Это единственный след созданного в SIGNAL: откат без выгрузки его не удаляет.
--    Внешних ключей нет — след переживает удаление договора и заявки. Правила по строкам — только пропуск служебных функций.
--  • 2. signal_upload_allowed(договор, заявка) → 'editor' | 'executor' | NULL (К-2, Р-4, Р-5, Р-7). editor — правка «Договоров» и
--    договор в охвате; executor — не подрядчик, просмотр «Заявок на проверку», вошедший в assignee_ids заявки, заявка в
--    doc_check_scope(). Договор — тот, что создан из этой заявки (contracts.doc_check_request_id); оба не удалены.
--  • 3. signal_upload_folders(заявка, родитель, после, предел) — контекст окна загрузки (договор, роль, ссылка, текущий путь) и папки
--    объекта договора из опубликованного снимка: только папки (имя, путь от границы объекта, есть ли подпапки) — ни файлов, ни их
--    числа (Р-5). Без родителя — верхний уровень объекта.
--  • 4. signal_upload_begin — права, файл этой заявки, захват договора (живой захват — upload_in_progress, в том числе тем же ключом),
--    ключ повтора (чужой автор или другой запрос — idempotency_mismatch; завершённая — сохранённый итог), сверка ссылки договора с
--    ожидаемой (stale, К-15). p_peek — только прочитать строку своего ключа, ничего не захватывая.
--  • 5. signal_upload_finish(ключ, исход, данные): released — только журнал (снять захват, шаг и код ошибки; блокировок договора,
--    снимка и состояния нет, К-19); done — signal_meta FOR SHARE, затем contracts → signal_contracts → signal_candidates →
--    signal_queue, узлы цепочки и файла в опубликованный снимок (first_gen = seen_gen = поколение), CAS ссылки по прежней ссылке
--    из begin (сменилась — uploaded_not_linked: узлы вставлены, ссылка не тронута), «История» с прежней и новой ссылкой, правило
--    очереди, удаление открытых кандидатов, состояние verified:confirmed или conflict:<причина> (Р-9) с confirmed_by.
-- Не меняются: signal_confirm_document, signal_sync_*, signal_publish, signal_meta.schema_version, список шлюза (allow.json,
-- db-sections.json) и списки подрядчика — функции вызывает только osp-api (учётка подключения), «всем» они не выданы.
-- Повтор безопасен. Проверка — 20270308_signal_upload.check.sql, для прода — migration/backup/checks/20270308_signal_upload.sql;
-- откат — migration/rollback/20270308_signal_upload_rollback.sql (журнал сохраняется, пока не выгружен).

DO $dep$
BEGIN
  IF to_regprocedure('osp_private.signal_confirm_document(uuid, uuid, text, boolean, text, text, text, text, bigint, text, bigint)') IS NULL
     OR to_regprocedure('osp_private.signal_document_target(uuid, uuid, bigint)') IS NULL THEN
    RAISE EXCEPTION 'Нет выбора документа SIGNAL: сначала 20270301_signal_document_targets';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'contracts' AND column_name = 'doc_check_request_id') THEN
    RAISE EXCEPTION 'Нет contracts.doc_check_request_id: сначала 20270225_dp_conclusion_registry_contract';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'doc_check_requests' AND column_name = 'assignee_ids')
     OR to_regprocedure('public.doc_check_scope()') IS NULL THEN
    RAISE EXCEPTION 'Нет исполнителей заявки или охвата заявок (assignee_ids, doc_check_scope)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 's3_documents' AND column_name = 'content_etag') THEN
    RAISE EXCEPTION 'Нет отпечатка файла s3_documents.content_etag: сначала 20270216_doc_check_chat_history';
  END IF;
END
$dep$;

-- ── 1. Журнал ────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.signal_uploads (
  key text PRIMARY KEY CHECK (char_length(key) BETWEEN 1 AND 100),
  author_id uuid NOT NULL,
  request_id uuid NOT NULL,
  document_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  parent_node_id uuid NOT NULL,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  chain jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(chain) = 'array' AND jsonb_array_length(chain) <= 5),
  fingerprint text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 200),
  prev_link text NOT NULL DEFAULT '' CHECK (char_length(prev_link) <= 2000),
  queue_revision bigint,
  item_id uuid,
  folder_id uuid,
  version_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'linked', 'uploaded_not_linked')),
  step text CHECK (step IN ('check', 'folders', 'upload', 'link')),
  error text CHECK (error ~ '^[A-Za-z0-9_]{1,40}$'),
  result jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  started_at timestamptz NOT NULL DEFAULT now(),
  claimed_until timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signal_uploads_contract_idx ON osp_private.signal_uploads (contract_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS signal_uploads_item_idx ON osp_private.signal_uploads (item_id) WHERE item_id IS NOT NULL;
COMMENT ON TABLE osp_private.signal_uploads IS
  'Загрузки файлов заявок в SIGNAL: одна строка на ключ повтора; единственный след созданного в SIGNAL — не удалять без выгрузки';

ALTER TABLE osp_private.signal_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.signal_uploads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.signal_uploads;
CREATE POLICY osp_internal ON osp_private.signal_uploads FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.signal_uploads FROM PUBLIC;

-- ── 2. Права ─────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION osp_private.signal_upload_allowed(p_contract uuid, p_request uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_contract IS NULL OR p_request IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contracts c JOIN public.doc_check_requests r ON r.id = c.doc_check_request_id
                  WHERE c.id = p_contract AND r.id = p_request AND c.deleted_at IS NULL AND r.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  -- Правка «Договоров» в охвате объекта; администратор — везде (охват NULL).
  IF coalesce(public.osp_can('contracts', 'edit'), false) AND osp_private.signal_contract_ok(p_contract) THEN
    RETURN 'editor';
  END IF;
  -- Исполнитель своей заявки (Р-7: в том числе назначивший себя сам), охват — по заявкам. Подрядчика osp_can не пропускает.
  IF coalesce(public.osp_can('doc_check_requests', 'view'), false)
     AND EXISTS (SELECT 1 FROM public.doc_check_requests r
                  WHERE r.id = p_request AND v_uid = ANY (r.assignee_ids)
                    AND ((SELECT public.doc_check_scope()) IS NULL OR r.object_id = ANY ((SELECT public.doc_check_scope())::uuid[]))) THEN
    RETURN 'executor';
  END IF;
  RETURN NULL;
END
$$;

-- ── 3. Контекст окна и папки объекта ─────────────────────────────────────────────────────────────────
-- → {role, contract:{id, displayId, recordType}, signalLink, current:{path}|null, generation, items:[{nodeId, name, path, hasChildren}], next}.
-- Заявки без договора, чужие и вне охвата — SG404 без деталей. Родитель — папка объекта договора, видимая в последнем обходе.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_folders(p_request uuid, p_parent uuid, p_after text, p_limit int) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_c public.contracts%ROWTYPE;
  v_role text;
  v_gen bigint;
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 100));
  v_after_path text;
  v_after_id uuid;
  v_pos int;
  v_link text;
  v_current jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_request IS NULL OR char_length(coalesce(p_after, '')) > 8100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT * INTO v_c FROM public.contracts c WHERE c.doc_check_request_id = p_request AND c.deleted_at IS NULL ORDER BY c.created_at LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  v_role := osp_private.signal_upload_allowed(v_c.id, p_request);
  IF v_role IS NULL OR v_c.object_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1;
  IF p_parent IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM osp_private.signal_nodes n
       JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
       WHERE n.node_id = p_parent AND n.kind = 'folder' AND NOT n.deleted AND n.object_id = v_c.object_id AND n.seen_gen = v_gen) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF v_pos < 1 OR substr(p_after, v_pos, 1) <> chr(31)
       OR substr(p_after, v_pos + 1) !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_path := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;

  -- Текущая ссылка: путь узла связи, если он в снимке объекта договора (иначе — только «ссылка есть»).
  v_link := osp_private.signal_norm_link(v_c.signal_link);
  IF v_link <> '' THEN
    SELECT jsonb_build_object('path', n.object_path) INTO v_current
      FROM osp_private.signal_contracts sc JOIN osp_private.signal_nodes n ON n.node_id = sc.node_id
     WHERE sc.contract_id = v_c.id AND n.object_id = v_c.object_id;
    v_current := coalesce(v_current, jsonb_build_object('path', NULL));
  END IF;

  RETURN (
    WITH eligible AS (
      SELECT n.node_id, n.source_id, n.name, coalesce(n.object_path, n.name) AS path
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.object_id = v_c.object_id AND n.seen_gen = v_gen AND NOT n.deleted AND n.kind = 'folder'
        AND CASE WHEN p_parent IS NOT NULL THEN n.parent_id = p_parent
                 ELSE NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes p
                                   WHERE p.node_id = n.parent_id AND p.object_id = v_c.object_id AND p.seen_gen = v_gen) END
    ), page AS (
      SELECT e.* FROM eligible e
      WHERE v_after_path IS NULL OR (e.path, e.node_id) > (v_after_path, v_after_id)
      ORDER BY e.path, e.node_id LIMIT v_limit + 1
    ), shown AS (
      SELECT p.* FROM page p ORDER BY p.path, p.node_id LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'role', v_role,
      'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id, 'recordType', v_c.record_type),
      'signalLink', nullif(v_link, ''),
      'current', v_current,
      'generation', v_gen,
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'nodeId', n.node_id, 'name', n.name, 'path', n.path,
        'hasChildren', EXISTS (
          SELECT 1 FROM osp_private.signal_nodes i
          WHERE i.parent_id = n.node_id AND i.source_id = n.source_id AND i.object_id = v_c.object_id AND i.seen_gen = v_gen
            AND NOT i.deleted AND i.kind = 'folder')
      ) ORDER BY n.path, n.node_id), '[]'::jsonb) FROM shown n),
      'next', CASE WHEN (SELECT count(*) FROM page) > v_limit THEN (
        SELECT n.path || chr(31) || n.node_id::text FROM shown n ORDER BY n.path DESC, n.node_id DESC LIMIT 1) END)
  );
END
$$;

-- ── 4. Начало попытки ────────────────────────────────────────────────────────────────────────────────
-- → {status:'started'|'resumed', startedAt, itemId, versionId, step, error, chain} | {status:'done', result};
--   p_peek → {status:'none'|'open'|'done'|'mismatch', startedAt, itemId, versionId, step, error, chain, result}.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_begin(p_key text, p_request uuid, p_document uuid, p_parent uuid, p_file_name text,
    p_chain jsonb, p_fingerprint text, p_expected_link text, p_peek boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_c public.contracts%ROWTYPE;
  u osp_private.signal_uploads%ROWTYPE;
  v_found boolean;
  v_rev bigint;
  v_name text := btrim(coalesce(p_file_name, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_key IS NULL OR char_length(p_key) NOT BETWEEN 1 AND 100 OR p_request IS NULL OR p_document IS NULL OR p_parent IS NULL
     OR char_length(v_name) NOT BETWEEN 1 AND 255 OR char_length(coalesce(p_fingerprint, '')) NOT BETWEEN 1 AND 200
     OR char_length(coalesce(p_expected_link, '')) > 2000
     OR jsonb_typeof(coalesce(p_chain, '[]'::jsonb)) <> 'array' OR jsonb_array_length(coalesce(p_chain, '[]'::jsonb)) > 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT * INTO v_c FROM public.contracts c WHERE c.doc_check_request_id = p_request AND c.deleted_at IS NULL ORDER BY c.created_at LIMIT 1;
  IF NOT FOUND OR osp_private.signal_upload_allowed(v_c.id, p_request) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;

  IF coalesce(p_peek, false) THEN
    SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'none');
    END IF;
    IF u.author_id <> v_uid OR u.fingerprint <> p_fingerprint OR u.contract_id <> v_c.id THEN
      RETURN jsonb_build_object('status', 'mismatch');
    END IF;
    RETURN jsonb_build_object('status', CASE WHEN u.status = 'open' THEN 'open' ELSE 'done' END, 'startedAt', u.started_at,
      'itemId', u.item_id, 'versionId', u.version_id, 'step', u.step, 'error', u.error, 'chain', u.chain, 'result', u.result);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.s3_documents d WHERE d.id = p_document AND d.owner_type = 'doc_check_request' AND d.owner_id = p_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  -- Захваты одного договора — по очереди: строка договора блокируется до конца транзакции.
  SELECT * INTO v_c FROM public.contracts c WHERE c.id = v_c.id AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key FOR UPDATE;
  v_found := FOUND;
  IF v_found THEN
    IF u.author_id <> v_uid OR u.fingerprint <> p_fingerprint OR u.contract_id <> v_c.id THEN
      RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'idempotency_mismatch';
    END IF;
    IF u.status <> 'open' THEN
      RETURN jsonb_build_object('status', 'done', 'result', u.result);
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.signal_uploads x WHERE x.contract_id = v_c.id AND x.status = 'open' AND x.claimed_until > now()) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'upload_in_progress';
  END IF;
  -- Ссылка договора сменилась после контекста окна — stale до любой записи в SIGNAL (К-15). Исключение — возобновление попытки, чей файл
  -- уже создан в SIGNAL (item_id в журнале): её довершает finish, CAS которого даёт uploaded_not_linked, а не новый файл с «(2)».
  IF NOT (v_found AND u.item_id IS NOT NULL)
     AND osp_private.signal_norm_link(v_c.signal_link) <> osp_private.signal_norm_link(p_expected_link) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'stale';
  END IF;
  SELECT q.dirty_revision INTO v_rev FROM osp_private.signal_queue q WHERE q.contract_id = v_c.id;

  IF v_found THEN
    UPDATE osp_private.signal_uploads x
       SET claimed_until = now() + interval '10 minutes', queue_revision = v_rev, step = NULL, error = NULL, updated_at = now()
     WHERE x.key = p_key;
    -- Что журнал знает о прежней попытке (до сброса её шага и кода): по ним osp-api ищет свой файл, а не чужой с тем же именем.
    RETURN jsonb_build_object('status', 'resumed', 'startedAt', u.started_at, 'itemId', u.item_id, 'versionId', u.version_id,
      'step', u.step, 'error', u.error, 'chain', u.chain);
  END IF;
  INSERT INTO osp_private.signal_uploads (key, author_id, request_id, document_id, contract_id, parent_node_id, file_name, chain, fingerprint,
                                          prev_link, queue_revision, claimed_until)
  VALUES (p_key, v_uid, p_request, p_document, v_c.id, p_parent, v_name, coalesce(p_chain, '[]'::jsonb), p_fingerprint,
          osp_private.signal_norm_link(v_c.signal_link), v_rev, now() + interval '10 minutes')
  RETURNING * INTO u;
  RETURN jsonb_build_object('status', 'started', 'startedAt', u.started_at, 'itemId', NULL, 'chain', u.chain);
END
$$;

-- ── 5. Итог попытки ──────────────────────────────────────────────────────────────────────────────────
-- p_outcome = 'released': {step, error, chain?, itemId?, versionId?} — только журнал своего ключа.
-- p_outcome = 'done': {itemId, folderId, versionId?, url, chain, fingerprint, verdict:{state, reason}?, nodes:[{nodeId, parentId, kind,
--   name, numberKeys, nameNorm, features}]} — узлы сверху вниз, последний — файл. → итог: {status:'linked'|'uploaded_not_linked', …}.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_finish(p_key text, p_outcome text, p_payload jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  u osp_private.signal_uploads%ROWTYPE;
  v_c public.contracts%ROWTYPE;
  sc osp_private.signal_contracts%ROWTYPE;
  p osp_private.signal_nodes%ROWTYPE;
  a osp_private.signal_nodes%ROWTYPE;
  r jsonb;
  v_gen bigint;
  v_item uuid;
  v_folder uuid;
  v_version uuid;
  v_url text;
  v_old text;
  v_chain jsonb;
  v_nodes jsonb;
  v_node uuid;
  v_kind text;
  v_name text;
  v_keys text[];
  v_features jsonb;
  v_conflict text;
  q_rev bigint;
  q_recheck boolean;
  v_q_ok boolean;
  v_rev bigint;
  v_ver bigint;
  v_role text;
  v_actor text;
  v_desc text;
  v_res jsonb;
  v_n int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_key IS NULL OR char_length(p_key) NOT BETWEEN 1 AND 100 OR jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;

  -- Конец попытки без итога: только журнал своего ключа (без блокировок договора, снимка и состояния).
  IF p_outcome = 'released' THEN
    v_chain := p_payload -> 'chain';
    IF v_chain IS NOT NULL AND (jsonb_typeof(v_chain) <> 'array' OR jsonb_array_length(v_chain) > 5) THEN v_chain := NULL; END IF;
    UPDATE osp_private.signal_uploads x
       SET claimed_until = least(x.claimed_until, now()),
           step = CASE WHEN p_payload ->> 'step' IN ('check', 'folders', 'upload', 'link') THEN p_payload ->> 'step' ELSE x.step END,
           error = CASE WHEN p_payload ->> 'error' ~ '^[A-Za-z0-9_]{1,40}$' THEN p_payload ->> 'error' ELSE 'internal' END,
           chain = coalesce(v_chain, x.chain),
           item_id = coalesce(CASE WHEN p_payload ->> 'itemId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (p_payload ->> 'itemId')::uuid END, x.item_id),
           version_id = coalesce(CASE WHEN p_payload ->> 'versionId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (p_payload ->> 'versionId')::uuid END, x.version_id),
           updated_at = now()
     WHERE x.key = p_key AND x.author_id = v_uid AND x.status = 'open';
    RETURN jsonb_build_object('released', FOUND);
  END IF;
  IF p_outcome IS DISTINCT FROM 'done' THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;

  SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key AND x.author_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF u.status <> 'open' THEN
    RETURN u.result;
  END IF;
  IF osp_private.signal_upload_allowed(u.contract_id, u.request_id) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  BEGIN
    v_item := (p_payload ->> 'itemId')::uuid;
    v_folder := (p_payload ->> 'folderId')::uuid;
    v_version := nullif(p_payload ->> 'versionId', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END;
  v_url := osp_private.signal_norm_link(p_payload ->> 'url');
  v_chain := coalesce(p_payload -> 'chain', '[]'::jsonb);
  v_nodes := coalesce(p_payload -> 'nodes', '[]'::jsonb);
  IF v_item IS NULL OR v_folder IS NULL OR v_url = '' OR char_length(v_url) > 2000 OR char_length(coalesce(p_payload ->> 'fingerprint', '')) > 200
     OR jsonb_typeof(v_chain) <> 'array' OR jsonb_array_length(v_chain) > 5
     OR jsonb_typeof(v_nodes) <> 'array' OR jsonb_array_length(v_nodes) > 6 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  IF p_payload #>> '{verdict,state}' = 'conflict' THEN
    v_conflict := p_payload #>> '{verdict,reason}';
    IF v_conflict IS NULL OR v_conflict !~ '^[a-z_]{1,40}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
  END IF;

  -- Порядок блокировок: снимок (публикация ждёт), договор, состояние, кандидаты, очередь; затем строка журнала.
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1 FOR SHARE;
  SELECT * INTO v_c FROM public.contracts x WHERE x.id = u.contract_id AND x.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  INSERT INTO osp_private.signal_contracts (contract_id, state) VALUES (v_c.id, 'none') ON CONFLICT (contract_id) DO NOTHING;
  SELECT * INTO sc FROM osp_private.signal_contracts x WHERE x.contract_id = v_c.id FOR UPDATE;
  PERFORM 1 FROM osp_private.signal_candidates k WHERE k.contract_id = v_c.id FOR UPDATE;
  SELECT q.dirty_revision, q.recheck_only INTO q_rev, q_recheck FROM osp_private.signal_queue q WHERE q.contract_id = v_c.id FOR UPDATE;
  SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key FOR UPDATE;
  IF u.status <> 'open' THEN
    RETURN u.result;
  END IF;

  -- Снимок: узлы цепочки и файл — внутри поддерева родителя загрузки, того же корня и объекта договора. Поля пути, предков, глубины,
  -- объекта и пути от границы считает база от родителя; имя, номера и признаки — osp-api (prepareNode, как обход).
  SELECT * INTO p FROM osp_private.signal_nodes n WHERE n.node_id = u.parent_node_id;
  IF NOT FOUND OR p.kind <> 'folder' OR p.object_id IS DISTINCT FROM v_c.object_id THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'node_unavailable';
  END IF;
  FOR r IN SELECT e FROM jsonb_array_elements(v_nodes) e LOOP
    v_n := v_n + 1;
    BEGIN
      v_node := (r ->> 'nodeId')::uuid;
      SELECT * INTO a FROM osp_private.signal_nodes n WHERE n.node_id = (r ->> 'parentId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END;
    v_kind := r ->> 'kind';
    v_name := r ->> 'name';
    v_keys := osp_private.signal_jsonb_texts(r -> 'numberKeys');
    v_features := CASE WHEN jsonb_typeof(r -> 'features') = 'object' THEN r -> 'features' ELSE '{}'::jsonb END;
    IF v_node IS NULL OR a.node_id IS NULL OR a.kind <> 'folder' OR a.source_id <> p.source_id OR a.object_id IS DISTINCT FROM v_c.object_id
       OR NOT (a.node_id = p.node_id OR p.node_id = ANY (a.path_ids))
       OR v_kind NOT IN ('folder', 'item') OR (v_kind = 'item') <> (v_n = jsonb_array_length(v_nodes))
       OR (v_kind = 'item' AND (v_node <> v_item OR a.node_id <> v_folder))
       OR char_length(coalesce(v_name, '')) NOT BETWEEN 1 AND 255 THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, object_id, object_path,
                                          modified_at, item_type, version_number, deleted, number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
    VALUES (v_node, a.project_id, a.source_id, v_kind, a.node_id, v_name, left(a.path || ' / ' || v_name, 8000), a.path_ids || a.node_id, a.depth + 1,
            a.object_id, left(coalesce(a.object_path, a.name) || ' / ' || v_name, 8000), now(),
            CASE WHEN v_kind = 'item' THEN 'File' END, CASE WHEN v_kind = 'item' THEN 1 END, false,
            v_keys, left(coalesce(r ->> 'nameNorm', ''), 1000), v_features, v_gen, v_gen, 0)
    ON CONFLICT (node_id) DO NOTHING;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes n WHERE n.node_id = v_item AND n.kind = 'item' AND n.object_id = v_c.object_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;

  -- CAS ссылки по прежней ссылке из begin (К-9): сменилась — файл загружен, но не привязан.
  v_old := osp_private.signal_norm_link(v_c.signal_link);
  IF v_old <> u.prev_link THEN
    v_res := jsonb_build_object('status', 'uploaded_not_linked', 'itemId', v_item, 'folderId', v_folder, 'url', v_url,
      'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id), 'state', sc.state, 'reason', sc.reason, 'conflict', NULL);
    UPDATE osp_private.signal_uploads x
       SET status = 'uploaded_not_linked', item_id = v_item, folder_id = v_folder, version_id = coalesce(v_version, x.version_id), chain = v_chain,
           result = v_res, step = 'link', error = NULL, finished_at = now(), claimed_until = now(), updated_at = now()
     WHERE x.key = p_key;
    RETURN v_res;
  END IF;

  -- Очередь снимается, если её строка не новее begin или это плановая пересверка; решение — до смены ссылки (её постановка учтена).
  v_q_ok := coalesce(q_recheck, false) OR q_rev IS NOT DISTINCT FROM u.queue_revision;
  IF v_old <> v_url THEN
    UPDATE public.contracts SET signal_link = v_url WHERE id = v_c.id;
  END IF;
  IF v_q_ok THEN
    DELETE FROM osp_private.signal_queue q WHERE q.contract_id = v_c.id RETURNING q.dirty_revision INTO v_rev;
  END IF;
  UPDATE osp_private.signal_contracts x
     SET state = CASE WHEN v_conflict IS NULL THEN 'verified' ELSE 'conflict' END, reason = coalesce(v_conflict, 'confirmed'),
         node_id = v_item, confirmed_by = v_uid, confirmed_at = now(), state_version = x.state_version + 1,
         fingerprint = nullif(p_payload ->> 'fingerprint', ''), checked_gen = v_gen,
         processed_revision = coalesce(v_rev, x.processed_revision), updated_at = now()
   WHERE x.contract_id = v_c.id
   RETURNING x.state_version INTO v_ver;
  DELETE FROM osp_private.signal_candidates k WHERE k.contract_id = v_c.id AND k.status = 'open';

  SELECT ac.o_name, ac.o_role INTO v_actor, v_role FROM osp_private.signal_actor() ac;
  v_desc := CASE WHEN v_old <> '' AND v_old <> v_url THEN 'Signal: файл загружен из заявки, ссылка заменена'
                 ELSE 'Signal: файл загружен из заявки и привязан' END
            || CASE WHEN v_conflict IS NOT NULL THEN ' (загружено при противоречии)' ELSE '' END;
  INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_c.id, 'signal_link', 'signal_link', CASE WHEN v_old = '' THEN NULL ELSE jsonb_build_object('url', v_old) END,
          jsonb_build_object('url', v_url), v_desc, v_role, v_actor);

  v_res := jsonb_build_object('status', 'linked', 'itemId', v_item, 'folderId', v_folder, 'url', v_url,
    'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id),
    'state', CASE WHEN v_conflict IS NULL THEN 'verified' ELSE 'conflict' END, 'reason', coalesce(v_conflict, 'confirmed'),
    'stateVersion', v_ver, 'signalLink', v_url, 'conflict', v_conflict);
  UPDATE osp_private.signal_uploads x
     SET status = 'linked', item_id = v_item, folder_id = v_folder, version_id = coalesce(v_version, x.version_id), chain = v_chain,
         result = v_res, step = 'link', error = NULL, finished_at = now(), claimed_until = now(), updated_at = now()
   WHERE x.key = p_key;
  RETURN v_res;
END
$$;

REVOKE ALL ON FUNCTION osp_private.signal_upload_allowed(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.signal_upload_folders(uuid, uuid, text, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.signal_upload_begin(text, uuid, uuid, uuid, text, jsonb, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.signal_upload_finish(text, text, jsonb) FROM PUBLIC;
