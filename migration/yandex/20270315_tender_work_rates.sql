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
  'Как ввели: unit — цена за единицу, total — итоговая сумма, import — цена из импорта; считается как unit (цена за единицу = input_value). Обязателен';
COMMENT ON COLUMN public.tender_work_rates.input_value IS 'Введённое значение (больше нуля): цена за единицу (unit, import) или итоговая сумма (total) — по price_input. Единственный источник цены';
COMMENT ON COLUMN public.tender_work_rates.volume_at_input IS 'Объём позиции ВОР, по которому считали сумму; при total обязателен и больше нуля';
COMMENT ON COLUMN public.tender_work_rates.work_price IS
  'Цена за единицу в копейках — главная цена строки. Вычисляется базой из price_input, input_value и volume_at_input; прямая запись другой цены — отказ';
COMMENT ON COLUMN public.tender_work_rates.work_price_exact IS
  'Цена без округления: сумма / объём при вводе суммы (сумма × объём даёт введённую сумму), введённая цена при вводе цены';
COMMENT ON COLUMN public.tender_work_rates.work_total IS 'Сумма по позиции: введённая или цена × объём (пусто, если объёма нет)';
COMMENT ON COLUMN public.tender_work_rates.row_version IS
  'Растёт при каждом изменении. Правка (в том числе upsert) с row_version, не равным текущему, — отказ 40001; новая позиция — row_version NULL (если позиция уже есть — 40001)';

