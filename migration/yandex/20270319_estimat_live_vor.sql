-- Живые ВОР EstiMat, Э4а. Только база Яндекса: хранение связей, базисов, выпусков и кэша ответов content.
-- Не копируем смету и не заводим локальные ВОР (В6). Таблицы и функции закрыты от шлюза, scope ключа не меняется.
-- Повтор безопасен; проверка рядом, откат только до появления данных — migration/rollback/20270319_estimat_live_vor_rollback.sql.
-- Версии вкладки «ВОР» (Э1) независимы: release_id там без FK; присоединение выпуска к вкладке будет в Э8.

DO $$
BEGIN
  IF to_regprocedure('public.osp_can(text, text)') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL
     OR to_regprocedure('public.osp_object_scope()') IS NULL
     OR to_regprocedure('osp_private.bypass()') IS NULL
     OR to_regprocedure('osp_private.role_in(text[])') IS NULL
     OR to_regclass('osp_private.api_keys') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.s3_documents')
                    AND attname = 'version_group_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Живые ВОР требуют прав разделов, охвата объектов, ключей API и версий файлов' USING ERRCODE = '42883';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS osp_private.estimat_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL UNIQUE REFERENCES public.objects(id) ON DELETE CASCADE,
  project_id uuid NOT NULL UNIQUE,
  project_code text CHECK (char_length(project_code) <= 40),
  project_name text CHECK (char_length(project_name) <= 1000),
  bound_by uuid NOT NULL,
  bound_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  live_enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS osp_private.tender_vor_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 500),
  version_group_id uuid UNIQUE CHECK (version_group_id = id),
  estimate_name text CHECK (char_length(btrim(estimate_name)) BETWEEN 1 AND 500),
  row_version integer NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_via text NOT NULL CHECK (created_via IN ('tender', 'estimat')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (id, tender_id)
);
CREATE INDEX IF NOT EXISTS tender_vor_slots_tender_idx ON osp_private.tender_vor_slots (tender_id);

CREATE TABLE IF NOT EXISTS osp_private.estimat_vor_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id uuid NOT NULL,
  tender_id uuid NOT NULL,
  -- Снимок принадлежности. При переназначении/удалении объекта история не переходит другому объекту.
  object_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_id uuid NOT NULL,
  source_vor_id uuid NOT NULL,
  source_vor_no integer NOT NULL CHECK (source_vor_no > 0),
  source_name text NOT NULL CHECK (char_length(btrim(source_name)) BETWEEN 1 AND 1000),
  mode text NOT NULL DEFAULT 'dynamic' CHECK (mode = 'dynamic'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'frozen', 'ended')),
  end_reason text CHECK (end_reason IN ('replaced', 'unlinked')),
  start_basis_id uuid,
  ack_basis_id uuid,
  last_release_id uuid,
  linked_by uuid NOT NULL,
  linked_by_name text,
  linked_via text NOT NULL CHECK (linked_via IN ('estimat', 'tender')),
  api_key_id uuid REFERENCES osp_private.api_keys(id),
  correlation_id uuid,
  linked_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ended_by uuid,
  CONSTRAINT estimat_vor_links_slot_fk FOREIGN KEY (slot_id, tender_id)
    REFERENCES osp_private.tender_vor_slots(id, tender_id) ON DELETE CASCADE,
  CONSTRAINT estimat_vor_links_end_check CHECK (
    (state = 'ended' AND end_reason IS NOT NULL AND ended_at IS NOT NULL AND ended_by IS NOT NULL AND ended_at >= linked_at)
    OR (state <> 'ended' AND end_reason IS NULL AND ended_at IS NULL AND ended_by IS NULL)),
  CONSTRAINT estimat_vor_links_via_check CHECK (linked_via <> 'estimat' OR (api_key_id IS NOT NULL AND correlation_id IS NOT NULL)),
  UNIQUE (id, slot_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS estimat_vor_links_slot_open_key
  ON osp_private.estimat_vor_links (slot_id) WHERE state <> 'ended';
CREATE UNIQUE INDEX IF NOT EXISTS estimat_vor_links_source_open_key
  ON osp_private.estimat_vor_links (tender_id, source_vor_id) WHERE state <> 'ended';
CREATE INDEX IF NOT EXISTS estimat_vor_links_slot_idx ON osp_private.estimat_vor_links (slot_id, tender_id);
CREATE INDEX IF NOT EXISTS estimat_vor_links_tender_idx ON osp_private.estimat_vor_links (tender_id);
CREATE INDEX IF NOT EXISTS estimat_vor_links_object_idx ON osp_private.estimat_vor_links (object_id) WHERE state <> 'ended';
CREATE INDEX IF NOT EXISTS estimat_vor_links_source_poll_idx ON osp_private.estimat_vor_links (source_vor_id) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS estimat_vor_links_source_history_idx ON osp_private.estimat_vor_links (source_vor_id);

CREATE TABLE IF NOT EXISTS osp_private.estimat_live_sources (
  source_vor_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  estimate_id uuid NOT NULL,
  etag text CHECK (char_length(etag) <= 1000),
  content_token text CHECK (content_token ~ '^sha256:[0-9a-f]{64}$'),
  price_token text CHECK (price_token ~ '^sha256:[0-9a-f]{64}$'),
  hash_schema_version integer CHECK (hash_schema_version > 0),
  current_revision_id uuid,
  name text,
  archived boolean,
  deletion_marked boolean,
  status text NOT NULL CHECK (status IN ('ok', 'not_found', 'selection_unknown', 'forbidden', 'error')),
  error_code text CHECK (error_code ~ '^[a-z0-9_]{1,100}$'),
  checked_at timestamptz,
  ok_at timestamptz,
  next_due_at timestamptz NOT NULL DEFAULT now(),
  fail_count integer NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  retry_after_until timestamptz,
  payload bytea,
  payload_sha256 text CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  -- Сбой не стирает последний успешный снимок. Первый сбой может быть без снимка.
  CONSTRAINT estimat_live_sources_payload_check CHECK (
     (payload IS NULL AND payload_sha256 IS NULL AND content_token IS NULL AND price_token IS NULL
      AND hash_schema_version IS NULL AND ok_at IS NULL AND etag IS NULL AND current_revision_id IS NULL
      AND archived IS NULL AND deletion_marked IS NULL AND name IS NULL)
     OR (payload IS NOT NULL AND octet_length(payload) > 0 AND payload_sha256 IS NOT NULL AND content_token IS NOT NULL
         AND price_token IS NOT NULL AND hash_schema_version IS NOT NULL AND ok_at IS NOT NULL
         AND archived IS NOT NULL AND deletion_marked IS NOT NULL AND name IS NOT NULL)),
  CONSTRAINT estimat_live_sources_ok_check CHECK (status <> 'ok' OR (payload IS NOT NULL AND fail_count = 0 AND error_code IS NULL)),
  CHECK (ok_at IS NULL OR (checked_at IS NOT NULL AND checked_at >= ok_at)),
  UNIQUE (source_vor_id, project_id, estimate_id)
);
CREATE INDEX IF NOT EXISTS estimat_live_sources_due_idx ON osp_private.estimat_live_sources (next_due_at);

CREATE TABLE IF NOT EXISTS osp_private.estimat_vor_bases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL REFERENCES osp_private.estimat_vor_links(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('start', 'ack', 'release')),
  content_token text NOT NULL CHECK (content_token ~ '^sha256:[0-9a-f]{64}$'),
  price_token text NOT NULL CHECK (price_token ~ '^sha256:[0-9a-f]{64}$'),
  hash_schema_version integer NOT NULL CHECK (hash_schema_version > 0),
  -- Шапка не входит в contentToken (ред. 4): сравниваем её значения отдельно от актуальности состава.
  source_name text NOT NULL,
  source_archived boolean NOT NULL,
  source_deletion_marked boolean NOT NULL,
  filters jsonb NOT NULL CHECK (jsonb_typeof(filters) = 'object'),
  rows jsonb NOT NULL CHECK (jsonb_typeof(rows) = 'array'),
  reviewed_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (link_id, id),
  UNIQUE (link_id, id, content_token)
);
CREATE UNIQUE INDEX IF NOT EXISTS estimat_vor_bases_start_key
  ON osp_private.estimat_vor_bases (link_id) WHERE kind = 'start';

