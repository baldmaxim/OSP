-- Э2. Потребители версий вкладки ВОР: снабжение и кабинет — текущие, сравнение — по отдельным версиям,
-- реестр КП/расценок — все реальные предложения (В-доп. 7, решение 2026-12-11).
-- Нужна 20270317_tender_estimate_versions; колонка связи файла аддитивна, существующие КП не меняются.
-- Подрядчику таблица версий не выдаётся, в прежнем пути КП только текущие строки. От старой вкладки,
-- пытающейся записать/стереть историческое КП, защищает триггер. Реестр строится рядом и подменяется,
-- с прежними индексами, условиями доступа и фильтрами источников. Перед применением — проверка, откат
-- только без исторических версий (migration/rollback/20270318_tender_estimate_consumers_rollback.sql).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Не начинать замену представлений, если Э1 или прежний реестр ещё не установлены.
DO $$
BEGIN
  IF to_regclass('public.tender_estimate_versions') IS NULL
     OR to_regprocedure('public.tender_estimate_replace(uuid,text,jsonb,uuid,text,uuid,uuid)') IS NULL
     OR to_regprocedure('public.doc_check_scope()') IS NULL
     OR to_regclass('public.kp_rates_registry_mv') IS NULL
     OR to_regprocedure('public.contractor_kp_item_open(uuid,uuid)') IS NULL
     OR to_regprocedure('public.kp_rates_lookup(text[],text)') IS NULL THEN
    RAISE EXCEPTION 'Сначала примените миграции версий ВОР (20270317), кабинета и реестра КП';
  END IF;
END
$$;

-- Исторический состав — основание настоящего КП; даже обычная правка
-- наименования, единиц или объёма не должна менять основание задним числом.
CREATE OR REPLACE FUNCTION public.tender_estimate_archive_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'Строка прежней версии ВОР не изменяется' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS tender_estimate_archive_guard ON public.tender_estimate_items;
CREATE TRIGGER tender_estimate_archive_guard
  BEFORE UPDATE ON public.tender_estimate_items
  FOR EACH ROW EXECUTE FUNCTION public.tender_estimate_archive_guard();
REVOKE ALL ON FUNCTION public.tender_estimate_archive_guard() FROM PUBLIC, anon, authenticated;

-- 1. Защита КП на границе версии. При записи держим KEY SHARE на строке ВОР: замена ВОР (Э1)
-- берёт FOR UPDATE, поэтому либо КП успело до замены и остаётся на своей версии, либо запись на
-- прежнюю строку отклоняется. Обычное удаление КП и правка цен прежней версии также не допускаются.
-- Каскады удаления тендера/контрагента/позиции работают (при каскаде родитель уже удалён).
CREATE OR REPLACE FUNCTION public.tender_proposal_current_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.id = OLD.tender_id)
    OR NOT EXISTS (SELECT 1 FROM public.counterparties c WHERE c.id = OLD.counterparty_id)
    OR NOT EXISTS (SELECT 1 FROM public.tender_estimate_items i WHERE i.id = OLD.estimate_item_id)
  ) THEN
    RETURN OLD;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    PERFORM 1 FROM public.tender_estimate_items i
      WHERE i.id = OLD.estimate_item_id AND i.superseded_at IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'КП относится к прежней версии ВОР. Обновите страницу; прежнее КП сохранено.'
        USING ERRCODE = '40001', HINT = 'expected_version';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' THEN
    PERFORM 1 FROM public.tender_estimate_items i
      WHERE i.id = NEW.estimate_item_id AND i.tender_id = NEW.tender_id AND i.superseded_at IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Позиция КП не относится к текущему ВОР этого тендера. Обновите страницу.'
        USING ERRCODE = '40001', HINT = 'expected_version';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
DROP TRIGGER IF EXISTS tender_proposal_current_guard ON public.tender_counterparty_proposals;
CREATE TRIGGER tender_proposal_current_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.tender_counterparty_proposals
  FOR EACH ROW EXECUTE FUNCTION public.tender_proposal_current_guard();
REVOKE ALL ON FUNCTION public.tender_proposal_current_guard() FROM PUBLIC, anon, authenticated;

