-- «Статус СТО» в /dc-requests (решение пользователя 03.12.2026): столбец вместо «Статус и ответственный» — статус работы
-- сметно-технического отдела по заявке на ДС и ответственный СТО, как «Ответственный СТО» в «ВОРах и РД». Тело
-- supabase/migrations/20270311_dc_request_sto_status.sql: колонки той же таблицы dc_requests — правила по строкам не
-- меняются, функций нет.
--
--  • sto_status — not_started (по умолчанию) | in_progress | completed | not_required, как статус ВОР;
--  • sto_user_id — пользователь (без внешнего ключа, как tenders.vor_sto_user_id); выбор только из сотрудников СТО
--    (list_sto_employees) делает страница;
--  • sto_name — его ФИО на момент назначения; без ответственного ФИО не бывает, до 300 символов.
--  • Менять — право правки «Заявок на ДС» или роль СТО (только эти колонки): правило шлюза db-sections.json.
--  • Повтор безопасен.
ALTER TABLE public.dc_requests
  ADD COLUMN IF NOT EXISTS sto_status text NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS sto_user_id uuid,
  ADD COLUMN IF NOT EXISTS sto_name text;

ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_sto_status_check;
ALTER TABLE public.dc_requests ADD CONSTRAINT dc_requests_sto_status_check
  CHECK (sto_status IN ('not_started', 'in_progress', 'completed', 'not_required'));
ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_sto_resp_check;
ALTER TABLE public.dc_requests ADD CONSTRAINT dc_requests_sto_resp_check
  CHECK ((sto_user_id IS NOT NULL OR sto_name IS NULL) AND char_length(sto_name) <= 300);

COMMENT ON COLUMN public.dc_requests.sto_status IS
  'Статус СТО по заявке на ДС: not_started | in_progress | completed | not_required';
COMMENT ON COLUMN public.dc_requests.sto_user_id IS
  'Ответственный СТО — сотрудник сметно-технического отдела (user_roles.user_id)';
COMMENT ON COLUMN public.dc_requests.sto_name IS 'ФИО ответственного СТО на момент назначения';
