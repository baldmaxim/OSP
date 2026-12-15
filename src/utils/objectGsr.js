// ГПР объекта (вкладка «ГПР» карточки объекта; таблицы object_gsr_*, миграции 20270315 и 20270321 — до 11.12.2026
// вкладка называлась «ГСР»): расчёты диаграммы — дерево позиций, полосы групп, отклонения подрядчиков от заказчика и сроков
// заказчика от исходного графика, шкала времени, сворачивание по уровням, поиск, история «было / стало» для человека,
// разбор загрузки из Excel, выгрузка и перестановки. Модуль чистый (без сервера и DOM) — tests/tender/object-gsr.test.mjs.
//
// Даты внутри — номер дня (UTC, дней от 1970-01-01): разности — сразу в днях, без часовых поясов.

const DAY_MS = 864e5

export function dayOf(value) {
  if (value === null || value === undefined || value === '') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
  if (!m) return null
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null
}

export function isoOf(day) {
  if (day === null || day === undefined) return null
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

export function fmtDay(day) {
  if (day === null || day === undefined) return '—'
  const t = new Date(day * DAY_MS)
  return `${String(t.getUTCDate()).padStart(2, '0')}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${t.getUTCFullYear()}`
}

export function todayDay(now = new Date()) {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS)
}

export function plural(n, one, few, many) {
  const m = Math.abs(n) % 100
  const k = m % 10
  if (m > 10 && m < 20) return many
  if (k === 1) return one
  if (k > 1 && k < 5) return few
  return many
}

