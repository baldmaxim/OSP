-- После 20270319_ref_exchange_status_inactive: обмен справочников принимает статус inactive вместо limited, журнал подписывает
-- «Неактивна»; обе функции на месте и без SECURITY DEFINER, как в 20270316. Строки «OK …» / «FAIL …».
with
spec as (select osp_private.rx_spec('counterparties') -> 'status' -> 'vals' as vals),
f as (
  select p.oid, p.proname, pg_get_functiondef(p.oid) as def, p.proconfig, p.prosecdef
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'osp_private' and p.proname in ('rx_spec', 'rx_cp_log')
),
checks(n, ok, what) as (
  select 1, (select vals from spec) = '["active", "inactive", "blacklist"]'::jsonb,
         'rx_spec(counterparties): статусы active, inactive, blacklist'
  union all
  select 2, coalesce((select def like '%"inactive": "Неактивна"%' and def like '%"limited": "Малые суммы"%' from f where proname = 'rx_cp_log'), false),
         'rx_cp_log: подпись «Неактивна», прежняя «Малые суммы» на месте'
  union all
  select 3, (select count(*) from f) = 2 and not exists (select 1 from f where prosecdef),
         'rx_spec и rx_cp_log: обе на месте, без SECURITY DEFINER'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
