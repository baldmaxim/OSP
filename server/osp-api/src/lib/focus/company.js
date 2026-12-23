// Разбор детальной выгрузки «Контур.Фокус» по одной компании (книга «Сводка и история» и до десяти листов): реквизиты, стандартный блок
// focus_data (как у строки реестра) и расширенные сведения focus_details (контракт потоков §3). Чистый модуль без БД и сети.
//
//   parseFocusCompanyWorkbook(buffer, { limits, detailsLimits, reportDate }) → результат вида parseFocusWorkbook (kind: 'company', одна строка)
//     | { ok: false, code, detail }; reportDate — дата отчёта задания «ГГГГ-ММ-ДД»: от неё считается окно 12 месяцев арбитража (без неё
//     values.arbitration пустые: счёт без даты отчёта не имеет смысла).
//   readCompanyBook(zip, book, options) — то же для уже открытой книги (используется parseFocusWorkbook).
//
// «Сводка и история»: поле — в A, значение — в B, «Дата внесения сведений» — в C, «Дата первой записи» — в D; строки с пустым A продолжают
// предыдущее поле (в том числе через пустые строки). Остальные листы читаются по заголовкам (companySheets.js); любой лист может
// отсутствовать. Поля «Сводки», которых разбор не знает, пропускаются с предупреждением (details.warnings) — импорт не ломается. В
// предупреждениях нет значений ячеек.
//
// Присутствие в details = наличие ключа (контракт v2 §1): пустая ячейка существующего поля или столбца — ключ со значением null / [];
// нет строки «Сводки», листа или распознанных столбцов — ключа нет.
import { FocusParseError, fileError } from './errors.js'
import { checkTone } from './fields.js'
import { resolveDetailsLimits, resolveLimits } from './limits.js'
import { openZip } from './zip.js'
import { openWorkbookSheets, readSharedStrings } from './ooxml.js'
import { ID_SPECS, INVALID, identifierValue, isBlankText } from './values.js'
import {
  countOf, createCtx, dateOf, foldLabel, jsonbTextBytes, linesOf, numberOf, readGrid, rublesStringFromText, sliceChars, textOf,
} from './companyCells.js'
import {
  arbitrationWindow, caseForDetails, financeStandard, parseArbitrationSheet, parseEkg, parseFinance, parseLeasing, parseLicenses, parseSro,
  parseTaxBurden, parseTaxDebts, parseTaxesPaid,
} from './companySheets.js'

export const COMPANY_SUMMARY_SHEET = 'Сводка и история'
export const COMPANY_SHEETS = Object.freeze({
  finance: 'Финансы',
  plaintiff: 'Арбитраж – истец',
  defendant: 'Арбитраж – ответчик',
  leasing: 'Лизингополучатель',
  taxesPaid: 'Налоги и сборы (уплаченные)',
  taxDebts: 'Налоги и сборы (задолженности)',
  taxBurden: 'Налоговая нагрузка',
  licenses: 'Лицензии',
  ekg: 'ЭКГ-рейтинг',
  sro: 'СРО Нострой',
})
export const DETAILS_VERSION = 2
// Запас под ключ reportDate, который применение дописывает в details (`"reportDate": "ГГГГ-ММ-ДД", `).
const REPORT_DATE_SLACK = 40
const RECORD_LABEL_CHARS = 100
const DATE_ARG = /^\d{4}-\d{2}-\d{2}$/

// Статус ЕГРЮЛ: в «Сводке» — «Действующее предприятие», в реестре — «Действующая организация» (так в примерах API). Иные — как есть.
const STATUS_ALIASES = new Map([['действующее предприятие', 'Действующая организация']])

// Названия руководителей: подпись поля «Сводки» (после foldLabel).
const HEAD_POSITIONS = new Set([
  'руководитель', 'генеральный директор', 'директор', 'исполнительный директор', 'президент', 'председатель', 'управляющий',
  'временный управляющий', 'внешний управляющий', 'конкурсный управляющий', 'ликвидатор', 'управляющая организация', 'руководитель организации',
  'индивидуальный предприниматель', 'председатель правления', 'генеральный директор (управляющая организация)',
].map(foldLabel))

