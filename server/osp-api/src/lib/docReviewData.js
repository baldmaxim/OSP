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
// buildIndex / fileForDownload принимают уже открытую транзакцию (tx) — снимок открывает вызывающий; сборка у них идёт внутри
// его транзакции (удобно в тестах), а createDocReviewData собирает после её закрытия.
//
// Охват (ТЗ, раздел 2).
//   • Заявки — все: любой тип и статус, архивные и удалённые.
//   • Записи реестра — семья каждой записи, созданной из заявки (contracts.doc_check_request_id): основной договор и все записи,
//     для которых он основной. Корень записи — contracts.root_contract_id: у основного договора он равен его id (триггер
//     contracts_hierarchy_guard), у ДС — id основного договора; у записи без корня (пусто) корнем считается она сама. Семья корня —
//     он сам и все записи с таким корнем: coalesce(root_contract_id, id) совпадает с корнем какой-либо записи из заявки. Удалённые
//     записи (deleted_at) входят в охват, у пакета есть deletedAt. Записи без связи с заявкой ни напрямую, ни через семью не входят.
//     Так же входит семья основного договора, с которым юрист запросил «ИИ-анализ» заявки на ДС (ниже).
//   • Файлы — файлы заявок (категории doc_check_concept_agreement, прочие и doc_check_chat, кроме черновиков обсуждения: файл
//     doc_check_chat, не указанный ни в одном doc_check_request_comments.attachments этой заявки) и все файлы записей семьи.
//
// Поля — явный список, без select *: суммы, НДС, контакты, телефоны, почта, история договора, sort_order, color, ключ объекта и
// content_etag в ответ не попадают. Нормализация: время — UTC RFC 3339 с миллисекундами (микросекунды отбрасываются, не
// округляются — to_char ... MS), даты — ГГГГ-ММ-ДД, UUID — нижний регистр, каждое поле присутствует всегда (null или []).
// Имена людей — без почты (ТЗ, принцип 6). Триггеры базы ставят имя как «ФИО, иначе почта» (автор заявки created_by_name, автор
// сообщения author_name, автор записи истории changed_by_name, загрузивший файл uploaded_by_name), поэтому у сотрудника без ФИО
// в поле оказывается адрес. Любое имя со знаком «@» отдаётся как null (plainName): author.name, messages[].author.name,
// history[].actor.name, files[].uploadedBy.name, имена исполнителей и ответственного за ПСДЦ (текущее ФИО из user_roles, пусто —
// null) и значения old/new записей истории по полю created_by_name. manualAssignees — имена, внесённые текстом: элементы со знаком
// «@» в список не попадают (остальные — как записаны, в прежнем порядке); то же — в массивах old/new записей истории по полю
// manual_assignees. Свободный текст (notes, text сообщения, description и old/new истории по остальным полям, имена файлов)
// отдаётся как записан: ТЗ, принцип 6.
//
// Основной договор заявки на ДС (миграция 20270433_doc_check_main_contract, osp_private.doc_check_main_contracts). Записи реестра у заявки
// может не быть (у контрагента на объекте несколько договоров, номер не распознан). Когда юрист запрашивает «ИИ-анализ», портал
// запоминает основной договор: он становится request.contractId, а его семья входит в охват. Своя запись реестра важнее. Наличие
// таблицы проверяется в том же снимке (scopeOf): без миграции охват прежний, а не ошибка.
//
// История: записи по полю color в пакет не входят — цвет карточки на доске хеш не меняет (ТЗ, п. 4.7), а база пишет смену
// цвета в журнал заявки. Так же не входят записи по полю file_md (ниже).
//
// «.md» к PDF (миграция 20270411_doc_check_file_md, osp_private.doc_check_file_md) — свойство файла, а не отдельный файл:
// files[].md = null | { id, name, size, sha256, uploadedAt, uploadedBy }; поле есть у всех файлов, у файлов записей реестра
// всегда null. В files[] новых элементов нет, в corpusHash .md не входит (lib/docReviewCorpus.js берёт только id, name, size,
// sha256 самого файла), записи истории file_md в пакет не входят: появление и замена .md меняют hash пакета и ETag индекса, но
// не выглядят новой версией документов. Наличие таблицы проверяется в том же снимке (to_regclass): без миграции — md: null,
// а не ошибка, срывающая весь снимок. Выдача — тот же GET, HEAD /files/{md.id}.
//
// Хеш корпуса документов заявки (corpusHash, правило — lib/docReviewCorpus.js): верхнее поле пакета заявки рядом с hash и поле
// элемента requests[] индекса. Входит в hash пакета (hash считается от всего пакета, кроме самого hash), поэтому hash заявки меняется и
// при новом файле записи реестра из её цепочки. Не внутри request: изменение request программа на ПК считает изменением карточки.
// Индекс строит цепочки по записям реестра того же снимка (новых запросов нет); пакет заявки читает цепочку и её файлы двумя
// запросами в своём снимке. Журнал обработки ИИ (osp_private.doc_check_request_processing) здесь не читается и в хеши не входит.
//
// Пустое значение и порядок. Любое неизвестное значение — null (ТЗ, раздел 4): size файла — целое или null (s3_documents.size_bytes
// допускает пустое), sortOrder приложения — целое или null. Порядок задаёт сервер, значение отдаётся как есть: пустой sortOrder
// приложения и пустой порядок стороны договора (contract_counterparties.sort_order) при сортировке считаются нулём, далее по id.
//
// Время и нагрузка на процесс. Транзакция снимка содержит только запросы; сборка пакетов и расчёт хешей идут после неё, без базы:
// хеш каждого пакета считается сразу при сборке, индекс хранит только {id, number|displayId, hash} (и corpusHash заявки), а сборка уступает циклу
// событий (setImmediate) каждые ~10 мс работы и не реже чем каждые 200 пакетов: osp-api — один процесс на весь портал, и сборка
// индекса не должна занимать его надолго.
//
// Отметки о прочтении (doc_check_talk_reads, функции doc_check_talk_*) не читаются и не вызываются.
import { performance } from 'node:perf_hooks'
import { etagOf, stateHash } from './docReviewHash.js'
import { MAX_CHAIN, corpusHashOf, corpusOf, registryChain } from './docReviewCorpus.js'

