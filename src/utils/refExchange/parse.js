// Обмен справочников: чтение книги — байты → строки с разобранными значениями (без запросов к серверу и без React).
// Заголовки — по именам, в любом порядке; лишний столбец — ошибка «неизвестный столбец» с ближайшим именем; пустые строки
// пропускаются; числа — parseNum («18 450,00»), даты — ДД.ММ.ГГГГ, число дня Excel или ГГГГ-ММ-ДД; дата из будущего — ошибка
// только у столбцов с noFuture («Дата расценки»: не позже завтрашнего дня по Москве, как у сервера); текст обрезается по краям. Ошибки строк — с номером строки Excel.
// Что строка значит для базы (новая, изменится, ссылки на записи портала) — plan.js.
import { parseNum } from '../supplierDoc.js'
import { gridFromSheet, readWorkbookBytes } from '../supplierDocRead.js'
import { parseRateDate } from '../supplyRegistryImport.js'
import { moscowToday, normalizeDocUrl } from '../kpRegistrySources.js'
import {
  cellString, editDistance, emptyToNull, groupInt, headerKey, normMultiline, normText, roundScale, ruDay, withinScale,
} from './normalize.js'
import {
  FILE_MARK, REF_ROWS_MAX, REPORT_HEADERS, RULES_SHEET, isValidCode, schemaOf,
} from './schemas.js'

export const REF_ACCEPT = '.xlsx,.xlsm,.xls,.ods,.csv'

export const PARSE_ERROR_TEXT = {
  broken: 'Файл не читается — это точно книга Excel (.xlsx) или CSV?',
  no_sheet: 'В книге нет листа с данными.',
  no_header: 'В книге нет строки заголовков: первая строка листа должна содержать названия столбцов.',
  headers: 'Заголовки столбцов не подходят к этому справочнику.',
  empty: 'В таблице нет строк с данными.',
  too_many: `Слишком много строк — не больше ${groupInt(REF_ROWS_MAX)}. Разделите файл.`,
  merged: 'В книге есть объединённые ячейки — разъедините их (в Excel: «Главная» → «Объединить и поместить в центр» → «Отменить объединение ячеек»).',
}
const failure = (code, extra = {}) => ({ ok: false, error: { code, message: PARSE_ERROR_TEXT[code] }, ...extra })

const lowRu = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е')
const DOC_FILE_KEY = lowRu(FILE_MARK)
const WEB_LINK_RE = /^https?:\/\/\S+$/i

// Ставка НДС из ячейки: '' / «не указан» — не указана, «Без НДС» — освобождение, число (с % или без) — ставка 0…100.
export function parseVat(text) {
  const t = lowRu(text).trim()
  if (!t || t === 'не указан' || t === 'не указана' || t === '-' || t === '—') return { value: { rate: null, exempt: false } }
  if (/^без\s*ндс$/.test(t)) return { value: { rate: null, exempt: true } }
  const n = parseNum(t.replace(/^ндс\s*/, ''))
  if (n == null) return { error: `ставка НДС — число (22, 7, 5, 0) или «Без НДС»: «${text}»` }
  if (n < 0 || n > 100) return { error: 'ставка НДС — от 0 до 100 %' }
  if (!withinScale(n, 2)) return { error: 'ставка НДС — не больше 2 знаков после запятой' }
  return { value: { rate: roundScale(n, 2), exempt: false } }
}

const fmtBound = groupInt

// Следующий день 'ГГГГ-ММ-ДД' (граница «не из будущего»: сервер пускает дату не позже завтрашнего дня по Москве).
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)

