// Вкладка «ГПР» карточки объекта: чистая модель графика — без React, без сети, без src/api (работает в браузере и под node:
// проверяется tests/tender/gpr-model.test.mjs). Здесь: вид строки, дерево, сравнение срока этапа со строкой ДГП, предупреждение
// о выходе за даты укрупнённой строки, поиск и фильтры, шкала (кварталы и месяцы), сопоставление строк новой редакции
// (matchRevision) и сборка p_map для gpr_import. Разбор файлов-источников — в gprImport.js.
//
// Формы данных. Строка графика — либо строка БД (row_key, parent_key, sort_no, pos_no, code, work_type, name, start|start_date,
// end|end_date, sheet, md_line, md_text), либо строка разбора файла (source_id, parent_source_id, те же поля). Даты — 'YYYY-MM-DD'
// или null; считаем в календарных днях по UTC, без часовых поясов. Договор ГПР — { id, number|contract_number,
// counterparty|counterparty_name, stages: [{ id, name, start|start_date, end|end_date, row_key, sort_no|sort }] }.

// ———— Тексты ————

export const GPR_TEXT = {
  clarify: 'Требует уточнения',
  dgpUncertain: 'Срок ДГП требует уточнения',
  rowMissing: 'Строка ДГП отсутствует в действующей редакции',
  parentOverflow: 'Срок выходит за даты укрупнённой строки',
}

export const KIND = { PERIOD: 'period', MILESTONE: 'milestone', CONFLICT: 'conflict', UNDATED: 'undated' }

// Фильтры вкладки в порядке показа.
export const GPR_FILTERS = [
  { id: 'all', label: 'Все работы' },
  { id: 'contracts', label: 'С договорами подряда' },
  { id: 'deviations', label: 'С выходом за сроки' },
  { id: 'clarify', label: GPR_TEXT.clarify },
]

// Предел строк в одной загрузке (тот же предел проверяет gpr_import).
export const GPR_MAX_ROWS = 5000

// Пределы полей загрузки — те же, что проверяет gpr_import (migration/yandex/20270313_object_gpr.sql: gpr_norm_row, gpr_norm_rows,
// gpr_norm_source). Длины — в символах после обрезки пробелов. Разбор файлов (gprImport.js) отклоняет превышение с номером
// строки файла раньше базы; интерфейс берёт пределы отсюда, а не держит свои числа.
export const GPR_LIMITS = {
  sourceId: 100, // source_id и parent_source_id; без пробелов
  name: 1000,
  code: 100,
  posNo: 50,
  workType: 300,
  mdText: 4000,
  sheet: 100000, // лист: целое от 1
  mdLine: 100000000, // строка MD: целое от 1
  sortNo: 1000000,
  depth: 50, // уровней вложенности
  dateMin: '2000-01-01',
  dateMax: '2100-12-31',
  milestones: 50, // контрольных сроков
  milestoneNo: 20,
  milestoneLabel: 1000,
  sourceLines: 300, // строк договора-основания
  sourceLineKey: 20,
  sourceLineText: 4000,
  contractNo: 100,
  title: 500, // заголовок редакции
  basisLabel: 500, // основание редакции
}

// ———— Даты ————

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86400000

// Номер дня от 1970-01-01 (UTC) или NaN, если строка не календарная дата.
export function isoToDay(iso) {
  if (typeof iso !== 'string') return NaN
  const m = ISO_RE.exec(iso)
  if (!m) return NaN
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 1900 || y > 2199) return NaN
  const t = Date.UTC(y, mo - 1, d)
  const dt = new Date(t)
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return NaN
  return Math.round(t / DAY_MS)
}

export const isIsoDate = (iso) => !Number.isNaN(isoToDay(iso))

export function dayToIso(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

export function addDays(iso, n) {
  const day = isoToDay(iso)
  return Number.isNaN(day) ? null : dayToIso(day + n)
}

// Календарных дней от a до b (b позже a — положительное число).
export function daysBetween(a, b) {
  return isoToDay(b) - isoToDay(a)
}

// 'ДД.ММ.ГГГГ' (или 'Д.М.ГГГГ', со звёздочками и «г.») → 'ГГГГ-ММ-ДД'; не календарная дата → null.
export function parseRuDate(text) {
  const s = String(text ?? '').replace(/[*\s]+/g, ' ').trim().replace(/\s*г\.?$/i, '')
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s)
  if (!m) return null
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return isIsoDate(iso) ? iso : null
}

