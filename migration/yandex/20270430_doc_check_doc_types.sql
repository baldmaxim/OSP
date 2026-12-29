-- «Заявки на проверку ДП/ДС»: шесть типов документа вместо трёх. Решение владельца 29.12.2026: «Проверка документов» — договоры
-- (подряда, услуг, аренды), договор реализации, доп. соглашение; «Заключение договора» — договор подряда, договор реализации, прочие.
-- Прежние ДП, ДС и «Заключение ДП» — архивные: остаются у своих заявок, меняются на новые, назначить их нельзя никак.
-- Тело (от «DO $$» до «── Права») — то же, что supabase/migrations/20270430_doc_check_doc_types.sql.
--
--  • Ограничение колонки — девять значений; запрет назначить архивное — триггер doc_check_type_archived. Прежние заявки миграция не
--    меняет: какой из новых типов верен, по данным не понять.
--  • Каждый новый тип ведёт себя как один из прежних (doc_check_type_base): запись в «Реестр по договорам» заводят все шесть.
--  • Окно о новой заявке — по всем трём типам «Заключения договора», в ответе — вид; инженер тендера — только у договора подряда.
-- Порядок выкладки: сначала migrate, сразу за ним both. Прежняя страница с новой базой заявок не создаёт (база ответит «обновите
-- страницу»), правит прежние; новая страница с прежней базой новые типы не сохранит.
-- Заменяет целиком тела dp_conclusion_contract_create (20270226), doc_check_registry_doc_create и doc_check_dp_conclusion_contract
-- (20270228): другая миграция этих функций должна идти поверх этой, а не рядом.
-- Повтор безопасен. Проверка — 20270430_doc_check_doc_types.check.sql, для прода — migration/backup/checks/20270430.sql; откат —
-- migration/rollback/20270430_doc_check_doc_types_rollback.sql.
-- В нерабочее время: ALTER TABLE и пересоздание триггеров ненадолго блокируют доску ДП/ДС.

DO $$
BEGIN
  IF to_regprocedure('public.doc_check_registry_doc_create(uuid, text)') IS NULL
     OR to_regprocedure('public.dp_conclusion_contract_create(uuid, text)') IS NULL
     OR to_regclass('public.dp_request_alerts') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                    AND table_name = 'doc_check_assign_alerts' AND column_name = 'reason') THEN
    RAISE EXCEPTION 'Нет документов реестра из заявок или поводов оповещений: сначала 20270228_doc_check_registry_docs и 20270426_doc_check_alert_reasons';
  END IF;
END
$$;

-- ── 1. Типы ────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.doc_check_requests DROP CONSTRAINT IF EXISTS doc_check_requests_doc_type_check;
ALTER TABLE public.doc_check_requests ADD CONSTRAINT doc_check_requests_doc_type_check
  CHECK (doc_type IN ('check_contract', 'check_sale', 'check_ds', 'conclude_dp', 'conclude_sale', 'conclude_other',
                      'dp', 'ds', 'dp_conclusion'));
COMMENT ON COLUMN public.doc_check_requests.doc_type IS
  'Проверка документов: check_contract — договоры (подряда, услуг, аренды), check_sale — договор реализации, check_ds — доп. соглашение. Заключение договора: conclude_dp — договор подряда, conclude_sale — договор реализации, conclude_other — прочие. Архивные, только у прежних заявок: dp, ds, dp_conclusion (назначить нельзя — doc_check_type_archived)';

