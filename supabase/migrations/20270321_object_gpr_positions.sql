-- ГПР объекта (11.12.2026, владелец: «ГСР и ГПР — одно и то же»): одна вкладка «ГПР» карточки объекта на таблицах ГСР
-- (object_gsr_*, миграция 20270315). У позиции — «№ п/п» и «Вид работ», как в графике договора (Приложение 3 к ДГП:
-- № п/п | Вид работ | N по расчёту (шифр) | Наименование | Начало | Окончание); на них ссылаются по номеру строки.
--  • object_gsr_items: pos_no (до 50 знаков), work_type (до 300 знаков); пустое — NULL (триггер «кто и когда»);
--  • история (object_gsr_log_write) пишет и их правки;
--  • загрузка из Excel (object_gsr_import) принимает pos_no и work_type; тексты отказов — «ГПР».
-- Права не меняются: читает право «Объекты», правит только администратор, по охвату объектов (20270315).
-- База нового портала — migration/yandex/20270321_object_gpr_positions.sql (те же колонки и функции). Только добавление, повтор безопасен.
-- Откат — migration/rollback/20270321_object_gpr_positions_rollback.sql (функции — как в 20270315, колонки остаются).

BEGIN;

ALTER TABLE public.object_gsr_items ADD COLUMN IF NOT EXISTS pos_no text;
ALTER TABLE public.object_gsr_items ADD COLUMN IF NOT EXISTS work_type text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.object_gsr_items'::regclass AND conname = 'object_gsr_items_pos_no_len') THEN
    ALTER TABLE public.object_gsr_items ADD CONSTRAINT object_gsr_items_pos_no_len CHECK (length(pos_no) <= 50);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.object_gsr_items'::regclass AND conname = 'object_gsr_items_work_type_len') THEN
    ALTER TABLE public.object_gsr_items ADD CONSTRAINT object_gsr_items_work_type_len CHECK (length(work_type) <= 300);
  END IF;
END
$$;
COMMENT ON COLUMN public.object_gsr_items.pos_no IS '№ п/п позиции в графике договора (текст: «1.1», «66»)';
COMMENT ON COLUMN public.object_gsr_items.work_type IS '«Вид работ» графика договора (шифр вида работ, например «06.02»)';
COMMENT ON TABLE public.object_gsr_items IS
  'ГПР объекта (вкладка «ГПР»): позиции графика (группа → позиция → подпозиция), № п/п, вид работ, шифр, сроки заказчика и исходный график. Подрядчики — object_gsr_contractors';

-- ── Триггер «кто и когда»: пустые № п/п и вид работ — NULL ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.object_gsr_items_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent_object uuid;
  v_cur uuid;
  v_depth integer := 1;
  v_height integer := 0;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.object_id IS DISTINCT FROM OLD.object_id THEN
    RAISE EXCEPTION 'object_gsr_object_fixed: позицию не переносят на другой объект' USING ERRCODE = '42501';
  END IF;
  IF NEW.parent_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    SELECT i.object_id INTO v_parent_object FROM public.object_gsr_items i WHERE i.id = NEW.parent_id;
    IF v_parent_object IS NULL THEN
      RAISE EXCEPTION 'object_gsr_parent_missing: группа не найдена' USING ERRCODE = '23503';
    END IF;
    IF v_parent_object <> NEW.object_id THEN
      RAISE EXCEPTION 'object_gsr_parent_object: группа — другого объекта' USING ERRCODE = '42501';
    END IF;
    v_cur := NEW.parent_id;
    WHILE v_cur IS NOT NULL LOOP
      IF v_cur = NEW.id THEN
        RAISE EXCEPTION 'object_gsr_cycle: позицию нельзя вложить в её же подпозицию' USING ERRCODE = '22023';
      END IF;
      v_depth := v_depth + 1;
      IF v_depth > 8 THEN
        RAISE EXCEPTION 'object_gsr_depth: не больше 8 уровней вложенности' USING ERRCODE = '22023';
      END IF;
      SELECT i.parent_id INTO v_cur FROM public.object_gsr_items i WHERE i.id = v_cur;
    END LOOP;
    IF TG_OP = 'UPDATE' THEN
      WITH RECURSIVE sub(id, h) AS (
        SELECT c.id, 1 FROM public.object_gsr_items c WHERE c.parent_id = NEW.id
        UNION ALL
        SELECT c.id, sub.h + 1 FROM public.object_gsr_items c JOIN sub ON c.parent_id = sub.id WHERE sub.h < 8
      )
      SELECT coalesce(max(sub.h), 0) INTO v_height FROM sub;
      IF v_depth + v_height > 8 THEN
        RAISE EXCEPTION 'object_gsr_depth: не больше 8 уровней вложенности' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  NEW.code := nullif(btrim(NEW.code), '');
  NEW.pos_no := nullif(btrim(NEW.pos_no), '');
  NEW.work_type := nullif(btrim(NEW.work_type), '');
  NEW.name := btrim(coalesce(NEW.name, ''));
  NEW.caption := nullif(btrim(NEW.caption), '');
  -- Исходный график: пустой — по срокам заказчика; заданный меняется только явной записью.
  NEW.baseline_start := coalesce(NEW.baseline_start, NEW.customer_start);
  NEW.baseline_end := coalesce(NEW.baseline_end, NEW.customer_end);
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := auth.uid();
    NEW.created_by_name := public.object_gsr_actor_name();
    NEW.created_at := now();
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_by_name := OLD.created_by_name;
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_by_name := public.object_gsr_actor_name();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- ── История: правки № п/п и вида работ тоже ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.object_gsr_log_write() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_any jsonb := coalesce(v_new, v_old);
  v_is_item boolean := TG_TABLE_NAME = 'object_gsr_items';
  v_item uuid;
  v_fields text[];
  v_changes jsonb := '{}'::jsonb;
  v_key text;
  v_item_label text;
  v_ctr_label text;
