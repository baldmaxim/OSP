import { memo, useMemo } from 'react'
import { isWorkItem } from '../../../utils/vorMaterials'
import { buildVorRows, fmtNum } from '../../../utils/tenderEstimateView'
import VorTable, { VOR_PHONE_QUERY } from '../../vor-table/VorTable'
import { useMediaQuery } from '../../../hooks/useMediaQuery'
import { IconFileDown } from '../../icons/ActionIcons'
import DocTree from '../../DocTree'
import { mergeLiveVorTree, liveTreeKey, displayLinkOf } from '../../../utils/estimatLiveUiModel'
import { LiveBadge } from './LiveVorCard'

// Таблица и дерево документов ВОР экрана тендера сотрудника (подвкладка «ВОР»): вынесены из TenderDetailPage — страница держит
// данные и обработчики, разметку отдаёт разделу TenderPackageSection. Поведение прежнее; новое — значок xlsx у каждого ВОР.

// task 348/351: дерево документов ВОР — «Объединённый» + дочерние ВОРы (общий вид DocTree: строка «Объединённого» на всю ширину,
// ВОРы столбиком под ней). У «Объединённого» и у каждого ВОР вплотную справа — значок xlsx.
export const DocTabsTree = memo(function DocTabsTree({ docNames, estimateItems, selected, onSelect, onExport,
  liveSlots = [], selectedSlotId, onSelectSlot, loadedVersions, intervalSec, now }) {
  const rows = useMemo(() => mergeLiveVorTree(docNames, estimateItems, liveSlots), [docNames, estimateItems, liveSlots])
  if (!rows.length) return null
  const xlsx = (doc, label) => onExport && (
    <button type="button" className="doc-tree-addon tsc-xlsx" title={`Скачать ВОР «${label}» (xlsx)`}
      aria-label={`Скачать ВОР «${label}», xlsx`} onClick={() => onExport(doc)}>
      <IconFileDown size={16} />
    </button>
  )
  const selectedKey = selectedSlotId ? liveTreeKey(selectedSlotId) : selected
  return <DocTree label="Документы ВОР" arrowKeys selected={selectedKey} onSelect={key => {
    const row = rows.find(r => r.key === key)
    if (row?.slot) onSelectSlot?.(row.slot.slotId, row.docName)
    else onSelect(key)
  }} parent={{
    label: 'Объединённый ВОР', count: estimateItems.length,
    hint: `состоит из ${docNames.length} ${docNames.length === 1 ? 'документа' : 'документов'}`,
    title: liveSlots.length ? 'Только загруженный текущий состав, без живого источника' : 'Объединённый ВОР — все документы вместе',
    addon: estimateItems.length > 0 ? xlsx('all', 'Объединённый ВОР') : null,
  }} items={rows.map(row => {
    const link = displayLinkOf(row.slot)
    const name = row.slot ? (row.slot.links?.every(l=>l.state==='ended') ? `${row.slot.name} · история связи` : row.slot.name) : row.docName
    return {
      key: row.key, label: name, count: row.count, title: `Открыть ВОР «${name}»`,
      addon: row.docName ? xlsx(row.docName, row.docName) : null,
      meta: row.slot ? <span className="lv-tree-meta"><span>{row.slot.links?.some(l=>l.state!=='ended')?'Живая ВОР':'История связи'}</span>{loadedVersions?.has(row.slot.estimateName) && <span>Вкладка ВОР v{loadedVersions.get(row.slot.estimateName)}</span>}<LiveBadge link={link} intervalSec={intervalSec} now={now}/>{link?.current && link.priceChanged && <span className="lv-badge lv-warn">Сметные цены изменились</span>}</span> : null,
      below: row.slot && link ? <div className="lv-tree-below">EstiMat №{link.sourceVorNo} · {link.source?.name || link.sourceName}
        {link.source?.checkedAt && ` · проверено ${new Date(link.source.checkedAt).toLocaleString('ru-RU')}`}</div> : null,
    }
  })} />
})

