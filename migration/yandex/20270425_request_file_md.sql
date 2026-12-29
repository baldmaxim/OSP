-- «.md» (распознанный текст) — ко всем нетекстовым файлам обеих досок заявок (решение владельца 29.12.2026; только база Яндекса, как
-- 20270411_doc_check_file_md). Раньше — только к PDF заявок на проверку ДП/ДС.
--
--   1. Какие файлы. Нельзя — к текстовым: md, txt, log, csv, rtf, Word, odt, html, xml, json (osp_private.request_md_is_text: по
--      расширению, без него — по типу). PDF можно всегда, как раньше. Код отказа прежний — not_pdf: его знает работающий сервер.
--   2. Заявки на ДС (s3_documents.owner_type = 'dc_request') — та же закрытая таблица osp_private.doc_check_file_md и те же функции:
--      прикладывает и убирает правка раздела «Заявки на ДС» (как у самих файлов), заявка не удалена; ключ выгрузки doc_review к ним не
--      допущен. Файл обсуждения (dc_request_chat, 20270424) — только отправленный; без той миграции таких файлов нет.
--   3. Ключ объекта — dc-requests/<заявка>/md/<ID файла>/<ID .md>.md; история — dc_request_audit_log, поле file_md.
-- Меняются одно ограничение таблицы и три функции; строки не меняются. Повтор безопасен. Нужна 20270411. Проверка —
-- 20270425_request_file_md.check.sql, откат — migration/rollback (отказывает, если есть .md у заявок на ДС).

-- ── 1. Текстовые файлы ───────────────────────────────────────────────────────────────────────────────────
-- Тот же перечень — на странице: canHaveMd в src/utils/fileMd.js.
CREATE OR REPLACE FUNCTION osp_private.request_md_is_text(p_mime text, p_name text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN coalesce(p_name, '') ~ '\.[^.\s/]{1,10}$'
    THEN p_name ~* '\.(md|markdown|txt|text|log|csv|tsv|rtf|doc|docx|docm|dot|dotx|odt|html|htm|xml|json)$'
    ELSE coalesce(lower(p_mime) ~ '^(text/|application/(rtf|msword|json|xml|vnd\.openxmlformats-officedocument\.wordprocessingml\.|vnd\.oasis\.opendocument\.text))', false)
  END
$$;
REVOKE ALL ON FUNCTION osp_private.request_md_is_text(text, text) FROM PUBLIC;

-- ── 2. Каталог объекта ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE osp_private.doc_check_file_md DROP CONSTRAINT IF EXISTS doc_check_file_md_s3_key_check;
ALTER TABLE osp_private.doc_check_file_md ADD CONSTRAINT doc_check_file_md_s3_key_check CHECK (
  (s3_key ~ '^doc-check-requests/[0-9a-f-]{36}/md/[0-9a-f-]{36}/[0-9a-f-]{36}\.md$'
   OR s3_key ~ '^dc-requests/[0-9a-f-]{36}/md/[0-9a-f-]{36}/[0-9a-f-]{36}\.md$')
  AND right(s3_key, 76) = source_document_id::text || '/' || id::text || '.md');
COMMENT ON TABLE osp_private.doc_check_file_md IS
  'Распознанный текст (.md) файла заявки на проверку ДП/ДС или заявки на ДС: не больше одного на файл; закрытая схема, только служебные функции osp-api';
COMMENT ON COLUMN osp_private.doc_check_file_md.source_document_id IS 'Файл заявки (s3_documents), кроме текстовых; .md удаляется вместе с ним';
COMMENT ON COLUMN osp_private.doc_check_file_md.s3_key IS 'Ключ объекта: doc-check-requests/ или dc-requests/<заявка>/md/<ID файла>/<ID .md>.md';

-- ── 3. Источник, начало загрузки, история ────────────────────────────────────────────────────────────────
-- Файл и его заявка под блокировкой (как в 20270411). p_write — загрузка: не текстовый, не черновик обсуждения, заявка не удалена.
-- Право — то же, что у файлов заявки: ДП/ДС — правка раздела либо автор своей заявки в «Новых» с правом создания; ДС — правка раздела.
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
  v_may boolean;
BEGIN
  SELECT * INTO d FROM public.s3_documents x WHERE x.id = p_source FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
  END IF;
  IF d.owner_type = 'contract' THEN
    RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'not_request_file';
  END IF;
  IF d.owner_type = 'dc_request' AND auth.uid() IS NOT NULL THEN
    SELECT r.deleted_at INTO v_deleted FROM public.dc_requests r WHERE r.id = d.owner_id FOR SHARE;
  ELSIF d.owner_type = 'doc_check_request' THEN
    SELECT r.status, r.created_by, r.deleted_at INTO v_status, v_author, v_deleted
    FROM public.doc_check_requests r WHERE r.id = d.owner_id FOR SHARE;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
  END IF;
  IF p_write THEN
    IF d.doc_category = 'doc_check_chat' AND NOT EXISTS (SELECT 1 FROM public.doc_check_request_comments c
         WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id))) THEN
      RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
    END IF;
    -- Вложенным условием: таблицы сообщений без 20270424 нет, а в одном выражении с проверкой категории она нужна сразу.
    IF d.doc_category = 'dc_request_chat' THEN
      IF NOT EXISTS (SELECT 1 FROM public.dc_request_comments c
           WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id))) THEN
        RAISE EXCEPTION USING ERRCODE = 'MD404', MESSAGE = 'not_found';
      END IF;
    END IF;
    IF NOT osp_private.doc_check_md_is_pdf(d.mime_type, d.file_name) AND osp_private.request_md_is_text(d.mime_type, d.file_name) THEN
      RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'not_pdf';
    END IF;
    IF v_deleted IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MD409', MESSAGE = 'request_deleted';
    END IF;
  END IF;
  IF d.owner_type = 'dc_request' THEN
    v_may := public.osp_can('dc_requests', 'edit');
  ELSE
    v_may := auth.uid() IS NULL OR coalesce(public.osp_can('doc_check_requests', 'edit'), false)
      OR (v_author = auth.uid() AND v_status = 'new' AND v_deleted IS NULL AND public.osp_can('doc_check_requests_create', 'edit'));
  END IF;
  IF v_may IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'MD403', MESSAGE = 'forbidden';
  END IF;
  o_request := d.owner_id;
  o_name := d.file_name;