-- 2. Кабинет подрядчика: сохраняем прежние права, ограничиваем текущими строками.
CREATE OR REPLACE FUNCTION public.contractor_kp_item_open(p_tender uuid, p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT public.bid_tender_open(p_tender) AND EXISTS (
    SELECT 1 FROM public.tender_estimate_items i WHERE i.id = p_item AND i.tender_id = p_tender AND i.superseded_at IS NULL)
$$;
DROP POLICY IF EXISTS portal_contractor_select ON public.tender_estimate_items;
CREATE POLICY portal_contractor_select ON public.tender_estimate_items FOR SELECT TO authenticated
  USING (superseded_at IS NULL AND public.is_my_tender(tender_id));
DROP POLICY IF EXISTS portal_contractor_select ON public.tender_counterparty_proposals;
CREATE POLICY portal_contractor_select ON public.tender_counterparty_proposals FOR SELECT TO authenticated
  USING (counterparty_id = (SELECT public.current_counterparty_id())
    AND EXISTS (SELECT 1 FROM public.tender_estimate_items i
                WHERE i.id = tender_counterparty_proposals.estimate_item_id AND i.tender_id = tender_counterparty_proposals.tender_id
                  AND i.superseded_at IS NULL));
DROP POLICY IF EXISTS portal_contractor_delete ON public.tender_counterparty_proposals;
CREATE POLICY portal_contractor_delete ON public.tender_counterparty_proposals FOR DELETE TO authenticated
  USING (counterparty_id = (SELECT public.current_counterparty_id()) AND public.contractor_kp_item_open(tender_id, estimate_item_id));

-- Реализация Э1 без изменения контракта и существующих прав; добавлен общий
-- замок всего тендера ДО замков пары тендер/ВОР и строк. Кабинет заменяет
-- КП на все текущие ВОР сразу, поэтому замка отдельных имён недостаточно.
CREATE OR REPLACE FUNCTION public.tender_estimate_replace(p_tender uuid, p_estimate_name text, p_rows jsonb,
                                                         p_expected_version uuid DEFAULT NULL, p_source text DEFAULT 'manual_import',
                                                         p_release uuid DEFAULT NULL, p_document uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_object uuid;
  v_scope uuid[];
  v_cur public.tender_estimate_versions%ROWTYPE;
  v_kept boolean := false;
  v_kp integer := 0;
  v_seq integer;
  v_new uuid;
  v_rows integer := 0;
  v_now timestamptz := now();
  v_name text;
  v_role text;
  v_desc text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce(public.osp_can('tenders', 'edit'), false) THEN
    RAISE EXCEPTION 'tender_estimate_forbidden: менять ВОР может только сотрудник с правкой раздела «Тендеры»' USING ERRCODE = '42501';
  END IF;
  IF p_estimate_name IS NULL OR btrim(p_estimate_name) = '' OR length(p_estimate_name) > 500 THEN
    RAISE EXCEPTION 'tender_estimate_name: нужно название ВОР (до 500 знаков)' USING ERRCODE = '22023';
  END IF;
  IF p_source IS DISTINCT FROM 'manual_import' OR p_release IS NOT NULL THEN
    RAISE EXCEPTION 'tender_estimate_source: сейчас ВОР загружается только из файла Excel' USING ERRCODE = '22023';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 50000 THEN
    RAISE EXCEPTION 'tender_estimate_rows: нужен список строк ВОР (не больше 50 000)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object') THEN
    RAISE EXCEPTION 'tender_estimate_rows: каждая строка ВОР — объект с полями' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) AS r(row_number integer) WHERE r.row_number IS NULL) THEN
    RAISE EXCEPTION 'tender_estimate_rows: у каждой строки ВОР нужен номер (row_number)' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT r.row_number) <> count(*) FROM jsonb_to_recordset(p_rows) AS r(row_number integer)) THEN
    RAISE EXCEPTION 'tender_estimate_rows: номера строк ВОР повторяются' USING ERRCODE = '22023';
  END IF;
  -- Одна очередь с записью КП: фактический объект проверяем под
  -- блокировкой тендера и строки, до чтения версий/состава и файла.
  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:' || p_tender::text, 0));
  SELECT t.object_id INTO v_object FROM public.tenders t WHERE t.id = p_tender FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Тендер не найден' USING ERRCODE = 'P0002';
  END IF;
  v_scope := public.doc_check_scope();
  IF v_scope IS NOT NULL AND NOT coalesce(v_object = ANY(v_scope), false) THEN
    RAISE EXCEPTION 'tender_estimate_forbidden: нет доступа к объекту тендера' USING ERRCODE = '42501';
  END IF;
  IF p_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.s3_documents d
                                             WHERE d.id = p_document AND d.owner_type = 'tender' AND d.owner_id = p_tender) THEN
    RAISE EXCEPTION 'tender_estimate_document: файл ВОР — не этого тендера' USING ERRCODE = '22023';
  END IF;

  -- Две замены одного ВОР — по очереди: вторая увидит версию первой и получит отказ.
  -- Сначала общий замок (тот же, что у tender_proposal_replace), затем замок имени.
  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate:' || p_tender::text || ':' || p_estimate_name, 0));
  SELECT * INTO v_cur FROM public.tender_estimate_versions v
   WHERE v.tender_id = p_tender AND v.estimate_name = p_estimate_name AND v.superseded_at IS NULL
   FOR UPDATE;
  IF v_cur.id IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'tender_estimate_stale: ВОР «%» уже изменили — обновите страницу и загрузите файл снова', p_estimate_name
      USING ERRCODE = '40001', HINT = 'expected_version';
  END IF;
  -- Удалить ВОР, которого нет, — менять нечего.
  IF v_cur.id IS NULL AND jsonb_array_length(p_rows) = 0 THEN
    RETURN jsonb_build_object('version_id', NULL, 'seq', NULL, 'rows', 0, 'previous_version_id', NULL, 'previous_seq', NULL,
                              'previous_kept', false, 'kp_counterparties', 0);
  END IF;

  PERFORM set_config('osp.estimate_replace', 'on', true);
  IF v_cur.id IS NOT NULL THEN
    -- Строки версии — под замок: КП, которое загружают прямо сейчас (его внешний ключ ждёт строку), будет учтено.
    PERFORM 1 FROM public.tender_estimate_items i WHERE i.version_id = v_cur.id FOR UPDATE;
    SELECT count(DISTINCT p.counterparty_id)::integer INTO v_kp
      FROM public.tender_counterparty_proposals p
      JOIN public.tender_estimate_items i ON i.id = p.estimate_item_id
     WHERE i.version_id = v_cur.id;
    v_kept := v_kp > 0;
    IF v_kept THEN
      UPDATE public.tender_estimate_items SET superseded_at = v_now WHERE version_id = v_cur.id;
      UPDATE public.tender_estimate_versions SET superseded_at = v_now WHERE id = v_cur.id;
    ELSE
      DELETE FROM public.tender_estimate_items WHERE version_id = v_cur.id;
      DELETE FROM public.tender_estimate_versions WHERE id = v_cur.id;
    END IF;
  END IF;

  IF jsonb_array_length(p_rows) > 0 THEN
    v_seq := CASE WHEN v_cur.id IS NOT NULL AND NOT v_kept THEN v_cur.seq
                  ELSE coalesce((SELECT max(v.seq) FROM public.tender_estimate_versions v
                                  WHERE v.tender_id = p_tender AND v.estimate_name = p_estimate_name), 0) + 1 END;
    v_rows := jsonb_array_length(p_rows);
    INSERT INTO public.tender_estimate_versions (tender_id, estimate_name, seq, source, release_id, s3_document_id, rows_count,
                                                 created_by, created_at)
    VALUES (p_tender, p_estimate_name, v_seq, p_source, p_release, p_document, v_rows, v_uid, v_now)
    RETURNING id INTO v_new;
    INSERT INTO public.tender_estimate_items (tender_id, estimate_name, version_id, row_number, code, cost_type, cost_name,
                                              calculation_note, unit, work_volume, material_consumption, is_section,
                                              original_row_number, outline_level)
    SELECT p_tender, p_estimate_name, v_new, r.row_number, r.code, r.cost_type, coalesce(r.cost_name, ''), r.calculation_note,
           r.unit, r.work_volume, r.material_consumption, coalesce(r.is_section, false), r.original_row_number,
           coalesce(r.outline_level, 0)
      FROM jsonb_to_recordset(p_rows) AS r(row_number integer, code text, cost_type text, cost_name text, calculation_note text,
                                           unit text, work_volume numeric, material_consumption numeric, is_section boolean,
                                           original_row_number text, outline_level integer);
  END IF;

  v_desc := format('ВОР «%s»: ', p_estimate_name) || CASE
    WHEN v_new IS NULL AND v_kept THEN format('удалён; версия %s сохранена — на неё есть КП (%s орг.)', v_cur.seq, v_kp)
    WHEN v_new IS NULL THEN format('удалён (%s поз.)', v_cur.rows_count)
    WHEN v_cur.id IS NULL THEN format('загружен, %s поз.', v_rows)
    WHEN v_kept THEN format('загружена версия %s (%s поз.); версия %s сохранена — на неё есть КП (%s орг.)', v_seq, v_rows, v_cur.seq, v_kp)
    ELSE format('состав заменён: %s поз. (было %s)', v_rows, v_cur.rows_count) END;
  SELECT nullif(btrim(ur.full_name), ''), ur.role INTO v_name, v_role FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1;
  INSERT INTO public.tender_audit_log (tender_id, event_type, old_value, new_value, description, changed_by_name, changed_by_role)
  VALUES (p_tender, 'vor_replaced',
          CASE WHEN v_cur.id IS NULL THEN NULL
               ELSE jsonb_build_object('estimate_name', p_estimate_name, 'version_id', v_cur.id, 'seq', v_cur.seq,
                                       'rows', v_cur.rows_count, 'kept', v_kept, 'kp_counterparties', v_kp) END,
          CASE WHEN v_new IS NULL THEN NULL
               ELSE jsonb_build_object('estimate_name', p_estimate_name, 'version_id', v_new, 'seq', v_seq, 'rows', v_rows,
                                       'source', p_source) END,
          v_desc, coalesce(v_name, 'Пользователь'), v_role);

  PERFORM set_config('osp.estimate_replace', 'off', true);
  RETURN jsonb_build_object('version_id', v_new, 'seq', CASE WHEN v_new IS NULL THEN NULL ELSE v_seq END, 'rows', v_rows,
                            'previous_version_id', v_cur.id, 'previous_seq', v_cur.seq, 'previous_kept', v_kept,
                            'kp_counterparties', v_kp);