// Одна ячейка → { text, value, error }. text — нормализованный текст ячейки (для сравнения с тем, что пишет выгрузка);
// value — разобранное значение (пусто — null); error — что не так (строкой).
export function parseCell(kind, col, raw, ctx = {}) {
  const text = col.type === 'longtext' ? normMultiline(cellString(raw)) : normText(cellString(raw))
  const out = { text, value: null }
  const fail = (message) => ({ ...out, error: message })
  const empty = text === ''
  if (empty && col.type !== 'vat') {
    if (col.required) return fail('обязательное поле — ячейка пуста')
    return out
  }
  switch (col.type) {
    case 'code': {
      const code = text.toLowerCase()
      if (!isValidCode(kind, code)) return fail('запись с таким кодом не найдена: это не код из выгрузки (у новой записи оставьте ячейку пустой)')
      return { text, value: code }
    }
    case 'text':
    case 'longtext':
    case 'ref':
      if (col.max && text.length > col.max) return fail(`длиннее ${fmtBound(col.max)} знаков (в ячейке ${fmtBound(text.length)})`)
      return { text, value: text }
    case 'url':
      if (!WEB_LINK_RE.test(text)) return fail('нужна ссылка вида https://…')
      if (col.max && text.length > col.max) return fail(`ссылка длиннее ${fmtBound(col.max)} знаков`)
      return { text, value: text }
    case 'enum': {
      const key = lowRu(text)
      const hit = col.values.find((v) => [v.label, v.value, ...(v.aliases || [])].some((s) => lowRu(s) === key))
      if (!hit) return fail(`допустимо: ${col.values.map((v) => v.label).join(', ')} (в ячейке «${text}»)`)
      return { text, value: hit.value }
    }
    case 'number': {
      const n = parseNum(typeof raw === 'number' ? raw : text)
      if (n == null) return fail(`не число: «${text}»`)
      if (col.gt != null && !(n > col.gt)) return fail(`должно быть больше ${fmtBound(col.gt)}`)
      if (col.gte != null && !(n >= col.gte)) return fail(`должно быть не меньше ${fmtBound(col.gte)}`)
      if (col.lt != null && !(n < col.lt)) return fail(`должно быть меньше ${fmtBound(col.lt)}`)
      if (col.lte != null && !(n <= col.lte)) return fail(`должно быть не больше ${fmtBound(col.lte)}`)
      if (col.scale != null && !withinScale(n, col.scale)) return fail(`не больше ${col.scale} знаков после запятой: «${text}»`)
      return { text, value: col.scale != null ? roundScale(n, col.scale) : n }
    }
    case 'date': {
      const day = parseRateDate(typeof raw === 'number' ? raw : text)
      if (day == null) return fail(`дата не распознана: «${text}» (нужна ДД.ММ.ГГГГ)`)
      // Пределы — как у сервера (osp_private.rx_spec): «Дата расценки» не позже завтрашнего дня по Москве, у цен СУ-10 — не раньше
      // 01.01.2000; у прочих дат (плановые даты объекта) пределов нет.
      if (col.minDay && day < col.minDay) return fail(`дата раньше ${ruDay(col.minDay)}`)
      if (col.noFuture && ctx.today && day > nextDay(ctx.today)) return fail('дата из будущего (позже завтрашнего дня)')
      return { text, value: day }
    }
    case 'inn':
    case 'kpp': {
      const digits = text.replace(/[\s-]/g, '')
      if (!/^\d+$/.test(digits) || !col.digits.includes(digits.length)) {
        const hint = /^\d+$/.test(digits) && col.digits.some((d) => d - digits.length === 1) && typeof raw === 'number'
          ? ' (Excel мог отбросить ведущий ноль: задайте ячейке текстовый формат)' : ''
        return fail(`${col.type === 'inn' ? 'ИНН' : 'КПП'} — ${col.digits.join(' или ')} цифр: «${text}»${hint}`)
      }
      return { text, value: digits }
    }
    case 'innHelper': {
      const digits = text.replace(/\D/g, '')
      return { text, value: digits || null }
    }
    case 'list': {
      const seen = new Set()
      const items = []
      for (const part of text.split(/[,;]/)) {
        const item = normText(part)
        if (!item || seen.has(lowRu(item))) continue
        seen.add(lowRu(item))
        items.push(item)
      }
      // Сервер хранит виды работ одной строкой через запятую: длина — по ней.
      const joined = items.join(', ')
      if (col.max && joined.length > col.max) return fail(`длиннее ${fmtBound(col.max)} знаков (в ячейке ${fmtBound(joined.length)})`)
      return { text, value: items.length ? items : null }
    }
    case 'vat': {
      const res = parseVat(text)
      return res.error ? fail(res.error) : { text, value: res.value }
    }
    case 'doc': {
      if (lowRu(text) === DOC_FILE_KEY) return { text, value: FILE_MARK }
      const link = normalizeDocUrl(text)
      if (link.error) return fail(link.error)
      return { text, value: link.url }
    }
    default:
      return { text, value: emptyToNull(text) }
  }
}

