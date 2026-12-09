-- ГСР объекта (график строительных работ) — вкладка «ГСР» карточки объекта (просьба пользователя 09.12.2026, первый
-- объект — «Событие 6.2»): одна диаграмма «заказчик / подрядчик» по позициям. Тело supabase/migrations/20270315_object_gsr.sql:
-- те же таблицы, функции и триггеры, иначе — только права под одну учётку:
--  • правила по строкам включены и действуют на владельца, служебные операции — пропуском;
--  • читает обладатель права «Объекты» (просмотр), правит только администратор (is_admin()); то и другое — только по
--    объектам своего охвата (osp_object_scope(), миграция 20270120);
--  • историю пишут только служебные триггеры и загрузка из Excel, правки и удаления записей нет.
--
-- Таблицы:
--  • object_gsr_items — позиции графика: группа → позиция → подпозиция (parent_id, не глубже 8 уровней), шифр,
--    наименование, подпись; сроки заказчика (customer_*) и исходный (договорной) график (baseline_*), от которого
--    считается «сдвинуто». Начало без окончания — веха. Исходный график ставится при создании и загрузке, пустой —
--    заполняется первой заданной датой заказчика; обычная правка дат его не трогает (меняется только явно);
--  • object_gsr_contractors — линии подрядчиков позиции (несколько на позицию): подрядчик из реестра или названием,
--    тендер этого объекта (слепок «№ N»), сроки, примечание;
--  • object_gsr_log — история: что изменилось (было / стало), кто, когда; удалённые позиции и загрузка из Excel.
-- Загрузка из Excel — object_gsr_import: только администратор, только в пустой ГСР, одной транзакцией; в историю —
-- одна запись «import».
--
-- Требует 20270120_object_scope_files (osp_object_scope, psdc_object_in_scope). Только добавление, повтор безопасен.

-- ── Таблицы ─────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.object_gsr_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.object_gsr_items(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 0,
  code text CHECK (length(code) <= 60),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 2000),
  caption text CHECK (length(caption) <= 2000),
  customer_start date,
  customer_end date,
  baseline_start date,
  baseline_end date,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT object_gsr_items_customer_dates CHECK (customer_end IS NULL OR customer_start IS NULL OR customer_end >= customer_start),
  CONSTRAINT object_gsr_items_not_self CHECK (parent_id IS DISTINCT FROM id)
);
CREATE INDEX IF NOT EXISTS object_gsr_items_object_idx ON public.object_gsr_items (object_id, sort_order);
CREATE INDEX IF NOT EXISTS object_gsr_items_parent_idx ON public.object_gsr_items (parent_id) WHERE parent_id IS NOT NULL;
COMMENT ON TABLE public.object_gsr_items IS
  'ГСР объекта: позиции графика (группа → позиция → подпозиция), сроки заказчика и исходный график. Подрядчики — object_gsr_contractors';

CREATE TABLE IF NOT EXISTS public.object_gsr_contractors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.object_gsr_items(id) ON DELETE CASCADE,
  object_id uuid NOT NULL,
  counterparty_id uuid REFERENCES public.counterparties(id) ON DELETE SET NULL,
  counterparty_name text CHECK (length(counterparty_name) <= 300),
  tender_id uuid REFERENCES public.tenders(id) ON DELETE SET NULL,
  tender_label text CHECK (length(tender_label) <= 300),
  start_date date,
  end_date date,
  note text CHECK (length(note) <= 2000),
  sort_order integer NOT NULL DEFAULT 0,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT object_gsr_contractors_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  CONSTRAINT object_gsr_contractors_target CHECK (counterparty_id IS NOT NULL OR nullif(btrim(counterparty_name), '') IS NOT NULL
    OR tender_id IS NOT NULL OR nullif(btrim(tender_label), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS object_gsr_contractors_item_idx ON public.object_gsr_contractors (item_id, sort_order);
CREATE INDEX IF NOT EXISTS object_gsr_contractors_object_idx ON public.object_gsr_contractors (object_id);
COMMENT ON TABLE public.object_gsr_contractors IS
  'ГСР объекта: линии подрядчиков позиции — подрядчик (реестр или название), тендер этого объекта, сроки, примечание';

-- Запись истории переживает удаление позиции (слепок «шифр + наименование»), но не объекта.
CREATE TABLE IF NOT EXISTS public.object_gsr_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  item_id uuid,
  item_label text,
  contractor_id uuid,
  contractor_label text,
  entity text NOT NULL CHECK (entity IN ('item', 'contractor', 'import')),
  action text NOT NULL CHECK (action IN ('insert', 'update', 'delete', 'import')),
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS object_gsr_log_object_idx ON public.object_gsr_log (object_id, id DESC);
CREATE INDEX IF NOT EXISTS object_gsr_log_item_idx ON public.object_gsr_log (item_id, id DESC) WHERE item_id IS NOT NULL;
COMMENT ON TABLE public.object_gsr_log IS
  'История ГСР объекта: правки позиций и подрядчиков (было / стало, кто, когда), загрузка из Excel. Пишут только триггеры';

-- ── Кто и служебная отметка ─────────────────────────────────────────────────────────────────────────
-- ФИО вошедшего (иначе почта) — слепком в позиции, подрядчике и истории: справочник сотрудников читают не все.
CREATE OR REPLACE FUNCTION public.object_gsr_actor_name() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), ''))
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1
$$;

