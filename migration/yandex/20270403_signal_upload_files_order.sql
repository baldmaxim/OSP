-- Окно «Загрузка в Signal» как проводник и порядок «как в Signal» (только база Яндекса; в supabase/migrations ничего нет, решение В10).
-- План — .local/plan-ui-wave-cabinet-signal-2026-12-18.md, поток B3; постановка п. 6 и 6.1.
--
--  • 1. osp_private.signal_order_key(text) IMMUTABLE — ключ порядка «по имени, числа как числа»: нижний регистр, «ё» → «е», цепочки
--    цифр без лишних нулей дополняются нулями слева до 20 знаков («2» раньше «10»). Строчные буквы русского алфавита получаются
--    таблицей замен, а не только lower(): порядок не зависит от локали базы. Сравнение ключей — COLLATE "C" (по кодам знаков).
--    Число длиннее 20 цифр сравнивается как строка среди таких же — такие имена в снимке не встречаются.
--    Имя signal_name_key занято (20270228: нормализация названия для сверки с объектом) — та функция не меняется.
--  • 2. osp_private.signal_upload_files(заявка, папка) — файлы одной папки из снимка для окна загрузки: {items:[{name, ext}], more}.
--    Ни пути, ни node_id наружу не выходят; без постраничной выдачи — до 500 файлов, more — есть ещё. Файл — то же правило, что у
--    сверки (signal_document_target, 20270301): kind = 'item' и тип «File» или без типа. Права и граница — как у signal_upload_folders:
--    signal_upload_allowed (редактор, администратор, исполнитель — Р-4, Р-5, Р-7), папка — папка объекта договора заявки, виденная
--    в последнем обходе (иначе SG404).
--  • 3. Порядок во всех шести выдачах дерева Signal — по ключу имени (у выдач по пути — по ключу пути), ничьи — node_id; папки раньше
--    файлов там, где в одной выдаче и те и другие. Функции: signal_upload_folders, signal_targets, signal_folders_search,
--    signal_contract_view, signal_tree, signal_unassigned. Тела — дословно с последних миграций, где они заданы
--    (20270308, 20270301, 20270228); меняются только ключ порядка, сравнение курсора и сам курсор. Подписи, права и контракт строк не меняются.
--    Курсор signal_upload_folders — «k1» + chr(31) + ключ + chr(31) + node_id; курсор прежнего вида — SG422 (клиент перечитывает список с
--    начала). Курсоры остальных пяти — «ключ + chr(31) + node_id» как прежде по форме, ошибки не будет, но прежний курсор («путь + node_id»)
--    сравнивается с новым ключом посимвольно: в окне, открытом до выкладки, следующая страница может повторить или пропустить строки —
--    окно нужно открыть заново.
-- Не меняются: signal_upload_begin / signal_upload_finish, signal_meta.schema_version, список шлюза (allow.json, db-sections.json) и списки
-- подрядчика — функции вызывает только osp-api (учётка подключения), «всем» они не выданы. Хранимого столбца ключа нет: ключ считается
-- в запросе (копии БД для EXPLAIN нет; выдачи — по одной папке или по одному объекту).
-- Повтор безопасен. Проверка — 20270403_signal_upload_files_order.check.sql, для прода — migration/backup/checks/20270403_signal_upload_files_order.sql;
-- откат — migration/rollback/20270403_signal_upload_files_order_rollback.sql (прежние тела, новые функции удаляются).

