// Разбор выгрузки «Мои контрагенты» (Контур.Фокус) в строки с нормализованными значениями. Без БД и сети.
//
// parseFocusWorkbook(buffer, options) → { ok: true, kind, sheet, columns, warnings, missingOptional, unknownColumns, stats, rows } или
// { ok: false, code, detail } (ошибка файла — код из FOCUS_FILE_ERRORS). Исключение — только при ошибке программы.
// Вид выгрузки определяется по листам: есть «Список организаций» — реестр «Мои контрагенты» (kind: 'registry', строка = компания);
// нет его, есть «Сводка и история» — детальная выгрузка одной компании (kind: 'company', одна строка, company.js); иначе sheet_missing.
// Строка реестра: { row, inn, innRaw, kpp, ogrn, name, fullName, values, present, errors, warnings, details }. present — какие поля
// стандартного блока есть в файле («company.status», «checks», «finance.year», «arbitration.defendant.count», …): у выгрузки без столбца
// значение из values не означает «пусто»; поле с нечитаемым значением (и его группа) из present строки убирается. errors — только ИНН,
// КПП, ОГРН (такая строка пропускается); warnings — нераспознанные значения прочих столбцов (поле пусто, компания сохраняется); details — часть
// «registry» расширенных сведений (без reportDate): ключ есть, только если столбец есть в файле. unknownColumns — заголовки, которых разбор
// не знает (данные не читаются). unknownColumns и row.warnings есть только у реестра.
// options: limits, detailsLimits и reportDate (дата отчёта «ГГГГ-ММ-ДД»; нужна детальной выгрузке для окна арбитража).
import { FocusParseError, fileError } from './errors.js'
import { resolveDetailsLimits, resolveLimits } from './limits.js'
import { openZip } from './zip.js'
import { openWorkbookSheets, readSharedStrings, readZeroFormats, scanSheet } from './ooxml.js'
import { COMPANY_SUMMARY_SHEET, readCompanyBook } from './company.js'
import { createCtx, jsonbTextBytes, linesOf, longTextOf, parseAddresses, parseRelations, rawTextOf } from './companyCells.js'
import {
  FOCUS_FIELDS, FOCUS_FIELD_BY_ID, FOCUS_REQUIRED_FIELDS, FOCUS_SHEET_NAME, HEADER_TO_FIELD, checkTone, columnLetters,
} from './fields.js'
import {
  DIGITS_LOST, ID_SPECS, INVALID, checkLines, cleanText, dateValue, identifierValue, integerValue, moneyValue, normalizeLabel, parseDecimal,
  textValue,
} from './values.js'

const YEAR_MIN = 1990
const YEAR_MAX = 2100
// Столбцы, ошибка в которых пропускает строку: без них карточку не сопоставить. Остальные — замечания (row.warnings).
const IDENTITY_FIELDS = new Set(['inn', 'kpp', 'ogrn'])
const UNKNOWN_COLUMNS_MAX = 50
const UNKNOWN_HEADER_CHARS = 100
// Составные значения сведений: ключи есть всегда, когда есть хотя бы один из столбцов.
const DETAIL_GROUPS = {
  enforcement: ['count', 'amount'],
  supplierContracts: ['amountRub', 'count'],
  supplierPurchases: ['amountRub', 'count'],
  customerContracts: ['amountRub', 'count'],
  customerPurchases: ['amountRub', 'count'],
}
// Связанные поля стандартного блока: нечитаемое значение одного делает неизвестной всю группу (остальные пути — по одному).
const PRESENT_GROUPS = [
  ['finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance'],
  ['arbitration.defendant.count', 'arbitration.defendant.amount'],
  ['arbitration.plaintiff.count', 'arbitration.plaintiff.amount'],
  ['enforcement.count', 'enforcement.amount'],
  ['company.okvedCode', 'company.okvedName'],
]
// Виды полей, пустое значение которых — пустой список.
const LIST_KINDS = new Set(['checks', 'relations', 'lines', 'addresses'])
const emptyValueOf = (kind) => (LIST_KINDS.has(kind) ? [] : null)

