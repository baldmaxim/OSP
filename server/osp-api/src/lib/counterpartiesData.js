// Чтение для внешнего API «Контрагенты» (/api/counterparties/v1, src/routes/counterparties.js): список с поиском и курсором,
// карточка и актуальный отчёт Контур.Фокуса в форме FocusReport (src/components/counterparty/focus/focusModel.js).
// Данные читаются прямым SQL по OSP_DB_URL (db.read, служебная транзакция только для чтения), не через шлюз /api/db: защищённые
// колонки шлюза (ogrn, full_name, focus_*) наружу ему не нужны.
//
// Правила выдачи:
//   • только неудалённые карточки (deleted_at IS NULL): удалённая и несуществующая — одинаково «нет» (404);
//   • ИНН, КПП и ОГРН отдаются без пробельных символов (в том числе неразрывных), КПП — ещё и прописными буквами: так же их сравнивают
//     триггер инвалидации отчёта (20270330), сверка воркера (lib/focus/reconcile.js) и поиск; пустые — null. Поиск inn — точное равенство нормализованному ИНН (10 или 12 цифр), q — часть наименования
//     без учёта регистра;
//   • порядок списка — наименование, затем id (индекс idx_counterparties_active_name_id); курсор — «после (name, id)» и привязан
//     к параметрам поиска и порядку: курсор от другого запроса отклоняется (BadCursorError);
//   • даты — строками «ГГГГ-ММ-ДД» из самой базы (to_char, а не date::text: вид date::text зависит от DateStyle сеанса): пояс процесса и
//     клиента их не сдвигает; время загрузки отчёта — ISO 8601 с поясом (UTC), тоже из to_char: драйвер разбирает только ISO-вид;
//   • отчёт собирается по явному списку полей, а не копированием focus_data: лишнее в JSON (в том числе source.jobId) не
//     выдаётся, неожиданный тип значения — null. Так же собираются расширенные сведения details (колонка focus_details, lib/focusDetailsReport.js):
//     исполнительные производства и «Другая информация» берутся из части реестра (focus_details.registry), если её данные не старее тех,
//     что в focus_data (дата перенесённого значения — своя, source.kept): детальная выгрузка этих столбцов не содержит;
//     поля стандартного блока, перенесённые из выгрузки с другой датой, названы в keptFields с датой и видом этой выгрузки;
//     вкладке (не внешнему API) тексты судов у тяжёлого отчёта не отдаются до запроса с ?texts=1 (TAB_REPORT_BYTES_MAX);
//     и вкладке карточки, и внешнему API (ключи counterparties_focus_read) — решение владельца 2026-12-22. Колонку читаем как to_jsonb(c) -> 'focus_details':
//     образ службы выкатывают РАНЬШЕ миграции 20270405, и в это окно колонки в базе ещё нет — отчёт читается как прежде, details: null (а не 42703/503).
import { createHash } from 'node:crypto'
import { FOCUS_BLOCK_PATHS, keptOf } from './focus/focusData.js'
import { focusDetails, longText, registryKeyDate } from './focusDetailsReport.js'

export const LIST_MAX = 100
export const LIST_DEFAULT = 50
export const LIST_ORDER = 'name,id'
// Отчёт для вкладки портала тяжелее этого (байты JSON) — инстанции и аннотации дел не отдаются, пока их не попросят (?texts=1).
export const TAB_REPORT_BYTES_MAX = 1_000_000
const CURSOR_VERSION = 1
// Курсор несёт наименование последней строки, а name в базе — text без предела длины (migration/schema/prod-schema.sql), поэтому длина
// наименования не проверяется; длина самого курсора ограничена защитным пределом 16 КиБ. Фактически её режут раньше: nginx по
// умолчанию (large_client_header_buffers — 8 КиБ) отвечает на длинную строку запроса 414 с HTML, Node — 431 при 16 КиБ, и запрос до
// этого кода не доходит (тест через inject этого не видит). Список, у которого наименование последней строки не помещается в строку
// запроса (порядка 3 тысяч знаков кириллицей), продолжить нельзя — клиент начинает обход заново. Есть ли в реестре такие карточки,
// не проверялось. Схема курсора от этого не меняется.
export const MAX_CURSOR_CHARS = 16384
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v) => typeof v === 'string' && UUID.test(v)