DO $dep$
BEGIN
  IF to_regprocedure('osp_private.signal_upload_folders(uuid, uuid, text, int)') IS NULL
     OR to_regprocedure('osp_private.signal_upload_allowed(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Нет загрузки файла заявки в SIGNAL: сначала 20270308_signal_upload';
  END IF;
  IF to_regprocedure('osp_private.signal_targets(uuid, text, uuid, text, int)') IS NULL THEN
    RAISE EXCEPTION 'Нет выбора документа SIGNAL: сначала 20270301_signal_document_targets';
  END IF;
  IF to_regprocedure('osp_private.signal_tree(bigint, uuid, text, text, int)') IS NULL
     OR to_regprocedure('osp_private.signal_unassigned(bigint, text, int)') IS NULL
     OR to_regprocedure('osp_private.signal_folders_search(uuid, text, text, int)') IS NULL
     OR to_regprocedure('osp_private.signal_contract_view(uuid, uuid, int)') IS NULL THEN
    RAISE EXCEPTION 'Нет сверки с SIGNAL: сначала 20270228_signal_integration';
  END IF;
END
$dep$;

-- ── 1. Ключ порядка ──────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION osp_private.signal_order_key(p_name text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(string_agg(
           CASE WHEN t.m[1] ~ '^[0-9]' THEN
                  CASE WHEN length(ltrim(t.m[1], '0')) > 20 THEN ltrim(t.m[1], '0')
                       ELSE lpad(ltrim(t.m[1], '0'), 20, '0') END
                ELSE t.m[1] END, '' ORDER BY t.n), '')
    FROM regexp_matches(
           translate(lower(coalesce(p_name, '')), 'ЁёАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'ееабвгдежзийклмнопрстуфхцчшщъыьэюя'),
           '([0-9]+|[^0-9]+)', 'g') WITH ORDINALITY AS t(m, n)
$$;

-- ── 3. Шесть выдач ───────────────────────────────────────────────────────────────────────────────────
-- Папки объекта договора (контракт ответа прежний: только папки; файлы — signal_upload_files). Порядок — по ключу имени (пути),
-- курсор «k1» + ключ + node_id: курсор прежнего вида (путь + node_id) — SG422, клиент читает список с начала.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_folders(p_request uuid, p_parent uuid, p_after text, p_limit int) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_c public.contracts%ROWTYPE;
  v_role text;
  v_gen bigint;
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 100));
  v_after_key text;
  v_after_id uuid;
  v_pos int;
  v_link text;
  v_current jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_request IS NULL OR char_length(coalesce(p_after, '')) > 8100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT * INTO v_c FROM public.contracts c WHERE c.doc_check_request_id = p_request AND c.deleted_at IS NULL ORDER BY c.created_at LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  v_role := osp_private.signal_upload_allowed(v_c.id, p_request);
  IF v_role IS NULL OR v_c.object_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1;
  IF p_parent IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM osp_private.signal_nodes n
       JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
       WHERE n.node_id = p_parent AND n.kind = 'folder' AND NOT n.deleted AND n.object_id = v_c.object_id AND n.seen_gen = v_gen) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  -- Курсор — «k1», chr(31), ключ порядка, chr(31), node_id. Курсор прежнего вида (путь и node_id) — SG422: список читают с начала.
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF v_pos < 4 OR left(p_after, 3) <> ('k1' || chr(31)) OR substr(p_after, v_pos, 1) <> chr(31)
       OR substr(p_after, v_pos + 1) !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_key := substr(p_after, 4, v_pos - 4);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;

  -- Текущая ссылка: путь узла связи, если он в снимке объекта договора (иначе — только «ссылка есть»).
  v_link := osp_private.signal_norm_link(v_c.signal_link);
  IF v_link <> '' THEN
    SELECT jsonb_build_object('path', n.object_path) INTO v_current
      FROM osp_private.signal_contracts sc JOIN osp_private.signal_nodes n ON n.node_id = sc.node_id
     WHERE sc.contract_id = v_c.id AND n.object_id = v_c.object_id;
    v_current := coalesce(v_current, jsonb_build_object('path', NULL));
  END IF;

  RETURN (
    WITH eligible AS (
      SELECT n.node_id, n.source_id, n.name, coalesce(n.object_path, n.name) AS path,
             osp_private.signal_order_key(coalesce(n.object_path, n.name)) COLLATE "C" AS sort_key
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.object_id = v_c.object_id AND n.seen_gen = v_gen AND NOT n.deleted AND n.kind = 'folder'
        AND CASE WHEN p_parent IS NOT NULL THEN n.parent_id = p_parent
                 ELSE NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes p
                                   WHERE p.node_id = n.parent_id AND p.object_id = v_c.object_id AND p.seen_gen = v_gen) END
    ), page AS (
      SELECT e.* FROM eligible e
      WHERE v_after_key IS NULL OR (e.sort_key, e.node_id) > (v_after_key, v_after_id)
      ORDER BY e.sort_key, e.node_id LIMIT v_limit + 1
    ), shown AS (
      SELECT p.* FROM page p ORDER BY p.sort_key, p.node_id LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'role', v_role,
      'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id, 'recordType', v_c.record_type),
      'signalLink', nullif(v_link, ''),
      'current', v_current,
      'generation', v_gen,
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'nodeId', n.node_id, 'name', n.name, 'path', n.path,
        'hasChildren', EXISTS (
          SELECT 1 FROM osp_private.signal_nodes i
          WHERE i.parent_id = n.node_id AND i.source_id = n.source_id AND i.object_id = v_c.object_id AND i.seen_gen = v_gen
            AND NOT i.deleted AND i.kind = 'folder')
      ) ORDER BY n.sort_key, n.node_id), '[]'::jsonb) FROM shown n),
      'next', CASE WHEN (SELECT count(*) FROM page) > v_limit THEN (
        SELECT 'k1' || chr(31) || n.sort_key || chr(31) || n.node_id::text FROM shown n ORDER BY n.sort_key DESC, n.node_id DESC LIMIT 1) END)
  );
