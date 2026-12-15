// Модель расценки работ ВОР (экран тендера, «Анализ расценок и ПЗ» → «Работы», WorkPricingPanel): чистые функции, без React и без
// обращений к серверу. Позиции берутся из строк ВОР карточки (isWorkItem), цены — из tender_work_rates, комментарий и документ —
// из tender_work_position_notes. Расчёт цены и суммы — в базе (триггер tender_work_rates_compute): здесь только то, что нужно
// показать и что отправить (способ ввода, значение, объём). Тесты — tests/tender/work-pricing-model.test.mjs.
import { normName } from './supplyRateHelpers.js'
import { normUnit } from './supplySimilarity.js'
import { isWorkItem } from './vorMaterials.js'
import { roundMoney } from './money.js'
import { mergeNote } from './dcRequestNotes.js'
import { isCurrentEstimateRow } from './tenderEstimateVersions.js'

// ВОР без подписи — «Основная смета», как docNames карточки и estimate_name в базе.
export const DEFAULT_ESTIMATE = 'Основная смета'
export const estimateOf = (item) => item?.estimate_name || DEFAULT_ESTIMATE

// Ключ позиции: normName(наименование) + '|' + normUnit(ед. изм.) — те же нормализации, что supply_norm_name и kp_norm_unit в
// базе (work_key, unit_key). Совпадение со SQL проверяет tests/supply/norm-name.test.mjs.
export const workKey = (name, unit) => `${normName(name)}|${normUnit(unit)}`
// Ключ цены в указателе: ВОР и позиция. «∣» (U+2223), как у расценки снабжения, — в подписях ВОР его нет.
export const posKey = (estimateName, key) => `${estimateName}∣${key}`
// Ключ позиции у строки базы: столбцы work_key и unit_key создаёт сама база; нет их (старый ответ) — считаем из написания.
export const keyOfRow = (row) => (typeof row?.work_key === 'string' && typeof row?.unit_key === 'string'
  ? `${row.work_key}|${row.unit_key}`
  : workKey(row?.work_name, row?.unit))

const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
const volumeNumber = (v) => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
// Объёмы ВОР — до 4 знаков; сложение float даёт хвосты (0.1 + 0.2).
const roundVolume = (v) => (v == null ? null : Math.round(v * 10000) / 10000)

// ── Позиции ─────────────────────────────────────────────────────────────────────────────────────────

// Позиции работ из текущих строк ВОР. Позиция — (ВОР, ключ наименования и единицы): строки с одним ключом внутри ВОР складываются (объём —
// суммой, написание — первое). Разделы, разделители документов, строки не-работ (код не «Р…») и без наименования не участвуют.
// Ответ:
//   docs    — [{ name, positions: [{ key, estimateName, name, unit, volume, rowCount }] }] по ВОРам с работами, по алфавиту;
//   groups  — [{ key, name, unit, volume, targets: [позиция по ВОРам] }] — одинаковые работы всех ВОР («Собранные»);
//   count   — число собранных работ (счётчик подвкладки).
export function buildWorkPositions(items) {
  const byDoc = new Map()
  for (const it of items || []) {
    if (!it || !isCurrentEstimateRow(it) || it.is_section || it._isDocDivider || !isWorkItem(it)) continue
    const name = tidy(it.cost_name)
    if (!name || !normName(name)) continue
    const unit = tidy(it.unit)
    const doc = estimateOf(it)
    const key = workKey(name, unit)
    if (!byDoc.has(doc)) byDoc.set(doc, new Map())
    const positions = byDoc.get(doc)
    let p = positions.get(key)
    if (!p) {
      p = { key, estimateName: doc, name, unit, volume: null, rowCount: 0 }
      positions.set(key, p)
    }
    p.rowCount += 1
    const v = volumeNumber(it.work_volume)
    if (v != null) p.volume = (p.volume ?? 0) + v
  }
  const docs = [...byDoc.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'ru'))
    .map(([name, positions]) => ({
      name,
      positions: [...positions.values()].map((p) => ({ ...p, volume: roundVolume(p.volume) })),
    }))
  const groupMap = new Map()
  for (const d of docs) {
    for (const p of d.positions) {
      let g = groupMap.get(p.key)
      if (!g) {
        g = { key: p.key, name: p.name, unit: p.unit, volume: null, targets: [] }
        groupMap.set(p.key, g)
      }
      g.targets.push(p)
      if (p.volume != null) g.volume = (g.volume ?? 0) + p.volume
    }
  }
  const groups = [...groupMap.values()].map((g) => ({ ...g, volume: roundVolume(g.volume) }))
  return { docs, groups, count: groups.length }
}

