-- Обязательные оповещения по заявкам доски ДП/ДС. Решение владельца 29.12.2026: то же большое окно, что у исполнителя
-- «Заключения ДП» (20270225), получают исполнитель по всем трём видам заявок, ответственный за согласование ПСДЦ и ответственный
-- инженер тендера «Заключения ДП». Тело (от «DO $$» до «── Права») — то же, что
-- supabase/migrations/20270426_doc_check_alert_reasons.sql.
--
--  • doc_check_assign_alerts: повод (reason) и тендер инженера (tender_id); по строке на заявку, человека и повод.
--  • Триггер doc_check_assign_alert заводит уведомления по всем трём поводам. Миграция сама не заводит ни одного: по прежним
--    назначениям окна не всплывают, непрочитанные строки остаются поводом «исполнитель».
--  • doc_check_assign_my_alerts() — те же колонки и ещё reason, doc_type; показывает только тому, кому открыты раздел доски и
--    объект заявки.
--  • Инженер — по ФИО из «Сотрудников»; у скольких тендеров однозначной учётки нет, выводит проверка.
-- Порядок выкладки: сначала migrate, потом both. Новая страница с прежней базой работает, прежняя с новой — тоже, но до both
-- называет назначение по ДП/ДС «заявкой на заключение ДП», поэтому both — сразу после migrate.
-- Повтор безопасен. Проверка — 20270426_doc_check_alert_reasons.check.sql, для прода — migration/backup/checks/20270426.sql;
-- откат — migration/rollback/20270426_doc_check_alert_reasons_rollback.sql.
-- В нерабочее время: ALTER TABLE и пересоздание триггера ненадолго блокируют доску ДП/ДС.
DO $$
BEGIN
  IF to_regclass('public.doc_check_assign_alerts') IS NULL THEN
    RAISE EXCEPTION 'Нет окна исполнителю: сначала 20270225_dp_conclusion_registry_contract';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'doc_check_requests'
      AND column_name IN ('psdc_responsible_id', 'tender_id')) <> 2 THEN
    RAISE EXCEPTION 'Нет ответственного за ПСДЦ или тендера заявки: сначала 20270216_doc_check_chat_history и 20270221_doc_check_tender_link';
  END IF;
  IF to_regprocedure('public.doc_check_scope()') IS NULL OR to_regprocedure('public.osp_can(text, text)') IS NULL THEN
    RAISE EXCEPTION 'Нет прав раздела и охвата объектов: сначала 20270101_doc_check_object_scope';
  END IF;
END
$$;

-- ── 1. В каком качестве оповещён ──────────────────────────────────────────────────────────────────────
-- Прежние строки — назначения исполнителем (значение по умолчанию). На одну заявку у человека — по строке на каждый повод.
-- tender_id — тендер, по которому оповещён инженер: сменили тендер заявки — прежнее уведомление недействительно.
ALTER TABLE public.doc_check_assign_alerts ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'assignee';
ALTER TABLE public.doc_check_assign_alerts ADD COLUMN IF NOT EXISTS tender_id uuid;
ALTER TABLE public.doc_check_assign_alerts DROP CONSTRAINT IF EXISTS doc_check_assign_alerts_reason_check;
ALTER TABLE public.doc_check_assign_alerts ADD CONSTRAINT doc_check_assign_alerts_reason_check
  CHECK (reason IN ('assignee', 'psdc', 'tender_engineer'));
ALTER TABLE public.doc_check_assign_alerts DROP CONSTRAINT IF EXISTS doc_check_assign_alerts_unique;
ALTER TABLE public.doc_check_assign_alerts ADD CONSTRAINT doc_check_assign_alerts_unique UNIQUE (request_id, user_id, reason);
COMMENT ON TABLE public.doc_check_assign_alerts IS
  'Обязательные оповещения по заявкам доски ДП/ДС (большое окно): заводит триггер, read_at ставит doc_check_assign_alerts_ack';
COMMENT ON COLUMN public.doc_check_assign_alerts.reason IS
  'assignee — исполнитель; psdc — ответственный за согласование ПСДЦ; tender_engineer — ответственный инженер тендера «Заключения ДП»';

