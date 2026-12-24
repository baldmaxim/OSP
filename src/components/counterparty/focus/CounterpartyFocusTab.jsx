import CounterpartyFocusView from './CounterpartyFocusView'
import FocusCompanyUpdate from './FocusCompanyUpdate'
import { useCounterpartyFocus } from './useCounterpartyFocus.js'

/**
 * Вкладка «Контур.Фокус» карточки контрагента: читает отчёт с сервера и показывает его.
 * @param {{counterpartyId: string, inn?: string | null, kpp?: string | null, canEdit?: boolean}} props inn и kpp — текущие реквизиты карточки:
 *   как признак их смены (отчёт сбрасывается и читается заново) и ИНН для сверки с файлом при обновлении; есть ли ИНН, определяет сервер.
 *   canEdit — право «Контрагенты: изменение»: только с ним на вкладке есть кнопка «Обновить из файла Фокуса» (сервер проверяет право сам).
 */
export default function CounterpartyFocusTab({ counterpartyId, inn, kpp, canEdit = false }) {
  const requisitesKey = `${inn ?? ''}\u0000${kpp ?? ''}`
  const { status, report, retry, texts } = useCounterpartyFocus({ counterpartyId, requisitesKey })
  return (
    <CounterpartyFocusView
      status={status}
      report={report}
      onRetry={retry}
      texts={texts}
      actions={canEdit && inn ? <FocusCompanyUpdate inn={inn} /> : null}
    />
  )
}