export const SCHEMA_VERSION = 1
// Предел кеша хешей индекса — ТЗ, п. 4.2: «не более 60 секунд».
export const INDEX_CACHE_MAX_MS = 60_000
// Предел размера индекса — ТЗ, п. 4.2: «если элементов станет больше 20 000, способ выдачи пересматривается». Индекс собирается в
// памяти osp-api целиком (20 000 элементов ≈ 400–450 МБ кучи при потолке контейнера 1024 МБ), поэтому сверх предела сборка не
// начинается: число элементов считается в том же снимке, до чтения пакетов. Предел — настройка OSP_DOC_REVIEW_MAX_ITEMS.
export const DEFAULT_MAX_INDEX_ITEMS = 20_000
export const INDEX_TOO_LARGE = 'OSP_DOC_REVIEW_TOO_LARGE'
const SNAPSHOT = Object.freeze({ repeatableRead: true })
// Сборка уступает циклу событий не реже чем каждые 200 пакетов и каждые ~10 мс работы: тяжёлые пакеты (длинная история) не
// удерживают процесс дольше лёгких. osp-api — один процесс на портал, на нём же ходят остальные запросы.
const YIELD_EVERY = 200
const SLICE_MS = 10
const tick = () => new Promise((resolve) => { setImmediate(resolve) })
function slicer() {
  let count = 0
  let from = performance.now()
  return async () => {
    count += 1
    if (count >= YIELD_EVERY || performance.now() - from >= SLICE_MS) {
      count = 0
      await tick()
      from = performance.now()
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value)

// ── SQL: форматы и охват ────────────────────────────────────────────────────────────────────────────────
// Время: UTC, миллисекунды (to_char MS отбрасывает остаток микросекунд, а не округляет); дата без времени.
const ts = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`

// Запись реестра входит в охват, если она — в семье записи, созданной из заявки (см. правило в шапке). alias — псевдоним
// таблицы contracts в запросе; chosen — таблица выбранных договоров есть (scopeOf). Единственное место правила: пакеты записей, их
// приложения и контрагенты, файлы записей.
export function contractScopeSql(alias = 'c', { chosen = false } = {}) {
  return `COALESCE(${alias}.root_contract_id, ${alias}.id) IN (
    SELECT COALESCE(sd.root_contract_id, sd.id) FROM public.contracts sd WHERE sd.doc_check_request_id IS NOT NULL${chosen ? `
    UNION ALL
    SELECT COALESCE(mc.root_contract_id, mc.id) FROM osp_private.doc_check_main_contracts m JOIN public.contracts mc ON mc.id = m.contract_id
    WHERE NOT EXISTS (SELECT 1 FROM public.contracts own WHERE own.doc_check_request_id = m.request_id)` : ''})`
}

// Файл входит в выгрузку: у заявки — любой, кроме черновика обсуждения (файл doc_check_chat, не указанный в attachments ни
// одного сообщения этой заявки); у записи реестра из охвата — любой. Единственное место условия: и пакеты, и выдача файла
// (fileForDownload) берут отбор отсюда, поэтому файла «вне пакета» отдать нельзя. alias — псевдоним s3_documents.
export function fileScopeSql(alias = 's', options = {}) {
  return `(
    (${alias}.owner_type = 'doc_check_request'
      AND EXISTS (SELECT 1 FROM public.doc_check_requests rq WHERE rq.id = ${alias}.owner_id)
      AND (${alias}.doc_category IS DISTINCT FROM 'doc_check_chat'
           OR EXISTS (SELECT 1 FROM public.doc_check_request_comments cm
                      WHERE cm.request_id = ${alias}.owner_id
                        AND cm.attachments @> jsonb_build_array(jsonb_build_object('id', ${alias}.id)))))
    OR (${alias}.owner_type = 'contract'
      AND EXISTS (SELECT 1 FROM public.contracts ct WHERE ct.id = ${alias}.owner_id AND ${contractScopeSql('ct', options)}))
  )`
}

// Охват этого снимка: условия с выбранными договорами или, без миграции 20270433, прежние. main(alias, id) — договор заявки: своя запись
// реестра (alias.id), иначе выбранный.
// Тем же запросом до конца транзакции выключается JIT. Правила по строкам на таблицах заявок и файлов раздувают оценку стоимости
// запроса, планировщик включает JIT, и компиляция выражений занимает больше самого чтения (замер на 30 000 файлов: 0,6 с вместо 0,05 с
// на запрос). set_config(…, true) действует только до конца этой транзакции и на следующий запрос пула не переходит.
async function scopeOf(tx) {
  const { chosen } = (await tx.query(`select set_config('jit', 'off', true),
    to_regclass('osp_private.doc_check_main_contracts') is not null as chosen`)).rows[0]
  return {
    contract: (alias) => contractScopeSql(alias, { chosen }),
    file: (alias) => fileScopeSql(alias, { chosen }),
    main: (own, request) => (chosen
      ? `COALESCE(${own}, (SELECT m.contract_id FROM osp_private.doc_check_main_contracts m WHERE m.request_id = ${request}))` : own),
  }
}

// ── Сборка ──────────────────────────────────────────────────────────────────────────────────────────────
const lower = (value) => (value == null ? null : String(value).toLowerCase())
const num = (value) => (value == null ? null : Number(value))
// Имя без почты: значение со знаком «@» — null (см. шапку). Единственное место правила.
export const plainName = (value) => (typeof value === 'string' && value.includes('@') ? null : value ?? null)
const person = (id, name) => ({ id: lower(id), name: plainName(name) })
// Исполнители, внесённые текстом: имена без почты (ТЗ, принцип 6 и п. 4). Элемент со знаком «@» в список не попадает; порядок остальных
// и пустое значение — как записаны ([] вместо null).
const manualNames = (list) => (Array.isArray(list) ? list.filter((name) => !(typeof name === 'string' && name.includes('@'))) : [])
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
    md: row.md ?? null,
  }
}

// «.md» файла заявки: имя — от текущего имени PDF; у загрузки ключом uploadedBy.id — null.
const mdView = (row, pdfName) => ({
  id: row.id,
  name: `${pdfName}.md`,
  size: num(row.size_bytes),
  sha256: row.sha256,
  uploadedAt: row.uploaded_at,
  uploadedBy: person(row.uploaded_by, row.uploaded_by_name),
})
const hasMdTable = async (tx) => (await tx.query(`select to_regclass('osp_private.doc_check_file_md') is not null as ok`)).rows[0].ok === true

// Строкам файлов заявок — их .md (отдельный запрос того же снимка; только служебная операция: таблица закрытая).
async function attachMd(tx, files, id) {
  if (files.length === 0 || !await hasMdTable(tx)) return
  const rows = (await tx.query(`
    SELECT m.id, m.source_document_id, m.size_bytes, m.sha256, ${ts('m.created_at')} AS uploaded_at, m.uploaded_by, m.uploaded_by_name
    FROM osp_private.doc_check_file_md m${id ? ` JOIN public.s3_documents s ON s.id = m.source_document_id
    WHERE s.owner_type = 'doc_check_request' AND s.owner_id = $1` : ''}`, id ? [id] : [])).rows
  const bySource = new Map(rows.map((row) => [row.source_document_id, row]))
  for (const file of files) {
    const md = bySource.get(file.id)
    if (md) file.md = mdView(md, file.file_name)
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
// Чтение: только запросы, в открытой транзакции снимка; строки отдаются как есть, без группировки и сборки.
async function loadRequests(tx, scope, id = null) {
  const values = id ? [id] : []
  const only = (column) => (id ? ` AND ${column} = $1` : '')

  const requests = (await tx.query(`
    SELECT r.id, r.request_number, r.doc_type, r.status, r.priority, r.labels, ${day('r.due_date')} AS due_date,
           r.doc_number, ${day('r.doc_date')} AS doc_date, r.notes, r.email_link,
           r.object_id, o.name AS object_name, o.contract_code AS object_code,
           r.counterparty_id, cp.name AS counterparty_name, cp.inn AS counterparty_inn,
           r.tender_id, r.created_by, r.created_by_name, r.assignee_ids::text[] AS assignee_ids, r.manual_assignees,
           r.psdc_responsible_id, ${scope.main('ct.id', 'r.id')} AS contract_id,
           ${ts('r.created_at')} AS created_at, ${ts('r.archived_at')} AS archived_at, ${ts('r.deleted_at')} AS deleted_at
    FROM public.doc_check_requests r
    LEFT JOIN public.objects o ON o.id = r.object_id
    LEFT JOIN public.counterparties cp ON cp.id = r.counterparty_id
    LEFT JOIN public.contracts ct ON ct.doc_check_request_id = r.id
    WHERE true${only('r.id')}
    ORDER BY r.request_number, r.id`, values)).rows
  if (requests.length === 0) return { requests, staff: new Map(), steps: [], comments: [], history: [], files: [] }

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

  const steps = (await tx.query(`
    SELECT s.id, s.request_id, s.title, s.is_done
    FROM public.doc_check_request_steps s
    WHERE true${only('s.request_id')}
    ORDER BY s.request_id, s.sort_order, s.created_at, s.id`, values)).rows

  const comments = (await tx.query(`
    SELECT c.id, c.request_id, ${ts('c.created_at')} AS at, c.author_user_id, c.author_name, c.body, c.attachments
    FROM public.doc_check_request_comments c
    WHERE true${only('c.request_id')}`, values)).rows

  // Смена цвета карточки в историю не входит: цвет хеш не меняет (ТЗ, п. 4.7), а база пишет её событием field_updated / color.
  // Не входят и события .md (поле file_md): иначе появление распознанного текста выглядело бы изменением заявки.
  const history = (await tx.query(`
    SELECT a.id, a.request_id, ${ts('a.changed_at')} AS at, a.changed_by_name, a.changed_by_role, a.event_type, a.field_name,
           a.old_value, a.new_value, a.description
    FROM public.doc_check_request_audit_log a
    WHERE a.field_name IS DISTINCT FROM 'color' AND a.field_name IS DISTINCT FROM 'file_md'${only('a.request_id')}`, values)).rows

  const files = (await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'doc_check_request' AND ${scope.file('s')}${only('s.owner_id')}`, values)).rows
  await attachMd(tx, files, id)

  return { requests, staff, steps, comments, history, files }
}

