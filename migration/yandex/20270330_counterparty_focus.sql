-- «Контур.Фокус» в карточке контрагента, этап 2 (только база Яндекса; план .local/plan-counterparty-focus-stage2-2026-12-17.md, ред. 4).
-- Единственный источник данных отчёта — текущая строка public.counterparties; каждый принятый отчёт заменяет значения в ней.
--
--   1. Поля карточки: ogrn, full_name (реквизиты из отчёта) и текущий отчёт — focus_data (объект с шестью ключами),
--      focus_report_date (дата выгрузки), focus_imported_at (время успешного обновления). Все поля пустые у существующих строк.
--      Три поля отчёта заполняются и очищаются вместе (counterparties_focus_consistent); форма объекта проверяется в самой базе.
--   2. Инвалидация. Смена ИНН убирает отчёт, его даты, ogrn и full_name; смена КПП — отчёт и его даты. Сравниваются значения без
--      пробельных символов (в том числе неразрывных), у КПП ещё и без учёта регистра (как сверка воркера и вывод API), поэтому правка
--      одного форматирования или регистра отчёт не трогает. Триггер срабатывает в
--      той же транзакции, что и правка карточки или запись «Обмена справочников».
--   3. Журнал базы (osp_private.data_audit_log, 20270121). Триггер таблицы сам решает, какие столбцы в журнал не попадают:
--      список исключений — аргументы триггера (TG_ARGV). Для public.counterparties пять новых столбцов исключены из значений на
--      INSERT, UPDATE и DELETE: в changes нет ни ключей, ни старых и новых значений этих столбцов. Вместо них пишется ключ
--      _hidden_columns — список ИМЁН столбцов по возрастанию кодов символов (COLLATE "C"): при UPDATE изменившихся исключённых, при INSERT и DELETE заполненных.
--      Так по журналу видно, когда и кем (автор, программа, время — как у любой записи) менялись ogrn, full_name и отчёт, в том числе
--      после того как запись задания импорта удалена по сроку хранения, но не что в них было. Обновление, затронувшее только эти
--      столбцы, записывается (changes = {"_hidden_columns": [...]}); одинаковая форма на все три операции. Ключа нет, если список
--      пуст: запись обычной карточки и записи других таблиц — как до миграции. Остальные столбцы журналируются как раньше.
--   4. «Обмен справочников» (20270316) пять новых столбцов не пишет и не читает как отслеживаемые: список столбцов вида задан явно
--      (osp_private.rx_spec), неизвестное поле строки — ошибка строки. Отдельной правки не нужно.
--   5. osp_private.counterparty_focus_import_jobs — закрытая таблица заданий импорта XLSX: ход обработки, захват воркером, итог и
--      временный файл (bytea, очищается при завершении). Правила по строкам включены и действуют на владельца, единственное правило —
--      служебный пропуск; никаких выдач и записи в списке шлюза.
--   6. Индекс для постраничного списка внешнего API: (name, id) у неудалённых карточек.
-- Данные не меняются. Повтор безопасен. Проверка — 20270330_counterparty_focus.check.sql, откат — migration/rollback.

-- ── 1. Поля карточки ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.counterparties
  ADD COLUMN IF NOT EXISTS ogrn text,
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS focus_data jsonb,
  ADD COLUMN IF NOT EXISTS focus_report_date date,
  ADD COLUMN IF NOT EXISTS focus_imported_at timestamptz;

COMMENT ON COLUMN public.counterparties.ogrn IS 'ОГРН или ОГРНИП из отчёта Контур.Фокус; очищается при смене ИНН';
COMMENT ON COLUMN public.counterparties.full_name IS 'Полное наименование из отчёта Контур.Фокус; очищается при смене ИНН';
COMMENT ON COLUMN public.counterparties.focus_data IS
  'Текущий отчёт Контур.Фокус: объект с ключами company, checks, finance, arbitration, enforcement, source; очищается при смене ИНН или КПП';
COMMENT ON COLUMN public.counterparties.focus_report_date IS 'Дата выгрузки текущего отчёта Контур.Фокус (календарная дата)';
COMMENT ON COLUMN public.counterparties.focus_imported_at IS 'Когда текущий отчёт Контур.Фокус записан в карточку';

ALTER TABLE public.counterparties DROP CONSTRAINT IF EXISTS counterparties_focus_consistent;
ALTER TABLE public.counterparties ADD CONSTRAINT counterparties_focus_consistent CHECK (
  CASE
    WHEN focus_data IS NULL THEN focus_report_date IS NULL AND focus_imported_at IS NULL
    ELSE focus_report_date IS NOT NULL AND focus_imported_at IS NOT NULL
         AND CASE WHEN jsonb_typeof(focus_data) = 'object'
                  THEN focus_data ?& ARRAY['company', 'checks', 'finance', 'arbitration', 'enforcement', 'source']
                       AND (focus_data - ARRAY['company', 'checks', 'finance', 'arbitration', 'enforcement', 'source']) = '{}'::jsonb
                  ELSE false END
  END
);