END
$$;

-- Идентификатор именно той загрузки КП, из которой взялись цены. Файл может
-- сохраниться уже после смены ВОР: время файла не заменяет эту связь.
ALTER TABLE public.tender_counterparty_proposals ADD COLUMN IF NOT EXISTS proposal_group_id uuid;
COMMENT ON COLUMN public.tender_counterparty_proposals.proposal_group_id IS
  'Группа файла той же загрузки КП (NULL у старых строк); связь сохраняется при смене версии ВОР.';
ALTER TABLE public.tender_proposal_files ADD COLUMN IF NOT EXISTS import_source boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS tender_proposal_files_import_source_key
  ON public.tender_proposal_files(proposal_group_id) WHERE import_source;
DO $source$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tender_proposal_files'::regclass
    AND conname = 'tender_proposal_files_import_source_check') THEN
    ALTER TABLE public.tender_proposal_files ADD CONSTRAINT tender_proposal_files_import_source_check
      CHECK (NOT import_source OR (proposal_group_id IS NOT NULL AND file_kind = 'commercial_proposal'));
  END IF;
END
$source$;
COMMENT ON COLUMN public.tender_proposal_files.import_source IS
  'Именно файл импорта цен этой группы КП; последующие файлы/варианты не являются источником цен.';

-- Атомарная замена КП. p_rows = [{i: id позиции ВОР, m: цена материалов, w: цена работ, n?: примечание}].
-- Объёмы и суммы вычисляет БД; состав ожидаемых версий сверяется под общим замком.
-- Сотрудник — только выбранный ВОР; legacy-кабинет Supabase — только все текущие ВОР своего открытого тендера.
CREATE OR REPLACE FUNCTION public.tender_proposal_replace(p_tender uuid, p_counterparty uuid,
  p_estimate_name text, p_expected_versions uuid[], p_rows jsonb, p_proposal_date date DEFAULT NULL,
  p_clear boolean DEFAULT false) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_staff boolean := coalesce(public.osp_can('tenders', 'edit'), false);
  v_object uuid;
  v_scope uuid[];
  v_versions uuid[];
  v_expected uuid[];
  v_group uuid := gen_random_uuid();
  v_prepared jsonb;
  v_rows integer;
  v_participant_status text;
