-- ОТКАТ 20270425_request_file_md (только Яндекс): «.md» снова только к PDF заявок ДП/ДС.
-- Возвращает ограничение ключа объекта и три функции в вид 20270411_doc_check_file_md и убирает request_md_is_text. Приложенные к
-- нетекстовым файлам ДП/ДС .md остаются. ОТКАЗЫВАЕТ, ничего не меняя, если есть .md у заявок на ДС: сначала решение владельца.
-- Новая сборка osp-api после отката работает: загрузка к не-PDF — отказ 409, к файлам заявок на ДС — 503.
-- Запись в osp_meta.schema_migrations не трогает: для повторной выкладки
--   delete from osp_meta.schema_migrations where name = '20270425_request_file_md';
-- Повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_private.doc_check_file_md IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат .md заявок требует служебного пропуска';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.doc_check_file_md m WHERE m.s3_key LIKE 'dc-requests/%') THEN
    RAISE EXCEPTION 'Откат запрещён: есть тексты .md у заявок на ДС; данные не удаляются';
  END IF;
END
$$;
ALTER TABLE osp_private.doc_check_file_md DROP CONSTRAINT IF EXISTS doc_check_file_md_s3_key_check;
ALTER TABLE osp_private.doc_check_file_md ADD CONSTRAINT doc_check_file_md_s3_key_check CHECK (
  s3_key ~ '^doc-check-requests/[0-9a-f-]{36}/md/[0-9a-f-]{36}/[0-9a-f-]{36}\.md$'
  AND right(s3_key, 76) = source_document_id::text || '/' || id::text || '.md');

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

DROP FUNCTION IF EXISTS osp_private.request_md_is_text(text, text);
COMMIT;
