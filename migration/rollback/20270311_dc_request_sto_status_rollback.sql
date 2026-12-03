-- АВАРИЙНЫЙ ОТКАТ supabase/migrations/20270311_dc_request_sto_status.sql (Supabase): снимаются ограничения. Колонки и
-- данные НЕ удаляются — статусы и ответственные СТО сохраняются, страница их по-прежнему показывает и пишет; повторное
-- применение миграции вернёт ограничения.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_sto_status_check;
ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_sto_resp_check;

COMMIT;
