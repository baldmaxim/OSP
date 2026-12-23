-- «.md» к PDF заявки на проверку ДП/ДС — распознанный текст файла, связь один к одному (решения владельца 23.12.2026;
-- только база Яндекса: API выгрузки на прежнем портале нет). Загружают сотрудник на портале и внешний бот ключом выгрузки
-- doc_review; действует последняя загрузка, в том числе ключом поверх загрузки сотрудника.
--
--   1. osp_private.doc_check_file_md — ОТДЕЛЬНАЯ закрытая таблица, а не строка s3_documents: файлы заявки читают пакет выгрузки,
--      corpusHash, карточка, счётчики и программа на ПК, и ни один из них .md видеть не должен как отдельный документ. Новый id при
--      каждой замене: содержимое под одним id неизменно. Имя файла не хранится — это всегда «<имя PDF>.md».
--   2. Таблицу напрямую читает и пишет только служебная операция (единственное правило — пропуск). Сотрудник — функциями
--      osp_private.doc_check_md_rows / _begin / _save / _delete: видимость PDF osp-api проверяет чтением s3_documents под
--      правилами по строкам в той же транзакции; право правки и действующий ключ проверяют сами функции. В список шлюза
--      (allow.json) и карту разделов ничего не входит.
--   3. История заявки: file_attached / file_replaced / file_removed, поле file_md (и у ключа). Каскад при удалении PDF отдельной
--      записи не даёт. В пакет выгрузки записи file_md не входят — их отсекает osp-api.
--   4. Объекты хранилища: строка удаляется (замена, удаление, каскад от PDF) — триггер ставит её ключ в очередь уборки
--      osp_private.s3_upload_intents, такт службы удаляет объект через час. user_id записей .md — служебный ноль.
-- Данные не меняются. Повтор безопасен. Проверка — 20270411_doc_check_file_md.check.sql, откат — migration/rollback (отказывает,
-- если в таблице есть строки).

-- ── 1. Таблица (закрытая схема) ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.doc_check_file_md (
  id uuid PRIMARY KEY,
  source_document_id uuid NOT NULL REFERENCES public.s3_documents(id) ON DELETE CASCADE,
  s3_key text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  content_etag text,
  uploaded_by uuid,
  api_key_id uuid REFERENCES osp_private.api_keys(id) ON DELETE SET NULL,
  uploaded_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doc_check_file_md_source_uniq UNIQUE (source_document_id),
  CONSTRAINT doc_check_file_md_s3_key_uniq UNIQUE (s3_key),
  CONSTRAINT doc_check_file_md_size_check CHECK (size_bytes BETWEEN 1 AND 5242880),
  CONSTRAINT doc_check_file_md_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT doc_check_file_md_actor_check CHECK (uploaded_by IS NULL OR api_key_id IS NULL),
  -- Ключ объекта — в каталоге своего PDF и с id строки: очередь уборки не может указать на чужой объект.
  CONSTRAINT doc_check_file_md_s3_key_check CHECK (
    s3_key ~ '^doc-check-requests/[0-9a-f-]{36}/md/[0-9a-f-]{36}/[0-9a-f-]{36}\.md$'
    AND right(s3_key, 76) = source_document_id::text || '/' || id::text || '.md')
);
COMMENT ON TABLE osp_private.doc_check_file_md IS
  'Распознанный текст (.md) PDF-файла заявки на проверку ДП/ДС: не больше одного на файл; закрытая схема, только служебные функции osp-api';
COMMENT ON COLUMN osp_private.doc_check_file_md.id IS 'ID .md: новый при каждой замене, содержимое под одним ID неизменно';
COMMENT ON COLUMN osp_private.doc_check_file_md.source_document_id IS 'PDF-файл заявки (s3_documents); .md удаляется вместе с ним';
COMMENT ON COLUMN osp_private.doc_check_file_md.s3_key IS 'Ключ объекта: doc-check-requests/<заявка>/md/<ID PDF>/<ID .md>.md';
COMMENT ON COLUMN osp_private.doc_check_file_md.size_bytes IS 'Размер, 1 байт … 5 МиБ';
COMMENT ON COLUMN osp_private.doc_check_file_md.sha256 IS 'SHA-256 содержимого, считает сервер';
COMMENT ON COLUMN osp_private.doc_check_file_md.content_etag IS 'ETag объекта при загрузке: по нему выдача ловит подмену';
COMMENT ON COLUMN osp_private.doc_check_file_md.uploaded_by IS 'Сотрудник, загрузивший .md; у загрузки ключом — пусто';
COMMENT ON COLUMN osp_private.doc_check_file_md.api_key_id IS 'Ключ API doc_review, загрузивший .md; у загрузки сотрудником — пусто';
COMMENT ON COLUMN osp_private.doc_check_file_md.uploaded_by_name IS 'ФИО сотрудника или название ключа на момент загрузки';
COMMENT ON COLUMN osp_private.doc_check_file_md.created_at IS 'Когда загружен (время сервера)';

