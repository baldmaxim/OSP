-- После 20270309_kp_estimate_row_details: состав строки сметы КП / ПЗ. Строки «OK …» / «FAIL …»; выполняется в транзакции
-- миграции (migrate.sh), с отметкой служебной операции.
with checks(n, ok, what) as (
  select 1, exists (select 1 from pg_attribute where attrelid = to_regclass('public.kp_estimate_rows') and attname = 'details'
                      and not attisdropped and atttypid = 'jsonb'::regtype and not attnotnull),
         'у строк сметы есть необязательное поле состава details (jsonb)'
  union all
  select 2, exists (select 1 from pg_constraint where conrelid = to_regclass('public.kp_estimate_rows')
                      and conname = 'kp_estimate_rows_details_check' and pg_get_constraintdef(oid) like '%jsonb_typeof(details)%array%'),
         'состав — только список (или пусто)'
  union all
  select 3, coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.kp_estimate_rows')), false),
         'правила строк таблицы по-прежнему включены и действуют на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
