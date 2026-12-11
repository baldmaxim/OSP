-- Сначала остановить живые чтение/опрос на сервере. Откат Э5b удаляет только функции
-- и представления чтения/срочности; все связи, кэш, цены, базисы, выпуски остаются.
-- Аддитивный force_full тоже остаётся: после повторной выкладки нельзя забыть
-- требование безусловного GET у снимка, порчу которого уже обнаружили.
-- Для повторной выкладки миграции через migrate.sh удалить вручную строку учёта:
--   delete from osp_meta.schema_migrations where name = '20270321_estimat_live_read';
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS osp_private.estimat_live_refresh_tender(uuid,timestamptz);
DROP FUNCTION IF EXISTS osp_private.estimat_live_flag_corrupt(uuid,text,timestamptz,timestamptz,text);
DROP FUNCTION IF EXISTS osp_private.estimat_live_read_link(uuid,text,integer);
DROP FUNCTION IF EXISTS osp_private.estimat_live_read_tender(uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_live_tender_context(uuid);
DROP VIEW IF EXISTS osp_private.estimat_live_link_meta;
DROP VIEW IF EXISTS osp_private.estimat_live_current_links;
COMMIT;
