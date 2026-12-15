-- Цены подрядчиков по тендерам, которые ещё идут (tender_bid_rates), — всем с правом «Реестр расценок», как реестр КП (решение
-- владельца 10.12.2026: прежняя вкладка администратора «Расценки подрядчиков (актуальные тендеры)» объединена с «Расценками от
-- подрядчиков (КП)» — переключатель «Актуальные тендеры»). Тело supabase/migrations/20270320_tender_bid_rates_rates_registry.sql.
--  • Правило чтения tender_bid_rates_read: было is_admin() или своя организация подрядчика; стало osp_can('rates_registry',
--    'view') (администратор проходит и так) или своя организация подрядчика. osp_can не пускает подрядчиков (counterparty_id
--    у учётки, роль contractor): чужие цены подрядчику по-прежнему не видны.
--  • Анкеты (tender_bid_forms), файлы и сводка bid_admin_overview остаются только администратору — не меняются.
--  • Шлюз: server/osp-api/src/data/db-sections.json, tender_bid_rates.select — право «Реестр расценок» (просмотр); список
--    allow.json не меняется (select у authenticated уже есть).
-- Повтор безопасен: правило пересоздаётся, запись о ролях обновляется.
DROP POLICY IF EXISTS tender_bid_rates_read ON public.tender_bid_rates;
CREATE POLICY tender_bid_rates_read ON public.tender_bid_rates FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated'))
                    AND ((SELECT public.osp_can('rates_registry', 'view')) OR counterparty_id = (SELECT public.osp_counterparty_id()))) END);
INSERT INTO osp_meta.policy_roles VALUES ('public', 'tender_bid_rates', 'tender_bid_rates_read', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
