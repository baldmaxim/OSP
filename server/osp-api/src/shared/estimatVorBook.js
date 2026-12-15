// КОПИЯ src/utils/estimatVorBook.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Живые ВОР EstiMat: неизменяемый снимок выпуска и книга для тендера.
// Единственный источник количества — принятый content. Сметные цены не
// участвуют в снимке/книге; пустые колонки цен нужны лишь расценке подрядчика.
import * as XLSX from 'xlsx'
import { projectEstimatBasis, projectEstimatContent } from './estimatLiveDiff.js'
import { buildBidPositions, detectKpColumns, readBidWorkbook } from './bidVor.js'
import { detectMaterialsColumns, parseMaterialsSheet, readMaterialsFromWorkbook } from './vorMaterialsSheet.js'
import { buildSupplyPositions } from './vorMaterials.js'
import { normNameUncached } from './supplyRateHelpers.js'

export const ESTIMAT_VOR_GENERATOR_VERSION = 'estimat-vor-1'
// Действующий предел fillBidVorBytes. Не выдаём книгу, которую кабинет
// подрядчика не сможет заполнить. Дополнительно ограничиваем распакованный
// объём до создания объектов ячеек (Excel допускает очень большие листы).
export const ESTIMAT_VOR_MAX_BOOK_BYTES = 30 * 1024 * 1024
const MiB = 1024 * 1024
const MAX_SHEET_ROWS = 1_048_576
// Консервативный штатный бюджет для службы с mem_limit 384m. Больший
// бюджет допустим только явным выбором вызывающего внутреннего сервиса
// после оценки свободной памяти, не из тела HTTP-запроса.
export const ESTIMAT_VOR_DEFAULT_LIMITS = Object.freeze({ maxCells: 80_000, maxTextBytes: 2 * MiB, maxRows: 12_500 })
export const ESTIMAT_VOR_HARD_LIMITS = Object.freeze({ maxCells: 1_500_000, maxTextBytes: 64 * MiB, maxRows: 3 * MAX_SHEET_ROWS })
const MAX_CELL_TEXT = 32_767
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHEETS = ['ВОР', 'Работы', 'Материалы']
const canonicalSnapshots = new WeakSet()
const WORK_HEADER = ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за единицу', 'Примечание подрядчика', 'ID позиции EstiMat']
const MATERIAL_HEADER = ['№ п/п', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена за единицу', 'Примечание подрядчика',
  'ID позиции EstiMat', 'ID экземпляра материала', 'ID материала справочника']
const VOR_HEADER = ['№ п/п', 'КОД', 'Наименование', 'Ед. изм.', 'Объём', 'Место', 'Категория', 'Вид работ', 'Тип',
  'Шифры и даты РД', 'Примечание EstiMat', 'Файлы', 'Состав', 'ID позиции EstiMat', 'ID экземпляра материала',
  'ID материала справочника', 'Тип места', 'Метка места', 'Признак состава']

const ERROR_TEXT = {
  invalid_snapshot: 'Некорректный снимок выпуска ВОР EstiMat',
  unsupported_content: 'Состав ВОР нельзя без потерь представить в книге для тендера',
  too_large: 'Выпуск ВОР превышает допустимый размер книги',
  verification_failed: 'Не удалось подтвердить соответствие книги снимку ВОР',
}
export class EstimatVorBookError extends Error {
  constructor(code) {
    super(ERROR_TEXT[code])
    this.name = 'EstimatVorBookError'
    this.code = code
  }
}
const fault = code => { throw new EstimatVorBookError(code) }
const clean = text => text.replace(/\s+/g, ' ').trim()
const uuid = value => typeof value === 'string' && value.length === 36 && UUID.test(value)
  ? value.toLowerCase() : fault('invalid_snapshot')
const no = value => Number.isSafeInteger(value) ? value : fault('invalid_snapshot')

// Порядок ключей — часть контракта сериализации снимка (JSON.stringify).
// UUID шапки хранятся в БД типом uuid: приводим регистр здесь и при восстановлении.
// Порядок строк/полей содержимого задаёт исключительно общая safe projection Э5а.
function freezeSnapshot(value) {
  // JSON.stringify сам по себе допускает экранирование NUL/одиночного
  // суррогата, но PostgreSQL jsonb его отклонит. Проверяем всю безопасную
  // проекцию, включая поля отбора, не только будущие ячейки Excel.
  if (typeof value === 'string') {
    for (const ch of value) {
      const cp = ch.codePointAt(0)
      if (cp === 0 || (cp >= 0xd800 && cp <= 0xdfff)) fault('invalid_snapshot')
    }
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }
  return value
}
function makeSnapshot(basis, source) {
  const snapshot = {
    source: {
      projectId: uuid(source.projectId), estimateId: uuid(source.estimateId),
      vorId: uuid(source.vorId), vorNo: no(source.vorNo), name: basis.sourceName,
      archived: basis.sourceArchived, deletionMarked: basis.sourceDeletionMarked,
    },
    contentToken: basis.contentToken, hashSchemaVersion: basis.hashSchemaVersion,
    filters: basis.filters, rows: basis.rows,
  }
  freezeSnapshot(snapshot)
  canonicalSnapshots.add(snapshot)
  return snapshot
}
function projectSafely(fn) {
  try { return fn() } catch (err) {
    if (err instanceof EstimatVorBookError) throw err
    return fault('invalid_snapshot')
  }
}

