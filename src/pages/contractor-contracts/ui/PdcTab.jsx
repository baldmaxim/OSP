// ПДЦ — видом листа «КП»: заливки разделов и работ, материал строкой под работой, двухуровневая шапка цен, ИТОГО. Состав договора
// (основной и ДС с дополнительными работами) — деревом над таблицей, как ведомости ВОР. Свойства — как у всех вкладок договора.
import { useDeferredValue, useMemo, useState } from 'react'
import TenderSubTabs from '../../../components/tender-screen/TenderSubTabs'
import VorTable from '../../../components/vor-table/VorTable'
import VorSearch from '../../../components/vor-table/VorSearch'
import { IconFileDown } from '../../../components/icons/ActionIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { totalsOf } from '../model/contracts'
import { money, pct, qty } from '../model/format'
import { fromQtyUnits } from '../model/money'
import { savePdc } from '../model/xlsx'
import { ChangeMark, DmMark, FilterChip, Meter, SummaryBand, Tools, fit, footTotals, mainOf, moneyTitle, phoneTotal, totalSums, totalsHint, useExport, useFolds, vatMode, vatWords, widest, withUnit } from './parts'
import { groupLabel, searchRows, treeRows } from './rows'

const LEVELS = [{ key: 'sections', label: 'Разделы' }, { key: 'works', label: 'Позиции' }, { key: 'materials', label: 'С материалами' }]
const DM_HINT = 'Поставка СУ-10: в цену договора не входит'

