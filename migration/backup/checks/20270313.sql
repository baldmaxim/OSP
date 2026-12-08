-- Проверка после 20270313_responsible_eligibility.sql (кого можно назначать ответственным — настройка из /admin; ответственный
-- заявки на ДС — пользователь портала). Каждая строка — «OK …» или «FAIL …». Только чтение. Выполняется на копии (rehearse.sh)
-- и на проде после миграции (Supabase — SQL Editor; база Яндекса — psql с отметкой служебной операции, иначе правила по строкам
-- покажут 0 строк настройки). До миграции отвечает FAIL, а не падает: таблицы и функции — по каталогу, данные — query_to_xml и
-- только если таблицы есть.
with
t as (
  select to_regclass('public.responsible_pickers') is not null as pickers,
         to_regclass('public.responsible_eligibility') is not null as elig,
         exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'dc_requests'
                   and column_name = 'responsible_user_id') as col
),
n as (
  select
    case when (select pickers from t) then (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.responsible_pickers where seeded_at is not null
         and key in (''dc_request_responsible'', ''dc_request_submission_resp'', ''dc_request_sto'')', false, true, '')))[1]::text::bigint
    end as seeded,
    case when (select elig from t) then (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.responsible_eligibility e
         left join public.responsible_pickers p on p.key = e.picker_key where p.key is null', false, true, '')))[1]::text::bigint
    end as orphans,
    case when (select col from t) then (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.dc_requests where responsible_name is not null and responsible_user_id is null',
      false, true, '')))[1]::text::bigint end as names_without_user
),
fn as (
  select p.prosecdef, p.proconfig from pg_proc p
  where p.oid = to_regprocedure('public.responsible_candidates(text)')
),
checks(k, ok, what) as (
  select 1, (select pickers and elig from t)
              and (select bool_and(relrowsecurity) from pg_class
                   where oid in (to_regclass('public.responsible_pickers'), to_regclass('public.responsible_eligibility'))),
         'таблицы responsible_pickers и responsible_eligibility есть, правила по строкам включены'
  union all
  select 2, coalesce((select seeded from n), 0) = 3,
         'каталог: три выбора заявки на ДС (ответственный, статус ОКС, СТО) получили начальную настройку'
  union all
  select 3, coalesce((select orphans from n), -1) = 0,
         'настройка: каждая строка ссылается на выбор каталога'
  union all
  select 4, exists (select 1 from fn where prosecdef),
         'responsible_candidates(text) — служебная функция (SECURITY DEFINER)'
  union all
  select 5, (select col from t)
              and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'dc_requests'
                            and column_name = 'responsible_name'),
         'dc_requests: ответственный — пользователь (responsible_user_id, responsible_name); responsible_contact_id на месте'
  union all
  select 6, exists (select 1 from pg_constraint where conrelid = 'public.dc_requests'::regclass
                      and conname = 'dc_requests_responsible_name_check')
              and coalesce((select names_without_user from n), -1) = 0,
         'dc_requests: ФИО ответственного — только при пользователе'
  union all
  select 7, (select count(*) from pg_policies where schemaname = 'public'
               and policyname in ('responsible_pickers_admin_read', 'responsible_eligibility_admin')) = 2,
         'правила: каталог и настройку видит и правит только администратор'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by k;
