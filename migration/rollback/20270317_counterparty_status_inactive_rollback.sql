-- АВАРИЙНЫЙ ОТКАТ supabase/migrations/20270317_counterparty_status_inactive.sql (Supabase): статус «Неактивна» снимается —
-- такие контрагенты снова действующие.
-- Само значение inactive в ENUM остаётся: PostgreSQL не удаляет значения ENUM без пересоздания типа, а лишнее неиспользуемое
-- значение ничему не мешает. Повторная миграция его просто найдёт (IF NOT EXISTS).
-- Сначала — откат 20270318 (вернёт упразднённых в «Удалённые» с прежним статусом): этот файл переводит в «Действующий» всех
-- оставшихся «Неактивных», в том числе отмеченных вручную после выкладки.
-- ВНИМАНИЕ: отметки «Неактивна» теряются — перед откатом снимите их выгрузкой:
--   select id, name, inn, deleted_at from public.counterparties where status::text = 'inactive';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

UPDATE public.counterparties SET status = 'active' WHERE status::text = 'inactive';

COMMENT ON COLUMN public.counterparties.status IS
  'Статус контрагента: active — действующий, limited — «Малые суммы» (привлекать только на небольшие суммы), blacklist — чёрный список';

COMMIT;
