-- Выбор файлов и папок с файлами в опубликованном снимке SIGNAL.
-- Старые функции сохранены для совместимости API до его обновления.

CREATE OR REPLACE FUNCTION osp_private.signal_document_target(p_node uuid, p_object uuid, p_generation bigint) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = osp_private, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM osp_private.signal_nodes n
    JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
    WHERE n.node_id = p_node AND n.object_id = p_object AND n.seen_gen = p_generation AND NOT n.deleted
      AND n.parent_id IS NOT NULL
      AND ((n.kind = 'item' AND coalesce(n.item_type, 'File') = 'File')
        OR (n.kind = 'folder'
          AND EXISTS (
            SELECT 1 FROM osp_private.signal_nodes i
            WHERE i.parent_id = n.node_id AND i.source_id = n.source_id AND i.object_id = n.object_id
              AND i.seen_gen = p_generation AND i.kind = 'item' AND NOT i.deleted AND coalesce(i.item_type, 'File') = 'File')
          AND NOT EXISTS (
            SELECT 1 FROM osp_private.signal_nodes f
            WHERE f.parent_id = n.node_id AND f.source_id = n.source_id AND f.object_id = n.object_id
              AND f.seen_gen = p_generation AND f.kind = 'folder'
              AND (cardinality(f.number_keys) > 0 OR f.name ~* '^[[:space:]]*([0-9]+[.)][[:space:]]*)?(ДП|Договор( подряда)?|Контракт)[[:space:]№]+[[:alnum:]./-]*[0-9]'))))
  )
$$;

