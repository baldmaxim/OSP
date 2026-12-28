import { useMemo, useState } from 'react'
import { bidPositions, priceStructure, roundMoney2 } from '../../utils/bidPrice'
import { filterVorRows, nameMatches, searchWords } from '../vor-table/vorRows'
import { bidDocRow, buildBidStructureRows, foldBidStructureRows } from './bidStructureRows'

// Данные вкладки «КП»: листы «КП» выбранной ведомости или всех сразу (vorId пуст — «Объединённый ВОР», каждая ведомость под своей
// строкой). Поиск и «Свернуть всё» стоят в строке инструментов рабочего места, таблица — в BidStructureView: состояние у них одно.
// → { empty, rows, totals, searching, foldable, allFolded, toggle(ключ), toggleAll() }
const NO_TOTALS = { materials: 0, works: 0, missing: 0, computed: 0, unknown: 0, priced: 0, items: 0, unassigned: 0 }

export default function useBidStructure({ files, vorId, rates, query, enabled }) {
  const [folded, setFolded] = useState(() => new Set())
  const shown = useMemo(() => (enabled ? files.filter((f) => (!vorId || f.id === vorId) && f.parsed.structure?.length) : []), [enabled, files, vorId])
  const data = useMemo(() => {
    const prices = new Map()
    if (shown.length) for (const [k, r] of rates) if (r.price != null) prices.set(k, r.price)
    const rows = []
    const totals = { ...NO_TOTALS }
    for (const f of shown) {
      const priced = priceStructure(f.parsed.structure, prices, bidPositions(f.parsed))
      if (shown.length > 1) rows.push(bidDocRow(f, priced.totals))
      rows.push(...buildBidStructureRows(priced.rows, f.id))
      for (const key of Object.keys(totals)) totals[key] = roundMoney2(totals[key] + priced.totals[key])
    }
    return { rows, totals }
  }, [shown, rates])
  const words = searchWords(query)
  const searching = words.length > 0
  const rows = searching
    ? filterVorRows(data.rows, (row) => nameMatches(row.r.name, words)).filter((row) => !row.boundary)
    : foldBidStructureRows(data.rows, folded)
  const keys = data.rows.filter((row) => row.foldKey != null).map((row) => row.id)
  const allFolded = keys.length > 0 && keys.every((id) => folded.has(id))
  return {
    empty: enabled && !shown.length,
    rows,
    totals: data.totals,
    searching,
    foldable: !searching && keys.length > 0,
    allFolded,
    toggle: (key) => setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    }),
    toggleAll: () => setFolded(allFolded ? new Set() : new Set(keys)),
  }
}