BEGIN
  IF public.object_gsr_import_on() THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.objects o WHERE o.id = (v_old ->> 'object_id')::uuid) THEN
    RETURN NULL;
  END IF;
  IF v_is_item THEN
    v_item := (v_any ->> 'id')::uuid;
    IF TG_OP = 'DELETE' AND v_old ->> 'parent_id' IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.object_gsr_items i WHERE i.id = (v_old ->> 'parent_id')::uuid) THEN
      RETURN NULL;
    END IF;
    v_fields := ARRAY['pos_no', 'work_type', 'code', 'name', 'caption', 'customer_start', 'customer_end', 'baseline_start', 'baseline_end',
                      'parent_id'];
    v_item_label := left(concat_ws(' ', v_any ->> 'code', v_any ->> 'name'), 300);
  ELSE
    v_item := (v_any ->> 'item_id')::uuid;
    SELECT left(concat_ws(' ', i.code, i.name), 300) INTO v_item_label FROM public.object_gsr_items i WHERE i.id = v_item;
    IF TG_OP = 'DELETE' AND v_item_label IS NULL THEN
      RETURN NULL;
    END IF;
    v_fields := ARRAY['counterparty_id', 'counterparty_name', 'tender_id', 'tender_label', 'start_date', 'end_date', 'note'];
    v_ctr_label := left(concat_ws(' · ', v_any ->> 'counterparty_name', v_any ->> 'tender_label'), 300);
  END IF;
  FOREACH v_key IN ARRAY v_fields LOOP
    IF coalesce(v_old -> v_key, 'null'::jsonb) IS DISTINCT FROM coalesce(v_new -> v_key, 'null'::jsonb) THEN
      v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('old', v_old -> v_key, 'new', v_new -> v_key));
    END IF;
  END LOOP;
  IF v_changes = '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  IF v_changes ? 'parent_id' THEN
    -- Какая группа была и стала — названием: группу могут удалить.
    v_changes := v_changes || jsonb_build_object('_parent', jsonb_build_object(
      'old', (SELECT left(concat_ws(' ', i.code, i.name), 300) FROM public.object_gsr_items i WHERE i.id = (v_old ->> 'parent_id')::uuid),
      'new', (SELECT left(concat_ws(' ', i.code, i.name), 300) FROM public.object_gsr_items i WHERE i.id = (v_new ->> 'parent_id')::uuid)));
  END IF;
  INSERT INTO public.object_gsr_log (object_id, item_id, item_label, contractor_id, contractor_label, entity, action, changes,
                                     changed_by, changed_by_name)
  VALUES ((v_any ->> 'object_id')::uuid, v_item, v_item_label,
          CASE WHEN v_is_item THEN NULL ELSE (v_any ->> 'id')::uuid END, v_ctr_label,
          CASE WHEN v_is_item THEN 'item' ELSE 'contractor' END, lower(TG_OP), v_changes,
          auth.uid(), public.object_gsr_actor_name());
  RETURN NULL;
