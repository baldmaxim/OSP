// «Контур.Фокус» карточки контрагента — запросы к своему серверу: сессия сотрудника в cookie, отметка защиты записи — sessionFetch.
// Транспорт и разбор ответов — counterpartyFocusClient.js (чистый модуль, подменяется на стенде tests/tender).
import { sessionFetch } from './sessionClient'
import { createCounterpartyFocusClient } from './counterpartyFocusClient'
import { isSessionAuth } from './authMode'

export const counterpartyFocus = createCounterpartyFocusClient({ fetchImpl: sessionFetch })

// Отчёты и импорт «Контур.Фокуса» есть только на новом портале: вход — своя сессия в cookie (пароль ОСП или СУ-10,
// src/api/authMode.js). Адаптер Bearer не передаёт, а в браузере со входом Supabase маршрутов нет — сервер ответил бы
// 401 или 503, поэтому вкладка там отчёт не запрашивает, а диалог импорта не предлагает (шаг C2: тот же признак).
export const counterpartyFocusAvailable = () => isSessionAuth()
