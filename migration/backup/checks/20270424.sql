-- Проверка после 20270424_dc_request_talk.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции; до миграции отвечает FAIL, а не падает.
with
tbl as (
  select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('dc_request_comments', 'dc_request_talk_reads') and c.relkind = 'r'
),
con as (
  select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = to_regclass('public.dc_request_comments')
),
pol as (
  select tablename, policyname, cmd, coalesce(qual, with_check) as cond from pg_policies
  where schemaname = 'public' and tablename in ('dc_request_comments', 'dc_request_talk_reads')
),
fn as (
  select p.proname, p.prosecdef, coalesce(p.proconfig, '{}') cfg, pg_get_functiondef(p.oid) def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('dc_request_scope', 'dc_request_in_scope', 'dc_request_comments_stamp', 'dc_request_comments_history', 'dc_request_comments_keep',
    's3_documents_dc_chat_guard', 'dc_request_talk_since', 'dc_request_talk_clean', 'dc_request_talk_state', 'dc_request_talk_mark')
),
trg as (
  select t.tgname, c.relname, t.tgenabled, pg_get_triggerdef(t.oid) def
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not t.tgisinternal
    and t.tgname in ('dc_request_comments_stamp', 'dc_request_comments_history', 'dc_request_comments_keep',
                     's3_documents_dc_chat_attach', 's3_documents_dc_chat_change', 's3_documents_dc_chat_detach')
),
checks(n, ok, what) as (
  select 1, (select count(*) from con where (conname = 'dc_request_comments_body_check' and def like '%4000%' and def like '%jsonb_array_length(attachments)%')
               or (conname = 'dc_request_comments_attachments_check' and def like '%20%')
               or (def like 'FOREIGN KEY (request_id) REFERENCES %dc_requests(id) ON DELETE CASCADE')) = 3,
         'сообщения: текст или файлы, не больше 20 файлов, уходят вместе с заявкой'
  union all
  select 2, exists (select 1 from fn where proname = 'dc_request_comments_stamp' and not prosecdef and def like '%dc_request_chat_file_foreign%'
                      and def like '%dc_request_chat_file_posted%' and def like '%API: %' and def like '%dc_request_deleted%')
            and exists (select 1 from fn where proname = 's3_documents_dc_chat_guard' and not prosecdef and def like '%dc_request_chat_file_locked%'
                          and def like '%dc_request_chat_file_write%'),
         'автор и снимок файлов — от базы, внешняя программа подписана «API: »; отправленный файл не меняется и не удаляется'
  union all
  select 3, (select count(*) from trg where tgenabled = 'O') = 6
            and not exists (select 1 from trg where relname = 's3_documents' and def not like '%dc_request_chat%'),
         'триггеры включены, у файлов — только для категории обсуждения заявок на ДС'
  union all
  select 4, (select count(*) from tbl where relrowsecurity) = 2
            and (select count(*) from pol where tablename = 'dc_request_talk_reads') = 0
            and (select count(*) from pol where tablename = 'dc_request_comments' and cmd in ('SELECT', 'INSERT')
                   and cond like '%osp_can%' and cond like '%dc_request_scope%') = 2
            and (select count(*) from pol where tablename = 'dc_request_comments') = 2,
         'правила: читает и пишет раздел в пределах своих объектов, правки и удаления нет; отметки — только функциям'
  union all
  select 5, coalesce(has_table_privilege('authenticated', to_regclass('public.dc_request_comments'), 'select')
            and has_table_privilege('authenticated', to_regclass('public.dc_request_comments'), 'insert')
            and not has_table_privilege('authenticated', to_regclass('public.dc_request_comments'), 'update')
            and not has_table_privilege('authenticated', to_regclass('public.dc_request_comments'), 'delete')
            and not has_table_privilege('anon', to_regclass('public.dc_request_comments'), 'select')
            and not has_table_privilege('authenticated', to_regclass('public.dc_request_talk_reads'), 'select')
            and not has_table_privilege('anon', to_regclass('public.dc_request_talk_reads'), 'select'), false),
         'вошедший читает и добавляет сообщения; таблица отметок закрыта; гостю — ничего'
  union all
  select 6, coalesce(has_function_privilege('authenticated', to_regprocedure('public.dc_request_talk_state(bigint, jsonb)'), 'execute')
            and has_function_privilege('authenticated', to_regprocedure('public.dc_request_talk_mark(uuid, bigint)'), 'execute')
            and not has_function_privilege('anon', to_regprocedure('public.dc_request_talk_state(bigint, jsonb)'), 'execute')
            and not has_function_privilege('anon', to_regprocedure('public.dc_request_talk_mark(uuid, bigint)'), 'execute')
            and not has_function_privilege('authenticated', to_regprocedure('public.dc_request_talk_since(uuid)'), 'execute'), false),
         'вызвать можно только «прочитано» (вошедшему)'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
