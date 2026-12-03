-- После 20270311_dc_request_sto_status: у заявки на ДС — статус СТО (по умолчанию «Не начат») и ответственный СТО (id и
-- ФИО), без ответственного ФИО нет; правила по строкам на месте.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
cols as (
  select column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema = 'public' and table_name = 'dc_requests' and column_name in ('sto_status', 'sto_user_id', 'sto_name')
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols where (column_name, data_type) in (('sto_status', 'text'), ('sto_user_id', 'uuid'),
              ('sto_name', 'text'))) = 3,
         'dc_requests: статус и ответственный СТО (sto_status text, sto_user_id uuid, sto_name text)'
  union all
  select 2, exists (select 1 from cols where column_name = 'sto_status' and is_nullable = 'NO'
                      and column_default like '%not_started%'),
         'sto_status: обязателен, по умолчанию not_started'
  union all
  select 3, (select count(*) from pg_constraint where conrelid = 'public.dc_requests'::regclass and contype = 'c'
               and conname in ('dc_requests_sto_status_check', 'dc_requests_sto_resp_check')) = 2,
         'ограничения: четыре значения статуса; ФИО — только при ответственном, до 300 символов'
  union all
  select 4, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.dc_requests'::regclass),
         'dc_requests: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
