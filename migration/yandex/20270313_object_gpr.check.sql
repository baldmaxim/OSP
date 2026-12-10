-- После 20270313_object_gpr: вкладка «ГПР» карточки объекта — таблицы, правила чтения, связи, служебные функции.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
-- До миграции отвечает FAIL, а не падает: объекты ищутся через to_regclass / to_regprocedure.
with
tbl(t) as (values ('gpr_revisions'), ('gpr_revision_sheets'), ('gpr_rows'), ('gpr_contracts'), ('gpr_stages')),
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename in (select t from tbl)
),
fk(t, col, ref, act) as (values
  ('gpr_revisions', 'object_id', 'objects', 'c'), ('gpr_revision_sheets', 'object_id', 'objects', 'c'), ('gpr_rows', 'object_id', 'objects', 'c'),
  ('gpr_contracts', 'object_id', 'objects', 'c'), ('gpr_stages', 'object_id', 'objects', 'c'),
  ('gpr_revision_sheets', 'revision_id', 'gpr_revisions', 'c'), ('gpr_rows', 'revision_id', 'gpr_revisions', 'c'), ('gpr_stages', 'gpr_contract_id', 'gpr_contracts', 'c'),
  ('gpr_revisions', 'source_document_id', 'object_documents', 'n'), ('gpr_revisions', 'basis_document_id', 'object_documents', 'n'),
  ('gpr_revisions', 'replaced_revision_id', 'gpr_revisions', 'n'), ('gpr_revision_sheets', 's3_document_id', 's3_documents', 'n'),
  ('gpr_rows', 'sheet_revision_id', 'gpr_revisions', 'n'), ('gpr_rows', 'changed_revision_id', 'gpr_revisions', 'n'),
  ('gpr_contracts', 'contract_id', 'contracts', 'n'), ('gpr_contracts', 'counterparty_id', 'counterparties', 'n'),
  ('gpr_contracts', 'basis_document_id', 'object_documents', 'n'), ('gpr_contracts', 'basis_s3_document_id', 's3_documents', 'n')
),
fns(name, args) as (values
  ('gpr_import', 'uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb'), ('gpr_revise', 'uuid, uuid, jsonb, jsonb'),
  ('gpr_contract_save', 'uuid, uuid, integer, jsonb, jsonb'), ('gpr_source_set', 'uuid, uuid, jsonb'),
  ('gpr_contract_delete', 'uuid, integer'), ('gpr_contract_states', 'uuid'), ('gpr_delete', 'uuid, uuid')
),
checks(n, ok, what) as (
  select 1, (select count(*) from tbl where coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.' || tbl.t)), false)) = 5,
         'пять таблиц ГПР, правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 5
            and (select count(*) from pol where policyname <> 'osp_internal') = 5
            and not exists (select 1 from pol where policyname <> 'osp_internal' and (cmd <> 'SELECT' or policyname <> tablename || '_read')),
         'у каждой таблицы пропуск служебных функций и одно правило чтения; правил записи нет'
  union all
  select 3, (select count(*) from pol where policyname <> 'osp_internal' and body like '%role_in(%authenticated%'
               and body like '%osp_can(%objects%view%' and body like '%osp_can(%objects%edit%' and body like '%osp_object_scope()%'
               and body like '%object_id = ANY%') = 5,
         'чтение — право «Объекты» (просмотр или правка), роль из токена, объект в охвате вошедшего'
  union all
  select 4, (select count(*) from osp_meta.policy_roles pr join tbl on tbl.t = pr.table_name
             where pr.schema_name = 'public' and pr.roles = array['authenticated'] and pr.policy_name = pr.table_name || '_read') = 5,
         'записи о ролях правил чтения'
  union all
  select 5, (select count(*) from fk where exists (
               select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
               where c.contype = 'f' and c.conrelid = to_regclass('public.' || fk.t) and a.attname = fk.col
                 and c.confrelid = to_regclass('public.' || fk.ref) and c.confdeltype = fk.act)) = (select count(*) from fk),
         'связи: объект и дочерние таблицы — каскадом; документы, файлы, договоры и редакции — с обнулением ссылки'
  union all
  select 6, exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'gpr_revisions_one_active' and indexdef like '%UNIQUE%WHERE%active%')
            and (select count(*) from pg_constraint where contype = 'u' and conname in ('gpr_revisions_object_no', 'gpr_rows_revision_key',
                   'gpr_rows_revision_sort', 'gpr_contracts_object_contract', 'gpr_revision_sheets_page')) = 5
            and exists (select 1 from pg_constraint where conname = 'gpr_stages_dates' and conrelid = to_regclass('public.gpr_stages') and contype = 'c')
            and (select count(*) from pg_indexes where schemaname = 'public'
                   and indexname in ('gpr_rows_sheet_revision_idx', 'gpr_rows_changed_revision_idx', 'gpr_contracts_contract_idx')) = 3,
         'одна действующая редакция на объект; ключ и порядок строки, договор, лист и окончание этапа не раньше начала; индексы связей'
  union all
  select 7, (select count(*) from fns join pg_proc p on p.oid = to_regprocedure('public.' || fns.name || '(' || fns.args || ')')
             where p.prosecdef and p.proconfig @> array['application_name=osp:internal'] and p.proconfig::text like '%search_path=public, pg_temp%') = 7,
         'семь служебных функций ГПР: с отметкой пропуска и фиксированным search_path'
  union all
  select 8, (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'osp_private' and p.proname like 'gpr\_%' and not p.prosecdef) >= 19
            and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'osp_private' and p.proname like 'gpr\_%' and (p.prosecdef or coalesce(p.proconfig::text, '') like '%osp:internal%')) = 0,
         'помощники — в закрытой схеме, без прав владельца и без отметки пропуска'
  union all
  select 9, not exists (select 1 from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
                        where n.nspname = 'public' and not tg.tgisinternal and c.relname in ('contracts', 'object_documents', 's3_documents', 'objects')
                          and tg.tgname like 'gpr\_%'),
         'на таблицы портала (договоры, документы объекта, файлы, объекты) триггеров ГПР нет'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