// Договор заявки для корпуса — то же правило, что у request.contractId пакета.
const contractOf = async (tx, scope, requestId) => (await tx.query(`
  SELECT ${scope.main('(SELECT c.id FROM public.contracts c WHERE c.doc_check_request_id = $1)', '$1')} AS id`, [requestId])).rows[0].id

// Цепочка записей реестра одной заявки для корпуса (пакет заявки): её запись или выбранный основной договор (contractOf) и
// родители по parent_contract_id — только записи охвата, без повторов, не длиннее MAX_CHAIN; затем файлы этих записей тем же отбором,
// что у пакетов записей. Порядок цепочки строит registryChain в Node, как и в индексе, — запрос лишь отбирает записи.
async function loadChain(tx, scope, startId) {
  const contracts = (await tx.query(`
    WITH RECURSIVE chain AS (
      SELECT c.id, c.parent_contract_id, ARRAY[c.id] AS path
      FROM public.contracts c
      WHERE c.id = $1 AND ${scope.contract('c')}
      UNION ALL
      SELECT p.id, p.parent_contract_id, ch.path || p.id
      FROM chain ch JOIN public.contracts p ON p.id = ch.parent_contract_id
      WHERE p.id <> ALL (ch.path) AND cardinality(ch.path) < ${MAX_CHAIN} AND ${scope.contract('p')}
    )
    SELECT DISTINCT id, parent_contract_id FROM chain`, [startId])).rows
  const files = (await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'contract' AND s.owner_id = ANY($1::uuid[]) AND ${scope.file('s')}`, [contracts.map((c) => c.id)])).rows
  return { contracts, files }
}

// Записи реестра для корпуса: родитель (как contract.parentId пакета) и файлы (как files[] пакета записи) — из строк contracts и
// s3_documents. source — { contracts, files }: записи охвата индекса или цепочка пакета заявки (loadChain).
function registryOf(source) {
  const byId = new Map()
  for (const c of source?.contracts || []) byId.set(c.id, { parentId: link(c.parent_contract_id, c.id) })
  const files = group(source?.files || [], 'owner_id')
  // Запись бывает в цепочке многих заявок (основной договор и его ДС): её файлы приводятся к виду пакета один раз.
  const views = new Map()
  const filesOf = (id) => {
    let list = views.get(id)
    if (!list) views.set(id, (list = (files.get(id) || []).map(fileView)))
    return list
  }
  return { byId, filesOf }
}

function requestCorpusHash(contractId, requestFiles, registry) {
  const records = registryChain(contractId ?? null, registry.byId).map((id) => ({ id, files: registry.filesOf(id) }))
  return corpusHashOf(corpusOf({ requestFiles, records }))
}

// Значения old/new записи истории: у поля created_by_name это имя человека — без почты; у manual_assignees — массив имён, внесённых
// текстом: элементы с «@» убираются так же, как из manualAssignees.
// Тип заявки в контракте — прежние три значения: новые типы доски (20270430) отдаются тем из них, чьё поведение повторяют (как
// doc_check_type_base в базе). Программа выгрузки знает только их и строит по ним имена папок.
export const REQUEST_TYPE_BASE = {
  check_contract: 'dp', check_sale: 'dp', check_ds: 'ds',
  conclude_dp: 'dp_conclusion', conclude_sale: 'dp_conclusion', conclude_other: 'dp_conclusion',
}
const historyValue = (field, value) => {
  if (field === 'created_by_name') return plainName(value ?? null)
  if (field === 'manual_assignees' && Array.isArray(value)) return manualNames(value)
  return value ?? null
}

// Сборка: без базы. project(пакет) → то, что оставить; для индекса это {id, number, hash, corpusHash}, и пакет сразу уходит в мусор.
// registrySource — записи реестра для корпуса ({ contracts, files }): у индекса — все записи охвата, у пакета — цепочка заявки.
async function assembleRequests(raw, project = (pkg) => pkg, registrySource = raw.chain) {
  const registry = registryOf(registrySource)
  const steps = group(raw.steps, 'request_id')
  const comments = group(raw.comments, 'request_id')
  const history = group(raw.history, 'request_id')
  const files = group(raw.files, 'owner_id')
  const out = []
  const yielding = slicer()
  for (const r of raw.requests) {
    const staffOf = (userId, role) => {
      const member = raw.staff.get(lower(userId))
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
        actor: { name: plainName(a.changed_by_name), role: a.changed_by_role ?? null },
        event: a.event_type,
        field: a.field_name ?? null,
        old: historyValue(a.field_name, a.old_value),
        new: historyValue(a.field_name, a.new_value),
        description: a.description ?? null,
      }))
      .sort(byAtThenId)

    const request = {
      id: r.id,
      number: num(r.request_number),
      type: REQUEST_TYPE_BASE[r.doc_type] ?? r.doc_type,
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
      manualAssignees: manualNames(r.manual_assignees),
      psdcResponsible: r.psdc_responsible_id ? staffOf(r.psdc_responsible_id, 'economist') : null,
      steps: (steps.get(r.id) || []).map((s) => ({ id: s.id, title: s.title, done: s.is_done === true })),
      contractId: r.contract_id ?? null,
      createdAt: r.created_at,
      archivedAt: r.archived_at ?? null,
      deletedAt: r.deleted_at ?? null,
    }
    const corpusHash = requestCorpusHash(r.contract_id, requestFiles, registry)
    const body = { schema: SCHEMA_VERSION, corpusHash, request, files: requestFiles, messages, history: events }
    out.push(project({ schema: SCHEMA_VERSION, hash: stateHash(body), corpusHash, request, files: requestFiles, messages, history: events }))
    await yielding()
  }
  return out
}

// ── Записи реестра ──────────────────────────────────────────────────────────────────────────────────────
async function loadContracts(tx, scope, id = null) {
  const values = id ? [id] : []
  const only = (column) => (id ? ` AND ${column} = $1` : '')

  const contracts = (await tx.query(`
    SELECT c.id, c.display_id, c.record_type, c.status, c.contract_number, ${day('c.contract_date')} AS contract_date, c.work_name,
           c.object_id, c.parent_contract_id, c.root_contract_id, c.doc_check_request_id, c.tender_id,
           ${day('c.accepted_date')} AS accepted_date, ${day('c.signed_date')} AS signed_date,
           ${ts('c.created_at')} AS created_at, ${ts('c.deleted_at')} AS deleted_at
    FROM public.contracts c
    WHERE ${scope.contract('c')}${only('c.id')}
    ORDER BY c.display_id, c.id`, values)).rows
  if (contracts.length === 0) return { contracts, parties: [], appendices: [], files: [] }

  // Стороны договора — строки contract_counterparties; у старых договоров без строк — основной контрагент (как в реестре).
  const parties = (await tx.query(`
    SELECT p.contract_id, p.sort_order, cp.id, cp.name, cp.inn FROM (
      SELECT cc.contract_id, cc.sort_order, cc.counterparty_id
      FROM public.contract_counterparties cc JOIN public.contracts c ON c.id = cc.contract_id
      WHERE ${scope.contract('c')}${only('c.id')}
      UNION ALL
      SELECT c.id, 0, c.counterparty_id
      FROM public.contracts c
      WHERE ${scope.contract('c')}${only('c.id')} AND c.counterparty_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.contract_counterparties x WHERE x.contract_id = c.id)
    ) p JOIN public.counterparties cp ON cp.id = p.counterparty_id`, values)).rows

  const appendices = (await tx.query(`
    SELECT a.id, a.contract_id, a.parent_id, a.appendix_number, a.number_manual, a.sort_order, a.name, a.approved_object,
           a.approved_counterparty, a.notes
    FROM public.contract_appendices a JOIN public.contracts c ON c.id = a.contract_id
    WHERE ${scope.contract('c')}${only('c.id')}`, values)).rows

  const files = (await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'contract' AND ${scope.file('s')}${only('s.owner_id')}`, values)).rows

  return { contracts, parties, appendices, files }
}

