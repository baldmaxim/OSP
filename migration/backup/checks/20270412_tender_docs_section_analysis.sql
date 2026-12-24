-- После 20270412_tender_docs_section_analysis: раздел карточки документа тендера допускает «Прочие документы» анализа
-- (analysis) вместе с прежними tz, schedule, bsm; итоговый документ по-прежнему без раздела; индекс (tender_id, section) на месте.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до миграции (в том числе без столбца section) — FAIL, а не ошибка.
-- Выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
cons as (
  select conname, pg_get_constraintdef(oid) as def from pg_constraint
  where conrelid = to_regclass('public.tender_docs') and contype = 'c'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from cons where conname = 'tender_docs_section_check'
                      and def like '%''analysis''%' and def like '%''tz''%' and def like '%''schedule''%' and def like '%''bsm''%'),
         'допустимые разделы: tz, schedule, bsm, analysis (пусто — «Прочие документы тендера»)'
  union all
  select 2, exists (select 1 from cons where conname = 'tender_docs_final_section_check'
                      and def like '%is_final%' and def like '%section IS NULL%'),
         'итоговый документ раздела не имеет (ограничение 20270314 на месте)'
  union all
  select 3, exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'tender_docs'
                      and indexname = 'idx_tender_docs_section' and indexdef like '%(tender_id, section)%'),
         'индекс (tender_id, section) на месте'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
