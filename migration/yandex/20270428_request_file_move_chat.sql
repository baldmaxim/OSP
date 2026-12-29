-- Файлы заявок ДП/ДС и заявок на ДС: перенос из любого раздела в любой, включая «Из обсуждения» (решение владельца 2026-12-29).
--  1. Отправленный в обсуждении файл можно перенести в раздел «Документов» и обратно: меняется только категория строки, в сообщении файл
--     остаётся. Право — как у прочих файлов заявки; у заявок на ДС — ещё и охват по объектам. Раньше такую правку запрещали
--     s3_documents_doc_check_guard и s3_documents_dc_chat_guard; всё прочее они запрещают по-прежнему.
--  2. Файл раздела, перенесённый в «Из обсуждения», в переписку не попадает и остаётся обычным файлом: его категория —
--     doc_check_chat_moved / dc_request_chat_moved. Своя, а не категория обсуждения: ту без сообщения имеет только черновик вложения.
--  3. Отправленный файл не удаляется и не уходит к другому владельцу, в каком бы разделе ни стоял (новый триггер
--     s3_documents_request_posted_keep): иначе сообщение осталось бы без файла. Имя в разделе менять можно — снимок в сообщении прежний.
--  4. «История» заявок на ДС не называет файл обсуждения, когда к нему прикладывают «.md»: её читает весь раздел, а обсуждение — только
--     свои объекты (osp_private.doc_check_md_history, 20270425).
-- Тела функций — прежние, добавленное отмечено «20270428». Данные не меняются, повтор безопасен. Блокировка s3_documents — короткая
-- (новый триггер): применять в нерабочее время. Для Supabase — supabase/migrations/20270428_request_file_move_chat.sql.
-- Проверка — 20270428_request_file_move_chat.check.sql, откат — migration/rollback.

-- ── 1. Заявки ДП/ДС ──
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
  v_move boolean := false;
  v_free constant text[] := ARRAY['file_name', 'notes', 'doc_category', 'owner_type', 'owner_id', 'updated_at'];
BEGIN
  IF auth.uid() IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- Отправленный файл переносят между «Из обсуждения» и разделами (20270428): меняется только категория, в сообщении файл остаётся.
  -- Право — ниже, как у прочих файлов заявки.
  IF TG_OP = 'UPDATE' THEN
    v_move := coalesce(OLD.owner_type = 'doc_check_request'
      AND NEW.doc_category IS DISTINCT FROM OLD.doc_category
      AND (to_jsonb(NEW) - ARRAY['doc_category', 'updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['doc_category', 'updated_at'])
      AND CASE WHEN OLD.doc_category = 'doc_check_chat' THEN NEW.doc_category IN ('general', 'doc_check_concept_agreement')
               ELSE NEW.doc_category = 'doc_check_chat' END
      AND EXISTS (SELECT 1 FROM public.doc_check_request_comments c
                  WHERE c.request_id = OLD.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', OLD.id))), false);
  END IF;

  -- Файл обсуждения: отправленный не меняется и не удаляется никем; свой черновик (сообщение не ушло) автор убрать может.
  IF NOT v_move AND TG_OP <> 'INSERT' AND OLD.owner_type = 'doc_check_request' AND OLD.doc_category = 'doc_check_chat' THEN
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
  IF NOT v_move AND TG_OP <> 'DELETE' AND NEW.owner_type = 'doc_check_request' AND NEW.doc_category = 'doc_check_chat' THEN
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
                                        WHEN 'doc_check_chat_moved' THEN 'Из обсуждения'
                                        WHEN 'doc_check_chat' THEN 'Обсуждение' ELSE 'Загружаемые документы' END;
    v_old := jsonb_build_object('id', OLD.id, 'file_name', OLD.file_name, 'category', OLD.doc_category,
                                'size_bytes', OLD.size_bytes, 'sha256', OLD.sha256);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.owner_type = 'doc_check_request' THEN
    v_part_new := CASE NEW.doc_category WHEN 'doc_check_concept_agreement' THEN 'Понятийное соглашение'
                                        WHEN 'doc_check_chat_moved' THEN 'Из обсуждения'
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

-- ── 2. Заявки на ДС ──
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
    -- Отправленный файл переносят между «Из обсуждения» и разделами (20270428): меняется только категория, в сообщении файл остаётся.
    -- Право — правка раздела и заявка в своём охвате; у ключа API такого действия нет.
    IF v_uid IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['doc_category', 'updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['doc_category', 'updated_at'])
       AND (CASE WHEN OLD.doc_category = 'dc_request_chat' THEN NEW.doc_category IN ('general', 'check_report', 'final')
                 ELSE NEW.doc_category = 'dc_request_chat' END)
       AND public.osp_can('dc_requests', 'edit') AND public.dc_request_in_scope(OLD.owner_id)
       AND EXISTS (SELECT 1 FROM public.dc_request_comments c
                   WHERE c.request_id = OLD.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', OLD.id))) THEN
      RETURN NEW;
    END IF;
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

-- ── 3. Отправленный файл в разделе «Документов» ──
CREATE OR REPLACE FUNCTION public.s3_documents_request_posted_keep() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_file jsonb := jsonb_build_array(jsonb_build_object('id', OLD.id));
  v_place constant text[] := ARRAY['file_name', 'notes', 'doc_category', 'version_group_id', 'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - v_place) IS NOT DISTINCT FROM (to_jsonb(OLD) - v_place) THEN RETURN NEW; END IF;
  -- Служебные операции с файлами заявок ДП/ДС идут без вошедшего, как и у s3_documents_doc_check_guard.
  IF (OLD.owner_type = 'doc_check_request' AND auth.uid() IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.doc_check_request_comments c WHERE c.request_id = OLD.owner_id AND c.attachments @> v_file))
     OR (OLD.owner_type = 'dc_request'
         AND EXISTS (SELECT 1 FROM public.dc_request_comments c WHERE c.request_id = OLD.owner_id AND c.attachments @> v_file)) THEN
    RAISE EXCEPTION 'Файл отправлен в обсуждении — удалить или заменить его нельзя: переписка хранится как есть'
      USING ERRCODE = '42501', HINT = 'request_file_posted';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS s3_documents_request_posted_keep ON public.s3_documents;
CREATE TRIGGER s3_documents_request_posted_keep
  BEFORE UPDATE OR DELETE ON public.s3_documents
  FOR EACH ROW WHEN (OLD.owner_type IN ('doc_check_request', 'dc_request')
                     AND OLD.doc_category IS DISTINCT FROM 'doc_check_chat' AND OLD.doc_category IS DISTINCT FROM 'dc_request_chat')
  EXECUTE FUNCTION public.s3_documents_request_posted_keep();

-- ── 4. «.md» к файлу обсуждения заявки на ДС ──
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
    VALUES (p_request, p_event, 'file_md', v_old, v_new, 'Текст .md: ' || CASE WHEN EXISTS (
        SELECT 1 FROM public.s3_documents s WHERE s.id = coalesce(p_new.source_document_id, p_old.source_document_id)
          AND s.doc_category = 'dc_request_chat') THEN 'файл из обсуждения' ELSE p_pdf_name END, now(), p_role, p_actor);
    RETURN;
  END IF;
  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (p_request, p_event, 'file_md', v_old, v_new, 'Текст .md: ' || p_pdf_name, now(), p_role, p_actor);
END
$$;

REVOKE ALL ON FUNCTION public.s3_documents_request_posted_keep() FROM PUBLIC;