END
$$;

-- Выбор документа: порядок — по ключу пути (папки раньше файлов в дереве); курсор — ключ и node_id.
CREATE OR REPLACE FUNCTION osp_private.signal_targets(p_contract uuid, p_q text, p_parent uuid, p_after text, p_limit int) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_object uuid;
  v_gen bigint;
  v_limit int := greatest(1, least(coalesce(p_limit, 50), 100));
  v_pattern text := '%' || osp_private.signal_like_escape(lower(btrim(p_q))) || '%';
  v_after_key text;
  v_after_id uuid;
  v_pos int;
BEGIN
  PERFORM osp_private.signal_require('edit');
  IF NOT osp_private.signal_contract_ok(p_contract) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF char_length(coalesce(p_q, '')) > 100 OR char_length(coalesce(p_after, '')) > 8100
      OR (p_q IS NOT NULL AND p_parent IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT c.object_id INTO v_object FROM public.contracts c WHERE c.id = p_contract;
  SELECT generation INTO v_gen FROM osp_private.signal_meta WHERE id = 1;
  IF p_parent IS NOT NULL AND (NOT osp_private.signal_node_visible(p_parent, p_contract, true)
      OR NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes n WHERE n.node_id = p_parent AND n.kind = 'folder')) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF v_pos < 1 OR substr(p_after, v_pos, 1) <> chr(31)
       OR substr(p_after, v_pos + 1) !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_key := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;

  RETURN (
    WITH eligible AS (
      SELECT n.node_id, n.source_id, n.kind, n.name, coalesce(n.object_path, n.name) AS path,
             CASE WHEN p_q IS NULL THEN CASE WHEN n.kind = 'folder' THEN '0' ELSE '1' END ELSE '' END
               || osp_private.signal_order_key(coalesce(n.object_path, n.name)) COLLATE "C" AS sort_key
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.object_id = v_object AND n.seen_gen = v_gen AND NOT n.deleted
        AND (n.kind = 'folder' OR coalesce(n.item_type, 'File') = 'File')
        AND CASE WHEN p_q IS NOT NULL THEN osp_private.signal_document_target(n.node_id, v_object, v_gen)
                   AND (n.name_norm LIKE v_pattern ESCAPE '\' OR lower(coalesce(n.object_path, n.name)) LIKE v_pattern ESCAPE '\')
                 WHEN p_parent IS NOT NULL THEN n.parent_id = p_parent
                 ELSE n.kind = 'folder' AND NOT EXISTS (
                   SELECT 1 FROM osp_private.signal_nodes p
                   WHERE p.node_id = n.parent_id AND p.object_id = v_object AND p.seen_gen = v_gen)
            END
    ), page AS (
      SELECT e.* FROM eligible e
      WHERE v_after_key IS NULL OR (e.sort_key, e.node_id) > (v_after_key, v_after_id)
      ORDER BY e.sort_key, e.node_id LIMIT v_limit + 1
    ), shown AS (
      SELECT p.* FROM page p ORDER BY p.sort_key, p.node_id LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'nodeId', n.node_id, 'kind', n.kind, 'name', n.name, 'path', n.path,
        'selectable', osp_private.signal_document_target(n.node_id, v_object, v_gen),
        'hasChildren', n.kind = 'folder' AND EXISTS (
          SELECT 1 FROM osp_private.signal_nodes i
          WHERE i.parent_id = n.node_id AND i.source_id = n.source_id AND i.object_id = v_object AND i.seen_gen = v_gen
            AND NOT i.deleted AND (i.kind = 'folder' OR coalesce(i.item_type, 'File') = 'File')),
        'files', (SELECT count(*) FROM osp_private.signal_nodes i
          WHERE i.parent_id = n.node_id AND i.source_id = n.source_id AND i.object_id = v_object AND i.seen_gen = v_gen
            AND i.kind = 'item' AND NOT i.deleted AND coalesce(i.item_type, 'File') = 'File')
      ) ORDER BY n.sort_key, n.node_id), '[]'::jsonb) FROM shown n),
      'next', CASE WHEN (SELECT count(*) FROM page) > v_limit THEN (
        SELECT n.sort_key || chr(31) || n.node_id::text FROM shown n ORDER BY n.sort_key DESC, n.node_id DESC LIMIT 1) END)
  );
