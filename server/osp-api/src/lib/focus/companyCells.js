// Общие средства разбора детальной выгрузки «Контур.Фокус» по одной компании (company.js, companySheets.js): чтение листа в таблицу,
// значения ячеек (текст, число, дата словами и числом Excel, период «дек. 2021»), сборщик предупреждений и пределы списков.
// Предупреждения не содержат значений ячеек: только название поля/листа и номер строки — в details они попадают в выдачу.
import { FocusParseError } from './errors.js'
import { ALL_COLUMNS, scanSheet } from './ooxml.js'
import {
  INVALID, cleanText, dateString, daysIn, decimalOf, formatDecimal, moneyValue, normalizeLabel, parseDecimal, roundSignificant, serialToDate,
} from './values.js'

const MAX_COLUMN = 64 // столбцы правее листам детальной выгрузки не нужны (в «Финансах» образца — до AX = 50)

// ── Таблица листа ───────────────────────────────────────────────────────────────────────────────────────
// Лист целиком: строки по возрастанию номера, в строке — только непустые ячейки (Map столбец → ячейка). Удерживаемые ячейки всех листов
// делят бюджет (budget.left): больше — cells_limit, чтобы сторонний файл не занял память сотнями тысяч ячеек.
export async function readGrid(zip, part, { limits, sst, budget }) {
  const rows = []
  const take = (rowNumber, cells) => {
    const kept = new Map()
    for (const [col, cell] of cells) {
      if (col > MAX_COLUMN || cell.kind === 'empty') continue
      if (--budget.left < 0) throw new FocusParseError('cells_limit', 'в детальной выгрузке больше заполненных ячеек, чем допускает предел')
      kept.set(col, cell)
    }
    if (kept.size) rows.push({ n: rowNumber, cells: kept })
  }
  const scanned = await scanSheet(zip, part, {
    limits,
    sst,
    onHeader(headerCells) { take(1, headerCells); return { wanted: ALL_COLUMNS } },
    onRow: take,
  })
  return { rows, sheetRows: scanned.rows, cells: scanned.cells }
}

// ── Предупреждения ──────────────────────────────────────────────────────────────────────────────────────
// Одинаковые предупреждения склеиваются («… (×3)»); число различных ограничено пределом warnings, остальные считаются в truncated.
export function createCtx({ limits, date1904 }) {
  const counts = new Map()
  const truncated = {}
  return {
    limits,
    date1904,
    truncated,
    warn(text) { counts.set(text, (counts.get(text) ?? 0) + 1) },
    // Список ≤ предела целиком, иначе первые limit элементов и запись об исходной длине.
    cap(list, limit, key) {
      if (list.length <= limit) return list
      truncated[key] = list.length
      return list.slice(0, limit)
    },
    warnings() {
      const all = [...counts].map(([text, n]) => (n > 1 ? `${text} (×${n})` : text))
      return this.cap(all, limits.warnings, 'warnings')
    },
  }
}

// ── Значения ячеек ──────────────────────────────────────────────────────────────────────────────────────
// Подпись для сравнения: регистр, «ё», пробелы, латинские буквы-двойники кириллицы («Статуc» с латинской c), хвостовые «:» и «.».
const LATIN_TO_CYR = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' }
export function foldLabel(s) {
  return normalizeLabel(s)
    .replace(/[a-z]/g, (ch) => LATIN_TO_CYR[ch] ?? ch)
    .replace(/[\s:]+$/g, '')
}

export const sliceChars = (s, n) => ([...s].length > n ? [...s].slice(0, n).join('').trim() : s)

// Текст ячейки: чистый однострочный/многострочный текст или null (пусто, формула, ошибка, логическое).
export function textOf(cell, ctx) {
  if (!cell || (cell.kind !== 'text' && cell.kind !== 'number')) return null
  const t = cleanText(cell.text)
  return t === null ? null : sliceChars(t, ctx.limits.stringChars)
}

// Строки текста (по переводам строки), без пустых.
export function linesOf(cell, ctx) {
  const t = textOf(cell, ctx)
  return t === null ? [] : t.split('\n').map((line) => line.trim()).filter(Boolean)
}

// Число (Number): число в ячейке или текст вида «37 000», «1 234,5». Нет значения или не число — null.
const DOUBLE_NOISE_DIGITS = 15
export function numberOf(cell) {
  if (!cell || (cell.kind !== 'number' && cell.kind !== 'text')) return null
  const dec = decimalOf(cell)
  if (!dec) return null
  const n = Number(formatDecimal(cell.kind === 'number' ? roundSignificant(dec, DOUBLE_NOISE_DIGITS) : dec))
  return Number.isFinite(n) ? n : null
}

// Целое ≥ 0 из ячейки или null.
export function countOf(cell) {
  const n = numberOf(cell)
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
}

// Сумма в рублях из ячейки → каноническая строка («1250.4») или null; не сумма — INVALID.
export function rublesOf(cell) {
  if (!cell || (cell.kind !== 'number' && cell.kind !== 'text')) return null
  return moneyValue(cell, { thousands: false })
}

export function rublesStringFromText(text) {
  const stripped = String(text ?? '').replace(/\s*(?:руб(?:\.|лей|ля)?|р\.)\s*$/i, '').trim()
  const v = moneyValue({ kind: 'text', text: stripped }, { thousands: false })
  return v === INVALID ? null : v
}