-- p_q = NULL раскрывает дерево, в остальных случаях ищет по видимому пути и имени.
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
  v_after_path text;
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
    v_after_path := substr(p_after, 1, v_pos - 1);
    v_after_id := substr(p_after, v_pos + 1)::uuid;
  END IF;

  RETURN (
    WITH eligible AS (
      SELECT n.node_id, n.source_id, n.kind, n.name, coalesce(n.object_path, n.name) AS path,
             CASE WHEN p_q IS NULL THEN CASE WHEN n.kind = 'folder' THEN '0' ELSE '1' END ELSE '' END
               || coalesce(n.object_path, n.name) AS sort_key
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
      WHERE v_after_path IS NULL OR (e.sort_key, e.node_id) > (v_after_path, v_after_id)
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

-- Из поиска возвращаются файлы их веток и папки этих файлов. Узлы явных ссылок читаются отдельно.
CREATE OR REPLACE FUNCTION osp_private.signal_match_file_nodes(p_node_ids uuid[], p_keys text[], p_objects uuid[], p_terms text[],
    p_under uuid[], p_limit int) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_gen bigint;
  v_limit int := greatest(1, least(coalesce(p_limit, 500), 2000));
  v_patterns text[];
  v_folders uuid[];
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF cardinality(p_node_ids) > 5000 OR cardinality(p_keys) > 1000 OR cardinality(p_objects) > 1000
      OR cardinality(p_terms) > 200 OR cardinality(p_under) > 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  SELECT generation INTO v_gen FROM osp_private.signal_meta WHERE id = 1;
  SELECT array_agg('%' || osp_private.signal_like_escape(t) || '%') INTO v_patterns
    FROM unnest(p_terms) t WHERE btrim(t) <> '';
  SELECT array_agg(n.node_id) INTO v_folders
    FROM osp_private.signal_nodes n
    JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
    WHERE n.kind = 'folder' AND n.object_id = ANY (p_objects) AND n.seen_gen = v_gen
      AND (n.number_keys && p_keys OR n.name_norm LIKE ANY (v_patterns));

  RETURN (
    WITH page AS (
      SELECT n.node_id, n.parent_id, n.path
      FROM osp_private.signal_nodes n
      JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
      WHERE n.node_id = ANY (p_node_ids)
        OR (n.kind = 'item' AND NOT n.deleted AND coalesce(n.item_type, 'File') = 'File'
          AND n.object_id = ANY (p_objects) AND n.seen_gen = v_gen
          AND (n.number_keys && p_keys OR n.name_norm LIKE ANY (v_patterns)
            OR n.path_ids && v_folders OR n.path_ids && p_under))
      ORDER BY n.path, n.node_id LIMIT v_limit + 1
    ), selected AS (
      SELECT p.* FROM page p ORDER BY p.path, p.node_id LIMIT v_limit
    ), ids AS (
      SELECT x.node_id FROM selected x
      UNION
      SELECT parent.node_id
        FROM selected x JOIN osp_private.signal_nodes n ON n.node_id = x.node_id AND n.kind = 'item'
        JOIN osp_private.signal_nodes parent ON parent.node_id = x.parent_id AND parent.object_id = n.object_id
    )
    SELECT jsonb_build_object('generation', v_gen, 'truncated', (SELECT count(*) FROM page) > v_limit,
      'nodes', (SELECT coalesce(jsonb_agg(osp_private.signal_node_json(n.node_id) || jsonb_build_object(
        'selectable', osp_private.signal_document_target(n.node_id, n.object_id, v_gen)) ORDER BY n.path, n.node_id), '[]'::jsonb)
        FROM ids i JOIN osp_private.signal_nodes n ON n.node_id = i.node_id))
  );
END
$$;

REVOKE EXECUTE ON FUNCTION osp_private.signal_document_target(uuid, uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION osp_private.signal_targets(uuid, text, uuid, text, int) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION osp_private.signal_match_file_nodes(uuid[], text[], uuid[], text[], uuid[], int) FROM PUBLIC;

-- Подтверждение с теми же CAS и журналом, что у signal_confirm, и проверкой цели из снимка.
CREATE OR REPLACE FUNCTION osp_private.signal_confirm_document(p_contract uuid, p_node uuid, p_url text, p_replace boolean, p_alias_text text,
    p_alias_key text, p_fingerprint text, p_expected_link text, p_expected_version bigint, p_key text,
    p_expected_revision bigint DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid;
  v_c public.contracts%ROWTYPE;
  sc osp_private.signal_contracts%ROWTYPE;
  v_url text := osp_private.signal_norm_link(p_url);
  v_old text;
  v_alias text := btrim(coalesce(p_alias_text, ''));
  v_alias_obj uuid;
  v_alias_new boolean := false;
  v_name text;
  v_role text;
  v_rev bigint;
  v_gen bigint;
  v_ver bigint;
  v_res jsonb;
  v_prev_timeout text;
  v_replaced boolean;
  v_keys text[];
  v_path uuid[];
  v_ckey text;
  v_near text[];
  q_rev bigint;
  q_recheck boolean;
  v_q_ok boolean;
BEGIN
  v_uid := osp_private.signal_require('edit');
  IF p_contract IS NULL OR p_node IS NULL OR p_key IS NULL OR btrim(p_key) = '' OR char_length(p_key) > 100
     OR v_url = '' OR char_length(v_url) > 2000 OR p_expected_version IS NULL OR char_length(coalesce(p_expected_link, '')) > 2000
     OR char_length(coalesce(p_fingerprint, '')) > 200
     OR (v_alias <> '' AND (char_length(v_alias) NOT BETWEEN 2 AND 120 OR btrim(coalesce(p_alias_key, '')) = '' OR char_length(p_alias_key) > 200)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  IF NOT osp_private.signal_contract_ok(p_contract) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  SELECT x.last_action_result - 'action' - 'nodeId' INTO v_res FROM osp_private.signal_contracts x
   WHERE x.contract_id = p_contract AND x.last_action_key = p_key AND x.last_action_user = v_uid
     AND x.last_action_result ->> 'action' = 'confirm' AND x.last_action_result ->> 'nodeId' = p_node::text;
  IF v_res IS NOT NULL THEN RETURN v_res; END IF;

  SELECT * INTO v_c FROM public.contracts x WHERE x.id = p_contract AND x.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  INSERT INTO osp_private.signal_contracts (contract_id, state) VALUES (p_contract, 'none') ON CONFLICT (contract_id) DO NOTHING;
  SELECT * INTO sc FROM osp_private.signal_contracts x WHERE x.contract_id = p_contract FOR UPDATE;
  PERFORM 1 FROM osp_private.signal_candidates k WHERE k.contract_id = p_contract FOR UPDATE;
  SELECT q.dirty_revision, q.recheck_only INTO q_rev, q_recheck FROM osp_private.signal_queue q WHERE q.contract_id = p_contract FOR UPDATE;
  IF sc.last_action_key = p_key AND sc.last_action_user = v_uid AND sc.last_action_result ->> 'action' = 'confirm' AND sc.last_action_result ->> 'nodeId' = p_node::text THEN
    RETURN sc.last_action_result - 'action' - 'nodeId';
  END IF;

  IF osp_private.signal_norm_link(v_c.signal_link) <> osp_private.signal_norm_link(p_expected_link) OR sc.state_version <> p_expected_version THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'stale_state';
  END IF;

  IF v_c.object_id IS NULL OR NOT osp_private.signal_node_visible(p_node, p_contract, true) THEN
    -- Папка корня, объекты которого включают объект договора, но граница не размечена — отдельная причина (подсказка админу).
    IF v_c.object_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM osp_private.signal_nodes n
         JOIN osp_private.signal_sources s ON s.id = n.source_id AND s.enabled AND s.ready
         WHERE n.node_id = p_node AND n.kind = 'folder' AND n.object_id IS NULL
           AND EXISTS (SELECT 1 FROM osp_private.signal_bindings b WHERE b.source_id = s.id AND b.node_id IS NULL AND b.object_id = v_c.object_id)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'object_unassigned';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'node_unavailable';
  END IF;

  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1;
  IF NOT osp_private.signal_document_target(p_node, v_c.object_id, v_gen) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'choose_document';
  END IF;

  -- Проверка номера по схеме на ближайшем уровне видимого пути.
  SELECT n.number_keys, n.path_ids INTO v_keys, v_path FROM osp_private.signal_nodes n WHERE n.node_id = p_node;
  IF (SELECT count(DISTINCT k) FROM unnest(v_keys) k) >= 2 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'hard_conflict';
  END IF;
  v_ckey := CASE WHEN v_c.record_type = 'dp' THEN public.contract_number_key(v_c.contract_number) END;
  IF v_ckey IS NOT NULL THEN
    SELECT lv.keys INTO v_near FROM (
      SELECT v_keys AS keys, 0 AS dist
      UNION ALL
      SELECT a.number_keys, cardinality(v_path) - u.ord + 1
        FROM unnest(v_path) WITH ORDINALITY u(id, ord)
        JOIN osp_private.signal_nodes a ON a.node_id = u.id
       WHERE u.ord > coalesce((SELECT max(u2.ord) FROM unnest(v_path) WITH ORDINALITY u2(id, ord)
                                 LEFT JOIN osp_private.signal_nodes a2 ON a2.node_id = u2.id
                                WHERE a2.object_id IS DISTINCT FROM v_c.object_id), 0)
    ) lv WHERE cardinality(lv.keys) > 0 ORDER BY lv.dist LIMIT 1;
    IF v_near IS NOT NULL AND NOT (v_ckey = ANY (v_near)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'hard_conflict';
    END IF;
  END IF;

  v_old := osp_private.signal_norm_link(v_c.signal_link);
  v_replaced := v_old <> '' AND v_old <> v_url;
  IF v_replaced AND NOT coalesce(p_replace, false) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'replace_required';
  END IF;
  -- Строку очереди это решение снимает, если окно её видело (та же ревизия), либо это плановая пересверка; решаем до смены ссылки:
  -- её собственная постановка (триггер) решением человека уже учтена.
  v_q_ok := p_expected_revision IS NULL OR coalesce(q_recheck, false) OR q_rev IS NOT DISTINCT FROM nullif(p_expected_revision, 0);
  IF v_old <> v_url THEN
    UPDATE public.contracts SET signal_link = v_url WHERE id = p_contract;
  END IF;

  IF v_alias <> '' THEN
    IF osp_private.signal_alias_clash(p_alias_key, v_c.object_id) THEN
      RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'alias_taken';
    END IF;
    SELECT a.object_id INTO v_alias_obj FROM osp_private.signal_aliases a WHERE a.alias_key = p_alias_key;
    IF FOUND THEN
      IF v_alias_obj IS DISTINCT FROM v_c.object_id THEN
        RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'alias_taken';
      END IF;
    ELSE
      BEGIN
        INSERT INTO osp_private.signal_aliases (object_id, alias_text, alias_key, created_by)
        VALUES (v_c.object_id, v_alias, p_alias_key, v_uid);
        v_alias_new := true;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'alias_taken';
      END;
    END IF;
  END IF;
  -- Новый синоним — пересчёт договоров этого объекта; если очередь занята, не ждём (следующая публикация поставит всех).
  IF v_alias_new THEN
    v_prev_timeout := current_setting('lock_timeout');
    PERFORM set_config('lock_timeout', '250ms', true);
    BEGIN
      PERFORM osp_private.signal_enqueue_impl(v_c.object_id);
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE WARNING 'signal_enqueue_skipped %', SQLSTATE;
    END;
    PERFORM set_config('lock_timeout', v_prev_timeout, true);
  END IF;

  -- Очередь этого договора считается обработанной: связь поставил человек (смена ссылки выше ставила новую ревизию).
  IF v_q_ok THEN
    DELETE FROM osp_private.signal_queue q WHERE q.contract_id = p_contract RETURNING q.dirty_revision INTO v_rev;
  END IF;
  IF (SELECT m.generation FROM osp_private.signal_meta m WHERE m.id = 1) IS DISTINCT FROM v_gen THEN
    RAISE EXCEPTION USING ERRCODE = 'SG409', MESSAGE = 'stale_state';
  END IF;
  UPDATE osp_private.signal_contracts x
     SET state = 'verified', reason = 'confirmed', node_id = p_node, confirmed_by = v_uid, confirmed_at = now(),
         state_version = x.state_version + 1, fingerprint = nullif(p_fingerprint, ''), checked_gen = v_gen,
         processed_revision = coalesce(v_rev, x.processed_revision), updated_at = now()
   WHERE x.contract_id = p_contract
   RETURNING x.state_version INTO v_ver;
  DELETE FROM osp_private.signal_candidates k WHERE k.contract_id = p_contract AND k.status = 'open';

  SELECT a.o_name, a.o_role INTO v_name, v_role FROM osp_private.signal_actor() a;
  INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
  VALUES (p_contract, 'signal_link', 'signal_link',
          CASE WHEN v_old = '' THEN NULL ELSE jsonb_build_object('url', v_old) END, jsonb_build_object('url', v_url),
          CASE WHEN v_replaced THEN 'Signal: ссылка заменена' ELSE 'Signal: связь подтверждена' END, v_role, v_name);

  v_res := jsonb_build_object('state', 'verified', 'reason', 'confirmed', 'stateVersion', v_ver, 'signalLink', v_url);
  UPDATE osp_private.signal_contracts x
     SET last_action_key = p_key, last_action_user = v_uid,
         last_action_result = v_res || jsonb_build_object('action', 'confirm', 'nodeId', p_node)
   WHERE x.contract_id = p_contract;
  RETURN v_res;
END
$$;
REVOKE EXECUTE ON FUNCTION osp_private.signal_confirm_document(uuid, uuid, text, boolean, text, text, text, text, bigint, text, bigint) FROM PUBLIC;

-- Дневной обход обновляет и папки предложенных файлов.
CREATE OR REPLACE FUNCTION osp_private.signal_document_sources() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_sources jsonb;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  v_sources := osp_private.signal_sources_for_sync('known');
  RETURN jsonb_set(v_sources, '{sources}', coalesce((
    SELECT jsonb_agg(s.root || jsonb_build_object('knownFolderIds', (
      SELECT coalesce(jsonb_agg(f.id ORDER BY f.id), '[]'::jsonb) FROM (
        SELECT x.id::uuid FROM jsonb_array_elements_text(s.root -> 'knownFolderIds') x(id)
        UNION
        SELECT n.parent_id FROM osp_private.signal_candidates k
        JOIN osp_private.signal_nodes n ON n.node_id = k.node_id
        WHERE n.source_id = (s.root ->> 'id')::bigint AND n.kind = 'item' AND n.parent_id IS NOT NULL
          AND NOT n.deleted AND k.status = 'open'
      ) f
    )) ORDER BY (s.root ->> 'id')::bigint)
    FROM jsonb_array_elements(v_sources -> 'sources') s(root)
  ), '[]'::jsonb));
END
$$;

REVOKE EXECUTE ON FUNCTION osp_private.signal_document_sources() FROM PUBLIC;

-- Запустить пересчёт, когда новый API поднимет обработчик очереди.
ALTER TABLE osp_private.signal_meta ADD COLUMN IF NOT EXISTS document_recheck_pending boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION osp_private.signal_enqueue_document_targets() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  UPDATE osp_private.signal_meta SET document_recheck_pending = false WHERE id = 1 AND document_recheck_pending;
  IF FOUND THEN PERFORM osp_private.signal_enqueue_all(); END IF;
END
$$;

REVOKE EXECUTE ON FUNCTION osp_private.signal_enqueue_document_targets() FROM PUBLIC;
