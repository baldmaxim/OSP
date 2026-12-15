-- Выключить входящий приём и отвязку на сервере перед откатом. Удаляем только функции;
-- связи, слоты, кэш, выпуски, КП, история, сохранённые ответы запросов и группы файлов остаются.
-- Для повторного migrate.sh удалить вручную строку учёта:
--   delete from osp_meta.schema_migrations where name = '20270323_estimat_inbound_links';
BEGIN;
SET LOCAL lock_timeout='10s';
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_unlink_context(uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_replay_authorize(uuid,uuid,uuid,uuid,timestamptz);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_replay_allowed(uuid,uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_preflight(uuid,uuid,uuid,uuid,uuid,text,boolean);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_list(uuid,text,timestamptz,uuid,uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_manual_vors(uuid);
DROP FUNCTION IF EXISTS osp_private.estimat_inbound_require(text);
COMMIT;