END
$$;

-- Поиск папки договора: порядок — по ключу пути; курсор — ключ и node_id.
CREATE OR REPLACE FUNCTION osp_private.signal_folders_search(p_contract uuid, p_q text, p_after text, p_limit int DEFAULT 50) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 50), 100));
  v_q text := btrim(coalesce(p_q, ''));
  v_pat text;
  v_obj uuid;
  v_after_key text;
  v_after_id uuid;
  v_pos int;
  v_items jsonb;
  v_next text;
BEGIN
  PERFORM osp_private.signal_require('edit');
  IF char_length(v_q) > 100 OR char_length(coalesce(p_after, '')) > 8100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  IF NOT osp_private.signal_contract_ok(p_contract) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT c.object_id INTO v_obj FROM public.contracts c WHERE c.id = p_contract;
  IF v_obj IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'next', NULL);
  END IF;
  v_pat := '%' || osp_private.signal_like_escape(lower(v_q)) || '%';
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF v_pos < 1 OR substr(p_after, v_pos, 1) <> chr(31) OR substr(p_after, v_pos + 1) !~ '^[0-9a-f-]{36}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_key := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;
  WITH page AS (
    SELECT coalesce(n.object_path, n.name) AS path, osp_private.signal_order_key(coalesce(n.object_path, n.name)) COLLATE "C" AS k, n.node_id,
           (SELECT count(*) FROM osp_private.signal_nodes i
             WHERE i.parent_id = n.node_id AND i.kind = 'item' AND NOT i.deleted AND i.seen_gen = m.generation) AS files
    FROM osp_private.signal_nodes n
    JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
    CROSS JOIN osp_private.signal_meta m
    WHERE n.kind = 'folder' AND n.object_id = v_obj AND n.seen_gen = m.generation
      AND (v_q = '' OR n.name_norm LIKE v_pat ESCAPE '\' OR lower(coalesce(n.object_path, n.name)) LIKE v_pat ESCAPE '\')
      AND (v_after_key IS NULL OR (osp_private.signal_order_key(coalesce(n.object_path, n.name)) COLLATE "C", n.node_id) > (v_after_key, v_after_id))
    ORDER BY k, n.node_id
    LIMIT v_limit + 1
  ), shown AS (SELECT * FROM page ORDER BY k, node_id LIMIT v_limit)
  SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('nodeId', x.node_id, 'path', x.path, 'files', x.files) ORDER BY x.k, x.node_id), '[]'::jsonb)
            FROM shown x),
         CASE WHEN (SELECT count(*) FROM page) > v_limit
              THEN (SELECT x.k || chr(31) || x.node_id::text FROM shown x ORDER BY x.k DESC, x.node_id DESC LIMIT 1) END
    INTO v_items, v_next;
  RETURN jsonb_build_object('items', v_items, 'next', v_next);
