// Клиент API выгрузки (ТЗ, раздел 4). Только чтение: методы GET и HEAD.
//
//   const api = createApiClient({ baseUrl, getKey, fetchImpl, sleep, ... })
//   api.getMe()                       GET /me
//   api.getIndex({ etag })            GET /index с If-None-Match -> { status: 200, body, etag } | { status: 304 }
//   api.getPackage('request', id)     GET /requests/<id>  -> { status: 200, body } | { status: 404 }
//   api.getPackage('contract', id)    GET /contracts/<id> -> { status: 200, body } | { status: 404 }
//   api.request(method, path, opts)   общий вызов; на нём этап 6 строит файлы (HEAD /files/<id>, Range)
//
// Что делает клиент (ТЗ, п. 4.8 и 5.8):
//   • ключ идёт только в заголовке X-API-Key; в адресе его нет; User-Agent: osp-doc-sync/<версия>;
//   • перенаправления не выполняются (redirect: 'error'): ключ не уходит на другой адрес; ответ-перенаправление —
//     ошибка вида 'redirect' без повтора;
//   • 401 и 403 — ApiAuthError: опрос нужно остановить, текст `error` сервера показать пользователю;
//   • 429 — пауза по Retry-After, без него 10 с с нарастанием; 503 — так же; 500/502/504 и сетевые сбои (обрыв,
//     таймаут, отказ соединения) — повтор с нарастающей паузой 2, 4, 8… секунд. После исчерпания попыток — ApiError
//     вида 'rate_limit', 'unavailable', 'server' или 'network' (цикл на этом завершается, следующий доведёт);
//   • статусы из `accept` вызывающий разбирает сам: 304 и 404 для пакетов, а в этапе 6 — 206, 409, 410, 416;
//   • тело, которое не разобралось как JSON, — CorruptBodyError (повтор и счёт попыток — в цикле);
//   • пауза внедряемая: тесты не ждут по-настоящему;
//   • необязательный предел частоты `maxPerMinute` (по умолчанию 240 из 300 в минуту, ТЗ, п. 4.8), чтобы первая
//     выгрузка не упиралась в 429.
// Ключ в текстах ошибок и журнале не появляется: сообщения проходят через redact.
import { USER_AGENT } from './version.js'
import { AbortedError, UUID_RE, sleep as defaultSleep, throwIfAborted } from './util.js'

export class ApiError extends Error {
  constructor(kind, message, extra = {}) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = extra.status ?? null
    this.code = extra.code ?? null
    this.serverMessage = extra.serverMessage ?? null
    this.retryAfterMs = extra.retryAfterMs ?? null
    this.attempts = extra.attempts ?? null
  }
}

// 401 и 403: ключ не принят. Опрос останавливается (ТЗ, п. 4.8).
export class ApiAuthError extends ApiError {
  constructor(message, extra) {
    super('auth', message, extra)
    this.name = 'ApiAuthError'
  }
}

// Ответ получен, но тело не JSON или не то, что обещано (ТЗ, п. 5.3, шаг 3): цикл повторит запрос.
export class CorruptBodyError extends ApiError {
  constructor(message, extra) {
    super('corrupt', message, extra)
    this.name = 'CorruptBodyError'
  }
}

// Только те виды ошибок, которые можно повторять позже.
export const TRANSIENT_KINDS = new Set(['network', 'timeout', 'rate_limit', 'unavailable', 'server'])

export function parseRetryAfter(value, nowMs) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (/^\d+$/.test(text)) return Number(text) * 1000
  const at = Date.parse(text)
  if (Number.isNaN(at)) return null
  return Math.max(0, at - nowMs)
}

const HEADER_VALUE_RE = /^[\x21-\x7e]+$/
const STATUS_TEXT = { 400: 'неверный запрос', 401: 'ключ не принят', 403: 'доступ запрещён', 404: 'не найдено', 429: 'превышен предел запросов', 500: 'ошибка сервера', 502: 'шлюз не ответил', 503: 'сервис недоступен', 504: 'шлюз не дождался ответа' }