-- ── 3. Расчёт, версия строки и неизменность ключа ──────────────────────────────────────────────────
-- Контракт записи: вычисляемые поля ВСЕГДА = f(price_input, input_value, volume_at_input); триггер не угадывает намерение по тому,
-- какие поля изменились.
--   • total: сумма = round(input_value, 2), точная цена = сумма / объём (объём больше нуля, иначе work_volume), цена = round(точная, 2);
--   • unit и import: точная цена = input_value, цена = round(input_value, 2), сумма = round(точная × объём, 2) при объёме больше нуля;
--   • price_input и input_value (больше нуля) обязательны; запись одного work_price (вставка или правка) — отказ work_value: цену
--     задаёт значение ввода; work_price, отличная от вычисленной, — тоже отказ (устаревшая, равная сохранённой цене строки, — не
--     мешает: upsert передаёт все поля); work_price_exact и work_total из запроса молча заменяются вычисленными;
--   • смена price_input считается от текущего input_value в новом смысле (клиент при смене способа передаёт значение, которое ввёл
--     пользователь; то же число — законный ввод); смена только объёма — пересчёт от текущего input_value;
--   • запись, в которой способ, значение, объём и цена не менялись, ничего не меняет (в том числе версию и «кто изменил»);
--   • правка с row_version, не равным текущему, — 40001 (upsert и PATCH передают прочитанную версию; без неё версия не проверяется);
--     вставка с row_version NULL (или меньше 1) — «новая позиция»: если позиция с этим ключом уже есть (её создал другой) — 40001;
--     вставка существующей позиции с work_price, не равной вычисленной: равная сохранённой (устаревшая) не мешает, иначе — отказ
--     work_value, а версия тела больше 1 и не текущая — 40001 раньше этого отказа (версию 1 нельзя отличить от DEFAULT 1);
--   • позицию (тендер, ВОР, ключ наименования и единицы) правкой не меняют; написание — первое. Ключ сверяется только когда
--     написание изменено, по текущей функции нормализации (а не по сохранённому ключу).
CREATE OR REPLACE FUNCTION public.tender_work_rates_compute() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_exact numeric;
  v_total numeric;
  v_price numeric;
  v_stale boolean;
  v_found boolean := false;
  v_exist_version integer;
  v_exist_price numeric;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.row_version IS DISTINCT FROM OLD.row_version THEN
      RAISE EXCEPTION 'Строку изменили — обновите данные' USING ERRCODE = '40001', HINT = 'row_version';
    END IF;
    IF NEW.tender_id IS DISTINCT FROM OLD.tender_id OR NEW.estimate_name IS DISTINCT FROM OLD.estimate_name THEN
      RAISE EXCEPTION 'Цену работы нельзя перенести на другой тендер или другой ВОР: удалите её и введите заново'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    IF (NEW.work_name IS DISTINCT FROM OLD.work_name OR NEW.unit IS DISTINCT FROM OLD.unit)
       AND (public.supply_norm_name(NEW.work_name) IS DISTINCT FROM public.supply_norm_name(OLD.work_name)
            OR public.kp_norm_unit(NEW.unit) IS DISTINCT FROM public.kp_norm_unit(OLD.unit)) THEN
      RAISE EXCEPTION 'Наименование и единица измерения определяют позицию: другая работа или другая единица — это другая строка'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    NEW.id := OLD.id;
    NEW.work_name := OLD.work_name;
    NEW.unit := OLD.unit;
    NEW.created_at := OLD.created_at;
    IF NEW.price_input IS NOT NULL AND NEW.price_input NOT IN ('unit', 'total', 'import') THEN
      RETURN NEW;
    END IF;
    IF NEW.price_input IS NOT DISTINCT FROM OLD.price_input AND NEW.input_value IS NOT DISTINCT FROM OLD.input_value
       AND NEW.volume_at_input IS NOT DISTINCT FROM OLD.volume_at_input AND NEW.work_price IS NOT DISTINCT FROM OLD.work_price THEN
      NEW.work_price_exact := OLD.work_price_exact;
      NEW.work_total := OLD.work_total;
      NEW.row_version := OLD.row_version;
      NEW.updated_by := OLD.updated_by;
      NEW.updated_at := OLD.updated_at;
      RETURN NEW;
    END IF;
    NEW.row_version := OLD.row_version + 1;
  ELSE
    SELECT r.row_version, r.work_price INTO v_exist_version, v_exist_price FROM public.tender_work_rates r
     WHERE r.tender_id = NEW.tender_id AND r.estimate_name = NEW.estimate_name
       AND r.work_key = public.supply_norm_name(NEW.work_name) AND r.unit_key = public.kp_norm_unit(NEW.unit);
    v_found := FOUND;
    IF NEW.row_version IS NULL OR NEW.row_version < 1 THEN
      IF v_found THEN
        RAISE EXCEPTION 'Позицию уже создал другой сотрудник — обновите данные' USING ERRCODE = '40001', HINT = 'row_version';
      END IF;
      NEW.row_version := 1;
    END IF;
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();

  IF NEW.price_input IS NULL THEN
    RAISE EXCEPTION 'Цену задаёт значение ввода (input_value) и способ ввода (price_input)' USING ERRCODE = '23514', HINT = 'work_value';
  END IF;
  IF NEW.price_input NOT IN ('unit', 'total', 'import') THEN
    RETURN NEW;
  END IF;
  IF NEW.input_value IS NULL OR NEW.input_value <= 0 THEN
    RAISE EXCEPTION 'Цена и сумма должны быть больше нуля' USING ERRCODE = '23514', HINT = 'work_value';
  END IF;
  IF NEW.price_input = 'total' THEN
    IF NEW.volume_at_input IS NULL OR NEW.volume_at_input <= 0 THEN
      RAISE EXCEPTION 'Сумму можно ввести только у позиции с объёмом' USING ERRCODE = '23514', HINT = 'work_volume';
    END IF;
    v_total := round(NEW.input_value, 2);
    v_exact := v_total / NEW.volume_at_input;
  ELSE
    v_exact := NEW.input_value;
    v_total := CASE WHEN NEW.volume_at_input > 0 THEN round(v_exact * NEW.volume_at_input, 2) END;
  END IF;
  v_price := round(v_exact, 2);
  IF v_price <= 0 THEN
    RAISE EXCEPTION 'Цена за единицу выходит меньше копейки' USING ERRCODE = '23514', HINT = 'work_value';
  END IF;

  IF NEW.work_price IS NOT NULL AND NEW.work_price IS DISTINCT FROM v_price THEN
    IF TG_OP = 'UPDATE' THEN
      v_stale := NEW.work_price IS NOT DISTINCT FROM OLD.work_price;
    ELSIF v_found THEN
      IF NEW.row_version > 1 AND NEW.row_version IS DISTINCT FROM v_exist_version THEN
        RAISE EXCEPTION 'Строку изменили — обновите данные' USING ERRCODE = '40001', HINT = 'row_version';
      END IF;
      v_stale := v_exist_price = NEW.work_price;
    ELSE
      v_stale := false;
    END IF;
    IF NOT v_stale THEN
      RAISE EXCEPTION 'Цену задаёт значение ввода (input_value) и способ ввода (price_input)' USING ERRCODE = '23514', HINT = 'work_value';
    END IF;
  END IF;
  NEW.work_price := v_price;
  NEW.work_price_exact := v_exact;
  NEW.work_total := v_total;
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
     AND NEW.input_value IS NOT DISTINCT FROM OLD.input_value
     AND NEW.volume_at_input IS NOT DISTINCT FROM OLD.volume_at_input THEN
    RETURN NULL;
  END IF;
  SELECT nullif(btrim(ur.full_name), '') INTO v_name FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.tender_work_rate_log (tender_id, rate_id, op, estimate_name, work_name, unit,
      old_price, old_price_exact, old_total, old_input, changed_by, changed_by_name)
    VALUES (OLD.tender_id, OLD.id, 'delete', OLD.estimate_name, OLD.work_name, OLD.unit,
      OLD.work_price, OLD.work_price_exact, OLD.work_total, OLD.price_input, auth.uid(), v_name);
  ELSE
    INSERT INTO public.tender_work_rate_log (tender_id, rate_id, op, estimate_name, work_name, unit,
      old_price, new_price, old_price_exact, new_price_exact, old_total, new_total, old_input, new_input,
      input_value, volume_at_input, changed_by, changed_by_name)
    VALUES (NEW.tender_id, NEW.id, lower(TG_OP), NEW.estimate_name, NEW.work_name, NEW.unit,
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
COMMENT ON COLUMN public.tender_work_position_notes.row_version IS
  'Растёт при каждом изменении. Правка (в том числе upsert) с row_version, не равным текущему, — отказ 40001; новая позиция — row_version NULL (если позиция уже есть — 40001)';
COMMENT ON COLUMN public.tender_work_position_notes.s3_document_id IS 'Файл позиции (s3_documents, категория work_doc); файл удалили — поле обнуляется';

-- Позиция (тендер и ключ наименования и единицы) не меняется, написание — первое (ключ сверяется только когда написание изменено, по
-- текущей функции нормализации); правка с row_version, не равным текущему, — 40001; вставка с row_version NULL (новая позиция), когда
-- позиция уже есть, — 40001; правка без изменения комментария, адреса и файла версию и «кто изменил» не трогает.
CREATE OR REPLACE FUNCTION public.tender_work_position_notes_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.comment := nullif(btrim(NEW.comment), '');
  NEW.url := nullif(btrim(NEW.url), '');
  IF TG_OP = 'UPDATE' THEN
    IF NEW.row_version IS DISTINCT FROM OLD.row_version THEN
      RAISE EXCEPTION 'Строку изменили — обновите данные' USING ERRCODE = '40001', HINT = 'row_version';
    END IF;
    IF NEW.tender_id IS DISTINCT FROM OLD.tender_id THEN
      RAISE EXCEPTION 'Комментарий и документ позиции нельзя перенести на другой тендер'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    IF (NEW.work_name IS DISTINCT FROM OLD.work_name OR NEW.unit IS DISTINCT FROM OLD.unit)
       AND (public.supply_norm_name(NEW.work_name) IS DISTINCT FROM public.supply_norm_name(OLD.work_name)
            OR public.kp_norm_unit(NEW.unit) IS DISTINCT FROM public.kp_norm_unit(OLD.unit)) THEN
      RAISE EXCEPTION 'Наименование и единица измерения определяют позицию: другая работа или другая единица — это другая строка'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    NEW.id := OLD.id;
    NEW.work_name := OLD.work_name;
    NEW.unit := OLD.unit;
    NEW.created_at := OLD.created_at;
    IF NEW.comment IS NOT DISTINCT FROM OLD.comment AND NEW.url IS NOT DISTINCT FROM OLD.url
       AND NEW.s3_document_id IS NOT DISTINCT FROM OLD.s3_document_id THEN
      NEW.row_version := OLD.row_version;
      NEW.updated_by := OLD.updated_by;
      NEW.updated_at := OLD.updated_at;
      RETURN NEW;
    END IF;
    NEW.row_version := OLD.row_version + 1;
  ELSE
    IF NEW.row_version IS NULL OR NEW.row_version < 1 THEN
      IF EXISTS (SELECT 1 FROM public.tender_work_position_notes n
                 WHERE n.tender_id = NEW.tender_id AND n.work_key = public.supply_norm_name(NEW.work_name)
                   AND n.unit_key = public.kp_norm_unit(NEW.unit)) THEN
        RAISE EXCEPTION 'Позицию уже создал другой сотрудник — обновите данные' USING ERRCODE = '40001', HINT = 'row_version';
      END IF;
      NEW.row_version := 1;
    END IF;
  END IF;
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