export const daysWord = (n) => plural(n, 'день', 'дня', 'дней')
export const signedDays = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`

const minOf = (list) => { let r = null; for (const v of list) if (v !== null && v !== undefined && (r === null || v < r)) r = v; return r }
const maxOf = (list) => { let r = null; for (const v of list) if (v !== null && v !== undefined && (r === null || v > r)) r = v; return r }
const bySort = (a, b) => (a.sortOrder - b.sortOrder) || String(a.id).localeCompare(String(b.id))

// ── Дерево ────────────────────────────────────────────────────────────────────────────────────────────
// items — строки object_gsr_items, contractors — object_gsr_contractors. Позиция без существующей группы (или в петле,
// которой база не допускает) — на верхнем уровне. Узел:
//   id, parentId, level (0 — верхний), posNo (№ п/п), workType (вид работ), code, name, caption, sortOrder,
//   cs/ce — сроки заказчика, bs/be — исходный график, ctrs — подрядчики [{ id, name, tender, tenderId, counterpartyId, s, e, note }],
//   kids, isGroup, isMilestone (одна дата — начало или окончание, не группа), msDay — дата вехи,
//   S/E — полоса (у группы: свои даты, иначе — по детям), due — срок для сравнения (окончание; у вехи — её дата),
//   KS/KE — подрядчики (у группы — свои и детей), dev — окончание подрядчика − срок заказчика, дней (у группы — худшее),
//   lateN — позиций, где подрядчик позже срока, leafN — позиций без подпозиций, shiftS/shiftE — сдвиг от исходного.
export function buildGsrTree(items = [], contractors = []) {
  const byId = new Map()
  for (const r of items) {
    byId.set(r.id, {
      id: r.id, parentId: r.parent_id || null, level: 0, posNo: r.pos_no || '', workType: r.work_type || '',
      code: r.code || '', name: r.name || '', caption: r.caption || '',
      sortOrder: Number(r.sort_order) || 0,
      cs: dayOf(r.customer_start), ce: dayOf(r.customer_end), bs: dayOf(r.baseline_start), be: dayOf(r.baseline_end),
      ctrs: [], kids: [], parent: null,
      createdByName: r.created_by_name || '', updatedByName: r.updated_by_name || '', updatedAt: r.updated_at || null,
    })
  }
  const ctrRows = [...contractors].sort((a, b) => ((Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)) || String(a.id).localeCompare(String(b.id)))
  for (const c of ctrRows) {
    const node = byId.get(c.item_id)
    if (!node) continue
    node.ctrs.push({
      id: c.id, name: c.counterparty_name || '', counterpartyId: c.counterparty_id || null,
      tender: c.tender_label || '', tenderId: c.tender_id || null,
      s: dayOf(c.start_date), e: dayOf(c.end_date), note: c.note || '', sortOrder: Number(c.sort_order) || 0,
    })
  }
  const roots = []
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : null
    if (parent && parent !== node) { node.parent = parent; parent.kids.push(node) } else roots.push(node)
  }
  // Петля (данных из базы так не бывает): первая позиция петли — на верхний уровень.
  const seen = new Set()
  const mark = (list) => { for (const n of list) { if (seen.has(n.id)) continue; seen.add(n.id); mark(n.kids) } }
  mark(roots)
  for (const node of byId.values()) {
    if (seen.has(node.id)) continue
    const p = node.parent
    if (p) p.kids = p.kids.filter((k) => k !== node)
    node.parent = null
    roots.push(node)
    mark([node])
  }
  const order = (list, level) => {
    list.sort(bySort)
    for (const n of list) { n.level = level; order(n.kids, level + 1) }
  }
  order(roots, 0)
  for (const r of roots) calcNode(r)
  const list = []
  const walk = (l) => { for (const n of l) { list.push(n); walk(n.kids) } }
  walk(roots)
  return { roots, byId, list }
}

function calcNode(n) {
  for (const k of n.kids) calcNode(k)
  n.isGroup = n.kids.length > 0
  n.isMilestone = !n.isGroup && (n.cs === null) !== (n.ce === null)
  n.msDay = n.isMilestone ? (n.cs ?? n.ce) : null
  const ownKS = minOf(n.ctrs.map((k) => k.s))
  const ownKE = maxOf(n.ctrs.map((k) => k.e))
  if (n.isGroup) {
    n.S = n.cs ?? minOf(n.kids.map((k) => k.S))
    n.E = n.ce ?? maxOf(n.kids.map((k) => k.E ?? k.S))
    n.due = n.E
    n.KS = minOf([ownKS, ...n.kids.map((k) => k.KS)])
    n.KE = maxOf([ownKE, ...n.kids.map((k) => k.KE)])
    const ownDev = ownKE !== null && n.due !== null ? ownKE - n.due : null
    n.dev = maxOf([ownDev, ...n.kids.map((k) => k.dev)])
    n.lateN = n.kids.reduce((a, k) => a + k.lateN, ownDev > 0 ? 1 : 0)
    n.leafN = n.kids.reduce((a, k) => a + k.leafN, 0)
    n.ctrN = n.kids.reduce((a, k) => a + k.ctrN, n.ctrs.length)
  } else {
    n.S = n.cs ?? n.ce
    n.E = n.ce ?? n.cs
    n.due = n.ce ?? n.cs
    n.KS = ownKS
    n.KE = ownKE
    n.dev = ownKE !== null && n.due !== null ? ownKE - n.due : null
    n.lateN = n.dev > 0 ? 1 : 0
    n.leafN = 1
    n.ctrN = n.ctrs.length
  }
  n.shiftS = n.cs !== null && n.bs !== null ? n.cs - n.bs : 0
  n.shiftE = n.ce !== null && n.be !== null ? n.ce - n.be : 0
}

// Отклонение линии подрядчика от сроков заказчика позиции: начало и окончание, дней (+ — позже).
export function contractorDeviation(node, k) {
  const due = node?.due ?? null
  return {
    start: k?.s !== null && k?.s !== undefined && node?.cs !== null && node?.cs !== undefined ? k.s - node.cs : null,
    end: k?.e !== null && k?.e !== undefined && due !== null ? k.e - due : null,
  }
}

// Путь к позиции: [верхняя группа, …, родитель].
export function nodePath(node) {
  const out = []
  for (let p = node?.parent; p; p = p.parent) out.unshift(p)
  return out
}

// Сводка шапки: срок по графику заказчика (по позициям без подпозиций), позже срока, подрядчиков (разных).
export function gsrSummary(tree) {
  const leaves = tree.list.filter((n) => !n.isGroup)
  const names = new Set()
  for (const n of tree.list) for (const k of n.ctrs) names.add(k.counterpartyId || k.name || k.tender)
  return {
    start: minOf(leaves.map((n) => n.cs ?? n.ce)),
    end: maxOf(leaves.map((n) => n.ce ?? n.cs)),
    lateN: tree.roots.reduce((a, r) => a + r.lateN, 0),
    contractorsN: names.size,
    itemsN: tree.list.length,
  }
}

// ── Цвет раздела и легенда ────────────────────────────────────────────────────────────────────────────
// 15.12.2026 (владелец: «линии разных цветов, немного неоновые»): у каждого раздела (позиции верхнего уровня) свой оттенок,
// его наследуют все подпозиции — полосы раздела одного цвета, соседние разделы различаются. Смысл полосы — формой
// (толстая — заказчик, тонкая — подрядчик, со скобками — общий срок группы), красный — только «позже срока».
// Номер оттенка — по порядку раздела в полном дереве: поиск и фильтр цвета не меняют. → Map id → 0…GSR_HUES-1.
export const GSR_HUES = 6
export function gsrSectionHues(tree) {
  const out = new Map()
  const paint = (n, h) => { out.set(n.id, h); for (const k of n.kids) paint(k, h) }
  tree.roots.forEach((r, i) => paint(r, i % GSR_HUES))
  return out
}

// Что на диаграмме есть — то и в легенде (без подрядчиков нет строк «Подрядчик» и «Позже срока»).
export function gsrLegend(tree, scale = null, today = null) {
  const has = { cust: false, group: false, ctr: false, late: false, shift: false, ms: false, today: false }
  for (const n of tree.list) {
    if (n.S === null) continue
    if (n.isMilestone) has.ms = true
    else if (n.isGroup) has.group = true
    else if (n.cs !== null && n.ce !== null) has.cust = true
    if (!n.isGroup && (n.shiftS || n.shiftE) && n.bs !== null && n.be !== null) has.shift = true
    for (const k of n.ctrs) if (k.s !== null || k.e !== null) has.ctr = true
    if (!n.isGroup && n.dev > 0) has.late = true
  }
  has.today = !!scale && today !== null && today >= scale.start && today <= scale.end
  return has
}

// ── Полосы ────────────────────────────────────────────────────────────────────────────────────────────
// Полоса заказчика с исходным графиком: общее — «cust», добавленное к исходному — «add», убранное — «cut».
export function customerSegments(n) {
  if (n.cs === null || n.ce === null) return []
  const out = []
  const seg = (kind, a, b) => { if (a <= b) out.push({ kind, a, b }) }
  const shifted = (n.shiftS || n.shiftE) && n.bs !== null && n.be !== null
  if (!shifted) { seg('cust', n.cs, n.ce); return out }
  seg('cust', Math.max(n.cs, n.bs), Math.min(n.ce, n.be))
  if (n.cs < n.bs) seg('add', n.cs, Math.min(n.ce, n.bs - 1))
  if (n.ce > n.be) seg('add', Math.max(n.cs, n.be + 1), n.ce)
  if (n.bs < n.cs) seg('cut', n.bs, Math.min(n.be, n.cs - 1))
  if (n.be > n.ce) seg('cut', Math.max(n.bs, n.ce + 1), n.be)
  return out.sort((x, y) => x.a - y.a)
}

// Линия подрядчика: до срока — «ctr», позже срока заказчика — «late» (с числом дней).
export function contractorSegments(n, k) {
  const s = k.s ?? k.e
  const e = k.e ?? k.s
  if (s === null || e === null) return []
  const due = n.due
  if (due === null || e <= due) return [{ kind: 'ctr', a: s, b: e }]
  const out = []
  if (s <= due) out.push({ kind: 'ctr', a: s, b: due })
  out.push({ kind: 'late', a: Math.max(s, due + 1), b: e, days: e - due })
  return out
}

// Точки на концах линии срока (15.12.2026): в начале и в конце всего срока, а не каждого куска — у заказчика
// куски cust/add (a, b — его срок), у подрядчика ctr/late (по умолчанию — от первого до последнего куска). Кусок
// исходного графика («cut») — без точек. Возвращает по куску строку классов: « dot-s», « dot-e», оба или ''.
export function lineDots(segs, a = segs[0]?.a, b = segs[segs.length - 1]?.b) {
  return segs.map((s) => (s.kind === 'cut' ? '' : `${s.a === a ? ' dot-s' : ''}${s.b === b ? ' dot-e' : ''}`))
}

// ── Шкала ─────────────────────────────────────────────────────────────────────────────────────────────
export const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
export const MONTH_PX = 64
const FIT_MIN_MONTH_PX = 10

// Все даты дерева — для шкалы (сроки, исходный график, подрядчики).
export function gsrRange(tree, extra = []) {
  const all = []
  for (const n of tree.list) {
    all.push(n.cs, n.ce, n.bs, n.be)
    for (const k of n.ctrs) all.push(k.s, k.e)
  }
  all.push(...extra)
  const lo = minOf(all)
  const hi = maxOf(all)
  return lo === null ? null : { lo, hi }
}

// mode: 'fit' — весь срок в ширину trackWidth (не уже 10 px на месяц), 'months' — 64 px на месяц.
// Шкала — от первого числа месяца (за 10 дней до начала) до первого числа после конца (+10 дней).
export function gsrScale(range, { mode = 'fit', trackWidth = 800 } = {}) {
  if (!range) return null
  const lo = new Date((range.lo - 10) * DAY_MS)
  const hi = new Date((range.hi + 10) * DAY_MS)
  const start = Math.round(Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth(), 1) / DAY_MS)
  const end = Math.round(Date.UTC(hi.getUTCFullYear(), hi.getUTCMonth() + 1, 1) / DAY_MS)
  const days = end - start
  const months = Math.max(1, Math.round(days / 30.44))
  const W = mode === 'months' ? months * MONTH_PX : Math.max(Math.floor(trackWidth), months * FIT_MIN_MONTH_PX)
  const ppd = W / days
  const x = (d) => (d - start) * ppd
  const width = (a, b) => Math.max(3, (b - a + 1) * ppd)
  const monthPx = 30.44 * ppd
  const years = []
  for (let y = new Date(start * DAY_MS).getUTCFullYear(); ; y++) {
    const a = Math.max(start, Math.round(Date.UTC(y, 0, 1) / DAY_MS))
    const b = Math.min(end, Math.round(Date.UTC(y + 1, 0, 1) / DAY_MS))
    if (a >= end) break
    years.push({ label: String(y), left: x(a), width: (b - a) * ppd })
  }
  // Подписи: месяцы, если на месяц не меньше 30 px, иначе кварталы. Линии сетки — там же.
  const ticks = []
  for (let t = new Date(start * DAY_MS); Math.round(t.getTime() / DAY_MS) < end; t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1))) {
    const a = Math.round(t.getTime() / DAY_MS)
    const m = t.getUTCMonth()
    if (monthPx >= 30) {
      const b = Math.round(Date.UTC(t.getUTCFullYear(), m + 1, 1) / DAY_MS)
      ticks.push({ label: MONTHS_SHORT[m], left: x(a), width: (b - a) * ppd, yearStart: m === 0 })
    } else if (m % 3 === 0 || a === start) {
      // Шкала начинается не с квартала — неполный первый квартал тоже подписан.
      const q = Math.floor(m / 3)
      const b = Math.min(end, Math.round(Date.UTC(t.getUTCFullYear(), q * 3 + 3, 1) / DAY_MS))
      ticks.push({ label: ['I', 'II', 'III', 'IV'][q], left: x(a), width: (b - a) * ppd, yearStart: m === 0 })
    }
  }
  return { start, end, days, months, W, ppd, x, width, mode, years, ticks, quarters: monthPx < 30 }
}

// ── Сворачивание ──────────────────────────────────────────────────────────────────────────────────────
// view: { level: 1..N | null (все), open: Set — раскрыты стрелкой, closed: Set — свёрнуты стрелкой, lateOnly }.
// Уровень L: видны строки до L-го уровня, группы на L-м уровне свёрнуты. Стрелка у заголовка сильнее уровня.
export function isGroupOpen(n, view = {}) {
  if (!n.isGroup) return false
  if (view.lateOnly) return true
  if (view.closed?.has(n.id)) return false
  if (view.open?.has(n.id)) return true
  return view.level === null || view.level === undefined || n.level < view.level - 1
}

// view.query — поиск (из «ГПР» hoperlex): по № п/п, шифру, виду работ и наименованию, без учёта регистра и «ё».
// Видны совпавшие позиции и путь к ним (группы на пути раскрыты); подпозиции совпавшей группы — по обычным правилам.
export function visibleGsrRows(tree, view = {}) {
  const hits = gsrSearchHits(tree, view.query)
  const out = []
  const walk = (list) => {
    for (const n of list) {
      if (view.lateOnly && !(n.lateN > 0)) continue
      if (hits && !hits.has(n.id)) continue
      out.push(n)
      if (hits?.get(n.id) === 'path' || isGroupOpen(n, view)) walk(n.kids)
    }
  }
  walk(tree.roots)
  return out
}

const normQuery = (v) => String(v ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Поиск: null — поиска нет; иначе Map id → 'hit' (совпала сама; её подпозиции — все) | 'path' (совпала подпозиция).
export function gsrSearchHits(tree, query) {
  const q = normQuery(query)
  if (!q) return null
  const hits = new Map()
  const matches = (n) => [n.posNo, n.code, n.workType, n.name, n.caption].some((v) => normQuery(v).includes(q))
  const mark = (n) => { hits.set(n.id, 'hit'); for (const k of n.kids) mark(k) }
  const walk = (list) => {
    let any = false
    for (const n of list) {
      if (matches(n)) { mark(n); any = true; continue }
      if (walk(n.kids)) { hits.set(n.id, 'path'); any = true }
    }
    return any
  }
  walk(tree.roots)
  return hits
}

// Сколько позиций нашёл поиск (совпали сами, без подпозиций совпавших групп).
export function gsrSearchCount(tree, query) {
  const q = normQuery(query)
  if (!q) return 0
  return tree.list.filter((n) => [n.posNo, n.code, n.workType, n.name, n.caption].some((v) => normQuery(v).includes(q))).length
}

// Глубина заголовков: сколько уровней кнопок «1 2 3» имеет смысл (группы на уровнях 0…d-1 → d кнопок, не больше 3).
export function headerLevels(tree, max = 3) {
  let d = 0
  for (const n of tree.list) if (n.isGroup) d = Math.max(d, n.level + 1)
  return Math.min(d, max)
}

// ── История ───────────────────────────────────────────────────────────────────────────────────────────
const ITEM_FIELDS = {
  pos_no: '№ п/п',
  work_type: 'Вид работ',
  code: 'Шифр',
  name: 'Наименование',
  caption: 'Подпись',
  customer_start: 'Начало заказчика',
  customer_end: 'Окончание заказчика',
  baseline_start: 'Исходное начало',
  baseline_end: 'Исходное окончание',
  parent_id: 'Группа',
}
const CTR_FIELDS = {
  counterparty_name: 'Подрядчик',
  tender_label: 'Тендер',
  start_date: 'Начало',
  end_date: 'Окончание',
  note: 'Примечание',
}
const DATE_FIELDS = new Set(['customer_start', 'customer_end', 'baseline_start', 'baseline_end', 'start_date', 'end_date'])

function showValue(key, v) {
  if (v === null || v === undefined || v === '') return '—'
  if (DATE_FIELDS.has(key)) return fmtDay(dayOf(v))
  const s = String(v)
  return s.length > 160 ? `«${s.slice(0, 160)}…»` : `«${s}»`
}

// Запись object_gsr_log → { title, subject, lines }: subject — какая позиция (и подрядчик), lines — «Поле: было → стало».
export function describeGsrLog(e) {
  const ch = e?.changes || {}
  if (e?.entity === 'import') {
    const lines = [`Позиций: ${ch.items ?? 0}${ch.groups ? `, из них групп: ${ch.groups}` : ''}`]
    if (ch.source) lines.push(`Файл: «${ch.source}»`)
    return { title: 'Загрузка ГПР из Excel', subject: '', lines }
  }
  const isItem = e?.entity === 'item'
  const fields = isItem ? ITEM_FIELDS : CTR_FIELDS
  const parentShow = (side) => {
    const label = ch._parent?.[side]
    if (label) return `«${label}»`
    return ch.parent_id?.[side] ? '(удалена)' : 'верхний уровень'
  }
  const value = (key, side) => (key === 'parent_id' ? parentShow(side) : showValue(key, ch[key]?.[side]))
  const lines = []
  if (e.action === 'insert' || e.action === 'delete') {
    const side = e.action === 'insert' ? 'new' : 'old'
    for (const [key, label] of Object.entries(fields)) {
      if (!ch[key]) continue
      const v = ch[key][side]
      if (v === null || v === undefined || v === '') continue
      if (key === 'name' && isItem) continue
      lines.push(`${label}: ${value(key, side)}`)
    }
  } else {
    for (const [key, label] of Object.entries(fields)) {
      if (ch[key]) lines.push(`${label}: ${value(key, 'old')} → ${value(key, 'new')}`)
    }
    if (!isItem && ch.counterparty_id && !ch.counterparty_name && !ch.counterparty_id.new) lines.push('Контрагент удалён из реестра — название сохранено')
    if (!isItem && ch.tender_id && !ch.tender_label && !ch.tender_id.new) lines.push('Тендер удалён — номер сохранён')
  }
  const verb = { insert: isItem ? 'добавлена' : 'добавлен', update: isItem ? 'изменена' : 'изменён', delete: isItem ? 'удалена' : 'удалён' }[e.action] || e.action
  const title = `${isItem ? 'Позиция' : 'Подрядчик'} ${verb}`
  const subject = isItem ? (e.item_label || '') : [e.contractor_label, e.item_label && `позиция ${e.item_label}`].filter(Boolean).join(' · ')
  return { title, subject, lines }
}

// ── Загрузка из Excel ─────────────────────────────────────────────────────────────────────────────────
const EXCEL_EPOCH = Date.UTC(1899, 11, 30)

// Ячейка даты: Date, число Excel, «дд.мм.гггг», «дд.мм.гг», «гггг-мм-дд». Не дата — null.
export function parseCellDate(v) {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return Math.floor(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()) / DAY_MS)
  }
  if (typeof v === 'number') {
    if (!(v > 20000 && v < 80000)) return null
    return Math.floor((EXCEL_EPOCH + Math.floor(v) * DAY_MS) / DAY_MS)
  }
  const s = String(v).trim()
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})(?:\s|г|$)/.exec(s)
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
    const d = Number(m[1])
    const mo = Number(m[2])
    const t = Date.UTC(y, mo - 1, d)
    const back = new Date(t)
    if (back.getUTCDate() !== d || back.getUTCMonth() !== mo - 1) return null
    return Math.round(t / DAY_MS)
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m) return dayOf(s)
  return null
}

// Заголовки столбцов. Порядок важен: ячейка достаётся первому подошедшему полю. График договора (Приложение 3 к ДГП):
// «№ п/п | Вид работ | N по расчету стоимости … | Наименование работ, включая … | Начало | Окончание» — «№ п/п» и «Вид
// работ» — свои поля (до 11.12.2026 «№ п/п» принимался за шифр, а «Вид работ» — за наименование), шифр — «N по расчету».
const HEADERS = {
  pos_no: [/^№\s*п\s*[/.]?\s*п/i, /^№$/, /^номер\s+п/i, /^п\s*[/.]\s*п/i],
  work_type: [/^вид\s+работ/i],
  code: [/^шифр/i, /^код/i, /^[nн№]\s*по\s+расч/i, /^номер\s+по\s+расч/i],
  name: [/наименование/i, /^работ/i, /^позиция/i],
  start: [/^начало/i, /^дата начала/i, /^старт/i],
  end: [/^окончание/i, /^дата окончания/i, /^конец/i, /^завершение/i],
}
const COLUMN_KEYS = Object.keys(HEADERS)

// Строка заголовков и столбцы (номера с 0) — по первым 20 строкам листа; не нашлось — null.
export function guessGsrColumns(rows = []) {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const row = rows[r] || []
    const found = {}
    row.forEach((cell, c) => {
      const s = String(cell ?? '').replace(/\s+/g, ' ').trim()
      if (!s) return
      for (const [key, res] of Object.entries(HEADERS)) {
        if (found[key] === undefined && res.some((re) => re.test(s))) { found[key] = c; break }
      }
    })
    if (found.name !== undefined && (found.start !== undefined || found.end !== undefined)) {
      return { headerRow: r, ...Object.fromEntries(COLUMN_KEYS.map((k) => [k, found[k] ?? null])) }
    }
  }
  return null
}

// Строка нумерации столбцов под шапкой («1 | 2 | 3 | 4 | 5 | 6»): не позиция. Не меньше трёх чисел подряд с 1.
export function isColumnNumbersRow(row = []) {
  const vals = (row || []).map((v) => String(v ?? '').trim()).filter(Boolean)
  return vals.length >= 3 && vals.every((v, i) => v === String(i + 1))
}

// № п/п из ячейки: число Excel «1.1» → «1.1», «66» → «66»; текст — как есть, без лишних пробелов.
function cellText(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : ''
  return String(v).replace(/\s+/g, ' ').trim()
}

// Предки шифра по «.» и «-»: «06.02-14» → «06.02» → «06».
export function codeAncestors(code) {
  const out = []
  let s = String(code || '').trim()
  for (;;) {
    const i = Math.max(s.lastIndexOf('.'), s.lastIndexOf('-'))
    if (i <= 0) break
    s = s.slice(0, i)
    out.push(s)
  }
  return out
}

// rows — лист как массив строк (xlsx sheet_to_json header:1), cols — guessGsrColumns. Позиции — в порядке листа,
// группа — ближайшая строка выше с шифром-предком (повтор шифра — по последней строке выше). Ключ — номер строки листа.
// Ошибки (окончание раньше начала, нет наименования у строки с датами) запрещают загрузку; предупреждения — нет.
export function parseGsrRows(rows = [], cols) {
  const items = []
  const warnings = []
  const errors = []
  if (!cols || cols.name === null || cols.name === undefined) return { items, warnings, errors: ['Не найден столбец «Наименование»'], stats: emptyStats() }
  const lastByCode = new Map()
  const seenCodes = new Set()
  for (let r = (cols.headerRow ?? -1) + 1; r < rows.length; r++) {
    const row = rows[r] || []
    const cell = (c) => (c === null || c === undefined ? null : row[c])
    if (r <= (cols.headerRow ?? -1) + 3 && isColumnNumbersRow(row)) continue
    const name = String(cell(cols.name) ?? '').replace(/\s+/g, ' ').trim()
    const code = cellText(cell(cols.code))
    const posNo = cellText(cell(cols.pos_no))
    const workType = cellText(cell(cols.work_type))
    const rawStart = cell(cols.start)
    const rawEnd = cell(cols.end)
    const start = parseCellDate(rawStart)
    const end = parseCellDate(rawEnd)
    const at = r + 1
    if (!name) {
      if (start !== null || end !== null) errors.push(`Строка ${at}: есть сроки, нет наименования`)
      continue
    }
    if (name.length > 2000) { errors.push(`Строка ${at}: наименование длиннее 2000 знаков`); continue }
    if (code.length > 60) { errors.push(`Строка ${at}: шифр длиннее 60 знаков`); continue }
    if (posNo.length > 50) { errors.push(`Строка ${at}: № п/п длиннее 50 знаков`); continue }
    if (workType.length > 300) { errors.push(`Строка ${at}: вид работ длиннее 300 знаков`); continue }
    if ((rawStart !== null && rawStart !== undefined && String(rawStart).trim() !== '' && start === null)
      || (rawEnd !== null && rawEnd !== undefined && String(rawEnd).trim() !== '' && end === null)) {
      warnings.push(`Строка ${at}: дата не распознана — оставлена пустой`)
    }
    if (start !== null && end !== null && end < start) { errors.push(`Строка ${at}: окончание раньше начала`); continue }
    let parentKey = null
    if (code) {
      for (const anc of codeAncestors(code)) {
        if (lastByCode.has(anc)) { parentKey = lastByCode.get(anc); break }
      }
      if (seenCodes.has(code)) warnings.push(`Строка ${at}: шифр «${code}» повторяется`)
    }
    if (start === null && end === null) warnings.push(`Строка ${at}: сроки не заданы`)
    const key = `r${at}`
    items.push({
      key, parent_key: parentKey, pos_no: posNo || null, work_type: workType || null, code: code || null, name,
      start: isoOf(start), end: isoOf(end), row: at,
    })
    if (code) { lastByCode.set(code, key); seenCodes.add(code) }
  }
  if (items.length > 2000) errors.push(`Позиций ${items.length} — больше 2000 за одну загрузку`)
  const parents = new Set(items.map((i) => i.parent_key).filter(Boolean))
  const stats = {
    items: items.length,
    groups: parents.size,
    milestones: items.filter((i) => !parents.has(i.key) && !i.start !== !i.end).length,
    noDates: items.filter((i) => !i.start && !i.end).length,
    topLevel: items.filter((i) => !i.parent_key).length,
  }
  return { items, warnings, errors, stats }
}

function emptyStats() {
  return { items: 0, groups: 0, milestones: 0, noDates: 0, topLevel: 0 }
}

// Для object_gsr_import: только поля функции (№ п/п и вид работ — с миграции 20270321).
export const importPayload = (items) => items.map(({ key, parent_key, pos_no, work_type, code, name, start, end }) => (
  { key, parent_key, pos_no: pos_no ?? null, work_type: work_type ?? null, code, name, start, end }))

// ── Выгрузка в Excel (из «ГПР» hoperlex) ──────────────────────────────────────────────────────────────
// Строки листа: шапка и позиции в порядке дерева; столбцы «№ п/п … Окончание» — те же, что читает загрузка (файл
// загружается обратно в пустой ГПР). Даты — номер дня → дата Excel (без часовых поясов).
export const GSR_EXPORT_HEADER = ['№ п/п', 'Вид работ', 'Шифр', 'Наименование', 'Начало', 'Окончание',
  'Уровень', 'Исходное начало', 'Исходное окончание', 'Подрядчики', 'Откл., дней', 'Подпись']
const excelDay = (day) => (day === null || day === undefined ? null : day + 25569)
export function gsrExportRows(tree) {
  const rows = [GSR_EXPORT_HEADER]
  for (const n of tree.list) {
    const ctrs = n.ctrs.map((k) => [k.name, k.tender, k.s !== null || k.e !== null ? `${fmtDay(k.s)}–${fmtDay(k.e)}` : ''].filter(Boolean).join(' · '))
    rows.push([n.posNo || null, n.workType || null, n.code || null, n.name, excelDay(n.cs), excelDay(n.ce), n.level + 1,
      excelDay(n.bs), excelDay(n.be), ctrs.join('\n') || null, n.dev ?? null, n.caption || null])
  }
  return rows
}

// ── Порядок и группировка ─────────────────────────────────────────────────────────────────────────────
// Соседи узла (та же группа) в порядке показа.
export function siblingsOf(tree, node) {
  return node?.parent ? node.parent.kids : tree.roots
}

// ↑ / ↓ среди соседей: правки sort_order [{ id, sort_order }]. Порядок с повторами и пропусками — перенумеровать соседей.
export function moveWithinSiblings(tree, id, dir) {
  const node = tree.byId.get(id)
  if (!node) return []
  const sibs = siblingsOf(tree, node)
  const i = sibs.indexOf(node)
  const j = i + (dir < 0 ? -1 : 1)
  if (i < 0 || j < 0 || j >= sibs.length) return []
  const order = sibs.map((n) => n.id)
  ;[order[i], order[j]] = [order[j], order[i]]
  const distinct = new Set(sibs.map((n) => n.sortOrder)).size === sibs.length
  if (distinct) {
    return [{ id: sibs[i].id, sort_order: sibs[j].sortOrder }, { id: sibs[j].id, sort_order: sibs[i].sortOrder }]
  }
  return order.map((sid, k) => ({ id: sid, sort_order: k + 1 })).filter((u) => tree.byId.get(u.id).sortOrder !== u.sort_order)
}

// Новая позиция в конце группы (или верхнего уровня): sort_order.
export function nextSortOrder(tree, parentId = null) {
  const sibs = parentId ? (tree.byId.get(parentId)?.kids || []) : tree.roots
  return sibs.reduce((m, n) => Math.max(m, n.sortOrder), 0) + 1
}

// «Сгруппировать»: выбранные позиции одной группы (соседи) → новая группа на месте первой из них.
// Ответ: { error } или { parentId, sortOrder, ids } — ids в порядке показа.
export function groupPlan(tree, selectedIds = []) {
  const nodes = selectedIds.map((id) => tree.byId.get(id)).filter(Boolean)
  if (nodes.length === 0) return { error: 'Выберите позиции' }
  const parentId = nodes[0].parentId && tree.byId.has(nodes[0].parentId) ? nodes[0].parentId : null
  const sameParent = nodes.every((n) => (n.parent ? n.parent.id : null) === parentId)
  if (!sameParent) return { error: 'Сгруппировать можно позиции одной группы' }
  const sibs = parentId ? tree.byId.get(parentId).kids : tree.roots
  const ids = sibs.filter((n) => selectedIds.includes(n.id)).map((n) => n.id)
  const first = tree.byId.get(ids[0])
  // Выбранные уходят на уровень ниже вместе с подпозициями: самая глубокая из них — не глубже 8-го уровня.
  const deepest = Math.max(...ids.map((id) => subtreeDepth(tree.byId.get(id))))
  if (deepest + 1 > 7) return { error: 'Не больше 8 уровней вложенности' }
  return { parentId, sortOrder: first.sortOrder, ids }
}

// Самый глубокий уровень ветки (0 — верхний).
function subtreeDepth(n) {
  return n.kids.reduce((m, k) => Math.max(m, subtreeDepth(k)), n.level)
}

// «Разгруппировать» / удалить группу, подняв подпозиции: дети встают на место группы, в своём порядке.
// Ответ: [{ id, parent_id, sort_order }] — правки детей; соседи группы после неё сдвигаются, чтобы порядок сохранился.
export function ungroupPlan(tree, groupId) {
  const g = tree.byId.get(groupId)
  if (!g || !g.isGroup) return []
  const sibs = siblingsOf(tree, g)
  const parentId = g.parent ? g.parent.id : null
  const out = []
  let k = 0
  for (const s of sibs) {
    if (s === g) {
      for (const kid of g.kids) out.push({ id: kid.id, parent_id: parentId, sort_order: ++k })
      continue
    }
    k += 1
    if (s.sortOrder !== k) out.push({ id: s.id, parent_id: parentId, sort_order: k })
  }
  return out
}
