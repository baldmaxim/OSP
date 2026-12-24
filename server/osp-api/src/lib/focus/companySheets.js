// Листы детальной выгрузки «Контур.Фокус» по одной компании, кроме «Сводки и истории»: финансы, налоги, арбитраж, лизинг, лицензии,
// ЭКГ-рейтинг, СРО. Каждый разборщик получает таблицу листа (companyCells.readGrid) и ctx и возвращает данные для focus_details (контракт
// потоков §3); непонятное пропускает с предупреждением без значений ячеек. Любой лист может отсутствовать — это решает company.js.
import { INVALID, moneyValue } from './values.js'
import {
  NO_VALUE, dateOf, findColumns, foldLabel, httpsUrl, longTextOf, numberOf, parseCaseParties, periodOf, rawTextOf, rublesOf, sliceChars,
  sumRubles, textOf, yearBefore, yearOf,
} from './companyCells.js'

const cellsOf = (row, col) => row.cells.get(col) ?? null

// ── Заголовки столбцов ──────────────────────────────────────────────────────────────────────────────────
// Замечания называют лист (grid.name) и заголовок столбца — значений строк данных в них нет.
const HEADER_CHARS = 100
const headerTitle = (cell) => sliceChars((rawTextOf(cell) ?? '').replace(/\s+/g, ' '), HEADER_CHARS)
const headerRowOf = (grid, n) => grid.rows.find((row) => row.n === n)
function warnUnknownColumn(grid, ctx, cell) {
  const title = headerTitle(cell)
  if (title) ctx.warn(`Лист «${grid.name}»: незнакомый столбец «${title}»`)
}
// Сверка строки заголовков листа-списка: лишние непустые столбцы и ожидаемые, которых нет.
function checkHeader(grid, ctx, specs, found) {
  const used = new Set(Object.values(found.cols))
  for (const [col, cell] of headerRowOf(grid, found.headerRow).cells) if (!used.has(col)) warnUnknownColumn(grid, ctx, cell)
  for (const spec of specs) if (found.cols[spec.key] === undefined) ctx.warn(`Лист «${grid.name}»: не найден столбец «${spec.title}»`)
}

// ── Финансы ─────────────────────────────────────────────────────────────────────────────────────────────
// Блок формы: строка «Форма №N» с годами (объединённая пара «Начало»/«Конец» — год в первом столбце), строка «Код / Начало / Конец», строки
// показателей. Строка без значений и без кода — подпись раздела («Оборотные активы»): она даёт group строкам под ней. В details идут
// значения «Конец» (values) и «Начало» (startValues) форм 1, 2, 3, 4 и 6, тыс. руб.
const FORM_ROW = /^форма\s*№?\s*(\d+)/
const FNS_ROW = /^(доходы|расходы) по данным фнс за (\d{4}) год/
const DETAIL_FORMS = new Set([1, 2, 3, 4, 6])
// Показатели стандартного блока «Финансы»: форма, код и поле; значение тыс. руб → рубли строкой без чисел с плавающей точкой (moneyValue).
const STANDARD = [{ form: 1, code: '1600', field: 'balance' }, { form: 2, code: '2110', field: 'revenue' }, { form: 2, code: '2400', field: 'netProfit' }]

// Значения строки по столбцам «год → сумма»; filled — есть ли в этих столбцах хоть что-то (даже нераспознанное).
function yearValues(row, columns, ctx) {
  const values = {}
  let filled = false
  for (const [col, year] of columns) {
    const cell = cellsOf(row, col)
    if (!cell) continue
    filled = true
    const v = numberOf(cell)
    if (v !== null) values[String(year)] = v
    else if (!NO_VALUE.has(rawTextOf(cell))) ctx.warn('Финансы: значение не распознано')
  }
  return { values, filled }
}

