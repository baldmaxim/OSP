// Общие кирпичики подвкладок отчёта: список «подпись — значение» без пустых полей, карточка с заголовком и список записей карточками.
import { useId, useState } from 'react'
import { FieldList } from '../../../shared/ui/field-list'
import { formatAmount } from './focusDetailsModel.js'
import { formatCalendarDate } from './focusModel.js'

const EMPTY = '—'

/** Только непустые поля: раздел без значений не показывается. */
export const present = (fields) => fields.filter(({ value }) => value != null && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0))
export const joined = (list) => (list.length > 0 ? list.join('\n') : null)
export const dated = (value) => (value ? formatCalendarDate(value) : null)

export function Fields({ fields }) {
  const shown = present(fields)
  return shown.length > 0 ? <FieldList fields={shown} emptyText={EMPTY} /> : null
}

/** Карточка подвкладки с заголовком; доступное имя — заголовок. */
export function FocusCard({ title, children, actions = null }) {
  const id = useId()
  return (
    <section className="cpf-card" aria-labelledby={id}>
      <div className="cpf-section-head">
        <h4 className="cpf-heading" id={id}>{title}</h4>
        {actions}
      </div>
      <div className="cpf-card-body">{children}</div>
    </section>
  )
}

/**
 * Записи с большим числом полей (лицензии, СРО): каждая — своя карточка «подпись — значение».
 * @param {{caption: string, items: object[], fields: (item: object) => {label: string, value: unknown, multiline?: boolean}[], note?: string | null, limit?: number}} props
 */
export function FocusRecords({ caption, items, fields, note = null, limit = 10 }) {
  const [all, setAll] = useState(false)
  const id = useId()
  if (items.length === 0) return null
  const shown = all ? items : items.slice(0, limit)
  return (
    <div className="cpf-table-block">
      <h5 className="cpf-subheading" id={id}>{caption}</h5>
      <ul className="cpf-records" aria-labelledby={id}>
        {shown.map((item, index) => <li key={index} className="cpf-record"><Fields fields={fields(item)} /></li>)}
      </ul>
      {items.length > limit && (
        <button type="button" className="btn-secondary cpf-more" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Свернуть' : `Показать все (${formatAmount(items.length)})`}
        </button>
      )}
      {note && <p className="cpf-note">{note}</p>}
    </div>
  )
}
