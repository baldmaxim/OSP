// Общие части импорта цен из Excel: чтение книги, выбор листа, диапазон строк и столбцов, разбор строк «наименование — ед. изм. —
// цена». Берут и расценка снабжения (импорт цен материалов в карточке тендера), и расценка работ ВОР (WorkPricingPanel): разбор
// один, сопоставление с позициями и решения по конфликтам — у каждой расценки свои.
// Чистые функции: книга и строки — аргументы; в браузере хранится только выбор столбцов (localStorage, ключ задаёт вызывающий).
import * as XLSX from 'xlsx'
import { normName } from './supplyRateHelpers.js'

// Сколько столбцов предлагает выбор (A…Z) и какие поля сопоставляются: наименование и цена обязательны, ед. изм. — нет.
export const PRICE_COLUMN_COUNT = 26
export const PRICE_COLUMN_FIELDS = [
  { key: 'name', label: 'Наименование', default: 0, required: true },
  { key: 'unit', label: 'Ед. изм.', default: 1, required: false },
  { key: 'price', label: 'Цена', default: 2, required: true },
]
export const priceColumnDefaults = (fields = PRICE_COLUMN_FIELDS) => Object.fromEntries(fields.map((f) => [f.key, f.default]))

// Сохранённое сопоставление столбцов с откатом на умолчания (паттерн TenderProposalUploadModal).
export function loadPriceColumnMap(storageKey, { fields = PRICE_COLUMN_FIELDS, count = PRICE_COLUMN_COUNT } = {}) {
  const defaults = priceColumnDefaults(fields)
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return { ...defaults }
    const parsed = JSON.parse(raw)
    const out = { ...defaults }
    for (const k of Object.keys(defaults)) {
      const v = parsed[k]
      if (v === null) out[k] = null
      else if (Number.isInteger(v) && v >= 0 && v < count) out[k] = v
    }
    return out
  } catch {
    return { ...defaults }
  }
}

export function savePriceColumnMap(storageKey, columnMap) {
  try { localStorage.setItem(storageKey, JSON.stringify(columnMap)) } catch { /* localStorage недоступен — игнорируем */ }
}

// Очистка числовых значений из Excel (валюта, пробелы, запятая → точка), до сотых: «1 250,50» → 1250.5.
export function cleanNumericValue(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Math.round(value * 100) / 100
  let str = String(value)
  str = str.replace(/[₽$€¥£]/g, '')
  str = str.replace(/\s/g, '')
  str = str.replace(',', '.')
  str = str.replace(/[^\d.-]/g, '')
  const n = parseFloat(str)
  // task 261: округляем до сотых (2 знака после запятой)
  return isNaN(n) ? null : Math.round(n * 100) / 100
}

// Буква столбца: 0 → «A», 26 → «AA».
export const columnLetter = (index) => XLSX.utils.encode_col(index)

// Книга из байтов файла (.xlsx / .xls). Ошибка чтения — исключением: сообщение показывает вызывающий.
export function readPriceWorkbook(bytes) {
  return XLSX.read(bytes, { type: 'array' })
}

// Строки листа массивами (как в таблице, пустые ячейки — пропуски).
export function sheetRows(workbook, sheetName) {
  const sheet = workbook?.Sheets?.[sheetName]
  return sheet ? XLSX.utils.sheet_to_json(sheet, { header: 1 }) : []
}

// Слова шапки, по которым ищется строка заголовка среди первых десяти строк листа.
export const SUPPLY_HEADER_WORDS = ['наименование', 'материал']

// Строка, с которой начинать чтение («Со строки», с единицы): сразу за шапкой, а шапки нет — с первой.
export function detectStartRow(rows, words = SUPPLY_HEADER_WORDS) {
  let headerIdx = -1
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    const row = rows[i]
    if (row && row.some((c) => c && typeof c === 'string' && words.some((w) => c.toLowerCase().includes(w)))) {
      headerIdx = i
      break
    }
  }
  return String(headerIdx >= 0 ? headerIdx + 2 : 1)
}

// Итоговая строка таблицы («Итого», «Всего», «В том числе…»): в импорт цен не годится — это не позиция.
export const isTotalsRowName = (name) => /^\s*(итого|всего|в\s+том\s+числе)(?![а-яёa-z])/i.test(String(name ?? ''))

// Строки листа → цены. startRow / endRow — номера строк листа с единицы (пусто в «По строку» — до конца), columnMap — номера
// столбцов с нуля. Без наименования, без положительной цены — пропуск; повтор ключа в файле — берётся первое вхождение.
// keyOf(item) — ключ позиции (по умолчанию — normName наименования, как у цен материалов); skipTotals — пропускать «Итого…».
// Ответ: { items: [{ name, unit, price, key }], totalsSkipped } — число пропущенных итоговых строк.
export function parsePriceRows(rows, { startRow, endRow, columnMap, keyOf = (it) => normName(it.name), skipTotals = false }) {
  const from = Math.max(0, (parseInt(startRow, 10) || 1) - 1)
  const endParsed = parseInt(endRow, 10)
  const to = endParsed ? Math.min(rows.length, endParsed) : rows.length
  const seen = new Set()
  const items = []
  let totalsSkipped = 0
  for (let i = from; i < to; i++) {
    const row = rows[i]
    if (!row) continue
    const nameCell = row[columnMap.name]
    if (nameCell == null || nameCell === '') continue
    const name = String(nameCell).trim()
    const unit = (columnMap.unit != null && row[columnMap.unit] != null) ? String(row[columnMap.unit]).trim() : ''
    const price = cleanNumericValue(row[columnMap.price])
    if (!name || !price || price <= 0) continue
    if (skipTotals && isTotalsRowName(name)) { totalsSkipped += 1; continue }
    const item = { name, unit, price }
    const key = keyOf(item)
    if (seen.has(key)) continue // дубликат в файле — берём первое вхождение
    seen.add(key)
    items.push({ ...item, key })
  }
  return { items, totalsSkipped }
}
