-- Вкладка «ГПР» карточки объекта: график производства работ по ДГП и этапы подрядчиков (только база Яндекса; в
-- supabase/migrations ничего нет — решение владельца 2026-12-08). План — .local/gpr-plan-2026-12-08.md, этап 2.
--
-- Что хранится
--  • gpr_revisions — редакция графика ДГП объекта: действующая (одна на объект) или архивная. Заголовок и номер ДГП из файла,
--    основание («Первоначальное подписание» или ДС № N от …), документ-источник листов со слепком подписи и способом нумерации
--    листов (sheet_mode: «document» — страницы как в документе, «offset» — файл начинается со страницы first_page), формат
--    источника (md / prototype / xlsx), отпечаток содержимого, контрольные сроки ДГП (milestones), строки MD договора
--    (source_lines), перечень изменений (changes: что изменилось по ДС и правки источника), прежняя редакция.
--  • gpr_revision_sheets — листы подписанного приложения отдельными файлами (листы 139–143 прототипа): страница → файл объекта.
--  • gpr_rows — строки редакции. row_key — идентификатор строки в портале, сохраняется между редакциями; у редакции № 1 равен
--    идентификатору из файла, у новых строк следующих редакций — r<номер редакции>-<порядок>. source_id — идентификатор в файле.
--    Вид строки (kind) считает база: обе даты и окончание раньше начала — conflict; нет обеих — undated; ровно одна — milestone;
--    иначе period. «Требует уточнения» = conflict | undated. Даты хранятся как в документе.
--  • gpr_contracts — договор подряда в графике: договор из реестра (contracts, только dp этого объекта), слепок его номера, даты
--    и названия подрядчика, документ или файл-основание со слепком подписи, примечание, row_version.
--  • gpr_stages — этапы договора: наименование, начало, окончание (не раньше начала), row_key строки ДГП, порядок.
--
-- Права. Читает сотрудник с просмотром или правкой «Объектов» по объектам своего охвата (osp_object_scope, 20270120): правило
-- по строкам у каждой таблицы по её object_id. Подрядчик — ничего. Писать напрямую нельзя никому: правил INSERT, UPDATE и
-- DELETE нет, пишут только служебные функции пропуском (osp_private.bypass()). Через шлюз открыто чтение пяти таблиц и вызов
-- семи функций вошедшему (строки «-- osp:allow» в файле). Спискам подрядчика (allow-contractor.json, allow-self-contractor.json) ничего не выдано.
-- Номер и дату договора подряда и название подрядчика видит каждый с просмотром «Объектов» в охвате объекта, даже без права
-- «Договоры» (решение владельца 2026-12-08); других полей договора ГПР не отдаёт. Поэтому подпись основания-файла договора (basis_label)
-- нейтральная — «Файл договора»: имя файла договора читают только с правом «Договоры» (из s3_documents); для файла объекта и документа
-- карточки подпись — их название.
--
-- Ссылки. Все таблицы: object_id → objects ON DELETE CASCADE (объект удалили — график уходит с ним). Ссылки на документы
-- карточки, файлы, договоры и между редакциями — ON DELETE SET NULL: карточка сначала удаляет файлы, заменённый файл удаляет
-- после сохранения, договор можно удалить из реестра — график остаётся, подпись остаётся слепком. Существующие таблицы
-- (contracts, object_documents, s3_documents, objects) не меняются, триггеров на них нет.
--
-- Служебные функции (SECURITY DEFINER, отметка osp:internal; все — public.gpr_*, вызывает вошедший через шлюз). Общие проверки
-- каждой функции записи: вход (auth.uid()), роль токена authenticated, сотрудник (не подрядчик, не заблокирован), правка
-- «Объектов», объект в охвате; все принятые id принадлежат этому объекту; блокировка объекта pg_advisory_xact_lock — одновременные
-- загрузки и правки идут по очереди; ожидаемая редакция p_expected_revision (NULL — «графика ещё нет»).
--  • gpr_import(p_object, p_expected_revision, p_source, p_rows, p_map, p_basis, p_stages_seen) → jsonb — загрузка графика.
--  • gpr_revise(p_object, p_expected_revision, p_basis, p_changes) → jsonb — правка сроков выбранных строк по ДС.
--  • gpr_contract_save(p_object, p_id, p_expected_version, p_contract, p_stages) → jsonb — договор ГПР и его этапы.
--  • gpr_source_set(p_object, p_expected_revision, p_source) → jsonb — исправить источник листов без новой редакции.
--  • gpr_contract_delete(p_id, p_expected_version) → jsonb — удалить договор ГПР с этапами (реестр не трогает).
--  • gpr_contract_states(p_object) → table(gpr_contract_id, number, date, counterparty, state) — только чтение.
--  • gpr_delete(p_object, p_expected_revision) → jsonb — удалить график целиком.
--
-- Формы входа (даты — 'YYYY-MM-DD' или null)
--  • p_rows — массив 1–5000 строк: { source_id, parent_source_id|null, sort_no, pos_no, code, work_type, name, start, end,
--    sheet|null, md_line|null, md_text|null, name_clarified }. source_id уникален, родитель — другая строка массива, циклов нет.
--  • p_source — { title, contract_no, contract_date, basis_label, format: 'md'|'prototype'|'xlsx', source_document_id, sheet_mode,
--    first_page, sheets: [{page, s3_document_id}], milestones: [{no, label, date}], source_lines: {"<строка MD>": "<текст>"},
--    passport: {object_id, revision_id, fingerprint}|null }. Для gpr_source_set разбираются только source_document_id, sheet_mode,
--    first_page, sheets (если ключа sheets нет — листы не меняются) и необязательный target_revision_id (редакция, на листы которой
--    ссылаются строки действующей; по умолчанию действующая).
--  • p_map — { "<source_id>": "<прежний row_key>" }: каждый прежний ключ есть в действующей редакции и встречается один раз.
--  • p_basis — основание ДС: id документа object_documents этого объекта (JSON-строка uuid или { "document_id": "<uuid>" }): документ
--    типа additional_agreement с номером и датой либо приложение к такому документу.
--  • p_stages_seen — { count, changed_at }: число этапов и время последнего изменения договоров ГПР (max gpr_contracts.updated_at)
--    на момент предпросмотра. Не совпали при записи — отказ stages_changed.
--  • p_changes — [{ row_key, start, end }]; p_contract — { contract_id, basis_document_id, basis_s3_document_id, basis_note };
--    p_stages — [{ id?, name, start, end, row_key, sort }] (полный список этапов договора: остальные удаляются).
--
-- Отпечаток считает только база: sha256 (hex) текста jsonb-массива, по строке на каждую строку графика в порядке sort_no:
-- [порядковый номер, № п/п, код, вид работ, наименование, начало, окончание, порядковый номер родителя или 0]; пустые текстовые поля —
-- ''. Идентификаторы, листы, текст MD, признак уточнения в отпечаток не входят. Два отпечатка у редакции: fingerprint — записанных
-- строк (его же кладёт в паспорт выгрузки Excel браузер: он читает его из gpr_revisions) и source_fingerprint — набора из загруженного
-- файла (отличается, если при загрузке сохранилось уточнённое наименование). Набор, совпавший с любым из них у действующей редакции,
-- — gpr_import ничего не меняет и отвечает created = false, и это раньше любых требований к основанию.
--
-- Подпись основания (basis_label): у первой редакции — p_source.basis_label, а если его нет, «Первоначальное подписание»; у следующих —
-- «ДС № N от ДД.ММ.ГГГГ» по номеру и дате документа-основания (метку из файла база не берёт).
--
-- Порядок отказов gpr_import: вход и права, объект, паспорт Excel (объект, затем revision_id против действующей — stale_export), потом
-- ожидаемая редакция (stale_revision; это редакция, открытая на вкладке), состав и сведения, отпечаток (created = false), основание,
-- этапы коллег, сопоставление. Паспорт сверяется с объектом и при первой загрузке; revision_id — только если действующая редакция есть
-- (после gpr_delete выгрузка удалённой редакции законна для первой загрузки).
--
-- Новая редакция (gpr_import с действующей редакцией, содержимое другое; gpr_revise): прежняя уходит в архив, номер = наибольший + 1.
-- Сопоставленные строки сохраняют row_key; у gpr_import новые получают r<номер>-<порядок>. Excel: лист, строка MD, текст MD и
-- sheet_revision_id сопоставленных строк берутся из прежних (у новых листа нет). MD и прототип: всё из нового файла,
-- sheet_revision_id — новая редакция. Уточнённое наименование (name_clarified) сопоставленной строки сохраняется, если MD или
-- прототип принёс другой текст. Контрольные сроки и строки MD переносятся из прежней редакции, если в файле их нет.
--
-- Коды ошибок: RAISE EXCEPTION USING ERRCODE = <код>, MESSAGE = <ключ>, DETAIL = <текст для человека>, HINT = <подробность>.
--   Код   Ключ (MESSAGE)        Когда
--   GP403 forbidden             нет входа, роль токена не authenticated, подрядчик или заблокированный, нет права «Объекты»
--   GP403 contracts_forbidden   выбор или смена договора реестра без права «Договоры»
--   GP403 admin_only            gpr_delete: у графика больше одной редакции или есть договоры — только администратор
--   GP404 not_found             объект, договор ГПР или редакция не найдены либо вне охвата (без подробностей)
--   GP409 stale_revision        «График изменён другим сотрудником — обновите вкладку»
--   GP409 stale_export          Excel с паспортом: «Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново»
--   GP409 stages_changed        «Этапы изменены, проверьте сопоставление заново» (p_stages_seen не совпал)
--   GP409 basis_required        другое содержимое при действующей редакции без p_basis: «нужно основание ДС»
--   GP409 stale_contract        «Договор изменён другим сотрудником» (row_version)
--   GP409 contract_taken        договор реестра уже есть в графике объекта
--   GP409 no_graph              график ещё не добавлен (правка, договор, источник)
--   GP422 invalid               неверный ввод; HINT — что именно (rows_count, source_id:<№>, parent_cycle, map_duplicate, …)
--   GP422 foreign_id            документ, файл, ДС или договор не принадлежит этому объекту (HINT — какой)
--   GP422 basis_not_ds          документ-основание — не ДС и не приложение к ДС (например, приложение к ДГП)
--   GP422 basis_incomplete      у ДС нет номера или даты
--   GP422 contract_not_dp       выбран не договор подряда (record_type <> 'dp')
--   GP422 contract_deleted      выбранный договор помечен удалённым
--
-- Нужны 20261010 (osp_can, is_admin) и 20270120 (охват по объектам). Повтор безопасен. Проверка —
-- 20270313_object_gpr.check.sql, для прода — migration/backup/checks/20270313_object_gpr.sql, откат — migration/rollback/
-- 20270313_object_gpr_rollback.sql (функции и правила чтения убираются, данные графиков остаются).

