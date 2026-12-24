-- После 20270417_estimat_inbound_division: список для EstiMat отдаёт подразделение, свойства функции прежние.
-- Строки «OK …» / «FAIL …»; до миграции — FAIL.
WITH f AS (
  SELECT p.* FROM pg_proc p
  WHERE p.oid=to_regprocedure('osp_private.estimat_inbound_list(uuid,text,timestamp with time zone,uuid,uuid)')
), checks(n,ok,what) AS (
  SELECT 1,EXISTS(SELECT 1 FROM f WHERE strpos(prosrc,$q$'division',t.vor_division$q$)>0 AND strpos(prosrc,$q$'hasDivision',true$q$)>0),
    'estimat_inbound_list отдаёт division и hasDivision'
  UNION ALL
  SELECT 2,EXISTS(SELECT 1 FROM f WHERE provolatile='s' AND prosecdef
      AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp','application_name=osp:internal'])
    AND to_regprocedure('public.estimat_inbound_list(uuid,text,timestamp with time zone,uuid,uuid)') IS NULL,
    'estimat_inbound_list: STABLE, SECURITY DEFINER, фиксированный search_path, только закрытая схема'
  UNION ALL
  SELECT 3,EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.tenders') AND attname='vor_division' AND NOT attisdropped),
    'колонка tenders.vor_division'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
