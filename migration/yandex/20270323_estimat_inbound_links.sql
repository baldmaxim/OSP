-- Э6а: список целей для EstiMat и повторяемая проверка записи связей под настоящим actor.
-- Только Яндекс, закрытая схема; запись выполняет сервер в одной транзакции после проверки
-- и захвата замков 20270319. Никакой функции, выдающей состав, цены, КП или участников.
DO $$
BEGIN
  IF to_regclass('osp_private.estimat_live_link_meta') IS NULL
     OR to_regprocedure('osp_private.estimat_tender_require(uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.bid_vor_superseded(uuid)') IS NULL
     OR to_regclass('public.tender_audit_log') IS NULL THEN
    RAISE EXCEPTION 'Приём связей EstiMat требует каркаса 20270319, чтения 20270321 и версий файлов' USING ERRCODE='42883';
  END IF;
END
$$;

-- Доверенный sub уже сопоставлен сервером. Неактивный/неизвестный actor отличается от
-- активного подрядчика или сотрудника без раздела. Правила раздела и охвата — как Э4а.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_require(p_kind text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE u public.user_roles%ROWTYPE; f jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT osp_private.role_in('authenticated') THEN
    RAISE EXCEPTION USING ERRCODE='EM403', MESSAGE='actor_unknown';
  END IF;
  SELECT * INTO u FROM public.user_roles WHERE user_id=auth.uid();
  IF NOT FOUND OR NOT u.is_approved OR u.is_blocked THEN
    RAISE EXCEPTION USING ERRCODE='EM403', MESSAGE='actor_unknown';
  END IF;
  IF u.counterparty_id IS NOT NULL OR u.role='contractor' THEN
    RAISE EXCEPTION USING ERRCODE='EM403', MESSAGE='actor_forbidden';
  END IF;
  f := osp_private.estimat_user_flags();
  IF NOT coalesce((f->>CASE p_kind WHEN 'view' THEN 'canView' WHEN 'edit' THEN 'canEdit' END)::boolean,false) THEN
    RAISE EXCEPTION USING ERRCODE='EM403', MESSAGE='actor_forbidden';
  END IF;
  RETURN f;
END
$$;

-- Линии ручных книг: те же правила замены файла, что у кабинета и снабжения.
-- Invoker: вызывается только внутри проверенных функций или серверной транзакции;
-- самого пропуска нет. Внутри одной группы показываем последнюю книгу.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_manual_vors(p_tender uuid)
  RETURNS TABLE(target_id uuid,file_id uuid,name text,group_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT ON (coalesce(d.version_group_id,d.id))
    coalesce(d.version_group_id,d.id),d.id,
    left(coalesce(nullif(btrim(regexp_replace(d.file_name,'\.(xlsx|xlsm|xls)$','','i')),''),'ВОР'),500),
    d.version_group_id
  FROM public.s3_documents d
  WHERE d.owner_type='tender' AND d.owner_id=p_tender AND d.doc_category IN ('vor_statement','vor')
    AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
    AND NOT EXISTS(SELECT 1 FROM public.bid_vor_superseded(p_tender) x WHERE x.file_id=d.id)
    AND NOT EXISTS(SELECT 1 FROM osp_private.tender_vor_slots s WHERE s.tender_id=p_tender
      AND (s.id=coalesce(d.version_group_id,d.id) OR s.version_group_id=coalesce(d.version_group_id,d.id)))
  ORDER BY coalesce(d.version_group_id,d.id),d.created_at DESC,d.id DESC
$$;

-- Все данные в одном STABLE-снимке; неизвестную/чужую привязку не различаем. Внутренний
-- createdAt нужен только для keyset cursor (точное время из PostgreSQL, не округлять в JS Date).
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_list(
  p_project uuid,p_q text,p_after_at timestamptz,p_after_id uuid,p_after_object uuid
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  flags jsonb := osp_private.estimat_inbound_require('view');
  scope_ids uuid[] := public.osp_object_scope();
  v_object uuid;
  v_name text;
  v_live boolean;
  v_items jsonb;
BEGIN
  SELECT b.object_id,o.name,b.live_enabled INTO v_object,v_name,v_live
    FROM osp_private.estimat_bindings b JOIN public.objects o ON o.id=b.object_id
    WHERE b.project_id=p_project AND (scope_ids IS NULL OR b.object_id=ANY(scope_ids));
  IF NOT FOUND THEN RETURN jsonb_build_object('binding',jsonb_build_object('state','not_bound','objectId',NULL,'objectName',NULL),'items','[]'::jsonb); END IF;
  IF NOT v_live THEN RETURN jsonb_build_object('binding',jsonb_build_object('state','disabled','objectId',v_object,'objectName',v_name),'items','[]'::jsonb); END IF;
  IF p_after_id IS NOT NULL AND p_after_object IS DISTINCT FROM v_object THEN
    RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='invalid_request';
  END IF;
  WITH page AS MATERIALIZED (
    SELECT t.id,t.created_at,t.status,t.department,t.public_tender_number,t.work_description
    FROM public.tenders t
    WHERE t.object_id=v_object AND t.tender_type='main' AND t.deleted_at IS NULL
      AND t.status IN ('Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов','Приостановка тендера')
      AND (coalesce(p_q,'')='' OR strpos(lower(t.work_description),lower(p_q))>0
           OR strpos(coalesce(t.public_tender_number::text,''),p_q)>0)
      AND (p_after_id IS NULL OR (coalesce(t.created_at,'-infinity'::timestamptz),t.id)
           < (coalesce(p_after_at,'-infinity'::timestamptz),p_after_id))
    ORDER BY coalesce(t.created_at,'-infinity'::timestamptz) DESC,t.id DESC LIMIT 51
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('tenderId',t.id,'createdAt',t.created_at,
    'number',coalesce(t.public_tender_number::text,''),'name',t.work_description,'status',t.status,'department',t.department,
    'canAttach',(flags->>'canEdit')::boolean AND t.status<>'Приостановка тендера',
    'vors',coalesce(v.items,'[]'::jsonb)) ORDER BY coalesce(t.created_at,'-infinity'::timestamptz) DESC,t.id DESC),'[]'::jsonb)
  INTO v_items
  FROM page t
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(x.item ORDER BY x.name,x.id) AS items FROM (
      SELECT s.id,s.name,jsonb_build_object('targetVorId',s.id,'name',s.name,'targetVersion',s.row_version::text,
        'link',CASE WHEN l.id IS NOT NULL THEN jsonb_build_object(
          'linkId',l.id,'sourceProjectId',l.project_id,'sourceEstimateId',l.estimate_id,
          'sourceVorId',l.source_vor_id,'sourceVorNo',l.source_vor_no,'linkedAt',l.linked_at,
          'linkedByName',l.linked_by_name,'releasedToken',m.meta->'releasedToken',
          'lastSeenToken',m.meta->'source'->'contentToken') ELSE NULL END,
        'source',m.meta->'source') AS item
      FROM osp_private.tender_vor_slots s
      LEFT JOIN osp_private.estimat_vor_links l ON l.slot_id=s.id AND l.state<>'ended'
      LEFT JOIN osp_private.estimat_live_link_meta m ON m.link_id=l.id
      WHERE s.tender_id=t.id AND s.archived_at IS NULL
        -- Если открытая связь чужого прежнего объекта или вся история слота скрыта, не выдаём и название слота.
        AND (l.id IS NULL OR scope_ids IS NULL OR l.object_id=ANY(scope_ids))
        AND (scope_ids IS NULL OR NOT EXISTS(SELECT 1 FROM osp_private.estimat_vor_links h WHERE h.slot_id=s.id)
          OR EXISTS(SELECT 1 FROM osp_private.estimat_vor_links h WHERE h.slot_id=s.id AND h.object_id=ANY(scope_ids)))
      UNION ALL
      SELECT d.target_id,d.name,jsonb_build_object('targetVorId',d.target_id,'name',d.name,'targetVersion','0',
        'link',NULL,'source',NULL) FROM osp_private.estimat_inbound_manual_vors(t.id) d
    ) x
  ) v ON true;
  RETURN jsonb_build_object('binding',jsonb_build_object('state','bound','objectId',v_object,'objectName',v_name),'items',v_items);
END
$$;

-- Предварительная проверка БЕЗ замков через сеть. Для записи вызывается повторно
-- после estimat_tender_require (advisory→тендер) и блокировки слота/строк файлов.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_preflight(
  p_tender uuid,p_project uuid,p_estimate uuid,p_source uuid,p_target uuid,p_expected text,p_replace boolean
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  t public.tenders%ROWTYPE;
  b osp_private.estimat_bindings%ROWTYPE;
  s osp_private.tender_vor_slots%ROWTYPE;
  l osp_private.estimat_vor_links%ROWTYPE;
  d record;
  scope_ids uuid[];
  same_source boolean := false;
BEGIN
  PERFORM osp_private.estimat_inbound_require('edit');
  scope_ids := public.osp_object_scope();
  SELECT * INTO t FROM public.tenders WHERE id=p_tender AND tender_type='main'
    AND (scope_ids IS NULL OR object_id=ANY(scope_ids));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found'; END IF;
  IF t.deleted_at IS NOT NULL OR t.status NOT IN ('Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов') THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='tender_not_active';
  END IF;
  SELECT * INTO b FROM osp_private.estimat_bindings WHERE object_id=t.object_id;
  IF NOT FOUND OR b.project_id IS DISTINCT FROM p_project THEN RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='project_mismatch'; END IF;
  IF NOT b.live_enabled THEN RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='object_not_enabled'; END IF;
  -- Уникальность источника действует и на историю прежнего объекта; не раскрываем
  -- скрытую связь отдельным кодом source_already_linked.
  IF scope_ids IS NOT NULL AND EXISTS(SELECT 1 FROM osp_private.estimat_vor_links x
    WHERE x.tender_id=t.id AND x.source_vor_id=p_source AND x.state<>'ended'
      AND NOT coalesce(x.object_id=ANY(scope_ids),false)) THEN
    RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found';
  END IF;
  IF p_target IS NULL THEN
    IF EXISTS(SELECT 1 FROM osp_private.estimat_vor_links x WHERE x.tender_id=t.id AND x.source_vor_id=p_source AND x.state<>'ended') THEN
      RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='source_already_linked';
    END IF;
    RETURN jsonb_build_object('targetVorId',NULL,'targetVersion',NULL,'manualFileId',NULL,'manualGroupId',NULL,
      'manualName',NULL,'openLink',NULL,'sameSource',false);
  END IF;
  SELECT * INTO s FROM osp_private.tender_vor_slots WHERE id=p_target AND tender_id=t.id;
  IF FOUND THEN
    SELECT * INTO l FROM osp_private.estimat_vor_links WHERE slot_id=s.id AND state<>'ended';
    IF (l.id IS NOT NULL AND scope_ids IS NOT NULL AND NOT coalesce(l.object_id=ANY(scope_ids),false))
       OR (scope_ids IS NOT NULL AND EXISTS(SELECT 1 FROM osp_private.estimat_vor_links h WHERE h.slot_id=s.id)
         AND NOT EXISTS(SELECT 1 FROM osp_private.estimat_vor_links h WHERE h.slot_id=s.id AND h.object_id=ANY(scope_ids))) THEN
      RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found';
    END IF;
    IF s.archived_at IS NOT NULL OR s.row_version::text IS DISTINCT FROM p_expected THEN
      RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='target_version_conflict',
        DETAIL=jsonb_build_object('currentTargetVersion',s.row_version::text)::text;
    END IF;
    same_source := l.id IS NOT NULL AND l.project_id=p_project AND l.estimate_id=p_estimate AND l.source_vor_id=p_source
      AND EXISTS(SELECT 1 FROM osp_private.estimat_live_current_links c WHERE c.link_id=l.id);
    IF l.id IS NOT NULL AND NOT same_source AND NOT coalesce(p_replace,false) THEN
      RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='replace_confirmation_required',
        DETAIL=jsonb_build_object('linkId',l.id,'sourceVorId',l.source_vor_id,'sourceVorNo',l.source_vor_no,'linkedByName',l.linked_by_name)::text;
    END IF;
    IF EXISTS(SELECT 1 FROM osp_private.estimat_vor_links x WHERE x.tender_id=t.id AND x.slot_id<>s.id
        AND x.source_vor_id=p_source AND x.state<>'ended') THEN
      RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='source_already_linked';
    END IF;
    RETURN jsonb_build_object('targetVorId',s.id,'targetVersion',s.row_version::text,'manualFileId',NULL,'manualGroupId',NULL,
      'manualName',NULL,'openLink',CASE WHEN l.id IS NOT NULL THEN jsonb_build_object('linkId',l.id,'sourceVorId',l.source_vor_id,
        'releasedToken',(SELECT r.content_token FROM osp_private.estimat_vor_releases r WHERE r.id=l.last_release_id AND r.status='ready'))
      ELSE NULL END,'sameSource',same_source);
  END IF;
  SELECT * INTO d FROM osp_private.estimat_inbound_manual_vors(t.id) WHERE target_id=p_target;
  IF NOT FOUND OR p_expected IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='target_version_conflict',
      DETAIL=jsonb_build_object('currentTargetVersion',CASE WHEN FOUND THEN '0' ELSE NULL END)::text;
  END IF;
  IF EXISTS(SELECT 1 FROM osp_private.estimat_vor_links x WHERE x.tender_id=t.id AND x.source_vor_id=p_source AND x.state<>'ended') THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='source_already_linked';
  END IF;
  RETURN jsonb_build_object('targetVorId',d.target_id,'targetVersion','0','manualFileId',d.file_id,'manualGroupId',d.group_id,
    'manualName',d.name,'openLink',NULL,'sameSource',false);
END
$$;

-- Повтор успешной команды требует свежего права просмотра и оба охвата. Не требует
-- действующего тендера, enabled, edit или неизменности версии: повтор — прежний ответ.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_replay_allowed(p_tender uuid,p_link uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE scope_ids uuid[];
BEGIN
  PERFORM osp_private.estimat_inbound_require('view');
  scope_ids:=public.osp_object_scope();
  IF NOT EXISTS(SELECT 1 FROM osp_private.estimat_vor_links l JOIN public.tenders t ON t.id=l.tender_id
    WHERE l.id=p_link AND t.id=p_tender AND t.tender_type='main'
      AND (scope_ids IS NULL OR (l.object_id=ANY(scope_ids) AND t.object_id=ANY(scope_ids)))) THEN
    RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found';
  END IF;
  RETURN true;
END
$$;

-- Ключ повтора проверяется в том же снимке, что и текущий/исторические охваты.
-- При ротации это ключ сохранённого запроса, а не ключ создания исходной связи.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_replay_authorize(
  p_key uuid,p_tender uuid,p_link uuid,p_replaced uuid,p_now timestamptz
) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF p_now IS NULL OR NOT EXISTS(SELECT 1 FROM osp_private.api_keys k WHERE k.id=p_key
    AND k.source='portal' AND k.scopes=array['estimat']::text[] AND k.revoked_at IS NULL AND k.deleted_at IS NULL
    AND (k.expires_on IS NULL OR k.expires_on>=(p_now AT TIME ZONE 'Europe/Moscow')::date)) THEN
    RAISE EXCEPTION USING ERRCODE='EM401',MESSAGE='api_key_invalid';
  END IF;
  PERFORM osp_private.estimat_inbound_replay_allowed(p_tender,p_link);
  IF p_replaced IS NOT NULL THEN PERFORM osp_private.estimat_inbound_replay_allowed(p_tender,p_replaced); END IF;
  RETURN true;
END
$$;

-- Отвязка из ОСП допустима и для frozen старого проекта, но только у активного тендера
-- с включённой текущей привязкой и охватом текущего/исторического объекта. Никакой замены из ОСП.
CREATE OR REPLACE FUNCTION osp_private.estimat_inbound_unlink_context(p_link uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE scope_ids uuid[]; v jsonb;
BEGIN
  PERFORM osp_private.estimat_inbound_require('edit');
  scope_ids:=public.osp_object_scope();
  SELECT jsonb_build_object('tenderId',t.id,'slotId',s.id,'targetVersion',s.row_version::text,'state',l.state,
      'sourceVorId',l.source_vor_id)
    INTO v FROM osp_private.estimat_vor_links l JOIN public.tenders t ON t.id=l.tender_id
    JOIN osp_private.tender_vor_slots s ON s.id=l.slot_id
    WHERE l.id=p_link AND t.tender_type='main'
      AND (scope_ids IS NULL OR (l.object_id=ANY(scope_ids) AND t.object_id=ANY(scope_ids)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found'; END IF;
  RETURN v;
END
$$;
