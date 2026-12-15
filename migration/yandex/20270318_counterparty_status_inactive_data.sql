-- Контрагенты: перевод на статус «Неактивна» (решение владельца 10.12.2026). Тело
-- supabase/migrations/20270318_counterparty_status_inactive_data.sql. Требует 20270317: значение inactive добавлено и закоммичено
-- отдельной транзакцией.
--  1. «Малые суммы» (limited) → «Действующий» (active): статус упразднён. На 10.12.2026 таких в базе нет — перевод на случай,
--     если до выкладки кто-то их отметит.
--  2. Удалённые из-за упразднения компании → «Неактивна» и обратно из «Удалённых» (deleted_at = NULL). Признак: в примечании
--     «упразднен…» или в журнале перенос в удалённые «по Контур.Фокус» (прекращение деятельности, исключение ИП из ЕГРИП).
--     На 10.12.2026 оба признака дают одних и тех же пятерых. Чёрный список не трогаем: его блокировка важнее.
--     Учётки подрядчиков, закрытые при удалении, остаются закрытыми: триггеры закрытия (counterparties_close_accounts,
--     counterparties_revoke_sessions) срабатывают на удаление и чёрный список, возврат их не открывает.
-- Журнал контрагента — как пишет страница реестра: status_changed (было → стало) и для вернувшихся restored с прежней датой
-- удаления в old_value. Автор — «Миграция 20270318» (роль script): по этим записям откат
-- (migration/rollback/20270318_counterparty_status_inactive_data_yandex_rollback.sql) вернёт всё как было.
-- Повтор безопасен: второй запуск строк не находит.

WITH moved AS (
  UPDATE public.counterparties SET status = 'active' WHERE status::text = 'limited' RETURNING id
)
INSERT INTO public.counterparty_audit_log
  (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
SELECT id, 'status_changed', 'status', '"limited"'::jsonb, '"active"'::jsonb,
       'Статус: Малые суммы → Действующий (статус «Малые суммы» упразднён)', 'script', 'Миграция 20270318'
FROM moved;

WITH target AS (
  SELECT c.id, c.status::text AS old_status, c.deleted_at
  FROM public.counterparties c
  WHERE c.deleted_at IS NOT NULL
    AND c.status::text IS DISTINCT FROM 'blacklist'
    AND (coalesce(c.notes, '') ILIKE '%упразднен%'
         OR EXISTS (SELECT 1 FROM public.counterparty_audit_log l
                    WHERE l.counterparty_id = c.id AND l.event_type = 'soft_deleted'
                      AND l.description ILIKE '%по Контур.Фокус%'))
),
moved AS (
  UPDATE public.counterparties c SET status = 'inactive', deleted_at = NULL
  FROM target t WHERE c.id = t.id
  RETURNING c.id
),
restored AS (
  INSERT INTO public.counterparty_audit_log
    (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
  SELECT t.id, 'restored', NULL, to_jsonb(t.deleted_at), NULL,
         'Восстановлен из «Удалённых»: компания упразднена — статус «Неактивна»', 'script', 'Миграция 20270318'
  FROM target t JOIN moved m ON m.id = t.id
)
INSERT INTO public.counterparty_audit_log
  (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
SELECT t.id, 'status_changed', 'status', to_jsonb(t.old_status), '"inactive"'::jsonb,
       'Статус: ' || CASE t.old_status WHEN 'active' THEN 'Действующий' WHEN 'limited' THEN 'Малые суммы' ELSE '—' END
         || ' → Неактивна (компания упразднена)',
       'script', 'Миграция 20270318'
FROM target t JOIN moved m ON m.id = t.id;
