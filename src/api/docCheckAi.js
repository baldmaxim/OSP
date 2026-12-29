// «ИИ-анализ» заявки ДП/ДС — экземпляр клиента (своя сессия: fetch с отметкой защиты; тело — docCheckAiClient.js).
import { auth } from './auth'
import { sessionFetch } from './sessionClient'
import { createDocCheckAiClient } from './docCheckAiClient'

export const docCheckAi = createDocCheckAiClient({ fetchImpl: sessionFetch, getToken: () => auth.getAccessToken() })
