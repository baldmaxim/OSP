-- Права по направлениям тендеров (хотфикс после объединения реестров 08.12.2026; решение владельца 2026-12-17).
--
-- Раздел «Тендеры» с 08.12 показывает в одном реестре все четыре направления (ОС, ГО, совместные, прочее), и гарантийный
-- отдел стал видеть тендеры остальных. В «Правах доступа» появились четыре строки-галочки «Просмотр»: `tenders_dept_construction`,
-- `tenders_dept_warranty`, `tenders_dept_joint`, `tenders_dept_other`. Роль без галочки направления тендеры этого направления
-- в интерфейсе не видит (реестр, хаб, карточка, «Проверка КП», «Сводка», «ВОРы и РД», колокольчик). «Редактирование» у этих
-- строк нет: правку даёт общая «Тендеры: редактирование». Запрет по строкам в базе и шлюзе — отдельный этап, здесь правил базы нет.
--
-- Что делает миграция: каждой роли с «Тендеры: просмотр» выдаёт все четыре направления (`can_view = true, can_edit = false`),
-- чтобы до ручной настройки ничего не изменилось. Роль гарантийного отдела администратор затем оставляет только с ГО
-- галочками. `ON CONFLICT DO NOTHING`: повтор безопасен и ручную настройку (снятую галочку) не затирает.
-- Откат — migration/rollback/20270329_tender_dept_rights_rollback.sql; делать только вместе с откатом интерфейса: без этих строк
-- обновлённый интерфейс строго закрывает тендеры у всех ролей, кроме администратора.
--
-- Не в tests/db/baseline/candidate-migrations.txt: права классов test:db (правила по строкам) не меняются.
BEGIN;

INSERT INTO public.role_permissions (role, section, can_view, can_edit)
SELECT rp.role, d.section, true, false
FROM public.role_permissions rp
CROSS JOIN (VALUES
  ('tenders_dept_construction'), ('tenders_dept_warranty'), ('tenders_dept_joint'), ('tenders_dept_other')
) AS d(section)
WHERE rp.section = 'tenders' AND rp.can_view
ON CONFLICT (role, section) DO NOTHING;

COMMIT;
