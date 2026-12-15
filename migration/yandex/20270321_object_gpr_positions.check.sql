-- После 20270321_object_gpr_positions: у позиций ГПР — «№ п/п» и «Вид работ» с пределами длины; триггер их чистит,
-- история и загрузка из Excel их знают; права таблиц не тронуты (по-прежнему пишет только администратор).
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
fn as (select proname, prosrc, prosecdef, proconfig from pg_proc where pronamespace = 'public'::regnamespace
       and proname in ('object_gsr_items_touch', 'object_gsr_log_write', 'object_gsr_import')),
checks(n, ok, what) as (
  select 1, (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'object_gsr_items'
             and column_name in ('pos_no', 'work_type') and data_type = 'text') = 2,
         'object_gsr_items: колонки pos_no и work_type'
  union all
  select 2, (select count(*) from pg_constraint where conrelid = 'public.object_gsr_items'::regclass
             and conname in ('object_gsr_items_pos_no_len', 'object_gsr_items_work_type_len')) = 2,
         'пределы длины: № п/п — 50, вид работ — 300'
  union all
  select 3, coalesce((select prosrc like '%NEW.pos_no := nullif(btrim(NEW.pos_no)%' and prosrc like '%NEW.work_type := nullif(btrim(NEW.work_type)%'
                      and not prosecdef from fn where proname = 'object_gsr_items_touch'), false),
         'триггер «кто и когда»: пустые № п/п и вид работ — NULL'
  union all
  select 4, coalesce((select prosrc like '%''pos_no'', ''work_type''%' and prosecdef and proconfig @> array['application_name=osp:internal']
                      from fn where proname = 'object_gsr_log_write'), false),
         'история пишет правки № п/п и вида работ'
  union all
  select 5, coalesce((select prosrc like '%v_row.v ->> ''pos_no''%' and prosrc like '%v_row.v ->> ''work_type''%' and prosrc like '%ГПР меняет только администратор%'
                      and prosecdef and proconfig @> array['application_name=osp:internal'] from fn where proname = 'object_gsr_import'), false),
         'загрузка из Excel принимает № п/п и вид работ; только администратор'
  union all
  select 6, (select count(*) from pg_policies where schemaname = 'public' and tablename = 'object_gsr_items'
             and cmd in ('INSERT', 'UPDATE', 'DELETE') and coalesce(qual, '') || coalesce(with_check, '') like '%is_admin()%') = 3,
         'права позиций не тронуты: пишет только администратор'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
