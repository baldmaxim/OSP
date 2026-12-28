-- Проверка после 20270423_dc_request_board_order.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: смотрит только каталог.
with
cols as (
  select column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema = 'public' and table_name = 'dc_requests'
    and column_name in ('board_order_stage', 'board_order_sto', 'board_order_oks')
),
fn as (
  select p.prosecdef, p.prosrc from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.proname = 'dc_requests_board_order'
),
trg as (
  select t.tgrelid, t.tgattr, t.tgtype, t.tgenabled from pg_trigger t
  where t.tgrelid = 'public.dc_requests'::regclass and t.tgname = 'dc_requests_board_order' and not t.tgisinternal
),
trg_cols as (
  select a.attname from trg t join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols
              where data_type = 'double precision' and is_nullable = 'YES' and column_default is null) = 3,
         'dc_requests: три колонки места на доске (double precision, по умолчанию пусто)'
  union all
  select 2, exists (select 1 from pg_constraint where conrelid = 'public.dc_requests'::regclass and contype = 'c'
                      and conname = 'dc_requests_board_order_check' and convalidated),
         'ограничение: место — пусто или конечное число меньше 1e12 по модулю'
  union all
  -- 19 = BEFORE, UPDATE, FOR EACH ROW
  select 3, exists (select 1 from trg where tgenabled = 'O' and tgtype = 19),
         'триггер dc_requests_board_order на месте'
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
  select 7, (select relrowsecurity from pg_class where oid = 'public.dc_requests'::regclass),
         'dc_requests: RLS на месте'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