// Пробельные знаки — как в триггере counterparties_focus_invalidate (20270330) и в \s JavaScript клиента, включая U+00A0.
const WS_CLASS = String.raw`[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+`
const WS_JS = /[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g
export const stripSpaces = (value) => String(value ?? '').replace(WS_JS, '')
// Без пробельных знаков; пусто — null.
const norm = (column) => `nullif(regexp_replace(coalesce(${column}, ''), '${WS_CLASS}', '', 'g'), '')`
// КПП — ещё и прописными буквами (в КПП бывают латинские буквы): так его сравнивают триггер 20270330 и сверка воркера (normalizeKpp).
const normKpp = (column) => `nullif(upper(regexp_replace(coalesce(${column}, ''), '${WS_CLASS}', '', 'g')), '')`

export class BadCursorError extends Error {
  constructor() {
    super('Курсор не подходит к этому запросу')
    this.code = 'OSP_BAD_CURSOR'
  }
}

// «Отпечаток» запроса: курсор от других параметров поиска или другого порядка не принимается.
function fingerprint({ inn, q }) {
  return createHash('sha256').update(JSON.stringify({ order: LIST_ORDER, inn: inn ?? null, q: q ?? null })).digest('hex').slice(0, 16)
}

export function encodeCursor(query, row) {
  const body = { v: CURSOR_VERSION, f: fingerprint(query), n: row.name, i: row.id }
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url')
}

export function decodeCursor(query, cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > MAX_CURSOR_CHARS || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new BadCursorError()
  let body
  try {
    body = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw new BadCursorError()
  }
  const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).sort().join(',') : ''
  if (keys !== 'f,i,n,v' || body.v !== CURSOR_VERSION || body.f !== fingerprint(query) || typeof body.n !== 'string' || body.n.includes('\u0000') || !isUuid(body.i)) {
    throw new BadCursorError()
  }
  return { name: body.n, id: body.i.toLowerCase() }
}

// Образец для ilike: «\», «%» и «_» в строке поиска — обычные знаки.
const likeEscape = (q) => q.replace(/[\\%_]/g, '\\$&')

const ENTRY = `c.id, c.name, ${norm('c.inn')} as inn, ${normKpp('c.kpp')} as kpp, c.status::text as status`
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null)
const entry = (r) => ({ id: r.id, name: r.name, inn: r.inn ?? null, kpp: r.kpp ?? null, status: r.status ?? null })

// Пустые строки адресов и сайта — «нет значения».
const card = (r) => ({
  ...entry(r),
  ogrn: r.ogrn ?? null,
  fullName: text(r.full_name),
  legalAddress: text(r.legal_address),
  actualAddress: text(r.actual_address),
  website: text(r.website),
})

// ── Отчёт по форме FocusReport ────────────────────────────────────────────────────────────────────────────────────────────
const TONES = new Set(['critical', 'warning', 'positive', 'neutral'])
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
const str = (v) => (typeof v === 'string' ? v : null)
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)
const year = (v) => (Number.isSafeInteger(v) ? v : null)
const money = (v) => (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v) ? v : null)
const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const proceedings = (p) => ({ count: count(obj(p).count), amount: money(obj(p).amount) })
// Время загрузки уже в ISO 8601 UTC из самой базы («2026-12-17T23:30:00.123Z»): другое — null.
const isoUtc = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) ? v : null)

// Вид выгрузки, из которой собран отчёт: «company» — карточка компании (лист «Сводка и история»), иначе «registry» — реестр «Мои контрагенты».
// Отчёты, записанные до детальной выгрузки, ключа kind не имеют — это реестровые.
const sourceKind = (v) => (v === 'company' ? 'company' : 'registry')
// Поля отчёта, которые могут быть взяты из части реестра, → их пути в стандартном блоке.
const OWN_PATHS = { enforcement: ['enforcement.count', 'enforcement.amount'], otherInfo: ['company.otherInfo'] }

