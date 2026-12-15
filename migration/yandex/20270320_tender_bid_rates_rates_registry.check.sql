-- После 20270320_tender_bid_rates_rates_registry: цены идущих тендеров читает право «Реестр расценок» или своя организация
-- подрядчика; анкеты по-прежнему только администратору. Строки «OK …» / «FAIL …».
with
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') as qual from pg_policies
  where schemaname = 'public' and tablename in ('tender_bid_rates', 'tender_bid_forms')
),
checks(n, ok, what) as (
  select 1, (select count(*) from pol where tablename = 'tender_bid_rates' and policyname = 'tender_bid_rates_read' and cmd = 'SELECT'
               and qual like '%osp_can(''rates_registry''::text, ''view''::text)%' and qual like '%osp_counterparty_id()%'
               and qual not like '%is_admin()%') = 1,
         'tender_bid_rates_read: право «Реестр расценок» или своя организация подрядчика'
  union all
  select 2, (select count(*) from pol where tablename = 'tender_bid_forms' and policyname = 'tender_bid_forms_read' and qual like '%is_admin()%') = 1,
         'tender_bid_forms_read: анкеты — по-прежнему только администратору'
  union all
  select 3, exists (select 1 from osp_meta.policy_roles where schema_name = 'public' and table_name = 'tender_bid_rates'
                      and policy_name = 'tender_bid_rates_read' and roles = array['authenticated']),
         'запись о ролях правила на месте'
  union all
  select 4, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.tender_bid_rates'::regclass),
         'tender_bid_rates: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
