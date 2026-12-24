-- После 20270415_tender_proposal_marks: таблица цветов шапок «Сводных КП» — тендер × компания × цвет, читает просмотр
-- «Тендеров», пишет только правка «Тендеров», правила по строкам действуют и на владельца.
-- Только чтение каталога; строки «OK …» / «FAIL …»; до миграции — FAIL, а не ошибка.
-- Выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
tbl as (select c.oid, c.relrowsecurity and c.relforcerowsecurity as forced from pg_class c
        where c.oid = to_regclass('public.tender_proposal_marks')),
col as (
  select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull from pg_attribute a
  where a.attrelid = to_regclass('public.tender_proposal_marks') and a.attnum > 0 and not a.attisdropped
),
con as (
  select contype, confrelid, confdeltype, pg_get_constraintdef(oid) as def from pg_constraint
  where conrelid = to_regclass('public.tender_proposal_marks')
),
pol as (
  select policyname, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as chk from pg_policies
  where schemaname = 'public' and tablename = 'tender_proposal_marks'
),
checks(n, ok, what) as (
  select 1, coalesce((select forced from tbl), false),
         'tender_proposal_marks: правила по строкам включены и действуют на владельца'
  union all
  select 2, (select count(*) from col where attname in ('tender_id', 'counterparty_id', 'color', 'updated_at') and attnotnull) = 4
            and (select count(*) from col where attname in ('updated_by', 'updated_by_name')) = 2,
         'колонки: tender_id, counterparty_id, color, updated_at (обязательные), updated_by, updated_by_name'
  union all
  select 3, exists (select 1 from con where contype = 'p' and def = 'PRIMARY KEY (tender_id, counterparty_id)')
            and exists (select 1 from con where contype = 'c' and def like '%color%' and def like '%''green''%'
                          and def like '%''yellow''%' and def like '%''red''%')
            and exists (select 1 from con where contype = 'c' and def like '%char_length(updated_by_name)%200%'),
         'один цвет на тендер и компанию; цвет — green, yellow или red; имя автора не длиннее 200'
  union all
  select 4, exists (select 1 from con where contype = 'f' and confrelid = to_regclass('public.tenders') and confdeltype = 'c')
            and exists (select 1 from con where contype = 'f' and confrelid = to_regclass('public.counterparties') and confdeltype = 'c'),
         'цвет уходит вместе с тендером и с компанией'
  union all
  select 5, (select count(*) from pol where policyname = 'osp_internal') = 1
            and (select count(*) from pol where policyname <> 'osp_internal') = 4
            and (select count(*) from pol where policyname <> 'osp_internal' and qual || chk like '%role_in(%authenticated%') = 4,
         'пропуск служебных операций и четыре политики, каждая проверяет роль из токена'
  union all
  select 6, exists (select 1 from pol where cmd = 'SELECT' and qual like '%osp_can(%tenders%view%')
            and (select count(*) from pol where cmd in ('INSERT', 'UPDATE', 'DELETE') and qual || chk like '%osp_can(%tenders%edit%') = 3
            and not exists (select 1 from pol where qual || chk like '%tenders_materials%'),
         'читает просмотр «Тендеров»; пишет только правка «Тендеров»'
  union all
  select 7, (select count(*) from osp_meta.policy_roles where schema_name = 'public' and table_name = 'tender_proposal_marks'
               and roles = array['authenticated']) = 4,
         'роли политик записаны в osp_meta.policy_roles'
  union all
  select 8, exists (select 1 from pg_trigger tg where tg.tgrelid = to_regclass('public.tender_proposal_marks')
                      and tg.tgname = 'tender_proposal_marks_touch' and not tg.tgisinternal),
         'кто и когда менял цвет — ставит база'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
