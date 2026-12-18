-- После 20270330_counterparty_focus: поля отчёта Контур.Фокус в карточке контрагента, их согласованность, инвалидация при смене
-- ИНН и КПП, исключение полей из журнала базы, закрытая таблица заданий импорта и индекс списка внешнего API.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без таблицы и без схемы) — FAIL, а не ошибка.
with
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null, a.atthasdef as has_def
  from pg_attribute a
  where a.attrelid = to_regclass('public.counterparties') and a.attnum > 0 and not a.attisdropped
    and a.attname in ('ogrn', 'full_name', 'focus_data', 'focus_report_date', 'focus_imported_at')
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype, c.confdeltype, c.confrelid,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def
  from pg_constraint c
  where c.conrelid in (to_regclass('public.counterparties'), to_regclass('osp_private.counterparty_focus_import_jobs'))
),
trg as (
  select t.tgname::text as name, t.tgtype, t.tgenabled, t.tgfoid, t.tgrelid,
         pg_get_triggerdef(t.oid) as def,
         (select array_agg(a.attname::text order by a.attname) from unnest(t.tgattr::int2[]) k
            join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = k) as cols
  from pg_trigger t
  where t.tgrelid = to_regclass('public.counterparties') and not t.tgisinternal
),
fn as (
  select p.proname::text as name, p.prosecdef, p.prosrc, p.proconfig from pg_proc p
  where p.oid in (to_regprocedure('osp_private.counterparties_focus_invalidate()'), to_regprocedure('osp_private.data_audit_row()'))
),
jobs as (
  select oid, relrowsecurity, relforcerowsecurity, relacl from pg_class where oid = to_regclass('osp_private.counterparty_focus_import_jobs')
),
jcols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null
  from pg_attribute a
  where a.attrelid = to_regclass('osp_private.counterparty_focus_import_jobs') and a.attnum > 0 and not a.attisdropped
),
idx as (
  select i.indexname::text as name, regexp_replace(i.indexdef, '\s+', ' ', 'g') as def from pg_indexes i
  where (i.schemaname, i.tablename) in (('osp_private', 'counterparty_focus_import_jobs'), ('public', 'counterparties'))
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols) = 5
       and not exists (select 1 from cols where not_null or has_def)
       and (select count(*) from cols where (name, typ) in (('ogrn', 'text'), ('full_name', 'text'), ('focus_data', 'jsonb'),
            ('focus_report_date', 'date'), ('focus_imported_at', 'timestamp with time zone'))) = 5,
       'поля карточки: ogrn, full_name, focus_data, focus_report_date, focus_imported_at — нужных типов, пустые по умолчанию, без NOT NULL'
  union all
  select 2, exists (select 1 from cons where name = 'counterparties_focus_consistent' and contype = 'c' and valid
       and def like '%focus_dataISNULL%focus_report_dateISNULL%focus_imported_atISNULL%'
       and def like '%focus_report_dateISNOTNULL%focus_imported_atISNOTNULL%'
       and def like '%jsonb_typeof(focus_data)=''object''::text%'
       and def like '%focus_data?&ARRAY[''company''::text,''checks''::text,''finance''::text,''arbitration''::text,''enforcement''::text,''source''::text]%'
       and def like '%focus_data-ARRAY[''company''::text,''checks''::text,''finance''::text,''arbitration''::text,''enforcement''::text,''source''::text])=''{}''::jsonb%'),
       'три поля отчёта — вместе пусты или вместе заполнены; focus_data — объект ровно с шестью ключами (counterparties_focus_consistent)'
  union all
  select 3, exists (select 1 from trg join fn on fn.name = 'counterparties_focus_invalidate' and trg.tgfoid = to_regprocedure('osp_private.counterparties_focus_invalidate()')
       where trg.name = 'counterparties_focus_invalidate' and trg.tgtype = 19 and trg.tgenabled in ('O', 'A')
         and trg.cols = array['inn', 'kpp']::text[]
         and not fn.prosecdef and coalesce(fn.proconfig::text, '') like '%search_path=pg_catalog, pg_temp%'
         and fn.prosrc like '%OLD.inn%NEW.inn%' and fn.prosrc like '%OLD.kpp%NEW.kpp%'
         and position('u00a0' in fn.prosrc) > 0 and position('u202f' in fn.prosrc) > 0
         and position('upper(regexp_replace(coalesce(OLD.kpp' in fn.prosrc) > 0 and position('upper(regexp_replace(coalesce(NEW.kpp' in fn.prosrc) > 0),
       'смена ИНН или КПП: триггер BEFORE UPDATE OF inn, kpp сравнивает значения без пробельных символов (в том числе неразрывных), КПП — ещё и без учёта регистра'
  union all
  select 4, exists (select 1 from fn where name = 'data_audit_row' and not prosecdef
                      and prosrc like '%TG_ARGV%' and prosrc like '%v_hide%' and prosrc like '%to_jsonb(NEW) - v_hide%' and prosrc like '%to_jsonb(OLD) - v_hide%'
                      and prosrc like '%_hidden_columns%')
       and exists (select 1 from trg where name = 'osp_data_audit' and tgenabled in ('O', 'A') and tgtype = 29
                   and tgfoid = to_regprocedure('osp_private.data_audit_row()')
                   and def like '%data_audit_row(''focus_data'', ''focus_report_date'', ''focus_imported_at'', ''ogrn'', ''full_name'')%'),
       'журнал базы: у public.counterparties значения focus_data, focus_report_date, focus_imported_at, ogrn, full_name в журнал не попадают (INSERT, UPDATE, DELETE) — только имена в _hidden_columns'
  union all
  select 5, (select count(*) from jobs where relrowsecurity and relforcerowsecurity and relacl is null
       and (select count(*) from pg_policy p where p.polrelid = jobs.oid) = 1
       and exists (select 1 from pg_policy p where p.polrelid = jobs.oid and p.polname = 'osp_internal'
          and pg_get_expr(p.polqual, p.polrelid) like '%bypass()%'
          and pg_get_expr(p.polwithcheck, p.polrelid) like '%bypass()%')) = 1
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public', n.oid, 'USAGE'))
       and not coalesce(has_table_privilege('public', to_regclass('osp_private.counterparty_focus_import_jobs'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), true),
       'таблица заданий импорта закрыта: FORCE RLS, только служебный пропуск, никому ничего не выдано'
  union all
  select 6, (select count(*) from jcols where (name, typ, not_null) in (('id', 'uuid', true), ('api_key_id', 'uuid', true), ('idempotency_key', 'text', false),
            ('request_fingerprint', 'text', false), ('report_date', 'date', true), ('file_name', 'text', true), ('file_sha256', 'text', true),
            ('file_size', 'integer', true), ('file_bytes', 'bytea', false), ('status', 'text', true), ('attempts', 'integer', true),
            ('max_attempts', 'integer', true), ('lease_token', 'uuid', false), ('lease_expires_at', 'timestamp with time zone', false),
            ('not_before', 'timestamp with time zone', true), ('created_at', 'timestamp with time zone', true), ('started_at', 'timestamp with time zone', false),
            ('finished_at', 'timestamp with time zone', false), ('result', 'jsonb', false), ('error_code', 'text', false),
            ('retain_until', 'timestamp with time zone', false))) = 21
       and (select count(*) from jcols) = 21,
       'таблица заданий импорта: 21 столбец по контракту этапов'
  union all
  select 7, (select count(*) from cons where valid and contype = 'c' and name like 'counterparty\_focus\_import\_jobs\_%') = 12
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_status_check' and def like '%status=ANY(ARRAY[''queued''::text,''running''::text,''succeeded''::text,''failed''::text])%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_terminal_check'
                   and def like '%status<>ALL(ARRAY[''succeeded''::text,''failed''::text])%file_bytesISNULL%finished_atISNOTNULL%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_running_check'
                   and def like '%status<>''running''::text%lease_tokenISNOTNULL%lease_expires_atISNOTNULL%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_result_check'
                   and def like '%status<>''succeeded''::text%resultISNOTNULL%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_sha256_check' and def like '%file_sha256~''^[0-9a-f]{64}$''%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_size_check' and def like '%file_size>0%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_attempts_check' and def like '%attempts>=0%attempts<=max_attempts%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_max_attempts_check' and def like '%max_attempts>=1%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_file_check'
                   and def like '%status=ANY(ARRAY[''succeeded''::text,''failed''::text])%file_bytesISNOTNULL%octet_length(file_bytes)=file_size%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_retain_check'
                   and def like '%status<>ALL(ARRAY[''succeeded''::text,''failed''::text])%retain_untilISNOTNULL%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_failed_check'
                   and def like '%status<>''failed''::text%error_codeISNOTNULL%')
       and exists (select 1 from cons where name = 'counterparty_focus_import_jobs_idempotency_check'
                   and def like '%idempotency_keyISNULL%request_fingerprintISNOTNULL%char_length(idempotency_key)>=1%char_length(idempotency_key)<=200%')
       and exists (select 1 from cons where contype = 'f' and valid and confdeltype = 'c' and confrelid = to_regclass('osp_private.api_keys')),
       'задания импорта: статус из четырёх; ожидающее и выполняющееся — с файлом нужного размера; конечное — без файла, с временем завершения и сроком хранения; failed — с кодом ошибки; running — с токеном и сроком; succeeded — с итогом; sha256, размер, попытки, ключ повтора с отпечатком запроса; ключ API — каскадом'
  union all
  select 8, exists (select 1 from idx where name = 'counterparty_focus_import_jobs_idem_idx' and def like '%UNIQUE INDEX%(api_key_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_claim_idx' and def like '%(status, not_before, created_at)%')
       and exists (select 1 from idx where name = 'counterparty_focus_import_jobs_retain_idx' and def like '%(retain_until)%'),
       'задания импорта: уникальный ключ повтора (при непустом ключе), индекс захвата и индекс срока хранения'
  union all
  select 9, exists (select 1 from idx where name = 'idx_counterparties_active_name_id' and def like '%(name, id) WHERE (deleted_at IS NULL)%'),
       'список внешнего API: индекс (name, id) у неудалённых контрагентов'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
