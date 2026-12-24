-- «Заявки на проверку ДП/ДС»: блок «Larix» в карточке — одна строка со ссылкой (просьба пользователя 24.12.2026). Колонка без
-- проверки формата: вставляют как есть, ссылкой страница показывает только http(s). Пишет правка раздела — действующие правила
-- по строкам doc_check_requests; права и список шлюза не меняются. Проверка — 20270416_doc_check_larix_url.check.sql; откат —
-- migration/rollback/20270416_doc_check_larix_url_rollback.sql.
-- Порядок выкладки: миграция, потом сайт; без неё блока в карточке нет.

ALTER TABLE public.doc_check_requests ADD COLUMN IF NOT EXISTS larix_url text;
COMMENT ON COLUMN public.doc_check_requests.larix_url IS 'Ссылка на Larix — строка из карточки заявки, необязательна';