CREATE TABLE IF NOT EXISTS osp_private.estimat_vor_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id uuid NOT NULL,
  link_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  -- Базис может ещё не существовать у pending/failed: он создаётся атомарно с ready в Э7.
  basis_id uuid,
  content_token text NOT NULL CHECK (content_token ~ '^sha256:[0-9a-f]{64}$'),
  generator_version text NOT NULL CHECK (char_length(btrim(generator_version)) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  s3_key text CHECK (char_length(btrim(s3_key)) BETWEEN 1 AND 1024),
  file_sha256 text CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_size bigint CHECK (file_size > 0),
  snapshot_sha256 text CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  batch_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  published_by uuid,
  -- Исторический id файла. Проверяется при публикации; удаление строки обычного файла не меняет выпуск и его метаданные.
  s3_document_id uuid UNIQUE,
  CONSTRAINT estimat_vor_releases_link_fk FOREIGN KEY (link_id, slot_id)
    REFERENCES osp_private.estimat_vor_links(id, slot_id) ON DELETE CASCADE,
  CONSTRAINT estimat_vor_releases_basis_fk FOREIGN KEY (link_id, basis_id, content_token)
    REFERENCES osp_private.estimat_vor_bases(link_id, id, content_token) DEFERRABLE,
  CONSTRAINT estimat_vor_releases_ready_check CHECK (status <> 'ready' OR
    (basis_id IS NOT NULL AND s3_key IS NOT NULL AND file_sha256 IS NOT NULL AND file_size IS NOT NULL AND snapshot_sha256 IS NOT NULL)),
  CONSTRAINT estimat_vor_releases_published_check CHECK (
    (published_at IS NULL AND published_by IS NULL AND s3_document_id IS NULL)
    OR (status = 'ready' AND published_at IS NOT NULL AND published_at >= created_at AND published_by IS NOT NULL AND s3_document_id IS NOT NULL)),
  UNIQUE (slot_id, seq),
  UNIQUE (link_id, id),
  UNIQUE (slot_id, id)
);
-- Токен не содержит id ВОР (контракт ред. 4, §2.3). После замены источника новый link
-- должен иметь свой выпуск даже с тем же токеном; повтор подавляется только внутри той же связи.
CREATE UNIQUE INDEX IF NOT EXISTS estimat_vor_releases_ready_key
  ON osp_private.estimat_vor_releases (slot_id, link_id, content_token, generator_version) WHERE status = 'ready';
CREATE INDEX IF NOT EXISTS estimat_vor_releases_cleanup_idx
  ON osp_private.estimat_vor_releases (created_at) WHERE status IN ('pending', 'failed');

