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
  NO_VALUE, REPORT_DATE_SLACK, countOf, createCtx, dateOf, fitDetails, foldLabel, linesOf, longTextOf, numberOf, plainSpaces, rawTextOf,
  readGrid, rublesStringFromText, sliceChars, splitLines, textOf,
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
// Поля «Сводки» с одним значением в сведениях и стандартном блоке: второе и следующие значения уходят в recordDates (value).
const SCALAR_KEYS = [
  'fullName', 'shortName', 'foreignName', 'status', 'sme', 'capital', 'okved', 'inn', 'kpp', 'ogrn', 'registeredOn', 'liquidatedOn', 'address',
  'authorityCode', 'taxAuthorityCode', 'taxRegisteredAt', ...SCALAR_CODES,
]
const DATE_KEYS = new Set(['registeredOn', 'liquidatedOn', 'taxRegisteredAt'])
// Поле стандартного блока company → поле «Сводки»: строки с такой подписью нет — поля в файле нет (row.present).
const PRESENT_COMPANY = {
  status: 'status', registeredOn: 'registeredOn', liquidatedOn: 'liquidatedOn', okvedCode: 'okved', okvedName: 'okved', smeCategory: 'sme',
  staff: 'staff', authorizedCapital: 'capital',
}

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
// ОГРН, долей или суммой (в названии бывают запятые); остальное ищется по месту, нераспознанный хвост — в note. Строка приходит с уже
// схлопнутыми пробелами (plainSpaces).
const PARTY_TAIL = /,\s*(?=(?:ИНН|ОГРН(?:ИП)?)\s*:?\s*\d|~?\s*\d+(?:[.,]\d+)?\s*%|\d[\d ]*(?:[.,]\d+)?\s*(?:руб|р\.|₽))/i
const PARTY_INN = /(?:^|,\s*)ИНН\s*:?\s*(\d{10}|\d{12})(?!\d)/i
const PARTY_OGRN = /(?:^|,\s*)ОГРН(?:ИП)?\s*:?\s*(\d{13}|\d{15})(?!\d)/i
const PARTY_SHARE = /(?:^|,\s*)~?\s*(\d+(?:[.,]\d+)?)\s*%/
const PARTY_AMOUNT = /(?:^|,\s*)(\d[\d ]*(?:[.,]\d+)?)\s*(?:руб(?:лей|ля|ль)?\.?|р\.|₽)(?![а-яё])/i

function parseParty(line) {
  const tail = PARTY_TAIL.exec(line)
  // Строка без названия перед реквизитом не теряется: она целиком становится названием.
  const name = (tail ? line.slice(0, tail.index) : line).trim() || line
  let left = tail ? line.slice(tail.index) : ''
  // Распознанная часть вырезается из остатка; непригодное значение остаётся в нём.
  const take = (re, value = (s) => s) => {
    const m = re.exec(left)
    const out = m ? value(m[1]) : null
    if (out !== null) left = left.slice(0, m.index) + left.slice(m.index + m[0].length)
    return out
  }
  const inn = take(PARTY_INN)
  const ogrn = take(PARTY_OGRN)
  const sharePercent = take(PARTY_SHARE, (v) => Number(v.replace(',', '.')))
  const amountRub = take(PARTY_AMOUNT, (v) => numberOf({ kind: 'text', text: v.trim() }))
  const note = left.split(/[,;](?=\s|$)/).map((part) => part.trim()).filter(Boolean).join(', ') || null
  return { name, inn, ogrn, sharePercent, amountRub, note }
}

const OKVED_LINE = /^(\d{2}(?:\.\d{1,2}){0,2})\s+(.+)$/
function parseOkved(line) {
  const m = OKVED_LINE.exec(line)
  return m ? { code: m[1], name: m[2].trim() } : { code: null, name: line }
}

const STAFF_YEAR_LINE = /^за\s+(\d{4})\s*(?:г\.?|год)?\s*:\s*(.+)$/i

