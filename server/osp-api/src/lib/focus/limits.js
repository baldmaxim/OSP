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
  // Срок дочернего процесса по умолчанию — для прямых вызовов runFocusParseChild без timeoutMs. Воркер очереди импорта передаёт свой
  // срок (FOCUS_WORKER_DEFAULTS.parseTimeoutMs, 120 с), и этот предел на него не действует.
  timeMs: 60_000,
  // Куча дочернего процесса (--max-old-space-size). Замер 2026-12-18 на реалистичных формах книги: принимаемые файлы держат кучу
  // до ≈145 МиБ (до 316 МиБ у самых тяжёлых форм), RSS процесса — до ≈450 МиБ; при 512 МиБ теоретический потолок процесса — ≈620–650 МиБ,
  // и при совпадении худших условий с API (mem_limit контейнера 1024m) возможно снятие всего контейнера по памяти. 384 МиБ оставляют запас.
  // Исчерпание кучи — свойство файла: код parse_memory, воркер не повторяет.
  heapMb: 384,
  // Результат разбора (в JSON) целиком держится в куче API-процесса: объекты занимают ≈1,7× от размера JSON (замер на строках
  // с полным набором полей), порция из 32 МиБ — ≈55 МБ кучи рядом с дочерним процессом на 384 МБ. Строка результата — ≈1 КиБ
  // (с «Другой информацией» — несколько КиБ): 32 МиБ — десятки тысяч строк, реестр контрагентов на порядок меньше. Больше —
  // result_too_large; при «rows» 200 000 фактический потолок — именно этот предел. Калибруется по оригиналу выгрузки.
  resultBytes: 32 * MIB,
})

// Пределы расширенных сведений детальной выгрузки (focus_details, контракт потоков §3). Параметр разбора options.detailsLimits
// (частичная замена, в основном для тестов). Значения — с запасом над образцом выгрузки одной компании; при превышении список
// усекается (в details.truncated — исходная длина), а итог больше totalBytes — ошибка файла company_too_large.
// totalBytes — 200 000 байт UTF-8 в записи jsonb::text (она на пробел после «:» и «,» длиннее JSON.stringify; кириллица — по 2 байта), а CHECK базы
// counterparties_focus_details_shape мерит octet_length(focus_details::text) ≤ 262144: запас ≈ 62 КБ не даёт отказу базы (23514) откатить применение.
export const DETAILS_LIMITS = Object.freeze({
  heads: 20, // руководители
  founders: 200, // учредители и участники
  owners: 100, // конечные владельцы
  okvedExtra: 300, // дополнительные виды деятельности
  bankAccounts: 100, // строки «Банковских счетов» (пары банк + пометка)
  staff: 20, // годы численности и зарплаты
  statistics: 50, // строки «Статистики»
  financeRows: 200, // строки финансов (формы 1–2)
  years: 20, // годы в таблицах финансов, налогов и налоговой нагрузки
  taxRows: 60, // строки налогов (уплаченные, задолженности, налоговая нагрузка)
  periods: 60, // периоды задолженности
  arbitrationCases: 300, // дел на роль (истец, ответчик), новые сверху
  leasing: 200, // договоры лизинга
  licenses: 100, // лицензии
  sro: 50, // записи СРО
  list: 50, // «Входит в списки», телефоны, почты, сайты
  warnings: 50, // предупреждения разбора
  stringChars: 500, // знаков в одной строке значения
  totalBytes: 200_000, // весь details в байтах UTF-8 текста jsonb (с запасом до 262144 у CHECK counterparties_focus_details_shape)
  keptCells: 300_000, // ячеек всех листов детальной книги, удерживаемых в памяти для разбора
})

export function resolveDetailsLimits(limits) {
  const out = { ...DETAILS_LIMITS }
  for (const [key, value] of Object.entries(limits || {})) {
    if (!Object.hasOwn(DETAILS_LIMITS, key)) throw new TypeError(`Неизвестный предел расширенных сведений: ${key}`)
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Предел «${key}» должен быть положительным целым`)
    out[key] = value
  }
  return out
}

export function resolveLimits(limits) {
  const out = { ...FOCUS_PARSE_LIMITS }
  for (const [key, value] of Object.entries(limits || {})) {
    if (!Object.hasOwn(FOCUS_PARSE_LIMITS, key)) throw new TypeError(`Неизвестный предел разбора: ${key}`)
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Предел «${key}» должен быть положительным целым`)
    out[key] = value
  }
  return out
}
