// Загрузка КС-2 из Excel (§5 плана): свой шаблон, выгруженная КС-2 или форма подрядчика. Только разбор и сопоставление —
// в акт строки переносит человек, увидев результат.

export const KS2_FILE_MB = 20
// Порог похожести наименований — по замеру на вариантах написания (укорочено, дописано, переставлено): выше 0,5 ложные
// совпадения не убывают до 0,75, а верных находится меньше. Совпал номер позиции — хватает меньшего: это второе свидетельство.
const SIMILAR = 0.55
const SIMILAR_SAME_CODE = 0.45

const NO_TABLE = 'В файле не нашлась таблица КС-2: нужны колонки с наименованием работ и количеством.'
const NO_VOLUMES = 'В файле нет объёмов за период: заполните колонку с количеством и загрузите файл снова.'

const norm = (value) => String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/²/g, '2').replace(/³/g, '3')
  .replace(/[^a-zа-я0-9]+/g, ' ').trim()
const normUnit = (value) => {
  const unit = norm(value).replace(/ /g, '')
  return { квм: 'м2', кубм: 'м3' }[unit] || unit
}
const normCode = (value) => String(value ?? '').trim().replace(/\.+$/, '')
// Основы слов наименования: первые 5 букв, слова с цифрами — целиком, короткие предлоги не в счёт.
const stemsOf = (name) => [...new Set(name.split(' ').filter((w) => w.length > 2 || /\d/.test(w)).map((w) => (/\d/.test(w) ? w : w.slice(0, 5))))]

// ── Таблица ─────────────────────────────────────────────────────────────────

const COLUMNS = {
  id: /^id( строки)?$/, code: /позици.*пдц|^(номер )?позици/, name: /наименование/, unit: /ед.*изм|^ед( |$)|^единица/,
  own: /за (отчетный )?период/, qty: /количество|^объем|выполнено/,
}
// Не объём за период: деньги и накопленные количества, а у «количества» — ещё и договорные.
const NOT_OWN = /[₽$€¥]|руб|стоимост|сумм|цена|ранее|с начала|остат/
const NOT_QTY = /по пдц|по смете|по договору|по проекту|всего/

const cellText = (cell) => String(cell?.w ?? cell?.v ?? '').trim()

// Строка заголовков → номера колонок; нет наименования или количества — это не заголовок.
function headerOf(cells) {
  const at = {}
  cells.forEach((cell, i) => {
    if (cell.t !== 's') return
    const raw = cell.v.toLowerCase().replace(/ё/g, 'е')
    const text = norm(raw)
    for (const [key, re] of Object.entries(COLUMNS)) {
      if (at[key] != null || !re.test(text)) continue
      if ((key === 'own' || key === 'qty') && NOT_OWN.test(raw)) continue
      if (key === 'qty' && NOT_QTY.test(text)) continue
      at[key] = i
    }
  })
  const value = at.own ?? at.qty
  return at.name != null && value != null ? { ...at, value } : null
}

// Только заполненные ячейки: объявленный размер листа бывает в миллион пустых строк.
function gridOf(XLSX, sheet) {
  const rows = new Map()
  for (const key of Object.keys(sheet)) {
    if (key[0] === '!') continue
    const { r, c } = XLSX.utils.decode_cell(key)
    if (!rows.has(r)) rows.set(r, [])
    rows.get(r)[c] = sheet[key]
  }
  return [...rows].sort((a, b) => a[0] - b[0])
}

// Ячейка количества → null (пусто, прочерк, ноль) или { value, rounded }. Отрицательное и текст остаются как есть:
// в акте такое поле станет красным, а не пропадёт молча.
function volumeOf(cell) {
  if (!cell) return null
  if (cell.t === 'e') return { value: cellText(cell) || '#ОШИБКА', rounded: false }
  let number = cell.v
  if (typeof number !== 'number') {
    const text = String(number ?? '').replace(/\s/g, '')
    if (!text || /^[-–—]+$/.test(text)) return null
    if (!/^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(text)) return { value: String(cell.v).trim(), rounded: false, words: true }
    number = Number(text.replace(',', '.'))
  }
  // Хвост двоичной дроби от формулы — не объём.
  if (Math.abs(number) <= 1e-6) return null
  const exact = Math.round(number * 1e5) / 1e5
  return { value: exact.toFixed(5).replace(/\.?0+$/, '').replace('.', ','), rounded: Math.abs(number - exact) > 1e-6 }
}

// Строки с объёмом под заголовком листа.
function linesOf(grid, known) {
  const start = grid.findIndex(([, cells]) => headerOf(cells))
  if (start < 0) return null
  const at = headerOf(grid[start][1])
  const lines = []
  for (const [r, cells] of grid.slice(start + 1)) {
    // Шапка, повторённая на следующей странице печатной формы.
    if (headerOf(cells)) continue
    const volume = volumeOf(cells[at.value])
    if (!volume) continue
    const text = (column) => (column == null ? '' : cellText(cells[column]))
    const line = { id: text(at.id), code: text(at.code), name: text(at.name), unit: text(at.unit), sourceRow: r + 1 }
    if (!known.has(line.id)) {
      const label = line.name || line.code
      // Итоги, строка номеров колонок, подписи сторон.
      if (!label || /^(итого|ндс|всего)(?![а-я])/i.test(label) || /^\d+$/.test(line.name)) continue
      if (volume.words && !/\d/.test(volume.value) && !line.unit) continue
    }
    lines.push({ ...line, value: volume.value, rounded: volume.rounded })
  }
  return lines
}