END
$$;

-- Карточка договора: папки раньше файлов, внутри — по ключу имени, ничьи — node_id.
CREATE OR REPLACE FUNCTION osp_private.signal_contract_view(p_contract uuid, p_node uuid DEFAULT NULL, p_limit int DEFAULT 200) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_edit boolean;
  v_limit int := greatest(1, least(coalesce(p_limit, 200), 500));
  v_c public.contracts%ROWTYPE;
  sc osp_private.signal_contracts%ROWTYPE;
  v_rev bigint;
  v_recheck boolean;
  v_linked uuid;
  v_linked_vis boolean := false;
  v_node uuid;
  v_node_json jsonb;
  v_files jsonb;
  v_more boolean := false;
  v_cands jsonb;
  v_gen bigint;
  v_at timestamptz;
  v_ok_at timestamptz;
  v_state text;
  v_reason text;
  v_pending boolean;
BEGIN
  PERFORM osp_private.signal_require('view');
  v_edit := coalesce(public.osp_can('contracts', 'edit'), false);
  IF NOT osp_private.signal_contract_ok(p_contract) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT * INTO v_c FROM public.contracts x WHERE x.id = p_contract;
  SELECT * INTO sc FROM osp_private.signal_contracts x WHERE x.contract_id = p_contract;
  SELECT q.dirty_revision, q.recheck_only INTO v_rev, v_recheck FROM osp_private.signal_queue q WHERE q.contract_id = p_contract;
  SELECT m.generation, m.published_at INTO v_gen, v_at FROM osp_private.signal_meta m WHERE m.id = 1;
  v_linked := sc.node_id;
  v_linked_vis := v_linked IS NOT NULL AND osp_private.signal_node_visible(v_linked, p_contract);

  IF p_node IS NULL THEN
    v_node := CASE WHEN v_linked_vis THEN v_linked END;
  ELSE
    IF NOT v_linked_vis OR NOT osp_private.signal_node_visible(p_node, p_contract)
       OR NOT (p_node = v_linked OR EXISTS (
         SELECT 1 FROM osp_private.signal_nodes n
          WHERE n.node_id = p_node AND v_linked = ANY (n.path_ids)
            AND NOT EXISTS (SELECT 1 FROM unnest(n.path_ids) WITH ORDINALITY u(id, ord)
                              LEFT JOIN osp_private.signal_nodes a ON a.node_id = u.id
                             WHERE u.ord > array_position(n.path_ids, v_linked) AND a.object_id IS DISTINCT FROM v_c.object_id))) THEN
      RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
    END IF;
    v_node := p_node;
  END IF;

  IF v_node IS NOT NULL THEN
    SELECT jsonb_build_object('nodeId', n.node_id, 'projectId', n.project_id, 'kind', n.kind, 'path', coalesce(n.object_path, n.name),
                              'observed', n.seen_gen = v_gen, 'absentNights', n.absent_nights, 'modifiedAt', n.modified_at)
      INTO v_node_json FROM osp_private.signal_nodes n WHERE n.node_id = v_node;
    WITH ch AS (
      SELECT n.node_id, n.kind, n.name, n.version_number, n.modified_at, n.item_type, n.deleted, osp_private.signal_order_key(n.name) COLLATE "C" AS k
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.parent_id = v_node AND n.seen_gen = v_gen AND n.object_id IS NOT NULL AND n.object_id = v_c.object_id
      ORDER BY (n.kind = 'folder') DESC, k, n.node_id LIMIT v_limit + 1
    ), shown AS (SELECT * FROM ch ORDER BY (kind = 'folder') DESC, k, node_id LIMIT v_limit)
    SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('nodeId', x.node_id, 'kind', x.kind, 'name', x.name, 'version', x.version_number,
                                                         'modifiedAt', x.modified_at, 'itemType', x.item_type, 'deleted', x.deleted)
                                      ORDER BY (x.kind = 'folder') DESC, x.k, x.node_id), '[]'::jsonb) FROM shown x),
           (SELECT count(*) FROM ch) > v_limit
      INTO v_files, v_more;
  ELSE
    v_files := '[]'::jsonb;
  END IF;

  IF v_edit THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('nodeId', k.node_id, 'path', coalesce(n.object_path, n.name), 'score', k.score, 'reasons', to_jsonb(k.reasons),
                                                 'flags', to_jsonb(k.flags), 'status', k.status, 'prevStatus', k.prev_status,
                                                 'prevDecidedAt', k.prev_decided_at)
                                  ORDER BY k.score DESC, coalesce(n.object_path, n.name), n.node_id), '[]'::jsonb)
      INTO v_cands
      FROM osp_private.signal_candidates k
      JOIN osp_private.signal_nodes n ON n.node_id = k.node_id
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
     WHERE k.contract_id = p_contract AND k.status = 'open' AND n.object_id IS NOT NULL AND n.object_id = v_c.object_id;
  END IF;

  v_state := sc.state;
  v_reason := sc.reason;
  v_pending := v_rev IS NOT NULL AND (sc.contract_id IS NULL OR (NOT v_recheck AND v_rev > sc.processed_revision));
  IF v_linked IS NOT NULL AND NOT v_linked_vis AND sc.state IN ('verified', 'accepted', 'attention', 'missing', 'conflict') THEN
    v_state := 'unverified';
    v_reason := 'pending';
    v_pending := true;
  END IF;
  IF v_linked_vis THEN
    SELECT s.last_ok_at INTO v_ok_at FROM osp_private.signal_nodes n JOIN osp_private.signal_sources s ON s.id = n.source_id WHERE n.node_id = v_linked;
  END IF;

  RETURN jsonb_build_object(
    'state', v_state, 'reason', v_reason, 'stateVersion', coalesce(sc.state_version, 0), 'signalLink', v_c.signal_link,
    'pending', v_pending, 'revision', v_rev,
    'dataAt', coalesce(v_ok_at, v_at), 'node', v_node_json, 'files', v_files, 'more', v_more, 'canEdit', v_edit)
    || CASE WHEN v_edit THEN jsonb_build_object('candidates', v_cands) ELSE '{}'::jsonb END;
