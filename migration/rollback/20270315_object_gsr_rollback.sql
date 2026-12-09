-- АВАРИЙНЫЙ ОТКАТ supabase/migrations/20270315_object_gsr.sql (Supabase): вкладка «ГСР» карточки объекта без прав на
-- таблицы показывает «ГСР появится после обновления базы», загрузка из Excel недоступна.
-- Данные НЕ удаляются: позиции, подрядчики и история остаются в таблицах (без прав у вошедших) — повторное применение
-- миграции продолжит с ними. Одной транзакцией, повтор безопасен. База Яндекса — 20270315_object_gsr_yandex_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON TABLE public.object_gsr_items, public.object_gsr_contractors, public.object_gsr_log FROM authenticated;
REVOKE ALL ON FUNCTION public.object_gsr_import(uuid, jsonb, text) FROM authenticated;

COMMIT;