ALTER TABLE osp_private.doc_check_file_md ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_file_md FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_file_md;
CREATE POLICY osp_internal ON osp_private.doc_check_file_md FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.doc_check_file_md FROM PUBLIC;

-- ── 2. Уборка объектов ───────────────────────────────────────────────────────────────────────────────────
-- Любое удаление строки (замена, «Удалить», каскад от PDF) — ключ в очередь уборки незавершённых загрузок (20270120).
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_cleanup() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes)
  VALUES (OLD.s3_key, '00000000-0000-0000-0000-000000000000', OLD.size_bytes)
  ON CONFLICT (s3_key) DO NOTHING;
  RETURN NULL;
END
$$;
DROP TRIGGER IF EXISTS doc_check_file_md_cleanup ON osp_private.doc_check_file_md;
CREATE TRIGGER doc_check_file_md_cleanup AFTER DELETE ON osp_private.doc_check_file_md
  FOR EACH ROW EXECUTE FUNCTION osp_private.doc_check_md_cleanup();

-- ── 3. Помощники ─────────────────────────────────────────────────────────────────────────────────────────
-- Браузер иногда присылает PDF как application/octet-stream: признак — тип или имя.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_is_pdf(p_mime text, p_name text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce(lower(p_mime) = 'application/pdf', false) OR coalesce(lower(p_name) LIKE '%.pdf', false) $$;

CREATE OR REPLACE FUNCTION osp_private.doc_check_md_json(m osp_private.doc_check_file_md) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', m.id, 'sourceId', m.source_document_id, 'key', m.s3_key, 'size', m.size_bytes, 'sha256', m.sha256,
    'contentEtag', m.content_etag, 'uploadedAt', to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'uploadedBy', m.uploaded_by, 'apiKeyId', m.api_key_id, 'uploadedByName', m.uploaded_by_name)
$$;

