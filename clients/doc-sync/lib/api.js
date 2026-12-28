// Клиент API выгрузки (ТЗ, раздел 4). Чтение — методы GET и HEAD. Запись — только PUT и только по адресам /analysis/
// («ИИ-анализ» заявки, docs/DOC_CHECK_AI.md, разд. 3): остальное программа по-прежнему лишь читает.
//
//   const api = createApiClient({ baseUrl, getKey, fetchImpl, sleep, ... })
//   api.getMe()                       GET /me
//   api.getIndex({ etag })            GET /index с If-None-Match -> { status: 200, body, etag } | { status: 304 }
//   api.getPackage('request', id)     GET /requests/<id>  -> { status: 200, body } | { status: 404 }
//   api.getPackage('contract', id)    GET /contracts/<id> -> { status: 200, body } | { status: 404 }
//   api.request(method, path, opts)   JSON и HEAD: тело читается целиком, таймаут — на весь ответ
//   api.stream(path, opts)            тело как поток (файлы, этап 6), таймаут — на простой между кусками
//   api.getAnalysisQueue()            GET /analysis/queue без повторов: программа сама спросит через минуту
//   api.putJson(path, body)           PUT /analysis/… с телом JSON
//   api.putBytes(path, bytes, opts)   PUT /analysis/… с байтами файла (opts.headers — имя и тип)
//   Запись повторяется при сетевом сбое, 429 и 503 с теми же паузами; 4xx и прочие 5xx — сразу ошибка. Все методы
//   записи повторяемы по договору: тот же запрос даёт тот же итог. Предел частоты общий с выгрузкой.
//
// api.stream(path, { headers, accept, signal, method }) -> { status, headers, body: ReadableStream }
//   • ключ, User-Agent, redirect: 'error', только GET и HEAD, повторы до получения заголовков — как у request;
//   • `accept` — статусы, которые вернуть как есть (например 200, 206, 404, 409, 410, 416): тело потока вызывающий
//     читает или отменяет сам (body.cancel() закрывает соединение). Прочие статусы разбираются как ошибки;
//   • таймаут заголовков — timeoutMs; таймаут тела — idleTimeoutMs «на простой»: отсчёт идёт, только пока
//     потребитель ждёт следующий кусок, и сбрасывается каждым куском, поэтому долгая, но живая загрузка не
//     обрывается, а зависшая — обрывается ошибкой вида 'timeout' (или 'network' при обрыве). Медленный потребитель
//     таймаут не вызывает. Докачка — забота вызывающего: Range и If-Range передаются в `headers`.
//
// Что делает клиент (ТЗ, п. 4.8 и 5.8):
//   • ключ идёт только в заголовке X-API-Key; в адресе его нет; User-Agent: osp-doc-sync/<версия>;
//   • перенаправления не выполняются (redirect: 'error'): ключ не уходит на другой адрес; ответ-перенаправление —
//     ошибка вида 'redirect' без повтора;
//   • остановка опроса (ApiAuthError) — только 401 и 403 с ТЕЛОМ ПОРТАЛА (JSON со строкой `error`), у которого `code`
//     отсутствует или начинается с OSP_API_KEY_ (ТЗ, п. 4.8: OSP_API_KEY_MISSING|INVALID|REVOKED|EXPIRED|REMOVED для 401,
//     OSP_API_KEY_SCOPE для 403): точный перечень кодов клиент не навязывает, чтобы новый код сервера не оставил
//     отозванный ключ без остановки. Ответ прокси или nginx (тело не JSON или без строки `error`) и JSON портала с
//     чужим кодом (например OSP_RATE_LIMIT) — ошибка вида 'unexpected': цикл неполный, следующий цикл повторит, опрос не
//     останавливается. Сервер обязан отдавать для отказов по ключу тело { error, code } (требование к этапу 3 ТЗ);
//   • 429 — пауза по Retry-After, без него 10 с с нарастанием; 503 — так же; 500/502/504 и сетевые сбои (обрыв,
//     таймаут, отказ соединения) — повтор с нарастающей паузой 2, 4, 8… секунд. После исчерпания попыток — ApiError
//     вида 'rate_limit', 'unavailable', 'server' или 'network' (цикл на этом завершается, следующий доведёт);
//   • Retry-After больше maxWaitMs (5 минут) внутри клиента не ждут: сразу ApiError 'rate_limit' или 'unavailable'
//     с retryAfterMs; цикл завершается, а runner откладывает следующий цикл не меньше чем на retryAfterMs. Срок свыше
//     часа режется до часа (MAX_RETRY_AFTER_MS);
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
    this.documentIds = extra.documentIds ?? null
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

