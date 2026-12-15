-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270317_counterparty_status_inactive.sql (база Яндекса): статус «Неактивна» снимается —
-- такие контрагенты снова действующие.
-- Само значение inactive в ENUM остаётся: PostgreSQL не удаляет значения ENUM без пересоздания типа, а лишнее неиспользуемое
-- значение ничему не мешает. Повторная миграция его просто найдёт (IF NOT EXISTS).
-- Сначала — откат 20270319 и 20270318 (обмен справочников снова принимает «Малые суммы»; упразднённые возвращаются в
-- «Удалённые» с прежним статусом): этот файл переводит в «Действующий» всех оставшихся «Неактивных», в том числе отмеченных
-- вручную после выкладки.
-- ВНИМАНИЕ: отметки «Неактивна» теряются — перед откатом снимите их выгрузкой:
--   select id, name, inn, deleted_at from public.counterparties where status::text = 'inactive';
-- Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270317_counterparty_status_inactive';
-- Отметка служебной операции нужна: под FORCE RLS без неё строки контрагентов не видны.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

UPDATE public.counterparties SET status = 'active' WHERE status::text = 'inactive';

COMMENT ON COLUMN public.counterparties.status IS
  'Статус контрагента: active — действующий, limited — «Малые суммы» (привлекать только на небольшие суммы), blacklist — чёрный список';

COMMIT;
