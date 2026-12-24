-- Подтверждение КП подрядчиком (долгая волна кабинета, поток А, план п. 2.1; решения владельца 24.12.2026). Только база
-- Яндекса (В10): прежний портал на Supabase без этих функций ведёт себя как раньше. Данные портала не меняются. Повтор
-- безопасен. Нужны 20261102 (расценка и анкета на сайте), 20270115 (вид поля анкеты), 20270301 (архив удалённых ВОР),
-- 20270303 (из неё пересоздан bid_supply_take), 20270307 (версии файлов, bid_vor_superseded), 20270404 (bid_can_edit) и
-- 20270409 (bid_known_positions).
--
-- Модель:
--  • tender_bid_confirmations — одна отметка на пару «тендер × организация». Пишет только bid_kp_confirm, через шлюз
--    таблица не отдаётся: состояние читают bid_kp_state и bid_admin_kp_confirmations.
--  • Подтверждается то, что видел подрядчик: страница присылает файлы ВОР (все, вошедшие в расценку, неразобранные) и
--    отпечатки ключей позиций; набор файлов сверяется с базой под замком.
--  • Правка расценки (цена, примечание) или ответа анкеты снимает отметку триггером: reset_at = now(), строка остаётся —
--    отдел видит «снято правкой …». Новое подтверждение обнуляет reset_at.
--  • «Устарело» (новая версия ВОР, новое поле анкеты) не пишется, а считается при чтении по границе v_cut: у идущего
--    тендера — сейчас, у закрытого — конец дня окончания тендерной процедуры по Москве. Что появилось после закрытия,
--    пометки не даёт: переподтвердить там нельзя.
--  • Подтверждение, триггеры и запись цен (bid_rates_save, bid_supply_take — пересозданы здесь) берут один advisory-замок на
--    пару тендер × организация: правка, идущая одновременно с подтверждением, либо видна проверке, либо снимает отметку.
--    Запись цен берёт его до первой строки: иначе два сохранения одной организации блокируют друг друга (строка → замок).

-- ── 1. Отметка подтверждения ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tender_bid_confirmations (
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  counterparty_id uuid NOT NULL REFERENCES public.counterparties(id) ON DELETE CASCADE,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid,
  items integer NOT NULL CHECK (items >= 0),
  vor_docs uuid[] NOT NULL DEFAULT '{}',
  priced_docs uuid[] NOT NULL DEFAULT '{}',
  skipped_docs uuid[] NOT NULL DEFAULT '{}',
  skipped_titles text[] NOT NULL DEFAULT '{}',
  reset_at timestamptz,
  PRIMARY KEY (tender_id, counterparty_id)
);
COMMENT ON TABLE public.tender_bid_confirmations IS
  'Подтверждение КП подрядчиком на сайте: тендер × организация. Пишет только bid_kp_confirm, снимает правка расценки или анкеты';
COMMENT ON COLUMN public.tender_bid_confirmations.items IS 'Сколько позиций ВОР было расценено при подтверждении';
COMMENT ON COLUMN public.tender_bid_confirmations.vor_docs IS 'Действовавшие файлы ВОР тендера на момент подтверждения';
COMMENT ON COLUMN public.tender_bid_confirmations.priced_docs IS 'Ведомости, вошедшие в расценку';
COMMENT ON COLUMN public.tender_bid_confirmations.skipped_docs IS
  'Неразобранные ведомости: в КП не вошли. Не названные ни здесь, ни в priced_docs ждали решения отдела';
COMMENT ON COLUMN public.tender_bid_confirmations.skipped_titles IS 'Названия неразобранных ведомостей на момент подтверждения';
COMMENT ON COLUMN public.tender_bid_confirmations.reset_at IS 'Когда отметку сняла правка расценки или анкеты; NULL — действует';

ALTER TABLE public.tender_bid_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_bid_confirmations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS osp_internal ON public.tender_bid_confirmations;
CREATE POLICY osp_internal ON public.tender_bid_confirmations FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

-- Пропуск → да; иначе роль из токена и условие: своя организация или администратор. Политик записи нет.
DROP POLICY IF EXISTS tender_bid_confirmations_read ON public.tender_bid_confirmations;
CREATE POLICY tender_bid_confirmations_read ON public.tender_bid_confirmations FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated'))
                    AND ((SELECT public.is_admin()) OR counterparty_id = (SELECT public.osp_counterparty_id()))) END);

