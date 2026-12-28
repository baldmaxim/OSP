-- После 20270423_dc_request_board_order: у заявки на ДС — три места на доске (пустые по умолчанию, без NaN и
-- бесконечностей), смена этапа, статуса СТО или ОКС ставит заявку наверх колонки; функция триггера с правами
-- вызывающего, правила по строкам на месте.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
cols as (
  select column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema = 'public' and table_name = 'dc_requests'
    and column_name in ('board_order_stage', 'board_order_sto', 'board_order_oks')
),
fn as (
  select p.prosecdef, p.prosrc, p.proconfig from pg_proc p
  where p.oid = to_regprocedure('public.dc_requests_board_order()')
),
trg as (
  select t.tgrelid, t.tgattr, t.tgtype, t.tgenabled, t.tgfoid, t.tgqual from pg_trigger t
  where t.tgrelid = 'public.dc_requests'::regclass and t.tgname = 'dc_requests_board_order' and not t.tgisinternal
),
trg_cols as (
  select a.attname from trg t join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])
),
-- Выражение ограничения без скобок, пробелов, кавычек и приведений типов — его запись от версии базы не зависит.
lim as (
  select regexp_replace(pg_get_constraintdef(oid), '::(numeric|double precision)|[()''[:space:]]', '', 'g') as def
  from pg_constraint
  where conrelid = 'public.dc_requests'::regclass and contype = 'c' and conname = 'dc_requests_board_order_check'
    and convalidated
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols
              where data_type = 'double precision' and is_nullable = 'YES' and column_default is null) = 3,
         'dc_requests: три колонки места на доске (double precision, по умолчанию пусто)'
  union all
  select 2, exists (select 1 from lim where def = 'CHECKabsboard_order_stage<1000000000000'
                      || 'ANDabsboard_order_sto<1000000000000ANDabsboard_order_oks<1000000000000'),
         'ограничение: каждое из трёх мест — пусто или конечное число меньше 1e12 по модулю'
  union all
  -- 19 = BEFORE, UPDATE, FOR EACH ROW
  select 3, exists (select 1 from trg where tgenabled = 'O' and tgtype = 19 and tgqual is null
                      and tgfoid = to_regprocedure('public.dc_requests_board_order()')),
         'триггер dc_requests_board_order на месте, без условия WHEN, вызывает public.dc_requests_board_order()'
  union all
  select 4, (select count(*) from trg_cols where attname in ('status', 'sto_status', 'submission_check')) = 3,
         'триггер следит за этапом, статусом СТО и статусом ОКС'
  union all
  select 5, coalesce((select prosrc like '%board_order_stage%' and prosrc like '%board_order_sto%'
                        and prosrc like '%board_order_oks%' from fn), false),
         'смена статуса ставит заявку наверх колонки — по каждому из трёх наборов'
  union all
  select 6, coalesce((select not prosecdef from fn), false),
         'функция триггера — с правами вызывающего (не SECURITY DEFINER)'
  union all
  select 7, coalesce((select proconfig @> array['search_path=public, pg_temp'] from fn), false),
         'функция триггера — с search_path = public, pg_temp'
  union all
  select 8, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.dc_requests'::regclass),
         'dc_requests: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
