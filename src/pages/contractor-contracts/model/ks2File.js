// Загрузка КС-2 из Excel (§5 плана): свой шаблон, выгруженная КС-2 или форма подрядчика. Только разбор и сопоставление —
// в акт строки переносит человек, увидев результат.

export const KS2_FILE_MB = 20
// Порог похожести наименований — по замеру на вариантах написания (укорочено, дописано, переставлено): выше 0,5 ложные
// совпадения не убывают до 0,75, а верных находится меньше. Совпал номер позиции — хватает меньшего: это второе свидетельство.
const SIMILAR = 0.55
const SIMILAR_SAME_CODE = 0.45

// Шапка печатной формы — до трёх ярусов.
const HEAD_DEPTH = 3
const SAMPLE_CHARS = 40

const NO_TABLE = 'В файле не нашлась таблица КС-2: нужны колонка с наименованием работ и колонка «Объём за период».'
// Начало — «В файле» или «На листе «…»».
const NO_VOLUMES = 'нет объёмов за период: заполните колонку с количеством и загрузите файл снова.'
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
// Слова для ролей колонок — только целиком: иначе «рубероид» и «трубопровод» — деньги, а «оценка» — цена.
const CURRENCY_SIGN = /[₽$€¥]/
const MONEY = /(^| )(р|руб|рубл[а-я]*|(себе)?стоимост[а-я]*|сумм(а|ы|е|у|ой)?|цен(а|ы|е|у|ой|ах)?|расценк[а-я]*|оплат[а-я]*|ндс)( |$)/
// Разбивка цены — только вся подпись колонки целиком: «Работы за период» сюда не входит.
const PRICE_SPLIT = /^(материалы?|работ[аы]|смр|за ед(иницу)?|(общая )?ст ть|ед расценка)$/
const SHARE = /(^| )(процент|коэф)/
const DONE = /(^| )(выполн|готовн)/
const CUMULATIVE = /(^| )(ранее|с начала|нарастающ|остат)/
const CONTRACT = /(^| )(по пдц|по смете|по договору|по проекту)( |$)/
const NOT_QTY = /(^| )(по пдц|по смете|по договору|по проекту|на единицу|всего|итого)( |$)/
const TOTAL_FOR = /(^| )(всего|итого) за( |$)/
const NOUN = /(^| )(количеств[а-я]*|кол|объем[а-я]*)( |$)/
// «Выполнено работ» и «Выполнено всего» — обычные подписи объёма; без «выполнено» эти слова говорят о суммах.
const DONE_WHAT = /(^| )выполнено (работ|всего)(?= |$)/
// «За период» без слова о количестве — объём, только если все слова о датах и выполнении: «Освоено за период» — нет.
const DATED = /^(за|с|по|в|т|ч|том|числе|отчетн[а-я]*|текущ[а-я]*|период[а-я]*|месяц[а-я]*|январ[а-я]*|феврал[а-я]*|март[а-я]*|апрел[а-я]*|ма[йяе]|июн[а-я]*|июл[а-я]*|август[а-я]*|сентябр[а-я]*|октябр[а-я]*|ноябр[а-я]*|декабр[а-я]*|год[а-я]*|г|\d+|выполнен[а-я]*|принят[а-я]*|предъявлен[а-я]*|факт[а-я]*)$/
// Колонки, по которым строку опознают; пустая подпись — это «№».
const IDENTITY = /^$|(^| )(п п|номер|шифр|код|обоснование|позици[а-я]*)( |$)/

// У формулы без сохранённого значения (t: 'z') в v лежит ноль — это не текст.
const cellText = (cell) => (cell?.t === 'z' ? '' : String(cell?.w ?? cell?.v ?? '').trim())

