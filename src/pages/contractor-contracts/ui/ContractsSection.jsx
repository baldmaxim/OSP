// Раздел «Договоры» кабинета: реестр (?tab=contracts), смета по объекту (&object=…) и договор (&contract=…&view=…&act=|&request=…).
// Место — в адресе: «Назад» браузера возвращает к предыдущему экрану, ссылку можно открыть отдельно.
import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useContracts } from '../model/data'
import ContractsRegistry from './ContractsRegistry'
import ContractScreen from './ContractScreen'
import ObjectEstimate from './ObjectEstimate'
import { registryLink } from './links'
import '../../../components/Tenders.css'
import '../../../components/TendersRegistryPolish.css'
import '../../../components/tender-screen/TenderScreen.css'
import '../../../components/contractor/BidWorkspace.css'
import '../../../styles/fonts.css'
import '../../../styles/workUi.css'
import '../../../components/contractor/CabinetScreen.css'
import './ContractorContracts.css'

const Unavailable = ({ text }) => (
  <div className="tenders-page ui-work ccn-registry ccn-unavailable">
    <p>{text}</p>
    <Link className="cab-btn" to={registryLink()}>К списку договоров</Link>
  </div>
)

export default function ContractsSection({ cpId, organization }) {
  const { status, contracts, error, retry } = useContracts(cpId)
  const [params] = useSearchParams()
  const contractId = params.get('contract')
  const objectId = params.get('object')
  const ofObject = useMemo(() => contracts.filter((c) => c.object.id && c.object.id === objectId), [contracts, objectId])

  // Пока договоры читаются, «недоступен» говорить рано: показывается реестр с ходом чтения.
  if (status === 'ready' && contractId) {
    const contract = contracts.find((c) => c.id === contractId)
    return contract
      ? <ContractScreen key={contract.id} contract={contract} contracts={contracts} organization={organization} />
      : <Unavailable text="Договор недоступен" />
  }
  if (status === 'ready' && objectId) {
    return ofObject.length
      ? <ObjectEstimate key={objectId} contracts={ofObject} organization={organization} />
      : <Unavailable text="Смета по объекту недоступна" />
  }
  return <ContractsRegistry status={status} contracts={contracts} error={error} onRetry={retry} />
}
