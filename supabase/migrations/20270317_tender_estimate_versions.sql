-- Версии вкладки «ВОР» тендера (tender_estimate_items): повторная загрузка ВОР больше не удаляет КП.
--
-- Было: сохранение ВОР из Excel удаляло все строки этого ВОР (тендер + estimate_name) и вставляло новые, а КП сотрудника
-- (tender_counterparty_proposals.estimate_item_id, ON DELETE CASCADE) уходили вместе со строками — молча. «Удалить ВОР» — то же.
-- Стало (план .local/estimat-live-vor-plan-2026-12-10.md, §7.5, решение владельца 2026-12-10 «версионировать сразу»):
--  • tender_estimate_versions — версия ВОР: тендер, ВОР (estimate_name), номер seq по паре, источник (legacy — строки до этой
--    миграции, manual_import — загрузка из Excel, estimat_release — выпуск EstiMat, этап Э8), число строк, кто и когда,
--    superseded_at — когда версия стала прежней. Текущая версия у пары одна (частичный UNIQUE).
--  • tender_estimate_items: version_id (версия строки, NOT NULL после бэкфилла), superseded_at (NULL — текущая строка; у прежней
--    версии — момент замены), source_item_id / source_material_id (позиция EstiMat, этап Э8; у ручных — NULL). Уникальность
--    (тендер, ВОР, № строки) — только среди текущих строк.
--  • tender_estimate_replace — единственный способ заменить состав ВОР (загрузка из Excel, а с пустым составом — «Удалить ВОР»):
--      — вход и правка «Тендеров» и охват фактического объекта тендера (osp_can и штатная функция охвата),
--        подрядчику — нет; источник пока только manual_import;
--      — p_expected_version — текущая версия, которую видел пользователь (NULL — ВОР ещё нет): другая — отказ 40001 с подсказкой
--        expected_version (по смыслу 409 «уже изменили»), ничего не меняется; две замены одной пары идут по очереди;
--      — на текущую версию нет КП — её строки и сама версия удаляются, как раньше; новая версия получает тот же номер;
--      — КП есть — версия и все её строки получают superseded_at, КП остаются на своих строках с прежними объёмами; новая
--        версия — следующий номер;
--      — новая версия и её строки — в той же транзакции; запись в истории тендера (tender_audit_log, vor_replaced).
--  • Сторож tender_estimate_items_guard: вставка и удаление строк ВОР и смена их тендера, ВОР, версии и отметки — только из
--    функции замены (отметка транзакции osp.estimate_replace), иначе отказ 42501 с подсказкой tender_estimate_replace. Исключение —
--    удаление самого тендера (каскад: строки тендера к этому моменту уже нет). Прежний клиент (удалить + вставить) получает
--    отказ на первом же удалении и ничего не меняет.
--  • Права: таблицу версий читает просмотр «Тендеров» или «Тендеров на материалы» (как строки ВОР), пишет только функция; функцию
--    вызывает вошедший (права проверяет она сама). Решение владельца 2026-12-10 (В-доп. 6): шлюз базы Яндекса открывает таблицу
--    на чтение и функцию, прямую вставку и удаление строк ВОР закрывает.
-- Потребители строк ВОР (снабжение, расценка работ, реестры КП, кабинет) переводятся на текущую версию на этапе Э2 — до него
-- прежние версии видны им как обычные строки; выкладывать вместе с Э2.
--
-- Только добавление и бэкфилл (каждой паре тендер + ВОР — версия legacy № 1 с её строками; строки без ВОР считаются
-- «Основная смета», как в интерфейсе), повтор безопасен. Данные строк, кроме новых столбцов, не меняются (updated_at — тоже).
-- База нового портала — migration/yandex/20270317_tender_estimate_versions.sql (те же объекты и тела функций, права под одну
-- учётку). Проверка: migration/backup/checks/20270317_tender_estimate_versions.sql. Откат:
-- migration/rollback/20270317_tender_estimate_versions_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 0. Что нужно ─────────────────────────────────────────────────────────────────────────────────────
-- Права разделов (osp_can, 20261010), КП и история тендера, столбцы строк ВОР из прежних миграций. Чего-то нет — миграция не
-- применяется вовсе, а не ложится частично.
DO $$
BEGIN
  IF to_regprocedure('public.osp_can(text, text)') IS NULL
     OR to_regprocedure('public.doc_check_scope()') IS NULL
     OR to_regclass('public.tender_counterparty_proposals') IS NULL
     OR to_regclass('public.tender_audit_log') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.tender_estimate_items')
                      AND attname = 'outline_level' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.tender_estimate_items')
                      AND attname = 'original_row_number' AND atttypid = 'text'::regtype AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Версии ВОР требуют osp_can (20261010), штатный охват объектов, КП, истории тендера и столбцов outline_level / original_row_number text у строк ВОР — чего-то нет, миграция не применяется'
      USING ERRCODE = '42883';
  END IF;
