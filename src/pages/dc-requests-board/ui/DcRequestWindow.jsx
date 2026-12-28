import { useEffect, useId, useRef } from 'react'
import { IconHistory, IconPencil } from '../../../components/icons/ActionIcons'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'
// Что лежит поверх окна и закрывается по Escape раньше него.
const ABOVE = '.fdrop-panel, .dcr-deadline-popover, .dcr-status-popover'

export function WinBox({ title, aside, children }) {
  return <section className="dc-box"><h4 className="dc-box-head">{title}{aside != null && <span className="dc-box-aside">{aside}</span>}</h4>{children}</section>
}
export function WinRow({ label, children }) {
  return <div className="dc-row-kv"><dt>{label}</dt><dd>{children}</dd></div>
}

// Окно заявки на ДС: слева описание, суммы и документы, справа этап, СТО, ОКС и примечание — всё правится на месте теми же действиями, что в
// реестре. covered — поверх открыто другое окно страницы (правка, итог проверки, история): клавиши — его. cardId — заявка окна: закрытое,
// оно возвращает фокус на её карточку.
export default function DcRequestWindow({ cardId, title, sub, covered, onEdit, onHistory, onClose, left, right }) {
  const ref = useRef(null)
  const titleId = useId()
  const latest = useRef(null)
  latest.current = { covered, onClose }

  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      const node = ref.current
      if (!node || latest.current.covered || document.querySelector(ABOVE)) return
      if (e.key === 'Escape') {
        // В поле Escape отменяет ввод, а не закрывает окно.
        if (!e.target.closest?.('input, textarea, select')) latest.current.onClose()
        return
      }
      if (e.key !== 'Tab') return
      const items = [...node.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null)
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!node.contains(active)) { e.preventDefault(); first?.focus() }
      else if (e.shiftKey && (active === first || active === node)) { e.preventDefault(); last?.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // Карточка могла переехать или уйти из показанных — тогда фокус на доску.
      const card = document.querySelector(`.dcb-board .dc-card[data-id="${cardId}"] .dc-card-title`)
      const back = card?.offsetParent ? card : document.querySelector('.dcb-board')
      back?.focus({ preventScroll: true })
    }
  }, [cardId])

  return (
    <div className="doc-check-page dcb-window-host">
      <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
        <div ref={ref} className="modal dc-detail-modal dcb-window" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <div className="modal-header dc-detail-head">
            <div className="dc-detail-heading"><h3 id={titleId}>{title}</h3><p className="dc-detail-sub">{sub}</p></div>
            <div className="dcb-win-actions">
              {onEdit && <button type="button" className="dc-mode-toggle" onClick={onEdit}><IconPencil size={14} /><span>Изменить</span></button>}
              <button type="button" className="dc-mode-toggle" onClick={onHistory}><IconHistory size={14} /><span>История</span></button>
              <button type="button" className="modal-close" aria-label="Закрыть" onClick={onClose}>×</button>
            </div>
          </div>
          <div className="dc-detail-body"><div className="dc-info"><div className="dc-info-col">{left}</div><div className="dc-info-col">{right}</div></div></div>
        </div>
      </div>
    </div>
  )
}
