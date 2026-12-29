-- После 20270427_dc_request_notes_to_talk: примечания заявок на ДС — сообщения обсуждения; кто их видит и кто может писать.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции. Без текстов и имён.
with
col as (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'dc_request_comments' and column_name = 'is_note'
    and data_type = 'boolean' and is_nullable = 'NO' and column_default = 'false'
),
con as (
  select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = to_regclass('public.dc_request_comments')
),
trg as (
  select t.tgname, pg_get_triggerdef(t.oid) def
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not t.tgisinternal and t.tgenabled = 'O'
),
fn as (
  select p.proname, p.prosecdef, coalesce(p.proconfig, '{}') cfg, pg_get_functiondef(p.oid) def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('dc_requests_note_mirror', 'dc_request_comments_note_guard')
),
pol as (
  select tablename, regexp_replace(qual, '\s+', ' ', 'g') as qual from pg_policies
  where schemaname = 'public' and tablename in ('dc_request_comments', 'dc_request_audit_log')
    and permissive = 'PERMISSIVE' and cmd in ('ALL', 'SELECT') and policyname <> 'osp_internal'
),
-- Отметка — через to_jsonb: до миграции колонки нет, а проверка должна ответить FAIL, а не упасть.
msg as (
  select c.request_id, c.body from public.dc_request_comments c where to_jsonb(c) ->> 'is_note' = 'true'
),
note as (
  select r.notes is not distinct from m.body as copied, h.id is null as unlogged,
         -- То же правило, что у переноса: автор берётся, только если в последней записи нынешний текст.
         h.id is not null and not coalesce(jsonb_typeof(h.new_value) = 'string'
           and regexp_replace(h.new_value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g') = regexp_replace(r.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), false) as differs
  from public.dc_requests r left join msg m on m.request_id = r.id
  left join lateral (
    select a.id, a.new_value from public.dc_request_audit_log a
    where a.dc_request_id = r.id and a.field_name = 'notes'
    order by a.changed_at desc, a.id desc limit 1) h on true
  where r.notes ~ '[^[:space:]]'
),
-- Сообщение заявки с очищенным потом примечанием остаётся и расхождением не считается.
num as (
  select count(*) as notes, count(*) filter (where not copied) as missed, count(*) filter (where unlogged) as unlogged,
         count(*) filter (where differs) as differs,
         (select count(*) from msg) as messages
  from note
),
checks(n, ok, what) as (
  select 1, exists (select 1 from col)
            and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'dc_request_comments_note_idx'
                          and indexdef like 'CREATE UNIQUE INDEX%(request_id) WHERE is_note'),
         'отметка «Примечание»: колонка is_note, не больше одного сообщения на заявку'
  union all
  select 2, exists (select 1 from con where conname = 'dc_request_comments_body_check' and def like '%is_note%' and def like '%5000%' and def like '%4000%')
            and exists (select 1 from con where conname = 'dc_request_comments_note_check' and def like '%author_user_id IS NULL%'),
         'обычное сообщение — до 4000 знаков, «Примечание» — до 5000, без автора-пользователя и файлов'
  union all
  select 3, (select count(*) from trg where (tgname = 'dc_request_comments_note_insert' and def like '%BEFORE INSERT%new.is_note%')
                                        or (tgname = 'dc_request_comments_note_update' and def like '%BEFORE UPDATE%old.is_note%new.is_note%')
                                        or (tgname = 'dc_request_comments_note_delete' and def like '%BEFORE DELETE%old.is_note%')) = 3
            and exists (select 1 from fn where proname = 'dc_request_comments_note_guard' and def like '%pg_trigger_depth()%'
                          and def like '%osp.dc_note_mirror%' and def like '%dc_request_note_locked%'),
         'отметку ставит и ведёт только база: клиенту и ключу API — отказ'
  union all
  select 4, (select count(*) from trg where (tgname = 'dc_requests_note_mirror_insert' and def like '%AFTER INSERT ON public.dc_requests %')
                                        or (tgname = 'dc_requests_note_mirror_update' and def like '%AFTER UPDATE ON public.dc_requests %notes%')) = 2
            and exists (select 1 from fn where proname = 'dc_requests_note_mirror' and prosecdef and 'application_name=osp:internal' = any (cfg))
            and (select count(*) from trg where tgname in ('dc_request_comments_stamp', 'dc_request_comments_keep') and def like '%is_note%') = 2,
         'запись примечания повторяется в обсуждении; отметка автора и защита переписки — только у обычных сообщений'
  union all
  select 5, exists (select 1 from pol where tablename = 'dc_request_comments')
            and not exists (select 1 from pol where tablename = 'dc_request_comments' and qual not like '%NOT is_note%dc_request_scope%'),
         '«Примечание» в обсуждении не отдаётся сотрудникам с привязкой к объектам'
  union all
  select 6, exists (select 1 from pol where tablename = 'dc_request_audit_log')
            and not exists (select 1 from pol where tablename = 'dc_request_audit_log'
                              and qual not like '%field_name IS DISTINCT FROM ''notes''%dc_request_scope%'),
         'строки истории о примечании им тоже не отдаются'
  union all
  select 7, missed = 0,
         format('перенос: заявок с примечанием %s, сообщений «Примечание» %s, без такого же сообщения %s; по истории автор неизвестен: без записи %s, последняя запись о другом тексте %s',
                notes, messages, missed, unlogged, differs)
  from num
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
