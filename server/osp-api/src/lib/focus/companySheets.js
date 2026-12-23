// Листы детальной выгрузки «Контур.Фокус» по одной компании, кроме «Сводки и истории»: финансы, налоги, арбитраж, лизинг, лицензии,
// ЭКГ-рейтинг, СРО. Каждый разборщик получает таблицу листа (companyCells.readGrid) и ctx и возвращает данные для focus_details (контракт
// потоков §3); непонятное пропускает с предупреждением без значений ячеек. Любой лист может отсутствовать — это решает company.js.
import { INVALID, moneyValue } from './values.js'
import {
  countOf, dateOf, findColumns, foldLabel, httpsUrl, longTextOf, numberOf, parseCaseParties, periodOf, rawTextOf, rublesOf, sumRubles,
  textOf, yearBefore, yearOf,
} from './companyCells.js'

const cellsOf = (row, col) => row.cells.get(col) ?? null

// ── Финансы ─────────────────────────────────────────────────────────────────────────────────────────────
// Блок формы: строка «Форма №N» с годами (объединённая пара «Начало»/«Конец» — год в первом столбце), строка «Код / Начало / Конец», строки
// показателей. Строка без значений и без кода — подпись раздела («Оборотные активы»): она даёт group строкам под ней. В details идут
// значения «Конец» (values) и «Начало» (startValues) форм 1, 2, 3, 4 и 6, тыс. руб.
const FORM_ROW = /^форма\s*№?\s*(\d+)/
const FNS_ROW = /^(доходы|расходы) по данным фнс за (\d{4}) год/
const DETAIL_FORMS = new Set([1, 2, 3, 4, 6])
const NO_VALUE = new Set(['-', '—', '–'])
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
        if (col < 3 || (kind !== 'конец' && kind !== 'начало')) continue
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
  const finance = rows.length ? { years, rows: keptRows } : null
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
    if (found.length) { headerRow = row.n; columns.push(...found); break }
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
const CASE_COLUMNS = [
  { key: 'date', labels: ['дата'] },
  { key: 'number', labels: ['номер'] },
  { key: 'category', labels: ['категория'] },
  { key: 'amount', labels: ['начальная сумма иска'] },
  { key: 'status', labels: ['статус'] },
  // Заголовки с переводом строки («Истцы\nНаименование (ИНН, ОГРН)») — сверяются по началу.
  { key: 'plaintiffs', labels: ['истцы'], prefix: true },
  { key: 'defendants', labels: ['ответчики'], prefix: true },
  { key: 'thirdParties', labels: ['третьи лица'], prefix: true },
  { key: 'interestedParties', labels: ['заинт. лица', 'заинтересованные лица'], prefix: true },
  { key: 'instances', labels: ['инстанции'], prefix: true },
  { key: 'annotation', labels: ['аннотация'], prefix: true },
]
const PARTY_KEYS = ['plaintiffs', 'defendants', 'thirdParties', 'interestedParties']
const TEXT_KEYS = ['instances', 'annotation']