export function formatDateRu(iso) {
  return isIsoDate(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : ''
}

// «день / дня / дней» для n календарных дней: 1, 21, 101 — день; 2–4, 22–24 — дня; 5–20, 11–14, 111–114 — дней.
export function pluralDays(n) {
  const a = Math.abs(Math.trunc(n))
  const last = a % 10
  const two = a % 100
  if (two >= 11 && two <= 14) return 'дней'
  if (last === 1) return 'день'
  if (last >= 2 && last <= 4) return 'дня'
  return 'дней'
}

export const daysPhrase = (n) => `${Math.abs(Math.trunc(n))} ${pluralDays(n)}`

const asDate = (v) => (typeof v === 'string' && isIsoDate(v.slice(0, 10)) ? v.slice(0, 10) : null)

// ———— Доступ к полям (строка БД или строка разбора файла) ————

export const rowKeyOf = (row) => row?.row_key ?? row?.source_id ?? null
export const parentKeyOf = (row) => row?.parent_key ?? row?.parent_source_id ?? null
export const startOf = (x) => asDate(x?.start ?? x?.start_date)
export const endOf = (x) => asDate(x?.end ?? x?.end_date)

// ———— Вид строки ————
// Правило общее с базой (gpr_import): обе даты и окончание раньше начала — conflict; нет обеих — undated; ровно одна — milestone;
// иначе period. «Требует уточнения» — conflict и undated.

export function rowKind(row) {
  const s = startOf(row)
  const e = endOf(row)
  if (s && e) return e < s ? KIND.CONFLICT : KIND.PERIOD
  if (!s && !e) return KIND.UNDATED
  return KIND.MILESTONE
}

export function needsClarification(row) {
  const k = rowKind(row)
  return k === KIND.CONFLICT || k === KIND.UNDATED
}

// ———— Дерево ————

// Узел: { key, row, parent, children, depth, index }. Строка с неизвестным родителем и строки цикла становятся корнями.
// Порядок детей — sort_no (если он есть у обоих), иначе порядок во входном списке.
export function buildTree(rows) {
  const list = Array.isArray(rows) ? rows : []
  const nodes = new Map()
  list.forEach((row, index) => {
    const key = rowKeyOf(row)
    if (key == null || nodes.has(key)) return
    nodes.set(key, { key, row, parent: null, children: [], depth: 0, index })
  })
  const roots = []
  for (const node of nodes.values()) {
    const pk = parentKeyOf(node.row)
    const parent = pk != null && pk !== node.key ? nodes.get(pk) : null
    let cyclic = false
    for (let p = parent; p; p = p.parent) {
      if (p === node) { cyclic = true; break }
    }
    if (parent && !cyclic) {
      node.parent = parent
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }
  const byOrder = (a, b) => {
    const sa = a.row.sort_no
    const sb = b.row.sort_no
    if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb
    return a.index - b.index
  }
  roots.sort(byOrder)
  const order = []
  const stack = [...roots].reverse()
  while (stack.length) {
    const node = stack.pop()
    node.children.sort(byOrder)
    node.depth = node.parent ? node.parent.depth + 1 : 0
    order.push(node)
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
  }
  return { nodes, roots, order }
}

// Ключи предков строки (от ближайшего к корню).
export function ancestorKeys(tree, key) {
  const out = []
  for (let p = tree.nodes.get(key)?.parent; p; p = p.parent) out.push(p.key)
  return out
}

// Ключи строк, у которых есть дети (то, что можно раскрыть).
export function expandableKeys(tree) {
  const out = new Set()
  for (const node of tree.order) if (node.children.length) out.add(node.key)
  return out
}

// «Раскрыть все» / «Свернуть все».
export const expandAllKeys = (tree) => expandableKeys(tree)
export const collapseAllKeys = () => new Set()

// Раскрыты строки до глубины depth (0 — только корни свёрнуты; 1 — раскрыты корни и т. д.).
export function expandedToDepth(tree, depth) {
  const out = new Set()
  for (const node of tree.order) if (node.children.length && node.depth < depth) out.add(node.key)
  return out
}

// Строки в порядке показа: узел виден, если все предки раскрыты (expanded — Set ключей; null — раскрыто всё) и он входит
// в visible (Set ключей; null — все). Элемент: { key, node, row, depth, hasChildren, expanded }.
export function flattenTree(tree, { expanded = null, visible = null } = {}) {
  const out = []
  const isVisible = (n) => !visible || visible.has(n.key)
  const stack = []
  for (let i = tree.roots.length - 1; i >= 0; i -= 1) stack.push(tree.roots[i])
  while (stack.length) {
    const node = stack.pop()
    if (!isVisible(node)) continue
    const kids = node.children.filter(isVisible)
    const open = kids.length > 0 && (expanded == null || expanded.has(node.key))
    out.push({ key: node.key, node, row: node.row, depth: node.depth, hasChildren: kids.length > 0, expanded: open })
    if (open) for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i])
  }
  return out
}

// ———— Сравнение этапа со строкой ДГП ————