BEGIN
  IF auth.uid() IS NULL OR p_tender IS NULL OR p_counterparty IS NULL THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;
  IF p_clear IS NULL OR (p_clear AND NOT v_staff) THEN
    RAISE EXCEPTION 'Нет права удаления КП' USING ERRCODE = '42501';
  END IF;
  IF v_staff THEN
    IF (NOT p_clear AND (p_estimate_name IS NULL OR p_proposal_date IS NULL))
       OR (p_clear AND p_proposal_date IS NOT NULL) THEN
      RAISE EXCEPTION 'Выберите ВОР и дату КП' USING ERRCODE = '22023';
    END IF;
  ELSE
    -- Только прежний путь Supabase: своё КП на доступный открытый тендер.
    IF p_estimate_name IS NOT NULL OR p_proposal_date IS NOT NULL
       OR p_counterparty IS DISTINCT FROM public.current_counterparty_id()
       OR p_counterparty IS DISTINCT FROM public.osp_counterparty_id()
       OR NOT coalesce(public.is_my_tender(p_tender), false)
       OR NOT coalesce(public.bid_tender_open(p_tender), false) THEN
      RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF p_expected_versions IS NULL OR cardinality(p_expected_versions) = 0
     OR p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Нужны версии и строки КП' USING ERRCODE = '22023';
  END IF;
  v_rows := jsonb_array_length(p_rows);
  IF (p_clear AND v_rows <> 0) OR (NOT p_clear AND (v_rows = 0 OR v_rows > 50000)) THEN
    RAISE EXCEPTION 'Нужен непустой список строк КП (не больше 50 000) или явное удаление КП' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:' || p_tender::text, 0));
  -- Под тем же замком проверяем тендер/участника и блокируем изменение их статуса.
  SELECT t.object_id INTO v_object FROM public.tenders t WHERE t.id = p_tender AND t.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501'; END IF;
  -- Старое право собственного КП подрядчика не связано с охватом
  -- сотрудника. Сотрудник проверяется по фактическому объекту тендера.
  IF v_staff THEN
    v_scope := public.doc_check_scope();
    IF v_scope IS NOT NULL AND NOT coalesce(v_object = ANY(v_scope), false) THEN
      RAISE EXCEPTION 'Нет права загрузки КП на объект тендера' USING ERRCODE = '42501';
    END IF;
  END IF;
  SELECT tc.status::text INTO v_participant_status FROM public.tender_counterparties tc
    WHERE tc.tender_id = p_tender AND tc.counterparty_id = p_counterparty FOR UPDATE;
  IF NOT p_clear AND (v_participant_status IS NULL OR v_participant_status = 'declined') THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;
  IF NOT v_staff AND NOT coalesce(public.bid_tender_open(p_tender), false) THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;

  SELECT array_agg(v.id ORDER BY v.id) INTO v_versions FROM public.tender_estimate_versions v
   WHERE v.tender_id = p_tender AND v.superseded_at IS NULL
     AND (p_estimate_name IS NULL OR v.estimate_name = p_estimate_name);
  SELECT array_agg(e ORDER BY e) INTO v_expected FROM unnest(p_expected_versions) e;
  IF v_versions IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'ВОР уже изменили. Обновите страницу и распознайте КП заново.'
      USING ERRCODE = '40001', HINT = 'expected_version';
  END IF;
  -- FOR SHARE совместим с существующим KEY SHARE триггера КП; не допускает
  -- обычную правку объёмов строки во время расчёта. Э1 ждёт общего замка.
  PERFORM 1 FROM public.tender_estimate_items i WHERE i.tender_id = p_tender
    AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL ORDER BY i.id FOR SHARE;
  IF p_clear THEN
    DELETE FROM public.tender_counterparty_proposals p USING public.tender_estimate_items i
      WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty AND p.estimate_item_id = i.id
        AND i.tender_id = p_tender AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL;
    -- Статус соответствует всем КП, включая сохранённую историю.
    IF NOT EXISTS (SELECT 1 FROM public.tender_counterparty_proposals p
      WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty) THEN
      UPDATE public.tender_counterparties SET status = 'request_sent'
        WHERE tender_id = p_tender AND counterparty_id = p_counterparty;
    END IF;
    RETURN v_group;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object') THEN
    RAISE EXCEPTION 'Некорректная строка КП' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) e
     WHERE jsonb_typeof(e->'i') IS DISTINCT FROM 'string'
        OR jsonb_typeof(e->'m') IS DISTINCT FROM 'number'
        OR jsonb_typeof(e->'w') IS DISTINCT FROM 'number'
        OR (e ? 'n' AND jsonb_typeof(e->'n') NOT IN ('null', 'string'))
        OR (e - ARRAY['i','m','w','n']) <> '{}'::jsonb
  ) THEN RAISE EXCEPTION 'Некорректные поля строки КП' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(DISTINCT r.i) <> v_rows FROM jsonb_to_recordset(p_rows) r(i uuid)) THEN
    RAISE EXCEPTION 'Позиции КП повторяются' USING ERRCODE = '22023';
  END IF;
  -- До удаления проверяем все id, цены и переполнения числовых полей.
  WITH prices AS (
    SELECT r.i, r.m::numeric(15,2) AS m, r.w::numeric(15,2) AS w, r.n
    FROM jsonb_to_recordset(p_rows) r(i uuid, m numeric, w numeric, n text)
  ), totals AS (
    SELECT r.*, (r.m + r.w)::numeric(15,2) AS u,
      round(r.m * coalesce(i.material_consumption, 0), 2)::numeric(15,2) AS tm,
      round(r.w * coalesce(i.work_volume, 0), 2)::numeric(15,2) AS tw
      FROM prices r JOIN public.tender_estimate_items i ON i.id = r.i
      WHERE i.tender_id = p_tender AND i.version_id = ANY(v_versions)
        AND i.superseded_at IS NULL AND NOT coalesce(i.is_section, false)
  )
  SELECT jsonb_agg(jsonb_build_object('i', i, 'm', m, 'w', w, 'n', n, 'u', u,
    'tm', tm, 'tw', tw, 't', (tm + tw)::numeric(15,2))) INTO v_prepared FROM totals;
  IF NOT v_staff AND v_rows <> (
    SELECT count(*) FROM public.tender_estimate_items i WHERE i.tender_id = p_tender
      AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL AND NOT coalesce(i.is_section, false)
  ) THEN RAISE EXCEPTION 'В шаблоне не все позиции текущих ВОР' USING ERRCODE = '22023'; END IF;
  IF coalesce(jsonb_array_length(v_prepared), 0) <> v_rows THEN
    RAISE EXCEPTION 'КП содержит позиции не из выбранной текущей версии ВОР' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.tender_counterparty_proposals p USING public.tender_estimate_items i
   WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty AND p.estimate_item_id = i.id
     AND i.tender_id = p_tender AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL;
  INSERT INTO public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id,
    unit_price_materials, unit_price_works, total_unit_price, total_materials, total_works, total_cost,
    participant_note, proposal_date, proposal_group_id)
  SELECT p_tender, p_counterparty, r.i, r.m, r.w, r.u, r.tm, r.tw, r.t, r.n, p_proposal_date, v_group
   FROM jsonb_to_recordset(v_prepared) r(i uuid, m numeric, w numeric, u numeric, tm numeric, tw numeric, t numeric, n text);
  -- Статус больше не запаздывает относительно конкурентного удаления.
  -- Для подрядчика сохраняем ограничение contractor_set_participation.
  IF v_staff OR v_participant_status <> 'accepted_for_work' THEN
    UPDATE public.tender_counterparties SET status = 'proposal_provided'
      WHERE tender_id = p_tender AND counterparty_id = p_counterparty;
  END IF;
  RETURN v_group;
