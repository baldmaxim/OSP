-- Цены работ СУ-10 по позициям ВОР тендера (экран тендера: «План затрат» → «Работы», WorkPricingPanel). Тело
-- supabase/migrations/20270315_tender_work_rates.sql: те же таблицы, триггеры и функции (тексты совпадают — сторожит
-- tests/supply/migrations.test.mjs), иначе — только права под одну учётку:
--  • правила по строкам включены и действуют на владельца, у новых таблиц — пропуск служебных операций (osp_internal);
--  • читает просмотр «Тендеров» (osp_can), пишет только правка «Тендеров» (tender_work_can_edit); правка «Тендеров на
--    материалы» цен работ не открывает и их не читает; подрядчику — ничего; журнал только читается, пишет его триггер;
--  • служебная функция журнала (SECURITY DEFINER) — с отметкой osp:internal;
--  • в шлюз попадают три таблицы (строки osp:allow внизу); функция tender_work_can_edit интерфейсу не нужна и в список не входит.
-- Охвата по объекту у таблиц тендера в базе нет (как у цен материалов), замка по статусу «Завершен» нет (решение владельца
-- 2026-12-08). Требует 20261020_supply_pricing (supply_norm_name) и kp_norm_unit — без них миграция не применяется.
-- Повтор безопасен.

-- ── 0. Что нужно ─────────────────────────────────────────────────────────────────────────────────────
-- Ключи нормализации: supply_norm_name (20261020_supply_pricing) и kp_norm_unit (реестр расценок КП). Их нет — миграция
-- не применяется вовсе, а не ложится частично.
DO $$
BEGIN
  IF to_regprocedure('public.supply_norm_name(text)') IS NULL OR to_regprocedure('public.kp_norm_unit(text)') IS NULL THEN
    RAISE EXCEPTION 'Цены работ требуют ключей нормализации supply_norm_name (миграция 20261020_supply_pricing) и kp_norm_unit — их нет, миграция не применяется'
      USING ERRCODE = '42883';
  END IF;
END
$$;

-- ── 1. Право правки ──────────────────────────────────────────────────────────────────────────────────
-- Пишет цены работ только правка «Тендеров». Правка «Тендеров на материалы» цен работ не открывает (в отличие от
-- supply_can_edit). Читает — просмотр «Тендеров» (osp_can('tenders', 'view') в политиках чтения).
CREATE OR REPLACE FUNCTION public.tender_work_can_edit() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT public.osp_can('tenders', 'edit')
$$;

-- ── 2. Цены работ ────────────────────────────────────────────────────────────────────────────────────
-- Одна строка на позицию: основной тендер, ВОР (подпись как у ВОР карточки; без подписи — «Основная смета»), ключ
-- наименования и ключ единицы измерения — «Монтаж  откосов» = «монтаж откосов», «м2» = «м²».
CREATE TABLE IF NOT EXISTS public.tender_work_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  estimate_name text NOT NULL CHECK (btrim(estimate_name) <> ''),
  work_name text NOT NULL CHECK (btrim(work_name) <> ''),
  unit text,
  work_key text GENERATED ALWAYS AS (public.supply_norm_name(work_name)) STORED,
  unit_key text GENERATED ALWAYS AS (public.kp_norm_unit(unit)) STORED,
  price_input text NOT NULL CHECK (price_input IN ('unit', 'total', 'import')),
  input_value numeric,
  volume_at_input numeric,
  work_price numeric(15, 2) NOT NULL,
  work_price_exact numeric,
  work_total numeric(15, 2),
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tender_id, estimate_name, work_key, unit_key)
);
COMMENT ON TABLE public.tender_work_rates IS
  'Цены работ СУ-10 по позициям ВОР тендера (экран тендера, «План затрат» → «Работы»): основной тендер, ВОР, ключ наименования и ключ единицы';
COMMENT ON COLUMN public.tender_work_rates.work_name IS 'Первое написание наименования работы в ВОР';
COMMENT ON COLUMN public.tender_work_rates.work_key IS 'supply_norm_name(work_name) — ключ сопоставления с позициями ВОР';
COMMENT ON COLUMN public.tender_work_rates.unit_key IS 'kp_norm_unit(unit) — единица измерения в едином виде: «м2» = «м²»';
COMMENT ON COLUMN public.tender_work_rates.price_input IS
  'Как ввели: unit — цена за единицу, total — итоговая сумма, import — цена записана целиком (без пересчёта по объёму ввода)';
