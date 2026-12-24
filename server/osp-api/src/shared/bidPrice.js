// КОПИЯ src/utils/bidPrice.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Цены подрядчика по позициям ВОР — ключи, суммы и структура КП с ценами (миграция 20261102). Без библиотеки Excel: модуль берут
// кабинет подрядчика (расценка на сайте), выгрузка и служба osp-api (копия в server/osp-api/src/shared, scripts/sync-osp-api-shared.mjs).
// Разбор книги ВОР — bidVor.js.
import { normName } from './supplyRateHelpers.js'
import { normUnit } from './supplySimilarity.js'

export const BID_KINDS = ['material', 'work']
export const BID_KIND_LABEL = { material: 'Материалы', work: 'Работы' }

// Ключи позиции — те же, что пишет bid_rates_save.
export const bidItemKey = (name) => normName(String(name ?? '').replace(/\s+/g, ' ').trim())
export const bidUnitKey = (unit) => normUnit(unit)
export const bidKey = (kind, name, unit) => `${kind}|${bidItemKey(name)}|${bidUnitKey(unit)}`
export const rateKey = (r) => `${r.kind}|${r.item_key}|${r.unit_key || ''}`

// ── Суммы ────────────────────────────────────────────────────────────────────────────────────────────
// Один расчёт для сайта и копии «ВОР с ценами»: каждое вхождение «цена × объём» округляется до копейки как ROUND в Excel (половина —
// от нуля), дальше складываются целые копейки. Умножение — в десятичных числах, без двоичной погрешности (1,005 → 1,01).
export const roundMoney2 = (n) => Math.round(n * 100) / 100
// Предел точных сумм в формулах Excel (15 значащих цифр); за ним суммы не считаются.
export const MAX_KOPECKS = 999_999_999_999_999

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/
// Число → [целое BigInt, знаков после запятой]. Как Excel — не больше 15 значащих цифр: 1.03 × 1.15 = 1.1844999999999999 это 1,1845.
function decimalOf(n) {
  const m = DECIMAL.exec(String(Number(n.toPrecision(15))))
  if (!m) return null
  const scale = (m[3]?.length || 0) - Number(m[4] || 0)
  const digits = BigInt(m[1] + m[2] + (m[3] || ''))
  return scale < 0 ? [digits * BigInt(10) ** BigInt(-scale), 0] : [digits, scale]
}
function divideHalfUp(num, den) {
  const abs = num < 0 ? -num : num
  const q = (abs * BigInt(2) + den) / (den * BigInt(2))
  return num < 0 ? -q : q
}
const safeKopecks = (big) => {
  const n = Number(big)
  return Math.abs(n) <= MAX_KOPECKS ? n : null
}

// Цена × объём в копейках; нет цены или объёма (или сумма за пределом) — null.
export function lineKopecks(price, volume) {
  if (price == null || price === '' || volume == null || volume === '') return null
  const p = decimalOf(Number(price))
  const v = decimalOf(Number(volume))
  if (!p || !v) return null
  return safeKopecks(divideHalfUp(p[0] * v[0] * BigInt(100), BigInt(10) ** BigInt(p[1] + v[1])))
}

// НДС внутри суммы с НДС, в копейках: сумма × ставка / (100 + ставка). Ставка — до двух знаков.
export function vatKopecks(kopecks, rate) {
  if (!kopecks || !rate) return 0
  const r = BigInt(Math.round(rate * 100))
  return Number(divideHalfUp(BigInt(Math.round(kopecks)) * r, BigInt(10000) + r))
}

// Сумма позиции в рублях: нет цены или объёма — null.
export function lineTotal(price, volume) {
  const k = lineKopecks(price, volume)
  return k == null ? null : k / 100
}

// Уровень раздела «КП»: без номера — 0 (заголовок системы), «1» — 1, «1.2» — 2.
export const validSectionLevel = (level) => Number.isInteger(level) && level >= 0 && level <= 7
export const sectionLevel = (num) => {
  const n = String(num ?? '').trim().replace(/\.$/, '')
  return n ? n.split('.').length : 0
}

const rowKind = (r) => (r.type === 'work' ? 'work' : 'material')
const volumeOfRows = (rows) => rows.reduce((sum, r) => (r.volume == null || r.volume === '' || !Number.isFinite(Number(r.volume))
  ? sum : Math.round(((sum ?? 0) + Number(r.volume)) * 10000) / 10000), null)

