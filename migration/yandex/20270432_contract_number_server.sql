-- Уникальность номера договора проверяет сервер, а не база; номер по схеме — только у договоров подряда (решение владельца 30.12.2026).
-- Отменяет выдачу номеров из 20270431_contract_number_auto; схема, коды объектов, счётчик и уникальный индекс 20270110 — как были: по ним
-- сервер считает следующий номер (server/osp-api/src/lib/contractNumbers.js), форма его подставляет.
-- Тело (от «DO $$» до «── Права») — то же, что supabase/migrations/20270432_contract_number_server.sql.
--
--  • Удаляются триггеры contracts_number_access и contracts_number_assign, колонки contract_kind, number_source и number_key, счётчики
--    ДР, ДА и ДУ. Номера договоров НЕ меняются, в том числе уже выданные ДР, ДА и ДУ.
--  • «Заключение: договор подряда»: договор в реестре получает номер из заявки. Остальные типы — как в 20270430.
--  • Заявка ушла из «Новых» в «Отмену заявки» или «Нет визы ИВ» — договор или ДС остаётся «Новой заявкой» (из 20270431).
-- ВНИМАНИЕ: вид договора и «откуда номер» теряются. Перед миграцией снять выгрузку:
--   select id, display_id, contract_number, contract_kind, number_source from public.contracts
--   where contract_kind is not null or number_source is not null;
-- Нужны 20270110, 20270226, 20270228 и 20270430; 20270431 — если применялась. Повтор безопасен. Проверка — 20270432_contract_number_server.check.sql,
-- для прода — migration/backup/checks/20270432.sql; откат — migration/rollback/20270432_contract_number_server_rollback.sql. В нерабочее
-- время: удаление колонок ненадолго блокирует договоры. Проверка прода 20270431.sql после неё отвечает FAIL — так и должно быть. Сайт — сразу следом: прежняя страница шлёт удалённые колонки и договор не
-- сохранит, из Excel до обновления ничего не загружать.
DO $$
BEGIN
  IF to_regclass('public.contract_number_counters') IS NULL
     OR to_regclass('public.contracts_scheme_number_uniq') IS NULL
     OR to_regprocedure('public.contract_number_key(text)') IS NULL
     OR to_regprocedure('public.dp_conclusion_contract_create(uuid, text)') IS NULL
     OR to_regprocedure('public.doc_check_registry_doc_create(uuid, text)') IS NULL
     OR to_regprocedure('public.doc_check_number_clean(text)') IS NULL THEN
    RAISE EXCEPTION 'Нет нумерации договоров или договоров из заявок: сначала 20270110_contract_number_scheme, 20270226_registry_osp_lawyers и 20270228_doc_check_registry_docs';
  END IF;
  -- Функции заявок ниже собраны поверх 20270430: шесть типов документа и архивные прежние.
  IF to_regprocedure('public.doc_check_type_base(text)') IS NULL
     OR to_regprocedure('public.doc_check_type_title(text)') IS NULL THEN
    RAISE EXCEPTION 'Нет шести типов документа: сначала 20270430_doc_check_doc_types';
  END IF;
END
$$;

