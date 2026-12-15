-- После 20270318_counterparty_status_inactive_data: «Малых сумм» нет, удалённых из-за упразднения компании не осталось —
-- они «Неактивна» и не удалены; на каждого вернувшегося в журнале есть restored и status_changed от «Миграция 20270318».
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
mig as (
  select counterparty_id, event_type, new_value from public.counterparty_audit_log where changed_by_name = 'Миграция 20270318'
),
restored as (select distinct counterparty_id from mig where event_type = 'restored'),
to_inactive as (select distinct counterparty_id from mig where event_type = 'status_changed' and new_value = '"inactive"'::jsonb),
checks(n, ok, what) as (
  select 1, not exists (select 1 from public.counterparties where status::text = 'limited'),
         'контрагентов «Малые суммы» нет; переведено в «Действующий»: '
           || (select count(*) from mig where event_type = 'status_changed' and new_value = '"active"'::jsonb)
  union all
  select 2, not exists (
              select 1 from public.counterparties c
              where c.deleted_at is not null and c.status::text is distinct from 'blacklist'
                and (coalesce(c.notes, '') ilike '%упразднен%'
                     or exists (select 1 from public.counterparty_audit_log l
                                where l.counterparty_id = c.id and l.event_type = 'soft_deleted'
                                  and l.description ilike '%по Контур.Фокус%'))),
         'удалённых из-за упразднения компании не осталось; переведено в «Неактивна»: ' || (select count(*) from to_inactive)
  union all
  select 3, (select count(*) from restored) = (select count(*) from to_inactive)
            and not exists (select 1 from restored r where r.counterparty_id not in (select counterparty_id from to_inactive))
            and not exists (select 1 from public.counterparties c join to_inactive t on t.counterparty_id = c.id
                            where c.deleted_at is not null or c.status::text <> 'inactive'),
         'вернувшиеся из «Удалённых» — «Неактивна», не удалены, в журнале по событию restored и status_changed'
  union all
  select 4, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.counterparties'::regclass),
         'counterparties: RLS включён и действует на владельца'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
