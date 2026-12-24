// Общая основа таблиц ВОР и расценки КП: на компьютере — таблица с закреплёнными «№ п/п», наименованием и шапкой, на телефоне (до
// 760 px) — список ul/li с раскрываемыми сведениями. Данных, прав и расчётов здесь нет: экран отдаёт описания колонок, готовый список
// видимых строк и отрисовку ячеек.
//
// columns: [{ key, title, width (rem; без него колонка тянется), pin: 'left' | 'right', offset (rem закреплённой), align: 'left' | 'num',
//             mobile: 'num' | 'name' | 'sub' | 'side' | 'details' (по умолчанию) | 'hidden', label (подпись в сведениях, если не title),
//             phoneOnly: колонки нет в таблице, только в списке телефона }]
// rows:    [{ id, kind: 'doc' | 'section' | 'work' | 'material' | 'empty', depth, foldKey, collapsed, foldLabel, className }]
// cell(row, column) → содержимое ячейки позиции; group(row) → содержимое строки документа или раздела (подпись кнопки сворачивания —
// в row.foldLabel); groupAside(row) → то, что рядом с подписью (не входит в кнопку).
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import VirtualTableBody from '../VirtualTableBody'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import './VorTable.css'

export const VOR_PHONE_QUERY = '(max-width: 760px)'
// С какого числа строк в DOM держится только окно вокруг экрана.
const VIRTUALIZE_FROM = 150
const NAME_MIN_REM = 18
const GROUP_KINDS = new Set(['doc', 'section'])

const rowClass = (row) => [
  GROUP_KINDS.has(row.kind) ? `vor-g vor-g-${row.kind === 'doc' ? 'doc' : `l${Math.min(row.depth || 0, 2)}`}` : `vor-pos vor-${row.kind}`,
  row.collapsed ? 'is-collapsed' : '', row.className || '',
].filter(Boolean).join(' ')

function Fold({ row, onToggle, children, label, compact }) {
  return (
    <button type="button" className={`vor-fold${compact ? ' is-compact' : ''}`} aria-expanded={!row.collapsed}
      aria-label={label} title={label} onClick={() => onToggle(row.foldKey)}>
      {children}
    </button>
  )
}

function GroupContent({ row, group, groupAside, onToggle }) {
  const content = group(row)
  return (
    <>
      {row.foldKey != null ? <Fold row={row} onToggle={onToggle}>{content}</Fold> : <span className="vor-g-label">{content}</span>}
      {groupAside?.(row)}
    </>
  )
}

// Тени у закреплённых краёв — только когда под ними есть скрытое содержимое.
function useScrollShadows(ref, deps) {
  const [edges, setEdges] = useState('')
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const update = () => setEdges([el.scrollLeft > 0 ? 'from-left' : '',
      el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? 'to-right' : ''].filter(Boolean).join(' '))
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return edges
}

