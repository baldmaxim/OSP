-- После 20270413_bid_kp_confirm: отметка подтверждения КП, функции состояния и триггеры, снимающие отметку.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
tbl as (select c.relrowsecurity, c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.tender_bid_confirmations')),
pol as (select p.policyname, p.cmd, p.qual from pg_policies p where p.schemaname = 'public' and p.tablename = 'tender_bid_confirmations'),
fn(sig, definer) as (values
  ('public.bid_kp_state(uuid,uuid)', true),
  ('public.bid_kp_confirm(uuid,uuid[],uuid[],uuid[],text[])', true),
  ('public.bid_admin_kp_confirmations()', true),
  ('osp_private.bid_kp_vor_docs(uuid)', true),
  ('osp_private.bid_kp_blank(uuid,uuid,timestamptz)', true),
  ('osp_private.bid_kp_stale(uuid,uuid,uuid[],uuid[],uuid[])', true),
  ('osp_private.bid_kp_grown(uuid,uuid[],uuid[],uuid[],timestamptz)', true),
  ('osp_private.bid_kp_reset()', true)),
def as (select f.sig, f.definer, p.prosecdef, p.proconfig, p.prosrc from fn f left join pg_proc p on p.oid = to_regprocedure(f.sig)),
trg(tbl, name) as (values
  ('public.tender_bid_rates', 'tender_bid_rates_kp_reset_insert'),
  ('public.tender_bid_rates', 'tender_bid_rates_kp_reset_delete'),
  ('public.tender_bid_rates', 'tender_bid_rates_kp_reset_update'),
  ('public.tender_bid_forms', 'tender_bid_forms_kp_reset_insert'),
  ('public.tender_bid_forms', 'tender_bid_forms_kp_reset_update')),
checks(n, ok, what) as (
  select 1, to_regclass('public.tender_bid_confirmations') is not null
            and coalesce((select relrowsecurity and relforcerowsecurity from tbl), false),
         'tender_bid_confirmations — есть, RLS включён и принудительный'
  union all
  select 2, (select count(*) from pol) = 2
            and exists (select 1 from pol where policyname = 'tender_bid_confirmations_read' and cmd = 'SELECT'
                          and qual like '%is_admin()%' and qual like '%osp_counterparty_id()%' and qual like '%role_in(%')
            and exists (select 1 from pol where policyname = 'osp_internal' and qual like '%bypass()%'),
         'политики: служебная и чтение своей организации или администратора; политик записи нет'
  union all
  select 3, exists (select 1 from osp_meta.policy_roles where schema_name = 'public' and table_name = 'tender_bid_confirmations'
                      and policy_name = 'tender_bid_confirmations_read' and roles = array['authenticated']),
         'роли политики чтения записаны в osp_meta.policy_roles'
  union all
  select 4, (select bool_and(coalesce(prosecdef and proconfig @> array['application_name=osp:internal']
                                      and proconfig @> array['search_path=public, pg_temp'], false)) from def),
         'функции подтверждения — служебные, с отметкой и search_path'
  union all
  select 5, coalesce((select prosrc like '%pg_advisory_xact_lock%' and prosrc like '%bid_can_edit(p_tender)%'
                             and prosrc like '%bid_kp_blank(%' and prosrc like '%bid_known_positions(%'
                             and prosrc like '%bid_kp_vor_docs(%' and prosrc like '%bid_kp_grown(%' and prosrc like '%sha256(%'
                      from def where sig = 'public.bid_kp_confirm(uuid,uuid[],uuid[],uuid[],text[])'), false),
         'bid_kp_confirm: замок пары, права, анкета, набор ведомостей и состав ВОР'
  union all
  select 6, coalesce((select prosrc like '%p_counterparty IS NOT NULL%is_admin()%' and prosrc like '%bid_access(p_tender)%'
                      from def where sig = 'public.bid_kp_state(uuid,uuid)'), false)
            and coalesce((select prosrc like '%NOT public.is_admin()%' from def where sig = 'public.bid_admin_kp_confirmations()'), false),
         'чужая отметка и список — только администратору'
  union all
  select 7, (select count(*) from trg t join pg_trigger g on g.tgrelid = to_regclass(t.tbl) and g.tgname = t.name
              where g.tgenabled = 'O' and g.tgfoid = to_regprocedure('osp_private.bid_kp_reset()')) = 5,
         '5 триггеров снимают отметку при правке расценки и анкеты'
  union all
  select 8, (select count(*) from pg_trigger g
              where g.tgname in ('tender_bid_rates_kp_reset_update', 'tender_bid_forms_kp_reset_update')
                and pg_get_triggerdef(g.oid) like '%IS DISTINCT FROM%') = 2,
         'пересохранение тех же значений отметку не снимает'
  union all
  -- Замок в тексте функции раньше первой записи в расценку.
  select 9, (select count(*) from pg_proc p
              where p.oid in (to_regprocedure('public.bid_rates_save(uuid,jsonb)'), to_regprocedure('public.bid_supply_take(uuid,jsonb,boolean)'))
                and position('pg_advisory_xact_lock' in p.prosrc) > 0
                and position('pg_advisory_xact_lock' in p.prosrc) < position('public.tender_bid_rates' in p.prosrc)) = 2,
         'запись цен берёт замок пары до первой строки'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