END
$$;

-- Дерево разметки: порядок — по ключу имени (при поиске — пути); курсор — ключ и node_id.
CREATE OR REPLACE FUNCTION osp_private.signal_tree(p_source bigint, p_parent uuid DEFAULT NULL, p_q text DEFAULT NULL, p_after text DEFAULT NULL,
    p_limit int DEFAULT 100) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 200));
  v_q text := btrim(coalesce(p_q, ''));
  v_pat text;
  v_root uuid;
  v_gen bigint;
  v_parent uuid;
  v_after_key text;
  v_after_id uuid;
  v_pos int;
  v_items jsonb;
  v_next text;
BEGIN
  PERFORM osp_private.signal_require('admin');
  IF p_source IS NULL OR char_length(v_q) > 100 OR char_length(coalesce(p_after, '')) > 8100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT s.folder_id INTO v_root FROM osp_private.signal_sources s WHERE s.id = p_source;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1;
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF v_pos < 1 OR substr(p_after, v_pos, 1) <> chr(31) OR substr(p_after, v_pos + 1) !~ '^[0-9a-f-]{36}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_key := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;
  IF v_q = '' THEN
    v_parent := coalesce(p_parent, v_root);
    IF NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes n WHERE n.node_id = v_parent AND n.source_id = p_source AND n.kind = 'folder') THEN
      RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
    END IF;
    WITH page AS (
      SELECT n.node_id, osp_private.signal_order_key(n.name) COLLATE "C" AS k, n.path, n.name, n.depth, n.object_id, n.problem
        FROM osp_private.signal_nodes n
       WHERE n.source_id = p_source AND n.kind = 'folder' AND n.seen_gen = v_gen AND n.parent_id = v_parent
         AND (v_after_key IS NULL OR (osp_private.signal_order_key(n.name) COLLATE "C", n.node_id) > (v_after_key, v_after_id))
       ORDER BY k, n.node_id
       LIMIT v_limit + 1
    ), shown AS (SELECT * FROM page ORDER BY k, node_id LIMIT v_limit)
    SELECT (SELECT coalesce(jsonb_agg(osp_private.signal_tree_item(p_source, v_gen, x.node_id, x.name, x.path, x.depth, x.object_id, x.problem)
                                      ORDER BY x.k, x.node_id), '[]'::jsonb) FROM shown x),
           CASE WHEN (SELECT count(*) FROM page) > v_limit
                THEN (SELECT x.k || chr(31) || x.node_id::text FROM shown x ORDER BY x.k DESC, x.node_id DESC LIMIT 1) END
      INTO v_items, v_next;
  ELSE
    v_pat := '%' || osp_private.signal_like_escape(lower(v_q)) || '%';
    WITH page AS (
      SELECT n.node_id, osp_private.signal_order_key(n.path) COLLATE "C" AS k, n.path, n.name, n.depth, n.object_id, n.problem
        FROM osp_private.signal_nodes n
       WHERE n.source_id = p_source AND n.kind = 'folder' AND n.seen_gen = v_gen
         AND (n.name_norm LIKE v_pat ESCAPE '\' OR lower(n.path) LIKE v_pat ESCAPE '\')
         AND (v_after_key IS NULL OR (osp_private.signal_order_key(n.path) COLLATE "C", n.node_id) > (v_after_key, v_after_id))
       ORDER BY k, n.node_id
       LIMIT v_limit + 1
    ), shown AS (SELECT * FROM page ORDER BY k, node_id LIMIT v_limit)
    SELECT (SELECT coalesce(jsonb_agg(osp_private.signal_tree_item(p_source, v_gen, x.node_id, x.name, x.path, x.depth, x.object_id, x.problem)
                                      ORDER BY x.k, x.node_id), '[]'::jsonb) FROM shown x),
           CASE WHEN (SELECT count(*) FROM page) > v_limit
                THEN (SELECT x.k || chr(31) || x.node_id::text FROM shown x ORDER BY x.k DESC, x.node_id DESC LIMIT 1) END
      INTO v_items, v_next;
  END IF;
  RETURN jsonb_build_object('items', v_items, 'next', v_next);
END
$$;

-- Папки без объекта: порядок — по ключу пути; курсор — ключ и node_id.
CREATE OR REPLACE FUNCTION osp_private.signal_unassigned(p_source bigint, p_after text DEFAULT NULL, p_limit int DEFAULT 50) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 50), 100));
  v_root uuid;
  v_after_key text;
  v_after_id uuid;
  v_pos int;
  v_items jsonb;
  v_next text;
