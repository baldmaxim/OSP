-- Список тендеров для EstiMat (GET /api/integration/v1/tenders): подразделение тендера tenders.vor_division — для фильтра
-- в окне «Передать в Tender». Только Яндекс. Тело — из 20270323_estimat_inbound_links, добавлены два ключа: 'division' у
-- тендера (код или null) и 'hasDivision' на верхнем уровне. По 'hasDivision' сервер узнаёт, что миграция применена, и при
-- пустом списке; без него ответ прежний. Сигнатура, права, охват, порядок и курсор не меняются.
-- Проверка — 20270417_estimat_inbound_division.check.sql; откат — migration/rollback/20270417_estimat_inbound_division_rollback.sql.
-- Порядок выкладки: любой — прежний сервер новые ключи не читает, новый без миграции отдаёт прежний ответ.
DO $$
BEGIN
  IF to_regprocedure('osp_private.estimat_inbound_list(uuid,text,timestamptz,uuid,uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.tenders')
       AND attname='vor_division' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Подразделение в списке EstiMat требует 20270323_estimat_inbound_links и колонки tenders.vor_division' USING ERRCODE='42883';
  END IF;
END
$$;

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
  IF NOT FOUND THEN RETURN jsonb_build_object('hasDivision',true,'binding',jsonb_build_object('state','not_bound','objectId',NULL,'objectName',NULL),'items','[]'::jsonb); END IF;
  IF NOT v_live THEN RETURN jsonb_build_object('hasDivision',true,'binding',jsonb_build_object('state','disabled','objectId',v_object,'objectName',v_name),'items','[]'::jsonb); END IF;
  IF p_after_id IS NOT NULL AND p_after_object IS DISTINCT FROM v_object THEN
    RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='invalid_request';
  END IF;
  WITH page AS MATERIALIZED (
    SELECT t.id,t.created_at,t.status,t.department,t.public_tender_number,t.work_description,t.vor_division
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
    'division',t.vor_division,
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
  RETURN jsonb_build_object('hasDivision',true,'binding',jsonb_build_object('state','bound','objectId',v_object,'objectName',v_name),'items',v_items);
END
$$;
