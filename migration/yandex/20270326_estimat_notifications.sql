-- Э7c: компактная лента непринятых изменений живых ВОР. Только Яндекс,
-- без выдачи таблиц/функций шлюзу, кэша, цен, состава или истории выпусков.
DO $$
BEGIN
  IF to_regclass('osp_private.estimat_live_current_links') IS NULL
     OR to_regclass('osp_private.estimat_live_sources') IS NULL
     OR to_regprocedure('osp_private.estimat_require(text)') IS NULL
     OR to_regprocedure('public.osp_object_scope()') IS NULL THEN
    RAISE EXCEPTION 'Уведомления живых ВОР требуют каркаса 20270321' USING ERRCODE='42883';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_notifications(p_cursor uuid,p_interval_sec integer,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog, pg_temp SET application_name='osp:internal'
AS $$
DECLARE scope_ids uuid[];
DECLARE at_time timestamptz;
BEGIN
  PERFORM osp_private.estimat_require('view');
  IF p_interval_sec IS NULL OR p_interval_sec NOT BETWEEN 60 AND 1800 OR p_now IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='invalid';
  END IF;
  scope_ids:=public.osp_object_scope();
  at_time:=least(p_now,statement_timestamp());
  -- current_links уже проверяет основной активный тендер, слот, действующую
  -- привязку и совпадение текущего и сохранённого объекта. Scope применяем
  -- к обеим сторонам явно. Интервал увеличен только если ВСЕ ссылки на
  -- источник приостановлены (включая невидимые сотруднику).
  RETURN (WITH page AS (
    SELECT c.link_id,l.slot_id,l.tender_id,l.object_id,t.public_tender_number::text AS tender_number,
      o.name AS object_name,s.name AS slot_name,x.content_token,x.checked_at
    FROM osp_private.estimat_live_current_links c
      JOIN osp_private.estimat_vor_links l ON l.id=c.link_id
      JOIN public.tenders t ON t.id=l.tender_id
      JOIN public.objects o ON o.id=t.object_id
      JOIN osp_private.tender_vor_slots s ON s.id=l.slot_id
      JOIN osp_private.estimat_live_sources x ON x.source_vor_id=c.source_vor_id AND x.project_id=c.project_id AND x.estimate_id=c.estimate_id
      JOIN osp_private.estimat_vor_bases a ON a.id=coalesce(l.ack_basis_id,l.start_basis_id) AND a.link_id=l.id
    WHERE (p_cursor IS NULL OR c.link_id>p_cursor)
      AND (scope_ids IS NULL OR (t.object_id=ANY(scope_ids) AND l.object_id=ANY(scope_ids)))
      AND x.status='ok' AND NOT x.force_full AND x.payload IS NOT NULL
      AND x.content_token<>a.content_token AND x.checked_at IS NOT NULL
      AND x.ok_at<=at_time AND x.ok_at>=at_time-make_interval(secs=>2*p_interval_sec*CASE WHEN NOT EXISTS (
        SELECT 1 FROM osp_private.estimat_live_current_links k WHERE k.source_vor_id=x.source_vor_id
          AND k.project_id=x.project_id AND k.estimate_id=x.estimate_id AND k.tender_status<>'Приостановка тендера'
      ) THEN 3 ELSE 1 END)
    ORDER BY c.link_id LIMIT 101
  ), items AS (SELECT * FROM page ORDER BY link_id LIMIT 100)
  SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object(
    'linkId',link_id,'slotId',slot_id,'tenderId',tender_id,'objectId',object_id,
    'tenderNumber',tender_number,'objectName',object_name,'slotName',slot_name,
    'contentToken',content_token,'checkedAt',checked_at) ORDER BY link_id) FROM items),'[]'::jsonb),
    'nextCursor',CASE WHEN (SELECT count(*) FROM page)>100 THEN (SELECT link_id FROM items ORDER BY link_id DESC LIMIT 1) ELSE NULL END));
END
$$;
