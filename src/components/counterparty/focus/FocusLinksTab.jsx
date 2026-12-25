// Подвкладка «Связи»: руководители, учредители, акционеры, владельцы (в том числе бывшие), доли, предшественники и преемники
// (учреждённые юрлица — на вкладке «Юрлица»). Столбцы, пустые во всём списке, не показываются.
import FocusDataTable from './FocusDataTable'
import { FocusCard } from './FocusFields'
import { LINK_LISTS, formatDay, formatPercent, joinNotes, listNote, registryDatesNote } from './focusDetailsModel.js'

const COLUMNS = [
  { key: 'position', label: 'Должность' },
  { key: 'name', label: 'Наименование / ФИО', multiline: true },
  { key: 'inn', label: 'ИНН' },
  { key: 'ogrn', label: 'ОГРН' },
  { key: 'sharePercent', label: 'Доля', num: true, render: (r) => formatPercent(r.sharePercent) },
  { key: 'amountRub', label: 'Сумма, ₽', num: true },
  { key: 'since', label: 'С даты', render: (r) => formatDay(r.since) },
  { key: 'firstRecordAt', label: 'Первая запись', render: (r) => formatDay(r.firstRecordAt) },
  { key: 'group', label: 'Группа' },
  { key: 'note', label: 'Примечание', multiline: true },
]

export default function FocusLinksTab({ details }) {
  return (
    <FocusCard title="Связи организации">
      {LINK_LISTS.map(([key, title]) => (
        <FocusDataTable
          key={key} caption={title} columns={COLUMNS} rows={details[key]} hideEmpty
          note={joinNotes(registryDatesNote(details, [[key]]), listNote(details, key, details[key].length))}
        />
      ))}
    </FocusCard>
  )
}