// Пустой порядок (sort_order стороны, sortOrder приложения) при сортировке — ноль; в ответе значение как есть (см. шапку).
const orderOf = (value) => value ?? 0

async function assembleContracts(raw, project = (pkg) => pkg) {
  const parties = group(raw.parties, 'contract_id')
  const appendices = group(raw.appendices, 'contract_id')
  const files = group(raw.files, 'owner_id')
  const out = []
  const yielding = slicer()
  for (const c of raw.contracts) {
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
        .sort((a, b) => orderOf(a.sort_order) - orderOf(b.sort_order) || cmp(a.id, b.id))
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
      .sort((a, b) => orderOf(a.sortOrder) - orderOf(b.sortOrder) || cmp(a.id, b.id))
    const contractFiles = (files.get(c.id) || []).map(fileView).sort(byUploadedThenId)
    const body = { schema: SCHEMA_VERSION, contract, appendices: items, files: contractFiles }
    out.push(project({ schema: SCHEMA_VERSION, hash: stateHash(body), contract, appendices: items, files: contractFiles }))
    await yielding()
  }
  return out
}

// ── Корпус одной заявки без пакета ──────────────────────────────────────────────────────────────────────
// Те же отборы файлов, та же цепочка и то же правило хеша, что у пакета заявки, но без карточки, сообщений и истории: для «ИИ-анализа»
// (lib/docCheckAi.js), где версия документов нужна свежей и часто. tx — служебная операция: состав корпуса не зависит от того, кто
// спрашивает. → { corpus, corpusHash }.
export async function requestCorpus(tx, id) {
  if (!isUuid(id)) throw new TypeError('docReviewData.requestCorpus: id — UUID')
  const request = id.toLowerCase()
  const scope = await scopeOf(tx)
  const files = (await tx.query(`
    SELECT ${FILE_COLUMNS}
    FROM public.s3_documents s
    WHERE s.owner_type = 'doc_check_request' AND ${scope.file('s')} AND s.owner_id = $1`, [request])).rows
  const start = await contractOf(tx, scope, request)
  const registry = registryOf(await loadChain(tx, scope, start))
  const records = registryChain(start, registry.byId).map((record) => ({ id: record, files: registry.filesOf(record) }))
  const corpus = corpusOf({ requestFiles: files.map(fileView), records })
  return { corpus, corpusHash: corpusHashOf(corpus) }
}