DO $dep$
BEGIN
  IF to_regprocedure('public.osp_can(text, text)') IS NULL OR to_regprocedure('public.is_admin()') IS NULL THEN
    RAISE EXCEPTION 'Нет права раздела на сервере (osp_can, is_admin): нужна база с 20261010_r2ab_employee_only';
  END IF;
  IF to_regprocedure('public.osp_object_scope()') IS NULL OR to_regprocedure('public.psdc_object_in_scope(uuid)') IS NULL
     OR to_regprocedure('public.osp_contract_in_scope(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Нет охвата по объектам: сначала 20270120_object_scope_files';
  END IF;
  IF to_regprocedure('osp_private.bypass()') IS NULL OR to_regprocedure('osp_private.role_in(text[])') IS NULL
     OR to_regclass('osp_meta.policy_roles') IS NULL THEN
    RAISE EXCEPTION 'Нет закрытой схемы базы Яндекса (osp_private, osp_meta)';
  END IF;
  IF to_regclass('public.objects') IS NULL OR to_regclass('public.contracts') IS NULL OR to_regclass('public.counterparties') IS NULL
     OR to_regclass('public.object_documents') IS NULL OR to_regclass('public.s3_documents') IS NULL OR to_regclass('public.user_roles') IS NULL THEN
    RAISE EXCEPTION 'Нет таблиц объектов, договоров, контрагентов, документов объекта, файлов или ролей';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'contracts' AND column_name = 'record_type') THEN
    RAISE EXCEPTION 'У договоров нет record_type: нужна миграция ДС-заявок';
  END IF;
END
$dep$;

-- ── Таблицы ──────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.gpr_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 500),
  contract_no text CHECK (char_length(contract_no) <= 100),
  contract_date date,
  basis_label text NOT NULL DEFAULT '' CHECK (char_length(basis_label) <= 500),
  basis_document_id uuid REFERENCES public.object_documents(id) ON DELETE SET NULL,
  basis_number text CHECK (char_length(basis_number) <= 100),
  basis_date date,
  format text NOT NULL CHECK (format IN ('md', 'prototype', 'xlsx')),
  source_document_id uuid REFERENCES public.object_documents(id) ON DELETE SET NULL,
  source_label text CHECK (char_length(source_label) <= 500),
  source_number text CHECK (char_length(source_number) <= 100),
  source_date date,
  sheet_mode text NOT NULL DEFAULT 'document' CHECK (sheet_mode IN ('document', 'offset')),
  first_page integer CHECK (first_page BETWEEN 1 AND 100000),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  source_fingerprint text NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 5000),
  milestones jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(milestones) = 'array'),
  source_lines jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_lines) = 'object'),
  changes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(changes) = 'array'),
  replaced_revision_id uuid REFERENCES public.gpr_revisions(id) ON DELETE SET NULL,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gpr_revisions_object_no UNIQUE (object_id, revision_no),
  CONSTRAINT gpr_revisions_offset CHECK ((sheet_mode = 'offset') = (first_page IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS gpr_revisions_one_active ON public.gpr_revisions (object_id) WHERE status = 'active';
COMMENT ON TABLE public.gpr_revisions IS
  'Редакции графика ДГП объекта: одна действующая (status active), прежние — архив. Пишут только функции gpr_*';

CREATE TABLE IF NOT EXISTS public.gpr_revision_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES public.gpr_revisions(id) ON DELETE CASCADE,
  page integer NOT NULL CHECK (page BETWEEN 1 AND 100000),
  s3_document_id uuid REFERENCES public.s3_documents(id) ON DELETE SET NULL,
  file_name text CHECK (char_length(file_name) <= 500),
  CONSTRAINT gpr_revision_sheets_page UNIQUE (revision_id, page)
);
CREATE INDEX IF NOT EXISTS gpr_revision_sheets_object_idx ON public.gpr_revision_sheets (object_id);
COMMENT ON TABLE public.gpr_revision_sheets IS
  'Листы подписанного приложения отдельными файлами объекта: страница → файл. Файл удалили — ссылка обнуляется, имя остаётся';

CREATE TABLE IF NOT EXISTS public.gpr_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES public.gpr_revisions(id) ON DELETE CASCADE,
  row_key text NOT NULL CHECK (char_length(row_key) BETWEEN 1 AND 100),
  source_id text CHECK (char_length(source_id) <= 100),
  parent_key text CHECK (char_length(parent_key) <= 100),
  sort_no integer NOT NULL CHECK (sort_no > 0),
  pos_no text CHECK (char_length(pos_no) <= 50),
  code text CHECK (char_length(code) <= 100),
  work_type text CHECK (char_length(work_type) <= 300),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 1000),
  start_date date,
  end_date date,
  kind text NOT NULL CHECK (kind IN ('period', 'milestone', 'conflict', 'undated')),
  sheet integer CHECK (sheet BETWEEN 1 AND 100000),
  md_line integer CHECK (md_line > 0),
  md_text text CHECK (char_length(md_text) <= 4000),
  name_clarified boolean NOT NULL DEFAULT false,
  sheet_revision_id uuid REFERENCES public.gpr_revisions(id) ON DELETE SET NULL,
  changed_revision_id uuid REFERENCES public.gpr_revisions(id) ON DELETE SET NULL,
  CONSTRAINT gpr_rows_revision_key UNIQUE (revision_id, row_key),
  CONSTRAINT gpr_rows_revision_sort UNIQUE (revision_id, sort_no),
  CONSTRAINT gpr_rows_parent CHECK (parent_key IS DISTINCT FROM row_key),
  CONSTRAINT gpr_rows_kind CHECK (kind = CASE
    WHEN start_date IS NULL AND end_date IS NULL THEN 'undated'
    WHEN start_date IS NULL OR end_date IS NULL THEN 'milestone'
    WHEN end_date < start_date THEN 'conflict'
    ELSE 'period' END)
);
CREATE INDEX IF NOT EXISTS gpr_rows_object_idx ON public.gpr_rows (object_id);
-- Удаление редакции, объекта или документа идёт по связям: без этих индексов — полный просмотр таблицы строк.
CREATE INDEX IF NOT EXISTS gpr_rows_sheet_revision_idx ON public.gpr_rows (sheet_revision_id) WHERE sheet_revision_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS gpr_rows_changed_revision_idx ON public.gpr_rows (changed_revision_id) WHERE changed_revision_id IS NOT NULL;
COMMENT ON TABLE public.gpr_rows IS
  'Строки редакции графика ДГП. row_key сохраняется между редакциями; kind (period, milestone, conflict, undated) считает база';

CREATE TABLE IF NOT EXISTS public.gpr_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES public.contracts(id) ON DELETE SET NULL,
  counterparty_id uuid REFERENCES public.counterparties(id) ON DELETE SET NULL,
  contract_number text CHECK (char_length(contract_number) <= 100),
  contract_date date,
  counterparty_name text CHECK (char_length(counterparty_name) <= 300),
  basis_document_id uuid REFERENCES public.object_documents(id) ON DELETE SET NULL,
  basis_s3_document_id uuid REFERENCES public.s3_documents(id) ON DELETE SET NULL,
  basis_label text CHECK (char_length(basis_label) <= 500),
  basis_note text CHECK (char_length(basis_note) <= 2000),
  row_version integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gpr_contracts_object_contract UNIQUE (object_id, contract_id),
  CONSTRAINT gpr_contracts_basis CHECK (basis_document_id IS NULL OR basis_s3_document_id IS NULL)
);
CREATE INDEX IF NOT EXISTS gpr_contracts_object_idx ON public.gpr_contracts (object_id);
CREATE INDEX IF NOT EXISTS gpr_contracts_contract_idx ON public.gpr_contracts (contract_id) WHERE contract_id IS NOT NULL;
COMMENT ON TABLE public.gpr_contracts IS
  'Договор подряда в графике ДГП: договор реестра, слепок номера, даты и подрядчика, основание, row_version. Пишут только функции gpr_*';

CREATE TABLE IF NOT EXISTS public.gpr_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES public.objects(id) ON DELETE CASCADE,
  gpr_contract_id uuid NOT NULL REFERENCES public.gpr_contracts(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 500),
  start_date date NOT NULL,
  end_date date NOT NULL,
  row_key text NOT NULL CHECK (char_length(row_key) BETWEEN 1 AND 100),
  sort_no integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gpr_stages_dates CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS gpr_stages_object_idx ON public.gpr_stages (object_id);
CREATE INDEX IF NOT EXISTS gpr_stages_contract_idx ON public.gpr_stages (gpr_contract_id);
COMMENT ON TABLE public.gpr_stages IS
  'Этапы договора подряда в графике: сроки и строка ДГП (row_key). Строка пропала из действующей редакции — этап остаётся';

-- ── Помощники (закрытая схема; без пропуска не вызываются — их зовут только функции gpr_* ниже) ────────────
-- Ошибка со своим кодом: ключ в MESSAGE, текст для человека в DETAIL, подробность в HINT.
CREATE OR REPLACE FUNCTION osp_private.gpr_fail(p_code text, p_key text, p_hint text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_detail text := CASE p_key
    WHEN 'forbidden' THEN 'Нет доступа к графику ДГП этого объекта'
    WHEN 'contracts_forbidden' THEN 'Нет права «Договоры»: выбрать договор из реестра нельзя'
    WHEN 'admin_only' THEN 'Удалить график с несколькими редакциями или договорами подряда может только администратор'
    WHEN 'not_found' THEN 'Не найдено или вне вашего охвата объектов'
    WHEN 'stale_revision' THEN 'График изменён другим сотрудником — обновите вкладку'
    WHEN 'stale_export' THEN 'Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново'
    WHEN 'stages_changed' THEN 'Этапы изменены, проверьте сопоставление заново'
    WHEN 'basis_required' THEN 'Нужно основание: дополнительное соглашение к ДГП'
    WHEN 'stale_contract' THEN 'Договор изменён другим сотрудником'
    WHEN 'contract_taken' THEN 'Этот договор уже есть в графике объекта'
    WHEN 'no_graph' THEN 'График ДГП не добавлен'
    WHEN 'invalid' THEN 'Неверные данные'
    WHEN 'foreign_id' THEN 'Документ, файл или договор не относится к этому объекту'
    WHEN 'basis_not_ds' THEN 'Основанием может быть только дополнительное соглашение'
    WHEN 'basis_incomplete' THEN 'У дополнительного соглашения не указаны номер и дата'
    WHEN 'contract_not_dp' THEN 'Выбрать можно только договор подряда'
    WHEN 'contract_deleted' THEN 'Договор удалён из реестра'
    ELSE p_key END;
BEGIN
  IF p_hint IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_key, DETAIL = v_detail;
  END IF;
  RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_key, DETAIL = v_detail, HINT = p_hint;
END
$$;

-- Подпись вошедшего в слепках «кто»: ФИО, иначе почта.
CREATE OR REPLACE FUNCTION osp_private.gpr_actor_name() RETURNS text
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), ''))
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1
$$;

-- Вход, роль токена, сотрудник, право «Объекты» (правка или просмотр).
CREATE OR REPLACE FUNCTION osp_private.gpr_guard_user(p_edit boolean) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT osp_private.role_in('authenticated') THEN
    PERFORM osp_private.gpr_fail('GP403', 'forbidden', 'no_session');
  END IF;
  IF coalesce((SELECT ur.is_blocked FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1), false) THEN
    PERFORM osp_private.gpr_fail('GP403', 'forbidden', 'blocked');
  END IF;
  -- osp_can: подтверждённый сотрудник без организации, не подрядчик; администратор проходит всё.
  IF NOT (public.osp_can('objects', 'edit') OR (NOT p_edit AND public.osp_can('objects', 'view'))) THEN
    PERFORM osp_private.gpr_fail('GP403', 'forbidden', CASE WHEN p_edit THEN 'objects_edit' ELSE 'objects_view' END);
  END IF;
