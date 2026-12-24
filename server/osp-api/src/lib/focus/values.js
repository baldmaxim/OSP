// Нормализация значений ячеек выгрузки: деньги и целые — по исходной лексеме без Number, даты, идентификаторы, текст.
// Функции не знают про лист и столбцы: на вход — разобранная ячейка { kind, text }, на выход — значение или INVALID.
import { isValidInn, isValidKpp } from '../../shared/contractorSignupRules.js'

// Значение не прошло проверку формата (отличается от null — «пусто»).
export const INVALID = Symbol('invalid')
// Неразличимые потери цифр идентификатора: число в ячейке без формата с нулями.
export const DIGITS_LOST = Symbol('digits_lost')

const MAX_DECIMAL_DIGITS = 40
// Знаков дроби у денег после перевода в рубли: копейки — 2, запас на тысячные доли тыс. руб. Больше — ошибка поля, а не
// строка в тысячу знаков («1E-999»). Шум записи двойной точности у числовых ячеек сначала убирается (roundSignificant).
export const MAX_MONEY_FRACTION_DIGITS = 6
// Excel хранит число с точностью 15 значащих цифр, а в файл пишет double целиком — до 17 цифр («0.30000000000000004» вместо
// «0.3», «1234.5678900000001» вместо «1234.56789»). Цифры после пятнадцатой — шум представления, а не введённое значение.
const EXCEL_SIGNIFICANT_DIGITS = 15
const DOUBLE_SIGNIFICANT_DIGITS = 17

// ── Десятичные числа без Number ─────────────────────────────────────────────────────────────────────────
// Значение = ±digits × 10^(−scale); digits — все цифры мантиссы, включая нули справа (они — знаки записи, их не теряем).
const NUMBER_LEXEME = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/

export function parseDecimal(lexeme) {
  const m = NUMBER_LEXEME.exec(lexeme)
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null
  const [, sign, intPart, fracPart = '', exponent] = m
  if (exponent !== undefined && exponent.replace(/^[+-]/, '').length > 3) return null
  const digits = (intPart + fracPart).replace(/^0+(?=\d)/, '')
  if (digits.length > MAX_DECIMAL_DIGITS) return null
  const scale = fracPart.length - (exponent === undefined ? 0 : Number(exponent))
  return normalizeDecimal({ negative: sign === '-', digits, scale })
}

function normalizeDecimal(dec) {
  const zero = /^0+$/.test(dec.digits)
  let { digits, scale } = dec
  if (zero) return { negative: false, digits: '0', scale: 0 }
  if (scale < 0) {
    if (digits.length - scale > MAX_DECIMAL_DIGITS) return null
    digits += '0'.repeat(-scale)
    scale = 0
  }
  if (digits.length > MAX_DECIMAL_DIGITS) return null
  return { negative: dec.negative, digits, scale }
}

function incrementDigits(digits) {
  const a = digits.split('')
  let i = a.length - 1
  while (i >= 0 && a[i] === '9') { a[i] = '0'; i-- }
  if (i < 0) return `1${a.join('')}`
  a[i] = String(Number(a[i]) + 1)
  return a.join('')
}

// Округление до significant значащих цифр строковой арифметикой, половина — от нуля (по модулю). Нули справа в дроби,
// появившиеся при округлении, отбрасываются: они — не записанные знаки.
export function roundSignificant(dec, significant) {
  if (dec.digits.length <= significant) return dec
  let digits = dec.digits.slice(0, significant)
  let scale = dec.scale - (dec.digits.length - significant)
  if (dec.digits.charCodeAt(significant) >= 0x35) digits = incrementDigits(digits)
  while (scale > 0 && digits.length > 1 && digits.endsWith('0')) { digits = digits.slice(0, -1); scale-- }
  return normalizeDecimal({ negative: dec.negative, digits, scale })
}

// Десятичный сдвиг запятой на places знаков вправо.
export function shiftDecimal(dec, places) {
  return normalizeDecimal({ ...dec, scale: dec.scale - places })
}

export function formatDecimal(dec) {
  if (/^0+$/.test(dec.digits)) return '0'
  let whole
  let frac = ''
  if (dec.scale <= 0) {
    whole = dec.digits
  } else {
    const padded = dec.digits.padStart(dec.scale + 1, '0')
    whole = padded.slice(0, -dec.scale)
    frac = padded.slice(-dec.scale)
  }
  whole = whole.replace(/^0+(?=\d)/, '')
  return `${dec.negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`
}

// Целое значение числа (дробная часть — только нули) в виде строки цифр или null.
function wholeDigits(dec) {
  if (dec.scale === 0) return dec.digits
  if (/^0+$/.test(dec.digits.slice(-dec.scale))) return dec.digits.slice(0, -dec.scale) || '0'
  return null
}

