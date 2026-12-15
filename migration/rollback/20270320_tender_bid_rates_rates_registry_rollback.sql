-- АВАРИЙНЫЙ ОТКАТ supabase/migrations/20270320_tender_bid_rates_rates_registry.sql (Supabase): цены идущих тендеров снова читает
-- только администратор (и своя организация подрядчика), как в 20261102. Во вкладке «Актуальные тендеры» не-администратор увидит
-- пустой список. Данные не меняются. Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS tender_bid_rates_read ON public.tender_bid_rates;
CREATE POLICY tender_bid_rates_read ON public.tender_bid_rates FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()) OR counterparty_id = (SELECT public.osp_counterparty_id()));

COMMIT;
