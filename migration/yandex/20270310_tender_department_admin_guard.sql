-- Раздел тендера (tenders.department) меняет только администратор (решение пользователя 01.12.2026). Тело —
-- supabase/migrations/20270310_tender_department_admin_guard.sql: новый триггер на tenders; правила по строкам и список
-- шлюза не меняются, функция — с правами вызывающего (не служебная, отметки пропуска нет).
--
--  • Проверяется только смена значения; без вошедшего и из триггера объектов (pg_trigger_depth() > 1) — без проверки.
--  • № тендера не трогается, данные не меняются. Повтор безопасен.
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
