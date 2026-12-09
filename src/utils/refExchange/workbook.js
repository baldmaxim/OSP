// Обмен справочников: сборка книг — выгрузка (лист данных + лист «Правила»), пустой шаблон с вымышленными примерами и отчёт
// проверки (строки файла + статус + причина). Функции возвращают книгу или байты; скачивание в браузере — не здесь.
// Библиотеку xlsx передаёт вызывающий (как в utils/supplyRegistryImport): модуль не тянет её сам.
// Ссылки выгрузка пишет так, как их узнаёт plan.js: тендер — «№ <номер>» (нет номера — описание), подрядчик — название и
// отдельный столбец ИНН, цена КП с файлом — «(файл в портале)».
import { groupInt } from './normalize.js'
import { readCurrent } from './records.js'
import { buildRefIndex, cellValue } from './refs.js'
import { ROW_STATUS_LABEL } from './plan.js'
import {
  REPORT_HEADERS, RULES_SHEET, rulesLines, schemaOf,
} from './schemas.js'

export const REPORT_SHEET = 'Проверка'

const emptyToNull = (v) => (v === '' || v === undefined ? null : v)

// Ширина столбца листа данных.
function widthOf(col) {
  if (col.type === 'code') return 38
  if (col.type === 'date') return 14
  if (col.type === 'number' || col.type === 'vat' || col.type === 'enum') return 16
  if (col.type === 'inn' || col.type === 'innHelper' || col.type === 'kpp') return 16
  return Math.min(60, Math.max(18, Math.round((col.max || 40) / 4)))
}

function sheetOf(XLSX, headers, rows, widths) {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows])
  ws['!cols'] = widths.map((w) => ({ wch: w }))
  if (headers.length && rows.length) {
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) }
  }
  return ws
}

// Лист «Правила»: тот же текст, что в подсказке окна (schemas.rulesLines), по строке в ячейке столбца A.
export function rulesSheet(XLSX, kind) {
  const ws = XLSX.utils.aoa_to_sheet(rulesLines(kind).map((line) => [line]))
  ws['!cols'] = [{ wch: 140 }]
  return ws
}

// Строки листа данных выгрузки: [заголовки, строки]. current — строки справочника как прочитаны из базы; refs — справочники
// ссылок (подрядчики с ИНН, объекты, тендеры): по ним пишутся подписи. Удалённые контрагенты не выгружаются (их по коду
// обновить нельзя).
// tooLong — ячейки длиннее предела Excel (32 767 знаков): [{ code, header, length }]; buildExportBook с ними не собирается.
export function exportTable(kind, current, refs) {
  const schema = schemaOf(kind)
  const idx = buildRefIndex(refs)
  const rows = []
  const tooLong = []
  for (const raw of current || []) {
    const cur = readCurrent(kind, raw)
    if (!cur || !cur.code || cur.deleted) continue
    rows.push(schema.columns.map((col) => {
      const v = emptyToNull(col.key === 'code' ? cur.code : cellValue(kind, col, cur.db, idx, cur.hints))
      if (typeof v === 'string' && v.length > CELL_LIMIT) tooLong.push({ code: cur.code, header: col.header, length: v.length })
      return v
    }))
  }
  return { headers: schema.columns.map((c) => c.header), rows, tooLong }
}

// Предел знаков в ячейке Excel. Длиннее не обрезаем: выгрузка не собирается, а ошибка называет записи.
export const CELL_LIMIT = 32767
export class RefExportError extends Error {
  constructor(items) {
    const shown = items.slice(0, 10).map((i) => `${i.code} («${i.header}», ${groupInt(i.length)} знаков)`).join('; ')
    super(`Выгрузка невозможна: в ячейке Excel не больше ${groupInt(CELL_LIMIT)} знаков, а у записей длиннее — ${shown}${items.length > 10 ? ` и ещё ${items.length - 10}` : ''}. Сократите текст в портале и повторите.`)
    this.name = 'RefExportError'
    this.code = 'cell_too_long'
    this.items = items
  }
}

// Книга-выгрузка: лист данных и лист «Правила».
export function buildExportBook(XLSX, kind, current, refs) {
  const schema = schemaOf(kind)
  const { headers, rows, tooLong } = exportTable(kind, current, refs)
  if (tooLong.length) throw new RefExportError(tooLong)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, headers, rows, schema.columns.map(widthOf)), schema.sheetName)
  XLSX.utils.book_append_sheet(wb, rulesSheet(XLSX, kind), RULES_SHEET)
  return wb
}

// Пустой шаблон: заголовки и вымышленные примеры (загрузка их не примет — пример надо удалить), лист «Правила».
export function templateTable(kind) {
  const schema = schemaOf(kind)
  const rows = schema.examples.map((ex) => schema.columns.map((col) => emptyToNull(col.key === 'code' ? '' : ex[col.key] ?? '')))
  return { headers: schema.columns.map((c) => c.header), rows }
}
export function buildTemplateBook(XLSX, kind) {
  const schema = schemaOf(kind)
  const { headers, rows } = templateTable(kind)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, headers, rows, schema.columns.map(widthOf)), schema.sheetName)
  XLSX.utils.book_append_sheet(wb, rulesSheet(XLSX, kind), RULES_SHEET)
  return wb
}

// Отчёт проверки: строки файла как были (столбцы файла) + «Статус проверки» + «Причина». Исправленный отчёт можно загрузить
// снова: эти два столбца при загрузке пропускаются.
export function reportTable(plan) {
  const headers = [...plan.columns.map((c) => c.header), REPORT_HEADERS.status, REPORT_HEADERS.reason]
  const rows = plan.rows.map((r) => [
    ...plan.columns.map((c) => emptyToNull(r.raws[c.key])),
    ROW_STATUS_LABEL[r.status],
    emptyToNull(r.reason),
  ])
  return { headers, rows }
}
export function buildReportBook(XLSX, plan) {
  const schema = schemaOf(plan.kind)
  const { headers, rows } = reportTable(plan)
  const widths = [...plan.columns.map((c) => widthOf(schema.columns.find((x) => x.key === c.key))), 18, 80]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, headers, rows, widths), REPORT_SHEET)
  return wb
}

// Байты книги xlsx. compression: true — без неё библиотека кладёт листы в архив несжатыми, и книга на 25 000 строк выходит в разы больше
// (скачивание, файл в журнале, отправка в хранилище).
export const bookToBytes = (XLSX, wb) => new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }))

// Имена файлов для скачивания.
const safeName = (s) => String(s ?? '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
export const exportFileName = (kind, today) => `${safeName(schemaOf(kind).fileLabel)} — выгрузка ${today}.xlsx`
export const templateFileName = (kind) => `${safeName(schemaOf(kind).fileLabel)} — шаблон.xlsx`
export const reportFileName = (kind, uploadedName) => {
  const base = safeName(String(uploadedName || schemaOf(kind).fileLabel).replace(/\.[a-z0-9]{2,5}$/i, ''))
  return `Проверка — ${base}.xlsx`
}