-- Поведение типа — словами прежних трёх: dp — проверка, документ реестра — договор; ds — проверка, документ реестра — ДС;
-- dp_conclusion — заключение, договор реестра без номера. То же в src/utils/docCheckHelpers.js (docTypeBase) и
-- server/osp-api/src/lib/docReviewData.js (REQUEST_TYPE_BASE).
CREATE OR REPLACE FUNCTION public.doc_check_type_base(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN p IN ('check_contract', 'check_sale', 'dp') THEN 'dp'
              WHEN p IN ('check_ds', 'ds') THEN 'ds'
              WHEN p IN ('conclude_dp', 'conclude_sale', 'conclude_other', 'dp_conclusion') THEN 'dp_conclusion' END
$$;

-- Вид заявки словами — для «Истории» заявки и договора и примечания договора.
CREATE OR REPLACE FUNCTION public.doc_check_type_title(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT CASE p WHEN 'check_contract' THEN 'Проверка: договор' WHEN 'check_sale' THEN 'Проверка: договор реализации'
                WHEN 'check_ds' THEN 'Проверка: доп. соглашение' WHEN 'conclude_dp' THEN 'Заключение: договор подряда'
                WHEN 'conclude_sale' THEN 'Заключение: договор реализации' WHEN 'conclude_other' THEN 'Заключение: прочий договор'
                WHEN 'dp_conclusion' THEN 'Заключение ДП' WHEN 'dp' THEN 'Проверка ДП' WHEN 'ds' THEN 'Проверка ДС'
                ELSE coalesce(p, '—') END
$$;

-- ── 2. Архивный тип назначить нельзя ───────────────────────────────────────────────────────────────────
-- Никому и никаким путём: ни новой заявке, ни вместо другого типа — в том числе администратору и служебным операциям. Прежняя
-- заявка с архивным типом правится как раньше (тип не меняется) и может получить новый; обратно — нет.
CREATE OR REPLACE FUNCTION public.doc_check_type_archived() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.doc_type IN ('dp', 'ds', 'dp_conclusion') AND (TG_OP = 'INSERT' OR NEW.doc_type IS DISTINCT FROM OLD.doc_type) THEN
    RAISE EXCEPTION 'Этот тип документа — архивный, назначить его нельзя. Обновите страницу и выберите тип из нового списка'
      USING ERRCODE = '23514', HINT = 'doc_check_type_archived';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS doc_check_type_archived ON public.doc_check_requests;
CREATE TRIGGER doc_check_type_archived
  BEFORE INSERT OR UPDATE OF doc_type ON public.doc_check_requests
  FOR EACH ROW EXECUTE FUNCTION public.doc_check_type_archived();

-- ── 3. Документ «Реестра по договорам» ─────────────────────────────────────────────────────────────────
-- Решение владельца 29.12.2026: запись заводят все шесть типов. Тела — 20270226 и 20270228, вместо прежних значений —
-- doc_check_type_base, в текстах — вид словами. Договор реализации, аренды, услуг встаёт договором (record_type = 'dp'), какой он —
-- видно по примечанию «Из заявки «…» ID N». Замена архивного типа таким же новым документ реестра не создаёт и не трогает.
CREATE OR REPLACE FUNCTION public.doc_check_registry_doc_create(p_request uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  p public.contracts%ROWTYPE;
  v_title text;
  v_base text; -- dp или ds: по нему решается, договор это или ДС
  v_num text;
  v_number text;
  v_key text;
  v_spaced text;
  v_new boolean;
  v_today date := (now() AT TIME ZONE 'Europe/Moscow')::date;
  v_lawyer uuid;
  v_dup_id uuid;
  v_dup_display bigint;
  v_total integer;
  v_hits integer;
  v_single uuid;
  v_list text;
  v_rest text;
  v_ds_number text;
  v_notes text;
  v_id uuid;
  v_display bigint;
  v_name text;
  v_role text;
  v_word text;
BEGIN
  SELECT * INTO r FROM public.doc_check_requests WHERE id = p_request;
  IF NOT FOUND OR r.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  v_base := public.doc_check_type_base(r.doc_type);
  IF v_base IS NULL OR v_base NOT IN ('dp', 'ds') THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.contracts c WHERE c.doc_check_request_id = r.id) THEN RETURN NULL; END IF;

  v_title := public.doc_check_type_title(r.doc_type);
  v_num := coalesce(to_jsonb(r) ->> 'request_number', '—');
  v_number := left(public.doc_check_number_clean(r.doc_number), 100);
  v_key := public.doc_check_number_key(r.doc_number);
  v_spaced := public.doc_check_number_spaced(r.doc_number);
  v_new := r.status = 'new';
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);
  v_notes := concat_ws(E'\n', 'Из заявки «' || v_title || '» ID ' || v_num, nullif(btrim(r.notes), ''));

  IF v_base = 'dp' THEN
    v_word := 'Договор';
    IF r.object_id IS NOT NULL THEN
      SELECT c.id, c.display_id INTO v_dup_id, v_dup_display FROM public.contracts c
      WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
        AND (r.counterparty_id IS NULL OR c.counterparty_id = r.counterparty_id
             OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
        AND CASE WHEN v_key IS NOT NULL THEN public.doc_check_number_key(c.contract_number) = v_key
                 ELSE c.doc_check_request_id IS NULL AND c.created_at >= date_trunc('day', r.created_at) END
      ORDER BY c.created_at DESC, c.id LIMIT 1;
      IF v_dup_id IS NOT NULL THEN
        PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
          jsonb_build_object('reason', 'duplicate', 'contract_id', v_dup_id, 'display_id', v_dup_display),
          'В «Реестр по договорам» не внесена: там уже есть договор ID ' || v_dup_display
            || CASE WHEN v_key IS NOT NULL THEN ' с тем же номером, объектом и контрагентом'
                    ELSE ' того же объекта и контрагента, внесённый после подачи заявки' END);
        RETURN NULL;
      END IF;
    END IF;

    BEGIN
      INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, contract_number, contract_date,
                                    accepted_date, notes, doc_check_request_id, responsible_user_id)
      VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id,
              (to_jsonb(r) ->> 'tender_id')::uuid, v_number, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
              v_notes, r.id, v_lawyer)
      ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
      RETURNING id, display_id INTO v_id, v_display;
    EXCEPTION WHEN unique_violation THEN
      -- Номер по схеме КОД-ДП-ГГ-NNN уже у другого договора (contracts_scheme_number_uniq, считает и удалённые).
      INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, contract_number, contract_date,
                                    accepted_date, notes, doc_check_request_id, responsible_user_id)
      VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id,
              (to_jsonb(r) ->> 'tender_id')::uuid, NULL, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
              concat_ws(E'\n', v_notes, '№ в заявке: ' || v_number || ' — такой номер в реестре уже занят'), r.id, v_lawyer)
      ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
      RETURNING id, display_id INTO v_id, v_display;
    END;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    IF r.counterparty_id IS NOT NULL THEN
      INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
      VALUES (v_id, r.counterparty_id, 0)
      ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
    END IF;
  ELSE
    v_word := 'ДС';
    IF r.object_id IS NULL OR r.counterparty_id IS NULL THEN
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped', jsonb_build_object('reason', 'no_contract'),
        'В «Реестр по договорам» не внесена: для ДС нужен договор, а в заявке не указан объект или контрагент');
      RETURN NULL;
    END IF;

    -- Договоры подрядчика на объекте; совпадение — номер договора стоит в номере ДС отдельным номером (doc_check_number_contains),
    -- из нескольких — самый длинный.
    WITH cand AS (
      SELECT c.id, c.display_id, public.doc_check_number_key(c.contract_number) AS k,
             public.doc_check_number_spaced(c.contract_number) AS sp FROM public.contracts c
      WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
        AND (c.counterparty_id = r.counterparty_id
             OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
    ), hit AS (
      SELECT cand.id, length(cand.k) AS len FROM cand
      WHERE length(cand.k) >= 3 AND public.doc_check_number_contains(v_spaced, cand.sp)
    ), best AS (SELECT hit.id FROM hit WHERE hit.len = (SELECT max(h.len) FROM hit h))
    SELECT (SELECT count(*) FROM cand), (SELECT string_agg(cand.display_id::text, ', ' ORDER BY cand.display_id) FROM cand),
           (SELECT count(*) FROM best), (SELECT min(best.id::text)::uuid FROM best),
           (SELECT min(cand.id::text)::uuid FROM cand)
    INTO v_total, v_list, v_hits, v_dup_id, v_single;
    IF v_hits = 1 THEN
      SELECT * INTO p FROM public.contracts WHERE id = v_dup_id;
    ELSIF v_hits = 0 AND v_total = 1 THEN
      SELECT * INTO p FROM public.contracts WHERE id = v_single;
    ELSE
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
        jsonb_build_object('reason', 'no_contract', 'candidates', v_total),
        'В «Реестр по договорам» не внесена: ' || CASE WHEN v_total = 0 THEN 'договора с этим контрагентом на объекте в реестре нет'
          ELSE 'у контрагента на объекте несколько договоров (ID ' || v_list || '), номер договора в заявке не найден' END
          || ' — ДС внесёт юрист');
      RETURN NULL;
    END IF;

    -- Номер ДС: из номера заявки убираем номер договора, «ДС», «доп. соглашение», «к договору»; осталось голое число — оно.
    v_rest := coalesce(v_key, '');
    IF public.doc_check_number_key(p.contract_number) IS NOT NULL THEN
      v_rest := replace(v_rest, public.doc_check_number_key(p.contract_number), '');
    END IF;
    v_rest := regexp_replace(v_rest, 'ОТ[0-9]{1,2}[./][0-9]{1,2}[./][0-9]{2,4}(Г\.?)?$', '');
    v_rest := regexp_replace(v_rest, '^(ДОП\.?(ОЛНИТЕЛЬНОЕ)?\.?СОГЛАШЕНИЕ|ДС)', '');
    v_rest := regexp_replace(v_rest, '(К(ДОГОВОРУ|ДП)?|ДОГОВОРУ|ДП)$', '');
    v_rest := regexp_replace(v_rest, '^[-_.,:;/]+|[-_.,:;/]+$', '', 'g');
    v_ds_number := CASE WHEN v_rest ~ '^[0-9]{1,4}([./][0-9]{1,3})*$' THEN v_rest END;

    -- Дубль: такое ДС у договора уже есть; у заявки без номера ДС — ДС, внесённое вручную не раньше дня подачи.
    SELECT c.id, c.display_id INTO v_dup_id, v_dup_display FROM public.contracts c
    WHERE c.root_contract_id = p.id AND c.record_type <> 'dp' AND c.deleted_at IS NULL
      AND CASE WHEN v_ds_number IS NOT NULL THEN btrim(c.contract_number) = v_ds_number
               ELSE c.doc_check_request_id IS NULL AND c.created_at >= date_trunc('day', r.created_at) END
    ORDER BY c.created_at DESC, c.id LIMIT 1;
    IF v_dup_id IS NOT NULL THEN
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
        jsonb_build_object('reason', 'duplicate', 'contract_id', v_dup_id, 'display_id', v_dup_display),
        'В «Реестр по договорам» не внесена: у договора ID ' || p.display_id || ' уже есть ДС ID ' || v_dup_display
          || CASE WHEN v_ds_number IS NOT NULL THEN ' № ' || v_ds_number ELSE ', внесённое после подачи заявки' END);
      RETURN NULL;
    END IF;

    INSERT INTO public.contracts (record_type, parent_contract_id, status, object_id, counterparty_id, contract_number, contract_date,
                                  accepted_date, notes, doc_check_request_id, responsible_user_id)
    VALUES ('ds_extra', p.id, CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, p.object_id, p.counterparty_id,
            v_ds_number, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
            concat_ws(E'\n', 'Из заявки «' || v_title || '» ID ' || v_num
                               || CASE WHEN v_number IS DISTINCT FROM v_ds_number THEN ' (№ в заявке: ' || v_number || ')' ELSE '' END,
                      nullif(btrim(r.notes), '')),
            r.id, v_lawyer)
    ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
    RETURNING id, display_id INTO v_id, v_display;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
    SELECT v_id, cc.counterparty_id, cc.sort_order FROM public.contract_counterparties cc WHERE cc.contract_id = p.id
    ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
  END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;

  INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_id, 'created',
          jsonb_build_object('doc_check_request_id', r.id, 'request_number', v_num, 'responsible_user_id', v_lawyer,
                             'parent_contract_id', p.id),
          CASE WHEN v_base = 'dp' THEN 'Создан договор ' ELSE 'Создано ДС на дополнительные работы к договору ID ' || p.display_id || ' ' END
            || p_reason
            || coalesce('; ответственный юрист — ' || public.osp_user_display_name(v_lawyer) || ' (исполнитель заявки)', ''),
          v_role, v_name);

  PERFORM public.doc_check_registry_note(r.id, 'contract_created',
    jsonb_build_object('contract_id', v_id, 'display_id', v_display, 'record_type', CASE WHEN v_base = 'dp' THEN 'dp' ELSE 'ds_extra' END),
    CASE WHEN v_base = 'dp' THEN 'Договор создан' ELSE 'ДС создано' END || ' в «Реестре по договорам»: ID ' || v_display
      || CASE WHEN v_base = 'ds' THEN ' (к договору ID ' || p.display_id || ')' ELSE '' END);
  RETURN v_id;