// → { recognized, finance, fns, standard }; recognized — на листе есть формы или строки «по данным ФНС» (иначе это не лист финансов).
export function parseFinance(grid, ctx) {
  const L = ctx.limits
  const rows = []
  const standard = { balance: {}, revenue: {}, netProfit: {} } // поле → { 'год': рубли строкой }
  let fns = null
  let recognized = false
  let form = null // { n, years: [{ col, year }], ends: Map(столбец → год) | null, starts, group }
  for (const row of grid.rows) {
    const label = foldLabel(textOf(cellsOf(row, 1), ctx) ?? '')
    const fnsMatch = FNS_ROW.exec(label)
    if (fnsMatch) {
      recognized = true
      const value = numberOf(cellsOf(row, 2))
      if (value === null) { ctx.warn('Финансы: не распознано значение «по данным ФНС»'); continue }
      fns ??= { year: Number(fnsMatch[2]), incomeThousandRub: null, expensesThousandRub: null }
      if (Number(fnsMatch[2]) !== fns.year) ctx.warn('Финансы: годы строк «по данным ФНС» различаются')
      else fns[fnsMatch[1] === 'доходы' ? 'incomeThousandRub' : 'expensesThousandRub'] = value
      continue
    }
    const formMatch = FORM_ROW.exec(label)
    if (formMatch) {
      recognized = true
      const years = []
      for (const [col, cell] of row.cells) {
        const y = yearOf(cell)
        if (col >= 3 && y !== null) years.push({ col, year: y })
      }
      form = { n: Number(formMatch[1]), years: years.sort((a, b) => a.col - b.col), ends: null, starts: null, group: null }
      continue
    }
    if (!form) continue
    const second = foldLabel(textOf(cellsOf(row, 2), ctx) ?? '')
    if (form.ends === null) {
      // Строка заголовка столбцов: «Код» в B и «Начало»/«Конец» над значениями; год столбца — ближайший слева год формы.
      if (second !== 'код') continue
      const ends = new Map()
      const starts = new Map()
      for (const [col, cell] of row.cells) {
        const kind = foldLabel(cell.text)
        if (col < 3) continue
        if (kind !== 'конец' && kind !== 'начало') { warnUnknownColumn(grid, ctx, cell); continue }
        const year = [...form.years].reverse().find((y) => y.col <= col)
        if (year) (kind === 'конец' ? ends : starts).set(col, year.year)
      }
      form.ends = ends
      form.starts = starts
      continue
    }
    if (second === 'код' || !DETAIL_FORMS.has(form.n)) continue // повтор заголовка столбцов
    const name = textOf(cellsOf(row, 1), ctx)
    const code = textOf(cellsOf(row, 2), ctx)
    const end = yearValues(row, form.ends, ctx)
    const start = yearValues(row, form.starts, ctx)
    if (!end.filled && !start.filled) {
      // Подпись раздела: без кода и без значений («*Все суммы…» — сноска, не раздел).
      if (name && !code && !name.startsWith('*')) form.group = name
      continue
    }
    if (!Object.keys(end.values).length && !Object.keys(start.values).length) continue
    const std = STANDARD.find((x) => x.form === form.n && x.code === code)
    if (std) {
      for (const [col, year] of form.ends) {
        const cell = cellsOf(row, col)
        if (!cell || numberOf(cell) === null) continue
        const exact = moneyValue(cell, { thousands: true })
        if (exact !== INVALID && exact !== null) standard[std.field][String(year)] = exact
      }
    }
    rows.push({ form: form.n, code, group: form.group, name: name ?? code ?? 'Без названия', values: end.values, startValues: start.values })
  }

  const yearSet = new Set()
  for (const r of rows) for (const y of [...Object.keys(r.values), ...Object.keys(r.startValues)]) yearSet.add(Number(y))
  const allYears = [...yearSet].sort((a, b) => a - b)
  const years = allYears.length > L.years ? ctx.cap([...allYears].reverse(), L.years, 'finance.years').reverse() : allYears
  // Значения — только по оставленным годам оси (values читаются по перечисленным в years; выдача лишние годы всё равно отбросит).
  const keptYears = new Set(years.map(String))
  const kept = (values) => Object.fromEntries(Object.entries(values).filter(([k]) => keptYears.has(k)))
  const keptRows = ctx.cap(rows, L.financeRows, 'finance.rows').map((r) => ({ ...r, values: kept(r.values), startValues: kept(r.startValues) }))
  // Сноски листа («*Все суммы…») объясняют единицы и даты значений.
  const notes = footnotes(grid, ctx, 'finance.notes')
  const finance = rows.length || notes.length ? { years, rows: keptRows, notes } : null
  return { recognized, finance, fns, standard }
}

