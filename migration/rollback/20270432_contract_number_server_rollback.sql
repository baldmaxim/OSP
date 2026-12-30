-- АВАРИЙНЫЙ ОТКАТ 20270432_contract_number_server: номера договоров снова присваивает и проверяет база — это повторное применение
-- 20270431_contract_number_auto (её тело подключается ниже, поэтому запускать через psql -f из папки репозитория, а не в SQL Editor).
-- Номера договоров НЕ меняются. Счётчики подряда не уменьшаются; счётчики «КОД/ДР», «КОД/ДА», «КОД/ДУ» заполняются заново по номерам
-- реестра. ВНИМАНИЕ: вид договора и «откуда номер» пустые — прежние значения вернёт только выгрузка, снятая перед 20270432.
-- Сайт откатывать вместе с базой: новая страница вида не присылает, и всякий новый договор база сочтёт договором подряда.
-- Прежний порядок до 20270431 (номер подставляет страница) — сразу следом migration/rollback/20270431_contract_number_auto_rollback.sql.
-- Одной транзакцией, повтор безопасен. Подходит обеим базам (Supabase и Яндекса). Затем на базе Яндекса удалить запись миграции:
--   DELETE FROM osp_meta.schema_migrations WHERE name = '20270432_contract_number_server';
BEGIN;
SET LOCAL lock_timeout = '10s';
-- На базе Яндекса правила по строкам действуют и на владельца: счётчикам нужна отметка служебной операции.
SET LOCAL application_name = 'osp:internal';

\ir ../yandex/20270431_contract_number_auto.sql

-- Права ролей Supabase — как в supabase/migrations/20270431_contract_number_auto.sql; в базе Яндекса этих ролей нет.
DO $$
DECLARE
  f text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN RETURN; END IF;
  FOREACH f IN ARRAY ARRAY['contract_number_year(timestamptz)', 'contract_number_issue(uuid, text)', 'contract_kind_mark(text)',
    'contract_kind_of_request(text)', 'contract_number_note(text, uuid, text, text)', 'contracts_number_assign()', 'contracts_number_access()',
    'contract_number_counter_raise(text, integer, integer, uuid)', 'contracts_number_counter()', 'dp_conclusion_contract_create(uuid, text)',
    'doc_check_registry_doc_create(uuid, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM anon, authenticated', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.contract_number_full_key(text) FROM anon;
  FOREACH f IN ARRAY ARRAY['contract_number_full_key(text)', 'doc_check_number_key(text)', 'doc_check_number_spaced(text)', 'doc_check_number_clean(text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