// Текстовая запись числа → лексема для parseDecimal: знак «-», группы по три цифры через пробел/U+00A0/U+202F,
// дробь через «,» или «.». Другие записи (валюта, «1,234.56», «1.234,56», «1e3») — не число.
const TEXT_NUMBER = /^(-?)(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d+))?$/

function textNumberLexeme(text) {
  const m = TEXT_NUMBER.exec(text.trim())
  if (!m) return null
  return `${m[1]}${m[2].replace(/[ \u00a0\u202f]/g, '')}${m[3] === undefined ? '' : `.${m[3]}`}`
}

export function decimalOf(cell) {
  if (cell.kind === 'number') return parseDecimal(cell.text.trim())
  if (cell.kind === 'text') {
    const lexeme = textNumberLexeme(cell.text)
    return lexeme === null ? null : parseDecimal(lexeme)
  }
  return null
}

// Обозначение рубля после числа в текстовой ячейке («150 000 руб.», «1 250,40 ₽»): отбрасывается, на величину не влияет.
// Выражение без «\s*» перед концом строки: с ним длинная серия пробелов перебиралась бы квадратично.
const MONEY_SUFFIX = /(?:руб\.?|₽)$/i

// Деньги → каноническая строка в рублях. thousands: значение в тыс. руб, переводится в рубли сдвигом точки один раз.
export function moneyValue(cell, { thousands = false } = {}) {
  if (cell.kind === 'empty') return null
  const dec = decimalOf(cell.kind === 'text' ? { kind: 'text', text: cell.text.trim().replace(MONEY_SUFFIX, '').trimEnd() } : cell)
  if (!dec) return INVALID
  const scale = (d) => {
    const scaled = thousands ? shiftDecimal(d, 3) : d
    return scaled && scaled.scale <= MAX_MONEY_FRACTION_DIGITS ? scaled : null
  }
  // Сначала точный путь: лексема как есть. Дробь слишком длинная — смотрим, не шум ли это записи double: у ЧИСЛОВОЙ ячейки
  // (текст — строго, там ничего не пишет Excel) с не более чем 17 значащими цифрами (ровно столько пишет double) цифры за
  // пятнадцатой — шум; округляем до точности Excel (15 цифр) и повторяем. Не получилось или цифр больше 17 — ошибка поля.
  let scaled = scale(dec)
  if (!scaled && cell.kind === 'number' && dec.digits.length <= DOUBLE_SIGNIFICANT_DIGITS) {
    scaled = scale(roundSignificant(dec, EXCEL_SIGNIFICANT_DIGITS))
  }
  return scaled ? formatDecimal(scaled) : INVALID
}

// Целое число ≥ min (и ≤ max) → Number.
export function integerValue(cell, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (cell.kind === 'empty') return null
  const dec = decimalOf(cell)
  if (!dec) return INVALID
  const digits = wholeDigits(dec)
  if (digits === null) return INVALID
  if (dec.negative && digits !== '0') return INVALID
  if (digits.length > 15) return INVALID
  const value = Number(digits)
  return value >= min && value <= max ? value : INVALID
}

// ── Даты ────────────────────────────────────────────────────────────────────────────────────────────────
const DATE_MIN_YEAR = 1800
const DATE_MAX_YEAR = 2100

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
export const daysIn = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const pad = (n, w) => String(n).padStart(w, '0')

