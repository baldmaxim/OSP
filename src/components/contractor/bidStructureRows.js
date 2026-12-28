// Строки листа «КП» для общей таблицы ВОР (components/vor-table) из результата priceStructure: разделы с глубиной, работы с их
// материалами и числа для колонок. Суммы здесь не считаются заново — берутся из расчёта, складываются только составляющие одной
// работы. Свёрнутый раздел прячет всё до следующего раздела того же или более высокого уровня, свёрнутая работа — свои материалы.
// Несколько ведомостей («Объединённый ВОР») — подряд, каждая под своей строкой документа (bidDocRow): для свёртывания это раздел уровня −1.
import { bidKey, roundMoney2 } from '../../utils/bidPrice.js'

const DOC_LEVEL = -1
// totals — итоги priceStructure ведомости.
export const bidDocRow = (file, totals) => ({
  id: `doc:${file.id}`, kind: 'doc', depth: 0, level: DOC_LEVEL, foldKey: `doc:${file.id}`, foldLabel: file.name, className: 'bid-kp-doc',
  r: { name: file.name, num: '', ...totals },
})

export function buildBidStructureRows(priced, fileId) {
  const items = priced.filter((r) => r.type !== 'section')
  // Номера — из книги; в старом разборе их нет совсем — тогда порядковые по файлу.
  const numbered = items.some((r) => r.num)
  const rows = []
  const levels = []
  let work = null
  let ordinal = 0
  priced.forEach((r, i) => {
    const id = `${fileId}:${i}`
    if (r.type === 'section') {
      while (levels.length && levels.at(-1) >= r.level) levels.pop()
      work = null
      const depth = levels.length
      // Раздел без названия не показывается, но закрывает ветку: иначе свёртывание и поиск увели бы чужие строки под предыдущий.
      if (!r.name) {
        rows.push({ id, kind: 'section', boundary: true, depth, level: r.level, r })
        return
      }
      levels.push(r.level)
      rows.push({
        id, kind: 'section', depth, level: r.level, r, foldKey: id,
        foldLabel: `${r.num} ${r.name}`.trim(),
        className: 'bid-kp-section',
      })
      return
    }
    ordinal += 1
    const kind = r.kind === 'work' ? 'work' : 'material'
    const row = {
      id, kind, depth: levels.length, r, key: bidKey(kind, r.name, r.unit),
      number: r.num || (numbered ? '' : String(ordinal)),
      className: `bid-kp-${kind}${r.price == null ? ' is-empty' : ''}`,
    }
    if (kind === 'work') {
      work = row
      row.materials = 0
      row.materialsPriced = 0
      row.materialsSummed = 0
      row.missing = r.price == null ? 1 : 0
    } else if (work) {
      work.materials += 1
      if (r.price == null) work.missing += 1
      else work.materialsPriced += 1
      if (r.total != null) work.materialsSummed += 1
      work.foldKey = work.id
      work.foldLabel = `Материалы к работе ${work.number} · ${work.r.name}`.replace(/\s+/g, ' ').trim()
    }
    rows.push(row)
  })
  return rows
}

// Цена материалов на единицу работы: подытог её материалов, делённый на объём работы.
export const materialsUnitPrice = (r) => (r.materialsTotal == null || !Number(r.volume) ? null : roundMoney2(r.materialsTotal / Number(r.volume)))

export function foldBidStructureRows(rows, folded) {
  const out = []
  let hiddenLevel = null
  let hiddenWork = false
  for (const row of rows) {
    if (row.kind === 'section' || row.kind === 'doc') {
      hiddenWork = false
      if (hiddenLevel != null && row.level > hiddenLevel) continue
      hiddenLevel = folded.has(row.id) ? row.level : null
      if (!row.boundary) out.push(folded.has(row.id) ? { ...row, collapsed: true } : row)
      continue
    }
    if (hiddenLevel != null) continue
    if (row.kind === 'work') hiddenWork = folded.has(row.id) && row.foldKey != null
    else if (hiddenWork) continue
    out.push(row.kind === 'work' && hiddenWork ? { ...row, collapsed: true } : row)
  }
  return out
}
