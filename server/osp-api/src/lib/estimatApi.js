// Адаптер внешнего API EstiMat v1 — единственное место, где известны пути и поля ответов. Выжимка спецификации с нужными
// операциями — tests/osp-api/fixtures/estimat-openapi-1.18.0.json (scripts/estimat-openapi-digest.mjs); тест сверяет, что каждый
// путь отсюда в ней есть. Только чтение:
//
//   const api = createEstimatApi({ client })
//   await api.capabilities()                     // { role, scopes, projectId, expiresAt, apiVersion, contractSha256 }
//   checkCapabilities(caps)                      // { ok, missing, narrowed, expiresAt } — нужны estimates:read, vor:read, catalog:read
//   await api.openapi({ etag })                  // { notModified, etag, apiVersion, contractSha256, operations: ['GET /vors/{}', …] }
//   await api.listProjects() / getProject(id)
//   await api.getProjectEstimate(projectId)      // { estimateId, status, multiple } | null — сметы нет (404)
//   await api.listItemsPage(estimateId, { cursor, limit, materials })   // { rows, nextCursor, warnings }
//   await api.walkItems(estimateId, { onPage })  // весь состав по курсору, страница за страницей (в памяти — одна страница)
//   await api.listChanges(estimateId, { since }) // { items, materials, deleted, nextSince, truncated, warnings }; truncated → полный обход
//   await api.listZones / listLocationTypes / listLocationTags (projectId), listCategories(), listCostTypes()
//   await api.listCiphers(projectId), listCostTypeCiphers(estimateId)
//   await api.listVorsPage(estimateId, { cursor }) / readAllVors(estimateId)
//   await api.getVorBook(vorId, { expectedToken }) // { bytes, contentToken, contractSha256 } — книга ВОР (.xlsx) снимка expectedToken
//
// Каждая операция принимает необязательный { signal } последним аргументом. Ответ проверяется по типам: идентификаторы — uuid,
// числа — конечные, обязательные поля на месте; иное — EstimatError('invalid'). Тексты не отвергают ответ: непарные суррогаты
// заменяются, NUL убирается, слишком длинные — усекаются. Конверт ответа — { data, meta? }.
//
// Курсор (meta.nextCursor) действует только для своего набора фильтров; 400 invalid_cursor или предупреждение cursor_ignored
// посреди обхода — обход начинается заново (один раз), onRestart сообщает об этом. limit больше 100 EstiMat урезает и пишет limit_clamped в meta.warnings —
// предупреждения собираются и возвращаются вызвавшему. Повтор курсора и бесконечный обход — invalid.
import { EstimatError, ESTIMAT_XLSX_TYPE } from './estimatClient.js'
import { ESTIMAT_VOR_CONTENT_REFUSALS, isEstimatContentToken, validateVorContent } from './estimatVorContract.js'

export const ESTIMAT_PAGE_MAX = 100
export const ESTIMAT_REQUIRED_SCOPES = Object.freeze(['estimates:read', 'vor:read', 'catalog:read'])
// Операции, которыми пользуется адаптер: «метод шаблон-пути» (параметры — {}), как в выжимке спецификации.
export const ESTIMAT_OPERATIONS = Object.freeze([
  'GET /capabilities',
  'GET /projects',
  'GET /projects/{}',
  'GET /projects/{}/estimate',
  'GET /estimates/{}/items',
  'GET /estimates/{}/changes',
  'GET /projects/{}/zones',
  'GET /projects/{}/location-types',
  'GET /projects/{}/location-tags',
  'GET /catalog/categories',
  'GET /catalog/types',
  'GET /projects/{}/ciphers',
  'GET /estimates/{}/ciphers',
  'GET /estimates/{}/vors',
])
// Волна EstiMat (а)+(б): карточка ВОР и её текущий состав. Пути предварительные (утверждены по смыслу, адреса сообщит
// EstiMat вместе с версией API — этап 6 плана); пока их нет в openapi.json, карточка и состав недоступны с причиной not_in_api.
export const ESTIMAT_VOR_DETAIL_OPERATIONS = Object.freeze(['GET /vors/{}', 'GET /vors/{}/items'])
// Контракт живых ВОР (ред. 4): не требование прежнего адаптера или CLI.
export const ESTIMAT_VOR_CONTENT_OPERATIONS = Object.freeze(['GET /vors/{}/content'])
// Книга ВОР EstiMat (API 1.38.0) для выпуска живой ВОР. Её отсутствие не выключает живые ВОР — только формирование выпуска.
export const ESTIMAT_VOR_BOOK_OPERATIONS = Object.freeze(['GET /vors/{}/book'])
export const ESTIMAT_API_LIMITS = Object.freeze({ nameChars: 1_000, textChars: 20_000, pages: 10_000, locations: 500, floors: 500 })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const SINCE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
const WARNING_MAX = 300