EXCEPTION WHEN OTHERS THEN
  -- Отказ базы (проверки договоров, длина поля, сбой) заявку не роняет: она сохраняется, причина — в «Истории».
  PERFORM public.doc_check_registry_note(p_request, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
    'В «Реестр по договорам» не внесена: ' || SQLERRM);
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION public.dp_conclusion_contract_create(p_request uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  v_number text;
  v_tender uuid;
  v_new boolean;
  v_lawyer uuid;
  v_id uuid;
  v_display bigint;
  v_name text;
  v_role text;
BEGIN
  SELECT * INTO r FROM public.doc_check_requests WHERE id = p_request;
  IF NOT FOUND OR public.doc_check_type_base(r.doc_type) IS DISTINCT FROM 'dp_conclusion' OR r.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.contracts c WHERE c.doc_check_request_id = r.id) THEN RETURN NULL; END IF;

  v_number := coalesce(to_jsonb(r) ->> 'request_number', '—');
  v_tender := (to_jsonb(r) ->> 'tender_id')::uuid;
  v_new := r.status = 'new';
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);

  INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, accepted_date, notes, doc_check_request_id,
                                responsible_user_id)
  VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id, v_tender,
          CASE WHEN v_new THEN NULL ELSE (now() AT TIME ZONE 'Europe/Moscow')::date END,
          concat_ws(E'\n', 'Из заявки «' || public.doc_check_type_title(r.doc_type) || '» ID ' || v_number, nullif(btrim(r.notes), '')), r.id, v_lawyer)
  ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
  RETURNING id, display_id INTO v_id, v_display;
  IF v_id IS NULL THEN RETURN NULL; END IF;

  IF r.counterparty_id IS NOT NULL THEN
    INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
    VALUES (v_id, r.counterparty_id, 0)
    ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
  END IF;

  -- Кто подал или перевёл заявку (у выкладки — никто).
  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;

  INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_id, 'created', jsonb_build_object('doc_check_request_id', r.id, 'request_number', v_number, 'responsible_user_id', v_lawyer),
          'Создан договор (без номера) ' || p_reason
            || coalesce('; ответственный юрист — ' || public.osp_user_display_name(v_lawyer) || ' (исполнитель заявки)', ''),
          v_role, v_name);

  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (r.id, 'contract_created', NULL, jsonb_build_object('contract_id', v_id, 'display_id', v_display),
          'Договор создан в «Реестре по договорам»: ID ' || v_display, now(), v_role, coalesce(v_name, 'Автоматически'));
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION public.doc_check_dp_conclusion_contract() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  k public.contracts%ROWTYPE;
  v_has boolean;
  v_title text := public.doc_check_type_title(NEW.doc_type);
  v_base text := public.doc_check_type_base(NEW.doc_type);
  v_rebased boolean := false; -- сменилось поведение вида, а не только название (архивный → такой же новый — не смена)
  v_num text := coalesce(to_jsonb(NEW) ->> 'request_number', '—');
  v_what text;
  v_name text;
  v_role text;
  v_lawyer uuid;
  v_last record;