END
$$;
COMMENT ON FUNCTION public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean) IS
  'Заменяет только разрешённое КП на текущий состав одной транзакцией, с ожидаемыми версиями. Ответ — группа файла загрузки.';
REVOKE ALL ON FUNCTION public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean) TO authenticated, service_role;

-- 3. Реестр всех реальных КП. По одной расценке на ключ в каждой версии ВОР
-- (прежние и текущие не вытесняют друг друга); цены сайта и ручные строки отдельно.
-- Объём берётся только из строки, к которой относится предложение; он служит условием
-- наличия цены, не складывается по версиям.
DROP MATERIALIZED VIEW IF EXISTS public.kp_rates_registry_mv_next;
CREATE MATERIALIZED VIEW public.kp_rates_registry_mv_next AS
WITH kp AS (
  -- КП из файлов: позиция ВОР (estimate_name — какой ВОР) и файл КП, сохранённый вместе с ценами (окно загрузки КП
  -- пишет файл после цен): точная группа, для старых строк без группы — ближайший в пределах версии.
  SELECT p.id AS proposal_id, p.tender_id, p.counterparty_id, p.proposal_date, p.unit_price_materials, p.unit_price_works,
         ei.cost_name, ei.unit, ei.material_consumption, ei.work_volume, v.estimate_name, v.id AS estimate_version_id, v.seq AS estimate_version_seq,
         v.created_at AS estimate_version_created_at, v.superseded_at AS estimate_version_superseded_at,
         t.object_id, t.work_description, o.name AS object_name, c.name AS counterparty_name,
         kf.s3_document_id AS source_doc_id, kf.file_name AS source_doc_name
  FROM public.tender_counterparty_proposals p
  JOIN public.tender_estimate_items ei ON ei.id = p.estimate_item_id
  JOIN public.tender_estimate_versions v ON v.id = ei.version_id
  JOIN public.tenders t ON t.id = p.tender_id
  LEFT JOIN public.objects o ON o.id = t.object_id
  LEFT JOIN public.counterparties c ON c.id = p.counterparty_id
  LEFT JOIN LATERAL (
    SELECT f.s3_document_id, d.file_name
    FROM public.tender_proposal_files f
    JOIN public.s3_documents d ON d.id = f.s3_document_id
    WHERE f.tender_id = p.tender_id AND f.counterparty_id = p.counterparty_id AND f.file_kind = 'commercial_proposal'
      -- Для новой загрузки только отмеченный исходный файл группы, не её варианты.
      -- Старые строки без группы — прежняя эвристика с границами версии.
      AND ((p.proposal_group_id IS NOT NULL AND f.proposal_group_id = p.proposal_group_id AND f.import_source)
        OR (p.proposal_group_id IS NULL
          AND f.created_at >= p.created_at - interval '1 minute' AND f.created_at <= p.created_at + interval '10 minutes'
          AND (v.source = 'legacy' OR f.created_at >= v.created_at)
          AND (v.superseded_at IS NULL OR f.created_at <= v.superseded_at)))
    ORDER BY abs(extract(epoch FROM f.created_at - p.created_at)), f.id
    LIMIT 1
  ) kf ON true
), entries AS (
  SELECT kp.proposal_id, 'material'::text AS item_type, kp.cost_name AS item_name, kp.unit,
         kp.unit_price_materials AS price, kp.tender_id, kp.counterparty_id, kp.proposal_date, kp.object_id,
         kp.work_description AS tender_desc, kp.object_name, kp.counterparty_name,
         'kp'::text AS source_kind, kp.estimate_name, kp.source_doc_id, kp.source_doc_name,
         kp.estimate_version_id, kp.estimate_version_seq, kp.estimate_version_created_at, kp.estimate_version_superseded_at
  FROM kp
  WHERE COALESCE(kp.material_consumption, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_materials, 0::numeric) > 0::numeric
    AND public.kp_norm_name(kp.cost_name) <> ''::text
  UNION ALL
  SELECT kp.proposal_id, 'work'::text, kp.cost_name, kp.unit, kp.unit_price_works, kp.tender_id, kp.counterparty_id,
         kp.proposal_date, kp.object_id, kp.work_description, kp.object_name, kp.counterparty_name,
         'kp'::text, kp.estimate_name, kp.source_doc_id, kp.source_doc_name,
         kp.estimate_version_id, kp.estimate_version_seq, kp.estimate_version_created_at, kp.estimate_version_superseded_at
  FROM kp
  WHERE COALESCE(kp.work_volume, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_works, 0::numeric) > 0::numeric
    AND public.kp_norm_name(kp.cost_name) <> ''::text
  UNION ALL
  -- Цены подрядчиков, введённые в кабинете (tender_bid_rates, 20261102), — только завершённого тендера (20261103).
  SELECT b.id, b.kind, b.name, left(b.unit, 50)::character varying(50), b.price, b.tender_id, b.counterparty_id,
         (b.updated_at AT TIME ZONE 'Europe/Moscow')::date, t.object_id, t.work_description, o.name, c.name,
         'site'::text, NULL::text, NULL::uuid, NULL::text, NULL::uuid, NULL::integer, NULL::timestamptz, NULL::timestamptz
  FROM public.tender_bid_rates b
  JOIN public.tenders t ON t.id = b.tender_id
  LEFT JOIN public.objects o ON o.id = t.object_id
  LEFT JOIN public.counterparties c ON c.id = b.counterparty_id
  WHERE t.status::text = 'Завершен' AND t.deleted_at IS NULL
    AND COALESCE(b.price, 0::numeric) > 0::numeric AND public.kp_norm_name(b.name) <> ''::text
)
SELECT DISTINCT ON (tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)),
                    estimate_version_id)
  md5((((((((tender_id::text || '|'::text) || counterparty_id::text) || '|'::text) || item_type) || '|'::text)
       || public.kp_norm_name(item_name)) || '|'::text) || public.kp_norm_unit(unit::text)
       || coalesce('|vor|' || estimate_version_id::text, '')) AS id,
  item_type, item_name, unit, price, tender_id, counterparty_id, object_id, tender_desc, object_name, counterparty_name, proposal_date,
  source_kind, estimate_name, source_doc_id, source_doc_name,
  estimate_version_id, estimate_version_seq, estimate_version_created_at, estimate_version_superseded_at
