// Данные API выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», разделы 2 и 4.2–4.7): пакет заявки, пакет записи реестра,
// индекс и отбор файлов для выдачи. Единственный модуль, который это строит: индекс получает хеш каждого элемента от тех же
// пакетов, собранных тем же кодом, поэтому хеши индекса и пакетов совпадают по построению.
//
//   const data = createDocReviewData(db)          // db — обёртка lib/db.js
//   await data.requestPackage(id)                 // пакет заявки или null (ID не UUID, заявки нет)
//   await data.contractPackage(id)                // пакет записи реестра или null (нет записи или она вне охвата)
//   await data.index()                            // { body, etag }: кеш хешей не дольше 60 с (ТЗ, п. 4.2)
//   await data.fileForDownload(id)                // служебные поля файла для выдачи или null
//
// Один снимок. Внешние функции читают через db.read(null, fn, { repeatableRead: true }): все запросы пакета или индекса видят
// одно состояние базы, запись между запросами в него не попадает. Низкоуровневые buildRequestPackage / buildContractPackage /
// buildIndex / fileForDownload принимают уже открытую транзакцию (tx) — снимок открывает вызывающий.
//
// Охват (ТЗ, раздел 2).
//   • Заявки — все: любой тип и статус, архивные и удалённые.
//   • Записи реестра — семья каждой записи, созданной из заявки (contracts.doc_check_request_id): основной договор и все записи,
//     для которых он основной. Корень записи — contracts.root_contract_id: у основного договора он равен его id (триггер
//     contracts_hierarchy_guard), у ДС — id основного договора; у записи без корня (пусто) корнем считается она сама. Семья корня —
//     он сам и все записи с таким корнем: coalesce(root_contract_id, id) совпадает с корнем какой-либо записи из заявки. Удалённые
//     записи (deleted_at) входят в охват, у пакета есть deletedAt. Записи без связи с заявкой ни напрямую, ни через семью не входят.
//   • Файлы — файлы заявок (категории doc_check_concept_agreement, прочие и doc_check_chat, кроме черновиков обсуждения: файл
//     doc_check_chat, не указанный ни в одном doc_check_request_comments.attachments этой заявки) и все файлы записей семьи.
//
// Поля — явный список, без select *: суммы, НДС, контакты, телефоны, почта, история договора, sort_order, color, ключ объекта и
// content_etag в ответ не попадают. Нормализация: время — UTC RFC 3339 с миллисекундами (микросекунды отбрасываются, не
// округляются — to_char ... MS), даты — ГГГГ-ММ-ДД, UUID — нижний регистр, каждое поле присутствует всегда (null или []).
// Имена сотрудников, которых база хранит снимком (автор заявки, автор сообщения, загрузивший файл, автор записи истории), отдаются
// как записаны; исполнители и ответственный за ПСДЦ — текущее ФИО из user_roles (без почты: пусто — name null).
//
// Отметки о прочтении (doc_check_talk_reads, функции doc_check_talk_*) не читаются и не вызываются.
import { etagOf, stateHash } from './docReviewHash.js'

export const SCHEMA_VERSION = 1
// Предел кеша хешей индекса — ТЗ, п. 4.2: «не более 60 секунд».
export const INDEX_CACHE_MAX_MS = 60_000
const SNAPSHOT = Object.freeze({ repeatableRead: true })

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value)

