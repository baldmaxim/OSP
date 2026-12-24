// Общие средства разбора детальной выгрузки «Контур.Фокус» по одной компании (company.js, companySheets.js): чтение листа в таблицу,
// значения ячеек (текст, число, дата словами и числом Excel, период «дек. 2021»), сборщик предупреждений и пределы списков.
// Предупреждения не содержат значений ячеек: только название поля/листа и номер строки — в details они попадают в выдачу.
import { FocusParseError } from './errors.js'
import { columnIndex } from './fields.js'
import { ALL_COLUMNS, readHyperlinkTargets, scanSheet } from './ooxml.js'
import {
  INVALID, cleanText, dateString, daysIn, decimalOf, formatDecimal, moneyValue, normalizeLabel, parseDecimal, roundSignificant, serialToDate,
} from './values.js'

// Столбцы правее листам детальной выгрузки не нужны (в «Финансах» образца — до AX = 50). Отброшенные непустые видны в grid.droppedColumns.
const MAX_COLUMN = 256

// ── Таблица листа ───────────────────────────────────────────────────────────────────────────────────────
// Лист целиком: строки по возрастанию номера, в строке — только непустые ячейки (Map столбец → ячейка). Удерживаемые ячейки всех листов
// делят бюджет (budget.left): больше — cells_limit, чтобы сторонний файл не занял память сотнями тысяч ячеек.
// links: true — дополнительно собрать внешние гиперссылки листа; grid.linkAt(строка, столбец) → адрес или null.
// grid.droppedColumns — номер самого правого непустого столбца за пределом MAX_COLUMN (0 — всё прочитано).
const MAX_HYPERLINKS = 1000
const RANGE = /^([A-Z]{1,3})(\d{1,7})(?::([A-Z]{1,3})(\d{1,7}))?$/
export async function readGrid(zip, part, { limits, sst, budget, links = false }) {
  const rows = []
  let droppedColumns = 0
  const take = (rowNumber, cells) => {
    const kept = new Map()
    for (const [col, cell] of cells) {
      if (cell.kind === 'empty') continue
      if (col > MAX_COLUMN) { droppedColumns = Math.max(droppedColumns, col); continue }
      if (--budget.left < 0) throw new FocusParseError('cells_limit', 'в детальной выгрузке больше заполненных ячеек, чем допускает предел')
      kept.set(col, cell)
    }
    if (kept.size) rows.push({ n: rowNumber, cells: kept })
  }
  const hyperlinks = []
  const scanned = await scanSheet(zip, part, {
    limits,
    sst,
    onHeader(headerCells) { take(1, headerCells); return { wanted: ALL_COLUMNS } },
    onRow: take,
    onHyperlink: links
      ? (ref, rid) => {
        const m = RANGE.exec(ref)
        if (!m || hyperlinks.length >= MAX_HYPERLINKS) return
        hyperlinks.push({ c1: columnIndex(m[1]), r1: Number(m[2]), c2: columnIndex(m[3] ?? m[1]), r2: Number(m[4] ?? m[2]), rid })
      }
      : null,
  })
  const targets = hyperlinks.length ? await readHyperlinkTargets(zip, part, limits) : new Map()
  const linkAt = (row, col) => {
    const found = hyperlinks.find((h) => row >= h.r1 && row <= h.r2 && col >= h.c1 && col <= h.c2 && targets.has(h.rid))
    return found ? targets.get(found.rid) : null
  }
  return { rows, sheetRows: scanned.rows, cells: scanned.cells, linkAt, droppedColumns }
}