BEGIN
  SELECT * INTO k FROM public.contracts c WHERE c.doc_check_request_id = NEW.id;
  v_has := FOUND;
  IF TG_OP = 'UPDATE' THEN v_rebased := v_base IS DISTINCT FROM public.doc_check_type_base(OLD.doc_type); END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;
  v_name := coalesce(v_name, 'Автоматически');

  -- Вид сменили между ДП и ДС: документ другого вида, с которым ещё не работали, — в «Удалённые» и отвязан.
  IF v_has AND v_rebased
     AND (k.record_type = 'dp') <> (v_base <> 'ds') AND k.status = 'new_request' THEN
    BEGIN
      UPDATE public.contracts SET deleted_at = coalesce(deleted_at, now()), doc_check_request_id = NULL WHERE id = k.id;
      INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'soft_deleted', jsonb_build_object('doc_check_request_retyped', NEW.id),
              CASE WHEN k.record_type = 'dp' THEN 'Договор перенесён' ELSE 'ДС перенесено' END || ' в «Удалённые»: заявка ID '
                || v_num || ' стала «' || v_title || '»', v_role, v_name);
      v_has := false;
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Вид заявки сменён, а документ реестра ID ' || k.display_id || ' остался: ' || SQLERRM);
      RETURN NULL;
    END;
  END IF;

  IF NOT v_has THEN
    IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
    IF v_base = 'dp_conclusion' THEN
      IF TG_OP = 'INSERT' OR v_rebased OR OLD.deleted_at IS NOT NULL THEN
        BEGIN
          PERFORM public.dp_conclusion_contract_create(NEW.id, 'автоматически: '
            || CASE WHEN TG_OP = 'INSERT' THEN 'подана' ELSE 'на доске' END || ' заявка «' || v_title || '» ID ' || v_num);
        EXCEPTION WHEN OTHERS THEN
          PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
            'В «Реестр по договорам» не внесена: ' || SQLERRM);
        END;
      END IF;
    ELSIF TG_OP = 'INSERT'
          OR (NEW.status = 'new' AND (v_rebased OR OLD.deleted_at IS NOT NULL
                                      OR NEW.object_id IS DISTINCT FROM OLD.object_id
                                      OR NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id
                                      OR NEW.doc_number IS DISTINCT FROM OLD.doc_number)) THEN
      PERFORM public.doc_check_registry_doc_create(NEW.id, 'автоматически: '
        || CASE WHEN TG_OP = 'INSERT' THEN 'подана' ELSE 'поправлена' END || ' заявка «' || v_title || '» ID ' || v_num);
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NULL; END IF;

  v_what := CASE WHEN k.record_type = 'dp' THEN 'Договор' ELSE 'ДС' END;

  -- Заявку удалили: документ, с которым ещё не начинали работать («Новая заявка»), — в «Удалённые».
  IF NEW.deleted_at IS NOT NULL THEN
    IF OLD.deleted_at IS NULL AND k.deleted_at IS NULL AND k.status = 'new_request' THEN
      BEGIN
        UPDATE public.contracts SET deleted_at = now() WHERE id = k.id;
        INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'soft_deleted', jsonb_build_object('doc_check_request_deleted', NEW.id),
                v_what || ' перенесён' || CASE WHEN v_what = 'ДС' THEN 'о' ELSE '' END || ' в «Удалённые»: заявка «' || v_title
                  || '» ID ' || v_num || ' удалена на доске', v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Заявка удалена, а документ реестра ID ' || k.display_id || ' остался: ' || SQLERRM);
      END;
    END IF;
    RETURN NULL;
  END IF;

  -- Заявку восстановили: документ возвращается, если в «Удалённые» его унесло удаление заявки и с тех пор его не трогали.
  IF OLD.deleted_at IS NOT NULL AND k.deleted_at IS NOT NULL THEN
    SELECT l.event_type, l.new_value INTO v_last FROM public.contract_audit_log l
    WHERE l.contract_id = k.id ORDER BY l.changed_at DESC, l.id DESC LIMIT 1;
    IF v_last.event_type = 'soft_deleted' AND v_last.new_value ? 'doc_check_request_deleted' THEN
      BEGIN
        UPDATE public.contracts SET deleted_at = NULL WHERE id = k.id;
        k.deleted_at := NULL;
        INSERT INTO public.contract_audit_log (contract_id, event_type, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'restored', v_what || ' восстановлен' || CASE WHEN v_what = 'ДС' THEN 'о' ELSE '' END || ': заявка «' || v_title
                  || '» ID ' || v_num || ' восстановлена на доске', v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Заявка восстановлена, а документ реестра ID ' || k.display_id || ' остался в «Удалённых»: ' || SQLERRM);
      END;
    END IF;
  END IF;
  IF k.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  -- Заявка ушла из «Новых»: «Новая заявка» → «В работе», «Принят в работу» — сегодня, если не стоит.
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'new' AND k.status = 'new_request' THEN
    BEGIN
      UPDATE public.contracts SET status = 'in_work', accepted_date = coalesce(accepted_date, (now() AT TIME ZONE 'Europe/Moscow')::date)
      WHERE id = k.id;
      INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'status_changed', 'status', to_jsonb('new_request'::text), to_jsonb('in_work'::text),
              'Статус: «Новая заявка» → «В работе»: заявка «' || v_title || '» ID ' || v_num || ' взята в работу', v_role, v_name);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Статус документа реестра ID ' || k.display_id || ' не сменился: ' || SQLERRM);
    END;
  END IF;

  -- Исполнители заявки сменились: юрист документа — первый действующий юрист ОСП из них, пока юрист пуст или он из прежних
  -- исполнителей и снят с заявки. Поставленного в реестре вручную (не из исполнителей заявки) не трогаем.
  IF NEW.assignee_ids IS DISTINCT FROM OLD.assignee_ids
     AND (k.responsible_user_id IS NULL
          OR (k.responsible_user_id = ANY (coalesce(OLD.assignee_ids, '{}'::uuid[]))
              AND NOT k.responsible_user_id = ANY (coalesce(NEW.assignee_ids, '{}'::uuid[])))) THEN
    v_lawyer := public.osp_first_lawyer(NEW.assignee_ids);
    IF v_lawyer IS DISTINCT FROM k.responsible_user_id THEN
      BEGIN
        UPDATE public.contracts SET responsible_user_id = v_lawyer WHERE id = k.id;
        INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'field_updated', 'responsible_user_id',
                to_jsonb(public.osp_user_display_name(k.responsible_user_id)), to_jsonb(public.osp_user_display_name(v_lawyer)),
                'Ответственный юрист: ' || coalesce(public.osp_user_display_name(k.responsible_user_id), '—') || ' → '
                  || coalesce(public.osp_user_display_name(v_lawyer), '—') || ' (исполнители заявки «' || v_title || '» ID ' || v_num || ')',
                v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Юрист документа реестра ID ' || k.display_id || ' не сменился: ' || SQLERRM);
      END;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

