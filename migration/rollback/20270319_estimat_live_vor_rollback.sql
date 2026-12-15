-- Откат Э4а до появления данных пилота. При любой записи (даже выключенная привязка) останавливаемся:
-- выключить ESTIMAT_LIVE и ESTIMAT_INBOUND, отозвать ключ; связи, цены кэша, история и выпуски сохраняются.
-- Откат не меняет scope ключей, версии вкладки «ВОР» и опубликованные документы.
-- Повторное применение через migrate.sh требует ручного удаления строки учёта:
--   delete from osp_meta.schema_migrations where name = '20270319_estimat_live_vor';
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $$
DECLARE t text;
DECLARE has_rows boolean;
BEGIN
  -- Замки исключают вставку данных между проверкой и DROP. При активном использовании откат остановится.
  FOREACH t IN ARRAY ARRAY['estimat_bindings', 'tender_vor_slots', 'estimat_vor_links', 'estimat_live_sources',
                           'estimat_vor_bases', 'estimat_vor_releases', 'estimat_kp_basis', 'integration_requests'] LOOP
    IF to_regclass('osp_private.' || t) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE osp_private.%I IN ACCESS EXCLUSIVE MODE', t);
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM osp_private.%I)', t) INTO has_rows;
      IF has_rows THEN
        RAISE EXCEPTION 'Откат живых ВОР остановлен: в таблице % уже есть данные', t;
      END IF;
    END IF;
  END LOOP;
END
$$;
DROP TRIGGER IF EXISTS estimat_reconcile_tender ON public.tenders;
ALTER TABLE IF EXISTS osp_private.estimat_vor_links DROP CONSTRAINT IF EXISTS estimat_vor_links_start_fk;
ALTER TABLE IF EXISTS osp_private.estimat_vor_links DROP CONSTRAINT IF EXISTS estimat_vor_links_ack_fk;
ALTER TABLE IF EXISTS osp_private.estimat_vor_links DROP CONSTRAINT IF EXISTS estimat_vor_links_release_fk;
DROP TABLE IF EXISTS osp_private.integration_requests;
DROP TABLE IF EXISTS osp_private.estimat_kp_basis;
DROP TABLE IF EXISTS osp_private.estimat_vor_releases;
DROP TABLE IF EXISTS osp_private.estimat_vor_bases;
DROP TABLE IF EXISTS osp_private.estimat_vor_links;
DROP TABLE IF EXISTS osp_private.estimat_live_sources;
DROP TABLE IF EXISTS osp_private.tender_vor_slots;
DROP TABLE IF EXISTS osp_private.estimat_bindings;
DROP FUNCTION IF EXISTS osp_private.estimat_reconcile_links();
DROP FUNCTION IF EXISTS osp_private.estimat_request_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_kp_basis_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_release_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_basis_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_source_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_source_cleanup();
DROP FUNCTION IF EXISTS osp_private.estimat_link_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_slot_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_binding_guard();
DROP FUNCTION IF EXISTS osp_private.estimat_binding_delete(uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_binding_live_set(uuid,boolean);
DROP FUNCTION IF EXISTS osp_private.estimat_binding_set(uuid,uuid,text,text);
DROP FUNCTION IF EXISTS osp_private.estimat_admin_state();
DROP FUNCTION IF EXISTS osp_private.estimat_link_require(uuid,text);
DROP FUNCTION IF EXISTS osp_private.estimat_tender_require(uuid,text,uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_object_ok(uuid,text);
DROP FUNCTION IF EXISTS osp_private.estimat_require(text);
DROP FUNCTION IF EXISTS osp_private.estimat_user_flags();
COMMIT;
