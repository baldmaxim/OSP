-- Цены работ СУ-10 по позициям ВОР тендера (экран тендера: «План затрат» → «Работы», WorkPricingPanel).
--
-- Цен работ СУ-10 по позициям ВОР в базе не было: только цены подрядчиков (tender_counterparty_proposals, tender_bid_rates) и
-- реестры. Отдельные таблицы, а не «тип позиции» в таблицах снабжения: у снабжения свой замок по тендеру на материалы, свои
-- права («Тендеры на материалы»), версии ВОР, подбор цен и реестр — их инварианты работы не задевают (решение владельца 2026-12-08).
--
--  • tender_work_rates — цена позиции: (тендер, ВОР, ключ наименования work_key = supply_norm_name(work_name), ключ единицы
--    unit_key = kp_norm_unit(unit)). Расчёт — в базе (триггер tender_work_rates_compute), по образцу расценки снабжения
--    (20261020): сумма → точная цена = сумма / объём, work_price = round(точная, 2), сумма × объём даёт введённую сумму (объём
--    нуль или нет — отказ); цена → сумма = round(цена × объём, 2); import — цена записана целиком: источник — новая work_price (или
--    новый input_value), сумма = цена × объём; запись одного work_price без способа ввода — тоже import. Позиция (тендер, ВОР, ключи
--    наименования и единицы) правкой не меняется, написание остаётся первым; правка без изменения ввода и цены вычисляемые поля,
--    версию и журнал не трогает. row_version растёт при каждом изменении (правку со старой версией отсекает клиент).
--  • tender_work_rate_log — журнал каждой правки цены: было / стало, кто, когда; пишет только триггер (SECURITY DEFINER), прямой
--    записи нет ни у кого; без внешних ключей — не мешает удалению тендера.
--  • tender_work_position_notes — комментарий (до 2000 знаков) и документ позиции: ссылка http(s) / \\сервер\папка либо файл
--    s3_documents (категория work_doc, ON DELETE SET NULL); живут отдельно от цены.
--  • Права: читает просмотр «Тендеров» (osp_can), пишет только правка «Тендеров» (tender_work_can_edit). Правка «Тендеров на
--    материалы» цен работ не открывает и их не читает; подрядчику — ничего. Охвата по объекту у таблиц тендера в базе нет
--    (как у цен материалов), замка по статусу «Завершен» нет (решение владельца 2026-12-08).
--
-- Только добавление, повтор безопасен. Требует 20261020_supply_pricing (supply_norm_name) и kp_norm_unit — без них миграция
-- не применяется. База нового портала — migration/yandex/20270315_tender_work_rates.sql (те же объекты и тела функций, права
-- под одну учётку). Проверка: migration/backup/checks/20270315_tender_work_rates.sql. Откат:
-- migration/rollback/20270315_tender_work_rates_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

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
  'Как ввели: unit — цена за единицу, total — итоговая сумма, import — цена записана целиком (импорт или прямая запись work_price): источник — новая цена, сумма = цена × объём';
COMMENT ON COLUMN public.tender_work_rates.input_value IS 'Введённое значение: цена за единицу или сумма — по price_input';
COMMENT ON COLUMN public.tender_work_rates.volume_at_input IS 'Объём позиции ВОР, по которому считали сумму';
COMMENT ON COLUMN public.tender_work_rates.work_price IS 'Цена за единицу в копейках — главная цена строки';
COMMENT ON COLUMN public.tender_work_rates.work_price_exact IS
  'Цена без округления: сумма / объём при вводе суммы (сумма × объём даёт введённую сумму), введённая цена при вводе цены';
COMMENT ON COLUMN public.tender_work_rates.work_total IS 'Сумма по позиции: введённая или цена × объём (пусто, если объёма нет)';
COMMENT ON COLUMN public.tender_work_rates.row_version IS 'Растёт при каждом изменении: правка со старой версией не должна проходить (проверяет клиент)';

