// «Материалы»: по позициям ПДЦ или сводом — по этому договору или по всем договорам объекта. «Заказано» — по отправленным
// заявкам, черновики — штриховкой шкалы. Итогового блока нет (решение владельца). Свойства — как у всех вкладок договора.
import { useMemo, useState } from 'react'
import TenderSubTabs from '../../../components/tender-screen/TenderSubTabs'
import VorTable from '../../../components/vor-table/VorTable'
import VorSearch from '../../../components/vor-table/VorSearch'
import { IconFileDown } from '../../../components/icons/ActionIcons'
import { currencySymbol } from '../../../utils/estimateImport'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { derive, dmTotalsOf, sumTotals, totalsOf } from '../model/contracts'
import { useDrafts, useParts } from '../model/data'
import { money, qty } from '../model/format'
import { fromQtyUnits, toQtyUnits } from '../model/money'
import { saveMaterials } from '../model/xlsx'
import { DmMark, FilterChip, Meter, ToolButton, Tools, contractNo, fit, gapShort, moneyTitle, totalsHint, useExport, useFolds, vatMode, vatWords, widest, withUnit } from './parts'
import { groupLabel, searchRows, treeRows } from './rows'

const VIEWS = [{ key: 'rows', label: 'По позициям' }, { key: 'summary', label: 'Свод по материалам' }]
// Материал большой ПДЦ стоит в сотнях позиций: в ячейке свода — первые из них.
const AT_SHOWN = 10
const DM_NOTE = 'поставка СУ-10, в цену договора не входит'

const hasPdc = (contract) => contract.refs.some((ref) => ref.psdcId)
const numbers = (list) => list.map((x) => contractNo(x.number)).join(', ')

// Стоимость строки свода, как она показана: при разных режимах НДС в таблице — «без НДС». Ею же строки и сортируются.
const shownCost = (sum, mixed) => (mixed ? sum.netMaterials : sum.materials)

// Одинаковые текст, единица и приобретатель — одна строка; цены и стоимости считаются по каждому договору отдельно.
function summaryOf(items, mixed) {
  const map = new Map()
  for (const { contract, derived } of items) {
    for (const row of derived.rows) {
      if (!row.hasMaterial) continue
      const key = JSON.stringify([row.material, row.unit, row.dm])
      let m = map.get(key)
      if (!m) {
        map.set(key, m = { id: key, material: row.material, unit: row.unit, dm: row.dm, makers: new Set(), prices: new Map(), byContract: new Map(),
          at: [], needUnits: 0, orderedUnits: 0, draftedUnits: 0 })
      }
      const mode = vatMode(derived.vatOf(row.partKey))
      if (row.maker) m.makers.add(row.maker)
      m.prices.set(`${row.matUnitPrice}:${mode}:${contract.currency}`, { price: row.matUnitPrice, mode, currency: contract.currency })
      if (!m.byContract.has(derived)) m.byContract.set(derived, [])
      m.byContract.get(derived).push(row)
      m.at.push({ id: row.id, number: contract.number, code: row.code })
      m.needUnits += row.needUnits
      m.orderedUnits += derived.orderedUnits(row.id)
      m.draftedUnits += toQtyUnits(derived.drafted(row.id))
    }
  }
  // Без суммы (не указана ставка) — в конце.
  const rank = (m) => shownCost(m.sum, mixed) ?? -Number.MAX_VALUE
  return [...map.values()].map((m) => ({
    ...m,
    maker: [...m.makers].join(', '),
    need: fromQtyUnits(m.needUnits),
    // Стоимость ДМ в materials обычных итогов не входит — у давальческой строки свода итог свой.
    sum: sumTotals([...m.byContract].map(([derived, rows]) => (m.dm ? dmTotalsOf : totalsOf)(derived, rows))),
  })).sort((a, b) => rank(b) - rank(a))
}

