-- Проверка после 20270329_tender_dept_rights.sql (права по направлениям тендеров). Каждая строка — «OK …» или «FAIL …».
-- Только чтение; до миграции отвечает FAIL, а не падает. Содержимое то же, что у migration/yandex/20270329_tender_dept_rights.check.sql.
-- Проверяется наличие строк, а не галочка: администратор мог снять направление вручную — это не сбой миграции. Роль, заведённую
-- после выкладки (без направлений), проверка отметит FAIL: направления ей выдаёт администратор галочками, и запускать проверку
-- нужно сразу после миграции.
with
dept(section) as (
  values ('tenders_dept_construction'), ('tenders_dept_warranty'), ('tenders_dept_joint'), ('tenders_dept_other')
),
viewers as (
  select distinct rp.role from public.role_permissions rp where rp.section = 'tenders' and rp.can_view
),
missing as (
  select v.role, d.section from viewers v cross join dept d
  where not exists (select 1 from public.role_permissions x where x.role = v.role and x.section = d.section)
),
edit_rows as (
  select 1 from public.role_permissions x where x.section in (select section from dept) and x.can_edit
),
checks(n, ok, what) as (
  select 1, not exists (select 1 from missing),
         'у каждой роли с «Тендеры: просмотр» есть все четыре направления тендеров; ролей: ' || (select count(*) from viewers)
         || ', не хватает строк: ' || (select count(*) from missing)
  union all
  select 2, not exists (select 1 from edit_rows),
         'у строк направлений нет «Редактирования» (направления — только просмотр)'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