COMMENT ON COLUMN public.tender_work_rates.input_value IS 'Введённое значение: цена за единицу или сумма — по price_input';
COMMENT ON COLUMN public.tender_work_rates.volume_at_input IS 'Объём позиции ВОР, по которому считали сумму';
COMMENT ON COLUMN public.tender_work_rates.work_price IS 'Цена за единицу в копейках — главная цена строки';
COMMENT ON COLUMN public.tender_work_rates.work_price_exact IS
  'Цена без округления: сумма / объём при вводе суммы (сумма × объём даёт введённую сумму), введённая цена при вводе цены';
COMMENT ON COLUMN public.tender_work_rates.work_total IS 'Сумма по позиции: введённая или цена × объём (пусто, если объёма нет)';
COMMENT ON COLUMN public.tender_work_rates.row_version IS 'Растёт при каждом изменении: правка со старой версией не должна проходить (проверяет клиент)';

-- ── 3. Расчёт и версия строки ────────────────────────────────────────────────────────────────────────
-- Запись задаёт price_input (unit | total | import) и input_value (при import допустимо только work_price); запись одного
-- work_price без способа ввода — тоже import: точная цена и сумма сбрасываются, карточка не покажет устаревшее.
CREATE OR REPLACE FUNCTION public.tender_work_rates_compute() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_page boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.row_version := 1;
    v_page := NEW.price_input IN ('unit', 'total', 'import');
  ELSE
    NEW.row_version := OLD.row_version + 1;
    v_page := NEW.price_input IN ('unit', 'total', 'import')
      AND (NEW.price_input IS DISTINCT FROM OLD.price_input
           OR NEW.input_value IS DISTINCT FROM OLD.input_value
           OR NEW.volume_at_input IS DISTINCT FROM OLD.volume_at_input);
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();

  IF v_page THEN
    IF NEW.price_input = 'import' THEN
      NEW.input_value := coalesce(NEW.input_value, NEW.work_price);
    END IF;
    IF NEW.input_value IS NULL OR NEW.input_value <= 0 THEN
      RAISE EXCEPTION 'Цена и сумма должны быть больше нуля' USING ERRCODE = '23514', HINT = 'work_value';
    END IF;
    IF NEW.price_input = 'total' THEN
      IF NEW.volume_at_input IS NULL OR NEW.volume_at_input <= 0 THEN
        RAISE EXCEPTION 'Сумму можно ввести только у позиции с объёмом' USING ERRCODE = '23514', HINT = 'work_volume';
      END IF;
      NEW.work_total := round(NEW.input_value, 2);
      NEW.work_price_exact := NEW.work_total / NEW.volume_at_input;
      NEW.work_price := round(NEW.work_price_exact, 2);
    ELSE
      NEW.work_price_exact := NEW.input_value;
      NEW.work_price := round(NEW.input_value, 2);
      NEW.work_total := CASE WHEN NEW.volume_at_input > 0 THEN round(NEW.work_price_exact * NEW.volume_at_input, 2) END;
    END IF;
    IF NEW.work_price <= 0 THEN
      RAISE EXCEPTION 'Цена за единицу выходит меньше копейки' USING ERRCODE = '23514', HINT = 'work_value';
    END IF;
  ELSIF TG_OP = 'INSERT' OR NEW.work_price IS DISTINCT FROM OLD.work_price THEN
    IF NEW.work_price IS NULL OR NEW.work_price <= 0 THEN
      RAISE EXCEPTION 'Цена должна быть больше нуля' USING ERRCODE = '23514', HINT = 'work_value';
    END IF;
    NEW.price_input := 'import';
    NEW.input_value := NEW.work_price;
    NEW.volume_at_input := NULL;
    NEW.work_price_exact := NULL;
    NEW.work_total := NULL;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS tender_work_rates_compute ON public.tender_work_rates;
CREATE TRIGGER tender_work_rates_compute
  BEFORE INSERT OR UPDATE ON public.tender_work_rates
  FOR EACH ROW EXECUTE FUNCTION public.tender_work_rates_compute();

-- ── 4. Журнал изменений цен ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tender_work_rate_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tender_id uuid NOT NULL,
  rate_id uuid NOT NULL,
  op text NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
  estimate_name text NOT NULL,
  old_estimate_name text,
  work_name text NOT NULL,
  unit text,
  old_price numeric,
  new_price numeric,
  old_price_exact numeric,
  new_price_exact numeric,
  old_total numeric,
  new_total numeric,
  old_input text,
  new_input text,
  input_value numeric,
  volume_at_input numeric,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tender_work_rate_log_tender_idx ON public.tender_work_rate_log (tender_id, id DESC);