END
$$;

-- Объект существует и в охвате вошедшего (не нашёлся и вне охвата — одинаково: not_found).
CREATE OR REPLACE FUNCTION osp_private.gpr_guard_object(p_object uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_object IS NULL OR NOT EXISTS (SELECT 1 FROM public.objects o WHERE o.id = p_object)
     OR NOT public.psdc_object_in_scope(p_object) THEN
    PERFORM osp_private.gpr_fail('GP404', 'not_found', 'object');
  END IF;
END
$$;

-- Одновременные загрузки и правки одного объекта идут по очереди (до конца транзакции).
CREATE OR REPLACE FUNCTION osp_private.gpr_lock(p_object uuid) RETURNS void
  LANGUAGE sql
  SET search_path = public, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('gpr:' || p_object::text, 0)) $$;

-- Чтение значений из JSON. Любое отклонение — GP422 invalid; в HINT имя поля (и номер строки).
CREATE OR REPLACE FUNCTION osp_private.gpr_text(p_val jsonb, p_max integer, p_what text, p_n bigint DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v text;
BEGIN
  IF p_val IS NULL OR jsonb_typeof(p_val) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_val) NOT IN ('string', 'number') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нужен текст)');
  END IF;
  v := nullif(btrim(p_val #>> '{}', E' \t\r\n'), '');
  IF char_length(v) > p_max THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (длиннее ' || p_max || ')');
  END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.gpr_int(p_val jsonb, p_min integer, p_max integer, p_what text, p_n bigint DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v numeric;
BEGIN
  IF p_val IS NULL OR jsonb_typeof(p_val) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_val) NOT IN ('number', 'string') OR (p_val #>> '{}') !~ '^-?[0-9]{1,10}$' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нужно целое)');
  END IF;
  v := (p_val #>> '{}')::numeric;
  IF v < p_min OR v > p_max THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (вне ' || p_min || '…' || p_max || ')');
  END IF;
  RETURN v::integer;
END
$$;

-- Календарная дата 'YYYY-MM-DD' (2000…2100); пусто — NULL.
CREATE OR REPLACE FUNCTION osp_private.gpr_date(p_val jsonb, p_what text, p_n bigint DEFAULT NULL) RETURNS date
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v date;
  t text;
BEGIN
  IF p_val IS NULL OR jsonb_typeof(p_val) = 'null' THEN RETURN NULL; END IF;
  t := CASE WHEN jsonb_typeof(p_val) = 'string' THEN btrim(p_val #>> '{}') END;
  IF t = '' THEN RETURN NULL; END IF;
  IF t IS NULL OR t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нужна дата ГГГГ-ММ-ДД)');
  END IF;
  BEGIN
    v := t::date;
  EXCEPTION WHEN OTHERS THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нет такой даты)');
  END;
  IF v < DATE '2000-01-01' OR v > DATE '2100-12-31' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (год вне 2000…2100)');
  END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.gpr_uuid(p_val jsonb, p_what text, p_n bigint DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_val IS NULL OR jsonb_typeof(p_val) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_val) <> 'string' OR (p_val #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нужен uuid)');
  END IF;
  RETURN (p_val #>> '{}')::uuid;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.gpr_bool(p_val jsonb, p_what text, p_n bigint DEFAULT NULL) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_val IS NULL OR jsonb_typeof(p_val) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_val) <> 'boolean' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', p_what || coalesce(':' || p_n, '') || ' (нужно да или нет)');
  END IF;
  RETURN (p_val #>> '{}')::boolean;
END
$$;

-- Подпись документа карточки: название, № и дата.
CREATE OR REPLACE FUNCTION osp_private.gpr_doc_label(p_name text, p_number text, p_date date) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT left(btrim(coalesce(p_name, '')) || CASE WHEN nullif(btrim(coalesce(p_number, '')), '') IS NOT NULL THEN ' № ' || btrim(p_number) ELSE '' END
              || CASE WHEN p_date IS NOT NULL THEN ' от ' || to_char(p_date, 'DD.MM.YYYY') ELSE '' END, 500)
$$;

-- Отпечаток набора строк: массив { sid, pid, rn, pos_no, code, work_type, name, s, e } (rn — порядок 1…n).
CREATE OR REPLACE FUNCTION osp_private.gpr_fingerprint(p_rows jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
      AS x(sid text, pid text, rn integer, pos_no text, code text, work_type text, name text, s date, e date)
  )
  SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(r.rn, coalesce(r.pos_no, ''), coalesce(r.code, ''), coalesce(r.work_type, ''),
           r.name, r.s, r.e, coalesce(p.rn, 0)) ORDER BY r.rn), '[]'::jsonb)::text, 'UTF8')), 'hex')
  FROM r LEFT JOIN r p ON p.sid = r.pid
$$;

-- Отпечаток записанной редакции (тем же правилом).
CREATE OR REPLACE FUNCTION osp_private.gpr_revision_fingerprint(p_revision uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT osp_private.gpr_fingerprint((SELECT jsonb_agg(jsonb_build_object('sid', r.row_key, 'pid', r.parent_key, 'rn', r.sort_no, 'pos_no', r.pos_no,
           'code', r.code, 'work_type', r.work_type, 'name', r.name, 's', r.start_date, 'e', r.end_date) ORDER BY r.sort_no)
         FROM public.gpr_rows r WHERE r.revision_id = p_revision))
$$;

-- Одна строка файла → нормализованная { sid, pid, sort_no, pos_no, code, work_type, name, s, e, sheet, md_line, md_text, clarified }.
CREATE OR REPLACE FUNCTION osp_private.gpr_norm_row(p_row jsonb, p_n bigint) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_sid text;
  v_name text;
BEGIN
  IF jsonb_typeof(p_row) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'row:' || p_n || ' (нужен объект)');
  END IF;
  v_sid := osp_private.gpr_text(p_row -> 'source_id', 100, 'source_id', p_n);
  IF v_sid IS NULL OR v_sid ~ '\s' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source_id:' || p_n || ' (нужен идентификатор без пробелов)');
  END IF;
  v_name := osp_private.gpr_text(p_row -> 'name', 1000, 'name', p_n);
  IF v_name IS NULL THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'name:' || p_n || ' (наименование обязательно)');
  END IF;
  IF jsonb_typeof(p_row -> 'sort_no') IS DISTINCT FROM 'number' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sort_no:' || p_n || ' (нужен порядок)');
  END IF;
  RETURN jsonb_build_object(
    'sid', v_sid,
    'pid', osp_private.gpr_text(p_row -> 'parent_source_id', 100, 'parent_source_id', p_n),
    'sort_no', osp_private.gpr_int(p_row -> 'sort_no', 1, 1000000, 'sort_no', p_n),
    'pos_no', osp_private.gpr_text(p_row -> 'pos_no', 50, 'pos_no', p_n),
    'code', osp_private.gpr_text(p_row -> 'code', 100, 'code', p_n),
    'work_type', osp_private.gpr_text(p_row -> 'work_type', 300, 'work_type', p_n),
    'name', v_name,
    's', osp_private.gpr_date(p_row -> 'start', 'start', p_n),
    'e', osp_private.gpr_date(p_row -> 'end', 'end', p_n),
    'sheet', osp_private.gpr_int(p_row -> 'sheet', 1, 100000, 'sheet', p_n),
    'md_line', osp_private.gpr_int(p_row -> 'md_line', 1, 100000000, 'md_line', p_n),
    'md_text', osp_private.gpr_text(p_row -> 'md_text', 4000, 'md_text', p_n),
    'clarified', coalesce(osp_private.gpr_bool(p_row -> 'name_clarified', 'name_clarified', p_n), false));
END
$$;

-- Состав p_rows: 1–5000 строк, уникальные source_id и порядок, родители есть и без циклов. Результат — массив нормализованных
-- строк в порядке sort_no с полем rn (1…n): по нему идёт запись, ключи r<N>-<rn> и отпечаток.
CREATE OR REPLACE FUNCTION osp_private.gpr_norm_rows(p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v jsonb;
  v_n integer;
  v_reach integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 5000 THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'rows_count (нужно от 1 до 5000 строк)');
  END IF;
  SELECT jsonb_agg(osp_private.gpr_norm_row(e.value, e.ordinality) ORDER BY e.ordinality) INTO v
  FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ordinality);
  v_n := jsonb_array_length(v);
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v) AS x(sid text) GROUP BY x.sid HAVING count(*) > 1) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source_id_duplicate');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v) AS x(sort_no integer) GROUP BY x.sort_no HAVING count(*) > 1) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sort_no_duplicate');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v) AS x(sid text, pid text)
             WHERE x.pid IS NOT NULL AND (x.pid = x.sid OR NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v) AS y(sid text) WHERE y.sid = x.pid))) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'parent_unknown');
  END IF;
  -- От корней вниз достигается каждая строка без цикла в предках; глубже 50 уровней — тоже отказ.
  WITH RECURSIVE r AS MATERIALIZED (
    SELECT x.sid, x.pid FROM jsonb_to_recordset(v) AS x(sid text, pid text)
  ), t(sid, depth) AS (
    SELECT r.sid, 1 FROM r WHERE r.pid IS NULL
    UNION ALL
    SELECT c.sid, t.depth + 1 FROM r c JOIN t ON c.pid = t.sid WHERE t.depth < 50
  )
  SELECT count(*) INTO v_reach FROM t;
  IF v_reach <> v_n THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'parent_cycle');
  END IF;
  RETURN (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.rn) FROM (
    SELECT x.*, row_number() OVER (ORDER BY x.sort_no)::integer AS rn
    FROM jsonb_to_recordset(v) AS x(sid text, pid text, sort_no integer, pos_no text, code text, work_type text, name text, s date, e date,
                                    sheet integer, md_line integer, md_text text, clarified boolean)) t);
END
$$;

-- Сведения источника (p_source) → нормализованный объект; все id документов и файлов — этого объекта.
CREATE OR REPLACE FUNCTION osp_private.gpr_norm_source(p_object uuid, p_source jsonb) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_fmt text;
  v_mode text;
  v_first integer;
  v_doc uuid;
  v_sheets jsonb := '[]'::jsonb;
  v_miles jsonb := '[]'::jsonb;
  v_lines jsonb := '{}'::jsonb;
  v_pass jsonb := NULL;
  v_pg integer;
  e record;
