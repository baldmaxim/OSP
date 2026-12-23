-- API заявок ДП/ДС: журнал обработки ИИ по хешу корпуса документов заявки (только база Яндекса; план
-- .local/plan-doc-review-processing-2026-12-22.md, разд. 3.2).
-- Сторона ИИ (программа на ПК) сообщает порталу, на каком шаге находится обработка той версии документов заявки, которую она
-- выгрузила: «выгружено» → «в работе» → «обработано» (или «ошибка»). Версия — это corpusHash, хеш корпуса файлов заявки (и цепочки
-- договоров до основного); новая загрузка файла меняет хеш, и обработка начинается заново отдельной записью.
--
--   1. osp_private.doc_check_request_processing — по одной записи на (заявка, хеш корпуса, ключ API): статус и три даты событий
--      (выгружено, начало обработки, конец). Даты событий — по часам той стороны, которая их сообщила (поле at запроса, без него —
--      время сервера); created_at и updated_at — время сервера. Хранятся только статус и даты: попыток, текста ошибки и итога ИИ нет.
--   2. Таблица закрытая: правила по строкам включены и действуют на владельца, единственное правило — служебный пропуск
--      (osp_private.bypass()); пишет и читает только osp-api, PUT /api/doc-review/v1/requests/{id}/processing/{corpusHash} и два
--      метода чтения. Выдач нет, в список шлюза (allow.json) и в карту разделов таблица не входит, PostgREST её не видит.
--   3. Журнал НЕ входит в выгрузку: ни в hash и corpusHash пакетов заявок, ни в индекс и его ETag, ни в историю заявки. Запись в него
--      не меняет ни одной строки заявок, документов и договоров (public.doc_check_requests и прочие таблицы этой миграцией не тронуты).
--   4. Заявка и ключ API удаляются — их записи уходят каскадом. Ключи обычно гасятся мягко (deleted_at): записи остаются, название
--      ключа в ответе прежнее. Уборки по сроку нет.
-- Данные не меняются. Повтор безопасен: таблица и индексы не пересоздаются, политика заменяется той же. Проверка —
-- 20270406_doc_check_request_processing.check.sql, откат — migration/rollback (отказывает, если в журнале есть записи).

-- ── 1. Журнал обработки (закрытая схема) ─────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.doc_check_request_processing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.doc_check_requests(id) ON DELETE CASCADE,
  corpus_hash text NOT NULL,
  api_key_id uuid NOT NULL REFERENCES osp_private.api_keys(id) ON DELETE CASCADE,
  status text NOT NULL,
  exported_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doc_check_request_processing_hash_check CHECK (corpus_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT doc_check_request_processing_status_check CHECK (status IN ('exported', 'processing', 'done', 'failed')),
  -- Даты согласованы со статусом: «выгружено» — только дата выгрузки; «в работе» — есть начало, конца нет (повторная обработка того же
  -- корпуса стирает прежний конец); «обработано» и «ошибка» — есть конец.
  CONSTRAINT doc_check_request_processing_state_check CHECK (
    (status <> 'exported' OR (exported_at IS NOT NULL AND started_at IS NULL AND finished_at IS NULL))
    AND (status <> 'processing' OR (started_at IS NOT NULL AND finished_at IS NULL))
    AND (status NOT IN ('done', 'failed') OR finished_at IS NOT NULL)),
  -- Заполненные даты идут по порядку: выгружено ≤ начато ≤ закончено.
  CONSTRAINT doc_check_request_processing_order_check CHECK (
    (started_at IS NULL OR exported_at IS NULL OR started_at >= exported_at)
    AND (finished_at IS NULL OR started_at IS NULL OR finished_at >= started_at)
    AND (finished_at IS NULL OR exported_at IS NULL OR finished_at >= exported_at)),
  -- Одна запись на версию корпуса у ключа API; ключ начинается с заявки и обслуживает чтение журнала одной заявки.
  CONSTRAINT doc_check_request_processing_uniq UNIQUE (request_id, corpus_hash, api_key_id)
);
COMMENT ON TABLE osp_private.doc_check_request_processing IS
  'Журнал обработки ИИ по хешу корпуса документов заявки ДП/ДС: статус и даты событий, по записи на заявку, версию корпуса и ключ API; закрытая схема, только служебные операции osp-api';
COMMENT ON COLUMN osp_private.doc_check_request_processing.id IS 'Внутренний идентификатор записи журнала; запись по смыслу определяют заявка, хеш корпуса и ключ API';
COMMENT ON COLUMN osp_private.doc_check_request_processing.request_id IS 'Заявка на проверку ДП/ДС; запись удаляется вместе с заявкой';
COMMENT ON COLUMN osp_private.doc_check_request_processing.corpus_hash IS
  'Хеш корпуса документов заявки (corpusHash пакета и индекса выгрузки): 64 знака, нижний регистр; версия корпуса, которую обработала сторона ИИ';
COMMENT ON COLUMN osp_private.doc_check_request_processing.api_key_id IS 'Ключ API doc_review, которым записано событие; запись удаляется вместе с ключом';
COMMENT ON COLUMN osp_private.doc_check_request_processing.status IS 'exported — выгружено; processing — в работе; done — обработано; failed — ошибка обработки';
COMMENT ON COLUMN osp_private.doc_check_request_processing.exported_at IS 'Когда корпус выгружен (время события по часам стороны ИИ)';
COMMENT ON COLUMN osp_private.doc_check_request_processing.started_at IS 'Когда обработка началась (время события по часам стороны ИИ); при повторной обработке — последнее начало';
COMMENT ON COLUMN osp_private.doc_check_request_processing.finished_at IS 'Когда обработка закончилась успешно или с ошибкой (время события по часам стороны ИИ); пусто, пока статус exported или processing';
COMMENT ON COLUMN osp_private.doc_check_request_processing.created_at IS 'Когда запись создана (время сервера)';
COMMENT ON COLUMN osp_private.doc_check_request_processing.updated_at IS 'Когда запись менялась в последний раз (время сервера); по нему идёт сводка «что изменилось»';

-- Сводка по всем заявкам: порядок (updated_at, id); каскад при удалении ключа API ищет записи по ключу.
CREATE INDEX IF NOT EXISTS doc_check_request_processing_updated_idx
  ON osp_private.doc_check_request_processing (updated_at, id);
CREATE INDEX IF NOT EXISTS doc_check_request_processing_key_idx
  ON osp_private.doc_check_request_processing (api_key_id);

-- Только служебные операции osp-api (пропуск): без него — ни строки, даже у владельца. Выдач нет.
ALTER TABLE osp_private.doc_check_request_processing ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_request_processing FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_request_processing;
CREATE POLICY osp_internal ON osp_private.doc_check_request_processing FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