// row — строка карточки с колонками focus_data, report_date («ГГГГ-ММ-ДД»), imported_at (ISO 8601, UTC, «…Z»), full_name и, если колонка есть,
// focus_details.
export function focusReport(row) {
  const data = obj(row.focus_data)
  const company = obj(data.company)
  const source = obj(data.source)
  const finance = obj(data.finance)
  const arbitration = obj(data.arbitration)
  const kind = sourceKind(source.kind)
  // Исполнительные производства и «Другая информация» — из реестра, если там есть ключ и его данные не старее тех, что в focus_data.
  // Дата значения focus_data: у перенесённого из другой выгрузки — своя (source.kept), иначе у реестрового отчёта — дата отчёта; у отчёта
  // по карточке компании этих столбцов нет, и без перенесённого значения берётся любая. Дата ключа реестра — своя (registryKeyDate).
  // Служебные source.kept и source.absent наружу не выходят.
  const registry = obj(obj(row.focus_details).registry)
  const kept = keptOf(source)
  const fromRegistry = (key) => {
    if (!Object.hasOwn(registry, key)) return false
    const keptDates = OWN_PATHS[key].map((path) => kept[path]?.date).filter(Boolean).sort()
    const own = keptDates.at(-1) ?? (kind === 'company' ? null : row.report_date)
    if (own === null) return kind === 'company'
    const date = registryKeyDate(registry, key)
    return date !== null && typeof own === 'string' && date >= own
  }
  const details = focusDetails(row.focus_details)
  if (details) {
    for (const key of ['enforcement', 'otherInfo']) {
      if (!fromRegistry(key)) continue
      details.sources[key] = 'registry'
      const date = registryKeyDate(registry, key)
      if (date !== null && date !== details.registryDate) details.registryDates[key] = date
    }
  }
  return {
    reportDate: row.report_date,
    refreshWarning: null,
    source: {
      fileName: str(source.fileName) ?? '',
      sheet: str(source.sheet) ?? '',
      row: count(source.row),
      kind,
      importedAt: isoUtc(row.imported_at),
    },
    company: {
      name: row.name ?? null,
      fullName: text(row.full_name),
      inn: row.inn ?? null,
      kpp: row.kpp ?? null,
      ogrn: row.ogrn ?? null,
      status: str(company.status),
      registeredOn: day(company.registeredOn),
      liquidatedOn: day(company.liquidatedOn),
      okvedCode: str(company.okvedCode),
      okvedName: str(company.okvedName),
      smeCategory: str(company.smeCategory),
      staff: count(company.staff),
      authorizedCapital: money(company.authorizedCapital),
      otherInfo: fromRegistry('otherInfo') ? longText(registry.otherInfo) : str(company.otherInfo),
    },
    checks: (Array.isArray(data.checks) ? data.checks : [])
      .filter((c) => typeof obj(c).text === 'string')
      .map((c) => ({ text: c.text, tone: TONES.has(c.tone) ? c.tone : 'neutral' })),
    finance: { year: year(finance.year), revenue: money(finance.revenue), netProfit: money(finance.netProfit), balance: money(finance.balance) },
    arbitration: { defendant: proceedings(arbitration.defendant), plaintiff: proceedings(arbitration.plaintiff) },
    enforcement: proceedings(fromRegistry('enforcement') ? registry.enforcement : data.enforcement),
    details,
    keptFields: keptFields(kept, row.report_date, ['enforcement', 'otherInfo'].filter(fromRegistry).flatMap((key) => OWN_PATHS[key])),
  }
}

// Поля стандартного блока, значения которых из выгрузки с датой, отличной от даты отчёта: { '<путь>': { date, kind } } — белый список
// известных путей (keptOf). replaced — пути, показанные не из focus_data (взяты из части реестра, их дата — в details.registryDates).
function keptFields(kept, reportDate, replaced) {
  return Object.fromEntries(FOCUS_BLOCK_PATHS
    .filter((path) => kept[path] && kept[path].date !== reportDate && !replaced.includes(path))
    .map((path) => [path, kept[path]]))
}