function emptyValues() {
  return {
    company: {
      status: null, registeredOn: null, liquidatedOn: null, okvedCode: null, okvedName: null, smeCategory: null, staff: null,
      authorizedCapital: null, otherInfo: null,
    },
    checks: [],
    finance: { year: null, revenue: null, netProfit: null, balance: null },
    arbitration: { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } },
    enforcement: { count: null, amount: null },
  }
}

function setPath(target, path, value) {
  let node = target
  for (let i = 0; i < path.length - 1; i++) node = node[path[i]]
  node[path[path.length - 1]] = value
}

// Сопоставление столбцов по заголовкам строки 1. unknown — заголовки, которых разбор не знает (для итога импорта: только названия).
function mapHeaders(headerCells) {
  const found = new Map() // id поля → { field, col }
  const duplicates = new Set()
  const unknown = new Set()
  for (const [col, cell] of [...headerCells].sort((a, b) => a[0] - b[0])) {
    if (cell.kind !== 'text' && cell.kind !== 'number') continue
    const title = cleanText(cell.text)
    if (title === null) continue
    const field = HEADER_TO_FIELD.get(normalizeLabel(title))
    if (!field) {
      if (unknown.size < UNKNOWN_COLUMNS_MAX) unknown.add([...title.replace(/\s+/g, ' ')].slice(0, UNKNOWN_HEADER_CHARS).join('').trim())
      continue
    }
    if (found.has(field.id)) duplicates.add(field.id)
    else found.set(field.id, { field, col })
  }
  if (duplicates.size) {
    const fields = [...duplicates]
    throw new FocusParseError('header_duplicate', `несколько столбцов для поля: ${fields.map((id) => `«${FOCUS_FIELD_BY_ID[id].header}»`).join(', ')}`, { fields })
  }
  const missing = FOCUS_REQUIRED_FIELDS.filter((id) => !found.has(id))
  if (missing.length) {
    throw new FocusParseError('header_missing', `нет обязательных столбцов: ${missing.map((id) => `«${FOCUS_FIELD_BY_ID[id].header}»`).join(', ')}`, { missing })
  }
  return { found, unknown: [...unknown] }
}

// Код ОКПО, регистрационный номер и т. п. — текст: ведущие нули числовой ячейки восстанавливаются только из формата с нулями.
function codeValue(cell, ctx) {
  if (cell.kind === 'number') {
    const dec = parseDecimal(cell.text.trim())
    if (dec && !dec.negative && dec.scale === 0) return dec.digits.padStart(ctx.zeroWidth(cell.style), '0')
  }
  return rawTextOf(cell)
}

// Значение ячейки поля → { value, raw?, error? }; error — суффикс кода («invalid» → `${field}_invalid`). text — ctx строки для пределов длины.
function convert(field, cell, ctx, text) {
  switch (field.kind) {
    case 'text':
      return { value: textValue(cell, { allowNumber: !field.textOnly }) }
    case 'multiline':
      return { value: textValue(cell) }
    case 'long':
      return { value: longTextOf(cell, text) }
    case 'code': {
      const value = codeValue(cell, ctx)
      return { value: value === null ? null : text.clip(value) }
    }
    case 'lines':
      return { value: text.cap(linesOf(cell, text), text.limits.list, field.id) }
    case 'relations':
      return { value: text.cap(parseRelations(rawTextOf(cell), text), text.limits.relations, field.id) }
    case 'address': {
      const list = parseAddresses(rawTextOf(cell), text)
      if (!list.length) return { value: null }
      const dated = list.find((a) => a.since !== null || a.firstRecordAt !== null) ?? list[0]
      return { value: { address: text.clip(list.map((a) => a.address).join('\n'), text.limits.longChars), since: dated.since, firstRecordAt: dated.firstRecordAt } }
    }
    case 'addresses':
      return { value: text.cap(parseAddresses(rawTextOf(cell), text), text.limits.list, field.id) }
    case 'inn':
    case 'kpp':
    case 'ogrn': {
      const zeros = cell.kind === 'number' ? ctx.zeroWidth(cell.style) : 0
      const r = identifierValue(cell, ID_SPECS[field.kind], zeros)
      return { value: r.error ? null : r.value, raw: r.raw, error: r.error }
    }
    case 'date':
      return { value: dateValue(cell, { date1904: ctx.date1904 }) }
    case 'staff':
    case 'count':
      return { value: integerValue(cell, { min: 0 }) }
    case 'year':
      return { value: integerValue(cell, { min: YEAR_MIN, max: YEAR_MAX }) }
    case 'money':
      return { value: moneyValue(cell, { thousands: true }) }
    case 'rubles':
      return { value: moneyValue(cell, { thousands: false }) }
    case 'checks':
      return { value: checkLines(cell) }
    default:
      throw new Error(`Неизвестный вид поля: ${field.kind}`)
  }
}