// Стандартный блок «Финансы» реестра: последний год, в котором есть «Конец» у баланса (форма 1, код 1600), выручки (2110) или чистой прибыли
// (2400); показатели других годов в блок не идут. Суммы — в рублях строкой (тыс. руб × 1000), как у реестра.
export function financeStandard(standard) {
  const years = Object.values(standard).flatMap((v) => Object.keys(v).map(Number))
  if (!years.length) return { year: null, balance: null, revenue: null, netProfit: null }
  const year = Math.max(...years)
  return {
    year,
    balance: standard.balance[String(year)] ?? null,
    revenue: standard.revenue[String(year)] ?? null,
    netProfit: standard.netProfit[String(year)] ?? null,
  }
}

// ── Таблицы по годам и периодам ─────────────────────────────────────────────────────────────────────────
// Заголовок: первая строка, где правее A есть хотя бы один столбец с годом (или периодом). Строки: подпись в A, значения по столбцам;
// подписи-сноски («*Все суммы…») и пустые подписи пропускаются.
function readTable(grid, ctx, headerOf, valueOf, { rowLimit, columnLimit, columnKey }) {
  const columns = []
  let headerRow = null
  for (const row of grid.rows) {
    const found = []
    for (const [col, cell] of row.cells) {
      if (col < 2) continue
      const key = headerOf(cell)
      if (key !== null) found.push({ col, key })
    }
    if (!found.length) continue
    headerRow = row.n
    columns.push(...found)
    const used = new Set(found.map((f) => f.col))
    for (const [col, cell] of row.cells) if (col >= 2 && !used.has(col)) warnUnknownColumn(grid, ctx, cell)
    break
  }
  if (headerRow === null) {
    ctx.warn(`${columnKey}: не распознаны столбцы листа`)
    return null
  }
  const rows = []
  for (const row of grid.rows) {
    if (row.n <= headerRow) continue
    const name = textOf(cellsOf(row, 1), ctx)
    if (!name || name.startsWith('*')) continue
    const values = {}
    for (const { col, key } of columns) {
      const cell = cellsOf(row, col)
      if (!cell) continue
      const v = valueOf(cell)
      if (v === null) ctx.warn(`${columnKey}: значение не распознано`)
      else values[key] = v
    }
    rows.push({ name, values })
  }
  const keys = [...new Set(columns.map((c) => c.key))].sort()
  const kept = keys.length > columnLimit.max ? ctx.cap([...keys].reverse(), columnLimit.max, columnLimit.name).reverse() : keys
  const keptSet = new Set(kept)
  const out = ctx.cap(rows, rowLimit.max, rowLimit.name).map((r) => ({
    name: r.name, values: Object.fromEntries(Object.entries(r.values).filter(([k]) => keptSet.has(k))),
  }))
  return { keys: kept, rows: out }
}

const yearKey = (cell) => { const y = yearOf(cell); return y === null ? null : String(y) }

// Сноски под таблицей (строки, начинающиеся с «*»): объясняют, на какую дату и в каких единицах даны суммы.
function footnotes(grid, ctx, key) {
  const notes = grid.rows
    .filter((row) => rawTextOf(cellsOf(row, 1))?.startsWith('*'))
    .map((row) => longTextOf(cellsOf(row, 1), ctx))
  return ctx.cap(notes, ctx.limits.list, key)
}

// Налоги, уплаченные по годам, руб.
export function parseTaxesPaid(grid, ctx) {
  const L = ctx.limits
  const t = readTable(grid, ctx, yearKey, numberOf, {
    rowLimit: { max: L.taxRows, name: 'taxesPaid.rows' }, columnLimit: { max: L.years, name: 'taxesPaid.years' }, columnKey: 'Налоги уплаченные',
  })
  return t && { years: t.keys.map(Number), rows: t.rows, notes: footnotes(grid, ctx, 'taxesPaid.notes') }
}