// Расчётные вхождения позиций одной ведомости: строки «КП», когда вместе они дают объём позиции списка; иначе — объём списка
// (строки «КП» такой позиции в суммы разделов не входят). → Map(ключ позиции → { rows: строки | null, volume }).
export function structureCoverage(positions, structure) {
  const byKey = new Map()
  for (const r of structure || []) {
    if (r.type === 'section' || !String(r.name ?? '').trim()) continue
    const key = bidKey(rowKind(r), r.name, r.unit)
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(r)
  }
  return new Map((positions || []).map((p) => {
    const rows = byKey.get(p.key)
    const volume = p.volume ?? null
    return [p.key, { volume, rows: rows && volumeOfRows(rows) === volume ? rows : null }]
  }))
}

// Структура «КП» с ценами: строки + суммы работ и материалов по каждому разделу и всему ВОР.
// prices — Map(bidKey → цена за единицу). Раздел копит суммы своих строк до следующего раздела того же или более
// высокого уровня; вложенные разделы входят в суммы старших. positions — позиции расценки этой ведомости: цена, для которой строки
// «КП» не дают объём списка, входит только в общий итог (totals.unassigned), а не в произвольный раздел.
// Суммы — в рублях из целых копеек. missing — строк без цены, computed — строк с посчитанной суммой, unknown — с ценой, но без объёма.
export function priceStructure(rows, prices, positions = null) {
  const coverage = positions ? structureCoverage(positions, rows) : null
  const covered = new Set(coverage ? [...coverage.values()].flatMap((x) => x.rows || []) : [])
  const empty = () => ({ materials: 0, works: 0, missing: 0, computed: 0, unknown: 0 })
  const out = []
  const totals = { ...empty(), priced: 0, items: 0, unassigned: 0 }
  const open = []
  let work = null
  let file
  for (const r of rows) {
    if (file !== r.fileId) {
      file = r.fileId
      open.length = 0
      work = null
    }
    if (r.type === 'section') {
      const level = validSectionLevel(r.sectionLevel) ? r.sectionLevel : sectionLevel(r.num)
      while (open.length && open[open.length - 1].level >= level) open.pop()
      const section = { ...r, level, ...empty() }
      open.push(section)
      out.push(section)
      work = null
      continue
    }
    const kind = rowKind(r)
    const key = bidKey(kind, r.name, r.unit)
    const price = (!coverage || coverage.has(key) ? prices.get(key) : null) ?? null
    const inside = !coverage || covered.has(r)
    const kopecks = price != null && inside ? lineKopecks(price, r.volume) : null
    totals.items += 1
    if (price != null) totals.priced += 1
    const field = kind === 'work' ? 'works' : 'materials'
    for (const bucket of [totals, ...open]) {
      if (price == null) bucket.missing += 1
      else if (kopecks != null) { bucket.computed += 1; bucket[field] += kopecks }
      else if (inside) bucket.unknown += 1
    }
    const item = { ...r, kind, price, total: kopecks == null ? null : kopecks / 100, outside: price != null && !inside }
    out.push(item)
    if (kind === 'work') { work = item; continue }
    if (work && kopecks != null) work.materialKopecks = (work.materialKopecks || 0) + kopecks
  }
  for (const [key, c] of coverage || []) {
    if (c.rows) continue
    const price = prices.get(key)
    const kopecks = price == null ? null : lineKopecks(price, c.volume)
    if (kopecks == null) continue
    totals.computed += 1
    totals.unassigned += kopecks
    totals[key.startsWith('work|') ? 'works' : 'materials'] += kopecks
  }
  for (const x of out) {
    if (x.type === 'section') {
      x.materials /= 100
      x.works /= 100
    } else if (x.kind === 'work') {
      const own = x.total == null ? null : Math.round(x.total * 100)
      const mats = x.materialKopecks ?? null
      x.materialsTotal = mats == null ? null : mats / 100
      x.fullTotal = own == null && mats == null ? null : ((own || 0) + (mats || 0)) / 100
      delete x.materialKopecks
    }
  }
  totals.materials /= 100
  totals.works /= 100
  totals.unassigned /= 100
  return { rows: out, totals }
}

// Для того же ID список из старого браузера, подтверждённый снимок и КП должны совпадать.
export const bidPositions = (parsed) => [...(parsed?.materials || []), ...(parsed?.works || [])]
export function sameBidPositions(a, b) {
  if (!a || !b || a.length !== b.length) return false
  const byKey = new Map(a.map((p) => [p.key, p]))
  if (byKey.size !== a.length) return false
  return b.every((p) => {
    const prev = byKey.get(p.key)
    return prev && byKey.delete(p.key) && prev.kind === p.kind && prev.unitKey === p.unitKey
      && (prev.volume ?? null) === (p.volume ?? null)
  })
}
