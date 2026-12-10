-- После 20270314_tender_docs_section: у карточки документа тендера есть раздел (ТЗ / график / БСМ), итоговый документ без раздела,
-- индекс (tender_id, section), правила по строкам таблицы на месте. Строки «OK …» / «FAIL …»; до миграции — FAIL, а не ошибка;
-- выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
col as (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'tender_docs' and column_name = 'section' and data_type = 'text'
),
cons as (
  select conname, pg_get_constraintdef(oid) as def from pg_constraint
  where conrelid = to_regclass('public.tender_docs') and contype = 'c'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from col), 'tender_docs.section (text) есть'
  union all
  select 2, exists (select 1 from cons where conname = 'tender_docs_section_check'
                      and def like '%tz%' and def like '%schedule%' and def like '%bsm%'),
         'допустимые разделы: tz, schedule, bsm (пусто — «Прочие»)'
  union all
  select 3, exists (select 1 from cons where conname = 'tender_docs_final_section_check'
                      and def like '%is_final%' and def like '%section IS NULL%'),
         'итоговый документ раздела не имеет'
  union all
  select 4, exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'tender_docs'
                      and indexname = 'idx_tender_docs_section' and indexdef like '%(tender_id, section)%'),
         'индекс (tender_id, section)'
  union all
  select 5, case when not exists (select 1 from col) then false
                 else (xpath('/row/n/text()', query_to_xml(
                   'select count(*) as n from public.tender_docs where is_final and section is not null', false, true, '')))[1]::text = '0' end,
         'итоговой карточки с разделом нет'
  union all
  select 6, coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.tender_docs')), false)
            and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tender_docs' and policyname = 'osp_internal'),
         'tender_docs: правила по строкам включены и действуют на владельца, пропуск служебных операций на месте (миграция их не меняет)'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
