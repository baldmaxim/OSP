// Загрузка КС-2 из Excel (§5 плана): свой шаблон, выгруженная КС-2 или форма подрядчика. Только разбор и сопоставление —
// в акт строки переносит человек, увидев результат.

export const KS2_FILE_MB = 20
// Порог похожести наименований — по замеру на вариантах написания (укорочено, дописано, переставлено): выше 0,5 ложные
// совпадения не убывают до 0,75, а верных находится меньше. Совпал номер позиции — хватает меньшего: это второе свидетельство.
const SIMILAR = 0.55
const SIMILAR_SAME_CODE = 0.45

// Шапка печатной формы — до трёх ярусов.
const HEAD_DEPTH = 3

const NO_TABLE = 'В файле не нашлась таблица КС-2: нужны колонки с наименованием работ и количеством.'
const NO_VOLUMES = 'В файле нет объёмов за период: заполните колонку с количеством и загрузите файл снова.'
const manyColumns = (names) => `В файле несколько столбцов с количеством (${names.map((n) => `«${n}»`).join(', ')}), и не понять, какой из них за период. `
  + 'Назовите нужный «Объём за период» или оставьте только его и загрузите файл снова.'

const norm = (value) => String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/²/g, '2').replace(/³/g, '3')
  .replace(/[^a-zа-я0-9]+/g, ' ').trim()
// Разные написания одной единицы — только бесспорные.
const UNITS = {
  квм: 'м2', мкв: 'м2', m2: 'м2', кубм: 'м3', мкуб: 'м3', m3: 'м3', погм: 'м', мпог: 'м', мп: 'м', пм: 'м', m: 'м', штук: 'шт', штука: 'шт',
}
const normUnit = (value) => {
  const unit = norm(value).replace(/ /g, '')
  return UNITS[unit] || unit
}
/** Обе единицы заполнены и это не два написания одной: объём из файла нельзя молча считать объёмом позиции. */
export const unitsDiffer = (a, b) => !!String(a ?? '').trim() && !!String(b ?? '').trim() && normUnit(a) !== normUnit(b)
const normCode = (value) => String(value ?? '').trim().replace(/\.+$/, '')
// Основы слов наименования: первые 5 букв, слова с цифрами — целиком, короткие предлоги не в счёт.
const stemsOf = (name) => [...new Set(name.split(' ').filter((w) => w.length > 2 || /\d/.test(w)).map((w) => (/\d/.test(w) ? w : w.slice(0, 5))))]

// ── Таблица ─────────────────────────────────────────────────────────────────

const COLUMNS = {
  id: /^id( строки)?$/, code: /позици.*пдц|^(номер )?позици/, name: /наименование/, unit: /ед.*изм|^ед( |$)|^единица/,
  own: /за (отчетный |текущий )?(период|месяц)( |$)/, qty: /количество|(^| )кол( во)?( |$)|^объем|выполнено/,
}
// Не объём за период: деньги и накопленные количества, а у «количества» — ещё и договорные. Только целыми словами:
// иначе «рубероид» и «трубопровод» — деньги, а «оценка» — цена.
const CURRENCY_SIGN = /[₽$€¥]/
const MONEY = /(^| )(руб|рубл[а-я]*|(себе)?стоимост[а-я]*|сумм(а|ы|е|у|ой)?|цен(а|ы|е|у|ой|ах)?)( |$)/
const CUMULATIVE = /(^| )(ранее|с начала|нарастающ|остат)/
const NOT_QTY = /(^| )(по пдц|по смете|по договору|по проекту|всего)( |$)/

// У формулы без сохранённого значения (t: 'z') в v лежит ноль — это не текст.
const cellText = (cell) => (cell?.t === 'z' ? '' : String(cell?.w ?? cell?.v ?? '').trim())
const isMoney = (label) => CURRENCY_SIGN.test(label) || MONEY.test(norm(label))

