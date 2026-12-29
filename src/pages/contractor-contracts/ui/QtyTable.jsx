// Таблица количеств — общая для акта (объёмы работ) и заявки (материалы): сколько по ПДЦ, занято раньше, сейчас и остаток.
// Столбец подрядчика — голубой, как в «КП»; введённое в пределах ПДЦ — зелёным, сверх ПДЦ и не число — красным.
// У черновика (doc.state === 'draft') с onChange — поля ввода, иначе только чтение из снимка строк.
import { useMemo, useRef, useState } from 'react'
import VorTable, { VOR_PHONE_QUERY } from '../../../components/vor-table/VorTable'
import { useMediaQuery } from '../../../hooks/useMediaQuery'
import { money, parseQty, qty } from '../model/format'
import { fromQtyUnits, toQtyUnits } from '../model/money'
import { DmMark, docWidest, fit, footTotals, mainOf, moneyTitle, phoneTotal, totalsHint, widest, withUnit } from './parts'
import { groupLabel } from './rows'

const KINDS = {
  act: {
    label: 'Объёмы за период', before: 'Предъ\u00adявлено ранее', own: 'За период', price: 'Цена за единицу', total: 'Стоимость', foot: 'ИТОГО за период',
    limitOf: (row) => row.volumeUnits, priceOf: (row) => row.unitPrice, usedOf: (d, row, doc) => d.presentedUnits(row.id, doc.number),
    linesOf: (d, doc) => d.actLines(doc), totalsOf: (d, lines) => d.actTotals({ state: 'presented', lines }),
  },
  request: {
    label: 'Материалы заявки', before: 'Заказано ранее', own: 'В заявке', price: 'Цена по ПДЦ', total: 'Сумма', foot: 'ИТОГО по ценам ПДЦ',
    limitOf: (row) => row.needUnits, priceOf: (row) => row.matUnitPrice, usedOf: (d, row, doc) => d.orderedUnits(row.id, doc),
    linesOf: (d, doc) => d.requestLines(doc), totalsOf: (d, lines) => d.requestTotals({ state: 'sent', lines }),
  },
}

/**
 * derived — Derived договора (прочитанный); doc — акт (kind 'act') или заявка ('request') из drafts; rows — строки treeRows;
 * onToggle — folds.toggle; onChange(rowId, текст) — правка количества черновика.
 * Enter и стрелки в поле переходят по позициям rows, в том числе по ещё не отрисованным.
 */
