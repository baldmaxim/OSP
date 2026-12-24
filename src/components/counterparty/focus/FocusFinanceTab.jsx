// Подвкладка «Финансы»: формы отчётности по годам (по умолчанию значения на конец года, переключатель «Начало и конец»), данные ФНС и лизинг.
import { useState } from 'react'
import FocusDataTable from './FocusDataTable'
import { Fields, FocusCard } from './FocusFields'
import {
  TRUNCATION_KEYS, axisTruncationNote, financeForms, formatAmount, formatDay, joinNotes, truncationNote,
} from './focusDetailsModel.js'

const yearColumns = (years, withStart) => years.flatMap((year) => [
  ...(withStart ? [{ key: `s${year}`, label: `${year}, начало`, num: true, render: (r) => r.startValues[year] ?? null }] : []),
  { key: `v${year}`, label: withStart ? `${year}, конец` : String(year), num: true, render: (r) => r.values[year] ?? null },
])

function Forms({ details }) {
  const [withStart, setWithStart] = useState(false)
  const { finance } = details
  const hasStart = finance.rows.some((row) => Object.keys(row.startValues).length > 0)
  const both = hasStart && withStart
  const note = joinNotes(
    axisTruncationNote(details, 'finance.years', finance.years.length, 'лет'),
    truncationNote(details, TRUNCATION_KEYS.financeRows, finance.rows.length),
    truncationNote(details, TRUNCATION_KEYS.financeNotes, finance.notes.length),
  )
  return (
    <FocusCard
      title="Бухгалтерская отчётность, тыс. руб."
      actions={hasStart && (
        <button type="button" className="btn-secondary" aria-pressed={withStart} onClick={() => setWithStart((value) => !value)}>
          Начало и конец
        </button>
      )}
    >
      {finance.rows.length > 0 && <p className="cpf-caption">{both ? 'Значения на начало и на конец года.' : 'Значения на конец года.'}</p>}
      {financeForms(finance).map(({ form, title, rows }) => (
        <FocusDataTable
          key={form}
          caption={title}
          rows={rows}
          limit={500}
          groupOf={(row) => row.group}
          columns={[{ key: 'code', label: 'Код' }, { key: 'name', label: 'Показатель' }, ...yearColumns(finance.years, both)]}
        />
      ))}
      {finance.notes.map((line, index) => <p key={index} className="cpf-note cpf-prewrap">{line}</p>)}
      {note && <p className="cpf-note">{note}</p>}
    </FocusCard>
  )
}

export default function FocusFinanceTab({ details }) {
  const { fns, finance, leasing } = details
  const year = fns.year ? ` за ${fns.year} год` : ''
  const amount = (value) => (value === null ? null : formatAmount(value))
  const hasFns = fns.year !== null || fns.incomeThousandRub !== null || fns.expensesThousandRub !== null
  return (
    <>
      {hasFns && (
        <FocusCard title="Данные ФНС">
          <Fields
            fields={[
              { label: 'Год', value: fns.year === null ? null : String(fns.year) },
              { label: `Доходы по данным ФНС${year}, тыс. руб.`, value: amount(fns.incomeThousandRub) },
              { label: `Расходы по данным ФНС${year}, тыс. руб.`, value: amount(fns.expensesThousandRub) },
            ]}
          />
        </FocusCard>
      )}
      {(finance.rows.length > 0 || finance.notes.length > 0) && <Forms details={details} />}
      {leasing.length > 0 && (
        <FocusCard title="Лизинг">
          <FocusDataTable
            caption="Договоры лизинга"
            rows={leasing}
            hideEmpty
            note={truncationNote(details, TRUNCATION_KEYS.leasing, leasing.length)}
            columns={[
              { key: 'number', label: 'Номер' },
              { key: 'lessor', label: 'Лизингодатель' },
              { key: 'lessee', label: 'Лизингополучатель' },
              { key: 'sublease', label: 'Признак сублизинга' },
              { key: 'subject', label: 'Предмет лизинга', multiline: true },
              { key: 'startDate', label: 'Начало', render: (r) => formatDay(r.startDate) },
              { key: 'plannedEndDate', label: 'Плановое окончание', render: (r) => formatDay(r.plannedEndDate) },
              { key: 'status', label: 'Статус' },
              { key: 'endDate', label: 'Окончание', render: (r) => formatDay(r.endDate) },
              { key: 'endReason', label: 'Причина окончания' },
              { key: 'note', label: 'Примечание', multiline: true },
            ]}
          />
        </FocusCard>
      )}
    </>
  )
}
