// Следующий номер договора подряда — экземпляр клиента (своя сессия; тело — contractNumbersClient.js). Работает только со своей базой:
// прежний портал (данные в Supabase) номер, как раньше, считает на странице договоров.
import { auth } from './auth'
import { ownDbEnabled } from './db'
import { sessionFetch } from './sessionClient'
import { createContractNumbersClient } from './contractNumbersClient'

export const contractNumbers = createContractNumbersClient({ fetchImpl: sessionFetch, getToken: () => auth.getAccessToken() })
// Номера присваивает и проверяет сервер (true) или, как раньше, страница и уникальный индекс базы (false).
export const serverNumbering = () => ownDbEnabled()