// Строки таблицы: «Собранные» (mode 'merged') — по строке на работу, цена пишется во все её ВОР; «По ВОРам» ('byVor') — позиции
// каждого ВОР своими строками. У одного ВОР собранные и по ВОРам совпадают. id строки — ключ для отметки и состояния.
export function buildRows(model, mode = 'merged') {
  if (mode === 'byVor' && model.docs.length > 1) {
    return model.docs.flatMap((d) => d.positions.map((p) => ({
      id: posKey(d.name, p.key), key: p.key, name: p.name, unit: p.unit, vorTag: d.name, targets: [p],
    })))
  }
  return model.groups.map((g) => ({ id: g.key, key: g.key, name: g.name, unit: g.unit, vorTag: '', targets: g.targets }))
}

// ── Цены ────────────────────────────────────────────────────────────────────────────────────────────

// Указатель цен: «ВОР∣ключ» → строка базы. Повтор ключа (быть не должно — UNIQUE) разрешается в пользу более свежей правки.
export function indexRates(rates) {
  const index = new Map()
  for (const r of rates || []) {
    const k = posKey(r.estimate_name, keyOfRow(r))
    const was = index.get(k)
    if (!was || String(r.updated_at || '').localeCompare(String(was.updated_at || '')) > 0) index.set(k, r)
  }
  return index
}

// Свежие строки цен с сервера (перечитывание при возврате на подвкладку) поверх тех, что уже на странице. Снимок с сервера мог быть
// снят до записи, которая закончилась, пока он шёл, — своя запись новее. Поэтому своя строка остаётся, если:
//   • её ключ писали после начала чтения (written — ключи «ВОР∣ключ»; ответ записи, в том числе удаление, новее снимка);
//   • она записывается сейчас (keep — ключи в записи и в очереди);
//   • у неё тот же id и версия больше, чем в снимке.
// Строка, созданная после начала чтения и которой нет в снимке, не выбрасывается; удалённая мной после начала — не возвращается. Строки,
// которых нет на сервере и которые я не писал (их удалил коллега), пропадают; новые чужие — появляются. Незаписанный ввод (черновики)
// хранится отдельно и не трогается.
export function mergeFreshRates(prev, fresh, { keep = new Set(), written = new Set() } = {}) {
  const own = new Map((prev || []).map((r) => [posKey(r.estimate_name, keyOfRow(r)), r]))
  const out = []
  const seen = new Set()
  for (const r of fresh || []) {
    const k = posKey(r.estimate_name, keyOfRow(r))
    seen.add(k)
    const mine = own.get(k)
    if (written.has(k)) { if (mine) out.push(mine); continue }
    if (mine && (keep.has(k) || (mine.id === r.id && Number(mine.row_version) > Number(r.row_version)))) out.push(mine)
    else out.push(r)
  }
  for (const [k, mine] of own) if (!seen.has(k) && (written.has(k) || keep.has(k))) out.push(mine)
  return out
}

// То же для комментариев и документов позиций (ключ — позиция, tender_work_position_notes): своя запись новее снимка — остаётся своя.
// written — ключи позиций, записанные (в том числе удалённые) после начала чтения.
export function mergeFreshNotes(prev, fresh, { written = new Set() } = {}) {
  const own = new Map((prev || []).map((n) => [keyOfRow(n), n]))
  const out = []
  const seen = new Set()
  for (const n of fresh || []) {
    const k = keyOfRow(n)
    seen.add(k)
    const mine = own.get(k)
    if (written.has(k)) { if (mine) out.push(mine); continue }
    out.push(mine && mine.id === n.id && Number(mine.row_version) > Number(n.row_version) ? mine : n)
  }
  for (const [k, mine] of own) if (!seen.has(k) && written.has(k)) out.push(mine)
  return out
}

