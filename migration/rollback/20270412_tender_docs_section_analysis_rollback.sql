-- ОТКАТ 20270412_tender_docs_section_analysis (только Яндекс): раздел снова tz | schedule | bsm | пусто, как после 20270314.
-- ОТКАЗЫВАЕТ, ничего не меняя, если есть карточки «Прочие документы» анализа (section = 'analysis'): раздел карточки не
-- теряется молча. Чтобы откатить всё же, под ответственностью владельца сначала перенести их в «Прочие документы тендера»
-- («Сводные КП»; карточки, файлы и ссылки остаются):
--   set application_name = 'osp:internal'; update public.tender_docs set section = null where section = 'analysis';
-- и повторить откат. Код портала без миграции работает: подвкладка «Прочие документы» при записи отвечает «появится после
-- обновления базы», откат кода не нужен.
-- Запись этой миграции в osp_meta.schema_migrations откат НЕ трогает (как у других откатов). Для повторной выкладки:
--   delete from osp_meta.schema_migrations where name = '20270412_tender_docs_section_analysis';
-- Без столбца section (откатана и 20270314) — ничего не делает. Повтор безопасен. Одной транзакцией.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $rb$
DECLARE n bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'tender_docs' AND column_name = 'section') THEN
    RAISE NOTICE 'tender_docs.section нет — откатывать нечего';
    RETURN;
  END IF;
  SELECT count(*) INTO n FROM public.tender_docs WHERE section = 'analysis';
  IF n > 0 THEN
    RAISE EXCEPTION 'Откат 20270412 отказан: карточек «Прочие документы» анализа — %. Перенесите их (section = null) и повторите', n;
  END IF;
  ALTER TABLE public.tender_docs DROP CONSTRAINT IF EXISTS tender_docs_section_check;
  ALTER TABLE public.tender_docs ADD CONSTRAINT tender_docs_section_check CHECK (section IN ('tz', 'schedule', 'bsm'));
  COMMENT ON COLUMN public.tender_docs.section IS
    'Раздел вкладки «Пакет» тендера: tz — ТЗ, schedule — график, bsm — БСМ; пусто — «Прочие». У итогового документа (is_final) раздела нет';
END
$rb$;
COMMIT;
