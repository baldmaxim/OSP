-- После 20270426_doc_check_alert_reasons: три повода обязательного окна по заявкам доски ДП/ДС; миграция сама уведомлений не заводит.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции. Последняя строка —
-- сведения: у скольких тендеров инженер окна не получит — не связать с учёткой по ФИО или раздел заявок ему закрыт (только числа).
with
people as (
  select ur.user_id, lower(regexp_replace(btrim(translate(ur.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) as nm
  from public.user_roles ur
  where ur.is_approved and ur.is_blocked is not true and ur.role <> 'contractor' and ur.counterparty_id is null
    and nullif(btrim(ur.full_name), '') is not null
),
engineers as (
  select t.id, lower(regexp_replace(btrim(translate(c.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) as nm
  from public.tenders t join public.contacts c on c.id = t.responsible_contact_id
  where t.deleted_at is null and t.parent_tender_id is null and t.tender_type is distinct from 'materials'
),
-- Кому открыт раздел заявок: без этого права окна не будет, хотя учётка нашлась (администраторам открыт всегда).
viewers as (
  select ur.user_id from public.user_roles ur
  where ur.role = 'admin'
     or exists (select 1 from public.superadmins s where s.user_id = ur.user_id)
     or exists (select 1 from public.role_permissions rp
                where rp.role = ur.role and rp.section = 'doc_check_requests' and rp.can_view)
),
matched as (
  select e.id, count(distinct p.user_id) as n, count(v.user_id) as seeing
  from engineers e
  left join people p on p.nm = e.nm or left(p.nm, length(e.nm) + 1) = e.nm || ' ' or left(e.nm, length(p.nm) + 1) = p.nm || ' '
  left join viewers v on v.user_id = p.user_id
  group by e.id
),
col as (
  select column_name, data_type, is_nullable, column_default from information_schema.columns
  where table_schema = 'public' and table_name = 'doc_check_assign_alerts'
),
con as (
  select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = to_regclass('public.doc_check_assign_alerts')
),
fns as (
  select p.oid, p.proname, p.prosecdef, p.prosrc, coalesce(array_to_string(p.proconfig, ','), '') as cfg,
         pg_get_function_result(p.oid) as result
  from pg_proc p
  where p.oid in (to_regprocedure('public.doc_check_assign_alert()'), to_regprocedure('public.doc_check_assign_my_alerts()'),
                  to_regprocedure('public.doc_check_assign_alerts_ack(uuid[])'))
),
trg as (
  select tgenabled, pg_get_triggerdef(oid) as def from pg_trigger
  where tgrelid = 'public.doc_check_requests'::regclass and tgname = 'doc_check_assign_alert' and not tgisinternal
),
checks(n, ok, what) as (
  select 1, exists (select 1 from col where column_name = 'reason' and data_type = 'text' and is_nullable = 'NO'
                      and column_default like '''assignee''%'),
         'doc_check_assign_alerts.reason: повод обязателен, прежние строки — «исполнитель»'
  union all
  select 2, exists (select 1 from col where column_name = 'tender_id' and data_type = 'uuid' and is_nullable = 'YES'),
         'doc_check_assign_alerts.tender_id: uuid, может быть пустым'
  union all
  select 3, coalesce((select def like '%assignee%' and def like '%psdc%' and def like '%tender_engineer%' from con
                      where conname = 'doc_check_assign_alerts_reason_check'), false),
         'поводы только assignee, psdc, tender_engineer'
  union all
  select 4, exists (select 1 from con where def = 'UNIQUE (request_id, user_id, reason)'),
         'одна строка на заявку, человека и повод'
  union all
  select 5, coalesce((select tgenabled = 'O' and def like '%assignee_ids%' and def like '%psdc_responsible_id%'
                        and def like '%tender_id%' and def like '%doc_type%' from trg), false),
         'триггер doc_check_assign_alert включён: исполнители, ответственный за ПСДЦ, тендер и вид заявки'
  union all
  select 6, (select count(*) = 3 and bool_and(prosecdef and cfg like '%application_name=osp:internal%' and cfg like '%search_path=public%')
             from fns),
         'три служебные функции с отметкой osp:internal и своим search_path'
  union all
  select 7, exists (select 1 from fns where proname = 'doc_check_assign_my_alerts' and result like '%reason text, doc_type text)'),
         'doc_check_assign_my_alerts(): в ответе повод и вид заявки'
  union all
  select 8, exists (select 1 from fns where proname = 'doc_check_assign_my_alerts' and prosrc like '%doc_check_scope()%'
                      and prosrc like '%osp_can(''doc_check_requests'', ''view'')%' and prosrc like '%osp_is_employee()%'
                      and prosrc like '%s.role = ''lawyer'' AND%' and prosrc like '%s.role = ''economist'' AND%'),
         'окно отдаёт только тем, кому открыты раздел доски и объект заявки; исполнителю — пока он юрист, за ПСДЦ — пока экономист'
  union all
  select 9, coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.doc_check_assign_alerts')), false),
         'doc_check_assign_alerts: RLS включён'
  union all
  select 10, (select relforcerowsecurity from pg_class where oid = 'public.doc_check_assign_alerts'::regclass)
             and (select count(*) = 1 and bool_and(policyname = 'osp_internal') from pg_policies
                  where schemaname = 'public' and tablename = 'doc_check_assign_alerts'),
         'doc_check_assign_alerts: RLS действует на владельца, только служебные операции'
  union all
  select 11, not exists (select 1 from public.doc_check_assign_alerts where reason <> 'assignee'),
         'миграция уведомлений не завела: по прежним назначениям окна не всплывают'
  union all
  select 101, true, 'информация: тендеров, доступных для заявки, с ответственным инженером — ' || count(*)
         || ', из них без единственной учётки по ФИО (окна не будет) — ' || count(*) filter (where n <> 1)
         || ', с учёткой без права смотреть раздел заявок (окна не будет) — ' || count(*) filter (where n = 1 and seeing = 0)
  from matched
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
