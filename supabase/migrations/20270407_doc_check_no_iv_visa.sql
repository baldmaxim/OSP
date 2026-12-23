-- «Заявки на проверку ДП/ДС»: новая колонка доски «Нет визы ИВ» — самая левая, перед «Новыми заявками» (решение пользователя
-- 22.12.2026). Статус no_iv_visa добавляется в список допустимых; прежние семь статусов и заявки не меняются. Подробно — в базе
-- нового портала: migration/yandex/20270407_doc_check_no_iv_visa.sql. Тело то же.
-- Откат — migration/rollback/20270407_doc_check_no_iv_visa_rollback.sql (отказывает, пока в колонке есть заявки).
-- Применять в нерабочее время: ALTER TABLE ненадолго блокирует таблицу заявок.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.doc_check_requests DROP CONSTRAINT IF EXISTS doc_check_requests_status_check;
ALTER TABLE public.doc_check_requests ADD CONSTRAINT doc_check_requests_status_check
  CHECK (status IN ('no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'));

COMMENT ON COLUMN public.doc_check_requests.status IS
  'no_iv_visa (нет визы ИВ) | new | in_progress | edo (выгрузка по ЭДО) | signal (загрузка в Signal) | accounting (загрузка в 1С) | done | awaiting_scan (ждём подписанный бумажный оригинал)';

COMMIT;
