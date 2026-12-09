-- После 20270316_ref_exchange: обмен справочников — журнал загрузок, строки загрузок, три служебные функции, правило чтения файла книги.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
-- До миграции отвечает FAIL, а не падает: объекты ищутся через to_regclass / to_regprocedure.
with
pol as (
  select policyname, cmd, coalesce(qual, '') || coalesce(with_check, '') as body from pg_policies
  where schemaname = 'public' and tablename = 'ref_exchange_imports'
),
rpol as (
  select policyname from pg_policies where schemaname = 'osp_private' and tablename = 'ref_exchange_rows'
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
         'журнал загрузок и строки загрузок: правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 1
            and (select count(*) from pol where policyname <> 'osp_internal') = 1
            and exists (select 1 from pol where policyname = 'ref_exchange_imports_read' and cmd = 'SELECT'
                        and body like '%role_in(%authenticated%' and body like '%is_admin()%')
            and (select count(*) from osp_meta.policy_roles pr where pr.schema_name = 'public' and pr.table_name = 'ref_exchange_imports'
                   and pr.policy_name = 'ref_exchange_imports_read' and pr.roles = array['authenticated']) = 1,
         'журнал: пропуск служебных функций и одно правило чтения — только администратору; правил записи нет'
  union all
  select 3, (select count(*) from rpol) = 1 and exists (select 1 from rpol where policyname = 'osp_internal')
            and (select relacl is null from pg_class where oid = to_regclass('osp_private.ref_exchange_rows')),
         'строки загрузок (закрытая схема): только пропуск служебных функций, выдач нет'
  union all
  select 4, (select count(*) from fns join pg_proc p on p.oid = to_regprocedure('public.' || fns.name || '(' || fns.args || ')')
             where p.prosecdef and p.proconfig @> array['application_name=osp:internal'] and p.proconfig::text like '%search_path=public, pg_temp%') = 3
            and not exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.ref_exchange_apply(text, jsonb, jsonb)'),
                   to_regprocedure('public.ref_exchange_revert(uuid)')) and coalesce(p.proconfig::text, '') like '%statement_timeout%')
            and (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.ref_exchange_apply(text, jsonb, jsonb)'),
                   to_regprocedure('public.ref_exchange_revert(uuid)')) and p.proconfig @> array['max_parallel_workers_per_gather=0']) = 2,
         'три служебные функции: с отметкой пропуска и фиксированным search_path; запись и отмена — без параллельных планов и без предела времени в определении (его ставит pre_request: 120 с этим двум путям)'
  union all
  select 5, (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'osp_private' and p.proname like 'rx\_%' and not p.prosecdef
               and coalesce(p.proconfig::text, '') not like '%osp:internal%') = 13
            and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'osp_private' and p.proname like 'rx\_%' and (p.prosecdef or coalesce(p.proconfig::text, '') like '%osp:internal%')) = 0,
         'помощники обмена — в закрытой схеме, без прав владельца и без отметки пропуска'
  union all
  select 6, not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                        where n.nspname in ('public', 'osp_private') and (p.proname like 'ref\_exchange\_%' or p.proname like 'rx\_%')
                          and p.prosrc ~ 'osp_auth'),
         'функции обмена не упоминают закрытую схему своего входа (правило 12 проверки прав)'
  union all
  select 7, exists (select 1 from s3 where qual like '%WHEN ''ref_exchange''::text THEN%is_admin%')
            and exists (select 1 from s3 where qual like '%osp_contract_in_scope%' and qual like '%can_see_task%'
                        and qual like '%WHEN ''kp_manual_rate''::text THEN%' and qual like '%WHEN ''psdc_source''::text THEN%'
                        and qual like '%osp_private.bypass()%' and qual like '%role_in(%')
            -- Копия прежнего правила: таблица может ещё не существовать — читается запросом из строки, и только если она есть.
            and case when to_regclass('osp_private.policy_backup_20270316') is null then false
                     else (xpath('/row/c/text()', query_to_xml('select count(*) as c from osp_private.policy_backup_20270316 where table_name = ''s3_documents'' and policy_name = ''portal_employee_all''', false, true, '')))[1]::text::integer = 1 end,
         'файл книги читает только администратор (ветка в правиле s3_documents); прежние ветки на месте; прежний текст правила сохранён'
  union all
  select 8, exists (select 1 from pg_constraint c where c.conrelid = to_regclass('osp_private.ref_exchange_rows') and c.contype = 'f'
                      and c.confrelid = to_regclass('public.ref_exchange_imports') and c.confdeltype = 'c')
            and exists (select 1 from pg_constraint c where c.conrelid = to_regclass('public.ref_exchange_imports') and c.contype = 'f'
                          and c.confrelid = to_regclass('public.s3_documents') and c.confdeltype = 'n')
            and exists (select 1 from pg_constraint c where c.conrelid = to_regclass('public.ref_exchange_imports') and c.conname = 'ref_exchange_imports_reverted' and c.contype = 'c')
            and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'ref_exchange_imports_operation_idx'
                        and indexdef like '%UNIQUE%(operation_id)%WHERE%operation_id IS NOT NULL%'),
         'связи: строки загрузки — каскадом; файл книги — с обнулением ссылки; отмена — с временем и автором; ключ операции — уникальный'
  union all
  -- Предел времени: выбор по роли и пути — чистая функция (вызов pre_request менял бы настройки транзакции миграции); pre_request её
  -- вызывает; прежнее тело pre_request сохранено для отката. Функция может ещё не существовать — вызывается запросом из строки.
  select 9, to_regprocedure('osp_private.rx_timeout(text, text)') is not null
            and coalesce((select p.prosrc like '%osp_private.rx_timeout(v_role, current_setting(''request.path'', true))%'
                                 and p.prosrc like '%set_config(''TimeZone'', ''UTC'', true)%'
                                 and p.prosrc like '%set_config(''application_name'', ''osp-postgrest'', true)%'
                          from pg_proc p where p.oid = to_regprocedure('osp_private.pre_request()')), false)
            and case when to_regprocedure('osp_private.rx_timeout(text, text)') is null then false
                     else (xpath('/row/c/text()', query_to_xml($q$select concat_ws('|',
                            osp_private.rx_timeout('authenticated', '/rpc/ref_exchange_apply'), osp_private.rx_timeout('authenticated', '/rpc/ref_exchange_revert'),
                            osp_private.rx_timeout('authenticated', '/rpc/ref_exchange_attach_file'), osp_private.rx_timeout('authenticated', '/rpc/tenders'),
                            osp_private.rx_timeout('authenticated', NULL), osp_private.rx_timeout('authenticated', '/rpc/ref_exchange_apply/'),
                            osp_private.rx_timeout('anon', '/rpc/ref_exchange_apply'), osp_private.rx_timeout('service_role', '/rpc/tenders')) as c $q$, false, true, '')))[1]::text
                          = '120s|120s|30s|30s|30s|30s|3s|120s' end
            and case when to_regclass('osp_private.policy_backup_20270316') is null then false
                     else (xpath('/row/c/text()', query_to_xml('select count(*) as c from osp_private.policy_backup_20270316 where table_name = ''osp_private.pre_request()'' and policy_name = ''function'' and qual like ''CREATE OR REPLACE FUNCTION osp_private.pre_request()%''', false, true, '')))[1]::text::integer = 1 end,
         'предел времени: 120 с вошедшему только на путях записи и отмены обмена, на прочих — 30 с, анониму — 3 с, служебным — 120 с; прежнее тело pre_request сохранено'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