// Подпись поля → ключ разбора (подписи — после foldLabel).
const FIELD_KEYS = new Map(Object.entries({
  'наименование поля': 'header',
  'входит в списки': 'lists',
  'полное наименование': 'fullName',
  'краткое наименование': 'shortName',
  'иностранное наименование': 'foreignName',
  'статус': 'status',
  'реестр мсп': 'sme',
  'среднесписочная числ.': 'staff',
  'среднесписочная численность': 'staff',
  'средняя заработная плата': 'salary',
  'инн': 'inn',
  'кпп': 'kpp',
  'огрн': 'ogrn',
  'огрнип': 'ogrn',
  'дата регистрации': 'registeredOn',
  'дата ликвидации': 'liquidatedOn',
  'юр. адрес': 'address',
  'юридический адрес': 'address',
  'адрес': 'address',
  'код регоргана': 'authorityCode',
  'код налог. органа': 'taxAuthorityCode',
  'дата пост. на учет': 'taxRegisteredAt',
  'сайты': 'sites',
  'телефоны': 'phones',
  'электронные почты': 'emails',
  'основной вид деятельности': 'okved',
  'уставный капитал': 'capital',
  'учредители и участники': 'founders',
  'конечные владельцы': 'owners',
  'окпо': 'okpo',
  'рег. номер сфр': 'sfr',
  'окато': 'okato',
  'октмо': 'oktmo',
  'окопф': 'okopf',
  'окогу': 'okogu',
  'окфс': 'okfs',
  'банковские счета': 'bank',
  'статистика': 'statistics',
  'маркеры': 'markers',
}).map(([label, key]) => [foldLabel(label), key]))
const EXTRA_OKVED_PREFIX = foldLabel('Дополнительный вид деятельности')
const SCALAR_CODES = ['okpo', 'okato', 'oktmo', 'okopf', 'okogu', 'okfs', 'sfr']

// ── «Сводка и история»: поля ────────────────────────────────────────────────────────────────────────────
// Группы полей: { label, row, items: [{ n, b, c, d }] } в порядке файла; пустые строки пропускаются, строки без A — продолжение.
function groupSummary(grid) {
  const groups = []
  let current = null
  for (const row of grid.rows) {
    const label = row.cells.get(1)
    const labelText = label && (label.kind === 'text' || label.kind === 'number') && !isBlankText(label.text) ? label.text : null
    if (labelText !== null) {
      current = { label: labelText, row: row.n, items: [] }
      groups.push(current)
    }
    if (!current) continue
    const b = row.cells.get(2) ?? null
    const c = row.cells.get(3) ?? null
    const d = row.cells.get(4) ?? null
    if (b || c || d) current.items.push({ n: row.n, b, c, d })
  }
  return groups
}

// Строка стороны (руководитель, учредитель, владелец): «Название, ИНН 123…, ОГРН 123…, 50%, 5 000 руб.». Название — до первой части с ИНН,
// ОГРН, долей или суммой (в названии бывают запятые); остальное ищется по месту.
const PARTY_TAIL = /,\s*(?=(?:ИНН|ОГРН(?:ИП)?)\s*:?\s*\d|~?\s*\d+(?:[.,]\d+)?\s*%|\d[\d \u00a0\u202f]*(?:[.,]\d+)?\s*(?:руб|р\.))/i
const PARTY_INN = /(?:^|,\s*)ИНН\s*:?\s*(\d{10}|\d{12})(?!\d)/i
const PARTY_OGRN = /(?:^|,\s*)ОГРН(?:ИП)?\s*:?\s*(\d{13}|\d{15})(?!\d)/i
const PARTY_SHARE = /(?:^|,\s*)~?\s*(\d+(?:[.,]\d+)?)\s*%/
const PARTY_AMOUNT = /(?:^|,\s*)(\d[\d \u00a0\u202f]*(?:[.,]\d+)?)\s*(?:руб|р\.)/i

function parseParty(line) {
  const tail = PARTY_TAIL.exec(line)
  // Строка без названия перед реквизитом не теряется: она целиком становится названием.
  const name = (tail ? line.slice(0, tail.index) : line).trim() || line
  const rest = tail ? line.slice(tail.index) : ''
  const inn = PARTY_INN.exec(rest)?.[1] ?? null
  const ogrn = PARTY_OGRN.exec(rest)?.[1] ?? null
  const share = PARTY_SHARE.exec(rest)?.[1]
  const amount = PARTY_AMOUNT.exec(rest)?.[1]
  return {
    name,
    inn,
    ogrn,
    sharePercent: share === undefined ? null : Number(share.replace(',', '.')),
    amountRub: amount === undefined ? null : numberOf({ kind: 'text', text: amount.replace(/[ \u00a0\u202f]+$/, '') }),
  }
}

