-- Проверка ключа API «Тендеры» (20270328): только каталог, до применения (в том числе без таблицы) — FAIL, а не ошибка.
with
t as (
  select oid, relrowsecurity, relforcerowsecurity, relacl from pg_class
  where oid in (to_regclass('osp_private.api_keys'), to_regclass('osp_private.api_key_calls'))
),
c as (
  select convalidated, regexp_replace(pg_get_constraintdef(oid), '\s', '', 'g') as def
  from pg_constraint where conrelid = to_regclass('osp_private.api_keys') and contype = 'c' and conname = 'api_keys_scopes_check'
),
f as (
  select p.oid, p.prosecdef, p.prosrc from pg_proc p
  where p.oid = to_regprocedure('osp_private.api_key_scope_family_guard()')
),
checks(n, ok, what) as (
  select 1, exists (select 1 from c where convalidated
       and def like '%cardinality(scopes)>=1%'
       and def like '%scopes<@ARRAY[''kp''%''supply''%''larix''%]%'
       -- набор расценок — ровно три раздела, отдельные виды ключа в него не входят
       and regexp_replace(substring(def from 'scopes<@ARRAY\[([^]]*)\]'), '::text', '', 'g') = '''kp'',''supply'',''larix'''
       -- отдельные виды — только ключ портала и ровно один раздел; ветви других отдельных видов, которые добавят
       -- следующие миграции, проверку не краснят
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''estimat''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''doc_review''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''tenders''[^],]*\]\)'),
       'права ключа: непустой набор расценок, ровно estimat, doc_review или tenders — три последних только у ключа портала'
  union all
  select 2, exists (select 1 from f join pg_trigger g on g.tgfoid = f.oid
       where g.tgrelid = to_regclass('osp_private.api_keys') and g.tgname = 'api_key_scope_family_guard'
          and not g.tgisinternal and g.tgenabled in ('O','A') and g.tgtype = 19
          and not f.prosecdef and f.prosrc like '%OLD.scopes%IS DISTINCT FROM%NEW.scopes%'
          and f.prosrc like '%''estimat''%' and f.prosrc like '%''doc_review''%' and f.prosrc like '%''tenders''%'),
       'смену типа ключа (расценки, EstiMat, выгрузка заявок, «Тендеры») блокирует триггер до правки строки'
  union all
  select 3, (select count(*) from t where relrowsecurity and relforcerowsecurity and relacl is null
       and (select count(*) from pg_policy p where p.polrelid = t.oid) = 1
       and exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polname = 'osp_internal'
          and pg_get_expr(p.polqual,p.polrelid) like '%osp_private.bypass()%'
          and pg_get_expr(p.polwithcheck,p.polrelid) like '%osp_private.bypass()%')) = 2
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public',n.oid,'USAGE')),
       'обе таблицы закрыты: FORCE RLS, только служебный пропуск, никаких новых выдач'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
