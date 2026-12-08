-- Проверка 20270313_object_gpr на копии или проде (вкладка «ГПР» карточки объекта, только база Яндекса). Каждая строка —
-- «OK …» или «FAIL …». Только чтение каталога; до миграции — FAIL, а не ошибка (объекты ищутся через to_regclass / to_regprocedure).
with
tbl(t) as (values ('gpr_revisions'), ('gpr_revision_sheets'), ('gpr_rows'), ('gpr_contracts'), ('gpr_stages')),
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename in (select t from tbl)
),
fns(name, args) as (values
  ('gpr_import', 'uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb'), ('gpr_revise', 'uuid, uuid, jsonb, jsonb'),
  ('gpr_contract_save', 'uuid, uuid, integer, jsonb, jsonb'), ('gpr_source_set', 'uuid, uuid, jsonb'),
  ('gpr_contract_delete', 'uuid, integer'), ('gpr_contract_states', 'uuid'), ('gpr_delete', 'uuid, uuid')
),
checks(n, ok, what) as (
  select 1, (select count(*) from tbl where coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.' || tbl.t)), false)) = 5,
         'ГПР: пять таблиц, правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 5
            and (select count(*) from pol where policyname <> 'osp_internal') = 5
            and not exists (select 1 from pol where policyname <> 'osp_internal' and (cmd <> 'SELECT' or policyname <> tablename || '_read')),
         'ГПР: у каждой таблицы пропуск служебных функций и одно правило чтения, правил записи нет'
  union all
  select 3, (select count(*) from pol where policyname <> 'osp_internal' and body like '%role_in(%authenticated%'
               and body like '%osp_can(%objects%view%' and body like '%osp_can(%objects%edit%' and body like '%osp_object_scope()%'
               and body like '%object_id = ANY%') = 5,
         'ГПР: читает право «Объекты» (просмотр или правка), по объектам своего охвата'
  union all
  select 4, (select count(*) from fns join pg_proc p on p.oid = to_regprocedure('public.' || fns.name || '(' || fns.args || ')')
             where p.prosecdef and p.proconfig @> array['application_name=osp:internal']) = 7,
         'ГПР: семь служебных функций с отметкой пропуска'
  union all
  select 5, coalesce(exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'gpr_revisions_one_active' and indexdef like '%UNIQUE%WHERE%active%'), false)
            and to_regclass('public.gpr_stages') is not null
            and (select count(*) from pg_constraint where conrelid = to_regclass('public.gpr_stages') and conname = 'gpr_stages_dates') = 1
            and (select count(*) from pg_indexes where schemaname = 'public'
                   and indexname in ('gpr_rows_sheet_revision_idx', 'gpr_rows_changed_revision_idx', 'gpr_contracts_contract_idx')) = 3,
         'ГПР: одна действующая редакция на объект, окончание этапа не раньше начала, индексы связей'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
