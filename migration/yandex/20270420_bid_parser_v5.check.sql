-- После 20270420_bid_parser_v5: доверенные версии разбора ВОР — в одной функции, четыре функции спрашивают её.
-- Строки «OK …» / «FAIL …»; выполняется в транзакции миграции (migrate.sh), с отметкой служебной операции. До миграции
-- отвечает FAIL, а не ошибкой: функция вызывается строкой и только когда она есть.
with
known as (select p.prosecdef, p.proconfig, p.provolatile from pg_proc p where p.oid = to_regprocedure('osp_private.bid_parser_known(text)')),
-- признаки четырёх функций прежние: у служебных — отметка пропуска, у bid_known_positions её нет и не было
fn(sig, definer, settings) as (values
  ('osp_private.bid_known_positions(uuid,text[])', false, array['search_path=public, pg_temp']),
  ('public.bid_positions(uuid)', true, array['search_path=public, pg_temp', 'application_name=osp:internal']),
  ('public.bid_vor_changes(uuid)', true, array['search_path=public, pg_temp', 'application_name=osp:internal']),
  ('osp_private.bid_kp_grown(uuid,uuid[],uuid[],uuid[],timestamptz)', true, array['search_path=public, pg_temp', 'application_name=osp:internal'])),
def as (select f.definer, f.settings, p.prosecdef, p.proconfig, p.provolatile, p.prosrc
        from fn f left join pg_proc p on p.oid = to_regprocedure(f.sig)),
versions as (
  select coalesce(v.source_version, '—') as version, count(*) as n
  from (select source_version from osp_private.bid_vor_files
        union all select source_version from osp_private.bid_vor_archive) v
  group by 1),
checks(n, ok, what) as (
  select 1, case when not exists (select 1 from known) then false
                 else (xpath('/row/ok/text()', query_to_xml(
                   'select osp_private.bid_parser_known(''bid:3'') and osp_private.bid_parser_known(''bid:4'')
                       and osp_private.bid_parser_known(''bid:5'') and not osp_private.bid_parser_known(''bid:2'')
                       and not osp_private.bid_parser_known('''') as ok', false, true, '')))[1]::text = 'true' end,
         'bid_parser_known знает bid:3, bid:4, bid:5 и не знает bid:2 и пустую версию'
  union all
  select 2, coalesce((select not prosecdef and proconfig is null and provolatile = 'i' from known), false),
         'bid_parser_known — обычная неизменяемая функция, не служебная'
  union all
  select 3, (select bool_and(coalesce(prosrc like '%bid_parser_known(%' and prosrc not like '%source_version IN (%', false)) from def),
         'четыре функции спрашивают bid_parser_known, своего списка версий в них нет'
  union all
  select 4, (select bool_and(coalesce(prosecdef = definer and proconfig @> settings and settings @> proconfig and provolatile = 's', false)) from def),
         'признаки четырёх функций прежние: служебность, отметка пропуска, search_path'
  union all
  -- Справочно: сколько разборов (вместе с архивом удалённых ведомостей) по версиям.
  select 5, true,
         'разборов по версиям: ' || coalesce((select string_agg(version || ' — ' || n, ', ' order by version) from versions), 'нет')
)
select case when ok then 'OK' else 'FAIL' end || ' ' || what from checks order by n;
