// Вкладка «ГПР»: дерево работ ДГП и шкала. Слева — код, наименование, срок и отметки (колонка не уезжает при прокрутке вбок), справа —
// кварталы и месяцы, полоса работы ДГП, под ней этапы всех подрядчиков с полосой и подписью отклонения («Окончание позже на 7 дней»).
// Положение полос — доли ширины шкалы (barRect, deviationBars из gprModel.js); ширина шкалы — число дней × DAY_REM.
// Строк до 5000, а с этапами и больше, поэтому в разметке только видимая часть: у строк фиксированная высота (--gpr-work-h, --gpr-stage-h,
// --gpr-group-h в GprWorkspace.css; JS читает их оттуда), смещения считаются суммой высот, над и под окном — отступы. Окно — область
// прокрутки плюс запас в несколько строк; позиция прокрутки округляется до шага QUANT_REM, чтобы не перерисовывать на каждый пиксель.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GPR_TEXT, KIND, barRect, contractNumberOf, contractorNameOf, deviationBars, endOf, rowKind, startOf } from './gprModel'
import { datesText, deviationLabel, rowDatesText } from './gprView'

export const DAY_REM = 0.125 // ширина одного дня на шкале, rem: три года — около 137 rem, шкала прокручивается вбок
export const MIN_LINE_REM = 48
const HUES = 5
const OVERSCAN_REM = 24 // запас сверху и снизу: около шести строк работ
const QUANT_REM = 4 // шаг, с которым окно следует за прокруткой
const DEFAULT_METRICS = { rem: 16, work: 4.25, stage: 2.75, group: 2.5, head: 3.25, viewPx: 720 }
const pct = (x) => `${(x * 100).toFixed(4)}%`
const hueOf = (hueIndex, contractId) => (hueIndex.get(contractId) ?? 0) % HUES

const Chevron = ({ open }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={open ? 'M3.5 6l4.5 4.5L12.5 6' : 'M6 3.5L10.5 8 6 12.5'} />
  </svg>
)

function WorkBar({ scale, row }) {
  const rect = barRect(scale, startOf(row), endOf(row))
  if (!rect) return null
  if (rect.point) {
    return <span className="gpr-bar gpr-bar--milestone" style={{ left: pct(rect.left + rect.width / 2) }} title={rowDatesText(row)} />
  }
  return <span className="gpr-bar gpr-bar--work" style={{ left: pct(rect.left), width: pct(rect.width) }} title={datesText(row)} />
}

// Подпись у полосы этапа: справа от неё, а если полоса уходит к концу шкалы — слева.
function BarLabel({ rect, text, tone }) {
  const left = rect.left + rect.width > 0.55
  return <span className={`gpr-bar-label gpr-bar-label--${tone}${left ? ' is-left' : ''}`} style={left ? { right: pct(1 - rect.left) } : { left: pct(rect.left + rect.width) }}>{text}</span>
}

// ———— Строки ————

const sameWork = (a, b) => a.info === b.info && a.scale === b.scale && a.onToggle === b.onToggle && a.onOpenRow === b.onOpenRow
  && a.entry.key === b.entry.key && a.entry.depth === b.entry.depth && a.entry.hasChildren === b.entry.hasChildren && a.entry.expanded === b.entry.expanded

const WorkRow = memo(function WorkRow({ entry, info, scale, onToggle, onOpenRow }) {
  const row = info.row
  const kind = rowKind(row)
  return (
    <div className={`gpr-row gpr-row--work gpr-row--${kind}${entry.depth === 0 ? ' is-root' : ''}`} data-row={entry.key}>
      <div className="gpr-left" style={{ '--gpr-depth': entry.depth }}>
        {entry.hasChildren
          ? (
            <button type="button" className="gpr-toggle" aria-expanded={entry.expanded} aria-label={`${entry.expanded ? 'Свернуть' : 'Раскрыть'}: ${row.name}`} onClick={() => onToggle(entry.key)}>
              <Chevron open={entry.expanded} />
            </button>
          )
          : <span className="gpr-toggle-spacer" aria-hidden="true" />}
        <div className="gpr-work">
          <button type="button" className="gpr-work-name" onClick={() => onOpenRow(entry.key)} title={`${row.code ? `${row.code} ` : ''}${row.name}`}>
            {row.code ? <span className="gpr-code">{row.code}</span> : null}
            <span className="gpr-name-text">{row.name}</span>
          </button>
          <div className="gpr-work-meta">
            <span className="gpr-dates">{rowDatesText(row)}</span>
            {info.needsClarification && <span className="gpr-chip gpr-chip--warn">{GPR_TEXT.clarify}</span>}
            {kind === KIND.MILESTONE && <span className="gpr-chip">Веха</span>}
            {info.parentOverflow && <span className="gpr-chip gpr-chip--warn" title={info.parentOverflow.message}>{info.parentOverflow.message}</span>}
          </div>
        </div>
      </div>
      <div className="gpr-line"><WorkBar scale={scale} row={row} /></div>
    </div>
  )
}, sameWork)

