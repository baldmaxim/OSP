// Вкладка «ГПР»: «История редакций» — список редакций (номер, основание, кто и когда) и перечень изменений каждой (gpr_revisions.changes,
// читается при раскрытии). Прежнюю редакцию можно открыть только для просмотра: правки и этапы работают с действующей.
import { useState } from 'react'
import { gprErrorText, loadRevisionChanges } from '../../services/gpr'
import GprModal from './GprModal'
import { describeChange, formatDateTimeRu } from './gprView'

const CHANGES_SHOWN = 200

function Changes({ state, all, onAll }) {
  if (state.status === 'loading') return <p className="gpr-muted">Загружаем изменения…</p>
  if (state.status === 'error') return <p className="gpr-error" role="alert">{state.text}</p>
  if (!state.changes.length) return <p className="gpr-muted">Перечня изменений нет (первая редакция или правок строк не было).</p>
  const list = all ? state.changes : state.changes.slice(0, CHANGES_SHOWN)
  return (
    <>
      <ul className="gpr-changes">
        {list.map((ch, i) => {
          const { label, text } = describeChange(ch)
          return <li key={`${ch.row_key || ch.kind}-${i}`}><b>{label}</b>: {text}</li>
        })}
      </ul>
      {!all && state.changes.length > CHANGES_SHOWN && (
        <button type="button" className="gpr-link" onClick={onAll}>Показать все изменения ({state.changes.length})</button>
      )}
    </>
  )
}

export default function GprHistoryDialog({ revisions, shownId, onClose, onView }) {
  const [open, setOpen] = useState(() => new Set())
  const [details, setDetails] = useState({})
  const [allShown, setAllShown] = useState(() => new Set())

  const toggle = (rev) => {
    const next = new Set(open)
    if (next.has(rev.id)) { next.delete(rev.id); setOpen(next); return }
    next.add(rev.id)
    setOpen(next)
    if (details[rev.id]) return
    setDetails((d) => ({ ...d, [rev.id]: { status: 'loading', changes: [] } }))
    loadRevisionChanges(rev.id)
      .then((changes) => setDetails((d) => ({ ...d, [rev.id]: { status: 'ready', changes } })))
      .catch((e) => setDetails((d) => ({ ...d, [rev.id]: { status: 'error', changes: [], text: gprErrorText(e) } })))
  }

  return (
    <GprModal title="История редакций" onClose={onClose} wide className="gpr-history">
      <ol className="gpr-history-list">
        {revisions.map((rev) => {
          const active = rev.status === 'active'
          const shown = rev.id === shownId
          return (
            <li key={rev.id} className="gpr-history-item" data-revision={rev.id} data-status={rev.status}>
              <div className="gpr-history-head">
                <b>Редакция № {rev.revision_no}</b>
                <span className={`gpr-chip${active ? ' gpr-chip--ok' : ''}`}>{active ? 'Действующая' : 'Прежняя'}</span>
                {shown && <span className="gpr-chip gpr-chip--info">Открыта на вкладке</span>}
                <span className="gpr-history-basis">{rev.basis_label || 'основание не указано'}</span>
              </div>
              <p className="gpr-muted gpr-history-meta">
                {rev.created_by_name || 'автор не указан'}{rev.created_at ? `, ${formatDateTimeRu(rev.created_at)}` : ''} · строк: {rev.row_count}
              </p>
              <div className="gpr-history-actions">
                <button type="button" className="gpr-btn gpr-btn--sm" aria-expanded={open.has(rev.id)} onClick={() => toggle(rev)}>
                  {open.has(rev.id) ? 'Скрыть изменения' : 'Изменения'}
                </button>
                {!shown && (
                  <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => onView(active ? null : rev.id)}>
                    {active ? 'Открыть действующую' : 'Открыть для просмотра'}
                  </button>
                )}
              </div>
              {open.has(rev.id) && (
                <Changes state={details[rev.id] || { status: 'loading', changes: [] }} all={allShown.has(rev.id)} onAll={() => setAllShown((s) => new Set(s).add(rev.id))} />
              )}
            </li>
          )
        })}
      </ol>
    </GprModal>
  )
}