const invalid = (what) => new EstimatError('invalid', `EstiMat: неверный ответ — ${what}`)
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function uuidOf(v, what) {
  if (typeof v !== 'string' || !UUID.test(v)) throw invalid(what)
  return v.toLowerCase()
}
const optUuid = (v, what) => (v === null || v === undefined ? null : uuidOf(v, what))
// Аргумент вызова (id проекта, сметы): тот же uuid, но ошибка — о запросе, а не об ответе.
function argUuid(v, what) {
  if (typeof v !== 'string' || !UUID.test(v)) throw new EstimatError('invalid', `EstiMat: ${what} — не uuid`)
  return v.toLowerCase()
}

// Один непрозрачный HTTP-валидатор. Wildcard/списки не подтверждают конкретный снимок.
export const isEstimatContentEtag = (v) => typeof v === 'string' && v.length <= 200
  && /^(?:W\/)?"[\x21\x23-\x7e]*"$/.exec(v)?.[0] === v
const weakEtag = (v) => v.replace(/^W\//, '')
const contentFault = (code, message, extra) => new EstimatError(code, message, extra)
const contractShaOf = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.exec(v)?.[0] === v ? v : null)
// Тип ответа без параметров (charset и т. п.), в нижнем регистре.
const mediaTypeOf = (v) => String(v ?? '').split(';')[0].trim().toLowerCase()
// Книга .xlsx — zip: первая запись локального заголовка «PK\x03\x04». Пустой архив и иные данные книгой не считаются.
const isZip = (bytes) => bytes?.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04

function contentRefusal(err) {
  if (!(err instanceof EstimatError)) return err
  const known = Object.hasOwn(ESTIMAT_VOR_CONTENT_REFUSALS, err.apiError) && ESTIMAT_VOR_CONTENT_REFUSALS[err.apiError]
  const match = known && known.status === err.status && (!known.reason
    || (err.reason === known.reason && isEstimatContentToken(err.contentToken)))
  err.tenderError = err.code === 'too_large' ? 'source_too_large' : err.code === 'source_changed' ? 'source_changed'
    : err.code === 'source_mismatch' ? 'project_mismatch' : match ? known.tenderError : 'estimat_unavailable'
  if (err.tenderError !== 'source_changed') {
    delete err.contentToken
    if (err.reason === 'content_changed') delete err.reason
  }
  return err
}

// Текст: непарные суррогаты заменяются, NUL (база его не примет) убирается, длиннее предела — усечение без разрыва пары.
function textOf(v, what, max = ESTIMAT_API_LIMITS.nameChars, { trim = true } = {}) {
  if (typeof v !== 'string') throw invalid(what)
  let out = v.toWellFormed().replaceAll('\u0000', '')
  if (trim) out = out.trim()
  if (out.length > max) {
    out = out.slice(0, max)
    if (/[\ud800-\udbff]$/.test(out)) out = out.slice(0, -1)
  }
  return out
}
const optText = (v, what, max) => (v === null || v === undefined ? null : textOf(v, what, max))
// Длинный текст строки сметы: переводы строк сохраняются, края не обрезаются (это содержимое, а не название).
const bodyText = (v, what) => textOf(v, what, ESTIMAT_API_LIMITS.textChars, { trim: false })

function numOf(v, what) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw invalid(what)
  return v
}
const optNum = (v, what) => (v === null || v === undefined ? null : numOf(v, what))
function intOf(v, what) {
  if (!Number.isSafeInteger(v)) throw invalid(what)
  return v
}
function boolOf(v, what) {
  if (typeof v !== 'boolean') throw invalid(what)
  return v
}
// Дата-время: строка, которую понимает Date.parse; возвращается в ISO (единый вид для сравнения).
function timeOf(v, what) {
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw invalid(what)
  return new Date(Date.parse(v)).toISOString()
}
const optTime = (v, what) => (v === null || v === undefined ? null : timeOf(v, what))
function dayOf(v, what) {
  if (typeof v !== 'string' || !DATE_ONLY.test(v)) throw invalid(what)
  return v
}
const optDay = (v, what) => (v === null || v === undefined ? null : dayOf(v, what))
function listOf(v, what) {
  if (!Array.isArray(v)) throw invalid(what)
  return v
}

