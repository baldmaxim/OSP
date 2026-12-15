-- После 20270322_object_gpr_6_2: у «Событие 6.2» ГПР заполнен из Приложения 3 к ДГП — 236 позиций, 32 группы, № 66 —
-- «19-м этаже», исходный график = датам документа, в истории одна запись «import» от «Миграция 20270322». Объекта нет
-- (стенд) или ГПР был заполнен раньше (миграция его не трогала) — OK с пояснением.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
obj as (select 'b36691aa-3be5-4be1-9d95-51b66da602e1'::uuid as id),
has_obj as (select exists (select 1 from public.objects o join obj on obj.id = o.id) as v),
mig as (select l.* from public.object_gsr_log l join obj on obj.id = l.object_id where l.changed_by_name = 'Миграция 20270322'),
it as (select i.* from public.object_gsr_items i join obj on obj.id = i.object_id),
checks(n, ok, what) as (
  select 1, not (select v from has_obj)
            or ((select count(*) from mig) = 1 and (select count(*) from it) = 236
                and (select count(distinct parent_id) from it where parent_id is not null) = 32
                and (select count(*) from it where parent_id is null) = 21)
            or ((select count(*) from mig) = 0 and (select count(*) from it) > 0),
         case when not (select v from has_obj) then 'ГПР 6.2: объекта нет — миграция пропущена'
              when (select count(*) from mig) = 0 and (select count(*) from it) > 0 then 'ГПР 6.2: был заполнен раньше — не тронут'
              else 'ГПР 6.2: 236 позиций, 32 группы, 21 верхнего уровня, одна запись «import»' end
  union all
  select 2, not (select v from has_obj) or (select count(*) from mig) = 0
            or (select count(*) from it where pos_no = '66' and code = '06.02-24'
                and name = 'Монтаж облицовки на 19-м этаже (жилая часть)'
                and customer_start = date '2028-01-24' and customer_end = date '2028-02-22') = 1,
         'ГПР 6.2: № 66 (06.02-24) — облицовка 19-го этажа, сроки 24.01.2028–22.02.2028'
  union all
  select 3, not (select v from has_obj) or (select count(*) from mig) = 0
            or (not exists (select 1 from it where customer_start is distinct from baseline_start or customer_end is distinct from baseline_end)
                and (select count(*) from it where customer_start is null and customer_end is null) = 1
                and (select count(*) from public.object_gsr_log l join obj on obj.id = l.object_id where l.entity <> 'import'
                     and l.changed_at >= (select min(changed_at) from mig)) = 0),
         'ГПР 6.2: исходный график = датам документа, без сроков — одна позиция (№ 10), построчной истории нет'
  union all
  select 4, (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.object_gsr_items'::regclass),
         'object_gsr_items: RLS включён и действует на владельца'
)
select case when ok is true then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
