-- «ИИ-анализ» заявки ДП/ДС: юрист оставляет запрос на анализ, программа на ПК забирает его ключом выгрузки doc_review и записывает
-- вердикт с файлами (договор — docs/DOC_CHECK_AI.md; только база Яндекса: API выгрузки на прежнем портале нет).
--
--   1. osp_private.doc_check_ai_analyses — строка на заявку: нынешнее задание, действующий вердикт и комментарий юриста.
--      doc_check_ai_analysis_files — файлы анализа, doc_check_ai_analysis_links — ссылки на файлы портала. Файл или ссылка относятся
--      к действующему вердикту, когда их job_id = verdict_job_id; остальные — черновики. Черновики удаляются, когда задание
--      провалено, отозвано или заменено новым; запись вердикта удаляет файлы и ссылки прежнего.
--   2. Таблицы напрямую читает и пишет только служебная операция (единственное правило — пропуск). Все переходы состояний — функции
--      doc_check_ai_* под блокировкой строки заявки и строки анализа: отзыв и захват не проходят одновременно. Кто пишет, проверяет
--      сама функция: сотрудник — юрист или администратор, ключ — действующий ключ портала с единственным разделом doc_review.
--      Видимость заявки и файлов сотруднику osp-api проверяет чтением под правилами по строкам в той же транзакции. В список шлюза
--      (allow.json) и карту разделов ничего не входит.
--   3. Аренда задания: 30 минут. Истёкшую применяет каждая функция, которая читает или меняет задание: возврат в очередь, а после
--      третьего захвата — сбой lease_expired.
--   4. Объекты хранилища: строка файла удаляется — триггер ставит ключ объекта в очередь уборки osp_private.s3_upload_intents с
--      служебным пользователем; такт службы удаляет объект через час.
-- В историю заявки, s3_documents и пакеты выгрузки анализ не пишет. Данные не меняются. Повтор безопасен. Проверка —
-- 20270422_doc_check_ai_analysis.check.sql, откат — migration/rollback (отказывает, если в таблицах есть строки).

-- ── 1. Таблицы (закрытая схема) ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.doc_check_ai_analyses (
  request_id uuid PRIMARY KEY REFERENCES public.doc_check_requests(id) ON DELETE CASCADE,
  job_id uuid,
  job_state text,
  requested_by uuid,
  requested_by_name text,
  requested_at timestamptz,
  claimed_key_id uuid REFERENCES osp_private.api_keys(id) ON DELETE SET NULL,
  claimed_at timestamptz,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  failed_at timestamptz,
  failure_code text,
  job_corpus_hash text,
  job_docs_hash text,
  verdict text,
  verdict_at timestamptz,
  verdict_job_id uuid,
  verdict_docs_hash text,
  verdict_payload_hash text,
  comment text,
  comment_by uuid,
  comment_by_name text,
  comment_at timestamptz,
  comment_version integer NOT NULL DEFAULT 0,
  CONSTRAINT doc_check_ai_analyses_job_uniq UNIQUE (job_id),
  CONSTRAINT doc_check_ai_analyses_verdict_job_uniq UNIQUE (verdict_job_id),
  CONSTRAINT doc_check_ai_analyses_state_check CHECK (job_state IN ('waiting', 'processing', 'done', 'failed')),
  CONSTRAINT doc_check_ai_analyses_job_check CHECK ((job_id IS NULL) = (job_state IS NULL) AND (job_id IS NULL) = (requested_at IS NULL)),
  CONSTRAINT doc_check_ai_analyses_lease_check CHECK ((job_state IS NOT DISTINCT FROM 'processing') = (lease_until IS NOT NULL)),
  CONSTRAINT doc_check_ai_analyses_attempts_check CHECK (attempts BETWEEN 0 AND 3),
  CONSTRAINT doc_check_ai_analyses_failure_check CHECK ((job_state IS NOT DISTINCT FROM 'failed') = (failure_code IS NOT NULL)),
  CONSTRAINT doc_check_ai_analyses_failure_code_check CHECK (failure_code IN
    ('files_incomplete', 'files_missing', 'timeout', 'invalid_result', 'agent_unavailable', 'internal', 'lease_expired')),
  CONSTRAINT doc_check_ai_analyses_verdict_check CHECK ((verdict IS NULL) = (verdict_job_id IS NULL)
    AND (verdict IS NULL) = (verdict_at IS NULL) AND char_length(verdict) BETWEEN 1 AND 20000),
  CONSTRAINT doc_check_ai_analyses_comment_check CHECK (char_length(comment) BETWEEN 1 AND 4000)
);
COMMENT ON TABLE osp_private.doc_check_ai_analyses IS
  '«ИИ-анализ» заявки ДП/ДС, строка на заявку: задание, действующий вердикт и комментарий юриста; закрытая схема, только функции doc_check_ai_*';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.request_id IS 'Заявка на проверку ДП/ДС';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.job_id IS 'ID нынешнего задания; пусто — заявки на анализ нет';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.job_state IS 'waiting — ждёт, processing — в работе, done — записан вердикт, failed — сбой';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.requested_by IS 'Сотрудник, оставивший заявку на анализ';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.requested_by_name IS 'Его ФИО на момент заявки';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.requested_at IS 'Когда оставлена заявка на анализ';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.claimed_key_id IS 'Ключ API, взявший задание';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.claimed_at IS 'Когда задание взято в работу';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.lease_until IS 'До какого времени действует аренда; только у задания в работе';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.attempts IS 'Сколько раз задание брали из очереди (продление не считается), не больше 3';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.failed_at IS 'Когда записан сбой';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.failure_code IS 'Код сбоя; текст для юриста — словарь osp-api';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.job_corpus_hash IS 'corpusHash, с которым задание взято: по нему продлевается аренда';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.job_docs_hash IS 'docsHash документов на момент захвата';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.verdict IS 'Действующий вердикт, простой текст';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.verdict_at IS 'Когда записан вердикт';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.verdict_job_id IS 'Задание вердикта: его файлы и ссылки действующие';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.verdict_docs_hash IS 'docsHash проанализированных документов: не равен нынешнему — документы изменились';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.verdict_payload_hash IS 'SHA-256 записанного результата: повтор того же — без изменений';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.comment IS 'Комментарий юриста; программа его только читает';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.comment_by IS 'Кто сохранил комментарий';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.comment_by_name IS 'Его ФИО на момент сохранения';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.comment_at IS 'Когда сохранён комментарий';