// Указатель комментариев и документов: ключ позиции → строка tender_work_position_notes.
export function indexNotes(notes) {
  const index = new Map()
  for (const n of notes || []) index.set(keyOfRow(n), n)
  return index
}

// Цена за единицу без округления: точная, если база её посчитала (ввод суммы), иначе цена.
export function exactPrice(rate) {
  const exact = rate?.work_price_exact
  if (exact != null && exact !== '' && Number.isFinite(Number(exact))) return Number(exact)
  const price = Number(rate?.work_price)
  return Number.isFinite(price) ? price : null
}

const INPUT_MODES = ['unit', 'total', 'import']

// Что показать у позиции одного ВОР: сохранённая цена, а поверх неё — черновик (то, что ввели и сервер ещё не подтвердил).
// draft: { mode: 'unit' | 'total' | 'import' | 'clear', value }. Сумма при том же объёме — как посчитала база (work_total), при
// другом объёме — цена × объём (цена за единицу та же; volumeChanged просит принять новую сумму).
export function targetView(position, rate, draft = null) {
  const volume = position?.volume != null && Number.isFinite(Number(position.volume)) ? Number(position.volume) : null
  const hasVolume = volume != null && volume > 0
  let unitPrice = rate ? exactPrice(rate) : null
  let total = null
  if (rate && unitPrice != null && hasVolume) {
    total = rate.work_total != null && rate.volume_at_input != null && Number(rate.volume_at_input) === volume
      ? Number(rate.work_total)
      : roundMoney(unitPrice * volume)
  }
  let primary = rate?.price_input === 'total' ? 'total' : 'unit'
  if (draft?.mode === 'clear') {
    unitPrice = null
    total = null
  } else if (draft && INPUT_MODES.includes(draft.mode)) {
    const value = Number(draft.value)
    if (draft.mode === 'total') {
      total = roundMoney(value)
      unitPrice = hasVolume ? value / volume : null
      primary = 'total'
    } else {
      unitPrice = value
      total = hasVolume ? roundMoney(value * volume) : null
      primary = 'unit'
    }
  }
  const volumeChanged = !!rate && !draft && INPUT_MODES.includes(rate.price_input)
    && rate.volume_at_input != null && volume != null && Number(rate.volume_at_input) !== volume
  return { priced: unitPrice != null, unitPrice, total, primary, volume, hasVolume, volumeChanged }
}

// Цены двух ВОР одной работы — «одна и та же»? Цены, введённые ценой, сравниваются по копейке. Сумма на строку из нескольких ВОР делится
// по объёму (splitTotal): доля каждого ВОР округлена до копейки (меньше копейки от точной), поэтому точные цены долей чуть отличаются от
// соседней — это не разные цены. Если обе цены посчитаны из суммы (primary 'total') и у обоих есть объём, допуск — округление долей:
// |a − b| ≤ 0,0099 · (1 / объём_a + 1 / объём_b). Прочие цены различаются на копейку и больше — их видно.
const SHARE_EPS = 0.0099
export function samePrice(a, b, volumeA = 0, volumeB = 0, bothFromTotal = false) {
  if (a == null || b == null) return a == null && b == null
  if (bothFromTotal && volumeA > 0 && volumeB > 0) return Math.abs(a - b) <= SHARE_EPS * (1 / volumeA + 1 / volumeB)
  return roundMoney(a) === roundMoney(b)
}

