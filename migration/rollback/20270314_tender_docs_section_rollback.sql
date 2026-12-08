-- АВАРИЙНЫЙ ОТКАТ миграции 20270314_tender_docs_section (обе базы): столбца tender_docs.section, его ограничений и индекса
-- больше нет, все карточки документов тендера возвращаются в «Прочие». Сами карточки, их файлы и ссылки НЕ удаляются; пропадает
-- только то, в каком разделе («ТЗ», «График», «БСМ») лежала карточка, — после повторного применения миграции разделы нужно
-- проставить заново. Применять, если после миграции вкладка «Пакет» или карточки документов не работают и это нельзя
-- переждать, — и сразу сообщить. Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP INDEX IF EXISTS public.idx_tender_docs_section;
ALTER TABLE public.tender_docs DROP CONSTRAINT IF EXISTS tender_docs_final_section_check;
ALTER TABLE public.tender_docs DROP CONSTRAINT IF EXISTS tender_docs_section_check;
ALTER TABLE public.tender_docs DROP COLUMN IF EXISTS section;

COMMIT;
