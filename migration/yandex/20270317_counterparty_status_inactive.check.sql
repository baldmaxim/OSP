-- После 20270317_counterparty_status_inactive: у статуса контрагента есть «Неактивна» (inactive) перед чёрным списком;
-- правила по строкам на месте. Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh) — до COMMIT новое
-- значение использовать нельзя, поэтому проверка читает только каталог.
with
labels as (
  select e.enumlabel, e.enumsortorder from pg_enum e
  join pg_type t on t.oid = e.enumtypid
  join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' and t.typname = 'counterparty_status'
),
arr as (select array_agg(enumlabel::text order by enumsortorder) as a from labels),
checks(n, ok, what) as (
  select 1, exists (select 1 from labels where enumlabel = 'inactive'), 'counterparty_status: есть inactive («Неактивна»)'
  union all
  select 2, coalesce((select array_position(a, 'inactive') < array_position(a, 'blacklist')
                             and array_position(a, 'active') < array_position(a, 'inactive') from arr), false),
         'counterparty_status: порядок active … inactive … blacklist'
  union all
  select 3, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.counterparties'::regclass),
         'counterparties: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
