-- Только чтение каталога; до миграции — FAIL. В проверках нет кэша и цен.
WITH views(name) AS (VALUES ('estimat_live_current_links'), ('estimat_live_link_meta')),
fns(sig, vol) AS (VALUES ('estimat_live_tender_context(uuid)', 's'), ('estimat_live_read_tender(uuid)', 's'),
  ('estimat_live_read_link(uuid,text)', 's'), ('estimat_live_refresh_tender(uuid,timestamp with time zone)', 'v')),
checks(n,ok,what) AS (
  SELECT 1, (SELECT count(*) FROM views v JOIN pg_class c ON c.oid=to_regclass('osp_private.'||v.name)
    WHERE c.relkind='v' AND c.relacl IS NULL AND c.reloptions @> ARRAY['security_invoker=true'])=2
    AND NOT EXISTS(SELECT 1 FROM views v WHERE to_regclass('public.'||v.name) IS NOT NULL),
    'действующие связи и метаданные: закрытые представления с правами вызывающего'
  UNION ALL
  SELECT 2, (SELECT count(*) FROM fns f JOIN pg_proc p ON p.oid=to_regprocedure('osp_private.'||f.sig)
    WHERE p.prosecdef AND p.provolatile::text=f.vol
    AND p.proconfig @> ARRAY['application_name=osp:internal','search_path=pg_catalog, pg_temp'])=4
    AND NOT EXISTS(SELECT 1 FROM fns f WHERE to_regprocedure('public.'||f.sig) IS NOT NULL),
    'функции чтения и срочности: закрытая схема, фиксированный search_path, STABLE чтение одного снимка'
  UNION ALL
  SELECT 3, EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('osp_private.estimat_live_read_link(uuid,text)')
    AND pg_get_function_result(p.oid)='TABLE(meta jsonb, payload bytea, payload_sha256 text, payload_price_token text)')
    AND NOT coalesce(has_schema_privilege('public',to_regnamespace('osp_private'),'USAGE'),true),
    'gzip передаётся серверу отдельным bytea только для выбранной связи; схема не выдана'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
