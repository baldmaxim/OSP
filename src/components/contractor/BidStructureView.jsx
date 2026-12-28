import VorTable, { VOR_PHONE_QUERY } from '../vor-table/VorTable'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { formatAmount } from '../../utils/money'
import { roundMoney2 } from '../../utils/bidPrice'
import { vatIncluded, vatLabel } from '../../utils/bidForm'
import { materialsUnitPrice } from './bidStructureRows'
import VatMissing from './VatMissing'

// Лист «КП» файла ВОР — только просмотр: разделы, работы и материалы под ними, цены подрядчика из списков «Материалы» / «Работы» и суммы —
// как формулы листа «КП» в Excel. Вносить в него ничего не нужно.
// Оформление — как в выгрузке ВОР (решение владельца 28.12.2026): заливки разделов, работ, колонки контрагента и ИТОГО, ячейка цены — красная,
// пока цены нет, и зелёная, когда она стоит. Ведомость выбирают в сводке над таблицей, поиск и «Свернуть всё» — в строке инструментов
// (данные — useBidStructure). Таблица — общая основа ВОР: двухуровневая шапка цен и сумм, закреплены №, наименование и общая стоимость; на
// телефоне — наименование, объём и стоимость, остальное по нажатию.

const fmtVolume = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('ru-RU', { maximumFractionDigits: 4 }))
const money = (v) => (v == null ? '—' : formatAmount(v))
const sumOf = (a, b) => roundMoney2((a || 0) + (b || 0))
const OUTSIDE = 'Объём строк «КП» не совпадает со списком — сумма этой позиции не разнесена по разделам'
const NONE = 'нет цены'

