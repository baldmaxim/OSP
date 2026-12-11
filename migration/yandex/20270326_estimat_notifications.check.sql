WITH checks(n,ok,what) AS (
 SELECT 1,EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('osp_private.estimat_notifications(uuid,integer,timestamp with time zone)')
   AND p.provolatile='s' AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','application_name=osp:internal']),
   'лента уведомлений закрыта в STABLE DEFINER с фиксированным search_path'
 UNION ALL
 SELECT 2,to_regprocedure('public.estimat_notifications(uuid,integer,timestamp with time zone)') IS NULL
   AND NOT coalesce(has_schema_privilege('public',to_regnamespace('osp_private'),'USAGE'),true),
   'нет публичной функции и доступа к приватной схеме'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