// Результат: { status, deviates, startEarlierDays, endLaterDays, messages, note }.
// status: 'ok' | 'deviation' | 'uncertain' (веха или «Требует уточнения») | 'missing_row' | 'incomplete' (у этапа нет обеих дат).
// Отклонения считаются только при сопоставимых сроках: строка — period, у этапа обе даты. Ранний старт — «Начало раньше на N
// дней», позднее окончание — «Окончание позже на N дней»; позднее начало и раннее окончание отклонением не считаются.
export function compareStage(row, stage) {
  const res = { status: 'ok', deviates: false, startEarlierDays: 0, endLaterDays: 0, messages: [], note: null }
  if (!row) return { ...res, status: 'missing_row', note: GPR_TEXT.rowMissing }
  if (rowKind(row) !== KIND.PERIOD) return { ...res, status: 'uncertain', note: GPR_TEXT.dgpUncertain }
  const ss = startOf(stage)
  const se = endOf(stage)
  if (!ss || !se || se < ss) return { ...res, status: 'incomplete' }
  const early = Math.max(0, daysBetween(ss, startOf(row)))
  const late = Math.max(0, daysBetween(endOf(row), se))
  if (early) res.messages.push(`Начало раньше на ${daysPhrase(early)}`)
  if (late) res.messages.push(`Окончание позже на ${daysPhrase(late)}`)
  return { ...res, status: early || late ? 'deviation' : 'ok', deviates: Boolean(early || late), startEarlierDays: early, endLaterDays: late }
}

// Предупреждение «срок выходит за даты укрупнённой строки»: даты строки (у вехи — её единственная дата) шире периода
// родителя. Родитель-веха, «Требует уточнения» или дочерняя строка с неверной парой дат расчёта не дают.
// Результат: null или { startBeforeDays, endAfterDays, message }.
export function parentOverflow(row, parentRow) {
  if (!row || !parentRow) return null
  if (rowKind(parentRow) !== KIND.PERIOD) return null
  const kind = rowKind(row)
  if (kind === KIND.CONFLICT || kind === KIND.UNDATED) return null
  const s = startOf(row) ?? endOf(row)
  const e = endOf(row) ?? startOf(row)
  const before = Math.max(0, daysBetween(s, startOf(parentRow)))
  const after = Math.max(0, daysBetween(endOf(parentRow), e))
  if (!before && !after) return null
  return { startBeforeDays: before, endAfterDays: after, message: GPR_TEXT.parentOverflow }
}

// ———— Разбор состояния вкладки: строки + договоры ————

const stageOrder = (a, b) => {
  const na = a.sort_no ?? a.sort ?? 0
  const nb = b.sort_no ?? b.sort ?? 0
  if (na !== nb) return na - nb
  return String(startOf(a) || '').localeCompare(String(startOf(b) || ''))
}

export const contractNumberOf = (c) => String(c?.number ?? c?.contract_number ?? '')
export const contractorNameOf = (c) => String(c?.counterparty ?? c?.counterparty_name ?? '')

// Этапы договоров по ключу строки ДГП: Map<row_key, [{ contract, stage }]>; stage без строки — в missing не попадают,
// их отделяет analyzeRows.
export function indexStages(contracts) {
  const out = new Map()
  for (const contract of contracts || []) {
    const stages = [...(contract.stages || [])].sort(stageOrder)
    for (const stage of stages) {
      const key = stage.row_key ?? null
      if (!out.has(key)) out.set(key, [])
      out.get(key).push({ contract, stage })
    }
  }
  return out
}

// Полный разбор: дерево, по каждой строке — вид, «Требует уточнения», предупреждение о родителе, этапы со сравнением;
// отдельно — этапы, чьей строки нет в действующей редакции.
// Результат: { tree, byKey: Map<key, info>, orphanStages: [{ contract, stage, cmp }], counts }.
// info: { key, row, node, kind, needsClarification, parentOverflow, items: [{ contract, stage, cmp }], hasContracts, hasDeviation }.
export function analyzeRows(rows, contracts) {
  const tree = buildTree(rows)
  const stagesByRow = indexStages(contracts)
  const byKey = new Map()
  const counts = { rows: 0, periods: 0, milestones: 0, clarify: 0, withContracts: 0, deviatingRows: 0, deviatingStages: 0, orphanStages: 0 }
  for (const node of tree.order) {
    const kind = rowKind(node.row)
    const items = (stagesByRow.get(node.key) || []).map(({ contract, stage }) => ({ contract, stage, cmp: compareStage(node.row, stage) }))
    const info = {
      key: node.key,
      row: node.row,
      node,
      kind,
      needsClarification: kind === KIND.CONFLICT || kind === KIND.UNDATED,
      parentOverflow: node.parent ? parentOverflow(node.row, node.parent.row) : null,
      items,
      hasContracts: items.length > 0,
      hasDeviation: items.some((i) => i.cmp.deviates),
    }
    byKey.set(node.key, info)
    counts.rows += 1
    if (kind === KIND.PERIOD) counts.periods += 1
    if (kind === KIND.MILESTONE) counts.milestones += 1
    if (info.needsClarification) counts.clarify += 1
    if (info.hasContracts) counts.withContracts += 1
    if (info.hasDeviation) counts.deviatingRows += 1
    counts.deviatingStages += items.filter((i) => i.cmp.deviates).length
  }
  const orphanStages = []
  for (const [key, entries] of stagesByRow) {
    if (key != null && byKey.has(key)) continue
    for (const { contract, stage } of entries) orphanStages.push({ contract, stage, cmp: compareStage(null, stage) })
  }
  counts.orphanStages = orphanStages.length
  return { tree, byKey, orphanStages, counts }
}