export default function BidStructureView({ data, rates, vat = null, vatText = '', vatMissing = false, onPickVat }) {
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  const { rows, totals } = data
  if (data.empty) {
    return <div className="bid-state">В файлах ВОР нет листа «КП» со структурой — расценивайте по спискам «Материалы» и «Работы».</div>
  }
  const vatPart = vatText && !vatMissing ? ` ${vatText.replace(' %', '\u00a0%')}` : ''
  const total = sumOf(totals.materials, totals.works)
  const hasTypes = rows.some((row) => row.r.workType)
  const hasNotes = rows.some((row) => row.r.note)

  const missingMark = (n) => (n > 0 ? <span className="bid-kp-missing">без цены: {n}</span> : null)
  const sectionMoney = (section, v) => (section.computed ? money(v) : '—')
  const columns = [
    { key: 'num', title: '№ п/п', width: 4, pin: 'left', mobile: 'num', className: 'bid-col-n' },
    { key: 'code', title: 'КОД', width: 3.9 },
    { key: 'type', title: 'Тип', width: hasTypes ? 4.5 : 3 },
    { key: 'name', title: 'Наименование затрат', pin: 'left', offset: 4, align: 'left', minWidth: 15, mobile: 'name', className: 'bid-col-name' },
    { key: 'comment', title: 'Комментарий контрагента', width: 7.25, align: 'left', className: 'bid-col-own' },
    { key: 'unit', title: 'Ед. изм.', width: 3.5, mobile: 'hidden' },
    { key: 'vol', title: 'Объём', width: 5, align: 'num', mobile: 'hidden' },
    { key: 'qty', phoneOnly: true, mobile: 'sub' },
    { key: 'ratio', title: 'Коэф. расхода по материалу', width: 5.25, align: 'num' },
    { key: 'pm', title: 'Материалы / оборудование', label: 'Цена за ед.: материалы, ₽', head: `Цена за единицу${vatPart},\u00a0₽`, width: 6.75, align: 'num' },
    { key: 'pw', title: 'СМР, ПНР', label: 'Цена за ед.: СМР, ПНР, ₽', head: `Цена за единицу${vatPart},\u00a0₽`, width: 6, align: 'num' },
    { key: 'pt', title: 'Цена за единицу итого,\u00a0₽', width: 6.75, align: 'num' },
    { key: 'sm', title: 'Материалы / оборудование', label: 'Стоимость материалов, ₽', head: `Стоимость итого${vatPart},\u00a0₽`, width: 7.25, align: 'num' },
    { key: 'sw', title: 'СМР, ПНР', label: 'Стоимость СМР, ПНР, ₽', head: `Стоимость итого${vatPart},\u00a0₽`, width: 7.25, align: 'num' },
    { key: 'st', title: 'Общая стоимость, ₽', width: 7.5, pin: 'right', offset: 0, align: 'num', mobile: 'hidden', className: 'bid-col-sum' },
    { key: 'note', title: 'Примечание', width: hasNotes ? 11 : 6, align: hasNotes ? 'left' : undefined },
    { key: 'side', phoneOnly: true, mobile: 'side' },
  ]

  // Заполнена ли ячейка цены: у материала — его цена, у работы — цена СМР и (если есть материалы) цена материалов на единицу; null — цены
  // здесь не бывает. Как условное форматирование книги: 'empty' — красная, 'filled' — зелёная.
  const priceState = (row, key) => {
    // Телефон: справа у материала — его стоимость; нет цены — та же красная плашка.
    if (key === 'side') return row.kind !== 'work' && row.r.price == null ? 'empty' : null
    if (row.kind !== 'work') return key !== 'pm' ? null : row.r.price == null ? 'empty' : 'filled'
    if (key === 'pw') return row.r.price == null ? 'empty' : 'filled'
    if (key !== 'pm' || !row.materials) return null
    return row.materialsPriced === 0 ? 'empty' : row.materialsPriced < row.materials ? 'partial' : 'filled'
  }
  const cellClass = (row, column) => {
    const state = priceState(row, column.key)
    return state ? `bid-kp-price is-${state}` : ''
  }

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
    const unitTotal = unitMaterials == null && r.price == null ? null : sumOf(unitMaterials, r.price)
    // Не все материалы вошли в подытог — суммы с ними помечены как неполные.
    const partial = (node) => (row.materialsSummed < row.materials
      ? <span className="bid-kp-partial" title="Не все материалы работы вошли в сумму — она неполная">{node}</span> : node)
    return {
      pm: priceState(row, 'pm') === 'empty' ? NONE : unitMaterials == null ? null : partial(money(unitMaterials)),
      pw: r.price == null ? NONE : money(r.price),
      pt: unitTotal == null ? null : partial(money(unitTotal)),
      sm: r.materialsTotal == null ? null : partial(money(r.materialsTotal)),
      sw: outside || (r.total == null ? null : money(r.total)),
      st: outside || (r.fullTotal == null ? null : <>{money(r.fullTotal)}{missingMark(row.missing)}</>),
    }
  }
  const cell = (row, column) => {
    const { r } = row
    switch (column.key) {
      case 'num': return row.number || '—'
      case 'code': return r.code || (row.kind === 'work' ? 'Работа' : 'Мат')
      case 'type': return r.workType || null
      case 'name': return r.name
      case 'comment': return rates.get(row.key)?.note || (phone ? '—' : '')
      case 'unit': return r.unit || '—'
      case 'vol': return fmtVolume(r.volume)
      case 'qty': return `${fmtVolume(r.volume)} ${r.unit || ''}`.trim()
      // Неприменимое и незаполненное отделом — пустой ячейкой, как в книге; на телефоне такой строки нет.
      case 'ratio': return r.factor != null ? fmtVolume(r.factor) : null
      case 'note': return r.note ? <span className="bid-kp-note" title={r.note}>{r.note}</span> : null
      case 'side': {
        const own = values(row)
        return priceState(row, 'side') ? NONE : (row.kind === 'work' ? own.st : own.sm) ?? '—'
      }
      default: return values(row)[column.key] ?? null
    }
  }
  const group = (row) => (
    <>
      {row.kind === 'doc' ? <span className="vor-doc-eyebrow">ВОР</span> : row.r.num && <span className="vor-muted">{row.r.num}</span>}
      {row.r.name}
    </>
  )
  const groupAside = (row) => (
    <>
      {missingMark(row.r.missing)}
      {phone && <span className="bid-kp-aside">{sectionMoney(row.r, sumOf(row.r.materials, row.r.works))}</span>}
    </>
  )
  const groupCells = ({ r }) => ({
    sm: sectionMoney(r, r.materials), sw: sectionMoney(r, r.works), st: sectionMoney(r, sumOf(r.materials, r.works)),
  })

  const footLabel = <>ИТОГО{vatPart}{vatMissing && <> <VatMissing onPick={onPickVat} /></>}</>
  const footMoney = (v) => (totals.computed ? money(v) : '—')
  const footerRows = [{
    id: 'total', label: footLabel,
    cells: { sm: footMoney(totals.materials), sw: footMoney(totals.works), st: <>{footMoney(total)}{missingMark(totals.missing)}</> },
  }]
  if (totals.unassigned > 0) {
    footerRows.push({ id: 'unassigned', label: 'В том числе не разнесено по разделам', cells: { st: money(totals.unassigned) } })
  }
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

  if (!rows.length) return <div className="vor-void">Нет позиций по запросу</div>
  return (
    <div className="bid-table-block">
      <VorTable
        className="bid-vor bid-kp bid-kp-table"
        label="КП"
        columns={columns}
        rows={rows}
        cell={cell}
        cellClass={cellClass}
        group={group}
        groupAside={groupAside}
        groupCells={groupCells}
        onToggle={data.toggle}
        footerRows={footerRows}
        phoneFooter={phoneFooter}
      />
    </div>
  )
}