CREATE INDEX IF NOT EXISTS tender_work_rate_log_rate_idx ON public.tender_work_rate_log (rate_id, id DESC);
COMMENT ON TABLE public.tender_work_rate_log IS
  'Журнал изменений цен работ (триггер на tender_work_rates): было / стало, кто, когда. Без внешнего ключа на тендер и цену';

CREATE OR REPLACE FUNCTION public.tender_work_rate_log_write() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_name text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.work_price IS NOT DISTINCT FROM OLD.work_price
     AND NEW.work_price_exact IS NOT DISTINCT FROM OLD.work_price_exact
     AND NEW.work_total IS NOT DISTINCT FROM OLD.work_total
     AND NEW.price_input IS NOT DISTINCT FROM OLD.price_input
     AND NEW.estimate_name IS NOT DISTINCT FROM OLD.estimate_name
     AND NEW.work_name IS NOT DISTINCT FROM OLD.work_name
     AND NEW.unit IS NOT DISTINCT FROM OLD.unit THEN
    RETURN NULL;
  END IF;
  SELECT nullif(btrim(ur.full_name), '') INTO v_name FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.tender_work_rate_log (tender_id, rate_id, op, estimate_name, work_name, unit,
      old_price, old_price_exact, old_total, old_input, changed_by, changed_by_name)
    VALUES (OLD.tender_id, OLD.id, 'delete', OLD.estimate_name, OLD.work_name, OLD.unit,
      OLD.work_price, OLD.work_price_exact, OLD.work_total, OLD.price_input, auth.uid(), v_name);
  ELSE
    INSERT INTO public.tender_work_rate_log (tender_id, rate_id, op, estimate_name, old_estimate_name, work_name, unit,
      old_price, new_price, old_price_exact, new_price_exact, old_total, new_total, old_input, new_input,
      input_value, volume_at_input, changed_by, changed_by_name)
    VALUES (NEW.tender_id, NEW.id, lower(TG_OP), NEW.estimate_name,
      CASE WHEN TG_OP = 'UPDATE' AND OLD.estimate_name IS DISTINCT FROM NEW.estimate_name THEN OLD.estimate_name END,
      NEW.work_name, NEW.unit,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.work_price END, NEW.work_price,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.work_price_exact END, NEW.work_price_exact,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.work_total END, NEW.work_total,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.price_input END, NEW.price_input,
      NEW.input_value, NEW.volume_at_input, auth.uid(), v_name);
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS tender_work_rates_log ON public.tender_work_rates;
CREATE TRIGGER tender_work_rates_log
  AFTER INSERT OR UPDATE OR DELETE ON public.tender_work_rates
  FOR EACH ROW EXECUTE FUNCTION public.tender_work_rate_log_write();

-- ── 5. Комментарий и документ позиции ────────────────────────────────────────────────────────────────
-- Одна строка на позицию тендера (все ВОР вместе), как комментарий и документ у снабжения: наименование и единица —
-- ключи work_key / unit_key. Комментарий и документ живут отдельно от цены. Ссылка и файл не исключают друг друга; файл
-- (категория work_doc) удалили — поле обнуляется, строка и комментарий остаются: пустую строку убирает клиент.
CREATE TABLE IF NOT EXISTS public.tender_work_position_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  work_name text NOT NULL CHECK (btrim(work_name) <> ''),
  unit text,
  work_key text GENERATED ALWAYS AS (public.supply_norm_name(work_name)) STORED,
  unit_key text GENERATED ALWAYS AS (public.kp_norm_unit(unit)) STORED,
  comment text CHECK (length(comment) <= 2000),
  url text CHECK (length(url) <= 2000 AND url ~* '^(https?://\S|\\\\\S)'),
  s3_document_id uuid REFERENCES public.s3_documents(id) ON DELETE SET NULL,
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tender_id, work_key, unit_key)
);
CREATE INDEX IF NOT EXISTS tender_work_position_notes_doc_idx ON public.tender_work_position_notes (s3_document_id);
COMMENT ON TABLE public.tender_work_position_notes IS
  'Комментарий и документ позиции работ тендера (экран тендера, «План затрат» → «Работы»): основной тендер, ключ наименования и ключ единицы';
