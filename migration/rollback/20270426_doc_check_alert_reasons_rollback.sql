-- АВАРИЙНЫЙ ОТКАТ 20270426_doc_check_alert_reasons (обе базы): окно снова только исполнителю «Заключения ДП», функции, триггер
-- и уникальность «одна строка на заявку и человека» — как в 20270225.
-- ПЕРЕД ВОССТАНОВЛЕНИЕМ УДАЛЯЮТСЯ УВЕДОМЛЕНИЯ, которые прежняя схема не вмещает (вместе с прочитанными) или прежнее окно описало бы
-- неверно: все поводы, кроме «исполнитель» (на заявку и человека их бывает несколько), и непрочитанные по «Проверкам ДП/ДС»
-- (прежнее окно называет всё «Заключением ДП»). Заявки, исполнители и ответственные не меняются.
-- Прежняя и новая сборки сайта после отката работают: окно получает прежние колонки.
-- Если откатываются и 20270221 или 20270216 — этот откат раньше них: триггер оповещений зависит от их колонок.
-- Supabase — SQL Editor; база Яндекса — psql под владельцем. Одной транзакцией, повтор безопасен. Затем на базе Яндекса удалить
-- запись миграции:
--   DELETE FROM osp_meta.schema_migrations WHERE name = '20270426_doc_check_alert_reasons';
BEGIN;
SET LOCAL lock_timeout = '10s';
-- Отметка служебной операции: без неё правила по строкам базы Яндекса скроют уведомления.
SET LOCAL application_name = 'osp:internal';

DO $$
DECLARE
  v_other integer;
  v_checks integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'doc_check_assign_alerts'
             AND column_name = 'reason') THEN
    DELETE FROM public.doc_check_assign_alerts WHERE reason <> 'assignee';
    GET DIAGNOSTICS v_other = ROW_COUNT;
    DELETE FROM public.doc_check_assign_alerts a USING public.doc_check_requests r
    WHERE r.id = a.request_id AND a.read_at IS NULL AND r.doc_type IS DISTINCT FROM 'dp_conclusion';
    GET DIAGNOSTICS v_checks = ROW_COUNT;
    RAISE NOTICE 'Откат 20270426: удалено уведомлений других поводов — %, непрочитанных по «Проверкам ДП/ДС» — %', v_other, v_checks;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS doc_check_assign_alert ON public.doc_check_requests;

ALTER TABLE public.doc_check_assign_alerts DROP CONSTRAINT IF EXISTS doc_check_assign_alerts_unique;
ALTER TABLE public.doc_check_assign_alerts DROP CONSTRAINT IF EXISTS doc_check_assign_alerts_reason_check;
ALTER TABLE public.doc_check_assign_alerts DROP COLUMN IF EXISTS reason;
ALTER TABLE public.doc_check_assign_alerts DROP COLUMN IF EXISTS tender_id;
ALTER TABLE public.doc_check_assign_alerts ADD CONSTRAINT doc_check_assign_alerts_unique UNIQUE (request_id, user_id);
COMMENT ON TABLE public.doc_check_assign_alerts IS
  'Уведомление исполнителю о назначении на заявку «Заключение ДП» (большое окно): заводит триггер, read_at ставит doc_check_assign_alerts_ack';

CREATE OR REPLACE FUNCTION public.doc_check_assign_alert() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_old uuid[] := CASE WHEN TG_OP = 'UPDATE' THEN coalesce(OLD.assignee_ids, '{}'::uuid[]) ELSE '{}'::uuid[] END;
  v_new uuid[] := coalesce(NEW.assignee_ids, '{}'::uuid[]);
  v_name text;
BEGIN
  IF NEW.doc_type = 'dp_conclusion' AND NEW.deleted_at IS NULL THEN
    SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')) INTO v_name
    FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;
    INSERT INTO public.doc_check_assign_alerts (request_id, user_id, assigned_by_name)
    SELECT DISTINCT NEW.id, u, v_name FROM unnest(v_new) u
    WHERE u IS NOT NULL AND NOT (u = ANY (v_old)) AND u IS DISTINCT FROM auth.uid()
    ON CONFLICT (request_id, user_id) DO UPDATE
      SET created_at = now(), read_at = NULL, assigned_by_name = EXCLUDED.assigned_by_name;
  END IF;
  DELETE FROM public.doc_check_assign_alerts a
  WHERE a.request_id = NEW.id AND a.read_at IS NULL AND NOT (a.user_id = ANY (v_new));
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS doc_check_assign_alert ON public.doc_check_requests;
CREATE TRIGGER doc_check_assign_alert
  AFTER INSERT OR UPDATE OF assignee_ids ON public.doc_check_requests
  FOR EACH ROW EXECUTE FUNCTION public.doc_check_assign_alert();

DROP FUNCTION IF EXISTS public.doc_check_assign_my_alerts();
-- Непрочитанные уведомления вошедшего — только пока он исполнитель и заявка не удалена; со сведениями заявки и договором реестра.
CREATE OR REPLACE FUNCTION public.doc_check_assign_my_alerts()
  RETURNS TABLE (request_id uuid, request_number integer, status text, object_name text, counterparty_name text, notes text,
                 created_by_name text, assigned_by_name text, contract_id uuid, contract_display_id bigint, alerted_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT r.id, r.request_number, r.status, o.name::text, cp.name::text, r.notes, r.created_by_name, a.assigned_by_name,
         c.id, c.display_id, a.created_at
  FROM public.doc_check_assign_alerts a
  JOIN public.doc_check_requests r ON r.id = a.request_id AND r.deleted_at IS NULL AND a.user_id = ANY (r.assignee_ids)
  LEFT JOIN public.objects o ON o.id = r.object_id
  LEFT JOIN public.counterparties cp ON cp.id = r.counterparty_id
  LEFT JOIN public.contracts c ON c.doc_check_request_id = r.id AND c.deleted_at IS NULL
  WHERE a.user_id = auth.uid() AND a.read_at IS NULL AND public.osp_is_employee()
  ORDER BY a.created_at, a.id
  LIMIT 200
$$;

-- Права: триггерная — не для вызова; функция окна — вошедшим (у ролей Supabase выдачи пропадают вместе с удалённой функцией).
REVOKE ALL ON FUNCTION public.doc_check_assign_alert() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.doc_check_assign_alert() FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.doc_check_assign_my_alerts() FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.doc_check_assign_my_alerts() TO authenticated, service_role';
  END IF;
END
$$;
NOTIFY pgrst, 'reload schema';

COMMIT;
