-- Откат 20270308_signal_upload: функции загрузки удаляются — osp-api видит это (to_regprocedure) и выключает загрузку, сверка работает.
-- Журнал osp_private.signal_uploads — единственный след созданного в SIGNAL (папки, объекты, файлы): непустой журнал НЕ удаляется.
-- Выгрузить его перед ручным удалением:
--   \copy (SELECT * FROM osp_private.signal_uploads ORDER BY started_at) TO 'signal_uploads.csv' WITH CSV HEADER
--   DROP TABLE osp_private.signal_uploads;
-- Ссылки договоров, «История», состояния сверки и узлы снимка, записанные загрузкой, остаются: это решения людей и данные SIGNAL.
DROP FUNCTION IF EXISTS osp_private.signal_upload_finish(text, text, jsonb);
DROP FUNCTION IF EXISTS osp_private.signal_upload_begin(text, uuid, uuid, uuid, text, jsonb, text, text, boolean);
DROP FUNCTION IF EXISTS osp_private.signal_upload_folders(uuid, uuid, text, int);
DROP FUNCTION IF EXISTS osp_private.signal_upload_allowed(uuid, uuid);
DO $keep$
DECLARE
  v_rows bigint;
BEGIN
  IF to_regclass('osp_private.signal_uploads') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE 'SELECT count(*) FROM osp_private.signal_uploads' INTO v_rows;
  IF v_rows = 0 THEN
    DROP TABLE osp_private.signal_uploads;
  ELSE
    RAISE NOTICE 'signal_uploads сохранён: % строк — выгрузите журнал и удалите таблицу вручную', v_rows;
  END IF;
END
$keep$;
