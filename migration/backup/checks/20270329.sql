-- Проверка после 20270329_tender_dept_rights.sql (права по направлениям тендеров). Каждая строка — «OK …» или «FAIL …».
-- Только чтение; до миграции отвечает FAIL, а не падает. Содержимое то же, что у migration/yandex/20270329_tender_dept_rights.check.sql.
-- Признак «применено» — наличие строк направлений, а не их полнота: режим строгий, роль без галочек направлений (настроена вручную
-- или заведена после миграции) — допустимое состояние, а не сбой; restore-copy.sh не должен из-за неё накатывать миграцию заново и
-- выдавать такой роли все четыре направления. Число таких ролей — сведение внутри строки OK.
with
dept(section) as (
  values ('tenders_dept_construction'), ('tenders_dept_warranty'), ('tenders_dept_joint'), ('tenders_dept_other')
),
viewers as (
  select distinct rp.role from public.role_permissions rp where rp.section = 'tenders' and rp.can_view
),
dept_rows as (
  select x.role, x.can_view, x.can_edit from public.role_permissions x where x.section in (select section from dept)
),
bare as (
  select v.role from viewers v where not exists (select 1 from dept_rows d where d.role = v.role)
),
checks(n, ok, what) as (
  select 1, exists (select 1 from dept_rows),
         'направления тендеров выданы: строк ' || (select count(*) from dept_rows) || ', ролей с «Тендеры: просмотр» без направлений '
         || (select count(*) from bare) || ' (настроено вручную или заведены после миграции — не сбой)'
  union all
  select 2, not exists (select 1 from dept_rows where can_edit),
         'у строк направлений нет «Редактирования» (направления — только просмотр)'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
