-- «Заявки на проверку ДП/ДС»: новая колонка доски «Нет визы ИВ» — самая левая, перед «Новыми заявками» (решение пользователя
-- 22.12.2026). Статус no_iv_visa добавляется в список допустимых; прежние семь статусов и заявки не меняются. Колонку на доске
-- каждый может скрыть кнопкой «Скрыть «Нет визы ИВ»» (выбор хранится в браузере). Тело — то же, что
-- supabase/migrations/20270407_doc_check_no_iv_visa.sql. Проверка — 20270407_doc_check_no_iv_visa.check.sql; откат —
-- migration/rollback/20270407_doc_check_no_iv_visa_rollback.sql (отказывает, пока в колонке есть заявки).
-- Порядок выкладки: сначала миграция, потом сайт — без неё перенос в новую колонку база отклонит (сообщение на странице, заявка
-- остаётся на месте). Прежний сайт после миграции работает как раньше: заявку в no_iv_visa он покажет отдельной колонкой «no_iv_visa».

ALTER TABLE public.doc_check_requests DROP CONSTRAINT IF EXISTS doc_check_requests_status_check;
ALTER TABLE public.doc_check_requests ADD CONSTRAINT doc_check_requests_status_check
  CHECK (status IN ('no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'));

COMMENT ON COLUMN public.doc_check_requests.status IS
  'no_iv_visa (нет визы ИВ) | new | in_progress | edo (выгрузка по ЭДО) | signal (загрузка в Signal) | accounting (загрузка в 1С) | done | awaiting_scan (ждём подписанный бумажный оригинал)';