BEGIN
  PERFORM osp_private.signal_require('admin');
  SELECT s.folder_id INTO v_root FROM osp_private.signal_sources s WHERE s.id = p_source;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF coalesce(p_after, '') <> '' THEN
    v_pos := length(p_after) - 36;
    IF char_length(p_after) > 8100 OR v_pos < 1 OR substr(p_after, v_pos, 1) <> chr(31) OR substr(p_after, v_pos + 1) !~ '^[0-9a-f-]{36}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    v_after_key := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;
  WITH page AS (
    SELECT n.node_id, n.path, osp_private.signal_order_key(n.path) COLLATE "C" AS k,
           (SELECT count(*) FROM osp_private.signal_nodes i
             WHERE i.source_id = p_source AND i.kind = 'item' AND NOT i.deleted AND i.seen_gen = m.generation
               AND i.path_ids @> ARRAY[n.node_id]) AS items
    FROM osp_private.signal_nodes n
    LEFT JOIN osp_private.signal_nodes p ON p.node_id = n.parent_id
    CROSS JOIN osp_private.signal_meta m
    WHERE n.source_id = p_source AND n.kind = 'folder' AND n.object_id IS NULL AND n.node_id <> v_root AND n.seen_gen = m.generation
      AND (n.parent_id = v_root OR p.object_id IS NOT NULL)
      AND (v_after_key IS NULL OR (osp_private.signal_order_key(n.path) COLLATE "C", n.node_id) > (v_after_key, v_after_id))
    ORDER BY k, n.node_id
    LIMIT v_limit + 1
  ), shown AS (SELECT * FROM page ORDER BY k, node_id LIMIT v_limit)
  SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('nodeId', x.node_id, 'path', x.path, 'items', x.items) ORDER BY x.k, x.node_id), '[]'::jsonb)
            FROM shown x),
         CASE WHEN (SELECT count(*) FROM page) > v_limit
              THEN (SELECT x.k || chr(31) || x.node_id::text FROM shown x ORDER BY x.k DESC, x.node_id DESC LIMIT 1) END
    INTO v_items, v_next;
  RETURN jsonb_build_object('items', v_items, 'next', v_next);
