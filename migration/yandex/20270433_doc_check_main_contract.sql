-- Основной договор для «ИИ-анализа» заявки на ДС (решение владельца 30.12.2026): портал находит его сам, при сомнении выбирает юрист.
-- Только база Яндекса: «ИИ-анализа» и API выгрузки на прежнем портале нет.
--
-- Зачем. Файлы договора попадают в анализ только через запись реестра, созданную из заявки (20270228). Если у контрагента на
-- объекте несколько договоров, а номер в заявке не распознан, записи нет, и ИИ договора не видел.
--
--   1. osp_private.doc_check_main_contracts — выбранный договор, строка на заявку. Появляется, когда юрист запрашивает анализ, а не
--      заранее: ключ выгрузки читает файлы только тех договоров, анализ с которыми запросил человек (server/osp-api/src/lib/docReviewData.js).
--      Своя запись реестра у заявки важнее выбора.
--   2. Правило поиска — doc_check_main_contract_rule — то же, что у doc_check_registry_doc_create (20270430, 20270432): договоры подряда
--      контрагента на объекте заявки; чей номер стоит в номере ДС (самый длинный), иначе единственный. Меняется одно — менять и другое.
--   3. Запись — функции osp-api под блокировкой заявки и строки анализа; кто пишет, проверяет doc_check_ai_employee (юрист, администратор).
--      Видимость заявки и договоров сотруднику проверяет osp-api чтением под правилами по строкам. Шлюзу таблица и функции не открыты.
-- В реестр и историю заявки ничего не пишется. Данные не меняются. Повтор безопасен. Проверка — 20270433_doc_check_main_contract.check.sql,
-- откат — migration/rollback.
DO $$
BEGIN
  IF to_regclass('osp_private.doc_check_ai_analyses') IS NULL OR to_regprocedure('osp_private.doc_check_ai_employee()') IS NULL
     OR to_regprocedure('public.doc_check_type_base(text)') IS NULL OR to_regprocedure('public.doc_check_number_contains(text, text)') IS NULL THEN
    RAISE EXCEPTION 'Нет «ИИ-анализа» или видов документа: сначала 20270422_doc_check_ai_analysis и 20270430_doc_check_doc_types';
  END IF;
END
$$;