// ———— Поиск и фильтры ————

// Нижний регистр, ё = е, пробелы схлопнуты; знаки препинания остаются (поиск по коду «06.02-14»).
export const normalizeSearch = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

function rowHaystack(info) {
  const row = info.row
  const parts = [row.code, row.work_type, row.name]
  for (const { contract } of info.items) parts.push(contractNumberOf(contract), contractorNameOf(contract))
  return normalizeSearch(parts.filter(Boolean).join(' '))
}

const matchesFilter = (info, filter) => {
  if (filter === 'contracts') return info.hasContracts
  if (filter === 'deviations') return info.hasDeviation
  if (filter === 'clarify') return info.needsClarification
  return true
}

// Поиск по коду, виду работ, наименованию, номеру договора и названию подрядчика (все слова запроса должны встретиться;
// без учёта регистра, ё = е) вместе с фильтром (GPR_FILTERS). Строка найдена — её предки остаются в дереве.
// Результат: { active, matches: Set|null, visible: Set|null, expand: Set, orphanStages }.
// visible — найденные строки и их предки (null — фильтр не задан, видно всё); expand — предки найденных (раскрыть).
// orphanStages — этапы без строки ДГП, подходящие под запрос: фильтр «Требует уточнения» и «С договорами» показывает все,
// «С выходом за сроки» — ни одного (отклонение у них не считается), поиск — по договору, подрядчику и названию этапа.
export function applyFilter(analysis, { query = '', filter = 'all' } = {}) {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean)
  const active = tokens.length > 0 || (filter && filter !== 'all')
  if (!active) return { active: false, matches: null, visible: null, expand: new Set(), orphanStages: analysis.orphanStages }
  const matches = new Set()
  const visible = new Set()
  const expand = new Set()
  for (const info of analysis.byKey.values()) {
    if (!matchesFilter(info, filter)) continue
    if (tokens.length) {
      const hay = rowHaystack(info)
      if (!tokens.every((t) => hay.includes(t))) continue
    }
    matches.add(info.key)
    visible.add(info.key)
    for (let p = info.node.parent; p; p = p.parent) {
      visible.add(p.key)
      expand.add(p.key)
    }
  }
  const orphanStages = analysis.orphanStages.filter(({ contract, stage }) => {
    if (filter === 'deviations') return false
    if (!tokens.length) return true
    const hay = normalizeSearch(`${contractNumberOf(contract)} ${contractorNameOf(contract)} ${stage.name || ''}`)
    return tokens.every((t) => hay.includes(t))
  })
  return { active: true, matches, visible, expand, orphanStages }
}

// ———— Шкала ————

const MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const pad2 = (n) => String(n).padStart(2, '0')

// Шкала по датам всех строк и этапов: от начала квартала самой ранней даты до конца квартала самой поздней.
// Результат: null (дат нет) или { start, end, startDay, totalDays, quarters, months }; у каждого деления
// { key, label, year, start, end, left, width } — left и width доли ширины шкалы (0..1). У квартала есть quarter (1..4),
// у месяца month (1..12) и подпись label вида «июл».
export function buildScale(rows, contracts) {
  let min = Infinity
  let max = -Infinity
  const take = (iso) => {
    const d = isoToDay(iso)
    if (Number.isNaN(d)) return
    if (d < min) min = d
    if (d > max) max = d
  }
  for (const row of rows || []) { take(startOf(row)); take(endOf(row)) }
  for (const c of contracts || []) for (const st of c.stages || []) { take(startOf(st)); take(endOf(st)) }
  if (!Number.isFinite(min)) return null
  const first = new Date(min * DAY_MS)
  const last = new Date(max * DAY_MS)
  const y0 = first.getUTCFullYear()
  const q0 = Math.floor(first.getUTCMonth() / 3)
  const y1 = last.getUTCFullYear()
  const q1 = Math.floor(last.getUTCMonth() / 3)
  const startDay = Math.round(Date.UTC(y0, q0 * 3, 1) / DAY_MS)
  const endDay = Math.round(Date.UTC(y1, q1 * 3 + 3, 0) / DAY_MS)
  const totalDays = endDay - startDay + 1
  const cell = (key, label, year, from, to, extra) => ({
    key, label, year, ...extra, start: dayToIso(from), end: dayToIso(to), left: (from - startDay) / totalDays, width: (to - from + 1) / totalDays,
  })
  const quarters = []
  for (let i = y0 * 4 + q0; i <= y1 * 4 + q1; i += 1) {
    const y = Math.floor(i / 4)
    const q = i % 4
    const from = Math.round(Date.UTC(y, q * 3, 1) / DAY_MS)
    const to = Math.round(Date.UTC(y, q * 3 + 3, 0) / DAY_MS)
    quarters.push(cell(`${y}-q${q + 1}`, `${q + 1} кв. ${y}`, y, from, to, { quarter: q + 1 }))
  }
  const months = []
  for (let i = y0 * 12 + q0 * 3; i <= y1 * 12 + q1 * 3 + 2; i += 1) {
    const y = Math.floor(i / 12)
    const m = i % 12
    const from = Math.round(Date.UTC(y, m, 1) / DAY_MS)
    const to = Math.round(Date.UTC(y, m + 1, 0) / DAY_MS)
    months.push(cell(`${y}-${pad2(m + 1)}`, MONTH_SHORT[m], y, from, to, { month: m + 1 }))
  }
  return { start: dayToIso(startDay), end: dayToIso(endDay), startDay, totalDays, quarters, months }
}

