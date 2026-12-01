-- После 20270310_tender_department_admin_guard: раздел тендера меняет только администратор; триггер объектов не задет;
-- функция триггера с правами вызывающего, правила по строкам на месте.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
fn as (
  select p.prosecdef, p.prosrc from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.proname = 'tenders_department_admin_guard'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from pg_trigger t where t.tgrelid = 'public.tenders'::regclass
                      and t.tgname = 'tenders_department_admin_guard' and not t.tgisinternal and t.tgenabled = 'O'),
         'триггер tenders_department_admin_guard на месте'
  union all
  select 2, coalesce((select prosrc like '%is_admin()%' and prosrc like '%IS NOT DISTINCT FROM OLD.department%' from fn), false),
         'проверяется смена раздела не администратором'
  union all
  select 3, coalesce((select prosrc like '%pg_trigger_depth() > 1%' from fn), false),
         'перевод тендеров триггером объектов не проверяется'
  union all
  select 4, coalesce((select not prosecdef from fn), false),
         'функция триггера — с правами вызывающего (не SECURITY DEFINER)'
  union all
  select 5, exists (select 1 from pg_trigger t where t.tgrelid = 'public.objects'::regclass
                      and t.tgname = 'trg_sync_tenders_department' and not t.tgisinternal),
         'триггер объектов trg_sync_tenders_department на месте'
  union all
  select 6, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.tenders'::regclass),
         'tenders: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