// ── Чтение и сборка ─────────────────────────────────────────────────────────────────────────────────────
const indexRequest = (pkg) => ({ id: pkg.request.id, number: pkg.request.number, hash: pkg.hash, corpusHash: pkg.corpusHash })
const indexContract = (pkg) => ({ id: pkg.contract.id, displayId: pkg.contract.displayId, hash: pkg.hash })

// Пакет заявки: данные заявки и, если она есть, цепочка её записей реестра для корпуса (два запроса в том же снимке).
const readRequest = async (tx, id) => {
  const scope = await scopeOf(tx)
  const raw = await loadRequests(tx, scope, id.toLowerCase())
  raw.chain = raw.requests.length > 0 ? await loadChain(tx, scope, raw.requests[0].contract_id) : null
  return raw
}
const readContract = async (tx, id) => loadContracts(tx, await scopeOf(tx), id.toLowerCase())
// Данные индекса читаются пачкой: десять запросов на всю выборку, группировка в Node — не запрос на каждую заявку; цепочки корпуса —
// из тех же записей реестра, без новых запросов. Первым — подсчёт
// элементов (заявки и записи реестра в охвате) в том же снимке: больше maxItems — ошибка INDEX_TOO_LARGE (с числом элементов и
// пределом), пакеты не читаются и не собираются. Маршрут отдаёт её как 503 OSP_UNAVAILABLE и пишет число в журнал службы.
async function checkIndexSize(tx, scope, maxItems) {
  const { rows } = await tx.query(`
    SELECT (SELECT count(*) FROM public.doc_check_requests) AS requests,
           (SELECT count(*) FROM public.contracts c WHERE ${scope.contract('c')}) AS contracts`)
  const count = Number(rows[0].requests) + Number(rows[0].contracts)
  if (count > maxItems) {
    throw Object.assign(new Error(`индекс выгрузки: ${count} элементов, предел ${maxItems}`), { code: INDEX_TOO_LARGE, count, limit: maxItems })
  }
}
const readIndex = async (tx, maxItems = Infinity) => {
  const scope = await scopeOf(tx)
  await checkIndexSize(tx, scope, maxItems)
  const requests = await loadRequests(tx, scope)
  const contracts = await loadContracts(tx, scope)
  return { requests, contracts }
}

