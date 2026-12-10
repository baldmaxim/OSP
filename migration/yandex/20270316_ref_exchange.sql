-- Обмен справочников в «Администрировании»: загрузка книг xlsx одной транзакцией, журнал загрузок и отмена загрузки целиком
-- (только база Яндекса; прежнему порталу — загрузка недоступна, Supabase-варианта нет).
--
--  • public.ref_exchange_imports — журнал: вид справочника, файл книги, сколько добавлено / изменено / без изменений / исключено,
--    кто и когда загрузил и отменил. Читает только администратор (is_admin(): роль admin или superadmins); запись — только функции.
--  • osp_private.ref_exchange_rows — строки загрузки: код записи, было и стало (только отслеживаемые столбцы вида справочника,
--    снятые из самой строки: «было» — SELECT … FOR UPDATE до записи, «стало» — RETURNING после записи, то есть с учётом триггеров).
--    Закрытая схема: шлюзу недоступна, правил для пользователей нет.
--  • public.ref_exchange_apply(вид, файл, строки) — запись; файл — {name, rows_total, excluded, unchanged?}: unchanged — число строк
--    файла без изменений (в строки они не попадают); operation_id — необязательный ключ операции: повтор вызова с уже записанным
--    ключом возвращает прежний ответ и ничего не пишет. Администратор (42501 иначе), не больше 25 000 строк, каждая строка
--    проверяется заново (обязательность, длины, перечни, даты, точность чисел, ссылки). Обновляемая строка берётся FOR UPDATE и
--    сверяется с expect — значениями, которые видел предпросмотр: запись изменили после проверки — 40001 «ref_exchange_stale».
--    Ошибка строки — 22023 «ref_exchange_row: <номер>: <причина>»; любая ошибка откатывает файл целиком.
--    Виды: kp_rates (public.kp_manual_rates), supply_rates (osp_private.supply_registry_rates, код — reg_id), counterparties,
--    objects. Контрагенты пишут ту же историю, что и страница (imported / field_updated / status_changed); СУ-10 нормализует поля и
--    пересчитывает названия объекта и тендера так же, как supply_registry_import; цена КП с новой ссылкой на документ открепляет
--    файл (s3_document_id = NULL, строку s3_documents не трогает).
--  • public.ref_exchange_revert(загрузка) — отмена: добавленные записи удаляются, изменённые возвращаются. Сначала проверка всех
--    строк (запись изменили после загрузки; на добавленную ссылаются — по внешним ключам из каталога базы и по ссылкам без ключа;
--    прежнее значение недостижимо), потом изменения. Есть конфликты — ответ {ok: false, conflicts} без изменений; страховка
--    от ограничений, невидимых проверке, — тот же ответ.
--  • public.ref_exchange_attach_file(загрузка, файл) — привязка загруженной книги к журналу.
--  • Файл книги: s3_documents, owner_type 'general', owner_id — строка журнала, doc_category 'ref_exchange'. Для такого файла в правиле
--    чтения portal_employee_all (общие файлы, категория не из списка → «видно всем сотрудникам») добавляется ветка
--    «только администратор». Ограничивающие (RESTRICTIVE) правила в режиме одной учётки не поддерживаются
--    (20270120_object_scope_files.sql), поэтому правило пересобирается из текущего текста в базе с заменой одной ветки; прежний
--    текст — в osp_private.policy_backup_20270316, откат возвращает его. Повтор безопасен: ветка уже есть — ничего не делается;
--    опорного фрагмента нет или он не один — ошибка, ничего не меняется.
--  • Побочные действия таблиц (решение владельца: разрешить с предупреждением в окне): чёрный список контрагента закрывает учётки
--    его подрядчика и дублей по ИНН, снятие статуса и отмена загрузки их не открывают; смена статуса объекта переписывает отдел у
--    его тендеров, смена названия ставит объект в очередь Signal и пересчитывает названия строк СУ-10.
--  • Функции базы не упоминают закрытую схему своего входа (правило 12 проверки прав смотрит весь текст каждой функции, в том числе
--    комментарии). Связь организации СУ-10 с контрагентом (ограничение org_links_counterparty_fkey, RESTRICT) отмена ловит
--    страховкой по имени ограничения; ссылку регистрации подрядчика без ключа база из функции не видит — известное ограничение.
--  • Данные портала не меняются. Повтор безопасен. Нужны 20270120 (охват, закрытая схема), 20270224 и 20270227 (реестр СУ-10).
--    Проверка — 20270316_ref_exchange.check.sql, откат — migration/rollback/20270316_ref_exchange_rollback.sql.
--    Версия PostgreSQL — 16 и новее (pg_input_is_valid); у Яндекса 17.
--  • Предел времени. Через шлюз вызов идёт под ролью authenticated, и osp_private.pre_request() до вызова ставит statement_timeout = 30 с;
--    у записи и отмены обмена (пути /rpc/ref_exchange_apply и /rpc/ref_exchange_revert) он 120 с — только они (п. 8, решение владельца
--    09.12.2026). SET statement_timeout в определении функции таймер вызова не продлевает, поэтому предел поднимает pre_request.

-- ── 1. Журнал загрузок ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ref_exchange_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('kp_rates', 'supply_rates', 'counterparties', 'objects')),
  file_name text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 500),
  s3_document_id uuid REFERENCES public.s3_documents(id) ON DELETE SET NULL,
  rows_total integer NOT NULL DEFAULT 0 CHECK (rows_total >= 0),
  added integer NOT NULL DEFAULT 0 CHECK (added >= 0),
  updated integer NOT NULL DEFAULT 0 CHECK (updated >= 0),
  unchanged integer NOT NULL DEFAULT 0 CHECK (unchanged >= 0),
  excluded integer NOT NULL DEFAULT 0 CHECK (excluded >= 0),
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reverted')),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reverted_by uuid,
  reverted_by_name text,
  reverted_at timestamptz,
  operation_id uuid,
  CONSTRAINT ref_exchange_imports_reverted CHECK ((status = 'reverted') = (reverted_at IS NOT NULL))
);
-- Ключ операции (p_file.operation_id): повтор того же вызова (потеряли ответ, нажали дважды) не записывает загрузку второй раз.
CREATE UNIQUE INDEX IF NOT EXISTS ref_exchange_imports_operation_idx ON public.ref_exchange_imports (operation_id) WHERE operation_id IS NOT NULL;
COMMENT ON TABLE public.ref_exchange_imports IS
  'Журнал загрузок «Обмена справочников» (Администрирование): одна строка — один записанный файл; строки загрузки — osp_private.ref_exchange_rows';
COMMENT ON COLUMN public.ref_exchange_imports.operation_id IS
  'Ключ операции от клиента (p_file.operation_id): повтор вызова с ним возвращает ответ первой записи';
COMMENT ON COLUMN public.ref_exchange_imports.s3_document_id IS
  'Загруженная книга: s3_documents, owner_type general, owner_id — эта строка, doc_category ref_exchange (пусто — файл не сохранился)';
CREATE INDEX IF NOT EXISTS ref_exchange_imports_created_idx ON public.ref_exchange_imports (created_at DESC, id);
CREATE INDEX IF NOT EXISTS ref_exchange_imports_doc_idx ON public.ref_exchange_imports (s3_document_id) WHERE s3_document_id IS NOT NULL;

ALTER TABLE public.ref_exchange_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ref_exchange_imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON public.ref_exchange_imports;
CREATE POLICY osp_internal ON public.ref_exchange_imports FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
-- Пропуск → да; иначе роль из токена и администратор. Правил записи нет: пишут только функции.
DROP POLICY IF EXISTS ref_exchange_imports_read ON public.ref_exchange_imports;
CREATE POLICY ref_exchange_imports_read ON public.ref_exchange_imports FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.is_admin())) END);
INSERT INTO osp_meta.policy_roles VALUES ('public', 'ref_exchange_imports', 'ref_exchange_imports_read', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
-- osp:allow table ref_exchange_imports authenticated=select

-- ── 2. Строки загрузок (закрытая схема) ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.ref_exchange_rows (
  import_id uuid NOT NULL REFERENCES public.ref_exchange_imports(id) ON DELETE CASCADE,
  row_n integer NOT NULL CHECK (row_n > 0),
  kind text NOT NULL,
  row_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('insert', 'update')),
  before jsonb,
  after jsonb NOT NULL,
  PRIMARY KEY (import_id, row_id),
  CONSTRAINT ref_exchange_rows_before CHECK ((action = 'update') = (before IS NOT NULL))
);
COMMENT ON TABLE osp_private.ref_exchange_rows IS
  'Строки загрузки обмена справочников: код записи (у СУ-10 — reg_id), было и стало по отслеживаемым столбцам вида; шлюзу закрыта';
ALTER TABLE osp_private.ref_exchange_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.ref_exchange_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.ref_exchange_rows;
CREATE POLICY osp_internal ON osp_private.ref_exchange_rows FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

-- ── 3. Помощники (закрытая схема, без прав владельца) ────────────────────────────────────────────────
-- Ошибка строки: «ref_exchange_row: <номер строки в p_rows, с 1>: <причина>».
CREATE OR REPLACE FUNCTION osp_private.rx_fail(p_n integer, p_msg text) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%', 'ref_exchange_row: ' || p_n || ': ' || p_msg USING ERRCODE = '22023';
END
$$;

