import { useId, useState } from 'react'
import { formatAmount, cellText } from './focusDetailsModel.js'

const DEFAULT_LIMIT = 25

/**
 * Плотная таблица расширенных сведений. На узком экране (телефон, 360 px) таблица не сжимается: обёртка прокручивается по горизонтали
 * и доступна с клавиатуры (tabIndex 0, role region). Длинный список показывается порциями: первые `limit` строк и «Показать все».
 * @param {object} props
 * @param {string} props.caption Подпись таблицы (видимая; она же — доступное имя обёртки).
 * @param {{key: string, label: string, num?: boolean, render?: (row: object) => import('react').ReactNode}[]} props.columns
 * @param {object[]} props.rows
 * @param {string | null} [props.note] Пояснение под таблицей (например, о сокращённом списке).
 * @param {number} [props.limit] Сколько строк показывать сразу.
 */
export default function FocusDataTable({ caption, columns, rows, note = null, limit = DEFAULT_LIMIT }) {
  const [all, setAll] = useState(false)
  const id = useId()
  if (rows.length === 0) return null
  const shown = all ? rows : rows.slice(0, limit)
  return (
    <div className="cpf-table-block">
      <h5 className="cpf-subheading" id={`${id}-cap`}>{caption}</h5>
      <div className="cpf-table-wrap" role="region" aria-labelledby={`${id}-cap`} tabIndex={0}>
        <table className="cpf-table">
          <thead>
            <tr>{columns.map((c) => <th key={c.key} scope="col" className={c.num ? 'is-num' : undefined}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((row, index) => (
              <tr key={index}>
                {columns.map((c) => {
                  const value = c.render ? c.render(row) : row[c.key]
                  const negative = c.num && typeof value === 'number' && value < 0
                  return (
                    <td key={c.key} className={[c.num ? 'is-num' : '', negative ? 'is-neg' : ''].filter(Boolean).join(' ') || undefined}>
                      {typeof value === 'number' ? formatAmount(value) : typeof value === 'string' || value == null ? cellText(value) : value}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <button type="button" className="btn-secondary cpf-more" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Свернуть' : `Показать все (${formatAmount(rows.length)})`}
        </button>
      )}
      {note && <p className="cpf-note">{note}</p>}
    </div>
  )
}
