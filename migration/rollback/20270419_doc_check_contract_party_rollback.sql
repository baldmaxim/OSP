-- ОТКАТ 20270419_doc_check_contract_party (только Яндекс): контрагент документа реестра снова не меняется вслед за заявкой.
-- Уже сменённые документы остаются как есть: прежний контрагент — в «Истории» договора.
DROP TRIGGER IF EXISTS doc_check_contract_party ON public.doc_check_requests;
DROP FUNCTION IF EXISTS public.doc_check_contract_party();
--   delete from osp_meta.schema_migrations where name = '20270419_doc_check_contract_party';
