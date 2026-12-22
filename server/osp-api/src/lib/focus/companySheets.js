// Листы детальной выгрузки «Контур.Фокус» по одной компании, кроме «Сводки и истории»: финансы, налоги, арбитраж, лизинг, лицензии,
// ЭКГ-рейтинг, СРО. Каждый разборщик получает таблицу листа (companyCells.readGrid) и ctx и возвращает данные для focus_details (контракт
// потоков §3); непонятное пропускает с предупреждением без значений ячеек. Любой лист может отсутствовать — это решает company.js.
import { INVALID, moneyValue } from './values.js'
import {
  countOf, dateOf, findColumns, foldLabel, numberOf, periodOf, rublesOf, sumRubles, textOf, yearBefore, yearOf,
} from './companyCells.js'

const cellsOf = (row, col) => row.cells.get(col) ?? null

// ── Финансы ─────────────────────────────────────────────────────────────────────────────────────────────
// Блок формы: строка «Форма №N» с годами (объединённая пара «Начало»/«Конец» — год в первом столбце), строка «Код / Начало / Конец», строки с
// четырёхзначным кодом. В details идёт значение «Конец» года (тыс. руб) форм 1 и 2; формы 3, 4 и 6 пропускаются.
const FORM_ROW = /^форма\s*№?\s*(\d+)/
const FNS_ROW = /^(доходы|расходы) по данным фнс за (\d{4}) год/
const DETAIL_FORMS = new Set([1, 2])
// Показатели стандартного блока «Финансы»: форма, код и поле; значение тыс. руб → рубли строкой без чисел с плавающей точкой (moneyValue).
const STANDARD = [{ form: 1, code: '1600', field: 'balance' }, { form: 2, code: '2110', field: 'revenue' }, { form: 2, code: '2400', field: 'netProfit' }]