// Дела одной роли (лист «Арбитраж – истец» / «Арбитраж – ответчик»). Стороны — списками участников, инстанции и аннотация — текстом с
// переносами; ключ стороны или текста есть у дела, только если столбец есть на листе.
// → { cases: [{ date, number, category, amountRub, status, plaintiffs?, …, annotation?, amountText }] (все дела листа, новые сверху) } или
// null, если заголовок не распознан.
export function parseArbitrationSheet(grid, ctx, role) {
  const found = findColumns(grid, CASE_COLUMNS)
  if (!found || found.cols.date === undefined) {
    ctx.warn(`Арбитраж (${role}): не распознаны столбцы листа`)
    return null
  }
  const { cols, headerRow } = found
  const cases = []
  for (const row of grid.rows) {
    if (row.n <= headerRow) continue
    const date = dateOf(cellsOf(row, cols.date), ctx)
    const number = cols.number === undefined ? null : textOf(cellsOf(row, cols.number), ctx)
    if (date === null && cellsOf(row, cols.date)) ctx.warn(`Арбитраж (${role}): не распознана дата дела`)
    if (date === null && number === null) continue
    let amount = null
    if (cols.amount !== undefined) {
      amount = rublesOf(cellsOf(row, cols.amount))
      if (amount === INVALID) { ctx.warn(`Арбитраж (${role}): сумма иска не распознана`); amount = null }
    }
    const item = {
      date,
      number,
      category: cols.category === undefined ? null : textOf(cellsOf(row, cols.category), ctx),
      amountRub: amount === null ? null : Number(amount),
      status: cols.status === undefined ? null : textOf(cellsOf(row, cols.status), ctx),
    }
    for (const key of PARTY_KEYS) if (cols[key] !== undefined) item[key] = parseCaseParties(cellsOf(row, cols[key]), ctx)
    for (const key of TEXT_KEYS) if (cols[key] !== undefined) item[key] = longTextOf(cellsOf(row, cols[key]), ctx)
    item.amountText = amount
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
// Общий разбор листа-списка: spec — столбцы; make(row, cols) → объект или null. Строки без значений пропускаются.
// Нет нужных столбцов — null (это не тот лист: прежние сведения заменять нечем).
function parseList(grid, ctx, specs, { sheet, limit, key, required, make }) {
  const found = findColumns(grid, specs)
  if (!found || found.cols[required] === undefined) {
    ctx.warn(`${sheet}: не распознаны столбцы листа`)
    return null
  }
  const out = []
  for (const row of grid.rows) {
    if (row.n <= found.headerRow) continue
    const item = make(row, found.cols)
    if (item) out.push(item)
  }
  return ctx.cap(out, limit, key)
}

// Значения столбцов, ключ которых есть у элемента, только если столбец есть на листе.
function addText(item, row, cols, ctx, keys) {
  for (const key of keys) if (cols[key] !== undefined) item[key] = textOf(cellsOf(row, cols[key]), ctx)
  return item
}
const orNull = (item) => (Object.values(item).every((v) => v === null) ? null : item)

const LEASING_COLUMNS = [
  { key: 'number', labels: ['номер договора'] },
  { key: 'lessor', labels: ['лизингодатель'] },
  { key: 'startDate', labels: ['дата начала'], prefix: true },
  { key: 'plannedEndDate', labels: ['планируемая дата окончания'], prefix: true },
  { key: 'subject', labels: ['предмет лизинга'] },
  { key: 'status', labels: ['статус'] },
  { key: 'endDate', labels: ['дата завершения'] },
  { key: 'endReason', labels: ['причина завершения'] },
  { key: 'lessee', labels: ['лизингополучатель'] },
  { key: 'sublease', labels: ['признак сублизинга'] },
]

export function parseLeasing(grid, ctx) {
  const t = (row, cols, key) => (cols[key] === undefined ? null : textOf(cellsOf(row, cols[key]), ctx))
  const d = (row, cols, key) => (cols[key] === undefined ? null : dateOf(cellsOf(row, cols[key]), ctx))
  return parseList(grid, ctx, LEASING_COLUMNS, {
    sheet: 'Лизинг', limit: ctx.limits.leasing, key: 'leasing', required: 'number',
    make(row, cols) {
      const item = {
        number: t(row, cols, 'number'), lessor: t(row, cols, 'lessor'), startDate: d(row, cols, 'startDate'), plannedEndDate: d(row, cols, 'plannedEndDate'),
        subject: t(row, cols, 'subject'), status: t(row, cols, 'status'), endDate: d(row, cols, 'endDate'), endReason: t(row, cols, 'endReason'),
      }
      return orNull(addText(item, row, cols, ctx, ['lessee', 'sublease']))
    },
  })
}

const LICENSE_COLUMNS = [
  { key: 'source', labels: ['источник'], prefix: true },
  { key: 'number', labels: ['№', 'номер'] },
  { key: 'registeredAt', labels: ['дата регистрации'] },
  { key: 'startDate', labels: ['дата начала действия'] },
  { key: 'endDate', labels: ['дата окончания действия'] },
  { key: 'status', labels: ['статус'] },
  { key: 'authority', labels: ['лицензирующий орган'] },
  { key: 'activity', labels: ['вид деятельности'] },
  { key: 'territory', labels: ['территория'] },
  { key: 'addresses', labels: ['адреса'] },
  { key: 'other', labels: ['другие данные'] },
]

export function parseLicenses(grid, ctx) {
  const t = (row, cols, key) => (cols[key] === undefined ? null : textOf(cellsOf(row, cols[key]), ctx))
  const d = (row, cols, key) => (cols[key] === undefined ? null : dateOf(cellsOf(row, cols[key]), ctx))
  return parseList(grid, ctx, LICENSE_COLUMNS, {
    sheet: 'Лицензии', limit: ctx.limits.licenses, key: 'licenses', required: 'number',
    make(row, cols) {
      const item = {
        source: t(row, cols, 'source'), number: t(row, cols, 'number'), registeredAt: d(row, cols, 'registeredAt'), startDate: d(row, cols, 'startDate'),
        endDate: d(row, cols, 'endDate'), status: t(row, cols, 'status'), authority: t(row, cols, 'authority'), activity: t(row, cols, 'activity'),
      }
      return orNull(addText(item, row, cols, ctx, ['territory', 'addresses', 'other']))
    },
  })
}

const SRO_COLUMNS = [
  { key: 'regNumber', labels: ['рег. номер', 'рег номер'] },
  { key: 'name', labels: ['наименование сро'] },
  { key: 'memberStatus', labels: ['статус членства'] },
  { key: 'sroStatus', labels: ['статус сро'] },
  { key: 'registeredAt', labels: ['дата регистрации'] },
  { key: 'endedAt', labels: ['прекращено'] },
  { key: 'responsibility', labels: ['ответственность'] },
  { key: 'basis', labels: ['основание'], prefix: true },
  // Длинные заголовки сверяются по началу.
  { key: 'rightCapital', labels: ['право в отношении объектов кап'], prefix: true },
  { key: 'rightHazardous', labels: ['право в отношении особо опасных'], prefix: true },
  { key: 'rightNuclear', labels: ['право в отношении объектов использования'], prefix: true },
  { key: 'obligations', labels: ['обязательства'], prefix: true },
  { key: 'damageFund', labels: ['размер взноса в комп. фонд возмещения вреда'], prefix: true },
  { key: 'contractFund', labels: ['размер взноса в комп. фонд обеспечения'], prefix: true },
]
const SRO_EXTRA = ['basis', 'rightCapital', 'rightHazardous', 'rightNuclear', 'obligations', 'damageFund', 'contractFund']

export function parseSro(grid, ctx) {
  const t = (row, cols, key) => (cols[key] === undefined ? null : textOf(cellsOf(row, cols[key]), ctx))
  const d = (row, cols, key) => (cols[key] === undefined ? null : dateOf(cellsOf(row, cols[key]), ctx))
  return parseList(grid, ctx, SRO_COLUMNS, {
    sheet: 'СРО', limit: ctx.limits.sro, key: 'sro', required: 'regNumber',
    make(row, cols) {
      const item = {
        regNumber: t(row, cols, 'regNumber'), name: t(row, cols, 'name'), memberStatus: t(row, cols, 'memberStatus'), sroStatus: t(row, cols, 'sroStatus'),
        registeredAt: d(row, cols, 'registeredAt'), endedAt: d(row, cols, 'endedAt'), responsibility: t(row, cols, 'responsibility'),
      }
      return orNull(addText(item, row, cols, ctx, SRO_EXTRA))
    },
  })
}

const EKG_COLUMNS = [
  { key: 'grade', labels: ['оценка'] },
  { key: 'status', labels: ['статус'] },
  { key: 'score', labels: ['итоговый балл'] },
  { key: 'ecology', labels: ['экология'] },
  { key: 'staff', labels: ['кадры'] },
  { key: 'state', labels: ['государство'] },
  { key: 'more', labels: ['подробнее'] },
]

// ЭКГ-рейтинг: одна строка под заголовком (баллы — числа в тексте); «Подробнее» — гиперссылка на первоисточник.
// → объект, null (строки нет или она пуста) или undefined (столбцы не распознаны).
export function parseEkg(grid, ctx) {
  const found = findColumns(grid, EKG_COLUMNS)
  if (!found || found.cols.grade === undefined) {
    ctx.warn('ЭКГ-рейтинг: не распознаны столбцы листа')
    return undefined
  }
  const { cols } = found
  const row = grid.rows.find((r) => r.n > found.headerRow)
  if (!row) return null
  const score = (key) => (cols[key] === undefined ? null : countOf(cellsOf(row, cols[key])))
  const ekg = {
    grade: textOf(cellsOf(row, cols.grade), ctx),
    status: cols.status === undefined ? null : textOf(cellsOf(row, cols.status), ctx),
    score: score('score'),
    ecology: score('ecology'),
    staff: score('staff'),
    state: score('state'),
  }
  if (cols.more !== undefined) ekg.sourceUrl = httpsUrl(grid.linkAt(row.n, cols.more))
  return orNull(ekg)
}

