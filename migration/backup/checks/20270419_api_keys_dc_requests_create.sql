-- После 20270419_api_keys_dc_requests_create: клиентский ключ API «Заявки на ДС: только создание» (раздел dc_requests_create) и закрытая
-- таблица заявок, созданных такими ключами.
-- Только каталог, до применения (в том числе без таблицы) — FAIL, а не ошибка.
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
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null
  from pg_attribute a where a.attrelid = to_regclass('osp_private.dc_request_api_origins') and a.attnum > 0 and not a.attisdropped
),
cons as (
  select contype, convalidated, confdeltype, confrelid, regexp_replace(pg_get_constraintdef(oid), '\s', '', 'g') as def
  from pg_constraint where conrelid = to_regclass('osp_private.dc_request_api_origins')
),
checks(n, ok, what) as (
  select 1, exists (select 1 from c where convalidated
       and def like '%cardinality(scopes)>=1%'
       and def like '%scopes<@ARRAY[''kp''%''supply''%''larix''%]%'
       -- набор расценок — ровно три раздела, отдельные виды ключа в него не входят
       and regexp_replace(substring(def from 'scopes<@ARRAY\[([^]]*)\]'), '::text', '', 'g') = '''kp'',''supply'',''larix'''
       -- отдельные виды — только ключ портала и ровно один раздел (tenders — с 20270328, dc_requests — с 20270418, dc_requests_create — с 20270419)
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''estimat''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''doc_review''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''tenders''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''dc_requests''[^],]*\]\)'
       and def ~ 'source=''portal''[^)]*\)AND\(scopes=ARRAY\[''dc_requests_create''[^],]*\]\)'),
       'права ключа: расценки и отдельные виды estimat, doc_review, tenders, dc_requests, dc_requests_create — последние только у ключа портала'
  union all
  select 2, exists (select 1 from c where convalidated
       -- «Контрагенты» — только ключ портала, непустое подмножество ровно трёх прав; ветви других видов проверку не краснят
       and regexp_replace(substring(def from 'source=''portal''::text\)AND\(cardinality\(scopes\)>=1\)AND\(scopes<@ARRAY\[([^]]*)\]'), '::text', '', 'g')
           = '''counterparties_read'',''counterparties_focus_read'',''counterparties_focus_import'''),
       'права ключа «Контрагенты»: у ключа портала любое непустое подмножество counterparties_read, counterparties_focus_read, counterparties_focus_import'
  union all
  select 3, exists (select 1 from f join pg_trigger g on g.tgfoid = f.oid
       where g.tgrelid = to_regclass('osp_private.api_keys') and g.tgname = 'api_key_scope_family_guard'
          and not g.tgisinternal and g.tgenabled in ('O','A') and g.tgtype = 19
          and not f.prosecdef and f.prosrc like '%OLD.scopes%IS DISTINCT FROM%NEW.scopes%'
          and f.prosrc like '%''estimat''%' and f.prosrc like '%''doc_review''%' and f.prosrc like '%''tenders''%' and f.prosrc like '%''dc_requests''%' and f.prosrc like '%''dc_requests_create''%'
          and f.prosrc like '%''counterparties_read''%' and f.prosrc like '%''counterparties_focus_read''%'
          and f.prosrc like '%''counterparties_focus_import''%'),
       'смену семейства ключа (расценки, EstiMat, выгрузка заявок, «Тендеры», «Заявки на ДС» — полный и только создание, контрагенты) блокирует триггер до правки строки'
  union all
  select 4, (select count(*) from t where relrowsecurity and relforcerowsecurity and relacl is null
       and (select count(*) from pg_policy p where p.polrelid = t.oid) = 1
       and exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polname = 'osp_internal'
          and pg_get_expr(p.polqual,p.polrelid) like '%bypass()%'
          and pg_get_expr(p.polwithcheck,p.polrelid) like '%bypass()%')) = 2
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public',n.oid,'USAGE')),
       'обе таблицы ключей закрыты: FORCE RLS, только служебный пропуск, никаких новых выдач'
  union all
  select 5, (select count(*) from cols) = 4
       and (select count(*) from cols where (name, typ, not_null) in (('dc_request_id', 'uuid', true), ('api_key_id', 'uuid', true),
            ('input_hash', 'text', true), ('created_at', 'timestamp with time zone', true))) = 4
       and exists (select 1 from cons where contype = 'p' and def = 'PRIMARYKEY(dc_request_id)')
       and exists (select 1 from cons where contype = 'f' and convalidated and confdeltype = 'c' and confrelid = to_regclass('public.dc_requests'))
       and exists (select 1 from cons where contype = 'f' and convalidated and confdeltype = 'c' and confrelid = to_regclass('osp_private.api_keys'))
       and exists (select 1 from cons where contype = 'c' and convalidated and def like '%input_hash~''^[0-9a-f]{64}$''%'),
       'заявки, созданные ключом: заявка (одна запись), ключ, отпечаток запроса, время; уходят вместе с заявкой'
  union all
  select 6, exists (select 1 from pg_class o where o.oid = to_regclass('osp_private.dc_request_api_origins')
            and o.relrowsecurity and o.relforcerowsecurity
            and not exists (select 1 from aclexplode(o.relacl) a where a.grantee <> o.relowner))
       and (select count(*) from pg_policy p where p.polrelid = to_regclass('osp_private.dc_request_api_origins')) = 1
       and exists (select 1 from pg_policy p where p.polrelid = to_regclass('osp_private.dc_request_api_origins') and p.polname = 'osp_internal'
            and pg_get_expr(p.polqual, p.polrelid) like '%bypass()%' and pg_get_expr(p.polwithcheck, p.polrelid) like '%bypass()%'),
       'таблица заявок, созданных ключом, закрыта: FORCE RLS, только служебный пропуск, выдач нет'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
