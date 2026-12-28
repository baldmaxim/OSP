// Раздел «Договоры» кабинета подрядчика. Пока только вход: читает договоры организации; экраны — следующим пакетом.
import { useContracts } from '../model/data'

export default function ContractsSection({ cpId }) {
  const { status } = useContracts(cpId)
  return (
    <div className="ccn-registry" data-status={status}>
      <h2>Договоры</h2>
    </div>
  )
}