// Отчёт для вкладки: у тяжёлого отчёта убираются инстанции и аннотации дел (details.caseTextsOmitted), остальное — без изменений.
function omitCaseTexts(report) {
  const cases = report.details?.arbitration
  if (!cases || Buffer.byteLength(JSON.stringify(report), 'utf8') <= TAB_REPORT_BYTES_MAX) return report
  const all = [...cases.plaintiff, ...cases.defendant]
  if (!all.some((c) => c.instances !== null || c.annotation !== null)) return report
  const strip = (items) => items.map((item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'instances' && key !== 'annotation')))
  return {
    ...report,
    details: { ...report.details, arbitration: { plaintiff: strip(cases.plaintiff), defendant: strip(cases.defendant) }, caseTextsOmitted: true },
  }
}

// Расширенные сведения как значение, а не колонка: to_jsonb(c) -> 'focus_details' — JSON-ключ строки, и запрос выполняется и тогда, когда колонки в базе ещё нет
// (образ службы выкачен раньше migrate): ключа нет — SQL NULL, details — null. Прямая ссылка c.focus_details дала бы ошибку 42703 и 503 у вкладки и внешнего API.
// Цена — разовая сборка JSON одной строки карточки (запрос по id); после применения миграции везде можно вернуть прямую ссылку на колонку.
const DETAILS = `to_jsonb(c) -> 'focus_details'`