const OKVED_LINE = /^(\d{2}(?:\.\d{1,2}){0,2})\s+(.+)$/
function parseOkved(line) {
  const m = OKVED_LINE.exec(line)
  return m ? { code: m[1], name: m[2].trim() } : { code: null, name: line }
}

const STAFF_YEAR_LINE = /^за\s+(\d{4})\s*(?:г\.?|год)?\s*:\s*(.+)$/i

function parseStaff(staffGroups, salaryGroups, ctx, warnField) {
  const byYear = new Map()
  const entry = (year) => {
    if (!byYear.has(year)) byYear.set(year, { year, headcount: null, avgSalaryRub: null })
    return byYear.get(year)
  }
  for (const g of staffGroups) {
    for (const item of g.items) {
      for (const line of linesOf(item.b, ctx)) {
        const m = STAFF_YEAR_LINE.exec(line)
        const n = m ? countOf({ kind: 'text', text: m[2].replace(/[ \u00a0\u202f]/g, '') }) : null
        if (n === null) { warnField('Среднесписочная числ.', item.n); continue }
        entry(Number(m[1])).headcount = n
      }
    }
  }
  for (const g of salaryGroups) {
    for (const item of g.items) {
      for (const line of linesOf(item.b, ctx)) {
        const m = STAFF_YEAR_LINE.exec(line)
        const money = m ? /^([\d \u00a0\u202f]+(?:[.,]\d+)?)\s*руб/i.exec(m[2].trim()) : null
        const n = money ? numberOf({ kind: 'text', text: money[1].trim() }) : null
        if (n === null) { warnField('Средняя заработная плата', item.n); continue }
        entry(Number(m[1])).avgSalaryRub = n
      }
    }
  }
  return [...byYear.values()]
}

