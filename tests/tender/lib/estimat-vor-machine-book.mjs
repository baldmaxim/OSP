// Генератор машинной книги ОСП прежнего образца (листы «ВОР», «Работы»,
// «Материалы»). Приложение такие книги не строит и со снимком не сверяет —
// тестам действующих читателей нужен их источник. Листы, шапки и сборка снимка
// берутся из src/utils/estimatVorBook.js; строки, бюджет и самопроверка
// действующими читателями — здесь.
import * as XLSX from 'xlsx'
import {
  EstimatVorBookError, SHEETS, VOR_HEADER, WORK_HEADER, MATERIAL_HEADER, makeSnapshot, projectSafely,
} from '../../../src/utils/estimatVorBook.js'
import { projectEstimatBasis } from '../../../src/utils/estimatLiveDiff.js'
import { buildBidPositions, detectKpColumns, readBidWorkbook } from '../../../src/utils/bidVor.js'
import { detectMaterialsColumns, parseMaterialsSheet, readMaterialsFromWorkbook } from '../../../src/utils/vorMaterialsSheet.js'
import { normNameUncached } from '../../../src/utils/supplyRateHelpers.js'

// Действующий предел fillBidVorBytes. Не выдаём книгу, которую кабинет
// подрядчика не сможет заполнить. Дополнительно ограничиваем распакованный
// объём до создания объектов ячеек (Excel допускает очень большие листы).
export const ESTIMAT_VOR_MAX_BOOK_BYTES = 30 * 1024 * 1024
const MiB = 1024 * 1024
const MAX_SHEET_ROWS = 1_048_576
// Штатный бюджет генератора; больший — только явным выбором вызывающего, не выше жёсткого потолка.
export const ESTIMAT_VOR_DEFAULT_LIMITS = Object.freeze({ maxCells: 80_000, maxTextBytes: 2 * MiB, maxRows: 12_500 })
export const ESTIMAT_VOR_HARD_LIMITS = Object.freeze({ maxCells: 1_500_000, maxTextBytes: 64 * MiB, maxRows: 3 * MAX_SHEET_ROWS })
const MAX_CELL_TEXT = 32_767
// Отказы генератора — тот же класс ошибки, что у снимка: тесты различают их по code.
const FAULT_TEXT = {
  unsupported_content: 'Состав ВОР нельзя без потерь представить в книге для тендера',
  too_large: 'Выпуск ВОР превышает допустимый размер книги',
}
const fault = code => {
  const err = new EstimatVorBookError(code)
  if (FAULT_TEXT[code]) err.message = FAULT_TEXT[code]
  throw err
}
const clean = text => text.replace(/\s+/g, ' ').trim()

// Снимок по неизменяемому базису выпуска: имя и флаги — из базиса, идентичность и номер ВОР — из связи.
export function snapshotFromBasis(basis, link) {
  return projectSafely(() => makeSnapshot(projectEstimatBasis(basis), {
    projectId: link.projectId, estimateId: link.estimateId, vorId: link.sourceVorId, vorNo: link.sourceVorNo,
  }))
}

// На границе генератора перепроецируем снимок: лишние поля готового JSON
// (например, цены) в книгу не переносятся.
function normalizeSnapshot(value) {
  return projectSafely(() => makeSnapshot(projectEstimatBasis({
    sourceName: value.source.name, sourceArchived: value.source.archived, sourceDeletionMarked: value.source.deletionMarked,
    contentToken: value.contentToken, hashSchemaVersion: value.hashSchemaVersion, filters: value.filters, rows: value.rows,
  }), value.source))
}