// ── SQL: форматы и охват ────────────────────────────────────────────────────────────────────────────────
// Время: UTC, миллисекунды (to_char MS отбрасывает остаток микросекунд, а не округляет); дата без времени.
const ts = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`

// Запись реестра входит в охват, если она — в семье записи, созданной из заявки (см. правило в шапке). alias — псевдоним
// таблицы contracts в запросе. Единственное место правила: пакеты записей, их приложения и контрагенты, файлы записей.
export function contractScopeSql(alias = 'c') {
  return `COALESCE(${alias}.root_contract_id, ${alias}.id) IN (
    SELECT COALESCE(sd.root_contract_id, sd.id) FROM public.contracts sd WHERE sd.doc_check_request_id IS NOT NULL)`
}

// Файл входит в выгрузку: у заявки — любой, кроме черновика обсуждения (файл doc_check_chat, не указанный в attachments ни
// одного сообщения этой заявки); у записи реестра из охвата — любой. Единственное место условия: и пакеты, и выдача файла
// (fileForDownload) берут отбор отсюда, поэтому файла «вне пакета» отдать нельзя. alias — псевдоним s3_documents.
export function fileScopeSql(alias = 's') {
  return `(
    (${alias}.owner_type = 'doc_check_request'
      AND EXISTS (SELECT 1 FROM public.doc_check_requests rq WHERE rq.id = ${alias}.owner_id)
      AND (${alias}.doc_category IS DISTINCT FROM 'doc_check_chat'
           OR EXISTS (SELECT 1 FROM public.doc_check_request_comments cm
                      WHERE cm.request_id = ${alias}.owner_id
                        AND cm.attachments @> jsonb_build_array(jsonb_build_object('id', ${alias}.id)))))
    OR (${alias}.owner_type = 'contract'
      AND EXISTS (SELECT 1 FROM public.contracts ct WHERE ct.id = ${alias}.owner_id AND ${contractScopeSql('ct')}))
  )`
}

// До конца транзакции: без JIT. Правила по строкам на таблицах заявок и файлов раздувают оценку стоимости запроса, планировщик
// включает JIT, и компиляция выражений занимает больше самого чтения (замер на 30 000 файлов: 0,6 с вместо 0,05 с на запрос).
// set_config(…, true) действует только до конца этой транзакции и на следующий запрос пула не переходит.
const tune = (tx) => tx.query("select set_config('jit', 'off', true)")

// ── Сборка ──────────────────────────────────────────────────────────────────────────────────────────────
const lower = (value) => (value == null ? null : String(value).toLowerCase())
const num = (value) => (value == null ? null : Number(value))
const person = (id, name) => ({ id: lower(id), name: name ?? null })
// Сравнение строк по кодовым единицам, не по локали: порядок не зависит от сортировки базы и настроек Node.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const byAtThenId = (a, b) => cmp(a.at, b.at) || cmp(a.id, b.id)
const byUploadedThenId = (a, b) => cmp(a.uploadedAt, b.uploadedAt) || cmp(a.id, b.id)

function group(rows, key) {
  const map = new Map()
  for (const row of rows) {
    const k = row[key]
    const list = map.get(k)
    if (list) list.push(row)
    else map.set(k, [row])
  }
  return map
}

// Пустое или равное самой записи значение родителя и корня — null (у основного договора оба null).
const link = (value, ownId) => (value == null || value === ownId ? null : value)

function fileView(row) {
  return {
    id: row.id,
    category: row.doc_category,
    name: row.file_name,
    size: num(row.size_bytes),
    mime: row.mime_type ?? null,
    sha256: row.sha256 ?? null,
    uploadedAt: row.uploaded_at,
    uploadedBy: person(row.uploaded_by, row.uploaded_by_name),
    note: row.notes ?? null,
  }
}

const FILE_COLUMNS = `s.id, s.owner_id, s.doc_category, s.file_name, s.size_bytes, s.mime_type, s.sha256, ${ts('s.created_at')} AS uploaded_at,
    s.uploaded_by, s.uploaded_by_name, s.notes`

// id вложений сообщения: снимок attachments — объекты {id, …} (так их пишет триггер базы и так их ищет fileScopeSql), по порядку,
// без повторов.
function attachmentIds(attachments) {
  const out = []
  if (!Array.isArray(attachments)) return out
  for (const a of attachments) {
    const id = lower(a?.id)
    if (isUuid(id) && !out.includes(id)) out.push(id)
  }
  return out
}

// ── Заявки ──────────────────────────────────────────────────────────────────────────────────────────────
async function readRequests(tx, id = null) {
  const values = id ? [id] : []
  const only = (column) => (id ? ` AND ${column} = $1` : '')

  const requests = (await tx.query(`
    SELECT r.id, r.request_number, r.doc_type, r.status, r.priority, r.labels, ${day('r.due_date')} AS due_date,
           r.doc_number, ${day('r.doc_date')} AS doc_date, r.notes, r.email_link,
           r.object_id, o.name AS object_name, o.contract_code AS object_code,
           r.counterparty_id, cp.name AS counterparty_name, cp.inn AS counterparty_inn,
           r.tender_id, r.created_by, r.created_by_name, r.assignee_ids::text[] AS assignee_ids, r.manual_assignees,
           r.psdc_responsible_id, ct.id AS contract_id,
           ${ts('r.created_at')} AS created_at, ${ts('r.archived_at')} AS archived_at, ${ts('r.deleted_at')} AS deleted_at
    FROM public.doc_check_requests r
    LEFT JOIN public.objects o ON o.id = r.object_id
    LEFT JOIN public.counterparties cp ON cp.id = r.counterparty_id
    LEFT JOIN public.contracts ct ON ct.doc_check_request_id = r.id
    WHERE true${only('r.id')}
    ORDER BY r.request_number, r.id`, values)).rows
  if (requests.length === 0) return []

  // Исполнители и ответственный за ПСДЦ — как на доске: действующий юрист ОСП / экономист ОСП справочника сотрудников
  // (подтверждённая учётка без организации); прежние исполнители, у которых роль или учётка сменились, на доске не показываются.
  const staffIds = [...new Set(requests.flatMap((r) => [...(r.assignee_ids || []), r.psdc_responsible_id]).filter(Boolean))]
  const staff = new Map()
  if (staffIds.length > 0) {
    const rows = (await tx.query(`
      SELECT ur.user_id, ur.role, nullif(btrim(ur.full_name), '') AS full_name
      FROM public.user_roles ur
      WHERE ur.user_id = ANY($1::uuid[]) AND ur.is_approved = true AND ur.counterparty_id IS NULL AND ur.role IN ('lawyer', 'economist')`,
    [staffIds])).rows
    for (const row of rows) staff.set(lower(row.user_id), { role: row.role, name: row.full_name })
  }

  const steps = group((await tx.query(`
    SELECT s.id, s.request_id, s.title, s.is_done
    FROM public.doc_check_request_steps s
    WHERE true${only('s.request_id')}
    ORDER BY s.request_id, s.sort_order, s.created_at, s.id`, values)).rows, 'request_id')

  const comments = group((await tx.query(`
    SELECT c.id, c.request_id, ${ts('c.created_at')} AS at, c.author_user_id, c.author_name, c.body, c.attachments
    FROM public.doc_check_request_comments c
    WHERE true${only('c.request_id')}`, values)).rows, 'request_id')

  const history = group((await tx.query(`
    SELECT a.id, a.request_id, ${ts('a.changed_at')} AS at, a.changed_by_name, a.changed_by_role, a.event_type, a.field_name,
           a.old_value, a.new_value, a.description
    FROM public.doc_check_request_audit_log a
    WHERE true${only('a.request_id')}`, values)).rows, 'request_id')

  const files = group((await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'doc_check_request' AND ${fileScopeSql('s')}${only('s.owner_id')}`, values)).rows, 'owner_id')

  return requests.map((r) => {
    const staffOf = (userId, role) => {
      const member = staff.get(lower(userId))
      return member && member.role === role ? person(userId, member.name) : null
    }
    const assignees = []
    for (const userId of r.assignee_ids || []) {
      const view = staffOf(userId, 'lawyer')
      if (view && !assignees.some((a) => a.id === view.id)) assignees.push(view)
    }

    const requestFiles = (files.get(r.id) || []).map(fileView).sort(byUploadedThenId)
    const known = new Set(requestFiles.map((f) => f.id))
    const messages = (comments.get(r.id) || [])
      .map((c) => ({
        id: c.id,
        at: c.at,
        author: person(c.author_user_id, c.author_name),
        text: c.body,
        fileIds: attachmentIds(c.attachments).filter((fileId) => known.has(fileId)),
      }))
      .sort(byAtThenId)
    const events = (history.get(r.id) || [])
      .map((a) => ({
        id: a.id,
        at: a.at,
        actor: { name: a.changed_by_name ?? null, role: a.changed_by_role ?? null },
        event: a.event_type,
        field: a.field_name ?? null,
        old: a.old_value ?? null,
        new: a.new_value ?? null,
        description: a.description ?? null,
      }))
      .sort(byAtThenId)

    const request = {
      id: r.id,
      number: num(r.request_number),
      type: r.doc_type,
      status: r.status,
      priority: r.priority ?? null,
      labels: r.labels || [],
      dueDate: r.due_date ?? null,
      docNumber: r.doc_number ?? null,
      docDate: r.doc_date ?? null,
      notes: r.notes ?? null,
      emailLink: r.email_link ?? null,
      object: r.object_id ? { id: r.object_id, name: r.object_name ?? null, code: r.object_code ?? null } : null,
      counterparty: r.counterparty_id ? { id: r.counterparty_id, name: r.counterparty_name ?? null, inn: r.counterparty_inn ?? null } : null,
      tenderId: r.tender_id ?? null,
      author: person(r.created_by, r.created_by_name),
      assignees,
      manualAssignees: r.manual_assignees || [],
      psdcResponsible: r.psdc_responsible_id ? staffOf(r.psdc_responsible_id, 'economist') : null,
      steps: (steps.get(r.id) || []).map((s) => ({ id: s.id, title: s.title, done: s.is_done === true })),
      contractId: r.contract_id ?? null,
      createdAt: r.created_at,
      archivedAt: r.archived_at ?? null,
      deletedAt: r.deleted_at ?? null,
    }
    const body = { schema: SCHEMA_VERSION, request, files: requestFiles, messages, history: events }
    return { schema: SCHEMA_VERSION, hash: stateHash(body), request, files: requestFiles, messages, history: events }
  })
}