// ── Предупреждения и пределы ────────────────────────────────────────────────────────────────────────────
// Одинаковые предупреждения склеиваются («… (×3)»); число различных ограничено пределом warnings, остальные считаются в truncated.
// Усечённые строки считаются в truncated.strings (строка одной ячейки — один раз: textOf и linesOf запоминают результат по ячейке).
export function createCtx({ limits, date1904 }) {
  const counts = new Map()
  const truncated = {}
  return {
    limits,
    date1904,
    truncated,
    texts: new WeakMap(), // ячейка → { short, long, lines }
    warn(text) { counts.set(text, (counts.get(text) ?? 0) + 1) },
    // Строка ≤ max знаков целиком, иначе начало и отметка об усечении.
    clip(s, max = limits.stringChars) {
      if (s.length <= max) return s
      const cut = sliceChars(s, max)
      if (cut !== s) truncated.strings = (truncated.strings ?? 0) + 1
      return cut
    },
    // Список ≤ предела целиком, иначе первые limit элементов и запись об исходной длине.
    cap(list, limit, key) {
      if (list.length <= limit) return list
      truncated[key] = Math.max(truncated[key] ?? 0, list.length)
      return list.slice(0, limit)
    },
    warnings() {
      const all = [...counts].map(([text, n]) => (n > 1 ? `${text} (×${n})` : text))
      return this.cap(all, limits.warnings, 'warnings')
    },
  }
}

// ── Значения ячеек ──────────────────────────────────────────────────────────────────────────────────────
// Подпись для сравнения: регистр, «ё», пробелы, латинские буквы-двойники кириллицы («Статуc» с латинской c), хвостовые «:» и пробелы.
// Подписи полей и заголовки столбцов короткие: сравнивается только начало ячейки, а хвост снимается циклом с конца (выражение
// «[\s:]+$» на длинной серии двоеточий перебирало бы её квадратично).
const LATIN_TO_CYR = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' }
const LABEL_MAX_CHARS = 300
export function foldLabel(s) {
  const label = normalizeLabel(String(s ?? '').trim().slice(0, LABEL_MAX_CHARS))
    .replace(/[a-z]/g, (ch) => LATIN_TO_CYR[ch] ?? ch)
  let end = label.length
  while (end > 0 && (label[end - 1] === ':' || label[end - 1] === ' ')) end--
  return label.slice(0, end)
}

export const sliceChars = (s, n) => ([...s].length > n ? [...s].slice(0, n).join('').trim() : s)

// Прочерк в ячейке даты или числа — «нет значения», а не нераспознанный текст.
export const NO_VALUE = new Set(['-', '—', '–'])

// Текст ячейки без усечения: чистый однострочный/многострочный текст или null (пусто, формула, ошибка, логическое).
export function rawTextOf(cell) {
  if (!cell || (cell.kind !== 'text' && cell.kind !== 'number')) return null
  return cleanText(cell.text)
}

function memo(cell, ctx, key, make) {
  let entry = ctx.texts.get(cell)
  if (!entry) { entry = {}; ctx.texts.set(cell, entry) }
  if (!(key in entry)) entry[key] = make()
  return entry[key]
}

// Обычная строка значения (≤ stringChars знаков).
export function textOf(cell, ctx) {
  if (!cell) return null
  return memo(cell, ctx, 'short', () => {
    const t = rawTextOf(cell)
    return t === null ? null : ctx.clip(t)
  })
}

// Длинный текст с переносами строк (≤ longChars знаков).
export function longTextOf(cell, ctx) {
  if (!cell) return null
  return memo(cell, ctx, 'long', () => {
    const t = rawTextOf(cell)
    return t === null ? null : ctx.clip(t, ctx.limits.longChars)
  })
}

export const splitLines = (text) => (text === null ? [] : text.split('\n').map((line) => line.trim()).filter(Boolean))

