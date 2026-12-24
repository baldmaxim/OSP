-- ОТКАТ 20270415_tender_proposal_marks (только Яндекс): таблицы цветов шапок «Сводных КП» и её триггера нет.
-- ВНИМАНИЕ: все отмеченные сотрудниками цвета ТЕРЯЮТСЯ; нужны — сначала выгрузить:
--   set application_name = 'osp:internal'; select * from public.tender_proposal_marks;
-- Другие таблицы не меняются. Код портала без таблицы работает: шапки без цвета, выбора нет; откат кода не нужен.
-- Строка миграции в osp_meta.schema_migrations остаётся (как у других откатов). Для повторной выкладки:
--   delete from osp_meta.schema_migrations where name = '20270415_tender_proposal_marks';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TABLE IF EXISTS public.tender_proposal_marks;
DROP FUNCTION IF EXISTS public.tender_proposal_marks_touch();

DO $$
BEGIN
  IF to_regclass('osp_meta.policy_roles') IS NOT NULL THEN
    DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public' AND table_name = 'tender_proposal_marks';
  END IF;
END
$$;

COMMIT;