// Строка заголовков → номера колонок; нет наименования или количества — это не заголовок.
function headerOf(cells) {
  const at = {}
  cells.forEach((cell, i) => {
    if (cell.t !== 's') return
    const text = norm(cell.v)
    for (const [key, re] of Object.entries(COLUMNS)) {
      if (at[key] != null || !re.test(text)) continue
      if ((key === 'own' || key === 'qty') && (isMoney(cell.v) || CUMULATIVE.test(text))) continue
      if (key === 'qty' && NOT_QTY.test(text)) continue
      at[key] = i
    }
  })
  return at.name != null && (at.own ?? at.qty) != null ? at : null
}

// Строка под заголовком, продолжающая шапку: идёт вплотную, наименования в ней нет, чисел тоже — только подписи.
// Подпись раздела под шапкой — не ярус: объединена от наименования до количества или вся стоит не правее наименования.
function isSubHead([r, cells], previous, at, merges) {
  const filled = Object.entries(cells).filter(([, cell]) => cell.t === 'z' || cellText(cell) !== '')
  const quantities = [at.own, at.qty].filter((c) => c != null)
  const across = merges.some((m) => m.s.r === r && m.s.c <= at.name && at.name <= m.e.c && quantities.some((c) => m.s.c <= c && c <= m.e.c))
  return r === previous + 1 && !across && !cellText(cells[at.name]) && filled.some(([c]) => Number(c) > at.name)
    && filled.every(([, cell]) => cell.t === 's' && !/^-?[\d\s]+([.,]\d*)?$/.test(cell.v.trim()))
}

// Подпись яруса над колонкой: своя ячейка или объединённая. В файле без объединения — ближайшая слева, если ниже у колонки
// есть своя подпись (она подколонка).
function labelAt([r, cells], column, merges, hasBelow) {
  const covering = (c) => merges.find((m) => m.s.r <= r && r <= m.e.r && m.s.c <= c && c <= m.e.c)
  const merge = covering(column)
  // Объединённая сверху уже названа ярусом выше.
  if (merge) return merge.s.r === r ? cellText(cells[merge.s.c]) : ''
  if (cellText(cells[column]) || !hasBelow) return cellText(cells[column])
  for (let c = column - 1; c >= 0; c -= 1) {
    if (cellText(cells[c])) return covering(c)?.e.c > c ? '' : cellText(cells[c])
  }
  return ''
}

// Что за колонка по подписям ярусов сверху вниз: 'own' — объём за период, 'qty' — просто количество, null — не объём.
// Самая нижняя из пометок решает: «в т. ч. за период» под «с начала» — объём за период.
function kindOf(labels) {
  if (labels.some(isMoney)) return null
  const texts = labels.map(norm)
  for (const text of [...texts].reverse()) {
    if (CUMULATIVE.test(text)) return null
    if (COLUMNS.own.test(text)) return 'own'
    if (NOT_QTY.test(text)) return null
  }
  return texts.some((text) => COLUMNS.qty.test(text)) ? 'qty' : null
}

// Колонки объёма в шапке из одного–трёх ярусов: [{ c, kind, labels }].
function volumeColumns(block, merges) {
  const width = Math.max(...block.map(([, cells]) => cells.length))
  const columns = []
  for (let c = 0; c < width; c += 1) {
    // Объединённая подпись без своих подколонок — одна колонка, первая из накрытых.
    const covered = block.some(([r]) => merges.some((m) => m.s.r <= r && r <= m.e.r && m.s.c < c && c <= m.e.c))
    if (covered && !block.some(([, cells]) => cellText(cells[c]))) continue
    const labels = block.map((row, level) => (
      labelAt(row, c, merges, block.slice(level + 1).some(([, cells]) => cellText(cells[c]))).replace(/\s+/g, ' ')
    )).filter(Boolean)
    const kind = kindOf(labels)
    if (kind) columns.push({ c, kind, labels })
  }
  return columns
}

