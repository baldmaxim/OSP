-- «Заявки на проверку ДП/ДС»: новая колонка доски «Отмена заявки» — самая левая, перед «Нет визы ИВ» (решение пользователя
-- 28.12.2026). Статус cancelled добавляется в список допустимых; прежние восемь статусов и заявки не меняются. Подробно — в базе
-- нового портала: migration/yandex/20270421_doc_check_cancelled.sql. Тело то же.
-- Откат — migration/rollback/20270421_doc_check_cancelled_rollback.sql (отказывает, пока в колонке есть заявки).
-- Применять в нерабочее время: ALTER TABLE ненадолго блокирует таблицу заявок.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.doc_check_requests DROP CONSTRAINT IF EXISTS doc_check_requests_status_check;
ALTER TABLE public.doc_check_requests ADD CONSTRAINT doc_check_requests_status_check
  CHECK (status IN ('cancelled', 'no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'));

COMMENT ON COLUMN public.doc_check_requests.status IS
  'cancelled (отмена заявки) | no_iv_visa (нет визы ИВ) | new | in_progress | edo (выгрузка по ЭДО) | signal (загрузка в Signal) | accounting (загрузка в 1С) | done | awaiting_scan (ждём подписанный бумажный оригинал)';

COMMIT;
