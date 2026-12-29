// Тестовая база выгрузки заявок ДП/ДС (server/osp-api/src/lib/docReviewData.js) на настоящем PostgreSQL: временный кластер
// (tests/psdc/lib/pg.mjs: бинарники из PG_BIN или одноразовый контейнер Docker, PG_TEST_MODE=docker), заготовка схемы портала
// по образцу tests/osp-api/lib/signal-db.mjs, затем настоящие файлы миграций заявок и реестра из migration/yandex/. Заготовка
// берёт настоящие тексты функций там, где они есть (is_admin, osp_can, osp_is_employee, is_negotiation_employee — supabase/
// migrations/20261010_r2ab_employee_only.sql и 20260815; охват объектов — 20270120; корень цепочки договоров —
// 20270122_contracts_reopen_with_live_ds.sql); таблицы, которых в миграциях нет (их создавал прежний портал), — по
// migration/schema/prod-schema.sql (подмножество колонок).
//
// Применяются настоящие файлы, без правок: 20261014 (sha256), 20261113 (доска), 20261124 (шаги, обсуждение), 20261228,
// 20270101, 20270102 (автор заявки, защита файлов), 20270123 (номер заявки), 20270216 (история, файлы обсуждения, content_etag),
// 20270221 (тендер заявки), 20270225 (contracts.doc_check_request_id и связанные функции).
// Из 20270219 берётся только раздел 1 — ограничение «dp | ds | dp_conclusion»: остальное переносит таблицы прежнего раздела
// /dp-requests, которых в тестовой базе нет. 20270226 и 20270228 не применяются: их триггеры сами заводят записи реестра на
// каждую вставку заявки, а выгрузка читает только готовые записи (договор создаётся сидером явно).
// Служебные функции получают отметку пропуска, как при загрузке в базу Яндекса (load-single-owner.sql, шаг 3): тогда права и
// история работают, когда пишет сам сотрудник (db.write({ userId })).
// Триггеры doc_check_requests_write_guard (автор := вошедший), doc_check_dp_conclusion_contract (запись реестра сама) и
// doc_check_request_comments_stamp (время, автор и снимок вложений сообщения ставит база) выключены: сидер задаёт автора, время
// и связи явно, как данные уже существуют.
//
//   const db = await startDocReviewDb()
//   const sdb = await db.serverDb()               // настоящая обёртка server/osp-api/src/lib/db.js
//   const seed = db.seed
//   const obj = seed.object({ name: 'Тест: объект', code: 'ТЕСТ' })
//   const cp = seed.counterparty({ name: 'ООО Тест', inn: '7700000000' })
//   const req = seed.request({ type: 'ds', object: obj, counterparty: cp })     // → id
//   seed.file({ owner: req, name: 'ДС.docx', category: 'general' })
//   await db.stop()
//
// Данные — только синтетика (идентификаторы вида …-0000-4000-8000-…). Нужны зависимости сервера (npm ci --prefix server/osp-api).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { TestDatabase, pgAvailable } from '../../psdc/lib/pg.mjs'
import { OWNER, ROOT, SERVER, createSeeders, prelude as signalPrelude, uuid } from './signal-db.mjs'

export { OWNER, ROOT, SERVER, uuid }

const depsOk = fs.existsSync(path.join(SERVER, 'node_modules', 'pg'))
export const docReviewDbSkip = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : !pgAvailable() ? 'нет PostgreSQL (бинарники или Docker)' : false

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

