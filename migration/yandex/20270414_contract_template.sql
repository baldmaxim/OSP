-- Шаблон договора подряда в каждом тендерном пакете (решения владельца 2026-12-24, В5.1–В5.4). Только база Яндекса.
-- Нужны 20261102, 20261107, 20261204.
--  • section_templates: новая строка «Шаблон договора подряда» (код tenders_contract_works). Сам файл прикрепляет администратор
--    (s3_documents: owner_type 'general', owner_id = id строки, doc_category 'section_template'); по тендерам он не копируется.
--  • bid_contract_template: ключ, имя и размер этого файла для подрядчика. Вызывает только служба (маршрут
--    /api/fn/bid-contract-template), в списке шлюза функции нет: браузер её не видит, ключ файла наружу не выходит. Таблицы
--    section_templates и s3_documents подрядчику по-прежнему не открываются.
--    Кому: только тендер на работы (tender_type 'main'), не удалённый. Доступ — как у файлов тендерного пакета (правило
--    portal_contractor_select на s3_documents): подрядчик от администратора — участник тендера или заявка в ожидании / принята,
--    пока идёт приём; учётка с регистрации — как у файла ВОР (bid_vor_file): заявка не отклонена и идёт приём.
--    Нет файла, нет доступа, не тот тендер — ни строки; вошедший без организации — отказ.
-- Данные тендеров не меняются. Повтор безопасен.

INSERT INTO public.section_templates (code, title) VALUES
  ('tenders_contract_works', 'Шаблон договора подряда')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bid_contract_template(p_tender uuid)
RETURNS TABLE (s3_key text, file_name text, size_bytes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_access text;
BEGIN
  IF public.osp_counterparty_id() IS NULL THEN
    RAISE EXCEPTION 'Шаблон договора — только для подрядчика' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.id = p_tender AND t.deleted_at IS NULL AND t.tender_type = 'main') THEN
    RETURN;
  END IF;
  v_access := public.bid_access(p_tender);
  IF public.osp_self_registered() THEN
    IF v_access IS NULL OR v_access = 'rejected' OR NOT public.bid_tender_open(p_tender) THEN RETURN; END IF;
  ELSIF NOT (public.is_my_tender(p_tender)
             OR (coalesce(v_access, '') IN ('pending', 'accepted') AND public.bid_tender_open(p_tender))) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT d.s3_key::text, d.file_name::text, d.size_bytes::bigint
    FROM public.section_templates st
    JOIN public.s3_documents d ON d.owner_type = 'general' AND d.owner_id = st.id AND d.doc_category = 'section_template'
    WHERE st.code = 'tenders_contract_works'
    ORDER BY d.created_at DESC, d.id DESC
    LIMIT 1;
END $$;
COMMENT ON FUNCTION public.bid_contract_template(uuid) IS 'Кабинет подрядчика: файл «Шаблон договора подряда» для организации с доступом к тендеру на работы. Только для службы, в списке шлюза нет.';