// Строки текста ячейки (по переводам строки), без пустых; усекается каждая строка отдельно, а не ячейка целиком.
export function linesOf(cell, ctx) {
  if (!cell) return []
  return memo(cell, ctx, 'lines', () => splitLines(rawTextOf(cell)).map((line) => ctx.clip(line)))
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
  // Сначала обрезаются края: выражение с пробелами перед концом строки перебирало бы длинные серии пробелов квадратично.
  const stripped = String(text ?? '').trim().replace(/(?:руб(?:\.|лей|ля)?|р\.)$/i, '').trim()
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

// Запас под ключ reportDate, который применение дописывает в часть компании (`"reportDate": "ГГГГ-ММ-ДД", `).
export const REPORT_DATE_SLACK = 40
// ── Укладывание части компании в предел (контракт v2 §4 и правки по судейству) ──────────────────────────
// Одна функция для разбора (company.js) и слияния с прежней частью (reconcile.js). Пока часть больше max байт jsonb::text, по очереди:
//   1) у самых старых дел (без даты — в первую очередь) убираются инстанции и аннотации (truncated.caseTexts — число дел без текстов;
//      already — убранные раньше, в прежней части);
//   2) самые длинные тексты листов укорачиваются до общей длины, не меньше textFloor знаков (truncated.strings; stringsBase — число
//      усечённых до этого шага, чтобы повторное слияние того же файла не накапливало счёт);
//   3) убираются сами самые старые дела (truncated['arbitration.<роль>'] = исходное число дел роли; дела роли идут от новых к старым);
//   4) только при trimLists — с конца укорачиваются самые объёмные списки (truncated.<ключ> = исходная длина).
// details меняется на месте. → итоговый размер (без trimLists может остаться больше max — ошибку файла решает разбор).
// Записи truncated входят в размер заранее (с запасом по числу): уложенная часть не укорачивается повторно, когда к ней подмешивают тот же
// файл (reconcile.js).
const CASE_TEXT_KEYS = ['instances', 'annotation']
const CASE_TEXTS_SLACK = 64
const CASE_DROP_SLACK = 128
const UNCUT_KEYS = new Set(['sourceUrl']) // обрезанный адрес ведёт не туда
const AXIS_KEYS = new Set(['years', 'periods']) // оси таблиц: с конца у них — самые новые значения
export function fitDetails(details, max, { already = 0, stringsBase = details.truncated?.strings ?? 0, textFloor = 1000, trimLists = false } = {}) {
  let size = jsonbTextBytes(details)
  if (size <= max) return size
  details.truncated ??= {}
  if (details.arbitration) size = dropCaseTexts(details, max, size, already)
  if (size > max) size = shortenTexts(details, max, size, textFloor, stringsBase)
  if (size > max && details.arbitration) size = dropOldCases(details, max, size)
  if (size > max && trimLists) size = trimLongestLists(details, max, size)
  return size
}

function dropCaseTexts(details, max, size, already) {
  const cases = Object.values(details.arbitration).flat()
    .filter((c) => CASE_TEXT_KEYS.some((k) => typeof c[k] === 'string'))
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
  if (!cases.length) return size
  const before = details.truncated.caseTexts
  details.truncated.caseTexts = already + cases.length
  size = jsonbTextBytes(details)
  let dropped = 0
  for (const item of cases) {
    if (size <= max - CASE_TEXTS_SLACK) break
    for (const key of CASE_TEXT_KEYS) {
      if (typeof item[key] !== 'string') continue
      size -= Buffer.byteLength(JSON.stringify(item[key])) - 'null'.length
      item[key] = null
    }
    dropped++
  }
  if (dropped > 0) details.truncated.caseTexts = already + dropped
  else if (before === undefined) delete details.truncated.caseTexts
  else details.truncated.caseTexts = before
  return jsonbTextBytes(details)
}

// Начало строки не длиннее max единиц UTF-16, пара суррогатов не рвётся.
function cutText(s, max) {
  if (s.length <= max) return s
  const code = s.charCodeAt(max - 1)
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max).trimEnd()
}

function shortenTexts(details, max, size, floor, base) {
  const slots = [] // { node, key, bytes } строк длиннее floor
  const walk = (node, key) => {
    const value = node[key]
    if (typeof value === 'string') {
      if (value.length > floor && !UNCUT_KEYS.has(key)) slots.push({ node, key, bytes: Buffer.byteLength(JSON.stringify(value)) })
    } else if (value && typeof value === 'object') {
      for (const child of Object.keys(value)) walk(value, child)
    }
  }
  for (const key of Object.keys(details)) if (key !== 'warnings' && key !== 'truncated') walk(details, key)
  if (!slots.length) return size
  const before = details.truncated.strings ?? 0
  details.truncated.strings = Math.max(before, base + slots.length)
  size = jsonbTextBytes(details)
  // Наибольшая общая длина, при которой часть помещается (двоичный поиск); не помещается и при floor — берётся floor.
  const sizeAt = (cap) => slots.reduce((total, { node, key, bytes }) => (node[key].length <= cap
    ? total
    : total - bytes + Buffer.byteLength(JSON.stringify(cutText(node[key], cap)))), size)
  let low = floor
  let high = slots.reduce((longest, { node, key }) => Math.max(longest, node[key].length), floor)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (sizeAt(middle) <= max) low = middle
    else high = middle - 1
  }
  let shortened = 0
  for (const { node, key } of slots) {
    if (node[key].length <= low) continue
    node[key] = cutText(node[key], low)
    shortened++
  }
  details.truncated.strings = Math.max(before, base + shortened)
  return jsonbTextBytes(details)
}