// Конверт { data, meta? }: data — нужного вида, meta — объект или нет.
function envelope(body, what, { array = false } = {}) {
  if (!isObject(body) || !('data' in body)) throw invalid(`${what}: нет data`)
  const { data, meta } = body
  if (array ? !Array.isArray(data) : !isObject(data)) throw invalid(`${what}: data`)
  if (meta !== undefined && !isObject(meta)) throw invalid(`${what}: meta`)
  return { data, meta: meta || {} }
}
function warningsOf(meta) {
  if (meta.warnings === undefined) return []
  return listOf(meta.warnings, 'meta.warnings').map((w) => textOf(w, 'предупреждение', WARNING_MAX)).filter(Boolean)
}
function cursorOf(meta) {
  if (meta.nextCursor === null || meta.nextCursor === undefined) return null
  if (typeof meta.nextCursor !== 'string' || !meta.nextCursor || meta.nextCursor.length > 2048) throw invalid('meta.nextCursor')
  return meta.nextCursor
}

// ── Нормализация записей ───────────────────────────────────────────────────────────────────────────────────────────────

export function normalizeCapabilities(raw, { strict = false } = {}) {
  if (!isObject(raw)) throw invalid('capabilities')
  // В API живых ВОР поля обязательны (nullable). Не путать отсутствующий охват
  // или срок с подтверждённым ключом всех объектов/бессрочным. Прежний CLI не меняем.
  if (strict && ['projectId', 'expiresAt'].some((field) => !Object.hasOwn(raw, field) || raw[field] === undefined)) {
    throw invalid('capabilities: не указан охват или срок ключа')
  }
  return {
    role: textOf(raw.role, 'роль ключа', 100),
    scopes: listOf(raw.scopes, 'права ключа').map((s) => textOf(s, 'право ключа', 100)),
    projectId: optUuid(raw.projectId, 'объект ключа'),
    expiresAt: optTime(raw.expiresAt, 'срок ключа'),
    apiVersion: textOf(raw.apiVersion, 'версия API', 40),
    contractSha256: optText(raw.contractSha256, 'отпечаток контракта', 128),
  }
}

// Подходит ли ключ ОСП: нужные права есть; сужение до объекта и срок — предупреждения (решает вызвавший).
export function checkCapabilities(caps, required = ESTIMAT_REQUIRED_SCOPES) {
  const have = new Set(caps?.scopes || [])
  const missing = required.filter((s) => !have.has(s))
  return { ok: missing.length === 0, missing, narrowed: Boolean(caps?.projectId), expiresAt: caps?.expiresAt ?? null }
}

export function normalizeProject(raw) {
  if (!isObject(raw)) throw invalid('объект')
  return {
    id: uuidOf(raw.id, 'id объекта'),
    code: textOf(raw.code, 'код объекта', 40),
    name: textOf(raw.name, 'название объекта'),
    address: optText(raw.address, 'адрес объекта'),
    status: textOf(raw.status, 'статус объекта', 40),
  }
}

function normalizeLocations(v) {
  // locations в спецификации — без схемы; EstiMat отдаёт [{ zoneId, floors: [] }], а пустое значение — [].
  if (v === null || v === undefined) return []
  const list = listOf(v, 'locations')
  if (list.length > ESTIMAT_API_LIMITS.locations) throw invalid('слишком много locations')
  return list.map((loc) => {
    if (!isObject(loc)) throw invalid('location')
    const floors = loc.floors === undefined || loc.floors === null ? [] : listOf(loc.floors, 'этажи')
    if (floors.length > ESTIMAT_API_LIMITS.floors) throw invalid('слишком много этажей')
    return { zoneId: uuidOf(loc.zoneId, 'зона строки'), floors: floors.map((f) => intOf(f, 'этаж')) }
  })
}

