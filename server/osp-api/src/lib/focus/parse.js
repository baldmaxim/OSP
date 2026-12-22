// Разбор выгрузки «Мои контрагенты» (Контур.Фокус) в строки с нормализованными значениями. Без БД и сети.
//
// parseFocusWorkbook(buffer, options) → { ok: true, kind, sheet, columns, warnings, missingOptional, stats, rows } или
// { ok: false, code, detail } (ошибка файла — код из FOCUS_FILE_ERRORS). Исключение — только при ошибке программы.
// Вид выгрузки определяется по листам: есть «Список организаций» — реестр «Мои контрагенты» (kind: 'registry', строка = компания);
// нет его, есть «Сводка и история» — детальная выгрузка одной компании (kind: 'company', одна строка, company.js); иначе sheet_missing.
// options: limits, detailsLimits и reportDate (дата отчёта «ГГГГ-ММ-ДД»; нужна детальной выгрузке для окна арбитража).
import { FocusParseError, fileError } from './errors.js'
import { resolveLimits } from './limits.js'
import { openZip } from './zip.js'
import { openWorkbookSheets, readSharedStrings, readZeroFormats, scanSheet } from './ooxml.js'
import { COMPANY_SUMMARY_SHEET, readCompanyBook } from './company.js'
import {
  FOCUS_FIELDS, FOCUS_FIELD_BY_ID, FOCUS_REQUIRED_FIELDS, FOCUS_SHEET_NAME, HEADER_TO_FIELD, checkTone, columnLetters,
} from './fields.js'
import {
  DIGITS_LOST, ID_SPECS, INVALID, checkLines, cleanText, dateValue, identifierValue, integerValue, moneyValue, normalizeLabel, textValue,
} from './values.js'

const YEAR_MIN = 1990
const YEAR_MAX = 2100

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

// Сопоставление столбцов по заголовкам строки 1.
function mapHeaders(headerCells) {
  const found = new Map() // id поля → { field, col }
  const duplicates = new Set()
  for (const [col, cell] of [...headerCells].sort((a, b) => a[0] - b[0])) {
    if (cell.kind !== 'text' && cell.kind !== 'number') continue
    const field = HEADER_TO_FIELD.get(normalizeLabel(cleanText(cell.text) ?? ''))
    if (!field) continue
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
  return found
}

// Значение ячейки поля → { value, raw?, error? }; error — суффикс кода («invalid» → `${field}_invalid`).
function convert(field, cell, ctx) {
  switch (field.kind) {
    case 'text':
      return { value: textValue(cell, { allowNumber: !field.textOnly }) }
    case 'multiline':
      return { value: textValue(cell) }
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

function buildRow(rowNumber, cells, plan, ctx) {
  const values = emptyValues()
  const errors = []
  const out = { row: rowNumber, inn: null, innRaw: null, kpp: null, ogrn: null, name: null, fullName: null, values, errors }
  let blank = true
  for (const { field, col } of plan) {
    const cell = cells.get(col) ?? { kind: 'empty', text: '', style: null }
    if (cell.kind !== 'empty') blank = false
    const errorsBefore = errors.length
    const error = (suffix) => errors.push({ code: `${field.id}_${suffix}`, field: field.id, column: columnLetters(col) })
    let result
    if (cell.kind === 'formula') {
      errors.push({ code: 'formula_cell', field: field.id, column: columnLetters(col) })
      result = { value: field.kind === 'checks' ? [] : null }
    } else if (cell.kind === 'error') {
      errors.push({ code: 'cell_error', field: field.id, column: columnLetters(col) })
      result = { value: field.kind === 'checks' ? [] : null }
    } else if (cell.kind === 'invalid' || cell.kind === 'bool') {
      error('invalid')
      result = { value: field.kind === 'checks' ? [] : null }
    } else {
      result = convert(field, cell, ctx)
      if (result.error === DIGITS_LOST) error('digits_lost')
      else if (result.error === INVALID || result.value === INVALID) {
        error('invalid')
        result = { ...result, value: field.kind === 'checks' ? [] : null }
      }
    }
    const { value } = result
    switch (field.id) {
      case 'inn':
        out.inn = value
        out.innRaw = result.raw ?? null
        // Нет значения и нет другой ошибки — значит, ИНН не указан (пустая ячейка или одни невидимые знаки).
        if (value === null && errors.length === errorsBefore) error('missing')
        break
      case 'kpp': out.kpp = value; break
      case 'ogrn': out.ogrn = value; break
      case 'name': out.name = value; break
      case 'fullName': out.fullName = value; break
      case 'checks':
        values.checks = value.map((text) => ({ text, tone: checkTone(text) }))
        break
      default:
        setPath(values, field.path, value)
    }
  }
  return blank ? null : out
}

export async function parseFocusWorkbook(buffer, options = {}) {
  const limits = resolveLimits(options.limits)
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
    const ctx = { date1904: book.date1904, zeroWidth }

    const rows = []
    let blankRows = 0
    let plan = null
    let columns = null
    let warnings = null
    let missingOptional = null
    const scanned = await scanSheet(zip, book.sheetPart, {
      limits,
      sst,
      onHeader(headerCells) {
        const found = mapHeaders(headerCells)
        plan = [...found.values()].sort((a, b) => a.col - b.col)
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
        const row = buildRow(rowNumber, cells, plan, ctx)
        if (row) rows.push(row)
        else blankRows++
      },
    })
    return { ok: true, kind: 'registry', sheet: book.sheetName, columns, warnings, missingOptional, stats: { sheetRows: scanned.rows, cells: scanned.cells, blankRows }, rows }
  } catch (err) {
    if (err instanceof FocusParseError) return fileError(err.code, err.detail, err.extra)
    throw err
  }
}
