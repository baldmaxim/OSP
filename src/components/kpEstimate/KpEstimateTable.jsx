// Таблица сметы КП / ПЗ: только видимые строки (VirtualTableBody), шапка, флажок и код закреплены слева.
//   • наименование (27.11.2026, просьба пользователя: «исправь невмещающиеся полностью наименования — можно небольшой
//     перенос строк, но так, чтобы было удобно читать»; до этого с 13.11 — одной строкой без переносов): столбец занимает
//     всё место между кодом и числами, текст переносится по словам до четырёх строк; длиннее — обрезается многоточием и
//     показывается целиком при наведении (подсказка поверх, мышь не ловит) и в окне строки. Числа закреплены справа;
//     узкое окно — без закрепления, таблица прокручивается вбок;
//   • разделы, группы и укрупнённые позиции отличаются от позиций (27.11.2026: «более чёткое визуальное разделение
//     заголовков и позиций»): своя заливка и полужирное начертание, у раздела — полоса слева и граница снизу;
//   • нажатие по строке открывает окно строки; флажок слева (Shift — диапазон) выделяет строки, у группы — со всем её
//     составом; «Ячейки» — протянуть мышью прямоугольник ячеек для заливки;
//   • нажатие по «Актуальному» или «Примечанию» (с правом правки) — правка прямо в ячейке (Enter — сохранить, Esc — отмена);
//   • режим «Цены» (администратор, 27.11.2026): свои столбцы (columns.PRICE_MODE_COLUMNS) — цена позиции и сумма группы
//     правятся в ячейке так же; пустое поле — вернуть цену файла.
//   • прокрутка к строке (переход из истории, ↑ ↓ окна, сброс поиска) — по настоящим высотам строк (они разные из-за
//     переносов); viewRef отдаёт Workspace положение строки на экране, чтобы после сброса отбора она осталась на месте.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import VirtualTableBody from '../VirtualTableBody'
import { allocQty, allocValueText, allocationText, fmtMoney, fmtQty, hasVolume, isMoneyAlloc, isPosition, originalQty, parseQtyInput, rowTotal, unitPrice } from '../../utils/kpEstimate'
import { changePct, priceSourceText } from '../../utils/kpEstimatePrices'

const SEL_W = 2.25
// Места под наименование между кодом и числами ≥ 22rem — числа закреплены справа, наименованию — всё это место. Меньше
// (ноутбук с меню) — наименованию 26rem, правые столбцы уходят в прокрутку вбок: у «Алии» при 18rem в четыре строки не
// умещалось 12 % наименований, при 26rem — меньше 1 %.
const MIN_FREE_NAME_REM = 22
const NARROW_NAME_REM = 26
const HEAD_PX = 44
// Отступ уровня — 0,55rem, не глубже четырёх уровней: у «Алии» до 8 уровней, и отступ 0,85rem на каждый съедал место
// наименования; уровни глубже различаются начертанием строки (раздел, группа, позиция).
const indentRem = (level) => Math.min(Math.max((level || 1) - 1, 0), 4) * 0.55

function qtyCell(v, { sign = false } = {}) {
  if (v === null || v === undefined) return ''
  const s = fmtQty(v)
  return sign && v > 0 ? `+${s}` : s
}

