// Обмен справочников (вкладка «Обмен справочников» в «Администрировании»): общие нормализаторы значений. Модуль чистый —
// tests/admin/ref-exchange-*.test.mjs. Одни и те же правила применяются к ячейке файла и к значению, прочитанному из базы:
// сравнивается нормализованное с нормализованным, поэтому выгрузка, загруженная обратно, даёт «без изменений» и на данных,
// которые лежат в базе ненормализованными (двойные пробелы, пробелы по краям).
import { cellText } from '../supplierDoc.js'

// Однострочный текст: любые пробелы (в том числе неразрывные и переносы строк) — одним пробелом, края обрезаны.
export const normText = (v) => cellText(v)

// Многострочный текст (примечание, описание): переносы строк сохраняются, пробелы внутри строки сводятся к одному.
export function normMultiline(v) {
  return String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Текст ячейки: число — без хвостов («7728123456», а не «7728123456.0»), пустое — ''.
export function cellString(raw) {
  if (raw == null) return ''
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : ''
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? '' : raw.toISOString().slice(0, 10)
  return String(raw)
}

export const emptyToNull = (s) => (s === '' || s == null ? null : s)

// Округление до знаков колонки «как в базе» (половина — от нуля) и проверка, что число уже в этих пределах (плавающий шум
// вычисленной ячейки — 18450.000000000004 — не ошибка).
export function roundScale(x, scale) {
  const f = 10 ** scale
  const sign = x < 0 ? -1 : 1
  const r = (sign * Math.round((Math.abs(x) + Number.EPSILON) * f)) / f
  return r === 0 ? 0 : r
}
export const withinScale = (x, scale) => Math.abs(x - roundScale(x, scale)) <= Math.abs(x) * 1e-12 + 10 ** -(scale + 6)

// Равенство значений колонок базы: пусто = пусто; числа — после округления; остальное — как есть.
export function sameValue(a, b) {
  const x = a === undefined || a === '' ? null : a
  const y = b === undefined || b === '' ? null : b
  return x === y
}

// Ключ шапки: только буквы и цифры, строчные, ё = е («Цена за ед. с НДС, ₽» = «цена за ед с НДС»).
export const headerKey = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, '')

// Расстояние Левенштейна — для подсказки «ближайшее имя» у лишнего столбца.
export function editDistance(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

// Целое с пробелами между разрядами («25 000»): обычный пробел, не неразрывный — текст попадает и в промт для GPT.
export const groupInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

// ДД.ММ.ГГГГ из 'ГГГГ-ММ-ДД'; пусто — ''.
export function ruDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''))
  return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
}

// Число в тексте для показа («было → станет»): без лишних нулей, запятая как разделитель.
export function numText(n) {
  if (n == null || n === '') return ''
  return String(n).replace('.', ',')
}

// Набор номеров строк из выбора пользователя: массив, Set или объект «номер → true».
export function rowSet(v) {
  if (!v) return new Set()
  if (v instanceof Set) return v
  if (Array.isArray(v)) return new Set(v.map(Number))
  return new Set(Object.keys(v).filter((k) => v[k]).map(Number))
}
