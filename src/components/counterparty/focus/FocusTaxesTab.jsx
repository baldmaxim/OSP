// Подвкладка «Налоги»: уплаченные, задолженность, нагрузка и сноски выгрузки (они объясняют, на какую дату задолженность).
import FocusDataTable from './FocusDataTable'
import { FocusCard } from './FocusFields'
import { TRUNCATION_KEYS, axisTruncationNote, formatPeriod, joinNotes, truncationNote } from './focusDetailsModel.js'

// Таблица «строка × годы или периоды»: столбцы — в порядке выгрузки.
const byAxis = (axis, format = (key) => String(key)) => axis.map((key) => ({ key: `v${key}`, label: format(key), num: true, render: (r) => r.values[key] ?? null }))

function TaxBlock({ details, title, caption, table, axisKey, axisUnit, format, truncationKeys, notesKeys, name }) {
  const notes = table.notes ?? []
  if (table.rows.length === 0 && notes.length === 0) return null
  const axis = table.years ?? table.periods
  const notesNote = notesKeys ? truncationNote(details, notesKeys, notes.length) : null
  return (
    <FocusCard title={title}>
      <FocusDataTable
        caption={caption}
        rows={table.rows}
        note={joinNotes(axisTruncationNote(details, axisKey, axis.length, axisUnit), truncationNote(details, truncationKeys, table.rows.length))}
        columns={[{ key: 'name', label: name }, ...byAxis(axis, format)]}
      />
      {notes.map((line, index) => <p key={index} className="cpf-note cpf-prewrap">{line}</p>)}
      {notesNote && <p className="cpf-note">{notesNote}</p>}
    </FocusCard>
  )
}

export default function FocusTaxesTab({ details }) {
  return (
    <>
      <TaxBlock
        details={details} title="Уплаченные налоги и сборы" caption="Уплаченные налоги и сборы, ₽" table={details.taxesPaid}
        axisKey="taxesPaid.years" axisUnit="лет" truncationKeys={TRUNCATION_KEYS.taxesPaid} notesKeys={TRUNCATION_KEYS.taxesPaidNotes} name="Налог"
      />
      <TaxBlock
        details={details} title="Задолженность по налогам и сборам" caption="Задолженность по налогам и сборам, ₽" table={details.taxDebts}
        axisKey="taxDebts.periods" axisUnit="периодов" format={formatPeriod} truncationKeys={TRUNCATION_KEYS.taxDebts} notesKeys={TRUNCATION_KEYS.taxDebtsNotes} name="Налог"
      />
      <TaxBlock
        details={details} title="Налоговая нагрузка" caption="Показатели нагрузки по годам" table={details.taxBurden}
        axisKey="taxBurden.years" axisUnit="лет" truncationKeys={TRUNCATION_KEYS.taxBurden} name="Показатель"
      />
    </>
  )
}