BEGIN
  IF p_source IS NULL OR jsonb_typeof(p_source) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source (нужен объект)');
  END IF;
  v_fmt := p_source ->> 'format';
  IF v_fmt IS NULL OR v_fmt NOT IN ('md', 'prototype', 'xlsx') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'format (md, prototype или xlsx)');
  END IF;
  v_mode := coalesce(nullif(p_source ->> 'sheet_mode', ''), 'document');
  IF v_mode NOT IN ('document', 'offset') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheet_mode (document или offset)');
  END IF;
  v_first := osp_private.gpr_int(p_source -> 'first_page', 1, 100000, 'first_page');
  IF v_mode = 'offset' AND v_first IS NULL THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'first_page (для offset нужна первая страница)');
  END IF;
  IF v_mode = 'document' THEN v_first := NULL; END IF;
  v_doc := osp_private.gpr_uuid(p_source -> 'source_document_id', 'source_document_id');
  IF v_doc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.object_documents d WHERE d.id = v_doc AND d.object_id = p_object) THEN
    PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'source_document');
  END IF;

  IF p_source ? 'sheets' AND jsonb_typeof(p_source -> 'sheets') = 'array' THEN
    IF jsonb_array_length(p_source -> 'sheets') > 500 THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheets_count (не больше 500)');
    END IF;
    FOR e IN SELECT x.value, x.ordinality FROM jsonb_array_elements(p_source -> 'sheets') WITH ORDINALITY AS x(value, ordinality) LOOP
      IF jsonb_typeof(e.value) <> 'object' THEN
        PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheets:' || e.ordinality);
      END IF;
      v_pg := osp_private.gpr_int(e.value -> 'page', 1, 100000, 'sheets.page', e.ordinality);
      IF v_pg IS NULL OR osp_private.gpr_uuid(e.value -> 's3_document_id', 'sheets.s3_document_id', e.ordinality) IS NULL THEN
        PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheets:' || e.ordinality || ' (нужны страница и файл)');
      END IF;
      v_sheets := v_sheets || jsonb_build_array(jsonb_build_object('page', v_pg, 's3_document_id', e.value -> 's3_document_id'));
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_sheets) AS x(page integer) GROUP BY x.page HAVING count(*) > 1) THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheets_page_duplicate');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_sheets) AS x(page integer, s3_document_id uuid)
               WHERE NOT EXISTS (SELECT 1 FROM public.s3_documents d WHERE d.id = x.s3_document_id AND d.owner_type = 'object' AND d.owner_id = p_object)) THEN
      PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'sheet_file');
    END IF;
  ELSIF p_source ? 'sheets' AND jsonb_typeof(p_source -> 'sheets') NOT IN ('null') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'sheets (нужен список)');
  END IF;

  IF p_source ? 'milestones' AND jsonb_typeof(p_source -> 'milestones') = 'array' THEN
    IF jsonb_array_length(p_source -> 'milestones') > 50 THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'milestones_count (не больше 50)');
    END IF;
    FOR e IN SELECT x.value, x.ordinality FROM jsonb_array_elements(p_source -> 'milestones') WITH ORDINALITY AS x(value, ordinality) LOOP
      IF jsonb_typeof(e.value) <> 'object' THEN
        PERFORM osp_private.gpr_fail('GP422', 'invalid', 'milestones:' || e.ordinality);
      END IF;
      v_miles := v_miles || jsonb_build_array(jsonb_build_object('no', osp_private.gpr_text(e.value -> 'no', 20, 'milestones.no', e.ordinality),
        'label', osp_private.gpr_text(e.value -> 'label', 1000, 'milestones.label', e.ordinality),
        'date', osp_private.gpr_date(e.value -> 'date', 'milestones.date', e.ordinality)));
    END LOOP;
  ELSIF p_source ? 'milestones' AND jsonb_typeof(p_source -> 'milestones') NOT IN ('null') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'milestones (нужен список)');
  END IF;

  IF p_source ? 'source_lines' AND jsonb_typeof(p_source -> 'source_lines') = 'object' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_source -> 'source_lines')) > 300 THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source_lines_count (не больше 300)');
    END IF;
    FOR e IN SELECT x.key, x.value FROM jsonb_each(p_source -> 'source_lines') AS x(key, value) LOOP
      IF char_length(e.key) NOT BETWEEN 1 AND 20 OR jsonb_typeof(e.value) <> 'string' OR char_length(e.value #>> '{}') > 4000 THEN
        PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source_lines (' || left(e.key, 20) || ')');
      END IF;
      v_lines := v_lines || jsonb_build_object(e.key, e.value #>> '{}');
    END LOOP;
  ELSIF p_source ? 'source_lines' AND jsonb_typeof(p_source -> 'source_lines') NOT IN ('null') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source_lines (нужен объект)');
  END IF;

  IF jsonb_typeof(p_source -> 'passport') = 'object' THEN
    v_pass := jsonb_build_object('object_id', osp_private.gpr_uuid(p_source -> 'passport' -> 'object_id', 'passport.object_id'),
      'revision_id', osp_private.gpr_uuid(p_source -> 'passport' -> 'revision_id', 'passport.revision_id'));
  END IF;

  RETURN jsonb_build_object(
    'title', osp_private.gpr_text(p_source -> 'title', 500, 'title'),
    'contract_no', osp_private.gpr_text(p_source -> 'contract_no', 100, 'contract_no'),
    'contract_date', osp_private.gpr_date(p_source -> 'contract_date', 'contract_date'),
    'basis_label', osp_private.gpr_text(p_source -> 'basis_label', 500, 'basis_label'),
    'format', v_fmt, 'sheet_mode', v_mode, 'first_page', v_first, 'source_document_id', v_doc,
    'sheets', v_sheets, 'milestones', v_miles, 'source_lines', v_lines, 'passport', v_pass);
END
$$;

-- Сопоставление p_map: ключи — source_id строк файла, значения — различные row_key действующей редакции.
CREATE OR REPLACE FUNCTION osp_private.gpr_norm_map(p_prior uuid, p_rows jsonb, p_map jsonb) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_map IS NULL OR jsonb_typeof(p_map) = 'null' THEN RETURN '{}'::jsonb; END IF;
  IF jsonb_typeof(p_map) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map (нужен объект)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(p_map) AS e WHERE jsonb_typeof(e.value) <> 'string') THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map_value');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(p_map) AS e
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) AS x(sid text) WHERE x.sid = e.key)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map_source (такой строки нет в файле)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(p_map) AS e
             WHERE NOT EXISTS (SELECT 1 FROM public.gpr_rows r WHERE r.revision_id = p_prior AND r.row_key = e.value)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map_key (ключа нет в действующей редакции)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(p_map) AS e GROUP BY e.value HAVING count(*) > 1) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map_duplicate');
  END IF;
  RETURN p_map;
END
$$;

-- Основание ДС: документ карточки этого объекта — дополнительное соглашение с номером и датой либо его приложение.
CREATE OR REPLACE FUNCTION osp_private.gpr_basis_ds(p_object uuid, p_basis jsonb,
    OUT ds_id uuid, OUT ds_number text, OUT ds_date date, OUT ds_label text) RETURNS record
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  d public.object_documents%ROWTYPE;
  par public.object_documents%ROWTYPE;
  v_steps integer := 0;
BEGIN
  IF p_basis IS NULL OR jsonb_typeof(p_basis) = 'null' THEN
    PERFORM osp_private.gpr_fail('GP409', 'basis_required');
  END IF;
  IF jsonb_typeof(p_basis) = 'string' THEN
    v_id := osp_private.gpr_uuid(p_basis, 'basis');
  ELSIF jsonb_typeof(p_basis) = 'object' THEN
    v_id := osp_private.gpr_uuid(coalesce(p_basis -> 'document_id', p_basis -> 'id'), 'basis.document_id');
  ELSE
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'basis (нужен id документа)');
  END IF;
  IF v_id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP409', 'basis_required');
  END IF;
  SELECT * INTO d FROM public.object_documents x WHERE x.id = v_id;
  IF NOT FOUND OR d.object_id IS DISTINCT FROM p_object THEN
    PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'basis_document');
  END IF;
  -- Приложение (в карточке допустимы приложения второго уровня) берёт номер и дату у документа, к которому приложено: поднимаемся по
  -- parent_document_id не больше чем на три шага, документы только этого объекта; останавливаемся на первом не приложении.
  WHILE d.document_type = 'attachment' AND d.parent_document_id IS NOT NULL AND v_steps < 3 LOOP
    SELECT * INTO par FROM public.object_documents x WHERE x.id = d.parent_document_id AND x.object_id = p_object;
    EXIT WHEN NOT FOUND;
    d := par;
    v_steps := v_steps + 1;
  END LOOP;
  IF d.document_type <> 'additional_agreement' THEN
    PERFORM osp_private.gpr_fail('GP422', 'basis_not_ds', 'basis_document');
  END IF;
  IF nullif(btrim(d.document_number), '') IS NULL OR d.document_date IS NULL THEN
    PERFORM osp_private.gpr_fail('GP422', 'basis_incomplete', 'basis_document');
  END IF;
  ds_id := d.id;
  ds_number := btrim(d.document_number);
  ds_date := d.document_date;
  ds_label := 'ДС № ' || btrim(d.document_number) || ' от ' || to_char(d.document_date, 'DD.MM.YYYY');
END
$$;

-- Этапы коллег с момента предпросмотра не менялись: число этапов и время последнего изменения договоров ГПР (до миллисекунды —
-- браузер хранит время с такой точностью).
CREATE OR REPLACE FUNCTION osp_private.gpr_check_stages_seen(p_object uuid, p_seen jsonb) RETURNS void
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer;
  v_max timestamptz;
  v_has boolean;
  v_seen_count integer;
  v_seen_at timestamptz;
BEGIN
  SELECT count(*) INTO v_count FROM public.gpr_stages s WHERE s.object_id = p_object;
  SELECT max(c.updated_at), count(*) > 0 INTO v_max, v_has FROM public.gpr_contracts c WHERE c.object_id = p_object;
  IF p_seen IS NULL OR jsonb_typeof(p_seen) = 'null' THEN
    IF v_has THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_seen (нужны число этапов и время изменения)');
    END IF;
    RETURN;
  END IF;
  IF jsonb_typeof(p_seen) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_seen (нужен объект)');
  END IF;
  v_seen_count := osp_private.gpr_int(p_seen -> 'count', 0, 100000000, 'stages_seen.count');
  IF v_seen_count IS NULL THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_seen.count');
  END IF;
  IF jsonb_typeof(p_seen -> 'changed_at') = 'string' THEN
    BEGIN
      v_seen_at := (p_seen ->> 'changed_at')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_seen.changed_at');
    END;
  ELSIF p_seen -> 'changed_at' IS NOT NULL AND jsonb_typeof(p_seen -> 'changed_at') <> 'null' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_seen.changed_at');
  END IF;
  IF v_seen_count <> v_count OR date_trunc('milliseconds', v_max) IS DISTINCT FROM date_trunc('milliseconds', v_seen_at) THEN
    PERFORM osp_private.gpr_fail('GP409', 'stages_changed');
  END IF;
END
$$;