export function normalizeMaterial(raw, { itemId = null } = {}) {
  if (!isObject(raw)) throw invalid('материал')
  const owner = uuidOf(raw.itemId, 'работа материала')
  if (itemId && owner !== itemId) throw invalid('материал чужой работы')
  return {
    id: uuidOf(raw.id, 'id материала'),
    itemId: owner,
    materialId: optUuid(raw.materialId, 'материал справочника'),
    description: bodyText(raw.description, 'описание материала'),
    unit: textOf(raw.unit, 'единица материала', 100),
    quantity: numOf(raw.quantity, 'количество материала'),
    unitPrice: numOf(raw.unitPrice, 'цена материала'),
    total: numOf(raw.total, 'сумма материала'),
    qtyRatio: optNum(raw.qtyRatio, 'расход материала'),
    qtyBase: optNum(raw.qtyBase, 'базовое количество материала'),
    isBase: boolOf(raw.isBase, 'признак базового материала'),
    needsReview: boolOf(raw.needsReview, 'признак проверки материала'),
    sortOrder: numOf(raw.sortOrder, 'порядок материала'),
    version: intOf(raw.version, 'версия материала'),
  }
}

// Строка сметы. rdCiphers не берём: шифры строки — набор её вида работ (listCostTypeCiphers), иначе устаревают.
export function normalizeItem(raw) {
  if (!isObject(raw)) throw invalid('строка сметы')
  const id = uuidOf(raw.id, 'id строки')
  const item = {
    id,
    costCategoryId: optUuid(raw.costCategoryId, 'раздел строки'),
    costTypeId: optUuid(raw.costTypeId, 'вид работ строки'),
    rateId: optUuid(raw.rateId, 'расценка строки'),
    description: bodyText(raw.description, 'описание строки'),
    unit: textOf(raw.unit, 'единица строки', 100),
    quantity: numOf(raw.quantity, 'объём строки'),
    unitPrice: numOf(raw.unitPrice, 'цена строки'),
    total: numOf(raw.total, 'сумма строки'),
    sortOrder: numOf(raw.sortOrder, 'порядок строки'),
    locations: normalizeLocations(raw.locations),
    locationTypeName: optText(raw.locationTypeName, 'тип местоположения строки'),
    locationTagName: optText(raw.locationTagName, 'метка местоположения строки'),
    volumeType: textOf(raw.volumeType, 'вид объёма строки', 40),
    source: textOf(raw.source, 'источник строки', 40),
    needsReview: boolOf(raw.needsReview, 'признак проверки строки'),
    version: intOf(raw.version, 'версия строки'),
  }
  if (raw.materials !== undefined) item.materials = listOf(raw.materials, 'материалы строки').map((m) => normalizeMaterial(m, { itemId: id }))
  return item
}

function normalizeNamed(raw, what) {
  if (!isObject(raw)) throw invalid(what)
  return { id: uuidOf(raw.id, `id: ${what}`), name: textOf(raw.name, `название: ${what}`) }
}

export function normalizeZone(raw) {
  if (!isObject(raw)) throw invalid('зона')
  return {
    id: uuidOf(raw.id, 'id зоны'),
    parentId: optUuid(raw.parentId, 'родитель зоны'),
    name: textOf(raw.name, 'название зоны'),
    kind: textOf(raw.kind, 'вид зоны', 40),
    code: optText(raw.code, 'код зоны', 100),
    floorMin: optNum(raw.floorMin, 'нижний этаж зоны'),
    floorMax: optNum(raw.floorMax, 'верхний этаж зоны'),
  }
}

export function normalizeCategory(raw) {
  if (!isObject(raw)) throw invalid('раздел')
  return {
    id: uuidOf(raw.id, 'id раздела'),
    name: textOf(raw.name, 'название раздела'),
    code: optText(raw.code, 'код раздела', 100),
    sortOrder: numOf(raw.sortOrder, 'порядок раздела'),
  }
}

export function normalizeCostType(raw) {
  return { ...normalizeCategory(raw), categoryId: uuidOf(raw.categoryId, 'раздел вида работ') }
}

