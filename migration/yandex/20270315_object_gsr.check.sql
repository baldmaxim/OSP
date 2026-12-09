-- После 20270315_object_gsr: ГСР объекта — таблицы, триггеры, служебные функции и права под одну учётку.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
tbl(t) as (values ('object_gsr_items'), ('object_gsr_contractors'), ('object_gsr_log')),
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename in (select t from tbl)
),
trg as (
  select c.relname, tg.tgname from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not tg.tgisinternal and c.relname in (select t from tbl)
),
checks(n, ok, what) as (
  select 1, (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace join tbl on tbl.t = c.relname
             where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity and c.relforcerowsecurity) = 3,
         'три таблицы ГСР, правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 3
            and (select count(*) from pol where policyname <> 'osp_internal' and body like '%role_in(%authenticated%') = 9
            and not exists (select 1 from pol where policyname <> 'osp_internal' and body not like '%osp_object_scope()%'),
         'пропуск служебных операций; у каждого правила — роль из токена и охват объектов вошедшего'
  union all
  select 3, (select count(*) from pol where cmd = 'SELECT' and policyname <> 'osp_internal' and body like '%osp_can(''objects''%') = 3
            and (select count(*) from pol where cmd in ('INSERT', 'UPDATE', 'DELETE') and body like '%is_admin()%') = 6
            and not exists (select 1 from pol where tablename = 'object_gsr_log' and cmd <> 'SELECT' and policyname <> 'osp_internal'),
         'читает право «Объекты», пишет только администратор; история — только чтение'
  union all
  select 4, (select count(*) from osp_meta.policy_roles pr join tbl on tbl.t = pr.table_name
             where pr.schema_name = 'public' and pr.roles = array['authenticated']) = 9,
         'записи о ролях всех правил'
  union all
  select 5, (select count(*) from trg where tgname in ('object_gsr_items_touch', 'object_gsr_contractors_touch',
               'object_gsr_items_log', 'object_gsr_contractors_log')) = 4,
         'триггеры: группа того же объекта и без петель, тендер этого объекта, кто и когда, история'
  union all
  select 6, (select bool_and(prosecdef and proconfig @> array['application_name=osp:internal']) from pg_proc
             where pronamespace = 'public'::regnamespace and proname in ('object_gsr_actor_name', 'object_gsr_log_write', 'object_gsr_import'))
            and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
                   and proname in ('object_gsr_actor_name', 'object_gsr_log_write', 'object_gsr_import')) = 3
            and (select bool_and(not prosecdef) from pg_proc where pronamespace = 'public'::regnamespace
                   and proname in ('object_gsr_items_touch', 'object_gsr_contractors_touch', 'object_gsr_import_on')),
         'служебные функции — с отметкой пропуска; триггеры «кто и когда» — с правами вызывающего'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
