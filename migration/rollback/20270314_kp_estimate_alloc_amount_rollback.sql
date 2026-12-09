-- ОТКАТ supabase/migrations/20270314_kp_estimate_alloc_amount.sql и migration/yandex/20270314_kp_estimate_alloc_amount.sql
-- (обе базы — один и тот же SQL): поле суммы распределения убирается, история — как в 20270215.
-- Откат обычно НЕ нужен: прежний код поле не читает и не пишет (необязательное поле).
-- ВНИМАНИЕ: распределения, записанные суммой (amount, pz_qty = 0), после отката останутся строками с нулевым объёмом —
-- тендер и подрядчик видны, сумма теряется. Перед откатом их можно выгрузить: SELECT * FROM kp_estimate_allocations WHERE
-- amount IS NOT NULL. Восстанавливаются повторной загрузкой файла КП с «забрано» (новой версией) или вручную.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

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
    v_fields := ARRAY['tender_id', 'tender_label', 'pz_qty', 'counterparty_id', 'counterparty_name', 'contract_id', 'contract_label', 'contract_qty', 'note'];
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

ALTER TABLE public.kp_estimate_allocations DROP CONSTRAINT IF EXISTS kp_estimate_allocations_amount_check;
ALTER TABLE public.kp_estimate_allocations DROP COLUMN IF EXISTS amount;

COMMIT;
