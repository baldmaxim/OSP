-- Отключить ленту уведомлений перед откатом. Снимки, базисы, связи,
-- выпуски и файлы остаются неизменными. Для повторной установки удалить
-- запись 20270326_estimat_notifications из osp_meta.schema_migrations.
BEGIN;
SET LOCAL lock_timeout='10s';
DROP FUNCTION IF EXISTS osp_private.estimat_notifications(uuid,integer,timestamptz);
COMMIT;