// Отказ по ключу (ТЗ, п. 4.8): ответ портала (JSON со строкой `error`), у которого `code` не задан или принадлежит семье
// OSP_API_KEY_*. Прочие 401 и 403 — прокси, nginx или чужая ошибка: опрос не останавливают.
export const AUTH_CODE_PREFIX = 'OSP_API_KEY_'
export const isKeyDenial = (status, info) => (status === 401 || status === 403) && info.portal && (!info.code || info.code.startsWith(AUTH_CODE_PREFIX))

// Retry-After не ждут дольше часа: больший срок режется (иначе пауза вышла бы за предел таймера).
export const MAX_RETRY_AFTER_MS = 3_600_000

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
// Без точек в адресе: `..` при разборе URL увёл бы запись из раздела.
const ANALYSIS_WRITE_RE = /^\/analysis(?:\/[A-Za-z0-9-]+)+$/
// Отправка файла до 25 МиБ по медленному каналу не укладывается в обычный предел ответа.
const UPLOAD_TIMEOUT_MS = 10 * 60_000
const STATUS_TEXT = { 400: 'неверный запрос', 401: 'ключ не принят', 403: 'доступ запрещён', 404: 'не найдено', 429: 'превышен предел запросов', 500: 'ошибка сервера', 502: 'шлюз не ответил', 503: 'сервис недоступен', 504: 'шлюз не дождался ответа' }