// ── Заголовки ─────────────────────────────────────────────────────────────────────────────────────────
function headerLookup(schema) {
  const map = new Map()
  const names = []
  for (const col of schema.columns) {
    for (const name of [col.header, ...(col.aliases || [])]) {
      map.set(headerKey(name), col)
      names.push({ key: headerKey(name), header: col.header })
    }
  }
  return { map, names }
}

// Ближайшее имя столбца справочника (по расстоянию между ключами); далеко — нет подсказки.
function nearestHeader(names, key) {
  let best = null
  for (const n of names) {
    const d = editDistance(key, n.key)
    if (!best || d < best.d) best = { d, header: n.header, len: Math.max(key.length, n.key.length) }
  }
  return best && best.d / best.len <= 0.5 ? best.header : null
}

const SERVICE_KEYS = new Set([headerKey(REPORT_HEADERS.status), headerKey(REPORT_HEADERS.reason)])

// ── Строки ────────────────────────────────────────────────────────────────────────────────────────────
function parseRow(kind, columns, cells, rowNo, ctx) {
  const row = { rowNo, code: null, cells: {}, raws: {}, values: {}, errors: [], example: false }
  for (const { col, index } of columns) {
    const raw = cells[index]
    const res = parseCell(kind, col, raw, ctx)
    row.cells[col.key] = res.text
    row.raws[col.key] = raw === undefined ? '' : raw
    row.values[col.key] = res.value
    if (res.error) row.errors.push({ key: col.key, header: col.header, message: res.error })
  }
  row.code = row.values.code ?? null
  return row
}

const isBlankCell = (v) => v == null || (typeof v === 'string' ? normText(v) === '' : false)

// Строки-примеры шаблона: разобрав те же примеры тем же кодом, находим строки файла, которые им равны (все столбцы файла).
function exampleRows(kind, columns, ctx) {
  const schema = schemaOf(kind)
  return schema.examples.map((ex) => {
    const cells = []
    for (const { col, index } of columns) cells[index] = col.key === 'code' ? '' : (ex[col.key] ?? '')
    return parseRow(kind, columns, cells, 0, { ...ctx, today: null })
  })
}
function isExampleRow(row, examples, columns) {
  return examples.some((ex) => columns.every(({ col }) => JSON.stringify(row.values[col.key]) === JSON.stringify(ex.values[col.key])))
}

// Сетка листа → { ok, rows, columns, present, total, headerRow, sheetName? } | { ok: false, error, headerErrors? }.
// opts.today — 'ГГГГ-ММ-ДД' по Москве (граница «из будущего»; по умолчанию — сегодня).
export function parseRefGrid(kind, grid, opts = {}) {
  const schema = schemaOf(kind)
  const ctx = { today: opts.today || moscowToday() }
  const rowsTotal = grid.length
  let headerAt = -1
  for (let r = 0; r < rowsTotal; r++) {
    if ((grid[r] || []).some((v) => !isBlankCell(v))) { headerAt = r; break }
  }
  if (headerAt < 0) return failure('no_header')
  const headerCells = grid[headerAt] || []
  const { map, names } = headerLookup(schema)
  const headerErrors = []
  const columns = []
  const usedKeys = new Map()
  const dataRows = []
  for (let r = headerAt + 1; r < rowsTotal; r++) {
    const cells = grid[r] || []
    if (cells.some((v) => !isBlankCell(v))) dataRows.push(r)
  }
  const width = headerCells.length
  for (let c = 0; c < width; c++) {
    const header = normText(cellString(headerCells[c]))
    const key = headerKey(header)
    if (!header) {
      const used = dataRows.find((r) => !isBlankCell((grid[r] || [])[c]))
      if (used != null) headerErrors.push({ index: c, header: '', message: `столбец без названия: в строке ${used + 1} есть значения` })
      continue
    }
    if (SERVICE_KEYS.has(key)) continue
    const col = map.get(key)
    if (!col) {
      const near = nearestHeader(names, key)
      headerErrors.push({
        index: c, header, suggestion: near,
        message: `неизвестный столбец «${header}»${near ? ` — возможно, «${near}»` : ''}`,
      })
      continue
    }
    if (usedKeys.has(col.key)) {
      headerErrors.push({ index: c, header, message: `столбец «${col.header}» встречается дважды` })
      continue
    }
    usedKeys.set(col.key, c)
    columns.push({ col, index: c, fileHeader: header })
  }
  for (const col of schema.columns) {
    if ((col.required || col.key === 'code') && !usedKeys.has(col.key)) {
      headerErrors.push({
        index: -1, header: col.header,
        message: col.key === 'code'
          ? `нет столбца «${col.header}» (у новых записей оставьте его пустым)`
          : `нет обязательного столбца «${col.header}»`,
      })
    }
  }
  if (headerErrors.length) {
    return failure('headers', { headerErrors, message: headerErrors.map((e) => e.message).join('; ') })
  }
  if (!dataRows.length) return failure('empty')
  if (dataRows.length > REF_ROWS_MAX) return failure('too_many', { count: dataRows.length })

  const examples = exampleRows(kind, columns, ctx)
  const rows = []
  for (const r of dataRows) {
    const row = parseRow(kind, columns, grid[r] || [], r + 1, ctx)
    if (!row.code && isExampleRow(row, examples, columns.filter(({ col }) => col.key !== 'code'))) {
      row.example = true
      row.errors.push({ key: null, header: '', message: 'строка-пример из шаблона — удалите её' })
    }
    rows.push(row)
  }
  return {
    ok: true,
    kind,
    headerRow: headerAt + 1,
    columns: columns.map(({ col, index, fileHeader }) => ({ key: col.key, header: col.header, fileHeader, index })),
    present: columns.map(({ col }) => col.key),
    rows,
    total: rows.length,
    errorRows: rows.filter((x) => x.errors.length).length,
  }
}

