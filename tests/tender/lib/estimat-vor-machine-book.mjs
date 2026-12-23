// Генератор машинной книги ОСП прежнего образца (листы «ВОР», «Работы»,
// «Материалы»). Приложение такие книги больше не строит, но читает и проверяет
// уже выпущенные — тестам нужен их источник. Строки, ширины, бюджет и читатели
// берутся из src/utils/estimatVorBook.js, чтобы генератор и проверка не разошлись.
import * as XLSX from 'xlsx'
import {
  ESTIMAT_VOR_MAX_BOOK_BYTES, EstimatVorBookError,
  SHEETS, fault, sheetRows, widths, sheetWidth, limitsOf, preflight, normalizeSnapshot, verifyReaders,
} from '../../../src/utils/estimatVorBook.js'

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