export function createApiClient({
  baseUrl,
  getKey,
  userAgent = USER_AGENT,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  timeoutMs = 60_000,
  idleTimeoutMs = 60_000,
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

  // Один запрос без повторов. Режимы тела: 'json' и 'none' читают ответ целиком под одним таймаутом timeoutMs;
  // 'stream' ждёт только заголовки (timeoutMs), а тело отдаёт потоком с таймаутом на простой. Для 'stream' ответ с
  // неподходящим статусом (не из accept) читается целиком как ошибка.
  async function once(method, pathname, headers, signal, mode, accept, { body, limitMs = timeoutMs } = {}) {
    const ac = new AbortController()
    let timer = setTimeout(() => ac.abort(), limitMs)
    const joined = signal ? AbortSignal.any([ac.signal, signal]) : ac.signal
    const classify = (err) => {
      if (signal?.aborted) return new AbortedError()
      if (ac.signal.aborted) return new ApiError('timeout', `Сервер не ответил за ${Math.round(limitMs / 1000)} с`)
      const cause = err?.cause
      if (/redirect/i.test(String(cause?.message ?? err?.message))) {
        return new ApiError('redirect', 'Сервер ответил перенаправлением. Ключ на другой адрес не отправляется — проверьте адрес API в настройках')
      }
      const reason = cause?.code || cause?.message || err?.message || 'неизвестная ошибка'
      return new ApiError('network', `Сетевая ошибка: ${redact(reason)}`)
    }
    try {
      const res = await fetchImpl(base + pathname, { method, headers, redirect: 'error', signal: joined, ...(body === undefined ? {} : { body }) })
      if (mode === 'stream' && accept.includes(res.status) && res.body) {
        clearTimeout(timer)
        timer = null
        return { status: res.status, headers: res.headers, stream: idleStream(res.body, ac, signal) }
      }
      const text = mode === 'none' ? (await res.arrayBuffer(), '') : await res.text()
      return { status: res.status, headers: res.headers, text }
    } catch (err) {
      throw classify(err)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  // Поток тела с таймаутом на простой: таймер идёт, только пока читателю нужен следующий кусок.
  function idleStream(body, ac, signal) {
    const reader = body.getReader()
    return new ReadableStream({
      async pull(controller) {
        const timer = setTimeout(() => ac.abort(), idleTimeoutMs)
        try {
          const { done, value } = await reader.read()
          if (done) controller.close()
          else controller.enqueue(value)
        } catch (err) {
          if (signal?.aborted) controller.error(new AbortedError())
          else if (ac.signal.aborted) controller.error(new ApiError('timeout', `Сервер не присылал данные ${Math.round(idleTimeoutMs / 1000)} с`))
          else controller.error(new ApiError('network', `Сетевая ошибка: ${redact(err?.cause?.code || err?.message || 'обрыв при чтении')}`))
        } finally {
          clearTimeout(timer)
        }
      },
      cancel(reason) {
        ac.abort()
        return reader.cancel(reason).catch(() => {})
      },
    })
  }

  const errorInfo = (text) => {
    try {
      const parsed = JSON.parse(text)
      return {
        portal: typeof parsed?.error === 'string',
        serverMessage: typeof parsed?.error === 'string' ? redact(parsed.error).slice(0, 500) : null,
        code: typeof parsed?.code === 'string' ? parsed.code.slice(0, 80) : null,
        // Отказ записи результата анализа называет документы, которых у заявки больше нет.
        documentIds: Array.isArray(parsed?.documentIds) ? parsed.documentIds.filter((id) => UUID_RE.test(String(id))) : null,
      }
    } catch {
      return { portal: false, serverMessage: null, code: null }
    }
  }

  const waitFor = (kind, failures, retryAfterMs) => {
    if (kind === 'rate_limit' || kind === 'unavailable') {
      if (retryAfterMs !== null) return Math.max(retryAfterMs, 1000)
      return Math.min(10_000 * 2 ** (failures - 1), 120_000)
    }
    return Math.min(2000 * 2 ** (failures - 1), 60_000)
  }

  // Общий вызов с повторами до получения ответа. accept — статусы, которые вернуть вызывающему как есть.
  // mode: 'json' (по умолчанию), 'none' (HEAD и ответы без тела) или 'stream'.
  async function exchange(method, pathname, { headers = {}, accept = [200], mode = 'json', signal, body, attempts = maxAttempts, limitMs } = {}) {
    const write = method === 'PUT' && ANALYSIS_WRITE_RE.test(pathname)
    if (method !== 'GET' && method !== 'HEAD' && !write) throw new ApiError('config', `Метод ${method} не разрешён: API выгрузки только читает`)
    if (pathname.includes('?') || /key=/i.test(pathname)) throw new ApiError('config', 'Ключ и параметры в адресе не передаются')
    const key = getKey()
    if (typeof key !== 'string' || !HEADER_VALUE_RE.test(key)) throw new ApiAuthError('Ключ API не задан или содержит недопустимые знаки — задайте ключ заново (set-key)', { status: null })
    const allHeaders = { accept: mode === 'stream' ? '*/*' : 'application/json', 'user-agent': userAgent, 'x-api-key': key, ...headers }
    let failures = 0
    for (;;) {
      throwIfAborted(signal)
      await throttle(signal)
      let transient = null
      try {
        const res = await once(method, pathname, allHeaders, signal, method === 'HEAD' && mode === 'json' ? 'none' : mode, accept, { body, limitMs })
        const { status } = res
        if (accept.includes(status)) return finish(res, mode, method)
        const info = errorInfo(res.text)
        const extra = { status, code: info.code, serverMessage: info.serverMessage, documentIds: info.documentIds }
        const codeText = info.code ? `, ${info.code}` : ''
        if (isKeyDenial(status, info)) {
          throw new ApiAuthError(info.serverMessage || `Ключ API не принят порталом (HTTP ${status}${codeText})`, extra)
        }
        if (status === 429 || status === 503) {
          const parsedRetry = parseRetryAfter(res.headers.get('retry-after'), now())
          const retryAfterMs = parsedRetry === null ? null : Math.min(parsedRetry, MAX_RETRY_AFTER_MS)
          transient = new ApiError(status === 429 ? 'rate_limit' : 'unavailable', `${STATUS_TEXT[status]} (HTTP ${status}${codeText})`, { ...extra, retryAfterMs })
          // Просят ждать дольше предела: внутри клиента не ждём, цикл завершится, runner отложит следующий.
          if (retryAfterMs !== null && retryAfterMs > maxWaitMs) {
            transient.attempts = failures + 1
            throw transient
          }
        } else if (status >= 500) {
          transient = new ApiError('server', `${STATUS_TEXT[status] || 'ошибка сервера'} (HTTP ${status}${codeText})`, extra)
        } else if (status === 404) {
          throw new ApiError('not_found', `Не найдено (HTTP 404${codeText})`, extra)
        } else if (status === 400) {
          throw new ApiError('bad_request', `Неверный запрос (HTTP 400${codeText}): ${info.serverMessage || 'ошибка программы'}`, extra)
        } else {
          // В том числе 401 и 403 без кода ключа: так отвечают прокси и nginx, это не отказ в доступе ключу.
          throw new ApiError('unexpected', `Неожиданный ответ сервера (HTTP ${status}${codeText})`, extra)
        }
      } catch (err) {
        if (!(err instanceof ApiError) || !TRANSIENT_KINDS.has(err.kind) || err === transient && err.attempts) throw err
        transient = err
      }
      failures++
      // Запись при прочих 5xx не повторяется: что стало с ней на сервере, выяснит следующий обход программы.
      if (failures >= attempts || (write && transient.kind === 'server')) {
        transient.attempts = failures
        throw transient
      }
      const waitMs = waitFor(transient.kind, failures, transient.retryAfterMs)
      onRetry({ kind: transient.kind, status: transient.status, code: transient.code, attempt: failures, waitMs, path: pathname })
      await sleep(waitMs, signal)
    }
  }

  function finish(res, mode, method) {
    if (mode === 'stream') return { status: res.status, headers: res.headers, body: res.stream ?? null }
    const result = { status: res.status, headers: res.headers, body: null }
    if (mode !== 'json' || method === 'HEAD' || !res.text) return result
    if (res.status >= 200 && res.status < 300) {
      try {
        result.body = JSON.parse(res.text)
      } catch {
        throw new CorruptBodyError('Ответ сервера не является корректным JSON', { status: res.status })
      }
    }
    return result
  }

  // JSON и HEAD: тело читается целиком. as: 'none' — не читать тело.
  const request = (method, pathname, { headers, accept, as = 'json', signal } = {}) => exchange(method, pathname, { headers, accept, mode: as === 'none' ? 'none' : 'json', signal })
  // Файлы: тело потоком. Возвращает { status, headers, body: ReadableStream | null }.
  const stream = (pathname, { headers, accept = [200], signal, method = 'GET' } = {}) => exchange(method, pathname, { headers, accept, mode: 'stream', signal })

  const put = (pathname, { headers, body, signal, limitMs }) => {
    if (!ANALYSIS_WRITE_RE.test(pathname)) return Promise.reject(new ApiError('config', 'Запись разрешена только по адресам /analysis/'))
    return exchange('PUT', pathname, { headers, body, signal, limitMs, accept: [200, 201] })
  }

  const idPath = (prefix, id) => {
    if (!UUID_RE.test(String(id))) throw new ApiError('config', 'ID должен быть UUID в нижнем регистре')
    return `${prefix}/${id}`
  }

  return {
    request,
    stream,
    async getAnalysisQueue({ signal } = {}) {
      return (await exchange('GET', '/analysis/queue', { signal, attempts: 1 })).body
    },
    putJson: (pathname, data, { signal } = {}) => put(pathname, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal }),
    putBytes: (pathname, bytes, { headers = {}, signal } = {}) => put(pathname, { headers, body: bytes, signal, limitMs: UPLOAD_TIMEOUT_MS }),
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
