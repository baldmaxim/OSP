-- Каталожная проверка Э6а; до миграции — FAIL.
WITH fns(sig,definer) AS (VALUES
 ('estimat_inbound_require(text)',true),('estimat_inbound_manual_vors(uuid)',false),
 ('estimat_inbound_list(uuid,text,timestamp with time zone,uuid,uuid)',true),
 ('estimat_inbound_preflight(uuid,uuid,uuid,uuid,uuid,text,boolean)',true),
 ('estimat_inbound_replay_allowed(uuid,uuid)',true),
 ('estimat_inbound_replay_authorize(uuid,uuid,uuid,uuid,timestamp with time zone)',true),
 ('estimat_inbound_unlink_context(uuid)',true)
), checks(n,ok,what) AS (
 SELECT 1,(SELECT count(*) FROM fns f JOIN pg_proc p ON p.oid=to_regprocedure('osp_private.'||f.sig)
   WHERE p.provolatile='s' AND p.prosecdef=f.definer AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
   AND coalesce(p.proconfig @> ARRAY['application_name=osp:internal'],false)=f.definer)=7,
   'приватные функции чтения и проверок: STABLE, фиксированный search_path, пропуск только у DEFINER'
 UNION ALL
 SELECT 2,NOT EXISTS(SELECT 1 FROM fns f WHERE to_regprocedure('public.'||f.sig) IS NOT NULL)
   AND NOT coalesce(has_schema_privilege('public',to_regnamespace('osp_private'),'USAGE'),true),
   'публичной схемы и выдач шлюзу нет'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
