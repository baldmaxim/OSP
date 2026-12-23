// Подвкладка «Госзакупки»: участие и заказ по госконтрактам и госзакупкам за 12 месяцев (выгрузка «Мои контрагенты»).
import FocusDataTable from './FocusDataTable'
import { FocusCard } from './FocusFields'
import { procurementRows, registryDatesNote } from './focusDetailsModel.js'

export default function FocusProcurementTab({ details }) {
  const rows = procurementRows(details)
  return (
    <FocusCard title="Госконтракты и госзакупки">
      <FocusDataTable
        caption="За 12 месяцев"
        rows={rows}
        note={registryDatesNote(details, rows.map((row) => [`procurement.${row.key}`, row.title.toLowerCase()]))}
        columns={[
          { key: 'title', label: 'Роль' },
          { key: 'amountRub', label: 'Сумма, ₽', num: true },
          { key: 'count', label: 'Количество', num: true },
        ]}
      />
    </FocusCard>
  )
}
