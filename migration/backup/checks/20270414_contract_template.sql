-- После 20270414_contract_template: строка шаблона «Шаблон договора подряда» и функция bid_contract_template (только для службы).
-- Строки «OK …» / «FAIL …»; до миграции — FAIL, а не ошибка. Выполняется в транзакции миграции (migrate.sh), с отметкой служебной
-- операции.
with
fn as (select p.prosecdef, p.provolatile, p.proconfig, p.prosrc from pg_proc p
       where p.oid = to_regprocedure('public.bid_contract_template(uuid)')),
checks(n, ok, what) as (
  select 1, exists (select 1 from public.section_templates where code = 'tenders_contract_works' and title = 'Шаблон договора подряда'),
         'section_templates: строка «Шаблон договора подряда» (tenders_contract_works)'
  union all
  select 2, coalesce((select prosecdef and provolatile = 's' and proconfig @> array['application_name=osp:internal']
                             and proconfig @> array['search_path=public, pg_temp'] from fn), false),
         'bid_contract_template — служебная функция только чтения с отметкой и search_path'
  union all
  select 3, coalesce(pg_get_function_result(to_regprocedure('public.bid_contract_template(uuid)'))
                       = 'TABLE(s3_key text, file_name text, size_bytes bigint)', false),
         'bid_contract_template(p_tender) → (s3_key, file_name, size_bytes)'
  union all
  select 4, coalesce((select prosrc like '%osp_counterparty_id() IS NULL%' and prosrc like '%42501%'
                             and prosrc like '%t.deleted_at IS NULL%' and prosrc like '%t.tender_type = ''main''%' from fn), false),
         'без организации — отказ; только не удалённый тендер на работы'
  union all
  select 5, coalesce((select prosrc like '%osp_self_registered()%' and prosrc like '%is_my_tender(p_tender)%'
                             and prosrc like '%bid_access(p_tender)%' and prosrc like '%bid_tender_open(p_tender)%'
                             and prosrc like '%d.owner_type = ''general''%' and prosrc like '%d.doc_category = ''section_template''%'
                      from fn), false),
         'доступ — как у файлов пакета (учётке с регистрации — как у файла ВОР); отдаётся только файл шаблона'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