FROM entries
ORDER BY tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)),
         estimate_version_id, proposal_date DESC NULLS LAST, proposal_id;

CREATE UNIQUE INDEX kp_rates_mv_next_id ON public.kp_rates_registry_mv_next USING btree (id);
CREATE INDEX kp_rates_mv_next_counterparty ON public.kp_rates_registry_mv_next USING btree (counterparty_id);
CREATE INDEX kp_rates_mv_next_date ON public.kp_rates_registry_mv_next USING btree (proposal_date DESC NULLS LAST);
CREATE INDEX kp_rates_mv_next_name_trgm ON public.kp_rates_registry_mv_next USING gin (item_name gin_trgm_ops);
CREATE INDEX kp_rates_mv_next_object ON public.kp_rates_registry_mv_next USING btree (object_id);
CREATE INDEX kp_rates_mv_next_price ON public.kp_rates_registry_mv_next USING btree (price);
CREATE INDEX kp_rates_mv_next_tender ON public.kp_rates_registry_mv_next USING btree (tender_id);
CREATE INDEX kp_rates_mv_next_type_name ON public.kp_rates_registry_mv_next USING btree (item_type, item_name, id);

-- ── 3. Представления реестра: материализованное + ручные строки, только читателю реестра ───────────
-- Прежние колонки — на своих местах и тех же типов, новые — в конце. Объект ручной строки — свой, иначе объект тендера.
-- Условие «читатель реестра» — над объединением, а не в каждой части: так страница реестра (сортировка по
-- наименованию, по 100 строк) читает материализованное по индексу и сливает с ручными строками (Merge Append); с
-- условием в каждой части планировщик сортировал весь вид расценки (на копии прода 15.10 — 33 мс вместо 1,7 мс).
CREATE OR REPLACE VIEW public.kp_rates_registry AS
 SELECT u.id, u.item_type, u.item_name, u.unit, u.price, u.tender_id, u.counterparty_id, u.object_id, u.tender_desc,
        u.object_name, u.counterparty_name, u.proposal_date, u.source_kind, u.estimate_name, u.source_doc_id,
        u.source_doc_name, u.source_url, u.manual_id, u.note,
        u.estimate_version_id, u.estimate_version_seq, u.estimate_version_created_at, u.estimate_version_superseded_at
   FROM (SELECT r.id, r.item_type, r.item_name, r.unit, r.price, r.tender_id, r.counterparty_id, r.object_id, r.tender_desc,
                r.object_name, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name, r.source_doc_id,
                r.source_doc_name, NULL::text AS source_url, NULL::uuid AS manual_id, NULL::text AS note,
                r.estimate_version_id, r.estimate_version_seq, r.estimate_version_created_at, r.estimate_version_superseded_at
           FROM public.kp_rates_registry_mv_next r
         UNION ALL
         SELECT md5('manual|' || m.id::text), m.item_type, m.item_name, m.unit, m.price, m.tender_id, m.counterparty_id,
                coalesce(m.object_id, t.object_id), t.work_description, o.name, c.name, m.rate_date, 'manual'::text, NULL::text,
                m.s3_document_id, d.file_name, m.doc_url, m.id, m.note, NULL::uuid, NULL::integer, NULL::timestamptz, NULL::timestamptz
           FROM public.kp_manual_rates m
           LEFT JOIN public.tenders t ON t.id = m.tender_id
           LEFT JOIN public.objects o ON o.id = coalesce(m.object_id, t.object_id)
           LEFT JOIN public.counterparties c ON c.id = m.counterparty_id
           LEFT JOIN public.s3_documents d ON d.id = m.s3_document_id) u
  WHERE (SELECT public.osp_registry_reader());
