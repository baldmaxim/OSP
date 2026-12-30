-- Проверка после 20270432_contract_number_server.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции; до миграции отвечает FAIL, а не падает.
-- Проверка 20270431.sql после этой миграции отвечает FAIL — так и должно быть: колонки, триггеры и функции 20270431 удалены.
-- Поведение — tests/tender/contract-number-server-db.test.mjs, проверка номера на сервере — tests/osp-api/contract-numbers.test.mjs.
-- Три последние строки — числа для отчёта: договоры без номера и с номерами прежних видов (ДР, ДА, ДУ — остаются как есть), сколько номеров
-- повторяется (прежние повторы миграция не меняет) и заявки на заключение, чей номер занят, а договор не создался.
with
fns as (
  select p.oid, p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') as cfg, p.prosrc from pg_proc p
  where p.oid in (to_regprocedure('public.contracts_number_counter()'), to_regprocedure('public.dp_conclusion_contract_create(uuid, text)'),
                  to_regprocedure('public.doc_check_registry_doc_create(uuid, text)'), to_regprocedure('public.doc_check_dp_conclusion_contract()'))
),
dp as (select c.id, c.contract_number, c.deleted_at from public.contracts c where c.record_type = 'dp'),
checks(n, ok, what) as (
  select 1, not exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and not attisdropped
                        and attname in ('contract_kind', 'number_source', 'number_key')),
         'договор: колонок вида, «откуда номер» и ключа номера больше нет'
  union all
  select 2, not exists (select 1 from pg_trigger where tgrelid = 'public.contracts'::regclass and tgname in ('contracts_number_access', 'contracts_number_assign'))
            and not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
                            and proname in ('contracts_number_access', 'contracts_number_assign', 'contract_number_issue', 'contract_number_note', 'contract_number_year',
                                            'contract_number_counter_raise', 'contract_number_full_key', 'contract_kind_mark', 'contract_kind_of_request')),
         'номер в базе не выдаётся и не проверяется: триггеров и функций 20270431 нет'
  union all
  select 3, to_regclass('public.contracts_scheme_number_uniq') is not null
            and exists (select 1 from pg_trigger where tgrelid = 'public.contracts'::regclass and tgenabled = 'O' and tgfoid = to_regprocedure('public.contracts_number_counter()')),
         'правила ноября на месте: счётчик ведёт триггер, номер по схеме не повторяется (индекс 20270110)'
  union all
  select 4, (select count(*) = 4 and bool_and(prosecdef) from fns),
         'функции договоров из заявок и счётчика — служебные'
  union all
  select 5, coalesce((select prosrc like '%conclude_dp%' and prosrc like '%doc_check_number_clean(r.doc_number)%' from fns where proname = 'dp_conclusion_contract_create'), false),
         '«Заключение: договор подряда» — договор получает номер из заявки'
  union all
  select 6, (select count(*) = 3 and bool_and(prosrc like '%no_iv_visa%' and prosrc like '%cancelled%') from fns where proname <> 'contracts_number_counter'),
         'отмена заявки и «Нет визы ИВ» не переводят документ реестра в «В работе»'
  union all
  select 7, (select count(*) = 3 and bool_and(prosrc like '%doc_check_type_base%') from fns where proname <> 'contracts_number_counter'),
         'функции заявок — поверх 20270430 (шесть типов)'
  union all
  select 8, not exists (select 1 from public.contract_number_counters where code_key ~ '/(ДР|ДА|ДУ)$')
            and coalesce((select pg_get_constraintdef(oid) not like '%ДР|ДА|ДУ%' from pg_constraint
                          where conrelid = 'public.contract_number_counters'::regclass and conname = 'contract_number_counters_code_key_check'), false),
         'счётчики — только договоров подряда'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks
union all
select 'OK договоров без номера: ' || count(*) filter (where coalesce(btrim(contract_number), '') = '') || ' из ' || count(*)
  || '; с номерами ДР, ДА и ДУ: ' || count(*) filter (where upper(contract_number) ~ '-\s*(ДР|ДА|ДУ)\s*-\s*[0-9]{2}\s*-\s*[0-9]+\s*$')
from dp where deleted_at is null
union all
select 'OK номеров, которые повторяются: ' || count(*)
from (select 1 from dp where deleted_at is null and public.doc_check_number_key(contract_number) is not null
        and public.doc_check_number_key(contract_number) !~ '^[-—–_.]*$' and public.doc_check_number_key(contract_number) !~ '^(Б[./\\]?Н\.?|БЕЗНОМЕРА)'
      group by public.doc_check_number_key(contract_number) having count(*) > 1) d
union all
select 'OK заявок на заключение с номером, по которым договора нет: ' || count(*)
from public.doc_check_requests r where r.doc_type = 'conclude_dp' and r.deleted_at is null and r.doc_number is not null
  and not exists (select 1 from public.contracts c where c.doc_check_request_id = r.id);
