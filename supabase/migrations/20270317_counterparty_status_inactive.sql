-- Контрагенты: чёрный статус «Неактивна» вместо жёлтых «Малых сумм» (решение владельца 10.12.2026).
--
--  • counterparty_status получает значение inactive (между limited и blacklist): работа с компанией не ведётся (например,
--    компания упразднена). В реестре /general/counterparties — своя вкладка «Неактивные», в списках выбора контрагента такой
--    не предлагается; подписи и разбор — src/utils/counterpartyStatus.js.
--  • limited из ENUM не удаляется (PostgreSQL удаляет значения только пересозданием типа): его строки переводит в active
--    следующая миграция 20270318, интерфейс его больше не предлагает.
--  • Только добавление значения: строки не меняются, права и политики не трогаются, повтор безопасен. Новое значение в этой
--    транзакции не используется (55P04) — перевод строк отдельным файлом 20270318.
--
-- База нового портала (Яндекс) — migration/yandex/20270317_counterparty_status_inactive.sql.
-- Проверка: migration/backup/checks/20270317.sql; откат — migration/rollback/20270317_counterparty_status_inactive_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TYPE public.counterparty_status ADD VALUE IF NOT EXISTS 'inactive' BEFORE 'blacklist';

COMMENT ON COLUMN public.counterparties.status IS
  'Статус контрагента: active — действующий, inactive — «Неактивна» (работа не ведётся, например компания упразднена), blacklist — чёрный список; limited — прежние «Малые суммы», с 20270318 не используется';

COMMIT;
