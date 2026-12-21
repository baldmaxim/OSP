-- После 20270404_contractor_tender_result: итог тендера для подрядчика (bid_tender_result) и отказ отказавшейся организации в bid_can_edit.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции.
with
res as (select p.prosecdef, p.proconfig, p.prosrc from pg_proc p where p.oid = to_regprocedure('public.bid_tender_result(uuid,uuid)')),
edt as (select p.prosecdef, p.proconfig, p.prosrc from pg_proc p where p.oid = to_regprocedure('public.bid_can_edit(uuid)')),
checks(n, ok, what) as (
  select 1, coalesce((select prosecdef and proconfig @> array['application_name=osp:internal']
                             and proconfig @> array['search_path=public, pg_temp'] from res), false),
         'bid_tender_result — служебная функция с отметкой и search_path'
  union all
  select 2, coalesce(pg_get_function_result(to_regprocedure('public.bid_tender_result(uuid,uuid)'))
                       = 'TABLE(kind text, cheaper_pct integer, scope_note text)'
                     and pg_get_function_arguments(to_regprocedure('public.bid_tender_result(uuid,uuid)'))
                       = 'p_tender uuid, p_account uuid DEFAULT NULL::uuid', false),
         'bid_tender_result(p_tender, p_account) → (kind, cheaper_pct, scope_note) — без имён и сумм'
  union all
  select 3, coalesce((select prosrc like '%p_account IS NOT NULL%RAISE EXCEPTION%' and prosrc like '%public.is_admin()%'
                             and prosrc like '%p_account IS NULL%RAISE EXCEPTION%' and prosrc like '%osp_self_registered()%'
                      from res), false),
         'итог: подрядчик с p_account — отказ, администратор без p_account — отказ, прочие — отказ; учётке с регистрации — пусто'
  union all
  select 4, coalesce((select prosrc like '%tender_winners%' and prosrc like '%superseded_at IS NULL%' and prosrc like '%b.source <> ''supply''%'
                             and prosrc like '%v_my_kind = v_win_kind%' and prosrc like '%greatest(1, round(%'
                      from res), false),
         'итог: победители, сумма по текущему составу ВОР («файл», иначе «сайт»), процент — суммы одного вида, не меньше 1'
  union all
  select 5, coalesce((select prosecdef and proconfig @> array['application_name=osp:internal']
                             and prosrc like '%bid_access(p_tender)%' and prosrc like '%bid_tender_open(p_tender)%'
                             and prosrc like '%tc.status::text = ''declined''%'
                      from edt), false),
         'bid_can_edit — отказавшаяся организация (статус участника «Отказ») цены и анкету не меняет; прежние условия на месте'
  union all
  select 6, to_regclass('public.tender_winners') is not null and to_regprocedure('public.osp_self_registered()') is not null
            and exists (select 1 from pg_attribute a where a.attrelid = 'public.tender_estimate_items'::regclass
                          and a.attname = 'superseded_at' and not a.attisdropped)
            and exists (select 1 from pg_attribute a where a.attrelid = 'public.tender_bid_rates'::regclass
                          and a.attname = 'source' and not a.attisdropped),
         'опоры на месте: tender_winners, osp_self_registered(), superseded_at у строк ВОР, источник цены у расценки'
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