-- Циклические указатели: FK проверяет принадлежность той же связи, сторож ниже — тип базиса/состояние выпуска.
-- NO ACTION DEFERRABLE позволяет удаление тендера целиком: удаляются и связь, и её история.
DO $$
BEGIN
  -- Тройка источника одна для всех связей (даже старых): ответ другого проекта не попадёт в кэш.
  -- В одной транзакции Э6 может сначала записать связь, затем кэш или наоборот.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'osp_private.estimat_vor_links'::regclass AND conname = 'estimat_vor_links_source_fk') THEN
    ALTER TABLE osp_private.estimat_vor_links ADD CONSTRAINT estimat_vor_links_source_fk
      FOREIGN KEY (source_vor_id, project_id, estimate_id)
      REFERENCES osp_private.estimat_live_sources(source_vor_id, project_id, estimate_id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'osp_private.estimat_vor_links'::regclass AND conname = 'estimat_vor_links_start_fk') THEN
    ALTER TABLE osp_private.estimat_vor_links ADD CONSTRAINT estimat_vor_links_start_fk
      FOREIGN KEY (id, start_basis_id) REFERENCES osp_private.estimat_vor_bases(link_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'osp_private.estimat_vor_links'::regclass AND conname = 'estimat_vor_links_ack_fk') THEN
    ALTER TABLE osp_private.estimat_vor_links ADD CONSTRAINT estimat_vor_links_ack_fk
      FOREIGN KEY (id, ack_basis_id) REFERENCES osp_private.estimat_vor_bases(link_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'osp_private.estimat_vor_links'::regclass AND conname = 'estimat_vor_links_release_fk') THEN
    ALTER TABLE osp_private.estimat_vor_links ADD CONSTRAINT estimat_vor_links_release_fk
      FOREIGN KEY (id, last_release_id) REFERENCES osp_private.estimat_vor_releases(link_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS osp_private.estimat_kp_basis (
  tender_id uuid NOT NULL,
  counterparty_id uuid NOT NULL REFERENCES public.counterparties(id) ON DELETE CASCADE,
  slot_id uuid NOT NULL,
  release_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('staff_upload', 'award')),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tender_id, counterparty_id, slot_id, release_id, source),
  FOREIGN KEY (slot_id, tender_id) REFERENCES osp_private.tender_vor_slots(id, tender_id) ON DELETE CASCADE,
  FOREIGN KEY (slot_id, release_id) REFERENCES osp_private.estimat_vor_releases(slot_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS estimat_kp_basis_release_idx ON osp_private.estimat_kp_basis (slot_id, release_id);
CREATE INDEX IF NOT EXISTS estimat_kp_basis_counterparty_idx ON osp_private.estimat_kp_basis (counterparty_id);

CREATE TABLE IF NOT EXISTS osp_private.integration_requests (
  api_key_id uuid NOT NULL REFERENCES osp_private.api_keys(id) ON DELETE CASCADE,
  idempotency_key uuid NOT NULL,
  route text NOT NULL CHECK (char_length(btrim(route)) BETWEEN 1 AND 200),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'done')),
  claimed_until timestamptz,
  http_status smallint CHECK (http_status BETWEEN 100 AND 599),
  response jsonb CHECK (jsonb_typeof(response) = 'object'),
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (api_key_id, idempotency_key),
  CHECK (expires_at >= created_at + interval '24 hours'),
  CONSTRAINT integration_requests_state_check CHECK (
    (status = 'in_progress' AND claimed_until IS NOT NULL AND claimed_until > created_at AND http_status IS NULL AND response IS NULL)
    OR (status = 'done' AND claimed_until IS NULL AND http_status IS NOT NULL AND response IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS integration_requests_expiry_idx ON osp_private.integration_requests (expires_at);

-- Все таблицы закрытой схемы: даже владелец без отметки служебной операции не видит ни строки.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['estimat_bindings', 'tender_vor_slots', 'estimat_vor_links', 'estimat_live_sources',
                           'estimat_vor_bases', 'estimat_vor_releases', 'estimat_kp_basis', 'integration_requests'] LOOP
    EXECUTE format('ALTER TABLE osp_private.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE osp_private.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON osp_private.%I', t);
    EXECUTE format('CREATE POLICY osp_internal ON osp_private.%I FOR ALL TO PUBLIC
      USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))', t);
  END LOOP;
END
$$;

COMMENT ON TABLE osp_private.estimat_bindings IS 'Привязка объекта ОСП к проекту EstiMat; пилот включается отдельно, привязка 1:1';
COMMENT ON TABLE osp_private.estimat_vor_links IS 'История живых связей слота: frozen при закрытии тендера, выключении или смене привязки/объекта; ended при замене/отвязке';
COMMENT ON TABLE osp_private.estimat_live_sources IS 'Кэш только ответов content связанных ВОР, один на источник; gzip JSON data, токены и цены не выдаются подрядчикам';
COMMENT ON COLUMN osp_private.estimat_live_sources.payload_sha256 IS 'SHA-256 кэша, 64 знака hex без префикса (как hashes файла и запроса); токены EstiMat — с префиксом sha256:';
COMMENT ON TABLE osp_private.estimat_vor_bases IS 'Неизменяемые базисы сравнения без сметных цен, price_token — только признак изменения';
COMMENT ON TABLE osp_private.estimat_vor_releases IS 'Готовый выпуск неизменяем; публикация отдельным действием, единожды дополняет метаданные';
COMMENT ON TABLE osp_private.estimat_kp_basis IS 'На какой опубликованный выпуск поступило КП; повтор факта не создаёт второго факта';
COMMENT ON TABLE osp_private.integration_requests IS 'Идемпотентность межсистемных запросов; ответ хранится не меньше суток';

-- Права. У администратора проверяем активность тоже: исторический is_admin не учитывает все ограничения учётной записи.
-- Не используем переданные user_id; auth.uid() берётся из проверенного сервером who.
CREATE OR REPLACE FUNCTION osp_private.estimat_user_flags() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT osp_private.role_in('authenticated') OR NOT EXISTS (
    SELECT 1 FROM public.user_roles u JOIN public.roles r ON r.key = u.role
    WHERE u.user_id = auth.uid() AND u.is_approved AND NOT u.is_blocked
      AND u.counterparty_id IS NULL AND u.role <> 'contractor'
  ) THEN
    RETURN jsonb_build_object('canView', false, 'canEdit', false, 'isAdmin', false);
  END IF;
  RETURN jsonb_build_object(
    'canView', coalesce(public.osp_can('tenders', 'view'), false) OR coalesce(public.osp_can('vors', 'view'), false),
    'canEdit', coalesce(public.osp_can('tenders', 'edit'), false) OR coalesce(public.osp_can('vors', 'edit'), false),
    'isAdmin', coalesce(public.is_admin(), false));
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_require(p_kind text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  flags jsonb := osp_private.estimat_user_flags();
BEGIN
  IF NOT coalesce((flags ->> CASE p_kind WHEN 'view' THEN 'canView' WHEN 'edit' THEN 'canEdit' WHEN 'admin' THEN 'isAdmin' END)::boolean, false) THEN
    RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'forbidden';
  END IF;
  RETURN auth.uid();
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_object_ok(p_object uuid, p_kind text DEFAULT 'view') RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce((osp_private.estimat_user_flags() ->> CASE p_kind WHEN 'view' THEN 'canView' WHEN 'edit' THEN 'canEdit' END)::boolean
    AND EXISTS (SELECT 1 FROM public.objects o WHERE o.id = p_object)
    AND (s.ids IS NULL OR p_object = ANY(s.ids)), false)
  FROM (SELECT public.osp_object_scope() AS ids) s
$$;

-- Общая проверка тендера: просмотр истории не требует включённого проекта; запись только в разрешённых статусах.
-- Порядок для интеграции: advisory-замок объекта → ряд тендера → слот/связь. Ряд public.objects не запираем:
-- штатное удаление объекта держит его и ждёт тендер из-за FK ON DELETE SET NULL. Advisory берётся также
-- при первой привязке, когда ряда binding ещё нет; после ожидания перечитываем фактический объект тендера.
CREATE OR REPLACE FUNCTION osp_private.estimat_tender_require(p_tender uuid, p_kind text, p_project uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  t public.tenders%ROWTYPE;
  b osp_private.estimat_bindings%ROWTYPE;
  v_scope uuid[];
  v_object uuid;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('view', 'edit') THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  BEGIN
    PERFORM osp_private.estimat_require(p_kind);
  EXCEPTION WHEN SQLSTATE 'EM403' THEN
    RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'actor_forbidden';
  END;
  SELECT * INTO t FROM public.tenders WHERE id = p_tender;
  v_scope := public.osp_object_scope();
  IF t.id IS NULL OR t.tender_type <> 'main'
     OR (v_scope IS NOT NULL AND NOT coalesce(t.object_id = ANY(v_scope), false)) THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found';
  END IF;
  IF p_kind = 'edit' THEN
    v_object := t.object_id;
    IF v_object IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('estimat_binding:' || v_object::text, 0));
    END IF;
    SELECT * INTO t FROM public.tenders WHERE id = p_tender FOR SHARE;
    BEGIN
      PERFORM osp_private.estimat_require('edit');
    EXCEPTION WHEN SQLSTATE 'EM403' THEN
      RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'actor_forbidden';
    END;
    v_scope := public.osp_object_scope();
    IF t.id IS NULL OR t.tender_type <> 'main'
       OR (v_scope IS NOT NULL AND NOT coalesce(t.object_id = ANY(v_scope), false)) THEN
      RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found';
    END IF;
    IF t.deleted_at IS NOT NULL OR t.status NOT IN ('Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов') THEN
      RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'tender_not_active';
    END IF;
    IF t.object_id IS NULL OR t.object_id IS DISTINCT FROM v_object THEN
      RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'project_mismatch';
    END IF;
    SELECT * INTO b FROM osp_private.estimat_bindings WHERE object_id = t.object_id;
    IF NOT FOUND OR (p_project IS NOT NULL AND b.project_id <> p_project) THEN
      RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'project_mismatch';
    END IF;
    IF NOT b.live_enabled THEN
      RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'object_not_enabled';
    END IF;
  END IF;
  RETURN t.object_id;
END
$$;

-- Проверка для маршрутов связи, а не только тендера: история прежнего объекта недоступна сотруднику нового.
-- Возвращает только id объекта, не содержимое кэша. Изменять можно активную связь именно текущего проекта/объекта.
CREATE OR REPLACE FUNCTION osp_private.estimat_link_require(p_link uuid, p_kind text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  l osp_private.estimat_vor_links%ROWTYPE;
  v_object uuid;
  v_scope uuid[];
BEGIN
  SELECT * INTO l FROM osp_private.estimat_vor_links WHERE id = p_link;
  v_object := osp_private.estimat_tender_require(l.tender_id, p_kind, l.project_id);
  v_scope := public.osp_object_scope();
  IF v_scope IS NOT NULL AND NOT coalesce(l.object_id = ANY(v_scope), false) THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found';
  END IF;
  IF p_kind = 'edit' THEN
    -- После advisory-замка и замка тендера перечитываем связь, чтобы не работать со старой после замены.
    SELECT * INTO l FROM osp_private.estimat_vor_links WHERE id = p_link FOR UPDATE;
    IF NOT FOUND OR l.state <> 'active' OR l.object_id IS DISTINCT FROM v_object THEN
      RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'project_mismatch';
    END IF;
  END IF;
  RETURN l.object_id;
END
$$;

-- Административный контракт Э4б: только сопоставление и пилотный флаг, никакого состава/цен.
CREATE OR REPLACE FUNCTION osp_private.estimat_admin_state() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM osp_private.estimat_require('admin');
  RETURN jsonb_build_object(
    'bindings', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'objectId', b.object_id, 'objectName', o.name, 'projectId', b.project_id, 'projectCode', b.project_code,
      'projectName', b.project_name, 'boundBy', b.bound_by, 'boundAt', b.bound_at,
      'updatedAt', b.updated_at, 'liveEnabled', b.live_enabled) ORDER BY o.name, b.object_id)
      FROM osp_private.estimat_bindings b JOIN public.objects o ON o.id = b.object_id), '[]'::jsonb),
    'objects', coalesce((SELECT jsonb_agg(jsonb_build_object('objectId', o.id, 'objectName', o.name) ORDER BY o.name, o.id)
      FROM public.objects o), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_binding_set(p_object uuid, p_project uuid, p_code text DEFAULT NULL, p_name text DEFAULT NULL)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := osp_private.estimat_require('admin');
  b osp_private.estimat_bindings%ROWTYPE;
  v_name text;
  v_changed boolean := true;
BEGIN
  IF p_object IS NULL OR p_project IS NULL OR char_length(p_code) > 40 OR char_length(p_name) > 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('estimat_binding:' || p_object::text, 0));
  SELECT name INTO v_name FROM public.objects WHERE id = p_object;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
  END IF;
  SELECT * INTO b FROM osp_private.estimat_bindings WHERE object_id = p_object;
  BEGIN
    IF FOUND AND b.project_id = p_project THEN
      v_changed := false;
      UPDATE osp_private.estimat_bindings AS x
         SET project_code = coalesce(nullif(btrim(p_code), ''), x.project_code),
             project_name = coalesce(nullif(btrim(p_name), ''), x.project_name), updated_at = now()
       WHERE x.id = b.id AND (x.project_code, x.project_name) IS DISTINCT FROM
           (coalesce(nullif(btrim(p_code), ''), x.project_code), coalesce(nullif(btrim(p_name), ''), x.project_name));
    ELSIF FOUND THEN
      UPDATE osp_private.estimat_bindings
         SET project_id = p_project, project_code = nullif(btrim(p_code), ''), project_name = nullif(btrim(p_name), ''),
             live_enabled = false, bound_by = v_uid, bound_at = now(), updated_at = now()
       WHERE id = b.id;
    ELSE
      INSERT INTO osp_private.estimat_bindings(object_id, project_id, project_code, project_name, bound_by)
      VALUES (p_object, p_project, nullif(btrim(p_code), ''), nullif(btrim(p_name), ''), v_uid);
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION USING ERRCODE = 'EM409', MESSAGE = 'project_taken';
  WHEN foreign_key_violation THEN
    -- Штатное удаление объекта не обязано брать наш advisory-замок.
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
  END;
  SELECT * INTO b FROM osp_private.estimat_bindings WHERE object_id = p_object;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
  END IF;
  RETURN jsonb_build_object('objectId', b.object_id, 'objectName', v_name, 'projectId', b.project_id, 'projectCode', b.project_code,
    'projectName', b.project_name, 'boundBy', b.bound_by, 'boundAt', b.bound_at, 'updatedAt', b.updated_at,
    'liveEnabled', b.live_enabled, 'changed', v_changed);
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_binding_live_set(p_object uuid, p_live_enabled boolean)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  b osp_private.estimat_bindings%ROWTYPE;
  v_name text;
  v_changed boolean;
