// Общая основа таблиц ВОР и расценки КП: на компьютере — таблица с закреплёнными «№ п/п», наименованием и шапкой, на телефоне (до
// 760 px) — список ul/li с раскрываемыми сведениями. Данных, прав и расчётов здесь нет: экран отдаёт описания колонок, готовый список
// видимых строк и отрисовку ячеек.
//
// columns: [{ key, title, width (rem; без него колонка тянется), pin: 'left' | 'right', offset (rem закреплённой), align: 'left' | 'num',
//             mobile: 'num' | 'name' | 'sub' | 'side' | 'details' (по умолчанию) | 'hidden', label (подпись в сведениях, если не title),
//             phoneOnly: колонки нет в таблице, только в списке телефона, className: класс ячейки,
//             head: общий заголовок подряд идущих колонок (вторая строка шапки), hint: подсказка заголовка }]
// rows:    [{ id, kind: 'doc' | 'section' | 'work' | 'material' | 'empty', depth, foldKey, collapsed, foldLabel, className }]
// cellClass(row, column) → класс ячейки позиции по её состоянию (нет цены, цена стоит) или пусто.
// cell(row, column) → содержимое ячейки позиции; group(row) → содержимое строки документа или раздела (подпись кнопки сворачивания —
// в row.foldLabel); groupAside(row) → то, что рядом с подписью (не входит в кнопку). groupCells(row) → { ключ колонки: значение } —
// числа раздела под своими колонками (подпись занимает колонки до первой из них) или null.
// footerRows: [{ id, label, cells: { ключ колонки: значение } }] — подвал таблицы; phoneFooter — подвал списка телефона.
// phoneRow(row) → своя разметка строки на телефоне вместо кнопки со сведениями (когда в строке есть поля ввода).
// apiRef.current.focusRow(id, селектор) → true, если строка есть в списке: прокрутить к ней (и за пределами смонтированного окна)
// и поставить фокус на элемент по селектору.
import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import VirtualTableBody from '../VirtualTableBody'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import './VorTable.css'

export const VOR_PHONE_QUERY = '(max-width: 760px)'
// С какого числа строк в DOM держится только окно вокруг экрана.
const VIRTUALIZE_FROM = 150
const NAME_MIN_REM = 18
// Сколько ширины окна остаётся незакреплённым колонкам, чтобы их можно было читать прокруткой.
const PIN_FREE_REM = 12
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

