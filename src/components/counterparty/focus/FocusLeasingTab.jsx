// Вкладка «Лизинг»: договоры из карточки компании. Шесть столбцов, остальные поля — в раскрытой строке.
import FocusTable, { Pill } from './FocusTable'
import { FocusCard, dated } from './FocusFields'
import { formatDay } from './focusDetailsModel.js'

const ACTIVE = 'действует'
const isActive = (row) => row.status?.toLowerCase() === ACTIVE
const text = (key, label, extra) => ({ key, label, value: (row) => row[key], ...extra })
const day = (key, label) => ({ key, label, value: (row) => row[key], render: (row) => formatDay(row[key]), className: 'is-date', firstDir: 'desc' })

const COLUMNS = [
  text('number', 'Номер'),
  // Переносы строк — как в файле.
  text('subject', 'Предмет', { width: 'cpf-w-main', render: (row) => (row.subject ? <span className="cpf-lines">{row.subject}</span> : '—') }),
  text('lessor', 'Лизингодатель'),
  day('startDate', 'Начало'),
  day('plannedEndDate', 'Окончание'),
  // Сортировка по статусу: сначала действующие, дальше по слову.
  {
    key: 'status', label: 'Статус', value: (row) => (row.status === null ? null : `${isActive(row) ? 0 : 1} ${row.status}`),
    render: (row) => (row.status === null ? '—' : <Pill tone={isActive(row) ? 'good' : 'neutral'}>{row.status}</Pill>),
  },
]

const rest = (row) => [
  { label: 'Лизингополучатель', value: row.lessee },
  { label: 'Сублизинг', value: row.sublease },
  { label: 'Дата завершения', value: dated(row.endDate) },
  { label: 'Причина завершения', value: row.endReason },
  { label: 'Примечание', value: row.note, multiline: true },
]

export default function FocusLeasingTab({ rows, note }) {
  return (
    <FocusCard title="Лизинг">
      <FocusTable
        label="Договоры лизинга" rows={rows} note={note} columns={COLUMNS} defaultSort={{ key: 'plannedEndDate', dir: 'desc' }}
        details={rest} detailsLabel={(row) => `Подробности договора лизинга ${row.number ?? row.subject ?? ''}`.trim()}
      />
    </FocusCard>
  )
}
