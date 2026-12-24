import { useId, useState } from 'react'
import { Notice } from '../../../shared/ui/notice'
import { IconAlert, IconAlertCircle, IconCheck, IconChecklist } from '../../icons/ActionIcons'
import { NO_DATA, formatNumber, getVisibleChecks, hasValue } from './focusModel.js'

const CHECK_STYLE = {
  critical: { tone: 'danger', Icon: IconAlertCircle },
  warning: { tone: 'warning', Icon: IconAlert },
  positive: { tone: 'success', Icon: IconCheck },
  neutral: { tone: 'neutral', Icon: IconChecklist },
}

export default function FocusCheckList({ checks, note = null }) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const { visible, extraCount } = getVisibleChecks(checks, expanded)

  return (
    <section className="cpf-card">
      <div className="cpf-section-head">
        <h4 className="cpf-heading">Автоматическая проверка</h4>
        {extraCount > 0 && (
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? 'Свернуть' : `Ещё ${formatNumber(extraCount)}`}
          </button>
        )}
      </div>
      {note && <p className="cpf-caption">{note}</p>}
      {visible.length > 0 ? (
        <ul className="cpf-checks" id={listId} role="list">
          {visible.map(({ text, tone }, index) => {
            const { tone: noticeTone, Icon } = CHECK_STYLE[tone]
            return (
              <li key={index}>
                <Notice tone={noticeTone} icon={<Icon />} multiline>{hasValue(text) ? text : NO_DATA}</Notice>
              </li>
            )
          })}
        </ul>
      ) : (
        <Notice>В выгрузке нет отметок</Notice>
      )}
    </section>
  )
}