export default function PdcTab({ contract, derived }) {
  const [level, setLevel] = useState('works')
  const [picked, setPicked] = useState('all')
  const [query, setQuery] = useState('')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [run, exportError] = useExport()
  const folds = useFolds((key) => (key.startsWith('m:') ? level === 'materials' : level !== 'sections'))
  const search = useDeferredValue(query)
  const { parts } = derived

  const shownParts = useMemo(() => (picked === 'all' ? parts : parts.filter((part) => part.ref.key === picked)), [parts, picked])
  const inPart = useMemo(() => shownParts.flatMap((part) => part.rows), [shownParts])
  const filtered = !!search.trim() || onlyChanged
  const tree = useMemo(() => treeRows(shownParts, {
    materials: true, docs: parts.length > 1, folds: filtered ? { isOpen: () => true } : folds, keep: onlyChanged ? (r) => !!r.changed : undefined,
  }), [shownParts, parts, filtered, folds, onlyChanged])
  // При отборе материал показывается, только если его уровень включён или искали по нему.
  const rows = useMemo(() => {
    const found = searchRows(tree, search, ({ kind, r }) => (kind === 'material' ? `${r.material} ${r.maker}` : `${r.code} ${r.name}`))
    return filtered && level !== 'materials' && !search.trim() ? found.filter((row) => row.kind !== 'material') : found
  }, [tree, search, filtered, level])
  const changed = useMemo(() => inPart.filter((r) => r.changed).length, [inPart])

  // Итоги считаются заново только со сменой договора: при прокрутке и раскрытии разделы берутся из памяти.
  const totals = useMemo(() => {
    const bySection = new Map()
    const of = (row) => {
      let sum = bySection.get(row.id)
      if (!sum) bySection.set(row.id, sum = totalsOf(derived, row.rows))
      return sum
    }
    return {
      of, all: totalsOf(derived, derived.rows),
      parts: new Map(parts.map((part) => [part.ref.key, totalsOf(derived, part.rows)])),
    }
  }, [derived, parts])
  const total = useMemo(() => totalsOf(derived, inPart), [derived, inPart])

  if (!derived.pdc) return <div className="bid-state">ПДЦ по договору ещё не загружена.</div>

  const { currency } = contract
  const { mode } = total
  const priceHead = moneyTitle('Цена за единицу', mode, currency)
  const sizes = widest(parts, derived.pdc.gross)
  const columns = [
    { key: 'num', title: '№ п/п', width: 4, pin: 'left', mobile: 'num' },
    { key: 'name', title: 'Наименование работ и материалов', pin: 'left', offset: 4, align: 'left', minWidth: 16.5, mobile: 'name', className: 'bid-col-name' },
    { key: 'unit', title: 'Ед. изм.', width: fit(3.5, sizes.unit), mobile: 'hidden' },
    { key: 'vol', title: 'Объём', width: fit(5.25, Math.max(sizes.volume, sizes.need)), align: 'num', mobile: 'hidden' },
    { key: 'qty', phoneOnly: true, mobile: 'sub' },
    { key: 'norm', title: 'Норма расхода', width: fit(4.75, sizes.norm), align: 'num' },
    { key: 'pm', title: 'Материалы', label: `${priceHead}: материалы`, head: priceHead, width: fit(6.25, Math.max(sizes.matPrice, sizes.matUnitPrice)), align: 'num' },
    { key: 'pw', title: 'Работы', label: `${priceHead}: работы`, head: priceHead, width: fit(6, sizes.workPrice), align: 'num' },
    { key: 'pt', title: 'Итого', label: 'Единичная расценка', head: priceHead, width: fit(6.5, sizes.unitPrice), align: 'num' },
    { key: 'total', title: moneyTitle('Общая стоимость', mode, currency), width: fit(7.75, sizes.sum), align: 'num', mobile: 'hidden', className: 'bid-col-sum' },
    { key: 'done', title: 'Предъ\u00adявлено', label: 'Предъявлено', width: 5.75, align: 'num' },
    { key: 'side', phoneOnly: true, mobile: 'side' },
  ]
  const cell = ({ kind, r }, { key }) => {
    if (kind === 'material') {
      switch (key) {
        case 'name': return <>{r.material} {r.dm && <DmMark />}<span className="vor-sub">{r.maker}</span></>
        case 'unit': return r.norm === 1 ? r.unit : <span title="Единица указана по позиции ПДЦ">{r.unit}</span>
        case 'vol': return qty(r.need)
        case 'qty': return withUnit(qty(r.need), r.unit)
        case 'norm': return qty(r.norm)
        case 'pm': return r.dm ? <span className="bid-muted-cell" title={DM_HINT}>{money(r.matUnitPrice)}</span> : money(r.matUnitPrice)
        case 'total': case 'side': return <span className="bid-muted-cell" title={r.dm ? DM_HINT : 'Входит в стоимость работы'}>{r.dm ? 'не в цене' : money(r.matCost)}</span>
        default: return null
      }
    }
    switch (key) {
      case 'num': return r.code
      case 'name': return <>{r.name}{r.changed && <> <ChangeMark text={r.changed} /></>}</>
      case 'unit': return r.unit
      case 'vol': return qty(r.volume)
      case 'qty': return withUnit(qty(r.volume), r.unit)
      case 'pm': return r.dm ? <DmMark /> : money(r.matPrice)
      case 'pw': return money(r.workPrice)
      case 'pt': return money(r.unitPrice)
      case 'total': case 'side': return money(r.total)
      case 'done': {
        const done = derived.presented(r.id)
        return <Meter value={fromQtyUnits(derived.presentedUnits(r.id))} of={r.volume} title={`Предъявлено ${qty(done)} из ${withUnit(qty(r.volume), r.unit)}`} />
      }
      default: return null
    }
  }
  const groupCells = (row) => {
    const sum = totals.of(row)
    return { total: <span title={totalsHint(sum)}>{money(mainOf(sum))}</span>, done: pct(sum.done, mainOf(sum)) }
  }
  const foot = footTotals(total)
  const pickLevel = (key) => { setLevel(key); folds.reset() }
  const missing = contract.refs.filter((ref) => !ref.psdcId)
  // При разных режимах общий итог — «без НДС», а суммы части — в её режиме: он назван у части.
  const partLabel = (part) => (totals.all.mode === 'mixed' ? `${part.ref.label} · ${vatWords(vatMode(part.vat))}` : part.ref.label)
  const items = [
    ...parts.map((part) => ({ key: part.ref.key, label: partLabel(part), sums: totalSums(totals.parts.get(part.ref.key)) })),
    ...missing.map((ref) => ({ key: ref.key, label: ref.label, note: ref.otherCurrency ? `в другой валюте (${ref.otherCurrency})` : 'ПДЦ не загружена' })),
  ]
  const partKeys = shownParts.map((part) => part.ref.key)

  return (
    <div className="bid-ws">
      <SummaryBand
        title={items.length > 1 ? 'Объединённая ПДЦ' : 'ПДЦ договора'} label="Состав ПДЦ" count={items.length} selected={picked} onSelect={setPicked}
        sums={totalSums(totals.all)} items={items}
        action={(
          <ActionButton onClick={() => run(() => savePdc(contract, derived, partKeys))} disabled={!partKeys.length}
            title={picked === 'all' ? 'Скачать ПДЦ в Excel' : 'Скачать выбранную часть ПДЦ в Excel'}>
            <IconFileDown size={14} />Скачать ПДЦ
          </ActionButton>
        )}
      />
      {exportError}
      <Tools>
        <TenderSubTabs tabKey="pdc" label="Подробность ПДЦ" subs={LEVELS} active={level} onSelect={pickLevel} />
        <VorSearch value={query} onChange={setQuery} label="Работа, материал, №" />
        {(changed > 0 || onlyChanged) && <FilterChip on={onlyChanged} onChange={setOnlyChanged} count={changed} title="Показать только позиции, изменённые дополнительным соглашением">Изменено ДС</FilterChip>}
      </Tools>
      <div id={`tsc-pane-pdc-${level}`} role="tabpanel" aria-labelledby={`tsc-sub-pdc-${level}`}>
        {!partKeys.length && <div className="vor-void">ПДЦ этой части не загружена</div>}
        {partKeys.length > 0 && !rows.length && <div className="vor-void">Нет позиций по запросу</div>}
        {rows.length > 0 && (
          <VorTable
            className="bid-vor bid-kp-table ccn-table" label="ПДЦ" columns={columns} rows={rows} cell={cell} group={groupLabel} groupCells={groupCells} onToggle={folds.toggle}
            groupAside={() => null}
            footerRows={foot.map((line) => ({
              id: line.id, label: line.label,
              cells: { total: <span title={totalsHint(total)}>{money(line.value)}</span>, done: line.id === 'main' ? pct(total.done, mainOf(total)) : '' },
            }))}
            phoneFooter={phoneTotal(foot[0], currency)}
          />
        )}
      </div>
    </div>
  )
}
