-- ОТКАТ 20270427_dc_request_notes_to_talk (обе базы): сообщения «Примечание» убираются, правила чтения и триггеры — прежние.
-- Колонку dc_requests.notes откат не меняет, и повторное применение миграции переносит нынешние тексты заново. Автор и время тогда
-- снова берутся из истории: у правки без записи в ней (внешняя программа) автор будет неизвестен.
-- ВНИМАНИЕ: теряются тексты, которых в поле уже нет, — примечание, очищенное после миграции, остаётся только в сообщении, а откат
-- его удаляет. Перед откатом снимите такие сообщения выгрузкой (в базе Яндекса — сначала set application_name = 'osp:internal'):
--   select c.request_id, c.author_name, c.created_at, c.body
--   from public.dc_request_comments c join public.dc_requests r on r.id = c.request_id
--   where c.is_note and c.body is distinct from r.notes;
-- Выполнять ДО отката 20270424. Supabase — SQL Editor; база Яндекса — psql под владельцем.
-- Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270427_dc_request_notes_to_talk';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';   -- база Яндекса: строки видны и удаляются только служебной операции

DROP TRIGGER IF EXISTS dc_requests_note_mirror_insert ON public.dc_requests;
DROP TRIGGER IF EXISTS dc_requests_note_mirror_update ON public.dc_requests;
DROP TRIGGER IF EXISTS dc_request_comments_note_insert ON public.dc_request_comments;
DROP TRIGGER IF EXISTS dc_request_comments_note_update ON public.dc_request_comments;
DROP TRIGGER IF EXISTS dc_request_comments_note_delete ON public.dc_request_comments;

-- Правила чтения — прежний текст из копии, сделанной миграцией; только там, где условие ещё стоит.
DO $note_rules$
DECLARE
  r record;
BEGIN
  IF to_regclass('osp_private.policy_backup_20270427') IS NULL THEN RETURN; END IF;
  FOR r IN
    SELECT b.table_name, b.policy_name, b.qual
    FROM osp_private.policy_backup_20270427 b
    JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = b.table_name AND p.policyname = b.policy_name
    WHERE position(CASE b.table_name WHEN 'dc_request_comments' THEN 'is_note' ELSE '''notes''' END in p.qual) > 0
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policy_name, r.table_name, r.qual);
  END LOOP;
END
$note_rules$;
DROP TABLE IF EXISTS osp_private.policy_backup_20270427;

DO $note_rows$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'dc_request_comments' AND column_name = 'is_note') THEN
    DELETE FROM public.dc_request_comments WHERE is_note;
  END IF;
END
$note_rows$;

-- Триггеры 20270424 — снова на все сообщения (их условие держит колонку).
DROP TRIGGER IF EXISTS dc_request_comments_stamp ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_stamp
  BEFORE INSERT ON public.dc_request_comments
  FOR EACH ROW EXECUTE FUNCTION public.dc_request_comments_stamp();
DROP TRIGGER IF EXISTS dc_request_comments_keep ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_keep
  BEFORE DELETE ON public.dc_request_comments
  FOR EACH ROW EXECUTE FUNCTION public.dc_request_comments_keep();

DROP INDEX IF EXISTS public.dc_request_comments_note_idx;
ALTER TABLE public.dc_request_comments DROP CONSTRAINT IF EXISTS dc_request_comments_note_check;
ALTER TABLE public.dc_request_comments DROP CONSTRAINT IF EXISTS dc_request_comments_body_check;
ALTER TABLE public.dc_request_comments ADD CONSTRAINT dc_request_comments_body_check
  CHECK (char_length(body) <= 4000 AND (char_length(body) >= 1 OR jsonb_array_length(attachments) > 0));
ALTER TABLE public.dc_request_comments DROP COLUMN IF EXISTS is_note;

DROP FUNCTION IF EXISTS public.dc_requests_note_mirror();
DROP FUNCTION IF EXISTS public.dc_request_comments_note_guard();

COMMIT;
