-- Проверка после 20270310_tender_department_admin_guard.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: смотрит только каталог.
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
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
