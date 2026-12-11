-- Э5d: проверяем только каталог, до применения — FAIL, а не ошибка.
WITH c AS (
  SELECT convalidated, regexp_replace(pg_get_constraintdef(oid), '\s', '', 'g') AS def
  FROM pg_constraint WHERE conrelid = to_regclass('public.role_permissions')
    AND contype = 'c' AND conname = 'estimat_price_view_only'
), f AS (
  SELECT * FROM pg_proc WHERE oid = to_regprocedure('osp_private.estimat_price_view_allowed(uuid)')
), checks(n, ok, what) AS (
  SELECT 1, EXISTS (
    SELECT 1 FROM c WHERE convalidated AND def LIKE '%section<>''estimat_prices''%'
      AND def LIKE '%NOTcan_edit%' AND def LIKE '%role<>''contractor''%OR%NOTcan_view%'
  ), 'Сметные цены EstiMat: только просмотр, подрядчику не выдаются'
  UNION ALL
  SELECT 2, EXISTS (
    SELECT 1 FROM f WHERE prosecdef AND provolatile = 's' AND prorettype = 'boolean'::regtype
      AND 'search_path=pg_catalog, pg_temp' = ANY(proconfig)
      AND 'application_name=osp:internal' = ANY(proconfig)
      AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) a
                      WHERE a.grantee <> proowner AND a.privilege_type = 'EXECUTE')
      AND prosrc LIKE '%osp_can(''estimat_prices'', ''view'')%'
      AND prosrc LIKE '%osp_private.estimat_live_current_links%'
      AND prosrc LIKE '%osp_private.estimat_object_ok(c.object_id, ''view'')%'
      AND prosrc LIKE '%x.payload IS NOT NULL%'
  ), 'Проверка служебная, только текущая связь, общее право и охват'
)
SELECT CASE WHEN ok THEN 'OK' ELSE 'FAIL' END || ' ' || what FROM checks ORDER BY n;
