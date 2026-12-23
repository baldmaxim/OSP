-- После 20270406_doc_check_request_processing: закрытая таблица журнала обработки ИИ по хешу корпуса документов заявки ДП/ДС —
-- столбцы, ограничения (формат хеша, статус, согласованность и порядок дат, уникальность), внешние ключи с каскадом, индексы,
-- правила по строкам (FORCE RLS, единственное правило — служебный пропуск), отсутствие выдач и комментарии.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до применения (в том числе без таблицы и без схемы) — FAIL, а не ошибка.
with
tbl as (
  select c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c where c.oid = to_regclass('osp_private.doc_check_request_processing')
),
cols as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as not_null,
         pg_get_expr(d.adbin, d.adrelid) as def, a.attacl is not null as has_acl
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = to_regclass('osp_private.doc_check_request_processing') and a.attnum > 0 and not a.attisdropped
),
cons as (
  select c.conname::text as name, c.convalidated as valid, c.contype, c.confdeltype, c.confrelid,
         regexp_replace(pg_get_constraintdef(c.oid), '\s', '', 'g') as def,
         (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as keycols,
         (select array_agg(a.attname::text order by k.ord) from unnest(c.confkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum) as refcols
  from pg_constraint c
  where c.conrelid = to_regclass('osp_private.doc_check_request_processing')
),
idx as (
  select i.indexname::text as name, regexp_replace(i.indexdef, '\s+', ' ', 'g') as def from pg_indexes i
  where i.schemaname = 'osp_private' and i.tablename = 'doc_check_request_processing'
),
pol as (
  select p.polname::text as name, p.polcmd, p.polroles, pg_get_expr(p.polqual, p.polrelid) as qual, pg_get_expr(p.polwithcheck, p.polrelid) as wcheck
  from pg_policy p where p.polrelid = to_regclass('osp_private.doc_check_request_processing')
),
checks(n, ok, what) as (
  select 1, (select count(*) from cols) = 10
       and (select count(*) from cols where (name, typ, not_null) in (('id', 'uuid', true), ('request_id', 'uuid', true), ('corpus_hash', 'text', true),
            ('api_key_id', 'uuid', true), ('status', 'text', true), ('exported_at', 'timestamp with time zone', false),
            ('started_at', 'timestamp with time zone', false), ('finished_at', 'timestamp with time zone', false),
            ('created_at', 'timestamp with time zone', true), ('updated_at', 'timestamp with time zone', true))) = 10
       and (select count(*) from cols where (name, def) in (('id', 'gen_random_uuid()'), ('created_at', 'now()'), ('updated_at', 'now()'))) = 3
       and (select count(*) from cols where def is not null) = 3,
       'журнал обработки: 10 столбцов нужных типов; заявка, хеш, ключ API и статус обязательны; три даты событий пусты по умолчанию; время сервера — now()'
  union all
  select 2, exists (select 1 from cons where contype = 'p' and valid and keycols = array['id']::text[])
       and exists (select 1 from cons where name = 'doc_check_request_processing_uniq' and contype = 'u' and valid
                   and keycols = array['request_id', 'corpus_hash', 'api_key_id']::text[]),
       'журнал обработки: первичный ключ id; одна запись на заявку, хеш корпуса и ключ API (doc_check_request_processing_uniq)'
  union all
  select 3, (select count(*) from cons where contype = 'c' and valid and name like 'doc\_check\_request\_processing\_%') = 4
       and exists (select 1 from cons where name = 'doc_check_request_processing_hash_check' and contype = 'c'
                   and def like '%corpus_hash~''^[0-9a-f]{64}$''%')
       and exists (select 1 from cons where name = 'doc_check_request_processing_status_check' and contype = 'c'
                   and def like '%status=ANY(ARRAY[''exported''::text,''processing''::text,''done''::text,''failed''::text])%')
       and exists (select 1 from cons where name = 'doc_check_request_processing_state_check' and contype = 'c'
                   and def like '%(status<>''exported''::text)OR((exported_atISNOTNULL)AND(started_atISNULL)AND(finished_atISNULL))%'
                   and def like '%AND((status<>''processing''::text)OR((started_atISNOTNULL)AND(finished_atISNULL)))%'
                   and def like '%AND((status<>ALL(ARRAY[''done''::text,''failed''::text]))OR(finished_atISNOTNULL))%')
       and exists (select 1 from cons where name = 'doc_check_request_processing_order_check' and contype = 'c'
                   and def like '%(started_atISNULL)OR(exported_atISNULL)OR(started_at>=exported_at)%'
                   and def like '%AND((finished_atISNULL)OR(started_atISNULL)OR(finished_at>=started_at))%'
                   and def like '%AND((finished_atISNULL)OR(exported_atISNULL)OR(finished_at>=exported_at))%'),
       'журнал обработки: хеш — 64 знака 0-9a-f (нижний регистр); статус из четырёх; «выгружено» — только дата выгрузки, «в работе» — есть начало и нет конца, «обработано» и «ошибка» — есть конец; даты по порядку выгружено ≤ начато ≤ закончено'
  union all
  select 4, (select count(*) from cons where contype = 'f') = 2
       and exists (select 1 from cons where name = 'doc_check_request_processing_request_id_fkey' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['request_id']::text[] and refcols = array['id']::text[] and confrelid = to_regclass('public.doc_check_requests'))
       and exists (select 1 from cons where name = 'doc_check_request_processing_api_key_id_fkey' and contype = 'f' and valid and confdeltype = 'c'
                   and keycols = array['api_key_id']::text[] and refcols = array['id']::text[] and confrelid = to_regclass('osp_private.api_keys')),
       'журнал обработки: заявка (public.doc_check_requests) и ключ API (osp_private.api_keys) — внешними ключами, удаление любого уносит записи каскадом'
  union all
  select 5, exists (select 1 from idx where name = 'doc_check_request_processing_updated_idx' and def like '%USING btree (updated_at, id)%' and def not like '%UNIQUE%')
       and exists (select 1 from idx where name = 'doc_check_request_processing_key_idx' and def like '%USING btree (api_key_id)%' and def not like '%UNIQUE%')
       and exists (select 1 from idx where name = 'doc_check_request_processing_uniq' and def like '%UNIQUE INDEX%(request_id, corpus_hash, api_key_id)%'),
       'журнал обработки: индекс сводки (updated_at, id), индекс ключа API для каскада и уникальный индекс (заявка, хеш, ключ)'
  union all
  select 6, (select count(*) from tbl where relrowsecurity and relforcerowsecurity) = 1
       and (select count(*) from pol) = 1
       and exists (select 1 from pol where name = 'osp_internal' and polcmd = '*' and polroles = array[0::oid]
                   and qual like '%bypass()%' and wcheck like '%bypass()%'),
       'журнал обработки закрыт: правила по строкам включены и действуют на владельца (FORCE RLS), единственное правило — служебный пропуск'
  union all
  select 7, exists (select 1 from tbl)
       and not exists (select 1 from tbl, aclexplode(coalesce(tbl.relacl, acldefault('r', tbl.relowner))) x where x.grantee <> tbl.relowner)
       and not exists (select 1 from cols where has_acl)
       and exists (select 1 from pg_namespace n where n.nspname = 'osp_private' and not has_schema_privilege('public', n.oid, 'USAGE')),
       'журнал обработки: никому ничего не выдано (ни на таблицу, ни на столбцы; ни anon, authenticated, service_role, ни PUBLIC); схема osp_private не открыта PUBLIC'
  union all
  select 8, exists (select 1 from tbl)
       and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname = 'public' and c.relname = 'doc_check_request_processing'),
       'журнал обработки только в закрытой схеме osp_private: в public таблицы с таким именем нет (шлюзу и PostgREST она не видна)'
  union all
  select 9, exists (select 1 from tbl where obj_description(tbl.oid, 'pg_class') is not null)
       and (select count(*) from tbl, cols where col_description(tbl.oid, (select a.attnum from pg_attribute a where a.attrelid = tbl.oid and a.attname = cols.name)) is not null) = 10,
       'журнал обработки: у таблицы и у каждого из 10 столбцов есть комментарий'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
