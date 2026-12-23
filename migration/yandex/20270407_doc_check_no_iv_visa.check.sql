-- После 20270407_doc_check_no_iv_visa: в списке статусов заявок (doc_check_requests_status_check) есть no_iv_visa («Нет визы
-- ИВ») и все прежние семь; заявок со статусом вне списка нет; правила по строкам на месте.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
con as (
  select pg_get_constraintdef(oid) as def from pg_constraint
  where conrelid = 'public.doc_check_requests'::regclass and conname = 'doc_check_requests_status_check'
),
checks(n, ok, what) as (
  select 1, coalesce((select def like '%''no_iv_visa''%' from con), false),
         'в списке статусов (doc_check_requests_status_check) есть no_iv_visa — «Нет визы ИВ»'
  union all
  select 2, coalesce((select bool_and(def like '%''' || s || '''%') from con,
                        unnest(array['new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan']) as s), false),
         'прежние семь статусов доски на месте'
  union all
  select 3, not exists (select 1 from public.doc_check_requests
                        where status not in ('no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan')),
         'заявок со статусом вне списка нет'
  union all
  select 4, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.doc_check_requests'::regclass),
         'doc_check_requests: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
