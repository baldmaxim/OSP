-- Проверка после 20270429_contract_number_auto.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции; до миграции отвечает FAIL, а не падает
-- (только каталог; колонки договора — через to_jsonb). Поведение — tests/tender/contract-number-auto-db.test.mjs.
-- Две последние строки — числа для отчёта: документы «В работе» по отменённым заявкам, договоры без номера и сколько номеров повторяется (их миграция не меняет).
with
fns as (
  select p.oid, p.proname, p.prosecdef, p.provolatile, p.prosrc from pg_proc p
  where p.oid in (to_regprocedure('public.contract_number_issue(uuid)'), to_regprocedure('public.contracts_number_assign()'),
                  to_regprocedure('public.dp_conclusion_contract_create(uuid, text)'),
                  to_regprocedure('public.doc_check_registry_doc_create(uuid, text)'),
                  to_regprocedure('public.doc_check_dp_conclusion_contract()'),
                  to_regprocedure('public.contract_number_full_key(text)'))
),
dp as (
  select to_jsonb(c) ->> 'number_key' as number_key, to_jsonb(c) ? 'number_key' as has_key, c.deleted_at from public.contracts c where c.record_type = 'dp'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and attname = 'number_key' and attgenerated = 's')
            and exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and attname = 'number_source' and not attisdropped)
            and exists (select 1 from pg_constraint where conrelid = 'public.contracts'::regclass and conname = 'contracts_number_source_check')
            and to_regclass('public.contracts_number_key_idx') is not null,
         'договор: откуда номер (number_source) и ключ номера (number_key, вычисляется базой) с индексом'
  union all
  select 2, exists (select 1 from fns where proname = 'contract_number_full_key' and not prosecdef and provolatile = 'i'),
         'ключ полного номера — чистая функция'
  union all
  select 3, exists (select 1 from pg_trigger where tgrelid = 'public.contracts'::regclass and not tgisinternal
                      and tgname = 'contracts_number_assign' and tgenabled = 'O' and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF%deleted_at%'),
         'триггер договоров: номер при записи, смене номера и восстановлении'
  union all
  select 4, (select count(*) = 2 and bool_and(prosecdef) from fns where proname in ('contract_number_issue', 'contracts_number_assign')),
         'выдача номера и триггер — служебные функции'
  union all
  select 5, coalesce((select prosrc like '%contract_number_note%' from fns where proname = 'dp_conclusion_contract_create'), false)
            and coalesce((select prosrc like '%number_source%' and prosrc like '%contract_number_note%' from fns
                          where proname = 'doc_check_registry_doc_create'), false),
         'договоры из «Заключения ДП» и «Проверки ДП» получают номер; в «Истории» — какой или почему его нет'
  union all
  select 6, to_regclass('public.contracts_scheme_number_uniq') is not null and to_regclass('public.contract_number_counters') is not null,
         'счётчик и уникальность номера по схеме (20270110) на месте'
  union all
  select 7, (select count(*) = 3 and bool_and(prosrc like '%no_iv_visa%' and prosrc like '%cancelled%') from fns
             where proname in ('dp_conclusion_contract_create', 'doc_check_registry_doc_create', 'doc_check_dp_conclusion_contract')),
         'отмена заявки и «Нет визы ИВ» не переводят документ реестра в «В работе»'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks
union all
select case when count(*) filter (where not has_key) > 0 then 'FAIL ключа номера ещё нет' else
  'OK договоров без номера: ' || count(*) filter (where number_key is null and deleted_at is null) || ' из ' || count(*) filter (where deleted_at is null)
  || '; номеров, которые повторяются: ' || (select count(*) from (select 1 from dp d where d.number_key is not null and d.deleted_at is null
                                                                   group by d.number_key having count(*) > 1) x) end
from dp
union all
select 'OK документов «В работе» по заявкам в «Отмене заявки» и «Нет визы ИВ»: ' || count(*) || ' (миграция их не меняет)'
from public.contracts c join public.doc_check_requests r on r.id = c.doc_check_request_id
where c.status = 'in_work' and c.deleted_at is null and r.deleted_at is null and r.status in ('cancelled', 'no_iv_visa');