-- Кто пишет: сотрудник (auth.uid) ИЛИ действующий ключ выгрузки портала (строка под FOR SHARE, срок — отдельной командой после
-- блокировки). Нет никого или есть оба — отказ. osp_private.bypass() здесь ничего не проверяет: функция сама ставит пропуск.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_actor(p_api_key uuid, OUT o_user uuid, OUT o_key uuid, OUT o_name text,
    OUT o_role text) RETURNS record
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF (v_uid IS NULL) = (p_api_key IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'MD403', MESSAGE = 'forbidden';
  END IF;
  IF v_uid IS NOT NULL THEN
    o_user := v_uid;
    SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO o_name, o_role
    FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1;
    o_name := coalesce(o_name, nullif(auth.email(), ''), 'Пользователь');
    RETURN;
  END IF;
  SELECT left(btrim(k.name), 200) INTO o_name FROM osp_private.api_keys k
   WHERE k.id = p_api_key AND k.source = 'portal' AND k.revoked_at IS NULL AND k.deleted_at IS NULL
     AND k.scopes = ARRAY['doc_review']::text[]
   FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM osp_private.api_keys k WHERE k.id = p_api_key
       AND (k.expires_on IS NULL OR k.expires_on >= (clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date)) THEN
    RAISE EXCEPTION USING ERRCODE = 'MD401', MESSAGE = 'key_invalid';
  END IF;
  o_key := p_api_key;
  o_name := coalesce(nullif(o_name, ''), 'Ключ API выгрузки заявок');
END
$$;

-- PDF и его заявка под блокировкой: две загрузки к одному файлу идут по очереди, удаление PDF не проскакивает между
-- проверкой и записью. p_write — загрузка: PDF, не черновик обсуждения, заявка не удалена. Право — то же, что у файлов
-- заявки (s3_documents_doc_check_guard): правка раздела либо автор своей заявки в «Новых» с правом создания.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_source(p_source uuid, p_write boolean, OUT o_request uuid, OUT o_name text)
  RETURNS record
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  d public.s3_documents%ROWTYPE;
  v_status text;
  v_author uuid;
  v_deleted timestamptz;
BEGIN
  SELECT * INTO d FROM public.s3_documents x WHERE x.id = p_source FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
  END IF;
  IF d.owner_type = 'contract' THEN
    RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'not_request_file';
  END IF;
  SELECT r.status, r.created_by, r.deleted_at INTO v_status, v_author, v_deleted
  FROM public.doc_check_requests r WHERE r.id = d.owner_id FOR SHARE;
  IF NOT FOUND OR d.owner_type IS DISTINCT FROM 'doc_check_request' THEN
    RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
  END IF;
  IF p_write THEN
    IF d.doc_category = 'doc_check_chat' AND NOT EXISTS (SELECT 1 FROM public.doc_check_request_comments c
         WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id))) THEN
      RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
    END IF;
    IF NOT osp_private.doc_check_md_is_pdf(d.mime_type, d.file_name) THEN
      RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'not_pdf';
    END IF;
    IF v_deleted IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'request_deleted';
    END IF;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT coalesce(public.osp_can('doc_check_requests', 'edit'), false)
     AND NOT coalesce(v_author = auth.uid() AND v_status = 'new' AND v_deleted IS NULL
                      AND public.osp_can('doc_check_requests_create', 'edit'), false) THEN
    RAISE EXCEPTION USING ERRCODE = 'MD403', MESSAGE = 'forbidden';
  END IF;
  o_request := d.owner_id;
  o_name := d.file_name;
END
$$;

-- Запись истории заявки — прямая вставка: doc_check_history_write подписал бы загрузку ключом «Пользователь».
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_history(p_request uuid, p_event text, p_pdf_name text,
    p_old osp_private.doc_check_file_md, p_new osp_private.doc_check_file_md, p_actor text, p_role text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (p_request, p_event, 'file_md',
    CASE WHEN p_old.id IS NULL THEN NULL ELSE jsonb_build_object('id', p_old.id, 'size_bytes', p_old.size_bytes,
      'sha256', p_old.sha256, 'source_id', p_old.source_document_id) END,
    CASE WHEN p_new.id IS NULL THEN NULL ELSE jsonb_build_object('id', p_new.id, 'size_bytes', p_new.size_bytes,
      'sha256', p_new.sha256, 'source_id', p_new.source_document_id) END,
    'Текст .md: ' || p_pdf_name, now(), p_role, p_actor);
END
$$;

-- ── 4. Функции osp-api ───────────────────────────────────────────────────────────────────────────────────
-- .md перечисленных PDF. Список PDF osp-api читает из s3_documents под правилами по строкам в той же транзакции сотрудника.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_rows(p_sources uuid[]) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT osp_private.doc_check_md_json(m) FROM osp_private.doc_check_file_md m WHERE m.source_document_id = ANY (p_sources)
$$;

-- Перед загрузкой в хранилище: источник, право, ключ, совпадение содержимого. ready — ключ объекта записан в очередь уборки
-- (не дойдёт до save — такт уберёт объект); unchanged — те же байты уже приложены, загружать нечего. p_repair — osp-api проверил,
-- что объект прежней строки пропал или подменён: тот же sha256 тогда заменяет строку, как новый текст.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_begin(p_source uuid, p_s3_key text, p_size bigint, p_sha256 text,
    p_api_key uuid, p_repair boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  m osp_private.doc_check_file_md%ROWTYPE;
BEGIN
  IF p_source IS NULL OR coalesce(p_size, 0) NOT BETWEEN 1 AND 5242880 OR coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_s3_key, '') !~ ('^doc-check-requests/[0-9a-f-]{36}/md/' || p_source::text || '/[0-9a-f-]{36}\.md$') THEN
    RAISE EXCEPTION USING ERRCODE = 'MD422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_md_actor(p_api_key);
  PERFORM osp_private.doc_check_md_source(p_source, true);
  SELECT * INTO m FROM osp_private.doc_check_file_md x WHERE x.source_document_id = p_source;
  IF FOUND AND m.sha256 = p_sha256 AND p_repair IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'unchanged', 'md', osp_private.doc_check_md_json(m));
  END IF;
  INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes)
  VALUES (p_s3_key, '00000000-0000-0000-0000-000000000000', p_size)
  ON CONFLICT (s3_key) DO NOTHING;
  RETURN jsonb_build_object('status', 'ready', 'md', NULL);
