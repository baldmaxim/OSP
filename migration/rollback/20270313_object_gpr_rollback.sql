-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270313_object_gpr.sql (база Яндекса): вкладка «ГПР» карточки объекта перестаёт работать —
-- функции записи и чтения состояния договоров убраны (шлюз ответит, что функции нет), правила чтения таблиц сняты (остаётся
-- только пропуск служебных функций, строк вошедшему не видно), записи о ролях правил убраны.
-- Данные НЕ удаляются: редакции, строки, листы, договоры и этапы остаются в таблицах — повторное применение миграции продолжит
-- с ними. Полное удаление данных — только решением владельца, отдельным запросом. После отката вкладка выглядит пустой («График ДГП
-- не добавлен»), хотя данные на месте: строк никому не видно, пока миграция не применена снова.
-- Для повторной выкладки через migrate.sh удалите запись миграции (иначе она будет считаться применённой; как у других откатов
-- строка в osp_meta.schema_migrations остаётся):
--   delete from osp_meta.schema_migrations where name = '20270313_object_gpr';
-- Сам файл миграции при повторном применении безопасен и после отката (всё создаётся заново или заменяется, данные не затрагиваются).
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS gpr_revisions_read ON public.gpr_revisions;
DROP POLICY IF EXISTS gpr_revision_sheets_read ON public.gpr_revision_sheets;
DROP POLICY IF EXISTS gpr_rows_read ON public.gpr_rows;
DROP POLICY IF EXISTS gpr_contracts_read ON public.gpr_contracts;
DROP POLICY IF EXISTS gpr_stages_read ON public.gpr_stages;
DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public' AND policy_name IN
  ('gpr_revisions_read', 'gpr_revision_sheets_read', 'gpr_rows_read', 'gpr_contracts_read', 'gpr_stages_read');

-- Функции ГПР по именам (все перегрузки): семь в public и помощники в закрытой схеме.
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
           WHERE p.pronamespace IN ('public'::regnamespace, 'osp_private'::regnamespace) AND p.proname LIKE 'gpr\_%'
           ORDER BY p.pronamespace = 'public'::regnamespace DESC, p.proname
  LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || f.sig;
  END LOOP;
END
$$;

COMMIT;