-- ── 2. Кого оповещать ─────────────────────────────────────────────────────────────────────────────────
-- Исполнитель и ответственный за ПСДЦ — все три вида заявок; ответственный инженер тендера — только «Заключение ДП» с тендером:
-- заявку подали с тендером, тендер привязали или сменили. Инженер берётся из тендера (tenders.responsible_contact_id —
-- «Сотрудники») и связывается с учёткой по ФИО, как в 20270313: «ё» = «е», без регистра, пробелы сжаты, полностью или началом по
-- словам, среди действующих сотрудников. Совпадение не ровно одно — оповещения нет. О своём действии не оповещают; сняли до
-- прочтения — непрочитанное убирается; назначили снова — окно снова. Смена инженера в самом тендере ничего не заводит.
CREATE OR REPLACE FUNCTION public.doc_check_assign_alert() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_new uuid[] := coalesce(NEW.assignee_ids, '{}'::uuid[]);
  v_old uuid[] := '{}'::uuid[];
  v_old_psdc uuid;
  v_old_tender uuid; -- тендер, по которому инженер уже мог быть оповещён: только у «Заключения ДП»
  v_engineer uuid;
  v_name text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old := coalesce(OLD.assignee_ids, '{}'::uuid[]);
    v_old_psdc := OLD.psdc_responsible_id;
    IF OLD.doc_type = 'dp_conclusion' THEN v_old_tender := OLD.tender_id; END IF;

    DELETE FROM public.doc_check_assign_alerts a
    WHERE a.request_id = NEW.id AND a.read_at IS NULL
      AND CASE a.reason
            WHEN 'assignee' THEN array_position(v_new, a.user_id) IS NULL
            WHEN 'psdc' THEN a.user_id IS DISTINCT FROM NEW.psdc_responsible_id
            ELSE NEW.doc_type IS DISTINCT FROM 'dp_conclusion' OR a.tender_id IS DISTINCT FROM NEW.tender_id
          END;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  IF NEW.doc_type = 'dp_conclusion' AND NEW.tender_id IS NOT NULL AND NEW.tender_id IS DISTINCT FROM v_old_tender THEN
    -- Поиск по ФИО не должен мешать сохранить заявку.
    BEGIN
      SELECT CASE WHEN count(DISTINCT p.user_id) = 1 THEN min(p.user_id::text)::uuid END INTO v_engineer
      FROM (SELECT lower(regexp_replace(btrim(translate(c.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
            FROM public.tenders t JOIN public.contacts c ON c.id = t.responsible_contact_id
            WHERE t.id = NEW.tender_id AND nullif(btrim(c.full_name), '') IS NOT NULL) e
      JOIN (SELECT ur.user_id, lower(regexp_replace(btrim(translate(ur.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
            FROM public.user_roles ur
            WHERE ur.is_approved AND ur.is_blocked IS NOT TRUE AND ur.role <> 'contractor' AND ur.counterparty_id IS NULL
              AND nullif(btrim(ur.full_name), '') IS NOT NULL) p
        ON p.nm = e.nm OR left(p.nm, length(e.nm) + 1) = e.nm || ' ' OR left(e.nm, length(p.nm) + 1) = p.nm || ' ';
    EXCEPTION WHEN OTHERS THEN
      v_engineer := NULL;
      RAISE WARNING 'Инженер тендера не оповещён (заявка %): код %', NEW.id, SQLSTATE;
    END;
  END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')) INTO v_name
  FROM public.user_roles ur WHERE ur.user_id = v_actor LIMIT 1;

  INSERT INTO public.doc_check_assign_alerts (request_id, user_id, reason, tender_id, assigned_by_name)
  SELECT NEW.id, x.user_id, x.reason, x.tender_id, v_name
  FROM (
    SELECT DISTINCT u AS user_id, 'assignee' AS reason, NULL::uuid AS tender_id
    FROM unnest(v_new) u WHERE array_position(v_old, u) IS NULL
    UNION ALL
    SELECT NEW.psdc_responsible_id, 'psdc', NULL::uuid WHERE NEW.psdc_responsible_id IS DISTINCT FROM v_old_psdc
    UNION ALL
    SELECT v_engineer, 'tender_engineer', NEW.tender_id
  ) x
  WHERE x.user_id IS NOT NULL AND x.user_id IS DISTINCT FROM v_actor
  ON CONFLICT (request_id, user_id, reason) DO UPDATE
    SET created_at = now(), read_at = NULL, tender_id = EXCLUDED.tender_id, assigned_by_name = EXCLUDED.assigned_by_name;
  RETURN NULL;
END
$$;

-- Перечня колонок достаточно: триггеры «до записи» меняют эти колонки только при создании (doc_check_requests_write_guard,
-- doc_check_requests_psdc_guard), а удаление тендера (ON DELETE SET NULL) — это UPDATE самой колонки tender_id.
DROP TRIGGER IF EXISTS doc_check_assign_alert ON public.doc_check_requests;
CREATE TRIGGER doc_check_assign_alert
  AFTER INSERT OR UPDATE OF assignee_ids, psdc_responsible_id, tender_id, doc_type ON public.doc_check_requests
  FOR EACH ROW EXECUTE FUNCTION public.doc_check_assign_alert();

-- ── 3. Окно читает своё ───────────────────────────────────────────────────────────────────────────────
-- Прежние колонки в прежнем порядке (страница до выкладки читает их), затем повод и вид заявки. Функция отдаёт содержимое заявки с
-- правами владельца, поэтому всё проверяет сама: свои непрочитанные, повод ещё действует, заявка не удалена, раздел доски и объект
-- открыты — как правила самой доски (без объекта сотруднику с привязкой заявка не видна). Погашает по-прежнему
-- doc_check_assign_alerts_ack: все непрочитанные вошедшего по названным заявкам, какой бы ни был повод.
-- Исполнитель и ответственный за ПСДЦ действуют, только пока у человека роль, которую требует доска (юрист и экономист,
-- src/utils/docCheckHelpers.js): после смены роли доска его не показывает. Заодно не всплывают старые непрочитанные строки
-- не-юристов, которых прежняя страница и не спрашивала. Инженер тендера от роли не зависит.
DROP FUNCTION IF EXISTS public.doc_check_assign_my_alerts();
CREATE FUNCTION public.doc_check_assign_my_alerts()
  RETURNS TABLE (request_id uuid, request_number integer, status text, object_name text, counterparty_name text, notes text,
                 created_by_name text, assigned_by_name text, contract_id uuid, contract_display_id bigint, alerted_at timestamptz,
                 reason text, doc_type text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT r.id, r.request_number, r.status, o.name::text, cp.name::text, r.notes, r.created_by_name, a.assigned_by_name,
         c.id, c.display_id, a.created_at, a.reason, r.doc_type::text
  FROM public.doc_check_assign_alerts a
  CROSS JOIN (SELECT public.doc_check_scope() AS objects,
                     (SELECT ur.role FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1) AS role) s
  JOIN public.doc_check_requests r ON r.id = a.request_id AND r.deleted_at IS NULL
    AND CASE a.reason
          WHEN 'assignee' THEN s.role = 'lawyer' AND a.user_id = ANY (r.assignee_ids)
          WHEN 'psdc' THEN s.role = 'economist' AND a.user_id = r.psdc_responsible_id
          WHEN 'tender_engineer' THEN r.doc_type = 'dp_conclusion' AND r.tender_id = a.tender_id
        END
  LEFT JOIN public.objects o ON o.id = r.object_id
  LEFT JOIN public.counterparties cp ON cp.id = r.counterparty_id
  LEFT JOIN public.contracts c ON c.doc_check_request_id = r.id AND c.deleted_at IS NULL
  WHERE a.user_id = auth.uid() AND a.read_at IS NULL AND public.osp_is_employee()
    AND public.osp_can('doc_check_requests', 'view')
    AND (s.objects IS NULL OR r.object_id = ANY (s.objects))
  ORDER BY a.created_at, a.id
  LIMIT 200
$$;

-- ── Права ─────────────────────────────────────────────────────────────────────────────────────────────
-- Таблица уведомлений по-прежнему только для функций (правила 20270225); триггерная — не для вызова.
REVOKE ALL ON FUNCTION public.doc_check_assign_alert() FROM PUBLIC;

-- osp:allow rpc doc_check_assign_my_alerts authenticated