CREATE OR REPLACE VIEW public.kp_rates_registry_filter_counterparties AS
 SELECT DISTINCT x.counterparty_id, c.name AS counterparty_name
   FROM (SELECT r.counterparty_id FROM public.kp_rates_registry_mv_next r
         UNION SELECT m.counterparty_id FROM public.kp_manual_rates m) x
   JOIN public.counterparties c ON c.id = x.counterparty_id
  WHERE x.counterparty_id IS NOT NULL AND (SELECT public.osp_registry_reader());
CREATE OR REPLACE VIEW public.kp_rates_registry_filter_objects AS
 SELECT DISTINCT x.object_id, o.name AS object_name
   FROM (SELECT r.object_id FROM public.kp_rates_registry_mv_next r
         UNION SELECT coalesce(m.object_id, t.object_id) FROM public.kp_manual_rates m LEFT JOIN public.tenders t ON t.id = m.tender_id) x
   JOIN public.objects o ON o.id = x.object_id
  WHERE x.object_id IS NOT NULL AND (SELECT public.osp_registry_reader());
CREATE OR REPLACE VIEW public.kp_rates_registry_filter_tenders AS
 SELECT DISTINCT x.tender_id, x.tender_desc, x.object_id
   FROM (SELECT r.tender_id, r.tender_desc, r.object_id FROM public.kp_rates_registry_mv_next r
         UNION SELECT t.id, t.work_description, t.object_id FROM public.kp_manual_rates m JOIN public.tenders t ON t.id = m.tender_id) x
  WHERE x.tender_id IS NOT NULL AND COALESCE(x.tender_desc, ''::text) <> ''::text AND (SELECT public.osp_registry_reader());
