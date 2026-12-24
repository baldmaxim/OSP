import { useMemo, useState } from 'react'
import VorSearch from '../vor-table/VorSearch'
import VorTable, { VOR_PHONE_QUERY } from '../vor-table/VorTable'
import { filterVorRows, nameMatches, searchWords } from '../vor-table/vorRows'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { formatAmount } from '../../utils/money'
import { priceStructure, bidPositions, roundMoney2 } from '../../utils/bidPrice'
import { vatIncluded, vatLabel } from '../../utils/bidForm'
import { buildBidStructureRows, foldBidStructureRows, materialsUnitPrice } from './bidStructureRows'
import VatMissing from './VatMissing'

// Лист «КП» файла ВОР — только просмотр: разделы, работы и материалы под ними, цены подрядчика из списков
// «Материалы» / «Работы» и суммы — как формулы листа «КП» в Excel. Вносить в него ничего не нужно.
// Таблица — общая основа ВОР: двухуровневая шапка цен и сумм, закреплены №, наименование и общая стоимость; на телефоне —
// наименование, объём и стоимость, остальное по нажатию.

const fmtVolume = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('ru-RU', { maximumFractionDigits: 4 }))
const money = (v) => (v == null ? '—' : formatAmount(v))
const sumOf = (a, b) => roundMoney2((a || 0) + (b || 0))
const OUTSIDE = 'Объём строк «КП» не совпадает со списком — сумма этой позиции не разнесена по разделам'
const NONE = <span className="bid-muted-cell">нет цены</span>