function dropOldCases(details, max, size) {
  const roles = Object.entries(details.arbitration)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .map(([role, list]) => ({ role, list: [...list], total: list.length }))
  const tailDate = (r) => r.list[r.list.length - 1].date ?? ''
  const marks = new Map(roles.map(({ role }) => [`arbitration.${role}`, details.truncated[`arbitration.${role}`]]))
  for (const { role, total } of roles) details.truncated[`arbitration.${role}`] = Math.max(details.truncated[`arbitration.${role}`] ?? 0, total)
  size = jsonbTextBytes(details)
  while (size > max - CASE_DROP_SLACK) {
    let oldest = null
    for (const r of roles) if (r.list.length > 0 && (oldest === null || tailDate(r) < tailDate(oldest))) oldest = r
    if (oldest === null) break
    size -= jsonbTextBytes(oldest.list.pop()) + 2
  }
  for (const { role, list, total } of roles) {
    const key = `arbitration.${role}`
    if (list.length < total) details.arbitration[role] = list
    else if (marks.get(key) === undefined) delete details.truncated[key]
    else details.truncated[key] = marks.get(key)
  }
  // Убранные дела в счёте «без текстов» больше не участвуют.
  if (details.truncated.caseTexts !== undefined) {
    const without = Object.values(details.arbitration).flat()
      .filter((c) => CASE_TEXT_KEYS.some((k) => c[k] !== undefined) && CASE_TEXT_KEYS.every((k) => (c[k] ?? null) === null)).length
    if (without === 0) delete details.truncated.caseTexts
    else details.truncated.caseTexts = Math.min(details.truncated.caseTexts, without)
  }
  return jsonbTextBytes(details)
}

// Списки части: верхнего уровня и вложенные на один уровень («finance.rows», «contacts.phones»); дела и замечания разбора — не здесь.
function trimLongestLists(details, max, size) {
  const lists = []
  const add = (node, key, name) => {
    const list = node[key]
    if (!Array.isArray(list) || AXIS_KEYS.has(key)) return
    const sizes = list.map((item) => jsonbTextBytes(item) + 2)
    lists.push({ node, key, name, sizes, total: sizes.reduce((a, b) => a + b, 0), length: list.length })
  }
  for (const [key, value] of Object.entries(details)) {
    if (key === 'warnings' || key === 'truncated' || key === 'arbitration') continue
    if (Array.isArray(value)) add(details, key, key)
    else if (value && typeof value === 'object') for (const child of Object.keys(value)) add(value, child, `${key}.${child}`)
  }
  for (;;) {
    let longest = null
    while (size > max) {
      longest = lists.reduce((best, l) => (l.total > (best?.total ?? 0) ? l : best), null)
      if (!longest) break
      const itemSize = longest.sizes.pop()
      longest.total -= itemSize
      size -= itemSize
      longest.node[longest.key] = longest.node[longest.key].slice(0, -1)
      if (details.truncated[longest.name] === undefined) size += Buffer.byteLength(`, ${JSON.stringify(longest.name)}: ${longest.length}`)
      details.truncated[longest.name] = Math.max(details.truncated[longest.name] ?? 0, longest.length)
    }
    size = jsonbTextBytes(details) // оценка выше расходится с точным размером на разделители
    if (size <= max || !lists.some((l) => l.total > 0)) return size
  }
}