export function normalizeCipher(raw) {
  if (!isObject(raw)) throw invalid('шифр')
  return {
    id: uuidOf(raw.id, 'id шифра'),
    code: textOf(raw.code, 'код шифра', 200),
    versions: listOf(raw.versions, 'версии шифра').map((v) => {
      if (!isObject(v)) throw invalid('версия шифра')
      return { id: uuidOf(v.id, 'id версии шифра'), date: dayOf(v.date, 'дата версии шифра'), source: textOf(v.source, 'источник версии шифра', 40) }
    }),
    latestDate: optDay(raw.latestDate, 'дата актуальной версии шифра'),
  }
}

export function normalizeCostTypeCiphers(raw) {
  if (!isObject(raw)) throw invalid('набор шифров вида работ')
  return {
    costTypeId: uuidOf(raw.costTypeId, 'вид работ набора'),
    costTypeName: textOf(raw.costTypeName, 'название вида работ набора'),
    hasItems: boolOf(raw.hasItems, 'признак строк вида работ'),
    ciphers: listOf(raw.ciphers, 'шифры набора').map(normalizeCipher),
  }
}

// ВОР из реестра сметы. createdByName и имена в договорах — ФИО: в журнал не выводить, в тестовые данные — только вымышленные.
export function normalizeVor(raw) {
  if (!isObject(raw)) throw invalid('ВОР')
  return {
    id: uuidOf(raw.id, 'id ВОР'),
    vorNo: intOf(raw.vorNo, 'номер ВОР'),
    name: textOf(raw.name, 'название ВОР'),
    estimateNumber1c: optText(raw.estimateNumber1c, 'номер сметы 1С', 200),
    estimateId: uuidOf(raw.estimateId, 'смета ВОР'),
    projectId: uuidOf(raw.projectId, 'объект ВОР'),
    createdAt: timeOf(raw.createdAt, 'дата ВОР'),
    createdByName: textOf(raw.createdByName, 'автор ВОР', 300),
    archived: boolOf(raw.archived, 'архив ВОР'),
    deletionMarked: boolOf(raw.deletionMarked, 'пометка удаления ВОР'),
    contractors: listOf(raw.contractors, 'подрядчики ВОР').map((c) => {
      if (!isObject(c)) throw invalid('подрядчик ВОР')
      return {
        contractorId: uuidOf(c.contractorId, 'подрядчик ВОР'),
        contractorName: optText(c.contractorName, 'название подрядчика'),
        contractNumber: optText(c.contractNumber, 'номер договора', 200),
        contractDate: optText(c.contractDate, 'дата договора', 40),
      }
    }),
    contracts: listOf(raw.contracts, 'договоры ВОР').map((c) => {
      if (!isObject(c)) throw invalid('договор ВОР')
      return {
        contractId: uuidOf(c.contractId, 'договор ВОР'),
        contractorId: uuidOf(c.contractorId, 'подрядчик договора'),
        contractorName: optText(c.contractorName, 'название подрядчика'),
        contractNumber: optText(c.contractNumber, 'номер договора', 200),
        contractDate: optText(c.contractDate, 'дата договора', 40),
        isPending: boolOf(c.isPending, 'договор в процессе заключения'),
      }
    }),
  }
}

// Операции спецификации: пути вида «/vors/{vorId}» → «GET /vors/{}» (имя параметра не важно).
export function specOperations(doc) {
  if (!isObject(doc) || !isObject(doc.paths)) throw invalid('openapi.json: нет paths')
  const out = []
  for (const [p, ops] of Object.entries(doc.paths)) {
    if (!isObject(ops)) continue
    const tpl = p.replace(/\{[^}]+\}/g, '{}')
    for (const m of Object.keys(ops)) if (/^(get|put|post|patch|delete)$/i.test(m)) out.push(`${m.toUpperCase()} ${tpl}`)
  }
  return out.sort()
}

// ── Обход по курсору ───────────────────────────────────────────────────────────────────────────────────────────────────

