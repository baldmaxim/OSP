-- Проверка Э2: до миграции FAIL, не ошибка. Каталог и сверка материализованных источников
-- (выполняется с правами служебной операции). Данные портала не меняются.
with fn as (
  select p.oid, p.proname, p.prosecdef, p.proconfig, pg_get_functiondef(p.oid) as body,
         pg_get_function_result(p.oid) as result
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('contractor_kp_item_open','tender_proposal_current_guard','tender_estimate_archive_guard','kp_rates_lookup','tender_estimate_replace','tender_proposal_replace')
), pol as (
  select tablename, policyname, qual, with_check from pg_policies
    where schemaname = 'public' and tablename in ('tender_estimate_items', 'tender_counterparty_proposals')
), mv as (
  select definition from pg_matviews where schemaname = 'public' and matviewname = 'kp_rates_registry_mv'
), cols as (
  select count(*) as n from pg_attribute
    where attrelid = to_regclass('public.kp_rates_registry') and not attisdropped
      and attname in ('estimate_version_id','estimate_version_seq','estimate_version_created_at','estimate_version_superseded_at')
), checks(n, ok, what) as (
  select 1, exists (select 1 from fn where proname = 'contractor_kp_item_open' and prosecdef
                        and body like '%i.superseded_at IS NULL%')
     and exists (select 1 from pol where tablename = 'tender_estimate_items' and policyname = 'portal_contractor_select'
                   and qual like '%superseded_at IS NULL%' and qual like '%is_my_tender%')
     and exists (select 1 from pol where tablename = 'tender_counterparty_proposals' and policyname = 'portal_contractor_select'
                   and qual like '%superseded_at IS NULL%' and qual like '%current_counterparty_id%')
     and exists (select 1 from pol where tablename = 'tender_counterparty_proposals' and policyname = 'portal_contractor_insert'
                   and with_check like '%contractor_kp_item_open%')
     and exists (select 1 from pol where tablename = 'tender_counterparty_proposals' and policyname = 'portal_contractor_delete'
                   and qual like '%contractor_kp_item_open%'),
    'кабинет: только текущие позиции и свои КП на текущие позиции'
  union all
  select 2, exists (select 1 from fn where proname = 'tender_proposal_current_guard' and prosecdef
                      and body like '%FOR KEY SHARE%' and body like '%superseded_at IS NULL%')
      and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.tender_counterparty_proposals')
                    and tgname = 'tender_proposal_current_guard' and tgenabled <> 'D'
                    and tgtype & 31 = 31),
    'сторож КП: прежние предложения защищены от записи и удаления, включая гонку с заменой ВОР'
  union all
  select 8, exists (select 1 from fn where proname = 'tender_estimate_archive_guard'
                       and body like '%OLD.superseded_at IS NOT NULL%')
      and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.tender_estimate_items')
                    and tgname = 'tender_estimate_archive_guard' and tgenabled <> 'D'
                    and tgtype & 19 = 19),
    'сторож сохранённого состава прежней версии: UPDATE запрещён'
  union all
  select 9, exists (select 1 from fn where proname = 'tender_proposal_replace' and prosecdef
                       and body like '%tender_estimate_scope:%' and body like '%p_expected_versions%'
                       and body like '%doc_check_scope()%' and body like '%FOR SHARE%'
                       and body like '%IF p_clear THEN%' and body like '%request_sent%')
      and exists (select 1 from fn where proname = 'tender_estimate_replace' and prosecdef
                       and body like '%tender_estimate_scope:%' and body like '%doc_check_scope()%' and body like '%FOR SHARE%')
      and exists (select 1 from pg_attribute where attrelid = to_regclass('public.tender_counterparty_proposals')
                    and attname = 'proposal_group_id' and not attisdropped)
      and exists (select 1 from pg_attribute where attrelid = to_regclass('public.tender_proposal_files')
                    and attname = 'import_source' and attnotnull and not attisdropped)
      and exists (select 1 from pg_index where indexrelid = to_regclass('public.tender_proposal_files_import_source_key')
                    and indisunique and indisvalid and indpred is not null)
      and exists (select 1 from mv where definition like '%f.proposal_group_id = p.proposal_group_id%' and definition like '%f.import_source%'),
    'атомарная замена КП: общий замок с Э1, ожидаемые версии и точная группа файла'
  union all
  select 3, (select n from cols) = 4
      and exists (select 1 from mv where definition like '%tender_estimate_versions%'
                       and definition like '%estimate_version_id%')
      and exists (select 1 from pg_views where schemaname = 'public' and viewname = 'kp_rates_registry'
                   and definition like '%osp_registry_reader%'),
    'реестр: метаданные версии и прежнее ограничение чтения'
  union all
  select 4, exists (select 1 from pg_index where indrelid = to_regclass('public.kp_rates_registry_mv')
                       and indexrelid = to_regclass('public.idx_kp_rates_mv_id') and indisunique and indisvalid),
    'реестр: уникальный индекс для обновления без блокировки чтения'
  union all
  select 5, exists (select 1 from fn where proname = 'kp_rates_lookup' and not prosecdef
                      and result like '%estimate_version_seq integer%' and result like '%estimate_version_created_at timestamp with time zone%'
                      and body like '%FROM public.kp_rates_registry%'),
    'поиск похожих цен: версия в результате, доступ через прежнее представление'
  union all
  select 6, case when (select n from cols) <> 4 or to_regclass('public.tender_estimate_versions') is null
                      or not exists (select 1 from mv where definition like '%estimate_version_id%') then false
        else (xpath('/row/ok/text()', query_to_xml(
          'select not exists (select 1 from public.kp_rates_registry_mv r
             left join public.tender_estimate_versions v on v.id = r.estimate_version_id
             where (r.source_kind = ''kp'' and (v.id is null or r.estimate_version_seq is distinct from v.seq
                    or r.estimate_version_created_at is distinct from v.created_at
                    or r.estimate_version_superseded_at is distinct from v.superseded_at))
                or (r.source_kind <> ''kp'' and r.estimate_version_id is not null)) as ok',
          false, true, '')))[1]::text = 'true' end,
    'в каждой расценке из КП — своя версия; у цен сайта — без версии вкладки'

  union all
  select 7, coalesce((select has_function_privilege('authenticated', oid, 'EXECUTE') and
           not has_function_privilege('anon', oid, 'EXECUTE') from fn where proname = 'kp_rates_lookup'), false)
           and coalesce((select not has_function_privilege('anon', oid, 'EXECUTE') and
           not has_function_privilege('authenticated', oid, 'EXECUTE') from fn where proname = 'tender_proposal_current_guard'), false),
    'права прежние: поиск КП вошедшему, сторож напрямую не вызывается'
  union all
  select 10, coalesce((select has_function_privilege('authenticated', oid, 'EXECUTE')
           and not has_function_privilege('anon', oid, 'EXECUTE') from fn where proname = 'tender_proposal_replace'), false),
    'RPC замены КП — только вошедшему, собственная проверка прав и версий'
)
select case when ok then 'OK ' else 'FAIL ' end || what from checks order by n;