-- ── Загрузка графика ─────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.gpr_import(p_object uuid, p_expected_revision uuid, p_source jsonb, p_rows jsonb,
                                             p_map jsonb, p_basis jsonb, p_stages_seen jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cur public.gpr_revisions%ROWTYPE;
  v_src jsonb;
  v_rows jsonb;
  v_map jsonb := '{}'::jsonb;
  v_first boolean;
  v_fmt text;
  v_fp text;
  v_n integer;
  v_no integer;
  v_new uuid := gen_random_uuid();
  v_ds_id uuid;
  v_ds_number text;
  v_ds_date date;
  v_ds_label text;
  v_changes jsonb := '[]'::jsonb;
  v_missing jsonb;
  v_matched integer := 0;
  v_added integer := 0;
  v_removed integer := 0;
  v_changed integer := 0;
  v_actor text;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  PERFORM osp_private.gpr_guard_object(p_object);
  PERFORM osp_private.gpr_lock(p_object);
  SELECT * INTO v_cur FROM public.gpr_revisions r WHERE r.object_id = p_object AND r.status = 'active';
  v_first := v_cur.id IS NULL;

  v_src := osp_private.gpr_norm_source(p_object, p_source);
  v_fmt := v_src ->> 'format';
  -- Excel с паспортом: паспорт того же объекта; выгрузка сделана с действующей редакции (раньше проверки ожидаемой редакции:
  -- человеку нужна новая выгрузка, а не «обновите вкладку»). Графика нет — revision_id паспорта не сверяется.
  IF v_fmt = 'xlsx' AND jsonb_typeof(v_src -> 'passport') = 'object' THEN
    IF (v_src #>> '{passport,object_id}')::uuid IS DISTINCT FROM p_object THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'passport_object (паспорт другого объекта)');
    END IF;
    IF NOT v_first AND (v_src #>> '{passport,revision_id}')::uuid IS DISTINCT FROM v_cur.id THEN
      PERFORM osp_private.gpr_fail('GP409', 'stale_export');
    END IF;
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_cur.id THEN
    PERFORM osp_private.gpr_fail('GP409', 'stale_revision');
  END IF;

  v_rows := osp_private.gpr_norm_rows(p_rows);
  v_n := jsonb_array_length(v_rows);
  v_fp := osp_private.gpr_fingerprint(v_rows);

  IF v_first THEN
    IF p_map IS NOT NULL AND jsonb_typeof(p_map) = 'object' AND p_map <> '{}'::jsonb THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'map_without_revision (графика ещё нет)');
    END IF;
    -- Пространство ключей r<число>-… принадлежит порталу.
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_rows) AS x(sid text) WHERE x.sid ~ '^r[0-9]+-') THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'reserved_key (идентификатор вида r<число>-… занят порталом)');
    END IF;
  ELSE
    -- Отпечаток сверяется раньше требований к основанию: тот же график — «Изменений нет», ДС не нужен.
    IF v_fp IN (v_cur.fingerprint, v_cur.source_fingerprint) THEN
      RETURN jsonb_build_object('created', false, 'revision_id', v_cur.id, 'revision_no', v_cur.revision_no, 'rows', v_cur.row_count,
        'matched', v_cur.row_count, 'added', 0, 'removed', 0, 'changed', 0, 'missing_stages', '[]'::jsonb);
    END IF;
    SELECT b.ds_id, b.ds_number, b.ds_date, b.ds_label INTO v_ds_id, v_ds_number, v_ds_date, v_ds_label FROM osp_private.gpr_basis_ds(p_object, p_basis) b;
    PERFORM osp_private.gpr_check_stages_seen(p_object, p_stages_seen);
    v_map := osp_private.gpr_norm_map(v_cur.id, v_rows, p_map);
    v_matched := (SELECT count(*) FROM jsonb_object_keys(v_map))::integer;
  END IF;

  v_actor := osp_private.gpr_actor_name();
  v_no := coalesce((SELECT max(r.revision_no) FROM public.gpr_revisions r WHERE r.object_id = p_object), 0) + 1;
  IF NOT v_first THEN
    UPDATE public.gpr_revisions SET status = 'archived' WHERE id = v_cur.id;
  END IF;
  INSERT INTO public.gpr_revisions (id, object_id, revision_no, status, title, contract_no, contract_date, basis_label, basis_document_id, basis_number,
      basis_date, format, source_document_id, source_label, source_number, source_date, sheet_mode, first_page, fingerprint, source_fingerprint,
      row_count, milestones, source_lines, replaced_revision_id, created_by, created_by_name)
  SELECT v_new, p_object, v_no, 'active',
         coalesce(v_src ->> 'title', v_cur.title, ''),
         coalesce(v_src ->> 'contract_no', v_cur.contract_no),
         coalesce((v_src ->> 'contract_date')::date, v_cur.contract_date),
         CASE WHEN v_first THEN coalesce(v_src ->> 'basis_label', 'Первоначальное подписание') ELSE v_ds_label END,
         v_ds_id, v_ds_number, v_ds_date,
         v_fmt, d.id, osp_private.gpr_doc_label(d.name, d.document_number, d.document_date), d.document_number, d.document_date,
         v_src ->> 'sheet_mode', (v_src ->> 'first_page')::integer, v_fp, v_fp, v_n,
         CASE WHEN jsonb_array_length(v_src -> 'milestones') > 0 THEN v_src -> 'milestones' ELSE coalesce(v_cur.milestones, '[]'::jsonb) END,
         CASE WHEN v_src -> 'source_lines' <> '{}'::jsonb THEN v_src -> 'source_lines' ELSE coalesce(v_cur.source_lines, '{}'::jsonb) END,
         v_cur.id, auth.uid(), v_actor
  FROM (SELECT 1) AS one
  LEFT JOIN public.object_documents d ON d.id = (v_src ->> 'source_document_id')::uuid;

  INSERT INTO public.gpr_revision_sheets (object_id, revision_id, page, s3_document_id, file_name)
  SELECT p_object, v_new, x.page, x.s3_document_id, left(d.file_name, 500)
  FROM jsonb_to_recordset(v_src -> 'sheets') AS x(page integer, s3_document_id uuid)
  JOIN public.s3_documents d ON d.id = x.s3_document_id;

  INSERT INTO public.gpr_rows (object_id, revision_id, row_key, source_id, parent_key, sort_no, pos_no, code, work_type, name, start_date, end_date, kind,
      sheet, md_line, md_text, name_clarified, sheet_revision_id, changed_revision_id)
  WITH r AS (
    SELECT x.*, m.prior_key
    FROM jsonb_to_recordset(v_rows) AS x(sid text, pid text, rn integer, pos_no text, code text, work_type text, name text, s date, e date,
                                         sheet integer, md_line integer, md_text text, clarified boolean)
    LEFT JOIN (SELECT j.key AS sid, j.value #>> '{}' AS prior_key FROM jsonb_each(v_map) AS j) m ON m.sid = x.sid
  ), keyed AS (
    SELECT r.*, CASE WHEN v_first THEN r.sid WHEN r.prior_key IS NOT NULL THEN r.prior_key ELSE 'r' || v_no || '-' || r.rn END AS rk
    FROM r
  )
  SELECT p_object, v_new, k.rk, k.sid, par.rk, k.rn, k.pos_no, k.code, k.work_type,
         CASE WHEN v_fmt <> 'xlsx' AND o.id IS NOT NULL AND o.name_clarified AND o.name <> k.name THEN o.name ELSE k.name END,
         k.s, k.e,
         CASE WHEN k.s IS NULL AND k.e IS NULL THEN 'undated' WHEN k.s IS NULL OR k.e IS NULL THEN 'milestone'
              WHEN k.e < k.s THEN 'conflict' ELSE 'period' END,
         CASE WHEN v_fmt = 'xlsx' AND NOT v_first THEN o.sheet ELSE k.sheet END,
         CASE WHEN v_fmt = 'xlsx' AND NOT v_first THEN o.md_line ELSE k.md_line END,
         CASE WHEN v_fmt = 'xlsx' AND NOT v_first THEN o.md_text ELSE k.md_text END,
         CASE WHEN v_fmt = 'xlsx' THEN coalesce(o.name_clarified, false) ELSE coalesce(o.name_clarified, false) OR coalesce(k.clarified, false) END,
         CASE WHEN v_fmt = 'xlsx' AND NOT v_first THEN o.sheet_revision_id ELSE v_new END,
         CASE WHEN o.id IS NOT NULL AND (o.start_date, o.end_date) IS DISTINCT FROM (k.s, k.e) THEN v_new ELSE o.changed_revision_id END
  FROM keyed k
  LEFT JOIN keyed par ON par.sid = k.pid
  LEFT JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = k.prior_key;

  -- Отпечаток записанных строк (отличается от отпечатка файла, если сохранено уточнённое наименование).
  UPDATE public.gpr_revisions SET fingerprint = osp_private.gpr_revision_fingerprint(v_new) WHERE id = v_new;

  IF NOT v_first THEN
    -- Перечень изменений: сроки, наименование (в том числе сохранённое уточнённое), прочие поля, добавленные и убранные строки.
    SELECT coalesce(jsonb_agg(c.ch ORDER BY c.ord), '[]'::jsonb) INTO v_changes FROM (
      SELECT n.sort_no * 10 + 1 AS ord,
             jsonb_build_object('kind', 'dates', 'row_key', n.row_key, 'pos_no', n.pos_no, 'code', n.code, 'name', n.name,
               'was', jsonb_build_object('start', o.start_date, 'end', o.end_date),
               'now', jsonb_build_object('start', n.start_date, 'end', n.end_date)) AS ch
      FROM public.gpr_rows n JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = n.row_key
      WHERE n.revision_id = v_new AND (o.start_date, o.end_date) IS DISTINCT FROM (n.start_date, n.end_date)
      UNION ALL
      SELECT n.sort_no * 10 + 2,
             jsonb_build_object('kind', 'name', 'row_key', n.row_key, 'pos_no', n.pos_no, 'code', n.code, 'name', n.name,
               'was', jsonb_build_object('name', o.name), 'now', jsonb_build_object('name', n.name),
               'kept', (o.name = n.name), 'file', jsonb_build_object('name', f.name))
      FROM public.gpr_rows n JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = n.row_key
      JOIN jsonb_to_recordset(v_rows) AS f(sid text, name text) ON f.sid = n.source_id
      WHERE n.revision_id = v_new AND (o.name <> n.name OR f.name <> n.name)
      UNION ALL
      SELECT n.sort_no * 10 + 3,
             jsonb_build_object('kind', 'fields', 'row_key', n.row_key, 'pos_no', n.pos_no, 'code', n.code, 'name', n.name,
               'was', jsonb_build_object('pos_no', o.pos_no, 'code', o.code, 'work_type', o.work_type),
               'now', jsonb_build_object('pos_no', n.pos_no, 'code', n.code, 'work_type', n.work_type))
      FROM public.gpr_rows n JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = n.row_key
      WHERE n.revision_id = v_new AND (o.pos_no, o.code, o.work_type) IS DISTINCT FROM (n.pos_no, n.code, n.work_type)
      UNION ALL
      SELECT n.sort_no * 10 + 4,
             jsonb_build_object('kind', 'added', 'row_key', n.row_key, 'pos_no', n.pos_no, 'code', n.code, 'name', n.name,
               'now', jsonb_build_object('start', n.start_date, 'end', n.end_date))
      FROM public.gpr_rows n
      WHERE n.revision_id = v_new AND NOT EXISTS (SELECT 1 FROM public.gpr_rows o WHERE o.revision_id = v_cur.id AND o.row_key = n.row_key)
      UNION ALL
      SELECT 100000000 + o.sort_no * 10 + 5,
             jsonb_build_object('kind', 'removed', 'row_key', o.row_key, 'pos_no', o.pos_no, 'code', o.code, 'name', o.name,
               'was', jsonb_build_object('start', o.start_date, 'end', o.end_date))
      FROM public.gpr_rows o
      WHERE o.revision_id = v_cur.id AND NOT EXISTS (SELECT 1 FROM public.gpr_rows n WHERE n.revision_id = v_new AND n.row_key = o.row_key)
    ) c;
    UPDATE public.gpr_revisions SET changes = v_changes WHERE id = v_new;
    SELECT count(*) INTO v_added FROM public.gpr_rows n
      WHERE n.revision_id = v_new AND NOT EXISTS (SELECT 1 FROM public.gpr_rows o WHERE o.revision_id = v_cur.id AND o.row_key = n.row_key);
    SELECT count(*) INTO v_removed FROM public.gpr_rows o
      WHERE o.revision_id = v_cur.id AND NOT EXISTS (SELECT 1 FROM public.gpr_rows n WHERE n.revision_id = v_new AND n.row_key = o.row_key);
    SELECT count(*) INTO v_changed FROM public.gpr_rows n JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = n.row_key
      WHERE n.revision_id = v_new AND (o.start_date, o.end_date, o.name, o.pos_no, o.code, o.work_type)
            IS DISTINCT FROM (n.start_date, n.end_date, n.name, n.pos_no, n.code, n.work_type);
  ELSE
    v_added := v_n;
  END IF;

  -- Этапы, чья строка ДГП в новой редакции пропала: остаются, пока их не перепривяжут или не удалят.
  SELECT coalesce(jsonb_agg(jsonb_build_object('gpr_contract_id', s.gpr_contract_id, 'contract_number', c.contract_number, 'stage_id', s.id,
           'stage_name', s.name, 'row_key', s.row_key,
           'prev', jsonb_build_object('pos_no', o.pos_no, 'code', o.code, 'name', o.name)) ORDER BY c.created_at, s.sort_no, s.id), '[]'::jsonb)
    INTO v_missing
  FROM public.gpr_stages s
  JOIN public.gpr_contracts c ON c.id = s.gpr_contract_id
  LEFT JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = s.row_key
  WHERE s.object_id = p_object
    AND NOT EXISTS (SELECT 1 FROM public.gpr_rows n WHERE n.revision_id = v_new AND n.row_key = s.row_key);

  RETURN jsonb_build_object('created', true, 'revision_id', v_new, 'revision_no', v_no, 'rows', v_n, 'matched', v_matched, 'added', v_added,
    'removed', v_removed, 'changed', v_changed, 'missing_stages', v_missing);
END
$$;
-- osp:allow rpc gpr_import authenticated

-- ── Изменение сроков по ДС ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.gpr_revise(p_object uuid, p_expected_revision uuid, p_basis jsonb, p_changes jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cur public.gpr_revisions%ROWTYPE;
  v_ds record;
  v_chg jsonb;
  v_new uuid := gen_random_uuid();
  v_no integer;
  v_fp text;
  v_changes jsonb;
  v_count integer;
  v_n integer;
  e record;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  PERFORM osp_private.gpr_guard_object(p_object);
  PERFORM osp_private.gpr_lock(p_object);
  SELECT * INTO v_cur FROM public.gpr_revisions r WHERE r.object_id = p_object AND r.status = 'active';
  IF v_cur.id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP409', 'no_graph');
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_cur.id THEN
    PERFORM osp_private.gpr_fail('GP409', 'stale_revision');
  END IF;
  SELECT * INTO v_ds FROM osp_private.gpr_basis_ds(p_object, p_basis);

  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array' OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 5000 THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'changes_count (нужно от 1 до 5000 строк)');
  END IF;
  v_chg := '[]'::jsonb;
  FOR e IN SELECT x.value, x.ordinality FROM jsonb_array_elements(p_changes) WITH ORDINALITY AS x(value, ordinality) LOOP
    IF jsonb_typeof(e.value) <> 'object' OR NOT (e.value ? 'start' AND e.value ? 'end') THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'changes:' || e.ordinality || ' (нужны row_key, start, end)');
    END IF;
    IF osp_private.gpr_text(e.value -> 'row_key', 100, 'changes.row_key', e.ordinality) IS NULL THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'changes.row_key:' || e.ordinality);
    END IF;
    v_chg := v_chg || jsonb_build_array(jsonb_build_object('row_key', osp_private.gpr_text(e.value -> 'row_key', 100, 'changes.row_key', e.ordinality),
      's', osp_private.gpr_date(e.value -> 'start', 'changes.start', e.ordinality), 'e', osp_private.gpr_date(e.value -> 'end', 'changes.end', e.ordinality)));
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_chg) AS x(row_key text) GROUP BY x.row_key HAVING count(*) > 1) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'changes_duplicate');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_chg) AS x(row_key text)
             WHERE NOT EXISTS (SELECT 1 FROM public.gpr_rows r WHERE r.revision_id = v_cur.id AND r.row_key = x.row_key)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'changes_row (строки нет в действующей редакции)');
  END IF;
  -- Правки, не менявшие даты, отбрасываются; если менять нечего — отказ.
  SELECT coalesce(jsonb_agg(jsonb_build_object('row_key', x.row_key, 's', x.s, 'e', x.e)), '[]'::jsonb) INTO v_chg
  FROM jsonb_to_recordset(v_chg) AS x(row_key text, s date, e date)
  JOIN public.gpr_rows r ON r.revision_id = v_cur.id AND r.row_key = x.row_key
  WHERE (r.start_date, r.end_date) IS DISTINCT FROM (x.s, x.e);
  v_count := jsonb_array_length(v_chg);
  IF v_count = 0 THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'no_changes (сроки не меняются)');
  END IF;

  v_fp := osp_private.gpr_fingerprint((
    SELECT jsonb_agg(jsonb_build_object('sid', r.row_key, 'pid', r.parent_key, 'rn', r.sort_no, 'pos_no', r.pos_no, 'code', r.code,
             'work_type', r.work_type, 'name', r.name,
             's', CASE WHEN c.row_key IS NOT NULL THEN c.s ELSE r.start_date END, 'e', CASE WHEN c.row_key IS NOT NULL THEN c.e ELSE r.end_date END)
           ORDER BY r.sort_no)
    FROM public.gpr_rows r
    LEFT JOIN jsonb_to_recordset(v_chg) AS c(row_key text, s date, e date) ON c.row_key = r.row_key
    WHERE r.revision_id = v_cur.id));

  v_no := coalesce((SELECT max(r.revision_no) FROM public.gpr_revisions r WHERE r.object_id = p_object), 0) + 1;
  UPDATE public.gpr_revisions SET status = 'archived' WHERE id = v_cur.id;
  INSERT INTO public.gpr_revisions (id, object_id, revision_no, status, title, contract_no, contract_date, basis_label, basis_document_id, basis_number,
      basis_date, format, source_document_id, source_label, source_number, source_date, sheet_mode, first_page, fingerprint, source_fingerprint,
      row_count, milestones, source_lines, replaced_revision_id, created_by, created_by_name)
  VALUES (v_new, p_object, v_no, 'active', v_cur.title, v_cur.contract_no, v_cur.contract_date, v_ds.ds_label, v_ds.ds_id, v_ds.ds_number, v_ds.ds_date,
          v_cur.format, v_cur.source_document_id, v_cur.source_label, v_cur.source_number, v_cur.source_date, v_cur.sheet_mode, v_cur.first_page,
          v_fp, v_fp, v_cur.row_count, v_cur.milestones, v_cur.source_lines, v_cur.id, auth.uid(), osp_private.gpr_actor_name());

  -- Строки копируются как были (лист и текст MD остаются прежними); у изменённых — новые сроки, вид и редакция ДС.
  INSERT INTO public.gpr_rows (object_id, revision_id, row_key, source_id, parent_key, sort_no, pos_no, code, work_type, name, start_date, end_date, kind,
      sheet, md_line, md_text, name_clarified, sheet_revision_id, changed_revision_id)
  SELECT r.object_id, v_new, r.row_key, r.source_id, r.parent_key, r.sort_no, r.pos_no, r.code, r.work_type, r.name,
         CASE WHEN c.row_key IS NOT NULL THEN c.s ELSE r.start_date END,
         CASE WHEN c.row_key IS NOT NULL THEN c.e ELSE r.end_date END,
         CASE WHEN c.row_key IS NULL THEN r.kind
              WHEN c.s IS NULL AND c.e IS NULL THEN 'undated' WHEN c.s IS NULL OR c.e IS NULL THEN 'milestone'
              WHEN c.e < c.s THEN 'conflict' ELSE 'period' END,
         r.sheet, r.md_line, r.md_text, r.name_clarified, r.sheet_revision_id,
         CASE WHEN c.row_key IS NOT NULL THEN v_new ELSE r.changed_revision_id END
  FROM public.gpr_rows r
  LEFT JOIN jsonb_to_recordset(v_chg) AS c(row_key text, s date, e date) ON c.row_key = r.row_key
  WHERE r.revision_id = v_cur.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'dates', 'row_key', n.row_key, 'pos_no', n.pos_no, 'code', n.code, 'name', n.name,
           'was', jsonb_build_object('start', o.start_date, 'end', o.end_date), 'now', jsonb_build_object('start', n.start_date, 'end', n.end_date))
         ORDER BY n.sort_no), '[]'::jsonb) INTO v_changes
  FROM public.gpr_rows n JOIN public.gpr_rows o ON o.revision_id = v_cur.id AND o.row_key = n.row_key
  WHERE n.revision_id = v_new AND n.changed_revision_id = v_new;
  UPDATE public.gpr_revisions SET changes = v_changes WHERE id = v_new;

  RETURN jsonb_build_object('created', true, 'revision_id', v_new, 'revision_no', v_no, 'rows', v_n, 'changed', v_count);
