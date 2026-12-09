-- Смета КП / ПЗ объекта: распределение суммой без объёма (09.12.2026, владелец про файл «Событие_6_2_КП_ДГП_ДС 02.12»:
-- «добавь возможность забирать деньги без указания объёма»). Тело supabase/migrations/20270314_kp_estimate_alloc_amount.sql —
-- то же самое.
--
-- kp_estimate_allocations.amount — сколько рублей позиции забрал тендер / подрядчик, когда объём не указан (частично
-- забранные позиции файла, позиции без «Кол-ва (ГП)»). Пусто — распределение объёмом, как раньше (pz_qty). Портал считает
-- деньги долей объёма по действующей цене за единицу (utils/kpEstimate.js positionState). Права и охват — правила строк
-- таблицы, отдельных не нужно; шлюз ограничивает таблицу, а не столбцы. Перенос на новую версию (kp_estimate_activate)
-- двигает запись целиком — поле переходит само. История (kp_estimate_log_write) — та же функция 20270215, в список
-- полей распределения добавлено amount (было / стало суммы видно в истории строки).
-- Без миграции портал работает как раньше: поле не читается, суммой не пишется (окно строки — только объём).
-- Только добавление, повтор безопасен. Требует 20270215_kp_estimate.

ALTER TABLE public.kp_estimate_allocations ADD COLUMN IF NOT EXISTS amount numeric;
ALTER TABLE public.kp_estimate_allocations DROP CONSTRAINT IF EXISTS kp_estimate_allocations_amount_check;
ALTER TABLE public.kp_estimate_allocations ADD CONSTRAINT kp_estimate_allocations_amount_check
  CHECK (amount IS NULL OR amount >= 0);
COMMENT ON COLUMN public.kp_estimate_allocations.amount IS
  'Распределение суммой без объёма, ₽ (пусто — объёмом, pz_qty). Портал считает долю объёма по цене за единицу позиции';

CREATE OR REPLACE FUNCTION public.kp_estimate_log_write() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_any jsonb := coalesce(v_new, v_old);
  v_fields text[];
  v_changes jsonb := '{}'::jsonb;
  v_key text;
  v_label text;
BEGIN
  IF public.kp_estimate_transfer_on() THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.kp_estimates e WHERE e.id = (v_old ->> 'estimate_id')::uuid) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'kp_estimate_marks' THEN
    v_fields := ARRAY['note', 'fill', 'cell_fills', 'actual_qty', 'actual_reason', 'responsible_id', 'responsible_name'];
  ELSE
    v_fields := ARRAY['tender_id', 'tender_label', 'pz_qty', 'counterparty_id', 'counterparty_name', 'contract_id', 'contract_label', 'contract_qty', 'note', 'amount'];
  END IF;
  FOREACH v_key IN ARRAY v_fields LOOP
    IF coalesce(v_old -> v_key, 'null'::jsonb) IS DISTINCT FROM coalesce(v_new -> v_key, 'null'::jsonb)
       AND NOT (v_key = 'cell_fills' AND coalesce(v_old -> v_key, '{}'::jsonb) = coalesce(v_new -> v_key, '{}'::jsonb)) THEN
      v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('old', v_old -> v_key, 'new', v_new -> v_key));
    END IF;
  END LOOP;
  IF v_changes = '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'kp_estimate_allocations' THEN
    -- Какое распределение: тендер и подрядчик строкой, даже если менялся только объём.
    v_changes := v_changes || jsonb_build_object('_allocation', jsonb_build_object('id', v_any ->> 'id',
      'tender', v_any ->> 'tender_label', 'counterparty', v_any ->> 'counterparty_name', 'contract', v_any ->> 'contract_label'));
  END IF;
  SELECT left(concat_ws(' ', coalesce(r.code, CASE WHEN r.pos_no IS NOT NULL THEN '№ ' || r.pos_no END), r.name), 300) INTO v_label
  FROM public.kp_estimate_rows r WHERE r.id = (v_any ->> 'row_id')::uuid;
  INSERT INTO public.kp_estimate_log (estimate_id, object_id, row_id, row_label, entity, action, changes, changed_by, changed_by_name)
  VALUES ((v_any ->> 'estimate_id')::uuid, (v_any ->> 'object_id')::uuid, (v_any ->> 'row_id')::uuid, v_label,
          CASE WHEN TG_TABLE_NAME = 'kp_estimate_marks' THEN 'mark' ELSE 'allocation' END,
          lower(TG_OP), v_changes, auth.uid(), public.kp_estimate_actor_name());
  RETURN NULL;
END
$$;