// Задолженность по налогам по месяцам, руб.
export function parseTaxDebts(grid, ctx) {
  const L = ctx.limits
  const t = readTable(grid, ctx, periodOf, numberOf, {
    rowLimit: { max: L.taxRows, name: 'taxDebts.rows' }, columnLimit: { max: L.periods, name: 'taxDebts.periods' }, columnKey: 'Налоги задолженность',
  })
  return t && { periods: t.keys, rows: t.rows, notes: footnotes(grid, ctx, 'taxDebts.notes') }
}

// Налоговая нагрузка: значения строками как есть («6,36 %», «-»).
export function parseTaxBurden(grid, ctx) {
  const L = ctx.limits
  const text = (cell) => (cell.kind === 'text' || cell.kind === 'number' ? textOf(cell, ctx) : null)
  const t = readTable(grid, ctx, yearKey, text, {
    rowLimit: { max: L.taxRows, name: 'taxBurden.rows' }, columnLimit: { max: L.years, name: 'taxBurden.years' }, columnKey: 'Налоговая нагрузка',
  })
  return t && { years: t.keys.map(Number), rows: t.rows }
}

// ── Арбитраж ────────────────────────────────────────────────────────────────────────────────────────────
// Заголовки сумм и дат сверяются по началу («Начальная сумма иска, руб.»).
const CASE_COLUMNS = [
  { key: 'date', title: 'Дата', labels: ['дата', 'дата дела'], prefix: true },
  { key: 'number', title: 'Номер', labels: ['номер'] },
  { key: 'category', title: 'Категория', labels: ['категория'] },
  { key: 'amount', title: 'Начальная сумма иска', labels: ['начальная сумма иска'], prefix: true },
  { key: 'status', title: 'Статус', labels: ['статус'] },
  // Заголовки с переводом строки («Истцы\nНаименование (ИНН, ОГРН)») — сверяются по началу.
  { key: 'plaintiffs', title: 'Истцы', labels: ['истцы'], prefix: true },
  { key: 'defendants', title: 'Ответчики', labels: ['ответчики'], prefix: true },
  { key: 'thirdParties', title: 'Третьи лица', labels: ['третьи лица'], prefix: true },
  { key: 'interestedParties', title: 'Заинт. лица', labels: ['заинт. лица', 'заинтересованные лица'], prefix: true },
  { key: 'instances', title: 'Инстанции', labels: ['инстанции'], prefix: true },
  { key: 'annotation', title: 'Аннотация', labels: ['аннотация'], prefix: true },
]
const PARTY_KEYS = ['plaintiffs', 'defendants', 'thirdParties', 'interestedParties']
const TEXT_KEYS = ['instances', 'annotation']

// Дела одной роли (лист «Арбитраж – истец» / «Арбитраж – ответчик»). Стороны — списками участников, инстанции и аннотация — текстом с
// переносами; ключ стороны или текста есть у дела, только если столбец есть на листе. Нераспознанные дата и сумма («в марте 2025») не
// теряются: они в note дела. Строка пропускается, только если пусты все ячейки распознанных столбцов (и это не сноска «*…»).
// → { cases: [{ date, number, category, amountRub, status, plaintiffs?, …, annotation?, note?, amountText }] (все дела листа, новые сверху) }
// или null, если заголовок не распознан.
export function parseArbitrationSheet(grid, ctx, role) {
  const found = findColumns(grid, CASE_COLUMNS)
  if (!found || found.cols.date === undefined) {
    ctx.warn(`Арбитраж (${role}): не распознаны столбцы листа`)
    return null
  }
  checkHeader(grid, ctx, CASE_COLUMNS, found)
  const { cols, headerRow } = found
  const cases = []
  const money = (cell) => { const v = rublesOf(cell); return v === INVALID ? null : v }
  for (const row of grid.rows) {
    if (row.n <= headerRow || isEmptyCaseRow(row, cols)) continue
    const r = rowReader(grid, ctx, found, row)
    const date = r.date('date')
    const number = r.t('number')
    const amount = r.value('amount', money)
    const item = { date, number, category: r.t('category'), amountRub: amount === null ? null : Number(amount), status: r.t('status') }
    for (const key of PARTY_KEYS) if (r.has(key)) item[key] = parseCaseParties(cellsOf(row, cols[key]), ctx)
    for (const key of TEXT_KEYS) if (r.has(key)) item[key] = r.long(key)
    r.noted(item).amountText = amount
    cases.push(item)
  }
  // Новые сверху; дела без даты — в конце; порядок равных сохраняется.
  const sorted = cases.map((c, i) => [c, i]).sort(([a, i], [b, j]) => {
    if (a.date === b.date) return i - j
    if (a.date === null) return 1
    if (b.date === null) return -1
    return a.date < b.date ? 1 : -1
  }).map(([c]) => c)
  return { cases: sorted }
}