BEGIN
  PERFORM osp_private.estimat_require('admin');
  IF p_object IS NULL OR p_live_enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('estimat_binding:' || p_object::text, 0));
  SELECT name INTO v_name FROM public.objects WHERE id = p_object;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
  END IF;
  SELECT * INTO b FROM osp_private.estimat_bindings WHERE object_id = p_object;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
  END IF;
  v_changed := b.live_enabled IS DISTINCT FROM p_live_enabled;
  IF v_changed THEN
    UPDATE osp_private.estimat_bindings SET live_enabled = p_live_enabled, updated_at = now()
      WHERE id = b.id RETURNING * INTO b;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'not_found';
    END IF;
  END IF;
  RETURN jsonb_build_object('objectId', b.object_id, 'objectName', v_name, 'projectId', b.project_id, 'projectCode', b.project_code,
    'projectName', b.project_name, 'boundBy', b.bound_by, 'boundAt', b.bound_at, 'updatedAt', b.updated_at,
    'liveEnabled', b.live_enabled, 'changed', v_changed);
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_binding_delete(p_object uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM osp_private.estimat_require('admin');
  IF p_object IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('estimat_binding:' || p_object::text, 0));
  DELETE FROM osp_private.estimat_bindings WHERE object_id = p_object;
  RETURN jsonb_build_object('deleted', FOUND);