END
$$;
-- osp:allow rpc gpr_revise authenticated

-- ── Договор подряда и его этапы ──────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.gpr_contract_save(p_object uuid, p_id uuid, p_expected_version integer, p_contract jsonb, p_stages jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cur public.gpr_revisions%ROWTYPE;
  g public.gpr_contracts%ROWTYPE;
  c public.contracts%ROWTYPE;
  v_id uuid;
  v_cid uuid;
  v_new_cid uuid;
  v_cp_name text;
  v_bdoc uuid;
  v_bs3 uuid;
  v_blabel text;
  v_bnote text;
  v_bchanged boolean := false;
  v_st jsonb := '[]'::jsonb;
  v_out jsonb;
  v_actor text;
  v_upd timestamptz;
  e record;
  d public.object_documents%ROWTYPE;
  f public.s3_documents%ROWTYPE;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  PERFORM osp_private.gpr_guard_object(p_object);
  PERFORM osp_private.gpr_lock(p_object);
  SELECT * INTO v_cur FROM public.gpr_revisions r WHERE r.object_id = p_object AND r.status = 'active';
  IF v_cur.id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP409', 'no_graph');
  END IF;
  IF p_contract IS NULL OR jsonb_typeof(p_contract) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'contract (нужен объект)');
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO g FROM public.gpr_contracts x WHERE x.id = p_id AND x.object_id = p_object FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM osp_private.gpr_fail('GP404', 'not_found', 'gpr_contract');
    END IF;
    IF p_expected_version IS DISTINCT FROM g.row_version THEN
      PERFORM osp_private.gpr_fail('GP409', 'stale_contract');
    END IF;
  END IF;

  -- Договор реестра. Выбор или смена — право «Договоры», договор этого объекта, подряда, не удалённый. Запись, чей договор удалён
  -- или перенесён, правится без смены договора: проверка договора не нужна, слепок остаётся.
  v_cid := g.contract_id;
  IF p_contract ? 'contract_id' THEN
    v_new_cid := osp_private.gpr_uuid(p_contract -> 'contract_id', 'contract_id');
    IF v_new_cid IS NULL AND (p_id IS NULL OR g.contract_id IS NOT NULL) THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'contract_id (договор обязателен)');
    END IF;
    IF v_new_cid IS NOT NULL AND v_new_cid IS DISTINCT FROM g.contract_id THEN
      IF NOT (public.osp_can('contracts', 'view') OR public.osp_can('contracts', 'edit')) THEN
        PERFORM osp_private.gpr_fail('GP403', 'contracts_forbidden');
      END IF;
      SELECT * INTO c FROM public.contracts x WHERE x.id = v_new_cid;
      IF NOT FOUND OR c.object_id IS DISTINCT FROM p_object OR NOT public.osp_contract_in_scope(v_new_cid) THEN
        PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'contract');
      END IF;
      IF c.record_type <> 'dp' THEN
        PERFORM osp_private.gpr_fail('GP422', 'contract_not_dp');
      END IF;
      IF c.deleted_at IS NOT NULL THEN
        PERFORM osp_private.gpr_fail('GP422', 'contract_deleted');
      END IF;
      v_cid := v_new_cid;
    END IF;
  ELSIF p_id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'contract_id (договор обязателен)');
  END IF;

  -- Слепок номера, даты и подрядчика: договор в реестре жив и принадлежит объекту — берётся свежий, иначе остаётся прежний.
  SELECT * INTO c FROM public.contracts x WHERE x.id = v_cid AND x.object_id = p_object AND x.deleted_at IS NULL;
  IF c.id IS NOT NULL THEN
    SELECT cp.name INTO v_cp_name FROM public.counterparties cp WHERE cp.id = c.counterparty_id;
  END IF;

  -- Основание: документ карточки этого объекта или файл объекта либо этого договора (договор итоговый, этого объекта). Файл
  -- перепроверяется при смене основания и при смене договора (файл прежнего договора новому не подходит); не изменилось ни то, ни
  -- другое — слепок подписи остаётся (запись с удалённым или перенесённым договором правится без него).
  v_bdoc := g.basis_document_id;
  v_bs3 := g.basis_s3_document_id;
  v_blabel := g.basis_label;
  v_bnote := g.basis_note;
  IF p_contract ? 'basis_document_id' OR p_contract ? 'basis_s3_document_id' THEN
    v_bdoc := osp_private.gpr_uuid(p_contract -> 'basis_document_id', 'basis_document_id');
    v_bs3 := osp_private.gpr_uuid(p_contract -> 'basis_s3_document_id', 'basis_s3_document_id');
    IF v_bdoc IS NOT NULL AND v_bs3 IS NOT NULL THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'basis (документ или файл, не оба)');
    END IF;
    v_bchanged := (v_bdoc, v_bs3) IS DISTINCT FROM (g.basis_document_id, g.basis_s3_document_id);
    IF v_bchanged THEN
      v_blabel := NULL;
      IF v_bdoc IS NOT NULL THEN
        SELECT * INTO d FROM public.object_documents x WHERE x.id = v_bdoc AND x.object_id = p_object;
        IF NOT FOUND THEN
          PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'basis_document');
        END IF;
        v_blabel := osp_private.gpr_doc_label(d.name, d.document_number, d.document_date);
      END IF;
    END IF;
  END IF;
  IF v_bs3 IS NOT NULL AND (v_bchanged OR v_cid IS DISTINCT FROM g.contract_id) THEN
    SELECT * INTO f FROM public.s3_documents x WHERE x.id = v_bs3
      AND ((x.owner_type = 'object' AND x.owner_id = p_object)
           OR (x.owner_type = 'contract' AND v_cid IS NOT NULL AND x.owner_id = v_cid
               AND EXISTS (SELECT 1 FROM public.contracts k WHERE k.id = v_cid AND k.object_id = p_object)));
    IF NOT FOUND THEN
      PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'basis_file');
    END IF;
    IF v_bchanged THEN v_blabel := CASE WHEN f.owner_type = 'contract' THEN 'Файл договора' ELSE left(f.file_name, 500) END; END IF;
  END IF;
  IF p_contract ? 'basis_note' THEN
    v_bnote := osp_private.gpr_text(p_contract -> 'basis_note', 2000, 'basis_note');
  END IF;

  -- Этапы: полный список договора; id — только свой этап.
  IF p_stages IS NULL OR jsonb_typeof(p_stages) <> 'array' OR jsonb_array_length(p_stages) > 500 THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_count (список до 500 этапов)');
  END IF;
  FOR e IN SELECT x.value, x.ordinality FROM jsonb_array_elements(p_stages) WITH ORDINALITY AS x(value, ordinality) LOOP
    IF jsonb_typeof(e.value) <> 'object' THEN
      PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages:' || e.ordinality);
    END IF;
    v_st := v_st || jsonb_build_array(jsonb_build_object(
      'id', osp_private.gpr_uuid(e.value -> 'id', 'stages.id', e.ordinality),
      'name', osp_private.gpr_text(e.value -> 'name', 500, 'stages.name', e.ordinality),
      's', osp_private.gpr_date(e.value -> 'start', 'stages.start', e.ordinality),
      'e', osp_private.gpr_date(e.value -> 'end', 'stages.end', e.ordinality),
      'row_key', osp_private.gpr_text(e.value -> 'row_key', 100, 'stages.row_key', e.ordinality),
      'sort', coalesce(osp_private.gpr_int(e.value -> 'sort', -1000000, 1000000, 'stages.sort', e.ordinality), e.ordinality::integer)));
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(name text, s date, e date, row_key text)
             WHERE x.name IS NULL OR x.s IS NULL OR x.e IS NULL OR x.row_key IS NULL) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages (нужны наименование, начало, окончание и строка ДГП)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(e date, s date) WHERE x.e < x.s) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_dates (окончание раньше начала)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(id uuid) WHERE x.id IS NOT NULL GROUP BY x.id HAVING count(*) > 1) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stages_id_duplicate');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(id uuid)
             WHERE x.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.gpr_stages s WHERE s.id = x.id AND s.gpr_contract_id = g.id)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'stage');
  END IF;
  -- Новый или изменённый этап: строка в действующей редакции и не веха. Неизменённый (в том числе с пропавшей строкой) — как есть.
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(id uuid, name text, s date, e date, row_key text)
             LEFT JOIN public.gpr_stages o ON o.id = x.id
             WHERE (o.id IS NULL OR (o.row_key, o.name, o.start_date, o.end_date) IS DISTINCT FROM (x.row_key, x.name, x.s, x.e))
               AND NOT EXISTS (SELECT 1 FROM public.gpr_rows r WHERE r.revision_id = v_cur.id AND r.row_key = x.row_key)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stage_row (строки нет в действующей редакции)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(id uuid, name text, s date, e date, row_key text)
             LEFT JOIN public.gpr_stages o ON o.id = x.id
             JOIN public.gpr_rows r ON r.revision_id = v_cur.id AND r.row_key = x.row_key AND r.kind = 'milestone'
             WHERE o.id IS NULL OR (o.row_key, o.name, o.start_date, o.end_date) IS DISTINCT FROM (x.row_key, x.name, x.s, x.e)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'stage_milestone (веху привязать нельзя)');
  END IF;

  v_actor := osp_private.gpr_actor_name();
  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO public.gpr_contracts (object_id, contract_id, counterparty_id, contract_number, contract_date, counterparty_name, basis_document_id,
          basis_s3_document_id, basis_label, basis_note, row_version, created_by, created_by_name, created_at, updated_by, updated_by_name, updated_at)
      VALUES (p_object, v_cid, c.counterparty_id, left(c.contract_number, 100), c.contract_date, left(v_cp_name, 300), v_bdoc, v_bs3, v_blabel, v_bnote, 1,
              auth.uid(), v_actor, clock_timestamp(), auth.uid(), v_actor, clock_timestamp())
      RETURNING id, updated_at INTO v_id, v_upd;
    ELSE
      v_id := p_id;
      UPDATE public.gpr_contracts SET
        contract_id = v_cid,
        counterparty_id = CASE WHEN c.id IS NOT NULL THEN c.counterparty_id ELSE counterparty_id END,
        contract_number = CASE WHEN c.id IS NOT NULL THEN left(c.contract_number, 100) ELSE contract_number END,
        contract_date = CASE WHEN c.id IS NOT NULL THEN c.contract_date ELSE contract_date END,
        counterparty_name = CASE WHEN c.id IS NOT NULL THEN left(v_cp_name, 300) ELSE counterparty_name END,
        basis_document_id = v_bdoc, basis_s3_document_id = v_bs3, basis_label = v_blabel, basis_note = v_bnote,
        row_version = row_version + 1, updated_by = auth.uid(), updated_by_name = v_actor, updated_at = clock_timestamp()
      WHERE id = p_id
      RETURNING updated_at INTO v_upd;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    PERFORM osp_private.gpr_fail('GP409', 'contract_taken');
  END;

  DELETE FROM public.gpr_stages s WHERE s.gpr_contract_id = v_id
    AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_st) AS x(id uuid) WHERE x.id = s.id);
  UPDATE public.gpr_stages s SET name = x.name, start_date = x.s, end_date = x.e, row_key = x.row_key, sort_no = x.sort, updated_at = now()
  FROM jsonb_to_recordset(v_st) AS x(id uuid, name text, s date, e date, row_key text, sort integer)
  WHERE s.id = x.id AND s.gpr_contract_id = v_id
    AND (s.name, s.start_date, s.end_date, s.row_key, s.sort_no) IS DISTINCT FROM (x.name, x.s, x.e, x.row_key, x.sort);
  INSERT INTO public.gpr_stages (object_id, gpr_contract_id, name, start_date, end_date, row_key, sort_no)
  SELECT p_object, v_id, x.name, x.s, x.e, x.row_key, x.sort
  FROM jsonb_to_recordset(v_st) AS x(id uuid, name text, s date, e date, row_key text, sort integer)
  WHERE x.id IS NULL;

  SELECT jsonb_build_object('id', k.id, 'row_version', k.row_version, 'updated_at', k.updated_at, 'contract_id', k.contract_id,
           'contract_number', k.contract_number, 'contract_date', k.contract_date, 'counterparty_name', k.counterparty_name,
           'stages', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'row_key', s.row_key, 'sort', s.sort_no) ORDER BY s.sort_no, s.id), '[]'::jsonb)
                      FROM public.gpr_stages s WHERE s.gpr_contract_id = k.id))
    INTO v_out FROM public.gpr_contracts k WHERE k.id = v_id;
  RETURN v_out;
