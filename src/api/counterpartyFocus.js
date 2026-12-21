// «Контур.Фокус» карточки контрагента — запросы к своему серверу: сессия сотрудника в cookie, отметка защиты записи — sessionFetch.
// Транспорт и разбор ответов — counterpartyFocusClient.js (чистый модуль, подменяется на стенде tests/tender).
import { sessionFetch } from './sessionClient'
import { createCounterpartyFocusClient } from './counterpartyFocusClient'

export const counterpartyFocus = createCounterpartyFocusClient({ fetchImpl: sessionFetch })
