import { IconChevronRight } from '../icons/ActionIcons'
import { splitNoteNumber } from './splitNoteNumber'

// «Особые условия» — свёрнутая строка с одним заголовком; внутри — условия «Главного листа» и отдельным блоком примечания из ВОР (под
// таблицей «КП» книги). data — mergeConditions (utils/bidNotes.js).
export default function BidConditions({ data }) {
  const { conditions, notes } = data
  if (!conditions.length && !notes.length) return null
  return (
    <details className="ctp-block bid-conditions">
      <summary>
        <span className="ctp-chev" aria-hidden="true"><IconChevronRight size={14} /></span>
        <span className="ctp-block-title">Особые условия</span>
      </summary>
      {conditions.length > 0 && <ul>{conditions.map((row) => <li key={row}>{row}</li>)}</ul>}
      {notes.length > 0 && (
        <section className="bid-vor-notes" aria-label="Примечания из ВОР">
          <h4>Примечания из ВОР</h4>
          {notes.map(({ title, items }) => (
            <div key={title}>
              <p>{title}</p>
              {/* Номера пунктов — из книги, частью текста: в списке стоят своим столбцом. */}
              <ul>{items.map((row) => { const [num, text] = splitNoteNumber(row); return <li key={row}><span>{num}</span><span>{text}</span></li> })}</ul>
            </div>
          ))}
        </section>
      )}
    </details>
  )
}