-- ── 2. Инвалидация при смене ИНН и КПП ─────────────────────────────────────────────────────────────────────────────────────
-- Пробельные символы — как \s в JavaScript клиента (в том числе U+00A0, U+202F, U+FEFF): \s самой базы неразрывные пробелы
-- не всегда считает. КПП сравнивается ещё и без учёта регистра (upper(): в КПП бывают латинские буквы; сверка воркера и вывод API
-- приводят КПП к верхнему регистру, и смена одного регистра отчёт не очищает). Пустое значение и NULL равны: пустой ИНН без отчёта
-- сравнивать не с чем.
-- ЛОВУШКА для записи отчёта (воркер, этап C): триггер срабатывает по значениям NEW, и если один UPDATE одновременно меняет ИНН или
-- КПП (по нормализованному значению) и пишет отчёт, то записанные отчёт, даты, ogrn и full_name он обнулит — как при правке
-- карточки. Отчёт пишется отдельным UPDATE, без смены ИНН и КПП в нём (смена идентификатора — до записи, не вместе с ней).
CREATE OR REPLACE FUNCTION osp_private.counterparties_focus_invalidate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ws constant text := '[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+';
BEGIN
  IF regexp_replace(coalesce(OLD.inn, ''), v_ws, '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.inn, ''), v_ws, '', 'g') THEN
    NEW.ogrn := NULL;
    NEW.full_name := NULL;
    NEW.focus_data := NULL;
    NEW.focus_report_date := NULL;
    NEW.focus_imported_at := NULL;
  ELSIF upper(regexp_replace(coalesce(OLD.kpp, ''), v_ws, '', 'g')) IS DISTINCT FROM upper(regexp_replace(coalesce(NEW.kpp, ''), v_ws, '', 'g')) THEN
    NEW.focus_data := NULL;
    NEW.focus_report_date := NULL;
    NEW.focus_imported_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- BEFORE-триггеры одной таблицы срабатывают по имени: этот (counterparties_focus_…) раньше trigger_update_counterparties_updated_at;
-- друг от друга они не зависят. Журнал базы (osp_data_audit) — AFTER, видит уже очищенную строку.
DROP TRIGGER IF EXISTS counterparties_focus_invalidate ON public.counterparties;
CREATE TRIGGER counterparties_focus_invalidate BEFORE UPDATE OF inn, kpp ON public.counterparties
  FOR EACH ROW EXECUTE FUNCTION osp_private.counterparties_focus_invalidate();

-- ── 3. Журнал базы: столбцы, которые в него не попадают ──────────────────────────────────────────────────────────────────────
-- Тело — прежнее (20270121) плюс список исключений из аргументов триггера и перечень их имён. Без аргументов поведение прежнее.
CREATE OR REPLACE FUNCTION osp_private.data_audit_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_changes jsonb;
  v_row uuid;
  v_skip text[] := ARRAY['updated_at', 'row_version'];
  v_hide text[] := CASE WHEN TG_NARGS > 0 THEN TG_ARGV ELSE ARRAY[]::text[] END;
  v_hidden text[];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value)) FILTER (WHERE NOT (n.key = ANY (v_hide))),
           array_agg(n.key ORDER BY n.key COLLATE "C") FILTER (WHERE n.key = ANY (v_hide))
      INTO v_changes, v_hidden
      FROM jsonb_each(to_jsonb(NEW)) n
      JOIN jsonb_each(to_jsonb(OLD)) o ON o.key = n.key
     WHERE n.value IS DISTINCT FROM o.value AND NOT (n.key = ANY (v_skip));
    v_row := NEW.id;
  ELSIF TG_OP = 'INSERT' THEN
    v_changes := to_jsonb(NEW) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(NEW) -> h), 'null') <> 'null';
    v_row := NEW.id;
  ELSE
    v_changes := to_jsonb(OLD) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(OLD) -> h), 'null') <> 'null';
    v_row := OLD.id;
  END IF;
  -- Исключённые столбцы — только именами, без значений.
  IF v_hidden IS NOT NULL THEN
    v_changes := coalesce(v_changes, '{}'::jsonb) || jsonb_build_object('_hidden_columns', to_jsonb(v_hidden));
  END IF;
  IF v_changes IS NULL THEN RETURN NULL; END IF;
  PERFORM osp_private.data_audit_write(TG_TABLE_NAME, v_row, TG_OP, auth.uid(),
                                       current_setting('application_name', true), v_changes);
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS osp_data_audit ON public.counterparties;
CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.counterparties
  FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row('focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name');