// Строка таблицы: объём и итог — по всем её ВОР; цена — общая, а различаются цены ВОР — «разные» (mixed).
// views — targetView по целям строки (в порядке row.targets), drafts — черновики целей (или null).
export function composeRow(row, views, drafts = []) {
  const targets = row.targets
  const priced = views.map((v, i) => ({ v, i })).filter((x) => x.v.priced)
  // Ведущая цель — с самым большим объёмом (доля суммы округлена меньше всего относительно её объёма).
  const lead = priced.reduce((best, x) => (!best || (x.v.volume || 0) > (best.v.volume || 0) ? x : best), null)
  const uniform = !!lead && priced.every((x) => samePrice(x.v.unitPrice, lead.v.unitPrice, x.v.volume || 0, lead.v.volume || 0, x.v.primary === 'total' && lead.v.primary === 'total'))
  const volumes = views.map((v) => (v.hasVolume ? v.volume : 0))
  const totals = priced.map((x) => x.v.total).filter((t) => t != null)
  const withDraft = ['conflict', 'error', 'saving', 'queued'].map((st) => drafts.find((d) => d?.status === st)).find(Boolean) || null
  return {
    id: row.id,
    volume: volumes.some((v) => v > 0) ? roundVolume(volumes.reduce((s, v) => s + v, 0)) : null,
    hasVolume: volumes.some((v) => v > 0),
    unitPrice: uniform ? lead.v.unitPrice : null,
    mixed: priced.length > 0 && !uniform,
    prices: [...new Set(priced.map((x) => roundMoney(x.v.unitPrice)))],
    total: totals.length ? roundMoney(totals.reduce((s, t) => s + t, 0)) : null,
    primary: lead ? lead.v.primary : 'unit',
    pricedCount: priced.length,
    allPriced: priced.length === targets.length && targets.length > 0,
    partial: priced.length > 0 && priced.length < targets.length,
    volumeChanged: views.some((v) => v.volumeChanged),
    draft: withDraft,
  }
}

// Сумма на строку из нескольких ВОР → доли по объёму, сумма долей ровно равна введённой (до копейки): метод наибольших остатков.
// volumes — объёмы целей; у цели без объёма доли нет (null): ей пишется цена за единицу. Нет ни одного объёма — все null.
export function splitTotal(total, volumes) {
  const cents = Math.round(Number(total) * 100)
  const vs = volumes.map((v) => (Number(v) > 0 ? Number(v) : 0))
  const all = vs.reduce((s, v) => s + v, 0)
  if (!(all > 0) || !Number.isFinite(cents)) return volumes.map(() => null)
  const exact = vs.map((v) => (cents * v) / all)
  const shares = exact.map((x) => Math.floor(x + 1e-9))
  let rest = cents - shares.reduce((s, c) => s + c, 0)
  const order = exact.map((x, i) => ({ i, frac: x - shares[i] })).filter((o) => vs[o.i] > 0).sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (let k = 0; rest > 0 && order.length; k = (k + 1) % order.length) { shares[order[k].i] += 1; rest -= 1 }
  return shares.map((c, i) => (vs[i] > 0 ? c / 100 : null))
}

// Ввод значения в строку → записи по её целям: [{ target, mode, value }]. Цена (field 'unit') — каждой цели; сумма (field 'total') на
// строку из нескольких ВОР — доли по объёму (цена за единицу одна), цели без объёма — цена за единицу = сумма ÷ общий объём.
// value — число (уже разобранное) или null (поле очистили → mode 'clear').
export function planCommit(row, field, value) {
  const targets = row.targets
  if (value == null) return targets.map((target) => ({ target, mode: 'clear', value: null }))
  if (field !== 'total' || targets.length === 1) return targets.map((target) => ({ target, mode: field, value }))
  const shares = splitTotal(value, targets.map((t) => t.volume))
  const allVolume = targets.reduce((s, t) => s + (Number(t.volume) > 0 ? Number(t.volume) : 0), 0)
  return targets.map((target, i) => (shares[i] != null
    ? { target, mode: 'total', value: shares[i] }
    : { target, mode: 'unit', value: roundMoney(value / allVolume) }))
}

// ── Фильтры, счётчики, итоги ────────────────────────────────────────────────────────────────────────

// Поиск по наименованию без регистра и фильтр «Все / Не расценены / Расценены» над готовыми строками { row, view }.
export function filterRows(rows, { query = '', filter = 'all' } = {}) {
  const q = tidy(query).toLowerCase()
  return rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false
    if (filter === 'priced') return r.view.allPriced
    if (filter === 'unpriced') return !r.view.allPriced
    return true
  })
}

// Счётчики кнопок фильтра — по всем строкам, поиск их не меняет.
export function countRows(views) {
  const priced = views.filter((v) => v.allPriced).length
  return { all: views.length, priced, unpriced: views.length - priced }
}