-- Загрузка из Excel идёт с этой отметкой транзакции (её ставит только object_gsr_import): построчной истории нет.
CREATE OR REPLACE FUNCTION public.object_gsr_import_on() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$ SELECT coalesce(current_setting('osp.object_gsr_import', true), '') = 'on' $$;

-- ── Триггеры ────────────────────────────────────────────────────────────────────────────────────────
-- Позиция: группа — того же объекта, без петель, не глубже 8 уровней (с подпозициями переносимой); объект не меняется;
-- исходный график; кто и когда.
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
DROP TRIGGER IF EXISTS object_gsr_items_touch ON public.object_gsr_items;
CREATE TRIGGER object_gsr_items_touch BEFORE INSERT OR UPDATE ON public.object_gsr_items
  FOR EACH ROW EXECUTE FUNCTION public.object_gsr_items_touch();

-- Подрядчик: объект — от позиции, позиция не меняется; тендер — этого объекта; слепки «№ тендера» и имени подрядчика из
-- справочников; кто и когда. Обнуление ссылки при удалении тендера или контрагента справочники не читает.
CREATE OR REPLACE FUNCTION public.object_gsr_contractors_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_object uuid;
  v_tender_object uuid;
  v_tender_no text;
  v_name text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT i.object_id INTO v_object FROM public.object_gsr_items i WHERE i.id = NEW.item_id;
    IF v_object IS NULL THEN
      RAISE EXCEPTION 'object_gsr_item_missing: позиция ГСР не найдена' USING ERRCODE = '23503';
    END IF;
    NEW.object_id := v_object;
    NEW.created_by := auth.uid();
    NEW.created_by_name := public.object_gsr_actor_name();
    NEW.created_at := now();
  ELSE
    IF NEW.item_id IS DISTINCT FROM OLD.item_id THEN
      RAISE EXCEPTION 'object_gsr_item_fixed: подрядчика не переносят на другую позицию' USING ERRCODE = '42501';
    END IF;
    NEW.object_id := OLD.object_id;
    NEW.created_by := OLD.created_by;
    NEW.created_by_name := OLD.created_by_name;
    NEW.created_at := OLD.created_at;
  END IF;
  IF NEW.tender_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.tender_id IS DISTINCT FROM OLD.tender_id) THEN
    SELECT t.object_id, t.public_tender_number::text INTO v_tender_object, v_tender_no FROM public.tenders t WHERE t.id = NEW.tender_id;
    IF v_tender_object IS DISTINCT FROM NEW.object_id THEN
      RAISE EXCEPTION 'object_gsr_tender_object: тендер — другого объекта' USING ERRCODE = '42501';
    END IF;
    NEW.tender_label := '№ ' || coalesce(v_tender_no, '—');
  END IF;
  IF NEW.counterparty_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id) THEN
    SELECT c.name INTO v_name FROM public.counterparties c WHERE c.id = NEW.counterparty_id;
    NEW.counterparty_name := coalesce(nullif(btrim(v_name), ''), NEW.counterparty_name);
  END IF;
  NEW.counterparty_name := nullif(btrim(NEW.counterparty_name), '');
  NEW.tender_label := nullif(btrim(NEW.tender_label), '');
  NEW.note := nullif(btrim(NEW.note), '');
  NEW.updated_by := auth.uid();
  NEW.updated_by_name := public.object_gsr_actor_name();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS object_gsr_contractors_touch ON public.object_gsr_contractors;
CREATE TRIGGER object_gsr_contractors_touch BEFORE INSERT OR UPDATE ON public.object_gsr_contractors
  FOR EACH ROW EXECUTE FUNCTION public.object_gsr_contractors_touch();