export default function MaterialsTab({ contract, contracts, derived }) {
  const [view, setView] = useState('rows')
  const [allOfObject, setAllOfObject] = useState(false)
  const [who, setWho] = useState('')
  const [query, setQuery] = useState('')
  const [run, exportError] = useExport()
  const folds = useFolds(() => true)
  const drafts = useDrafts()
  const summary = view === 'summary'

  const siblings = useMemo(() => (contract.object.id ? contracts.filter((c) => c.object.id === contract.object.id) : [contract]), [contract, contracts])
  const withPdc = useMemo(() => siblings.filter(hasPdc), [siblings])
  const wide = summary && allOfObject
  const list = useMemo(() => (wide ? withPdc : [contract]), [wide, withPdc, contract])
  const reads = useParts(list)
  const items = useMemo(() => list.map((c) => {
    if (c.id === contract.id) return { contract: c, derived }
    const read = reads.get(c.id)
    return { contract: c, read, derived: derive(c, read.parts, drafts[c.id]) }
  }), [list, contract.id, derived, reads, drafts])
  const ready = useMemo(() => items.filter((x) => x.derived.loaded), [items])
  const loading = items.filter((x) => x.read?.status === 'loading').map((x) => x.contract)
  const failed = items.filter((x) => x.read?.status === 'error')
  const incomplete = ready.length < items.length

  // Режим НДС и валюта выгрузки: разные режимы приводятся к «без НДС», разные валюты не складываются.
  const grand = useMemo(() => sumTotals(ready.map((x) => totalsOf(x.derived, x.derived.rows))), [ready])
  const mixed = grand.mode === 'mixed'
  const { currency } = grand
  const groups = useMemo(() => (summary ? summaryOf(ready, mixed) : []), [summary, ready, mixed])
  const own = useMemo(() => derived.rows.filter((r) => r.hasMaterial), [derived])
  const all = summary ? groups : own

  const searching = !!query.trim()
  const tree = useMemo(() => {
    const fits = (m) => !who || (who === 'dm') === m.dm
    if (summary) return groups.filter(fits).map((m, i) => ({ id: m.id, kind: 'item', r: m, num: i + 1 }))
    return treeRows(derived.parts, { folds: searching ? { isOpen: () => true } : folds, keep: (r) => r.hasMaterial && fits(r) })
  }, [summary, groups, derived.parts, who, searching, folds])
  const rows = useMemo(() => searchRows(tree, query, ({ r }) => (summary
    ? `${r.material} ${r.maker} ${r.at.map((p) => p.code).join(' ')}`
    : `${r.code} ${r.material} ${r.maker} ${r.name}`)), [tree, query, summary])

  const orderedOf = (r) => (summary ? r.orderedUnits : derived.orderedUnits(r.id))
  const draftedOf = (r) => (summary ? r.draftedUnits : toQtyUnits(derived.drafted(r.id)))
  const order = (r) => {
    const ordered = fromQtyUnits(orderedOf(r))
    const drafted = fromQtyUnits(draftedOf(r))
    if (!ordered && !drafted) return <span className="tp-dash">—</span>
    const title = `Заказано ${qty(ordered)} из ${withUnit(qty(r.need), r.unit)}${drafted ? `, в черновиках ещё ${qty(drafted)}` : ''}`
    return <Meter value={ordered} of={r.need} draft={drafted} title={title}><span>{qty(ordered)}</span></Meter>
  }
  const unit = (r) => {
    const byNorm = summary ? [...r.byContract.values()].some((found) => found.some((row) => row.norm !== 1)) : r.norm !== 1
    return byNorm ? <span title="Единица указана по позиции ПДЦ">{r.unit}</span> : r.unit
  }
  const notInPrice = (tip) => <span className="bid-muted-cell" title={tip ? `${tip} — ${DM_NOTE}` : DM_NOTE}>не в цене</span>
  const price = (r) => {
    if (!summary) return money(r.matUnitPrice)
    if (r.prices.size > 1) return <span title="В позициях ПДЦ цены разные">разные</span>
    const [one] = r.prices.values()
    return <>{money(one.price)}{(mixed || !currency) && <span className="vor-sub">{vatWords(one.mode)}, {currencySymbol(one.currency)}</span>}</>
  }
  const cost = (r) => {
    if (!summary) return r.dm ? notInPrice(`${money(r.matCost)} ${currencySymbol(contract.currency)}`) : money(r.matCost)
    const value = shownCost(r.sum, mixed)
    if (r.dm) {
      // Разные валюты не складываются — суммы в подсказке нет.
      if (r.sum.currency == null) return notInPrice('')
      return notInPrice(value == null ? `— (${totalsHint(r.sum)})` : `${money(value)} ${currencySymbol(r.sum.currency)} ${vatWords(mixed ? 'without' : r.sum.mode)}`)
    }
    if (value == null) return <span title={totalsHint(r.sum)}>—</span>
    return currency ? money(value) : `${money(value)} ${currencySymbol(r.sum.currency)}`
  }

  const sizes = widest(ready.flatMap((x) => x.derived.parts), grand.gross, groups)
  const columns = [
    { key: 'num', title: summary ? '№' : '№ п/п', width: 4, pin: 'left', mobile: 'num' },
    { key: 'name', title: summary ? 'Материал' : 'Материал и позиция ПДЦ', pin: 'left', offset: 4, align: 'left', minWidth: summary ? 16 : 17, mobile: 'name', className: 'bid-col-name' },
    { key: 'maker', title: 'Завод-изготовитель', width: 7.5, align: 'left' },
    summary && { key: 'at', title: 'Позиции ПДЦ', width: wide ? 9.5 : 5.25, align: 'left' },
    { key: 'unit', title: 'Ед. изм.', width: fit(3.5, sizes.unit), mobile: 'hidden' },
    { key: 'need', title: 'По ПДЦ', hint: 'Объём работ × норма расхода', width: fit(6.75, sizes.need), align: 'num' },
    { key: 'order', title: 'Заказано', hint: 'По отправленным заявкам; штриховка — в черновиках', width: fit(8.5, sizes.need + 3.25), align: 'num' },
    { key: 'side', phoneOnly: true, mobile: 'side' },
    { key: 'price', title: moneyTitle('Цена', grand.mode, currency), hint: 'За единицу материала', width: fit(6.25, sizes.matUnitPrice), align: 'num' },
    // У позиций разных режимов НДС режим назван у части; свод приводит их стоимость к «без НДС».
    { key: 'cost', title: moneyTitle('Стоимость', summary && mixed ? 'without' : grand.mode, currency), width: fit(7.75, sizes.sum), align: 'num', className: 'bid-col-sum' },
  ].filter(Boolean)
  const cell = ({ r, num }, { key }) => {
    switch (key) {
      case 'num': return summary ? num : r.code
      case 'name': return <>{r.material} {r.dm && <DmMark />}{!summary && <span className="vor-sub">{r.name}</span>}</>
      case 'maker': return r.maker
      case 'at': return (
        <>
          {r.at.slice(0, AT_SHOWN).map((p) => <span key={p.id} className="ccn-at">{wide && <span className="vor-muted">{contractNo(p.number)} · </span>}{p.code}</span>)}
          {r.at.length > AT_SHOWN && <span className="vor-sub">и ещё {r.at.length - AT_SHOWN} {pluralRu(r.at.length - AT_SHOWN, 'позиция', 'позиции', 'позиций')}</span>}
        </>
      )
      case 'unit': return unit(r)
      case 'need': return <>{qty(r.need)}{!summary && r.norm !== 1 && <span className="vor-sub">{qty(r.volume)} × {qty(r.norm)}</span>}</>
      case 'order': return order(r)
      case 'side': return `${qty(fromQtyUnits(orderedOf(r)))} / ${withUnit(qty(r.need), r.unit)}`
      case 'price': return price(r)
      case 'cost': return cost(r)
      default: return null
    }
  }
  // Доля заказанного у раздела — по стоимости материалов: количества в разных единицах не складываются.
  const groupCells = (row) => {
    const share = (unitsOf) => row.rows.reduce((sum, r) => sum + (r.needUnits ? (r.matCost * unitsOf(r)) / r.needUnits : 0), 0)
    const ordered = share(orderedOf)
    const drafted = share(draftedOf)
    return {
      order: ordered || drafted
        ? <Meter value={ordered} of={share((r) => r.needUnits)} draft={drafted} title="Доля заказанного по стоимости материалов раздела" />
        : '—',
      price: '',
      cost: money(totalsOf(derived, row.rows).materials),
    }
  }
  const pick = (key) => (on) => setWho(on ? key : '')
  const save = () => saveMaterials(ready, wide ? contract.object.name : `договор ${contract.number ? `№ ${contract.number}` : 'без номера'}`)

  // Что ещё не вошло в свод по объекту или войдёт с оговоркой.
  const without = siblings.filter((c) => !hasPdc(c))
  const signing = withPdc.filter((c) => c.status === 'signing')
  const gaps = withPdc.filter((c) => c.id !== contract.id && c.gaps.length > 0)

  return (
    <div className="bid-ws">
      <Tools>
        <TenderSubTabs tabKey="materials" label="Вид материалов" subs={VIEWS} active={view} onSelect={setView} />
        <VorSearch value={query} onChange={setQuery} label="Материал, завод, №" />
        <FilterChip on={who === 'own'} onChange={pick('own')} count={all.filter((m) => !m.dm).length}>Подрядчика</FilterChip>
        <FilterChip on={who === 'dm'} onChange={pick('dm')} count={all.filter((m) => m.dm).length} title="Материалы поставки СУ-10: в цену договора не входят">Давальческие</FilterChip>
        {summary && withPdc.length > 1 && <FilterChip on={wide} onChange={setAllOfObject} count={withPdc.length} title="Собрать материалы всех договоров объекта">Все договоры объекта</FilterChip>}
        <span className="ccn-tools-end">
          <ToolButton icon={<IconFileDown size={14} />} disabled={incomplete || (!wide && !own.length)} title={incomplete ? 'Свод неполный: загружены не все договоры' : undefined}
            onClick={() => run(save)}>Скачать</ToolButton>
        </span>
      </Tools>
      {exportError}
      {loading.length > 0 && <p className="ctp-note is-warn" role="status"><b>Свод неполный.</b> Загружаются договоры: {numbers(loading)}.</p>}
      {failed.length > 0 && (
        <p className="ctp-note is-warn" role="alert">
          <b>Свод неполный.</b> Не загрузилась ПДЦ договоров: {numbers(failed.map((x) => x.contract))}.{' '}
          <button type="button" className="ctp-dl" onClick={() => failed.forEach((x) => x.read.retry())}>Повторить</button>
        </p>
      )}
      {wide && without.length > 0 && <p className="ctp-note is-off">Без ПДЦ, в свод не входят: {numbers(without)}.</p>}
      {wide && signing.length > 0 && <p className="ctp-note is-off">На подписании, заявки по ним ещё не принимаются: {numbers(signing)}.</p>}
      {wide && gaps.map((c) => <p key={c.id} className="ctp-note is-warn">{contractNo(c.number)}, {gapShort(c)}.</p>)}
      <div id={`tsc-pane-materials-${view}`} role="tabpanel" aria-labelledby={`tsc-sub-materials-${view}`}>
        {rows.length > 0 && (
          <VorTable key={view} className="bid-vor bid-kp-table ccn-table" label="Материалы по ПДЦ" columns={columns} rows={rows} cell={cell}
            group={groupLabel} groupAside={() => null} groupCells={groupCells} onToggle={folds.toggle} />
        )}
        {!rows.length && <div className="vor-void">{all.length || incomplete ? 'Нет материалов по запросу' : 'В ПДЦ нет материалов.'}</div>}
      </div>
    </div>
  )
}
