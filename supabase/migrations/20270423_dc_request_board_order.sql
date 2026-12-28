-- Доска «Заявок на ДС» в /dc-requests (решение владельца 29.12.2026): свой порядок карточек мышью, общий для всех.
--
--  • board_order_stage, board_order_sto, board_order_oks — место карточки в колонке доски по этапу, статусу СТО и
--    статусу ОКС: больше — выше; NULL — по времени создания (created_at в секундах от 1970).
--  • Смена status, sto_status, submission_check без нового места ставит заявку наверх новой колонки — одинаково для
--    доски, реестра, окна и внешнего API. Место в запросе сохраняется; прежнее, присланное повторно, — не новое.
--  • Права не меняются: место пишет тот, кто и так пишет эти колонки (db-sections.json — прежний).
--  • Нужны 20261108 и 20270311. Повтор безопасен.
-- База нового портала (Яндекс) — migration/yandex/20270423_dc_request_board_order.sql.
-- Проверка: migration/backup/checks/20270423.sql; откат — migration/rollback/20270423_dc_request_board_order_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.dc_requests
  ADD COLUMN IF NOT EXISTS board_order_stage double precision,
  ADD COLUMN IF NOT EXISTS board_order_sto double precision,
  ADD COLUMN IF NOT EXISTS board_order_oks double precision;

-- NULL проходит; NaN, бесконечности и крайние значения — нет: выше них карточку уже не поставить.
ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_board_order_check;
ALTER TABLE public.dc_requests ADD CONSTRAINT dc_requests_board_order_check
  CHECK (abs(board_order_stage) < 1e12 AND abs(board_order_sto) < 1e12 AND abs(board_order_oks) < 1e12);

CREATE OR REPLACE FUNCTION public.dc_requests_board_order() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_now double precision := extract(epoch FROM now());
BEGIN
  -- Наверх новой колонки: время сервера, но не ниже её верхней карточки + 1 (в пустой колонке max — NULL, greatest его
  -- пропускает). Потолок — чтобы крайнее значение у соседки не упёрлось в ограничение и не заперло колонку.
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.board_order_stage IS NOT DISTINCT FROM OLD.board_order_stage THEN
    NEW.board_order_stage := least(greatest(v_now, 1 + (
      SELECT max(coalesce(r.board_order_stage, extract(epoch FROM r.created_at))) FROM public.dc_requests r
      WHERE r.status = NEW.status AND r.deleted_at IS NULL AND r.id <> NEW.id)), 999999999999);
  END IF;
  IF NEW.sto_status IS DISTINCT FROM OLD.sto_status AND NEW.board_order_sto IS NOT DISTINCT FROM OLD.board_order_sto THEN
    NEW.board_order_sto := least(greatest(v_now, 1 + (
      SELECT max(coalesce(r.board_order_sto, extract(epoch FROM r.created_at))) FROM public.dc_requests r
      WHERE r.sto_status = NEW.sto_status AND r.deleted_at IS NULL AND r.id <> NEW.id)), 999999999999);
  END IF;
  IF NEW.submission_check IS DISTINCT FROM OLD.submission_check
     AND NEW.board_order_oks IS NOT DISTINCT FROM OLD.board_order_oks THEN
    NEW.board_order_oks := least(greatest(v_now, 1 + (
      SELECT max(coalesce(r.board_order_oks, extract(epoch FROM r.created_at))) FROM public.dc_requests r
      WHERE r.submission_check = NEW.submission_check AND r.deleted_at IS NULL AND r.id <> NEW.id)), 999999999999);
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS dc_requests_board_order ON public.dc_requests;
CREATE TRIGGER dc_requests_board_order
  BEFORE UPDATE OF status, sto_status, submission_check ON public.dc_requests
  FOR EACH ROW EXECUTE FUNCTION public.dc_requests_board_order();

COMMENT ON COLUMN public.dc_requests.board_order_stage IS
  'Место карточки на доске по этапам: больше — выше; NULL — по времени создания';
COMMENT ON COLUMN public.dc_requests.board_order_sto IS
  'Место карточки на доске по статусу СТО: больше — выше; NULL — по времени создания';
COMMENT ON COLUMN public.dc_requests.board_order_oks IS
  'Место карточки на доске по статусу ОКС: больше — выше; NULL — по времени создания';

COMMIT;