// fetchPage(cursor) → { rows, nextCursor, warnings }. onPage(rows, { page }) — по мере чтения; onRestart() — курсор отвергнут,
// обход начат заново (то, что вызвавший уже накопил, надо отбросить). → { pages, rows, warnings, restarts }
export async function walkCursor(fetchPage, { onPage, onRestart, maxPages = ESTIMAT_API_LIMITS.pages, restarts = 1 } = {}) {
  const warnings = new Set()
  let restarted = 0
  for (;;) {
    let cursor = null
    let pages = 0
    let rows = 0
    const seen = new Set()
    try {
      for (;;) {
        const page = await fetchPage(cursor)
        // cursor_ignored: курсор не учтён и отдана ПЕРВАЯ страница — это тот же отказ курсора, что и 400 invalid_cursor.
        if (cursor !== null && (page.warnings || []).some((w) => /^cursor_ignored\b/.test(w))) {
          throw new EstimatError('invalid_cursor', 'EstiMat: курсор не учтён (cursor_ignored)')
        }
        pages += 1
        rows += page.rows.length
        for (const w of page.warnings || []) warnings.add(w)
        if (onPage) await onPage(page.rows, { page: pages })
        if (page.nextCursor === null) return { pages, rows, warnings: [...warnings], restarts: restarted }
        if (seen.has(page.nextCursor) || page.nextCursor === cursor) throw invalid('курсор повторился')
        if (pages >= maxPages) throw invalid(`больше ${maxPages} страниц`)
        seen.add(page.nextCursor)
        cursor = page.nextCursor
      }
    } catch (err) {
      if (err?.code === 'invalid_cursor' && cursor !== null && restarted < restarts) {
        restarted += 1
        if (onRestart) await onRestart()
        continue
      }
      throw err
    }
  }
}

// ── Адаптер ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function pageLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > ESTIMAT_PAGE_MAX) {
    throw new EstimatError('invalid', `EstiMat: limit — целое число от 1 до ${ESTIMAT_PAGE_MAX}`)
  }
  return limit
}

