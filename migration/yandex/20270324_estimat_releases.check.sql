WITH ts(name) AS (VALUES('estimat_release_requests'),('estimat_release_orphans')),
fns(sig) AS (VALUES('estimat_release_download(uuid)'),('estimat_release_replay(uuid,text,timestamp with time zone)')),
checks(n,ok,what) AS (
 SELECT 1,(SELECT count(*) FROM ts JOIN pg_class c ON c.oid=to_regclass('osp_private.'||name)
   WHERE c.relrowsecurity AND c.relforcerowsecurity AND
    (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)=1 AND
    EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='osp_internal' AND p.polcmd='*'))=2,
    'приватные запросы и журнал уборки: FORCE RLS'
 UNION ALL
 SELECT 2,(SELECT count(*) FROM fns JOIN pg_proc p ON p.oid=to_regprocedure('osp_private.'||sig)
   WHERE p.provolatile='s' AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','application_name=osp:internal'])=2,
   'чтение готового выпуска и повтора: DEFINER с фиксированным search_path'
 UNION ALL
 SELECT 3,NOT EXISTS(SELECT 1 FROM ts WHERE to_regclass('public.'||name) IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM fns WHERE to_regprocedure('public.'||sig) IS NOT NULL)
   AND NOT coalesce(has_schema_privilege('public',to_regnamespace('osp_private'),'USAGE'),true),
   'публичного шлюза нет'
 UNION ALL
 SELECT 4, EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('osp_private.estimat_vor_releases')
   AND conname='estimat_release_publication_check' AND convalidated)
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('osp_private.estimat_vor_releases')
   AND tgname='estimat_release_publication_guard' AND tgenabled<>'D')
   AND coalesce(pg_get_viewdef(to_regclass('osp_private.estimat_live_link_meta'),true) like '%publicationError%',false),
   'неизменяемый проверенный отказ публикации присутствует в метаданных'
 UNION ALL
 SELECT 5, EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
   WHERE t.tgrelid=to_regclass('osp_private.estimat_release_requests') AND t.tgname='estimat_release_request_guard'
   AND t.tgenabled<>'D' AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','application_name=osp:internal']),
   'готовый ответ и отпечаток неизменяемы до TTL'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