const pctText = (v) => (v === null || v === undefined ? '' : `${v > 0 ? '+' : ''}${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}`)
// Что показать в ячейке. ctx: { state, sum, mark, allocs, price }; price — действующая цена строки (kpEstimatePrices).
function cellContent(col, row, ctx) {
  const { state: s, sum, mark, price } = ctx
  const pos = isPosition(row)
  const group = !!sum
  switch (col.key) {
    case 'code': return row.code || (row.pos_no ? <span className="kpe-muted">№ {row.pos_no}</span> : '')
    case 'qty_gp': {
      if (!row.unit) return ''
      return <>{fmtQty(originalQty(row))} <span className="kpe-unit">{row.unit}</span></>
    }
    case 'actual': {
      if (!hasVolume(row)) return ''
      const set = mark?.actual_qty !== null && mark?.actual_qty !== undefined
      if (!set) return ''
      const diff = Number(mark.actual_qty) - originalQty(row)
      const title = `Было ${fmtQty(originalQty(row))}, разница ${qtyCell(diff, { sign: true })}${mark.actual_reason ? `. Причина: ${mark.actual_reason}` : ''}`
      return <span className={diff > 0 ? 'kpe-up' : diff < 0 ? 'kpe-down' : ''} title={title}>{fmtQty(mark.actual_qty)}</span>
    }
    case 'total': {
      const v = group ? sum.total : row.kp?.total
      return v || v === 0 ? (v === 0 && !row.unit ? '' : fmtMoney(v)) : ''
    }
    case 'free':
      if (pos) {
        if (!s || s.status === 'empty' || s.status === 'none') return ''
        const title = `Распределено ${fmtQty(s.distributed)} из ${fmtQty(s.actual)}`
        if (s.status === 'over') return <span className="kpe-over" title={title}>{qtyCell(s.free)}</span>
        return <span className={s.status === 'full' ? 'kpe-ok' : ''} title={title}>{fmtQty(s.free)}</span>
      }
      if (sum?.counts?.over) return <span className="kpe-over" title="Позиций с превышением внутри">⚠ {sum.counts.over} поз.</span>
      return ''
    case 'alloc': {
      const list = ctx.allocs || []
      if (!pos || !list.length) return ''
      return (
        <span className="kpe-chips">
          {list.map((a) => (
            <span key={a.id} className={`kpe-chip${isMoneyAlloc(a) ? ' kpe-chip--money' : ''}`}
              title={`${allocationText(a)}: ${isMoneyAlloc(a) ? `${allocValueText(a)} (суммой, без объёма)` : `${fmtQty(allocQty(a))} ${row.unit || ''}`}`.trim()}>
              {allocationText(a)} · {allocValueText(a)}
            </span>
          ))}
        </span>
      )
    }
    case 'note': return mark?.note ? <span className="kpe-note-text">{mark.note}</span> : ''
    case 'current': {
      const v = group ? sum.current : s?.current
      if (v === null || v === undefined || (!v && !row.unit)) return ''
      const base = group ? sum.total : (row.kp?.total ?? null)
      const diff = base === null ? 0 : v - base
      return <span className={Math.abs(diff) > 0.005 ? (diff > 0 ? 'kpe-up' : 'kpe-down') : ''} title={base !== null && Math.abs(diff) > 0.005 ? `Стоимость КП ${fmtMoney(base)}, разница ${diff > 0 ? '+' : ''}${fmtMoney(diff)}` : undefined}>{fmtMoney(v)}</span>
    }
    case 'base_unit':
      return !group && pos && originalQty(row) ? fmtMoney(unitPrice(row)) : ''
    case 'new_unit': {
      if (group || !pos || !originalQty(row)) return ''
      const base = unitPrice(row)
      const v = price?.unit ?? base
      const d = v - base
      return <span className={Math.abs(d) > 0.005 ? (d > 0 ? 'kpe-up' : 'kpe-down') : 'kpe-muted'} title={Math.abs(d) > 0.005 ? `В файле ${fmtMoney(base)}` : 'Как в файле'}>{fmtMoney(v)}</span>
    }
    case 'new_total': {
      const base = group ? sum.total : (pos ? rowTotal(row) : null)
      if (base === null || (!base && !price?.total)) return ''
      const v = price ? price.total : base
      const d = v - base
      return <span className={Math.abs(d) > 0.005 ? (d > 0 ? 'kpe-up' : 'kpe-down') : ''}>{fmtMoney(v)}</span>
    }
    case 'pct': {
      if (!price?.changed) return ''
      const base = group ? sum.total : rowTotal(row)
      return <span className={price.total > base ? 'kpe-up' : 'kpe-down'}>{pctText(changePct(price.total, base))}</span>
    }
    case 'source': {
      const t = priceSourceText(price)
      const doc = price?.own?.doc_id ? ctx.docs?.get(price.own.doc_id) : null
      return t ? <span className="kpe-muted" title={[doc && `Документ: ${doc.title}${doc.stage ? `, ${doc.stage}` : ''}`, price.own?.updated_by_name && `Изменил(а): ${price.own.updated_by_name}`].filter(Boolean).join('. ') || undefined}>{t}</span> : ''
    }
    default: return ''
  }
}

