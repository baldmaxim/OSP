-- После 20270401_counterparty_focus_user_jobs: очередь заданий импорта «Контур.Фокус» принимает двух владельцев (ключ API и сотрудник
-- портала), ключ повтора уникален отдельно у каждого, журнал базы называет задание импорта в записи об изменении карточки.
-- Проверки 20270330 описывают очередь до этого расширения (21 столбец, api_key_id NOT NULL, 12 ограничений) и после него не применяются.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без таблицы и без схемы) — FAIL, а не ошибка.
with
jcols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null
  from pg_attribute a
  where a.attrelid = to_regclass('osp_private.counterparty_focus_import_jobs') and a.attnum > 0 and not a.attisdropped
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype, c.confdeltype, c.confrelid,
         (select a.attname::text from pg_attribute a where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as col,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def
  from pg_constraint c
  where c.conrelid = to_regclass('osp_private.counterparty_focus_import_jobs')
),
idx as (
  select i.indexname::text as name, regexp_replace(i.indexdef, '\s+', ' ', 'g') as def from pg_indexes i
  where i.schemaname = 'osp_private' and i.tablename = 'counterparty_focus_import_jobs'
),
jobs as (
  select oid, relrowsecurity, relforcerowsecurity, relacl from pg_class where oid = to_regclass('osp_private.counterparty_focus_import_jobs')
),
fn as (
  select p.prosecdef, p.prosrc, p.proconfig from pg_proc p where p.oid = to_regprocedure('osp_private.data_audit_row()')
),
trg as (
  select t.tgname::text as name, t.tgtype, t.tgenabled, t.tgfoid, pg_get_triggerdef(t.oid) as def
  from pg_trigger t where t.tgrelid = to_regclass('public.counterparties') and not t.tgisinternal
),
checks(n, ok, what) as (
  select 1, (select count(*) from jcols where (name, typ, not_null) in (('id', 'uuid', true), ('api_key_id', 'uuid', false), ('user_id', 'uuid', false),
            ('owner_auth_source', 'text', false), ('owner_kc_issuer', 'text', false), ('owner_kc_subject', 'uuid', false), ('owner_access_grant', 'uuid', false),
            ('idempotency_key', 'text', false), ('request_fingerprint', 'text', false), ('report_date', 'date', true), ('file_name', 'text', true),
            ('file_sha256', 'text', true), ('file_size', 'integer', true), ('file_bytes', 'bytea', false), ('status', 'text', true), ('attempts', 'integer', true),
            ('max_attempts', 'integer', true), ('lease_token', 'uuid', false), ('lease_expires_at', 'timestamp with time zone', false),
            ('not_before', 'timestamp with time zone', true), ('created_at', 'timestamp with time zone', true), ('started_at', 'timestamp with time zone', false),
            ('finished_at', 'timestamp with time zone', false), ('result', 'jsonb', false), ('error_code', 'text', false),
            ('retain_until', 'timestamp with time zone', false))) = 26
       and (select count(*) from jcols) = 26,
       'таблица заданий импорта: 26 столбцов — владелец ключ API (api_key_id) или сотрудник (user_id, owner_auth_source, owner_kc_issuer, owner_kc_subject, owner_access_grant); оба владельца без NOT NULL'
  union all
  select 2, exists (select 1 from cons where name = 'counterparty_focus_import_jobs_owner_check' and contype = 'c' and valid and def like '%num_nonnulls(api_key_id,user_id)=1%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_owner_source_check' and contype = 'c' and valid
                   and def like '%owner_auth_sourceISNULL%owner_auth_source=ANY(ARRAY[''password''::text,''keycloak''::text])%'),
       'задание: ровно один владелец (ключ API или сотрудник); способ входа сотрудника — password или keycloak'
  union all
  select 3, exists (select 1 from cons where name = 'counterparty_focus_import_jobs_owner_fields_check' and contype = 'c' and valid
       and def like '%WHEN(user_idISNULL)THEN(num_nonnulls(owner_auth_source,owner_kc_issuer,owner_kc_subject,owner_access_grant)=0)%'
       and def like '%WHEN(owner_auth_source=''keycloak''::text)THEN((owner_kc_issuerISNOTNULL)AND(owner_kc_issuer<>''''::text)AND(owner_kc_subjectISNOTNULL)AND(owner_access_grantISNOTNULL))%'
       and def like '%WHEN(owner_auth_source=''password''::text)THEN(num_nonnulls(owner_kc_issuer,owner_kc_subject,owner_access_grant)=0)%'
       and def like '%ELSEfalse%'),
       'задание: у ключа API способ входа и связь с СУ-10 пусты; у сотрудника — способ входа задан, при keycloak заданы издатель, субъект и допуск, при password их нет'
  union all
  select 4, (select count(*) from cons where contype = 'c' and valid and name like 'counterparty\_focus\_import\_jobs\_%') = 15
       and (select count(*) from cons where contype = 'c' and valid and name in ('counterparty_focus_import_jobs_status_check', 'counterparty_focus_import_jobs_terminal_check',
            'counterparty_focus_import_jobs_running_check', 'counterparty_focus_import_jobs_result_check', 'counterparty_focus_import_jobs_sha256_check',
            'counterparty_focus_import_jobs_size_check', 'counterparty_focus_import_jobs_attempts_check', 'counterparty_focus_import_jobs_max_attempts_check',
            'counterparty_focus_import_jobs_file_check', 'counterparty_focus_import_jobs_retain_check', 'counterparty_focus_import_jobs_failed_check',
            'counterparty_focus_import_jobs_idempotency_check')) = 12,
       'задания импорта: 12 прежних ограничений (статусы, файл, срок хранения, ключ повтора и др.) на месте, всего 15 с тремя ограничениями владельца'
  union all
  select 5, exists (select 1 from cons where contype = 'f' and valid and col = 'api_key_id' and confdeltype = 'c' and confrelid = to_regclass('osp_private.api_keys'))
       and exists (select 1 from cons where contype = 'f' and valid and col = 'user_id' and confdeltype = 'c' and confrelid = to_regclass('auth.users'))
       and (select count(*) from cons where contype = 'f') = 2,
       'владелец задания: ключ API и учётка сотрудника — внешние ключи с каскадным удалением заданий'
  union all
  select 6, exists (select 1 from idx where name = 'counterparty_focus_import_jobs_idem_idx' and def like '%UNIQUE INDEX%(api_key_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_user_idem_idx'
                   and def like '%UNIQUE INDEX%(user_id, idempotency_key) WHERE ((user_id IS NOT NULL) AND (idempotency_key IS NOT NULL))%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_user_quota_idx' and def like '%(user_id, status) WHERE (user_id IS NOT NULL)%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_claim_idx' and def like '%(status, not_before, created_at)%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_retain_idx' and def like '%(retain_until)%'),
       'задания импорта: ключ повтора уникален отдельно у ключа API и у сотрудника; индекс квоты по сотруднику; индексы захвата и срока хранения'
  union all
  select 7, (select count(*) from jobs where relrowsecurity and relforcerowsecurity and relacl is null
       and (select count(*) from pg_policy p where p.polrelid = jobs.oid) = 1
       and exists (select 1 from pg_policy p where p.polrelid = jobs.oid and p.polname = 'osp_internal'
          and pg_get_expr(p.polqual, p.polrelid) like '%bypass()%'
          and pg_get_expr(p.polwithcheck, p.polrelid) like '%bypass()%')) = 1
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public', n.oid, 'USAGE'))
       and not coalesce(has_table_privilege('public', to_regclass('osp_private.counterparty_focus_import_jobs'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), true),
       'таблица заданий импорта закрыта: FORCE RLS, только служебный пропуск, никому ничего не выдано'
  union all
  select 8, exists (select 1 from fn where not prosecdef and coalesce(proconfig::text, '') like '%search_path=public, pg_temp%'
                      and prosrc like '%TG_ARGV%' and prosrc like '%to_jsonb(NEW) - v_hide%' and prosrc like '%to_jsonb(OLD) - v_hide%' and prosrc like '%_hidden_columns%'
                      and prosrc like '%current_setting(''osp.focus_import_job'', true)%' and prosrc like '%_focus_import_job%'
                      and prosrc like '%TG_TABLE_NAME = ''counterparties''%')
       and exists (select 1 from trg where name = 'osp_data_audit' and tgenabled in ('O', 'A') and tgtype = 29
                   and tgfoid = to_regprocedure('osp_private.data_audit_row()')
                   and def like '%data_audit_row(''focus_data'', ''focus_report_date'', ''focus_imported_at'', ''ogrn'', ''full_name'')%'),
       'журнал базы: запись о карточке в транзакции задания импорта называет задание (_focus_import_job, параметр osp.focus_import_job); значения скрытых полей отчёта по-прежнему не пишутся'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
