-- Проверка после 20270315_tender_work_rates.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: смотрит каталог, функции ключей вызываются только если они есть (query_to_xml).
with
t as (
  select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and c.relname in ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
),
pol as (
  select tablename, policyname, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as chk, roles from pg_policies
  where schemaname = 'public' and tablename in ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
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
  select 1, (select count(*) from t) = 3 and (select bool_and(relrowsecurity) from t),
         'цены работ, журнал и комментарии позиций созданы, RLS включён'
  union all
  select 2, (select count(*) from pol where roles = '{authenticated}') = 9 and (select count(*) from pol) = 9,
         'девять политик, все для вошедшего'
  union all
  select 3, (select count(*) from pol where cmd = 'SELECT' and qual like '%osp_can(%tenders%view%') = 3
            and (select count(*) from pol where tablename in ('tender_work_rates', 'tender_work_position_notes')
                   and cmd in ('INSERT', 'UPDATE', 'DELETE') and qual || chk like '%tender_work_can_edit()%') = 6
            and (select count(*) from pol where tablename = 'tender_work_rate_log') = 1
            and not exists (select 1 from pol where qual || chk like '%tenders_materials%'),
         'читает просмотр «Тендеров»; пишет только правка «Тендеров» (не «Тендеры на материалы»); журнал — только чтение'
  union all
  select 4, coalesce(not has_table_privilege('anon', to_regclass('public.tender_work_rates'), 'select')
                 and not has_table_privilege('anon', to_regclass('public.tender_work_rate_log'), 'select')
                 and not has_table_privilege('anon', to_regclass('public.tender_work_position_notes'), 'select')
                 and not has_table_privilege('authenticated', to_regclass('public.tender_work_rate_log'), 'insert,update,delete'), false),
         'гостю ничего не выдано; журнал вошедшему — только чтение'
  union all
  select 5, (select count(*) from trg where relname = 'tender_work_rates'
               and tgname in ('tender_work_rates_compute', 'tender_work_rates_log')) = 2
            and (select count(*) from trg where relname = 'tender_work_position_notes'
               and tgname = 'tender_work_position_notes_touch') = 1,
         'триггеры расчёта, журнала и «кто изменил» на месте'
  union all
  select 6, (select count(*) from gen) = 4,
         'ключи наименования и единицы вычисляются у цен и у комментариев позиций'
  union all
  select 7, exists (select 1 from uq where conrelid = to_regclass('public.tender_work_rates')
                      and def = 'UNIQUE (tender_id, estimate_name, work_key, unit_key)')
            and exists (select 1 from uq where conrelid = to_regclass('public.tender_work_position_notes')
                      and def = 'UNIQUE (tender_id, work_key, unit_key)'),
         'одна цена на позицию (по ключам наименования и единицы) и один комментарий на позицию тендера'
  union all
  select 8, (select count(*) from fk where confrelid = 'public.tenders'::regclass and confdeltype = 'c') = 2
            and (select count(*) from fk where confrelid = 'public.s3_documents'::regclass and confdeltype = 'n'
                   and conrelid = to_regclass('public.tender_work_position_notes')) = 1,
         'тендер удалили — цены и комментарии ушли; файл удалили — у комментария остаётся запись без файла'
  union all
  select 9, (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'tender_work_rate_log_write' and p.prosecdef) = 1
            and coalesce(not has_function_privilege('anon', to_regprocedure('public.tender_work_rate_log_write()'), 'execute'), false)
            and coalesce(not has_function_privilege('anon', to_regprocedure('public.tender_work_can_edit()'), 'execute'), false),
         'служебная функция журнала; гостю функции не выданы'
  union all
  select 10, case when to_regprocedure('public.supply_norm_name(text)') is null or to_regprocedure('public.kp_norm_unit(text)') is null then false
                  else (xpath('/row/ok/text()', query_to_xml(
                    'select public.supply_norm_name(''Монтаж  откосов'') = public.supply_norm_name(''монтаж откосов'')
                        and public.kp_norm_unit(''м2'') = public.kp_norm_unit(''м²'') as ok', false, true, '')))[1]::text = 'true' end,
         'ключи сопоставления: «Монтаж  откосов» = «монтаж откосов», «м2» = «м²»'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
