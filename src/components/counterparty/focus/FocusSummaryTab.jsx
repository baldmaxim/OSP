// Подвкладка «Сводка»: статус, автопроверка, показатели, суды за 12 месяцев, исполнительные производства, госзакупки кратко,
// «Другая информация», списки и заметки.
import FocusCheckList from './FocusCheckList'
import FocusFinances from './FocusFinances'
import FocusLegal from './FocusLegal'
import FocusSummary from './FocusSummary'
import { FocusCard, Fields } from './FocusFields'
import {
  KEPT_SECTIONS, formatAmount, formatRubles, joinNotes, keptNote, listNote, procurementRows, registryDateOf, registryDatesNote,
} from './focusDetailsModel.js'
import { hasValue, sourceLabel } from './focusModel.js'

const procurementValue = ({ amountRub, count }) => [
  amountRub === null ? null : formatRubles(amountRub),
  count === null ? null : `${formatAmount(count)} шт.`,
].filter(Boolean).join(' · ')

export default function FocusSummaryTab({ report, details }) {
  // Производства и «Другая информация» из реестра при отчёте другой даты подписаны отдельно, чтобы не принять их за данные отчёта.
  const fromRegistryNote = (key) => (details?.sources[key] === 'registry' && registryDateOf(details, key) !== report.reportDate
    ? sourceLabel('registry', registryDateOf(details, key)) : null)
  // Так же подписаны разделы, значения которых перенесены в отчёт из выгрузки с другой датой.
  const kept = (section) => keptNote(report, KEPT_SECTIONS[section])
  const enforcementNote = fromRegistryNote('enforcement') ?? kept('enforcement')
  const otherInfoNote = fromRegistryNote('otherInfo') ?? kept('otherInfo')
  const rows = procurementRows(details)
  const procurementNote = details && registryDatesNote(details, rows.map((row) => [`procurement.${row.key}`, row.title.toLowerCase()]))
  const listsNote = details && joinNotes(registryDatesNote(details, [['lists']]), listNote(details, 'lists', details.lists.length))
  const notesNote = details && registryDatesNote(details, [['notes']])
  return (
    <>
      <FocusSummary company={report.company} reportDate={report.reportDate} refreshWarning={report.refreshWarning} note={kept('status')} />
      <FocusCheckList checks={report.checks} note={kept('checks')} />
      <FocusFinances finance={report.finance} note={kept('finance')} />
      <FocusLegal
        arbitration={report.arbitration}
        enforcement={report.enforcement}
        arbitrationNote={kept('arbitration')}
        enforcementNote={enforcementNote}
      />
      {rows.length > 0 && (
        <FocusCard title="Госзакупки за 12 месяцев">
          <Fields fields={rows.map((row) => ({ label: row.title, value: procurementValue(row) }))} />
          {procurementNote && <p className="cpf-note">{procurementNote}</p>}
        </FocusCard>
      )}
      {hasValue(report.company.otherInfo) && (
        <FocusCard title="Другая информация">
          {otherInfoNote && <p className="cpf-caption">{otherInfoNote}</p>}
          <p className="cpf-prewrap">{report.company.otherInfo}</p>
        </FocusCard>
      )}
      {details && details.lists.length > 0 && (
        <FocusCard title="Входит в списки">
          <ul className="cpf-plain-list">{details.lists.map((line, index) => <li key={index}>{line}</li>)}</ul>
          {listsNote && <p className="cpf-note">{listsNote}</p>}
        </FocusCard>
      )}
      {details?.notes && (
        <FocusCard title="Заметки">
          <p className="cpf-prewrap">{details.notes}</p>
          {notesNote && <p className="cpf-note">{notesNote}</p>}
        </FocusCard>
      )}
    </>
  )
}
