-- Подтверждение КП подрядчиком (долгая волна кабинета, поток А, план п. 2.1; решения владельца 24.12.2026). Только база
-- Яндекса (В10): прежний портал на Supabase без этих функций ведёт себя как раньше. Данные портала не меняются. Повтор
-- безопасен. Нужны 20261102 (расценка и анкета на сайте), 20270115 (вид поля анкеты), 20270301 (архив удалённых ВОР),
-- 20270307 (версии файлов, bid_vor_superseded), 20270404 (bid_can_edit) и 20270409 (bid_known_positions).
--
-- Модель:
--  • tender_bid_confirmations — одна отметка на пару «тендер × организация». Пишет только bid_kp_confirm, через шлюз
--    таблица не отдаётся: состояние читают bid_kp_state и bid_admin_kp_confirmations.
--  • Правка расценки (цена, примечание) или ответа анкеты снимает отметку триггером: reset_at = now(), строка остаётся —
--    отдел видит «снято правкой …». Новое подтверждение обнуляет reset_at.
--  • «Устарело» (новая версия ВОР, новое поле анкеты) не пишется, а считается при чтении по границе v_cut: у идущего
--    тендера — сейчас, у закрытого — конец дня окончания тендерной процедуры по Москве. Что появилось после закрытия,
--    пометки не даёт: переподтвердить там нельзя.
--  • Подтверждение и триггеры берут один advisory-замок на пару тендер × организация: правка, идущая одновременно с
--    подтверждением, либо видна проверке, либо снимает отметку.

-- ── 1. Отметка подтверждения ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tender_bid_confirmations (
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  counterparty_id uuid NOT NULL REFERENCES public.counterparties(id) ON DELETE CASCADE,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid,
  items integer NOT NULL CHECK (items >= 0),
  vor_docs uuid[] NOT NULL DEFAULT '{}',
  reset_at timestamptz,
  PRIMARY KEY (tender_id, counterparty_id)
);
COMMENT ON TABLE public.tender_bid_confirmations IS
  'Подтверждение КП подрядчиком на сайте: тендер × организация. Пишет только bid_kp_confirm, снимает правка расценки или анкеты';
COMMENT ON COLUMN public.tender_bid_confirmations.items IS 'Сколько позиций ВОР было расценено при подтверждении';
COMMENT ON COLUMN public.tender_bid_confirmations.vor_docs IS 'Действовавшие файлы ВОР тендера на момент подтверждения';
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

-- «Устарело» для отметки: p_docs — файлы ВОР, записанные при подтверждении.
CREATE OR REPLACE FUNCTION osp_private.bid_kp_stale(p_tender uuid, p_cp uuid, p_docs uuid[],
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
    -- Идущий тендер: набор действующих файлов отличается от подтверждённого.
    stale_vor := v_docs IS DISTINCT FROM p_docs;
    RETURN;
  END IF;
  stale_vor :=
    -- действовавший на v_cut файл, которого при подтверждении не было;
    EXISTS (SELECT 1 FROM public.s3_documents d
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
RETURNS TABLE (confirmed_at timestamptz, items integer, reset_at timestamptz, stale_vor boolean, stale_form boolean)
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
  SELECT c.confirmed_at, c.items, c.reset_at, s.stale_vor, s.stale_form
  FROM public.tender_bid_confirmations c
  CROSS JOIN LATERAL osp_private.bid_kp_stale(c.tender_id, c.counterparty_id, c.vor_docs) s
  WHERE c.tender_id = p_tender AND c.counterparty_id = v_cp;
END
$$;

-- Подтвердить КП. p_keys — ключи «вид|ключ|единица» всех позиций, входящих в расценку на экране. База проверяет: тендер
-- открыт для правки, анкета заполнена, у каждого ключа есть цена, ключи есть в ВОР (если все ведомости разобраны).
CREATE OR REPLACE FUNCTION public.bid_kp_confirm(p_tender uuid, p_keys text[])
RETURNS TABLE (confirmed_at timestamptz, items integer, reset_at timestamptz, stale_vor boolean, stale_form boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid := public.osp_counterparty_id();
  v_blank integer;
  v_items integer;
  v_unpriced integer;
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
  IF coalesce(cardinality(p_keys), 0) NOT BETWEEN 1 AND 20000 OR array_position(p_keys, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Неверный список позиций' USING ERRCODE = '22023';
  END IF;

  v_blank := osp_private.bid_kp_blank(p_tender, v_cp, 'infinity');
  IF v_blank > 0 THEN
    RAISE EXCEPTION 'Анкета: не заполнено % %', v_blank,
      CASE WHEN v_blank % 10 = 1 AND v_blank % 100 <> 11 THEN 'поле'
           WHEN v_blank % 10 IN (2, 3, 4) AND v_blank % 100 NOT IN (12, 13, 14) THEN 'поля'
           ELSE 'полей' END
      USING ERRCODE = '22023';
  END IF;

  SELECT count(DISTINCT q.k), count(DISTINCT q.k) FILTER (WHERE p.key IS NULL) INTO v_items, v_unpriced
  FROM unnest(p_keys) AS q(k)
  LEFT JOIN (SELECT b.kind || '|' || b.item_key || '|' || b.unit_key AS key FROM public.tender_bid_rates b
             WHERE b.tender_id = p_tender AND b.counterparty_id = v_cp AND b.price IS NOT NULL) p ON p.key = q.k;
  IF v_unpriced > 0 THEN
    RAISE EXCEPTION 'Без цены % поз.', v_unpriced USING ERRCODE = '22023';
  END IF;

  -- Разобраны не все ведомости — состав сверить не с чем (как в bid_rates_save).
  SELECT k.known, k.complete INTO v_known, v_complete FROM osp_private.bid_known_positions(p_tender, p_keys) k;
  IF v_complete AND EXISTS (SELECT 1 FROM unnest(p_keys) AS u(k) WHERE NOT v_known ? u.k) THEN
    RAISE EXCEPTION 'ВОР обновились — обновите страницу' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tender_bid_confirmations AS c (tender_id, counterparty_id, confirmed_at, confirmed_by, items, vor_docs, reset_at)
  VALUES (p_tender, v_cp, now(), auth.uid(), v_items, osp_private.bid_kp_vor_docs(p_tender), NULL)
  ON CONFLICT ON CONSTRAINT tender_bid_confirmations_pkey DO UPDATE
    SET confirmed_at = excluded.confirmed_at, confirmed_by = excluded.confirmed_by, items = excluded.items,
        vor_docs = excluded.vor_docs, reset_at = NULL;

  RETURN QUERY SELECT * FROM public.bid_kp_state(p_tender);
END
$$;

-- Отметки всех организаций — для «Расценок подрядчиков».
CREATE OR REPLACE FUNCTION public.bid_admin_kp_confirmations()
RETURNS TABLE (tender_id uuid, counterparty_id uuid, confirmed_at timestamptz, items integer, reset_at timestamptz,
               stale_vor boolean, stale_form boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Подтверждения КП — только для администратора' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.tender_id, c.counterparty_id, c.confirmed_at, c.items, c.reset_at, s.stale_vor, s.stale_form
  FROM public.tender_bid_confirmations c
  CROSS JOIN LATERAL osp_private.bid_kp_stale(c.tender_id, c.counterparty_id, c.vor_docs) s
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

-- ── 5. Шлюз ──────────────────────────────────────────────────────────────────────────────────────────
-- osp:allow rpc bid_kp_state authenticated
-- osp:allow rpc bid_kp_confirm authenticated
-- osp:allow rpc bid_admin_kp_confirmations authenticated
