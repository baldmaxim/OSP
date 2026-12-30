-- После 20270433_doc_check_main_contract: закрытая таблица «заявка на ДС → основной договор» для «ИИ-анализа» и её четыре функции.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения — FAIL, а не ошибка.
with
tbl as (
  select c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c where c.oid = to_regclass('osp_private.doc_check_main_contracts')
),
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null, a.attacl is not null as has_acl,
         col_description(t.oid, a.attnum) as note
  from tbl t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
),
cons as (
  select c.conname::text as name, c.contype, c.confdeltype, c.confrelid, c.convalidated as valid, pg_get_constraintdef(c.oid) as def,
         (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as keycols
  from tbl t join pg_constraint c on c.conrelid = t.oid
),
pol as (
  select p.polname::text as name, p.polcmd, p.polroles, pg_get_expr(p.polqual, p.polrelid) as qual, pg_get_expr(p.polwithcheck, p.polrelid) as wcheck
  from tbl t join pg_policy p on p.polrelid = t.oid
),
fn as (
  select p.proname::text as name, p.prosecdef, coalesce(p.proconfig, '{}'::text[]) as config, p.proacl, p.proowner
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'osp_private' and p.proname like 'doc\_check\_main\_contract\_%'
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols) = 6
       and (select count(*) from cols where (name, typ, not_null) in (('request_id', 'uuid', true), ('contract_id', 'uuid', true),
            ('source', 'text', true), ('chosen_by', 'uuid', false), ('chosen_by_name', 'text', false), ('chosen_at', 'timestamp with time zone', true))) = 6
       and (select count(*) from cols where note is not null) = 6,
       'Основной договор: 6 столбцов нужных типов с комментариями'
  union all
  select 2, exists (select 1 from cons where contype = 'p' and valid and keycols = array['request_id']::text[])
       and exists (select 1 from cons where contype = 'f' and valid and confdeltype = 'c' and keycols = array['request_id']::text[]
                   and confrelid = to_regclass('public.doc_check_requests'))
       and exists (select 1 from cons where contype = 'f' and valid and confdeltype = 'c' and keycols = array['contract_id']::text[]
                   and confrelid = to_regclass('public.contracts'))
       and exists (select 1 from cons where name = 'doc_check_main_contracts_source_check' and valid and def like '%auto%lawyer%')
       and to_regclass('osp_private.doc_check_main_contracts_contract_idx') is not null,
       'Основной договор: один на заявку, уходит вместе с заявкой или договором; источник — портал или юрист'
  union all
  select 3, exists (select 1 from tbl where relrowsecurity and relforcerowsecurity)
       and (select count(*) from pol) = 1
       and exists (select 1 from pol where name = 'osp_internal' and polcmd = '*' and polroles = array[0::oid]
                   and qual like '%bypass()%' and wcheck like '%bypass()%')
       and not exists (select 1 from tbl, aclexplode(coalesce(tbl.relacl, acldefault('r', tbl.relowner))) x where x.grantee <> tbl.relowner)
       and not exists (select 1 from cols where has_acl),
       'Основной договор закрыт: единственное правило — служебный пропуск, никому ничего не выдано'
  union all
  select 4, (select count(*) from fn) = 4
       and (select count(*) from fn where name in ('doc_check_main_contract_rule', 'doc_check_main_contract_state', 'doc_check_main_contract_set',
              'doc_check_main_contract_release') and prosecdef and config @> array['application_name=osp:internal']) = 4
       and not exists (select 1 from fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) x where x.grantee <> fn.proowner),
       'Основной договор: 4 служебные функции; выполнять их, кроме владельца, некому'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