// Значение столбца → место в сведениях строки. Суммы госзакупок — числом (amountRub), исполнительные производства — строкой, как в focus_data.
function setDetail(details, field, value) {
  const [key, sub] = field.detail
  // Значения видов text / multiline берутся из ячейки целиком (так они идут в focus_data) — для сведений усекаются здесь.
  let text = value
  if (typeof value === 'string' && field.kind === 'multiline') text = details.ctx.clip(value, details.ctx.limits.longChars)
  if (typeof value === 'string' && field.kind === 'text') text = details.ctx.clip(value)
  if (sub === undefined) {
    details.data[key] = text
    return
  }
  details.data[key] ??= Object.fromEntries(DETAIL_GROUPS[key].map((k) => [k, null]))
  details.data[key][sub] = sub === 'amountRub' && text !== null ? Number(text) : text
}

// Часть реестра больше предела: с конца укорачивается самый объёмный список (truncated.<ключ> — исходная длина); строка не пропускается.
const TRUNCATED_SLACK = 1000
function fitRegistry(data, ctx, max) {
  let size = jsonbTextBytes(data)
  if (size <= max) return
  const lists = Object.keys(data)
    .filter((key) => key !== 'warnings' && Array.isArray(data[key]))
    .map((key) => {
      const sizes = data[key].map((item) => jsonbTextBytes(item) + 2)
      return { key, sizes, total: sizes.reduce((a, b) => a + b, 0), length: data[key].length }
    })
  while (size > max - TRUNCATED_SLACK) {
    const longest = lists.reduce((best, l) => (l.total > (best?.total ?? 0) ? l : best), null)
    if (!longest) return
    const itemSize = longest.sizes.pop()
    longest.total -= itemSize
    size -= itemSize
    data[longest.key].pop()
    ctx.truncated[longest.key] ??= longest.length
  }
}

function buildRow(rowNumber, cells, plan, present, ctx) {
  const values = emptyValues()
  const errors = []
  const notes = []
  const out = { row: rowNumber, inn: null, innRaw: null, kpp: null, ogrn: null, name: null, fullName: null, values, present, errors, warnings: notes }
  const text = createCtx({ limits: ctx.detailsLimits, date1904: ctx.date1904 })
  const details = { data: {}, ctx: text }
  const unread = new Set() // пути стандартного блока с нечитаемым значением
  let blank = true
  for (const { field, col } of plan) {
    const cell = cells.get(col) ?? { kind: 'empty', text: '', style: null }
    if (cell.kind !== 'empty') blank = false
    const identity = IDENTITY_FIELDS.has(field.id)
    let failed = false
    const issue = (code) => {
      failed = true
      ;(identity ? errors : notes).push({ code, field: field.id, column: columnLetters(col) })
      if (!identity) text.warn(`Столбец «${field.header}»: значение не распознано`)
    }
    let result
    if (cell.kind === 'formula') {
      issue('formula_cell')
      result = { value: emptyValueOf(field.kind) }
    } else if (cell.kind === 'error') {
      issue('cell_error')
      result = { value: emptyValueOf(field.kind) }
    } else if (cell.kind === 'invalid' || cell.kind === 'bool') {
      issue(`${field.id}_invalid`)
      result = { value: emptyValueOf(field.kind) }
    } else {
      result = convert(field, cell, ctx, text)
      if (result.error === DIGITS_LOST) issue(`${field.id}_digits_lost`)
      else if (result.error === INVALID || result.value === INVALID) {
        issue(`${field.id}_invalid`)
        result = { ...result, value: emptyValueOf(field.kind) }
      }
    }
    const { value } = result
    if (failed && field.path) {
      const path = field.path.join('.')
      for (const member of PRESENT_GROUPS.find((group) => group.includes(path)) ?? [path]) unread.add(member)
    }
    if (field.detail) setDetail(details, field, value)
    switch (field.id) {
      case 'inn':
        out.inn = value
        out.innRaw = result.raw ?? null
        // Нет значения и нет другой ошибки — значит, ИНН не указан (пустая ячейка или одни невидимые знаки).
        if (value === null && !failed) errors.push({ code: 'inn_missing', field: 'inn', column: columnLetters(col) })
        break
      case 'kpp': out.kpp = value; break
      case 'ogrn': out.ogrn = value; break
      case 'name': out.name = value; break
      case 'fullName': out.fullName = value; break
      case 'checks':
        values.checks = value.map((line) => ({ text: line, tone: checkTone(line) }))
        break
      default:
        if (field.path) setPath(values, field.path, value)
    }
  }
  if (blank) return null
  if (unread.size) out.present = present.filter((path) => !unread.has(path))
  // Эти два значения вкладка берёт из части реестра, поэтому при нечитаемой ячейке ключ в часть не пишется вовсе: в карточке остаётся
  // прежнее значение со своей датой (keptDates), а не пустое.
  if (unread.has('enforcement.count')) delete details.data.enforcement
  if (unread.has('company.otherInfo')) delete details.data.otherInfo
  details.data.warnings = text.warnings()
  details.data.truncated = text.truncated
  fitRegistry(details.data, text, ctx.detailsLimits.registryBytes)
  out.details = details.data
  return out
}

