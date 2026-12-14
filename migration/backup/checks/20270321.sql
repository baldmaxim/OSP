-- Проверка после 20270321_object_gpr_positions.sql (ГПР объекта: «№ п/п» и «Вид работ» у позиций). Каждая строка — «OK …»
-- или «FAIL …». Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: таблица ищется через to_regclass, функции — по имени в pg_proc.
with
fn as (select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace
       and proname in ('object_gsr_items_touch', 'object_gsr_log_write', 'object_gsr_import')),
checks(n, ok, what) as (
  select 1, (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'object_gsr_items'
             and column_name in ('pos_no', 'work_type') and data_type = 'text') = 2
            and (select count(*) from pg_constraint where conrelid = to_regclass('public.object_gsr_items')
                 and conname in ('object_gsr_items_pos_no_len', 'object_gsr_items_work_type_len')) = 2,
         'ГПР: у позиций № п/п и вид работ с пределами длины'
  union all
  select 2, coalesce((select prosrc like '%NEW.pos_no := nullif(btrim(NEW.pos_no)%' from fn where proname = 'object_gsr_items_touch'), false)
            and coalesce((select prosrc like '%''pos_no'', ''work_type''%' from fn where proname = 'object_gsr_log_write'), false)
            and coalesce((select prosrc like '%v_row.v ->> ''pos_no''%' from fn where proname = 'object_gsr_import'), false),
         'триггер, история и загрузка из Excel знают № п/п и вид работ'
  union all
  select 3, coalesce((select has_function_privilege('anon', p.oid, 'EXECUTE') = false
                             and has_function_privilege('authenticated', p.oid, 'EXECUTE')
                      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'object_gsr_import'), false),
         'загрузку из Excel вызывает вошедший, не аноним'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