// Запрещаем недопустимые для XML/Excel управляющие знаки и одиночные суррогаты;
// табуляция и LF допустимы. CR/CRLF и escape-последовательность Excel
// _xHHHH_ библиотека при записи/чтении может переосмыслить. Вместо незаметной
// подмены отказываем с понятной ошибкой. Никакого усечения.
function validText(value) {
  if (value.length > MAX_CELL_TEXT || /_x[0-9a-f]{4}_/i.test(value)) fault('unsupported_content')
  let size = 0
  for (const ch of value) {
    const cp = ch.codePointAt(0)
    if ((cp < 0x20 && cp !== 9 && cp !== 10) || (cp >= 0x7f && cp <= 0x9f)
        || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xfffe || cp === 0xffff) fault('unsupported_content')
    size += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return size
}
function exactNumber(value) {
  // Excel хранит 15 значащих цифр, числа меньше его положительного минимума
  // округляет до нуля. Не выдаём книгу с незаметно искажённым объёмом.
  if (!Number.isFinite(value) || Number(value.toPrecision(15)) !== value
      || (value !== 0 && Math.abs(value) < 2.2250738585072014e-308)
      || Math.abs(value) > 9.99999999999999e307) fault('unsupported_content')
}
function joinCell(values, render = value => value) {
  let result = ''
  for (let i = 0; i < values.length; i++) {
    const part = render(values[i])
    if (part.length + result.length + (i ? 1 : 0) > MAX_CELL_TEXT) fault('unsupported_content')
    result += (i ? '\n' : '') + part
  }
  return result
}
function position(row) {
  validText(row.description)
  validText(row.unit)
  exactNumber(row.quantity)
  const name = clean(row.description)
  if (!name || !normNameUncached(name)) fault('unsupported_content')
  // Пустая единица допустима во всех действующих читателях, в том числе
  // как NULL unit / пустой unit_key ставки. Не подставляем выдуманную.
  return { name, unit: clean(row.unit), volume: row.quantity }
}

// Каждая строка порождается по требованию: не держим рядом с XLSX вторую
// книгу (AoA и полный список разобранных строк). parsed — ожидание именно
// действующего читателя (он нормализует пробелы, исходная ячейка — нет).
function* sheetRows(snapshot, sheetIndex) {
  let rowNo = 0
  const record = (cells, parsed = null) => {
    rowNo += 1
    return { cells, parsed: parsed ? { ...parsed, row: rowNo } : null }
  }
  if (sheetIndex === 1) {
    yield record(WORK_HEADER)
    let n = 0
    for (const r of snapshot.rows) {
      yield record([++n, r.description, r.unit, r.quantity, null, null, r.itemId], position(r))
    }
    return
  }
  if (sheetIndex === 2) {
    yield record(MATERIAL_HEADER)
    let n = 0
    for (const r of snapshot.rows) {
      for (const m of r.materials) {
        yield record([++n, m.description, m.unit, m.quantity, null, null, r.itemId, m.id, m.materialId], position(m))
      }
    }
    return
  }
  if (!clean(snapshot.source.name)) fault('unsupported_content')
  yield record([`ВОР EstiMat № ${snapshot.source.vorNo}`, snapshot.source.name])
  yield record(['Состояние источника', snapshot.source.archived ? 'В архиве' : 'Действует',
    snapshot.source.deletionMarked ? 'Помечен к удалению' : ''])
  yield record(VOR_HEADER)
  let category = null, type = null, categoryNo = 0, typeNo = 0, workNo = 0
  const section = (num, name) => record([num, null, name],
    { type: 'section', num, code: '', name: clean(name), unit: '', volume: null })
  for (const row of snapshot.rows) {
    const p = row.printed
    // Разделы — последовательные блоки исходного порядка. Если категория
    // повторилась позже, новый блок не переставляет работы и не меняет объём.
    const categoryId = row.costCategoryId?.toLowerCase() ?? null
    const typeId = row.costTypeId?.toLowerCase() ?? null
    if (!category || category.id !== categoryId || category.name !== p.costCategoryName) {
      if (!clean(p.costCategoryName)) fault('unsupported_content')
      category = { id: categoryId, name: p.costCategoryName }
      categoryNo += 1
      type = null
      typeNo = 0
      yield section(String(categoryNo), 'Категория: ' + p.costCategoryName)
    }
    if (!type || type.id !== typeId || type.name !== p.costTypeName) {
      if (!clean(p.costTypeName)) fault('unsupported_content')
      type = { id: typeId, name: p.costTypeName }
      typeNo += 1
      yield section(`${categoryNo}.${typeNo}`, 'Вид: ' + p.costTypeName)
    }
    workNo += 1
    yield record([workNo, 'Р', row.description, row.unit, row.quantity, p.locationLabel, p.costCategoryName,
      p.costTypeName, p.typeName, joinCell(row.rdCiphers, c => c.latestDate == null ? c.code : `${c.code} — ${c.latestDate}`),
      p.notes, joinCell(p.files), p.composition, row.itemId, null, null, row.locationTypeName, row.locationTagName, row.volumeType],
    { type: 'work', num: String(workNo), code: 'Р', ...position(row) })
    for (const m of row.materials) {
      // Материал уже содержит общий расход, а не расход на единицу.
      yield record([null, 'мат.', m.description, m.unit, m.quantity, null, null, null, null, null,
        null, null, null, row.itemId, m.id, m.materialId],
      { type: 'material', num: '', code: 'мат.', ...position(m) })
    }
  }
}

function limitsOf(options) {
  const over = options?.limits ?? {}
  const result = { ...ESTIMAT_VOR_DEFAULT_LIMITS }
  for (const key of Object.keys(over)) {
    const value = over[key]
    if (!Object.hasOwn(ESTIMAT_VOR_HARD_LIMITS, key) || !Number.isSafeInteger(value) || value <= 0) fault('invalid_snapshot')
    if (value > ESTIMAT_VOR_HARD_LIMITS[key]) fault('too_large')
    result[key] = value
  }
  return result
}

function preflight(snapshot, limits) {
  let cells = 0, textBytes = 0, rows = 0
  for (let i = 0; i < SHEETS.length; i++) {
    let sheetCount = 0
    for (const entry of sheetRows(snapshot, i)) {
      if (++sheetCount > MAX_SHEET_ROWS || ++rows > limits.maxRows) fault('too_large')
      for (const value of entry.cells) {
        if (value == null || value === '') continue
        cells += 1
        if (typeof value === 'string') textBytes += validText(value)
        else if (typeof value === 'number') exactNumber(value)
        else fault('unsupported_content')
        if (cells > limits.maxCells || textBytes > limits.maxTextBytes) fault('too_large')
      }
    }
  }
  return { cells, textBytes, rows }
}

// Размер книги (ячейки, байты текста, строки) до создания объектов Excel — под жёстким потолком.
export function machineBookLoad(snapshot) {
  return preflight(normalizeSnapshot(snapshot), ESTIMAT_VOR_HARD_LIMITS)
}

const sameRows = (actual, expected, fields) => actual.length === expected.length &&
  actual.every((row, i) => fields.every(key => row[key] === expected[i][key] || Object.is(row[key], expected[i][key])))
const LIST_FIELDS = ['name', 'unit', 'volume', 'row']
const STRUCTURE_FIELDS = ['type', 'num', 'code', ...LIST_FIELDS]
const POSITION_FIELDS = ['kind', 'key', 'itemKey', 'unitKey', 'name', 'unit', 'volume', 'rows']

// SheetJS dense хранит ячейки в !data (меньше накладных расходов на ключи
// A1...). Действующие разборщики читают ячейки по A1; адаптер не копирует.
function readerSheet(ws) {
  return new Proxy(ws, {
    get(target, key) {
      if (typeof key === 'string' && /^[A-Z]+[1-9][0-9]*$/.test(key)) {
        const { r, c } = XLSX.utils.decode_cell(key)
        return target['!data']?.[r]?.[c]
      }
      return Reflect.get(target, key)
    },
  })
}
function verifyExpectedRows(actual, snapshot, sheetIndex, fields, code) {
  let index = 0
  for (const { parsed } of sheetRows(snapshot, sheetIndex)) {
    if (!parsed) continue
    const row = actual[index++]
    if (!row || fields.some(key => row[key] !== parsed[key])) fault(code)
  }
  if (index !== actual.length) fault(code)
}

// Проверяем каждый настоящий лист отдельно, чтобы распаковка и разбор
// книги не удерживали одновременно большие объекты всех листов. В «ВОР»
// reader использует путь kp, в списках — sheet; оба должны понять состав.
function verifyReaders(ws, snapshot, sheetIndex, code) {
  const name = SHEETS[sheetIndex], sheet = readerSheet(ws)
  const wb = { SheetNames: [name], Sheets: { [name]: sheet } }
  if (sheetIndex === 0) {
    if (!detectKpColumns(sheet)) fault(code)
    const parsed = readBidWorkbook(wb)
    if (snapshot.rows.length === 0) {
      if (parsed.error !== 'no_positions') fault(code)
      return
    }
    if (parsed.error) fault(code)
    verifyExpectedRows(parsed.structure, snapshot, sheetIndex, STRUCTURE_FIELDS, code)
    return
  }
  const kind = sheetIndex === 1 ? 'work' : 'material'
  const det = detectMaterialsColumns(sheet)
  if (!det) fault(code)
  const result = sheetIndex === 1 ? parseMaterialsSheet(sheet, det) : readMaterialsFromWorkbook(wb)
  if (result.error) fault(code)
  verifyExpectedRows(result.rows, snapshot, sheetIndex, LIST_FIELDS, code)
  const expected = buildBidPositions(kind, result.rows)
  const parsed = readBidWorkbook(wb)
  if (result.rows.length === 0) {
    if (parsed.error !== 'no_positions') fault(code)
    return
  }
  const actual = sheetIndex === 1 ? parsed.works : parsed.materials
  if (parsed.error || parsed.sources[kind] !== 'sheet' || !sameRows(actual, expected, POSITION_FIELDS)) fault(code)
}

const widths = [
  [9, 9, 58, 12, 16, 32, 28, 28, 20, 28, 40, 40, 48, 38, 38, 38, 22, 22, 18],
  [9, 58, 12, 16, 18, 34, 38],
  [9, 58, 12, 16, 18, 34, 38, 38, 38],
]
const sheetWidth = i => widths[i].length

function makeSheet(snapshot, i) {
  const data = []
  for (const { cells } of sheetRows(snapshot, i)) {
    const row = []
    for (let c = 0; c < cells.length; c++) {
      const value = cells[c]
      if (value == null || value === '') continue
      // Только литералы, включая строки, начинающиеся с '='.
      row[c] = { t: typeof value === 'number' ? 'n' : 's', v: value }
    }
    data.push(row)
  }
  return { '!data': data, '!ref': XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: data.length - 1, c: sheetWidth(i) - 1 } }),
    '!cols': widths[i].map(wch => ({ wch })) }
}

export function buildEstimatVorBook(snapshot, options) {
  try {
    const safe = normalizeSnapshot(snapshot)
    preflight(safe, limitsOf(options))
    const wb = XLSX.utils.book_new()
    for (let i = 0; i < SHEETS.length; i++) {
      const ws = makeSheet(safe, i)
      // Отказ до выдачи книги, если существующий parser не сможет её понять.
      verifyReaders(ws, safe, i, 'unsupported_content')
      XLSX.utils.book_append_sheet(wb, ws, SHEETS[i])
    }
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true, bookSST: true }))
    if (bytes.byteLength > ESTIMAT_VOR_MAX_BOOK_BYTES) fault('too_large')
    return bytes
  } catch (err) {
    if (err instanceof EstimatVorBookError) throw err
    return fault('unsupported_content')
  }
}
