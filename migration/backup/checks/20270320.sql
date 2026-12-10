-- Проверка после 20270320_tender_bid_rates_rates_registry.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции. До миграции отвечает FAIL.
with
pol as (
  select tablename, policyname, cmd, roles, coalesce(qual, '') as qual from pg_policies
  where schemaname = 'public' and tablename in ('tender_bid_rates', 'tender_bid_forms')
),
checks(n, ok, what) as (
  select 1, (select count(*) from pol where tablename = 'tender_bid_rates' and policyname = 'tender_bid_rates_read' and cmd = 'SELECT'
               and roles = '{authenticated}' and qual like '%osp_can(''rates_registry''::text, ''view''::text)%'
               and qual like '%osp_counterparty_id()%' and qual not like '%is_admin()%') = 1,
         'tender_bid_rates_read: право «Реестр расценок» или своя организация подрядчика'
  union all
  select 2, (select count(*) from pol where tablename = 'tender_bid_forms' and policyname = 'tender_bid_forms_read' and qual like '%is_admin()%') = 1,
         'tender_bid_forms_read: анкеты — по-прежнему только администратору'
  union all
  select 3, not has_table_privilege('anon', 'public.tender_bid_rates', 'select'),
         'гостю цены не видны'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
