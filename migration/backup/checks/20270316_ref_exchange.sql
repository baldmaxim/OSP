-- Проверка 20270316_ref_exchange на копии или проде (обмен справочников, только база Яндекса). Каждая строка — «OK …» или «FAIL …».
-- Только чтение каталога; до миграции — FAIL, а не ошибка (объекты ищутся через to_regclass / to_regprocedure).
with
pol as (
  select policyname, cmd, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename = 'ref_exchange_imports'
),
fns(name, args) as (values
  ('ref_exchange_apply', 'text, jsonb, jsonb'), ('ref_exchange_revert', 'uuid'), ('ref_exchange_attach_file', 'uuid, uuid')
),
s3 as (
  select regexp_replace(coalesce(qual, ''), '\s+', ' ', 'g') as qual from pg_policies
  where schemaname = 'public' and tablename = 's3_documents' and policyname = 'portal_employee_all'
),
checks(n, ok, what) as (
  select 1, coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.ref_exchange_imports')), false)
            and coalesce((select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = to_regclass('osp_private.ref_exchange_rows')), false),
         'обмен справочников: журнал загрузок и строки загрузок, правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 1
            and exists (select 1 from pol where policyname = 'ref_exchange_imports_read' and cmd = 'SELECT' and body like '%is_admin()%')
            and (select count(*) from pol) = 2,
         'обмен справочников: журнал читает только администратор, правил записи нет'
  union all
  select 3, (select count(*) from fns join pg_proc p on p.oid = to_regprocedure('public.' || fns.name || '(' || fns.args || ')')
             where p.prosecdef and p.proconfig @> array['application_name=osp:internal']) = 3,
         'обмен справочников: три служебные функции с отметкой пропуска'
  union all
  select 4, exists (select 1 from s3 where qual like '%WHEN ''ref_exchange''::text THEN%is_admin%')
            and exists (select 1 from s3 where qual like '%WHEN ''kp_manual_rate''::text THEN%' and qual like '%osp_contract_in_scope%'),
         'обмен справочников: файл книги читает только администратор, прежние ветки правила файлов на месте'
  union all
  select 5, to_regprocedure('osp_private.rx_timeout(text, text)') is not null
            and coalesce((select p.prosrc like '%osp_private.rx_timeout(v_role, current_setting(''request.path'', true))%'
                          from pg_proc p where p.oid = to_regprocedure('osp_private.pre_request()')), false)
            and coalesce((select p.prosrc like '%/rpc/ref_exchange_apply%' and p.prosrc like '%/rpc/ref_exchange_revert%' and p.prosrc like '%120s%'
                          from pg_proc p where p.oid = to_regprocedure('osp_private.rx_timeout(text, text)')), false),
         'обмен справочников: предел времени 120 с для записи и отмены задаёт pre_request (через osp_private.rx_timeout)'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
