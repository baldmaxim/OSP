-- После 20270405_counterparty_focus_details: колонка расширенных сведений Контур.Фокус в карточке контрагента, проверка её формы, очистка при
-- смене ИНН и КПП, исключение колонки из журнала базы.
-- Проверки 20270330 (п. 4) и 20270401 (п. 8) описывают журнал с пятью исключёнными столбцами (триггер osp_data_audit с пятью аргументами) и после
-- этой миграции не применяются: их читает только migrate.sh, сразу после своей миграции; остальные пункты тех проверок остаются верными.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без колонки и без схемы) — FAIL, а не ошибка.
with
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null, a.atthasdef as has_def
  from pg_attribute a
  where a.attrelid = to_regclass('public.counterparties') and a.attnum > 0 and not a.attisdropped and a.attname = 'focus_details'
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def
  from pg_constraint c
  where c.conrelid = to_regclass('public.counterparties')
),
trg as (
  select t.tgname::text as name, t.tgtype, t.tgenabled, t.tgfoid, t.tgrelid,
         pg_get_triggerdef(t.oid) as def,
         (select array_agg(a.attname::text order by a.attname) from unnest(t.tgattr::int2[]) k
            join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = k) as cols
  from pg_trigger t
  where t.tgrelid = to_regclass('public.counterparties') and not t.tgisinternal
),
fn as (
  select p.proname::text as name, p.prosecdef, p.prosrc, p.proconfig from pg_proc p
  where p.oid in (to_regprocedure('osp_private.counterparties_focus_invalidate()'), to_regprocedure('osp_private.data_audit_row()'))
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols where typ = 'jsonb' and not not_null and not has_def) = 1,
       'поле карточки focus_details: jsonb, без NOT NULL и без значения по умолчанию'
  union all
  select 2, exists (select 1 from cons where name = 'counterparties_focus_details_shape' and contype = 'c' and valid
       and def like '%focus_detailsISNULL%'
       and def like '%jsonb_typeof(focus_details)=''object''::text%'
       and def like '%focus_details?''version''::text%'
       and def like '%focus_details?''reportDate''::text%'
       and def like '%octet_length((focus_details)::text)<=262144%')
       and not exists (select 1 from cons where name = 'counterparties_focus_consistent' and def like '%focus_details%'),
       'focus_details — пусто либо объект с ключами version и reportDate не больше 262144 байт (counterparties_focus_details_shape); от отчёта (counterparties_focus_consistent) не зависит'
  union all
  select 3, exists (select 1 from trg join fn on fn.name = 'counterparties_focus_invalidate' and trg.tgfoid = to_regprocedure('osp_private.counterparties_focus_invalidate()')
       where trg.name = 'counterparties_focus_invalidate' and trg.tgtype = 19 and trg.tgenabled in ('O', 'A')
         and trg.cols = array['inn', 'kpp']::text[]
         and not fn.prosecdef and coalesce(fn.proconfig::text, '') like '%search_path=pg_catalog, pg_temp%'
         and fn.prosrc like '%OLD.inn%NEW.inn%' and fn.prosrc like '%OLD.kpp%NEW.kpp%'
         and position('u00a0' in fn.prosrc) > 0 and position('u202f' in fn.prosrc) > 0
         and position('upper(regexp_replace(coalesce(OLD.kpp' in fn.prosrc) > 0 and position('upper(regexp_replace(coalesce(NEW.kpp' in fn.prosrc) > 0
         and split_part(fn.prosrc, 'ELSIF', 1) like '%NEW.focus_details := NULL%'
         and split_part(fn.prosrc, 'ELSIF', 2) like '%NEW.focus_details := NULL%'
         and (length(fn.prosrc) - length(replace(fn.prosrc, 'NEW.focus_details := NULL', ''))) = 2 * length('NEW.focus_details := NULL')),
       'смена ИНН и смена КПП очищают focus_details вместе с отчётом (триггер BEFORE UPDATE OF inn, kpp; сравнение без пробельных символов, у КПП без учёта регистра — как прежде)'
  union all
  select 4, exists (select 1 from fn where name = 'data_audit_row' and not prosecdef
                      and prosrc like '%TG_ARGV%' and prosrc like '%v_hide%' and prosrc like '%to_jsonb(NEW) - v_hide%' and prosrc like '%to_jsonb(OLD) - v_hide%'
                      and prosrc like '%_hidden_columns%' and prosrc like '%_focus_import_job%')
       and exists (select 1 from trg where name = 'osp_data_audit' and tgenabled in ('O', 'A') and tgtype = 29
                   and tgfoid = to_regprocedure('osp_private.data_audit_row()')
                   and def like '%data_audit_row(''focus_data'', ''focus_report_date'', ''focus_imported_at'', ''ogrn'', ''full_name'', ''focus_details'')%'),
       'журнал базы: у public.counterparties значения focus_details (как и отчёта, ogrn и full_name) в журнал не попадают (INSERT, UPDATE, DELETE) — только имя в _hidden_columns'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