// Пусты все ячейки распознанных столбцов (формула и ошибка — не пустота) либо заполнена одна, и это сноска «*…».
function isEmptyCaseRow(row, cols) {
  const filled = Object.values(cols)
    .map((col) => cellsOf(row, col))
    .filter((cell) => cell && !((cell.kind === 'text' || cell.kind === 'number') && rawTextOf(cell) === null))
  return filled.length === 0 || (filled.length === 1 && Boolean(rawTextOf(filled[0])?.startsWith('*')))
}

// Дела за 12 месяцев до даты отчёта: (дата отчёта − 12 месяцев, дата отчёта] по дате дела. Дела без даты и позже даты отчёта не считаются.
// → { count, amount } — amount в рублях строкой (как у реестра: там столбец в тыс. руб переводится в рубли).
export function arbitrationWindow(cases, reportDate) {
  if (!reportDate) return { count: null, amount: null }
  const from = yearBefore(reportDate)
  const inside = cases.filter((c) => c.date !== null && c.date > from && c.date <= reportDate)
  return { count: inside.length, amount: sumRubles(inside.map((c) => c.amountText).filter((a) => a !== null)) }
}

// Дело для details: без служебного amountText.
export function caseForDetails(c) {
  const item = { ...c }
  delete item.amountText
  return item
}

// ── Лизинг, лицензии, СРО, ЭКГ ──────────────────────────────────────────────────────────────────────────
// Дата или число из ячейки. Непустая, но не распознанная («Бессрочно») не теряется: строка «<заголовок>: <значение>» в notes и замечание.
function typed(grid, ctx, found, row, key, read, notes) {
  const col = found.cols[key]
  if (col === undefined) return null
  const cell = cellsOf(row, col)
  const value = read(cell)
  if (value !== null || !cell) return value
  const raw = rawTextOf(cell)
  if (raw !== null && NO_VALUE.has(raw)) return null
  const title = headerTitle(headerRowOf(grid, found.headerRow).cells.get(col))
  ctx.warn(`Лист «${grid.name}»: значение в столбце «${title}» не распознано`)
  if (raw !== null) notes.push(`${title}: ${ctx.clip(raw)}`)
  return null
}

// Значения ячеек одной строки листа-списка: t — строка, long — длинный текст, date и number — с переносом нераспознанного в note.
function rowReader(grid, ctx, found, row) {
  const notes = []
  const cell = (key) => (found.cols[key] === undefined ? null : cellsOf(row, found.cols[key]))
  return {
    t: (key) => textOf(cell(key), ctx),
    long: (key) => longTextOf(cell(key), ctx),
    date: (key) => typed(grid, ctx, found, row, key, (c) => dateOf(c, ctx), notes),
    number: (key) => typed(grid, ctx, found, row, key, numberOf, notes),
    value: (key, read) => typed(grid, ctx, found, row, key, read, notes),
    has: (key) => found.cols[key] !== undefined,
    // Ключ note есть, только когда есть нераспознанное.
    noted(item) {
      if (notes.length) item.note = ctx.clip(notes.join('\n'), ctx.limits.longChars)
      return item
    },
    // Элемент листа; без единого значения — null.
    done(item) {
      return Object.values(this.noted(item)).every((v) => v === null) ? null : item
    },
  }
}