INSERT INTO osp_meta.policy_roles VALUES
  ('public', 'tender_bid_confirmations', 'tender_bid_confirmations_read', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;

-- ── 2. Что сверяется ─────────────────────────────────────────────────────────────────────────────────
-- Действующие файлы ВОР тендера — тот же отбор, что у CTE docs в osp_private.bid_known_positions (20270409).
CREATE OR REPLACE FUNCTION osp_private.bid_kp_vor_docs(p_tender uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce(array_agg(d.id ORDER BY d.id), '{}'::uuid[]) FROM public.s3_documents d
  WHERE d.owner_type = 'tender' AND d.owner_id = p_tender AND d.doc_category IN ('vor_statement', 'vor')
    AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
    AND NOT EXISTS (SELECT 1 FROM public.bid_vor_superseded(p_tender) s WHERE s.file_id = d.id)
$$;

-- Сколько действующих полей анкеты без годного ответа. Поля, заведённые позже p_cut, не считаются. У поля «выбор из
-- списка» годен только нынешний вариант.
CREATE OR REPLACE FUNCTION osp_private.bid_kp_blank(p_tender uuid, p_cp uuid, p_cut timestamptz) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT count(*)::integer
  FROM public.bid_form_fields f
  LEFT JOIN public.tender_bid_forms a ON a.tender_id = p_tender AND a.counterparty_id = p_cp
  CROSS JOIN LATERAL (SELECT btrim(coalesce(a.answers -> f.id::text ->> 'value', ''), E' \t\r\n') AS value) v
  WHERE f.is_active AND f.created_at <= p_cut
    AND (v.value = '' OR (f.kind = 'select' AND NOT coalesce(f.options ? v.value, false)))
$$;

-- Не вошедшая в расценку ведомость с тех пор (не позже p_cut) стала расцениваться: неразобранную разобрала служба, а
-- ждавшую отдел он счёл отдельным ВОР (как bid_vor_changes: по последней отметке снабжения). Набор файлов при этом прежний.
CREATE OR REPLACE FUNCTION osp_private.bid_kp_grown(p_tender uuid, p_docs uuid[], p_priced uuid[], p_skipped uuid[], p_cut timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT EXISTS (SELECT 1 FROM osp_private.bid_vor_files f
                 WHERE f.s3_document_id = ANY (p_skipped) AND f.status = 'ok' AND f.source_version IN ('bid:3', 'bid:4')
                   AND f.parsed_at <= p_cut)
      OR EXISTS (
        SELECT 1 FROM unnest(p_docs) AS d(id)
        WHERE d.id <> ALL (p_priced) AND d.id <> ALL (p_skipped)
          AND EXISTS (SELECT 1 FROM public.s3_documents x WHERE x.id = d.id)
          AND NOT coalesce((SELECT s.separate_at IS NULL OR s.separate_at > p_cut FROM public.tender_supply_sources s
                            WHERE s.tender_id = p_tender AND s.s3_document_id = d.id
                            ORDER BY s.updated_at DESC LIMIT 1), false))
$$;

-- «Устарело» для отметки: p_docs, p_priced, p_skipped — записанное при подтверждении.
CREATE OR REPLACE FUNCTION osp_private.bid_kp_stale(p_tender uuid, p_cp uuid, p_docs uuid[], p_priced uuid[], p_skipped uuid[],
                                                    OUT stale_vor boolean, OUT stale_form boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_open boolean := public.bid_tender_open(p_tender);
  v_cut timestamptz := now();
  v_docs uuid[] := osp_private.bid_kp_vor_docs(p_tender);
BEGIN
  IF NOT v_open THEN
    v_cut := coalesce((SELECT ((t.tender_end_date + 1)::timestamp AT TIME ZONE 'Europe/Moscow') - interval '1 microsecond'
                       FROM public.tenders t WHERE t.id = p_tender), v_cut);
  END IF;
  stale_form := osp_private.bid_kp_blank(p_tender, p_cp, v_cut) > 0;
  IF v_open THEN
    -- Идущий тендер: набор действующих файлов отличается от подтверждённого или в расценку вошло больше ведомостей.
    stale_vor := v_docs IS DISTINCT FROM p_docs OR osp_private.bid_kp_grown(p_tender, p_docs, p_priced, p_skipped, v_cut);
    RETURN;
  END IF;
  stale_vor := osp_private.bid_kp_grown(p_tender, p_docs, p_priced, p_skipped, v_cut)
    -- действовавший на v_cut файл, которого при подтверждении не было;
    OR EXISTS (SELECT 1 FROM public.s3_documents d
            WHERE d.id = ANY (v_docs) AND d.created_at <= v_cut AND d.id <> ALL (p_docs))
    -- подтверждённый файл заменён преемником, загруженным не позже v_cut;
    OR EXISTS (
      SELECT 1 FROM public.bid_vor_superseded(p_tender) s
      JOIN public.s3_documents f ON f.id = s.file_id
      WHERE s.file_id = ANY (p_docs) AND EXISTS (
        SELECT 1 FROM public.s3_documents y
        WHERE y.owner_type = 'tender' AND y.owner_id = p_tender AND y.doc_category IN ('vor_statement', 'vor')
          AND y.created_at <= v_cut
          AND (y.id = s.current_file_id
               OR ((y.created_at, y.id) > (f.created_at, f.id)
                   AND ((y.version_group_id = f.version_group_id AND y.file_name ~* '\.(xlsx|xlsm|xls)$')
                        OR EXISTS (SELECT 1 FROM public.tender_supply_sources c
                                   WHERE c.tender_id = p_tender AND f.id = ANY (c.prior_document_ids)
                                     AND (y.id = c.s3_document_id OR y.id = ANY (c.prior_document_ids))))))))
    -- подтверждённый файл удалён не позже v_cut (след удаления — архив разбора, 20270301).
    OR EXISTS (SELECT 1 FROM osp_private.bid_vor_archive r
               WHERE r.s3_document_id = ANY (p_docs) AND r.archived_at <= v_cut);
END
$$;

-- ── 3. Состояние и подтверждение ─────────────────────────────────────────────────────────────────────
-- Отметка своей организации (пусто — не подтверждала). p_counterparty — только администратору: просмотр «как подрядчик»
-- показывает настоящую отметку выбранной организации (своей у администратора нет, bid_access проверять нечем).
CREATE OR REPLACE FUNCTION public.bid_kp_state(p_tender uuid, p_counterparty uuid DEFAULT NULL)
RETURNS TABLE (confirmed_at timestamptz, items integer, reset_at timestamptz, stale_vor boolean, stale_form boolean, skipped text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid;
  v_access text;
BEGIN
  IF p_counterparty IS NOT NULL THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'Подтверждение КП чужой организации — только для администратора' USING ERRCODE = '42501';
    END IF;
    v_cp := p_counterparty;
  ELSE
    v_cp := public.osp_counterparty_id();
    IF v_cp IS NULL THEN
      RETURN;
    END IF;
    v_access := public.bid_access(p_tender);
    IF v_access IS NULL OR v_access = 'rejected' THEN
      RETURN;
    END IF;
  END IF;
  RETURN QUERY
  SELECT c.confirmed_at, c.items, c.reset_at, s.stale_vor, s.stale_form, c.skipped_titles
  FROM public.tender_bid_confirmations c
  CROSS JOIN LATERAL osp_private.bid_kp_stale(c.tender_id, c.counterparty_id, c.vor_docs, c.priced_docs, c.skipped_docs) s
  WHERE c.tender_id = p_tender AND c.counterparty_id = v_cp;
END
$$;

-- Подтвердить КП — то, что на странице: p_docs — все действующие ведомости, p_priced — вошедшие в расценку, p_skipped —
-- неразобранные (остальные из p_docs ждут решения отдела), p_hashes — отпечатки ключей «вид|ключ|единица» всех позиций
-- расценки: первые 16 знаков sha256 (тело запроса ограничено 2 МБ, сами ключи большой расценки в него не помещаются).
-- База проверяет: тендер открыт для правки, набор ведомостей не изменился, анкета заполнена, у каждой позиции есть цена,
-- позиции есть в ВОР (если все ведомости разобраны).
CREATE OR REPLACE FUNCTION public.bid_kp_confirm(p_tender uuid, p_docs uuid[], p_priced uuid[], p_skipped uuid[], p_hashes text[])
RETURNS TABLE (confirmed_at timestamptz, items integer, reset_at timestamptz, stale_vor boolean, stale_form boolean, skipped text[])
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid := public.osp_counterparty_id();
  v_docs uuid[];
  v_blank integer;
  v_items integer;
  v_keys text[];
  v_known jsonb;
  v_complete boolean;
BEGIN
  IF v_cp IS NULL THEN
    RAISE EXCEPTION 'КП подтверждает подрядчик' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tender::text || v_cp::text, 0));
  IF NOT public.bid_can_edit(p_tender) THEN
    RAISE EXCEPTION 'Расценка этого тендера закрыта' USING ERRCODE = '42501';
  END IF;
  IF coalesce(cardinality(p_hashes), 0) NOT BETWEEN 1 AND 20000
     OR EXISTS (SELECT 1 FROM unnest(p_hashes) AS h(v) WHERE h.v IS NULL OR h.v !~ '^[0-9a-f]{16}$') THEN
    RAISE EXCEPTION 'Неверный список позиций' USING ERRCODE = '22023';
  END IF;
  IF p_docs IS NULL OR p_priced IS NULL OR p_skipped IS NULL OR cardinality(p_docs) > 1000
     OR array_position(p_docs, NULL) IS NOT NULL OR array_position(p_priced, NULL) IS NOT NULL
     OR array_position(p_skipped, NULL) IS NOT NULL
     OR NOT (p_priced <@ p_docs AND p_skipped <@ p_docs) OR p_priced && p_skipped THEN
    RAISE EXCEPTION 'Неверный список ведомостей' USING ERRCODE = '22023';
  END IF;

  -- Подрядчик подтверждает то, что видел: набор действующих ведомостей и то, что из них расценивается, не изменились.
  v_docs := osp_private.bid_kp_vor_docs(p_tender);
  IF v_docs IS DISTINCT FROM ARRAY(SELECT d.id FROM unnest(p_docs) AS d(id) ORDER BY d.id)
     OR osp_private.bid_kp_grown(p_tender, v_docs, p_priced, p_skipped, 'infinity') THEN
    RAISE EXCEPTION 'ВОР обновились — обновите страницу' USING ERRCODE = '22023';
  END IF;

  v_blank := osp_private.bid_kp_blank(p_tender, v_cp, 'infinity');
  IF v_blank > 0 THEN
    RAISE EXCEPTION 'Анкета: не заполнено % %', v_blank,
      CASE WHEN v_blank % 10 = 1 AND v_blank % 100 <> 11 THEN 'поле'
           WHEN v_blank % 10 IN (2, 3, 4) AND v_blank % 100 NOT IN (12, 13, 14) THEN 'поля'
           ELSE 'полей' END
      USING ERRCODE = '22023';
  END IF;

  -- Отпечаток без расценённой позиции — «без цены»; ключи расценённых нужны для сверки с ВОР.
  v_items := (SELECT count(DISTINCT h.v) FROM unnest(p_hashes) AS h(v));
  SELECT coalesce(array_agg(p.key), '{}'::text[]) INTO v_keys
  FROM (SELECT b.kind || '|' || b.item_key || '|' || b.unit_key AS key FROM public.tender_bid_rates b
        WHERE b.tender_id = p_tender AND b.counterparty_id = v_cp AND b.price IS NOT NULL) p
  WHERE left(encode(sha256(convert_to(p.key, 'UTF8')), 'hex'), 16) IN (SELECT h.v FROM unnest(p_hashes) AS h(v));
  IF v_items > cardinality(v_keys) THEN
    RAISE EXCEPTION 'Без цены % поз.', v_items - cardinality(v_keys) USING ERRCODE = '22023';
  END IF;

  -- Разобраны не все ведомости — состав сверить не с чем (как в bid_rates_save).
  SELECT k.known, k.complete INTO v_known, v_complete FROM osp_private.bid_known_positions(p_tender, v_keys) k;
  IF v_complete AND EXISTS (SELECT 1 FROM unnest(v_keys) AS u(k) WHERE NOT v_known ? u.k) THEN
    RAISE EXCEPTION 'ВОР обновились — обновите страницу' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tender_bid_confirmations AS c
    (tender_id, counterparty_id, confirmed_at, confirmed_by, items, vor_docs, priced_docs, skipped_docs, skipped_titles, reset_at)
  VALUES (p_tender, v_cp, now(), auth.uid(), v_items, v_docs, p_priced, p_skipped,
          ARRAY(SELECT regexp_replace(d.file_name, '\.(xlsx|xlsm|xls)$', '', 'i') FROM public.s3_documents d
                WHERE d.id = ANY (p_skipped) ORDER BY d.file_name, d.id), NULL)
  ON CONFLICT ON CONSTRAINT tender_bid_confirmations_pkey DO UPDATE
    SET confirmed_at = excluded.confirmed_at, confirmed_by = excluded.confirmed_by, items = excluded.items,
        vor_docs = excluded.vor_docs, priced_docs = excluded.priced_docs, skipped_docs = excluded.skipped_docs,
        skipped_titles = excluded.skipped_titles, reset_at = NULL;

  RETURN QUERY SELECT * FROM public.bid_kp_state(p_tender);
END
$$;

-- Отметки всех организаций — для «Расценок подрядчиков».
CREATE OR REPLACE FUNCTION public.bid_admin_kp_confirmations()
RETURNS TABLE (tender_id uuid, counterparty_id uuid, confirmed_at timestamptz, items integer, reset_at timestamptz,
               stale_vor boolean, stale_form boolean, skipped text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Подтверждения КП — только для администратора' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.tender_id, c.counterparty_id, c.confirmed_at, c.items, c.reset_at, s.stale_vor, s.stale_form, c.skipped_titles
  FROM public.tender_bid_confirmations c
  CROSS JOIN LATERAL osp_private.bid_kp_stale(c.tender_id, c.counterparty_id, c.vor_docs, c.priced_docs, c.skipped_docs) s
  ORDER BY c.tender_id, c.counterparty_id;
END
$$;

-- ── 4. Сброс отметки правкой ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION osp_private.bid_kp_reset() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_tender uuid;
  v_cp uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_tender := OLD.tender_id;
    v_cp := OLD.counterparty_id;
  ELSE
    v_tender := NEW.tender_id;
    v_cp := NEW.counterparty_id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_tender::text || v_cp::text, 0));
  UPDATE public.tender_bid_confirmations c SET reset_at = now()
   WHERE c.tender_id = v_tender AND c.counterparty_id = v_cp AND c.reset_at IS NULL;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_insert ON public.tender_bid_rates;
CREATE TRIGGER tender_bid_rates_kp_reset_insert AFTER INSERT ON public.tender_bid_rates
  FOR EACH ROW EXECUTE FUNCTION osp_private.bid_kp_reset();
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_delete ON public.tender_bid_rates;
CREATE TRIGGER tender_bid_rates_kp_reset_delete AFTER DELETE ON public.tender_bid_rates
  FOR EACH ROW EXECUTE FUNCTION osp_private.bid_kp_reset();
-- Пересохранение той же цены (ON CONFLICT в bid_rates_save) отметку не снимает.
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_update ON public.tender_bid_rates;
CREATE TRIGGER tender_bid_rates_kp_reset_update AFTER UPDATE OF price, note ON public.tender_bid_rates
  FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price OR OLD.note IS DISTINCT FROM NEW.note)
  EXECUTE FUNCTION osp_private.bid_kp_reset();
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_insert ON public.tender_bid_forms;
CREATE TRIGGER tender_bid_forms_kp_reset_insert AFTER INSERT ON public.tender_bid_forms
  FOR EACH ROW EXECUTE FUNCTION osp_private.bid_kp_reset();
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_update ON public.tender_bid_forms;
CREATE TRIGGER tender_bid_forms_kp_reset_update AFTER UPDATE OF answers ON public.tender_bid_forms
  FOR EACH ROW WHEN (OLD.answers IS DISTINCT FROM NEW.answers)
  EXECUTE FUNCTION osp_private.bid_kp_reset();

-- ── 5. Запись цен: замок пары — первым ─────────────────────────────────────────────────────────────
-- Тела — последние версии (bid_rates_save — 20270301, bid_supply_take — 20270303), добавлен только замок. Права и роли
-- функций CREATE OR REPLACE не меняет. bid_form_save пишет одну строку, bid_company_save — одним оператором (триггеры берут
-- замки после всех строк), а подтверждение и запись цен строк анкет не блокируют: круга ожидания у них нет.
CREATE OR REPLACE FUNCTION public.bid_rates_save(p_tender uuid, p_rows jsonb) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid := public.osp_counterparty_id();
  v_check boolean;
  v_known jsonb;
  v_complete boolean;
  v_pos jsonb;
  r record;
  v_price numeric;
  v_note text;
  v_name text;
  v_unit text;
  v_volume numeric;
  v_source text;
  v_n integer := 0;
BEGIN
  IF v_cp IS NULL THEN
    RAISE EXCEPTION 'Цены вводит подрядчик' USING ERRCODE = '42501';
  END IF;
  -- Замок пары «тендер × организация» — до первой строки (20270413): строка, потом замок (триггер) — взаимная блокировка.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tender::text || v_cp::text, 0));
  IF NOT public.bid_can_edit(p_tender) THEN
    RAISE EXCEPTION 'Расценка этого тендера закрыта' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 2000 THEN
    RAISE EXCEPTION 'Неверный список цен (не больше 2000 строк за раз)' USING ERRCODE = '22023';
  END IF;
  SELECT k.known, k.complete INTO v_known, v_complete
  FROM osp_private.bid_known_positions(p_tender, ARRAY(
    SELECT (x ->> 'kind') || '|' || (x ->> 'key') || '|' || coalesce(x ->> 'unit_key', '') FROM jsonb_array_elements(p_rows) x)) k;
  v_check := public.osp_self_registered() OR v_complete;
  FOR r IN SELECT * FROM jsonb_to_recordset(p_rows)
             AS x(kind text, key text, unit_key text, name text, unit text, volume numeric, price numeric, note text, source text)
  LOOP
    IF r.kind IS NULL OR r.kind NOT IN ('material', 'work') OR coalesce(btrim(r.key), '') = '' OR coalesce(btrim(r.name), '') = '' THEN
      RAISE EXCEPTION 'Позиция без вида, ключа или наименования' USING ERRCODE = '22023';
    END IF;
    v_price := round(r.price, 2);
    v_note := NULLIF(btrim(r.note), '');
    v_name := btrim(r.name);
    v_unit := NULLIF(btrim(r.unit), '');
    v_volume := r.volume;
    IF v_price IS NULL AND v_note IS NULL THEN
      DELETE FROM public.tender_bid_rates
       WHERE tender_id = p_tender AND counterparty_id = v_cp AND kind = r.kind
         AND item_key = r.key AND unit_key = coalesce(r.unit_key, '');
    ELSE
      IF v_check THEN
        v_pos := v_known -> (r.kind || '|' || r.key || '|' || coalesce(r.unit_key, ''));
        IF v_pos IS NULL THEN
          RAISE EXCEPTION 'Позиции нет в ВОР этого тендера — обновите страницу' USING ERRCODE = '22023';
        END IF;
        v_name := v_pos ->> 'name';
        v_unit := NULLIF(btrim(v_pos ->> 'unit'), '');
        v_volume := (v_pos ->> 'volume')::numeric;
      END IF;
      -- «Цена снабжения» ставит только bid_supply_take; здесь отметка остаётся, если цена та же (правили примечание).
      v_source := CASE
        WHEN r.source IN ('manual', 'import', 'history') THEN r.source
        WHEN r.source = 'supply' AND EXISTS (
          SELECT 1 FROM public.tender_bid_rates b
          WHERE b.tender_id = p_tender AND b.counterparty_id = v_cp AND b.kind = r.kind AND b.item_key = r.key
            AND b.unit_key = coalesce(r.unit_key, '') AND b.source = 'supply' AND b.price = v_price) THEN 'supply'
        ELSE 'manual' END;
      INSERT INTO public.tender_bid_rates AS b
        (tender_id, counterparty_id, kind, item_key, unit_key, name, unit, volume, price, total, note, source, updated_by)
      VALUES (p_tender, v_cp, r.kind, r.key, coalesce(r.unit_key, ''), v_name, v_unit, v_volume,
              v_price, round(v_price * coalesce(v_volume, 0), 2), v_note, v_source, auth.uid())
      ON CONFLICT (tender_id, counterparty_id, kind, item_key, unit_key) DO UPDATE
        SET name = excluded.name, unit = excluded.unit, volume = excluded.volume, price = excluded.price,
            total = excluded.total, note = excluded.note, source = excluded.source,
            updated_at = now(), updated_by = excluded.updated_by;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  IF (SELECT count(*) FROM public.tender_bid_rates WHERE tender_id = p_tender AND counterparty_id = v_cp) > 20000 THEN
    RAISE EXCEPTION 'Слишком много позиций в расценке (больше 20 000)' USING ERRCODE = '22023';
  END IF;
  RETURN v_n;
