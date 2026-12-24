// «.md» к PDF заявки ДП/ДС — экземпляр клиента (своя сессия: fetch с отметкой защиты; тело — docCheckMdClient.js).
import { auth } from './auth'
import { sessionFetch } from './sessionClient'
import { createDocCheckMdClient } from './docCheckMdClient'

export const docCheckMd = createDocCheckMdClient({ fetchImpl: sessionFetch, getToken: () => auth.getAccessToken() })
