// КОПИЯ src/utils/estimatVorBook.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Живые ВОР EstiMat: неизменяемый снимок выпуска, пределы публикации и опознание
// книги прежнего образца (листы «ВОР», «Работы», «Материалы»).
// Единственный источник количества — принятый content. Сметные цены не
// участвуют в снимке/книге; пустые колонки цен нужны лишь расценке подрядчика.
// Книгу прежнего образца приложение не строит и со снимком не сверяет: генератор —
// помощник тестов tests/tender/lib/estimat-vor-machine-book.mjs.
import * as XLSX from 'xlsx'
import { projectEstimatContent } from './estimatLiveDiff.js'

export const ESTIMAT_VOR_GENERATOR_VERSION = 'estimat-vor-1'
const MiB = 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHEETS = ['ВОР', 'Работы', 'Материалы']
const WORK_HEADER = ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за единицу', 'Примечание подрядчика', 'ID позиции EstiMat']
const MATERIAL_HEADER = ['№ п/п', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена за единицу', 'Примечание подрядчика',
  'ID позиции EstiMat', 'ID экземпляра материала', 'ID материала справочника']
const VOR_HEADER = ['№ п/п', 'КОД', 'Наименование', 'Ед. изм.', 'Объём', 'Место', 'Категория', 'Вид работ', 'Тип',
  'Шифры и даты РД', 'Примечание EstiMat', 'Файлы', 'Состав', 'ID позиции EstiMat', 'ID экземпляра материала',
  'ID материала справочника', 'Тип места', 'Метка места', 'Признак состава']

const ERROR_TEXT = {
  invalid_snapshot: 'Некорректный снимок выпуска ВОР EstiMat',
}
export class EstimatVorBookError extends Error {
  constructor(code) {
    super(ERROR_TEXT[code])
    this.name = 'EstimatVorBookError'
    this.code = code
  }
}
const fault = code => { throw new EstimatVorBookError(code) }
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

// Только для генератора в тестах: те же листы, шапки и сборка снимка — без копий.
export { SHEETS, VOR_HEADER, WORK_HEADER, MATERIAL_HEADER, makeSnapshot, projectSafely }
