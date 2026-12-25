// Вкладка «Лицензии»: лицензии из карточки компании. Четыре столбца, все остальные поля — в раскрытой строке.
import FocusTable, { Pill } from './FocusTable'
import { FocusCard, dated } from './FocusFields'
import { formatDay } from './focusDetailsModel.js'
import { moscowToday } from './focusImportModel.js'
import { isForever, licenseEndValue, licenseStatus } from './focusSectionsModel.js'

// Сортировка по статусу: сначала истекающие, затем действующие, затем остальные.
const RANK = { warn: 0, good: 1, neutral: 2 }

const columns = (today) => [
  { key: 'activity', label: 'Вид деятельности', value: (row) => row.activity, width: 'cpf-w-main' },
  { key: 'authority', label: 'Орган', value: (row) => row.authority },
  {
    key: 'endDate', label: 'Окончание', value: licenseEndValue, className: 'is-date', firstDir: 'desc',
    render: (row) => (row.endDate ? formatDay(row.endDate) : isForever(row) ? 'Бессрочно' : '—'),
  },
  {
    key: 'status', label: 'Статус',
    value: (row) => {
      const status = licenseStatus(row, today)
      return status && `${RANK[status.tone]} ${status.title}`
    },
    render: (row) => {
      const status = licenseStatus(row, today)
      return status ? <Pill tone={status.tone}>{status.title}</Pill> : '—'
    },
  },
]

const rest = (row) => [
  { label: 'Номер', value: row.number },
  { label: 'Начало', value: dated(row.startDate) },
  { label: 'Внесена', value: dated(row.registeredAt) },
  { label: 'Источник', value: row.source },
  { label: 'Статус в выгрузке', value: row.status },
  { label: 'Территория', value: row.territory, multiline: true },
  { label: 'Адреса', value: row.addresses, multiline: true },
  { label: 'Другие данные', value: row.other, multiline: true },
  { label: 'Примечание', value: row.note, multiline: true },
]

export default function FocusPermitsTab({ rows, note }) {
  return (
    <FocusCard title="Лицензии">
      <FocusTable
        label="Лицензии" rows={rows} note={note} columns={columns(moscowToday())} defaultSort={{ key: 'endDate', dir: 'desc' }}
        details={rest} detailsLabel={(row) => `Подробности лицензии: ${row.activity ?? row.number ?? 'без названия'}`}
      />
    </FocusCard>
  )
}
