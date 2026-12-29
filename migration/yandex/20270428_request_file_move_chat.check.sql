-- После 20270428_request_file_move_chat: перенос файлов заявок в «Из обсуждения» и обратно. Только чтение; строки «OK …» / «FAIL …».
with
fn as (
  select n.nspname || '.' || p.proname as name, p.prosecdef, coalesce(p.proconfig, '{}'::text[]) as cfg, p.prosrc
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname, p.proname) in (('public', 's3_documents_doc_check_guard'), ('public', 's3_documents_doc_check_history'),
    ('public', 's3_documents_dc_chat_guard'), ('public', 's3_documents_request_posted_keep'), ('osp_private', 'doc_check_md_history'))
),
trg as (
  select t.tgname, pg_get_triggerdef(t.oid) def from pg_trigger t
  where t.tgrelid = to_regclass('public.s3_documents') and not t.tgisinternal and t.tgenabled = 'O'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from fn where name = 'public.s3_documents_doc_check_guard' and not prosecdef and prosrc like '%v_move%'
                      and prosrc like '%doc_check_chat_file_locked%' and prosrc like '%s3_document_immutable%' and prosrc like '%doc_check_file_edit%'),
         'заявки ДП/ДС: отправленный файл переносится между «Из обсуждения» и разделами, прочие запреты прежние'
  union all
  select 2, exists (select 1 from fn where name = 'public.s3_documents_dc_chat_guard' and not prosecdef
                      and prosrc like '%osp_can(''dc_requests'', ''edit'')%' and prosrc like '%dc_request_chat_file_locked%'
                      and prosrc like '%dc_request_chat_file_write%'),
         'заявки на ДС: то же, право — правка раздела и свой охват'
  union all
  select 3, exists (select 1 from fn where name = 'public.s3_documents_request_posted_keep' and prosecdef and 'application_name=osp:internal' = any (cfg)
                      and prosrc like '%request_file_posted%')
            and exists (select 1 from trg where tgname = 's3_documents_request_posted_keep' and def like '%BEFORE DELETE OR UPDATE%'),
         'отправленный файл не удаляется ни в каком разделе'
  union all
  select 4, exists (select 1 from fn where name = 'public.s3_documents_doc_check_history' and prosrc like '%doc_check_chat_moved%'),
         'история заявки ДП/ДС знает файлы, перенесённые в «Из обсуждения»'
  union all
  select 5, exists (select 1 from fn where name = 'osp_private.doc_check_md_history' and prosecdef and prosrc like '%файл из обсуждения%'),
         'история заявки на ДС не называет файл обсуждения при .md'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