const sameStage = (a, b) => a.info === b.info && a.item === b.item && a.scale === b.scale && a.hueIndex === b.hueIndex && a.depth === b.depth && a.onOpenRow === b.onOpenRow

const StageRow = memo(function StageRow({ info, item, scale, hueIndex, depth, onOpenRow }) {
  const { contract, stage, cmp } = item
  const rect = scale ? barRect(scale, startOf(stage), endOf(stage)) : null
  const dev = scale ? deviationBars(scale, info.row, stage) : { early: null, late: null }
  const label = deviationLabel(cmp)
  return (
    <div className="gpr-row gpr-row--stage" data-stage={stage.id} data-contract={contract.id}>
      <div className="gpr-left gpr-left--stage" style={{ '--gpr-depth': depth }}>
        <span className="gpr-stage-tag" title={`${contractNumberOf(contract)} · ${contractorNameOf(contract)}`}>
          <b>{contractNumberOf(contract) || 'без номера'}</b> · {contractorNameOf(contract) || 'подрядчик не указан'}
        </span>
        <button type="button" className="gpr-stage-name" onClick={() => onOpenRow(info.key)} title={`${stage.name}: ${datesText(stage)}`}>{stage.name}</button>
      </div>
      <div className="gpr-line">
        {rect && <span className={`gpr-bar gpr-bar--stage gpr-hue-${hueOf(hueIndex, contract.id)}`} style={{ left: pct(rect.left), width: pct(rect.width) }} title={`${stage.name}: ${datesText(stage)}`} />}
        {dev.early && <span className="gpr-bar gpr-bar--dev" style={{ left: pct(dev.early.left), width: pct(dev.early.width) }} />}
        {dev.late && <span className="gpr-bar gpr-bar--dev" style={{ left: pct(dev.late.left), width: pct(dev.late.width) }} />}
        {rect && label && <BarLabel rect={rect} text={label} tone={cmp.deviates ? 'dev' : 'note'} />}
      </div>
    </div>
  )
}, sameStage)

const OrphanRow = memo(function OrphanRow({ item, scale, hueIndex }) {
  const { contract, stage, cmp } = item
  const rect = scale ? barRect(scale, startOf(stage), endOf(stage)) : null
  return (
    <div className="gpr-row gpr-row--orphan" data-stage={stage.id} data-contract={contract.id}>
      <div className="gpr-left gpr-left--stage">
        <span className="gpr-stage-tag"><b>{contractNumberOf(contract) || 'без номера'}</b> · {contractorNameOf(contract) || 'подрядчик не указан'}</span>
        <span className="gpr-stage-name gpr-stage-name--text" title={`${stage.name}: ${datesText(stage)}`}>{stage.name}</span>
        <span className="gpr-chip gpr-chip--warn">{cmp.note || GPR_TEXT.rowMissing}</span>
      </div>
      <div className="gpr-line">
        {rect && <span className={`gpr-bar gpr-bar--stage gpr-hue-${hueOf(hueIndex, contract.id)}`} style={{ left: pct(rect.left), width: pct(rect.width) }} title={`${stage.name}: ${datesText(stage)}`} />}
      </div>
    </div>
  )
})

// ———— Окно видимых строк ————

// Список строк для показа по порядку: работа, под ней её этапы; в конце — этапы без строки в редакции под своим заголовком.
function buildVisualRows(flat, byKey, orphans) {
  const out = []
  for (const entry of flat) {
    const info = byKey.get(entry.key)
    out.push({ id: `w:${entry.key}`, kind: 'work', entry, info })
    for (const item of info.items) out.push({ id: `s:${item.stage.id}`, kind: 'stage', info, item, depth: entry.depth })
  }
  if (orphans.length) {
    out.push({ id: 'g:orphans', kind: 'group' })
    for (const item of orphans) out.push({ id: `o:${item.stage.id}`, kind: 'orphan', item })
  }
  return out
}

// Высоты — из CSS (--gpr-*-h, всегда в rem), чтобы телефон и компьютер жили с разными, а расчёт окна не расходился с вёрсткой.
function readMetrics(el) {
  const cs = getComputedStyle(el)
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || DEFAULT_METRICS.rem
  const num = (name, d) => { const v = parseFloat(cs.getPropertyValue(name)); return Number.isFinite(v) && v > 0 ? v : d }
  return {
    rem,
    work: num('--gpr-work-h', DEFAULT_METRICS.work),
    stage: num('--gpr-stage-h', DEFAULT_METRICS.stage),
    group: num('--gpr-group-h', DEFAULT_METRICS.group),
    head: num('--gpr-head-h', DEFAULT_METRICS.head),
    viewPx: el.clientHeight || DEFAULT_METRICS.viewPx,
  }
}
const sameMetrics = (a, b) => Object.keys(a).every((k) => a[k] === b[k])

