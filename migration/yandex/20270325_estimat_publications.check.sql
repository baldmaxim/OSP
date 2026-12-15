WITH tbl(name) AS (VALUES ('estimat_vor_publications'),('estimat_publication_objects'),
 ('estimat_supply_doc_lineage'),('estimat_supply_source_lineage')),
fns(sig) AS (VALUES('estimat_publication_lock(uuid,text,text)'),('estimat_load_release(uuid,text,text,uuid)'),
 ('estimat_publication_guard()'),('estimat_vor_doc_insert_scope()'),('estimat_slot_estimate_name_guard()'),
 ('estimat_lock_estimate_scope(uuid)'),('tender_estimate_replace_impl(uuid,text,jsonb,uuid,text,uuid,uuid)'),
 ('estimat_contractor_manual_version(uuid,uuid)'),('estimat_supply_mapping(uuid)'),('estimat_supply_source_mapping_guard()'),
 ('estimat_supply_doc_lineage_write()'),('estimat_supply_source_lineage_write()')),
checks(n,ok,what) AS (
 SELECT 1,(SELECT count(*) FROM tbl JOIN pg_class c ON c.oid=to_regclass('osp_private.'||name)
   WHERE c.relrowsecurity AND c.relforcerowsecurity
   AND (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)=1
   AND EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='osp_internal'))=4,
   'факты публикации, журнал копирования и принадлежность расценки закрыты FORCE RLS'
 UNION ALL
 SELECT 2,(SELECT count(*) FROM fns JOIN pg_proc p ON p.oid=to_regprocedure('osp_private.'||sig)
   WHERE p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','application_name=osp:internal'])=12
   AND NOT EXISTS(SELECT 1 FROM fns WHERE to_regprocedure('public.'||sig) IS NOT NULL),
   'закрытые функции с фиксированными правами и search_path'
 UNION ALL
 SELECT 3,EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('osp_private.estimat_kp_basis')
      AND conname='estimat_kp_publication_fk' AND convalidated)
   AND to_regclass('osp_private.estimat_kp_basis_group_key') IS NOT NULL
   AND to_regclass('osp_private.estimat_kp_basis_legacy_key') IS NOT NULL
   AND to_regclass('osp_private.estimat_slot_estimate_name_key') IS NOT NULL,
   'группа КП и точный факт публикации, старые основания сохранены'
 UNION ALL
 SELECT 4,EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.s3_documents')
     AND tgname='estimat_vor_doc_insert_scope' AND tgenabled<>'D')
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('osp_private.estimat_vor_publications')
     AND tgname='estimat_publication_guard' AND tgenabled<>'D')
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('osp_private.tender_vor_slots')
     AND tgname='estimat_slot_estimate_name_guard' AND tgenabled<>'D'),
   'факты и имя сметы неизменяемы, обычная новая книга под общим замком'
 UNION ALL
 SELECT 5,coalesce(pg_get_functiondef(to_regprocedure('public.tender_estimate_replace(uuid,text,jsonb,uuid,text,uuid,uuid)'))
     LIKE '%tender_estimate_replace_impl%',false)
   AND coalesce(pg_get_functiondef(to_regprocedure('public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean)'))
     LIKE '%estimat_slot_current_document%',false)
   AND coalesce(pg_get_viewdef(to_regclass('osp_private.estimat_live_link_meta'),true) LIKE '%publications%',false)
   AND NOT coalesce(has_schema_privilege('public',to_regnamespace('osp_private'),'USAGE'),true),
   'ручной RPC не принимает выпуск; КП фиксирует текущий файл без расширения шлюза'
 UNION ALL
 SELECT 6,coalesce(pg_get_functiondef(to_regprocedure('osp_private.estimat_lock_estimate_scope(uuid)')) LIKE '%osp_object_scope()%FOR SHARE%',false)
   OR (coalesce(pg_get_functiondef(to_regprocedure('osp_private.estimat_lock_estimate_scope(uuid)')) LIKE '%FOR SHARE%',false)
       AND coalesce(pg_get_functiondef(to_regprocedure('osp_private.estimat_lock_estimate_scope(uuid)')) LIKE '%osp_object_scope()%',false)),
   'общий замок и охват фактического ряда тендера для прежних RPC'
 UNION ALL
 SELECT 7,CASE WHEN to_regclass('osp_private.estimat_vor_publications') IS NULL OR to_regclass('osp_private.estimat_vor_releases') IS NULL THEN false
   ELSE (xpath('/row/ok/text()',query_to_xml(
       'select not exists(select 1 from osp_private.estimat_vor_releases r
         where r.published_at is not null and not exists(select 1 from osp_private.estimat_vor_publications p
          where p.release_id=r.id and p.slot_id=r.slot_id and p.s3_document_id=r.s3_document_id
            and p.published_at=r.published_at and p.published_by=r.published_by)) as ok',
       false,true,'')))[1]::text='true' END,
   'сохранён каждый первый факт опубликования, в том числе без обычного документа'
 UNION ALL
 SELECT 8,EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tender_estimate_items'
       AND policyname='portal_contractor_select' AND qual LIKE '%estimat_contractor_manual_version%')
   AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tender_counterparty_proposals'
       AND policyname='portal_contractor_select' AND qual LIKE '%estimat_contractor_manual_version%')
   AND coalesce(pg_get_functiondef(to_regprocedure('public.contractor_kp_item_open(uuid,uuid)')) LIKE '%estimat_contractor_manual_version%',false),
   'подрядчик не получает строки W или КП живого выпуска даже после публикации'
 UNION ALL
 SELECT 9,EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('osp_private.estimat_supply_file_mapping')
     AND reloptions @> ARRAY['security_invoker=true'])
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.tender_supply_sources')
     AND tgname='estimat_supply_source_mapping_guard' AND tgenabled<>'D')
   AND coalesce(pg_get_viewdef(to_regclass('osp_private.estimat_live_link_meta'),true) LIKE '%forceFull%',false),
   'авторитетное имя обычной группы для снабжения и признак повреждённого кэша'
 UNION ALL
 SELECT 10,EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.s3_documents')
     AND tgname='estimat_supply_doc_lineage_write' AND tgenabled<>'D')
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.tender_supply_sources')
     AND tgname='estimat_supply_source_lineage_write' AND tgenabled<>'D')
   AND coalesce(pg_get_viewdef(to_regclass('osp_private.estimat_supply_file_mapping'),true) LIKE '%bound_source_id%',false)
   AND coalesce(pg_get_functiondef(to_regprocedure('public.supply_estimate_rename(uuid,text,text)')) LIKE '%osp.estimat_supply_rename%',false)
   AND EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('osp_private.estimat_supply_confirmed_file')
     AND reloptions @> ARRAY['security_invoker=true'])
   AND coalesce(pg_get_functiondef(to_regprocedure('osp_private.estimat_supply_source_lineage_write()')) LIKE '%estimat_supply_confirmed_file%',false)
   AND coalesce(pg_get_functiondef(to_regprocedure('osp_private.estimat_supply_source_mapping_guard()')) LIKE '%estimat_supply_confirmed_file%',false)
   AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('osp_private.estimat_supply_source_lineage')
     AND contype='f' AND confdeltype='c' AND convalidated),
   'сохранённая обычная линия переживает удаление файлов и перенос цены по RPC'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END||' '||what FROM checks ORDER BY n;
