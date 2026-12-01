-- АВАРИЙНЫЙ ОТКАТ миграции 20270310_tender_department_admin_guard (обе базы): убирается только запрет в базе. Данные НЕ
-- меняются: разделы тендеров остаются как есть. Страница по-прежнему показывает поле «Раздел» только администратору,
-- но запись раздела в обход неё снова доступна всем с правом «Тендеры: правка». Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS tenders_department_admin_guard ON public.tenders;
DROP FUNCTION IF EXISTS public.tenders_department_admin_guard();

COMMIT;