function parseStaff(staffGroups, salaryGroups, ctx, unrecognized) {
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
        if (n === null) { unrecognized('Среднесписочная числ.', item, line, 'staff'); continue }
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
        if (n === null) { unrecognized('Средняя заработная плата', item, line, null); continue }
        entry(Number(m[1])).avgSalaryRub = n
      }
    }
  }
  return [...byYear.values()]
}

// Значения полей с одним значением сверх использованного: строка → { values, primary }. Использованное — первая непустая ячейка первой
// группы поля (у ОКВЭД — её первая строка; primary — значения взяты из этой самой ячейки).
function extraValues(all, ctx) {
  const out = new Map()
  for (const key of SCALAR_KEYS) {
    let used = false
    for (const g of all(key)) {
      for (const item of g.items) {
        if (!item.b) continue
        if (!used && g === all(key)[0]) {
          used = true
          const rest = key === 'okved' ? linesOf(item.b, ctx).slice(1) : []
          if (rest.length) out.set(item.n, { values: rest, primary: true })
          continue
        }
        const date = DATE_KEYS.has(key) && item.b.kind === 'number' ? dateOf(item.b, ctx) : null
        const value = date ?? longTextOf(item.b, ctx)
        if (value !== null) out.set(item.n, { values: [value] })
      }
    }
  }
  return out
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
  // Нечитаемое значение («Бессрочно» вместо даты) не теряется: оно уходит в recordDates своей строки (value). unreadable — поля стандартного
  // блока с таким значением: о поле файл ничего не говорит (row.present), прежнее значение им не стирается.
  const unparsed = new Map() // строка листа → значения (не больше предела recordDates на строку)
  let unkept = 0 // значения сверх предела: только в счёт truncated.recordDates
  const unreadable = new Set()
  const keep = (item, value, field = null) => {
    if (value !== null) {
      let values = unparsed.get(item.n)
      if (!values) unparsed.set(item.n, values = [])
      if (values.length < ctx.limits.recordDates) values.push(value)
      else unkept++
    }
    if (field !== null) unreadable.add(field)
  }
  const firstGroup = (key) => all(key)[0] ?? null
  // Скаляр: первая непустая ячейка B первой группы ключа.
  const scalarCell = (key) => firstGroup(key)?.items.find((it) => it.b)?.b ?? null
  const scalarItem = (key) => firstGroup(key)?.items.find((it) => it.b) ?? null
  const scalarText = (key) => textOf(scalarCell(key), ctx)
  const scalarDate = (key, label) => {
    const item = scalarItem(key)
    if (!item) return null
    const d = dateOf(item.b, ctx)
    if (d === null) { warnField(label, item.n); keep(item, longTextOf(item.b, ctx), key) }
    return d
  }
  const listLines = (key) => all(key).flatMap((g) => g.items.flatMap((it) => linesOf(it.b, ctx)))

  // Реквизит: нечитаемое значение — null (ИНН — ошибка файла выше по стеку, остальные — предупреждение). Нечитаемые — в badIds.
  const badIds = new Set()
  const identifier = (key, spec) => {
    const cell = scalarCell(key)
    if (!cell) return null
    const r = identifierValue(cell, spec, 0)
    if (r.error || r.value === INVALID || r.value === null) {
      if (r.error || r.value === INVALID) badIds.add(key)
      if (key !== 'inn') ctx.warn(`Поле «${sliceChars(firstGroup(key).label, 80)}»: значение не распознано`)
      return null
    }
    return r.value
  }
  const inn = identifier('inn', ID_SPECS.inn)
  const kpp = identifier('kpp', ID_SPECS.kpp)
  const ogrn = identifier('ogrn', ID_SPECS.ogrn)
  // Нечитаемый КПП не пишет ключ сведений kpp (он вытеснил бы КПП реестра): исходный текст — в recordDates.
  if (badIds.has('kpp')) keep(scalarItem('kpp'), longTextOf(scalarCell('kpp'), ctx))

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
  if (capitalText !== null && authorizedCapital === null) {
    warnField('Уставный капитал', scalarItem('capital').n)
    keep(scalarItem('capital'), capitalText, 'capital')
  }

  const staff = parseStaff(all('staff'), all('salary'), ctx, (label, item, line, field) => { warnField(label, item.n); keep(item, ctx.clip(line), field) })
  const lastStaff = staff.reduce((best, s) => (s.headcount !== null && (best === null || s.year > best.year) ? s : best), null)

  // Даты записи строки, которые есть, но не читаются («с основания», «не указана»): «<столбец>: <исходный текст>».
  const unreadDates = (item) => [['Дата внесения сведений', item.c], ['Дата первой записи', item.d]].flatMap(([title, cell]) => {
    if (!cell || dateOf(cell, ctx) !== null) return []
    if (cell.kind !== 'text' && cell.kind !== 'number') return [{ text: null }]
    const raw = rawTextOf(cell)
    return raw === null || NO_VALUE.has(raw) ? [] : [{ text: `${title}: ${ctx.clip(raw)}` }]
  })
  const withDates = (note, item) => [note, ...unreadDates(item).map((d) => d.text)].filter(Boolean).join(', ') || null

  // Стороны. covered — строки, даты которых попали в сами сведения; даты прочих строк идут в recordDates. Строка стороны разбирается целиком:
  // усекаются уже название и хвост. Нечитаемая дата записи стороны — в её note.
  const covered = new Set()
  const partyRows = (groupsOf) => groupsOf.flatMap((g) => g.items.filter((it) => it.b).flatMap((it) => splitLines(rawTextOf(it.b)).map((line) => {
    covered.add(it.n)
    const party = parseParty(plainSpaces(line))
    const since = dateOf(it.c, ctx)
    const firstRecordAt = dateOf(it.d, ctx)
    const note = withDates(party.note, it)
    return {
      position: g.label,
      item: {
        name: ctx.clip(party.name, ctx.limits.longChars), inn: party.inn, ogrn: party.ogrn, sharePercent: party.sharePercent,
        amountRub: party.amountRub, since, firstRecordAt, note: note === null ? null : ctx.clip(note, ctx.limits.longChars),
      },
    }
  })))
  const headList = partyRows(heads).map(({ position, item }) => ({ position: ctx.clip(position), ...item }))
  const founderList = partyRows(all('founders')).map(({ item }) => item)
  const ownerList = partyRows(all('owners')).map(({ item }) => item)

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
  if (!badIds.has('kpp')) put(details, 'kpp', 'kpp', () => kpp)
  const names = {}
  // Краткое наименование карточка контрагента не берёт (name — своё), поэтому оно хранится в сведениях.
  put(names, 'short', 'shortName', () => scalarText('shortName'))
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

  // Даты записей остальных строк «Сводки» (наименования, КПП, уставный капитал и др.) и значения сверх первого у полей с одним значением.
  const extra = extraValues(all, ctx)
  const recordDates = []
  for (const g of groups) {
    if (FIELD_KEYS.get(foldLabel(g.label)) === 'header') continue
    const label = ctx.clip(g.label.trim(), RECORD_LABEL_CHARS)
    for (const item of g.items) {
      const { values: others = [], primary = false } = extra.get(item.n) ?? {}
      const inParties = covered.has(item.n)
      // Нечитаемая дата записи — замечание; у сторон исходный текст уже в note, у адреса и прочих строк — здесь, значением записи.
      const unread = unreadDates(item)
      if (unread.length) warnField(label, item.n)
      const raw = inParties ? [] : unread.map((d) => d.text).filter((t) => t !== null)
      const values = [...(unparsed.get(item.n) ?? []), ...others, ...raw]
      const dated = !inParties && item !== addressItem && Boolean(item.c || item.d)
      // Первая строка поля с несколькими значениями в ячейке: сама запись (value: null) и записи прочих значений.
      const entries = dated && (primary || values.length === 0) ? [null, ...values] : values
      if (entries.length === 0) continue
      const since = dateOf(item.c, ctx)
      const firstRecordAt = dateOf(item.d, ctx)
      for (const value of entries) recordDates.push({ label, value, since, firstRecordAt })
    }
  }
  // Столбцов дат в листе нет и лишних значений нет — нет и ключа.
  if (recordDates.length || grid.rows.some((row) => row.cells.has(3) || row.cells.has(4))) {
    details.recordDates = ctx.cap(recordDates, L.recordDates, 'recordDates')
    if (unkept > 0) ctx.truncated.recordDates = recordDates.length + unkept
  }

  if (lastStaff !== null) unreadable.delete('staff') // численность за какой-то год прочитана
  const present = Object.entries(PRESENT_COMPANY).filter(([, key]) => has(key) && !unreadable.has(key)).map(([field]) => `company.${field}`)
  if (has('markers')) present.push('checks')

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
    present,
  }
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
  // Отброшенные за пределом столбцы отмечаются в truncated: «<ключ>.columns» — номер самого правого столбца листа.
  const noteColumns = (grid, key) => { if (grid.droppedColumns) ctx.truncated[`${key}.columns`] = grid.droppedColumns }
  const optional = async (key, label, options) => {
    const ref = book.find(label)
    if (!ref) return null
    sheets.push(ref.name)
    const grid = await read(ref, options)
    noteColumns(grid, key)
    return Object.assign(grid, { name: ref.name })
  }

  const summaryGrid = await read(summaryRef)
  noteColumns(summaryGrid, 'summary')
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
  // Поля стандартного блока, которые есть в файле: из «Сводки» — по её строкам, суммы и счётчики — по своим листам.
  const present = [...summary.present]

  // Ключ листа есть в details, только если лист есть в книге и распознан.
  const financeGrid = await optional('finance', COMPANY_SHEETS.finance)
  if (financeGrid) {
    const f = parseFinance(financeGrid, ctx)
    values.finance = financeStandard(f.standard)
    // Лист без единого года показателей (только строки «по данным ФНС») о финансах стандартного блока не говорит: прежние не стираются.
    if (values.finance.year !== null) present.push('finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance')
    if (f.recognized) {
      details.fns = f.fns
      // Так же и таблица: без строк показателей при строках ФНС ключа finance нет — прежняя таблица остаётся.
      if (f.fns === null || f.finance?.rows.length) details.finance = f.finance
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
    const grid = await optional(key, label)
    const table = grid ? parse(grid, ctx) : null
    if (table) details[key] = table
  }

  // Арбитраж: лист есть и пуст — 0 дел на 0; листа нет — «нет данных».
  const arbitration = {}
  for (const role of ['plaintiff', 'defendant']) {
    const grid = await optional(`arbitration.${role}`, COMPANY_SHEETS[role])
    if (!grid) continue
    const parsed = parseArbitrationSheet(grid, ctx, role === 'plaintiff' ? 'истец' : 'ответчик')
    if (!parsed) continue
    values.arbitration[role] = arbitrationWindow(parsed.cases, date)
    present.push(`arbitration.${role}.count`, `arbitration.${role}.amount`)
    arbitration[role] = ctx.cap(parsed.cases.map(caseForDetails), dl.arbitrationCases, `arbitration.${role}`)
  }
  if (Object.keys(arbitration).length) details.arbitration = arbitration

  const lists = [
    ['leasing', COMPANY_SHEETS.leasing, parseLeasing],
    ['licenses', COMPANY_SHEETS.licenses, parseLicenses],
    ['sro', COMPANY_SHEETS.sro, parseSro],
  ]
  for (const [key, label, parse] of lists) {
    const grid = await optional(key, label)
    const list = grid ? parse(grid, ctx) : null
    if (list) details[key] = list
  }
  const ekgGrid = await optional('ekg', COMPANY_SHEETS.ekg, { links: true })
  if (ekgGrid) {
    const ekg = parseEkg(ekgGrid, ctx)
    if (ekg !== undefined) details.ekg = ekg
  }

  details.warnings = ctx.warnings()
  details.truncated = ctx.truncated
  const max = dl.totalBytes - REPORT_DATE_SLACK
  if (fitDetails(details, max, { textFloor: dl.stringChars }) > max) {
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
    present,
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

