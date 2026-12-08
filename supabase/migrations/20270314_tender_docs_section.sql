-- Раздел карточки документа тендера (экран тендера, вкладка «Пакет»: подвкладки «ТЗ», «График», «БСМ»; остальное — «Прочие»).
--
--  • tender_docs.section — 'tz' | 'schedule' | 'bsm'; NULL — «Прочие». Данные не переносятся: все прежние карточки остаются
--    в «Прочих», в нужный раздел их переносит сотрудник (решение владельца 2026-12-08).
--  • Итоговый документ тендера (is_final) в раздел не входит: у него своё место в карточке, поэтому is_final и section вместе — отказ.
--  • Индекс (tender_id, section) — выборка карточек раздела одного тендера.
--  • Правила по строкам tender_docs и список шлюза не меняются: у таблицы нет ограничения по столбцам, а новый столбец
--    читает и пишет тот же, кто уже правит карточки документов тендера.
--
-- Только добавление, повтор безопасен. База нового портала — migration/yandex/20270314_tender_docs_section.sql
-- (те же столбец, ограничения и индекс). Проверка: migration/backup/checks/20270314_tender_docs_section.sql.
-- Откат: migration/rollback/20270314_tender_docs_section_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.tender_docs ADD COLUMN IF NOT EXISTS section text;

ALTER TABLE public.tender_docs DROP CONSTRAINT IF EXISTS tender_docs_section_check;
ALTER TABLE public.tender_docs ADD CONSTRAINT tender_docs_section_check
  CHECK (section IN ('tz', 'schedule', 'bsm'));

ALTER TABLE public.tender_docs DROP CONSTRAINT IF EXISTS tender_docs_final_section_check;
ALTER TABLE public.tender_docs ADD CONSTRAINT tender_docs_final_section_check
  CHECK (NOT is_final OR section IS NULL);

CREATE INDEX IF NOT EXISTS idx_tender_docs_section ON public.tender_docs (tender_id, section);

COMMENT ON COLUMN public.tender_docs.section IS
  'Раздел вкладки «Пакет» тендера: tz — ТЗ, schedule — график, bsm — БСМ; пусто — «Прочие». У итогового документа (is_final) раздела нет';

COMMIT;
