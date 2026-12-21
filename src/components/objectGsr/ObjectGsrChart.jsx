// ГПР объекта — диаграмма: закреплённые столбцы «Наименование / Начало / Окончание / Откл.» (узкая вкладка — «Позиция /
// Откл.», даты строкой под наименованием) и шкала времени с прокруткой внутри. Полосы — в px от шкалы (utils/objectGsr.js:
// customerSegments, contractorSegments, gsrScale). Строки — React.memo: наведение их не перерисовывает, подсказка —
// один общий узел (GsrTip), события — на всей сетке. Цвет строки — оттенок её раздела (класс gsr-hue-N, utils/objectGsr.js:
// gsrSectionHues); полоса — прозрачная зона наведения, видна тонкая линия с точками на концах срока (gsr-ln, dot-s/dot-e —
// utils/objectGsr.js: lineDots). «Откл.» — только когда в ГПР есть подрядчики (layout.dev). Шкалу можно тянуть мышью (usePan).
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { contractorSegments, customerSegments, daysWord, fmtDay, lineDots, plural, signedDays } from '../../utils/objectGsr'
import { IconArrowUpRight, IconChevronRight, IconComment, IconShift } from '../icons/ActionIcons'

const LANE_CUST = 12
const LANE_TOP = 16
const LANE_STEP = 10
const MAX_LINES = 3

// Линии подрядчиков позиции с датами (без дат линии нет), не больше трёх — остальные «+N».
function contractorLines(n) {
  const lines = []
  for (const k of n.ctrs) {
    const segs = contractorSegments(n, k)
    if (segs.length) lines.push({ k, segs })
  }
  return lines
}

// Линия одним куском короче двух своих точек — капсула без точек (иначе точки сливаются в «гантель»: на «Весь срок» —
// около 1 px на день, неделя — 7 px). Пороги — две точки и просвет: позиция 6 px, подрядчик 4 px, кольцо группы 8 px.
const SHORT_PX = { cust: 14, add: 14, ctr: 10, late: 10, grp: 18, grpctr: 10, grplate: 10 }
const ln = (kind, dots, w) => `gsr-b gsr-ln is-${kind}${dots}${dots === ' dot-s dot-e' && w < SHORT_PX[kind] ? ' is-short' : ''}`

function lanesHeight(lineCount) {
  return LANE_CUST + (lineCount ? 4 + lineCount * 7 + (lineCount - 1) * 3 : 0)
}

function GroupBars({ n, sc }) {
  const E = n.E ?? n.S
  const segs = n.KS !== null || n.KE !== null ? contractorSegments({ due: E }, { s: n.KS, e: n.KE }) : []
  const dots = lineDots(segs)
  const w = sc.width(n.S, E)
  return (
    <div className="gsr-lanes" style={{ height: segs.length ? 18 : 12 }}>
      <div className={ln('grp', ' dot-s dot-e', w)} data-tip={n.id} style={{ left: sc.x(n.S), width: w, top: 0 }} />
      {segs.map((s, i) => (
        <div
          key={s.kind}
          className={ln(`grp${s.kind === 'late' ? 'late' : 'ctr'}`, dots[i], sc.width(s.a, s.b))}
          data-tip={n.id}
          style={{ left: sc.x(s.a), width: sc.width(s.a, s.b), top: 13 }}
        />
      ))}
    </div>
  )
}

function MilestoneBar({ n, sc }) {
  const left = sc.x(n.msDay)
  return (
    <div className="gsr-lanes" style={{ height: 12 }}>
      <div className="gsr-b is-ms" data-tip={n.id} style={{ left, top: 6 }} />
      <span className={`gsr-mslbl gsr-num${left + 96 > sc.W ? ' is-flip' : ''}`} style={{ left, top: 6 }}>{fmtDay(n.msDay)}</span>
    </div>
  )
}

function ItemBars({ n, sc, lines }) {
  const shown = lines.slice(0, MAX_LINES)
  const h = lanesHeight(shown.length)
  const cust = customerSegments(n)
  const custDots = lineDots(cust, n.cs, n.ce)
  return (
    <div className="gsr-lanes" style={{ height: h }}>
      {shown.length > 0 && (
        <div className="gsr-b is-win" style={{ left: sc.x(n.cs), width: sc.width(n.cs, n.ce), top: 0, height: h }} />
      )}
      {cust.map((s, i) => (
        <div key={`${s.kind}${s.a}`} className={ln(s.kind, custDots[i], sc.width(s.a, s.b))} data-tip={n.id} style={{ left: sc.x(s.a), width: sc.width(s.a, s.b), top: 0 }} />
      ))}
      {shown.map(({ k, segs }, i) => {
        const top = LANE_TOP + i * LANE_STEP
        const late = segs.find((s) => s.kind === 'late')
        const dots = lineDots(segs)
        return (
          <span key={k.id}>
            {segs.map((s, j) => (
              <div
                key={s.kind}
                className={ln(s.kind, dots[j], sc.width(s.a, s.b))}
                data-tip={n.id}
                style={{ left: sc.x(s.a), width: sc.width(s.a, s.b), top }}
              />
            ))}
            {late && <span className="gsr-blbl gsr-num" style={{ left: sc.x(late.b + 1), top }}>+{late.days}</span>}
          </span>
        )
      })}
      {lines.length > MAX_LINES && (
        <span className="gsr-more gsr-num" style={{ left: sc.x(n.ce + 1), top: LANE_TOP + (MAX_LINES - 1) * LANE_STEP }}>+{lines.length - MAX_LINES}</span>
      )}
    </div>
  )
}

