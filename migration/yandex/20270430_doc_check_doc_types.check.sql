-- После 20270430_doc_check_doc_types: шесть типов документа, архивные три не назначить, реестр и окна знают новые типы.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции. Последняя строка —
-- сведения: сколько заявок с архивными и с новыми типами (только числа).
with
req as (
  select to_regclass('public.doc_check_requests') as oid
),
con as (
  select pg_get_constraintdef(c.oid) as def from pg_constraint c, req
  where c.conrelid = req.oid and c.conname = 'doc_check_requests_doc_type_check'
),
trg as (
  select t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) as def from pg_trigger t, req
  where t.tgrelid = req.oid and not t.tgisinternal
),
fns as (
  select p.proname, p.prosecdef, p.prosrc, coalesce(array_to_string(p.proconfig, ','), '') as cfg, pg_get_function_result(p.oid) as result
  from pg_proc p
  where p.oid in (to_regprocedure('public.doc_check_type_base(text)'), to_regprocedure('public.doc_check_type_title(text)'),
                  to_regprocedure('public.doc_check_type_archived()'), to_regprocedure('public.doc_check_registry_doc_create(uuid, text)'),
                  to_regprocedure('public.dp_conclusion_contract_create(uuid, text)'),
                  to_regprocedure('public.doc_check_dp_conclusion_contract()'), to_regprocedure('public.doc_check_assign_alert()'),
                  to_regprocedure('public.doc_check_assign_my_alerts()'), to_regprocedure('public.dp_request_my_alerts()'))
),
checks(n, ok, what) as (
  select 1, coalesce((select bool_and(strpos(con.def, quote_literal(v)) > 0) from con, unnest(array['check_contract', 'check_sale',
                        'check_ds', 'conclude_dp', 'conclude_sale', 'conclude_other', 'dp', 'ds', 'dp_conclusion']) v), false),
         'тип документа: шесть новых значений и три архивных'
  union all
  select 2, coalesce((select tgenabled = 'O' and def like '%BEFORE INSERT OR UPDATE OF doc_type%' from trg
                      where tgname = 'doc_check_type_archived'), false),
         'архивный тип не назначить: триггер doc_check_type_archived включён'
  union all
  select 3, coalesce((select prosrc like '%''dp'', ''ds'', ''dp_conclusion''%' and prosrc not like '%auth.uid%' from fns
                      where proname = 'doc_check_type_archived'), false),
         'запрет — на все три архивных типа и без исключений по людям'
  union all
  select 4, coalesce((select tgenabled = 'O' and def not like '% WHEN %' from trg where tgname = 'doc_check_dp_conclusion_contract'), false),
         'запись в «Реестр по договорам» заводят все типы'
  union all
  select 5, (select count(*) = 3 and bool_and(prosrc like '%doc_check_type_base%') from fns
             where proname in ('doc_check_registry_doc_create', 'dp_conclusion_contract_create', 'doc_check_dp_conclusion_contract')),
         'функции реестра различают типы по doc_check_type_base'
  union all
  select 6, coalesce((select tgenabled = 'O' and def like '%conclude_dp%' and def like '%conclude_sale%' and def like '%conclude_other%'
                      from trg where tgname = 'doc_check_dp_conclusion_alert'), false),
         'окно о новой заявке — по всем трём типам «Заключения договора»'
  union all
  select 7, exists (select 1 from fns where proname = 'dp_request_my_alerts' and result like '%alerted_at timestamp with time zone, doc_type text)'),
         'dp_request_my_alerts(): в ответе вид заявки'
  union all
  select 8, (select count(*) = 2 and bool_and(prosrc like '%''conclude_dp'', ''dp_conclusion''%') from fns
             where proname in ('doc_check_assign_alert', 'doc_check_assign_my_alerts')),
         'инженер тендера — у договора подряда на заключении и архивного «Заключения ДП»'
  union all
  select 9, (select count(*) = 6 and bool_and(prosecdef and cfg like '%application_name=osp:internal%' and cfg like '%search_path=public%')
             from fns where proname not in ('doc_check_type_base', 'doc_check_type_title', 'doc_check_type_archived')),
         'служебные функции — с отметкой osp:internal и своим search_path'
  union all
  select 101, true, 'информация: заявок с архивными типами — ' || count(*) filter (where doc_type in ('dp', 'ds', 'dp_conclusion'))
         || ', с новыми — ' || count(*) filter (where doc_type not in ('dp', 'ds', 'dp_conclusion'))
  from public.doc_check_requests
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