CREATE OR REPLACE VIEW public.kp_rates_registry_units AS
 SELECT DISTINCT x.unit
   FROM (SELECT r.unit FROM public.kp_rates_registry_mv_next r UNION SELECT m.unit FROM public.kp_manual_rates m) x
  WHERE x.unit IS NOT NULL AND x.unit::text <> ''::text AND (SELECT public.osp_registry_reader());

-- Прежнее представление — прочь, новое получает его имя и имена индексов: refresh_rates_registry() обращается к
-- нему по имени (REFRESH … CONCURRENTLY — по уникальному индексу idx_kp_rates_mv_id).
DROP MATERIALIZED VIEW IF EXISTS public.kp_rates_registry_mv;
ALTER MATERIALIZED VIEW public.kp_rates_registry_mv_next RENAME TO kp_rates_registry_mv;
ALTER INDEX public.kp_rates_mv_next_id RENAME TO idx_kp_rates_mv_id;
ALTER INDEX public.kp_rates_mv_next_counterparty RENAME TO idx_kp_rates_mv_counterparty;
ALTER INDEX public.kp_rates_mv_next_date RENAME TO idx_kp_rates_mv_date;
ALTER INDEX public.kp_rates_mv_next_name_trgm RENAME TO idx_kp_rates_mv_name_trgm;
ALTER INDEX public.kp_rates_mv_next_object RENAME TO idx_kp_rates_mv_object;
ALTER INDEX public.kp_rates_mv_next_price RENAME TO idx_kp_rates_mv_price;
ALTER INDEX public.kp_rates_mv_next_tender RENAME TO idx_kp_rates_mv_tender;
ALTER INDEX public.kp_rates_mv_next_type_name RENAME TO idx_kp_rates_mv_type_name;
COMMENT ON MATERIALIZED VIEW public.kp_rates_registry_mv IS 'Реестр расценок из КП подрядчиков (с ВОР и файлом КП) и цен с сайта завершённых тендеров (дедуп по DISTINCT ON внутри версии ВОР). Обновляется refresh_rates_registry()';
COMMENT ON VIEW public.kp_rates_registry IS 'Реестр «Расценки от подрядчиков (КП)»: материализованное представление и расценки, добавленные вручную (kp_manual_rates), — читателю реестра';

-- Права (20261013, Р2d): само представление — только служебному ключу, представления реестра — как были.
REVOKE ALL ON public.kp_rates_registry_mv FROM PUBLIC, anon, authenticated, service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.kp_rates_registry_mv TO service_role;


-- 4. Проверка файла по реестру: тот же доступ, добавляем метаданные версии к источнику.
DROP FUNCTION IF EXISTS public.kp_rates_lookup(text[], text);
CREATE OR REPLACE FUNCTION public.kp_rates_lookup(p_names text[], p_kind text DEFAULT NULL)
  RETURNS TABLE (idx integer, id text, item_type text, item_name text, unit text, price numeric, tender_id uuid,
                 counterparty_id uuid, object_id uuid, tender_desc text, object_name text, counterparty_name text,
                 proposal_date date, source_kind text, estimate_name text, source_doc_id uuid, source_doc_name text,
                 source_url text, manual_id uuid, sim real,
                 estimate_version_id uuid, estimate_version_seq integer,
                 estimate_version_created_at timestamptz, estimate_version_superseded_at timestamptz)
  LANGUAGE plpgsql STABLE
  SET search_path = public, extensions, pg_temp
  SET pg_trgm.similarity_threshold = '0.3'
  SET pg_trgm.word_similarity_threshold = '0.6'
AS $$
DECLARE
  v_n integer := coalesce(array_length(p_names, 1), 0);
  v_name text;
BEGIN
  IF v_n > 300 THEN
    RAISE EXCEPTION 'За один раз — не больше 300 наименований' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('material', 'work') THEN
    RAISE EXCEPTION 'Вид расценки — material или work' USING ERRCODE = '22023';
  END IF;
  FOR i IN 1..v_n LOOP
    v_name := left(btrim(regexp_replace(coalesce(p_names[i], ''), '\s+', ' ', 'g')), 300);
    CONTINUE WHEN char_length(v_name) < 2;
    RETURN QUERY
      SELECT i, r.id, r.item_type, r.item_name, r.unit::text, r.price, r.tender_id, r.counterparty_id, r.object_id,
             r.tender_desc, r.object_name::text, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name,
             r.source_doc_id, r.source_doc_name, r.source_url, r.manual_id,
             greatest(similarity(r.item_name, v_name), word_similarity(v_name, r.item_name) * 0.9)::real,
             r.estimate_version_id, r.estimate_version_seq, r.estimate_version_created_at, r.estimate_version_superseded_at
      FROM public.kp_rates_registry r
      WHERE (r.item_name % v_name OR v_name <% r.item_name)
        AND (p_kind IS NULL OR r.item_type = p_kind)
      ORDER BY 20 DESC, r.proposal_date DESC NULLS LAST, r.id
      LIMIT 60;
  END LOOP;
END
$$;
COMMENT ON FUNCTION public.kp_rates_lookup(text[], text) IS
  'Похожие расценки реестра КП для строк файла (окно «Проверить по файлу»): до 60 на наименование, права вызывающего';
REVOKE ALL ON FUNCTION public.kp_rates_lookup(text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kp_rates_lookup(text[], text) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
