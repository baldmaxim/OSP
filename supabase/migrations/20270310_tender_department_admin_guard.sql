-- Раздел тендера (tenders.department: ОС, ГО, совместные, прочее) меняет только администратор (решение пользователя
-- 01.12.2026). Страница показывает поле «Раздел» в форме правки тендера только ему (utils/tenderMove.js), а этот
-- триггер держит правило для любой другой записи: право «Тендеры: правка» даёт запись всех колонок tenders.
--
--  • Проверяется только смена значения: полная запись формы с тем же разделом проходит.
--  • Не проверяются: служебные операции (без вошедшего, SQL Editor) и перевод тендеров ОС ↔ ГО триггером объектов
--    sync_tenders_department_from_object при смене статуса объекта — его вызывает и не-администратор (вложенный
--    триггер, pg_trigger_depth() > 1).
--  • № тендера (public_tender_number) не трогается.
-- Правила по строкам не меняются, данные не меняются. Повтор безопасен.
-- База нового портала (Яндекс) — migration/yandex/20270310_tender_department_admin_guard.sql.
-- Проверка: migration/backup/checks/20270310.sql; откат — migration/rollback/20270310_tender_department_admin_guard_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.tenders_department_admin_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.department IS NOT DISTINCT FROM OLD.department
     OR auth.uid() IS NULL
     OR pg_trigger_depth() > 1
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Раздел тендера меняет только администратор'
    USING ERRCODE = 'P0001', HINT = 'tender_department_admin_only';
END
$$;

DROP TRIGGER IF EXISTS tenders_department_admin_guard ON public.tenders;
CREATE TRIGGER tenders_department_admin_guard
  BEFORE UPDATE OF department ON public.tenders
  FOR EACH ROW EXECUTE FUNCTION public.tenders_department_admin_guard();

COMMIT;