// ── Записи реестра ──────────────────────────────────────────────────────────────────────────────────────
async function readContracts(tx, id = null) {
  const values = id ? [id] : []
  const only = (column) => (id ? ` AND ${column} = $1` : '')

  const contracts = (await tx.query(`
    SELECT c.id, c.display_id, c.record_type, c.status, c.contract_number, ${day('c.contract_date')} AS contract_date, c.work_name,
           c.object_id, c.parent_contract_id, c.root_contract_id, c.doc_check_request_id, c.tender_id,
           ${day('c.accepted_date')} AS accepted_date, ${day('c.signed_date')} AS signed_date,
           ${ts('c.created_at')} AS created_at, ${ts('c.deleted_at')} AS deleted_at
    FROM public.contracts c
    WHERE ${contractScopeSql('c')}${only('c.id')}
    ORDER BY c.display_id, c.id`, values)).rows
  if (contracts.length === 0) return []

  // Стороны договора — строки contract_counterparties; у старых договоров без строк — основной контрагент (как в реестре).
  const parties = group((await tx.query(`
    SELECT p.contract_id, p.sort_order, cp.id, cp.name, cp.inn FROM (
      SELECT cc.contract_id, cc.sort_order, cc.counterparty_id
      FROM public.contract_counterparties cc JOIN public.contracts c ON c.id = cc.contract_id
      WHERE ${contractScopeSql('c')}${only('c.id')}
      UNION ALL
      SELECT c.id, 0, c.counterparty_id
      FROM public.contracts c
      WHERE ${contractScopeSql('c')}${only('c.id')} AND c.counterparty_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.contract_counterparties x WHERE x.contract_id = c.id)
    ) p JOIN public.counterparties cp ON cp.id = p.counterparty_id`, values)).rows, 'contract_id')

  const appendices = group((await tx.query(`
    SELECT a.id, a.contract_id, a.parent_id, a.appendix_number, a.number_manual, a.sort_order, a.name, a.approved_object,
           a.approved_counterparty, a.notes
    FROM public.contract_appendices a JOIN public.contracts c ON c.id = a.contract_id
    WHERE ${contractScopeSql('c')}${only('c.id')}`, values)).rows, 'contract_id')

  const files = group((await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'contract' AND ${fileScopeSql('s')}${only('s.owner_id')}`, values)).rows, 'owner_id')

  return contracts.map((c) => {
    const contract = {
      id: c.id,
      displayId: num(c.display_id),
      type: c.record_type,
      status: c.status,
      number: c.contract_number ?? null,
      date: c.contract_date ?? null,
      subject: c.work_name ?? null,
      objectId: c.object_id ?? null,
      counterparties: (parties.get(c.id) || [])
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || cmp(a.id, b.id))
        .map((p) => ({ id: p.id, name: p.name ?? null, inn: p.inn ?? null })),
      parentId: link(c.parent_contract_id, c.id),
      rootId: link(c.root_contract_id, c.id),
      requestId: c.doc_check_request_id ?? null,
      tenderId: c.tender_id ?? null,
      acceptedDate: c.accepted_date ?? null,
      signedDate: c.signed_date ?? null,
      createdAt: c.created_at,
      deletedAt: c.deleted_at ?? null,
    }
    // Номер приложения — только заданный вручную (как appendixTree.js): иначе он считается автоматически и в базе не хранится.
    const items = (appendices.get(c.id) || [])
      .map((a) => ({
        id: a.id,
        parentId: a.parent_id ?? null,
        number: a.number_manual === true && (a.appendix_number ?? '') !== '' ? a.appendix_number : null,
        sortOrder: a.sort_order ?? null,
        name: a.name ?? null,
        approvedObject: a.approved_object === true,
        approvedCounterparty: a.approved_counterparty === true,
        notes: a.notes ?? null,
      }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || cmp(a.id, b.id))
    const contractFiles = (files.get(c.id) || []).map(fileView).sort(byUploadedThenId)
    const body = { schema: SCHEMA_VERSION, contract, appendices: items, files: contractFiles }
    return { schema: SCHEMA_VERSION, hash: stateHash(body), contract, appendices: items, files: contractFiles }
  })
}

// ── Внешний интерфейс над открытой транзакцией ─────────────────────────────────────────────────────────
// Пакет заявки по ТЗ, п. 4.3, с полем hash; null — ID не UUID или заявки нет.
export async function buildRequestPackage(tx, id) {
  if (!isUuid(id)) return null
  await tune(tx)
  return (await readRequests(tx, id.toLowerCase()))[0] ?? null
}

// Пакет записи реестра по ТЗ, п. 4.4, с полем hash; null — ID не UUID, записи нет или она вне охвата.
export async function buildContractPackage(tx, id) {
  if (!isUuid(id)) return null
  await tune(tx)
  return (await readContracts(tx, id.toLowerCase()))[0] ?? null
}

// Тело индекса по ТЗ, п. 4.2: заявки — по number, записи — по displayId; hash — от тех же пакетов, что отдают методы пакетов.
// Данные читаются пачкой: несколько запросов на всю выборку, группировка в Node — не запрос на каждую заявку.
export async function buildIndex(tx) {
  await tune(tx)
  const requests = await readRequests(tx)
  const contracts = await readContracts(tx)
  return {
    schema: SCHEMA_VERSION,
    requests: requests.map((p) => ({ id: p.request.id, number: p.request.number, hash: p.hash })),
    contracts: contracts.map((p) => ({ id: p.contract.id, displayId: p.contract.displayId, hash: p.hash })),
  }
}

// Файл для выдачи: то же условие отбора, что у пакетов (fileScopeSql), поэтому черновик обсуждения, файл тендера и любой
// файл вне охвата — null. Служебные поля (ключ объекта, content_etag) в пакеты не попадают. Принимает транзакцию (tx.query)
// или обёртку db (db.read) — запрос один, снимок не нужен.
export async function fileForDownload(source, fileId) {
  if (!isUuid(fileId)) return null
  if (typeof source?.query !== 'function' && typeof source?.read === 'function') {
    return source.read(null, (tx) => fileForDownload(tx, fileId))
  }
  const { rows } = await source.query(`
    SELECT s.id, s.s3_key, s.content_etag, s.mime_type, s.size_bytes, s.file_name, s.sha256
    FROM public.s3_documents s
    WHERE s.id = $1 AND ${fileScopeSql('s')}`, [fileId.toLowerCase()])
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    key: row.s3_key,
    contentEtag: row.content_etag ?? null,
    mime: row.mime_type ?? null,
    size: num(row.size_bytes),
    name: row.file_name,
    sha256: row.sha256 ?? null,
  }
}

// ── С открытием снимка и кешем индекса ─────────────────────────────────────────────────────────────────
// options.cacheMs — срок кеша индекса (по умолчанию и не больше 60 с; 0 — без кеша, как в тестах); options.dbOptions — параметры
// db.read (сроки операции); options.now — часы (тесты). Тело индекса из кеша общее для всех вызовов — не менять.
export function createDocReviewData(db, options = {}) {
  const cacheMs = Math.min(Math.max(Number(options.cacheMs ?? INDEX_CACHE_MAX_MS) || 0, 0), INDEX_CACHE_MAX_MS)
  const now = options.now || Date.now
  const snapshot = (fn) => db.read(null, fn, { ...options.dbOptions, ...SNAPSHOT })
  let cached = null
  let pending = null

  async function index() {
    if (cacheMs > 0) {
      if (cached && now() - cached.at < cacheMs) return cached.value
      if (pending) return pending
    }
    // Возраст кеша — от начала сборки: снимок базы взят тогда, а не когда сборка закончилась.
    const startedAt = now()
    const run = snapshot(async (tx) => {
      const body = await buildIndex(tx)
      return { body, etag: etagOf(body) }
    })
    if (cacheMs <= 0) return run
    pending = run.then((value) => {
      cached = { at: startedAt, value }
      return value
    }).finally(() => { pending = null })
    return pending
  }

  return {
    requestPackage: (id) => (isUuid(id) ? snapshot((tx) => buildRequestPackage(tx, id)) : Promise.resolve(null)),
    contractPackage: (id) => (isUuid(id) ? snapshot((tx) => buildContractPackage(tx, id)) : Promise.resolve(null)),
    index,
    fileForDownload: (fileId) => fileForDownload(db, fileId),
    clearCache() { cached = null },
  }
}