// Разбор «Сводки»: реквизиты, значения стандартного блока и часть details.
function parseSummary(grid, ctx) {
  const groups = groupSummary(grid)
  const warnField = (label, row) => ctx.warn(`Поле «${sliceChars(label, 80)}» (строка ${row}): значение не распознано`)
  const byKey = new Map()
  const heads = []
  const extraOkved = []
  for (const g of groups) {
    const folded = foldLabel(g.label)
    const key = FIELD_KEYS.get(folded) ?? (folded.startsWith(EXTRA_OKVED_PREFIX) ? 'okvedExtra' : null)
    if (key === 'header') continue
    if (key === 'okvedExtra') { extraOkved.push(g); continue }
    if (key) {
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key).push(g)
      continue
    }
    const first = g.items[0]
    const firstLine = first ? linesOf(first.b, ctx)[0] : undefined
    const looksLikeHead = HEAD_POSITIONS.has(folded) || (firstLine !== undefined && /,\s*ИНН\s*:?\s*\d{10,12}\s*$/i.test(firstLine) && !/%/.test(firstLine))
    if (looksLikeHead) heads.push(g)
    else ctx.warn(`Неизвестное поле «${sliceChars(g.label, 80)}» (строка ${g.row}): пропущено`)
  }
  const all = (key) => byKey.get(key) ?? []
  const firstGroup = (key) => all(key)[0] ?? null
  // Скаляр: первая непустая ячейка B первой группы ключа.
  const scalarCell = (key) => firstGroup(key)?.items.find((it) => it.b)?.b ?? null
  const scalarItem = (key) => firstGroup(key)?.items.find((it) => it.b) ?? null
  const scalarText = (key) => textOf(scalarCell(key), ctx)
  const scalarDate = (key, label) => {
    const item = scalarItem(key)
    if (!item) return null
    const d = dateOf(item.b, ctx)
    if (d === null) warnField(label, item.n)
    return d
  }
  const listLines = (key) => all(key).flatMap((g) => g.items.flatMap((it) => linesOf(it.b, ctx)))

  // Реквизит: нечитаемое значение — null (ИНН — ошибка файла выше по стеку, остальные — предупреждение).
  const identifier = (key, spec) => {
    const cell = scalarCell(key)
    if (!cell) return null
    const r = identifierValue(cell, spec, 0)
    if (r.error || r.value === INVALID || r.value === null) {
      if (key !== 'inn') ctx.warn(`Поле «${sliceChars(firstGroup(key).label, 80)}»: значение не распознано`)
      return null
    }
    return r.value
  }
  const inn = identifier('inn', ID_SPECS.inn)
  const kpp = identifier('kpp', ID_SPECS.kpp)
  const ogrn = identifier('ogrn', ID_SPECS.ogrn)

  const fullName = scalarText('fullName')
  const shortName = scalarText('shortName')

  // Статус и значения стандартного блока company.
  const statusText = scalarText('status')
  const status = statusText === null ? null : STATUS_ALIASES.get(foldLabel(statusText)) ?? statusText
  const registeredOn = scalarDate('registeredOn', 'Дата регистрации')
  const liquidatedOn = scalarDate('liquidatedOn', 'Дата ликвидации')
  const okvedLine = linesOf(scalarCell('okved'), ctx)[0]
  const okved = okvedLine ? parseOkved(okvedLine) : { code: null, name: null }
  if (okvedLine && okved.code === null) warnField('Основной вид деятельности', scalarItem('okved').n)
  const sme = scalarText('sme')
  const capitalText = scalarText('capital')
  const authorizedCapital = capitalText === null ? null : rublesStringFromText(capitalText)
  if (capitalText !== null && authorizedCapital === null) warnField('Уставный капитал', scalarItem('capital').n)

  const staff = parseStaff(all('staff'), all('salary'), ctx, warnField)
  const lastStaff = staff.reduce((best, s) => (s.headcount !== null && (best === null || s.year > best.year) ? s : best), null)

  // Стороны. covered — строки, даты которых попали в сами сведения; даты прочих строк идут в recordDates.
  const covered = new Set()
  const partyRows = (groupsOf) => groupsOf.flatMap((g) => g.items.filter((it) => it.b).flatMap((it) => linesOf(it.b, ctx).map((line) => {
    covered.add(it.n)
    return { party: parseParty(line), since: dateOf(it.c, ctx), firstRecordAt: dateOf(it.d, ctx), position: g.label }
  })))
  const headList = partyRows(heads).map(({ party, since, firstRecordAt, position }) => ({
    position: ctx.clip(position), name: party.name, inn: party.inn, since, firstRecordAt,
  }))
  const founderList = partyRows(all('founders')).map(({ party, since, firstRecordAt }) => ({
    name: party.name, inn: party.inn, ogrn: party.ogrn, sharePercent: party.sharePercent, amountRub: party.amountRub, since, firstRecordAt,
  }))
  const ownerList = partyRows(all('owners')).map(({ party, since, firstRecordAt }) => ({
    name: party.name, inn: party.inn, sharePercent: party.sharePercent, since, firstRecordAt,
  }))

  const okvedExtra = extraOkved.flatMap((g) => g.items.flatMap((it) => linesOf(it.b, ctx).map(parseOkved)))
  const bankLines = listLines('bank')
  const bankAccounts = []
  for (let i = 0; i < bankLines.length; i += 2) bankAccounts.push({ bank: bankLines[i], note: bankLines[i + 1] ?? null })
  const addressItem = scalarItem('address')
  const markers = listLines('markers')

  const L = ctx.limits
  const has = (key) => byKey.has(key)
  const details = { version: DETAILS_VERSION }
  // Ключ пишется, только если строка поля есть в «Сводке».
  const put = (target, name, key, value) => { if (has(key)) target[name] = value() }
  const putGroup = (name, group) => { if (Object.keys(group).length) details[name] = group }
  const putList = (name, key, list, limit, truncatedKey = name) => put(details, name, key, () => ctx.cap(list(), limit, truncatedKey))

  putList('lists', 'lists', () => listLines('lists'), L.list)
  const names = {}
  put(names, 'foreign', 'foreignName', () => scalarText('foreignName'))
  putGroup('names', names)
  const registration = {}
  put(registration, 'authorityCode', 'authorityCode', () => scalarText('authorityCode'))
  put(registration, 'taxAuthorityCode', 'taxAuthorityCode', () => scalarText('taxAuthorityCode'))
  put(registration, 'taxRegisteredAt', 'taxRegisteredAt', () => scalarDate('taxRegisteredAt', 'Дата пост. на учет'))
  putGroup('registration', registration)
  const contacts = {}
  put(contacts, 'address', 'address', () => scalarText('address'))
  put(contacts, 'addressSince', 'address', () => (addressItem ? dateOf(addressItem.c, ctx) : null))
  put(contacts, 'addressFirstRecordAt', 'address', () => (addressItem ? dateOf(addressItem.d, ctx) : null))
  for (const key of ['phones', 'emails', 'sites']) put(contacts, key, key, () => ctx.cap(listLines(key), L.list, `contacts.${key}`))
  putGroup('contacts', contacts)
  if (heads.length) details.heads = ctx.cap(headList, L.heads, 'heads')
  putList('founders', 'founders', () => founderList, L.founders)
  putList('owners', 'owners', () => ownerList, L.owners)
  if (extraOkved.length) details.okvedExtra = ctx.cap(okvedExtra, L.okvedExtra, 'okvedExtra')
  const codes = {}
  for (const k of SCALAR_CODES) put(codes, k, k, () => scalarText(k))
  putGroup('codes', codes)
  putList('bankAccounts', 'bank', () => bankAccounts, L.bankAccounts)
  if (has('staff') || has('salary')) details.staff = ctx.cap(staff, L.staff, 'staff')
  putList('statistics', 'statistics', () => listLines('statistics'), L.statistics)

  // Даты записей остальных строк «Сводки» (наименования, КПП, уставный капитал и др.).
  if (addressItem) covered.add(addressItem.n)
  const recordDates = []
  for (const g of groups) {
    if (FIELD_KEYS.get(foldLabel(g.label)) === 'header') continue
    const label = ctx.clip(g.label.trim(), RECORD_LABEL_CHARS)
    for (const item of g.items) {
      if (covered.has(item.n) || (!item.c && !item.d)) continue
      const since = dateOf(item.c, ctx)
      const firstRecordAt = dateOf(item.d, ctx)
      if ((item.c && since === null) || (item.d && firstRecordAt === null)) warnField(label, item.n)
      recordDates.push({ label, since, firstRecordAt })
    }
  }
  // Столбцов дат в листе нет — нет и ключа.
  if (recordDates.length || grid.rows.some((row) => row.cells.has(3) || row.cells.has(4))) {
    details.recordDates = ctx.cap(recordDates, L.recordDates, 'recordDates')
  }

  return {
    inn,
    kpp,
    ogrn,
    name: shortName ?? fullName,
    fullName,
    company: {
      status,
      registeredOn,
      liquidatedOn,
      okvedCode: okved.code,
      okvedName: okved.name,
      smeCategory: sme,
      staff: lastStaff?.headcount ?? null,
      authorizedCapital,
      otherInfo: null,
    },
    checks: markers.map((text) => ({ text, tone: checkTone(text) })),
    details,
  }
}