END
$$;

-- Перед загрузкой в хранилище — как в 20270411, но каталог ключа — по виду заявки.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_begin(p_source uuid, p_s3_key text, p_size bigint, p_sha256 text,
    p_api_key uuid, p_repair boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  m osp_private.doc_check_file_md%ROWTYPE;
  s record;
BEGIN
  IF p_source IS NULL OR coalesce(p_size, 0) NOT BETWEEN 1 AND 5242880 OR coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_s3_key, '') !~ ('^(doc-check|dc)-requests/[0-9a-f-]{36}/md/' || p_source::text || '/[0-9a-f-]{36}\.md$') THEN
    RAISE EXCEPTION USING ERRCODE = 'MD422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_md_actor(p_api_key);
  SELECT * INTO s FROM osp_private.doc_check_md_source(p_source, true);
  -- Каталог — своего вида заявки и самой заявки.
  IF p_s3_key IS DISTINCT FROM (SELECT CASE d.owner_type WHEN 'dc_request' THEN 'dc-requests/' ELSE 'doc-check-requests/' END
       || s.o_request::text || '/md/' || p_source::text || '/' || right(p_s3_key, 39) FROM public.s3_documents d WHERE d.id = p_source) THEN
    RAISE EXCEPTION USING ERRCODE = 'MD422', MESSAGE = 'invalid';
  END IF;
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

-- История — журнал своего вида заявки.
CREATE OR REPLACE FUNCTION osp_private.doc_check_md_history(p_request uuid, p_event text, p_pdf_name text,
    p_old osp_private.doc_check_file_md, p_new osp_private.doc_check_file_md, p_actor text, p_role text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_old jsonb := CASE WHEN p_old.id IS NULL THEN NULL ELSE jsonb_build_object('id', p_old.id, 'size_bytes', p_old.size_bytes,
    'sha256', p_old.sha256, 'source_id', p_old.source_document_id) END;
  v_new jsonb := CASE WHEN p_new.id IS NULL THEN NULL ELSE jsonb_build_object('id', p_new.id, 'size_bytes', p_new.size_bytes,
    'sha256', p_new.sha256, 'source_id', p_new.source_document_id) END;
BEGIN
  IF EXISTS (SELECT 1 FROM public.s3_documents s
             WHERE s.id = coalesce(p_new.source_document_id, p_old.source_document_id) AND s.owner_type = 'dc_request') THEN
    INSERT INTO public.dc_request_audit_log
      (dc_request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
    VALUES (p_request, p_event, 'file_md', v_old, v_new, 'Текст .md: ' || p_pdf_name, now(), p_role, p_actor);
    RETURN;
  END IF;
  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (p_request, p_event, 'file_md', v_old, v_new, 'Текст .md: ' || p_pdf_name, now(), p_role, p_actor);
END
$$;
