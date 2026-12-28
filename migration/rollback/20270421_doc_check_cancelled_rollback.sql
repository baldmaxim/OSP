-- АВАРИЙНЫЙ ОТКАТ 20270421_doc_check_cancelled (обе базы): статус cancelled — «Отмена заявки» — снова недопустим. Заявки не
-- переносятся молча: пока в колонке «Отмена заявки» есть хоть одна заявка (и в архиве, и в «Удалённых»), откат отказывает —
-- сначала перенесите их на странице (прежняя сборка сайта показывает их отдельной колонкой «cancelled», вытащить оттуда можно).
-- Откатывать вместе с прежней сборкой сайта: новая без статуса будет предлагать колонку, перенос в которую база отклонит.
-- Supabase — SQL Editor; база Яндекса — psql под владельцем с отметкой служебной операции:
--   SELECT pg_catalog.set_config('application_name', 'osp:internal', false);  -- до BEGIN, иначе правила по строкам скроют заявки
-- Затем на базе Яндекса удалить запись миграции:
--   DELETE FROM osp_meta.schema_migrations WHERE name = '20270421_doc_check_cancelled';
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_left integer;
BEGIN
  SELECT count(*) INTO v_left FROM public.doc_check_requests WHERE status = 'cancelled';
  IF v_left > 0 THEN
    RAISE EXCEPTION 'Откат 20270421 отклонён: в колонке «Отмена заявки» заявок — % (с архивом и удалёнными). Перенесите их в другие колонки и повторите.', v_left;
  END IF;
END
$$;

ALTER TABLE public.doc_check_requests DROP CONSTRAINT IF EXISTS doc_check_requests_status_check;
ALTER TABLE public.doc_check_requests ADD CONSTRAINT doc_check_requests_status_check
  CHECK (status IN ('no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'));

COMMENT ON COLUMN public.doc_check_requests.status IS
  'no_iv_visa (нет визы ИВ) | new | in_progress | edo (выгрузка по ЭДО) | signal (загрузка в Signal) | accounting (загрузка в 1С) | done | awaiting_scan (ждём подписанный бумажный оригинал)';
COMMIT;
