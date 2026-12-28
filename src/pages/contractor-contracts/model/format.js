// Подписи сумм, количеств, дат и периодов раздела «Договоры» и разбор введённого количества.
import { formatAmount } from '../../../utils/money.js'

const NB = '\u00a0'
const QTY = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 5 })
const PCT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']

// Допуск сравнения количеств на экране: половина и меньше младшего из 5 знаков.
export const EPS = 1e-6

// Деньги приходят копейками; null — сумма неизвестна.
export const money = (kopecks) => (kopecks == null ? '—' : formatAmount(kopecks / 100))
// «|| 0» убирает «-0».
export const qty = (value) => (value == null || value === '' ? '—' : QTY.format(Number(value) || 0))
export const share = (a, b) => (b ? (a / b) * 100 : 0)
export const pct = (a, b) => (a == null || b == null ? '—' : `${PCT.format(share(a, b))}${NB}%`)

export const pad = (n) => String(n).padStart(2, '0')
export const ruDate = (iso) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '')
export const todayIso = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
export const clock = (now = new Date()) => `${pad(now.getHours())}:${pad(now.getMinutes())}`

// Отчётный период — месяц «ГГГГ-ММ».
export const periodLabel = (period) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`
export const shiftPeriod = (period, months) => {
  const [year, month] = period.split('-').map(Number)
  const index = year * 12 + month - 1 + months
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`
}
export const nextPeriod = (period) => shiftPeriod(period, 1)
export const periodRange = (period) => {
  const [year, month] = period.split('-').map(Number)
  return `01.${pad(month)}.${year} – ${new Date(year, month, 0).getDate()}.${pad(month)}.${year}`
}

// Введённое количество: цифры, пробелы, запятая или точка, до 5 знаков после неё. Пусто — 0, всё остальное — NaN.
export function parseQty(raw) {
  const text = String(raw ?? '').replace(/\s/g, '').replace(',', '.')
  if (!text) return 0
  return /^(\d{1,15}(\.\d{0,5})?|\.\d{1,5})$/.test(text) ? Number(text) : NaN
}