// ── Сопоставление ───────────────────────────────────────────────────────────

/**
 * Строки файла { id, code, name, unit, … } → им же позиции ПДЦ: pick (ID или ''), how: 'id' | 'exact' | 'similar' |
 * 'many' | 'none', candidates (ID при 'many'). Порядок: ID строки → номер вместе с наименованием → наименование вместе
 * с единицей → похожее наименование. Индексы строятся один раз на все строки.
 */
export function matchRows(lines, rows) {
  const entries = rows.map((row, i) => {
    const name = norm(row.name)
    return { i, id: row.id, name, code: normCode(row.code), unit: normUnit(row.unit), stems: stemsOf(name) }
  })
  const ids = new Set(rows.map((row) => row.id))
  const byCode = new Map()
  const byName = new Map()
  const byStem = new Map()
  const push = (map, key, value) => {
    const list = map.get(key)
    if (list) list.push(value)
    else map.set(key, [value])
  }
  for (const entry of entries) {
    if (entry.code) push(byCode, entry.code, entry)
    if (entry.name) push(byName, entry.name, entry)
    for (const stem of entry.stems) push(byStem, stem, entry.i)
  }
  const shared = new Uint16Array(entries.length)

  // Самые похожие из тех, кто делит с наименованием хотя бы одну основу; похожесть — коэффициент Дайса.
  const similar = (stems, min, fits) => {
    const touched = []
    for (const stem of stems) {
      for (const i of byStem.get(stem) || []) {
        if (!shared[i]) touched.push(i)
        shared[i] += 1
      }
    }
    let best = min
    let found = []
    for (const i of touched) {
      const score = (2 * shared[i]) / (stems.length + entries[i].stems.length)
      shared[i] = 0
      if (score < best || !fits(entries[i])) continue
      if (score > best) found = []
      best = score
      found.push(entries[i])
    }
    return found.sort((a, b) => a.i - b.i)
  }

  const find = (line) => {
    if (ids.has(line.id)) return { pick: line.id, how: 'id', candidates: [] }
    const name = norm(line.name)
    const unit = normUnit(line.unit)
    const code = normCode(line.code)
    // Единица сужает выбор, только если с ней что-то остаётся.
    const answer = (how, list) => {
      const fit = list.filter((e) => e.unit === unit)
      const left = fit.length ? fit : list
      return left.length === 1 ? { pick: left[0].id, how, candidates: [] } : { pick: '', how: 'many', candidates: left.map((e) => e.id) }
    }
    const sameName = byName.get(name) || []
    const numbered = sameName.filter((e) => code && e.code === code)
    if (numbered.length) return answer('exact', numbered)
    const named = unit ? sameName.filter((e) => e.unit === unit) : sameName
    if (named.length) return answer('exact', named)
    const stems = stemsOf(name)
    if (code && byCode.has(code)) {
      const found = similar(stems, SIMILAR_SAME_CODE, (e) => e.code === code)
      if (found.length) return answer('similar', found)
    }
    const found = similar(stems, SIMILAR, () => true)
    return found.length ? answer('similar', found) : { pick: '', how: 'none', candidates: [] }
  }

  return lines.map(find)
}

/**
 * Книга Excel → строки с объёмом, сопоставленные с позициями rows:
 * { code, name, unit, value (текст с запятой для setActInput), rounded, sourceRow, pick, how, candidates }.
 * Две строки файла на одну позицию остаются двумя строками: складывать их или нет, решает человек.
 */
export async function readKs2File(file, rows) {
  if (file.size > KS2_FILE_MB * 1024 * 1024) throw new Error(`Файл больше ${KS2_FILE_MB} МБ`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  // Архив .xlsx проверяется до разбора; старый .xls — не архив.
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(file.name)) {
    const { inspectXlsxArchive } = await import('../../../utils/psdcWorkbook.js')
    await inspectXlsxArchive(bytes)
  }
  const mod = await import('xlsx')
  const XLSX = mod.read ? mod : mod.default
  let book
  try {
    book = XLSX.read(bytes, { type: 'array' })
  } catch {
    throw new Error('Не удалось прочитать книгу Excel: файл повреждён или защищён паролем.')
  }
  const known = new Set(rows.map((row) => row.id))
  let table = false
  for (const name of book.SheetNames) {
    const lines = linesOf(gridOf(XLSX, book.Sheets[name]), known)
    if (!lines) continue
    table = true
    if (!lines.length) continue
    const found = matchRows(lines, rows)
    // ID из файла наружу не идёт: позиция названа в pick.
    return lines.map(({ code, name: title, unit, value, rounded, sourceRow }, i) => ({ code, name: title, unit, value, rounded, sourceRow, ...found[i] }))
  }
  throw new Error(table ? NO_VOLUMES : NO_TABLE)
}
