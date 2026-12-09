-- Проверка после 20270314_kp_estimate_alloc_amount.sql (распределение сметы КП / ПЗ суммой без объёма). Каждая строка —
-- «OK …» или «FAIL …». Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции. До миграции
-- отвечает FAIL, а не падает: таблица и функция ищутся через to_regclass / to_regprocedure.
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
  -- Права — табличные (столбцовых у таблицы нет): поле читается и пишется вместе со строкой по её правилам.
  select 4, exists (select 1 from pg_attribute where attrelid = to_regclass('public.kp_estimate_allocations') and attname = 'amount' and not attisdropped)
            and coalesce(has_table_privilege('authenticated', to_regclass('public.kp_estimate_allocations'), 'select'), false)
            and not coalesce(has_table_privilege('anon', to_regclass('public.kp_estimate_allocations'), 'insert'), false),
         'вошедший работает с суммой по правилам строк таблицы, гость не пишет'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
