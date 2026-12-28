-- После 20270419_doc_check_contract_party: контрагент документа реестра меняется вслед за заявкой.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
fn as (
  select p.oid, p.prosecdef, coalesce(p.proconfig, '{}') as cfg from pg_proc p
  where p.oid = to_regprocedure('public.doc_check_contract_party()')
),
checks(n, ok, what) as (
  select 1, exists (select 1 from fn where prosecdef and 'application_name=osp:internal' = any(cfg)
                      and exists (select 1 from unnest(cfg) c where c like 'search_path=public%')),
         'doc_check_contract_party(): служебная, с пропуском и своим search_path'
  union all
  select 2, exists (select 1 from fn) and not exists (select 1 from fn, aclexplode((select proacl from pg_proc where oid = fn.oid)) a
                      where a.grantee = 0),
         'doc_check_contract_party(): не для всех (PUBLIC)'
  union all
  select 3, exists (select 1 from pg_trigger t where t.tgrelid = 'public.doc_check_requests'::regclass
                      and t.tgname = 'doc_check_contract_party' and t.tgenabled = 'O' and t.tgfoid = (select oid from fn)),
         'триггер doc_check_contract_party на doc_check_requests включён'
  union all
  select 4, exists (select 1 from pg_trigger t where t.tgrelid = 'public.doc_check_requests'::regclass
                      and t.tgname = 'doc_check_dp_conclusion_contract' and t.tgenabled = 'O'),
         'создание документа реестра из заявки (20270228) на месте'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