-- ── Договоры из заявок ────────────────────────────────────────────────────────────────────────────────
-- «Заключение …» → договор. Как в 20270430, но у «Заключение: договор подряда» договор получает номер из заявки.
CREATE OR REPLACE FUNCTION public.dp_conclusion_contract_create(p_request uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  v_number text;
  v_doc text;      -- номер договора из заявки
  v_taken text;    -- он же, если его уже занял другой договор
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
  v_new := r.status IN ('new', 'cancelled', 'no_iv_visa'); -- отменённую заявку в работу не брали
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);
  -- Номер подставляет форма заявки, занят ли он — проверил сервер. Прочие виды заявок на заключение номера не несут.
  IF r.doc_type = 'conclude_dp' THEN v_doc := left(public.doc_check_number_clean(r.doc_number), 100); END IF;

  LOOP
    BEGIN
      INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, contract_number, accepted_date, notes,
                                    doc_check_request_id, responsible_user_id)
      VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id, v_tender, v_doc,
              CASE WHEN v_new THEN NULL ELSE (now() AT TIME ZONE 'Europe/Moscow')::date END,
              concat_ws(E'\n', 'Из заявки «' || public.doc_check_type_title(r.doc_type) || '» ID ' || v_number, nullif(btrim(r.notes), ''),
                        '№ в заявке: ' || v_taken || ' — такой номер в реестре уже занят'), r.id, v_lawyer)
      ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
      RETURNING id, display_id INTO v_id, v_display;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Номер по схеме уже у другого договора (contracts_scheme_number_uniq, считает и удалённые): договор — без номера.
      IF v_doc IS NULL THEN RAISE; END IF;
      v_taken := v_doc;
      v_doc := NULL;
    END;
  END LOOP;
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
  VALUES (v_id, 'created', jsonb_build_object('doc_check_request_id', r.id, 'request_number', v_number, 'responsible_user_id', v_lawyer,
                                                 'contract_number', v_doc),
          'Создан договор ' || coalesce('№ ' || v_doc, '(без номера)') || ' ' || p_reason
            || coalesce('; № ' || v_taken || ' из заявки уже занят другим договором', '')
            || coalesce('; ответственный юрист — ' || public.osp_user_display_name(v_lawyer) || ' (исполнитель заявки)', ''),
          v_role, v_name);

  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (r.id, 'contract_created', NULL, jsonb_build_object('contract_id', v_id, 'display_id', v_display, 'contract_number', v_doc),
          'Договор создан в «Реестре по договорам»: ID ' || v_display || coalesce(', № ' || v_doc, ', без номера')
            || coalesce(': № ' || v_taken || ' уже занят другим договором', ''), now(), v_role, coalesce(v_name, 'Автоматически'));
  RETURN v_id;
END
$$;