// Фокус на элементе строки, которой может не быть в разметке: прокрутить к её месту, дождаться появления и поставить фокус.
// Поле не должно остаться под шапкой или подвалом — отступы прокрутки заданы в CSS (scroll-margin).
function revealRow({ rows, id, selector, scrollRef, virtualRef }) {
  const index = rows.findIndex((row) => row.id === id)
  if (index < 0) return false
  const find = () => scrollRef.current?.querySelector(`[data-vor-row="${CSS.escape(String(id))}"] ${selector}`)
  const focus = (element) => {
    element.focus({ preventScroll: true })
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const now = find()
  if (now) {
    focus(now)
    return true
  }
  let tries = 0
  const wait = () => {
    const element = find()
    if (element) focus(element)
    else if (tries++ < 30) {
      virtualRef.current?.scrollToIndex(index)
      requestAnimationFrame(wait)
    }
  }
  wait()
  return true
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

// Ширина окна таблицы в rem; null — ещё не измерена.
function useRoomRem(ref) {
  const [room, setRoom] = useState(null)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const update = () => setRoom(el.clientWidth / (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return room
}

// Закреплённое не должно закрывать таблицу (планшет, узкое окно рядом с боковой панелью): сначала отпускаются колонки справа,
// потом наименование; «№» остаётся.
function fitPins(columns, room) {
  if (!room) return columns
  const sum = (side) => columns.reduce((total, c) => total + (c.pin === side ? c.width || c.minWidth || NAME_MIN_REM : 0), 0)
  const left = sum('left')
  if (left + sum('right') + PIN_FREE_REM <= room) return columns
  const keepName = left + PIN_FREE_REM <= room
  return columns.map((c) => (c.pin === 'right' || (c.pin === 'left' && !keepName && c.mobile !== 'num') ? { ...c, pin: undefined, offset: undefined } : c))
}

// Двухуровневая шапка: подряд идущие колонки с одним head — под общим заголовком.
function headRows(columns, classOf, stickyOf) {
  if (!columns.some((c) => c.head)) {
    return <tr>{columns.map((c) => <th key={c.key} scope="col" className={classOf(c)} style={stickyOf(c)} title={c.hint}>{c.title}</th>)}</tr>
  }
  const top = []
  columns.forEach((c, i) => {
    if (!c.head) {
      top.push(<th key={c.key} scope="col" rowSpan={2} className={classOf(c)} style={stickyOf(c)} title={c.hint}>{c.title}</th>)
    } else if (columns[i - 1]?.head !== c.head) {
      let span = 1
      while (columns[i + span]?.head === c.head) span += 1
      top.push(<th key={`head-${c.key}`} scope="colgroup" colSpan={span} className="vor-head-group">{c.head}</th>)
    }
  })
  return (
    <>
      <tr>{top}</tr>
      <tr className="vor-head-sub">{columns.filter((c) => c.head).map((c) => <th key={c.key} scope="col" className={classOf(c)}>{c.title}</th>)}</tr>
    </>
  )
}

// Ячейки строки раздела и подвала: подпись — до первой колонки с числом, дальше — по колонкам.
function spanCells(columns, values, classOf, stickyOf, label) {
  const first = columns.findIndex((c) => c.key in values)
  return (
    <>
      <th scope="row" colSpan={first < 0 ? columns.length : first} className="vor-g-head">{label}</th>
      {first >= 0 && columns.slice(first).map((c) => <td key={c.key} className={classOf(c)} style={stickyOf(c)}>{values[c.key]}</td>)}
    </>
  )
}

function DesktopTable({ columns: allColumns, rows, cell, cellClass, group, groupAside, groupCells, onToggle, label, footerRows, className, apiRef }) {
  const scrollRef = useRef(null)
  const virtualRef = useRef(null)
  const room = useRoomRem(scrollRef)
  const columns = useMemo(() => fitPins(allColumns.filter((c) => !c.phoneOnly), room), [allColumns, room])
  const edges = useScrollShadows(scrollRef, [columns, rows.length])
  const minWidth = columns.reduce((sum, c) => sum + (c.width || c.minWidth || NAME_MIN_REM), 0)
  const stickyOf = (c) => (c.pin ? { [c.pin === 'right' ? 'right' : 'left']: `${c.offset || 0}rem` } : undefined)
  const classOf = (c) => [c.pin ? `vor-pin vor-pin-${c.pin}` : '', c.align === 'left' ? 'is-left' : '', c.align === 'num' ? 'is-num' : '', `vor-c-${c.key}`, c.className || '']
    .filter(Boolean).join(' ')
  const virtual = rows.length > VIRTUALIZE_FROM
  useImperativeHandle(apiRef, () => ({ focusRow: (id, selector) => revealRow({ rows, id, selector, scrollRef, virtualRef }) }), [rows])
  // Номер строки для читалки: в разметке только окно, шапка — первая.
  const rowIndex = (i) => (virtual ? i + 2 : undefined)
  const renderRow = (row, i) => {
    if (!GROUP_KINDS.has(row.kind)) {
      return (
        <tr key={row.id} data-vor-row={row.id} className={rowClass(row)} aria-rowindex={rowIndex(i)}>
          {columns.map((c) => (
            <td key={c.key} className={[classOf(c), cellClass?.(row, c)].filter(Boolean).join(' ')} style={stickyOf(c)}>
              {c.mobile === 'num' && row.foldKey != null && <Fold row={row} onToggle={onToggle} label={row.foldLabel} compact />}
              {cell(row, c)}
            </td>
          ))}
        </tr>
      )
    }
    const values = groupCells?.(row)
    const content = <span className="vor-gl"><GroupContent row={row} group={group} groupAside={groupAside} onToggle={onToggle} /></span>
    return (
      <tr key={row.id} data-vor-row={row.id} className={rowClass(row)} aria-rowindex={rowIndex(i)}>
        {values ? spanCells(columns, values, classOf, stickyOf, content) : <th scope="rowgroup" colSpan={columns.length}>{content}</th>}
      </tr>
    )
  }
  return (
    <div ref={scrollRef} className={`vor-scroll ${edges}${virtual ? ' is-virtual' : ''}`}>
      <table className={`vor-grid${className ? ` ${className}` : ''}`} style={{ minWidth: `${minWidth}rem` }} aria-label={label}
        aria-rowcount={virtual ? rows.length + 1 : undefined}>
        <colgroup>{columns.map((c) => <col key={c.key} style={c.width ? { width: `${c.width}rem` } : undefined} />)}</colgroup>
        <thead>{headRows(columns, classOf, stickyOf)}</thead>
        {virtual
          ? <VirtualTableBody rowCount={rows.length} renderRow={(i) => renderRow(rows[i], i)} colSpan={columns.length} scrollRef={scrollRef} rowHeight={36} apiRef={virtualRef} />
          : <tbody>{rows.map(renderRow)}</tbody>}
        {footerRows?.length > 0 && (
          <tfoot>
            {footerRows.map((f) => <tr key={f.id}>{spanCells(columns, f.cells, classOf, stickyOf, <span className="vor-gl">{f.label}</span>)}</tr>)}
          </tfoot>
        )}
      </table>
    </div>
  )
}

function PhoneList({ columns, rows, cell, cellClass, group, groupAside, onToggle, label, footer, phoneRow, className, apiRef }) {
  const uid = useId()
  const listRef = useRef(null)
  const virtualRef = useRef(null)
  const virtual = rows.length > VIRTUALIZE_FROM
  const [opened, setOpened] = useState(() => new Set())
  const toggleDetails = (id) => setOpened((prev) => {
    const next = new Set(prev)
    if (!next.delete(id)) next.add(id)
    return next
  })
  useImperativeHandle(apiRef, () => ({ focusRow: (id, selector) => revealRow({ rows, id, selector, scrollRef: listRef, virtualRef }) }), [rows])
  const by = (place) => columns.filter((c) => (c.mobile || 'details') === place)
  const num = by('num')[0]
  const name = by('name')[0]
  const sub = by('sub')
  const side = by('side')
  const details = by('details')
  const renderRow = (row, i) => {
    const place = virtual ? { 'aria-setsize': rows.length, 'aria-posinset': i + 1 } : null
    if (GROUP_KINDS.has(row.kind)) {
      return <li key={row.id} data-vor-row={row.id} className={rowClass(row)} {...place}><GroupContent row={row} group={group} groupAside={groupAside} onToggle={onToggle} /></li>
    }
    if (phoneRow) return <li key={row.id} data-vor-row={row.id} className={rowClass(row)} {...place}>{phoneRow(row)}</li>
    const open = opened.has(row.id)
    const detailsId = `${uid}-details-${i}`
    return (
      <li key={row.id} data-vor-row={row.id} className={rowClass(row)} {...place}>
        <div className="vor-row">
          <div className="vor-row-lead">
            {row.foldKey != null && <Fold row={row} onToggle={onToggle} label={row.foldLabel} compact />}
            {num && <span className="vor-row-num">{cell(row, num)}</span>}
          </div>
          <button type="button" className="vor-row-main" aria-expanded={open} aria-controls={open ? detailsId : undefined}
            onClick={() => toggleDetails(row.id)}>
            <span className="vor-row-name">{name && cell(row, name)}</span>
            {sub.length > 0 && <span className="vor-row-sub">{sub.map((c) => <span key={c.key}>{cell(row, c)}</span>)}</span>}
            {side.length > 0 && <span className="vor-row-side">{side.map((c) => <span key={c.key} className={cellClass?.(row, c) || undefined}>{cell(row, c)}</span>)}</span>}
          </button>
        </div>
        {open && (
          <dl className="vor-details" id={detailsId}>
            {details.map((c) => {
              const value = cell(row, c)
              return value == null || value === false ? null : <div key={c.key}><dt>{c.label || c.title}</dt><dd className={cellClass?.(row, c) || undefined}>{value}</dd></div>
            })}
          </dl>
        )}
      </li>
    )
  }
  return (
    <div ref={listRef} className={`vor-phone${className ? ` ${className}` : ''}`}>
      {virtual
        ? <VirtualTableBody tag="ul" className="vor-list" label={label} viewport rowCount={rows.length} renderRow={(i) => renderRow(rows[i], i)} rowHeight={48} apiRef={virtualRef} />
        : <ul className="vor-list" aria-label={label}>{rows.map(renderRow)}</ul>}
      {footer}
    </div>
  )
}

export default function VorTable({ footerRows, phoneFooter, phoneRow, ...props }) {
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  return (
    <div className="vor-table">
      {phone ? <PhoneList {...props} phoneRow={phoneRow} footer={phoneFooter} /> : <DesktopTable {...props} footerRows={footerRows} />}
    </div>
  )
}