// Первый индекс i, для которого offs[i] >= value (offs не убывает).
function lowerBound(offs, value, to) {
  let lo = 0
  let hi = to
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offs[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

// flat — flattenTree(...); orphans — этапы без строки ДГП в показанной редакции (applyFilter(...).orphanStages);
// resetKey — меняется при новом поиске или фильтре: прокрутка возвращается наверх.
export default function GprTimeline({ flat, byKey, scale, orphans, hueIndex, resetKey = '', onToggle, onOpenRow }) {
  const scrollRef = useRef(null)
  const [metrics, setMetrics] = useState(DEFAULT_METRICS)
  const [scrollTop, setScrollTop] = useState(0)

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    const measure = () => setMetrics((prev) => {
      const next = readMetrics(el)
      return sameMetrics(prev, next) ? prev : next
    })
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(el)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    setScrollTop(0)
  }, [resetKey])

  const vrows = useMemo(() => buildVisualRows(flat, byKey, orphans), [flat, byKey, orphans])
  const offs = useMemo(() => {
    const o = new Float64Array(vrows.length + 1)
    for (let i = 0; i < vrows.length; i += 1) {
      const k = vrows[i].kind
      o[i + 1] = o[i] + (k === 'stage' ? metrics.stage : k === 'group' ? metrics.group : metrics.work)
    }
    return o
  }, [vrows, metrics.work, metrics.stage, metrics.group])

  const n = vrows.length
  const topRem = Math.max(0, scrollTop / metrics.rem - metrics.head - OVERSCAN_REM)
  const bottomRem = (scrollTop + metrics.viewPx) / metrics.rem - metrics.head + OVERSCAN_REM
  const start = Math.max(0, lowerBound(offs, topRem, n) - 1) // строка, в которую попадает верх окна
  const end = Math.min(n, lowerBound(offs, bottomRem, n) + 1)
  const onScroll = (e) => {
    const step = QUANT_REM * metrics.rem
    const next = Math.floor(e.currentTarget.scrollTop / step) * step
    setScrollTop((prev) => (prev === next ? prev : next))
  }

  const lineRem = scale ? Math.max(MIN_LINE_REM, Math.round(scale.totalDays * DAY_REM * 100) / 100) : 0
  return (
    <div
      ref={scrollRef}
      className="gpr-scroll"
      tabIndex={0}
      role="region"
      aria-label="График производства работ"
      style={{ '--gpr-line-w': `${lineRem}rem` }}
      data-work-total={flat.length}
      data-rendered={end - start}
      onScroll={onScroll}
    >
      <div className={`gpr-grid${scale ? '' : ' gpr-grid--no-line'}`}>
        <div className="gpr-row gpr-row--head">
          <div className="gpr-left gpr-left--head">Код и наименование работы</div>
          {scale && (
            <div className="gpr-line gpr-line--head">
              <div className="gpr-scale-quarters">
                {scale.quarters.map((q) => (
                  <span key={q.key} className="gpr-scale-cell" style={{ left: pct(q.left), width: pct(q.width) }}>{q.label}</span>
                ))}
              </div>
              <div className="gpr-scale-months">
                {scale.months.map((m) => (
                  <span key={m.key} className="gpr-scale-cell" style={{ left: pct(m.left), width: pct(m.width) }} title={`${m.label} ${m.year}`}>{m.label}</span>
                ))}
              </div>
            </div>
          )}
        </div>
        {scale && (
          <div className="gpr-gridlines" aria-hidden="true">
            {scale.quarters.map((q) => <span key={q.key} className="gpr-gridline" style={{ left: pct(q.left) }} />)}
          </div>
        )}
        <div className="gpr-body" style={{ paddingTop: `${offs[start]}rem`, paddingBottom: `${offs[n] - offs[end]}rem` }}>
          {vrows.slice(start, end).map((v) => {
            if (v.kind === 'work') return <WorkRow key={v.id} entry={v.entry} info={v.info} scale={scale} onToggle={onToggle} onOpenRow={onOpenRow} />
            if (v.kind === 'stage') return <StageRow key={v.id} info={v.info} item={v.item} scale={scale} hueIndex={hueIndex} depth={v.depth} onOpenRow={onOpenRow} />
            if (v.kind === 'group') {
              return (
                <div key={v.id} className="gpr-row gpr-row--group">
                  <div className="gpr-left"><h4 className="gpr-group-title">Этапы без строки в действующей редакции ДГП</h4></div>
                  <div className="gpr-line" />
                </div>
              )
            }
            return <OrphanRow key={v.id} item={v.item} scale={scale} hueIndex={hueIndex} />
          })}
        </div>
      </div>
    </div>
  )
}