// Общий разбор листа-списка: spec — столбцы; make(reader) → объект или null. Строки без значений пропускаются.
// Нет нужных столбцов — null (это не тот лист: прежние сведения заменять нечем).
function parseList(grid, ctx, specs, { sheet, limit, key, required, make }) {
  const found = findColumns(grid, specs)
  if (!found || found.cols[required] === undefined) {
    ctx.warn(`${sheet}: не распознаны столбцы листа`)
    return null
  }
  checkHeader(grid, ctx, specs, found)
  const out = []
  for (const row of grid.rows) {
    if (row.n <= found.headerRow) continue
    const item = make(rowReader(grid, ctx, found, row))
    if (item) out.push(item)
  }
  return ctx.cap(out, limit, key)
}

// Значения столбцов, ключ которых есть у элемента, только если столбец есть на листе.
function addText(item, reader, keys, read = reader.t) {
  for (const key of keys) if (reader.has(key)) item[key] = read(key)
  return item
}

const LEASING_COLUMNS = [
  { key: 'number', title: 'Номер договора', labels: ['номер договора'] },
  { key: 'lessor', title: 'Лизингодатель', labels: ['лизингодатель'] },
  { key: 'startDate', title: 'Дата начала действия договора лизинга', labels: ['дата начала'], prefix: true },
  { key: 'plannedEndDate', title: 'Планируемая дата окончания действия договора лизинга', labels: ['планируемая дата окончания'], prefix: true },
  { key: 'subject', title: 'Предмет лизинга', labels: ['предмет лизинга'] },
  { key: 'status', title: 'Статус', labels: ['статус'] },
  { key: 'endDate', title: 'Дата завершения', labels: ['дата завершения'], prefix: true },
  { key: 'endReason', title: 'Причина завершения', labels: ['причина завершения'] },
  { key: 'lessee', title: 'Лизингополучатель', labels: ['лизингополучатель'] },
  { key: 'sublease', title: 'Признак сублизинга', labels: ['признак сублизинга'] },
]

export function parseLeasing(grid, ctx) {
  return parseList(grid, ctx, LEASING_COLUMNS, {
    sheet: 'Лизинг', limit: ctx.limits.leasing, key: 'leasing', required: 'number',
    make(r) {
      const item = {
        number: r.t('number'), lessor: r.t('lessor'), startDate: r.date('startDate'), plannedEndDate: r.date('plannedEndDate'),
        subject: r.long('subject'), status: r.t('status'), endDate: r.date('endDate'), endReason: r.t('endReason'),
      }
      return r.done(addText(item, r, ['lessee', 'sublease']))
    },
  })
}

const LICENSE_COLUMNS = [
  { key: 'source', title: 'Источник', labels: ['источник'], prefix: true },
  { key: 'number', title: '№', labels: ['№', 'номер'] },
  { key: 'registeredAt', title: 'Дата регистрации', labels: ['дата регистрации'], prefix: true },
  { key: 'startDate', title: 'Дата начала действия', labels: ['дата начала действия'], prefix: true },
  { key: 'endDate', title: 'Дата окончания действия', labels: ['дата окончания действия'], prefix: true },
  { key: 'status', title: 'Статус', labels: ['статус'] },
  { key: 'authority', title: 'Лицензирующий орган', labels: ['лицензирующий орган'] },
  { key: 'activity', title: 'Вид деятельности', labels: ['вид деятельности'] },
  { key: 'territory', title: 'Территория', labels: ['территория'] },
  { key: 'addresses', title: 'Адреса', labels: ['адреса'] },
  { key: 'other', title: 'Другие данные', labels: ['другие данные'] },
]

export function parseLicenses(grid, ctx) {
  return parseList(grid, ctx, LICENSE_COLUMNS, {
    sheet: 'Лицензии', limit: ctx.limits.licenses, key: 'licenses', required: 'number',
    make(r) {
      const item = {
        source: r.t('source'), number: r.t('number'), registeredAt: r.date('registeredAt'), startDate: r.date('startDate'),
        endDate: r.date('endDate'), status: r.t('status'), authority: r.t('authority'), activity: r.long('activity'),
      }
      return r.done(addText(item, r, ['territory', 'addresses', 'other'], r.long))
    },
  })
}