-- Описание отслеживаемых столбцов вида: тип, подпись, обязательность, длины, перечни, точность. Ключи — имена колонок базы.
CREATE OR REPLACE FUNCTION osp_private.rx_spec(p_kind text) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE p_kind
  WHEN 'kp_rates' THEN $j${
    "item_type": {"t": "enum", "label": "Вид", "req": true, "vals": ["material", "work"]},
    "item_name": {"t": "text", "label": "Наименование", "req": true, "max": 1000, "collapse": true},
    "unit": {"t": "text", "label": "Ед. изм.", "max": 50},
    "price": {"t": "num", "label": "Цена за ед. с НДС, ₽", "req": true, "prec": 15, "scale": 2, "gt": 0, "lt": 1000000000000},
    "counterparty_id": {"t": "uuid", "label": "Подрядчик", "req": true, "ref": "counterparties"},
    "object_id": {"t": "uuid", "label": "Объект", "ref": "objects"},
    "tender_id": {"t": "uuid", "label": "Тендер", "ref": "tenders"},
    "rate_date": {"t": "date", "label": "Дата расценки", "req": true, "future": true},
    "doc_url": {"t": "text", "label": "Ссылка на документ", "max": 2000, "chk": "doc_url"},
    "s3_document_id": {"t": "uuid", "label": "Файл документа", "null_only": true},
    "note": {"t": "text", "label": "Примечание", "max": 2000}
  }$j$::jsonb
  WHEN 'supply_rates' THEN $j${
    "source_name": {"t": "text", "label": "Источник", "req": true, "max": 200, "collapse": true, "def": "СУ-10", "def_always": true},
    "item_name": {"t": "text", "label": "Наименование", "req": true, "max": 1000, "collapse": true},
    "unit": {"t": "text", "label": "Ед. изм.", "max": 50},
    "price": {"t": "num", "label": "Цена", "req": true, "prec": 15, "scale": 2, "gt": 0, "lt": 1000000000000},
    "object_id": {"t": "uuid", "label": "Объект", "ref": "objects"},
    "object_label": {"t": "text", "label": "Объект (текстом)", "max": 255, "collapse": true},
    "tender_id": {"t": "uuid", "label": "Тендер", "ref": "tenders"},
    "tender_label": {"t": "text", "label": "Тендер (текстом)", "max": 1000, "collapse": true},
    "rate_date": {"t": "date", "label": "Дата расценки", "req": true, "future": true, "min": "2000-01-01"},
    "contractor_label": {"t": "text", "label": "Подрядчик по папке", "max": 500, "collapse": true},
    "doc_number": {"t": "text", "label": "№ документа", "max": 200, "collapse": true},
    "order_number": {"t": "text", "label": "№ заявки / заказа", "max": 200, "collapse": true},
    "source_file": {"t": "text", "label": "Файл-источник", "max": 2000},
    "invoice_url": {"t": "text", "label": "Ссылка на счёт", "max": 2000, "chk": "http_url"}
  }$j$::jsonb
  WHEN 'counterparties' THEN $j${
    "name": {"t": "text", "label": "Наименование", "req": true, "max": 1000},
    "inn": {"t": "text", "label": "ИНН", "max": 12, "chk": "inn"},
    "kpp": {"t": "text", "label": "КПП", "max": 9, "chk": "kpp"},
    "legal_address": {"t": "text", "label": "Юридический адрес", "max": 2000},
    "actual_address": {"t": "text", "label": "Фактический адрес", "max": 2000},
    "website": {"t": "text", "label": "Сайт", "max": 1000},
    "department": {"t": "text", "label": "Категория работ", "max": 1000},
    "work_type": {"t": "text", "label": "Виды работ", "max": 2000, "wt": true},
    "status": {"t": "enum", "label": "Статус", "req": true, "vals": ["active", "limited", "blacklist"], "def": "active"},
    "vat_rate": {"t": "num", "label": "Ставка НДС", "prec": 5, "scale": 2, "ge": 0, "le": 100},
    "vat_exempt": {"t": "bool", "label": "Без НДС", "req": true, "def": false},
    "notes": {"t": "text", "label": "Примечание", "max": 10000}
  }$j$::jsonb
  WHEN 'objects' THEN $j${
    "name": {"t": "text", "label": "Название", "req": true, "max": 255},
    "address": {"t": "text", "label": "Адрес", "req": true, "max": 2000},
    "status": {"t": "enum", "label": "Статус", "req": true, "vals": ["main_construction", "warranty_service"], "def": "main_construction"},
    "description": {"t": "text", "label": "Описание", "max": 10000},
    "developer": {"t": "text", "label": "Застройщик", "max": 255},
    "design": {"t": "text", "label": "Проектирование", "max": 255},
    "planned_start_date": {"t": "date", "label": "Начало работ (план)"},
    "planned_end_date": {"t": "date", "label": "Окончание работ (план)"},
    "budget": {"t": "num", "label": "Бюджет, ₽", "prec": 15, "scale": 2, "ge": 0},
    "total_area": {"t": "num", "label": "Общая площадь", "prec": 12, "scale": 2, "ge": 0},
    "email": {"t": "text", "label": "Email объекта", "max": 255},
    "map_link": {"t": "text", "label": "Ссылка на карту", "max": 2000},
    "latitude": {"t": "num", "label": "Широта", "prec": 10, "scale": 8, "ge": -90, "le": 90},
    "longitude": {"t": "num", "label": "Долгота", "prec": 11, "scale": 8, "ge": -180, "le": 180}
  }$j$::jsonb
END
$$;

-- Таблица вида, столбец кода и его тип (у СУ-10 код — reg_id, текст из 32 знаков).
CREATE OR REPLACE FUNCTION osp_private.rx_meta(p_kind text, OUT tbl text, OUT keycol text, OUT keytype text) RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE p_kind WHEN 'kp_rates' THEN 'public.kp_manual_rates' WHEN 'supply_rates' THEN 'osp_private.supply_registry_rates'
                   WHEN 'counterparties' THEN 'public.counterparties' WHEN 'objects' THEN 'public.objects' END,
       CASE p_kind WHEN 'supply_rates' THEN 'reg_id' ELSE 'id' END,
       CASE p_kind WHEN 'supply_rates' THEN 'text' ELSE 'uuid' END
$$;