COMMENT ON COLUMN osp_private.doc_check_ai_analyses.comment_version IS 'Версия комментария: растёт на единицу при каждом сохранении';

CREATE TABLE IF NOT EXISTS osp_private.doc_check_ai_analysis_files (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES osp_private.doc_check_ai_analyses(request_id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  position integer NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  s3_key text NOT NULL,
  content_etag text,
  api_key_id uuid REFERENCES osp_private.api_keys(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doc_check_ai_analysis_files_s3_key_uniq UNIQUE (s3_key),
  CONSTRAINT doc_check_ai_analysis_files_name_check CHECK (char_length(file_name) BETWEEN 1 AND 255),
  CONSTRAINT doc_check_ai_analysis_files_size_check CHECK (size_bytes BETWEEN 1 AND 26214400),
  CONSTRAINT doc_check_ai_analysis_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- Ключ объекта — в каталоге своей заявки и задания: очередь уборки не может указать на чужой объект.
  CONSTRAINT doc_check_ai_analysis_files_s3_key_check CHECK (
    s3_key = 'doc-check-requests/' || request_id::text || '/ai/' || job_id::text || '/' || id::text)
);
CREATE INDEX IF NOT EXISTS doc_check_ai_analysis_files_request_idx ON osp_private.doc_check_ai_analysis_files (request_id, job_id);
COMMENT ON TABLE osp_private.doc_check_ai_analysis_files IS 'Файлы «ИИ-анализа» заявки ДП/ДС: загружает программа на ПК; в s3_documents и выгрузку не входят';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.id IS 'ID файла, задаёт программа: повтор загрузки безопасен';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.request_id IS 'Заявка';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.job_id IS 'Задание, в которое загружен файл';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.position IS 'Порядок в списке, как прислала программа';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.file_name IS 'Имя файла';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.mime_type IS 'Тип по расширению имени, определяет сервер';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.size_bytes IS 'Размер, 1 байт … 25 МиБ';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.sha256 IS 'SHA-256 содержимого, считает сервер';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.s3_key IS 'Ключ объекта: doc-check-requests/<заявка>/ai/<задание>/<ID файла>';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.content_etag IS 'ETag объекта при загрузке: по нему выдача ловит подмену';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.api_key_id IS 'Ключ API, загрузивший файл';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_files.created_at IS 'Когда загружен (время сервера)';

CREATE TABLE IF NOT EXISTS osp_private.doc_check_ai_analysis_links (
  request_id uuid NOT NULL REFERENCES osp_private.doc_check_ai_analyses(request_id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  document_id uuid NOT NULL REFERENCES public.s3_documents(id) ON DELETE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (request_id, job_id, document_id)
);
CREATE INDEX IF NOT EXISTS doc_check_ai_analysis_links_document_idx ON osp_private.doc_check_ai_analysis_links (document_id);
COMMENT ON TABLE osp_private.doc_check_ai_analysis_links IS 'Ссылки «ИИ-анализа» на файлы портала: файлы заявки и записей реестра';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_links.request_id IS 'Заявка';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_links.job_id IS 'Задание, записавшее ссылку';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_links.document_id IS 'Файл портала (s3_documents); ссылка удаляется вместе с ним';
COMMENT ON COLUMN osp_private.doc_check_ai_analysis_links.position IS 'Порядок в списке, как прислала программа';

ALTER TABLE osp_private.doc_check_ai_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_ai_analyses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_ai_analyses;
CREATE POLICY osp_internal ON osp_private.doc_check_ai_analyses FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.doc_check_ai_analyses FROM PUBLIC;

ALTER TABLE osp_private.doc_check_ai_analysis_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_ai_analysis_files FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_ai_analysis_files;
CREATE POLICY osp_internal ON osp_private.doc_check_ai_analysis_files FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.doc_check_ai_analysis_files FROM PUBLIC;

ALTER TABLE osp_private.doc_check_ai_analysis_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.doc_check_ai_analysis_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.doc_check_ai_analysis_links;
CREATE POLICY osp_internal ON osp_private.doc_check_ai_analysis_links FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.doc_check_ai_analysis_links FROM PUBLIC;

-- ── 2. Уборка объектов ───────────────────────────────────────────────────────────────────────────────────
-- Любое удаление строки (черновик, прежний вердикт, каскад от заявки) — ключ в очередь уборки (20270120).
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_cleanup() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes)
  VALUES (OLD.s3_key, '00000000-0000-0000-0000-000000000000', OLD.size_bytes)
  ON CONFLICT (s3_key) DO NOTHING;
  RETURN NULL;
END
$$;
DROP TRIGGER IF EXISTS doc_check_ai_analysis_files_cleanup ON osp_private.doc_check_ai_analysis_files;
CREATE TRIGGER doc_check_ai_analysis_files_cleanup AFTER DELETE ON osp_private.doc_check_ai_analysis_files
  FOR EACH ROW EXECUTE FUNCTION osp_private.doc_check_ai_cleanup();

-- ── 3. Помощники ─────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_ts(p_at timestamptz) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- Сотрудник: юрист или администратор (как требование lawyerOrAdmin у маршрутов osp-api). Видимость заявки здесь не проверяется.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_employee(OUT o_user uuid, OUT o_name text) RETURNS record
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  o_user := auth.uid();
  IF o_user IS NULL OR NOT (
       EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = o_user AND ur.role = 'lawyer' AND ur.is_approved = true
                 AND ur.is_blocked IS NOT TRUE AND ur.counterparty_id IS NULL)
    OR (public.is_admin() AND NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = o_user AND ur.is_blocked IS TRUE))) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI403', MESSAGE = 'forbidden';
  END IF;
  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')) INTO o_name
  FROM public.user_roles ur WHERE ur.user_id = o_user LIMIT 1;
  o_name := coalesce(o_name, nullif(auth.email(), ''), 'Пользователь');