// Тело индекса по ТЗ, п. 4.2: заявки — по number, записи — по displayId; hash — от тех же пакетов, что отдают методы пакетов.
async function assembleIndex(raw) {
  return {
    schema: SCHEMA_VERSION,
    requests: await assembleRequests(raw.requests, indexRequest, raw.contracts),
    contracts: await assembleContracts(raw.contracts, indexContract),
  }
}

// ── Внешний интерфейс над открытой транзакцией ─────────────────────────────────────────────────────────
// Пакет заявки по ТЗ, п. 4.3, с полем hash; null — ID не UUID или заявки нет.
export async function buildRequestPackage(tx, id) {
  if (!isUuid(id)) return null
  return (await assembleRequests(await readRequest(tx, id)))[0] ?? null
}

// Пакет записи реестра по ТЗ, п. 4.4, с полем hash; null — ID не UUID, записи нет или она вне охвата.
export async function buildContractPackage(tx, id) {
  if (!isUuid(id)) return null
  return (await assembleContracts(await readContract(tx, id)))[0] ?? null
}

// Тело индекса: чтение и сборка в переданной транзакции. Процессу сервера нужен createDocReviewData().index(): он собирает после
// закрытия транзакции. maxItems — предел числа элементов (по умолчанию без предела; сервер — DEFAULT_MAX_INDEX_ITEMS).
export async function buildIndex(tx, { maxItems = Infinity } = {}) {
  return assembleIndex(await readIndex(tx, maxItems))
}