-- История: что изменилось (было / стало), кто, когда. Порядок и служебные поля не пишутся. Удаление вместе с объектом не
-- пишется (история уходит с ним), подпозиции и подрядчики удалённой позиции — тоже: в истории одна запись о ней.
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
    v_fields := ARRAY['code', 'name', 'caption', 'customer_start', 'customer_end', 'baseline_start', 'baseline_end', 'parent_id'];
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
DROP TRIGGER IF EXISTS object_gsr_items_log ON public.object_gsr_items;
CREATE TRIGGER object_gsr_items_log AFTER INSERT OR UPDATE OR DELETE ON public.object_gsr_items
  FOR EACH ROW EXECUTE FUNCTION public.object_gsr_log_write();
DROP TRIGGER IF EXISTS object_gsr_contractors_log ON public.object_gsr_contractors;
CREATE TRIGGER object_gsr_contractors_log AFTER INSERT OR UPDATE OR DELETE ON public.object_gsr_contractors
  FOR EACH ROW EXECUTE FUNCTION public.object_gsr_log_write();

-- ── Загрузка из Excel ───────────────────────────────────────────────────────────────────────────────
-- p_items — позиции в порядке документа: [{key, parent_key, code, name, start, end}], группа раньше подпозиций (разбор
-- и родители — в браузере, utils/objectGsr.js). Только администратор, объект в охвате, ГСР объекта пуст; всё или ничего.
-- Исходный график = датам загрузки. В историю — одна запись «import» (позиций, групп, файл).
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
    RAISE EXCEPTION 'object_gsr_admin: ГСР меняет только администратор' USING ERRCODE = '42501';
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
  -- Две загрузки одного объекта одновременно: вторая ждёт и видит, что ГСР уже не пуст.
  PERFORM pg_advisory_xact_lock(hashtextextended('object_gsr_import:' || p_object::text, 0));
  IF EXISTS (SELECT 1 FROM public.object_gsr_items i WHERE i.object_id = p_object) THEN
    RAISE EXCEPTION 'object_gsr_not_empty: ГСР объекта уже заполнен — загрузка только в пустой' USING ERRCODE = 'P0001';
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
    INSERT INTO public.object_gsr_items (object_id, parent_id, sort_order, code, name, customer_start, customer_end,
                                         baseline_start, baseline_end)
    VALUES (p_object, v_parent, v_row.ord, v_row.v ->> 'code', coalesce(v_row.v ->> 'name', ''), v_start, v_end, v_start, v_end)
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
-- osp:allow rpc object_gsr_import authenticated

-- ── Права под одну учётку ────────────────────────────────────────────────────────────────────────────
-- Читает право «Объекты» (просмотр, у администратора — всегда), пишет только администратор; по объектам своего охвата.
DO $$
DECLARE
  v_table text;
  v_scope constant text := '((SELECT public.osp_object_scope()) IS NULL OR object_id = ANY ((SELECT public.osp_object_scope())::uuid[]))';
  v_read constant text := '(SELECT public.osp_can(''objects'', ''view'')) AND ' || v_scope;
  v_edit constant text := '(SELECT public.is_admin()) AND ' || v_scope;
  v_wrap constant text := 'CASE WHEN (SELECT osp_private.bypass()) THEN true ELSE ((SELECT osp_private.role_in(''authenticated'')) AND (%s)) END';
BEGIN
  FOREACH v_table IN ARRAY ARRAY['object_gsr_items', 'object_gsr_contractors', 'object_gsr_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON public.%I', v_table);
    EXECUTE format('CREATE POLICY osp_internal ON public.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))', v_table);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_read', v_table);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO PUBLIC USING (%s)', v_table || '_read', v_table, format(v_wrap, v_read));
    INSERT INTO osp_meta.policy_roles VALUES ('public', v_table, v_table || '_read', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
    IF v_table = 'object_gsr_log' THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_insert', v_table);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO PUBLIC WITH CHECK (%s)', v_table || '_insert', v_table, format(v_wrap, v_edit));
    INSERT INTO osp_meta.policy_roles VALUES ('public', v_table, v_table || '_insert', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_update', v_table);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO PUBLIC USING (%s) WITH CHECK (%s)', v_table || '_update', v_table,
      format(v_wrap, v_edit), format(v_wrap, v_edit));
    INSERT INTO osp_meta.policy_roles VALUES ('public', v_table, v_table || '_update', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_delete', v_table);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO PUBLIC USING (%s)', v_table || '_delete', v_table, format(v_wrap, v_edit));
    INSERT INTO osp_meta.policy_roles VALUES ('public', v_table, v_table || '_delete', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
  END LOOP;
END
$$;
-- osp:allow table object_gsr_items authenticated=select,insert,update,delete
-- osp:allow table object_gsr_contractors authenticated=select,insert,update,delete
-- osp:allow table object_gsr_log authenticated=select