END
$$;

-- Действующий ключ выгрузки портала: строка под FOR SHARE (отзыв ждёт конца операции), срок — отдельной командой после блокировки.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_key(p_key uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM 1 FROM osp_private.api_keys k
   WHERE k.id = p_key AND k.source = 'portal' AND k.revoked_at IS NULL AND k.deleted_at IS NULL
     AND k.scopes = ARRAY['doc_review']::text[]
   FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM osp_private.api_keys k WHERE k.id = p_key
       AND (k.expires_on IS NULL OR k.expires_on >= (clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date)) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI401', MESSAGE = 'key_invalid';
  END IF;
END
$$;

-- Черновики: файлы и ссылки, не относящиеся к действующему вердикту.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_drop_drafts(p_request uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_verdict uuid;
BEGIN
  SELECT a.verdict_job_id INTO v_verdict FROM osp_private.doc_check_ai_analyses a WHERE a.request_id = p_request;
  DELETE FROM osp_private.doc_check_ai_analysis_files f WHERE f.request_id = p_request AND f.job_id IS DISTINCT FROM v_verdict;
  DELETE FROM osp_private.doc_check_ai_analysis_links l WHERE l.request_id = p_request AND l.job_id IS DISTINCT FROM v_verdict;
END
$$;

-- Истёкшая аренда: задание возвращается в очередь, после третьего захвата — сбой lease_expired. p_request пуст — все задания.
-- Сравнение — с clock_timestamp(): после ожидания блокировки продлённая аренда не считается истёкшей. В транзакции только для
-- чтения ничего не делает.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_expire(p_request uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
BEGIN
  IF current_setting('transaction_read_only') = 'on' THEN
    RETURN;
  END IF;
  FOR a IN SELECT * FROM osp_private.doc_check_ai_analyses x
            WHERE (p_request IS NULL OR x.request_id = p_request) AND x.job_state = 'processing' AND x.lease_until <= clock_timestamp()
            ORDER BY x.request_id FOR UPDATE LOOP
    IF a.attempts >= 3 THEN
      UPDATE osp_private.doc_check_ai_analyses x SET job_state = 'failed', failure_code = 'lease_expired', failed_at = clock_timestamp(),
        lease_until = NULL WHERE x.request_id = a.request_id;
      PERFORM osp_private.doc_check_ai_drop_drafts(a.request_id);
    ELSE
      UPDATE osp_private.doc_check_ai_analyses x SET job_state = 'waiting', claimed_key_id = NULL, claimed_at = NULL, lease_until = NULL
       WHERE x.request_id = a.request_id;
    END IF;
  END LOOP;
END
$$;

-- Заявка и строка анализа под блокировкой (всегда в этом порядке), истёкшая аренда применена. Возвращает «заявка удалена».
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_lock(p_request uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_deleted timestamptz;
BEGIN
  SELECT r.deleted_at INTO v_deleted FROM public.doc_check_requests r WHERE r.id = p_request FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'AI404', MESSAGE = 'not_found';
  END IF;
  PERFORM 1 FROM osp_private.doc_check_ai_analyses a WHERE a.request_id = p_request FOR UPDATE;
  PERFORM osp_private.doc_check_ai_expire(p_request);
  RETURN v_deleted IS NOT NULL;
END
$$;

-- Заявка по ID задания: нынешнего или записавшего действующий вердикт. Неизвестный ID — AI404: отозванные задания не хранятся.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_job_request(p_job uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_request uuid;
BEGIN
  SELECT a.request_id INTO v_request FROM osp_private.doc_check_ai_analyses a WHERE a.job_id = p_job OR a.verdict_job_id = p_job LIMIT 1;
  IF v_request IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'AI404', MESSAGE = 'not_found';
  END IF;
  RETURN v_request;
END
$$;

-- Можно ли ключу писать в задание (файл, результат, сбой): задание нынешнее, в работе, аренда этого ключа.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_gate(a osp_private.doc_check_ai_analyses, p_deleted boolean, p_job uuid, p_key uuid)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_deleted OR a.job_id IS DISTINCT FROM p_job THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'gone';
  END IF;
  IF a.job_state = 'waiting' THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'lease';
  END IF;
  IF a.job_state IS DISTINCT FROM 'processing' THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'conflict';
  END IF;
  IF a.claimed_key_id IS DISTINCT FROM p_key THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'taken';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_file_json(f osp_private.doc_check_ai_analysis_files) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', f.id, 'name', f.file_name, 'mimeType', f.mime_type, 'size', f.size_bytes, 'sha256', f.sha256,
    'createdAt', to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$$;

-- ── 4. Функции сотрудника ────────────────────────────────────────────────────────────────────────────────
-- Состояние заявки: задание (кроме выполненного), действующий вердикт с файлами и ID ссылок, комментарий.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_state(p_request uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
BEGIN
  PERFORM osp_private.doc_check_ai_employee();
  PERFORM osp_private.doc_check_ai_expire(p_request);
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = p_request;
  RETURN jsonb_build_object(
    'job', CASE WHEN a.job_state IN ('waiting', 'processing', 'failed') THEN jsonb_build_object('id', a.job_id, 'state', a.job_state,
      'requestedBy', a.requested_by_name, 'requestedAt', osp_private.doc_check_ai_ts(a.requested_at),
      'startedAt', osp_private.doc_check_ai_ts(a.claimed_at), 'failedAt', osp_private.doc_check_ai_ts(a.failed_at),
      'failureCode', a.failure_code) END,
    'result', CASE WHEN a.verdict IS NOT NULL THEN jsonb_build_object('verdict', a.verdict, 'at', osp_private.doc_check_ai_ts(a.verdict_at),
      'docsHash', a.verdict_docs_hash,
      'files', coalesce((SELECT jsonb_agg(osp_private.doc_check_ai_file_json(f) ORDER BY f.position, f.id)
                         FROM osp_private.doc_check_ai_analysis_files f WHERE f.request_id = p_request AND f.job_id = a.verdict_job_id), '[]'),
      'documentIds', coalesce((SELECT jsonb_agg(l.document_id ORDER BY l.position, l.document_id)
                         FROM osp_private.doc_check_ai_analysis_links l WHERE l.request_id = p_request AND l.job_id = a.verdict_job_id), '[]')) END,
    'comment', CASE WHEN a.comment IS NOT NULL THEN jsonb_build_object('text', a.comment, 'by', a.comment_by_name,
      'at', osp_private.doc_check_ai_ts(a.comment_at)) END,
    'commentVersion', coalesce(a.comment_version, 0));
END
$$;

-- Комментарий: версия сошлась — сохранён (пустой удаляет), иначе ничего не меняется и возвращается действующий. Строка анализа
-- уже заблокирована вызывающим.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_comment_apply(p_request uuid, p_text text, p_version integer, p_user uuid,
    p_name text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  v_text text := nullif(p_text, '');
BEGIN
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = p_request;
  IF p_version IS DISTINCT FROM a.comment_version THEN
    RETURN jsonb_build_object('status', 'comment_conflict', 'commentVersion', a.comment_version,
      'comment', CASE WHEN a.comment IS NOT NULL THEN jsonb_build_object('text', a.comment, 'by', a.comment_by_name,
        'at', osp_private.doc_check_ai_ts(a.comment_at)) END);
  END IF;
  UPDATE osp_private.doc_check_ai_analyses x SET comment = v_text,
    comment_by = CASE WHEN v_text IS NOT NULL THEN p_user END,
    comment_by_name = CASE WHEN v_text IS NOT NULL THEN p_name END,
    comment_at = CASE WHEN v_text IS NOT NULL THEN clock_timestamp() END,
    comment_version = a.comment_version + 1
   WHERE x.request_id = p_request;
  RETURN jsonb_build_object('status', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_comment(p_request uuid, p_text text, p_version integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  u record;
BEGIN
  SELECT * INTO u FROM osp_private.doc_check_ai_employee();
  IF p_text IS NULL OR char_length(p_text) > 4000 THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  IF osp_private.doc_check_ai_lock(p_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'request_deleted';
  END IF;
  INSERT INTO osp_private.doc_check_ai_analyses (request_id) VALUES (p_request) ON CONFLICT (request_id) DO NOTHING;
  PERFORM 1 FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = p_request FOR UPDATE;
  RETURN osp_private.doc_check_ai_comment_apply(p_request, p_text, p_version, u.o_user, u.o_name);
END
$$;

-- «Оставить заявку» и «Запросить повторно». p_comment пуст (NULL) — комментарий не меняется; иначе сохраняется той же командой.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_request(p_request uuid, p_comment text, p_version integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  u record;
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  v_saved jsonb;
BEGIN
  SELECT * INTO u FROM osp_private.doc_check_ai_employee();
  IF char_length(p_comment) > 4000 THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  IF osp_private.doc_check_ai_lock(p_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'request_deleted';
  END IF;
  INSERT INTO osp_private.doc_check_ai_analyses (request_id) VALUES (p_request) ON CONFLICT (request_id) DO NOTHING;
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = p_request FOR UPDATE;
  IF a.job_state IN ('waiting', 'processing') THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'job_active';
  END IF;
  IF p_comment IS NOT NULL THEN
    v_saved := osp_private.doc_check_ai_comment_apply(p_request, p_comment, p_version, u.o_user, u.o_name);
    IF v_saved->>'status' <> 'ok' THEN
      RETURN v_saved;
    END IF;
  END IF;
  PERFORM osp_private.doc_check_ai_drop_drafts(p_request);
  UPDATE osp_private.doc_check_ai_analyses x SET job_id = gen_random_uuid(), job_state = 'waiting', requested_by = u.o_user,
    requested_by_name = u.o_name, requested_at = clock_timestamp(), claimed_key_id = NULL, claimed_at = NULL, lease_until = NULL,
    attempts = 0, failed_at = NULL, failure_code = NULL, job_corpus_hash = NULL, job_docs_hash = NULL
   WHERE x.request_id = p_request;
  RETURN jsonb_build_object('status', 'ok');
END
$$;

-- «Отозвать заявку»: только ждущую; прежний вердикт остаётся. Отзывать нечего — без изменений.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_withdraw(p_request uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_state text;
BEGIN
  PERFORM osp_private.doc_check_ai_employee();
  IF osp_private.doc_check_ai_lock(p_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'request_deleted';
  END IF;
  SELECT x.job_state INTO v_state FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = p_request;
  IF v_state = 'processing' THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'job_processing';
  END IF;
  IF v_state IS DISTINCT FROM 'waiting' THEN
    RETURN;
  END IF;
  UPDATE osp_private.doc_check_ai_analyses x SET job_id = NULL, job_state = NULL, requested_by = NULL, requested_by_name = NULL,
    requested_at = NULL, attempts = 0, job_corpus_hash = NULL, job_docs_hash = NULL
   WHERE x.request_id = p_request;
  PERFORM osp_private.doc_check_ai_drop_drafts(p_request);
END
$$;

-- Файл действующего вердикта — для временной ссылки сотруднику.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_file(p_file uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_out jsonb;
BEGIN
  PERFORM osp_private.doc_check_ai_employee();
  SELECT jsonb_build_object('requestId', f.request_id, 'key', f.s3_key, 'name', f.file_name, 'mimeType', f.mime_type, 'size', f.size_bytes,
      'contentEtag', f.content_etag) INTO v_out
  FROM osp_private.doc_check_ai_analysis_files f
  JOIN osp_private.doc_check_ai_analyses a ON a.request_id = f.request_id AND a.verdict_job_id = f.job_id
  WHERE f.id = p_file;
  IF v_out IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'AI404', MESSAGE = 'not_found';
  END IF;
  RETURN v_out;
END
$$;

-- ── 5. Функции ключа выгрузки ────────────────────────────────────────────────────────────────────────────
-- Очередь: ждущие задания и свои в работе, раньше оставленные — первыми. Удалённые заявки не входят.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_queue(p_key uuid) RETURNS SETOF jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  PERFORM osp_private.doc_check_ai_key(p_key);
  PERFORM osp_private.doc_check_ai_expire(NULL);
  RETURN QUERY
  SELECT jsonb_build_object('jobId', a.job_id, 'requestId', a.request_id, 'number', r.request_number, 'state', a.job_state,
    'requestedAt', osp_private.doc_check_ai_ts(a.requested_at), 'leaseUntil', osp_private.doc_check_ai_ts(a.lease_until))
  FROM osp_private.doc_check_ai_analyses a
  JOIN public.doc_check_requests r ON r.id = a.request_id
  WHERE r.deleted_at IS NULL AND (a.job_state = 'waiting' OR (a.job_state = 'processing' AND a.claimed_key_id = p_key))
  ORDER BY a.requested_at, a.job_id
  LIMIT 100;
END
$$;

-- Захват и продление аренды. p_corpus_hash — от программы, p_current_hash и p_docs_hash — нынешние, их считает osp-api.
-- Ждущее задание берётся только по нынешней версии документов; продление сверяется с версией, по которой задание взято.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_claim(p_job uuid, p_key uuid, p_corpus_hash text, p_current_hash text,
    p_docs_hash text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  v_request uuid;
  v_deleted boolean;
BEGIN
  IF coalesce(p_corpus_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_current_hash, '') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_docs_hash, '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_ai_key(p_key);
  v_request := osp_private.doc_check_ai_job_request(p_job);
  v_deleted := osp_private.doc_check_ai_lock(v_request);
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = v_request;
  IF v_deleted OR a.job_id IS DISTINCT FROM p_job THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'gone';
  END IF;
  IF a.job_state = 'waiting' THEN
    IF p_corpus_hash <> p_current_hash THEN
      RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'corpus_changed';
    END IF;
    UPDATE osp_private.doc_check_ai_analyses x SET job_state = 'processing', claimed_key_id = p_key, claimed_at = clock_timestamp(),
      lease_until = clock_timestamp() + interval '30 minutes', attempts = x.attempts + 1, job_corpus_hash = p_corpus_hash,
      job_docs_hash = p_docs_hash
     WHERE x.request_id = v_request RETURNING * INTO a;
  ELSIF a.job_state = 'processing' THEN
    IF a.claimed_key_id IS DISTINCT FROM p_key THEN
      RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'taken';
    END IF;
    IF p_corpus_hash <> a.job_corpus_hash THEN
      RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'corpus_changed';
    END IF;
    UPDATE osp_private.doc_check_ai_analyses x SET lease_until = clock_timestamp() + interval '30 minutes'
     WHERE x.request_id = v_request RETURNING * INTO a;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'conflict';
  END IF;
  RETURN jsonb_build_object('jobId', a.job_id, 'requestId', a.request_id, 'state', a.job_state, 'attempt', a.attempts,
    'leaseUntil', osp_private.doc_check_ai_ts(a.lease_until),
    'comment', CASE WHEN a.comment IS NOT NULL THEN jsonb_build_object('text', a.comment, 'at', osp_private.doc_check_ai_ts(a.comment_at)) END);
END
$$;

-- Можно ли принять файл с этим ID в задание. exists — тот же файл уже записан (повтор), ready — ключ объекта.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_file_check(p_job uuid, p_file uuid, p_key uuid, p_name text, p_size bigint,
    p_sha256 text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  f osp_private.doc_check_ai_analysis_files%ROWTYPE;
  v_request uuid;
  v_deleted boolean;
BEGIN
  IF p_file IS NULL OR char_length(coalesce(p_name, '')) NOT BETWEEN 1 AND 255 OR coalesce(p_size, 0) NOT BETWEEN 1 AND 26214400
     OR coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_ai_key(p_key);
  v_request := osp_private.doc_check_ai_job_request(p_job);
  v_deleted := osp_private.doc_check_ai_lock(v_request);
  SELECT * INTO f FROM osp_private.doc_check_ai_analysis_files x WHERE x.id = p_file;
  IF FOUND THEN
    IF f.request_id = v_request AND f.job_id = p_job AND f.file_name = p_name AND f.size_bytes = p_size AND f.sha256 = p_sha256 THEN
      RETURN jsonb_build_object('status', 'exists', 'file', osp_private.doc_check_ai_file_json(f));
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'file_conflict';
  END IF;
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = v_request;
  PERFORM osp_private.doc_check_ai_gate(a, v_deleted, p_job, p_key);
  -- По 20 файлов на каждый из трёх захватов; в результат входит не больше 20 (doc_check_ai_result).
  IF (SELECT count(*) FROM osp_private.doc_check_ai_analysis_files x WHERE x.request_id = v_request AND x.job_id = p_job) >= 60 THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'file_limit';
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'requestId', v_request,
    'key', 'doc-check-requests/' || v_request::text || '/ai/' || p_job::text || '/' || p_file::text);
END
$$;

-- Перед загрузкой в хранилище: ключ объекта записывается в очередь уборки (не дойдёт до save — такт уберёт объект).
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_file_begin(p_job uuid, p_file uuid, p_key uuid, p_name text, p_size bigint,
    p_sha256 text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v jsonb;
BEGIN
  v := osp_private.doc_check_ai_file_check(p_job, p_file, p_key, p_name, p_size, p_sha256);
  IF v->>'status' = 'ready' THEN
    -- Ключ объекта повторяется при повторе той же загрузки: прежняя отметка обновляется.
    INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes)
    VALUES (v->>'key', '00000000-0000-0000-0000-000000000000', p_size)
    ON CONFLICT (s3_key) DO UPDATE SET created_at = clock_timestamp(), size_bytes = excluded.size_bytes;
  END IF;
  RETURN v;
END
$$;

-- Объект уже в хранилище: ключ, задание и аренда проверяются снова. Записи загрузки нет или она старше 50 минут (такт мог убрать
-- объект — он берёт записи старше часа) — AI410, строки не будет.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_file_save(p_job uuid, p_file uuid, p_key uuid, p_name text, p_mime text,
    p_size bigint, p_sha256 text, p_etag text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v jsonb;
  f osp_private.doc_check_ai_analysis_files%ROWTYPE;
  v_request uuid;
BEGIN
  IF char_length(coalesce(p_mime, '')) NOT BETWEEN 1 AND 200 OR char_length(coalesce(p_etag, '')) > 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  v := osp_private.doc_check_ai_file_check(p_job, p_file, p_key, p_name, p_size, p_sha256);
  IF v->>'status' = 'exists' THEN
    RETURN v;
  END IF;
  v_request := (v->>'requestId')::uuid;
  DELETE FROM osp_private.s3_upload_intents i
   WHERE i.s3_key = v->>'key' AND i.user_id = '00000000-0000-0000-0000-000000000000'
     AND i.created_at > clock_timestamp() - interval '50 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'AI410', MESSAGE = 'upload_expired';
  END IF;
  INSERT INTO osp_private.doc_check_ai_analysis_files (id, request_id, job_id, position, file_name, mime_type, size_bytes, sha256, s3_key,
    content_etag, api_key_id)
  VALUES (p_file, v_request, p_job,
    (SELECT coalesce(max(x.position), 0) + 1 FROM osp_private.doc_check_ai_analysis_files x WHERE x.request_id = v_request AND x.job_id = p_job),
    p_name, p_mime, p_size, p_sha256, v->>'key', p_etag, p_key)
  RETURNING * INTO f;
  RETURN jsonb_build_object('status', 'created', 'file', osp_private.doc_check_ai_file_json(f));
END
$$;

-- Ссылка на файл портала действует, только пока он входит в корпус заявки: p_corpus_ids — ID файлов корпуса, их считает osp-api
-- (lib/docReviewData.js). Повтор того же результата — без изменений, даже если юрист уже запросил новый анализ.
CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_result(p_job uuid, p_key uuid, p_verdict text, p_file_ids uuid[],
    p_document_ids uuid[], p_corpus_ids uuid[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  v_request uuid;
  v_deleted boolean;
  v_hash text;
  v_at timestamptz;
BEGIN
  IF char_length(coalesce(p_verdict, '')) NOT BETWEEN 1 AND 20000 OR p_file_ids IS NULL OR p_document_ids IS NULL
     OR cardinality(p_file_ids) + cardinality(p_document_ids) > 20
     OR (SELECT count(*) <> count(DISTINCT x) FROM unnest(p_file_ids || p_document_ids) x) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_ai_key(p_key);
  v_request := osp_private.doc_check_ai_job_request(p_job);
  v_deleted := osp_private.doc_check_ai_lock(v_request);
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = v_request;
  v_hash := encode(sha256(convert_to(jsonb_build_array(p_verdict, to_jsonb(p_file_ids), to_jsonb(p_document_ids))::text, 'UTF8')), 'hex');
  IF a.verdict_job_id = p_job THEN
    IF a.verdict_payload_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'conflict';
    END IF;
    RETURN jsonb_build_object('created', false, 'jobId', p_job, 'verdictAt', osp_private.doc_check_ai_ts(a.verdict_at));
  END IF;
  PERFORM osp_private.doc_check_ai_gate(a, v_deleted, p_job, p_key);
  IF EXISTS (SELECT 1 FROM unnest(p_file_ids) w(id) WHERE NOT EXISTS (SELECT 1 FROM osp_private.doc_check_ai_analysis_files f
       WHERE f.id = w.id AND f.request_id = v_request AND f.job_id = p_job))
     OR EXISTS (SELECT 1 FROM unnest(p_document_ids) w(id) WHERE w.id IS NULL OR NOT (w.id = ANY (coalesce(p_corpus_ids, '{}')))) THEN
    RAISE EXCEPTION USING ERRCODE = 'AI409', MESSAGE = 'file_unavailable';
  END IF;
  -- Прежний вердикт заменяется целиком; не названные в результате файлы этого задания тоже не нужны.
  DELETE FROM osp_private.doc_check_ai_analysis_files f WHERE f.request_id = v_request AND (f.job_id <> p_job OR NOT (f.id = ANY (p_file_ids)));
  DELETE FROM osp_private.doc_check_ai_analysis_links l WHERE l.request_id = v_request;
  UPDATE osp_private.doc_check_ai_analysis_files f SET position = array_position(p_file_ids, f.id) WHERE f.request_id = v_request;
  INSERT INTO osp_private.doc_check_ai_analysis_links (request_id, job_id, document_id, position)
  SELECT v_request, p_job, w.id, w.n::integer FROM unnest(p_document_ids) WITH ORDINALITY w(id, n);
  v_at := clock_timestamp();
  UPDATE osp_private.doc_check_ai_analyses x SET job_state = 'done', lease_until = NULL, verdict = p_verdict, verdict_at = v_at,
    verdict_job_id = p_job, verdict_docs_hash = x.job_docs_hash, verdict_payload_hash = v_hash
   WHERE x.request_id = v_request;
  RETURN jsonb_build_object('created', true, 'jobId', p_job, 'verdictAt', osp_private.doc_check_ai_ts(v_at));
END
$$;

CREATE OR REPLACE FUNCTION osp_private.doc_check_ai_failure(p_job uuid, p_key uuid, p_code text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = osp_private, public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  a osp_private.doc_check_ai_analyses%ROWTYPE;
  v_request uuid;
  v_deleted boolean;
BEGIN
  -- lease_expired пишет только сервер.
  IF p_code IS NULL OR p_code NOT IN ('files_incomplete', 'files_missing', 'timeout', 'invalid_result', 'agent_unavailable', 'internal') THEN
    RAISE EXCEPTION USING ERRCODE = 'AI422', MESSAGE = 'invalid';
  END IF;
  PERFORM osp_private.doc_check_ai_key(p_key);
  v_request := osp_private.doc_check_ai_job_request(p_job);
  v_deleted := osp_private.doc_check_ai_lock(v_request);
  SELECT * INTO a FROM osp_private.doc_check_ai_analyses x WHERE x.request_id = v_request;
  IF a.job_id = p_job AND a.job_state = 'failed' AND a.failure_code = p_code THEN
    RETURN jsonb_build_object('changed', false, 'jobId', p_job);
  END IF;
  PERFORM osp_private.doc_check_ai_gate(a, v_deleted, p_job, p_key);
  UPDATE osp_private.doc_check_ai_analyses x SET job_state = 'failed', failure_code = p_code, failed_at = clock_timestamp(),
    lease_until = NULL WHERE x.request_id = v_request;
  PERFORM osp_private.doc_check_ai_drop_drafts(v_request);
  RETURN jsonb_build_object('changed', true, 'jobId', p_job);
END
$$;

REVOKE ALL ON FUNCTION osp_private.doc_check_ai_cleanup() FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_ts(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_employee() FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_key(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_drop_drafts(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_expire(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_lock(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_job_request(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_gate(osp_private.doc_check_ai_analyses, boolean, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_file_json(osp_private.doc_check_ai_analysis_files) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_state(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_comment_apply(uuid, text, integer, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_comment(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_request(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_withdraw(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_file(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_queue(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_claim(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_file_check(uuid, uuid, uuid, text, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_file_begin(uuid, uuid, uuid, text, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_file_save(uuid, uuid, uuid, text, text, bigint, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_result(uuid, uuid, text, uuid[], uuid[], uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION osp_private.doc_check_ai_failure(uuid, uuid, text) FROM PUBLIC;