export function createEstimatReleaseSnapshot(data) {
  return projectSafely(() => {
    const p = projectEstimatContent(data)
    return makeSnapshot({
      sourceName: p.name, sourceArchived: p.archived, sourceDeletionMarked: p.deletionMarked,
      contentToken: p.contentToken, hashSchemaVersion: p.hashSchemaVersion, filters: p.filters, rows: p.rows,
    }, p)
  })
}

// Текущее имя в link могло измениться после выпуска. Имя/флаги берём только
// из неизменяемого базиса выпуска; идентичность и номер ВОР — из самой связи.
export function releaseSnapshotFromBasis(basis, link) {
  return projectSafely(() => makeSnapshot(projectEstimatBasis(basis), {
    projectId: link.projectId, estimateId: link.estimateId, vorId: link.sourceVorId, vorNo: link.sourceVorNo,
  }))
}

// На границе генератора также перепроецируем снимок: не переносим лишние поля
// исторического JSON, даже если вызывающий случайно добавил туда данные цен.
function normalizeSnapshot(value) {
  if (canonicalSnapshots.has(value)) return value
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
  const sheetCounts = []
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
    sheetCounts.push(sheetCount)
  }
  // Это запас для дополнительных аллокаций writer/read, а НЕ обещание
  // RSS. Внутренний сервер сопоставляет его с текущей RSS и своим лимитом,
  // учитывая raw DTO, кэш, параллельную работу и отдельно оставляя резерв.
  return {
    cells, textBytes, rows, workRows: sheetCounts[1] - 1, materialRows: sheetCounts[2] - 1,
    estimatedExtraBytes: 96 * MiB + cells * 1200 + textBytes * 10 + rows * 256,
  }
}