// Положение полосы по датам: { left, width, point } в долях ширины шкалы. Окончание входит в полосу (день окончания занят).
// Одна дата — веха: point true, ширина один день. Нет дат, окончание раньше начала или дата вне шкалы — null.
export function barRect(scale, start, end) {
  if (!scale) return null
  const a = start || end
  const b = end || start
  if (!a) return null
  const da = isoToDay(a)
  const db = isoToDay(b)
  if (Number.isNaN(da) || Number.isNaN(db) || db < da) return null
  const from = Math.max(da, scale.startDay)
  const to = Math.min(db, scale.startDay + scale.totalDays - 1)
  if (to < from) return null
  return { left: (from - scale.startDay) / scale.totalDays, width: (to - from + 1) / scale.totalDays, point: !(start && end) }
}

// Полосы выхода этапа за сроки строки: early — часть этапа до начала строки, late — после её окончания (null, если нет).
export function deviationBars(scale, row, stage) {
  const cmp = compareStage(row, stage)
  if (!cmp.deviates) return { early: null, late: null }
  return {
    early: cmp.startEarlierDays ? barRect(scale, startOf(stage), addDays(startOf(row), -1)) : null,
    late: cmp.endLaterDays ? barRect(scale, addDays(endOf(row), 1), endOf(stage)) : null,
  }
}

// ———— Канонический набор строк ————
// Для сравнения наборов в тестах и при проверке разбора: порядок, № п/п, код, вид работ, наименование, даты и позиция родителя.
// Идентификаторы, листы и текст MD не входят (как и в отпечаток базы). Сам отпечаток считает только база.
export function canonicalRows(rows) {
  const list = rows || []
  const pos = new Map()
  list.forEach((r, i) => { const k = rowKeyOf(r); if (k != null && !pos.has(k)) pos.set(k, i) })
  return JSON.stringify(list.map((r) => {
    const pk = parentKeyOf(r)
    return [pk != null && pos.has(pk) ? pos.get(pk) : -1, r.pos_no ?? '', r.code ?? '', r.work_type ?? '', r.name ?? '', startOf(r), endOf(r)]
  }))
}

// ———— Сопоставление строк новой редакции ————

// Нормализация наименования: нижний регистр, ё = е, звёздочки и знаки препинания → пробел, пробелы схлопнуты.
export const normalizeName = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
// Нормализация кода: нижний регистр, ё = е, без пробелов и звёздочек, без точек в конце («09.04.» = «09.04»).
export const normalizeCode = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[\s*]+/g, '').replace(/\.+$/, '')

// Числа наименования по порядку: «39-м этаже» → ['39'], «1,5 м» → ['1', '5'].
export const nameNumbers = (s) => normalizeName(s).match(/\d+/g) || []

