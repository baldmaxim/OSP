-- После 20270416_doc_check_larix_url: колонка doc_check_requests.larix_url (text) есть, правила по строкам на месте.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
checks(n, ok, what) as (
  select 1, exists (select 1 from information_schema.columns where table_schema = 'public'
                      and table_name = 'doc_check_requests' and column_name = 'larix_url' and data_type = 'text'),
         'колонка doc_check_requests.larix_url (text)'
  union all
  select 2, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.doc_check_requests'::regclass),
         'doc_check_requests: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
