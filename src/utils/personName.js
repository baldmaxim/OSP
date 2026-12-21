// «Костомаров Дмитрий Викторович» → «Костомаров Д. В.» — для узких столбцов
// таблиц; полное ФИО показывайте в подсказке.
export function shortPersonName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return parts[0] || ''
  return `${parts[0]} ${parts.slice(1, 3).map(x => x[0].toUpperCase() + '.').join(' ')}`
}

// Краткое ФИО для таблицы реестра договоров: «Фамилия И.О.» (одна строка), «—» для пустого. Полное ФИО — в title/dropdown.
// Только визуальное отображение; в payload/БД уходит исходный id, а не эта строка. Формат отличается от shortPersonName
// («Иванов И. И.», с пробелами между инициалами): им пользуются другие экраны, этот — только реестр и карточка договора.
export function formatPersonShortName(fullName) {
  const normalized = String(fullName || '').trim().replace(/\s+/g, ' ')
  if (!normalized || normalized === '—') return '—'
  const parts = normalized.split(' ')
  // Уже сокращённый формат («Иванов И.И.», «Егорова О.Ю.», «Россолов И.») — как есть.
  if (parts.length <= 2 && /[А-ЯЁA-Za-z]\./.test(normalized)) return normalized
  const [lastName, firstName, middleName] = parts
  const initial = (p) => (p ? p.charAt(0).toUpperCase() + '.' : '')
  if (parts.length >= 3) return `${lastName} ${initial(firstName)}${initial(middleName)}`
  if (parts.length === 2) return `${lastName} ${initial(firstName)}`
  return normalized
}
