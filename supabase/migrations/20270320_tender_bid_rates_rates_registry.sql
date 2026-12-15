-- Цены подрядчиков по тендерам, которые ещё идут (tender_bid_rates), — всем с правом «Реестр расценок», как реестр КП (решение
-- владельца 10.12.2026: вкладка администратора «Расценки подрядчиков (актуальные тендеры)» объединена с «Расценками от
-- подрядчиков (КП)» — переключатель «Актуальные тендеры»).
--  • Правило чтения tender_bid_rates_read: было is_admin() или своя организация подрядчика; стало osp_can('rates_registry',
--    'view') (администратор проходит и так) или своя организация подрядчика. osp_can подрядчиков не пускает.
--  • Анкеты (tender_bid_forms), файлы и сводка bid_admin_overview остаются только администратору.
-- Повтор безопасен.
--
-- База нового портала (Яндекс) — migration/yandex/20270320_tender_bid_rates_rates_registry.sql.
-- Проверка: migration/backup/checks/20270320.sql; откат — migration/rollback/20270320_tender_bid_rates_rates_registry_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS tender_bid_rates_read ON public.tender_bid_rates;
CREATE POLICY tender_bid_rates_read ON public.tender_bid_rates FOR SELECT TO authenticated
  USING ((SELECT public.osp_can('rates_registry', 'view')) OR counterparty_id = (SELECT public.osp_counterparty_id()));

COMMIT;
