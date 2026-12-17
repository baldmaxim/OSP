-- Права по направлениям тендеров (хотфикс после объединения реестров 08.12.2026; решение владельца 2026-12-17).
-- Тело supabase/migrations/20270329_tender_dept_rights.sql: те же строки `role_permissions` (сторожит
-- tests/db/tender-dept-rights-db.test.mjs). Правила по строкам, шлюз и таблицы не меняются.
--
-- Каждой роли с «Тендеры: просмотр» выдаются четыре направления — `tenders_dept_construction|warranty|joint|other`
-- (`can_view = true, can_edit = false`): до ручной настройки в «Правах доступа» ничего не меняется. Роль без галочки направления
-- тендеры этого направления в интерфейсе не видит. `ON CONFLICT DO NOTHING`: повтор безопасен, снятая галочка не возвращается.
-- Откат — migration/rollback/20270329_tender_dept_rights_rollback.sql, только вместе с откатом интерфейса.
INSERT INTO public.role_permissions (role, section, can_view, can_edit)
SELECT rp.role, d.section, true, false
FROM public.role_permissions rp
CROSS JOIN (VALUES
  ('tenders_dept_construction'), ('tenders_dept_warranty'), ('tenders_dept_joint'), ('tenders_dept_other')
) AS d(section)
WHERE rp.section = 'tenders' AND rp.can_view
ON CONFLICT (role, section) DO NOTHING;
