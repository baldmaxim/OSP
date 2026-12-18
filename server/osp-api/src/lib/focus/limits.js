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
  // Результат разбора (в JSON) целиком держится в куче API-процесса: объекты занимают ≈1,7× от размера JSON (замер на строках
  // с полным набором полей), порция из 32 МиБ — ≈55 МБ кучи рядом с дочерним процессом на 512 МБ. Строка результата — ≈1 КиБ
  // (с «Другой информацией» — несколько КиБ): 32 МиБ — десятки тысяч строк, реестр контрагентов на порядок меньше. Больше —
  // result_too_large; при «rows» 200 000 фактический потолок — именно этот предел. Калибруется по оригиналу выгрузки.
  resultBytes: 32 * MIB,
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
