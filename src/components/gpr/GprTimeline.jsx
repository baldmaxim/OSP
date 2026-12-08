// Вкладка «ГПР»: дерево работ ДГП и шкала. Слева — код, наименование, срок и отметки (колонка не уезжает при прокрутке вбок), справа —
// кварталы и месяцы, полоса работы ДГП, под ней этапы всех подрядчиков с полосой и подписью отклонения («Окончание позже на 7 дней»).
// Положение полос — доли ширины шкалы (barRect, deviationBars из gprModel.js); ширина шкалы — число дней × DAY_REM.
import { memo } from 'react'
import { GPR_TEXT, KIND, barRect, contractNumberOf, contractorNameOf, deviationBars, endOf, rowKind, startOf } from './gprModel'
import { datesText, deviationLabel, rowDatesText } from './gprView'

export const DAY_REM = 0.125 // ширина одного дня на шкале, rem: три года — около 137 rem, шкала прокручивается вбок
export const MIN_LINE_REM = 48
const HUES = 5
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

function StageRow({ info, item, scale, hueIndex, depth, onOpenRow }) {
  const { contract, stage, cmp } = item
  const hue = hueOf(hueIndex, contract.id)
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
        {rect && <span className={`gpr-bar gpr-bar--stage gpr-hue-${hue}`} style={{ left: pct(rect.left), width: pct(rect.width) }} title={`${stage.name}: ${datesText(stage)}`} />}
        {dev.early && <span className="gpr-bar gpr-bar--dev" style={{ left: pct(dev.early.left), width: pct(dev.early.width) }} />}
        {dev.late && <span className="gpr-bar gpr-bar--dev" style={{ left: pct(dev.late.left), width: pct(dev.late.width) }} />}
        {rect && label && <BarLabel rect={rect} text={label} tone={cmp.deviates ? 'dev' : 'note'} />}
      </div>
    </div>
  )
}

// Строка перерисовывается, только если изменилась она сама (разбор, шкала, раскрытие); обработчики вкладки стабильны.
const sameRow = (a, b) => a.info === b.info && a.scale === b.scale && a.hueIndex === b.hueIndex && a.onToggle === b.onToggle && a.onOpenRow === b.onOpenRow
  && a.entry.key === b.entry.key && a.entry.depth === b.entry.depth && a.entry.hasChildren === b.entry.hasChildren && a.entry.expanded === b.entry.expanded

const WorkRows = memo(function WorkRows({ entry, info, scale, hueIndex, onToggle, onOpenRow }) {
  const row = info.row
  const kind = rowKind(row)
  return (
    <>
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
      {info.items.map((item) => (
        <StageRow key={item.stage.id} info={info} item={item} scale={scale} hueIndex={hueIndex} depth={entry.depth} onOpenRow={onOpenRow} />
      ))}
    </>
  )
}, sameRow)

// flat — flattenTree(...); orphans — этапы без строки ДГП в показанной редакции (applyFilter(...).orphanStages).
export default function GprTimeline({ flat, byKey, scale, orphans, hueIndex, onToggle, onOpenRow }) {
  const lineRem = scale ? Math.max(MIN_LINE_REM, Math.round(scale.totalDays * DAY_REM * 100) / 100) : 0
  return (
    <div className="gpr-scroll" tabIndex={0} role="region" aria-label="График производства работ" style={{ '--gpr-line-w': `${lineRem}rem` }}>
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
        {flat.map((entry) => (
          <WorkRows key={entry.key} entry={entry} info={byKey.get(entry.key)} scale={scale} hueIndex={hueIndex} onToggle={onToggle} onOpenRow={onOpenRow} />
        ))}
        {orphans.length > 0 && (
          <>
            <div className="gpr-row gpr-row--group">
              <div className="gpr-left"><h4 className="gpr-group-title">Этапы без строки в действующей редакции ДГП</h4></div>
              <div className="gpr-line" />
            </div>
            {orphans.map(({ contract, stage, cmp }) => {
              const rect = scale ? barRect(scale, startOf(stage), endOf(stage)) : null
              return (
                <div key={stage.id} className="gpr-row gpr-row--stage gpr-row--orphan" data-stage={stage.id} data-contract={contract.id}>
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
            })}
          </>
        )}
      </div>
    </div>
  )
}