// Столбцы листа-списка по заголовкам строки: specs — [{ key, labels, prefix }]; заголовок сворачивается foldLabel. Сначала каждому ключу
// достаётся столбец с точно таким заголовком, затем оставшимся ключам с prefix — по началу (иначе «Дата обновления» левее «Даты» стала бы
// датой дела); столбец достаётся одному ключу. → { cols: { key → столбец }, headerRow: номер строки } или null, если нет ни одного заголовка.
export function findColumns(grid, specs, { maxRow = 15 } = {}) {
  for (const row of grid.rows) {
    if (row.n > maxRow) break
    const labels = [...row.cells] // подпись ячейки считается один раз
      .filter(([, cell]) => cell.kind === 'text' || cell.kind === 'number')
      .map(([col, cell]) => [col, foldLabel(cell.text)])
    const cols = {}
    const used = new Set()
    const take = (spec, fits) => {
      if (cols[spec.key] !== undefined) return
      const found = labels.find(([col, label]) => !used.has(col) && spec.labels.some((l) => fits(label, l)))
      if (!found) return
      cols[spec.key] = found[0]
      used.add(found[0])
    }
    for (const spec of specs) take(spec, (label, l) => label === l)
    for (const spec of specs) if (spec.prefix) take(spec, (label, l) => label.startsWith(l))
    if (Object.keys(cols).length >= 2) return { cols, headerRow: row.n }
  }
  return null
}

// ── Участники дела ──────────────────────────────────────────────────────────────────────────────────────
// Ячейка «Истцы»/«Ответчики»/…: по участнику на строку, «Название (ИНН, ОГРН)», у физлиц — «ФИО (ИНН)». Строка другого вида не
// теряется: она целиком становится названием.
const PARTY_PARENS = /^(.*\S)\s*\(([^()]*)\)\s*[,;]?$/
const PARTY_ID = /^(?:(?:ИНН|ОГРН(?:ИП)?)\s*(?::\s*)?)?(\d{10}|\d{12}|\d{13}|\d{15})$/i
const PARTY_NO_ID = /^(?:(?:ИНН|ОГРН(?:ИП)?)\s*(?::\s*)?)?[-—–]?$/i

export function parsePartyLine(line) {
  const m = PARTY_PARENS.exec(line)
  if (m) {
    let inn = null
    let ogrn = null
    const ok = m[2].split(',').map((p) => p.trim()).every((part) => {
      if (PARTY_NO_ID.test(part)) return true
      const id = PARTY_ID.exec(part)?.[1]
      if (!id) return false
      if (id.length <= 12) { if (inn !== null) return false; inn = id } else { if (ogrn !== null) return false; ogrn = id }
      return true
    })
    if (ok && (inn !== null || ogrn !== null)) return { name: m[1], inn, ogrn }
  }
  return { name: line, inn: null, ogrn: null }
}

export function parseCaseParties(cell, ctx) {
  const parties = splitLines(rawTextOf(cell)).map((line) => {
    const p = parsePartyLine(line)
    return { name: ctx.clip(p.name), inn: p.inn, ogrn: p.ogrn }
  })
  return ctx.cap(parties, ctx.limits.parties, 'arbitration.parties')
}

// ── Связи и адреса реестра ──────────────────────────────────────────────────────────────────────────────
// Пробелы в этих ячейках бывают неразрывными («10\u00a0000 руб.») и идут подряд: для разбора серия любых пробельных знаков внутри строки —
// один обычный пробел (и регулярные выражения ниже не перебирают длинные серии повторно).
export const plainSpaces = (s) => s.replace(/[^\S\n]+/g, ' ')

const DMY_SOURCE = '(\\d{1,2}\\.\\d{1,2}\\.\\d{4})'
const FIRST_RECORD_SOURCE = `первая запись\\s*(?::\\s*)?${DMY_SOURCE}`
const SEG_DATE_FIRST = new RegExp(`^(?:с\\s+)?${DMY_SOURCE}?\\s*\\(\\s*${FIRST_RECORD_SOURCE}\\s*\\)$`, 'i')
const SEG_FIRST = new RegExp(`^${FIRST_RECORD_SOURCE}$`, 'i')
const SEG_DATE = new RegExp(`^(?:с\\s+)?${DMY_SOURCE}$`, 'i')
const SEG_INN = /^ИНН\s*(?::\s*)?(\d{10}|\d{12})$/i
const SEG_OGRN = /^ОГРН(?:ИП)?\s*(?::\s*)?(\d{13}|\d{15})$/i
const SEG_SHARE = /^(?:доля\s*(?::\s*)?)?~?\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/i
const SEG_AMOUNT = /^(\d{1,3}(?: \d{3})+|\d+)([.,]\d+)?\s*(?:руб\.?|₽|р\.)$/i