export async function parseFocusWorkbook(buffer, options = {}) {
  const limits = resolveLimits(options.limits)
  const detailsLimits = resolveDetailsLimits(options.detailsLimits)
  try {
    const zip = openZip(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength), limits)
    const workbook = await openWorkbookSheets(zip, limits)
    const registry = workbook.find(FOCUS_SHEET_NAME)
    if (!registry) {
      const summary = workbook.find(COMPANY_SUMMARY_SHEET)
      if (!summary) {
        throw new FocusParseError('sheet_missing', `в книге нет ни листа «${FOCUS_SHEET_NAME}» (выгрузка «Мои контрагенты»), ни листа «${COMPANY_SUMMARY_SHEET}» (карточка компании)`)
      }
      return await readCompanyBook(zip, workbook, summary, { limits, detailsLimits: options.detailsLimits, reportDate: options.reportDate })
    }
    const book = { date1904: workbook.date1904, sheetName: registry.name, sheetPart: registry.part, sharedStringsPart: workbook.sharedStringsPart, stylesPart: workbook.stylesPart }
    const sst = await readSharedStrings(zip, book.sharedStringsPart, limits)
    const zeroWidth = await readZeroFormats(zip, book.stylesPart, limits)
    const ctx = { date1904: book.date1904, zeroWidth, detailsLimits }

    const rows = []
    let blankRows = 0
    let plan = null
    let present = null // поля стандартного блока, столбцы которых есть в файле
    let columns = null
    let warnings = null
    let missingOptional = null
    let unknownColumns = null
    const scanned = await scanSheet(zip, book.sheetPart, {
      limits,
      sst,
      onHeader(headerCells) {
        const { found, unknown } = mapHeaders(headerCells)
        unknownColumns = unknown
        plan = [...found.values()].sort((a, b) => a.col - b.col)
        present = plan.filter((p) => p.field.path).map((p) => p.field.path.join('.'))
        columns = {}
        warnings = []
        for (const { field, col } of plan) {
          const letter = columnLetters(col)
          columns[field.id] = letter
          if (letter !== field.letter) warnings.push({ code: 'column_letter_mismatch', field: field.id, expected: field.letter, actual: letter })
        }
        missingOptional = FOCUS_FIELDS.filter((f) => !f.required && !found.has(f.id)).map((f) => f.id)
        return { wanted: new Set(plan.map((p) => p.col)) }
      },
      onRow(rowNumber, cells) {
        const row = buildRow(rowNumber, cells, plan, present, ctx)
        if (row) rows.push(row)
        else blankRows++
      },
    })
    return { ok: true, kind: 'registry', sheet: book.sheetName, columns, warnings, missingOptional, unknownColumns, stats: { sheetRows: scanned.rows, cells: scanned.cells, blankRows }, rows }
  } catch (err) {
    if (err instanceof FocusParseError) return fileError(err.code, err.detail, err.extra)
    throw err
  }
}
