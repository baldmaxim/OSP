import CounterpartyFocusView from './CounterpartyFocusView'
import { useCounterpartyFocus } from './useCounterpartyFocus.js'

/**
 * Вкладка «Контур.Фокус» карточки контрагента: читает отчёт с сервера и показывает его.
 * @param {{counterpartyId: string, inn?: string | null, kpp?: string | null}} props inn и kpp — текущие реквизиты карточки:
 *   нужны только как признак их смены (отчёт сбрасывается и читается заново); есть ли ИНН, определяет сервер.
 */
export default function CounterpartyFocusTab({ counterpartyId, inn, kpp }) {
  const requisitesKey = `${inn ?? ''}\u0000${kpp ?? ''}`
  const { status, report, retry } = useCounterpartyFocus({ counterpartyId, requisitesKey })
  return <CounterpartyFocusView status={status} report={report} onRetry={retry} />
}
