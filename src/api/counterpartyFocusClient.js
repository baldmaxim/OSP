// Внутренний API «Контур.Фокус» карточки контрагента (этап 3): отчёт по карточке и массовый импорт выгрузки XLSX.
// Сессия сотрудника нового портала — cookie, отметку защиты записи (X-OSP-CSRF) ставит sessionFetch (session.js);
// транспорт передаётся извне, как у estimatClient.js. Токенов, ключей API и произвольных адресов здесь нет.
//
// Ошибка — Error с полями: status (0 — ответа сервера не было), network (сеть/обрыв, а не ответ сервера), code (безопасный код
// сервера или null), idle (синтетический 401 режима простоя OSP_IDLE: сети не было, вкладка на паузе — это не «нет доступа»),
// retryAfter (секунды из Retry-After или null), detail (текст проверки запроса 400 — только он, остальные тексты сервера не
// передаются), unavailable (сервис не готов: нет ответа, 502/503/504, старый портал). Отмена по AbortSignal — AbortError.
export const FOCUS_BASE = '/api/counterparty-focus'
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const IDLE_CODE = 'OSP_IDLE'
export const NOT_FOUND_CODE = 'OSP_NOT_FOUND'

const DETAIL_MAX = 300
const RETRY_AFTER_MAX = 3600
const safeCode = (value) => (typeof value === 'string' && /^[a-zA-Z0-9_:-]{1,80}$/.test(value) ? value : null)

export const FOCUS_ERROR_TEXT = {
  OSP_NOT_FOUND: 'Карточка или задание не найдены',
  OSP_FOCUS_UNAVAILABLE: 'Отчёты Контур.Фокуса сейчас недоступны на сервере',
  OSP_SESSION_MISMATCH: 'Сессия изменилась: войдите заново и повторите',
  OSP_IDEMPOTENCY_CONFLICT: 'Этот файл уже отправлялся с другими данными: выберите файл заново',
  OSP_IMPORT_QUOTA: 'Слишком много незавершённых загрузок: дождитесь окончания и повторите',
  OSP_COMMIT_UNCERTAIN: 'Не удалось подтвердить, принят ли файл: проверьте ход загрузки',
  OSP_IMPORT_DISABLED: 'Приём выгрузок сейчас выключен на сервере',
  OSP_READONLY: 'Сайт работает только на чтение',
  OSP_SCHEMA_MISSING: 'Сервер ещё не готов принимать выгрузки',
  OSP_SSO_CHECK_UNAVAILABLE: 'Не удалось проверить доступ в СУ-10: повторите позже',
  OSP_BAD_REQUEST: 'Файл или параметры загрузки не приняты',
  OSP_PAYLOAD_TOO_LARGE: 'Файл больше допустимого размера',
  OSP_UNSUPPORTED_MEDIA_TYPE: 'Нужен файл XLSX',
  OSP_BUSY: 'Сервер занят: повторите через несколько секунд',
  OSP_UNAVAILABLE: 'Сервер временно недоступен',
  OSP_SSO_REAUTH_REQUIRED: 'Доступ через СУ-10 закрыт или истёк: войдите заново и повторите',
  OSP_CSRF: 'Защита запроса не пройдена: обновите страницу, войдите заново и повторите',
  OSP_PASSWORD_CHANGE_REQUIRED: 'Сначала смените временный пароль, затем повторите',
  OSP_ACCOUNT_DISABLED: 'Учётная запись отключена: обратитесь к администратору портала',
  OSP_FORBIDDEN: 'Недостаточно прав',
  OSP_SESSION_REQUIRED: 'Сессия не найдена: войдите заново',
  OSP_AUTH_MODE: 'Вход на портале изменился: обновите страницу и войдите заново',
  OSP_RATE_LIMIT: 'Слишком много запросов: подождите и повторите',
}

function retryAfterOf(res) {
  const raw = res?.headers?.get?.('retry-after')
  if (typeof raw !== 'string' || !/^\d{1,5}$/.test(raw.trim())) return null
  const seconds = Number(raw)
  return seconds >= 1 && seconds <= RETRY_AFTER_MAX ? seconds : null
}

