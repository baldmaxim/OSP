// Как остальные внутренние API: cookie собственной сессии или Bearer
// прежнего входа, sessionFetch добавляет защиту записи.
import { auth } from './auth'
import { sessionFetch } from './sessionClient'
import { createEstimatClient } from './estimatClient'

export const estimat = createEstimatClient({ fetchImpl: sessionFetch, getToken: () => auth.getAccessToken() })