const COLUMNS = [
  { key: 'num', title: '№ п/п', width: 4.5, pin: 'left', mobile: 'num' },
  { key: 'code', title: 'КОД', width: 4.4 },
  { key: 'type', title: 'Тип', width: 3.6 },
  { key: 'name', title: 'Наименование затрат', pin: 'left', offset: 4.5, align: 'left', mobile: 'name' },
  { key: 'comment', title: 'Комментарий контрагента', width: 8.4 },
  { key: 'unit', title: 'Ед. изм.', width: 4.2, mobile: 'sub' },
  { key: 'volume', title: 'Объём по виду работ / материалов', width: 7.6, align: 'num', mobile: 'sub' },
  { key: 'ratio', title: 'Коэф. расхода по материалу', width: 6, align: 'num' },
  { key: 'note', title: 'Примечание', width: 8.4, align: 'left' },
]

const filled = (v) => v != null && v !== ''

// Объём: у работы — объём работ, у материала — расход. В прежних ручных строках бывает заполнено поле «не своего» вида — оно
// показывается под своей подписью и не теряется.
function volumeCell(row) {
  const it = row.item
  const work = isWorkItem(it)
  const own = work ? it.work_volume : it.material_consumption
  const other = work ? it.material_consumption : it.work_volume
  return (
    <>
      {fmtNum(own)}
      {filled(other) && <span className="vor-sub">{work ? 'Расход' : 'Объём работ'}: {fmtNum(other)}</span>}
    </>
  )
}

function cell(row, column) {
  const it = row.item
  switch (column.key) {
    case 'num': return row.number
    case 'code': return it.code || '—'
    case 'name': return row.kind === 'empty' ? <span className="vor-empty-label">(пустая строка)</span> : it.cost_name
    case 'unit': return it.unit || '—'
    case 'volume': return volumeCell(row)
    case 'note': return it.calculation_note || '—'
    default: return '—' // типа, комментария контрагента и коэффициента в составе ВОР нет
  }
}

// Колонка «№» с кнопкой материалов у работы.
function tableCell(row, column, onToggle) {
  if (column.key !== 'num' || row.foldKey == null) return cell(row, column)
  const label = `Материалы к работе ${row.number} · ${row.item.cost_name}`
  return (
    <>
      <button type="button" className="vor-fold is-compact" aria-expanded={!row.collapsed} aria-label={label} title={label}
        onClick={() => onToggle(row.foldKey)} />
      {row.number}
    </>
  )
}

const group = (row) => (row.kind === 'doc'
  ? <><span className="vor-doc-eyebrow">ВОР</span>{row.item._docName}</>
  : row.item.cost_name)

// task 260/262: смета с многоуровневой группировкой/сворачиванием (как в Excel)
export const EstimateTable = memo(function EstimateTable({ items, collapsedSections, onToggleSection, onSwitchToDoc }) {
  const rows = useMemo(() => buildVorRows(items, collapsedSections).map((row) => (row.kind === 'work' && row.foldKey != null
    ? { ...row, foldLabel: `Материалы к работе ${row.number} · ${row.item.cost_name}` } : row)), [items, collapsedSections])
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  const aside = (row) => (row.kind === 'doc' ? (
    <>
      <span className="vor-muted">{row.item._docCount} позиций</span>
      {onSwitchToDoc && (
        <button type="button" className="vor-link" onClick={() => onSwitchToDoc(row.item._docName)} title={`Открыть «${row.item._docName}» отдельно`}>
          Открыть отдельно
        </button>
      )}
    </>
  ) : null)
  return (
    <VorTable label="Состав ВОР" columns={COLUMNS} rows={rows} group={group} groupAside={aside} onToggle={onToggleSection}
      cell={phone ? cell : (row, column) => tableCell(row, column, onToggleSection)} />
  )
})
