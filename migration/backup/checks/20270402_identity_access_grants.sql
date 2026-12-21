-- После 20270402_identity_access_grants: идентификатор допуска, отметка и причина отзыва на связи учётки СУ-10.
-- Только каталог (без чтения строк osp_auth: они закрыты отметкой модуля входа), до применения — FAIL, а не ошибка.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), копия — migration/backup/checks/.
with
col as (
  select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) as dflt
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = to_regclass('osp_auth.identity_links') and a.attnum > 0 and not a.attisdropped
),
t as (
  select relrowsecurity, relforcerowsecurity from pg_class where oid = to_regclass('osp_auth.identity_links')
),
c as (
  select convalidated, regexp_replace(pg_get_constraintdef(oid), '\s', '', 'g') as def
  from pg_constraint where conrelid = to_regclass('osp_auth.identity_links') and contype = 'c' and conname = 'identity_links_access_check'
),
pol as (
  select coalesce(qual, '') as qual, coalesce(with_check, '') as chk from pg_policies
  where schemaname = 'osp_auth' and tablename = 'identity_links' and policyname = 'osp_auth_only'
),
checks(n, ok, what) as (
  select 1, exists (select 1 from col where name = 'access_grant' and typ = 'uuid' and attnotnull and dflt like '%gen_random_uuid()%'),
         'связь СУ-10: access_grant — uuid NOT NULL, новое значение по умолчанию (у прежних строк свои)'
  union all
  select 2, exists (select 1 from col where name = 'access_revoked_at' and typ = 'timestamp with time zone' and not attnotnull and dflt is null),
         'связь СУ-10: access_revoked_at — timestamptz, NULL означает действующий допуск'
  union all
  select 3, exists (select 1 from col where name = 'access_revoked_reason' and typ = 'text' and not attnotnull and dflt is null),
         'связь СУ-10: access_revoked_reason — text, пуст у действующего допуска'
  union all
  select 4, exists (select 1 from c where convalidated
       and def like '%access_revoked_atISNULL%access_revoked_reasonISNULL%'
       and def like '%access_revoked_atISNOTNULL%access_revoked_reasonISNOTNULL%char_length(access_revoked_reason)%'),
         'отзыв — время и причина вместе (или оба пусты), причина до 100 знаков'
  union all
  select 5, (select count(*) from t where relrowsecurity and relforcerowsecurity) = 1
            and (select count(*) from pol where qual like '%osp:auth%' and chk like '%osp:auth%') = 1
            and (select count(*) from pg_policies where schemaname = 'osp_auth' and tablename = 'identity_links') = 1,
         'связи СУ-10 по-прежнему только с отметкой модуля входа (osp:auth): правила по строкам, одна политика'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