// Похожесть по расстоянию правки: 1 − расстояние / длина длиннейшей строки (строки уже нормализованы).
export function similarity(a, b) {
  if (a === b) return 1
  const n = a.length
  const m = b.length
  const max = Math.max(n, m)
  if (!max) return 1
  if (Math.abs(n - m) / max > 0.5) return 0
  let prev = Array.from({ length: m + 1 }, (_, j) => j)
  for (let i = 1; i <= n; i += 1) {
    const cur = [i]
    for (let j = 1; j <= m; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    prev = cur
  }
  return 1 - prev[m] / max
}

export const SIMILARITY_MIN = 0.9

// Бюджет ступени 2 в условных единицах стоимости: пара наименований стоит L·k + 20, где L — средняя длина нормализованного
// наименования группы, k — порог правок (десятая часть L). Группа дороже STEP2_MAX_GROUP_COST не сопоставляется, а когда сумма
// по уже взятым группам превысит STEP2_MAX_COST, не берутся и оставшиеся (дешёвые группы идут первыми). Строки пропущенных
// групп остаются «новыми» и «пропавшими» — это безопасно. В единицах 2·10⁸ ≈ 0,2–1 с на этом коде.
export const STEP2_MAX_GROUP_COST = 200000000
export const STEP2_MAX_COST = 1000000000
const pairCost = (len) => len * Math.max(1, Math.floor(len * (1 - SIMILARITY_MIN))) + 20

// Расстояние правки с порогом k (полоса шириной 2k+1, выход, как только вся строка таблицы дороже k): точное расстояние,
// если оно не больше k, иначе k + 1. Рабочие строки переиспользуются между вызовами.
let rowA = new Int32Array(512)
let rowB = new Int32Array(512)
function boundedEdits(a, b, k) {
  const n = a.length
  const m = b.length
  if (Math.abs(n - m) > k) return k + 1
  if (m + 2 > rowA.length) { rowA = new Int32Array(m + 66); rowB = new Int32Array(m + 66) }
  const inf = k + 1
  let prev = rowA
  let cur = rowB
  for (let j = 0; j <= k && j <= m; j += 1) prev[j] = j
  if (k + 1 <= m) prev[k + 1] = inf
  for (let i = 1; i <= n; i += 1) {
    const lo = Math.max(1, i - k)
    const hi = Math.min(m, i + k)
    cur[lo - 1] = lo === 1 ? Math.min(i, inf) : inf
    let rowMin = cur[lo - 1]
    const ai = a.charCodeAt(i - 1)
    for (let j = lo; j <= hi; j += 1) {
      let v = prev[j - 1] + (ai === b.charCodeAt(j - 1) ? 0 : 1)
      const up = prev[j] + 1
      if (up < v) v = up
      const left = cur[j - 1] + 1
      if (left < v) v = left
      if (v > inf) v = inf
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (hi < m) cur[hi + 1] = inf
    if (rowMin > k) return inf
    const t = prev
    prev = cur
    cur = t
  }
  return prev[m] > k ? inf : prev[m]
}

const groupBy = (list, keyFn) => {
  const m = new Map()
  for (const x of list) {
    const k = keyFn(x)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(x)
  }
  return m
}

// Сопоставление строк новой редакции (newRows — разбор файла, source_id) с действующей (prevRows — строки БД, row_key).
// Ступени (пара засчитывается, только если она единственная с обеих сторон среди ещё не сопоставленных; № п/п не признак):
//   0 — ID строки из Excel, выгруженного из портала: только при совпавшем паспорте (объект, ДЕЙСТВУЮЩАЯ редакция, отпечаток)
//       и если ключ есть в действующей редакции; для MD и HTML ключи файла не используются никогда;
//   1 — код + наименование после нормализации, точное совпадение;
//   2 — тот же непустой код, похожесть наименований ≥ 0,9, все числа в наименовании совпадают точно.
// opts: { stages: этапы действующей редакции [{ row_key, ... }], format: 'md'|'prototype'|'xlsx', fileKeys: { source_id: ID из
//         файла } (Excel), passport: паспорт Excel | null, objectId, activeRevisionId, activeFingerprint }.
// Результат:
//   pairs        — [{ source_id, row_key, step, similarity }] в порядке строк файла;
//   counts       — { prevTotal, newTotal, step0, step1, step2, matched, added, removed };
//   added        — новые строки файла без пары; removed — прежние строки без пары;
//   step2        — пары ступени 2: [{ source_id, row_key, similarity, prevName, newName, prevCode, stages, needsConfirm, keepsPrevName }];
//                  keepsPrevName — база сохранит прежнее наименование (MD и HTML, у прежней строки name_clarified), а не newName;
//   confirm      — пары ступени 2, к прежней строке которых привязаны этапы (требуют подтверждения «было → станет»);
//   orphans      — прежние строки без пары с этапами: [{ row_key, code, name, pos_no, stages, suggestions }] — выбор пары вручную
//                  из несопоставленных новых строк (suggestions — строки с тем же кодом) или «Строка пропала»;
//   passportStatus — 'none' | 'ok' | 'mismatch', passportProblems — что не совпало: 'объект' | 'редакция' | 'отпечаток';
//   step2Skipped — число строк в группах, слишком дорогих для ступени 2 по бюджету (они остались в added и removed).
export function matchRevision(prevRows, newRows, opts = {}) {
  const { stages = [], format = null, fileKeys = null, passport = null, objectId = null, activeRevisionId = null, activeFingerprint = null } = opts
  const prev = (prevRows || []).filter((r) => r.row_key != null)
  const next = (newRows || []).filter((r) => r.source_id != null)
  const prevByKey = new Map(prev.map((r) => [r.row_key, r]))
  // Нормализация — один раз на строку (регулярные выражения с Unicode дорогие, а строк до 5000 с каждой стороны).
  const norm = new Map()
  const normOf = (r) => {
    let v = norm.get(r)
    if (!v) {
      const nn = normalizeName(r.name)
      v = { code: normalizeCode(r.code), nn, nums: nn.match(/\d+/g) || [] }
      norm.set(r, v)
    }
    return v
  }
  const stagesByKey = groupBy(stages.filter((s) => s.row_key != null), (s) => s.row_key)
  const usedPrev = new Set()
  const usedNew = new Set()
  const pairs = []
  const link = (n, p, step, sim) => {
    pairs.push({ source_id: n.source_id, row_key: p.row_key, step, similarity: sim })
    usedPrev.add(p.row_key)
    usedNew.add(n.source_id)
  }

  // Ступень 0: паспорт Excel.
  let passportStatus = 'none'
  const passportProblems = []
  if (format === 'xlsx' && passport) {
    if (!objectId || passport.object_id !== objectId) passportProblems.push('объект')
    if (!activeRevisionId || passport.revision_id !== activeRevisionId) passportProblems.push('редакция')
    if (!activeFingerprint || !passport.fingerprint || passport.fingerprint !== activeFingerprint) passportProblems.push('отпечаток')
    passportStatus = passportProblems.length ? 'mismatch' : 'ok'
  }
  if (passportStatus === 'ok' && fileKeys) {
    // Пара должна быть единственной с обеих сторон: ключ, на который указывают две строки файла, не берёт ни одна из них.
    const uses = new Map()
    for (const n of next) {
      const k = fileKeys[n.source_id]
      if (k != null) uses.set(k, (uses.get(k) || 0) + 1)
    }
    for (const n of next) {
      const k = fileKeys[n.source_id]
      const p = k != null && uses.get(k) === 1 ? prevByKey.get(k) : null
      if (p && !usedPrev.has(p.row_key)) link(n, p, 0, 1)
    }
  }

  // Ступень 1: код + наименование.
  const k1 = (r) => `${normOf(r).code}\u0001${normOf(r).nn}`
  const p1 = groupBy(prev.filter((r) => !usedPrev.has(r.row_key)), k1)
  const n1 = groupBy(next.filter((r) => !usedNew.has(r.source_id)), k1)
  for (const n of next) {
    if (usedNew.has(n.source_id)) continue
    const ps = p1.get(k1(n))
    const ns = n1.get(k1(n))
    if (ps && ns && ps.length === 1 && ns.length === 1) link(n, ps[0], 1, 1)
  }

  // Ступень 2: тот же непустой код, одинаковые числа, похожие наименования. Строки делятся на группы «код + числа»; внутри группы
  // наименования сравниваются с отсечкой по длине и порогом правок (стоимость — O(пар × порог), а не O(пар × длина²)); пара
  // засчитывается, если у строки файла ровно один кандидат и у прежней строки ровно один кандидат (третий кандидат ничего не
  // меняет, поэтому счётчики ограничены двойкой). Слишком дорогие группы (бюджет STEP2_MAX_*) не сопоставляются: их строки идут
  // в «новые» и «пропавшие» — это безопасно.
  let step2Skipped = 0
  const entry = (r) => ({ row: r, nn: normOf(r).nn, key: `${normOf(r).code}\u0001${normOf(r).nums.join(',')}` })
  const groupsOf = (list) => groupBy(list.filter((r) => normOf(r).code).map(entry), (e) => e.key)
  const prevGroups = groupsOf(prev.filter((r) => !usedPrev.has(r.row_key)))
  const newGroups = groupsOf(next.filter((r) => !usedNew.has(r.source_id)))
  const jobs = []
  for (const [key, ns] of newGroups) {
    const ps = prevGroups.get(key)
    if (!ps) continue
    const avg = (list) => list.reduce((sum, e) => sum + e.nn.length, 0) / list.length
    jobs.push({ key, ps, ns, cost: ps.length * ns.length * pairCost(Math.round((avg(ps) + avg(ns)) / 2)) })
  }
  // Порядок не зависит от порядка строк файла: при равной стоимости — по ключу группы («код + числа»).
  jobs.sort((a, b) => a.cost - b.cost || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  let spent = 0
  for (const { ps, ns, cost } of jobs) {
    if (cost > STEP2_MAX_GROUP_COST || spent + cost > STEP2_MAX_COST) { step2Skipped += ps.length + ns.length; continue }
    spent += cost
    const sp = [...ps].sort((a, b) => a.nn.length - b.nn.length)
    const lens = sp.map((e) => e.nn.length)
    const cn = new Uint8Array(ns.length)
    const cp = new Uint8Array(sp.length)
    const firstP = new Int32Array(ns.length).fill(-1)
    const firstSim = new Float64Array(ns.length)
    ns.forEach((n, ni) => {
      const len = n.nn.length
      const maxLen = Math.ceil(len / SIMILARITY_MIN) + 1
      let lo = 0
      let hi = lens.length
      const minLen = Math.floor(len * SIMILARITY_MIN) - 1
      while (lo < hi) { const mid = (lo + hi) >> 1; if (lens[mid] < minLen) lo = mid + 1; else hi = mid }
      for (let pi = lo; pi < sp.length && lens[pi] <= maxLen; pi += 1) {
        if (cn[ni] >= 2 && cp[pi] >= 2) continue
        const mx = Math.max(len, lens[pi])
        const k = Math.floor(mx * (1 - SIMILARITY_MIN) + 1e-9)
        const d = boundedEdits(n.nn, sp[pi].nn, k)
        if (d > k) continue
        const sim = mx ? 1 - d / mx : 1
        if (sim < SIMILARITY_MIN - 1e-12) continue
        if (cn[ni] === 0) { firstP[ni] = pi; firstSim[ni] = sim }
        if (cn[ni] < 2) cn[ni] += 1
        if (cp[pi] < 2) cp[pi] += 1
      }
    })
    ns.forEach((n, ni) => {
      if (cn[ni] === 1 && cp[firstP[ni]] === 1) link(n.row, sp[firstP[ni]].row, 2, firstSim[ni])
    })
  }

  const order = new Map(next.map((r, i) => [r.source_id, i]))
  pairs.sort((a, b) => order.get(a.source_id) - order.get(b.source_id))
  const newByKey = new Map(next.map((r) => [r.source_id, r]))
  const added = next.filter((r) => !usedNew.has(r.source_id))
  const removed = prev.filter((r) => !usedPrev.has(r.row_key))
  const stagesOf = (key) => stagesByKey.get(key) || []
  const step2 = pairs.filter((p) => p.step === 2).map((p) => {
    const pr = prevByKey.get(p.row_key)
    const nw = newByKey.get(p.source_id)
    const st = stagesOf(p.row_key)
    // Для MD и HTML база оставляет прежнее наименование у строки с уточнённым по подписанному листу наименованием
    // (name_clarified) — окно «было → станет» должно показать это, а не наименование из файла.
    const keepsPrevName = format !== 'xlsx' && Boolean(pr.name_clarified)
    return { source_id: p.source_id, row_key: p.row_key, similarity: p.similarity, prevName: pr.name, newName: nw.name, prevCode: pr.code, stages: st, needsConfirm: st.length > 0, keepsPrevName }
  })
  const orphans = removed.filter((r) => stagesOf(r.row_key).length).map((r) => ({
    row_key: r.row_key,
    code: r.code,
    name: r.name,
    pos_no: r.pos_no,
    stages: stagesOf(r.row_key),
    suggestions: normOf(r).code ? added.filter((n) => normOf(n).code === normOf(r).code) : [],
  }))
  const step = (s) => pairs.filter((p) => p.step === s).length
  return {
    pairs,
    counts: { prevTotal: prev.length, newTotal: next.length, step0: step(0), step1: step(1), step2: step(2), matched: pairs.length, added: added.length, removed: removed.length },
    added,
    removed,
    step2,
    confirm: step2.filter((p) => p.needsConfirm),
    orphans,
    passportStatus,
    passportProblems,
    step2Skipped,
  }
}

// Сборка p_map { source_id: прежний row_key } для gpr_import с учётом решений пользователя.
// decisions: { confirmed: [row_key пары ступени 2, подтверждённой «было → станет»], manual: { [прежний row_key]: source_id | null } }.
// manual — выбор по несопоставленной прежней строке: source_id новой строки (ручная пара) или null («Строка пропала»); он же
// отменяет автоматическую пару ступени 2 этой строки. Пары ступеней 0–1 и ступени 2 без этапов входят в p_map сами.
// Каждый прежний ключ и каждая новая строка — не больше одного раза.
// Результат: { map, errors: [текст], pending: { confirm: [row_key], orphans: [row_key] }, ready } — ready: нет ошибок и нет
// нерешённых пар (без ready загрузка не идёт).
export function buildPMap(match, decisions = {}) {
  const confirmed = new Set(decisions.confirmed || [])
  const manual = decisions.manual || {}
  const errors = []
  const prevKeys = new Set([...match.pairs.map((p) => p.row_key), ...match.removed.map((r) => r.row_key)])
  const newKeys = new Set([...match.pairs.map((p) => p.source_id), ...match.added.map((r) => r.source_id)])
  const overridden = new Set(Object.keys(manual).filter((k) => prevKeys.has(k)))
  for (const k of Object.keys(manual)) if (!prevKeys.has(k)) errors.push(`Строка «${k}» не из действующей редакции`)
  const map = {}
  const usedNew = new Set()
  const pendingConfirm = []
  const needConfirm = new Set(match.confirm.map((p) => p.row_key))
  for (const p of match.pairs) {
    if (overridden.has(p.row_key)) continue
    if (p.step === 2 && needConfirm.has(p.row_key) && !confirmed.has(p.row_key)) {
      pendingConfirm.push(p.row_key)
      continue
    }
    map[p.source_id] = p.row_key
    usedNew.add(p.source_id)
  }
  for (const [key, target] of Object.entries(manual)) {
    if (!prevKeys.has(key) || target == null) continue
    if (!newKeys.has(target)) { errors.push(`Новая строка «${target}» не найдена в файле`); continue }
    if (usedNew.has(target)) { errors.push(`Строка файла «${target}» уже сопоставлена с другой прежней строкой`); continue }
    map[target] = key
    usedNew.add(target)
  }
  const pendingOrphans = match.orphans.filter((o) => !(o.row_key in manual)).map((o) => o.row_key)
  const pending = { confirm: pendingConfirm, orphans: pendingOrphans }
  return { map, errors, pending, ready: !errors.length && !pendingConfirm.length && !pendingOrphans.length }
}