export function createCounterpartiesData(db) {
  // query — { inn?, q?, limit, cursor? }: inn уже нормализован (10 или 12 цифр), q — непустая строка без краёв.
  async function list({ inn = null, q = null, limit = LIST_DEFAULT, cursor = null }) {
    const search = { inn, q }
    const after = cursor === null ? null : decodeCursor(search, cursor)
    const args = []
    const arg = (v) => { args.push(v); return `$${args.length}` }
    const where = ['c.deleted_at is null']
    // Индекса по выражению нормализованного ИНН нет сознательно: реестр — порядка двух тысяч карточек, полный просмотр дёшев (решение
    // оркестратора 2026-12-18; план §6 — «при необходимости», замер EXPLAIN — отдельно).
    if (inn !== null) where.push(`${norm('c.inn')} = ${arg(inn)}`)
    if (q !== null) where.push(`c.name ilike ${arg(`%${likeEscape(q)}%`)} escape '\\'`)
    if (after) where.push(`(c.name, c.id) > (${arg(after.name)}, ${arg(after.id)}::uuid)`)
    const sql = `select ${ENTRY} from public.counterparties c where ${where.join(' and ')} order by c.name, c.id limit ${arg(limit + 1)}`
    const rows = await db.read(null, async (tx) => (await tx.query(sql, args)).rows)
    const page = rows.slice(0, limit)
    return {
      items: page.map(entry),
      nextCursor: rows.length > limit ? encodeCursor(search, page[page.length - 1]) : null,
    }
  }

  async function get(id) {
    const row = await db.read(null, async (tx) => (await tx.query(
      `select ${ENTRY}, ${norm('c.ogrn')} as ogrn, c.full_name, c.legal_address, c.actual_address, c.website
         from public.counterparties c where c.id = $1::uuid and c.deleted_at is null`, [id])).rows[0] || null)
    return row ? card(row) : null
  }

  // null — карточки нет или она удалена. Иначе { id, state, report }: no-inn — в карточке нет ИНН; empty — отчёта ещё нет.
  async function focus(id) {
    const row = await db.read(null, async (tx) => (await tx.query(
      `select c.id, c.name, c.full_name, ${norm('c.inn')} as inn, ${normKpp('c.kpp')} as kpp, ${norm('c.ogrn')} as ogrn,
              c.focus_data, ${DETAILS} as focus_details, to_char(c.focus_report_date, 'YYYY-MM-DD') as report_date,
              to_char(c.focus_imported_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as imported_at
         from public.counterparties c where c.id = $1::uuid and c.deleted_at is null`, [id])).rows[0] || null)
    if (!row) return null
    if (row.inn === null) return { id: row.id, state: 'no-inn', report: null }
    if (row.focus_data === null || row.focus_data === undefined) return { id: row.id, state: 'empty', report: null }
    return { id: row.id, state: 'ready', report: focusReport(row) }
  }

  // Отчёт для вкладки портала (routes/counterpartyFocus.js): то же состояние, что у focus(), плюс version — updated_at карточки как текст ISO 8601
  // с микросекундами («2026-12-17T23:30:00.123456Z»); триггер БД двигает updated_at при любой правке строки, в том числе при импорте отчёта.
  // Строка — непрозрачная отметка: клиент возвращает её как есть, а сервер сравнивает её уже как timestamptz (равенство с полной точностью
  // базы), не как текст. version совпала — ответ «не менялась» без отчёта; тяжёлое поле focus_data тогда даже не читается (CASE ленивый).
  // null — карточки нет или она удалена; version (если передана) должна быть уже проверена вызывающим (VERSION_PATTERN).
  // texts — отдать тексты судов и у тяжёлого отчёта (вкладка просит при первом раскрытии дела).
  // → { id, version, state, report } | { id, version, unchanged: true } | null.
  async function focusCard(id, { version = null, texts = false } = {}) {
    // focus_details версию не добавляет отдельно: колонка пишется тем же UPDATE, что focus_data, а триггер БД двигает updated_at при любой правке строки
    // (trigger_update_counterparties_updated_at, BEFORE UPDATE FOR EACH ROW). Как и focus_data, сведения при совпавшей версии не читаются (CASE ленивый).
    const row = await db.read(null, async (tx) => (await tx.query(
      `select c.id, c.name, c.full_name, ${norm('c.inn')} as inn, ${normKpp('c.kpp')} as kpp, ${norm('c.ogrn')} as ogrn,
              to_char(u.v at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version,
              coalesce(u.v = $2::timestamptz, false) as same,
              case when u.v = $2::timestamptz then null else c.focus_data end as focus_data,
              case when u.v = $2::timestamptz then null else ${DETAILS} end as focus_details,
              to_char(c.focus_report_date, 'YYYY-MM-DD') as report_date,
              to_char(c.focus_imported_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as imported_at
         from public.counterparties c
        cross join lateral (select coalesce(c.updated_at, 'epoch'::timestamptz) as v) u
        where c.id = $1::uuid and c.deleted_at is null`, [id, version])).rows[0] || null)
    if (!row) return null
    if (row.same === true) return { id: row.id, version: row.version, unchanged: true }
    if (row.inn === null) return { id: row.id, version: row.version, state: 'no-inn', report: null }
    if (row.focus_data === null || row.focus_data === undefined) return { id: row.id, version: row.version, state: 'empty', report: null }
    const report = focusReport(row)
    return { id: row.id, version: row.version, state: 'ready', report: texts ? report : omitCaseTexts(report) }
  }

  // Карточки, у которых вкладка «Контур.Фокус» показывает отчёт (focusCard → state: 'ready'): те же условия — не удалена, ИНН есть, отчёт есть.
  // Только ID: число и фильтр «Сверка Контур Фокус» реестра. → [id, …] по порядку id.
  async function focusReadyIds() {
    const { rows } = await db.read(null, (tx) => tx.query(
      `select c.id from public.counterparties c
        where c.deleted_at is null and c.focus_data is not null and ${norm('c.inn')} is not null
        order by c.id`))
    return rows.map((row) => row.id)
  }

  return { list, get, focus, focusCard, focusReadyIds }
}

// Отметка версии карточки в запросе: ISO 8601 в UTC с «Z» и 0–6 знаками секунды (так её отдаёт focusCard). Другой вид или несуществующая дата
// (30 февраля, час 24) — не версия: 400 до обращения к базе (PostgreSQL ответил бы 22008 уже на запросе).
const VERSION_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?Z$/
export function isVersion(v) {
  const m = typeof v === 'string' && v.length <= 32 ? VERSION_PATTERN.exec(v) : null
  if (!m) return false
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number)
  if (y < 1000 || h > 23 || mi > 59 || sec > 59) return false
  const t = new Date(Date.UTC(y, mo - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
}