END
$$;

-- ── 1. Версии ВОР ────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tender_estimate_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  estimate_name text NOT NULL CHECK (estimate_name <> ''),
  seq integer NOT NULL CHECK (seq > 0),
  source text NOT NULL CHECK (source IN ('legacy', 'manual_import', 'estimat_release')),
  release_id uuid,
  s3_document_id uuid REFERENCES public.s3_documents(id) ON DELETE SET NULL,
  rows_count integer NOT NULL DEFAULT 0 CHECK (rows_count >= 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  UNIQUE (tender_id, estimate_name, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS tender_estimate_versions_current_key
  ON public.tender_estimate_versions (tender_id, estimate_name) WHERE superseded_at IS NULL;
COMMENT ON TABLE public.tender_estimate_versions IS
  'Версии ВОР тендера (вкладка «ВОР»): текущая — superseded_at пусто, одна на тендер и ВОР; прежняя остаётся, если на неё есть КП. Пишет только tender_estimate_replace';
COMMENT ON COLUMN public.tender_estimate_versions.estimate_name IS 'ВОР — как estimate_name строк; строки без ВОР — «Основная смета», как в интерфейсе';
COMMENT ON COLUMN public.tender_estimate_versions.seq IS 'Номер версии у тендера и ВОР: 1, 2, … Замена без КП оставляет номер, с КП — следующий';
COMMENT ON COLUMN public.tender_estimate_versions.source IS 'legacy — строки до версий; manual_import — загрузка из Excel; estimat_release — выпуск EstiMat (этап Э8)';
COMMENT ON COLUMN public.tender_estimate_versions.release_id IS 'Выпуск EstiMat (этап Э8), без внешнего ключа — выпуски в закрытой схеме';
COMMENT ON COLUMN public.tender_estimate_versions.s3_document_id IS 'Файл, из которого загружена версия, если он хранится в портале; загрузка из Excel с компьютера — пусто';
COMMENT ON COLUMN public.tender_estimate_versions.rows_count IS 'Строк в версии (с разделами)';
COMMENT ON COLUMN public.tender_estimate_versions.superseded_at IS 'Когда версия стала прежней (её заменили, а на неё есть КП); пусто — текущая';

-- ── 2. Версия у строки ВОР ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.tender_estimate_items ADD COLUMN IF NOT EXISTS version_id uuid
  REFERENCES public.tender_estimate_versions(id) ON DELETE CASCADE;
ALTER TABLE public.tender_estimate_items ADD COLUMN IF NOT EXISTS superseded_at timestamptz;
ALTER TABLE public.tender_estimate_items ADD COLUMN IF NOT EXISTS source_item_id uuid;
ALTER TABLE public.tender_estimate_items ADD COLUMN IF NOT EXISTS source_material_id uuid;
CREATE INDEX IF NOT EXISTS tender_estimate_items_version_idx ON public.tender_estimate_items (version_id);
COMMENT ON COLUMN public.tender_estimate_items.version_id IS 'Версия ВОР (tender_estimate_versions)';
COMMENT ON COLUMN public.tender_estimate_items.superseded_at IS 'Пусто — строка текущей версии; иначе строка прежней версии (на неё есть КП), как у версии';
COMMENT ON COLUMN public.tender_estimate_items.source_item_id IS 'Работа EstiMat, из выпуска которой строка (этап Э8); у загрузки из Excel — пусто';
COMMENT ON COLUMN public.tender_estimate_items.source_material_id IS 'Материал EstiMat (экземпляр), из выпуска которого строка (этап Э8); у загрузки из Excel — пусто';

-- Сторож до бэкфилла снимается (при повторе он уже есть) и ставится заново в п. 4: бэкфилл пишет только новые столбцы.
DROP TRIGGER IF EXISTS tender_estimate_items_guard ON public.tender_estimate_items;

-- ── 3. Бэкфилл: каждой паре (тендер, ВОР) — версия legacy ────────────────────────────────────────────
-- Первое применение: версий нет, у всех строк version_id пуст → по версии № 1 на пару. Повтор: строк без версии нет — ничего.
-- После отката (сторожа и функции нет, клиент писал по-старому): пустые версии убираются, строки без версии уходят в текущую
-- версию пары, а если её нет — в новую legacy со следующим номером; отметки и число строк сверяются с версиями.
-- «Кто изменил» (updated_at) бэкфилл не трогает: на время записи триггер updated_at выключен.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tender_estimate_items'::regclass
               AND tgname = 'trigger_update_tender_estimate_items_updated_at' AND NOT tgisinternal) THEN
    ALTER TABLE public.tender_estimate_items DISABLE TRIGGER trigger_update_tender_estimate_items_updated_at;
  END IF;

  DELETE FROM public.tender_estimate_versions v
   WHERE NOT EXISTS (SELECT 1 FROM public.tender_estimate_items i WHERE i.version_id = v.id);

  UPDATE public.tender_estimate_items i SET version_id = v.id
    FROM public.tender_estimate_versions v
   WHERE i.version_id IS NULL AND v.superseded_at IS NULL
     AND v.tender_id = i.tender_id AND v.estimate_name = coalesce(nullif(i.estimate_name, ''), 'Основная смета');

  INSERT INTO public.tender_estimate_versions (tender_id, estimate_name, seq, source, rows_count, created_at)
  SELECT g.tender_id, g.name,
         coalesce((SELECT max(v.seq) FROM public.tender_estimate_versions v
                    WHERE v.tender_id = g.tender_id AND v.estimate_name = g.name), 0) + 1,
         'legacy', g.n, g.first_at
    FROM (SELECT i.tender_id, coalesce(nullif(i.estimate_name, ''), 'Основная смета') AS name, count(*)::integer AS n,
                 coalesce(min(i.created_at), now()) AS first_at
            FROM public.tender_estimate_items i WHERE i.version_id IS NULL GROUP BY 1, 2) g;

  UPDATE public.tender_estimate_items i SET version_id = v.id
    FROM public.tender_estimate_versions v
   WHERE i.version_id IS NULL AND v.superseded_at IS NULL
     AND v.tender_id = i.tender_id AND v.estimate_name = coalesce(nullif(i.estimate_name, ''), 'Основная смета');

  UPDATE public.tender_estimate_items i SET superseded_at = v.superseded_at
    FROM public.tender_estimate_versions v
   WHERE i.version_id = v.id AND i.superseded_at IS DISTINCT FROM v.superseded_at;

  UPDATE public.tender_estimate_versions v SET rows_count = c.n
    FROM (SELECT version_id, count(*)::integer AS n FROM public.tender_estimate_items GROUP BY version_id) c
   WHERE c.version_id = v.id AND v.rows_count <> c.n;

  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tender_estimate_items'::regclass
               AND tgname = 'trigger_update_tender_estimate_items_updated_at' AND NOT tgisinternal) THEN
    ALTER TABLE public.tender_estimate_items ENABLE TRIGGER trigger_update_tender_estimate_items_updated_at;
  END IF;