END
$$;
-- osp:allow rpc gpr_contract_save authenticated

-- ── Источник листов действующей редакции ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.gpr_source_set(p_object uuid, p_expected_revision uuid, p_source jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_act public.gpr_revisions%ROWTYPE;
  t public.gpr_revisions%ROWTYPE;
  v_target uuid;
  v_in jsonb;
  v_src jsonb;
  v_doc public.object_documents%ROWTYPE;
  v_sheets_set boolean;
  v_was jsonb;
  v_now jsonb;
  v_rows integer;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  PERFORM osp_private.gpr_guard_object(p_object);
  PERFORM osp_private.gpr_lock(p_object);
  SELECT * INTO v_act FROM public.gpr_revisions r WHERE r.object_id = p_object AND r.status = 'active';
  IF v_act.id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP409', 'no_graph');
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_act.id THEN
    PERFORM osp_private.gpr_fail('GP409', 'stale_revision');
  END IF;
  IF p_source IS NULL OR jsonb_typeof(p_source) <> 'object' THEN
    PERFORM osp_private.gpr_fail('GP422', 'invalid', 'source (нужен объект)');
  END IF;
  -- Какая редакция исправляется: действующая или та, на листы которой ссылаются строки действующей.
  v_target := coalesce(osp_private.gpr_uuid(p_source -> 'target_revision_id', 'target_revision_id'), v_act.id);
  SELECT * INTO t FROM public.gpr_revisions r WHERE r.id = v_target AND r.object_id = p_object;
  IF NOT FOUND OR (v_target <> v_act.id AND NOT EXISTS (SELECT 1 FROM public.gpr_rows w WHERE w.revision_id = v_act.id AND w.sheet_revision_id = v_target)) THEN
    PERFORM osp_private.gpr_fail('GP422', 'foreign_id', 'target_revision');
  END IF;
  v_sheets_set := p_source ? 'sheets' AND jsonb_typeof(p_source -> 'sheets') = 'array';

  -- Разбор — теми же правилами, что при загрузке: прежние значения, поверх них присланные.
  v_in := jsonb_build_object('format', t.format, 'source_document_id', t.source_document_id, 'sheet_mode', t.sheet_mode, 'first_page', t.first_page)
          || (SELECT coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) FROM jsonb_each(p_source) AS x(key, value)
              WHERE x.key IN ('source_document_id', 'sheet_mode', 'first_page', 'sheets'));
  v_src := osp_private.gpr_norm_source(p_object, v_in);

  v_was := jsonb_build_object('source_document_id', t.source_document_id, 'source_label', t.source_label, 'sheet_mode', t.sheet_mode,
    'first_page', t.first_page, 'sheets', CASE WHEN v_sheets_set THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('page', s.page, 'file_name', s.file_name, 's3_document_id', s.s3_document_id) ORDER BY s.page), '[]'::jsonb)
                                                                    FROM public.gpr_revision_sheets s WHERE s.revision_id = t.id) END);
  SELECT * INTO v_doc FROM public.object_documents d WHERE d.id = (v_src ->> 'source_document_id')::uuid;
  UPDATE public.gpr_revisions SET
    source_document_id = v_doc.id,
    source_label = CASE WHEN v_doc.id IS NULL THEN NULL ELSE osp_private.gpr_doc_label(v_doc.name, v_doc.document_number, v_doc.document_date) END,
    source_number = v_doc.document_number, source_date = v_doc.document_date,
    sheet_mode = v_src ->> 'sheet_mode', first_page = (v_src ->> 'first_page')::integer
  WHERE id = t.id;
  IF v_sheets_set THEN
    DELETE FROM public.gpr_revision_sheets s WHERE s.revision_id = t.id;
    INSERT INTO public.gpr_revision_sheets (object_id, revision_id, page, s3_document_id, file_name)
    SELECT p_object, t.id, x.page, x.s3_document_id, left(d.file_name, 500)
    FROM jsonb_to_recordset(v_src -> 'sheets') AS x(page integer, s3_document_id uuid)
    JOIN public.s3_documents d ON d.id = x.s3_document_id;
  END IF;
  v_now := jsonb_build_object('source_document_id', v_doc.id, 'source_label', (SELECT r.source_label FROM public.gpr_revisions r WHERE r.id = t.id),
    'sheet_mode', v_src ->> 'sheet_mode', 'first_page', (v_src ->> 'first_page')::integer,
    'sheets', CASE WHEN v_sheets_set THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('page', s.page, 'file_name', s.file_name, 's3_document_id', s.s3_document_id) ORDER BY s.page), '[]'::jsonb)
                                           FROM public.gpr_revision_sheets s WHERE s.revision_id = t.id) END);
  IF v_was IS DISTINCT FROM v_now THEN
    UPDATE public.gpr_revisions SET changes = changes || jsonb_build_array(jsonb_build_object('kind', 'source', 'was', v_was, 'now', v_now,
      'by', osp_private.gpr_actor_name(), 'at', clock_timestamp()))
    WHERE id = t.id;
  END IF;
  SELECT count(*) INTO v_rows FROM public.gpr_rows w WHERE w.revision_id = v_act.id AND w.sheet_revision_id = t.id;
  RETURN jsonb_build_object('revision_id', t.id, 'revision_no', t.revision_no, 'rows_affected', v_rows, 'changed', v_was IS DISTINCT FROM v_now);
