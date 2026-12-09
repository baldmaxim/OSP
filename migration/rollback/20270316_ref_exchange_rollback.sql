-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270316_ref_exchange.sql (база Яндекса): обмен справочников перестаёт работать — функции записи,
-- отмены и привязки файла убраны вместе с помощниками (шлюз ответит, что функции нет), правило чтения журнала снято (остаётся
-- только пропуск служебных функций, строк вошедшему не видно), запись о ролях этого правила убрана.
-- Данные НЕ удаляются: журнал загрузок и строки загрузок остаются в таблицах, записанные справочниками данные — тоже; повторное
-- применение миграции продолжит с ними (отмена прежних загрузок снова станет возможна). Полное удаление — только решением
-- владельца, отдельным запросом.
-- Правило чтения файлов (s3_documents.portal_employee_all) возвращается к тексту до миграции из osp_private.policy_backup_20270316 —
-- только если файлов книг обмена (owner_type general, doc_category ref_exchange) в базе нет: иначе прежнее правило («общие файлы с
-- незнакомой категорией видны всем сотрудникам») открыло бы их всем, поэтому правило остаётся как есть (ветка «только
-- администратор» вреда не делает), об этом — уведомление.
-- Для повторной выкладки через migrate.sh удалите запись миграции (иначе она будет считаться применённой; как у других откатов
-- строка в osp_meta.schema_migrations остаётся):
--   delete from osp_meta.schema_migrations where name = '20270316_ref_exchange';
-- Сам файл миграции при повторном применении безопасен и после отката (всё создаётся заново или заменяется, данные не затрагиваются).
-- Отметка служебной операции нужна: под FORCE RLS без неё копия правила и строки файлов читаются пустыми (как в откате 20270120).
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

DROP POLICY IF EXISTS ref_exchange_imports_read ON public.ref_exchange_imports;
DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public' AND table_name = 'ref_exchange_imports' AND policy_name = 'ref_exchange_imports_read';

-- Функции обмена по именам (все перегрузки): три в public и помощники в закрытой схеме.
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
           WHERE (p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ref\_exchange\_%')
              OR (p.pronamespace = 'osp_private'::regnamespace AND p.proname LIKE 'rx\_%')
           ORDER BY p.pronamespace = 'public'::regnamespace DESC, p.proname
  LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || f.sig;
  END LOOP;
END
$$;

DO $$
DECLARE
  v_qual text;
BEGIN
  SELECT b.qual INTO v_qual FROM osp_private.policy_backup_20270316 b WHERE b.table_name = 's3_documents' AND b.policy_name = 'portal_employee_all';
  IF v_qual IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.s3_documents d WHERE d.owner_type = 'general' AND d.doc_category = 'ref_exchange') THEN
    RAISE NOTICE 's3_documents: файлы книг обмена остались в базе — правило portal_employee_all не возвращено (иначе они стали бы видны всем сотрудникам)';
    RETURN;
  END IF;
  EXECUTE format('ALTER POLICY portal_employee_all ON public.s3_documents USING (%s)', v_qual);
END
$$;

COMMIT;