COMMENT ON COLUMN public.tender_work_position_notes.url IS 'Адрес http(s) или сетевой путь \\сервер\папка';
COMMENT ON COLUMN public.tender_work_position_notes.s3_document_id IS 'Файл позиции (s3_documents, категория work_doc); файл удалили — поле обнуляется';

CREATE OR REPLACE FUNCTION public.tender_work_position_notes_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.comment := nullif(btrim(NEW.comment), '');
  NEW.url := nullif(btrim(NEW.url), '');
  NEW.row_version := CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.row_version + 1 END;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS tender_work_position_notes_touch ON public.tender_work_position_notes;
CREATE TRIGGER tender_work_position_notes_touch
  BEFORE INSERT OR UPDATE ON public.tender_work_position_notes
  FOR EACH ROW EXECUTE FUNCTION public.tender_work_position_notes_touch();

-- ── 6. Права под одну учётку ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.tender_work_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_work_rates FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tender_work_rate_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_work_rate_log FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tender_work_position_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_work_position_notes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS osp_internal ON public.tender_work_rates;
CREATE POLICY osp_internal ON public.tender_work_rates FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
DROP POLICY IF EXISTS osp_internal ON public.tender_work_rate_log;
CREATE POLICY osp_internal ON public.tender_work_rate_log FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
DROP POLICY IF EXISTS osp_internal ON public.tender_work_position_notes;
CREATE POLICY osp_internal ON public.tender_work_position_notes FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

-- Пропуск → да; иначе роль из токена и условие (как TO authenticated USING (…) на проде).
DROP POLICY IF EXISTS work_rates_read ON public.tender_work_rates;
CREATE POLICY work_rates_read ON public.tender_work_rates FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'view'))) END);
DROP POLICY IF EXISTS work_rates_insert ON public.tender_work_rates;
CREATE POLICY work_rates_insert ON public.tender_work_rates FOR INSERT TO PUBLIC
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);
DROP POLICY IF EXISTS work_rates_update ON public.tender_work_rates;
CREATE POLICY work_rates_update ON public.tender_work_rates FOR UPDATE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END)
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);
DROP POLICY IF EXISTS work_rates_delete ON public.tender_work_rates;
CREATE POLICY work_rates_delete ON public.tender_work_rates FOR DELETE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);

DROP POLICY IF EXISTS work_notes_read ON public.tender_work_position_notes;
CREATE POLICY work_notes_read ON public.tender_work_position_notes FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'view'))) END);
DROP POLICY IF EXISTS work_notes_insert ON public.tender_work_position_notes;
CREATE POLICY work_notes_insert ON public.tender_work_position_notes FOR INSERT TO PUBLIC
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);
DROP POLICY IF EXISTS work_notes_update ON public.tender_work_position_notes;
CREATE POLICY work_notes_update ON public.tender_work_position_notes FOR UPDATE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END)
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);
DROP POLICY IF EXISTS work_notes_delete ON public.tender_work_position_notes;
CREATE POLICY work_notes_delete ON public.tender_work_position_notes FOR DELETE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.tender_work_can_edit())) END);

DROP POLICY IF EXISTS work_rate_log_read ON public.tender_work_rate_log;
CREATE POLICY work_rate_log_read ON public.tender_work_rate_log FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'view'))) END);

INSERT INTO osp_meta.policy_roles VALUES
  ('public', 'tender_work_rates', 'work_rates_read', ARRAY['authenticated']),
  ('public', 'tender_work_rates', 'work_rates_insert', ARRAY['authenticated']),
  ('public', 'tender_work_rates', 'work_rates_update', ARRAY['authenticated']),
  ('public', 'tender_work_rates', 'work_rates_delete', ARRAY['authenticated']),
  ('public', 'tender_work_position_notes', 'work_notes_read', ARRAY['authenticated']),
  ('public', 'tender_work_position_notes', 'work_notes_insert', ARRAY['authenticated']),
  ('public', 'tender_work_position_notes', 'work_notes_update', ARRAY['authenticated']),
  ('public', 'tender_work_position_notes', 'work_notes_delete', ARRAY['authenticated']),
  ('public', 'tender_work_rate_log', 'work_rate_log_read', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
-- osp:allow table tender_work_rates authenticated=select,insert,update,delete
-- osp:allow table tender_work_rate_log authenticated=select
-- osp:allow table tender_work_position_notes authenticated=select,insert,update,delete
