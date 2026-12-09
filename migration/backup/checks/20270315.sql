-- Проверка после 20270315_object_gsr.sql (ГСР объекта). Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: объекты ищутся через to_regclass / to_regprocedure.
with
tbl(t) as (values ('object_gsr_items'), ('object_gsr_contractors'), ('object_gsr_log')),
pol as (
  select tablename, policyname, cmd, roles, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename in (select t from tbl)
),
trg as (
  select c.relname, tg.tgname from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not tg.tgisinternal and c.relname in (select t from tbl)
),
checks(n, ok, what) as (
  select 1, (select count(*) from tbl where coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || tbl.t)), false)) = 3,
         'ГСР: три таблицы, RLS включён'
  union all
  select 2, (select count(*) from pol where roles = '{authenticated}') = 9
            and (select count(*) from pol where cmd = 'SELECT' and body like '%osp_can(''objects''%' and body like '%object_gsr_in_scope(object_id)%') = 3
            and (select count(*) from pol where cmd in ('INSERT', 'UPDATE', 'DELETE') and body like '%is_admin()%'
                   and body like '%object_gsr_in_scope(object_id)%') = 6,
         'читает право «Объекты», пишет только администратор, по объектам своего охвата'
  union all
  select 3, coalesce((select bool_and(not has_table_privilege('anon', to_regclass('public.' || t), 'select')) from tbl), false)
            and coalesce(not has_table_privilege('authenticated', to_regclass('public.object_gsr_log'), 'insert'), false)
            and coalesce(not has_table_privilege('authenticated', to_regclass('public.object_gsr_log'), 'update'), false)
            and coalesce(not has_table_privilege('authenticated', to_regclass('public.object_gsr_log'), 'delete'), false),
         'гостю ничего; историю вошедшим не переписать'
  union all
  select 4, (select count(*) from trg where tgname in ('object_gsr_items_touch', 'object_gsr_contractors_touch',
               'object_gsr_items_log', 'object_gsr_contractors_log')) = 4,
         'триггеры: группа того же объекта и без петель, тендер этого объекта, кто и когда, история'
  union all
  select 5, coalesce((select has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')
                      from pg_proc p where p.oid = to_regprocedure('public.object_gsr_import(uuid, jsonb, text)')), false)
            and coalesce((select not has_function_privilege('authenticated', p.oid, 'execute')
                      from pg_proc p where p.oid = to_regprocedure('public.object_gsr_log_write()')), false),
         'загрузку из Excel вызывает вошедший (проверка администратора — в функции), гость — нет; запись истории — только триггером'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
