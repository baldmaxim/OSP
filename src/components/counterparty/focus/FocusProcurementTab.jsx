// Подвкладка «Госзакупки»: участие и заказ по госконтрактам и госзакупкам за 12 месяцев (выгрузка «Мои контрагенты»).
import FocusDataTable from './FocusDataTable'
import { FocusCard } from './FocusFields'
import { procurementRows } from './focusDetailsModel.js'

export default function FocusProcurementTab({ details }) {
  return (
    <FocusCard title="Госконтракты и госзакупки">
      <FocusDataTable
        caption="За 12 месяцев"
        rows={procurementRows(details)}
        columns={[
          { key: 'title', label: 'Роль' },
          { key: 'amountRub', label: 'Сумма, ₽', num: true },
          { key: 'count', label: 'Количество', num: true },
        ]}
      />
    </FocusCard>
  )
}
