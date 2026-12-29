-- После 20270422_doc_check_ai_analysis: три закрытые таблицы «ИИ-анализа» заявки ДП/ДС — столбцы, ограничения, внешние ключи,
-- правила по строкам (FORCE RLS, единственное правило — служебный пропуск), отсутствие выдач, функции osp-api, очередь уборки
-- объектов, комментарии. Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без таблиц и без схемы) —
-- FAIL, а не ошибка.
with
names(tbl) as (values ('doc_check_ai_analyses'), ('doc_check_ai_analysis_files'), ('doc_check_ai_analysis_links')),
tbl as (
  select n.tbl, c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
  from names n join pg_class c on c.oid = to_regclass('osp_private.' || n.tbl)
),
cols as (
  select t.tbl, a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null,
         pg_get_expr(d.adbin, d.adrelid) as def, a.attacl is not null as has_acl, col_description(t.oid, a.attnum) as note
  from tbl t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
),
cons as (
  select t.tbl, c.conname::text as name, c.convalidated as valid, c.contype, c.confdeltype, c.confrelid,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def,
         (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as keycols
  from tbl t join pg_constraint c on c.conrelid = t.oid
),
pol as (
  select t.tbl, p.polname::text as name, p.polcmd, p.polroles, pg_get_expr(p.polqual, p.polrelid) as qual,
         pg_get_expr(p.polwithcheck, p.polrelid) as wcheck
  from tbl t join pg_policy p on p.polrelid = t.oid
),
fn as (
  select p.proname::text as name, p.oid, p.prosecdef, coalesce(p.proconfig, '{}'::text[]) as config, p.proacl, p.proowner
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'osp_private' and p.proname like 'doc\_check\_ai\_%'
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols where tbl = 'doc_check_ai_analyses') = 24
       and (select count(*) from cols where tbl = 'doc_check_ai_analyses' and (name, typ, not_null) in (
            ('request_id', 'uuid', true), ('job_id', 'uuid', false), ('job_state', 'text', false), ('requested_by', 'uuid', false),
            ('requested_by_name', 'text', false), ('requested_at', 'timestamp with time zone', false), ('claimed_key_id', 'uuid', false),
            ('claimed_at', 'timestamp with time zone', false), ('lease_until', 'timestamp with time zone', false),
            ('attempts', 'integer', true), ('failed_at', 'timestamp with time zone', false), ('failure_code', 'text', false),
            ('job_corpus_hash', 'text', false), ('job_docs_hash', 'text', false), ('verdict', 'text', false),
            ('verdict_at', 'timestamp with time zone', false), ('verdict_job_id', 'uuid', false), ('verdict_docs_hash', 'text', false),
            ('verdict_payload_hash', 'text', false), ('comment', 'text', false), ('comment_by', 'uuid', false),
            ('comment_by_name', 'text', false), ('comment_at', 'timestamp with time zone', false), ('comment_version', 'integer', true))) = 24,
       'ИИ-анализ: строка на заявку — 24 столбца нужных типов'
  union all
  select 2, (select count(*) from cols where tbl = 'doc_check_ai_analysis_files') = 12
       and (select count(*) from cols where tbl = 'doc_check_ai_analysis_files' and (name, typ, not_null) in (
            ('id', 'uuid', true), ('request_id', 'uuid', true), ('job_id', 'uuid', true), ('position', 'integer', true),
            ('file_name', 'text', true), ('mime_type', 'text', true), ('size_bytes', 'bigint', true), ('sha256', 'text', true),
            ('s3_key', 'text', true), ('content_etag', 'text', false), ('api_key_id', 'uuid', false),
            ('created_at', 'timestamp with time zone', true))) = 12
       and (select count(*) from cols where tbl = 'doc_check_ai_analysis_links') = 4
       and (select count(*) from cols where tbl = 'doc_check_ai_analysis_links' and (name, typ, not_null) in (
            ('request_id', 'uuid', true), ('job_id', 'uuid', true), ('document_id', 'uuid', true), ('position', 'integer', true))) = 4,
       'ИИ-анализ: файлы — 12 столбцов, ссылки — 4'
  union all
  select 3, exists (select 1 from cons where tbl = 'doc_check_ai_analyses' and contype = 'p' and valid and keycols = array['request_id']::text[])
       and (select count(*) from cons where tbl = 'doc_check_ai_analyses' and contype = 'u' and valid
              and name in ('doc_check_ai_analyses_job_uniq', 'doc_check_ai_analyses_verdict_job_uniq')) = 2
       and (select count(*) from cons where tbl = 'doc_check_ai_analyses' and contype = 'c' and valid) = 8
       and exists (select 1 from cons where name = 'doc_check_ai_analyses_state_check' and def like '%''waiting''%''processing''%''done''%''failed''%')
       and exists (select 1 from cons where name = 'doc_check_ai_analyses_lease_check' and def like '%''processing''%lease_untilISNOTNULL%')
       and exists (select 1 from cons where name = 'doc_check_ai_analyses_attempts_check' and def like '%attempts>=0%' and def like '%attempts<=3%')
       and exists (select 1 from cons where name = 'doc_check_ai_analyses_verdict_check' and def like '%char_length(verdict)<=20000%')
       and exists (select 1 from cons where name = 'doc_check_ai_analyses_comment_check' and def like '%char_length(comment)<=4000%'),
       'ИИ-анализ: ключ — заявка, ID задания не повторяются; состояния, аренда, три захвата, пределы вердикта и комментария'
  union all
  select 4, exists (select 1 from cons where tbl = 'doc_check_ai_analysis_files' and contype = 'p' and valid and keycols = array['id']::text[])
       and exists (select 1 from cons where name = 'doc_check_ai_analysis_files_s3_key_uniq' and contype = 'u' and valid and keycols = array['s3_key']::text[])
       and (select count(*) from cons where tbl = 'doc_check_ai_analysis_files' and contype = 'c' and valid) = 4
       and exists (select 1 from cons where name = 'doc_check_ai_analysis_files_size_check' and def like '%size_bytes<=26214400%')
       and exists (select 1 from cons where name = 'doc_check_ai_analysis_files_s3_key_check'
                   and def like '%s3_key=%''doc-check-requests/''%request_id%''/ai/''%job_id%id%')
       and exists (select 1 from cons where tbl = 'doc_check_ai_analysis_links' and contype = 'p' and valid
                   and keycols = array['request_id', 'job_id', 'document_id']::text[]),
       'ИИ-анализ: файл до 25 МиБ, ключ объекта — в каталоге своей заявки и задания; ссылка на файл в задании — одна'
  union all
  select 5, (select count(*) from cons where contype = 'f') = 6
       and exists (select 1 from cons where tbl = 'doc_check_ai_analyses' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['request_id']::text[] and confrelid = to_regclass('public.doc_check_requests'))
       and exists (select 1 from cons where tbl = 'doc_check_ai_analyses' and contype = 'f' and valid and confdeltype = 'n'
                   and keycols = array['claimed_key_id']::text[] and confrelid = to_regclass('osp_private.api_keys'))
       and exists (select 1 from cons where tbl = 'doc_check_ai_analysis_files' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['request_id']::text[] and confrelid = to_regclass('osp_private.doc_check_ai_analyses'))
       and exists (select 1 from cons where tbl = 'doc_check_ai_analysis_files' and contype = 'f' and valid and confdeltype = 'n'
                   and keycols = array['api_key_id']::text[] and confrelid = to_regclass('osp_private.api_keys'))
       and exists (select 1 from cons where tbl = 'doc_check_ai_analysis_links' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['request_id']::text[] and confrelid = to_regclass('osp_private.doc_check_ai_analyses'))
       and exists (select 1 from cons where tbl = 'doc_check_ai_analysis_links' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['document_id']::text[] and confrelid = to_regclass('public.s3_documents')),
       'ИИ-анализ: всё уходит вместе с заявкой, ссылка — вместе с файлом портала; удалённый ключ API очищает отметку'
  union all
  select 6, (select count(*) from tbl where relrowsecurity and relforcerowsecurity) = 3
       and (select count(*) from pol) = 3
       and (select count(*) from pol where name = 'osp_internal' and polcmd = '*' and polroles = array[0::oid]
              and qual like '%bypass()%' and wcheck like '%bypass()%') = 3,
       'ИИ-анализ закрыт: правила по строкам включены и действуют на владельца, единственное правило — служебный пропуск'
  union all
  select 7, (select count(*) from tbl) = 3
       and not exists (select 1 from tbl, aclexplode(coalesce(tbl.relacl, acldefault('r', tbl.relowner))) x where x.grantee <> tbl.relowner)
       and not exists (select 1 from cols where has_acl)
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public', n.oid, 'USAGE'))
       and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname = 'public' and c.relname like 'doc\_check\_ai\_%'),
       'ИИ-анализ: никому ничего не выдано; таблицы только в закрытой схеме (шлюзу и PostgREST не видны)'
  union all
  select 8, (select count(*) from fn) = 23
       and (select count(*) from fn where name in ('doc_check_ai_cleanup', 'doc_check_ai_employee', 'doc_check_ai_key', 'doc_check_ai_drop_drafts',
              'doc_check_ai_expire', 'doc_check_ai_lock', 'doc_check_ai_job_request', 'doc_check_ai_state', 'doc_check_ai_comment_apply',
              'doc_check_ai_comment', 'doc_check_ai_request', 'doc_check_ai_withdraw', 'doc_check_ai_file', 'doc_check_ai_queue',
              'doc_check_ai_claim', 'doc_check_ai_file_check', 'doc_check_ai_file_begin', 'doc_check_ai_file_save', 'doc_check_ai_result', 'doc_check_ai_failure')
              and prosecdef and config @> array['application_name=osp:internal']) = 20
       and (select count(*) from fn where name in ('doc_check_ai_ts', 'doc_check_ai_gate', 'doc_check_ai_file_json') and not prosecdef) = 3
       and not exists (select 1 from fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) x where x.grantee <> fn.proowner),
       'ИИ-анализ: 23 функции; служебные — с отметкой пропуска; выполнять их, кроме владельца, некому'
  union all
  select 9, exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('osp_private.doc_check_ai_analysis_files') and not t.tgisinternal
                    and t.tgname = 'doc_check_ai_analysis_files_cleanup' and t.tgenabled = 'O' and t.tgtype = 9
                    and t.tgfoid = to_regprocedure('osp_private.doc_check_ai_cleanup()'))
       and to_regclass('osp_private.s3_upload_intents') is not null,
       'ИИ-анализ: удалённый файл ставит объект в очередь уборки (s3_upload_intents)'
  union all
  select 10, (select count(*) from tbl where obj_description(tbl.oid, 'pg_class') is not null) = 3
       and (select count(*) from cols where note is not null) = 40,
       'ИИ-анализ: у таблиц и у каждого из 40 столбцов есть комментарий'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