const EDITOR_LABEL = { actual: 'Актуальный объём', price: 'Цена за единицу', group_total: 'Сумма' }
function InlineEditor({ kind, initial, onCommit, onCancel }) {
  const [value, setValue] = useState(initial)
  const ref = useRef(null)
  const done = useRef(false)
  useEffect(() => { ref.current?.focus(); ref.current?.select?.() }, [])
  const commit = () => { if (done.current) return; done.current = true; if (value !== initial) onCommit(value); else onCancel() }
  const cancel = () => { done.current = true; onCancel() }
  if (kind === 'note') {
    return (
      <textarea ref={ref} className="kpe-inline kpe-inline--note" value={value} maxLength={4000} aria-label="Примечание"
        onChange={(e) => setValue(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); cancel() }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit() }
        }} />
    )
  }
  return (
    <input ref={ref} className="kpe-inline" value={value} inputMode="decimal" aria-label={EDITOR_LABEL[kind] || 'Число'}
      onChange={(e) => setValue(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); cancel() }
        if (e.key === 'Enter') { e.preventDefault(); commit() }
      }} />
  )
}

const Row = memo(function Row({
  row, index, columns, place, ctx, level, collapsed, hasChildren, selected, active, highlighted, remote, cellSel, brush,
  canEdit, priceEdit, editing, onToggle, onSelect, onOpen, onCellDown, onCellEnter, onStartEdit, onCommitEdit, onCancelEdit, onNameHover,
}) {
  const mark = ctx.mark
  const rowFill = mark?.fill || null
  const cellFills = mark?.cell_fills || {}
  const cls = ['kpe-row', `kpe-row--${row.kind}`]
  if (selected) cls.push('is-selected')
  if (active) cls.push('is-active')
  if (highlighted) cls.push('is-highlight')
  if (remote) cls.push('is-remote')
  if (rowFill) cls.push('has-fill')
  if (ctx.state?.status === 'over') cls.push('is-over')
  return (
    <tr className={cls.join(' ')} data-id={row.id} data-index={index} style={rowFill ? { '--kpe-fill': rowFill } : undefined}
      onClick={(e) => { if (!brush && !e.target.closest('button, input, textarea, a, .kpe-inline')) onOpen(row.id) }}>
      <td className="kpe-c-sel kpe-pin-l" style={{ left: 0 }} onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={selected} aria-label={`Выделить: ${row.code || ''} ${row.name}`.trim()}
          onChange={() => {}} onClick={(e) => onSelect(row.id, { shift: e.shiftKey })} />
      </td>
      {columns.map((col, ci) => {
        const fill = cellFills[col.key]
        const inSel = cellSel && index >= cellSel.r1 && index <= cellSel.r2 && ci >= cellSel.c1 && ci <= cellSel.c2
        const p = place[col.key]
        const tdCls = [`kpe-c-${col.key}`]
        if (col.num) tdCls.push('kpe-num')
        if (p?.cls) tdCls.push(p.cls)
        if (col.strong) tdCls.push('kpe-strong')
        if (fill) tdCls.push('has-cell-fill')
        if (inSel) tdCls.push('is-cell-sel')
        const editable = col.editable === 'price' ? priceEdit && !hasChildren && isPosition(row) && !!originalQty(row)
          : col.editable === 'group_total' ? priceEdit && (hasChildren || (isPosition(row) && !originalQty(row)))
            : canEdit && col.editable && (col.editable === 'note' || hasVolume(row))
        if (editable) tdCls.push('is-editable')
        const style = p?.style ? { ...p.style } : {}
        if (fill) style['--kpe-cell-fill'] = fill
        const isEditing = editing && editing.id === row.id && editing.key === col.key
        if (isEditing) tdCls.push('is-editing')
        let content
        if (isEditing) {
          const initial = col.editable === 'note' ? (mark?.note || '') : col.editable === 'price' ? priceInitial(ctx.price?.own, 'unit_price')
            : col.editable === 'group_total' ? priceInitial(ctx.price?.own, 'total') : (mark?.actual_qty ?? '')
          content = <InlineEditor kind={col.editable} initial={initial === null ? '' : String(initial).replace('.', ',')}
            onCommit={(v) => onCommitEdit(row.id, col.editable, v)} onCancel={onCancelEdit} />
        } else if (col.key === 'name') {
          content = (
            <span className="kpe-name" style={{ paddingLeft: `${indentRem(level)}rem` }}>
              {hasChildren
                ? <button type="button" className={`kpe-toggle${collapsed ? '' : ' is-open'}`} aria-label={collapsed ? 'Развернуть' : 'Свернуть'}
                    aria-expanded={!collapsed} onClick={(e) => { e.stopPropagation(); onToggle(row.id) }}>
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                : <span className="kpe-toggle-space" />}
              <span className="kpe-name-text" onMouseEnter={(e) => onNameHover(e.currentTarget, row)} onMouseLeave={() => onNameHover(null)}>{row.name}</span>
              {mark?.note && <span className="kpe-dot" title={`Примечание: ${mark.note}`} />}
            </span>
          )
        } else {
          content = cellContent(col, row, ctx)
        }
        return (
          <td key={col.key} className={tdCls.join(' ')} style={style}
            onMouseDown={brush ? (e) => { if (e.button === 0) { e.preventDefault(); onCellDown(index, ci, e.shiftKey) } } : undefined}
            onMouseEnter={brush ? () => onCellEnter(index, ci) : undefined}
            onClick={editable && !brush && !isEditing ? (e) => { e.stopPropagation(); onStartEdit(row.id, col.key) } : undefined}
            title={editable && !isEditing ? (col.editable === 'group_total' && hasChildren ? 'Нажмите, чтобы задать сумму: позиции внутри пересчитаются пропорционально' : 'Нажмите, чтобы изменить') : undefined}>
            {content}
          </td>
        )
      })}
    </tr>
  )
})