// ── Предел размера ──────────────────────────────────────────────────────────────────────────────────────
// Часть компании больше предела: у самых старых дел (без даты — в первую очередь) убираются инстанции и аннотации, пока не уложится;
// truncated.caseTexts — число дел, у которых тексты убраны. → итоговый размер в байтах jsonb::text.
const TEXT_KEYS = ['instances', 'annotation']
const CASE_TEXTS_SLACK = 64 // байт на саму запись truncated.caseTexts
function dropCaseTexts(details, ctx, max) {
  let size = jsonbTextBytes(details)
  if (size <= max || !details.arbitration) return size
  const cases = Object.values(details.arbitration).flat()
    .filter((c) => TEXT_KEYS.some((k) => typeof c[k] === 'string'))
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
  let dropped = 0
  for (const item of cases) {
    if (size <= max - CASE_TEXTS_SLACK) break
    for (const key of TEXT_KEYS) {
      if (typeof item[key] !== 'string') continue
      size -= Buffer.byteLength(JSON.stringify(item[key])) - 'null'.length
      item[key] = null
    }
    ctx.truncated.caseTexts = ++dropped
  }
  return jsonbTextBytes(details)
}

// ── Сборка ──────────────────────────────────────────────────────────────────────────────────────────────
function emptyArbitration() {
  return { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } }
}