-- «Проверка …» → договор или ДС. Как в 20270430: номер — из документа; занят по схеме — договор без номера, номер в примечании.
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
  v_new := r.status IN ('new', 'cancelled', 'no_iv_visa'); -- отменённую заявку в работу не брали
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);
  v_notes := concat_ws(E'\n', 'Из заявки «' || v_title || '» ID ' || v_num, nullif(btrim(r.notes), ''));

  IF v_base = 'dp' THEN
    v_word := 'Договор';
    IF r.object_id IS NOT NULL THEN
      SELECT c.id, c.display_id INTO v_dup_id, v_dup_display FROM public.contracts c
      WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
        AND (r.counterparty_id IS NULL OR c.counterparty_id = r.counterparty_id
             OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
        -- Тот же номер по схеме с другим числом нулей (…-007 и …-7) — тоже он.
        AND CASE WHEN v_key IS NOT NULL THEN public.doc_check_number_key(c.contract_number) = v_key
                                             OR public.contract_number_key(c.contract_number) = public.contract_number_key(r.doc_number)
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

  -- Заявка ушла из «Новых» в работу: «Новая заявка» → «В работе», «Принят в работу» — сегодня, если не стоит. «Отмена заявки» и
  -- «Нет визы ИВ» — не работа: документ остаётся «Новой заявкой».
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('new', 'cancelled', 'no_iv_visa') AND k.status = 'new_request' THEN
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

-- ── Выдача и проверка номера в базе (20270431) — убрать ───────────────────────────────────────────────
DROP TRIGGER IF EXISTS contracts_number_access ON public.contracts;
DROP FUNCTION IF EXISTS public.contracts_number_access();
DROP TRIGGER IF EXISTS contracts_number_assign ON public.contracts;
DROP FUNCTION IF EXISTS public.contracts_number_assign();

-- Счётчик — как в 20270110: растёт до номера записанного договора подряда.
CREATE OR REPLACE FUNCTION public.contracts_number_counter() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  k text;
BEGIN
  IF NEW.record_type IS DISTINCT FROM 'dp' THEN RETURN NULL; END IF;
  k := public.contract_number_key(NEW.contract_number);
  IF k IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.contract_number_counters AS c (code_key, year, last_number)
  VALUES (split_part(k, '|', 1), split_part(k, '|', 2)::int, split_part(k, '|', 3)::int)
  ON CONFLICT (code_key, year) DO UPDATE
    SET last_number = EXCLUDED.last_number, updated_at = now()
    WHERE c.last_number < EXCLUDED.last_number;
  RETURN NULL;
END
$$;

-- 20270431 счётчик до дальних номеров не поднимала, и занятая полоса может начинаться сразу за ним: поднять его до конца этой полосы.
DO $$
DECLARE
  r record;
BEGIN
  -- Ключа полного номера нет: 20270431 не применяли или эта миграция уже выполнена.
  IF to_regprocedure('public.contract_number_full_key(text)') IS NULL THEN RETURN; END IF;
  CREATE TEMP TABLE number_blocks_20270432 ON COMMIT DROP AS
  SELECT n.code_key, n.year, min(n.number) AS first, max(n.number) AS last
  FROM (SELECT t.code_key, t.year, t.number, t.number - dense_rank() OVER (PARTITION BY t.code_key, t.year ORDER BY t.number) AS island
        FROM (SELECT split_part(k.key, '|', 1) AS code_key, split_part(k.key, '|', 2)::integer AS year,
                     split_part(k.key, '|', 3)::integer AS number
              FROM (SELECT public.contract_number_full_key(c.contract_number) AS key FROM public.contracts c WHERE c.record_type = 'dp') k
              WHERE k.key ~ '^[^|/]+[|]20[0-9]{2}[|][1-9][0-9]{0,5}$'
                AND public.contract_code_key(split_part(k.key, '|', 1)) IS NOT NULL) t) n
  GROUP BY n.code_key, n.year, n.island;

  INSERT INTO public.contract_number_counters AS c (code_key, year, last_number)
  SELECT b.code_key, b.year, b.last
  FROM number_blocks_20270432 b
  LEFT JOIN public.contract_number_counters o ON o.code_key = b.code_key AND o.year = b.year
  WHERE b.first <= coalesce(o.last_number, 0) + 1 AND b.last > coalesce(o.last_number, 0)
  ON CONFLICT (code_key, year) DO UPDATE SET last_number = EXCLUDED.last_number, updated_at = now();

  FOR r IN
    SELECT b.code_key, b.year, coalesce(c.last_number, 0) AS last_number,
           string_agg(CASE WHEN b.first = b.last THEN b.first::text ELSE b.first || '–' || b.last END, ', ' ORDER BY b.first) AS ranges
    FROM number_blocks_20270432 b
    LEFT JOIN public.contract_number_counters c ON c.code_key = b.code_key AND c.year = b.year
    WHERE b.first > coalesce(c.last_number, 0)
    GROUP BY b.code_key, b.year, c.last_number
    ORDER BY b.code_key, b.year
  LOOP
    RAISE NOTICE 'Серия %-ДП за % год: счётчик %, дальше заняты номера % — при подстановке сервер их пропустит',
      r.code_key, r.year, r.last_number, r.ranges;
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS public.contract_number_counter_raise(text, integer, integer, uuid);
DROP FUNCTION IF EXISTS public.contract_number_issue(uuid, text);
DROP FUNCTION IF EXISTS public.contract_number_note(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.contract_number_year(timestamptz);
DROP INDEX IF EXISTS public.contracts_number_key_idx;
ALTER TABLE public.contracts DROP COLUMN IF EXISTS number_key;
ALTER TABLE public.contracts DROP CONSTRAINT IF EXISTS contracts_number_source_check;
ALTER TABLE public.contracts DROP COLUMN IF EXISTS number_source;
ALTER TABLE public.contracts DROP CONSTRAINT IF EXISTS contracts_contract_kind_check;
ALTER TABLE public.contracts DROP COLUMN IF EXISTS contract_kind;
DROP FUNCTION IF EXISTS public.contract_number_full_key(text);
DROP FUNCTION IF EXISTS public.contract_kind_of_request(text);
DROP FUNCTION IF EXISTS public.contract_kind_mark(text);

-- Счётчики — снова только подряда: «КОД/ДР», «КОД/ДА» и «КОД/ДУ» больше не нужны. Номера этих договоров остаются как есть.
DELETE FROM public.contract_number_counters WHERE code_key ~ '/(ДР|ДА|ДУ)$';
ALTER TABLE public.contract_number_counters DROP CONSTRAINT IF EXISTS contract_number_counters_code_key_check;
ALTER TABLE public.contract_number_counters ADD CONSTRAINT contract_number_counters_code_key_check
  CHECK (code_key = public.contract_code_key(code_key));
COMMENT ON COLUMN public.contract_number_counters.code_key IS NULL;

-- ── Права ─────────────────────────────────────────────────────────────────────────────────────────────
-- Служебные — страница и шлюз их не вызывают.
REVOKE ALL ON FUNCTION public.contracts_number_counter() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dp_conclusion_contract_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_registry_doc_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_dp_conclusion_contract() FROM PUBLIC;