function isoOfDmy(text) {
  const [d, m, y] = text.split('.').map(Number)
  const r = dateString(y, m, d)
  return r === INVALID ? null : r
}

// Один фрагмент строки сведений о связи («~99,9%», «10 000 руб.», «01.02.2020 (первая запись 03.04.2018)», «ОГРН …»): записывается в
// item, если распознан и место свободно. false — фрагмент не принят (уйдёт в note).
function readSegment(item, segment) {
  const set = (values) => {
    if (Object.keys(values).some((k) => item[k] !== null || values[k] === null)) return false
    Object.assign(item, values)
    return true
  }
  let m
  if ((m = SEG_INN.exec(segment))) return set({ inn: m[1] })
  if ((m = SEG_OGRN.exec(segment))) return set({ ogrn: m[1] })
  if ((m = SEG_SHARE.exec(segment))) {
    const share = Number(m[1].replace(',', '.'))
    return share <= 100 && set({ sharePercent: share })
  }
  if ((m = SEG_AMOUNT.exec(segment))) return set({ amountRub: numberOf({ kind: 'text', text: `${m[1]}${m[2] ?? ''}` }) })
  if ((m = SEG_DATE_FIRST.exec(segment))) {
    return set({ ...(m[1] ? { since: isoOfDmy(m[1]) } : {}), firstRecordAt: isoOfDmy(m[2]) })
  }
  if ((m = SEG_FIRST.exec(segment))) return set({ firstRecordAt: isoOfDmy(m[1]) })
  if ((m = SEG_DATE.exec(segment))) return set({ since: isoOfDmy(m[1]) })
  return false
}

const SEGMENT_SPLIT = /\s*;\s*|,(?=\s)/

// Строка сведений → нераспознанный остаток (строка целиком, если не распознано ничего) или null.
function readDetailLine(item, line) {
  const segments = line.split(SEGMENT_SPLIT).map((x) => x.trim()).filter(Boolean)
  const rest = segments.filter((segment) => !readSegment(item, segment))
  if (!rest.length) return null
  return rest.length === segments.length ? line : rest.join(', ')
}

// Есть ли в строке ИНН или ОГРН с подписью.
const HAS_ID = /(?:^|[\s,;])(?:ИНН|ОГРН(?:ИП)?)\s*(?::\s*)?\d{10,15}(?!\d)/i
// «Название, ИНН …»: название — до первой подписи реквизита.
const NAMED_ID = /^(.*?\S)(?:\s*[,;]\s*|\s+)(?=(?:ИНН|ОГРН(?:ИП)?)\s*(?::\s*)?\d{10,15}(?!\d))/i

const blankRelation = () => ({ inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null })
// Распознаётся ли в строке хоть что-то из сведений о связи (реквизит, доля, сумма, дата).
const hasInfo = (line) => HAS_ID.test(line) || line.split(SEGMENT_SPLIT).some((segment) => readSegment(blankRelation(), segment.trim()))

function relationItem(group, lines) {
  const item = { group, name: lines[0], ...blankRelation(), note: null }
  const notes = []
  const named = NAMED_ID.exec(lines[0])
  if (named) {
    item.name = named[1]
    const rest = readDetailLine(item, lines[0].slice(named[0].length))
    if (rest !== null) notes.push(rest)
  }
  for (const line of lines.slice(1)) {
    const rest = readDetailLine(item, line)
    if (rest !== null) notes.push(rest)
  }
  item.note = notes.length ? notes.join('\n') : null
  return item
}

// Блок, где ни одна строка не распознана как сведения (перечень названий без реквизитов), — по записи на строку: склеенное название
// пришлось бы обрезать.
function relationItems(group, lines) {
  return lines.length > 1 && !lines.some(hasInfo) ? lines.map((line) => relationItem(group, [line])) : [relationItem(group, lines)]
}

