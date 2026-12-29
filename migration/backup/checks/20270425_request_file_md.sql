-- После 20270425_request_file_md: «.md» — ко всем нетекстовым файлам заявок ДП/ДС и заявок на ДС. Только чтение; строки «OK …» /
-- «FAIL …»; до применения (в том числе без таблицы 20270411) — FAIL, а не ошибка.
with
fn as (
  select p.proname::text as name, p.prosecdef, coalesce(p.proconfig, '{}'::text[]) as config, p.proacl, p.proowner, p.prosrc
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'osp_private' and p.proname in ('request_md_is_text', 'doc_check_md_source', 'doc_check_md_begin', 'doc_check_md_history')
),
key_check as (
  select regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def from pg_constraint c
  where c.conrelid = to_regclass('osp_private.doc_check_file_md') and c.conname = 'doc_check_file_md_s3_key_check' and c.contype = 'c' and c.convalidated
),
checks(n, ok, what) as (
  select 1, exists (select 1 from fn where name = 'request_md_is_text' and not prosecdef and prosrc like '%markdown%' and prosrc like '%docx%'),
         'текстовые файлы (md, txt, Word, rtf …) отличает osp_private.request_md_is_text'
  union all
  select 2, exists (select 1 from key_check where def like '%s3_key~''^doc-check-requests/%' and def like '%s3_key~''^dc-requests/%'
                    and def like '%"right"(s3_key,76)%'),
         'ключ объекта .md: каталог заявок ДП/ДС или заявок на ДС, своего файла'
  union all
  select 3, exists (select 1 from fn where name = 'doc_check_md_source' and prosecdef and config @> array['application_name=osp:internal']
                    and prosrc like '%osp_can(''dc_requests'', ''edit'')%' and prosrc like '%request_md_is_text%'
                    and prosrc like '%dc_request_chat%'),
         'источник .md: файлы обеих досок, кроме текстовых; у заявок на ДС — правка раздела'
  union all
  select 4, exists (select 1 from fn where name = 'doc_check_md_begin' and prosecdef and prosrc like '%''dc-requests/''%'),
         'загрузка .md: каталог объекта — по виду заявки'
  union all
  select 5, exists (select 1 from fn where name = 'doc_check_md_history' and prosecdef and prosrc like '%dc_request_audit_log%'
                    and prosrc like '%doc_check_request_audit_log%'),
         'история .md — в журнале своего вида заявки'
  union all
  select 6, (select count(*) from fn) = 4
       and not exists (select 1 from fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) x where x.grantee <> fn.proowner),
         'функции .md, кроме владельца, выполнять некому'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