// Роль колонки по подписям ярусов сверху вниз: 'own' — объём за период, 'qty' — просто количество, 'contract' — по
// договору, 'progress' — выполнение и остаток, 'other' — заведомо не объём (номер, название, единица, деньги, доля),
// 'unknown' — подписи ни о чём не говорят.
function roleOf(labels) {
  const texts = labels.map(norm)
  const last = texts.at(-1)
  const money = labels.some((label) => CURRENCY_SIGN.test(label)) || texts.some((text) => MONEY.test(text)) || PRICE_SPLIT.test(last)
  if (money) return 'other'
  const done = texts.some((text) => DONE.test(text))
  if (labels.some((label) => label.includes('%')) || texts.some((text) => SHARE.test(text))) return done ? 'progress' : 'other'
  // «Всего за месяц» без слова о количестве — сумма.
  if (TOTAL_FOR.test(last) && !COLUMNS.qty.test(last)) return 'other'
  // Самая нижняя из пометок решает: «в т. ч. за период» под «с начала» — объём за период.
  for (const text of [...texts].reverse()) {
    if (CUMULATIVE.test(text)) return 'progress'
    if (COLUMNS.own.test(text)) {
      if (NOUN.test(text) || text.replace(DONE_WHAT, '$1выполнено').split(' ').every((word) => DATED.test(word))) return 'own'
      // Непонятная «за период» над «Кол-во» ничего не решает.
      if (text === last) return 'unknown'
    } else if (NOT_QTY.test(text)) {
      if (CONTRACT.test(text)) return 'contract'
      return done ? 'progress' : 'other'
    }
  }
  if (texts.some((text) => COLUMNS.qty.test(text))) return 'qty'
  const identity = [IDENTITY, COLUMNS.id, COLUMNS.name, COLUMNS.unit]
  return texts.some((text) => identity.some((re) => re.test(text))) ? 'other' : 'unknown'
}