END
$$;

-- ── 2. Файлы папки для окна загрузки ─────────────────────────────────────────────────────────────────
-- → {items:[{name, ext}], more}; ext — расширение без точки в нижнем регистре («» — нет), по тому же шаблону, что «… (2)» в osp-api.
-- Родитель обязателен: у верхнего уровня объекта (несколько папок без общего родителя в объекте) файлов нет — окно туда не обращается.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_files(p_request uuid, p_parent uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_c public.contracts%ROWTYPE;
  v_role text;
  v_gen bigint;
  v_limit constant int := 500;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_request IS NULL OR p_parent IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT * INTO v_c FROM public.contracts c WHERE c.doc_check_request_id = p_request AND c.deleted_at IS NULL ORDER BY c.created_at LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  v_role := osp_private.signal_upload_allowed(v_c.id, p_request);
  IF v_role IS NULL OR v_c.object_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1;
  IF NOT EXISTS (
       SELECT 1 FROM osp_private.signal_nodes n
       JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
       WHERE n.node_id = p_parent AND n.kind = 'folder' AND NOT n.deleted AND n.object_id = v_c.object_id AND n.seen_gen = v_gen) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;

  RETURN (
    WITH eligible AS (
      SELECT n.node_id, n.name, osp_private.signal_order_key(n.name) COLLATE "C" AS k
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.parent_id = p_parent AND n.object_id = v_c.object_id AND n.seen_gen = v_gen AND NOT n.deleted
        AND n.kind = 'item' AND coalesce(n.item_type, 'File') = 'File'
      ORDER BY k, n.node_id
      LIMIT v_limit + 1
    ), shown AS (
      SELECT e.* FROM eligible e ORDER BY e.k, e.node_id LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'name', x.name, 'ext', coalesce(lower(substring(x.name FROM '\.([^.\s]{1,10})$')), '')) ORDER BY x.k, x.node_id), '[]'::jsonb) FROM shown x),
      'more', (SELECT count(*) FROM eligible) > v_limit)
  );
END
$$;

REVOKE ALL ON FUNCTION osp_private.signal_order_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.signal_upload_files(uuid, uuid) FROM PUBLIC;
