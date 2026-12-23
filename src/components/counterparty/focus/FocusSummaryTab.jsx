// Подвкладка «Сводка»: статус, автопроверка, показатели, суды за 12 месяцев, исполнительные производства, госзакупки кратко,
// «Другая информация», списки и заметки.
import FocusCheckList from './FocusCheckList'
import FocusFinances from './FocusFinances'
import FocusLegal from './FocusLegal'
import FocusSummary from './FocusSummary'
import { FocusCard, Fields } from './FocusFields'
import { formatAmount, formatRubles, listNote, procurementRows } from './focusDetailsModel.js'
import { hasValue, sourceLabel } from './focusModel.js'

const procurementValue = ({ amountRub, count }) => [
  amountRub === null ? null : formatRubles(amountRub),
  count === null ? null : `${formatAmount(count)} шт.`,
].filter(Boolean).join(' · ')

export default function FocusSummaryTab({ report, details }) {
  // Производства из реестра при отчёте другой даты — подписано отдельно, чтобы не принять их за данные отчёта.
  const enforcementNote = details?.sources.enforcement === 'registry' && details.registryDate !== report.reportDate
    ? sourceLabel('registry', details.registryDate) : null
  const rows = procurementRows(details)
  return (
    <>
      <FocusSummary company={report.company} reportDate={report.reportDate} refreshWarning={report.refreshWarning} />
      <FocusCheckList checks={report.checks} />
      <FocusFinances finance={report.finance} />
      <FocusLegal arbitration={report.arbitration} enforcement={report.enforcement} enforcementNote={enforcementNote} />
      {rows.length > 0 && (
        <FocusCard title="Госзакупки за 12 месяцев">
          <Fields fields={rows.map((row) => ({ label: row.title, value: procurementValue(row) }))} />
        </FocusCard>
      )}
      {hasValue(report.company.otherInfo) && (
        <FocusCard title="Другая информация">
          <p className="cpf-prewrap">{report.company.otherInfo}</p>
        </FocusCard>
      )}
      {details && details.lists.length > 0 && (
        <FocusCard title="Входит в списки">
          <ul className="cpf-plain-list">{details.lists.map((line, index) => <li key={index}>{line}</li>)}</ul>
          {listNote(details, 'lists', details.lists.length) && <p className="cpf-note">{listNote(details, 'lists', details.lists.length)}</p>}
        </FocusCard>
      )}
      {details?.notes && (
        <FocusCard title="Заметки">
          <p className="cpf-prewrap">{details.notes}</p>
        </FocusCard>
      )}
    </>
  )
}
