-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270320_tender_bid_rates_rates_registry.sql (база Яндекса): цены идущих тендеров снова читает
-- только администратор (и своя организация подрядчика), как в 20261102. Во вкладке «Актуальные тендеры» не-администратор увидит
-- пустой список; верните и шлюз — tender_bid_rates.select = "admin" в server/osp-api/src/data/db-sections.json.
-- Данные не меняются. Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270320_tender_bid_rates_rates_registry';
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS tender_bid_rates_read ON public.tender_bid_rates;
CREATE POLICY tender_bid_rates_read ON public.tender_bid_rates FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated'))
                    AND ((SELECT public.is_admin()) OR counterparty_id = (SELECT public.osp_counterparty_id()))) END);

COMMIT;
