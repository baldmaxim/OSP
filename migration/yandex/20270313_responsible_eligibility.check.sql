-- После 20270313_responsible_eligibility: каталог выборов с начальной настройкой, настройка — только администратору (правила
-- действуют и на владельца, записи о ролях правил есть), функция списка — служебная, ответственный заявки на ДС — пользователь.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
fn as (
  select p.prosecdef, p.proconfig from pg_proc p
  where p.oid = to_regprocedure('public.responsible_candidates(text)')
),
checks(n, ok, what) as (
  select 1, (select count(*) from public.responsible_pickers where seeded_at is not null
               and key in ('dc_request_responsible', 'dc_request_submission_resp', 'dc_request_sto')) = 3,
         'каталог: три выбора заявки на ДС получили начальную настройку'
  union all
  select 2, (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class
               where oid in ('public.responsible_pickers'::regclass, 'public.responsible_eligibility'::regclass)),
         'responsible_pickers и responsible_eligibility: RLS включён и действует на владельца'
  union all
  select 3, (select count(*) from osp_meta.policy_roles where schema_name = 'public'
               and (table_name, policy_name) in (('responsible_pickers', 'responsible_pickers_admin_read'),
                                                 ('responsible_eligibility', 'responsible_eligibility_admin'))
               and roles = ARRAY['authenticated']) = 2,
         'правила каталога и настройки — для вошедших, записи о ролях есть'
  union all
  select 4, exists (select 1 from fn where prosecdef and 'application_name=osp:internal' = any (proconfig)),
         'responsible_candidates(text) — служебная функция с отметкой osp:internal'
  union all
  select 5, (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'dc_requests'
               and (column_name, data_type) in (('responsible_user_id', 'uuid'), ('responsible_name', 'text'),
                                                ('responsible_contact_id', 'uuid'))) = 3,
         'dc_requests: ответственный — пользователь (responsible_user_id, responsible_name), прежний контакт на месте'
  union all
  select 6, not exists (select 1 from public.dc_requests where responsible_name is not null and responsible_user_id is null)
              and exists (select 1 from pg_constraint where conrelid = 'public.dc_requests'::regclass
                            and conname = 'dc_requests_responsible_name_check'),
         'dc_requests: ФИО ответственного — только при пользователе'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
