-- Проверка после 20270318_counterparty_status_inactive_data.sql. Каждая строка — «OK …» или «FAIL …».
-- Только чтение. Выполняется на копии (rehearse.sh) и на проде в SQL Editor после миграции.
-- До миграции отвечает FAIL, а не падает: статусы сравниваются текстом (status::text), без приведения к ENUM.
with
mig as (
  select counterparty_id, event_type, new_value from public.counterparty_audit_log where changed_by_name = 'Миграция 20270318'
),
checks(n, ok, what) as (
  select 1, not exists (select 1 from public.counterparties where status::text = 'limited'),
         'контрагентов «Малые суммы» нет'
  union all
  select 2, not exists (
              select 1 from public.counterparties c
              where c.deleted_at is not null and c.status::text is distinct from 'blacklist'
                and (coalesce(c.notes, '') ilike '%упразднен%'
                     or exists (select 1 from public.counterparty_audit_log l
                                where l.counterparty_id = c.id and l.event_type = 'soft_deleted'
                                  and l.description ilike '%по Контур.Фокус%'))),
         'удалённых из-за упразднения компании не осталось; переведено миграцией в «Неактивна»: '
           || (select count(distinct counterparty_id) from mig where event_type = 'status_changed' and new_value = '"inactive"'::jsonb)
  union all
  select 3, (select relrowsecurity from pg_class where oid = 'public.counterparties'::regclass),
         'counterparties: RLS на месте'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