export default function BidStructureView({ files, rates, vat = null, vatText = '', vatMissing = false, onPickVat }) {
  const withKp = files.filter((f) => f.parsed.structure?.length)
  const [fileId, setFileId] = useState(null)
  const current = withKp.find((f) => f.id === fileId) || withKp[0] || null
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState(() => new Set())
  const phone = useMediaQuery(VOR_PHONE_QUERY)

  const prices = useMemo(() => {
    const m = new Map()
    for (const [k, r] of rates) if (r.price != null) m.set(k, r.price)
    return m
  }, [rates])
  const data = useMemo(() => (current ? priceStructure(current.parsed.structure, prices, bidPositions(current.parsed)) : null), [current, prices])
  const all = useMemo(() => (data ? buildBidStructureRows(data.rows, current.id) : []), [data, current])
  const words = searchWords(query)
  const searching = words.length > 0
  const rows = searching
    ? filterVorRows(all, (row) => nameMatches(row.r.name, words)).filter((row) => !row.boundary)
    : foldBidStructureRows(all, folded)

  if (!withKp.length) {
    return <div className="bid-state">В файлах ВОР нет листа «КП» со структурой — расценивайте по спискам «Материалы» и «Работы».</div>
  }

  const vatPart = vatText && !vatMissing ? ` ${vatText}` : ''
  const { totals } = data
  const incomplete = totals.missing > 0 || totals.unknown > 0
  const total = sumOf(totals.materials, totals.works)
  const foldable = all.filter((row) => row.foldKey != null)
  const allFolded = foldable.length > 0 && foldable.every((row) => folded.has(row.id))
  const toggle = (key) => setFolded((prev) => {
    const next = new Set(prev)
    if (!next.delete(key)) next.add(key)
    return next
  })

  const missingMark = (n) => (n > 0 ? <span className="bid-kp-missing">без цены: {n}</span> : null)
  const sectionMoney = (section, v) => (section.computed ? money(v) : '—')
  const columns = [
    { key: 'num', title: '№', width: 4.5, pin: 'left', mobile: 'num', className: 'bid-col-n' },
    { key: 'code', title: 'КОД', width: 4.4 },
    { key: 'type', title: 'Тип', width: 3.6 },
    { key: 'name', title: 'Наименование', pin: 'left', offset: 4.5, align: 'left', minWidth: 15, mobile: 'name', className: 'bid-col-name' },
    { key: 'comment', title: 'Комментарий контрагента', width: 9, align: 'left' },
    { key: 'unit', title: 'Ед. изм.', width: 4.6, mobile: 'hidden' },
    { key: 'vol', title: 'Объём', width: 6.6, align: 'num', mobile: 'hidden' },
    { key: 'qty', phoneOnly: true, mobile: 'sub' },
    { key: 'ratio', title: 'Коэф. расхода по материалу', width: 6 },
    { key: 'pm', title: 'Материалы / оборудование', label: 'Цена за ед.: материалы, ₽', head: `Цена за единицу${vatPart}, ₽`, width: 7.6, align: 'num' },
    { key: 'pw', title: 'СМР, ПНР', label: 'Цена за ед.: СМР, ПНР, ₽', head: `Цена за единицу${vatPart}, ₽`, width: 6.8, align: 'num' },
    { key: 'pt', title: 'Цена за единицу итого, ₽', width: 7.6, align: 'num' },
    { key: 'sm', title: 'Материалы / оборудование', label: 'Стоимость материалов, ₽', head: `Стоимость итого${vatPart}, ₽`, width: 8, align: 'num' },
    { key: 'sw', title: 'СМР, ПНР', label: 'Стоимость СМР, ПНР, ₽', head: `Стоимость итого${vatPart}, ₽`, width: 8, align: 'num' },
    { key: 'st', title: 'Общая стоимость, ₽', width: 8.6, pin: 'right', offset: 0, align: 'num', mobile: 'hidden', className: 'bid-col-sum' },
    { key: 'note', title: 'Примечание', width: 8 },
    { key: 'side', phoneOnly: true, mobile: 'side' },
  ]

  // Числа одной позиции. Материал: цена и справочная стоимость. Работа: её цена, цена материалов на единицу и обе стоимости.
  const values = (row) => {
    const { r } = row
    const outside = r.outside ? <span title={OUTSIDE}>—</span> : null
    if (row.kind !== 'work') {
      return {
        pm: r.price == null ? NONE : money(r.price),
        sm: outside || <span className="bid-muted-cell">{money(r.total)}</span>,
      }
    }
    const unitMaterials = materialsUnitPrice(r)
    const hasMaterials = row.materials > 0
    const unitTotal = unitMaterials == null && r.price == null ? null : sumOf(unitMaterials, r.price)
    // Не все материалы вошли в подытог — суммы с ними помечены как неполные.
    const partial = (node) => (row.materialsSummed < row.materials
      ? <span className="bid-kp-partial" title="Не все материалы работы вошли в сумму — она неполная">{node}</span> : node)
    return {
      pm: !hasMaterials ? null : unitMaterials != null ? partial(money(unitMaterials)) : row.materialsPriced ? null : NONE,
      pw: r.price == null ? NONE : money(r.price),
      pt: unitTotal == null ? null : partial(money(unitTotal)),
      sm: r.materialsTotal == null ? null : partial(money(r.materialsTotal)),
      sw: outside || (r.total == null ? null : money(r.total)),
      st: outside || (
        <>
          {r.fullTotal == null ? (row.missing > 0 ? NONE : '—') : money(r.fullTotal)}
          {r.fullTotal != null && missingMark(row.missing)}
        </>
      ),
    }
  }
  const cell = (row, column) => {
    const { r } = row
    switch (column.key) {
      case 'num': return row.number || '—'
      case 'code': return r.code || (row.kind === 'work' ? 'Работа' : 'Мат')
      case 'name': return r.name
      case 'comment': return rates.get(row.key)?.note || '—'
      case 'unit': return r.unit || '—'
      case 'vol': return fmtVolume(r.volume)
      case 'qty': return `${fmtVolume(r.volume)} ${r.unit || ''}`.trim()
      case 'type': case 'note': return '—'
      // Неприменимое на телефоне не показывается, в таблице — «—».
      case 'ratio': return phone && row.kind === 'work' ? null : '—'
      case 'side': {
        const own = values(row)
        return row.kind === 'work' ? own.st : own.sm
      }
      default: return values(row)[column.key] ?? (phone ? null : '—')
    }
  }
  const group = ({ r }) => (
    <>
      {r.num && <span className="vor-muted">{r.num}</span>}
      {r.name}
      {missingMark(r.missing)}
    </>
  )
  const groupCells = ({ r }) => ({
    sm: sectionMoney(r, r.materials), sw: sectionMoney(r, r.works), st: sectionMoney(r, sumOf(r.materials, r.works)),
  })

  const footLabel = <>Итого{vatPart}{vatMissing && <> <VatMissing onPick={onPickVat} /></>}</>
  const footMoney = (v) => (totals.computed ? money(v) : '—')
  const footerRows = [{
    id: 'total', label: footLabel,
    cells: {
      sm: footMoney(totals.materials), sw: footMoney(totals.works),
      st: <>{footMoney(total)}{missingMark(totals.missing)}</>,
    },
  }]
  if (totals.computed && vat && !vat.exempt && vat.rate) {
    footerRows.push({
      id: 'vat', label: `В том числе НДС ${vatLabel(vat)}`,
      cells: { sm: money(vatIncluded(totals.materials, vat)), sw: money(vatIncluded(totals.works, vat)), st: money(vatIncluded(total, vat)) },
    })
  }
  const phoneFooter = (
    <div className="bid-card-foot">
      <span>{footLabel}{missingMark(totals.missing)}</span>
      <span>{footMoney(total)}{totals.computed ? ' ₽' : ''}</span>
    </div>
  )

  return (
    <div className="bid-table-block">
      <div className="bid-filters">
        {withKp.length > 1 && (
          <select className="bid-select" value={current.id} onChange={(e) => setFileId(e.target.value)} aria-label="Файл ВОР">
            {withKp.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
        <VorSearch value={query} onChange={setQuery} />
        {!searching && foldable.length > 0 && (
          <button type="button" className="bid-link" onClick={() => setFolded(allFolded ? new Set() : new Set(foldable.map((row) => row.id)))}>
            {allFolded ? 'Развернуть всё' : 'Свернуть всё'}
          </button>
        )}
        <span className={`bid-filters-total${incomplete ? ' is-incomplete' : ''}`}>
          расценено {totals.priced} из {totals.items} строк{totals.missing > 0 ? ` · без цены: ${totals.missing}` : ''}
          {totals.computed ? (
            <> · материалы {money(totals.materials)} ₽ · работы {money(totals.works)} ₽ · итого{vatPart} {money(total)} ₽</>
          ) : ' · суммы нет'}
          {totals.unassigned > 0 && ` · из них не разнесено по разделам ${money(totals.unassigned)} ₽`}
        </span>
      </div>
      <p className="bid-muted">Структура листа «КП» для понимания предложения: цены подставляются из вкладок «Материалы» и «Работы», менять здесь ничего не нужно.</p>
      {rows.length === 0
        ? <div className="vor-void">Нет позиций по запросу</div>
        : (
          <VorTable
            className="bid-vor bid-kp bid-kp-table"
            label="Структура КП"
            columns={columns}
            rows={rows}
            cell={cell}
            group={group}
            groupAside={phone ? (row) => <span className="bid-kp-aside">{sectionMoney(row.r, sumOf(row.r.materials, row.r.works))}</span> : undefined}
            groupCells={groupCells}
            onToggle={toggle}
            footerRows={footerRows}
            phoneFooter={phoneFooter}
          />
        )}
    </div>
  )
}
