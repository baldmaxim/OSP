-- ОТКАТ 20270428_request_file_move_chat (обе базы): файл обсуждения снова не переносится, прочие функции — в вид 20270216 / 20270424.
-- Сначала возвращаются места: отправленный файл, стоящий в разделе, — в «Из обсуждения»; перенесённый туда файл раздела —
-- в «Загружаемые» / «Рабочие документы» (прежняя страница показала бы его там же). Файлы и сообщения не удаляются.
-- «.md» (только Яндекс): функция doc_check_md_history остаётся новой — прежняя писала имя файла обсуждения в «Историю».
-- Supabase — SQL Editor; база Яндекса — psql под владельцем. Отметка служебной операции (osp:internal) ставится здесь же: без неё политики
-- базы Яндекса не показали бы строки владельцу, и места файлов молча не вернулись бы.
-- Для повторной выкладки: delete from osp_meta.schema_migrations where name = '20270428_request_file_move_chat';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DROP TRIGGER IF EXISTS s3_documents_request_posted_keep ON public.s3_documents;
DROP FUNCTION IF EXISTS public.s3_documents_request_posted_keep();
ALTER TABLE public.s3_documents DISABLE TRIGGER USER;
UPDATE public.s3_documents SET doc_category = 'general' WHERE doc_category IN ('doc_check_chat_moved', 'dc_request_chat_moved');
UPDATE public.s3_documents d SET doc_category = 'doc_check_chat'
 WHERE d.owner_type = 'doc_check_request' AND d.doc_category IS DISTINCT FROM 'doc_check_chat'
   AND EXISTS (SELECT 1 FROM public.doc_check_request_comments c
               WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id)));
UPDATE public.s3_documents d SET doc_category = 'dc_request_chat'
 WHERE d.owner_type = 'dc_request' AND d.doc_category IS DISTINCT FROM 'dc_request_chat'
   AND EXISTS (SELECT 1 FROM public.dc_request_comments c
               WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id)));
ALTER TABLE public.s3_documents ENABLE TRIGGER USER;

CREATE OR REPLACE FUNCTION public.s3_documents_doc_check_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_detach boolean := TG_ARGV[0] = 'detach';
  v_owner uuid;
  v_status text;
  v_author uuid;
  v_deleted timestamptz;
  v_free constant text[] := ARRAY['file_name', 'notes', 'doc_category', 'owner_type', 'owner_id', 'updated_at'];
