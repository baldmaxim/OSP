-- Загрузка файла заявки в SIGNAL: привязка к договору — по отметке (только база Яндекса; 02.12.2026, решение владельца).
-- Из окна заявки грузят и основной документ, и заявления, и приложения; ссылку договора должен менять только основной.
--  • signal_upload_finish: итог 'done' — как прежде (снимок, CAS ссылки, «История», очередь, кандидаты, состояние); новый итог
--    'uploaded' — без привязки: узлы цепочки и файла в опубликованный снимок, журнал; ссылка, состояние сверки, кандидаты, очередь и
--    «История» договора не меняются, договор блокируется только на чтение. Подпись функции прежняя; в теле — метка link-choice:1,
--    по ней osp-api включает отметку в окне (createSignalCapability, uploadLinkChoice). 'released' — без изменений.
--  • журнал signal_uploads: статус 'uploaded' — «загружен без привязки по выбору человека» (не путать с uploaded_not_linked —
--    «ссылку сменил другой за время загрузки»).
-- Нужна 20270308_signal_upload. Повтор безопасен. Проверка — 20270312_signal_upload_link_choice.check.sql, для прода —
-- migration/backup/checks/20270312_signal_upload_link_choice.sql; откат — migration/rollback/20270312_signal_upload_link_choice_rollback.sql
-- (прежняя функция; статус 'uploaded' в проверке остаётся, если такие строки уже есть).

DO $dep$
BEGIN
  IF to_regprocedure('osp_private.signal_upload_finish(text, text, jsonb)') IS NULL OR to_regclass('osp_private.signal_uploads') IS NULL THEN
    RAISE EXCEPTION 'Нет загрузки файла заявки в SIGNAL: сначала 20270308_signal_upload';
  END IF;
END
$dep$;

ALTER TABLE osp_private.signal_uploads DROP CONSTRAINT IF EXISTS signal_uploads_status_check;
ALTER TABLE osp_private.signal_uploads ADD CONSTRAINT signal_uploads_status_check
  CHECK (status IN ('open', 'linked', 'uploaded_not_linked', 'uploaded'));