-- ── 4. «Обмен справочников» ──────────────────────────────────────────────────────────────────────────────────────────────
-- Правок нет: osp_private.rx_spec('counterparties') перечисляет двенадцать столбцов явно, rx_values отвергает любое другое поле
-- («неизвестное поле»), запись и отмена строят список столбцов только из значений строки, а снимки загрузки (ref_exchange_rows)
-- хранят лишь столбцы вида. Смена ИНН или КПП в этой записи очищает отчёт триггером из п. 2.

-- ── 5. Задания импорта (закрытая схема) ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.counterparty_focus_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id uuid NOT NULL REFERENCES osp_private.api_keys(id) ON DELETE CASCADE,
  idempotency_key text,
  request_fingerprint text,
  report_date date NOT NULL,
  file_name text NOT NULL,
  file_sha256 text NOT NULL,
  file_size integer NOT NULL,
  file_bytes bytea,
  status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  lease_token uuid,
  lease_expires_at timestamptz,
  not_before timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  error_code text,
  retain_until timestamptz,
  CONSTRAINT counterparty_focus_import_jobs_status_check CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  CONSTRAINT counterparty_focus_import_jobs_terminal_check CHECK (status NOT IN ('succeeded', 'failed') OR (file_bytes IS NULL AND finished_at IS NOT NULL)),
  CONSTRAINT counterparty_focus_import_jobs_running_check CHECK (status <> 'running' OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CONSTRAINT counterparty_focus_import_jobs_result_check CHECK (status <> 'succeeded' OR result IS NOT NULL),
  CONSTRAINT counterparty_focus_import_jobs_sha256_check CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT counterparty_focus_import_jobs_size_check CHECK (file_size > 0),
  CONSTRAINT counterparty_focus_import_jobs_attempts_check CHECK (attempts >= 0 AND attempts <= max_attempts),
  CONSTRAINT counterparty_focus_import_jobs_max_attempts_check CHECK (max_attempts >= 1),
  -- Ожидающее и выполняющееся задание держит файл, размер которого записан; завершённое — срок хранения итога и ключа повтора.
  CONSTRAINT counterparty_focus_import_jobs_file_check CHECK (status IN ('succeeded', 'failed') OR (file_bytes IS NOT NULL AND octet_length(file_bytes) = file_size)),
  CONSTRAINT counterparty_focus_import_jobs_retain_check CHECK (status NOT IN ('succeeded', 'failed') OR retain_until IS NOT NULL),
  CONSTRAINT counterparty_focus_import_jobs_failed_check CHECK (status <> 'failed' OR error_code IS NOT NULL),
  -- Ключ повтора без отпечатка запроса не даёт отличить повтор от конфликта.
  CONSTRAINT counterparty_focus_import_jobs_idempotency_check CHECK (idempotency_key IS NULL OR (request_fingerprint IS NOT NULL AND char_length(idempotency_key) BETWEEN 1 AND 200))
);
COMMENT ON TABLE osp_private.counterparty_focus_import_jobs IS
  'Задания импорта отчёта Контур.Фокус (XLSX): ход обработки воркером, итог и временный файл; закрытая схема, только служебные операции';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.file_bytes IS 'Принятый файл до завершения обработки; в конечном статусе очищается (NULL)';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.lease_token IS 'Токен захвата воркером: запись по заданию допустима, пока статус running, токен свой и срок не истёк';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.idempotency_key IS 'Idempotency-Key запроса; уникален в пределах ключа API';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.retain_until IS 'До какого срока хранится запись о завершённом задании и ключ повтора';

-- Повтор запроса с тем же Idempotency-Key у того же ключа API — одно задание.
CREATE UNIQUE INDEX IF NOT EXISTS counterparty_focus_import_jobs_idem_idx
  ON osp_private.counterparty_focus_import_jobs (api_key_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
-- Захват воркером: ожидающие и просроченные по порядку постановки.
CREATE INDEX IF NOT EXISTS counterparty_focus_import_jobs_claim_idx
  ON osp_private.counterparty_focus_import_jobs (status, not_before, created_at);
-- Очистка записей по сроку хранения.
CREATE INDEX IF NOT EXISTS counterparty_focus_import_jobs_retain_idx
  ON osp_private.counterparty_focus_import_jobs (retain_until);

-- Только служебные операции osp-api (пропуск): без него — ни строки, даже у владельца. Выдач нет.
ALTER TABLE osp_private.counterparty_focus_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.counterparty_focus_import_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.counterparty_focus_import_jobs;
CREATE POLICY osp_internal ON osp_private.counterparty_focus_import_jobs FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

-- ── 6. Индекс списка внешнего API ─────────────────────────────────────────────────────────────────────────────────────────
-- Порядок name, id у неудалённых карточек: курсор «после (name, id)». Прежний idx_counterparties_name — только по name, без
-- id в ключе и со всеми строками, включая удалённые.
CREATE INDEX IF NOT EXISTS idx_counterparties_active_name_id ON public.counterparties (name, id) WHERE deleted_at IS NULL;