END
$$;

-- Объект уже в хранилище: источник и право проверяются снова, прежняя строка заменяется новой (действует последняя загрузка).
-- Записи загрузки нет или она старше 50 минут (такт мог убрать объект — он берёт записи старше часа) — MD410, строки не будет.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_save(p_source uuid, p_id uuid, p_s3_key text, p_size bigint, p_sha256 text,
    p_etag text, p_api_key uuid, p_repair boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a record;
  s record;
  v_old osp_private.doc_check_file_md%ROWTYPE;
  v_new osp_private.doc_check_file_md%ROWTYPE;
  v_replaced boolean;
BEGIN
  IF p_source IS NULL OR p_id IS NULL OR coalesce(p_size, 0) NOT BETWEEN 1 AND 5242880 OR coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$'
     OR char_length(coalesce(p_etag, '')) > 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'MD422', MESSAGE = 'invalid';
  END IF;
  SELECT * INTO a FROM osp_private.doc_check_md_actor(p_api_key);
  SELECT * INTO s FROM osp_private.doc_check_md_source(p_source, true);
  SELECT * INTO v_old FROM osp_private.doc_check_file_md x WHERE x.source_document_id = p_source FOR UPDATE;
  v_replaced := FOUND;
  IF v_replaced AND v_old.sha256 = p_sha256 AND p_repair IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'unchanged', 'md', osp_private.doc_check_md_json(v_old));
  END IF;
  DELETE FROM osp_private.s3_upload_intents i
   WHERE i.s3_key = p_s3_key AND i.user_id = '00000000-0000-0000-0000-000000000000'
     AND i.created_at > clock_timestamp() - interval '50 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'MD410', MESSAGE = 'upload_expired';
  END IF;
  IF v_replaced THEN
    DELETE FROM osp_private.doc_check_file_md x WHERE x.id = v_old.id;
  END IF;
  INSERT INTO osp_private.doc_check_file_md (id, source_document_id, s3_key, size_bytes, sha256, content_etag, uploaded_by,
    api_key_id, uploaded_by_name)
  VALUES (p_id, p_source, p_s3_key, p_size, p_sha256, p_etag, a.o_user, a.o_key, a.o_name)
  RETURNING * INTO v_new;
  PERFORM osp_private.doc_check_md_history(s.o_request, CASE WHEN v_replaced THEN 'file_replaced' ELSE 'file_attached' END,
    s.o_name, v_old, v_new, a.o_name, a.o_role);
  RETURN jsonb_build_object('status', CASE WHEN v_replaced THEN 'replaced' ELSE 'created' END, 'md', osp_private.doc_check_md_json(v_new));
END
$$;

-- «Удалить» на портале — только сотрудник.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_delete(p_source uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a record;
  s record;
  v_old osp_private.doc_check_file_md%ROWTYPE;
  v_none osp_private.doc_check_file_md%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'MD403', MESSAGE = 'forbidden';
  END IF;
  SELECT * INTO a FROM osp_private.doc_check_md_actor(NULL);
  SELECT * INTO s FROM osp_private.doc_check_md_source(p_source, false);
  DELETE FROM osp_private.doc_check_file_md x WHERE x.source_document_id = p_source RETURNING x.* INTO v_old;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('deleted', false);
  END IF;
  PERFORM osp_private.doc_check_md_history(s.o_request, 'file_removed', s.o_name, v_old, v_none, a.o_name, a.o_role);
  RETURN jsonb_build_object('deleted', true);
END
$$;

REVOKE ALL ON FUNCTION osp_private.doc_check_md_cleanup() FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_is_pdf(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_json(osp_private.doc_check_file_md) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_actor(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_source(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_history(uuid, text, text, osp_private.doc_check_file_md, osp_private.doc_check_file_md, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_rows(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_begin(uuid, text, bigint, text, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_save(uuid, uuid, text, bigint, text, text, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_md_delete(uuid) FROM PUBLIC;