// Файл для выдачи: то же условие отбора, что у пакетов (fileScopeSql), поэтому черновик обсуждения, файл тендера и любой
// файл вне охвата — null. ID может быть и ID .md (files[].md.id): он выдаётся, пока в выгрузке его PDF. Служебные поля (ключ
// объекта, content_etag) в пакеты не попадают. Принимает транзакцию (tx.query) или обёртку db (db.read) — снимок не нужен.
export async function fileForDownload(source, fileId) {
  if (!isUuid(fileId)) return null
  if (typeof source?.query !== 'function' && typeof source?.read === 'function') {
    return source.read(null, (tx) => fileForDownload(tx, fileId))
  }
  const scope = await scopeOf(source)
  const { rows } = await source.query(`
    SELECT s.id, s.s3_key, s.content_etag, s.mime_type, s.size_bytes, s.file_name, s.sha256
    FROM public.s3_documents s
    WHERE s.id = $1 AND ${scope.file('s')}`, [fileId.toLowerCase()])
  let row = rows[0]
  if (!row && await hasMdTable(source)) {
    row = (await source.query(`
      SELECT m.id, m.s3_key, m.content_etag, 'text/markdown; charset=utf-8' AS mime_type, m.size_bytes, s.file_name || '.md' AS file_name,
             m.sha256
      FROM osp_private.doc_check_file_md m JOIN public.s3_documents s ON s.id = m.source_document_id
      WHERE m.id = $1 AND s.owner_type = 'doc_check_request' AND ${scope.file('s')}`, [fileId.toLowerCase()])).rows[0]
  }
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
// db.read (сроки операции); options.now — монотонные часы в мс (по умолчанию performance.now(); тесты); options.maxItems — предел
// числа элементов индекса (по умолчанию DEFAULT_MAX_INDEX_ITEMS, ошибка INDEX_TOO_LARGE выше него). Часы, показавшие меньше, чем
// при сборке, кеш не продлевают: отрицательный возраст — кеш истёк. Тело индекса из кеша общее для всех вызовов — не менять.
// Транзакция снимка содержит только запросы; сборка и хеши — после её закрытия, с уступкой циклу событий. clearCache() сбрасывает
// кеш и идущую сборку: её результат в кеш не попадает (счётчик поколений), её ждавшие вызовы получают свой, прежний снимок.
export function createDocReviewData(db, options = {}) {
  const cacheMs = Math.min(Math.max(Number(options.cacheMs ?? INDEX_CACHE_MAX_MS) || 0, 0), INDEX_CACHE_MAX_MS)
  const maxItems = Number.isFinite(Number(options.maxItems)) && Number(options.maxItems) > 0 ? Number(options.maxItems) : DEFAULT_MAX_INDEX_ITEMS
  const now = options.now || (() => performance.now())
  const snapshot = (fn) => db.read(null, fn, { ...options.dbOptions, ...SNAPSHOT })
  let cached = null
  let pending = null
  let generation = 0

  async function index() {
    if (cacheMs > 0) {
      if (cached) {
        const age = now() - cached.at
        if (age >= 0 && age < cacheMs) return cached.value
      }
      if (pending) return pending
    }
    // Возраст кеша — от начала сборки: снимок базы взят тогда, а не когда сборка закончилась.
    const startedAt = now()
    const mine = generation
    const run = (async () => {
      const raw = await snapshot((tx) => readIndex(tx, maxItems))
      const body = await assembleIndex(raw)
      return { body, etag: etagOf(body) }
    })()
    if (cacheMs <= 0) return run
    // Сброс кеша во время сборки: её результат — устаревший снимок, в кеш он не пишется, а следующий вызов начинает свою сборку.
    const tracked = run.then((value) => {
      if (mine === generation) cached = { at: startedAt, value }
      return value
    }).finally(() => { if (pending === tracked) pending = null })
    pending = tracked
    return tracked
  }

  return {
    async requestPackage(id) {
      if (!isUuid(id)) return null
      return (await assembleRequests(await snapshot((tx) => readRequest(tx, id))))[0] ?? null
    },
    async contractPackage(id) {
      if (!isUuid(id)) return null
      return (await assembleContracts(await snapshot((tx) => readContract(tx, id))))[0] ?? null
    },
    index,
    fileForDownload: (fileId) => fileForDownload(db, fileId),
    clearCache() {
      generation += 1
      cached = null
      pending = null
    },
  }
}
