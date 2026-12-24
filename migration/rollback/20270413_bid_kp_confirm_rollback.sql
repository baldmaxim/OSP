-- АВАРИЙНЫЙ ОТКАТ 20270413_bid_kp_confirm (только база Яндекса): отметок подтверждения КП, функций bid_kp_state,
-- bid_kp_confirm, bid_admin_kp_confirmations и триггеров сброса нет. Расценки и анкеты не меняются.
-- ОТМЕТКИ ПОДТВЕРЖДЕНИЯ ТЕРЯЮТСЯ: таблица tender_bid_confirmations удаляется вместе с записями. Нужны — сначала выгрузить.
-- Кабинет без этих функций работает как до волны: значки ✓ видны всегда, кнопки «Подтвердить» нет.
-- Запись миграции удаляется, чтобы её можно было применить повторно. Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_insert ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_delete ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_rates_kp_reset_update ON public.tender_bid_rates;
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_insert ON public.tender_bid_forms;
DROP TRIGGER IF EXISTS tender_bid_forms_kp_reset_update ON public.tender_bid_forms;

DROP FUNCTION IF EXISTS public.bid_admin_kp_confirmations();
DROP FUNCTION IF EXISTS public.bid_kp_confirm(uuid, text[]);
DROP FUNCTION IF EXISTS public.bid_kp_state(uuid, uuid);
DROP FUNCTION IF EXISTS osp_private.bid_kp_reset();
DROP FUNCTION IF EXISTS osp_private.bid_kp_stale(uuid, uuid, uuid[]);
DROP FUNCTION IF EXISTS osp_private.bid_kp_blank(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS osp_private.bid_kp_vor_docs(uuid);

DROP TABLE IF EXISTS public.tender_bid_confirmations;
DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public' AND table_name = 'tender_bid_confirmations';
DELETE FROM osp_meta.schema_migrations WHERE name = '20270413_bid_kp_confirm';

COMMIT;