const SRO_COLUMNS = [
  { key: 'regNumber', title: 'Рег. номер', labels: ['рег. номер', 'рег номер'] },
  { key: 'name', title: 'Наименование СРО', labels: ['наименование сро'] },
  { key: 'memberStatus', title: 'Статус членства', labels: ['статус членства'] },
  { key: 'sroStatus', title: 'Статус СРО', labels: ['статус сро'] },
  { key: 'registeredAt', title: 'Дата регистрации', labels: ['дата регистрации'], prefix: true },
  { key: 'endedAt', title: 'Прекращено', labels: ['прекращено'], prefix: true },
  { key: 'responsibility', title: 'Ответственность', labels: ['ответственность'] },
  { key: 'basis', title: 'Основание', labels: ['основание'], prefix: true },
  // Длинные заголовки сверяются по началу.
  { key: 'rightCapital', title: 'Право в отношении объектов кап. строительства', labels: ['право в отношении объектов кап'], prefix: true },
  { key: 'rightHazardous', title: 'Право в отношении особо опасных объектов', labels: ['право в отношении особо опасных'], prefix: true },
  { key: 'rightNuclear', title: 'Право в отношении объектов использования атомной энергии', labels: ['право в отношении объектов использования'], prefix: true },
  { key: 'obligations', title: 'Обязательства', labels: ['обязательства'], prefix: true },
  { key: 'damageFund', title: 'Размер взноса в комп. фонд возмещения вреда', labels: ['размер взноса в комп. фонд возмещения вреда'], prefix: true },
  { key: 'contractFund', title: 'Размер взноса в комп. фонд обеспечения договорных обязательств', labels: ['размер взноса в комп. фонд обеспечения'], prefix: true },
]

export function parseSro(grid, ctx) {
  return parseList(grid, ctx, SRO_COLUMNS, {
    sheet: 'СРО', limit: ctx.limits.sro, key: 'sro', required: 'regNumber',
    make(r) {
      const item = {
        regNumber: r.t('regNumber'), name: r.t('name'), memberStatus: r.t('memberStatus'), sroStatus: r.t('sroStatus'),
        registeredAt: r.date('registeredAt'), endedAt: r.date('endedAt'), responsibility: r.t('responsibility'),
      }
      addText(item, r, ['basis'], r.long)
      addText(item, r, ['rightCapital', 'rightHazardous', 'rightNuclear'])
      addText(item, r, ['obligations'], r.long)
      return r.done(addText(item, r, ['damageFund', 'contractFund']))
    },
  })
}

const EKG_COLUMNS = [
  { key: 'grade', title: 'Оценка', labels: ['оценка'] },
  { key: 'status', title: 'Статус', labels: ['статус'] },
  { key: 'score', title: 'Итоговый балл', labels: ['итоговый балл'] },
  { key: 'ecology', title: 'Экология', labels: ['экология'] },
  { key: 'staff', title: 'Кадры', labels: ['кадры'] },
  { key: 'state', title: 'Государство', labels: ['государство'] },
  { key: 'more', title: 'Подробнее', labels: ['подробнее'] },
]

// ЭКГ-рейтинг: одна строка под заголовком (баллы — числа, в том числе дробные); «Подробнее» — гиперссылка на первоисточник.
// → объект, null (строки нет или она пуста) или undefined (столбцы не распознаны).
export function parseEkg(grid, ctx) {
  const found = findColumns(grid, EKG_COLUMNS)
  if (!found || found.cols.grade === undefined) {
    ctx.warn('ЭКГ-рейтинг: не распознаны столбцы листа')
    return undefined
  }
  checkHeader(grid, ctx, EKG_COLUMNS, found)
  const row = grid.rows.find((r) => r.n > found.headerRow)
  if (!row) return null
  const r = rowReader(grid, ctx, found, row)
  const ekg = { grade: r.t('grade'), status: r.t('status'), score: r.number('score'), ecology: r.number('ecology'), staff: r.number('staff'), state: r.number('state') }
  if (r.has('more')) ekg.sourceUrl = httpsUrl(grid.linkAt(row.n, found.cols.more))
  return r.done(ekg)
}
