-- Э5d, решение В2: отдельное право просмотра только текущих сметных цен EstiMat.
-- Только Яндекс. Новых выдач (включая системные роли), RPC шлюза и данных не создаём.
-- Администратор — по обычным правилам, но только активный сотрудник. Иные роли — ручная выдача.
DO $$
BEGIN
  IF to_regclass('osp_private.estimat_live_current_links') IS NULL
     OR to_regprocedure('osp_private.estimat_object_ok(uuid,text)') IS NULL
     OR to_regprocedure('public.osp_can(text,text)') IS NULL THEN
    RAISE EXCEPTION 'Право сметных цен EstiMat требует чтения 20270321' USING ERRCODE = '42883';
  END IF;
END
$$;

ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS estimat_price_view_only;
ALTER TABLE public.role_permissions ADD CONSTRAINT estimat_price_view_only CHECK (
  section <> 'estimat_prices' OR (NOT can_edit AND (role <> 'contractor' OR NOT can_view))
);

-- Служебная проверка для SELECT вместе с read_link: общий снимок прав, связи и текущего payload.
-- Не читает содержимое gzip. estimat_object_ok проверяет реального auth.uid, активного сотрудника
-- (включая администратора), общее право ВОР/тендеров и охват объекта. Связи из истории не проходят.
CREATE OR REPLACE FUNCTION osp_private.estimat_price_view_allowed(p_link uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce(public.osp_can('estimat_prices', 'view'), false)
    AND EXISTS (
      SELECT 1 FROM osp_private.estimat_live_current_links c
      JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
        AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
      WHERE c.link_id = p_link AND x.payload IS NOT NULL
        AND osp_private.estimat_object_ok(c.object_id, 'view')
    )
$$;
REVOKE ALL ON FUNCTION osp_private.estimat_price_view_allowed(uuid) FROM PUBLIC;
COMMENT ON FUNCTION osp_private.estimat_price_view_allowed(uuid) IS
  'Право на текущие цены конкретной действующей связи EstiMat, только для внутренней карточки сотрудника';