// Только потоковый подсчёт, до выделения объектов Excel; позволяет службе
// выбрать бюджет для реальной ёмкости контейнера. Сам генератор без явных
// limits остаётся на консервативном штатном бюджете.
export function estimateEstimatVorBookLoad(snapshot) {
  try {
    return preflight(normalizeSnapshot(snapshot), ESTIMAT_VOR_HARD_LIMITS)
  } catch (err) {
    if (err instanceof EstimatVorBookError) throw err
    return fault('unsupported_content')
  }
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
// Технические пределы действующих обработчиков: bidPositions.js,
// supplyImport.js, tender_bid_rates (20261102). Архив книги не зависит от
// пригодности для публикации. Считаем кодовые точки, как char_length в PG.
export const ESTIMAT_VOR_PUBLICATION_LIMITS = Object.freeze({
  maxBytes: 25 * MiB, maxBidPositions: 20_000, maxStructureRows: 60_000, maxSupplyPositions: 20_000,
})
function textFits(value, min, max) {
  if (typeof value !== 'string') return false
  let n = 0
  for (let i = 0; i < value.length; i++) {
    if (value.codePointAt(i) > 0xffff) i++
    if (++n > max) return false
  }
  return n >= min
}
export function estimatBidPositionFits(p) {
  return textFits(p.name, 1, 1000) && textFits(p.itemKey, 1, 1000)
    && textFits(p.unitKey, 0, 100) && (p.unit === null || textFits(p.unit, 0, 100))
    && (p.volume === null || (Number.isFinite(p.volume) && p.volume >= 0
      && p.volume < 1e13 && Number(p.volume.toFixed(4)) < 1e13))
}
export function estimatVorPublicationError({ empty, byteLength, workPositions, materialPositions,
  structureRows, supplyPositions, invalidBidPositions }) {
  const limits = ESTIMAT_VOR_PUBLICATION_LIMITS
  if (empty) return 'empty'
  if (byteLength > limits.maxBytes) return 'too_large'
  if (workPositions + materialPositions > limits.maxBidPositions
      || structureRows > limits.maxStructureRows || supplyPositions > limits.maxSupplyPositions) return 'too_many'
  if (invalidBidPositions) return 'bid_position_limits'
  return null
}

function verifyReaders(ws, snapshot, sheetIndex, code) {
  const name = SHEETS[sheetIndex], sheet = readerSheet(ws)
  const wb = { SheetNames: [name], Sheets: { [name]: sheet } }
  if (sheetIndex === 0) {
    if (!detectKpColumns(sheet)) fault(code)
    const parsed = readBidWorkbook(wb)
    if (snapshot.rows.length === 0) {
      if (parsed.error !== 'no_positions') fault(code)
      return { structureRows: 0 }
    }
    if (parsed.error) fault(code)
    verifyExpectedRows(parsed.structure, snapshot, sheetIndex, STRUCTURE_FIELDS, code)
    return { structureRows: parsed.structure.length }
  }
  const kind = sheetIndex === 1 ? 'work' : 'material'
  const det = detectMaterialsColumns(sheet)
  if (!det) fault(code)
  const result = sheetIndex === 1 ? parseMaterialsSheet(sheet, det) : readMaterialsFromWorkbook(wb)
  if (result.error) fault(code)
  verifyExpectedRows(result.rows, snapshot, sheetIndex, LIST_FIELDS, code)
  const expected = buildBidPositions(kind, result.rows)
  const supply = sheetIndex === 2 ? buildSupplyPositions(result.rows) : []
  const invalidSupplyVolume = supply.some(p => p.units
    ? p.units.some(u => !Number.isFinite(u.volume)) : !Number.isFinite(p.volume))
  const parsed = readBidWorkbook(wb)
  if (result.rows.length === 0) {
    if (parsed.error !== 'no_positions') fault(code)
    return { rows: 0, positions: 0, supplyPositions: 0, invalidBidPositions: false }
  }
  const actual = sheetIndex === 1 ? parsed.works : parsed.materials
  if (parsed.error || parsed.sources[kind] !== 'sheet' || !sameRows(actual, expected, POSITION_FIELDS)) fault(code)
  // Даже переполнение агрегата разборщика не изменяет точную исходную
  // ячейку книги. Архив разрешён; публикация в текущие ограничения — нет.
  return { rows: result.rows.length, positions: actual.length, supplyPositions: supply.length,
    invalidBidPositions: invalidSupplyVolume || actual.some(p => !estimatBidPositionFits(p)) }
}

// Опознаём только фиксированную форму с собственным заголовком EstiMat и
// всеми тремя точными шапками. Заполненные цены/примечания в списках не
// влияют на опознание; произвольное содержание ВОР не является анкетой.
export function isGeneratedEstimatVorBook(wb) {
  if (wb?.SheetNames?.length !== SHEETS.length || !SHEETS.every((n, i) => wb.SheetNames[i] === n)) return false
  const cell = (ws, r, c) => ws?.['!data']?.[r]?.[c] ?? ws?.[XLSX.utils.encode_cell({ r, c })]
  const literal = (ws, r, c, expected) => {
    const v = cell(ws, r, c)
    return v?.f == null && v?.F == null && v?.t === 's' && v?.v === expected
  }
  const vor = wb.Sheets?.['ВОР']
  const title = cell(vor, 0, 0)
  if (title?.f != null || title?.F != null || title?.t !== 's' || typeof title?.v !== 'string' || !/^ВОР EstiMat № -?[0-9]+$/.test(title.v)
      || !literal(vor, 1, 0, 'Состояние источника')
      || !['В архиве', 'Действует'].some(v => literal(vor, 1, 1, v))) return false
  try {
    if (![VOR_HEADER, WORK_HEADER, MATERIAL_HEADER].every((header, i) => {
      const ws = wb.Sheets?.[SHEETS[i]]
      if (!ws?.['!ref']) return false
      const range = XLSX.utils.decode_range(ws['!ref'])
      return range.s.r === 0 && range.s.c === 0 && range.e.c === header.length - 1
        && header.every((value, c) => literal(ws, i === 0 ? 2 : 0, c, value))
    })) return false

    // Шапки не делают книгу неизменённым выпуском: сотрудник мог добавить
    // настоящую анкету после исходных строк. Только тело формы генератора
    // (разделы, нумерованные работы и материалы с ID исходной позиции)
    // не подлежит поиску полей анкеты. Лишняя строка возвращает штатный
    // сценарий ручной ВОР.
    const read = (r, c) => cell(vor, r, c)?.v
    const blank = v => v == null || v === ''
    const isUuid = v => typeof v === 'string' && v.length === 36 && UUID.test(v)
    const range = XLSX.utils.decode_range(vor['!ref'])
    let category = 0, type = 0, work = 0, parent = null, pending = null
    const items = new Set(), materials = new Set()
    for (let r = 3; r <= range.e.r; r++) {
      const num = read(r, 0), code = read(r, 1), name = read(r, 2)
      if (typeof name !== 'string' || !name.trim()) return false
      if (blank(code)) {
        if (Array.from({ length: VOR_HEADER.length - 3 }, (_, i) => read(r, i + 3)).some(v => !blank(v))) return false
        if (name.startsWith('Категория: ') && !pending && num === String(category + 1)) {
          category += 1
          type = 0
          pending = 'type'
        } else if (name.startsWith('Вид: ') && category && pending !== 'work' && num === `${category}.${type + 1}`) {
          type += 1
          pending = 'work'
        } else return false
        parent = null
      } else if (code === 'Р') {
        const item = read(r, 13)
        if (!category || !type || pending === 'type' || num !== work + 1 || !isUuid(item)
            || items.has(item.toLowerCase()) || !blank(read(r, 14)) || !blank(read(r, 15))) return false
        work += 1
        parent = item.toLowerCase()
        items.add(parent)
        pending = null
      } else if (code === 'мат.') {
        const item = read(r, 13), material = read(r, 14), catalog = read(r, 15)
        if (!parent || pending || !blank(num) || !isUuid(item) || item.toLowerCase() !== parent
            || !isUuid(material) || materials.has(material.toLowerCase()) || (!blank(catalog) && !isUuid(catalog))) return false
        materials.add(material.toLowerCase())
      } else return false
    }
    return !pending
  } catch {
    return false
  }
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

function assertCell(cell, expected) {
  if (cell?.f != null || cell?.F != null || cell?.l != null || cell?.c != null) fault('verification_failed')
  if (expected == null || expected === '') {
    if (cell && cell.t !== 'z' && cell.v !== '' && cell.v != null) fault('verification_failed')
  } else {
    const type = typeof expected === 'number' ? 'n' : 's'
    if (!cell || cell.t !== type || cell.v !== expected) fault('verification_failed')
  }
}

// По результату сериализации проверяем каждый исходный литерал, а также
// независимые потребители (расценка подрядчика и материалы снабжения).
// Одних агрегатов недостаточно: потери дубликата или подмена ID не видны по сумме.
function verifyCells(ws, snapshot, i) {
  const width = sheetWidth(i)
  const range = XLSX.utils.decode_range(ws['!ref'])
  if (range.s.r !== 0 || range.s.c !== 0 || range.e.c !== width - 1) fault('verification_failed')
  const dense = ws['!data']
  if (!Array.isArray(dense)) fault('verification_failed')
  let r = 0
  for (const { cells } of sheetRows(snapshot, i)) {
    const actual = dense[r++] || []
    if (actual.length > width) fault('verification_failed')
    for (let c = 0; c < width; c++) assertCell(actual[c], cells[c])
  }
  if (range.e.r !== r - 1 || dense.length > r) fault('verification_failed')
}

const READ_OPTIONS = { type: 'array', dense: true, cellFormula: true, cellStyles: false,
  sheetStubs: true, cellHTML: false, bookVBA: false }
function verifyOneSheet(bytes, snapshot, i) {
  const name = SHEETS[i]
  const wb = XLSX.read(bytes, { ...READ_OPTIONS, sheets: [name] })
  const ws = wb.Sheets[name]
  // bookSheets:true возвращает только имена, не флаг Hidden. Проверяем
  // метаданные полного описания при выборочном чтении листа.
  if (!ws || wb.Workbook?.Sheets?.some(s => s.Hidden) || wb.Workbook?.Names?.length) fault('verification_failed')
  verifyCells(ws, snapshot, i)
  return verifyReaders(ws, snapshot, i, 'verification_failed')
}

export function verifyEstimatVorBook(input, snapshot, options) {
  const bytes = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : null
  if (!bytes || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) fault('verification_failed')
  if (bytes.byteLength > ESTIMAT_VOR_MAX_BOOK_BYTES) fault('too_large')
  try {
    const safe = normalizeSnapshot(snapshot)
    preflight(safe, limitsOf(options))
    const book = XLSX.read(bytes, { type: 'array', bookSheets: true })
    if (book.SheetNames.length !== SHEETS.length || !SHEETS.every((n, i) => book.SheetNames[i] === n)
        || book.Workbook?.Sheets?.some(s => s.Hidden)) fault('verification_failed')
    const structure = verifyOneSheet(bytes, safe, 0)
    const works = verifyOneSheet(bytes, safe, 1)
    const materials = verifyOneSheet(bytes, safe, 2)
    const result = { empty: works.rows === 0 && materials.rows === 0, workRows: works.rows, materialRows: materials.rows,
      workPositions: works.positions, materialPositions: materials.positions }
    return { ...result, publicationError: estimatVorPublicationError({
      ...result, byteLength: bytes.byteLength, structureRows: structure.structureRows,
      supplyPositions: materials.supplyPositions, invalidBidPositions: works.invalidBidPositions || materials.invalidBidPositions,
    }) }
  } catch (err) {
    if (err instanceof EstimatVorBookError) throw err
    return fault('verification_failed')
  }
}