END
$$;
-- osp:allow rpc gpr_source_set authenticated

-- ── Удаление договора ГПР ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.gpr_contract_delete(p_id uuid, p_expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_object uuid;
  g public.gpr_contracts%ROWTYPE;
  v_stages integer;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  SELECT x.object_id INTO v_object FROM public.gpr_contracts x WHERE x.id = p_id;
  IF NOT FOUND THEN
    PERFORM osp_private.gpr_fail('GP404', 'not_found', 'gpr_contract');
  END IF;
  PERFORM osp_private.gpr_guard_object(v_object);
  PERFORM osp_private.gpr_lock(v_object);
  SELECT * INTO g FROM public.gpr_contracts x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM osp_private.gpr_fail('GP404', 'not_found', 'gpr_contract');
  END IF;
  IF p_expected_version IS DISTINCT FROM g.row_version THEN
    PERFORM osp_private.gpr_fail('GP409', 'stale_contract');
  END IF;
  SELECT count(*) INTO v_stages FROM public.gpr_stages s WHERE s.gpr_contract_id = p_id;
  DELETE FROM public.gpr_contracts WHERE id = p_id;
  RETURN jsonb_build_object('deleted', true, 'id', p_id, 'stages', v_stages);
END
$$;
-- osp:allow rpc gpr_contract_delete authenticated

-- ── Состояние договоров ГПР в реестре (только чтение) ────────────────────────────────────────────────
-- active — договор этого объекта, не удалён: свежие номер, дата и название подрядчика. deleted — помечен удалённым, moved —
-- перенесён на другой объект, missing — удалён из реестра: слепок (перенесённый договор принадлежит чужому объекту, его данные
-- не отдаются). Других полей договора нет.
CREATE OR REPLACE FUNCTION public.gpr_contract_states(p_object uuid)
  RETURNS TABLE (gpr_contract_id uuid, number text, date date, counterparty text, state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
#variable_conflict use_column
BEGIN
  PERFORM osp_private.gpr_guard_user(false);
  PERFORM osp_private.gpr_guard_object(p_object);
  RETURN QUERY
  SELECT g.id AS gpr_contract_id,
         CASE WHEN k.id IS NOT NULL AND k.object_id = g.object_id AND k.deleted_at IS NULL THEN k.contract_number ELSE g.contract_number END::text AS number,
         CASE WHEN k.id IS NOT NULL AND k.object_id = g.object_id AND k.deleted_at IS NULL THEN k.contract_date ELSE g.contract_date END AS date,
         CASE WHEN k.id IS NOT NULL AND k.object_id = g.object_id AND k.deleted_at IS NULL THEN cp.name ELSE g.counterparty_name END::text AS counterparty,
         CASE WHEN g.contract_id IS NULL OR k.id IS NULL THEN 'missing'
              WHEN k.object_id IS DISTINCT FROM g.object_id THEN 'moved'
              WHEN k.deleted_at IS NOT NULL THEN 'deleted'
              ELSE 'active' END AS state
  FROM public.gpr_contracts g
  LEFT JOIN public.contracts k ON k.id = g.contract_id
  LEFT JOIN public.counterparties cp ON cp.id = k.counterparty_id
  WHERE g.object_id = p_object
  ORDER BY g.created_at, g.id;
END
$$;
-- osp:allow rpc gpr_contract_states authenticated

-- ── Удаление графика ─────────────────────────────────────────────────────────────────────────────────
-- Сотрудник с правкой «Объектов» — только если редакция одна и договоров ГПР нет; иначе администратор. Уходит всё ГПР объекта:
-- редакции со строками и листами, договоры с этапами.
CREATE OR REPLACE FUNCTION public.gpr_delete(p_object uuid, p_expected_revision uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cur public.gpr_revisions%ROWTYPE;
  v_revs integer;
  v_rows integer;
  v_contracts integer;
  v_stages integer;
BEGIN
  PERFORM osp_private.gpr_guard_user(true);
  PERFORM osp_private.gpr_guard_object(p_object);
  PERFORM osp_private.gpr_lock(p_object);
  SELECT * INTO v_cur FROM public.gpr_revisions r WHERE r.object_id = p_object AND r.status = 'active';
  IF v_cur.id IS NULL THEN
    PERFORM osp_private.gpr_fail('GP404', 'not_found', 'graph');
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_cur.id THEN
    PERFORM osp_private.gpr_fail('GP409', 'stale_revision');
  END IF;
  SELECT count(*) INTO v_revs FROM public.gpr_revisions r WHERE r.object_id = p_object;
  SELECT count(*) INTO v_contracts FROM public.gpr_contracts c WHERE c.object_id = p_object;
  IF (v_revs > 1 OR v_contracts > 0) AND NOT public.is_admin() THEN
    PERFORM osp_private.gpr_fail('GP403', 'admin_only');
  END IF;
  SELECT count(*) INTO v_rows FROM public.gpr_rows r WHERE r.object_id = p_object;
  SELECT count(*) INTO v_stages FROM public.gpr_stages s WHERE s.object_id = p_object;
  DELETE FROM public.gpr_contracts WHERE object_id = p_object;
  DELETE FROM public.gpr_revisions WHERE object_id = p_object;
  RETURN jsonb_build_object('deleted', true, 'revisions', v_revs, 'rows', v_rows, 'contracts', v_contracts, 'stages', v_stages);
END
$$;
-- osp:allow rpc gpr_delete authenticated

-- ── Права под одну учётку: чтение ────────────────────────────────────────────────────────────────────
-- Правила по строкам включены и действуют на владельца; пропуск — служебным функциям. Читает сотрудник с просмотром или правкой
-- «Объектов» по объектам своего охвата (по object_id каждой таблицы). INSERT, UPDATE и DELETE нет: пишут только функции gpr_*.
DO $$
DECLARE
  v_table text;
  v_read constant text := '((SELECT public.osp_can(''objects'', ''view'')) OR (SELECT public.osp_can(''objects'', ''edit''))) AND ((SELECT public.osp_object_scope()) IS NULL OR object_id = ANY ((SELECT public.osp_object_scope())::uuid[]))';
  v_wrap constant text := 'CASE WHEN (SELECT osp_private.bypass()) THEN true ELSE ((SELECT osp_private.role_in(''authenticated'')) AND (%s)) END';
BEGIN
  FOREACH v_table IN ARRAY ARRAY['gpr_revisions', 'gpr_revision_sheets', 'gpr_rows', 'gpr_contracts', 'gpr_stages'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON public.%I', v_table);
    EXECUTE format('CREATE POLICY osp_internal ON public.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))', v_table);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_read', v_table);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO PUBLIC USING (%s)', v_table || '_read', v_table, format(v_wrap, v_read));
    INSERT INTO osp_meta.policy_roles VALUES ('public', v_table, v_table || '_read', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
  END LOOP;
END
$$;
-- osp:allow table gpr_revisions authenticated=select
-- osp:allow table gpr_revision_sheets authenticated=select
-- osp:allow table gpr_rows authenticated=select
-- osp:allow table gpr_contracts authenticated=select
-- osp:allow table gpr_stages authenticated=select
