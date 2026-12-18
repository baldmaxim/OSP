// Пределы разбора выгрузки. Предварительные значения: калибруются по оригинальной выгрузке «Мои контрагенты».
// Каждый предел — параметр parseFocusWorkbook / runFocusParseChild (options.limits).
const MIB = 1024 * 1024

export const FOCUS_PARSE_LIMITS = Object.freeze({
  fileBytes: 25 * MIB, // размер файла
  zipEntries: 2000, // записей в каталоге ZIP
  partBytes: 100 * MIB, // распакованная часть
  totalBytes: 200 * MIB, // все распакованные части вместе
  cells: 3_000_000, // ячеек листа
  rows: 200_000, // строк листа
  xmlDepth: 64, // вложенность элементов XML
  xmlElements: 12_000_000, // элементов в одной части
  cellChars: 100_000, // знаков в значении одной ячейки (в Excel — не больше 32 767)
  timeMs: 60_000, // время работы дочернего процесса
  heapMb: 512, // память дочернего процесса (--max-old-space-size)
  resultBytes: 128 * MIB, // результат разбора (в JSON)
})

export function resolveLimits(limits) {
  const out = { ...FOCUS_PARSE_LIMITS }
  for (const [key, value] of Object.entries(limits || {})) {
    if (!Object.hasOwn(FOCUS_PARSE_LIMITS, key)) throw new TypeError(`Неизвестный предел разбора: ${key}`)
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Предел «${key}» должен быть положительным целым`)
    out[key] = value
  }
  return out
}