// Ячейка связей: блоки разделены пустой строкой; строка, оканчивающаяся «:», перед блоком — заголовок группы для следующих блоков; первая
// строка блока — «Название, ИНН …», дальше — доля, сумма, дата и «первая запись» (любой части может не быть). Ни одна строка не теряется.
export function parseRelations(text, ctx) {
  if (text === null) return []
  const out = []
  let group = null
  let header = null // заголовок группы, за которым ещё не было элементов
  const flush = () => {
    if (header !== null) out.push(relationItem(null, [header]))
    header = null
  }
  for (const block of plainSpaces(text).split(/\n\s*\n/)) {
    let lines = splitLines(block)
    while (lines.length && lines[0].endsWith(':') && !HAS_ID.test(lines[0])) {
      flush()
      header = lines[0]
      group = lines[0].slice(0, -1).trim() || null
      lines = lines.slice(1)
    }
    if (!lines.length) continue
    header = null
    // Несколько участников без пустой строки между ними: новый начинается со строки «Название, ИНН …», когда реквизит уже был
    // или накопленные строки — одни названия.
    let chunk = []
    for (const line of lines) {
      const named = NAMED_ID.exec(line)
      if (chunk.length && named && !hasInfo(named[1]) && (chunk.some((l) => HAS_ID.test(l)) || !chunk.some(hasInfo))) {
        out.push(...relationItems(group, chunk))
        chunk = []
      }
      chunk.push(line)
    }
    out.push(...relationItems(group, chunk))
  }
  flush()
  return out.map((item) => ({
    ...item,
    group: item.group === null ? null : ctx.clip(item.group),
    name: ctx.clip(item.name, ctx.limits.longChars),
    note: item.note === null ? null : ctx.clip(item.note, ctx.limits.longChars),
  }))
}

// Даты в конце строки адреса: «…, 01.02.2020 (первая запись 03.04.2018)», «…, 01.02.2020»; строка может состоять из них одних.
const TAIL_DATE_FIRST = new RegExp(`(?:^|\\s*[,;]\\s*|\\s+)(?:с\\s+)?${DMY_SOURCE}?\\s*\\(\\s*${FIRST_RECORD_SOURCE}\\s*\\)$`, 'i')
const TAIL_DATE = new RegExp(`(?:^|\\s*[,;]\\s*)(?:с\\s+)?${DMY_SOURCE}$`, 'i')

function splitAddressLine(line) {
  const both = TAIL_DATE_FIRST.exec(line)
  const m = both ?? TAIL_DATE.exec(line)
  if (!m) return { head: line, since: null, firstRecordAt: null }
  const since = m[1] ? isoOfDmy(m[1]) : null
  const firstRecordAt = both ? isoOfDmy(m[2]) : null
  // Несуществующая дата — строка остаётся как есть.
  if ((m[1] && since === null) || (both && firstRecordAt === null)) return { head: line, since: null, firstRecordAt: null }
  return { head: line.slice(0, m.index).trim(), since, firstRecordAt }
}

// Ячейка адресов → [{ address, since, firstRecordAt }]: строка с адресом начинает запись, строка из одних дат относится к предыдущей.
export function parseAddresses(text, ctx) {
  const out = []
  for (const line of splitLines(text === null ? null : plainSpaces(text))) {
    const d = splitAddressLine(line)
    const last = out[out.length - 1]
    if (d.head !== '') out.push({ address: d.head, since: d.since, firstRecordAt: d.firstRecordAt })
    else if (last && last.since === null && last.firstRecordAt === null) Object.assign(last, { since: d.since, firstRecordAt: d.firstRecordAt })
    else out.push({ address: line, since: null, firstRecordAt: null })
  }
  return out.map((a) => ({ ...a, address: ctx.clip(a.address, ctx.limits.longChars) }))
}

// Адрес внешней гиперссылки, который можно показать: только https, без пробелов и управляющих знаков, без учётных данных, ≤ 2000 знаков.
const MAX_URL_CHARS = 2000
export function httpsUrl(target) {
  if (typeof target !== 'string' || target.length > MAX_URL_CHARS || /[\s\p{Cc}\p{Cf}]/u.test(target) || !target.isWellFormed()) return null
  let url
  try { url = new URL(target) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > MAX_URL_CHARS) return null
  return url.href
}