export default function QtyTable({ derived, doc, kind, rows, onToggle, onChange }) {
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  const spec = KINDS[kind]
  const material = kind === 'request'
  const editable = doc.state === 'draft' && !!onChange
  const table = useRef(null)
  const jumped = useRef(false)

  const lines = useMemo(() => spec.linesOf(derived, doc), [derived, doc, spec])
  const lineOf = useMemo(() => new Map(lines.map((line) => [line.psdcRowId, line])), [lines])
  const total = spec.totalsOf(derived, lines)
  const { mode } = derived.pdc
  const { currency } = derived.contract

  // Количества — стотысячными, как в модели. У готового документа всё берётся из снимка строки.
  const facts = (r) => {
    const line = lineOf.get(r.id)
    const limit = !editable && line ? toQtyUnits(line.volumePdc) : spec.limitOf(r)
    const before = spec.usedOf(derived, r, doc)
    const typed = editable ? doc.input?.[r.id] || '' : ''
    const value = editable ? parseQty(typed) : line?.volume || 0
    const now = Number.isNaN(value) ? 0 : Math.round(value * 1e5)
    const rest = limit - before - now
    const state = Number.isNaN(value) || (editable && now > 0 && rest < 0) ? 'empty' : now > 0 ? 'filled' : null
    // Поля нет, когда вводить нечего: позиция без количества или выбрана раньше.
    const closed = !typed && (limit <= 0 || limit - before <= 0)
    return { line, limit, before, typed, value, now, rest, state, closed, price: !editable && line ? line.unitPrice : spec.priceOf(r) }
  }

  // Переход по столбцу — по списку строк, а не по разметке: в ней только окно вокруг экрана.
  const move = (e, id) => {
    const step = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    for (let i = rows.findIndex((row) => row.id === id) + step; i >= 0 && i < rows.length; i += step) {
      const row = rows[i]
      if (row.kind !== 'item' || facts(row.r).closed) continue
      jumped.current = true
      table.current?.focusRow(row.id, '.ccn-qty')
      return
    }
  }
  const input = (r, f) => (
    <input type="text" inputMode="decimal" className="bid-money-input ccn-qty" value={f.typed} placeholder="0" aria-invalid={f.state === 'empty' || undefined}
      aria-label={`${spec.own}: ${r.code} ${material ? r.material : r.name}, ${r.unit}`}
      onChange={(e) => onChange(r.id, e.target.value)} onKeyDown={(e) => move(e, r.id)}
      onFocus={(e) => { if (jumped.current) { jumped.current = false; e.target.select() } }} />
  )
  const sumOf = (f) => (f.line ? money(f.line.amount) : <span className="bid-muted-cell">—</span>)
  const left = (f) => (f.rest < 0 ? <b className="ccn-over" title="Больше, чем по ПДЦ">−{qty(fromQtyUnits(-f.rest))}</b> : qty(fromQtyUnits(f.rest)))
  const own = (r, f) => {
    if (!editable) return <b>{qty(f.value)}</b>
    if (!f.closed) return input(r, f)
    return f.limit > 0 ? <span title="Количество по ПДЦ уже выбрано">всё</span> : <span className="bid-muted-cell">—</span>
  }
  const unitHint = (r) => (material && r.norm !== 1 ? <span title="Единица указана по позиции ПДЦ">{r.unit}</span> : r.unit)

  // Ширины под сам документ, пока он открыт, только растут: колонки не прыгают, когда набранное стирают и набирают заново.
  const filled = new Set([...lineOf.keys(), ...Object.keys((editable && doc.input) || {})])
  const current = docWidest([...filled].map((id) => derived.byId.get(id)).filter(Boolean).map(facts), total)
  // Занятое раньше и остаток таких строк видны ещё до набора. От набранного они не зависят, поэтому меряются один раз,
  // при открытии документа, а не на каждую клавишу.
  const [kept, setKept] = useState(() => {
    const earlier = (editable ? derived.rows : []).flatMap((r) => {
      const before = spec.usedOf(derived, r, doc)
      const limit = spec.limitOf(r)
      return before ? [{ limit, before, rest: limit - before, price: spec.priceOf(r), now: 0, value: 0, typed: '' }] : []
    })
    const opened = docWidest(earlier, {})
    return Object.fromEntries(Object.keys(current).map((key) => [key, Math.max(current[key], opened[key])]))
  })
  const grown = Object.fromEntries(Object.keys(current).map((key) => [key, Math.max(kept[key], current[key])]))
  if (Object.keys(grown).some((key) => grown[key] > kept[key])) setKept(grown)

  const sizes = widest(derived.parts, derived.pdc.gross)
  const rest = material ? sizes.needRest : sizes.rest
  const ownRem = Math.max(rest, grown.own) + (editable ? 1.125 : 0) // в поле ввода — свои отступы
  const sum = Math.max(sizes.sum, grown.sum)
  const columns = [
    { key: 'num', title: '№ п/п', width: 4, pin: 'left', mobile: 'num' },
    { key: 'name', title: material ? 'Материал и позиция ПДЦ' : 'Наименование работ', pin: 'left', offset: 4, align: 'left', minWidth: 15, mobile: 'name', className: 'bid-col-name' },
    { key: 'unit', title: 'Ед. изм.', width: fit(3.5, sizes.unit), mobile: 'hidden' },
    { key: 'limit', title: 'По ПДЦ', width: fit(5.5, Math.max(material ? sizes.need : sizes.volume, grown.limit)), align: 'num' },
    { key: 'before', title: spec.before, width: fit(6.25, Math.max(rest, grown.before)), align: 'num' },
    { key: 'own', title: spec.own, width: fit(7, ownRem), align: 'num', className: 'bid-col-own' },
    { key: 'rest', title: 'Остаток', width: fit(5.75, Math.max(rest, grown.rest)), align: 'num' },
    { key: 'price', title: moneyTitle(spec.price, mode, currency), width: fit(6.5, Math.max(material ? sizes.matUnitPrice : sizes.unitPrice, grown.price)), align: 'num' },
    // Две колонки края карточки — VorTable ставит их друг под другом: в одной количество слипалось бы с суммой.
    { key: 'side', phoneOnly: true, mobile: 'side' },
    { key: 'sideSum', phoneOnly: true, mobile: 'side' },
    { key: 'total', title: moneyTitle(spec.total, mode, currency), width: fit(7.75, sum), align: 'num', className: 'bid-col-sum', mobile: 'hidden' },
  ]
  const cell = ({ r }, { key }) => {
    const f = facts(r)
    switch (key) {
      case 'num': return r.code
      case 'name': return material ? <>{r.material} {r.dm && <DmMark />}<span className="vor-sub">{r.name}</span></> : r.name
      case 'unit': return unitHint(r)
      case 'limit': return qty(fromQtyUnits(f.limit))
      case 'before': return qty(fromQtyUnits(f.before))
      case 'own': return own(r, f)
      case 'rest': return left(f)
      case 'price': return money(f.price)
      case 'total': return sumOf(f)
      case 'side': return <b>{withUnit(qty(f.value), r.unit)}</b>
      case 'sideSum': return sumOf(f)
      default: return null
    }
  }
  const cellClass = ({ r }, { key }) => {
    if (!editable || key !== 'own') return ''
    const { state } = facts(r)
    return state ? `bid-kp-price is-${state}` : ''
  }
  const phoneRow = editable && phone ? ({ r }) => {
    const f = facts(r)
    return (
      <div className={`bid-card ccn-card${f.state ? ` is-${f.state}` : ''}`} style={{ '--ccn-money': `${Math.max(ownRem, sum)}rem` }}>
        <div className="bid-card-main"><span className="bid-card-num">{r.code}</span> <b>{material ? r.material : r.name}</b> {r.dm && material && <DmMark />}
          <span className="bid-card-volume">По ПДЦ: {withUnit(qty(fromQtyUnits(f.limit)), r.unit)} · остаток {left(f)}</span></div>
        <div className="bid-card-money">{own(r, f)}<span className="bid-card-sum">{sumOf(f)}</span></div>
      </div>
    )
  } : undefined
  // Итог раздела считает модель — по снимку его строк.
  const groupCells = (row) => {
    const part = row.rows.map((r) => lineOf.get(r.id)).filter(Boolean)
    return { total: part.length ? money(mainOf(spec.totalsOf(derived, part))) : '—' }
  }
  const foot = footTotals(total, spec.foot)

  if (!rows.length) return <div className="vor-void">Нет позиций по запросу</div>
  return (
    <VorTable apiRef={table} className="bid-vor bid-kp-table ccn-table" label={spec.label} columns={columns} rows={rows} cell={cell} cellClass={cellClass}
      group={groupLabel} groupAside={() => null} groupCells={groupCells} onToggle={onToggle} phoneRow={phoneRow}
      footerRows={foot.map((line) => ({ id: line.id, label: line.label, cells: { total: <span title={totalsHint(total)}>{money(line.value)}</span> } }))}
      phoneFooter={phoneTotal(foot[0], currency)} />
  )
}