// Книга уже открыта: openZip + openWorkbookSheets сделал вызывающий (parseFocusWorkbook), summaryRef — { name, part } листа «Сводка и история».
export async function readCompanyBook(zip, book, summaryRef, { limits, detailsLimits, reportDate }) {
  const dl = resolveDetailsLimits(detailsLimits)
  const sst = await readSharedStrings(zip, book.sharedStringsPart, limits)
  const ctx = createCtx({ limits: dl, date1904: book.date1904 })
  const budget = { left: dl.keptCells }
  const read = async (ref, options = {}) => readGrid(zip, ref.part, { limits, sst, budget, ...options })
  const sheets = [] // прочитанные листы (названия из книги) — в stats
  const optional = async (label, options) => {
    const ref = book.find(label)
    if (!ref) return null
    sheets.push(ref.name)
    return read(ref, options)
  }

  const summaryGrid = await read(summaryRef)
  const summary = parseSummary(summaryGrid, ctx)
  if (summary.inn === null) throw new FocusParseError('company_inn_missing', 'в «Сводке и истории» нет ИНН или он некорректен')

  const date = DATE_ARG.test(String(reportDate ?? '')) ? reportDate : null
  const values = {
    company: summary.company,
    checks: summary.checks,
    finance: { year: null, revenue: null, netProfit: null, balance: null },
    arbitration: emptyArbitration(),
    enforcement: { count: null, amount: null },
  }
  const details = summary.details

  // Ключ листа есть в details, только если лист есть в книге и распознан.
  const financeGrid = await optional(COMPANY_SHEETS.finance)
  if (financeGrid) {
    const f = parseFinance(financeGrid, ctx)
    values.finance = financeStandard(f.standard)
    if (f.recognized) {
      details.fns = f.fns
      details.finance = f.finance
    } else {
      ctx.warn('Финансы: не распознаны строки листа')
    }
  }
  const tables = [
    ['taxesPaid', COMPANY_SHEETS.taxesPaid, parseTaxesPaid],
    ['taxDebts', COMPANY_SHEETS.taxDebts, parseTaxDebts],
    ['taxBurden', COMPANY_SHEETS.taxBurden, parseTaxBurden],
  ]
  for (const [key, label, parse] of tables) {
    const grid = await optional(label)
    const table = grid ? parse(grid, ctx) : null
    if (table) details[key] = table
  }

  // Арбитраж: лист есть и пуст — 0 дел на 0; листа нет — «нет данных».
  const arbitration = {}
  for (const role of ['plaintiff', 'defendant']) {
    const grid = await optional(COMPANY_SHEETS[role])
    if (!grid) continue
    const parsed = parseArbitrationSheet(grid, ctx, role === 'plaintiff' ? 'истец' : 'ответчик')
    if (!parsed) continue
    values.arbitration[role] = arbitrationWindow(parsed.cases, date)
    arbitration[role] = ctx.cap(parsed.cases.map(caseForDetails), dl.arbitrationCases, `arbitration.${role}`)
  }
  if (Object.keys(arbitration).length) details.arbitration = arbitration

  const lists = [
    ['leasing', COMPANY_SHEETS.leasing, parseLeasing],
    ['licenses', COMPANY_SHEETS.licenses, parseLicenses],
    ['sro', COMPANY_SHEETS.sro, parseSro],
  ]
  for (const [key, label, parse] of lists) {
    const grid = await optional(label)
    const list = grid ? parse(grid, ctx) : null
    if (list) details[key] = list
  }
  const ekgGrid = await optional(COMPANY_SHEETS.ekg, { links: true })
  if (ekgGrid) {
    const ekg = parseEkg(ekgGrid, ctx)
    if (ekg !== undefined) details.ekg = ekg
  }

  details.warnings = ctx.warnings()
  details.truncated = ctx.truncated
  const max = dl.totalBytes - REPORT_DATE_SLACK
  if (dropCaseTexts(details, ctx, max) > max) {
    throw new FocusParseError('company_too_large', 'расширенные сведения о компании больше допустимого размера')
  }

  const row = {
    row: 1,
    inn: summary.inn,
    innRaw: summary.inn,
    kpp: summary.kpp,
    ogrn: summary.ogrn,
    name: summary.name,
    fullName: summary.fullName,
    values,
    details,
    errors: [],
  }
  return {
    ok: true,
    kind: 'company',
    sheet: summaryRef.name,
    columns: { field: 'A', value: 'B', since: 'C', firstRecordAt: 'D' },
    warnings: [],
    missingOptional: [],
    stats: { sheetRows: summaryGrid.sheetRows, cells: summaryGrid.cells, blankRows: 0, sheets },
    rows: [row],
  }
}

export async function parseFocusCompanyWorkbook(buffer, options = {}) {
  const limits = resolveLimits(options.limits)
  try {
    const zip = openZip(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength), limits)
    const book = await openWorkbookSheets(zip, limits)
    const summary = book.find(COMPANY_SUMMARY_SHEET)
    if (!summary) throw new FocusParseError('sheet_missing', `в книге нет листа «${COMPANY_SUMMARY_SHEET}»`)
    return await readCompanyBook(zip, book, summary, { limits, detailsLimits: options.detailsLimits, reportDate: options.reportDate })
  } catch (err) {
    if (err instanceof FocusParseError) return fileError(err.code, err.detail, err.extra)
    throw err
  }
}