function DevCell({ n }) {
  if (n.dev === null || n.dev === undefined) return <div className="gsr-dev is-mut gsr-num" title="Подрядчик не назначен">—</div>
  if (n.dev > 0) {
    return (
      <div className="gsr-dev is-late gsr-num" title={`Подрядчик закончит на ${n.dev} ${daysWord(n.dev)} позже срока заказчика`}>
        <IconArrowUpRight size={14} />+{n.dev}
      </div>
    )
  }
  if (n.dev < 0) return <div className="gsr-dev is-early gsr-num" title={`Подрядчик закончит на ${-n.dev} ${daysWord(-n.dev)} раньше срока заказчика`}>{signedDays(n.dev)}</div>
  return <div className="gsr-dev is-mut gsr-num" title="Окончание подрядчика совпадает со сроком заказчика">0</div>
}

function ShiftMark({ days, base }) {
  if (!days) return null
  return (
    <span className="gsr-sh" title={`Сдвинуто на ${signedDays(days)} ${daysWord(days)} от исходного графика (было ${fmtDay(base)})`}>
      <IconShift size={13} />
    </span>
  )
}

function subLine(n) {
  if (n.S === null) return 'Сроки не заданы'
  if (n.isMilestone) return `Веха · ${fmtDay(n.msDay)}`
  return `${fmtDay(n.S)} — ${fmtDay(n.E ?? n.S)}`
}

const GsrRow = memo(function GsrRow({ n, hue, open, sc, compact, dev, isSel, selectMode, checked, lateOnly, onToggle, onOpen, onCheck }) {
  const lines = !n.isGroup && !n.isMilestone && n.S !== null ? contractorLines(n) : []
  const trackH = lanesHeight(Math.min(lines.length, MAX_LINES)) + 16
  const cls = ['gsr-row', `gsr-hue-${hue}`]
  if (n.isGroup) cls.push('is-group')
  if (n.isGroup && n.level === 0) cls.push('is-top')
  if (isSel) cls.push('is-sel')
  if (checked) cls.push('is-checked')
  let bars
  if (n.S === null) bars = <span className="gsr-nodates">Сроки не заданы</span>
  else if (n.isMilestone) bars = <MilestoneBar n={n} sc={sc} />
  else if (n.isGroup) bars = <GroupBars n={n} sc={sc} />
  else bars = <ItemBars n={n} sc={sc} lines={lines} />
  const endText = n.isMilestone ? 'веха' : fmtDay(n.E)
  return (
    <div
      className={cls.join(' ')}
      data-id={n.id}
      tabIndex={0}
      onClick={() => (selectMode ? onCheck(n.id) : onOpen(n.id))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); if (selectMode) onCheck(n.id); else onOpen(n.id) }
        if (n.isGroup && !lateOnly && e.target === e.currentTarget && ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open))) {
          e.preventDefault(); onToggle(n.id)
        }
      }}
    >
      <div className="gsr-l">
        <div className="gsr-name" style={{ paddingLeft: 8 + n.level * 16 }}>
          {selectMode && (
            <input
              type="checkbox" className="gsr-check" checked={checked} aria-label={`Выбрать «${n.name}»`}
              onClick={(e) => e.stopPropagation()} onChange={() => onCheck(n.id)}
            />
          )}
          <button
            type="button"
            className={`gsr-tw${n.isGroup ? '' : ' is-ph'}${open ? ' is-open' : ''}`}
            aria-label={open ? 'Свернуть' : 'Развернуть'}
            aria-expanded={n.isGroup ? open : undefined}
            tabIndex={n.isGroup ? 0 : -1}
            disabled={n.isGroup && lateOnly}
            title={n.isGroup && lateOnly ? 'При «Позже срока» раскрыто всё' : undefined}
            onClick={(e) => { e.stopPropagation(); if (n.isGroup) onToggle(n.id) }}
          >
            <IconChevronRight size={16} />
          </button>
          <div className="gsr-name-body">
            <span className="gsr-nm" title={n.posNo ? `№ ${n.posNo} · ${n.name}` : n.name}>
              {n.posNo && <span className="gsr-code gsr-num">{n.posNo}</span>}
              {n.name}
              {n.isGroup && !open && <span className="gsr-cnt gsr-num" title={`${n.leafN} ${plural(n.leafN, 'позиция', 'позиции', 'позиций')}`}>{n.leafN}</span>}
            </span>
            {compact && <span className="gsr-sub gsr-num">{subLine(n)}</span>}
          </div>
          {n.caption && <span className="gsr-cap" title="Есть подпись"><IconComment size={14} /></span>}
        </div>
        {!compact && (
          <>
            <div className={`gsr-d gsr-num${n.S === null ? ' is-mut' : ''}`}>
              {fmtDay(n.S)}{!n.isGroup && <ShiftMark days={n.shiftS} base={n.bs} />}
            </div>
            <div className={`gsr-d gsr-num${n.E === null || n.isMilestone ? ' is-mut' : ''}`}>
              {endText}{!n.isGroup && !n.isMilestone && <ShiftMark days={n.shiftE} base={n.be} />}
            </div>
          </>
        )}
        {dev && <DevCell n={n} />}
      </div>
      <div className="gsr-t" style={{ width: sc.W, minHeight: trackH }}>{bars}</div>
    </div>
  )
})

