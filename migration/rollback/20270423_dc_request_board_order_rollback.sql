-- АВАРИЙНЫЙ ОТКАТ supabase/migrations/20270423_dc_request_board_order.sql (Supabase): снимаются триггер и функция.
-- Колонки, данные и ограничение НЕ удаляются — свой порядок сохраняется, страница его по-прежнему читает и пишет;
-- смена статуса без броска мышью просто не поднимает карточку. Повторное применение миграции вернёт триггер.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS dc_requests_board_order ON public.dc_requests;
DROP FUNCTION IF EXISTS public.dc_requests_board_order();

COMMIT;