END
$$;

-- Сторожа принадлежат закрытой схеме. Даже служебная операция не может случайно переписать историю.
CREATE OR REPLACE FUNCTION osp_private.estimat_binding_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE v_object uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Каскад от физически удалённого объекта не ждёт advisory: FK на тендер сам обнулит object_id,
    -- а его триггер заморозит связи. Иначе можно ждать транзакцию, которая ждёт этот объект.
    IF NOT EXISTS (SELECT 1 FROM public.objects WHERE id = OLD.object_id) THEN RETURN OLD; END IF;
    v_object := OLD.object_id;
  ELSE
    v_object := NEW.object_id;
  END IF;
  -- Админская функция уже держит этот замок. Прямая служебная запись может уже держать ряд binding:
  -- не ждём чужой advisory с захваченным рядом, а возвращаем транзакционный отказ для повтора.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('estimat_binding:' || v_object::text, 0)) THEN
    RAISE EXCEPTION 'Привязка объекта занята' USING ERRCODE = '55P03';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.live_enabled THEN RAISE EXCEPTION 'Новая привязка выключена до явного включения' USING ERRCODE = '23514'; END IF;
  ELSE
    IF (NEW.id, NEW.object_id) IS DISTINCT FROM (OLD.id, OLD.object_id) THEN
      RAISE EXCEPTION 'Объект привязки неизменяем' USING ERRCODE = '23514';
    END IF;
    IF NEW.project_id <> OLD.project_id AND NEW.live_enabled THEN
      RAISE EXCEPTION 'Новый проект выключен до явного включения' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_binding_guard ON osp_private.estimat_bindings;
CREATE TRIGGER estimat_binding_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_bindings
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_binding_guard();

CREATE OR REPLACE FUNCTION osp_private.estimat_slot_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE v_type text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT tender_type INTO v_type FROM public.tenders WHERE id = NEW.tender_id FOR SHARE;
    IF v_type IS DISTINCT FROM 'main' THEN
      RAISE EXCEPTION 'Слот допустим только у основного тендера' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF (NEW.id, NEW.tender_id, NEW.created_via, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.tender_id, OLD.created_via, OLD.created_by, OLD.created_at)
       OR (OLD.version_group_id IS NOT NULL AND NEW.version_group_id IS DISTINCT FROM OLD.version_group_id)
       OR NEW.row_version < OLD.row_version THEN
      RAISE EXCEPTION 'Принадлежность и история слота неизменяемы' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_slot_guard ON osp_private.tender_vor_slots;
CREATE TRIGGER estimat_slot_guard BEFORE INSERT OR UPDATE ON osp_private.tender_vor_slots
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_slot_guard();