-- ── 1. Таблица (закрытая схема) ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.doc_check_main_contracts (
  request_id uuid PRIMARY KEY REFERENCES public.doc_check_requests(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  source text NOT NULL,
  chosen_by uuid,
  chosen_by_name text,
  chosen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doc_check_main_contracts_source_check CHECK (source IN ('auto', 'lawyer'))
);
CREATE INDEX IF NOT EXISTS doc_check_main_contracts_contract_idx ON osp_private.doc_check_main_contracts (contract_id);
COMMENT ON TABLE osp_private.doc_check_main_contracts IS
  'Основной договор заявки на ДС для «ИИ-анализа»; ключ выгрузки читает файлы его семьи. Закрытая схема, только функции doc_check_main_contract_*';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.request_id IS 'Заявка на проверку ДС';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.contract_id IS 'Основной договор в «Реестре по договорам»';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.source IS 'auto — нашёл портал, lawyer — выбрал юрист';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.chosen_by IS 'Сотрудник, запросивший анализ с этим договором';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.chosen_by_name IS 'Его ФИО на тот момент';
COMMENT ON COLUMN osp_private.doc_check_main_contracts.chosen_at IS 'Когда договор выбран';

ALTER TABLE osp_private.doc_check_main_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_main_contracts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_main_contracts;
CREATE POLICY osp_internal ON osp_private.doc_check_main_contracts FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.doc_check_main_contracts FROM PUBLIC;

-- ── 2. Правило поиска ────────────────────────────────────────────────────────────────────────────────────
-- o_state: skip — не ДС (договор и есть документ заявки); registry — у заявки есть своя запись реестра, o_auto — её основной договор;
-- no_object — нет объекта или контрагента; none — договоров нет; auto — найден, o_auto; several — подходят несколько. o_ids — подходящие.
CREATE OR REPLACE FUNCTION osp_private.doc_check_main_contract_rule(p_request uuid, OUT o_state text, OUT o_auto uuid, OUT o_ids uuid[])
  RETURNS record
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  v_best uuid[];
BEGIN
  o_ids := '{}';
  SELECT * INTO r FROM public.doc_check_requests x WHERE x.id = p_request;
  IF NOT FOUND OR public.doc_check_type_base(r.doc_type) IS DISTINCT FROM 'ds' THEN
    o_state := 'skip';
    RETURN;
  END IF;
  SELECT coalesce(c.root_contract_id, c.id) INTO o_auto FROM public.contracts c WHERE c.doc_check_request_id = p_request;
  IF FOUND THEN
    o_state := 'registry';
    RETURN;
  END IF;
  IF r.object_id IS NULL OR r.counterparty_id IS NULL THEN
    o_state := 'no_object';
    RETURN;
  END IF;
  WITH cand AS (
    SELECT c.id, c.display_id, public.doc_check_number_key(c.contract_number) AS k,
           public.doc_check_number_spaced(c.contract_number) AS sp FROM public.contracts c
    WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
      AND (c.counterparty_id = r.counterparty_id
           OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
  ), hit AS (
    SELECT cand.id, length(cand.k) AS len FROM cand
    WHERE length(cand.k) >= 3 AND public.doc_check_number_contains(public.doc_check_number_spaced(r.doc_number), cand.sp)
  )
  SELECT coalesce((SELECT array_agg(cand.id ORDER BY cand.display_id, cand.id) FROM cand), '{}'),
         coalesce((SELECT array_agg(hit.id) FROM hit WHERE hit.len = (SELECT max(h.len) FROM hit h)), '{}')
  INTO o_ids, v_best;
  IF cardinality(v_best) = 1 THEN
    o_auto := v_best[1];
  ELSIF cardinality(v_best) = 0 AND cardinality(o_ids) = 1 THEN
    o_auto := o_ids[1];
  END IF;
  o_state := CASE WHEN o_auto IS NOT NULL THEN 'auto' WHEN cardinality(o_ids) = 0 THEN 'none' ELSE 'several' END;
END
$$;

-- ── 3. Функции osp-api ───────────────────────────────────────────────────────────────────────────────────
-- Договор для окна: правило и сохранённый выбор, пока он среди подходящих (сменили объект или договор удалён — выбор не показывается).
CREATE OR REPLACE FUNCTION osp_private.doc_check_main_contract_state(p_request uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v record;
  m osp_private.doc_check_main_contracts%ROWTYPE;
BEGIN
  PERFORM osp_private.doc_check_ai_employee();
  SELECT * INTO v FROM osp_private.doc_check_main_contract_rule(p_request);
  SELECT * INTO m FROM osp_private.doc_check_main_contracts x WHERE x.request_id = p_request AND x.contract_id = ANY (v.o_ids);
  RETURN jsonb_build_object('state', v.o_state, 'autoId', v.o_auto, 'ids', to_jsonb(v.o_ids), 'chosenId', m.contract_id, 'source', m.source);
END
$$;

-- Договор запрошенного анализа. p_mode: auto — как решит правило, но прежний выбор юриста, пока он среди подходящих, остаётся;
-- pick — p_contract; none — без договора. Выбирать не из чего (skip, registry, no_object, none) — строки нет.
CREATE OR REPLACE FUNCTION osp_private.doc_check_main_contract_set(p_request uuid, p_mode text, p_contract uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  u record;
  v record;
BEGIN
  SELECT * INTO u FROM osp_private.doc_check_ai_employee();
  IF p_mode IS NULL OR p_mode NOT IN ('auto', 'pick', 'none') OR (p_mode = 'pick') <> (p_contract IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  IF osp_private.doc_check_ai_lock(p_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'request_deleted';
  END IF;
  SELECT * INTO v FROM osp_private.doc_check_main_contract_rule(p_request);
  IF p_mode = 'pick' AND NOT p_contract = ANY (v.o_ids) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'contract_changed';
  END IF;
  IF p_mode = 'auto' AND EXISTS (SELECT 1 FROM osp_private.doc_check_main_contracts x
       WHERE x.request_id = p_request AND x.source = 'lawyer' AND x.contract_id = ANY (v.o_ids)) THEN
    RETURN;
  END IF;
  IF p_mode = 'none' OR (p_mode = 'auto' AND v.o_state <> 'auto') THEN
    DELETE FROM osp_private.doc_check_main_contracts x WHERE x.request_id = p_request;
    RETURN;
  END IF;
  INSERT INTO osp_private.doc_check_main_contracts AS x (request_id, contract_id, source, chosen_by, chosen_by_name, chosen_at)
  VALUES (p_request, coalesce(p_contract, v.o_auto), CASE WHEN p_mode = 'pick' THEN 'lawyer' ELSE 'auto' END, u.o_user, u.o_name, clock_timestamp())
  ON CONFLICT (request_id) DO UPDATE SET contract_id = excluded.contract_id, source = excluded.source, chosen_by = excluded.chosen_by,
    chosen_by_name = excluded.chosen_by_name, chosen_at = excluded.chosen_at
   WHERE (x.contract_id, x.source) IS DISTINCT FROM (excluded.contract_id, excluded.source);
END
$$;

-- Заявку на анализ отозвали, вердикта нет: договор ключу больше не нужен.
CREATE OR REPLACE FUNCTION osp_private.doc_check_main_contract_release(p_request uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM osp_private.doc_check_ai_employee();
  PERFORM osp_private.doc_check_ai_lock(p_request);
  DELETE FROM osp_private.doc_check_main_contracts m WHERE m.request_id = p_request
    AND NOT EXISTS (SELECT 1 FROM osp_private.doc_check_ai_analyses a
                     WHERE a.request_id = p_request AND (a.job_id IS NOT NULL OR a.verdict IS NOT NULL));
END
$$;

REVOKE ALL ON FUNCTION osp_private.doc_check_main_contract_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_main_contract_state(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_main_contract_set(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_main_contract_release(uuid) FROM PUBLIC;
