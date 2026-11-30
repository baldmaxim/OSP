-- ОТКАТ supabase/migrations/20270309_kp_estimate_row_details.sql и migration/yandex/20270309_kp_estimate_row_details.sql
-- (обе базы — один и тот же SQL): поле состава строки сметы убирается.
-- Откат обычно НЕ нужен: прежний код поле не читает и не пишет (необязательное поле), смета работает с ним как без него.
-- Убирать — только если поле мешает (например, объём базы): теряются списки ресурсов уже загруженных смет; восстанавливаются
-- повторной загрузкой тех же файлов (исходные файлы версии лежат у объекта). Отметки, распределения и цены не затрагиваются.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.kp_estimate_rows DROP CONSTRAINT IF EXISTS kp_estimate_rows_details_check;
ALTER TABLE public.kp_estimate_rows DROP COLUMN IF EXISTS details;

COMMIT;