END
$$;
ALTER TABLE public.tender_estimate_items ALTER COLUMN version_id SET NOT NULL;

-- Уникальность номера строки — только среди текущих строк: у прежней версии те же номера.
CREATE UNIQUE INDEX IF NOT EXISTS tender_estimate_items_current_row_key
  ON public.tender_estimate_items (tender_id, estimate_name, row_number) WHERE superseded_at IS NULL;
ALTER TABLE public.tender_estimate_items DROP CONSTRAINT IF EXISTS tender_estimate_items_tender_id_estimate_row_key;

-- ── 4. Сторож строк ВОР ──────────────────────────────────────────────────────────────────────────────
-- С пропуском: тендер ищется и тогда, когда пользователь его не видит (каскад удаления тендера отличается от прямого удаления).
CREATE OR REPLACE FUNCTION public.tender_estimate_items_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF coalesce(current_setting('osp.estimate_replace', true), '') = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.id = OLD.tender_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'tender_estimate_locked: строки ВОР удаляются только заменой или удалением ВОР целиком — обновите страницу'
      USING ERRCODE = '42501', HINT = 'tender_estimate_replace';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'tender_estimate_locked: строки ВОР добавляются только загрузкой ВОР целиком — обновите страницу'
      USING ERRCODE = '42501', HINT = 'tender_estimate_replace';
  END IF;
  IF NEW.tender_id IS DISTINCT FROM OLD.tender_id OR NEW.estimate_name IS DISTINCT FROM OLD.estimate_name
     OR NEW.version_id IS DISTINCT FROM OLD.version_id OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
     OR NEW.source_item_id IS DISTINCT FROM OLD.source_item_id OR NEW.source_material_id IS DISTINCT FROM OLD.source_material_id THEN
    RAISE EXCEPTION 'tender_estimate_locked: тендер, ВОР и версию строки меняет только загрузка ВОР целиком — обновите страницу'
      USING ERRCODE = '42501', HINT = 'tender_estimate_replace';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER tender_estimate_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.tender_estimate_items
  FOR EACH ROW EXECUTE FUNCTION public.tender_estimate_items_guard();

