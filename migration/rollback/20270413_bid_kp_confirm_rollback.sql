-- АВАРИЙНЫЙ ОТКАТ 20270413_bid_kp_confirm (только база Яндекса): отметок подтверждения КП, функций bid_kp_state,
-- bid_kp_confirm, bid_admin_kp_confirmations и триггеров сброса нет; bid_rates_save и bid_supply_take — прежние тела
-- (20270301 и 20270303, без замка пары). Расценки и анкеты не меняются.
-- ОТМЕТКИ ПОДТВЕРЖДЕНИЯ ТЕРЯЮТСЯ: таблица tender_bid_confirmations удаляется вместе с записями. Нужны — сначала выгрузить.
-- Кабинет без этих функций работает как до волны: значки ✓ видны всегда, кнопки «Подтвердить» нет.
-- Запись миграции удаляется, чтобы её можно было применить повторно. Одной транзакцией, повтор безопасен.
-- ПОРЯДОК: если применена 20270420_bid_parser_v5, сначала её откат, потом этот (с 20270409 так же). Иначе откат 20270420
-- после этого заново создаст bid_kp_grown без остальных функций подтверждения. Повторное применение 20270413 (или
-- 20270409) возвращает их функциям список версий из их файлов ('bid:3', 'bid:4') — после него 20270420 применить снова;
-- если её запись осталась в osp_meta.schema_migrations, сначала удалить запись: иначе migrate.sh её пропустит.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_insert ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_delete ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_update ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_insert ON public.tender_bid_forms;
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_update ON public.tender_bid_forms;

DROP FUNCTION IF EXISTS public.bid_admin_kp_confirmations();
DROP FUNCTION IF EXISTS public.bid_kp_confirm(uuid, uuid[], uuid[], uuid[], text[]);
DROP FUNCTION IF EXISTS public.bid_kp_state(uuid, uuid);
DROP FUNCTION IF EXISTS osp_private.bid_kp_reset();
DROP FUNCTION IF EXISTS osp_private.bid_kp_stale(uuid, uuid, uuid[], uuid[], uuid[]);
DROP FUNCTION IF EXISTS osp_private.bid_kp_grown(uuid, uuid[], uuid[], uuid[], timestamptz);
DROP FUNCTION IF EXISTS osp_private.bid_kp_blank(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS osp_private.bid_kp_vor_docs(uuid);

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

DROP TABLE IF EXISTS public.tender_bid_confirmations;
DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public' AND table_name = 'tender_bid_confirmations';
DELETE FROM osp_meta.schema_migrations WHERE name = '20270413_bid_kp_confirm';

COMMIT;
