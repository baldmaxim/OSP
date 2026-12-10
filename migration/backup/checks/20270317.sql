-- Проверка после 20270317_counterparty_status_inactive.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: значения ENUM читаются из каталога, число «Неактивных» — query_to_xml и только если
-- значение уже есть (иначе сравнение с 'inactive' падало бы ошибкой 22P02).
with
labels as (
  select e.enumlabel, e.enumsortorder from pg_enum e
  join pg_type t on t.oid = e.enumtypid
  join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' and t.typname = 'counterparty_status'
),
arr as (select array_agg(enumlabel::text order by enumsortorder) as a from labels),
v as (
  select case when not exists (select 1 from labels where enumlabel = 'inactive') then null
              else (xpath('/row/n/text()', query_to_xml(
                'select count(*) as n from public.counterparties where status::text = ''inactive''', false, true, '')))[1]::text::bigint
         end as n
),
checks(n, ok, what) as (
  select 1, exists (select 1 from labels where enumlabel = 'inactive'),
         'counterparty_status: есть inactive («Неактивна»); контрагентов с ним: ' || coalesce((select n from v)::text, '—')
  union all
  select 2, coalesce((select array_position(a, 'inactive') < array_position(a, 'blacklist')
                             and array_position(a, 'active') < array_position(a, 'inactive') from arr), false),
         'counterparty_status: порядок active … inactive … blacklist'
  union all
  select 3, (select relrowsecurity from pg_class where oid = 'public.counterparties'::regclass),
         'counterparties: RLS на месте'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