// Начальное значение правки цены: своя цена строки (пусто — цены администратора нет, будет цена файла).
const priceInitial = (own, key) => (own && own[key] !== null && own[key] !== undefined ? Math.round(Number(own[key]) * 100) / 100 : '')

export default function KpEstimateTable({
  tree, ids, columns, marks, allocsByRow, states, sums, collapsed, selection, activeId, highlight, remoteIds,
  cellSel, setCellSel, brush, canEdit, priceEdit = false, effective = null, priceDocs = null, scrollTo, onToggle, onSelect, onOpen, onEdit,
  viewRef = null,
}) {
  const scrollRef = useRef(null)
  const [editing, setEditing] = useState(null)
  const dragRef = useRef(null)
  const [box, setBox] = useState({ width: 0, rem: 16 })
  const [peek, setPeek] = useState(null)

  // Ширина окна таблицы — для ширины наименования и закрепления справа.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    const read = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setBox({ width: el.clientWidth, rem })
    }
    read()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  // Наименованию — всё место между кодом и числами или, если его мало, 26rem: длинное переносится (до четырёх строк).
  const leftRem = SEL_W + columns.filter((c) => c.left).reduce((s, c) => s + c.width, 0)
  const right = columns.filter((c) => !c.left && c.key !== 'name')
  const rightRem = right.reduce((s, c) => s + c.width, 0)
  const room = box.width - (leftRem + rightRem) * box.rem
  const pinRight = room >= MIN_FREE_NAME_REM * box.rem
  const nameWidth = pinRight ? Math.floor(room) - 1 : NARROW_NAME_REM * box.rem
  const tableWidth = (leftRem + rightRem) * box.rem + nameWidth

  // Где стоит столбец: закреплён слева / справа (отступ — сумма ширин соседей).
  const place = useMemo(() => {
    const out = {}
    let acc = SEL_W
    for (const c of columns) if (c.left) { out[c.key] = { cls: 'kpe-pin-l', style: { left: `${acc}rem` } }; acc += c.width }
    if (pinRight) {
      let r = rightRem
      right.forEach((c, i) => {
        r -= c.width
        out[c.key] = { cls: `kpe-pin-r${i === 0 ? ' kpe-pin-edge' : ''}`, style: { right: `${r}rem` } }
      })
    }
    return out
  }, [columns, pinRight, rightRem]) // eslint-disable-line react-hooks/exhaustive-deps

  // Наименование длиннее четырёх строк (обрезано) — показать целиком поверх таблицы, с переносами, у самого текста.
  const onNameHover = useCallback((el, row) => {
    if (!el || brush) { setPeek(null); return }
    if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) { setPeek(null); return }
    const r = el.getBoundingClientRect()
    const width = Math.min(Math.max(r.width, 24 * box.rem), window.innerWidth - r.left - 16)
    setPeek({ text: row.name, kind: row.kind, left: r.left, top: r.top, width })
  }, [brush, box.rem])

  useEffect(() => {
    const up = () => { dragRef.current = null }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  const onCellDown = useCallback((r, c, shift) => {
    if (shift && cellSel) {
      const a = cellSel.anchor || { r: cellSel.r1, c: cellSel.c1 }
      setCellSel({ anchor: a, r1: Math.min(a.r, r), r2: Math.max(a.r, r), c1: Math.min(a.c, c), c2: Math.max(a.c, c) })
      return
    }
    dragRef.current = { r, c }
    setCellSel({ anchor: { r, c }, r1: r, r2: r, c1: c, c2: c })
  }, [cellSel, setCellSel])
  const onCellEnter = useCallback((r, c) => {
    const a = dragRef.current
    if (!a) return
    setCellSel({ anchor: a, r1: Math.min(a.r, r), r2: Math.max(a.r, r), c1: Math.min(a.c, c), c2: Math.max(a.c, c) })
  }, [setCellSel])

  const onStartEdit = useCallback((id, key) => setEditing({ id, key }), [])
  const onCancelEdit = useCallback(() => setEditing(null), [])
  const onCommitEdit = useCallback((id, kind, value) => {
    setEditing(null)
    if (kind === 'note') onEdit(id, { note: value })
    else if (kind === 'price' || kind === 'group_total') {
      const n = parseQtyInput(value)
      if (Number.isNaN(n)) return onEdit(id, { invalid: 'Цена — число' })
      onEdit(id, { price: n, priceKind: kind })
    } else {
      const n = parseQtyInput(value)
      if (Number.isNaN(n) || (n !== null && n < 0)) return onEdit(id, { invalid: 'Объём — неотрицательное число' })
      onEdit(id, { actual_qty: n })
    }
  }, [onEdit])

  // Положение строк на экране — для Workspace: строка, которую держать на месте после сброса поиска / «Показать».
  useEffect(() => {
    if (!viewRef) return undefined
    viewRef.current = {
      // Отступ строки от верха области данных (под шапкой), px; строки нет на экране — null.
      offsetOf: (id) => {
        const el = scrollRef.current
        const tr = el?.querySelector(`tr[data-id="${CSS.escape(String(id))}"]`)
        if (!tr) return null
        const top = tr.getBoundingClientRect().top - el.getBoundingClientRect().top - HEAD_PX
        return top > -tr.offsetHeight && top < el.clientHeight ? top : null
      },
      // Первая строка, видимая под шапкой.
      topRow: () => {
        const el = scrollRef.current
        if (!el) return null
        const edge = el.getBoundingClientRect().top + HEAD_PX
        for (const tr of el.querySelectorAll('tbody tr[data-id]')) {
          const r = tr.getBoundingClientRect()
          if (r.bottom > edge + 2) return { id: tr.getAttribute('data-id'), offset: r.top - edge }
        }
        return null
      },
    }
    return () => { viewRef.current = null }
  }, [viewRef])

  // Переход к строке. Высоты строк разные (переносы наименований), поэтому место строки ищется по уже отрисованным:
  // средняя высота видимых строк → прыжок примерно, затем, пока строки нет в окне, — шаги к ней; найдена — ставится на
  // заданный отступ от верха (offset; без него — на треть высоты, если строка не видна целиком).
  useLayoutEffect(() => {
    if (!scrollTo?.id) return undefined
    const el = scrollRef.current
    if (!el) return undefined
    const index = ids.indexOf(scrollTo.id)
    if (index < 0) return undefined
    const rendered = () => [...el.querySelectorAll('tbody tr[data-index]')]
    const avgHeight = () => {
      const list = rendered()
      if (list.length < 2) return 34
      const first = list[0].getBoundingClientRect()
      const last = list[list.length - 1].getBoundingClientRect()
      return Math.max(20, (last.bottom - first.top) / list.length)
    }
    el.scrollTop = Math.max(0, index * avgHeight() - el.clientHeight / 3)
    let tries = 0
    let raf = 0
    const hasOffset = scrollTo.offset !== null && scrollTo.offset !== undefined
    const target = () => el.querySelector(`tr[data-id="${CSS.escape(String(scrollTo.id))}"]`)
    // Строка на экране: на заданный отступ (или на треть высоты, если не видна целиком). Высоты строк над ней могут
    // досчитаться кадром позже — тогда поправка ещё раз (до трёх).
    let settles = 0
    const placeRow = (tr) => {
      const r = tr.getBoundingClientRect()
      const host = el.getBoundingClientRect()
      const edge = host.top + HEAD_PX
      if (hasOffset) el.scrollTop += r.top - edge - scrollTo.offset
      else if (r.top < edge || r.bottom > host.bottom) el.scrollTop += r.top - edge - el.clientHeight / 3
      if (hasOffset && settles++ < 3) raf = requestAnimationFrame(() => { const t = target(); if (t) placeRow(t) })
    }
    const step = () => {
      const tr = target()
      if (tr) { placeRow(tr); return }
      const list = rendered()
      if (!list.length || tries++ > 40) return
      const first = Number(list[0].getAttribute('data-index'))
      const last = Number(list[list.length - 1].getAttribute('data-index'))
      const h = avgHeight()
      el.scrollTop += index < first ? -(first - index + 2) * h : (index - last + 2) * h
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [scrollTo]) // eslint-disable-line react-hooks/exhaustive-deps

  const renderRow = (index) => {
    const id = ids[index]
    const row = tree.byId.get(id)
    const hasChildren = tree.children.has(id)
    const ctx = {
      state: states.get(id),
      sum: hasChildren ? sums.get(id) : null,
      mark: marks.get(id),
      allocs: allocsByRow.get(id),
      price: effective?.get(id) || null,
      docs: priceDocs,
    }
    const rowSel = cellSel && index >= cellSel.r1 && index <= cellSel.r2 ? cellSel : null
    return (
      <Row key={id} row={row} index={index} columns={columns} place={place} ctx={ctx} level={row.level}
        collapsed={collapsed.has(id)} hasChildren={hasChildren} selected={selection.has(id)} active={activeId === id}
        highlighted={highlight.has(id)} remote={remoteIds.has(id)} cellSel={rowSel} brush={brush} canEdit={canEdit} priceEdit={priceEdit}
        editing={editing && editing.id === id ? editing : null}
        onToggle={onToggle} onSelect={onSelect} onOpen={onOpen} onCellDown={onCellDown} onCellEnter={onCellEnter}
        onStartEdit={onStartEdit} onCommitEdit={onCommitEdit} onCancelEdit={onCancelEdit} onNameHover={onNameHover} />
    )
  }

  return (
    <div className={`kpe-table-wrap${brush ? ' is-brush' : ''}`} ref={scrollRef} onScroll={peek ? () => setPeek(null) : undefined}>
      {peek && createPortal(
        <div className={`kpe-peek kpe-peek--${peek.kind}`} role="tooltip" style={{ left: `${peek.left}px`, top: `${peek.top}px`, width: `${peek.width}px` }}>{peek.text}</div>,
        document.body,
      )}
      <table className="kpe-table" style={{ width: `${tableWidth}px` }}>
        <colgroup>
          <col style={{ width: `${SEL_W}rem` }} />
          {columns.map((c) => <col key={c.key} style={{ width: c.key === 'name' ? `${nameWidth}px` : `${c.width}rem` }} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="kpe-c-sel kpe-pin-l" style={{ left: 0 }} aria-label="Выделение" />
            {columns.map((c) => (
              <th key={c.key} className={`kpe-c-${c.key}${c.num ? ' kpe-num' : ''}${place[c.key]?.cls ? ` ${place[c.key].cls}` : ''}`}
                style={place[c.key]?.style} title={c.hint || undefined}>{c.label}</th>
            ))}
          </tr>
        </thead>
        {ids.length ? (
          <VirtualTableBody rowCount={ids.length} renderRow={renderRow} colSpan={columns.length + 1} scrollRef={scrollRef} rowHeight={34} />
        ) : (
          <tbody><tr><td colSpan={columns.length + 1} className="kpe-empty-row">Ничего не найдено — измените поиск или «Показать»</td></tr></tbody>
        )}
      </table>
    </div>
  )
}