// Книга → лист с данными: лист с именем справочника, иначе первый видимый лист, кроме «Правила».
export function pickDataSheet(wb, sheetName) {
  const names = wb.SheetNames || []
  const hidden = wb.Workbook?.Sheets || []
  const visible = names.filter((_, i) => !hidden[i]?.Hidden)
  const pool = visible.length ? visible : names
  const wanted = lowRu(sheetName)
  return pool.find((n) => lowRu(n) === wanted) || pool.find((n) => lowRu(n) !== lowRu(RULES_SHEET)) || null
}

// Байты файла → { ok, … } | { ok: false, error: { code, message }, headerErrors? }.
// XLSX — библиотека xlsx (подгружается вызывающим: модуль не тянет её сам).
export function parseRefWorkbook(XLSX, bytes, fileName, kind, opts = {}) {
  const schema = schemaOf(kind)
  let wb
  try {
    wb = readWorkbookBytes(XLSX, bytes, fileName)
  } catch {
    return failure('broken')
  }
  const sheet = pickDataSheet(wb, schema.sheetName)
  if (!sheet) return failure('no_sheet')
  const ws = wb.Sheets[sheet]
  const grid = gridFromSheet(XLSX, ws)
  // Объединённые ячейки ниже строки заголовков сдвигают значения (библиотека оставляет их только в левой верхней ячейке):
  // такую книгу не читаем, чтобы не потерять данные молча.
  const headerAt = grid.findIndex((row) => (row || []).some((v) => !isBlankCell(v)))
  const merged = headerAt < 0 ? [] : (ws['!merges'] || []).filter((m) => m.e.r > headerAt)
  if (merged.length) {
    const ranges = merged.slice(0, 5).map((m) => XLSX.utils.encode_range(m))
    return {
      ...failure('merged'), ranges, count: merged.length, sheetName: sheet,
      error: { code: 'merged', message: `${PARSE_ERROR_TEXT.merged} Диапазоны: ${ranges.join(', ')}${merged.length > ranges.length ? ` и ещё ${merged.length - ranges.length}` : ''}.` },
    }
  }
  const res = parseRefGrid(kind, grid, opts)
  return { ...res, sheetName: sheet }
}

// Сообщение об отказе чтения — одной строкой (окно показывает его над таблицей).
export const parseFailureText = (res) => (res.error.code === 'headers' && res.headerErrors?.length
  ? `${res.error.message} ${res.headerErrors.map((e) => `${e.message[0].toUpperCase()}${e.message.slice(1)}.`).join(' ')}`
  : res.error.message)
