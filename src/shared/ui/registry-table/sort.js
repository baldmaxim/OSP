const collator = new Intl.Collator('ru', { numeric: true })

/** Нажатие по заголовку: тот же столбец — обратный порядок, новый — с `firstDir`. */
export function nextSort(current, key, firstDir = 'asc') {
  if (current?.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: firstDir }
}

const isEmpty = (value) => value === null || value === undefined || value === '' || Number.isNaN(value)

/** Сравнение значений столбца: пустые — в конце при любом направлении, строки — по-русски, числа и даты — по значению. */
export function compareRegistryValues(a, b, { dir = 'asc' } = {}) {
  const emptyA = isEmpty(a)
  const emptyB = isEmpty(b)
  if (emptyA || emptyB) return Number(emptyA) - Number(emptyB)
  const byValue = (typeof a === 'number' && typeof b === 'number') || (a instanceof Date && b instanceof Date)
  const result = byValue ? a - b : collator.compare(String(a), String(b))
  return dir === 'desc' ? -result : result
}