export function parseFinance(grid, ctx) {
  const L = ctx.limits
  const rows = []
  const standard = { balance: {}, revenue: {}, netProfit: {} } // поле → { 'год': рубли строкой }
  let fns = null
  let form = null // { n, years: [{ col, year }], ends: Map(столбец → год) | null }
  for (const row of grid.rows) {
    const label = foldLabel(textOf(cellsOf(row, 1), ctx) ?? '')
    const fnsMatch = FNS_ROW.exec(label)
    if (fnsMatch) {
      const value = numberOf(cellsOf(row, 2))
      if (value === null) { ctx.warn('Финансы: не распознано значение «по данным ФНС»'); continue }
      fns ??= { year: Number(fnsMatch[2]), incomeThousandRub: null, expensesThousandRub: null }
      if (Number(fnsMatch[2]) !== fns.year) ctx.warn('Финансы: годы строк «по данным ФНС» различаются')
      else fns[fnsMatch[1] === 'доходы' ? 'incomeThousandRub' : 'expensesThousandRub'] = value
      continue
    }
    const formMatch = FORM_ROW.exec(label)
    if (formMatch) {
      const years = []
      for (const [col, cell] of row.cells) {
        const y = yearOf(cell)
        if (col >= 3 && y !== null) years.push({ col, year: y })
      }
      form = { n: Number(formMatch[1]), years: years.sort((a, b) => a.col - b.col), ends: null }
      continue
    }
    if (!form) continue
    if (form.ends === null) {
      // Строка заголовка столбцов: «Код» в B и «Начало»/«Конец» над значениями; год столбца — ближайший слева год формы.
      if (foldLabel(textOf(cellsOf(row, 2), ctx) ?? '') !== 'код') continue
      const ends = new Map()
      for (const [col, cell] of row.cells) {
        if (col < 3 || foldLabel(cell.text) !== 'конец') continue
        const year = [...form.years].reverse().find((y) => y.col <= col)
        if (year) ends.set(col, year.year)
      }
      form.ends = ends
      continue
    }
    if (!DETAIL_FORMS.has(form.n)) continue
    const code = textOf(cellsOf(row, 2), ctx)
    if (!code || !/^\d{4}$/.test(code)) continue
    const values = {}
    const std = STANDARD.find((x) => x.form === form.n && x.code === code)
    for (const [col, year] of form.ends) {
      const v = numberOf(cellsOf(row, col))
      if (v === null) continue
      values[String(year)] = v
      if (std) {
        const exact = moneyValue(cellsOf(row, col), { thousands: true })
        if (exact !== INVALID && exact !== null) standard[std.field][String(year)] = exact
      }
    }
    if (Object.keys(values).length === 0) continue
    rows.push({ form: form.n, code, name: textOf(cellsOf(row, 1), ctx) ?? code, values })
  }

  const yearSet = new Set()
  for (const r of rows) for (const y of Object.keys(r.values)) yearSet.add(Number(y))
  const allYears = [...yearSet].sort((a, b) => a - b)
  const years = allYears.length > L.years ? ctx.cap([...allYears].reverse(), L.years, 'finance.years').reverse() : allYears
  // Значения — только по оставленным годам оси (контракт §3: values читаются по перечисленным в years; выдача лишние годы всё равно отбросит).
  const keptYears = new Set(years.map(String))
  const keptRows = ctx.cap(rows, L.financeRows, 'finance.rows').map((r) => ({
    ...r, values: Object.fromEntries(Object.entries(r.values).filter(([k]) => keptYears.has(k))),
  }))
  const finance = rows.length ? { years, rows: keptRows } : null
  return { finance, fns, standard }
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
  if (headerRow === null) return null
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

// Налоги, уплаченные по годам, руб.
export function parseTaxesPaid(grid, ctx) {
  const L = ctx.limits
  const t = readTable(grid, ctx, yearKey, numberOf, {
    rowLimit: { max: L.taxRows, name: 'taxesPaid.rows' }, columnLimit: { max: L.years, name: 'taxesPaid.years' }, columnKey: 'Налоги уплаченные',
  })
  return t && { years: t.keys.map(Number), rows: t.rows }
}

// Задолженность по налогам по месяцам, руб.
export function parseTaxDebts(grid, ctx) {
  const L = ctx.limits
  const t = readTable(grid, ctx, periodOf, numberOf, {
    rowLimit: { max: L.taxRows, name: 'taxDebts.rows' }, columnLimit: { max: L.periods, name: 'taxDebts.periods' }, columnKey: 'Налоги задолженность',
  })
  return t && { periods: t.keys, rows: t.rows }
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
]

// Дела одной роли (лист «Арбитраж – истец» / «Арбитраж – ответчик»). Колонки сторон, инстанций и аннотаций не читаются.
// → { cases: [{ date, number, category, amountRub, status, amountText }] (все дела листа, новые сверху) } или null, если заголовок не распознан.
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
    cases.push({
      date,
      number,
      category: cols.category === undefined ? null : textOf(cellsOf(row, cols.category), ctx),
      amountRub: amount === null ? null : Number(amount),
      status: cols.status === undefined ? null : textOf(cellsOf(row, cols.status), ctx),
      amountText: amount,
    })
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
export const caseForDetails = (c) => ({ date: c.date, number: c.number, category: c.category, amountRub: c.amountRub, status: c.status })

// ── Лизинг, лицензии, СРО, ЭКГ ──────────────────────────────────────────────────────────────────────────
// Общий разбор листа-списка: spec — столбцы; make(row, cols) → объект или null. Строки без значений пропускаются.
function parseList(grid, ctx, specs, { sheet, limit, key, required, make }) {
  const found = findColumns(grid, specs)
  if (!found || found.cols[required] === undefined) {
    ctx.warn(`${sheet}: не распознаны столбцы листа`)
    return []
  }
  const out = []
  for (const row of grid.rows) {
    if (row.n <= found.headerRow) continue
    const item = make(row, found.cols)
    if (item) out.push(item)
  }
  return ctx.cap(out, limit, key)
}

const LEASING_COLUMNS = [
  { key: 'number', labels: ['номер договора'] },
  { key: 'lessor', labels: ['лизингодатель'] },
  { key: 'startDate', labels: ['дата начала'], prefix: true },
  { key: 'plannedEndDate', labels: ['планируемая дата окончания'], prefix: true },
  { key: 'subject', labels: ['предмет лизинга'] },
  { key: 'status', labels: ['статус'] },
  { key: 'endDate', labels: ['дата завершения'] },
  { key: 'endReason', labels: ['причина завершения'] },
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
      return Object.values(item).every((v) => v === null) ? null : item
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
      return Object.values(item).every((v) => v === null) ? null : item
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
]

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
      return Object.values(item).every((v) => v === null) ? null : item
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
]

// ЭКГ-рейтинг: одна строка под заголовком (баллы — числа в тексте).
export function parseEkg(grid, ctx) {
  const found = findColumns(grid, EKG_COLUMNS)
  if (!found || found.cols.grade === undefined) {
    ctx.warn('ЭКГ-рейтинг: не распознаны столбцы листа')
    return null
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
  return Object.values(ekg).every((v) => v === null) ? null : ekg
}

