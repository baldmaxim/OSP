-- АВАРИЙНЫЙ ОТКАТ 20270414_contract_template (только база Яндекса): функции bid_contract_template нет (маршрут отвечает «Шаблона нет»,
-- строки шаблона в пакете подрядчика не будет), строки шаблона «Шаблон договора подряда» нет. Вместе со строкой шаблона удаляются
-- строки s3_documents прикреплённого к ней файла — без якоря их не найти ни одному экрану. Сам файл в хранилище НЕ удаляется
-- (ключ можно выписать до отката из s3_documents по owner_id строки шаблона). Другие шаблоны и файлы тендеров не меняются.
-- Строка миграции в osp_meta.schema_migrations остаётся (как у других откатов). Для повторной выкладки:
--   delete from osp_meta.schema_migrations where name = '20270414_contract_template';
-- после неё администратор заново прикрепляет файл «Шаблона договора подряда» плиткой в «Документах» тендеров.
-- Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- Правила по строкам действуют и на владельца: без отметки служебной операции строки не видны и не удалятся.
SET LOCAL application_name = 'osp:internal';

DROP FUNCTION IF EXISTS public.bid_contract_template(uuid);

DELETE FROM public.s3_documents d
 USING public.section_templates st
 WHERE st.code = 'tenders_contract_works'
   AND d.owner_type = 'general' AND d.owner_id = st.id AND d.doc_category = 'section_template';

DELETE FROM public.section_templates WHERE code = 'tenders_contract_works';

COMMIT;