export function dateString(y, m, d) {
  if (y < DATE_MIN_YEAR || y > DATE_MAX_YEAR || m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return INVALID
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`
}

// Дни от 1970-01-01 → год, месяц, день (григорианский календарь).
function civilFromDays(z0) {
  const z = z0 + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d]
}

// Серийный номер даты Excel → YYYY-MM-DD. Система 1900: серийный 60 («29.02.1900») не существует; система 1904 — от 01.01.1904.
export function serialToDate(serial, date1904 = false) {
  if (!Number.isFinite(serial)) return INVALID
  const day = Math.floor(serial)
  let unixDays
  if (date1904) {
    unixDays = day - 24107
  } else {
    if (day < 1 || day === 60) return INVALID
    unixDays = day < 60 ? day - 25568 : day - 25569
  }
  const [y, m, d] = civilFromDays(unixDays)
  return dateString(y, m, d)
}

const DATE_DMY = /^(\d{2})\.(\d{2})\.(\d{4})$/
const DATE_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/

export function dateValue(cell, { date1904 = false } = {}) {
  if (cell.kind === 'empty') return null
  if (cell.kind === 'number') {
    const lexeme = cell.text.trim()
    return parseDecimal(lexeme) ? serialToDate(Number(lexeme), date1904) : INVALID
  }
  if (cell.kind !== 'text') return INVALID
  const text = cell.text.trim()
  let m = DATE_DMY.exec(text)
  if (m) return dateString(Number(m[3]), Number(m[2]), Number(m[1]))
  m = DATE_ISO.exec(text)
  if (m) return dateString(Number(m[1]), Number(m[2]), Number(m[3]))
  return INVALID
}

// ── Идентификаторы ──────────────────────────────────────────────────────────────────────────────────────
// ОГРН (13 цифр) и ОГРНИП (15): контрольная цифра — остаток от деления первых цифр на 11 или 13, младший разряд.
export function isValidOgrn(value) {
  const s = String(value ?? '')
  if (!/^(?:\d{13}|\d{15})$/.test(s) || /^0+$/.test(s)) return false
  const rest = BigInt(s.slice(0, -1)) % (s.length === 13 ? 11n : 13n) % 10n
  return Number(rest) === Number(s[s.length - 1])
}

export const ID_SPECS = Object.freeze({
  inn: { lengths: [10, 12], valid: isValidInn, normalize: (s) => s },
  kpp: { lengths: [9], valid: isValidKpp, normalize: (s) => s.toUpperCase() },
  ogrn: { lengths: [13, 15], valid: isValidOgrn, normalize: (s) => s },
})

// Пробельные, управляющие (\p{Cc}) и невидимые форматирующие знаки (\p{Cf}: нулевой ширины, направление текста, BOM): в
// идентификаторе их нет, а ячейка из одних таких знаков — пустая.
const ID_NOISE = /[\s\p{Cc}\p{Cf}]+/gu
const BLANK = /^[\s\p{Cc}\p{Cf}]*$/u

// Ячейка «пустая»: после удаления пробельных, управляющих и \p{Cf} ничего не осталось.
export const isBlankText = (s) => BLANK.test(s)

// Подпись идентификатора для диагностики: без управляющих знаков и не длиннее 64 знаков.
// Режется по кодовым точкам (не посреди суррогатной пары) и остаётся корректной строкой UTF-16.
const rawLabel = (s) => [...(cleanText(s) ?? '')].slice(0, 64).join('').toWellFormed() || null

// Идентификатор из ячейки → { value, raw, error }. Текст: пробельные знаки убираются. Число: ведущие нули — только
// из явного формата ячейки с нулями (zeroWidth — число нулей в формате «0000000000»), иначе нехватка цифр — ошибка.
export function identifierValue(cell, spec, zeroWidth = 0) {
  if (cell.kind === 'empty') return { value: null, raw: null, error: null }
  if (cell.kind === 'text') {
    const value = spec.normalize(cell.text.replace(ID_NOISE, ''))
    if (value === '') return { value: null, raw: null, error: null }
    const raw = rawLabel(cell.text)
    return spec.valid(value) ? { value, raw, error: null } : { value: null, raw, error: INVALID }
  }
  if (cell.kind !== 'number') return { value: null, raw: null, error: INVALID }
  const raw = rawLabel(cell.text)
  const dec = parseDecimal(cell.text.trim())
  const digits = dec && !dec.negative ? wholeDigits(dec) : null
  if (digits === null) return { value: null, raw, error: INVALID }
  const value = zeroWidth > digits.length ? digits.padStart(zeroWidth, '0') : digits
  if (spec.valid(value)) return { value, raw, error: null }
  const max = Math.max(...spec.lengths)
  const lost = !spec.lengths.includes(value.length) && value.length < max
  return { value: null, raw, error: lost ? DIGITS_LOST : INVALID }
}

// ── Текст ───────────────────────────────────────────────────────────────────────────────────────────────
// Excel записывает недопустимые в XML знаки как _x000D_; «_x005F_» — сам знак подчёркивания перед такой записью.
export function decodeOoxmlEscapes(s) {
  if (!s.includes('_x')) return s
  return s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, hex) => (hex.toUpperCase() === '005F' ? '_' : String.fromCharCode(parseInt(hex, 16))))
}

// Переводы строк — «\n», управляющие знаки (кроме перевода строки и табуляции) убираются, края обрезаются.
export function cleanText(raw) {
  const s = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\p{Cc}/gu, (ch) => (ch === '\n' || ch === '\t' ? ch : ''))
    .trim()
  return BLANK.test(s) ? null : s
}

export function textValue(cell, { allowNumber = true } = {}) {
  if (cell.kind === 'empty') return null
  if (cell.kind === 'text') return cleanText(cell.text)
  if (cell.kind === 'number' && allowNumber) return cleanText(cell.text)
  return INVALID
}

// Отметки «Автоматической проверки»: по строкам, без пустых, порядок сохраняется.
export function checkLines(cell) {
  if (cell.kind === 'empty') return []
  if (cell.kind !== 'text') return INVALID
  return cell.text
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => cleanText(line))
    .filter((line) => line !== null)
}

// Заголовки и сравнение текста правил: регистр, «ё», любые пробельные знаки.
export function normalizeLabel(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[\u200b-\u200d\u2060]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
