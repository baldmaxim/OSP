-- После 20270424_dc_request_talk: обсуждение заявок на ДС — сообщения и их файлы, охват по объектам, «прочитано» у каждого сотрудника.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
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
  select 4, (select count(*) from tbl where relrowsecurity and relforcerowsecurity) = 2
            and (select array_agg(policyname order by policyname) from pol where tablename = 'dc_request_talk_reads') = array['osp_internal']::name[]
            and (select array_agg(policyname order by policyname) from pol where tablename = 'dc_request_comments')
                = array['dc_request_comments_insert', 'dc_request_comments_read', 'osp_internal']::name[]
            and (select count(*) from pol where policyname in ('dc_request_comments_insert', 'dc_request_comments_read')
                   and cond like '%role_in%' and cond like '%osp_can%' and cond like '%dc_request_scope%') = 2
            and (select count(*) from osp_meta.policy_roles where schema_name = 'public' and table_name = 'dc_request_comments'
                   and roles = array['authenticated']) = 2,
         'правила действуют на владельца: читает и пишет раздел в пределах своих объектов, правки и удаления нет; отметки — только функциям'
  union all
  select 5, (select count(*) from fn where prosecdef and 'application_name=osp:internal' = any (cfg)
               and proname in ('dc_request_scope', 'dc_request_in_scope', 'dc_request_comments_history', 'dc_request_talk_since',
                               'dc_request_talk_state', 'dc_request_talk_mark')) = 6
            and exists (select 1 from fn where proname = 'dc_request_scope' and def like '%osp_object_scope%'),
         'служебные функции с отметкой пропуска; охват — общий для разделов'
  union all
  select 6, exists (select 1 from pg_policies where schemaname = 'public' and tablename = 's3_documents' and policyname = 'portal_employee_all'
                      and qual like '%dc_request_chat%dc_request_in_scope%' and qual like '%doc_check_request%' and qual like '%ref_exchange%'),
         'строки файлов обсуждения видны в пределах охвата, остальное правило чтения файлов прежнее'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