CREATE OR REPLACE FUNCTION osp_private.estimat_link_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  t public.tenders%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Как у версий вкладки ВОР: физическое удаление самого тендера уносит его детей.
    -- Удалить отдельно связь со всей историей нельзя; отвязка — ended.
    IF EXISTS (SELECT 1 FROM public.tenders WHERE id = OLD.tender_id) THEN
      RAISE EXCEPTION 'История связи удаляется только с тендером' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Нормальный путь взял advisory до тендера в estimat_tender_require. Прямой INSERT мог
    -- уже запереть тендер при создании слота, поэтому здесь не ждём с захваченным рядом.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('estimat_binding:' || NEW.object_id::text, 0)) THEN
      RAISE EXCEPTION 'Привязка объекта занята' USING ERRCODE = '55P03';
    END IF;
    SELECT * INTO t FROM public.tenders WHERE id = NEW.tender_id FOR SHARE;
    IF t.id IS NULL OR t.object_id IS DISTINCT FROM NEW.object_id OR t.tender_type <> 'main'
       OR t.deleted_at IS NOT NULL
       OR t.status NOT IN ('Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов')
       OR NEW.state <> 'active' THEN
      RAISE EXCEPTION 'Связь должна принадлежать действующему тендеру и его объекту' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM osp_private.tender_vor_slots WHERE id = NEW.slot_id AND tender_id = t.id AND archived_at IS NULL FOR SHARE;
    IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM osp_private.estimat_bindings b
                 WHERE b.object_id = t.object_id AND b.project_id = NEW.project_id AND b.live_enabled) THEN
      RAISE EXCEPTION 'Связь требует действующего слота и включённого проекта объекта тендера' USING ERRCODE = '23514';
    END IF;
    -- Если кэш уже существует, запираем его ключ до конца транзакции: отложенная уборка
    -- последней удалённой связи дождётся нас и увидит новую связь. Если уборка была первой,
    -- Э6 запишет проверенный ответ заново; FK проверит тройку в конце транзакции.
    PERFORM 1 FROM osp_private.estimat_live_sources WHERE source_vor_id = NEW.source_vor_id FOR KEY SHARE;
  ELSE
    IF (NEW.id, NEW.slot_id, NEW.tender_id, NEW.object_id, NEW.project_id, NEW.estimate_id, NEW.source_vor_id, NEW.source_vor_no, NEW.source_name,
         NEW.mode, NEW.linked_by, NEW.linked_by_name, NEW.linked_via, NEW.api_key_id, NEW.correlation_id, NEW.linked_at)
        IS DISTINCT FROM
        (OLD.id, OLD.slot_id, OLD.tender_id, OLD.object_id, OLD.project_id, OLD.estimate_id, OLD.source_vor_id, OLD.source_vor_no, OLD.source_name,
         OLD.mode, OLD.linked_by, OLD.linked_by_name, OLD.linked_via, OLD.api_key_id, OLD.correlation_id, OLD.linked_at)
       OR (OLD.state = 'ended' AND NEW IS DISTINCT FROM OLD)
       OR (OLD.start_basis_id IS NOT NULL AND NEW.start_basis_id IS DISTINCT FROM OLD.start_basis_id)
       OR (OLD.ack_basis_id IS NOT NULL AND NEW.ack_basis_id IS NULL)
       OR (OLD.last_release_id IS NOT NULL AND NEW.last_release_id IS NULL) THEN
      RAISE EXCEPTION 'Принадлежность и история связи неизменяемы' USING ERRCODE = '23514';
    END IF;
    -- Повторное оживление разрешено только для текущего проекта, не для чужого объекта или архивного слота.
    IF NEW.state = 'active' AND NOT EXISTS (
      SELECT 1 FROM public.tenders x JOIN osp_private.tender_vor_slots s ON s.id = NEW.slot_id AND s.tender_id = x.id
      JOIN osp_private.estimat_bindings b ON b.object_id = x.object_id
      WHERE x.id = NEW.tender_id AND x.object_id = NEW.object_id AND b.project_id = NEW.project_id AND b.live_enabled
        AND x.tender_type = 'main' AND x.deleted_at IS NULL AND s.archived_at IS NULL
        AND x.status IN ('Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов', 'Приостановка тендера')
    ) THEN
      RAISE EXCEPTION 'Неактуальная связь не может стать активной' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.start_basis_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_bases
        WHERE link_id = NEW.id AND id = NEW.start_basis_id AND kind = 'start') THEN
    RAISE EXCEPTION 'Начальный базис должен принадлежать этой связи и иметь вид start' USING ERRCODE = '23514';
  END IF;
  IF NEW.last_release_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_releases
        WHERE link_id = NEW.id AND id = NEW.last_release_id AND status = 'ready') THEN
    RAISE EXCEPTION 'Последний выпуск должен быть готовым выпуском этой связи' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_link_guard ON osp_private.estimat_vor_links;
CREATE TRIGGER estimat_link_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_vor_links
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_link_guard();

CREATE OR REPLACE FUNCTION osp_private.estimat_source_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ok' AND NEW.payload IS NOT NULL THEN
      RAISE EXCEPTION 'Сбой не создаёт успешный снимок источника' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.source_vor_id, NEW.project_id, NEW.estimate_id) IS DISTINCT FROM (OLD.source_vor_id, OLD.project_id, OLD.estimate_id) THEN
    RAISE EXCEPTION 'Принадлежность источника неизменяема' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'ok' AND (NEW.etag, NEW.content_token, NEW.price_token, NEW.hash_schema_version, NEW.current_revision_id,
        NEW.name, NEW.archived, NEW.deletion_marked, NEW.ok_at, NEW.payload, NEW.payload_sha256)
      IS DISTINCT FROM (OLD.etag, OLD.content_token, OLD.price_token, OLD.hash_schema_version, OLD.current_revision_id,
        OLD.name, OLD.archived, OLD.deletion_marked, OLD.ok_at, OLD.payload, OLD.payload_sha256) THEN
    RAISE EXCEPTION 'Сбой не может изменить последний успешный снимок источника' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_source_guard ON osp_private.estimat_live_sources;
CREATE TRIGGER estimat_source_guard BEFORE INSERT OR UPDATE ON osp_private.estimat_live_sources
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_source_guard();