// Сводка по ВОРам: сколько позиций расценено и на какую сумму. Сумма — по всем позициям ВОР, не по показанным.
export function vorSummaries(model, rateIndex, drafts = {}) {
  return model.docs.map((d) => {
    let priced = 0
    let total = 0
    for (const p of d.positions) {
      const key = posKey(d.name, p.key)
      const v = targetView(p, rateIndex.get(key) || null, drafts[key] || null)
      if (!v.priced) continue
      priced += 1
      total += v.total || 0
    }
    return { name: d.name, count: d.positions.length, priced, total: roundMoney(total) }
  })
}

export const grandTotal = (summaries) => roundMoney(summaries.reduce((s, d) => s + d.total, 0)) || 0

// Цены, у которых в ВОРах тендера уже нет позиции («Нет в ВОР»): ключ (ВОР, наименование и единица) не совпал ни с одной.
export function orphanRates(model, rates) {
  const keys = new Set(model.docs.flatMap((d) => d.positions.map((p) => posKey(d.name, p.key))))
  return (rates || []).filter((r) => !keys.has(posKey(r.estimate_name, keyOfRow(r))))
}

// ── Excel ───────────────────────────────────────────────────────────────────────────────────────────

export const EXPORT_HEAD = ['№', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС, ₽', 'Итого с НДС, ₽']

// Свежая цена той же работы в другом ВОР: в выгрузке цена собранной работы стоит во всех её ВОР (в базу не пишется).
function donorOf(group, rateIndex) {
  const rated = group.targets.map((t) => rateIndex.get(posKey(t.estimateName, t.key))).filter(Boolean)
  return rated.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0] || null
}

// Листы выгрузки: по листу на ВОР (№ — место работы в ВОР), строка ИТОГО. onlyUnpriced — только работы без цены (в том числе и после
// того, как цена собранной работы проставлена во все её ВОР), без ИТОГО. rateIndex — «ВОР∣ключ» → цена. Выгрузка без запросов к серверу.
export function exportSheets(model, rateIndex, { onlyUnpriced = false } = {}) {
  const groupOf = new Map(model.groups.map((g) => [g.key, g]))
  const used = new Set()
  const sheets = []
  for (const d of model.docs) {
    const rows = []
    let sum = 0
    d.positions.forEach((p, i) => {
      const own = rateIndex.get(posKey(d.name, p.key)) || null
      const rate = own || donorOf(groupOf.get(p.key), rateIndex)
      const view = targetView(p, rate)
      // Цена за единицу — как в таблице: в копейках; сумма — по объёму этого ВОР.
      if (onlyUnpriced && view.priced) return
      const total = view.priced && p.volume != null && p.volume > 0 ? (own ? view.total : roundMoney(view.unitPrice * p.volume)) : null
      if (total != null) sum += total
      rows.push([i + 1, p.name, p.unit, p.volume ?? '', view.priced ? roundMoney(view.unitPrice) : '', total ?? ''])
    })
    if (!rows.length) continue
    if (!onlyUnpriced) rows.push(['', 'ИТОГО', '', '', '', roundMoney(sum)])
    let name = d.name.replace(/[\\/:*?[\]]/g, ' ').slice(0, 31)
    for (let n = 2; used.has(name); n++) name = `${name.slice(0, 27)} (${n})`
    used.add(name)
    sheets.push({ name, rows: [EXPORT_HEAD, ...rows], widths: [6, 60, 10, 14, 20, 18] })
  }
  return sheets
}

// ── Импорт цен из Excel по ВОР ──────────────────────────────────────────────────────────────────────