// Только заполненные ячейки: объявленный размер листа бывает в миллион пустых строк. Пустая оформленная — тоже t: 'z',
// но без формулы. В dense-листе строки и ячейки — разреженные массивы: forEach обходит только имеющиеся.
function gridOf(sheet) {
  const rows = []
  ;(sheet['!data'] || []).forEach((cells, r) => {
    const filled = []
    cells.forEach((cell, c) => { if (cell && (cell.t !== 'z' || cell.f)) filled[c] = cell })
    if (filled.length) rows.push([r, filled])
  })
  return rows
}

// Ячейка количества → null (пусто, прочерк, ноль) или { value, rounded }. Отрицательное и текст остаются как есть:
// в акте такое поле станет красным, а не пропадёт молча.
function volumeOf(cell) {
  if (!cell) return null
  if (cell.t === 'z') return { value: 'формула без значения', rounded: false }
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

// Строки с объёмом в колонке value.
function linesOf(rows, at, value, known) {
  const lines = []
  for (const [r, cells] of rows) {
    // Шапка, повторённая на следующей странице печатной формы.
    if (headerOf(cells)) continue
    const volume = volumeOf(cells[value])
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

// Таблица листа: null — не нашлась; { lines, own, column } — колонка объёма выбрана; { lines, error } — выбрать нельзя.
function tableOf(grid, merges, known) {
  const start = grid.findIndex(([, cells]) => headerOf(cells))
  if (start < 0) return null
  const at = headerOf(grid[start][1])
  const block = [grid[start]]
  while (block.length < HEAD_DEPTH && grid[start + block.length] && isSubHead(grid[start + block.length], block.at(-1)[0], at, merges)) {
    block.push(grid[start + block.length])
  }
  const columns = volumeColumns(block, merges)
  if (!columns.length) return null
  const rows = grid.slice(start + block.length)
  // «За период» главнее просто количества; из нескольких лучших не выбираем — не угадываем.
  const own = columns.some((column) => column.kind === 'own')
  const best = columns.filter((column) => column.kind === (own ? 'own' : 'qty'))
  const names = best.map((column) => column.labels.join(' / '))
  const lines = best.flatMap((column) => linesOf(rows, at, column.c, known))
  return best.length > 1 ? { lines, own, error: manyColumns(names) } : { lines, own, column: names[0] }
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
 * Книга Excel → { lines, sheet, column, skipped }. Читается один лист: первый с колонкой «за период», без такого — первый
 * с объёмами; скрытый — только когда на видимых объёмов нет. sheet и column — что прочитано, skipped — названия остальных
 * листов с объёмами.
 * lines: { code, name, unit, value (текст с запятой для setActInput), rounded, sourceRow, pick, how, candidates }.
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
    // sheetStubs: без него ячейка с формулой без сохранённого значения пропадает молча. Пустых ячеек при этом читается
    // в разы больше — dense держит время прежним.
    book = XLSX.read(bytes, { type: 'array', sheetStubs: true, dense: true })
  } catch {
    throw new Error('Не удалось прочитать книгу Excel: файл повреждён или защищён паролем.')
  }
  const known = new Set(rows.map((row) => row.id))
  const tables = book.SheetNames.flatMap((sheet, i) => {
    const table = tableOf(gridOf(book.Sheets[sheet]), book.Sheets[sheet]['!merges'] || [], known)
    return table ? [{ sheet, hidden: !!book.Workbook?.Sheets?.[i]?.Hidden, ...table }] : []
  })
  const filled = tables.filter((table) => table.lines.length)
  if (!filled.length) throw new Error(tables.length ? NO_VOLUMES : NO_TABLE)
  const visible = filled.filter((table) => !table.hidden)
  const pool = visible.length ? visible : filled
  const chosen = pool.find((table) => table.own) || pool[0]
  if (chosen.error) throw new Error(chosen.error)
  const found = matchRows(chosen.lines, rows)
  return {
    // ID из файла наружу не идёт: позиция названа в pick.
    lines: chosen.lines.map(({ code, name, unit, value, rounded, sourceRow }, i) => ({ code, name, unit, value, rounded, sourceRow, ...found[i] })),
    sheet: chosen.sheet,
    column: chosen.column,
    skipped: filled.filter((table) => table !== chosen).map((table) => table.sheet),
  }
}