BEGIN
  IF auth.uid() IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- Файл обсуждения: отправленный не меняется и не удаляется никем; свой черновик (сообщение не ушло) автор убрать может.
  IF TG_OP <> 'INSERT' AND OLD.owner_type = 'doc_check_request' AND OLD.doc_category = 'doc_check_chat' THEN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Файл из обсуждения изменить нельзя: переписка хранится как есть'
        USING ERRCODE = '42501', HINT = 'doc_check_chat_file_locked';
    END IF;
    IF OLD.uploaded_by IS DISTINCT FROM auth.uid()
       OR NOT (public.osp_can('doc_check_requests', 'view') OR public.osp_can('doc_check_requests', 'edit'))
       OR NOT EXISTS (SELECT 1 FROM public.doc_check_requests r WHERE r.id = OLD.owner_id)
       OR EXISTS (SELECT 1 FROM public.doc_check_request_comments c
                  WHERE c.request_id = OLD.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', OLD.id))) THEN
      RAISE EXCEPTION 'Файл из обсуждения удалить нельзя: переписка хранится как есть'
        USING ERRCODE = '42501', HINT = 'doc_check_chat_file_locked';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.owner_type = 'doc_check_request' AND NEW.doc_category = 'doc_check_chat' THEN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Файл нельзя перенести в обсуждение — его прикладывают к сообщению'
        USING ERRCODE = '42501', HINT = 'doc_check_chat_file_locked';
    END IF;
    -- Новый файл обсуждения — кто видит раздел и заявку (как пишет сообщение); к удалённой заявке — нельзя.
    SELECT r.deleted_at INTO v_deleted FROM public.doc_check_requests r WHERE r.id = NEW.owner_id;
    IF NOT FOUND OR v_deleted IS NOT NULL
       OR NOT (public.osp_can('doc_check_requests', 'view') OR public.osp_can('doc_check_requests', 'edit')) THEN
      RAISE EXCEPTION 'Файл в обсуждение прикладывает сотрудник, который видит заявку'
        USING ERRCODE = '42501', HINT = 'doc_check_chat_file_write';
    END IF;
    NEW.uploaded_by := auth.uid();
    RETURN NEW;
  END IF;

  -- Строка файла заявки указывает на свой объект хранилища: ключ, размер, отпечаток и автор не меняются.
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - v_free) IS DISTINCT FROM (to_jsonb(OLD) - v_free) THEN
    RAISE EXCEPTION 'У файла заявки можно изменить только имя и описание' USING ERRCODE = '42501', HINT = 's3_document_immutable';
  END IF;

  IF public.osp_can('doc_check_requests', 'edit')
     OR (TG_OP = 'UPDATE' AND v_detach
         AND (NEW.doc_category, NEW.owner_type, NEW.owner_id) IS NOT DISTINCT FROM (OLD.doc_category, OLD.owner_type, OLD.owner_id)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  v_owner := CASE WHEN v_detach THEN OLD.owner_id ELSE NEW.owner_id END;
  SELECT r.status, r.created_by, r.deleted_at INTO v_status, v_author, v_deleted
  FROM public.doc_check_requests r WHERE r.id = v_owner;
  IF FOUND AND v_author = auth.uid() AND v_status = 'new' AND v_deleted IS NULL
     AND public.osp_can('doc_check_requests_create', 'edit') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Файлы этой заявки на проверку меняет сотрудник с правом правки раздела'
    USING ERRCODE = '42501', HINT = 'doc_check_file_edit';
END
$$;

-- История: прежнее тело (отметка служебной операции нужна только базе Яндекса).
CREATE OR REPLACE FUNCTION public.s3_documents_doc_check_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_part_old text;
  v_part_new text;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' AND OLD.owner_type = 'doc_check_request' THEN
    v_part_old := CASE OLD.doc_category WHEN 'doc_check_concept_agreement' THEN 'Понятийное соглашение'
                                        WHEN 'doc_check_chat' THEN 'Обсуждение' ELSE 'Загружаемые документы' END;
    v_old := jsonb_build_object('id', OLD.id, 'file_name', OLD.file_name, 'category', OLD.doc_category,
                                'size_bytes', OLD.size_bytes, 'sha256', OLD.sha256);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.owner_type = 'doc_check_request' THEN
    v_part_new := CASE NEW.doc_category WHEN 'doc_check_concept_agreement' THEN 'Понятийное соглашение'
                                        WHEN 'doc_check_chat' THEN 'Обсуждение' ELSE 'Загружаемые документы' END;
    v_new := jsonb_build_object('id', NEW.id, 'file_name', NEW.file_name, 'category', NEW.doc_category,
                                'size_bytes', NEW.size_bytes, 'sha256', NEW.sha256);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.doc_category IS DISTINCT FROM 'doc_check_chat' THEN
      PERFORM public.doc_check_history_write(NEW.owner_id, 'file_attached', 'file', NULL, v_new, v_part_new || ': ' || NEW.file_name);
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.doc_category IS DISTINCT FROM 'doc_check_chat' THEN
      PERFORM public.doc_check_history_write(OLD.owner_id, 'file_removed', 'file', v_old, NULL, v_part_old || ': ' || OLD.file_name);
    END IF;
  ELSIF (OLD.owner_type, OLD.owner_id) IS DISTINCT FROM (NEW.owner_type, NEW.owner_id) THEN
    IF v_old IS NOT NULL THEN
      PERFORM public.doc_check_history_write(OLD.owner_id, 'file_removed', 'file', v_old, NULL, v_part_old || ': ' || OLD.file_name);
    END IF;
    IF v_new IS NOT NULL THEN
      PERFORM public.doc_check_history_write(NEW.owner_id, 'file_attached', 'file', NULL, v_new, v_part_new || ': ' || NEW.file_name);
    END IF;
  ELSIF v_new IS NOT NULL THEN
    IF NEW.doc_category IS DISTINCT FROM OLD.doc_category THEN
      PERFORM public.doc_check_history_write(NEW.owner_id, 'file_moved', 'file', v_old, v_new,
                                             NEW.file_name || ': ' || v_part_old || ' → ' || v_part_new);
    END IF;
    IF NEW.file_name IS DISTINCT FROM OLD.file_name THEN
      PERFORM public.doc_check_history_write(NEW.owner_id, 'file_renamed', 'file', v_old, v_new, OLD.file_name || ' → ' || NEW.file_name);
    END IF;
    -- Содержимое строки (ключ, размер, отпечаток) вошедший сменить не может (s3_documents_doc_check_guard); если это
    -- когда-нибудь случится — в истории будет видно.
    IF (NEW.s3_key, NEW.size_bytes, NEW.sha256) IS DISTINCT FROM (OLD.s3_key, OLD.size_bytes, OLD.sha256) THEN
      PERFORM public.doc_check_history_write(NEW.owner_id, 'file_replaced', 'file', v_old, v_new, v_part_new || ': ' || NEW.file_name);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
DO $$
BEGIN
  IF to_regnamespace('osp_private') IS NOT NULL THEN
    ALTER FUNCTION public.s3_documents_doc_check_history() SET application_name = 'osp:internal';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.s3_documents_dc_chat_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_deleted timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN RETURN NEW; END IF;
    IF OLD.owner_type = 'dc_request' AND OLD.doc_category = 'dc_request_chat' THEN
      RAISE EXCEPTION 'Файл из обсуждения изменить нельзя: переписка хранится как есть'
        USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
    END IF;
    RAISE EXCEPTION 'Файл нельзя перенести в обсуждение — его прикладывают к сообщению'
      USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Прикладывает тот, кто видит раздел и заявку, — как пишет сообщение; к удалённой заявке — нельзя.
    SELECT r.deleted_at INTO v_deleted FROM public.dc_requests r WHERE r.id = NEW.owner_id;
    IF NOT FOUND OR v_deleted IS NOT NULL
       OR (v_uid IS NOT NULL AND NOT (public.osp_can('dc_requests', 'view') AND public.dc_request_in_scope(NEW.owner_id))) THEN
      RAISE EXCEPTION 'Файл в обсуждение прикладывает сотрудник, который видит заявку'
        USING ERRCODE = '42501', HINT = 'dc_request_chat_file_write';
    END IF;
    IF v_uid IS NOT NULL THEN NEW.uploaded_by := v_uid; END IF;
    RETURN NEW;
  END IF;

  -- Удаление. Заявку удалили насовсем (переписка ушла с ней): её файлы убирает администратор или служебная операция.
  PERFORM pg_advisory_xact_lock(hashtextextended('dc_request_chat:' || OLD.id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.dc_requests r WHERE r.id = OLD.owner_id) THEN
    IF v_uid IS NULL OR public.is_admin() THEN RETURN OLD; END IF;
  -- Свой неотправленный файл автор убрать может (у ключа API автора нет — файлы без автора). Раздел и охват проверяются до поиска
  -- сообщения: кому переписка не видна, тот не увидел бы, что файл отправлен.
  ELSIF OLD.uploaded_by IS NOT DISTINCT FROM v_uid
        AND (v_uid IS NULL OR (public.osp_can('dc_requests', 'view') AND public.dc_request_in_scope(OLD.owner_id)))
        AND NOT EXISTS (SELECT 1 FROM public.dc_request_comments c
                        WHERE c.request_id = OLD.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', OLD.id))) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Файл из обсуждения удалить нельзя: переписка хранится как есть'
    USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
END
$$;

COMMIT;
