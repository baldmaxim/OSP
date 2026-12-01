-- Проверка после 20270309_kp_estimate_row_details.sql (состав строки сметы КП / ПЗ). Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции. До миграции отвечает FAIL, а не
-- падает: таблица ищется через to_regclass.
with checks(n, ok, what) as (
  select 1, exists (select 1 from pg_attribute where attrelid = to_regclass('public.kp_estimate_rows') and attname = 'details'
                      and not attisdropped and atttypid = 'jsonb'::regtype and not attnotnull),
         'у строк сметы есть необязательное поле состава details (jsonb)'
  union all
  select 2, exists (select 1 from pg_constraint where conrelid = to_regclass('public.kp_estimate_rows')
                      and conname = 'kp_estimate_rows_details_check' and pg_get_constraintdef(oid) like '%jsonb_typeof(details)%array%'),
         'состав — только список (или пусто)'
  union all
  -- Права — табличные (столбцовых у таблицы нет): поле читается вместе со строкой по её правилам.
  select 3, exists (select 1 from pg_attribute where attrelid = to_regclass('public.kp_estimate_rows') and attname = 'details' and not attisdropped)
            and coalesce(has_table_privilege('authenticated', to_regclass('public.kp_estimate_rows'), 'select'), false)
            and not coalesce(has_table_privilege('anon', to_regclass('public.kp_estimate_rows'), 'insert'), false),
         'вошедший читает состав по правилам строк таблицы, гость не пишет'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
