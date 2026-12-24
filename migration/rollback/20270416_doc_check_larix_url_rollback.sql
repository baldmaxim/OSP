-- ОТКАТ 20270416_doc_check_larix_url (только Яндекс): колонки doc_check_requests.larix_url нет, записанные ссылки теряются.
ALTER TABLE public.doc_check_requests DROP COLUMN IF EXISTS larix_url;
--   delete from osp_meta.schema_migrations where name = '20270416_doc_check_larix_url';