-- p_outcome = 'released': {step, error, chain?, itemId?, versionId?} — только журнал своего ключа.
-- p_outcome = 'done' | 'uploaded': {itemId, folderId, versionId?, url, chain, fingerprint, verdict:{state, reason}?, nodes:[…]} — узлы сверху
--   вниз, последний — файл. → итог: {status:'linked'|'uploaded_not_linked'|'uploaded', …}.
CREATE OR REPLACE FUNCTION osp_private.signal_upload_finish(p_key text, p_outcome text, p_payload jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  u osp_private.signal_uploads%ROWTYPE;
  v_c public.contracts%ROWTYPE;
  sc osp_private.signal_contracts%ROWTYPE;
  p osp_private.signal_nodes%ROWTYPE;
  a osp_private.signal_nodes%ROWTYPE;
  r jsonb;
  v_gen bigint;
  v_item uuid;
  v_folder uuid;
  v_version uuid;
  v_url text;
  v_old text;
  v_chain jsonb;
  v_nodes jsonb;
  v_node uuid;
  v_kind text;
  v_name text;
  v_keys text[];
  v_features jsonb;
  v_conflict text;
  q_rev bigint;
  q_recheck boolean;
  v_q_ok boolean;
  v_rev bigint;
  v_ver bigint;
  v_role text;
  v_actor text;
  v_desc text;
  v_res jsonb;
  v_n int := 0;
  v_link boolean;
BEGIN
  -- link-choice:1 (метка версии для osp-api: итог «uploaded» — без привязки к договору; 20270312_signal_upload_link_choice)
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  IF p_key IS NULL OR char_length(p_key) NOT BETWEEN 1 AND 100 OR jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;

  -- Конец попытки без итога: только журнал своего ключа (без блокировок договора, снимка и состояния).
  IF p_outcome = 'released' THEN
    v_chain := p_payload -> 'chain';
    IF v_chain IS NOT NULL AND (jsonb_typeof(v_chain) <> 'array' OR jsonb_array_length(v_chain) > 5) THEN v_chain := NULL; END IF;
    UPDATE osp_private.signal_uploads x
       SET claimed_until = least(x.claimed_until, now()),
           step = CASE WHEN p_payload ->> 'step' IN ('check', 'folders', 'upload', 'link') THEN p_payload ->> 'step' ELSE x.step END,
           error = CASE WHEN p_payload ->> 'error' ~ '^[A-Za-z0-9_]{1,40}$' THEN p_payload ->> 'error' ELSE 'internal' END,
           chain = coalesce(v_chain, x.chain),
           item_id = coalesce(CASE WHEN p_payload ->> 'itemId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (p_payload ->> 'itemId')::uuid END, x.item_id),
           version_id = coalesce(CASE WHEN p_payload ->> 'versionId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (p_payload ->> 'versionId')::uuid END, x.version_id),
           updated_at = now()
     WHERE x.key = p_key AND x.author_id = v_uid AND x.status = 'open';
    RETURN jsonb_build_object('released', FOUND);
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('done', 'uploaded') THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  v_link := p_outcome = 'done';

  SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key AND x.author_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
  END IF;
  IF u.status <> 'open' THEN
    RETURN u.result;
  END IF;
  IF osp_private.signal_upload_allowed(u.contract_id, u.request_id) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SG403', MESSAGE = 'forbidden';
  END IF;
  BEGIN
    v_item := (p_payload ->> 'itemId')::uuid;
    v_folder := (p_payload ->> 'folderId')::uuid;
    v_version := nullif(p_payload ->> 'versionId', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END;
  v_url := osp_private.signal_norm_link(p_payload ->> 'url');
  v_chain := coalesce(p_payload -> 'chain', '[]'::jsonb);
  v_nodes := coalesce(p_payload -> 'nodes', '[]'::jsonb);
  IF v_item IS NULL OR v_folder IS NULL OR v_url = '' OR char_length(v_url) > 2000 OR char_length(coalesce(p_payload ->> 'fingerprint', '')) > 200
     OR jsonb_typeof(v_chain) <> 'array' OR jsonb_array_length(v_chain) > 5
     OR jsonb_typeof(v_nodes) <> 'array' OR jsonb_array_length(v_nodes) > 6 THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;
  IF p_payload #>> '{verdict,state}' = 'conflict' THEN
    v_conflict := p_payload #>> '{verdict,reason}';
    IF v_conflict IS NULL OR v_conflict !~ '^[a-z_]{1,40}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
  END IF;

  -- Порядок блокировок: снимок (публикация ждёт), договор, состояние, кандидаты, очередь; затем строка журнала. Без привязки —
  -- снимок и договор на чтение (FOR SHARE): ссылка, состояние, кандидаты и очередь не меняются.
  SELECT m.generation INTO v_gen FROM osp_private.signal_meta m WHERE m.id = 1 FOR SHARE;
  IF v_link THEN
    SELECT * INTO v_c FROM public.contracts x WHERE x.id = u.contract_id AND x.deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
    END IF;
    INSERT INTO osp_private.signal_contracts (contract_id, state) VALUES (v_c.id, 'none') ON CONFLICT (contract_id) DO NOTHING;
    SELECT * INTO sc FROM osp_private.signal_contracts x WHERE x.contract_id = v_c.id FOR UPDATE;
    PERFORM 1 FROM osp_private.signal_candidates k WHERE k.contract_id = v_c.id FOR UPDATE;
    SELECT q.dirty_revision, q.recheck_only INTO q_rev, q_recheck FROM osp_private.signal_queue q WHERE q.contract_id = v_c.id FOR UPDATE;
  ELSE
    SELECT * INTO v_c FROM public.contracts x WHERE x.id = u.contract_id AND x.deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SG404', MESSAGE = 'not_found';
    END IF;
  END IF;
  SELECT * INTO u FROM osp_private.signal_uploads x WHERE x.key = p_key FOR UPDATE;
  IF u.status <> 'open' THEN
    RETURN u.result;
  END IF;

  -- Снимок: узлы цепочки и файл — внутри поддерева родителя загрузки, того же корня и объекта договора. Поля пути, предков, глубины,
  -- объекта и пути от границы считает база от родителя; имя, номера и признаки — osp-api (prepareNode, как обход).
  SELECT * INTO p FROM osp_private.signal_nodes n WHERE n.node_id = u.parent_node_id;
  IF NOT FOUND OR p.kind <> 'folder' OR p.object_id IS DISTINCT FROM v_c.object_id THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'node_unavailable';
  END IF;
  FOR r IN SELECT e FROM jsonb_array_elements(v_nodes) e LOOP
    v_n := v_n + 1;
    BEGIN
      v_node := (r ->> 'nodeId')::uuid;
      SELECT * INTO a FROM osp_private.signal_nodes n WHERE n.node_id = (r ->> 'parentId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END;
    v_kind := r ->> 'kind';
    v_name := r ->> 'name';
    v_keys := osp_private.signal_jsonb_texts(r -> 'numberKeys');
    v_features := CASE WHEN jsonb_typeof(r -> 'features') = 'object' THEN r -> 'features' ELSE '{}'::jsonb END;
    IF v_node IS NULL OR a.node_id IS NULL OR a.kind <> 'folder' OR a.source_id <> p.source_id OR a.object_id IS DISTINCT FROM v_c.object_id
       OR NOT (a.node_id = p.node_id OR p.node_id = ANY (a.path_ids))
       OR v_kind NOT IN ('folder', 'item') OR (v_kind = 'item') <> (v_n = jsonb_array_length(v_nodes))
       OR (v_kind = 'item' AND (v_node <> v_item OR a.node_id <> v_folder))
       OR char_length(coalesce(v_name, '')) NOT BETWEEN 1 AND 255 THEN
      RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
    END IF;
    INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, object_id, object_path,
                                          modified_at, item_type, version_number, deleted, number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
    VALUES (v_node, a.project_id, a.source_id, v_kind, a.node_id, v_name, left(a.path || ' / ' || v_name, 8000), a.path_ids || a.node_id, a.depth + 1,
            a.object_id, left(coalesce(a.object_path, a.name) || ' / ' || v_name, 8000), now(),
            CASE WHEN v_kind = 'item' THEN 'File' END, CASE WHEN v_kind = 'item' THEN 1 END, false,
            v_keys, left(coalesce(r ->> 'nameNorm', ''), 1000), v_features, v_gen, v_gen, 0)
    ON CONFLICT (node_id) DO NOTHING;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM osp_private.signal_nodes n WHERE n.node_id = v_item AND n.kind = 'item' AND n.object_id = v_c.object_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SG422', MESSAGE = 'invalid';
  END IF;

  -- Без привязки (отметка «Привязать к договору» снята): файл в снимке, договор не тронут.
  IF NOT v_link THEN
    v_res := jsonb_build_object('status', 'uploaded', 'itemId', v_item, 'folderId', v_folder, 'url', v_url,
      'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id), 'conflict', NULL);
    UPDATE osp_private.signal_uploads x
       SET status = 'uploaded', item_id = v_item, folder_id = v_folder, version_id = coalesce(v_version, x.version_id), chain = v_chain,
           result = v_res, step = 'link', error = NULL, finished_at = now(), claimed_until = now(), updated_at = now()
     WHERE x.key = p_key;
    RETURN v_res;
  END IF;

  -- CAS ссылки по прежней ссылке из begin (К-9): сменилась — файл загружен, но не привязан.
  v_old := osp_private.signal_norm_link(v_c.signal_link);
  IF v_old <> u.prev_link THEN
    v_res := jsonb_build_object('status', 'uploaded_not_linked', 'itemId', v_item, 'folderId', v_folder, 'url', v_url,
      'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id), 'state', sc.state, 'reason', sc.reason, 'conflict', NULL);
    UPDATE osp_private.signal_uploads x
       SET status = 'uploaded_not_linked', item_id = v_item, folder_id = v_folder, version_id = coalesce(v_version, x.version_id), chain = v_chain,
           result = v_res, step = 'link', error = NULL, finished_at = now(), claimed_until = now(), updated_at = now()
     WHERE x.key = p_key;
    RETURN v_res;
  END IF;

  -- Очередь снимается, если её строка не новее begin или это плановая пересверка; решение — до смены ссылки (её постановка учтена).
  v_q_ok := coalesce(q_recheck, false) OR q_rev IS NOT DISTINCT FROM u.queue_revision;
  IF v_old <> v_url THEN
    UPDATE public.contracts SET signal_link = v_url WHERE id = v_c.id;
  END IF;
  IF v_q_ok THEN
    DELETE FROM osp_private.signal_queue q WHERE q.contract_id = v_c.id RETURNING q.dirty_revision INTO v_rev;
  END IF;
  UPDATE osp_private.signal_contracts x
     SET state = CASE WHEN v_conflict IS NULL THEN 'verified' ELSE 'conflict' END, reason = coalesce(v_conflict, 'confirmed'),
         node_id = v_item, confirmed_by = v_uid, confirmed_at = now(), state_version = x.state_version + 1,
         fingerprint = nullif(p_payload ->> 'fingerprint', ''), checked_gen = v_gen,
         processed_revision = coalesce(v_rev, x.processed_revision), updated_at = now()
   WHERE x.contract_id = v_c.id
   RETURNING x.state_version INTO v_ver;
  DELETE FROM osp_private.signal_candidates k WHERE k.contract_id = v_c.id AND k.status = 'open';

  SELECT ac.o_name, ac.o_role INTO v_actor, v_role FROM osp_private.signal_actor() ac;
  v_desc := CASE WHEN v_old <> '' AND v_old <> v_url THEN 'Signal: файл загружен из заявки, ссылка заменена'
                 ELSE 'Signal: файл загружен из заявки и привязан' END
            || CASE WHEN v_conflict IS NOT NULL THEN ' (загружено при противоречии)' ELSE '' END;
  INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_c.id, 'signal_link', 'signal_link', CASE WHEN v_old = '' THEN NULL ELSE jsonb_build_object('url', v_old) END,
          jsonb_build_object('url', v_url), v_desc, v_role, v_actor);

  v_res := jsonb_build_object('status', 'linked', 'itemId', v_item, 'folderId', v_folder, 'url', v_url,
    'contract', jsonb_build_object('id', v_c.id, 'displayId', v_c.display_id),
    'state', CASE WHEN v_conflict IS NULL THEN 'verified' ELSE 'conflict' END, 'reason', coalesce(v_conflict, 'confirmed'),
    'stateVersion', v_ver, 'signalLink', v_url, 'conflict', v_conflict);
  UPDATE osp_private.signal_uploads x
     SET status = 'linked', item_id = v_item, folder_id = v_folder, version_id = coalesce(v_version, x.version_id), chain = v_chain,
         result = v_res, step = 'link', error = NULL, finished_at = now(), claimed_until = now(), updated_at = now()
   WHERE x.key = p_key;
  RETURN v_res;
END
$$;

REVOKE ALL ON FUNCTION osp_private.signal_upload_finish(text, text, jsonb) FROM PUBLIC;