END
$$;

CREATE OR REPLACE FUNCTION public.bid_supply_take(p_tender uuid, p_rows jsonb, p_replace boolean DEFAULT false) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid := public.osp_counterparty_id();
  v_prices jsonb;
  v_known jsonb;
  v_complete boolean;
  v_check boolean;
  v_pos jsonb;
  r record;
  v_price numeric;
  v_name text;
  v_unit text;
  v_volume numeric;
  v_n integer := 0;
BEGIN
  IF v_cp IS NULL THEN
    RAISE EXCEPTION 'Цены снабжения берёт подрядчик' USING ERRCODE = '42501';
  END IF;
  -- Замок пары «тендер × организация» — до первой строки (20270413): строка, потом замок (триггер) — взаимная блокировка.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tender::text || v_cp::text, 0));
  IF NOT public.bid_can_edit(p_tender) THEN
    RAISE EXCEPTION 'Расценка этого тендера закрыта' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tender_bid_supply_access a
                 WHERE a.tender_id = p_tender AND a.counterparty_id = v_cp AND a.status = 'granted') THEN
    RAISE EXCEPTION 'Отдел не разрешил брать цены снабжения в этом тендере' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 2000 THEN
    RAISE EXCEPTION 'Неверный список позиций (не больше 2000 за раз)' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(jsonb_object_agg(x.item_key || '|' || x.unit_key, x.price), '{}'::jsonb) INTO v_prices
  FROM osp_private.bid_supply_open_rows(p_tender, v_cp) x;
  SELECT k.known, k.complete INTO v_known, v_complete
  FROM osp_private.bid_known_positions(p_tender, ARRAY(
    SELECT 'material|' || (x ->> 'key') || '|' || coalesce(x ->> 'unit_key', '') FROM jsonb_array_elements(p_rows) x)) k;
  v_check := public.osp_self_registered() OR v_complete;
  FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(key text, unit_key text, name text, unit text, volume numeric)
  LOOP
    IF coalesce(btrim(r.key), '') = '' OR coalesce(btrim(r.name), '') = '' THEN
      RAISE EXCEPTION 'Позиция без ключа или наименования' USING ERRCODE = '22023';
    END IF;
    v_price := (v_prices ->> (r.key || '|' || coalesce(r.unit_key, '')))::numeric;
    CONTINUE WHEN v_price IS NULL;
    v_name := btrim(r.name);
    v_unit := NULLIF(btrim(r.unit), '');
    v_volume := r.volume;
    IF v_check THEN
      v_pos := v_known -> ('material|' || r.key || '|' || coalesce(r.unit_key, ''));
      CONTINUE WHEN v_pos IS NULL;
      v_name := v_pos ->> 'name';
      v_unit := NULLIF(btrim(v_pos ->> 'unit'), '');
      v_volume := (v_pos ->> 'volume')::numeric;
    END IF;
    CONTINUE WHEN NOT p_replace AND EXISTS (
      SELECT 1 FROM public.tender_bid_rates b
      WHERE b.tender_id = p_tender AND b.counterparty_id = v_cp AND b.kind = 'material' AND b.item_key = r.key
        AND b.unit_key = coalesce(r.unit_key, '') AND b.price IS NOT NULL AND b.source <> 'supply');
    INSERT INTO public.tender_bid_rates AS b
      (tender_id, counterparty_id, kind, item_key, unit_key, name, unit, volume, price, total, note, source, updated_by)
    VALUES (p_tender, v_cp, 'material', r.key, coalesce(r.unit_key, ''), v_name, v_unit, v_volume,
            v_price, round(v_price * coalesce(v_volume, 0), 2), NULL, 'supply', auth.uid())
    ON CONFLICT (tender_id, counterparty_id, kind, item_key, unit_key) DO UPDATE
      SET name = excluded.name, unit = excluded.unit, volume = excluded.volume, price = excluded.price,
          total = excluded.total, source = 'supply', updated_at = now(), updated_by = excluded.updated_by;
    v_n := v_n + 1;
  END LOOP;
  IF (SELECT count(*) FROM public.tender_bid_rates WHERE tender_id = p_tender AND counterparty_id = v_cp) > 20000 THEN
    RAISE EXCEPTION 'Слишком много позиций в расценке (больше 20 000)' USING ERRCODE = '22023';
  END IF;
  RETURN v_n;
END
$$;

-- ── 6. Шлюз ──────────────────────────────────────────────────────────────────────────────────────────
-- osp:allow rpc bid_kp_state authenticated
-- osp:allow rpc bid_kp_confirm authenticated
-- osp:allow rpc bid_admin_kp_confirmations authenticated