function DesktopTable({ columns: allColumns, rows, cell, group, groupAside, onToggle, label, footer }) {
  const scrollRef = useRef(null)
  const columns = useMemo(() => allColumns.filter((c) => !c.phoneOnly), [allColumns])
  const edges = useScrollShadows(scrollRef, [columns, rows.length])
  const minWidth = columns.reduce((sum, c) => sum + (c.width || NAME_MIN_REM), 0)
  const stickyOf = (c) => (c.pin ? { [c.pin === 'right' ? 'right' : 'left']: `${c.offset || 0}rem` } : undefined)
  const classOf = (c) => [c.pin ? `vor-pin vor-pin-${c.pin}` : '', c.align === 'left' ? 'is-left' : '', c.align === 'num' ? 'is-num' : '', `vor-c-${c.key}`]
    .filter(Boolean).join(' ')
  const virtual = rows.length > VIRTUALIZE_FROM
  // Номер строки для читалки: в разметке только окно, шапка — первая.
  const rowIndex = (i) => (virtual ? i + 2 : undefined)
  const renderRow = (row, i) => (GROUP_KINDS.has(row.kind) ? (
    <tr key={row.id} className={rowClass(row)} aria-rowindex={rowIndex(i)}>
      <th scope="rowgroup" colSpan={columns.length}>
        <span className="vor-gl"><GroupContent row={row} group={group} groupAside={groupAside} onToggle={onToggle} /></span>
      </th>
    </tr>
  ) : (
    <tr key={row.id} className={rowClass(row)} aria-rowindex={rowIndex(i)}>
      {columns.map((c) => (
        <td key={c.key} className={classOf(c)} style={stickyOf(c)}>
          {c.mobile === 'num' && row.foldKey != null && <Fold row={row} onToggle={onToggle} label={row.foldLabel} compact />}
          {cell(row, c)}
        </td>
      ))}
    </tr>
  ))
  return (
    <div ref={scrollRef} className={`vor-scroll ${edges}${virtual ? ' is-virtual' : ''}`}>
      <table className="vor-grid" style={{ minWidth: `${minWidth}rem` }} aria-label={label} aria-rowcount={virtual ? rows.length + 1 : undefined}>
        <colgroup>{columns.map((c) => <col key={c.key} style={c.width ? { width: `${c.width}rem` } : undefined} />)}</colgroup>
        <thead>
          <tr>{columns.map((c) => <th key={c.key} scope="col" className={classOf(c)} style={stickyOf(c)}>{c.title}</th>)}</tr>
        </thead>
        {virtual
          ? <VirtualTableBody rowCount={rows.length} renderRow={(i) => renderRow(rows[i], i)} colSpan={columns.length} scrollRef={scrollRef} rowHeight={36} />
          : <tbody>{rows.map(renderRow)}</tbody>}
        {footer}
      </table>
    </div>
  )
}

function PhoneList({ columns, rows, cell, group, groupAside, onToggle, label, footer }) {
  const uid = useId()
  const virtual = rows.length > VIRTUALIZE_FROM
  const [opened, setOpened] = useState(() => new Set())
  const toggleDetails = (id) => setOpened((prev) => {
    const next = new Set(prev)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const by = (place) => columns.filter((c) => (c.mobile || 'details') === place)
  const num = by('num')[0]
  const name = by('name')[0]
  const sub = by('sub')
  const side = by('side')
  const details = by('details')
  const renderRow = (row, i) => {
    const place = virtual ? { 'aria-setsize': rows.length, 'aria-posinset': i + 1 } : null
    if (GROUP_KINDS.has(row.kind)) {
      return <li key={row.id} className={rowClass(row)} {...place}><GroupContent row={row} group={group} groupAside={groupAside} onToggle={onToggle} /></li>
    }
    const open = opened.has(row.id)
    const detailsId = `${uid}-details-${i}`
    return (
      <li key={row.id} className={rowClass(row)} {...place}>
        <div className="vor-row">
          <div className="vor-row-lead">
            {row.foldKey != null && <Fold row={row} onToggle={onToggle} label={row.foldLabel} compact />}
            {num && <span className="vor-row-num">{cell(row, num)}</span>}
          </div>
          <button type="button" className="vor-row-main" aria-expanded={open} aria-controls={open ? detailsId : undefined}
            onClick={() => toggleDetails(row.id)}>
            <span className="vor-row-name">{name && cell(row, name)}</span>
            {sub.length > 0 && <span className="vor-row-sub">{sub.map((c) => <span key={c.key}>{cell(row, c)}</span>)}</span>}
            {side.length > 0 && <span className="vor-row-side">{side.map((c) => <span key={c.key}>{cell(row, c)}</span>)}</span>}
          </button>
        </div>
        {open && (
          <dl className="vor-details" id={detailsId}>
            {details.map((c) => {
              const value = cell(row, c)
              return value == null || value === false ? null : <div key={c.key}><dt>{c.label || c.title}</dt><dd>{value}</dd></div>
            })}
          </dl>
        )}
      </li>
    )
  }
  return (
    <div className="vor-phone">
      {virtual
        ? <VirtualTableBody tag="ul" className="vor-list" label={label} viewport rowCount={rows.length} renderRow={(i) => renderRow(rows[i], i)} rowHeight={48} />
        : <ul className="vor-list" aria-label={label}>{rows.map(renderRow)}</ul>}
      {footer}
    </div>
  )
}

export default function VorTable({ footer, phoneFooter, ...props }) {
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  return (
    <div className="vor-table">
      {phone ? <PhoneList {...props} footer={phoneFooter} /> : <DesktopTable {...props} footer={footer} />}
    </div>
  )
}