// Подсказка по полосе — один узел; содержимое — по позиции под курсором.
function TipBody({ n }) {
  if (n.isMilestone) {
    return <><b>{n.name}</b><div className="gsr-tip-row">Веха · {fmtDay(n.msDay)}</div></>
  }
  if (n.isGroup) {
    return (
      <>
        <b>{n.name}</b>
        <div className="gsr-tip-row"><i className="gsr-tip-sw gsr-ln is-grp dot-s dot-e" />Заказчик: {fmtDay(n.S)} — {fmtDay(n.E ?? n.S)}</div>
        {(n.KS !== null || n.KE !== null) && (
          <div className="gsr-tip-row"><i className="gsr-tip-sw gsr-ln is-ctr dot-s dot-e" />Подрядчики: {fmtDay(n.KS ?? n.KE)} — {fmtDay(n.KE ?? n.KS)}</div>
        )}
        {n.lateN > 0 && (
          <div className="gsr-tip-row gsr-tip-late">
            Позже срока: {n.lateN} {plural(n.lateN, 'позиция', 'позиции', 'позиций')}{n.dev > 0 ? `, до +${n.dev} ${daysWord(n.dev)}` : ''}
          </div>
        )}
      </>
    )
  }
  return (
    <>
      <b>{n.name}</b>
      <div className="gsr-tip-row"><i className="gsr-tip-sw gsr-ln is-cust dot-s dot-e" />Заказчик: {fmtDay(n.cs)} — {fmtDay(n.ce)}</div>
      {(n.shiftS || n.shiftE) ? (
        <div className="gsr-tip-row"><i className="gsr-tip-sw gsr-ln is-base dot-s dot-e" />Исходный: {fmtDay(n.bs)} — {fmtDay(n.be)}</div>
      ) : null}
      {n.ctrs.map((k) => {
        const late = k.e !== null && n.due !== null ? k.e - n.due : 0
        return (
          <div key={k.id} className="gsr-tip-row">
            <i className="gsr-tip-sw gsr-ln is-ctr dot-s dot-e" />
            <span>
              {[k.name, k.tender && `тендер ${k.tender}`].filter(Boolean).join(' · ') || 'Подрядчик'}: {fmtDay(k.s)} — {fmtDay(k.e)}
              {late > 0 && <span className="gsr-tip-late"> +{late} {daysWord(late)}</span>}
            </span>
          </div>
        )
      })}
    </>
  )
}

export const GsrTip = forwardRef(function GsrTip(_props, ref) {
  const [tip, setTip] = useState(null)
  const el = useRef(null)
  const [pos, setPos] = useState({ left: -9999, top: -9999 })
  useImperativeHandle(ref, () => ({
    show: (node, x, y, hue = 0) => setTip((t) => (t && t.node === node && t.x === x && t.y === y ? t : { node, x, y, hue })),
    hide: () => setTip((t) => (t ? null : t)),
  }), [])
  useLayoutEffect(() => {
    if (!tip || !el.current) return
    const r = el.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(tip.x + 14, window.innerWidth - r.width - 8))
    const top = tip.y + 18 + r.height > window.innerHeight ? Math.max(8, tip.y - r.height - 10) : tip.y + 18
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }))
  }, [tip])
  if (!tip) return null
  return (
    <div ref={el} className={`gsr-tip gsr-num gsr-hue-${tip.hue}`} role="tooltip" style={{ left: pos.left, top: pos.top }}>
      <TipBody n={tip.node} />
    </div>
  )
})