// Текст функции из файла миграции: от «CREATE [OR REPLACE] FUNCTION <имя>(» до первой строки «$$;» (или «$$ LANGUAGE …;»).
function fnText(file, name) {
  const text = read(...file)
  const start = text.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\(`))
  if (start < 0) throw new Error(`doc-review-db: в ${file.join('/')} нет функции ${name}`)
  const rest = text.slice(start)
  const end = rest.search(/\n\s*\$\$[^\n]*;\s*\n/)
  if (end < 0) throw new Error(`doc-review-db: не найден конец функции ${name}`)
  const close = rest.indexOf(';', end)
  return rest.slice(0, close + 1)
}

// Раздел файла от строки с маркером начала до строки с маркером конца (маркеры — подстроки, конец не входит).
function section(file, from, to) {
  const text = read(...file)
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  if (start < 0 || end < 0) throw new Error(`doc-review-db: в ${file.join('/')} нет раздела «${from}» … «${to}»`)
  return text.slice(start, end)
}

const policy = (table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY osp_internal ON ${table} FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));`

// Таблицы прежнего портала, которых нет в миграциях Яндекса: колонки — как в migration/schema/prod-schema.sql (подмножество).
// contracts, objects, counterparties, user_roles, contract_counterparties — из заготовки signal-db.mjs; здесь им добавлено
// недостающее. Колонки с деньгами и контактами нужны затем, чтобы тесты проверяли: в пакете их нет.
function portalBase() {
  return `
CREATE SCHEMA osp_meta;
CREATE TABLE osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
  PRIMARY KEY (schema_name, table_name, policy_name));
CREATE TABLE public.tenders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
${policy('public.tenders')}

ALTER TABLE public.contracts
  ADD COLUMN contract_amount numeric(15,2), ADD COLUMN gp_amount numeric(15,2), ADD COLUMN vat_rate numeric(5,2),
  ADD COLUMN currency varchar(3) NOT NULL DEFAULT 'RUB', ADD COLUMN amount_includes_vat boolean NOT NULL DEFAULT true,
  ADD COLUMN warranty_retention_percent numeric(5,2), ADD COLUMN warranty_retention_period varchar(100), ADD COLUMN warranty_period varchar(100),
  ADD COLUMN work_start_date date, ADD COLUMN work_end_date date, ADD COLUMN accepted_date date, ADD COLUMN signed_date date,
  ADD COLUMN tender_id uuid, ADD COLUMN document_link text, ADD COLUMN work_name text, ADD COLUMN folder_path text,
  ADD COLUMN gen_director_name text, ADD COLUMN phone text, ADD COLUMN email text, ADD COLUMN bsm text, ADD COLUMN comments text,
  ADD COLUMN psdc_total numeric(20,2), ADD COLUMN changed_fields text[] NOT NULL DEFAULT '{}';
-- Корень цепочки считает настоящая функция: у dp корень — он сам, у ДС — корень родителя (и правила цепочек ДС).
DROP TRIGGER trg_contracts_hierarchy_guard ON public.contracts;
${fnText(['migration', 'yandex', '20270122_contracts_reopen_with_live_ds.sql'], 'public.contracts_hierarchy_guard')}
CREATE TRIGGER trg_contracts_hierarchy_guard BEFORE INSERT OR UPDATE ON public.contracts FOR EACH ROW EXECUTE FUNCTION public.contracts_hierarchy_guard();

CREATE TABLE public.contract_appendices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  appendix_number text, name text, responsible text, status text, sort_order integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), notes text,
  parent_id uuid REFERENCES public.contract_appendices(id) ON DELETE CASCADE, number_manual boolean DEFAULT false,
  approved_object boolean DEFAULT false, approved_counterparty boolean DEFAULT false);
${policy('public.contract_appendices')}

CREATE TABLE public.s3_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type text NOT NULL, owner_id uuid NOT NULL, s3_key text NOT NULL, file_name text NOT NULL, mime_type text,
  size_bytes bigint, notes text, uploaded_by uuid, uploaded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(), doc_category text NOT NULL DEFAULT 'general');
CREATE INDEX idx_s3_documents_owner ON public.s3_documents (owner_type, owner_id);
${policy('public.s3_documents')}

-- Заявки доски: таблицы 20260905 (supabase/migrations/20260905_doc_check_requests.sql) — как на проде до миграций Яндекса.
CREATE TABLE public.doc_check_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid REFERENCES public.objects(id) ON DELETE SET NULL,
  counterparty_id uuid REFERENCES public.counterparties(id) ON DELETE SET NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('dp', 'ds')),
  doc_number text, doc_date date,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('cancelled', 'no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan')),
  notes text, sort_order integer NOT NULL DEFAULT 0, deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by_name text);
${policy('public.doc_check_requests')}
CREATE TABLE public.doc_check_request_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.doc_check_requests(id) ON DELETE CASCADE,
  event_type text NOT NULL, field_name text, old_value jsonb, new_value jsonb, description text,
  changed_at timestamptz NOT NULL DEFAULT now(), changed_by_role text, changed_by_name text);
${policy('public.doc_check_request_audit_log')}
${fnText(['supabase', 'migrations', '20261010_r2ab_employee_only.sql'], 'public.osp_is_employee')}
${fnText(['supabase', 'migrations', '20261010_r2ab_employee_only.sql'], 'public.is_negotiation_employee')}
`
}

// Файлы миграций: порядок — как в migration/yandex/README.md (по дате в имени).
const MIGRATIONS = [
  '20261014_s3_documents_sha256.sql',
  '20261113_doc_check_board.sql',
  '20261124_doc_check_card.sql',
  '20261228_doc_check_created_guard.sql',
  '20270101_doc_check_object_scope.sql',
  '20270102_doc_check_create.sql',
  '20270123_doc_check_request_number.sql',
  '20270216_doc_check_chat_history.sql',
]
const MIGRATIONS_AFTER = [
  '20270221_doc_check_tender_link.sql',
  '20270225_dp_conclusion_registry_contract.sql',
]

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const arr = (a, type) => `array[${(a || []).map(lit).join(',')}]::${type}[]`
const jsonLit = (v) => (v === undefined ? 'null' : `${lit(JSON.stringify(v))}::jsonb`)

export function schemaText() {
  const files = (names) => names.map((n) => `-- ${n}\n${read('migration', 'yandex', n)}`).join('\n')
  return `${signalPrelude()}
${portalBase()}
${files(MIGRATIONS)}
-- 20270219_doc_check_dp_conclusion.sql, раздел 1: третий вид заявки.
${section(['migration', 'yandex', '20270219_doc_check_dp_conclusion.sql'], '-- ── 1. Третий тип заявки', '-- ── 2. Резерв')}
-- 20270430_doc_check_doc_types.sql, раздел 1: шесть новых типов рядом с архивными.
${section(['migration', 'yandex', '20270430_doc_check_doc_types.sql'], '-- ── 1. Типы', '-- ── 2. Архивный тип')}
${files(MIGRATIONS_AFTER)}
-- Служебные функции (SECURITY DEFINER) работают под отметкой пропуска, как после загрузки в базу Яндекса
-- (migration/target/sql/load-single-owner.sql, шаг 3): иначе osp_can, is_negotiation_employee и триггеры истории не видят user_roles
-- и таблицы заявок под правилами по строкам, когда пишет сам сотрудник (db.write({ userId })).
DO $mark$
DECLARE f record;
BEGIN
  FOR f IN SELECT p2.oid::regprocedure AS sig FROM pg_proc p2 JOIN pg_namespace n ON n.oid = p2.pronamespace
           WHERE n.nspname = 'public' AND p2.prosecdef ORDER BY 1 LOOP
    EXECUTE format('ALTER FUNCTION %s SET application_name = %L', f.sig, 'osp:internal');
  END LOOP;
END
$mark$;
-- Строку user_roles видит её владелец (prod-schema.sql: user_roles_select_self_or_admin): по ней триггер сообщения ставит имя автора.
CREATE POLICY user_roles_select_self_or_admin ON public.user_roles FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (user_id = (SELECT auth.uid()) OR (SELECT public.is_admin()))) END);
ALTER TABLE public.doc_check_requests DISABLE TRIGGER doc_check_requests_write_guard;
ALTER TABLE public.doc_check_requests DISABLE TRIGGER doc_check_dp_conclusion_contract;
ALTER TABLE public.doc_check_request_comments DISABLE TRIGGER doc_check_request_comments_stamp;
`
}

export async function startDocReviewDb() {
  if (docReviewDbSkip) throw new Error(`doc-review-db: ${docReviewDbSkip}`)
  const pgdb = new TestDatabase()
  pgdb.start()
  let counter = 0x2000
  const dbs = []
  const clients = []
  const nextId = (kind) => uuid(kind, ++counter)

  pgdb.exec(`CREATE ROLE ${OWNER} LOGIN;
    GRANT CREATE, CONNECT ON DATABASE psdc_test TO ${OWNER};
    GRANT CREATE ON SCHEMA public TO ${OWNER};`)
  pgdb.exec(`SET ROLE ${OWNER};\nSET application_name = 'osp:internal';\n${schemaText()}`)

  const api = {
    pgdb,
    port: pgdb.port,
    url: `postgres://${OWNER}@127.0.0.1:${pgdb.port}/psdc_test`,

    // Служебная операция (отметка osp:internal): правила по строкам пропускают, auth.uid() пуст. Результат — вывод psql.
    sql(text) {
      return String(pgdb.exec(`SET ROLE ${OWNER};\nSET application_name = 'osp:internal';\n${String(text).trim().replace(/;?\s*$/, ';')}`)).trim()
    },

    // Настоящая обёртка osp-api: db.read(who, fn, opts) / db.write(who, fn).
    async serverDb(options = {}) {
      const { createDb } = await import(path.join(SERVER, 'src', 'lib', 'db.js'))
      const sdb = createDb({ url: api.url, max: 4, lockTimeoutMs: 2000, ...options })
      dbs.push(sdb)
      return sdb
    },
    // Отдельный сеанс pg.Client под владельцем: запись «между запросами» чужой транзакции, проверки снимка.
    async connect() {
      const require = createRequire(path.join(SERVER, 'package.json'))
      const { Client } = require('pg')
      const client = new Client({ host: '127.0.0.1', port: pgdb.port, user: OWNER, database: 'psdc_test', application_name: 'osp:internal' })
      await client.connect()
      clients.push(client)
      return client
    },

    async stop() {
      for (const c of clients) { try { await c.end() } catch { /* закрыт */ } }
      for (const d of dbs) { try { await d.close() } catch { /* закрыт */ } }
      pgdb.stop()
    },
    // На время fn включены настоящие триггеры, которые сидер выключает (автор и права заявки, имя и время сообщения): сотрудник
    // пишет через db.write({ userId }, …) так, как на проде. После — снова выключены.
    async withRealTriggers(fn) {
      const toggle = (state) => api.sql(`ALTER TABLE public.doc_check_requests ${state} TRIGGER doc_check_requests_write_guard;
        ALTER TABLE public.doc_check_request_comments ${state} TRIGGER doc_check_request_comments_stamp`)
      toggle('ENABLE')
      try { return await fn() } finally { toggle('DISABLE') }
    },
    uuid,
    id: nextId,
    lit,
  }

  const base = createSeeders({ sql: api.sql, nextId })
  const one = (text) => api.sql(text).split('\n')[0]

  api.seed = {
    object: base.object,
    counterparty: base.counterparty,
    // Сотрудник справочника (user_roles): lawyer, economist, admin… Имя — full_name; email — только для проверки, что он не уходит.
    // docCheck — право раздела «Заявки на проверку» у роли ('view' | 'edit' | null): нужно, когда сотрудник пишет в базу сам
    // (db.write({ userId }) с настоящими триггерами, withRealTriggers); права общие для всей роли.
    employee({ id = nextId('emp'), role = 'lawyer', fullName = `Юрист ОСП ${id.slice(-4)}`, email = `emp${id.slice(-6)}@example.invalid`, approved = true,
      counterparty = null, docCheck = null } = {}) {
      base.role(role, { contracts: 'view' })
      if (docCheck) {
        api.sql(`INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES (${lit(role)}, 'doc_check_requests', true, ${docCheck === 'edit'})
          ON CONFLICT (role, section) DO UPDATE SET can_view = true, can_edit = EXCLUDED.can_edit`)
      }
      api.sql(`INSERT INTO public.user_roles (user_id, role, is_approved, full_name, email, counterparty_id)
        VALUES (${lit(id)}, ${lit(role)}, ${approved}, ${lit(fullName)}, ${lit(email)}, ${lit(counterparty)})`)
      return id
    },
    tender({ id = nextId('tnd'), name = 'Тест: тендер' } = {}) {
      api.sql(`INSERT INTO public.tenders (id, name) VALUES (${lit(id)}, ${lit(name)})`)
      return id
    },

    // Заявка доски. number — постоянный номер (иначе следующий по счётчику). Время — ISO-строки с любой точностью.
    request({ id = nextId('req'), number = null, type = 'ds', status = 'new', priority = null, labels = [], dueDate = null, docNumber = null,
      docDate = null, notes = null, emailLink = null, object = null, counterparty = null, tender = null, createdBy = null,
      createdByName = 'Сотрудник ОСП', assignees = [], manualAssignees = [], psdcResponsible = null, color = null, sortOrder = 0,
      createdAt = '2026-12-10T07:12:31.512345Z', archivedAt = null, deletedAt = null } = {}) {
      api.sql(`INSERT INTO public.doc_check_requests (id, ${number == null ? '' : 'request_number, '}object_id, counterparty_id, doc_type, doc_number, doc_date,
          status, notes, sort_order, deleted_at, created_at, updated_at, created_by_name, created_by, assignee_ids, due_date, priority, color, labels,
          archived_at, email_link, manual_assignees, psdc_responsible_id, tender_id)
        ${number == null ? '' : 'OVERRIDING SYSTEM VALUE'}
        VALUES (${lit(id)}, ${number == null ? '' : `${Number(number)}, `}${lit(object)}, ${lit(counterparty)}, ${lit(type)}, ${lit(docNumber)}, ${lit(docDate)},
          ${lit(status)}, ${lit(notes)}, ${Number(sortOrder)}, ${lit(deletedAt)}, ${lit(createdAt)}, ${lit(createdAt)}, ${lit(createdByName)}, ${lit(createdBy)},
          ${arr(assignees, 'uuid')}, ${lit(dueDate)}, ${lit(priority)}, ${lit(color)}, ${arr(labels, 'text')},
          ${lit(archivedAt)}, ${lit(emailLink)}, ${arr(manualAssignees, 'text')}, ${lit(psdcResponsible)}, ${lit(tender)})`)
      return id
    },
    // Правка полей заявки служебной операцией (триггеры истории от базы без вошедшего ничего не пишут).
    updateRequest(id, set) {
      const cols = { sortOrder: 'sort_order', color: 'color', status: 'status', notes: 'notes', assignees: 'assignee_ids', manualAssignees: 'manual_assignees',
        psdcResponsible: 'psdc_responsible_id', deletedAt: 'deleted_at', archivedAt: 'archived_at' }
      const value = (k, v) => (k === 'assignees' ? arr(v, 'uuid') : k === 'manualAssignees' ? arr(v, 'text') : k === 'sortOrder' ? Number(v) : lit(v))
      const parts = Object.entries(set).map(([k, v]) => `${cols[k]} = ${value(k, v)}`)
      api.sql(`UPDATE public.doc_check_requests SET ${parts.join(', ')} WHERE id = ${lit(id)}`)
    },
    step({ request, id = nextId('stp'), title = 'Сверить реквизиты', done = false, sortOrder = 0, createdAt = '2026-12-10T08:00:00Z' } = {}) {
      api.sql(`INSERT INTO public.doc_check_request_steps (id, request_id, title, is_done, sort_order, created_at)
        VALUES (${lit(id)}, ${lit(request)}, ${lit(title)}, ${done}, ${Number(sortOrder)}, ${lit(createdAt)})`)
      return id
    },
    // Сообщение обсуждения. files — id файлов doc_check_chat этой заявки: в attachments пишется снимок (как триггер базы).
    // attachmentIds — «висящие» id в снимке (файла уже нет): для проверки, что в fileIds попадают только файлы из пакета.
    message({ request, id = nextId('msg'), at = '2026-12-11T08:00:00.000Z', authorId = null, authorName = 'Юрист ОСП', body = 'Замечания во вложении', files = [], attachmentIds = [] } = {}) {
      const snap = [...files, ...attachmentIds].map((f) => ({ id: f, file_name: `снимок-${String(f).slice(-4)}.png`, mime_type: 'image/png', size_bytes: 10, sha256: null, s3_key: 'не-для-выдачи' }))
      api.sql(`INSERT INTO public.doc_check_request_comments (id, request_id, author_user_id, author_name, body, created_at, attachments)
        VALUES (${lit(id)}, ${lit(request)}, ${lit(authorId)}, ${lit(authorName)}, ${lit(body)}, ${lit(at)}, ${jsonLit(snap)})`)
      return id
    },
    // Запись истории заявки (служебная вставка: без вошедшего триггер журнала пропускает). Описание по умолчанию пустое: настоящий
    // триггер (20270216) пишет смену статуса и полей без описания; у файловых событий описание — «часть: имя файла».
    history({ request, id = nextId('his'), at = '2026-12-11T07:40:10.250Z', event = 'status_changed', field = 'status', old = 'new', next = 'in_progress',
      description = null, actorName = 'Юрист ОСП', actorRole = 'lawyer' } = {}) {
      api.sql(`INSERT INTO public.doc_check_request_audit_log (id, request_id, event_type, field_name, old_value, new_value, description, changed_at,
          changed_by_role, changed_by_name)
        VALUES (${lit(id)}, ${lit(request)}, ${lit(event)}, ${lit(field)}, ${jsonLit(old)}, ${jsonLit(next)}, ${lit(description)}, ${lit(at)},
          ${lit(actorRole)}, ${lit(actorName)})`)
      return id
    },
    // Файл заявки (owner — id заявки), записи реестра (ownerType 'contract') или чужого владельца (ownerType 'tender').
    file({ owner, ownerType = 'doc_check_request', id = nextId('fil'), category = 'general', name = 'Документ.docx', size = 4821,
      mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256 = null, etag = '"etag-1"',
      at = '2026-12-10T07:15:02.004Z', uploadedBy = null, uploadedByName = 'Сотрудник ОСП', notes = null, key = null } = {}) {
      api.sql(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, notes, uploaded_by, uploaded_by_name,
          created_at, doc_category, sha256, content_etag)
        VALUES (${lit(id)}, ${lit(ownerType)}, ${lit(owner)}, ${lit(key || `${ownerType}/${owner}/${id}`)}, ${lit(name)}, ${lit(mime)}, ${size == null ? 'null' : Number(size)},
          ${lit(notes)}, ${lit(uploadedBy)}, ${lit(uploadedByName)}, ${lit(at)}, ${lit(category)}, ${lit(sha256)}, ${lit(etag)})`)
      return id
    },
    renameFile(id, name) { api.sql(`UPDATE public.s3_documents SET file_name = ${lit(name)} WHERE id = ${lit(id)}`) },
    setSha256(id, sha256) { api.sql(`UPDATE public.s3_documents SET sha256 = ${lit(sha256)} WHERE id = ${lit(id)}`) },

    // Запись реестра: договор (dp) или ДС (ds_vor | ds_extra с parent). Деньги и контакты заданы нарочно — в пакет не попадают.
    // counterparties — id контрагентов по порядку (sort_order); request — заявка, из которой запись создана.
    contract({ id = nextId('ctr'), type = 'dp', status = 'in_work', number = null, date = null, subject = null, object = null, counterparties = [],
      parent = null, request = null, tender = null, acceptedDate = null, signedDate = null, createdAt = '2026-12-10T07:12:31.900123Z', deletedAt = null,
      amount = 1234567.89, gpAmount = 111.11, vatRate = 20, phone = '+7 000 000-00-00', email = 'contract@example.invalid',
      director = 'Директоров Д. Д.', comments = 'Тест: комментарий с суммой 1 000 ₽', bsm = 'Тест: БСМ', parties = true, partyOrders = null } = {}) {
      api.sql(`INSERT INTO public.contracts (id, contract_number, contract_date, object_id, counterparty_id, status, record_type, parent_contract_id,
          doc_check_request_id, tender_id, accepted_date, signed_date, work_name, created_at, updated_at, deleted_at, contract_amount, gp_amount, vat_rate,
          phone, email, gen_director_name, comments, bsm)
        VALUES (${lit(id)}, ${lit(number)}, ${lit(date)}, ${lit(object)}, ${lit(counterparties[0] ?? null)}, ${lit(status)}, ${lit(type)}, ${lit(parent)},
          ${lit(request)}, ${lit(tender)}, ${lit(acceptedDate)}, ${lit(signedDate)}, ${lit(subject)}, ${lit(createdAt)}, ${lit(createdAt)}, ${lit(deletedAt)},
          ${amount}, ${gpAmount}, ${vatRate}, ${lit(phone)}, ${lit(email)}, ${lit(director)}, ${lit(comments)}, ${lit(bsm)})`)
      for (const [i, cp] of (parties ? counterparties : []).entries()) {
        const order = partyOrders ? partyOrders[i] : i
        api.sql(`INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order) VALUES (${lit(id)}, ${lit(cp)}, ${order == null ? 'null' : Number(order)})`)
      }
      return id
    },
    appendix({ contract, id = nextId('app'), parent = null, number = null, manual = false, sortOrder = 1, name = 'ПСДЦ', approvedObject = true,
      approvedCounterparty = false, notes = null } = {}) {
      api.sql(`INSERT INTO public.contract_appendices (id, contract_id, parent_id, appendix_number, number_manual, sort_order, name, approved_object,
          approved_counterparty, notes)
        VALUES (${lit(id)}, ${lit(contract)}, ${lit(parent)}, ${lit(number)}, ${manual}, ${sortOrder == null ? 'null' : Number(sortOrder)}, ${lit(name)}, ${approvedObject},
          ${approvedCounterparty}, ${lit(notes)})`)
      return id
    },
    // Синтетическая нагрузка для замера индекса: requests заявок (по 10 файлов каждая, каждый третий — вложение обсуждения с
    // сообщением), 100 000 записей истории на 3 000 заявок (по 33 на заявку; при другом числе заявок — пропорционально), договоры с
    // ДС на каждую из первых requests / 3 заявок со сторонами, приложениями и файлами. Номера заявок — от 100001 (идентичность
    // GENERATED ALWAYS обходится OVERRIDING SYSTEM VALUE). Одним вызовом psql; в конце ANALYZE — как у базы с autovacuum.
    synthetic({ requests = 3000, objectId, counterpartyId, staff = [] } = {}) {
      const uid = (prefix, g) => `('${prefix}-0000-4000-8000-' || lpad(to_hex(${g}), 12, '0'))::uuid`
      const files = requests * 10
      const history = requests * 100000 / 3000
      const contracts = Math.floor(requests / 3)
      api.sql(`
        INSERT INTO public.doc_check_requests (id, request_number, object_id, counterparty_id, doc_type, doc_number, doc_date, status, notes, created_at, updated_at,
            created_by_name, labels, assignee_ids, due_date, priority)
          OVERRIDING SYSTEM VALUE
        SELECT ${uid('a1000000', 'g')}, 100000 + g, ${lit(objectId)}, ${lit(counterpartyId)}, (ARRAY['dp','ds','dp_conclusion'])[1 + g % 3],
               'Н-' || g, DATE '2026-01-01' + (g % 300), (ARRAY['new','in_progress','edo','signal','accounting','done','awaiting_scan'])[1 + g % 7],
               'Синтетическая заявка ' || g, TIMESTAMPTZ '2026-01-01' + g * interval '7 minutes', TIMESTAMPTZ '2026-01-01',
               'Синтетика', ARRAY['метка'], ${arr(staff, 'uuid')}, DATE '2026-12-31', 'normal'
        FROM generate_series(1, ${requests}) g;
        -- Файлы: по 10 на заявку; каждый третий — вложение обсуждения (на них есть сообщения), остальные — документы.
        INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, uploaded_by_name, created_at, doc_category, sha256, content_etag)
        SELECT ${uid('a2000000', 'g')}, 'doc_check_request', ${uid('a1000000', '1 + (g - 1) / 10')}, 'k/' || g, 'Файл ' || g || '.docx', 'application/octet-stream', 1000 + g,
               'Синтетика', TIMESTAMPTZ '2026-02-01' + g * interval '1 minute',
               CASE g % 3 WHEN 0 THEN 'doc_check_chat' WHEN 1 THEN 'general' ELSE 'doc_check_concept_agreement' END,
               CASE WHEN g % 5 = 0 THEN NULL ELSE md5(g::text) || md5((g + 1)::text) END, '"e' || g || '"'
        FROM generate_series(1, ${files}) g;
        INSERT INTO public.doc_check_request_comments (id, request_id, author_name, body, created_at, attachments)
        SELECT ${uid('a3000000', 'g')}, ${uid('a1000000', '1 + (g * 3 - 1) / 10')}, 'Синтетика', 'Сообщение ' || g,
               TIMESTAMPTZ '2026-03-01' + g * interval '1 minute',
               jsonb_build_array(jsonb_build_object('id', ${uid('a2000000', 'g * 3')}, 'file_name', 'снимок'))
        FROM generate_series(1, ${Math.floor(files / 3)}) g;
        -- Записи истории.
        INSERT INTO public.doc_check_request_audit_log (id, request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
        SELECT ${uid('a4000000', 'g')}, ${uid('a1000000', `1 + (g - 1)::bigint * ${requests} / ${history}`)}, 'field_updated', 'notes', to_jsonb('было ' || g), to_jsonb('стало ' || g),
               'Правка ' || g, TIMESTAMPTZ '2026-04-01' + g * interval '1 minute', 'lawyer', 'Синтетика'
        FROM generate_series(1, ${history}) g;
        -- Записи реестра: договор и ДС на каждую из первых заявок (стороны, приложения, файлы).
        INSERT INTO public.contracts (id, contract_number, contract_date, object_id, counterparty_id, status, record_type, doc_check_request_id, work_name, contract_amount)
        SELECT ${uid('a5000000', 'g')}, 'С-' || g, DATE '2026-01-01', ${lit(objectId)}, ${lit(counterpartyId)}, 'in_work', 'dp', ${uid('a1000000', 'g')}, 'Синтетика ' || g, 1000.5
        FROM generate_series(1, ${contracts}) g;
        INSERT INTO public.contracts (id, contract_number, object_id, counterparty_id, status, record_type, parent_contract_id, work_name)
        SELECT ${uid('a6000000', 'g')}, '1', ${lit(objectId)}, ${lit(counterpartyId)}, 'in_work', 'ds_extra', ${uid('a5000000', 'g')}, 'ДС ' || g
        FROM generate_series(1, ${contracts}) g;
        INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
        SELECT ${uid('a5000000', 'g')}, ${lit(counterpartyId)}, 0 FROM generate_series(1, ${contracts}) g;
        INSERT INTO public.contract_appendices (contract_id, appendix_number, name, sort_order)
        SELECT ${uid('a5000000', '1 + (g - 1) / 4')}, NULL, 'Приложение ' || g, g % 4 FROM generate_series(1, ${contracts * 4}) g;
        INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, size_bytes, created_at, doc_category)
        SELECT ${uid('a7000000', 'g')}, 'contract', ${uid('a5000000', '1 + (g - 1) / 3')}, 'c/' || g, 'Запись ' || g || '.pdf', 500, TIMESTAMPTZ '2026-05-01' + g * interval '1 minute', 'general'
        FROM generate_series(1, ${contracts * 3}) g;
        ANALYZE;`)
      return { requests, files, history, contracts: contracts * 2 }
    },
    setContract(id, set) {
      const cols = { status: 'status', number: 'contract_number', deletedAt: 'deleted_at', request: 'doc_check_request_id' }
      const parts = Object.entries(set).map(([k, v]) => `${cols[k]} = ${lit(v)}`)
      api.sql(`UPDATE public.contracts SET ${parts.join(', ')} WHERE id = ${lit(id)}`)
    },
  }
  api.one = one
  return api
}