export function createApiClient({
  baseUrl,
  getKey,
  userAgent = USER_AGENT,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  timeoutMs = 60_000,
  maxAttempts = 6,
  maxWaitMs = 300_000,
  maxPerMinute = 240,
  onRetry = () => {},
} = {}) {
  if (!baseUrl) throw new ApiError('config', 'Не указан адрес API')
  if (typeof getKey !== 'function') throw new ApiError('config', 'Не указан источник ключа')
  const base = String(baseUrl).replace(/\/+$/, '')
  const stamps = []

  // Ключ нигде не сохраняется: берётся на время запроса.
  const redact = (text) => {
    const key = getKey()
    let out = String(text ?? '')
    if (key) out = out.split(key).join('***')
    return out
  }

  async function throttle(signal) {
    if (!maxPerMinute) return
    for (;;) {
      const t = now()
      while (stamps.length && t - stamps[0] >= 60_000) stamps.shift()
      if (stamps.length < maxPerMinute) {
        stamps.push(t)
        return
      }
      await sleep(Math.max(50, stamps[0] + 60_000 - t), signal)
    }
  }

  // Один запрос без повторов. Возвращает ответ с прочитанным телом либо бросает ApiError (транзитные — с признаком).
  async function once(method, pathname, headers, signal, readBody) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const joined = signal ? AbortSignal.any([ac.signal, signal]) : ac.signal
    try {
      const res = await fetchImpl(base + pathname, { method, headers, redirect: 'error', signal: joined })
      const text = readBody ? await res.text() : (await res.arrayBuffer(), '')
      return { status: res.status, headers: res.headers, text }
    } catch (err) {
      if (signal?.aborted) throw new AbortedError()
      if (ac.signal.aborted) throw new ApiError('timeout', `Сервер не ответил за ${Math.round(timeoutMs / 1000)} с`)
      const cause = err?.cause
      if (/redirect/i.test(String(cause?.message ?? err?.message))) {
        throw new ApiError('redirect', 'Сервер ответил перенаправлением. Ключ на другой адрес не отправляется — проверьте адрес API в настройках')
      }
      const reason = cause?.code || cause?.message || err?.message || 'неизвестная ошибка'
      throw new ApiError('network', `Сетевая ошибка: ${redact(reason)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  const errorInfo = (text) => {
    try {
      const parsed = JSON.parse(text)
      return {
        serverMessage: typeof parsed?.error === 'string' ? redact(parsed.error).slice(0, 500) : null,
        code: typeof parsed?.code === 'string' ? parsed.code.slice(0, 80) : null,
      }
    } catch {
      return { serverMessage: null, code: null }
    }
  }

  const waitFor = (kind, failures, retryAfterMs) => {
    if (kind === 'rate_limit' || kind === 'unavailable') {
      if (retryAfterMs !== null) return Math.min(Math.max(retryAfterMs, 1000), maxWaitMs)
      return Math.min(10_000 * 2 ** (failures - 1), 120_000)
    }
    return Math.min(2000 * 2 ** (failures - 1), 60_000)
  }

  // Общий вызов. accept — статусы, которые вернуть вызывающему как есть. as: 'json' (по умолчанию) или 'none'
  // (HEAD и ответы без тела).
  async function request(method, pathname, { headers = {}, accept = [200], as = 'json', signal } = {}) {
    if (method !== 'GET' && method !== 'HEAD') throw new ApiError('config', `Метод ${method} не разрешён: API выгрузки только читает`)
    if (pathname.includes('?') || /key=/i.test(pathname)) throw new ApiError('config', 'Ключ и параметры в адресе не передаются')
    const key = getKey()
    if (typeof key !== 'string' || !HEADER_VALUE_RE.test(key)) throw new ApiAuthError('Ключ API не задан или содержит недопустимые знаки — задайте ключ заново (set-key)', { status: null })
    const allHeaders = { accept: 'application/json', 'user-agent': userAgent, 'x-api-key': key, ...headers }
    let failures = 0
    for (;;) {
      throwIfAborted(signal)
      await throttle(signal)
      let transient = null
      try {
        const res = await once(method, pathname, allHeaders, signal, as === 'json' && method !== 'HEAD')
        const { status } = res
        if (accept.includes(status)) return finish(res, as, method)
        const info = errorInfo(res.text)
        const extra = { status, code: info.code, serverMessage: info.serverMessage }
        if (status === 401 || status === 403) {
          throw new ApiAuthError(info.serverMessage || `Ключ API не принят порталом (HTTP ${status}${info.code ? `, ${info.code}` : ''})`, extra)
        }
        if (status === 429 || status === 503) {
          transient = new ApiError(status === 429 ? 'rate_limit' : 'unavailable', `${STATUS_TEXT[status]} (HTTP ${status}${info.code ? `, ${info.code}` : ''})`, {
            ...extra, retryAfterMs: parseRetryAfter(res.headers.get('retry-after'), now()),
          })
        } else if (status >= 500) {
          transient = new ApiError('server', `${STATUS_TEXT[status] || 'ошибка сервера'} (HTTP ${status}${info.code ? `, ${info.code}` : ''})`, extra)
        } else if (status === 404) {
          throw new ApiError('not_found', `Не найдено (HTTP 404${info.code ? `, ${info.code}` : ''})`, extra)
        } else if (status === 400) {
          throw new ApiError('bad_request', `Неверный запрос (HTTP 400${info.code ? `, ${info.code}` : ''}): ${info.serverMessage || 'ошибка программы'}`, extra)
        } else {
          throw new ApiError('unexpected', `Неожиданный ответ сервера (HTTP ${status}${info.code ? `, ${info.code}` : ''})`, extra)
        }
      } catch (err) {
        if (!(err instanceof ApiError) || !TRANSIENT_KINDS.has(err.kind)) throw err
        transient = err
      }
      failures++
      if (failures >= maxAttempts) {
        transient.attempts = failures
        throw transient
      }
      const waitMs = waitFor(transient.kind, failures, transient.retryAfterMs)
      onRetry({ kind: transient.kind, status: transient.status, code: transient.code, attempt: failures, waitMs, path: pathname })
      await sleep(waitMs, signal)
    }
  }

  function finish(res, as, method) {
    const result = { status: res.status, headers: res.headers, body: null }
    if (as !== 'json' || method === 'HEAD' || !res.text) return result
    if (res.status >= 200 && res.status < 300) {
      try {
        result.body = JSON.parse(res.text)
      } catch {
        throw new CorruptBodyError('Ответ сервера не является корректным JSON', { status: res.status })
      }
    }
    return result
  }

  const idPath = (prefix, id) => {
    if (!UUID_RE.test(String(id))) throw new ApiError('config', 'ID должен быть UUID в нижнем регистре')
    return `${prefix}/${id}`
  }

  return {
    request,
    async getMe({ signal } = {}) {
      return (await request('GET', '/me', { signal })).body
    },
    async getIndex({ etag = null, signal } = {}) {
      const res = await request('GET', '/index', { headers: etag ? { 'if-none-match': etag } : {}, accept: [200, 304], signal })
      if (res.status === 304) {
        if (!etag) throw new ApiError('unexpected', 'Сервер ответил 304 на запрос без If-None-Match')
        return { status: 304 }
      }
      return { status: 200, body: res.body, etag: res.headers.get('etag') }
    },
    async getPackage(kind, id, { signal } = {}) {
      const route = kind === 'request' ? '/requests' : kind === 'contract' ? '/contracts' : null
      if (!route) throw new ApiError('config', `Неизвестный вид пакета: ${kind}`)
      const res = await request('GET', idPath(route, id), { accept: [200, 404], signal })
      return res.status === 404 ? { status: 404 } : { status: 200, body: res.body }
    },
  }
}