// Строки файла (parsePriceRows) → позиции одного ВОР. Совпадение — по ключу «наименование + единица». В файле нет столбца единицы —
// по наименованию, если оно в ВОР одно (иначе неоднозначно — такая строка не берётся). Ответ:
//   newItems      — позиции без цены: { position, price };
//   sameItems     — цена та же (до копейки): { position, rate, price };
//   conflictItems — цена другая: { position, rate, price, existingPrice, difference, percentDiff } — по умолчанию решение «оставить»;
//   unmatched     — строки файла, которых нет в ВОР: { name, unit, price, reason: 'absent' | 'unit' | 'ambiguous' }.
export function matchImport(items, positions, rateIndex, estimateName) {
  const byKey = new Map(positions.map((p) => [p.key, p]))
  const byName = new Map()
  for (const p of positions) {
    const nk = normName(p.name)
    if (!byName.has(nk)) byName.set(nk, [])
    byName.get(nk).push(p)
  }
  const newItems = []
  const sameItems = []
  const conflictItems = []
  const unmatched = []
  const taken = new Set()
  for (const it of items) {
    let position = byKey.get(workKey(it.name, it.unit)) || null
    if (!position) {
      const sameName = byName.get(normName(it.name)) || []
      if (!it.unit && sameName.length === 1) position = sameName[0]
      else if (!it.unit && sameName.length > 1) { unmatched.push({ ...it, reason: 'ambiguous' }); continue }
      else { unmatched.push({ ...it, reason: sameName.length ? 'unit' : 'absent' }); continue }
    }
    if (taken.has(position.key)) continue
    taken.add(position.key)
    const rate = rateIndex.get(posKey(estimateName, position.key)) || null
    if (!rate) { newItems.push({ position, price: it.price }); continue }
    const existingPrice = exactPrice(rate)
    if (roundMoney(existingPrice) === roundMoney(it.price)) { sameItems.push({ position, rate, price: it.price }); continue }
    conflictItems.push({
      position, rate, price: it.price, existingPrice, difference: roundMoney(it.price - existingPrice),
      percentDiff: existingPrice > 0 ? ((it.price - existingPrice) / existingPrice) * 100 : 0,
    })
  }
  return { newItems, sameItems, conflictItems, unmatched }
}

// Комментарий и документ позиции: пустая строка (ни комментария, ни адреса, ни файла) базе не нужна — её убирает клиент.
export const noteIsEmpty = (note) => !String(note?.comment ?? '').trim() && !note?.url && !note?.s3_document_id

// Итоговая строка заметки позиции: за основу — base (то, что в базе или что страница знает о ней), поверх — только изменённые поля patch
// (комментарий — из ячейки, адрес и файл — из окна документа). Комментарий склеивается с текстом в base (mergeNote), когда известно, что
// человек видел, начиная писать (seen): текст коллеги, который страница успела перечитать, пока ячейка была в фокусе, не затирается и
// без конфликта версий. Мой текст, начинающийся с того, что уже в базе, — мой как есть (ответ прежней записи потерялся, человек дописал:
// склейка добавила бы продолжение второй раз). Совпал с seen или с моим — мой текст.
const cleanText = (v) => String(v ?? '').trim() || null
export function applyNotePatch(base, patch, { seen = null } = {}) {
  const out = { comment: cleanText(base?.comment), url: cleanText(base?.url), s3_document_id: base?.s3_document_id || null }
  if ('comment' in patch) {
    const mine = cleanText(patch.comment)
    // Короткий путь — только когда в базе то же, что человек видел, плюс продолжение (ответ прежней записи потерян) и мой текст
    // продолжает его: коллега мог и сократить текст (current не начинается с seen) — тогда его хвост не возвращается, работает mergeNote.
    const continues = !!mine && !!out.comment && mine.startsWith(out.comment) && out.comment.startsWith(seen ?? '')
    out.comment = seen != null && !continues
      ? (cleanText(mergeNote(seen, mine || '', out.comment || '')) ?? null)
      : mine
  }
  if ('url' in patch) out.url = cleanText(patch.url)
  if ('s3_document_id' in patch) out.s3_document_id = patch.s3_document_id || null
  return out
}

// Список значений для фильтра in PostgREST: ("а","б,в","г\"д"). Свободный текст (наименование, подпись ВОР) берётся в кавычки целиком и
// экранируется по правилам PostgREST: \ → \\, " → \". supabase-js (.in) кавычит значение только при [,()] и не экранирует внутренние
// кавычки и обратную косую черту — запрос с такой работой отвечает 400 или меняет значение; поэтому список строится здесь и передаётся
// через .filter(столбец, 'in', список). Повторы убираются.
export function postgrestList(values) {
  const quoted = [...new Set((values || []).map((v) => String(v)))].map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
  return `(${quoted.join(',')})`
}