-- Условия WHEN больше нет: документ заводят все типы колонки.
DROP TRIGGER IF EXISTS doc_check_dp_conclusion_contract ON public.doc_check_requests;
CREATE TRIGGER doc_check_dp_conclusion_contract
  AFTER INSERT OR UPDATE OF status, doc_type, deleted_at, assignee_ids, object_id, counterparty_id, doc_number ON public.doc_check_requests
  FOR EACH ROW EXECUTE FUNCTION public.doc_check_dp_conclusion_contract();

-- ── 4. Окна ────────────────────────────────────────────────────────────────────────────────────────────
-- Новая заявка на заключение: получателям из списка — по всем трём типам группы (решение владельца 29.12.2026).
DROP TRIGGER IF EXISTS doc_check_dp_conclusion_alert ON public.doc_check_requests;
CREATE TRIGGER doc_check_dp_conclusion_alert
  AFTER INSERT ON public.doc_check_requests
  FOR EACH ROW WHEN (NEW.doc_type IN ('conclude_dp', 'conclude_sale', 'conclude_other') AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public.doc_check_dp_conclusion_alert();

-- Прежние колонки в прежнем порядке (их читают страницы до выкладки), затем вид заявки.
DROP FUNCTION IF EXISTS public.dp_request_my_alerts();
CREATE FUNCTION public.dp_request_my_alerts()
  RETURNS TABLE (request_id uuid, request_number integer, object_name text, contract_title text, amount numeric,
                 responsible_name text, responsible_role text, reason text, created_by_name text, alerted_at timestamptz,
                 doc_type text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT r.id, r.request_number, o.name::text, NULL::text, NULL::numeric, NULL::text, NULL::text, r.notes,
         r.created_by_name, a.created_at, r.doc_type::text
  FROM public.dp_request_alerts a
  JOIN public.doc_check_requests r ON r.id = a.request_id AND r.deleted_at IS NULL
  LEFT JOIN public.objects o ON o.id = r.object_id
  WHERE a.user_id = auth.uid() AND a.read_at IS NULL AND public.osp_is_employee()
  ORDER BY a.created_at, a.id
  LIMIT 200
$$;

-- Инженер тендера: тендер бывает только у «Заключение: договор подряда» и архивного «Заключения ДП». Остальное — как в 20270426.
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
  v_old_tender uuid; -- тендер, по которому инженер уже мог быть оповещён: только у договора подряда на заключении
  v_engineer uuid;
  v_name text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old := coalesce(OLD.assignee_ids, '{}'::uuid[]);
    v_old_psdc := OLD.psdc_responsible_id;
    IF OLD.doc_type IN ('conclude_dp', 'dp_conclusion') THEN v_old_tender := OLD.tender_id; END IF;

    DELETE FROM public.doc_check_assign_alerts a
    WHERE a.request_id = NEW.id AND a.read_at IS NULL
      AND CASE a.reason
            WHEN 'assignee' THEN array_position(v_new, a.user_id) IS NULL
            WHEN 'psdc' THEN a.user_id IS DISTINCT FROM NEW.psdc_responsible_id
            ELSE NEW.doc_type NOT IN ('conclude_dp', 'dp_conclusion') OR a.tender_id IS DISTINCT FROM NEW.tender_id
          END;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  IF NEW.doc_type IN ('conclude_dp', 'dp_conclusion') AND NEW.tender_id IS NOT NULL AND NEW.tender_id IS DISTINCT FROM v_old_tender THEN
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

CREATE OR REPLACE FUNCTION public.doc_check_assign_my_alerts()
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
          WHEN 'tender_engineer' THEN r.doc_type IN ('conclude_dp', 'dp_conclusion') AND r.tender_id = a.tender_id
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

-- ── Права ──────────────────────────────────────────────────────────────────────────────────────────────
-- Служебные — страница и шлюз их не вызывают; окна отдают вошедшему только его уведомления.
REVOKE ALL ON FUNCTION public.doc_check_type_base(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_type_title(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_type_archived() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_registry_doc_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dp_conclusion_contract_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_dp_conclusion_contract() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_assign_alert() FROM PUBLIC;

-- osp:allow rpc dp_request_my_alerts authenticated
-- osp:allow rpc doc_check_assign_my_alerts authenticated