// Сумма канонических рублёвых строк без потерь: десятичные числа с общим масштабом (BigInt).
const SUM_SCALE = 6
export function sumRubles(values) {
  let total = 0n
  for (const v of values) {
    const dec = parseDecimal(v)
    if (!dec || dec.scale > SUM_SCALE) throw new RangeError('sumRubles: сумма вне допустимой точности')
    const units = BigInt(dec.digits) * 10n ** BigInt(SUM_SCALE - dec.scale)
    total += dec.negative ? -units : units
  }
  const negative = total < 0n
  const digits = (negative ? -total : total).toString()
  const padded = digits.padStart(SUM_SCALE + 1, '0')
  const whole = padded.slice(0, -SUM_SCALE)
  const frac = padded.slice(-SUM_SCALE).replace(/0+$/, '')
  if (whole === '0' && frac === '') return '0'
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`
}

// Месяцы по первым трём буквам (в любом падеже и сокращении: «март», «марта», «мар.», «май», «мая»).
const MONTHS = { янв: 1, фев: 2, мар: 3, апр: 4, май: 5, мая: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12 }
const monthOf = (word) => MONTHS[normalizeLabel(word).slice(0, 3)] ?? null

const WORD_DATE = /^(\d{1,2})\s+([а-яё]{3,})\.?\s+(\d{4})(?:\s*г(?:ода|\.)?)?$/i
const DMY = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/

// Дата ячейки → «ГГГГ-ММ-ДД» или null (пусто / не распознана). Число — серийная дата Excel; текст — «15 июня 2019», «15.06.2019», «2019-06-15».
export function dateOf(cell, ctx) {
  if (!cell) return null
  if (cell.kind === 'number') {
    const dec = parseDecimal(cell.text.trim())
    if (!dec) return null
    const r = serialToDate(Number(cell.text), ctx.date1904)
    return r === INVALID ? null : r
  }
  if (cell.kind !== 'text') return null
  const text = cleanText(cell.text)
  if (text === null) return null
  let m = WORD_DATE.exec(text)
  if (m) {
    const month = monthOf(m[2])
    const r = month ? dateString(Number(m[3]), month, Number(m[1])) : INVALID
    return r === INVALID ? null : r
  }
  m = DMY.exec(text)
  if (m) {
    const r = dateString(Number(m[3]), Number(m[2]), Number(m[1]))
    return r === INVALID ? null : r
  }
  m = ISO.exec(text)
  if (m) {
    const r = dateString(Number(m[1]), Number(m[2]), Number(m[3]))
    return r === INVALID ? null : r
  }
  return null
}

// Год из ячейки заголовка («2025», число 2025) → число 1990–2100 или null.
export function yearOf(cell) {
  if (!cell || (cell.kind !== 'number' && cell.kind !== 'text')) return null
  const t = cell.text.trim()
  if (!/^\d{4}$/.test(t)) return null
  const y = Number(t)
  return y >= 1990 && y <= 2100 ? y : null
}

// Период из заголовка («дек. 2021», «май 2026», «12.2021», серийная дата) → «ГГГГ-ММ» или null.
export function periodOf(cell) {
  if (!cell) return null
  if (cell.kind === 'number') {
    const serial = Number(cell.text)
    const r = Number.isInteger(serial) && serial >= 36526 ? serialToDate(serial, false) : INVALID // с 2000-01-01
    return r === INVALID ? null : r.slice(0, 7)
  }
  if (cell.kind !== 'text') return null
  const t = normalizeLabel(cell.text)
  let m = /^([а-я]{3,})\.?\s*(\d{4})\s*(?:г(?:ода|\.)?)?$/.exec(t)
  if (m) {
    const month = monthOf(m[1])
    return month && Number(m[2]) >= 1990 && Number(m[2]) <= 2100 ? `${m[2]}-${String(month).padStart(2, '0')}` : null
  }
  m = /^(\d{1,2})\.(\d{4})$/.exec(t)
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]}-${m[1].padStart(2, '0')}`
  return null
}

// Дата на год раньше (29 февраля → 28-е): начало 12-месячного окна арбитража — день не входит в окно.
export function yearBefore(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  const ny = y - 1
  return `${String(ny).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, daysIn(ny, m))).padStart(2, '0')}`
}

// Размер значения в тексте jsonb (jsonb::text): после «:» и «,» стоит пробел — длиннее JSON.stringify.
export function jsonbTextBytes(value) {
  const text = (v) => {
    if (Array.isArray(v)) return `[${v.map(text).join(', ')}]`
    if (v && typeof v === 'object') {
      return `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`).join(', ')}}`
    }
    return JSON.stringify(v ?? null)
  }
  return Buffer.byteLength(text(value))
}

// Столбцы листа-списка по заголовкам строки: specs — [{ key, labels, prefix }]; заголовок сворачивается foldLabel; столбец достаётся
// первому подходящему ключу. → { cols: { key → столбец }, headerRow: номер строки } или null, если нет ни одного заголовка.
export function findColumns(grid, specs, { maxRow = 15 } = {}) {
  for (const row of grid.rows) {
    if (row.n > maxRow) break
    const cols = {}
    const used = new Set()
    for (const spec of specs) {
      for (const [col, cell] of row.cells) {
        if (used.has(col) || (cell.kind !== 'text' && cell.kind !== 'number')) continue
        const label = foldLabel(cell.text)
        if (spec.labels.some((l) => (spec.prefix ? label.startsWith(l) : label === l))) {
          cols[spec.key] = col
          used.add(col)
          break
        }
      }
    }
    if (Object.keys(cols).length >= 2) return { cols, headerRow: row.n }
  }
  return null
}