export function createEstimatApi({ client, strictCapabilities = false }) {
  if (!client) throw new Error('estimatApi: нужен клиент')
  const get = async (path, query, signal) => (await client.get(path, { query }, { signal })).data
  const list = async (path, what, normalize, query, signal) => {
    const { data } = envelope(await get(path, query, signal), what, { array: true })
    return data.map(normalize)
  }
  const named = (what) => (raw) => normalizeNamed(raw, what)

  const api = {
    configured: client.configured,

    async capabilities({ signal, onRequest } = {}) {
      const res = await client.get('/capabilities', {}, { signal, onRequest })
      return normalizeCapabilities(envelope(res.data, 'capabilities').data, { strict: strictCapabilities })
    },

    // Документ спецификации (без ключа у EstiMat, но клиент шлёт его всегда — адрес тот же). etag — прежний ETag: 304 → notModified.
    async openapi({ etag = null, signal, onRequest } = {}) {
      const res = await client.get('/openapi.json', { ifNoneMatch: etag || undefined }, { signal, onRequest })
      if (res.status === 304) return { notModified: true, etag: res.etag || etag, contractSha256: res.contractSha256, apiVersion: null, operations: null }
      const doc = res.data
      return {
        notModified: false,
        etag: res.etag,
        contractSha256: res.contractSha256,
        apiVersion: isObject(doc?.info) ? optText(doc.info.version, 'версия спецификации', 40) : null,
        operations: specOperations(doc),
      }
    },

    async listProjects({ signal } = {}) {
      return list('/projects', 'объекты', normalizeProject, undefined, signal)
    },
    async getProject(projectId, { signal } = {}) {
      const id = argUuid(projectId, 'id объекта')
      return normalizeProject(envelope(await get(`/projects/${id}`, undefined, signal), 'объект').data)
    },

    // Смета объекта. 404 — сметы нет (или объект недоступен ключу: EstiMat намеренно их не различает) → null.
    async getProjectEstimate(projectId, { signal } = {}) {
      const id = argUuid(projectId, 'id объекта')
      let body
      try {
        body = await get(`/projects/${id}/estimate`, undefined, signal)
      } catch (err) {
        if (err?.code === 'not_found') return null
        throw err
      }
      const { data } = envelope(body, 'смета объекта')
      return { estimateId: uuidOf(data.estimateId, 'id сметы'), status: textOf(data.status, 'статус сметы', 40), multiple: boolOf(data.multiple, 'признак нескольких смет') }
    },

    async listItemsPage(estimateId, { cursor = null, limit = ESTIMAT_PAGE_MAX, materials = true } = {}, { signal } = {}) {
      const id = argUuid(estimateId, 'id сметы')
      const query = { limit: pageLimit(limit), cursor: cursor || undefined, include: materials ? 'materials' : undefined }
      const { data, meta } = envelope(await get(`/estimates/${id}/items`, query, signal), 'состав сметы', { array: true })
      if (data.length > ESTIMAT_PAGE_MAX) throw invalid('страница длиннее предела')
      return { rows: data.map(normalizeItem), nextCursor: cursorOf(meta), warnings: warningsOf(meta) }
    },
    async walkItems(estimateId, { onPage, onRestart, materials = true, limit = ESTIMAT_PAGE_MAX, signal } = {}) {
      return walkCursor((cursor) => api.listItemsPage(estimateId, { cursor, limit, materials }, { signal }), { onPage, onRestart })
    },

    // Дельта. since — строка ISO-8601 (прежний nextSince передаётся как есть, без пересчёта). truncated — изменений больше limit:
    // EstiMat отдаёт nextSince = since, и тот же since вернёт ту же страницу (порядок updated_at, id; смещения нет). Повторять
    // его бессмысленно — вызвавший переходит к полному обходу состава (walkItems). Без since (null) удалений в ответе нет.
    async listChanges(estimateId, { since = null, limit = ESTIMAT_PAGE_MAX } = {}, { signal } = {}) {
      const id = argUuid(estimateId, 'id сметы')
      if (since !== null && (typeof since !== 'string' || !SINCE_RE.test(since) || !Number.isFinite(Date.parse(since)))) {
        throw new EstimatError('invalid', 'EstiMat: since — дата-время ISO-8601')
      }
      const body = await get(`/estimates/${id}/changes`, { since: since || undefined, limit: pageLimit(limit) }, signal)
      const { data, meta } = envelope(body, 'изменения сметы')
      const nextSince = meta.nextSince === null || meta.nextSince === undefined ? null : meta.nextSince
      if (nextSince !== null && (typeof nextSince !== 'string' || !SINCE_RE.test(nextSince))) throw invalid('meta.nextSince')
      if (meta.truncated !== undefined && typeof meta.truncated !== 'boolean') throw invalid('meta.truncated')
      return {
        items: listOf(data.items, 'изменённые строки').map(normalizeItem),
        materials: listOf(data.materials, 'изменённые материалы').map((m) => normalizeMaterial(m)),
        deleted: listOf(data.deleted, 'удалённые').map((d) => {
          if (!isObject(d) || !['item', 'material'].includes(d.type)) throw invalid('удалённая запись')
          return { id: uuidOf(d.id, 'id удалённой записи'), type: d.type }
        }),
        nextSince,
        truncated: meta.truncated === true,
        warnings: warningsOf(meta),
      }
    },

    async listZones(projectId, { signal } = {}) {
      return list(`/projects/${argUuid(projectId, 'id объекта')}/zones`, 'зоны', normalizeZone, undefined, signal)
    },
    async listLocationTypes(projectId, { signal } = {}) {
      return list(`/projects/${argUuid(projectId, 'id объекта')}/location-types`, 'типы местоположения', named('тип местоположения'), undefined, signal)
    },
    async listLocationTags(projectId, { signal } = {}) {
      return list(`/projects/${argUuid(projectId, 'id объекта')}/location-tags`, 'метки местоположения', named('метка местоположения'), undefined, signal)
    },
    async listCategories({ signal } = {}) {
      return list('/catalog/categories', 'разделы', normalizeCategory, undefined, signal)
    },
    async listCostTypes({ signal } = {}) {
      return list('/catalog/types', 'виды работ', normalizeCostType, undefined, signal)
    },
    async listCiphers(projectId, { signal } = {}) {
      return list(`/projects/${argUuid(projectId, 'id объекта')}/ciphers`, 'шифры объекта', normalizeCipher, undefined, signal)
    },
    async listCostTypeCiphers(estimateId, { signal } = {}) {
      return list(`/estimates/${argUuid(estimateId, 'id сметы')}/ciphers`, 'наборы шифров', normalizeCostTypeCiphers, undefined, signal)
    },

    async listVorsPage(estimateId, { cursor = null, limit = ESTIMAT_PAGE_MAX } = {}, { signal } = {}) {
      const id = argUuid(estimateId, 'id сметы')
      const { data, meta } = envelope(await get(`/estimates/${id}/vors`, { limit: pageLimit(limit), cursor: cursor || undefined }, signal), 'реестр ВОР', { array: true })
      if (data.length > ESTIMAT_PAGE_MAX) throw invalid('страница длиннее предела')
      return { rows: data.map(normalizeVor), nextCursor: cursorOf(meta), warnings: warningsOf(meta) }
    },
    // Живой снимок. Не пересчитываем токены и не нормализуем содержимое.
    // expectedToken — проверка конкретного состава перед записью, никогда не 304.
    async getVorContent(vorId, { etag = null, expectedToken = null, signal, onRequest } = {}) {
      try {
        const id = argUuid(vorId, 'id ВОР')
        if (expectedToken !== null && (!isEstimatContentToken(expectedToken) || etag !== null)) {
          throw invalid('условия чтения содержимого')
        }
        if (etag !== null && !isEstimatContentEtag(etag)) throw invalid('ETag содержимого')
        const res = await client.get(`/vors/${id}/content`, { query: { expectedToken }, ifNoneMatch: etag }, { signal, content: true, onRequest })
        const sha = contractShaOf(res.contractSha256)
        if (res.status === 304) {
          if (etag === null || (res.etag != null && (!isEstimatContentEtag(res.etag) || weakEtag(res.etag) !== weakEtag(etag)))) {
            throw contentFault('cache_corrupt', 'EstiMat: ответ 304 не подтверждает снимок', { status: 304 })
          }
          return { notModified: true, etag: res.etag ?? etag, data: null, contractSha256: sha }
        }
        if (res.status !== 200 || (res.etag != null && !isEstimatContentEtag(res.etag))) throw invalid('метаданные содержимого')
        const data = validateVorContent(res.data)
        if (data.vorId.toLowerCase() !== id) throw contentFault('source_mismatch', 'EstiMat: ответ не принадлежит запрошенной ВОР')
        if (expectedToken !== null && expectedToken !== data.contentToken) {
          throw contentFault('source_changed', 'EstiMat: содержимое ВОР изменилось', { reason: 'content_changed', contentToken: data.contentToken })
        }
        return { notModified: false, etag: res.etag ?? null, data, contractSha256: sha }
      } catch (err) { throw contentRefusal(err) }
    },
    // Книга ВОР (.xlsx) того снимка, который вызывающий уже прочитал из getVorContent: expectedToken обязателен. Байты не
    // разбираются (это делает проверка книги); здесь — статус 200, тип xlsx, сигнатура zip и X-Vor-Content-Token, равный
    // expectedToken. Другой токен в заголовке или 409 content_changed — source_changed с текущим токеном; нет заголовка — invalid.
    // Отказы — те же, что у содержимого (ESTIMAT_VOR_CONTENT_REFUSALS). X-Contract-Sha256 у книги EstiMat не ставит: null.
    async getVorBook(vorId, { expectedToken, signal, onRequest } = {}) {
      try {
        const id = argUuid(vorId, 'id ВОР')
        if (!isEstimatContentToken(expectedToken)) throw new EstimatError('invalid', 'EstiMat: книга ВОР — только для известного снимка (expectedToken)')
        const res = await client.getBinary(`/vors/${id}/book`, { query: { expectedToken } }, { signal, onRequest })
        if (res.status !== 200) throw invalid('статус книги ВОР')
        if (mediaTypeOf(res.contentType) !== ESTIMAT_XLSX_TYPE) throw invalid('тип книги ВОР')
        if (!isEstimatContentToken(res.contentToken)) throw invalid('токен снимка книги ВОР')
        if (res.contentToken !== expectedToken) {
          throw contentFault('source_changed', 'EstiMat: содержимое ВОР изменилось', { reason: 'content_changed', contentToken: res.contentToken })
        }
        if (!isZip(res.bytes)) throw invalid('книга ВОР — не xlsx')
        return { bytes: res.bytes, contentToken: res.contentToken, contractSha256: contractShaOf(res.contractSha256) }
      } catch (err) { throw contentRefusal(err) }
    },
    // Реестр ВОР сметы целиком (десятки записей): в памяти. → { vors, warnings, restarts }
    async readAllVors(estimateId, { signal } = {}) {
      let vors = []
      const out = await walkCursor((cursor) => api.listVorsPage(estimateId, { cursor }, { signal }), {
        onPage: (rows) => { vors.push(...rows) },
        onRestart: () => { vors = [] },
      })
      return { vors, warnings: out.warnings, restarts: out.restarts }
    },
  }
  return api
}