-- Код записи в каноническом виде: uuid — строчными с дефисами (любая допустимая запись uuid — в скобках, без дефисов — приводится),
-- reg_id СУ-10 — 32 знака строчными; неверный код — NULL.
CREATE OR REPLACE FUNCTION osp_private.rx_key(p_keytype text, p_id text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE WHEN p_id IS NULL THEN NULL
            WHEN p_keytype = 'uuid' THEN CASE WHEN pg_input_is_valid(p_id, 'uuid') THEN (p_id::uuid)::text END
            WHEN lower(p_id) ~ '^[0-9a-f]{32}$' THEN lower(p_id) END
$$;

-- Дополнительные проверки текста по имени.
CREATE OR REPLACE FUNCTION osp_private.rx_chk(p_chk text, p_s text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE p_chk
  WHEN 'doc_url' THEN p_s ~* '^(https?://\S|\\\\\S)'
  WHEN 'http_url' THEN p_s ~* '^https?://\S+$'
  WHEN 'inn' THEN p_s ~ '^\d{10}(\d{2})?$'
  WHEN 'kpp' THEN p_s ~ '^\d{9}$'
  ELSE true END
$$;

-- Нормализация одного значения — как у триггеров таблиц (kp_manual_rates_stamp, supply_registry_rates_stamp): текст обрезается по
-- краям, у столбцов с collapse лишние пробелы внутри схлопываются, пусто — NULL; виды работ — через запятую без повторов.
-- Одним и тем же применяется к новому значению и к текущему: сравнение «нормализованное против нормализованного».
CREATE OR REPLACE FUNCTION osp_private.rx_norm(p_col jsonb, p_v jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
DECLARE
  t text;
BEGIN
  IF p_v IS NULL OR jsonb_typeof(p_v) = 'null' THEN RETURN 'null'::jsonb; END IF;
  IF p_col ->> 't' = 'text' AND jsonb_typeof(p_v) = 'string' THEN
    t := p_v #>> '{}';
    IF coalesce((p_col ->> 'collapse')::boolean, false) THEN t := regexp_replace(t, '\s+', ' ', 'g'); END IF;
    t := nullif(btrim(t), '');
    IF t IS NOT NULL AND coalesce((p_col ->> 'wt')::boolean, false) THEN
      t := (SELECT string_agg(x.v, ', ' ORDER BY x.ord)
              FROM (SELECT DISTINCT ON (s.v) s.v, s.ord
                      FROM (SELECT btrim(u.p) AS v, u.ord FROM unnest(string_to_array(t, ',')) WITH ORDINALITY AS u(p, ord)) s
                     WHERE s.v <> '' ORDER BY s.v, s.ord) x);
    END IF;
    RETURN coalesce(to_jsonb(t), 'null'::jsonb);
  END IF;
  RETURN p_v;
END
$$;

-- Проверка и нормализация одного значения строки. p_cur — текущее значение столбца (NULL при вставке): ссылку, которая не меняется,
-- на существование не проверяем (запись могли удалить после загрузки справочника — как в предпросмотре).
CREATE OR REPLACE FUNCTION osp_private.rx_value(p_n integer, p_col jsonb, p_v jsonb, p_cur jsonb, p_op text) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_t text := p_col ->> 't';
  v_label text := p_col ->> 'label';
  v_out jsonb := 'null'::jsonb;
  v_s text;
  v_num numeric;
  v_date date;
  v_u uuid;
  v_miss text;
  v_ok boolean;
BEGIN
  IF p_v IS NOT NULL AND jsonb_typeof(p_v) <> 'null' THEN
    IF coalesce((p_col ->> 'null_only')::boolean, false) THEN
      PERFORM osp_private.rx_fail(p_n, format('«%s»: загрузка файл не привязывает — допустимо только пустое значение', v_label));
    END IF;
    IF v_t = 'text' THEN
      IF jsonb_typeof(p_v) <> 'string' THEN PERFORM osp_private.rx_fail(p_n, format('«%s»: нужен текст', v_label)); END IF;
      v_out := osp_private.rx_norm(p_col, p_v);
      v_s := v_out #>> '{}';
      IF v_s IS NOT NULL THEN
        IF char_length(v_s) > (p_col ->> 'max')::integer THEN
          PERFORM osp_private.rx_fail(p_n, format('«%s»: длиннее %s знаков', v_label, p_col ->> 'max'));
        END IF;
        IF p_col ? 'chk' AND NOT osp_private.rx_chk(p_col ->> 'chk', v_s) THEN
          PERFORM osp_private.rx_fail(p_n, format('«%s»: неверный формат', v_label));
        END IF;
        IF coalesce((p_col ->> 'wt')::boolean, false) THEN
          SELECT string_agg(btrim(u.p), ', ') INTO v_miss
            FROM unnest(string_to_array(v_s, ',')) AS u(p)
           WHERE NOT EXISTS (SELECT 1 FROM public.work_types w WHERE w.name = btrim(u.p));
          IF v_miss IS NOT NULL THEN
            PERFORM osp_private.rx_fail(p_n, format('«%s»: нет в справочнике видов работ: %s', v_label, left(v_miss, 200)));
          END IF;
        END IF;
      END IF;
    ELSIF v_t = 'enum' THEN
      IF jsonb_typeof(p_v) <> 'string' OR NOT (p_col -> 'vals') ? (p_v #>> '{}') THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: недопустимое значение', v_label));
      END IF;
      v_out := p_v;
    ELSIF v_t = 'num' THEN
      IF jsonb_typeof(p_v) <> 'number' THEN PERFORM osp_private.rx_fail(p_n, format('«%s»: нужно число', v_label)); END IF;
      v_num := (p_v #>> '{}')::numeric;
      IF v_num <> round(v_num, (p_col ->> 'scale')::integer) THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: не больше %s знаков после запятой', v_label, p_col ->> 'scale'));
      END IF;
      IF abs(v_num) >= power(10::numeric, (p_col ->> 'prec')::integer - (p_col ->> 'scale')::integer) THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: слишком большое число', v_label));
      END IF;
      IF (p_col ? 'gt' AND v_num <= (p_col ->> 'gt')::numeric) OR (p_col ? 'ge' AND v_num < (p_col ->> 'ge')::numeric)
         OR (p_col ? 'lt' AND v_num >= (p_col ->> 'lt')::numeric) OR (p_col ? 'le' AND v_num > (p_col ->> 'le')::numeric) THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: число вне допустимых пределов', v_label));
      END IF;
      v_out := p_v;
    ELSIF v_t = 'date' THEN
      IF jsonb_typeof(p_v) <> 'string' OR (p_v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' OR NOT pg_input_is_valid(p_v #>> '{}', 'date') THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: дата — ГГГГ-ММ-ДД', v_label));
      END IF;
      v_date := (p_v #>> '{}')::date;
      IF coalesce((p_col ->> 'future')::boolean, false) AND v_date > (now() AT TIME ZONE 'Europe/Moscow')::date + 1 THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: дата из будущего', v_label));
      END IF;
      IF p_col ? 'min' AND v_date < (p_col ->> 'min')::date THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: раньше %s', v_label, to_char((p_col ->> 'min')::date, 'DD.MM.YYYY')));
      END IF;
      v_out := to_jsonb(v_date::text);
    ELSIF v_t = 'uuid' THEN
      IF jsonb_typeof(p_v) <> 'string' OR NOT pg_input_is_valid(p_v #>> '{}', 'uuid') THEN
        PERFORM osp_private.rx_fail(p_n, format('«%s»: неверный код записи', v_label));
      END IF;
      v_u := (p_v #>> '{}')::uuid;
      v_out := to_jsonb(v_u::text);
      IF p_col ? 'ref' AND p_cur IS DISTINCT FROM v_out THEN
        v_ok := CASE p_col ->> 'ref'
                  WHEN 'counterparties' THEN EXISTS (SELECT 1 FROM public.counterparties x WHERE x.id = v_u AND x.deleted_at IS NULL)
                  WHEN 'objects' THEN EXISTS (SELECT 1 FROM public.objects x WHERE x.id = v_u)
                  WHEN 'tenders' THEN EXISTS (SELECT 1 FROM public.tenders x WHERE x.id = v_u AND x.deleted_at IS NULL)
                  ELSE true END;
        IF NOT v_ok THEN
          PERFORM osp_private.rx_fail(p_n, format('«%s»: запись не найдена или удалена', v_label));
        END IF;
      END IF;
    ELSIF v_t = 'bool' THEN
      IF jsonb_typeof(p_v) <> 'boolean' THEN PERFORM osp_private.rx_fail(p_n, format('«%s»: нужно да или нет', v_label)); END IF;
      v_out := p_v;
    END IF;
  END IF;
  -- Пусто: значение по умолчанию (при вставке; у столбца def_always — и при обновлении), обязательное — ошибка.
  IF v_out = 'null'::jsonb AND p_col ? 'def' AND (p_op = 'insert' OR coalesce((p_col ->> 'def_always')::boolean, false)) THEN
    v_out := p_col -> 'def';
  END IF;
  IF v_out = 'null'::jsonb AND coalesce((p_col ->> 'req')::boolean, false) THEN
    PERFORM osp_private.rx_fail(p_n, format('«%s»: не заполнено', v_label));
  END IF;
  RETURN v_out;
END
$$;

-- Значения строки: только столбцы вида; при вставке — обязательные и столбцы со значением по умолчанию добавляются.
CREATE OR REPLACE FUNCTION osp_private.rx_values(p_n integer, p_spec jsonb, p_vals jsonb, p_cur jsonb, p_op text) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  k text;
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF p_vals IS NULL OR jsonb_typeof(p_vals) <> 'object' THEN
    PERFORM osp_private.rx_fail(p_n, 'значения строки — объектом');
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_vals) LOOP
    IF NOT p_spec ? k THEN PERFORM osp_private.rx_fail(p_n, format('неизвестное поле «%s»', left(k, 100))); END IF;
    v_out := v_out || jsonb_build_object(k, osp_private.rx_value(p_n, p_spec -> k, p_vals -> k, p_cur -> k, p_op));
  END LOOP;
  IF p_op = 'insert' THEN
    FOR k IN SELECT jsonb_object_keys(p_spec) LOOP
      IF NOT v_out ? k AND (coalesce((p_spec -> k ->> 'req')::boolean, false) OR p_spec -> k ? 'def') THEN
        v_out := v_out || jsonb_build_object(k, osp_private.rx_value(p_n, p_spec -> k, NULL, NULL, 'insert'));
      END IF;
    END LOOP;
  END IF;
  RETURN v_out;
END
$$;

-- Снимок отслеживаемых столбцов из строки (to_jsonb): все столбцы вида, отсутствующие — null.
CREATE OR REPLACE FUNCTION osp_private.rx_snap(p_spec jsonb, p_row jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT coalesce(jsonb_object_agg(k.key, coalesce(p_row -> k.key, 'null'::jsonb)), '{}'::jsonb) FROM jsonb_each(p_spec) k
$$;

-- expect строки обновления против текущей строки: те же значения по каждому отслеживаемому столбцу (числа — по значению,
-- uuid — без учёта регистра). Нет столбца в expect или неверный тип — ошибка строки; расхождение — false (запись изменили).
CREATE OR REPLACE FUNCTION osp_private.rx_expect_ok(p_n integer, p_spec jsonb, p_expect jsonb, p_cur jsonb) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  c record;
  v jsonb;
  w jsonb;
  typed boolean;
  ok boolean := true;
BEGIN
  IF p_expect IS NULL OR jsonb_typeof(p_expect) <> 'object' THEN PERFORM osp_private.rx_fail(p_n, 'expect — объектом'); END IF;
  FOR c IN SELECT k.key AS name, k.value AS col FROM jsonb_each(p_spec) k LOOP
    IF NOT p_expect ? c.name THEN PERFORM osp_private.rx_fail(p_n, format('в expect нет столбца «%s»', c.name)); END IF;
    v := p_expect -> c.name;
    w := p_cur -> c.name;
    IF jsonb_typeof(v) = 'null' THEN
      IF w IS NOT NULL AND jsonb_typeof(w) <> 'null' THEN ok := false; END IF;
      CONTINUE;
    END IF;
    typed := CASE c.col ->> 't'
               WHEN 'num' THEN jsonb_typeof(v) = 'number'
               WHEN 'bool' THEN jsonb_typeof(v) = 'boolean'
               WHEN 'uuid' THEN jsonb_typeof(v) = 'string' AND pg_input_is_valid(v #>> '{}', 'uuid')
               WHEN 'date' THEN jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(v #>> '{}', 'date')
               ELSE jsonb_typeof(v) = 'string' END;
    IF NOT typed THEN
      PERFORM osp_private.rx_fail(p_n, format('expect: неверное значение столбца «%s»', c.name));
    END IF;
    IF c.col ->> 't' = 'uuid' THEN v := to_jsonb(lower(v #>> '{}')); END IF;
    IF v IS DISTINCT FROM w THEN ok := false; END IF;
  END LOOP;
  RETURN ok;
END
$$;

-- Текст ставки НДС для истории: «22 %», «Без НДС», «не указан» (как src/utils/counterpartyVat.js).
CREATE OR REPLACE FUNCTION osp_private.rx_vat_text(p_rate jsonb, p_exempt jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE WHEN p_exempt = 'true'::jsonb THEN 'Без НДС'
            WHEN p_rate IS NULL OR jsonb_typeof(p_rate) = 'null' THEN 'не указан'
            ELSE replace(trim(trailing '.' FROM trim(trailing '0' FROM ((p_rate #>> '{}')::numeric(5,2))::text)), '.', ',') || ' %' END
$$;

-- История контрагента: те же события, что пишет страница реестра (CounterpartiesPage): по полю карточки — field_updated, статус —
-- status_changed, НДС — одно событие по полю vat. p_suffix — пометка в описании (отмена загрузки).
CREATE OR REPLACE FUNCTION osp_private.rx_cp_log(p_cp uuid, p_before jsonb, p_after jsonb, p_actor_name text, p_actor_role text,
                                                 p_suffix text) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
  v_b text;
  v_a text;
  v_status constant jsonb := '{"active": "Действующий", "limited": "Малые суммы", "blacklist": "Чёрный список"}';
BEGIN
  FOR f IN SELECT * FROM (VALUES (1, 'name', 'Наименование'), (2, 'inn', 'ИНН'), (3, 'kpp', 'КПП'), (4, 'legal_address', 'Юридический адрес'),
                                 (5, 'actual_address', 'Фактический адрес'), (6, 'website', 'Сайт'), (7, 'work_type', 'Виды работ'),
                                 (8, 'department', 'Отдел'), (9, 'status', 'Статус'), (10, 'notes', 'Примечание')) AS t(ord, col, label)
           ORDER BY ord LOOP
    CONTINUE WHEN (p_before -> f.col) IS NOT DISTINCT FROM (p_after -> f.col);
    v_b := coalesce(nullif(p_before ->> f.col, ''), '—');
    v_a := coalesce(nullif(p_after ->> f.col, ''), '—');
    IF f.col = 'status' THEN
      v_b := coalesce(v_status ->> v_b, v_b);
      v_a := coalesce(v_status ->> v_a, v_a);
    END IF;
    INSERT INTO public.counterparty_audit_log (counterparty_id, event_type, field_name, old_value, new_value, description,
                                               changed_by_role, changed_by_name)
    VALUES (p_cp, CASE WHEN f.col = 'status' THEN 'status_changed' ELSE 'field_updated' END, f.col,
            coalesce(p_before -> f.col, 'null'::jsonb), coalesce(p_after -> f.col, 'null'::jsonb),
            f.label || ': ' || v_b || ' → ' || v_a || p_suffix, p_actor_role, p_actor_name);
  END LOOP;
  IF (p_before -> 'vat_rate') IS DISTINCT FROM (p_after -> 'vat_rate') OR (p_before -> 'vat_exempt') IS DISTINCT FROM (p_after -> 'vat_exempt') THEN
    v_b := osp_private.rx_vat_text(p_before -> 'vat_rate', p_before -> 'vat_exempt');
    v_a := osp_private.rx_vat_text(p_after -> 'vat_rate', p_after -> 'vat_exempt');
    INSERT INTO public.counterparty_audit_log (counterparty_id, event_type, field_name, old_value, new_value, description,
                                               changed_by_role, changed_by_name)
    VALUES (p_cp, 'field_updated', 'vat', to_jsonb(v_b), to_jsonb(v_a), 'НДС: ' || v_b || ' → ' || v_a || p_suffix, p_actor_role, p_actor_name);
  END IF;
END
$$;

-- ── 4. Запись ────────────────────────────────────────────────────────────────────────────────────────
-- Устойчивое время. Запись и отмена строят планы для наборов до 25 000 строк, а план зависит от статистики таблиц (свежая таблица без
-- ANALYZE и таблица после ANALYZE получают разные планы; ANALYZE на опустевшей таблице — «строк нет» — самый опасный случай). Поэтому:
-- параллельные планы выключены у обеих функций
-- (SET max_parallel_workers_per_gather = 0: параллельное соединение с хешем берёт до сотни МБ общей памяти и при малом /dev/shm
-- падает, а выбор параллельного плана от статистики зависит); запрос ссылок на добавленные записи (отмена, п. 5) идёт без
-- вложенных циклов — по таблице-ссылке один просмотр и хеш-соединение вместо просмотра на каждую запись; остальные запросы к
-- большим наборам — по индексу ключа в типе столбца (сравнение uuid с uuid, без приведения к тексту).
-- Блокировки строк при записи: SELECT … FOR NO KEY UPDATE (а затем сам UPDATE) не конфликтует с FOR KEY SHARE проверок внешних ключей
-- — пока идёт загрузка (до 120 с), другие пользователи могут добавлять строки со ссылкой на те же контрагентов и объекты.
-- Предел времени. Через шлюз вызов идёт под ролью authenticated, и osp_private.pre_request() (load-single-owner.sql) отдельной
-- командой до вызова ставит statement_timeout. Таймер вызова взводится в начале команды и по нему уже не меняется: SET
-- statement_timeout в определении функции его не продлевает (проверено), поэтому его у функций нет, а предел для записи и отмены
-- поднимает сама pre_request (п. 8). Замер 25 000 строк по каждому виду: tests/db/ref-exchange-db.test.mjs.
CREATE OR REPLACE FUNCTION public.ref_exchange_apply(p_kind text, p_file jsonb, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
  SET max_parallel_workers_per_gather = 0
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_spec jsonb;
  v_tbl text;
  v_keycol text;
  v_keytype text;
  v_name text;
  v_total integer;
  v_excluded integer;
  v_op_id uuid;
  v_prev public.ref_exchange_imports%ROWTYPE;
  v_file_unchanged integer := 0;
  v_import uuid;
  v_actor_name text;
  v_actor_role text;
  v_sup_import uuid;
  v_el jsonb;
  v_n integer;
  v_op text;
  v_id text;
  v_cur jsonb;
  v_new jsonb;
  v_chg jsonb;
  v_set jsonb;
  v_final jsonb;
  v_before jsonb;
  v_after jsonb;
  v_cols text;
  v_rcols text;
  v_oid uuid;
  v_tid uuid;
  v_dup integer;
  v_added integer := 0;
  v_updated integer := 0;
  v_unchanged integer := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501'; END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Загрузка справочников доступна только администратору' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('kp_rates', 'supply_rates', 'counterparties', 'objects') THEN
    RAISE EXCEPTION 'ref_exchange: неизвестный справочник' USING ERRCODE = '22023';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'ref_exchange: строки — массивом' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 25000 THEN
    RAISE EXCEPTION 'ref_exchange_limit: в файле % строк — за один раз не больше 25000', jsonb_array_length(p_rows) USING ERRCODE = '22023';
  END IF;
  IF p_file IS NULL OR jsonb_typeof(p_file) <> 'object' THEN
    RAISE EXCEPTION 'ref_exchange: описание файла — объектом' USING ERRCODE = '22023';
  END IF;
  v_name := nullif(btrim(CASE WHEN jsonb_typeof(p_file -> 'name') = 'string' THEN p_file ->> 'name' END), '');
  IF v_name IS NULL OR char_length(v_name) > 500 THEN
    RAISE EXCEPTION 'ref_exchange: имя файла — от 1 до 500 знаков' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_file -> 'rows_total') IS DISTINCT FROM 'number' OR (p_file ->> 'rows_total') !~ '^\d{1,9}$'
     OR jsonb_typeof(p_file -> 'excluded') IS DISTINCT FROM 'number' OR (p_file ->> 'excluded') !~ '^\d{1,9}$' THEN
    RAISE EXCEPTION 'ref_exchange: rows_total и excluded — целые числа' USING ERRCODE = '22023';
  END IF;
  v_total := (p_file ->> 'rows_total')::integer;
  v_excluded := (p_file ->> 'excluded')::integer;
  -- Строки файла без изменений в p_rows не присылаются: их число — в p_file.unchanged (необязательное, от 0 до rows_total).
  IF p_file ? 'unchanged' AND jsonb_typeof(p_file -> 'unchanged') <> 'null' THEN
    IF jsonb_typeof(p_file -> 'unchanged') <> 'number' OR (p_file ->> 'unchanged') !~ '^\d{1,9}$'
       OR (p_file ->> 'unchanged')::integer > v_total THEN
      RAISE EXCEPTION 'ref_exchange: unchanged — целое число от 0 до rows_total' USING ERRCODE = '22023';
    END IF;
    v_file_unchanged := (p_file ->> 'unchanged')::integer;
  END IF;
  -- Ключ операции (необязательный): запись с ним уже есть — прежний ответ, ничего не пишется.
  IF p_file ? 'operation_id' AND jsonb_typeof(p_file -> 'operation_id') <> 'null' THEN
    IF jsonb_typeof(p_file -> 'operation_id') <> 'string' OR NOT pg_input_is_valid(p_file ->> 'operation_id', 'uuid') THEN
      RAISE EXCEPTION 'ref_exchange: operation_id — uuid' USING ERRCODE = '22023';
    END IF;
    v_op_id := (p_file ->> 'operation_id')::uuid;
    SELECT * INTO v_prev FROM public.ref_exchange_imports i WHERE i.operation_id = v_op_id;
    IF FOUND THEN
      RETURN jsonb_build_object('import_id', v_prev.id, 'added', v_prev.added, 'updated', v_prev.updated, 'unchanged', v_prev.unchanged);
    END IF;
  END IF;

  v_spec := osp_private.rx_spec(p_kind);
  SELECT m.tbl, m.keycol, m.keytype INTO v_tbl, v_keycol, v_keytype FROM osp_private.rx_meta(p_kind) m;
  SELECT nullif(btrim(ur.full_name), ''), ur.role INTO v_actor_name, v_actor_role FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1;
  v_actor_name := coalesce(v_actor_name, nullif(auth.email(), ''), 'Администратор');
  v_actor_role := coalesce(v_actor_role, 'admin');

  -- Код записи не повторяется в файле: вторая такая строка — ошибка (иначе одна запись менялась бы дважды за одну загрузку).
  SELECT t.n INTO v_dup
    FROM (SELECT e.ordinality::integer AS n,
                 row_number() OVER (PARTITION BY osp_private.rx_key(v_keytype, e.value ->> 'id') ORDER BY e.ordinality) AS rn
            FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e
           WHERE jsonb_typeof(e.value) = 'object' AND e.value ->> 'op' = 'update'
             AND osp_private.rx_key(v_keytype, e.value ->> 'id') IS NOT NULL) t
   WHERE t.rn > 1 ORDER BY t.n LIMIT 1;
  IF v_dup IS NOT NULL THEN PERFORM osp_private.rx_fail(v_dup, 'код записи повторяется в файле'); END IF;

  INSERT INTO public.ref_exchange_imports (kind, file_name, rows_total, excluded, unchanged, created_by, created_by_name, operation_id)
  VALUES (p_kind, v_name, v_total, v_excluded, v_file_unchanged, v_uid, v_actor_name, v_op_id)
  ON CONFLICT (operation_id) WHERE operation_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_import;
  IF v_import IS NULL THEN
    -- Тот же ключ записал параллельный вызов (дождались его конца): отвечаем его итогом.
    SELECT * INTO v_prev FROM public.ref_exchange_imports i WHERE i.operation_id = v_op_id;
    RETURN jsonb_build_object('import_id', v_prev.id, 'added', v_prev.added, 'updated', v_prev.updated, 'unchanged', v_prev.unchanged);
  END IF;

  FOR v_el, v_n IN SELECT e.value, e.ordinality::integer FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e LOOP
    IF jsonb_typeof(v_el) <> 'object' THEN PERFORM osp_private.rx_fail(v_n, 'строка — объектом'); END IF;
    v_op := v_el ->> 'op';
    IF v_op = 'insert' THEN
      v_new := osp_private.rx_values(v_n, v_spec, v_el -> 'values', NULL, 'insert');
      IF p_kind = 'kp_rates' AND jsonb_typeof(v_new -> 'doc_url') = 'string' THEN
        v_new := v_new || '{"s3_document_id": null}'::jsonb;
      END IF;
      IF p_kind = 'counterparties' AND (v_new -> 'vat_exempt') = 'true'::jsonb AND jsonb_typeof(v_new -> 'vat_rate') = 'number' THEN
        PERFORM osp_private.rx_fail(v_n, 'НДС: нельзя указать и ставку, и «Без НДС»');
      END IF;
      v_set := v_new;
      IF p_kind = 'supply_rates' THEN
        IF v_sup_import IS NULL THEN
          INSERT INTO public.supply_registry_imports (file_name, options)
          VALUES (left(v_name, 500), jsonb_build_object('exchange', v_import)) RETURNING id INTO v_sup_import;
        END IF;
        v_oid := CASE WHEN jsonb_typeof(v_new -> 'object_id') = 'string' THEN (v_new ->> 'object_id')::uuid END;
        v_tid := CASE WHEN jsonb_typeof(v_new -> 'tender_id') = 'string' THEN (v_new ->> 'tender_id')::uuid END;
        v_set := v_set || jsonb_build_object('import_id', v_sup_import,
                                             'object_name', (SELECT o.name FROM public.objects o WHERE o.id = v_oid),
                                             'tender_desc', (SELECT t.work_description FROM public.tenders t WHERE t.id = v_tid));
      END IF;
      SELECT string_agg(format('%I', k), ', ' ORDER BY k), string_agg(format('r.%I', k), ', ' ORDER BY k)
        INTO v_cols, v_rcols FROM jsonb_object_keys(v_set) k;
      EXECUTE format('INSERT INTO %s AS t (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1) AS r WHERE true%s RETURNING to_jsonb(t)',
                     v_tbl, v_cols, v_rcols, v_tbl, CASE WHEN p_kind = 'supply_rates' THEN ' ON CONFLICT DO NOTHING' ELSE '' END)
        INTO v_after USING v_set;
      IF v_after IS NULL THEN
        PERFORM osp_private.rx_fail(v_n, 'такая расценка уже есть в реестре или повторяется в файле');
      END IF;
      INSERT INTO osp_private.ref_exchange_rows (import_id, row_n, kind, row_id, action, before, after)
      VALUES (v_import, v_n, p_kind, v_after ->> v_keycol, 'insert', NULL, osp_private.rx_snap(v_spec, v_after));
      IF p_kind = 'counterparties' THEN
        INSERT INTO public.counterparty_audit_log (counterparty_id, event_type, description, changed_by_role, changed_by_name)
        VALUES ((v_after ->> 'id')::uuid, 'imported', 'Загружен из Excel: ' || v_name, v_actor_role, v_actor_name);
      END IF;
      v_added := v_added + 1;

    ELSIF v_op = 'update' THEN
      v_id := osp_private.rx_key(v_keytype, v_el ->> 'id');
      IF v_id IS NULL THEN
        PERFORM osp_private.rx_fail(v_n, 'запись с таким кодом не найдена');
      END IF;
      EXECUTE format('SELECT to_jsonb(t) FROM %s t WHERE t.%I = $1::%s FOR NO KEY UPDATE', v_tbl, v_keycol, v_keytype) INTO v_cur USING v_id;
      IF v_cur IS NULL THEN PERFORM osp_private.rx_fail(v_n, 'запись с таким кодом не найдена'); END IF;
      IF p_kind = 'counterparties' AND (v_cur ->> 'deleted_at') IS NOT NULL THEN
        PERFORM osp_private.rx_fail(v_n, 'контрагент удалён (находится в «Удалённых»)');
      END IF;
      IF NOT osp_private.rx_expect_ok(v_n, v_spec, v_el -> 'expect', v_cur) THEN
        RAISE EXCEPTION 'ref_exchange_stale: %: запись изменена после проверки', v_id USING ERRCODE = '40001';
      END IF;
      v_new := osp_private.rx_values(v_n, v_spec, v_el -> 'values', v_cur, 'update');
      IF p_kind = 'kp_rates' AND jsonb_typeof(v_new -> 'doc_url') = 'string' THEN
        v_new := v_new || '{"s3_document_id": null}'::jsonb;
      END IF;
      -- Изменилось после нормализации: новое значение против текущего, оба нормализованные одним правилом.
      SELECT coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb) INTO v_chg
        FROM jsonb_each(v_new) k WHERE osp_private.rx_norm(v_spec -> k.key, v_cur -> k.key) IS DISTINCT FROM k.value;
      IF v_chg = '{}'::jsonb THEN
        v_unchanged := v_unchanged + 1;
        CONTINUE;
      END IF;
      v_final := v_cur || v_chg;
      IF p_kind = 'counterparties' AND (v_final -> 'vat_exempt') = 'true'::jsonb AND jsonb_typeof(v_final -> 'vat_rate') = 'number' THEN
        PERFORM osp_private.rx_fail(v_n, 'НДС: нельзя указать и ставку, и «Без НДС»');
      END IF;
      v_set := v_chg;
      IF p_kind = 'supply_rates' THEN
        -- Точный повтор другой строки реестра (уникальный индекс supply_registry_rates_uniq) — ошибка строки, а не всего файла.
        IF EXISTS (SELECT 1 FROM osp_private.supply_registry_rates o
                    WHERE o.id <> (v_cur ->> 'id')::uuid
                      AND public.kp_norm_name(o.item_name) = public.kp_norm_name(v_final ->> 'item_name')
                      AND public.kp_norm_unit(o.unit) = public.kp_norm_unit(v_final ->> 'unit')
                      AND o.price = (v_final ->> 'price')::numeric AND o.rate_date = (v_final ->> 'rate_date')::date
                      AND coalesce(o.object_id::text, lower(btrim(coalesce(o.object_label, ''))))
                          = coalesce(v_final ->> 'object_id', lower(btrim(coalesce(v_final ->> 'object_label', ''))))
                      AND lower(btrim(o.source_name)) = lower(btrim(v_final ->> 'source_name'))) THEN
          PERFORM osp_private.rx_fail(v_n, 'такая расценка уже есть в реестре');
        END IF;
        v_oid := CASE WHEN jsonb_typeof(v_final -> 'object_id') = 'string' THEN (v_final ->> 'object_id')::uuid END;
        v_tid := CASE WHEN jsonb_typeof(v_final -> 'tender_id') = 'string' THEN (v_final ->> 'tender_id')::uuid END;
        v_set := v_set || jsonb_build_object('object_name', (SELECT o.name FROM public.objects o WHERE o.id = v_oid),
                                             'tender_desc', (SELECT t.work_description FROM public.tenders t WHERE t.id = v_tid));
      END IF;
      v_before := osp_private.rx_snap(v_spec, v_cur);
      SELECT string_agg(format('%I', k), ', ' ORDER BY k), string_agg(format('r.%I', k), ', ' ORDER BY k)
        INTO v_cols, v_rcols FROM jsonb_object_keys(v_set) k;
      EXECUTE format('UPDATE %s AS t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%s, $1) AS r) WHERE t.%I = $2::%s RETURNING to_jsonb(t)',
                     v_tbl, v_cols, v_rcols, v_tbl, v_keycol, v_keytype) INTO v_after USING v_set, v_id;
      INSERT INTO osp_private.ref_exchange_rows (import_id, row_n, kind, row_id, action, before, after)
      VALUES (v_import, v_n, p_kind, v_id, 'update', v_before, osp_private.rx_snap(v_spec, v_after));
      IF p_kind = 'counterparties' THEN
        PERFORM osp_private.rx_cp_log(v_id::uuid, v_before, osp_private.rx_snap(v_spec, v_after), v_actor_name, v_actor_role, '');
      END IF;
      v_updated := v_updated + 1;

    ELSE
      PERFORM osp_private.rx_fail(v_n, 'op — insert или update');
    END IF;
  END LOOP;

  -- Без изменений: присланные клиентом (p_file.unchanged) и строки обновления, которые после нормализации ничего не меняют.
  v_unchanged := v_unchanged + v_file_unchanged;
  UPDATE public.ref_exchange_imports SET added = v_added, updated = v_updated, unchanged = v_unchanged WHERE id = v_import;
  RETURN jsonb_build_object('import_id', v_import, 'added', v_added, 'updated', v_updated, 'unchanged', v_unchanged);
END
$$;
COMMENT ON FUNCTION public.ref_exchange_apply(text, jsonb, jsonb) IS
  'Обмен справочников: запись загрузки одной транзакцией (администратор, не больше 25000 строк); любая ошибка откатывает файл';
-- osp:allow rpc ref_exchange_apply authenticated

-- ── 5. Отмена ────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ref_exchange_revert(p_import uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
  SET max_parallel_workers_per_gather = 0
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_imp public.ref_exchange_imports%ROWTYPE;
  v_spec jsonb;
  v_tbl text;
  v_keycol text;
  v_keytype text;
  v_actor_name text;
  v_actor_role text;
  v_ins_ids text[];
  v_upd_ids text[];
  v_parts text[] := ARRAY[]::text[];
  v_nokey text[] := ARRAY[]::text[];
  v_late jsonb := '{}'::jsonb;
  v_hits jsonb := '{}'::jsonb;
  v_fk record;
  v_q text;
  v_row record;
  v_cur jsonb;
  v_reasons text[];
  v_conf jsonb := '[]'::jsonb;
  v_nconf integer := 0;
  v_first_omitted text;
  v_diff jsonb;
  v_set jsonb;
  v_cols text;
  v_rcols text;
  v_oid uuid;
  v_tid uuid;
  v_ref text;
  v_nl text;
  v_removed integer := 0;
  v_restored integer := 0;
  v_gone integer := 0;
  v_cur_id text;
  v_ok boolean;
  v_cname text;
  v_detail text;
  -- Строки загрузки с текущей записью (cur — NULL, если записи нет). Текущая запись — подзапросом по ключу на каждую строку (LATERAL … OFFSET 0 не
  -- даёт планировщику слить его в соединение), а ключ приводится к типу столбца в подзапросе строк загрузки, а не в условии запроса к таблице.
  -- Причина: правила по строкам (FORCE RLS) обязывают проверять свои условия раньше пользовательских, и пользовательское условие с
  -- приведением типа (text → uuid не герметично, leakproof) не может стать условием индекса: при устаревшей статистике («в таблице
  -- одна строка») планировщик выбирал просмотр всей таблицы на каждую из 25 000 строк — отмена шла 90 с вместо 7. Условие
  -- «ключ = значение того же типа» — герметичное, идёт по индексу при любой статистике.
  v_sel constant text := 'SELECT j.row_n, j.row_id, j.action, j.before, j.after, c.cur FROM '
                         || '(SELECT x.row_n, x.row_id, x.action, x.before, x.after, x.row_id::%3$s AS rid FROM osp_private.ref_exchange_rows x WHERE x.import_id = $1 OFFSET 0) j '
                         || 'LEFT JOIN LATERAL (SELECT to_jsonb(t) AS cur FROM %1$s t WHERE t.%2$I = j.rid OFFSET 0) c ON true ORDER BY j.row_n %4$s';
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501'; END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Отмена загрузки доступна только администратору' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_imp FROM public.ref_exchange_imports WHERE id = p_import FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ref_exchange: загрузка не найдена' USING ERRCODE = 'P0002'; END IF;
  IF v_imp.status <> 'applied' THEN RAISE EXCEPTION 'ref_exchange: загрузка уже отменена' USING ERRCODE = '55000'; END IF;

  v_spec := osp_private.rx_spec(v_imp.kind);
  SELECT m.tbl, m.keycol, m.keytype INTO v_tbl, v_keycol, v_keytype FROM osp_private.rx_meta(v_imp.kind) m;
  SELECT nullif(btrim(ur.full_name), ''), ur.role INTO v_actor_name, v_actor_role FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1;
  v_actor_name := coalesce(v_actor_name, nullif(auth.email(), ''), 'Администратор');
  v_actor_role := coalesce(v_actor_role, 'admin');

  SELECT coalesce(array_agg(j.row_id) FILTER (WHERE j.action = 'insert'), ARRAY[]::text[]),
         coalesce(array_agg(j.row_id) FILTER (WHERE j.action = 'update'), ARRAY[]::text[])
    INTO v_ins_ids, v_upd_ids FROM osp_private.ref_exchange_rows j WHERE j.import_id = p_import;

  -- Строки блокируются до проверки (в порядке кода): после проверки их уже никто не изменит до конца отмены. Добавленные, которые
  -- будут удалены, — FOR UPDATE; изменённые — FOR NO KEY UPDATE: он не конфликтует с FOR KEY SHARE проверок внешних ключей, и пока
  -- отмена идёт (до 120 с), другие пользователи могут добавлять строки со ссылкой на эти записи.
  IF cardinality(v_upd_ids) > 0 THEN
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %s t WHERE t.%I = ANY ($1::%s[]) ORDER BY t.%I FOR NO KEY UPDATE) x', v_tbl, v_keycol, v_keytype, v_keycol)
      USING v_upd_ids;
  END IF;
  IF cardinality(v_ins_ids) > 0 THEN
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %s t WHERE t.%I = ANY ($1::%s[]) ORDER BY t.%I FOR UPDATE) x', v_tbl, v_keycol, v_keytype, v_keycol)
      USING v_ins_ids;
  END IF;

  -- Ссылки на добавленные записи. По внешним ключам из каталога базы: любое ON DELETE (почти все — CASCADE и SET NULL, и удаление
  -- молча снесло бы расценки, победителей, КП, графики), многостолбцовые тоже; запросом на ключ, = ANY(коды). Своя история
  -- контрагента (counterparty_audit_log) не считается — она удаляется вместе с записью.
  IF cardinality(v_ins_ids) > 0 THEN
    FOR v_fk IN
      SELECT c.conrelid::regclass::text AS refing, (SELECT relname FROM pg_class WHERE oid = c.conrelid)::text AS label,
             (SELECT string_agg(format('s.%I = t.%I', a1.attname, a2.attname), ' AND ' ORDER BY k.ord)
                FROM unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(ck, fk, ord)
                JOIN pg_attribute a1 ON a1.attrelid = c.conrelid AND a1.attnum = k.ck
                JOIN pg_attribute a2 ON a2.attrelid = c.confrelid AND a2.attnum = k.fk) AS cond
        FROM pg_constraint c
       WHERE c.contype = 'f' AND c.confrelid = v_tbl::regclass
         AND c.conrelid IS DISTINCT FROM to_regclass('public.counterparty_audit_log')
    LOOP
      v_parts := v_parts || format('SELECT t.%1$I::text AS rid, %2$L AS what, count(*) AS n FROM %3$s t JOIN %4$s s ON %5$s WHERE t.%1$I = ANY ($1::%6$s[]) GROUP BY 1',
                                   v_keycol, v_fk.label, v_tbl, v_fk.refing, v_fk.cond, v_keytype);
    END LOOP;
    -- Ссылки без внешнего ключа: охват сотрудника (массив объектов и прежний одиночный объект), узлы Signal, файлы владельца.
    IF v_imp.kind = 'objects' THEN
      v_nokey := v_nokey || 'SELECT x::text AS rid, ''user_roles'' AS what, count(*) AS n FROM public.user_roles u, unnest(u.object_ids) AS x WHERE x = ANY ($1::uuid[]) GROUP BY 1'::text;
      IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.user_roles'::regclass AND attname = 'object_id' AND NOT attisdropped)
         AND NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
                          WHERE c.contype = 'f' AND c.conrelid = 'public.user_roles'::regclass AND a.attname = 'object_id') THEN
        v_nokey := v_nokey || 'SELECT u.object_id::text AS rid, ''user_roles'' AS what, count(*) AS n FROM public.user_roles u WHERE u.object_id = ANY ($1::uuid[]) GROUP BY 1'::text;
      END IF;
      IF to_regclass('osp_private.signal_nodes') IS NOT NULL THEN
        v_nokey := v_nokey || 'SELECT s.object_id::text AS rid, ''signal_nodes'' AS what, count(*) AS n FROM osp_private.signal_nodes s WHERE s.object_id = ANY ($1::uuid[]) GROUP BY 1'::text;
      END IF;
    END IF;
    v_ref := CASE v_imp.kind WHEN 'objects' THEN 'object' WHEN 'counterparties' THEN 'counterparty' WHEN 'kp_rates' THEN 'general' END;
    IF v_ref IS NOT NULL THEN
      v_nokey := v_nokey || format('SELECT s.owner_id::text AS rid, ''s3_documents'' AS what, count(*) AS n FROM public.s3_documents s WHERE s.owner_type = %L AND s.owner_id = ANY ($1::uuid[]) GROUP BY 1', v_ref);
    END IF;
    v_parts := v_parts || v_nokey;
    IF cardinality(v_parts) > 0 THEN
      -- Без вложенных циклов (на этот запрос): при устаревшей статистике (запись «одна строка») планировщик выбрал бы просмотр
      -- таблицы-ссылки на каждую из 25 000 записей.
      v_nl := current_setting('enable_nestloop');
      PERFORM set_config('enable_nestloop', 'off', true);
      EXECUTE 'SELECT coalesce(jsonb_object_agg(g.rid, g.list), ''{}''::jsonb) FROM (SELECT u.rid, string_agg(u.what || '' '' || u.n, ''; '' ORDER BY u.what) AS list FROM ('
              || array_to_string(v_parts, ' UNION ALL ') || ') u GROUP BY u.rid) g' INTO v_hits USING v_ins_ids;
      PERFORM set_config('enable_nestloop', v_nl, true);
    END IF;
  END IF;

  -- Проверка всех строк до первого изменения.
  FOR v_row IN EXECUTE format(v_sel, v_tbl, v_keycol, v_keytype, 'ASC') USING p_import LOOP
    v_cur := v_row.cur;
    IF v_cur IS NULL THEN
      v_gone := v_gone + 1;   -- записи уже нет (удалили после загрузки): не конфликт, возвращать нечего
      CONTINUE;
    END IF;
    v_reasons := ARRAY[]::text[];
    IF v_imp.kind = 'counterparties' AND (v_cur ->> 'deleted_at') IS NOT NULL THEN
      v_reasons := v_reasons || 'контрагент перенесён в «Удалённые» после загрузки'::text;
    END IF;
    IF osp_private.rx_snap(v_spec, v_cur) IS DISTINCT FROM v_row.after THEN
      v_reasons := v_reasons || 'запись изменена после загрузки'::text;
    END IF;
    IF v_row.action = 'insert' THEN
      IF v_hits ? v_row.row_id THEN v_reasons := v_reasons || ('используется: ' || (v_hits ->> v_row.row_id)); END IF;
    ELSE
      -- Прежнее значение должно быть достижимо: ссылки указывают на живые записи, ключ СУ-10 не занят другой строкой.
      FOR v_ref IN SELECT k FROM jsonb_object_keys(v_row.before) k
                    WHERE v_row.before -> k IS DISTINCT FROM v_row.after -> k AND jsonb_typeof(v_row.before -> k) = 'string'
                      AND v_spec -> k ->> 't' = 'uuid' LOOP
        v_ok := CASE v_ref
                  WHEN 'object_id' THEN EXISTS (SELECT 1 FROM public.objects x WHERE x.id = (v_row.before ->> v_ref)::uuid)
                  WHEN 'tender_id' THEN EXISTS (SELECT 1 FROM public.tenders x WHERE x.id = (v_row.before ->> v_ref)::uuid)
                  WHEN 'counterparty_id' THEN EXISTS (SELECT 1 FROM public.counterparties x WHERE x.id = (v_row.before ->> v_ref)::uuid)
                  WHEN 's3_document_id' THEN EXISTS (SELECT 1 FROM public.s3_documents x WHERE x.id = (v_row.before ->> v_ref)::uuid)
                  ELSE true END;
        IF NOT v_ok THEN
          v_reasons := v_reasons || (CASE v_ref WHEN 'object_id' THEN 'прежний объект удалён' WHEN 'tender_id' THEN 'прежний тендер удалён'
                                      WHEN 'counterparty_id' THEN 'прежний подрядчик удалён' ELSE 'файл документа удалён' END)::text;
        END IF;
      END LOOP;
      IF v_imp.kind = 'supply_rates' THEN
        IF EXISTS (SELECT 1 FROM osp_private.supply_registry_rates o
                    WHERE o.id <> (v_cur ->> 'id')::uuid
                      -- строки этой же загрузки в счёт не идут (их ключи освободятся при отмене): по ключу журнала, а не просмотром массива из 25 000 кодов
                      AND NOT EXISTS (SELECT 1 FROM osp_private.ref_exchange_rows jj WHERE jj.import_id = p_import AND jj.row_id = o.reg_id)
                      AND public.kp_norm_name(o.item_name) = public.kp_norm_name(v_row.before ->> 'item_name')
                      AND public.kp_norm_unit(o.unit) = public.kp_norm_unit(v_row.before ->> 'unit')
                      AND o.price = (v_row.before ->> 'price')::numeric AND o.rate_date = (v_row.before ->> 'rate_date')::date
                      AND coalesce(o.object_id::text, lower(btrim(coalesce(o.object_label, ''))))
                          = coalesce(v_row.before ->> 'object_id', lower(btrim(coalesce(v_row.before ->> 'object_label', ''))))
                      AND lower(btrim(o.source_name)) = lower(btrim(v_row.before ->> 'source_name'))) THEN
          v_reasons := v_reasons || 'прежнее значение занято другой строкой реестра'::text;
        END IF;
      END IF;
    END IF;
    IF cardinality(v_reasons) > 0 THEN
      v_nconf := v_nconf + 1;
      IF v_nconf <= 1000 THEN
        v_conf := v_conf || jsonb_build_object('row_id', v_row.row_id, 'reason', array_to_string(v_reasons, '; '));
      ELSIF v_first_omitted IS NULL THEN
        v_first_omitted := v_row.row_id;
      END IF;
    END IF;
  END LOOP;
  IF v_nconf > 0 THEN
    IF v_first_omitted IS NOT NULL THEN
      v_conf := v_conf || jsonb_build_object('row_id', v_first_omitted, 'reason', format('и ещё %s записей с конфликтами (список обрезан)', v_nconf - 1000));
    END IF;
    RETURN jsonb_build_object('ok', false, 'conflicts', v_conf, 'total', v_nconf);
  END IF;

  -- Изменения. Ограничения, невидимые проверке (в том числе связь организации СУ-10 с контрагентом), откатывают блок целиком:
  -- ответ тот же — перечень причин, без изменений.
  BEGIN
    FOR v_row IN EXECUTE format(v_sel, v_tbl, v_keycol, v_keytype, 'DESC') USING p_import LOOP
      CONTINUE WHEN v_row.cur IS NULL OR v_row.action <> 'insert';
      v_cur_id := v_row.row_id;
      EXECUTE format('DELETE FROM %s WHERE %I = $1::%s', v_tbl, v_keycol, v_keytype) USING v_row.row_id;
      v_removed := v_removed + 1;
    END LOOP;
    -- Ссылки без внешнего ключа проверены до изменений; файл или охват сотрудника могли появиться за время отмены (база их не держит).
    -- После удалений поиск повторяется — только по этой части и по кодам добавленных записей; нашлись — своё исключение, блок
    -- откатывается целиком, ответ тот же: перечень записей без изменений.
    IF cardinality(v_nokey) > 0 AND cardinality(v_ins_ids) > 0 THEN
      EXECUTE 'SELECT coalesce(jsonb_object_agg(g.rid, g.list), ''{}''::jsonb) FROM (SELECT u.rid, string_agg(u.what || '' '' || u.n, ''; '' ORDER BY u.what) AS list FROM ('
              || array_to_string(v_nokey, ' UNION ALL ') || ') u GROUP BY u.rid) g' INTO v_late USING v_ins_ids;
      IF v_late <> '{}'::jsonb THEN
        RAISE EXCEPTION 'ref_exchange: на добавленные записи появились ссылки во время отмены' USING ERRCODE = 'RX409';
      END IF;
    END IF;
    -- Изменённые возвращаются в обратном порядке строк файла: цепочку правок (строка заняла ключ, который освободила предыдущая)
    -- откатывать надо с конца.
    FOR v_row IN EXECUTE format(v_sel, v_tbl, v_keycol, v_keytype, 'DESC') USING p_import LOOP
      CONTINUE WHEN v_row.cur IS NULL OR v_row.action <> 'update';
      v_cur_id := v_row.row_id;
      SELECT jsonb_object_agg(k, v_row.before -> k) INTO v_diff
        FROM jsonb_object_keys(v_row.before) k WHERE v_row.before -> k IS DISTINCT FROM v_row.after -> k;
      v_set := coalesce(v_diff, '{}'::jsonb);
      IF v_imp.kind = 'supply_rates' THEN
        v_oid := CASE WHEN jsonb_typeof(v_row.before -> 'object_id') = 'string' THEN (v_row.before ->> 'object_id')::uuid END;
        v_tid := CASE WHEN jsonb_typeof(v_row.before -> 'tender_id') = 'string' THEN (v_row.before ->> 'tender_id')::uuid END;
        v_set := v_set || jsonb_build_object('object_name', (SELECT o.name FROM public.objects o WHERE o.id = v_oid),
                                             'tender_desc', (SELECT t.work_description FROM public.tenders t WHERE t.id = v_tid));
      END IF;
      SELECT string_agg(format('%I', k), ', ' ORDER BY k), string_agg(format('r.%I', k), ', ' ORDER BY k)
        INTO v_cols, v_rcols FROM jsonb_object_keys(v_set) k;
      EXECUTE format('UPDATE %s AS t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%s, $1) AS r) WHERE t.%I = $2::%s',
                     v_tbl, v_cols, v_rcols, v_tbl, v_keycol, v_keytype) USING v_set, v_row.row_id;
      IF v_imp.kind = 'counterparties' THEN
        PERFORM osp_private.rx_cp_log(v_row.row_id::uuid, v_row.after, v_row.before, v_actor_name, v_actor_role, ' (отмена загрузки)');
      END IF;
      v_restored := v_restored + 1;
    END LOOP;
  EXCEPTION WHEN foreign_key_violation OR unique_violation OR SQLSTATE 'RX409' THEN
    IF SQLSTATE = 'RX409' THEN
      SELECT count(*) INTO v_nconf FROM jsonb_object_keys(v_late);
      RETURN jsonb_build_object('ok', false, 'total', v_nconf, 'conflicts', (
        SELECT coalesce(jsonb_agg(jsonb_build_object('row_id', e.key, 'reason', 'используется: ' || e.value || ' (появилось во время отмены)') ORDER BY e.key), '[]'::jsonb)
          FROM (SELECT l.key, l.value FROM jsonb_each_text(v_late) l ORDER BY l.key LIMIT 1000) e));
    END IF;
    GET STACKED DIAGNOSTICS v_cname = CONSTRAINT_NAME, v_detail = PG_EXCEPTION_DETAIL;
    RETURN jsonb_build_object('ok', false, 'total', 1, 'conflicts', jsonb_build_array(jsonb_build_object('row_id', v_cur_id, 'reason',
      CASE WHEN v_cname = 'org_links_counterparty_fkey'
           THEN 'контрагент связан с организацией СУ-10: снимите связь во вкладке «Организации СУ-10» и повторите отмену'
           WHEN SQLSTATE = '23503' THEN 'на запись есть ссылка (ограничение ' || coalesce(v_cname, 'базы') || ')'
           ELSE 'прежнее значение занято другой записью (ограничение ' || coalesce(v_cname, 'базы') || ')' END)));
  END;

  UPDATE public.ref_exchange_imports
     SET status = 'reverted', reverted_by = v_uid, reverted_by_name = v_actor_name, reverted_at = now()
   WHERE id = p_import;
  -- Загрузка СУ-10, созданная обменом, опустела — убрать её из «прежних загрузок» вкладки.
  IF v_imp.kind = 'supply_rates' THEN
    DELETE FROM public.supply_registry_imports i
     WHERE i.options ->> 'exchange' = p_import::text
       AND NOT EXISTS (SELECT 1 FROM osp_private.supply_registry_rates r WHERE r.import_id = i.id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'removed', v_removed, 'restored', v_restored, 'already_gone', v_gone);
END
$$;
COMMENT ON FUNCTION public.ref_exchange_revert(uuid) IS
  'Обмен справочников: отмена загрузки целиком (добавленные удаляются, изменённые возвращаются); конфликты — перечнем, без изменений';
-- osp:allow rpc ref_exchange_revert authenticated

-- ── 6. Файл книги ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ref_exchange_attach_file(p_import uuid, p_doc uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_imp public.ref_exchange_imports%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501'; END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Файл к загрузке справочника привязывает только администратор' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_imp FROM public.ref_exchange_imports WHERE id = p_import FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ref_exchange: загрузка не найдена' USING ERRCODE = 'P0002'; END IF;
  IF v_imp.s3_document_id IS NOT NULL THEN
    RAISE EXCEPTION 'ref_exchange: к загрузке уже привязан файл' USING ERRCODE = '55000';
  END IF;
  IF p_doc IS NULL OR NOT EXISTS (SELECT 1 FROM public.s3_documents d
                                   WHERE d.id = p_doc AND d.owner_type = 'general' AND d.owner_id = p_import
                                     AND d.doc_category = 'ref_exchange') THEN
    RAISE EXCEPTION 'ref_exchange: файл не относится к этой загрузке' USING ERRCODE = '22023';
  END IF;
  UPDATE public.ref_exchange_imports SET s3_document_id = p_doc WHERE id = p_import;
END
$$;
COMMENT ON FUNCTION public.ref_exchange_attach_file(uuid, uuid) IS
  'Обмен справочников: привязка загруженной книги (s3_documents: general, владелец — загрузка, категория ref_exchange) к журналу; только пустая привязка';
-- osp:allow rpc ref_exchange_attach_file authenticated

-- ── 7. Чтение файла книги — только администратору ────────────────────────────────────────────────────
-- Правило portal_employee_all строк s3_documents (20270120, п. 3) для общих файлов с незнакомой категорией отвечает «да» (ELSE true).
-- Ветка 'ref_exchange' — только администратору, перед веткой kp_manual_rate. Правило пересобирается из текущего текста: опорный
-- фрагмент должен встретиться ровно один раз, иначе ошибка и ничего не меняется. Прежний текст — в policy_backup_20270316.
CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270316 (
  table_name text NOT NULL,
  policy_name text NOT NULL,
  qual text,
  with_check text,
  PRIMARY KEY (table_name, policy_name)
);
ALTER TABLE osp_private.policy_backup_20270316 ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.policy_backup_20270316 FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.policy_backup_20270316;
CREATE POLICY osp_internal ON osp_private.policy_backup_20270316 FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

DO $ref_s3$
DECLARE
  v_qual text;
  v_check text;
  -- Опорный фрагмент и ветка ищутся с любыми пробелами и переводами строк между словами (так pg_get_expr печатает длинные CASE);
  -- текст правила при замене не пересобирается — вставляется ровно одна ветка.
  v_anchor constant text := $a$(WHEN\s+'kp_manual_rate'::text\s+THEN)$a$;
  v_have constant text := $h$WHEN\s+'ref_exchange'::text\s+THEN$h$;
  v_found integer;
BEGIN
  SELECT p.qual, p.with_check INTO v_qual, v_check FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 's3_documents' AND p.policyname = 'portal_employee_all';
  IF NOT FOUND OR v_qual IS NULL THEN RAISE EXCEPTION 's3_documents: нет правила portal_employee_all'; END IF;
  IF v_qual ~ v_have THEN RETURN; END IF;   -- ветка уже есть
  SELECT count(*) INTO v_found FROM regexp_matches(v_qual, v_anchor, 'g');
  IF v_found <> 1 THEN
    RAISE EXCEPTION 's3_documents: в правиле portal_employee_all опорный фрагмент встречается % раз (нужен один) — правило не изменено', v_found;
  END IF;
  INSERT INTO osp_private.policy_backup_20270316 (table_name, policy_name, qual, with_check)
  VALUES ('s3_documents', 'portal_employee_all', v_qual, v_check) ON CONFLICT (table_name, policy_name) DO NOTHING;
  EXECUTE format('ALTER POLICY portal_employee_all ON public.s3_documents USING (%s)',
                 regexp_replace(v_qual, v_anchor, $r$WHEN 'ref_exchange'::text THEN ( SELECT public.is_admin() AS is_admin) \1$r$));
END
$ref_s3$;

-- ── 8. Предел времени записи и отмены — 120 с ────────────────────────────────────────────────────────
-- Решение владельца 09.12.2026: «поднять до 120 с только для функций обмена». Запись и отмена 25 000 строк контрагентов не
-- укладываются в 30 с роли authenticated (замер: tests/db/ref-exchange-db.test.mjs), цены СУ-10 и объекты — на грани.
-- osp_private.pre_request() — начало каждого запроса PostgREST (db-pre-request, load-single-owner.sql): прежнее тело без изменений
-- по смыслу (UTC, application_name osp-postgrest, проверка роли и идентификатора, 3 с анониму, 30 с вошедшему, 120 с служебным),
-- кроме одного: вошедшему на путях /rpc/ref_exchange_apply и /rpc/ref_exchange_revert — 120 с. Путь берётся из request.path, который
-- PostgREST v16.7 ставит перед pre-request (проверено на образе из deploy/docker/postgrest.image: «/rpc/<функция>», без параметров
-- запроса); на любом другом пути (в том числе записанном иначе: со слэшем на конце, другим регистром) остаётся 30 с. Предел шлюза
-- osp-api — 125 с, так что отказ базы приходит раньше. Выбор предела по роли и пути вынесен в чистую osp_private.rx_timeout():
-- проверка миграции вызывает её, не трогая настройки своей транзакции. Прежнее тело pre_request сохранено в
-- osp_private.policy_backup_20270316 (table_name 'osp_private.pre_request()'), откат возвращает его до удаления помощника.
CREATE OR REPLACE FUNCTION osp_private.rx_timeout(p_role text, p_path text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
SELECT CASE p_role
  WHEN 'anon' THEN '3s'
  WHEN 'authenticated' THEN CASE WHEN p_path IN ('/rpc/ref_exchange_apply', '/rpc/ref_exchange_revert') THEN '120s' ELSE '30s' END
  ELSE '120s' END
$$;

DO $ref_pre$
DECLARE
  v_src text;
  -- Тело, которым загрузка (load-single-owner.sql) ставит pre_request, и тело этой миграции; сравнение — без учёта пробелов.
  v_old constant text := $o$
DECLARE
  v_role text := coalesce(auth.role(), '');
BEGIN
  PERFORM set_config('TimeZone', 'UTC', true), set_config('application_name', 'osp-postgrest', true);
  IF v_role NOT IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'запрос не от шлюза: в токене нет роли пользователя' USING ERRCODE = '42501';
  END IF;
  IF v_role = 'authenticated' AND auth.uid() IS NULL THEN
    RAISE EXCEPTION 'запрос не от шлюза: у вошедшего нет идентификатора' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('statement_timeout', CASE v_role WHEN 'anon' THEN '3s' WHEN 'authenticated' THEN '30s' ELSE '120s' END, true);
END $o$;
  v_new constant text := $n$
DECLARE
  v_role text := coalesce(auth.role(), '');
BEGIN
  PERFORM set_config('TimeZone', 'UTC', true), set_config('application_name', 'osp-postgrest', true);
  IF v_role NOT IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'запрос не от шлюза: в токене нет роли пользователя' USING ERRCODE = '42501';
  END IF;
  IF v_role = 'authenticated' AND auth.uid() IS NULL THEN
    RAISE EXCEPTION 'запрос не от шлюза: у вошедшего нет идентификатора' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('statement_timeout', osp_private.rx_timeout(v_role, current_setting('request.path', true)), true);
END $n$;
  v_norm text;
BEGIN
  IF to_regprocedure('osp_private.pre_request()') IS NULL THEN
    RAISE EXCEPTION 'osp_private.pre_request() нет: база загружена не инструментами переноса (load-single-owner.sql)';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = to_regprocedure('osp_private.pre_request()');
  v_norm := btrim(regexp_replace(v_src, '\s+', ' ', 'g'));
  IF v_norm NOT IN (btrim(regexp_replace(v_old, '\s+', ' ', 'g')), btrim(regexp_replace(v_new, '\s+', ' ', 'g'))) THEN
    RAISE EXCEPTION 'osp_private.pre_request(): тело отличается от того, что ставит загрузка базы (load-single-owner.sql) и эта миграция — функция не заменена; сверьте тело и повторите';
  END IF;
  -- Копия — только прежнего тела и только при первом применении: на повторе (тело уже новое) она остаётся прежней.
  IF v_norm = btrim(regexp_replace(v_old, '\s+', ' ', 'g')) THEN
    INSERT INTO osp_private.policy_backup_20270316 (table_name, policy_name, qual)
    SELECT 'osp_private.pre_request()', 'function', pg_get_functiondef(to_regprocedure('osp_private.pre_request()'))
    ON CONFLICT (table_name, policy_name) DO NOTHING;
  END IF;
END
$ref_pre$;

CREATE OR REPLACE FUNCTION osp_private.pre_request() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_role text := coalesce(auth.role(), '');
BEGIN
  PERFORM set_config('TimeZone', 'UTC', true), set_config('application_name', 'osp-postgrest', true);
  IF v_role NOT IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'запрос не от шлюза: в токене нет роли пользователя' USING ERRCODE = '42501';
  END IF;
  IF v_role = 'authenticated' AND auth.uid() IS NULL THEN
    RAISE EXCEPTION 'запрос не от шлюза: у вошедшего нет идентификатора' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('statement_timeout', osp_private.rx_timeout(v_role, current_setting('request.path', true)), true);
END $$;
