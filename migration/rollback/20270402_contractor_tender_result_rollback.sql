-- АВАРИЙНЫЙ ОТКАТ 20270402_contractor_tender_result (только база Яндекса): функции bid_tender_result нет (экран подрядчика, у которого
-- итога нет, показывает завершённый тендер без итога), bid_can_edit — прежнее тело 20261102 (отказавшаяся организация снова может
-- записывать цены и анкету). Данные не меняются. Закрытие чтения имён в списке шлюза (allow-contractor.json, readColumns) — в коде
-- службы, откатывается образом API, а не этим файлом. Строка миграции в osp_meta.schema_migrations остаётся (как у других откатов).
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.bid_tender_result(uuid, uuid);

-- Тело 20261102 (migration/yandex/20261102_contractor_bids.sql, «Менять цены и анкету»).
CREATE OR REPLACE FUNCTION public.bid_can_edit(p_tender uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce(public.bid_access(p_tender) IN ('invited', 'pending', 'accepted'), false) AND public.bid_tender_open(p_tender)
$$;

COMMIT;
