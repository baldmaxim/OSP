-- После 20270431_contract_number_auto: номер договора присваивает база по виду договора, полный номер не повторяется.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
-- Четыре последние строки — числа для отчёта: договоры без номера и сколько номеров уже повторяется, документы «В работе» по отменённым
-- заявкам (их миграция не меняет), счётчики, ушедшие далеко от числа договоров (опечатка в прежнем номере), и серии, где есть номера
-- больше счётчика (дальние: выдача их пропустит, когда дойдёт).
--
-- Как опустить счётчик, уже ушедший далеко (старая опечатка, две опечатки рядом): сверить перечень с владельцем, сами номера-опечатки
-- по возможности исправить и служебной операцией поставить счётчику последний верный номер —
--   set application_name = 'osp:internal';
--   update public.contract_number_counters set last_number = <номер>, updated_at = now()
--     where code_key = '<КОД или КОД/ДР>' and year = <год>;
-- Верных номеров в серии нет — строку удалить (меньше 1 значение не бывает). Занятые номера выдача пропустит сама. Два неисправленных
-- дальних номера рядом друг с другом (не больше 9999) снова поднимут счётчик при повторном прогоне миграции, правке их номера или
-- восстановлении; номера больше 9999 соседями не подтверждаются.
with
fns as (
  select p.oid, p.proname, p.prosecdef, p.provolatile, coalesce(array_to_string(p.proconfig, ','), '') as cfg, p.prosrc from pg_proc p
  where p.oid in (to_regprocedure('public.contract_number_issue(uuid, text)'), to_regprocedure('public.contracts_number_assign()'),
                  to_regprocedure('public.contracts_number_access()'), to_regprocedure('public.contracts_number_counter()'),
                  to_regprocedure('public.contract_number_counter_raise(text, integer, integer, uuid)'),
                  to_regprocedure('public.dp_conclusion_contract_create(uuid, text)'),
                  to_regprocedure('public.doc_check_registry_doc_create(uuid, text)'),
                  to_regprocedure('public.doc_check_dp_conclusion_contract()'),
                  to_regprocedure('public.contract_number_full_key(text)'))
),
dp as (select c.id, c.number_key, c.deleted_at from public.contracts c where c.record_type = 'dp'),
checks(n, ok, what) as (
  select 1, exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and attname = 'number_key' and attgenerated = 's')
            and exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and attname = 'number_source' and not attisdropped)
            and exists (select 1 from pg_constraint where conrelid = 'public.contracts'::regclass and conname = 'contracts_number_source_check')
            and to_regclass('public.contracts_number_key_idx') is not null
            and exists (select 1 from pg_attribute where attrelid = 'public.contracts'::regclass and attname = 'contract_kind' and not attisdropped)
            and coalesce((select pg_get_constraintdef(oid) like '%podryad%sale%lease%service%' from pg_constraint
                          where conrelid = 'public.contracts'::regclass and conname = 'contracts_contract_kind_check'), false),
         'договор: вид (contract_kind), откуда номер (number_source) и ключ номера (number_key, вычисляется базой) с индексом'
  union all
  select 2, public.contract_number_full_key('АЛИЯ-ДП-26-001') = 'АЛИЯ|2026|1'
            and public.contract_number_full_key('№ алия - дп-26-1') = 'АЛИЯ|2026|1'
            and public.contract_number_full_key('АЛИЯ-ДР-26-001') = 'АЛИЯ/ДР|2026|1'
            and public.contract_number_full_key('№ алия - дa-26-2') = 'АЛИЯ/ДА|2026|2'
            and public.contract_number_full_key('АЛИЯ-ДУ-26-012') = 'АЛИЯ/ДУ|2026|12'
            and public.contract_number_key('АЛИЯ-ДР-26-001') is null
            and public.contract_number_full_key('СУ10-ВЭЙВ «5»') = public.contract_number_full_key('cу10-вэйв5')
            and public.contract_number_full_key('б/н') is null and public.contract_number_full_key('Без номера') is null
            and public.contract_number_full_key(' — ') is null and public.contract_number_full_key(null) is null,
         'ключ номера: пробелы, «№», кавычки, регистр и латиница-двойник не важны; «б/н» и прочерк — номера нет'
  union all
  select 3, (select count(*) = 2 from pg_trigger where tgrelid = 'public.contracts'::regclass and not tgisinternal and tgenabled = 'O'
                      and tgname in ('contracts_number_access', 'contracts_number_assign')
                      and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF%deleted_at, contract_kind%'),
         'триггеры договоров: право менять реестр, затем номер при записи, смене номера и восстановлении; у ДС нет вида'
  union all
  select 4, (select count(*) = 7 and bool_and(prosecdef and cfg like '%application_name=osp:internal%') from fns
             where proname not in ('contract_number_full_key', 'contracts_number_access'))
            and exists (select 1 from fns where proname = 'contract_number_full_key' and not prosecdef and provolatile = 'i')
            and exists (select 1 from fns where proname = 'contracts_number_access' and not prosecdef),
         'служебные функции — с отметкой osp:internal; ключ номера — чистая функция, проверка права — от имени пишущего'
  union all
  select 5, (select prosrc like '%contract_number_note%' from fns where proname = 'dp_conclusion_contract_create')
            and (select prosrc like '%number_source%' and prosrc like '%contract_number_note%' from fns where proname = 'doc_check_registry_doc_create'),
         'договоры из «Заключения ДП» и «Проверки ДП» получают номер; в «Истории» — какой или почему его нет'
  union all
  select 6, not exists (select 1 from dp where number_key ~ '^[^|]+[|]20[0-9]{2}[|]([1-9][0-9]?|100)$'
                        and public.contract_code_key(regexp_replace(split_part(number_key, '|', 1), '/(ДР|ДА|ДУ)$', '')) is not null
                        and coalesce((select c.last_number from public.contract_number_counters c
                                      where c.code_key = split_part(number_key, '|', 1) and c.year = split_part(number_key, '|', 2)::int), 0)
                            < split_part(number_key, '|', 3)::int),
         'счётчик не меньше номеров по схеме до 100 — и записанных с «№» или пробелами; дальние номера выдача пропускает'
  union all
  select 7, (select count(*) = 3 and bool_and(prosrc like '%no_iv_visa%' and prosrc like '%cancelled%') from fns
             where proname in ('dp_conclusion_contract_create', 'doc_check_registry_doc_create', 'doc_check_dp_conclusion_contract')),
         'отмена заявки и «Нет визы ИВ» не переводят документ реестра в «В работе»'
  union all
  select 8, coalesce((select pg_get_constraintdef(oid) like '%ДР|ДА|ДУ%' from pg_constraint
                      where conrelid = to_regclass('public.contract_number_counters') and conname = 'contract_number_counters_code_key_check'), false),
         'счётчики по видам: «КОД», «КОД/ДР», «КОД/ДА», «КОД/ДУ»'
  union all
  select 9, (select count(*) = 3 and bool_and(prosrc like '%doc_check_type_base%' and prosrc like '%contract_kind_of_request%') from fns
             where proname in ('dp_conclusion_contract_create', 'doc_check_registry_doc_create', 'doc_check_dp_conclusion_contract')),
         'функции заявок — поверх 20270430 (шесть типов) и проставляют вид договора по типу'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks
union all
select 'OK договоров без номера: ' || (select count(*) from dp where number_key is null and deleted_at is null)
  || ' из ' || (select count(*) from dp where deleted_at is null)
  || '; номеров, которые повторяются: ' || (select count(*) from (select 1 from dp where number_key is not null and deleted_at is null
                                                                    group by number_key having count(*) > 1) d)
union all
select 'OK документов «В работе» по заявкам в «Отмене заявки» и «Нет визы ИВ»: ' || count(*) || ' (миграция их не меняет)'
from public.contracts c join public.doc_check_requests r on r.id = c.doc_check_request_id
where c.status = 'in_work' and c.deleted_at is null and r.deleted_at is null and r.status in ('cancelled', 'no_iv_visa')
union all
select 'OK счётчиков, ушедших дальше числа договоров своей серии больше чем на 100: ' || count(*)
  || coalesce(' (' || string_agg(far.code_key || ' за ' || far.year || ' год — ' || far.last_number || ' при договорах: ' || far.docs, '; '
                                  order by far.code_key, far.year) || ')', '')
from (select c.code_key, c.year, c.last_number, (select count(*) from dp
                                                 where starts_with(dp.number_key, c.code_key || '|' || c.year || '|')) as docs
      from public.contract_number_counters c) far
where far.last_number > far.docs + 100
union all
select 'OK серий, где есть номера больше счётчика: ' || count(*)
  || coalesce(' (' || string_agg(ahead.code_key || ' за ' || ahead.year || ' год — счётчик ' || ahead.last_number
                                  || ', наибольший номер ' || ahead.top, '; ' order by ahead.code_key, ahead.year) || ')', '')
from (select s.code_key, s.year, coalesce(c.last_number, 0) as last_number, s.top
      from (select split_part(dp.number_key, '|', 1) as code_key, split_part(dp.number_key, '|', 2)::int as year,
                   max(split_part(dp.number_key, '|', 3)::int) as top
            from dp
            where dp.number_key ~ '^[^|]+[|]20[0-9]{2}[|][1-9][0-9]{0,5}$'
              and public.contract_code_key(regexp_replace(split_part(dp.number_key, '|', 1), '/(ДР|ДА|ДУ)$', '')) is not null
            group by 1, 2) s
      left join public.contract_number_counters c on c.code_key = s.code_key and c.year = s.year
      where s.top > coalesce(c.last_number, 0)) ahead;