-- ── 5. Замена состава ВОР ────────────────────────────────────────────────────────────────────────────
-- p_rows — строки в порядке документа: [{row_number, code, cost_type, cost_name, calculation_note, unit, work_volume,
-- material_consumption, is_section, original_row_number, outline_level}]; прочие ключи не читаются. Пустой список — «Удалить ВОР».
-- Ответ: {version_id, seq, rows, previous_version_id, previous_seq, previous_kept, kp_counterparties} — version_id пуст, если ВОР
-- удалён; previous_kept — прежняя версия осталась (на неё есть КП от kp_counterparties организаций).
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

-- ── 6. Права ─────────────────────────────────────────────────────────────────────────────────────────
-- Версии читает просмотр «Тендеров» или «Тендеров на материалы» (как строки ВОР в шлюзе); пишет только функция замены.
ALTER TABLE public.tender_estimate_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS estimate_versions_read ON public.tender_estimate_versions;
CREATE POLICY estimate_versions_read ON public.tender_estimate_versions FOR SELECT TO authenticated
  USING ((SELECT public.osp_can('tenders', 'view')) OR (SELECT public.osp_can('tenders_materials', 'view')));

REVOKE ALL ON TABLE public.tender_estimate_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.tender_estimate_versions TO authenticated;
GRANT ALL ON TABLE public.tender_estimate_versions TO service_role;

REVOKE ALL ON FUNCTION public.tender_estimate_items_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_estimate_replace(uuid, text, jsonb, uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tender_estimate_replace(uuid, text, jsonb, uuid, text, uuid, uuid) TO authenticated, service_role;

COMMIT;