// Строка заголовков → номера колонок; нет наименования или количества — это не заголовок.
function headerOf(cells) {
  const at = {}
  cells.forEach((cell, i) => {
    if (cell.t !== 's') return
    const text = norm(cell.v)
    for (const [key, re] of Object.entries(COLUMNS)) {
      if (at[key] != null || !re.test(text)) continue
      if ((key === 'own' || key === 'qty') && !['own', 'qty', 'unknown'].includes(roleOf([cell.v]))) continue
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

// Строки позиций под шапкой: не её повтор на следующей странице, не итоги, не номера колонок и не подписи сторон.
function dataRows(rows, at, known) {
  return rows.filter(([, cells]) => {
    if (headerOf(cells)) return false
    const text = (column) => (column == null ? '' : cellText(cells[column]))
    if (known.has(text(at.id))) return true
    const name = text(at.name)
    const label = name || text(at.code)
    return !!label && !/^(итого|ндс|всего)(?![а-я])/i.test(label) && !/^\d+$/.test(name)
  })
}

// Колонки, где в строках позиций есть числа: и формулы без значения, и ошибки, и объём, записанный с единицей («7 м2»).
// Один текст — это исполнитель, примечание.
function numericColumns(data, units) {
  const withUnit = (value) => units.has(normUnit(/^-?\d[\d\s]*(?:[.,]\d+)?\s*(\D.*)$/.exec(value)?.[1]))
  const found = new Set()
  for (const [, cells] of data) {
    cells.forEach((cell, c) => {
      const volume = !found.has(c) && volumeOf(cell)
      if (volume && (!volume.words || withUnit(volume.value))) found.add(c)
    })
  }
  return found
}

// Колонки шапки и все колонки с числами: [{ c, labels, role }]. Объединённую подпись получают все накрытые колонки:
// в какой из них объём, покажут числа.
function columnsOf(block, merges, numeric) {
  const found = new Set(numeric)
  for (const [, cells] of block) cells.forEach((cell, c) => found.add(c))
  return [...found].sort((a, b) => a - b).map((c) => {
    const labels = block.map((row, level) => (
      labelAt(row, c, merges, block.slice(level + 1).some(([, cells]) => cellText(cells[c]))).replace(/\s+/g, ' ')
    )).filter(Boolean)
    return { c, labels, role: roleOf(labels) }
  })
}

// Под «За отчётный период» объём — подколонка, названная количеством, а соседки под той же подписью — нет. Под другой
// подписью («Объём работ») соседка «Факт» с ней спорит.
function withoutBeaten(columns) {
  const caption = (column) => column.labels.slice(0, -1)
  const named = (column) => COLUMNS.qty.test(norm(column.labels.at(-1)))
  const won = new Set(columns.filter((x) => x.role === 'own' && named(x) && roleOf(caption(x)) === 'own').map((x) => caption(x).join('/')))
  return columns.filter((column) => named(column) || !won.has(caption(column).join('/')))
}

const letterOf = (c) => (c < 26 ? '' : letterOf(Math.floor(c / 26) - 1)) + String.fromCharCode(65 + (c % 26))
// Названия спорных столбцов; одинаковые и пустые различаются буквой столбца Excel.
function namesOf(columns) {
  const names = columns.map((column) => column.labels.join(' / ') || 'без названия')
  return names.map((name, i) => (
    !columns[i].labels.length || names.indexOf(name) !== names.lastIndexOf(name) ? `${name} (${letterOf(columns[i].c)})` : name
  ))
}

// Значение ячейки для окна выбора — не длиннее SAMPLE_CHARS знаков.
const clipped = (text) => (text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS)}…` : text)

// Первые значения колонки в строках позиций — чтобы человек узнал её в своём файле. Доли и даты — как в Excel.
function samplesOf(data, value) {
  const found = []
  for (const [, cells] of data) {
    const cell = cells[value]
    const volume = volumeOf(cell)
    if (volume) found.push(clipped(cell.t === 'n' && /[%/]|\d\.\d\d\.\d/.test(cell.w) ? cell.w : volume.value))
    if (found.length === 3) break
  }
  return found
}

// Строки с объёмом в колонке value.
function linesOf(data, at, value, known) {
  const lines = []
  for (const [r, cells] of data) {
    const volume = volumeOf(cells[value])
    if (!volume) continue
    const text = (column) => (column == null ? '' : cellText(cells[column]))
    const line = { id: text(at.id), code: text(at.code), name: text(at.name), unit: text(at.unit), sourceRow: r + 1 }
    if (!known.has(line.id) && volume.words && !/\d/.test(volume.value) && !line.unit) continue
    lines.push({ ...line, value: volume.value, rounded: volume.rounded })
  }
  return lines
}

// Таблица листа: null — не нашлась; { own, lines, column } — колонка объёма ясна; { own, choose, linesAt } — её выбирает
// человек из спорных. Без вопроса читается только лист, где выбору ничто не противоречит. units — единицы позиций ПДЦ.
function tableOf(grid, merges, known, units) {
  const start = grid.findIndex(([, cells]) => headerOf(cells))
  if (start < 0) return null
  const at = headerOf(grid[start][1])
  const block = [grid[start]]
  while (block.length < HEAD_DEPTH && grid[start + block.length] && isSubHead(grid[start + block.length], block.at(-1)[0], at, merges)) {
    block.push(grid[start + block.length])
  }
  const data = dataRows(grid.slice(start + block.length), at, known)
  const inFile = data.map(([, cells]) => normUnit(cellText(cells[at.unit])))
  const numeric = numericColumns(data, new Set([...units, ...inFile].filter(Boolean)))
  const columns = withoutBeaten(columnsOf(block, merges, numeric))
  // «За период» главнее просто количества.
  const own = columns.some((column) => column.role === 'own')
  const best = columns.filter((column) => column.role === (own ? 'own' : 'qty'))
  const held = best.filter((column) => numeric.has(column.c))
  const read = held.length ? held : best
  const rivals = columns.filter((column) => column.c > at.name && numeric.has(column.c))
  const unknown = rivals.filter((column) => column.role === 'unknown')
  // Просто «Количество» рядом с выполнением или остатком — скорее всего по договору, если договорный столбец не назван.
  const progress = own || columns.some((column) => column.role === 'contract') ? [] : rivals.filter((column) => column.role === 'progress')
  let doubt = []
  if (!best.length) doubt = rivals.filter((column) => column.role !== 'other' || column.labels.some((label) => COLUMNS.qty.test(norm(label))))
  else if (held.length > 1 || unknown.length || progress.length) doubt = [...read, ...unknown, ...progress]
  const linesAt = (c) => linesOf(data, at, c, known)
  if (doubt.length) {
    const names = namesOf(doubt)
    const choose = doubt.map((column, i) => ({ column: column.c, name: names[i], values: samplesOf(data, column.c) }))
    // В окне столбцы идут, как в файле.
    return { own, choose: choose.sort((a, b) => a.column - b.column), linesAt }
  }
  return { own, column: read[0]?.labels.join(' / '), lines: read.flatMap((column) => linesAt(column.c)) }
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
 * Книга Excel → { lines, sheet, column, skipped }. Читается один лист: с колонкой «за период», затем названный «КС-2» или
 * «Акт…», затем заполненный, затем тот, где столбец понятен, затем первый по порядку. Другой лист выбранный не подменяет:
 * о пустом говорит отказ, а где по подписям не понять, в каком столбце объём, — ответ { sheet, choose, read }: спорные столбцы
 * { column, name, values } (values — первые значения) и read(column) → { lines, sheet, column, skipped } по выбранному из уже
 * прочитанной таблицы (файл заново не читается). Скрытый лист — только когда на видимых нет ни объёмов, ни листа «за период»
 * или «КС-2». sheet и column — что прочитано, skipped — названия остальных листов с объёмами.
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
  const units = [...Object.values(UNITS), ...rows.map((row) => normUnit(row.unit))]
  const tables = book.SheetNames.flatMap((sheet, i) => {
    const table = tableOf(gridOf(book.Sheets[sheet]), book.Sheets[sheet]['!merges'] || [], known, units)
    return table ? [{ sheet, hidden: !!book.Workbook?.Sheets?.[i]?.Hidden, ...table }] : []
  })
  const filled = (table) => !!(table.choose || table.lines.length)
  // Вид листа: с колонкой «за период» и названный актом важнее простого, даже пустые.
  const kind = (table) => (table.own ? 2 : 0) + (/^акты?( |\d|$)|(^| )кс ?2( |$)/.test(norm(table.sheet)) ? 1 : 0)
  const rank = (table) => kind(table) * 4 + (filled(table) ? 2 : 0) + (filled(table) && !table.choose ? 1 : 0)
  const visible = tables.filter((table) => !table.hidden)
  const pool = visible.some((table) => filled(table) || kind(table)) ? visible : tables
  const [chosen] = [...pool].sort((a, b) => rank(b) - rank(a))
  if (!chosen) throw new Error(NO_TABLE)
  if (!filled(chosen)) throw new Error(`${kind(chosen) ? `На листе «${chosen.sheet}»` : 'В файле'} ${NO_VOLUMES}`)
  const skipped = tables.filter((table) => table !== chosen && filled(table)).map((table) => table.sheet)
  const answer = (lines, column) => {
    const found = matchRows(lines, rows)
    return {
      // ID из файла наружу не идёт: позиция названа в pick.
      lines: lines.map(({ code, name, unit, value, rounded, sourceRow }, i) => ({ code, name, unit, value, rounded, sourceRow, ...found[i] })),
      sheet: chosen.sheet,
      column,
      skipped,
    }
  }
  if (!chosen.choose) return answer(chosen.lines, chosen.column)
  return {
    sheet: chosen.sheet,
    choose: chosen.choose,
    read(column) {
      const { name } = chosen.choose.find((option) => option.column === column)
      const lines = chosen.linesAt(column)
      if (!lines.length) throw new Error(`В столбце «${name}» на листе «${chosen.sheet}» нет объёмов за период: выберите другой столбец.`)
      return answer(lines, name)
    },
  }
}
