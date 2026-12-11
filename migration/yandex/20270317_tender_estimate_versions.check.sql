-- После 20270317_tender_estimate_versions: версии вкладки «ВОР» — таблица версий, версия и отметка у строк ВОР, бэкфилл, сторож
-- строк, функция замены, права под одну учётку (версии читает просмотр «Тендеров» или «Тендеров на материалы», пишет только функция).
-- Строки «OK …» / «FAIL …»; до миграции — FAIL, а не ошибка (данные сверяются только когда таблица и столбцы есть, query_to_xml);
-- выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции — видит все строки.
with
t as (
  select c.relname, c.relrowsecurity and c.relforcerowsecurity as forced
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname = 'tender_estimate_versions'
),
pol as (
  select policyname, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as chk from pg_policies
  where schemaname = 'public' and tablename = 'tender_estimate_versions'
),
fn as (
  select p.proname, p.prosecdef, p.prosrc as body, coalesce(p.proconfig::text, '') ~ 'application_name=osp:internal' as marked
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('tender_estimate_items_guard', 'tender_estimate_replace')
),
trg as (
  select tg.tgname, tg.tgtype from pg_trigger tg
  where tg.tgrelid = to_regclass('public.tender_estimate_items') and not tg.tgisinternal and tg.tgname = 'tender_estimate_items_guard'
),
col as (
  select a.attname, a.attnotnull, format_type(a.atttypid, a.atttypmod) as typ from pg_attribute a
  where a.attrelid = to_regclass('public.tender_estimate_items') and not a.attisdropped
    and a.attname in ('version_id', 'superseded_at', 'source_item_id', 'source_material_id')
),
fk as (
  select conrelid, confrelid, confdeltype from pg_constraint
  where contype = 'f' and (conrelid = to_regclass('public.tender_estimate_versions')
     or (conrelid = to_regclass('public.tender_estimate_items') and confrelid = to_regclass('public.tender_estimate_versions')))
),
idx as (
  select indexrelid::regclass::text as name, indisunique, pg_get_expr(indpred, indrelid) as pred from pg_index
  where indrelid in (to_regclass('public.tender_estimate_items'), to_regclass('public.tender_estimate_versions'))
),
checks(n, ok, what) as (
  select 1, (select count(*) from t) = 1 and coalesce((select bool_and(forced) from t), false),
         'таблица версий ВОР: правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 1
            and (select count(*) from pol) = 2
            and exists (select 1 from pol where policyname = 'estimate_versions_read' and cmd = 'SELECT'
                          and qual like '%role_in(%authenticated%' and qual like '%osp_can(%tenders%view%'
                          and qual like '%osp_can(%tenders_materials%view%'),
         'пропуск служебных операций и одна политика — чтение при просмотре «Тендеров» или «Тендеров на материалы»; записи нет'
  union all
  select 3, (select count(*) from osp_meta.policy_roles where schema_name = 'public' and table_name = 'tender_estimate_versions'
               and policy_name = 'estimate_versions_read' and roles = array['authenticated']) = 1,
         'запись о ролях политики чтения'
  union all
  select 4, (select count(*) from fn) = 2 and coalesce((select bool_and(prosecdef and marked) from fn), false)
            and (exists (select 1 from fn where proname = 'tender_estimate_replace' and body like '%osp_object_scope()%' and body like '%tender_estimate_scope:%' and body like '%FOR SHARE%')
              or (exists (select 1 from fn where proname = 'tender_estimate_replace' and body like '%osp_private.tender_estimate_replace_impl%')
                and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                  where n.nspname='osp_private' and p.proname='tender_estimate_replace_impl' and p.prosrc like '%osp_object_scope()%'))),
         'сторож строк ВОР и функция замены — служебные (SECURITY DEFINER) с отметкой osp:internal'
  union all
  -- tgtype: 1 — на строку, 2 — BEFORE, 4 — INSERT, 8 — DELETE, 16 — UPDATE.
  select 5, (select count(*) from trg where tgtype & (1 | 2 | 4 | 8 | 16) = (1 | 2 | 4 | 8 | 16)) = 1,
         'сторож стоит на строках ВОР: до вставки, правки и удаления каждой строки'
  union all
  select 6, (select count(*) from col) = 4
            and exists (select 1 from col where attname = 'version_id' and attnotnull and typ = 'uuid')
            and exists (select 1 from col where attname = 'superseded_at' and not attnotnull and typ = 'timestamp with time zone'),
         'у строки ВОР — версия (обязательна), отметка прежней версии и позиция EstiMat'
  union all
  select 7, (select count(*) from fk where conrelid = to_regclass('public.tender_estimate_items') and confdeltype = 'c') = 1
            and exists (select 1 from fk where conrelid = to_regclass('public.tender_estimate_versions')
                          and confrelid = 'public.tenders'::regclass and confdeltype = 'c'),
         'тендер удалили — версии и строки ушли каскадом'
  union all
  select 8, not exists (select 1 from pg_constraint where conname = 'tender_estimate_items_tender_id_estimate_row_key')
            and exists (select 1 from idx where name = 'tender_estimate_items_current_row_key' and indisunique
                          and pred = '(superseded_at IS NULL)')
            and exists (select 1 from idx where name = 'tender_estimate_versions_current_key' and indisunique
                          and pred = '(superseded_at IS NULL)'),
         'номер строки уникален среди текущих строк ВОР; текущая версия у тендера и ВОР — одна'
  union all
  select 9, case when (select count(*) from t) = 0 or (select count(*) from col) < 4 then false
                 else (xpath('/row/ok/text()', query_to_xml(
                   'select not exists (select 1 from public.tender_estimate_items i where i.version_id is null)
                       and not exists (select 1 from public.tender_estimate_versions v
                                        where v.rows_count <> (select count(*) from public.tender_estimate_items i where i.version_id = v.id))
                       and not exists (select 1 from public.tender_estimate_items i join public.tender_estimate_versions v on v.id = i.version_id
                                        where i.superseded_at is distinct from v.superseded_at or i.tender_id <> v.tender_id
                                           or coalesce(nullif(i.estimate_name, ''''), ''Основная смета'') <> v.estimate_name) as ok',
                   false, true, '')))[1]::text = 'true' end,
         'бэкфилл: у каждой строки ВОР есть версия; число строк, тендер, ВОР и отметка прежней версии сходятся с версией'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
