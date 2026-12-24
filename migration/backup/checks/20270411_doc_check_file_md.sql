-- После 20270411_doc_check_file_md: закрытая таблица .md к PDF заявки ДП/ДС — столбцы, уникальность (один .md на файл),
-- ограничения, внешние ключи, правила по строкам (FORCE RLS, единственное правило — служебный пропуск), отсутствие выдач,
-- функции osp-api и очередь уборки объектов, комментарии. Только чтение каталога; строки «OK …» / «FAIL …»; до применения
-- (в том числе без таблицы и без схемы) — FAIL, а не ошибка.
with
tbl as (
  select c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c where c.oid = to_regclass('osp_private.doc_check_file_md')
),
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null,
         pg_get_expr(d.adbin, d.adrelid) as def, a.attacl is not null as has_acl, a.attnum
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = to_regclass('osp_private.doc_check_file_md') and a.attnum > 0 and not a.attisdropped
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype, c.confdeltype, c.confrelid,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def,
         (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as keycols
  from pg_constraint c
  where c.conrelid = to_regclass('osp_private.doc_check_file_md')
),
pol as (
  select p.polname::text as name, p.polcmd, p.polroles, pg_get_expr(p.polqual, p.polrelid) as qual, pg_get_expr(p.polwithcheck, p.polrelid) as wcheck
  from pg_policy p where p.polrelid = to_regclass('osp_private.doc_check_file_md')
),
fn as (
  select p.proname::text as name, p.oid, p.prosecdef, coalesce(p.proconfig, '{}'::text[]) as config, p.proacl, p.proowner
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'osp_private' and p.proname like 'doc\_check\_md\_%'
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols) = 10
       and (select count(*) from cols where (name, typ, not_null) in (('id', 'uuid', true), ('source_document_id', 'uuid', true),
            ('s3_key', 'text', true), ('size_bytes', 'bigint', true), ('sha256', 'text', true), ('content_etag', 'text', false),
            ('uploaded_by', 'uuid', false), ('api_key_id', 'uuid', false), ('uploaded_by_name', 'text', true),
            ('created_at', 'timestamp with time zone', true))) = 10
       and (select count(*) from cols where def is not null) = 1
       and exists (select 1 from cols where name = 'created_at' and def = 'now()'),
       '.md: 10 столбцов нужных типов; обязательны все, кроме ETag и того, кто загрузил'
  union all
  select 2, exists (select 1 from cons where contype = 'p' and valid and keycols = array['id']::text[])
       and exists (select 1 from cons where name = 'doc_check_file_md_source_uniq' and contype = 'u' and valid
                   and keycols = array['source_document_id']::text[])
       and exists (select 1 from cons where name = 'doc_check_file_md_s3_key_uniq' and contype = 'u' and valid and keycols = array['s3_key']::text[]),
       '.md: первичный ключ id; один .md на файл (source_uniq); ключ объекта не повторяется'
  union all
  select 3, (select count(*) from cons where contype = 'c' and valid and name like 'doc\_check\_file\_md\_%') = 4
       and exists (select 1 from cons where name = 'doc_check_file_md_size_check' and def like '%size_bytes>=1%' and def like '%size_bytes<=5242880%')
       and exists (select 1 from cons where name = 'doc_check_file_md_sha256_check' and def like '%sha256~''^[0-9a-f]{64}$''%')
       and exists (select 1 from cons where name = 'doc_check_file_md_actor_check' and def like '%(uploaded_byISNULL)OR(api_key_idISNULL)%')
       and exists (select 1 from cons where name = 'doc_check_file_md_s3_key_check'
                   and def like '%s3_key~''^doc-check-requests/%' and def like '%"right"(s3_key,76)%' and def like '%source_document_id%'),
       '.md: размер 1…5 МиБ, sha256, не сотрудник и ключ сразу, ключ объекта — в каталоге своего файла'
  union all
  select 4, (select count(*) from cons where contype = 'f') = 2
       and exists (select 1 from cons where contype = 'f' and valid and confdeltype = 'c' and keycols = array['source_document_id']::text[]
                   and confrelid = to_regclass('public.s3_documents'))
       and exists (select 1 from cons where contype = 'f' and valid and confdeltype = 'n' and keycols = array['api_key_id']::text[]
                   and confrelid = to_regclass('osp_private.api_keys')),
       '.md: удаляется вместе с PDF (каскад); ключ API удалён — отметка ключа очищается'
  union all
  select 5, (select count(*) from tbl where relrowsecurity and relforcerowsecurity) = 1
       and (select count(*) from pol) = 1
       and exists (select 1 from pol where name = 'osp_internal' and polcmd = '*' and polroles = array[0::oid]
                   and qual like '%bypass()%' and wcheck like '%bypass()%'),
       '.md закрыт: правила по строкам включены и действуют на владельца, единственное правило — служебный пропуск'
  union all
  select 6, exists (select 1 from tbl)
       and not exists (select 1 from tbl, aclexplode(coalesce(tbl.relacl, acldefault('r', tbl.relowner))) x where x.grantee <> tbl.relowner)
       and not exists (select 1 from cols where has_acl)
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public', n.oid, 'USAGE'))
       and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname = 'public' and c.relname = 'doc_check_file_md'),
       '.md: никому ничего не выдано; таблица только в закрытой схеме (шлюзу и PostgREST не видна)'
  union all
  select 7, (select count(*) from fn) = 10
       and (select count(*) from fn where name in ('doc_check_md_cleanup', 'doc_check_md_actor', 'doc_check_md_source', 'doc_check_md_history',
              'doc_check_md_rows', 'doc_check_md_begin', 'doc_check_md_save', 'doc_check_md_delete')
              and prosecdef and config @> array['application_name=osp:internal']) = 8
       and (select count(*) from fn where name in ('doc_check_md_is_pdf', 'doc_check_md_json') and not prosecdef) = 2
       and not exists (select 1 from fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) x where x.grantee <> fn.proowner),
       '.md: 10 функций; служебные — с отметкой пропуска; выполнять их, кроме владельца, некому'
  union all
  select 8, exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('osp_private.doc_check_file_md') and not t.tgisinternal
                    and t.tgname = 'doc_check_file_md_cleanup' and t.tgenabled = 'O' and t.tgtype = 9
                    and t.tgfoid = to_regprocedure('osp_private.doc_check_md_cleanup()'))
       and to_regclass('osp_private.s3_upload_intents') is not null,
       '.md: удалённая строка ставит объект в очередь уборки (s3_upload_intents)'
  union all
  select 9, exists (select 1 from tbl where obj_description(tbl.oid, 'pg_class') is not null)
       and (select count(*) from tbl, cols where col_description(tbl.oid, cols.attnum) is not null) = 10,
       '.md: у таблицы и у каждого из 10 столбцов есть комментарий'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