function failure(status, body, res) {
  const code = safeCode(body?.code)
  const idle = status === 401 && code === IDLE_CODE
  const network = status === 0
  const text = FOCUS_ERROR_TEXT[code]
    || (idle ? 'Вкладка простаивает — продолжите работу'
      : network ? 'Не удалось связаться с сервером'
        : status === 401 ? 'Сессия завершилась. Войдите снова'
          : status === 403 ? 'Недостаточно прав'
            : status === 404 ? FOCUS_ERROR_TEXT.OSP_NOT_FOUND
              : status === 429 ? 'Слишком часто — повторите позже'
                : 'Не удалось выполнить операцию «Контур.Фокус»')
  const error = new Error(text)
  error.status = status
  error.code = code
  error.network = network
  error.idle = idle
  error.retryAfter = retryAfterOf(res)
  error.detail = status === 400 && code === 'OSP_BAD_REQUEST' && typeof body?.error === 'string' && body.error.length <= DETAIL_MAX
    ? body.error : null
  error.unavailable = network || [502, 503, 504].includes(status)
    || (status === 404 && !code) || code === 'OSP_FOCUS_UNAVAILABLE'
  return error
}

const abortError = () => new DOMException('Запрос отменён', 'AbortError')
const isAbort = (signal, err) => signal?.aborted || err?.name === 'AbortError'
const part = (value) => encodeURIComponent(String(value))
const query = (values) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  return params.size ? `?${params}` : ''
}
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

export function createCounterpartyFocusClient({ fetchImpl }) {
  async function call(path, { method = 'GET', headers, body, signal } = {}) {
    if (signal?.aborted) throw abortError()
    let res
    try {
      res = await fetchImpl(FOCUS_BASE + path, { method, headers, body, signal, credentials: 'same-origin' })
    } catch (err) {
      if (isAbort(signal, err)) throw err
      throw failure(0, null)
    }
    let data = null
    try { data = await res.json() } catch (err) { if (isAbort(signal, err)) throw err }
    if (signal?.aborted) throw abortError()
    if (!res.ok) throw failure(res.status, data, res)
    if (!plain(data)) {
      const bad = failure(502, null)
      bad.code = 'invalid_response'
      throw bad
    }
    return data
  }

  return {
    // Отчёт карточки: { id, version, state: 'ready' | 'empty' | 'no-inn', report } или, при совпадении version, { id, version, unchanged: true }.
    // texts — вместе с инстанциями и аннотациями дел (у тяжёлого отчёта без него их нет: report.details.caseTextsOmitted).
    getCard: (id, { version, texts, signal } = {}) => call(`/cards/${part(id)}${query({ version, texts: texts ? 1 : null })}`, { signal }),

    // ID карточек, у которых есть отчёт (реестр: число и фильтр «Сверка Контур Фокус») → массив UUID.
    listReady: async ({ signal } = {}) => {
      const { ids } = await call('/cards', { signal })
      if (!Array.isArray(ids)) {
        const bad = failure(502, null)
        bad.code = 'invalid_response'
        throw bad
      }
      return ids
    },

    // Выгрузка XLSX: тело — сам файл (Blob/File/ArrayBuffer), имя — percent-кодировкой UTF-8. expectedUserId — UUID учётки,
    // которой выбран файл: сервер отказывает до чтения тела, если сессия уже другая. → { jobId, status } (202) или
    // { jobId, status, repeated: true } (200, повтор с тем же ключом).
    uploadImport: async (file, { fileName, reportDate, idempotencyKey, expectedUserId, signal } = {}) => {
      if (!file) throw new TypeError('Не выбран файл выгрузки')
      if (!fileName) throw new TypeError('Не указано имя файла')
      if (!expectedUserId) throw new TypeError('Не указан пользователь, выбравший файл')
      const headers = {
        'Content-Type': XLSX_TYPE,
        'X-Focus-File-Name': part(fileName),
        'X-OSP-Expected-User': String(expectedUserId),
      }
      if (reportDate) headers['X-Focus-Report-Date'] = reportDate
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
      return call('/imports', { method: 'POST', headers, body: file, signal })
    },

    // Ход и итог задания; причины пропусков — страницами (skipsAfter — nextAfter прежнего ответа).
    getImport: (jobId, { skipsAfter, skipsLimit, signal } = {}) =>
      call(`/imports/${part(jobId)}${query({ skipsAfter, skipsLimit })}`, { signal }),

    // Поиск принятого задания по ключу повтора (ответ 202 мог потеряться): { jobId } или null, если такого нет.
    findImport: async (idempotencyKey, { signal } = {}) => {
      try {
        return await call(`/imports${query({ idempotencyKey })}`, { signal })
      } catch (err) {
        if (err?.status === 404 && err.code === NOT_FOUND_CODE) return null
        throw err
      }
    },
  }
}
