// ДД.ММ.ГГГГ из ISO-даты (или null, если пусто/некорректно). Реестр и карточка договора показывают «—» сами.
export function formatDateRu(iso) {
  if (!iso) return null
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  if (!y || !m || !d) return null
  return `${d}.${m}.${y}`
}
