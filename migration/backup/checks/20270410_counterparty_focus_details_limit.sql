-- После 20270410_counterparty_focus_details_limit: предел размера расширенных сведений Контур.Фокус — 4 МиБ (проверка формы колонки
-- counterparties.focus_details). Пункт 2 проверки 20270405 описывает прежний предел 262144 и после этой миграции не применяется.
-- Остальные пункты 20270405 (колонка, очистка при смене ИНН и КПП, исключение из журнала базы) остаются верными.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без колонки и без схемы) — FAIL, а не ошибка.
with
cols as (
  select format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null, a.atthasdef as has_def
  from pg_attribute a
  where a.attrelid = to_regclass('public.counterparties') and a.attnum > 0 and not a.attisdropped and a.attname = 'focus_details'
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def
  from pg_constraint c
  where c.conrelid = to_regclass('public.counterparties')
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols where typ = 'jsonb' and not not_null and not has_def) = 1,
       'поле карточки focus_details на месте: jsonb, без NOT NULL и без значения по умолчанию'
  union all
  select 2, exists (select 1 from cons where name = 'counterparties_focus_details_shape' and contype = 'c' and valid
       and def like '%focus_detailsISNULL%'
       and def like '%jsonb_typeof(focus_details)=''object''::text%'
       and def like '%focus_details?''version''::text%'
       and def like '%focus_details?''reportDate''::text%'
       and def like '%octet_length((focus_details)::text)<=4194304%'
       and def not like '%262144%')
       and not exists (select 1 from cons where name = 'counterparties_focus_consistent' and def like '%focus_details%'),
       'focus_details — пусто либо объект с ключами version и reportDate не больше 4194304 байт (counterparties_focus_details_shape); от отчёта (counterparties_focus_consistent) не зависит'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
