-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270319_ref_exchange_status_inactive.sql (база Яндекса): обмен справочников снова принимает
-- статус limited («Малые суммы») вместо inactive, журнал — прежние подписи. Обратная замена той же строки в действующем
-- определении функций; уже откаченная строка пропускается. Данные не меняются.
-- Откатывать вместе с интерфейсом: портал с «Неактивна» иначе получит от сервера отказ на этот статус в книге.
-- Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270319_ref_exchange_status_inactive';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

DO $rx_inactive_back$
DECLARE
  v_def text;
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('osp_private.rx_spec(text)',
       '"vals": ["active", "inactive", "blacklist"]',
       '"vals": ["active", "limited", "blacklist"]'),
      ('osp_private.rx_cp_log(uuid,jsonb,jsonb,text,text,text)',
       '''{"active": "Действующий", "limited": "Малые суммы", "inactive": "Неактивна", "blacklist": "Чёрный список"}''',
       '''{"active": "Действующий", "limited": "Малые суммы", "blacklist": "Чёрный список"}''')
    ) AS t(fn, old_text, new_text) LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    CONTINUE WHEN position(r.old_text IN v_def) = 0;
    EXECUTE replace(v_def, r.old_text, r.new_text);
  END LOOP;
END
$rx_inactive_back$;

COMMIT;