END
$$;

-- ── Загрузка из Excel: № п/п и вид работ ───────────────────────────────────────────────────────────
-- p_items — [{key, parent_key, pos_no, work_type, code, name, start, end}]; остальное — как в 20270315.
CREATE OR REPLACE FUNCTION public.object_gsr_import(p_object uuid, p_items jsonb, p_source text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_row record;
  v_key text;
  v_parent_key text;
  v_parent uuid;
  v_pos integer;
  v_id uuid;
  v_start date;
  v_end date;
  v_keys text[] := '{}';
  v_ids uuid[] := '{}';
  v_parents uuid[] := '{}';
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'object_gsr_admin: ГПР меняет только администратор' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.objects o WHERE o.id = p_object) THEN
    RAISE EXCEPTION 'Объект не найден' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.psdc_object_in_scope(p_object) THEN
    RAISE EXCEPTION 'Нет доступа к объекту' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'object_gsr_import_items: нужен список от 1 до 2000 позиций' USING ERRCODE = '22023';
  END IF;
  -- Две загрузки одного объекта одновременно: вторая ждёт и видит, что ГПР уже не пуст.
  PERFORM pg_advisory_xact_lock(hashtextextended('object_gsr_import:' || p_object::text, 0));
  IF EXISTS (SELECT 1 FROM public.object_gsr_items i WHERE i.object_id = p_object) THEN
    RAISE EXCEPTION 'object_gsr_not_empty: ГПР объекта уже заполнен — загрузка только в пустой' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('osp.object_gsr_import', 'on', true);
  FOR v_row IN SELECT e.ord::integer AS ord, e.v FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(v, ord) ORDER BY e.ord LOOP
    IF jsonb_typeof(v_row.v) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'object_gsr_import_row: строка % — не позиция', v_row.ord USING ERRCODE = '22023';
    END IF;
    v_key := nullif(btrim(v_row.v ->> 'key'), '');
    IF v_key IS NULL OR v_key = ANY (v_keys) THEN
      RAISE EXCEPTION 'object_gsr_import_key: строка % — ключ пустой или повторяется', v_row.ord USING ERRCODE = '22023';
    END IF;
    v_parent := NULL;
    v_parent_key := nullif(btrim(v_row.v ->> 'parent_key'), '');
    IF v_parent_key IS NOT NULL THEN
      v_pos := array_position(v_keys, v_parent_key);
      IF v_pos IS NULL THEN
        RAISE EXCEPTION 'object_gsr_import_parent: строка % — группа должна идти раньше подпозиции', v_row.ord USING ERRCODE = '22023';
      END IF;
      v_parent := v_ids[v_pos];
    END IF;
    v_start := nullif(btrim(v_row.v ->> 'start'), '')::date;
    v_end := nullif(btrim(v_row.v ->> 'end'), '')::date;
    INSERT INTO public.object_gsr_items (object_id, parent_id, sort_order, pos_no, work_type, code, name, customer_start,
                                         customer_end, baseline_start, baseline_end)
    VALUES (p_object, v_parent, v_row.ord, v_row.v ->> 'pos_no', v_row.v ->> 'work_type', v_row.v ->> 'code',
            coalesce(v_row.v ->> 'name', ''), v_start, v_end, v_start, v_end)
    RETURNING id INTO v_id;
    v_keys := v_keys || v_key;
    v_ids := v_ids || v_id;
    IF v_parent IS NOT NULL AND NOT v_parent = ANY (v_parents) THEN
      v_parents := v_parents || v_parent;
    END IF;
  END LOOP;
  v_count := cardinality(v_ids);

  INSERT INTO public.object_gsr_log (object_id, entity, action, changes, changed_by, changed_by_name)
  VALUES (p_object, 'import', 'import',
          jsonb_build_object('items', v_count, 'groups', cardinality(v_parents), 'source', nullif(btrim(left(p_source, 300)), '')),
          auth.uid(), public.object_gsr_actor_name());
  PERFORM set_config('osp.object_gsr_import', 'off', true);
  RETURN v_count;
END
$$;

-- CREATE OR REPLACE сохраняет выдачи 20270315; повторяем их явно.
REVOKE ALL ON FUNCTION public.object_gsr_import(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.object_gsr_import(uuid, jsonb, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.object_gsr_log_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.object_gsr_items_touch() FROM PUBLIC, anon;

COMMIT;
