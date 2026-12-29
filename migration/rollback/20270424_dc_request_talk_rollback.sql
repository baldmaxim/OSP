-- АВАРИЙНЫЙ ОТКАТ 20270424_dc_request_talk (обе базы): обсуждение заявок на ДС закрывается, данные остаются.
--   • писать нельзя никому, и ключу API: правило вставки сообщений убирается, а триггер отметки теперь отвечает отказом (без него
--     служебный ключ писал бы от чужого имени); прежние сообщения остаются в таблице, читать их можно, удаляются — только вместе с
--     заявкой и только администратором;
--   • файлы: защита снимается — файл обсуждения становится обычным файлом заявки, его меняет и удаляет право правки раздела.
--     Прежняя страница показывает такие файлы среди документов заявки;
--   • «прочитано»: функции убираются, таблица с отметками остаётся;
--   • база Яндекса: правило чтения файлов возвращается к прежнему тексту, только если файлов обсуждения в базе нет — иначе они
--     стали бы видны и тем, чей охват их не включает (об этом — уведомление). Функции охвата остаются: на них держатся правила.
-- Supabase — SQL Editor; база Яндекса — psql под владельцем с отметкой служебной операции (application_name = 'osp:internal').
-- Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270424_dc_request_talk';
-- Одной транзакцией, повтор безопасен. Повторное применение миграции возвращает всё, прежние сообщения и отметки продолжают действовать.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS dc_request_comments_insert ON public.dc_request_comments;
DROP TRIGGER IF EXISTS dc_request_comments_history ON public.dc_request_comments;
DROP TRIGGER IF EXISTS s3_documents_dc_chat_attach ON public.s3_documents;
DROP TRIGGER IF EXISTS s3_documents_dc_chat_change ON public.s3_documents;
DROP TRIGGER IF EXISTS s3_documents_dc_chat_detach ON public.s3_documents;

CREATE OR REPLACE FUNCTION public.dc_request_comments_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Обсуждение заявок на ДС закрыто' USING ERRCODE = '42501', HINT = 'dc_request_talk_closed';
END
$$;
DROP FUNCTION IF EXISTS public.dc_request_comments_history();
DROP FUNCTION IF EXISTS public.s3_documents_dc_chat_guard();
DROP FUNCTION IF EXISTS public.dc_request_talk_state(bigint, jsonb);
DROP FUNCTION IF EXISTS public.dc_request_talk_mark(uuid, bigint);
DROP FUNCTION IF EXISTS public.dc_request_talk_since(uuid);
DROP FUNCTION IF EXISTS public.dc_request_talk_clean(jsonb, bigint);

DO $$
DECLARE
  v_qual text;
BEGIN
  IF to_regclass('osp_private.policy_backup_20270424') IS NULL THEN RETURN; END IF;   -- Supabase: правило не менялось
  EXECUTE $q$SELECT b.qual FROM osp_private.policy_backup_20270424 b
             WHERE b.table_name = 's3_documents' AND b.policy_name = 'portal_employee_all'$q$ INTO v_qual;
  IF v_qual IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.s3_documents d WHERE d.owner_type = 'dc_request' AND d.doc_category = 'dc_request_chat') THEN
    RAISE NOTICE 's3_documents: файлы обсуждения остались в базе — правило portal_employee_all не возвращено (иначе они стали бы видны вне охвата)';
    RETURN;
  END IF;
  EXECUTE format('ALTER POLICY portal_employee_all ON public.s3_documents USING (%s)', v_qual);
END
$$;

COMMIT;
