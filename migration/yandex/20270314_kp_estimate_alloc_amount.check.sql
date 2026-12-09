-- После 20270314_kp_estimate_alloc_amount: распределение суммой без объёма. Строки «OK …» / «FAIL …»; выполняется в
-- транзакции миграции (migrate.sh), с отметкой служебной операции.
with checks(n, ok, what) as (
  select 1, exists (select 1 from pg_attribute where attrelid = to_regclass('public.kp_estimate_allocations') and attname = 'amount'
                      and not attisdropped and atttypid = 'numeric'::regtype and not attnotnull),
         'у распределений есть необязательное поле суммы amount (numeric)'
  union all
  select 2, exists (select 1 from pg_constraint where conrelid = to_regclass('public.kp_estimate_allocations')
                      and conname = 'kp_estimate_allocations_amount_check' and pg_get_constraintdef(oid) like '%amount >= %0%'),
         'сумма — не меньше нуля (или пусто)'
  union all
  select 3, coalesce((select pg_get_functiondef(p.oid) like '%''contract_qty'', ''note'', ''amount''%'
                        from pg_proc p where p.oid = to_regprocedure('public.kp_estimate_log_write()')), false),
         'история распределений пишет и изменение суммы'
  union all
  select 4, (select count(*) from pg_trigger where tgrelid = to_regclass('public.kp_estimate_allocations') and not tgisinternal
               and tgname in ('kp_estimate_allocations_log', 'kp_estimate_allocations_touch')) = 2,
         'триггеры истории и версии распределений на месте'
  union all
  select 5, coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.kp_estimate_allocations')), false),
         'правила строк таблицы по-прежнему включены и действуют на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
