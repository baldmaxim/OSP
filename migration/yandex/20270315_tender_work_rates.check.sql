-- После 20270315_tender_work_rates: цены работ по позициям ВОР тендера, журнал и комментарии позиций — таблицы, триггеры расчёта и
-- журнала, ключи наименования и единицы, права под одну учётку (читает просмотр «Тендеров», пишет только правка «Тендеров»).
-- Строки «OK …» / «FAIL …»; до миграции — FAIL, а не ошибка; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
t as (
  select c.relname, c.relrowsecurity and c.relforcerowsecurity as forced
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and c.relname in ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
),
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as chk from pg_policies
  where schemaname = 'public' and tablename in ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
),
fn as (
  select p.proname, p.prosecdef, coalesce(p.proconfig::text, '') ~ 'application_name=osp:internal' as marked
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('tender_work_can_edit', 'tender_work_rates_compute',
    'tender_work_rate_log_write', 'tender_work_position_notes_touch')
),
trg as (
  select c.relname, tg.tgname from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not tg.tgisinternal
    and c.relname in ('tender_work_rates', 'tender_work_position_notes')
),
gen as (
  select a.attrelid, a.attname from pg_attribute a
  where a.attrelid in (to_regclass('public.tender_work_rates'), to_regclass('public.tender_work_position_notes'))
    and a.attname in ('work_key', 'unit_key') and a.attgenerated = 's' and not a.attisdropped
),
fk as (
  select conrelid, confrelid, confdeltype from pg_constraint
  where contype = 'f' and conrelid in (to_regclass('public.tender_work_rates'), to_regclass('public.tender_work_position_notes'))
),
uq as (
  select conrelid, pg_get_constraintdef(oid) as def from pg_constraint
  where contype = 'u' and conrelid in (to_regclass('public.tender_work_rates'), to_regclass('public.tender_work_position_notes'))
),
checks(n, ok, what) as (
  select 1, (select count(*) from t) = 3 and (select bool_and(forced) from t),
         'цены работ, журнал и комментарии позиций: правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from pol where policyname = 'osp_internal') = 3,
         'у каждой из трёх таблиц — пропуск служебных операций'
  union all
  select 3, (select count(*) from pol where policyname <> 'osp_internal' and qual || chk like '%role_in(%authenticated%') = 9
            and (select count(*) from pol where policyname <> 'osp_internal') = 9,
         'девять политик, каждая проверяет роль из токена'
  union all
  select 4, (select count(*) from pol where cmd = 'SELECT' and policyname <> 'osp_internal'
               and qual like '%osp_can(%tenders%view%') = 3
            and (select count(*) from pol where tablename in ('tender_work_rates', 'tender_work_position_notes')
                   and cmd in ('INSERT', 'UPDATE', 'DELETE') and policyname <> 'osp_internal'
                   and qual || chk like '%tender_work_can_edit()%') = 6
            and (select count(*) from pol where tablename = 'tender_work_rate_log' and policyname <> 'osp_internal') = 1
            and not exists (select 1 from pol where qual || chk like '%tenders_materials%'),
         'читает просмотр «Тендеров»; пишет только правка «Тендеров» (не «Тендеры на материалы»); журнал — только чтение'
  union all
  select 5, (select count(*) from osp_meta.policy_roles where schema_name = 'public'
             and table_name in ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
             and roles = array['authenticated']) = 9,
         'записи о ролях девяти политик'
  union all
  select 6, (select count(*) from fn) = 4
            and (select bool_and(prosecdef = marked) from fn)
            and (select count(*) from fn where prosecdef) = 1,
         'четыре функции; служебная (журнал) — с отметкой osp:internal, остальные — с правами вызывающего'
  union all
  select 7, (select count(*) from trg where relname = 'tender_work_rates'
               and tgname in ('tender_work_rates_compute', 'tender_work_rates_log')) = 2
            and (select count(*) from trg where relname = 'tender_work_position_notes'
               and tgname = 'tender_work_position_notes_touch') = 1,
         'триггеры расчёта, журнала и «кто изменил» на месте'
  union all
  select 8, (select count(*) from gen) = 4,
         'ключи наименования и единицы вычисляются у цен и у комментариев позиций'
  union all
  select 9, exists (select 1 from uq where conrelid = to_regclass('public.tender_work_rates')
                      and def = 'UNIQUE (tender_id, estimate_name, work_key, unit_key)')
            and exists (select 1 from uq where conrelid = to_regclass('public.tender_work_position_notes')
                      and def = 'UNIQUE (tender_id, work_key, unit_key)'),
         'одна цена на позицию (по ключам наименования и единицы) и один комментарий на позицию тендера'
  union all
  select 10, (select count(*) from fk where confrelid = 'public.tenders'::regclass and confdeltype = 'c') = 2
             and (select count(*) from fk where confrelid = 'public.s3_documents'::regclass and confdeltype = 'n'
                    and conrelid = to_regclass('public.tender_work_position_notes')) = 1,
         'тендер удалили — цены и комментарии ушли; файл удалили — у комментария остаётся запись без файла'
  union all
  select 11, case when to_regprocedure('public.supply_norm_name(text)') is null or to_regprocedure('public.kp_norm_unit(text)') is null then false
                  else (xpath('/row/ok/text()', query_to_xml(
                    'select public.supply_norm_name(''Монтаж  откосов'') = public.supply_norm_name(''монтаж откосов'')
                        and public.kp_norm_unit(''м2'') = public.kp_norm_unit(''м²'') as ok', false, true, '')))[1]::text = 'true' end,
         'ключи сопоставления: «Монтаж  откосов» = «монтаж откосов», «м2» = «м²»'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