-- Физическое удаление последнего тендера не оставляет кэш цен без истории. Проверяем отложенно:
-- завершены все каскады и учитываются даже ended-связи. Замок строки кэша сериализует с INSERT связи;
-- второй запрос после ожидания видит связь, которую успела записать другая транзакция (READ COMMITTED).
-- Транзакционный mutex только уборки (не привязки/опроса) берём ДО первого ряда источника:
-- разные каскады могут удалять общие X,Y в обратном порядке. Без mutex два COMMIT ждут друг друга.
-- Физическое удаление тендера — редкое; все события уборки одной транзакции удерживают mutex до COMMIT.
CREATE OR REPLACE FUNCTION osp_private.estimat_source_cleanup() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('estimat_source_cleanup:global', 0));
  PERFORM 1 FROM osp_private.estimat_live_sources WHERE source_vor_id = OLD.source_vor_id FOR UPDATE;
  IF FOUND THEN
    DELETE FROM osp_private.estimat_live_sources s WHERE s.source_vor_id = OLD.source_vor_id
      AND NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_links l WHERE l.source_vor_id = s.source_vor_id);
  END IF;
  RETURN OLD;
END
$$;
DROP TRIGGER IF EXISTS estimat_source_cleanup ON osp_private.estimat_vor_links;
CREATE CONSTRAINT TRIGGER estimat_source_cleanup AFTER DELETE ON osp_private.estimat_vor_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_source_cleanup();

CREATE OR REPLACE FUNCTION osp_private.estimat_basis_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- В базисе остаётся индекс состава и токен цен, но не сами сметные цены.
    IF jsonb_path_exists(NEW.rows, '$.**.unitPrice') OR jsonb_path_exists(NEW.rows, '$.**.total')
       OR jsonb_path_exists(NEW.rows, '$.**.unit_price') THEN
      RAISE EXCEPTION 'Сметные цены хранятся только в кэше content' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_links WHERE id = OLD.link_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Базис неизменяем' USING ERRCODE = '23514';
END
$$;
DROP TRIGGER IF EXISTS estimat_basis_guard ON osp_private.estimat_vor_bases;
CREATE TRIGGER estimat_basis_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_vor_bases
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_basis_guard();

CREATE OR REPLACE FUNCTION osp_private.estimat_release_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'ready' AND EXISTS (SELECT 1 FROM osp_private.estimat_vor_links WHERE id = OLD.link_id) THEN
      RAISE EXCEPTION 'Готовый выпуск не удаляется отдельно' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'Выпуск создаётся в состоянии pending' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF (NEW.id, NEW.slot_id, NEW.link_id, NEW.seq, NEW.content_token, NEW.generator_version, NEW.batch_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.slot_id, OLD.link_id, OLD.seq, OLD.content_token, OLD.generator_version, OLD.batch_id, OLD.created_by, OLD.created_at)
       OR (OLD.status = 'failed' AND NEW.status <> 'failed')
       OR (OLD.status = 'ready' AND (to_jsonb(NEW) - ARRAY['published_at', 'published_by', 's3_document_id'])
             IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['published_at', 'published_by', 's3_document_id']))
       OR (OLD.published_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
       OR (OLD.status <> 'ready' AND NEW.published_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Готовый выпуск неизменяем; публикация — отдельное однократное действие' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- Даже уборщик pending/failed не должен удалить произвольный файл по ошибочно записанному ключу.
  IF NEW.s3_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM osp_private.tender_vor_slots s
        WHERE s.id = NEW.slot_id AND NEW.s3_key = format('estimat-releases/%s/%s/%s.xlsx', s.tender_id, s.id, NEW.id)) THEN
    RAISE EXCEPTION 'Ключ файла должен принадлежать закрытому каталогу этого выпуска' USING ERRCODE = '23514';
  END IF;
  IF NEW.basis_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_bases
        WHERE id = NEW.basis_id AND link_id = NEW.link_id AND kind = 'release' AND content_token = NEW.content_token) THEN
    RAISE EXCEPTION 'Выпуск требует своего базиса вида release с тем же токеном' USING ERRCODE = '23514';
  END IF;
  IF NEW.published_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.published_at IS NULL) AND NOT EXISTS (
    SELECT 1 FROM public.s3_documents d JOIN osp_private.tender_vor_slots s ON s.id = NEW.slot_id
    WHERE d.id = NEW.s3_document_id AND d.owner_type = 'tender' AND d.owner_id = s.tender_id
      AND d.doc_category = 'vor_statement' AND d.version_group_id = s.version_group_id
  ) THEN
    RAISE EXCEPTION 'Публикация должна ссылаться на файл линии своего тендера' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_release_guard ON osp_private.estimat_vor_releases;
CREATE TRIGGER estimat_release_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_vor_releases
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_release_guard();

CREATE OR REPLACE FUNCTION osp_private.estimat_kp_basis_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Удаление физического родителя работает как у обычных КП. Нельзя удалять только сам
    -- факт: отсутствие ряда родителя в текущей транзакции, а не глубина стека, отличает каскад.
    IF NOT EXISTS (SELECT 1 FROM public.tenders WHERE id = OLD.tender_id)
       OR NOT EXISTS (SELECT 1 FROM public.counterparties WHERE id = OLD.counterparty_id)
       OR NOT EXISTS (SELECT 1 FROM osp_private.tender_vor_slots WHERE id = OLD.slot_id)
       OR NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_releases WHERE id = OLD.release_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Основание КП неизменяемо и удаляется только с родителем' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Основание КП неизменяемо' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_releases
           WHERE id = NEW.release_id AND slot_id = NEW.slot_id AND status = 'ready' AND published_at IS NOT NULL) THEN
    RAISE EXCEPTION 'КП привязывается только к опубликованному выпуску своего слота' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_kp_basis_guard ON osp_private.estimat_kp_basis;
CREATE TRIGGER estimat_kp_basis_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_kp_basis
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_kp_basis_guard();

