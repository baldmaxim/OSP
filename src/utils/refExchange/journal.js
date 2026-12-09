// Обмен справочников: строки журнала загрузок (public.ref_exchange_imports) — подписи и поиск недавней загрузки. Без базы и без React.

// Окно проверки перед повтором записи: загрузку того же вида с тем же именем файла за это время показываем в окне.
export const JOURNAL_HIT_WINDOW_MS = 15 * 60 * 1000

// Итоги загрузки одной строкой: «добавлено 5 · изменено 3 · без изменений 4 · исключено 1» (исключено — только если было).
export const importSummary = (r) => [
  `добавлено ${r.added ?? 0}`, `изменено ${r.updated ?? 0}`, `без изменений ${r.unchanged ?? 0}`, ...(r.excluded ? [`исключено ${r.excluded}`] : []),
].join(' · ')

// Недавняя загрузка того же вида и с тем же именем файла (rows — первая страница журнала, новые сначала): после обрыва связи это,
// возможно, та самая запись, исход которой неизвестен. Нет — null.
export function findRecentImport(rows, { kind, fileName, now = Date.now(), windowMs = JOURNAL_HIT_WINDOW_MS } = {}) {
  for (const r of rows || []) {
    if (r?.kind !== kind || r.file_name !== fileName) continue
    const at = Date.parse(r.created_at)
    if (Number.isFinite(at) && now - at <= windowMs && now - at >= -60_000) return r
  }
  return null
}