-- ── 3. Расчёт, версия строки и неизменность ключа ──────────────────────────────────────────────────
-- Запись задаёт price_input (unit | total | import) и значение: input_value (unit, total, import) или work_price (import).
--   • unit / total — расчёт от input_value, work_price при этом не читается;
--   • import — источник новая цена: изменилась work_price (или вставка с ней) — берётся она, иначе новый input_value; запись одного
--     work_price без способа ввода (вставка) или на строке unit / total при неизменном вводе — тоже import;
--   • правка без изменения способа, значения, объёма и цены вычисляемые поля (точная цена, сумма), версию и «кто изменил» не трогает:
--     прямая запись work_total или work_price_exact пропадает.
-- Позиция — это тендер, ВОР и ключ наименования и единицы: менять их правкой нельзя (другая работа — другая строка); при том же
-- ключе другое написание не принимается — остаётся первое.
CREATE OR REPLACE FUNCTION public.tender_work_rates_compute() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode boolean;
  v_value boolean;
  v_volume boolean;
  v_price boolean;
  v_in numeric;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tender_id IS DISTINCT FROM OLD.tender_id OR NEW.estimate_name IS DISTINCT FROM OLD.estimate_name THEN
      RAISE EXCEPTION 'Цену работы нельзя перенести на другой тендер или другой ВОР: удалите её и введите заново'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    IF public.supply_norm_name(NEW.work_name) IS DISTINCT FROM OLD.work_key
       OR public.kp_norm_unit(NEW.unit) IS DISTINCT FROM OLD.unit_key THEN
      RAISE EXCEPTION 'Наименование и единица измерения определяют позицию: другая работа или другая единица — это другая строка'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    NEW.id := OLD.id;
    NEW.work_name := OLD.work_name;
    NEW.unit := OLD.unit;
    NEW.created_at := OLD.created_at;
    v_mode := NEW.price_input IS DISTINCT FROM OLD.price_input;
    v_value := NEW.input_value IS DISTINCT FROM OLD.input_value;
    v_volume := NEW.volume_at_input IS DISTINCT FROM OLD.volume_at_input;
    v_price := NEW.work_price IS DISTINCT FROM OLD.work_price;
    IF NOT (v_mode OR v_value OR v_volume OR v_price) THEN
      NEW.work_price_exact := OLD.work_price_exact;
      NEW.work_total := OLD.work_total;
      NEW.row_version := OLD.row_version;
      NEW.updated_by := OLD.updated_by;
      NEW.updated_at := OLD.updated_at;
      RETURN NEW;
    END IF;
    NEW.row_version := OLD.row_version + 1;
  ELSE
    NEW.row_version := 1;
    v_mode := true;
    v_value := NEW.input_value IS NOT NULL;
    v_volume := NEW.volume_at_input IS NOT NULL;
    v_price := NEW.work_price IS NOT NULL;
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();

  IF NEW.price_input IS NOT NULL AND NEW.price_input NOT IN ('unit', 'total', 'import') THEN
    RETURN NEW;
  END IF;

  IF NEW.price_input IN ('unit', 'total') AND (v_mode OR v_value OR v_volume) THEN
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
  ELSE
    NEW.price_input := 'import';
    v_in := CASE WHEN v_price THEN NEW.work_price WHEN v_value THEN NEW.input_value ELSE NEW.work_price END;
    IF v_in IS NULL OR v_in <= 0 THEN
      RAISE EXCEPTION 'Цена должна быть больше нуля' USING ERRCODE = '23514', HINT = 'work_value';
    END IF;
    NEW.input_value := v_in;
    NEW.work_price_exact := v_in;
    NEW.work_price := round(v_in, 2);
    NEW.work_total := CASE WHEN NEW.volume_at_input > 0 THEN round(NEW.work_price_exact * NEW.volume_at_input, 2) END;
  END IF;
  IF NEW.work_price <= 0 THEN
    RAISE EXCEPTION 'Цена за единицу выходит меньше копейки' USING ERRCODE = '23514', HINT = 'work_value';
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
COMMENT ON COLUMN public.tender_work_position_notes.s3_document_id IS 'Файл позиции (s3_documents, категория work_doc); файл удалили — поле обнуляется';