-- Повтор команды не может сменить её отпечаток или сохранённый ответ. Аренду незавершённого
-- запроса можно продлевать/захватывать вновь; окончательный ответ хранится не меньше суток от
-- фактического завершения (не от первого захвата). Уборщик не может удалить неистёкший ответ.
CREATE OR REPLACE FUNCTION osp_private.estimat_request_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'done' AND OLD.expires_at > clock_timestamp()
       AND EXISTS (SELECT 1 FROM osp_private.api_keys WHERE id = OLD.api_key_id) THEN
      RAISE EXCEPTION 'Срок хранения ответа ещё не истёк' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'done' THEN NEW.expires_at := greatest(NEW.expires_at, clock_timestamp() + interval '24 hours'); END IF;
    RETURN NEW;
  END IF;
  IF (NEW.api_key_id, NEW.idempotency_key, NEW.route, NEW.request_sha256, NEW.correlation_id, NEW.created_at)
       IS DISTINCT FROM (OLD.api_key_id, OLD.idempotency_key, OLD.route, OLD.request_sha256, OLD.correlation_id, OLD.created_at)
     OR NEW.expires_at < OLD.expires_at
     OR (OLD.status = 'done' AND (to_jsonb(NEW) - 'expires_at') IS DISTINCT FROM (to_jsonb(OLD) - 'expires_at')) THEN
    RAISE EXCEPTION 'Отпечаток запроса и записанный ответ неизменяемы' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'in_progress' AND NEW.status = 'done' THEN
    NEW.expires_at := greatest(NEW.expires_at, clock_timestamp() + interval '24 hours');
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_request_guard ON osp_private.integration_requests;
CREATE TRIGGER estimat_request_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.integration_requests
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_request_guard();

-- frozen — стоп опросу, не удаление истории. Вычисляем состояние по текущему тендеру, объекту,
-- проекту и флагу, а не по сохранённой привязке. Статус «Приостановка тендера» оставляет опрос (Э5 замедлит).
-- Триггер тендера не ждёт замок объекта (даже advisory): штатный DELETE объекта уже держит объект
-- и может ждать этот тендер. Сериализуем только ряды затронутых связей, в одном порядке; после ожидания
-- новый запрос читает свежий снимок. Последний изменивший привязку/тендер/слот согласует состояние.
-- Изменение binding и создание связи отдельно сериализует advisory. История ended никогда не оживает.
-- Будущие чтение и опрос Э5 дополнительно сверяют фактические tender/binding/triple, а не только state.
CREATE OR REPLACE FUNCTION osp_private.estimat_reconcile_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_object uuid;
  v_tender uuid;
  v_slot uuid;
BEGIN
  IF TG_TABLE_NAME = 'estimat_bindings' THEN
    IF TG_OP = 'DELETE' THEN
      v_object := OLD.object_id;
      -- Каскад FK от объекта: не берём ряды связей ДО каскада, который ждёт ряд тендера.
      -- После ON DELETE SET NULL тендер сам заморозит связи в той же транзакции.
      IF NOT EXISTS (SELECT 1 FROM public.objects WHERE id = v_object) THEN RETURN OLD; END IF;
    ELSE v_object := NEW.object_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'tenders' THEN
    v_tender := NEW.id;
  ELSIF TG_TABLE_NAME = 'tender_vor_slots' THEN
    v_slot := NEW.id;
  ELSE
    RAISE EXCEPTION 'Неизвестный источник изменения';
  END IF;
  PERFORM 1 FROM osp_private.estimat_vor_links l WHERE l.state <> 'ended'
    AND (v_object IS NOT NULL AND l.object_id = v_object OR v_tender IS NOT NULL AND l.tender_id = v_tender
         OR v_slot IS NOT NULL AND l.slot_id = v_slot)
    ORDER BY l.id FOR UPDATE;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  UPDATE osp_private.estimat_vor_links l
     SET state = CASE WHEN t.object_id = l.object_id AND b.project_id = l.project_id AND b.live_enabled
      AND t.tender_type = 'main' AND t.deleted_at IS NULL AND s.archived_at IS NULL
      AND t.status IN ('Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов', 'Приостановка тендера')
      THEN 'active' ELSE 'frozen' END
    FROM public.tenders t JOIN osp_private.tender_vor_slots s ON s.tender_id = t.id
    LEFT JOIN osp_private.estimat_bindings b ON b.object_id = t.object_id
    WHERE t.id = l.tender_id AND s.id = l.slot_id AND l.state <> 'ended'
      AND (v_object IS NOT NULL AND l.object_id = v_object OR v_tender IS NOT NULL AND l.tender_id = v_tender
           OR v_slot IS NOT NULL AND l.slot_id = v_slot)
      AND l.state IS DISTINCT FROM CASE WHEN t.object_id = l.object_id AND b.project_id = l.project_id AND b.live_enabled
      AND t.tender_type = 'main' AND t.deleted_at IS NULL AND s.archived_at IS NULL
      AND t.status IN ('Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов', 'Приостановка тендера')
      THEN 'active' ELSE 'frozen' END;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_reconcile_binding ON osp_private.estimat_bindings;
CREATE TRIGGER estimat_reconcile_binding AFTER INSERT OR UPDATE OF project_id, live_enabled OR DELETE ON osp_private.estimat_bindings
  FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_reconcile_links();
DROP TRIGGER IF EXISTS estimat_reconcile_tender ON public.tenders;
CREATE TRIGGER estimat_reconcile_tender AFTER UPDATE OF object_id, tender_type, status, deleted_at ON public.tenders
  FOR EACH ROW WHEN ((NEW.object_id, NEW.tender_type, NEW.status, NEW.deleted_at)
    IS DISTINCT FROM (OLD.object_id, OLD.tender_type, OLD.status, OLD.deleted_at))
  EXECUTE FUNCTION osp_private.estimat_reconcile_links();
DROP TRIGGER IF EXISTS estimat_reconcile_slot ON osp_private.tender_vor_slots;
CREATE TRIGGER estimat_reconcile_slot AFTER UPDATE OF archived_at ON osp_private.tender_vor_slots
  FOR EACH ROW WHEN (NEW.archived_at IS DISTINCT FROM OLD.archived_at)
  EXECUTE FUNCTION osp_private.estimat_reconcile_links();