// Перетаскивание шкалы мышью (как карту): нажали на области полос и повели — область прокручивается в обе стороны. Сдвиг
// меньше 5px — обычный щелчок (окно позиции); после перетаскивания щелчок гасится. Палец и перо прокручивают сами.
const PAN_START = 5
function usePan(scrollRef, onStart) {
  const pan = useRef(null)
  useEffect(() => () => pan.current?.stop(), [])
  return (e) => {
    const el = scrollRef.current
    if (!el || e.button !== 0 || e.pointerType !== 'mouse' || !e.target.closest?.('.gsr-t')) return
    if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) return
    const x0 = e.clientX
    const y0 = e.clientY
    const left0 = el.scrollLeft
    const top0 = el.scrollTop
    let moved = false
    const move = (ev) => {
      const dx = ev.clientX - x0
      const dy = ev.clientY - y0
      if (!moved) {
        if (Math.abs(dx) < PAN_START && Math.abs(dy) < PAN_START) return
        moved = true
        el.classList.add('is-panning')
        onStart()
      }
      ev.preventDefault()
      el.scrollLeft = left0 - dx
      el.scrollTop = top0 - dy
    }
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault() }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      el.classList.remove('is-panning')
      pan.current = null
    }
    const up = () => {
      stop()
      if (!moved) return
      el.addEventListener('click', swallow, { capture: true, once: true })
      // Отпустили вне строки — щелчка не будет: снимаем перехват, чтобы не съесть следующий настоящий.
      setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 0)
    }
    pan.current?.stop()
    pan.current = { stop }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
  }
}

export default function ObjectGsrChart({
  tree, hues, rows, sc, layout, view, isOpen, today, selectedId, selectMode, checked, scrollRef, scrollStyle, tipRef, onToggle, onOpen, onCheck,
}) {
  const { lw, cols, compact, dev } = layout
  const onMove = (e) => {
    if (scrollRef.current?.classList.contains('is-panning')) return
    const t = e.target.closest?.('[data-tip]')
    const node = t ? tree.byId.get(t.getAttribute('data-tip')) : null
    if (node) tipRef.current?.show(node, e.clientX, e.clientY, hues.get(node.id) ?? 0)
    else tipRef.current?.hide()
  }
  const onPointerDown = usePan(scrollRef, () => tipRef.current?.hide())
  const showToday = today >= sc.start && today <= sc.end
  return (
    <div
      className="gsr-scroll" ref={scrollRef} style={scrollStyle} onPointerDown={onPointerDown}
      onMouseMove={onMove} onMouseLeave={() => tipRef.current?.hide()} onScroll={() => tipRef.current?.hide()}
    >
      <div className="gsr-grid" style={{ '--gsr-lw': `${lw}px`, '--gsr-cols': cols }}>
        <div className="gsr-head">
          <div className="gsr-l">
            {compact ? <div>Позиция</div> : (
              <>
                <div>Наименование</div>
                <div className="is-r">Начало</div>
                <div className="is-r">Окончание</div>
              </>
            )}
            {dev && <div className="is-r" title="Окончание подрядчика против окончания заказчика, дней">Откл.</div>}
          </div>
          <div className="gsr-scale gsr-num" style={{ width: sc.W }} aria-hidden="true">
            {/* Год, от которого на шкале меньше месяца-двух, не подписан: «2025» налезал на «2026». */}
            {sc.years.map((y) => <div key={y.label} className="gsr-yr" style={{ left: y.left, width: y.width }}>{y.width >= 44 ? y.label : ''}</div>)}
            {sc.ticks.map((t) => <div key={t.left} className="gsr-mo" style={{ left: t.left, width: t.width }}>{t.label}</div>)}
            {showToday && <div className="gsr-today-mk" style={{ left: sc.x(today) }} title={`Сегодня, ${fmtDay(today)}`} />}
          </div>
        </div>
        <div className="gsr-gridlines" style={{ left: lw, width: sc.W }} aria-hidden="true">
          {sc.ticks.map((t) => <div key={t.left} className={`gsr-gl${t.yearStart ? ' is-y' : ''}`} style={{ left: t.left }} />)}
          {showToday && <div className="gsr-today" style={{ left: sc.x(today) }} />}
        </div>
        {rows.map((n) => (
          <GsrRow
            key={n.id}
            n={n}
            hue={hues.get(n.id) ?? 0}
            open={isOpen(n)}
            sc={sc}
            compact={compact}
            dev={dev}
            isSel={selectedId === n.id}
            selectMode={selectMode}
            checked={selectMode && checked.has(n.id)}
            lateOnly={!!view.lateOnly}
            onToggle={onToggle}
            onOpen={onOpen}
            onCheck={onCheck}
          />
        ))}
        {rows.length === 0 && <div className="gsr-empty-filter">Нет позиций, где подрядчик позже срока.</div>}
      </div>
    </div>
  )
}