-- Позиция (тендер и ключ наименования и единицы) не меняется, написание — первое; правка без изменения комментария, адреса и файла
-- версию и «кто изменил» не трогает.
CREATE OR REPLACE FUNCTION public.tender_work_position_notes_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.comment := nullif(btrim(NEW.comment), '');
  NEW.url := nullif(btrim(NEW.url), '');
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tender_id IS DISTINCT FROM OLD.tender_id THEN
      RAISE EXCEPTION 'Комментарий и документ позиции нельзя перенести на другой тендер'
        USING ERRCODE = '23514', HINT = 'work_key';
    END IF;
    IF public.supply_norm_name(NEW.work_name) IS DISTINCT FROM OLD.work_key
       OR public.kp_norm_unit(NEW.unit) IS DISTINCT FROM OLD.unit_key THEN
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
    NEW.row_version := 1;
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

-- ── 6. Права ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.tender_work_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_rates_read ON public.tender_work_rates;
CREATE POLICY work_rates_read ON public.tender_work_rates FOR SELECT TO authenticated
  USING ((SELECT public.osp_can('tenders', 'view')));
DROP POLICY IF EXISTS work_rates_insert ON public.tender_work_rates;
CREATE POLICY work_rates_insert ON public.tender_work_rates FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.tender_work_can_edit()));
DROP POLICY IF EXISTS work_rates_update ON public.tender_work_rates;
CREATE POLICY work_rates_update ON public.tender_work_rates FOR UPDATE TO authenticated
  USING ((SELECT public.tender_work_can_edit())) WITH CHECK ((SELECT public.tender_work_can_edit()));
DROP POLICY IF EXISTS work_rates_delete ON public.tender_work_rates;
CREATE POLICY work_rates_delete ON public.tender_work_rates FOR DELETE TO authenticated
  USING ((SELECT public.tender_work_can_edit()));

ALTER TABLE public.tender_work_position_notes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_notes_read ON public.tender_work_position_notes;
CREATE POLICY work_notes_read ON public.tender_work_position_notes FOR SELECT TO authenticated
  USING ((SELECT public.osp_can('tenders', 'view')));
DROP POLICY IF EXISTS work_notes_insert ON public.tender_work_position_notes;
CREATE POLICY work_notes_insert ON public.tender_work_position_notes FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.tender_work_can_edit()));
DROP POLICY IF EXISTS work_notes_update ON public.tender_work_position_notes;
CREATE POLICY work_notes_update ON public.tender_work_position_notes FOR UPDATE TO authenticated
  USING ((SELECT public.tender_work_can_edit())) WITH CHECK ((SELECT public.tender_work_can_edit()));
DROP POLICY IF EXISTS work_notes_delete ON public.tender_work_position_notes;
CREATE POLICY work_notes_delete ON public.tender_work_position_notes FOR DELETE TO authenticated
  USING ((SELECT public.tender_work_can_edit()));

ALTER TABLE public.tender_work_rate_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_rate_log_read ON public.tender_work_rate_log;
CREATE POLICY work_rate_log_read ON public.tender_work_rate_log FOR SELECT TO authenticated
  USING ((SELECT public.osp_can('tenders', 'view')));

-- Новые таблицы и функции Supabase по умолчанию выдаёт анониму — снимаем всё явно.
REVOKE ALL ON TABLE public.tender_work_rates, public.tender_work_rate_log, public.tender_work_position_notes
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.tender_work_rate_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tender_work_rates, public.tender_work_position_notes TO authenticated;
GRANT SELECT ON TABLE public.tender_work_rate_log TO authenticated;
GRANT ALL ON TABLE public.tender_work_rates, public.tender_work_rate_log, public.tender_work_position_notes TO service_role;
GRANT ALL ON SEQUENCE public.tender_work_rate_log_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.tender_work_can_edit() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tender_work_rates_compute() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tender_work_rate_log_write() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tender_work_position_notes_touch() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tender_work_can_edit() TO authenticated, service_role;

COMMIT;
