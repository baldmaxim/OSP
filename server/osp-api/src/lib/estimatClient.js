// HTTP-клиент внешнего API EstiMat (v1): ключ и чтение. Всё, что знает о протоколе (какие пути и какие поля), — в estimatApi.js.
//
//   const client = createEstimatClient({ baseUrl, hosts, token })
//   await client.get('/projects', { query }, { signal })      // → { status: 200, data, etag, contractSha256 }
//   await client.get('/openapi.json', { ifNoneMatch: etag })  // → { status: 304, data: null, etag } — документ не менялся
//   await client.getBinary(`/vors/${id}/book`, { query })    // → { status: 200, bytes, contentType, contentToken, contractSha256 }
//
// Что гарантирует (tests/osp-api/estimat-client.test.mjs):
//   • в EstiMat ничего не пишется: у клиента есть только GET, другого метода нет ни в одном пути кода;
//   • адрес строится только из базового адреса, префикса /api/external/v1 и известного пути (буквы, цифры, дефис; в конце —
//     необязательное «.json»); хост проверяется точным сравнением по списку (ESTIMAT_HOSTS), схема — https (http и любой
//     порт — только к этой же машине и только при allowLoopback, для тестов), без учётки, пути, параметров и нестандартного
//     порта; перенаправления запрещены (redirect: 'error'), поэтому ключ не уйдёт на чужой адрес;
//   • ключ живёт только в памяти и в заголовке Authorization; ни он, ни его секретная часть не попадают ни в тексты
//     ошибок, ни в журнал (redact на каждом выходе);
//   • у каждой попытки предел времени, у ответа — предел размера (до разбора, по мере чтения);
//   • собственный ограничитель частоты: не больше ratePerMinute чтений в минуту (по умолчанию 200 при лимите EstiMat 300),
//     с небольшим запасом подряд (burst); повторы тоже проходят через него;
//   • повторы — только когда их разрешает EstiMat:
//       429 — ожидание Retry-After (или recovery.retryAfterSec), не короче retryAfterMinMs и не дольше retryAfterMaxMs;
//       recovery.strategy retry_new_key | retry_same_key (у чтения это одно и то же: ключа идемпотентности у GET нет) —
//         повтор после паузы, не больше recovery.maxAttempts попыток всего и не больше retries повторов;
//       fix_input, reread_then_retry, escalate_to_human, none — сразу отказ (повтор того же запроса не поможет);
//       5xx без тела ошибки EstiMat (прокси, обрыв) и обрыв связи — ограниченные повторы с задержкой;
//       401, 403, 404 и перенаправление — без повтора.
// Ошибка — EstimatError с кодом:
//   not_configured | auth (401) | scope (403, missing — каких прав нет) | not_found (404) | invalid_cursor (400, курсор не к этому
//   набору фильтров) | rejected (прочие отказы EstiMat: fix_input, escalate_to_human, reread_then_retry) | rate_limited |
//   http (5xx, обрыв, перенаправление) | timeout | too_large | invalid (ответ не той формы, запрос не разрешён) | aborted.
// У ошибки ответа EstiMat есть status, apiError (машинный код EstiMat), failureClass, strategy и requestId (сопоставление
// с журналом EstiMat; не секрет). Текст message — свой, текст сервера в него не попадает.
export const ESTIMAT_DEFAULT_URL = 'https://api.estimat.su10.ru'
export const ESTIMAT_API_PREFIX = '/api/external/v1'
export const ESTIMAT_CLIENT_DEFAULTS = Object.freeze({
  timeoutMs: 30_000,
  // Страница состава сметы — до 100 строк с материалами; предел — защита памяти службы, не удобство.
  maxBytes: 16 * 1024 * 1024,
  // Тело ответа-ошибки читается только ради кода и recovery.
  errorBytes: 16 * 1024,
  retries: 3,
  backoffMs: [500, 1_500, 4_000],
  maxRateRetries: 10,
  retryAfterMinMs: 1_000,
  retryAfterMaxMs: 120_000,
  defaultRetryAfterMs: 2_000,
  ratePerMinute: 200,
  burst: 10,
})
// Тип книги Excel (ответ getVorBook): клиент просит его вместе с JSON — отказы EstiMat приходят в JSON.
export const ESTIMAT_XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Стратегии recovery, при которых EstiMat сам советует повторить запрос.
export const ESTIMAT_RETRY_STRATEGIES = Object.freeze(['retry_new_key', 'retry_same_key'])

// Путь после префикса: сегменты из букв, цифр и дефиса; «..», «%», «?» и «//» невозможны по построению.
const PATH_RE = /^(?:\/[A-Za-z0-9-]{1,64}){1,8}(?:\.json)?$/
const QUERY_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,39}$/
const QUERY_VALUE_MAX = 2048
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])
// Ключ EstiMat — estm_<prefix>.<secret>; формат не навязываем (EstiMat вправе его сменить), но заголовок должен быть чистым.
export const ESTIMAT_TOKEN_RE = /^[\x21-\x7e]{16,512}$/
const HEADER_VALUE_RE = /^[\x21-\x7e]{1,200}$/

export class EstimatError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'EstimatError'
    this.code = code
    if (extra.reason === 'content_changed') this.reason = extra.reason
    for (const key of ['status', 'apiError', 'failureClass', 'strategy', 'requestId', 'missing', 'contentToken', 'retryAfterMs', 'limitBytes']) {
      if (extra[key] !== undefined) this[key] = extra[key]
    }
  }
}

// Убирает из текста значения секретов (на случай, если они попали в ответ сервера или в текст сбоя сети).
export function redact(text, secrets) {
  let out = String(text ?? '')
  for (const s of secrets) if (s && String(s).length >= 3) out = out.split(String(s)).join('***')
  return out
}

// Секреты ключа: весь ключ и его секретная часть после точки (сервер мог вернуть только её).
export function tokenSecrets(token) {
  const t = String(token || '')
  if (!t) return []
  const dot = t.indexOf('.')
  return dot > 0 && t.length - dot > 8 ? [t, t.slice(dot + 1)] : [t]
}

// Адрес EstiMat из настройки: только origin. Хост — из списка (точное сравнение), по умолчанию — хост самого адреса.
export function estimatBaseUrl(raw, { hosts = [], allowLoopback = false } = {}) {
  let u
  try { u = new URL(String(raw || '')) } catch { throw new Error('ESTIMAT_BASE_URL: адрес не разобран') }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const loopback = allowLoopback && LOOPBACK.has(host)
  if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) throw new Error('ESTIMAT_BASE_URL: только https://')
  const list = (hosts || []).map((h) => String(h).trim().toLowerCase()).filter(Boolean)
  if (!(list.length ? list : [host]).includes(host)) throw new Error('ESTIMAT_BASE_URL: адрес не из списка ESTIMAT_HOSTS')
  if (u.username || u.password) throw new Error('ESTIMAT_BASE_URL: учётка в адресе не допускается')
  if (u.search || u.hash || (u.pathname && u.pathname !== '/')) {
    throw new Error(`ESTIMAT_BASE_URL: только адрес сервера, без пути и параметров (префикс ${ESTIMAT_API_PREFIX} клиент добавляет сам)`)
  }
  if (u.port && !loopback) throw new Error('ESTIMAT_BASE_URL: нестандартный порт не допускается')
  return { origin: u.origin, host, hosts: list.length ? list : [host] }
}

function abortedError(signal) {
  const err = new EstimatError('aborted', 'EstiMat: запрос отменён')
  err.reason = signal?.reason
  return err
}

// Ожидание, которое отменяется вместе с запросом.
export function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortedError(signal)); return }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, Math.max(0, ms))
    const onAbort = () => { clearTimeout(timer); reject(abortedError(signal)) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Retry-After: целые секунды или дата HTTP; нет или непонятно — запасное значение; не короче minMs и не дольше maxMs.
export function parseRetryAfter(value, { now = Date.now(), minMs = 0, maxMs, defaultMs }) {
  const v = String(value ?? '').trim()
  let ms = null
  if (/^\d{1,9}$/.test(v)) ms = Number(v) * 1000
  else if (/[A-Za-z]/.test(v)) {
    const at = Date.parse(v)
    if (Number.isFinite(at)) ms = at - now
  }
  if (ms === null || !Number.isFinite(ms)) ms = defaultMs
  return Math.min(Math.max(0, ms, Math.min(minMs, maxMs)), maxMs)
}

// Ограничитель частоты: «ведро» на burst запросов, пополняется ratePerMinute в минуту. Запросы встают в очередь по одному,
// поэтому параллельные вызовы не обгоняют друг друга. После ожидания запрос проходит, даже если таймер сработал чуть раньше.
export function createRateLimiter({ ratePerMinute = ESTIMAT_CLIENT_DEFAULTS.ratePerMinute, burst = ESTIMAT_CLIENT_DEFAULTS.burst, now = Date.now, sleep = sleepAbortable } = {}) {
  const perMs = Number(ratePerMinute) > 0 ? Number(ratePerMinute) / 60_000 : ESTIMAT_CLIENT_DEFAULTS.ratePerMinute / 60_000
  const cap = Number.isInteger(burst) && burst >= 1 ? burst : ESTIMAT_CLIENT_DEFAULTS.burst
  let tokens = cap
  let last = now()
  const queue = []
  let running = false
  const deferredUntil = { read: 0, search: 0 }
  const refill = () => {
    const t = now()
    tokens = Math.min(cap, tokens + Math.max(0, t - last) * perMs)
    last = t
  }
  const blocked = bucket => deferredUntil[bucket] > now()
  async function waitDeferred(bucket, signal) {
    // Корзины EstiMat независимы. Отсрочка search не занимает общую FIFO
    // pacing-очередь и не блокирует, например, запрос объекта из read.
    while (blocked(bucket)) {
      await sleep(Math.min(2_147_483_647, deferredUntil[bucket] - now()), signal)
      if (signal?.aborted) throw abortedError(signal)
    }
  }
  async function pump() {
    if (running) return
    running = true
    try {
      while (queue.length) {
        const entry = queue.shift()
        const { signal, bucket } = entry
        try {
          if (signal?.aborted) throw abortedError(signal)
          if (blocked(bucket)) { entry.resolve(false); continue }
          refill()
          if (tokens < 1) {
            await sleep(Math.ceil((1 - tokens) / perMs), signal)
            if (signal?.aborted) throw abortedError(signal)
            refill()
            // Отказ мог прийти, пока этот вызов ждал токен. Выводим его из
            // общей очереди без расходования токена; другие корзины идут дальше.
            if (blocked(bucket)) { entry.resolve(false); continue }
            tokens = Math.max(tokens, 1)
          }
          tokens -= 1
          entry.resolve(true)
        } catch (err) {
          entry.reject(err)
        } finally {
          signal?.removeEventListener('abort', entry.abort)
        }
      }
    } finally { running = false }
  }
  function pace(signal, bucket) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(abortedError(signal)); return }
      const entry = { signal, bucket, resolve, reject, abort: () => {
        const i = queue.indexOf(entry)
        if (i >= 0) queue.splice(i, 1)
        reject(abortedError(signal))
      } }
      signal?.addEventListener('abort', entry.abort, { once: true })
      queue.push(entry)
      void pump()
    })
  }
  return {
    isDeferred: blocked,
    defer(ms, bucket = 'search') {
      if (Object.hasOwn(deferredUntil, bucket) && Number.isSafeInteger(ms) && ms > 0) {
        deferredUntil[bucket] = Math.max(deferredUntil[bucket], now() + ms)
      }
    },
    async take(signal, bucket = 'read') {
      // Повторяем вход в pacing только если отсрочка появилась уже в очереди.
      // Ожидающий отсрочки не держит ни токен, ни голову очереди.
      if (!Object.hasOwn(deferredUntil, bucket)) throw new EstimatError('invalid', 'Неизвестная корзина EstiMat')
      for (;;) {
        if (signal?.aborted) throw abortedError(signal)
        if (blocked(bucket)) await waitDeferred(bucket, signal)
        if (await pace(signal, bucket) && !blocked(bucket)) return
      }
    },
  }
}

const msOr = (v, fallback) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback)
const intOr = (v, fallback, min = 0) => (Number.isInteger(v) && v >= min ? v : fallback)

async function drain(res) {
  try { await res.body?.cancel() } catch { /* уже закрыт */ }
}

// Тело ответа с пределом размера: объявленный размер проверяется сразу, фактический — по мере чтения.
// strict — содержимое и книга ВОР: при сжатии объявленный размер не сравниваем (он о сжатом теле), считаем фактические байты.
async function readBytes(res, maxBytes, setting, strict = false) {
  const tooLarge = () => new EstimatError('too_large', `Ответ EstiMat больше предела ${maxBytes} байт (${setting})`, { limitBytes: maxBytes })
  const declared = Number(res.headers.get('content-length'))
  // fetch прозрачно распаковывает gzip/deflate; Content-Length относится
  // к переданному, а не распакованному телу. Ниже считаем фактические байты.
  if ((!strict || !res.headers.get('content-encoding') || res.headers.get('content-encoding') === 'identity')
    && Number.isFinite(declared) && declared > maxBytes) {
    await drain(res)
    throw tooLarge()
  }
  const chunks = []
  let total = 0
  if (res.body) {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw tooLarge()
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  }
  return Buffer.concat(chunks, total)
}

async function readText(res, maxBytes, content = false) {
  const bytes = await readBytes(res, maxBytes, content ? 'ESTIMAT_CONTENT_MAX_BYTES' : 'ESTIMAT_MAX_BYTES', content)
  if (content) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch {
      throw new EstimatError('invalid', 'EstiMat: содержимое не в UTF-8')
    }
  }
  return bytes.toString('utf8')
}

// Тело ошибки EstiMat: { error, message, failureClass, recovery: { strategy, retryAfterSec?, maxAttempts? }, requestId, details? }.
// Не та форма (страница прокси, обрыв) — null. Берём только машинные поля; текст сервера (message) не используется.
function parseApiError(text) {
  let body
  try { body = JSON.parse(text) } catch { return null }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.error !== 'string') return null
  const word = (v) => (typeof v === 'string' && /^[a-z0-9_:-]{1,60}$/.test(v) ? v : undefined)
  const recovery = body.recovery && typeof body.recovery === 'object' ? body.recovery : {}
  const missing = Array.isArray(body.details?.missing) ? body.details.missing.map(word).filter(Boolean).slice(0, 40) : undefined
  const contentToken = body.error === 'state_conflict' && body.details?.reason === 'content_changed'
    && typeof body.details.contentToken === 'string' && body.details.contentToken.length === 71
    && /^sha256:[0-9a-f]{64}$/.test(body.details.contentToken) ? body.details.contentToken : undefined
  return {
    contentToken,
    reason: contentToken ? 'content_changed' : undefined,
    apiError: word(body.error) ?? 'unknown',
    failureClass: word(body.failureClass),
    strategy: word(recovery.strategy),
    retryAfterSec: Number.isInteger(recovery.retryAfterSec) && recovery.retryAfterSec >= 0 ? recovery.retryAfterSec : undefined,
    maxAttempts: Number.isInteger(recovery.maxAttempts) && recovery.maxAttempts >= 1 ? recovery.maxAttempts : undefined,
    requestId: typeof body.requestId === 'string' && HEADER_VALUE_RE.test(body.requestId) ? body.requestId : undefined,
    missing: missing?.length ? missing : undefined,
  }
}

// Отказ без повтора: код по статусу и машинному коду EstiMat.
function refusal(status, info, retryAfterMs) {
  const extra = { status, ...(info || {}), retryAfterMs }
  delete extra.retryAfterSec
  delete extra.maxAttempts
  const tag = info?.apiError ? `, ${info.apiError}` : ''
  if (status === 401) return new EstimatError('auth', `EstiMat отклонил ключ (HTTP 401${tag})`, extra)
  if (status === 403) {
    const miss = info?.missing?.length ? `: нет ${info.missing.join(', ')}` : ''
    return new EstimatError('scope', `EstiMat: у роли ключа нет прав на запрос (HTTP 403${tag})${miss}`, extra)
  }
  if (status === 404) return new EstimatError('not_found', `EstiMat: не найдено или недоступно ключу (HTTP 404${tag})`, extra)
  if (info?.apiError === 'invalid_cursor') return new EstimatError('invalid_cursor', 'EstiMat: курсор не подходит к запросу (HTTP 400, invalid_cursor)', extra)
  if (status === 429) return new EstimatError('rate_limited', `EstiMat: слишком много запросов (HTTP 429${tag})`, extra)
  if (status >= 500) return new EstimatError('http', `EstiMat недоступен (HTTP ${status}${tag})`, extra)
  return new EstimatError('rejected', `EstiMat отклонил запрос (HTTP ${status}${tag})`, extra)
}

export function createEstimatClient({
  baseUrl = ESTIMAT_DEFAULT_URL, hosts = [], token = '',
  timeoutMs = ESTIMAT_CLIENT_DEFAULTS.timeoutMs, maxBytes = ESTIMAT_CLIENT_DEFAULTS.maxBytes,
  fetch: fetchImpl = globalThis.fetch, log = null, allowLoopback = false, now = Date.now, sleep = sleepAbortable,
  retries = ESTIMAT_CLIENT_DEFAULTS.retries, backoffMs = ESTIMAT_CLIENT_DEFAULTS.backoffMs,
  maxRateRetries = ESTIMAT_CLIENT_DEFAULTS.maxRateRetries,
  retryAfterMinMs = ESTIMAT_CLIENT_DEFAULTS.retryAfterMinMs, retryAfterMaxMs = ESTIMAT_CLIENT_DEFAULTS.retryAfterMaxMs,
  ratePerMinute = ESTIMAT_CLIENT_DEFAULTS.ratePerMinute, burst = ESTIMAT_CLIENT_DEFAULTS.burst, limiter = null,
  operationTimeoutMs = null,
} = {}) {
  const base = estimatBaseUrl(baseUrl, { hosts, allowLoopback })
  const { origin } = base
  const originUrl = new URL(origin)
  const key = String(token || '').trim()
  if (key && !ESTIMAT_TOKEN_RE.test(key)) throw new Error('estimatClient: ключ — печатные знаки без пробелов, от 16 до 512')
  const configured = Boolean(key)
  const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : ESTIMAT_CLIENT_DEFAULTS.timeoutMs
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : ESTIMAT_CLIENT_DEFAULTS.maxBytes
  const retryMaxMs = msOr(retryAfterMaxMs, ESTIMAT_CLIENT_DEFAULTS.retryAfterMaxMs)
  const retryMinMs = msOr(retryAfterMinMs, ESTIMAT_CLIENT_DEFAULTS.retryAfterMinMs)
  const maxRetries = intOr(retries, ESTIMAT_CLIENT_DEFAULTS.retries)
  const maxRate = intOr(maxRateRetries, ESTIMAT_CLIENT_DEFAULTS.maxRateRetries)
  const gate = limiter || createRateLimiter({ ratePerMinute, burst, now, sleep })

  const secrets = tokenSecrets(key)
  const clean = (text) => redact(text, secrets).replace(/\s+/g, ' ').slice(0, 280)
  const note = (level, obj, msg) => { try { log?.[level]?.(JSON.parse(redact(JSON.stringify(obj), secrets)), msg) } catch { /* журнал не должен ронять запрос */ } }
  const backoff = (n) => backoffMs[Math.min(n - 1, backoffMs.length - 1)] ?? 1000

  function buildUrl(path, query) {
    if (typeof path !== 'string' || !PATH_RE.test(path)) throw new EstimatError('invalid', 'EstiMat: недопустимый адрес запроса')
    const url = new URL(`${ESTIMAT_API_PREFIX}${path}`, origin)
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null) continue
      if (!QUERY_KEY_RE.test(k) || !['string', 'number', 'boolean'].includes(typeof v) || String(v).length > QUERY_VALUE_MAX) {
        throw new EstimatError('invalid', 'EstiMat: недопустимый параметр запроса')
      }
      url.searchParams.set(k, String(v))
    }
    // Точная проверка адреса каждого запроса: тот же хост, схема и порт, что у базового.
    if (url.protocol !== originUrl.protocol || url.hostname !== originUrl.hostname || url.port !== originUrl.port
      || url.username || url.password || !base.hosts.includes(url.hostname.replace(/^\[|\]$/g, '').toLowerCase())) {
      throw new EstimatError('invalid', 'EstiMat: адрес запроса не из списка разрешённых')
    }
    return url.toString()
  }

  // Один GET с повторами по правилам EstiMat. → { status, text, etag, contractSha256 };
  // binary → { status, bytes, contentType, contentToken, etag, contractSha256 } без разбора тела.
  async function exchange(path, { query, ifNoneMatch, content, binary, onRequest, checkOperation }, signal) {
    const url = buildUrl(path, query)
    // Полный состав ВОР (/live, /content) и книга ВОР (/book) — корзина search, метаданные объектов
    // и возможности ключа — read. Прежний CLI не использует ни один из этих путей.
    const bucket = content || binary || /^\/vors\/[0-9a-f-]+\/(?:live|content|book)$/i.test(path) ? 'search' : 'read'
    // Содержимое и книга: без автоповторов, срок Retry-After отдаётся планировщику вызвавшего.
    const strict = Boolean(content || binary)
    if (ifNoneMatch !== undefined && ifNoneMatch !== null && !HEADER_VALUE_RE.test(String(ifNoneMatch).replace(/ /g, '_'))) {
      throw new EstimatError('invalid', 'EstiMat: недопустимый ETag')
    }
    let attempts = 0
    let rate = 0
    for (;;) {
      checkOperation?.()
      if (signal?.aborted) throw abortedError(signal)
      do { await gate.take(signal, bucket) } while (gate.isDeferred?.(bucket))
      checkOperation?.()
      if (signal?.aborted) throw abortedError(signal)
      const headers = { accept: binary ? `${ESTIMAT_XLSX_TYPE}, application/json` : 'application/json', authorization: `Bearer ${key}` }
      if (content) headers['accept-encoding'] = 'gzip, deflate'
      // Книга — уже сжатый zip: без сжатия передачи Content-Length равен фактическому размеру тела.
      if (binary) headers['accept-encoding'] = 'identity'
      if (ifNoneMatch) headers['if-none-match'] = String(ifNoneMatch)
      const timer = AbortSignal.timeout(timeout)
      const attemptSignal = signal ? AbortSignal.any([signal, timer]) : timer
      const fail = (err) => {
        if (signal?.aborted) return abortedError(signal)
        if (timer.aborted) return new EstimatError('timeout', `EstiMat не ответил за ${Math.round(timeout / 1000)} с`)
        if (err instanceof EstimatError) return err
        const text = `${err?.cause?.message || ''} ${err?.message || ''}`
        if (/redirect/i.test(text)) {
          const e = new EstimatError('http', 'EstiMat: перенаправление не разрешено')
          e.redirect = true
          return e
        }
        const code = err?.cause?.code || err?.code || ''
        return new EstimatError('http', `EstiMat недоступен${code ? `: ${String(code).slice(0, 40)}` : ''}`)
      }
      let res
      try {
        onRequest?.()
        res = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: attemptSignal })
      } catch (err) {
        const e = fail(err)
        if (e.code === 'http' && !e.redirect && !strict && attempts < maxRetries) {
          attempts += 1
          note('warn', { code: e.code, attempt: attempts }, 'estimat retry')
          await sleep(backoff(attempts), signal)
          continue
        }
        throw e
      }
      const status = res.status
      const meta = { etag: content ? res.headers.get('etag') : res.headers.get('etag') || null, contractSha256: res.headers.get('x-contract-sha256') || null }
      const retryHeader = res.headers.get('retry-after')
      const overloaded = bucket === 'search' && (status === 429 || status === 503)
      const explicit = overloaded || strict ? parseRetryAfter(retryHeader, {
        now: now(), maxMs: Number.MAX_SAFE_INTEGER, defaultMs: NaN,
      }) : NaN
      const headerRetry = Number.isSafeInteger(explicit) ? explicit : undefined
      // Заголовки уже получены. Даже обрыв/тайм-аут при чтении тела отказа
      // не отменяет объявленную отсрочку search.
      if (overloaded && headerRetry !== undefined) gate.defer?.(headerRetry, bucket)
      if (strict && status === 304 && !ifNoneMatch) {
        await drain(res)
        throw new EstimatError(binary ? 'invalid' : 'cache_corrupt', 'EstiMat: неожиданный ответ 304', { status })
      }
      if (status === 304 && ifNoneMatch) { await drain(res); return { status, text: '', ...meta } }
      if (status >= 200 && status < 300) {
        try {
          if (strict && status !== 200) {
            await drain(res)
            throw new EstimatError('invalid', 'EstiMat: неожиданный успешный статус содержимого', { status })
          }
          if (binary) {
            const head = { contentType: res.headers.get('content-type'), contentToken: res.headers.get('x-vor-content-token') }
            return { status, bytes: await readBytes(res, limit, 'ESTIMAT_BOOK_MAX_BYTES', true), ...head, ...meta }
          }
          return { status, text: await readText(res, limit, content), ...meta }
        } catch (err) {
          const e = fail(err)
          if (e.code === 'http' && !strict && attempts < maxRetries) {
            attempts += 1
            note('warn', { code: 'body', attempt: attempts }, 'estimat retry')
            await sleep(backoff(attempts), signal)
            continue
          }
          throw e
        }
      }
      if (status >= 300 && status < 400) {
        await drain(res)
        throw new EstimatError('http', 'EstiMat: перенаправление не разрешено', { status })
      }
      let info = null
      try { info = parseApiError(await readText(res, ESTIMAT_CLIENT_DEFAULTS.errorBytes)) } catch { info = null }
      const bodyRetry = info?.retryAfterSec <= 999_999_999 ? info.retryAfterSec * 1000 : NaN
      const retryAfterMs = headerRetry ?? (Number.isSafeInteger(bodyRetry) ? bodyRetry : undefined)
      if (overloaded && headerRetry === undefined) gate.defer?.(retryAfterMs ?? ESTIMAT_CLIENT_DEFAULTS.defaultRetryAfterMs, bucket)
      if (signal?.aborted || timer.aborted) {
        const error = fail()
        if (overloaded) { error.status = status; error.retryAfterMs = retryAfterMs }
        throw error
      }
      if (strict) {
        // Срок ожидания передаём планировщику без ограничения локальным backoff.
        // При неизвестном заголовке используем recovery.
        throw refusal(status, info, retryAfterMs)
      }
      const waitFor = (fallbackMs) => parseRetryAfter(retryHeader ?? (info?.retryAfterSec !== undefined ? String(info.retryAfterSec) : null), {
        now: now(), minMs: retryMinMs, maxMs: retryMaxMs, defaultMs: fallbackMs,
      })
      // Сколько повторов разрешает EstiMat: maxAttempts — попыток всего, включая первую.
      const allowed = (own) => (info?.maxAttempts !== undefined ? Math.min(own, info.maxAttempts - 1) : own)
      if (status === 429) {
        if (rate >= allowed(maxRate)) throw refusal(status, info)
        rate += 1
        const wait = waitFor(ESTIMAT_CLIENT_DEFAULTS.defaultRetryAfterMs)
        note('warn', { status, waitMs: wait, attempt: rate }, 'estimat rate limit')
        await sleep(wait, signal)
        continue
      }
      if ([401, 403, 404].includes(status)) throw refusal(status, info)
      // Ответ EstiMat с recovery: решает стратегия. Без тела EstiMat (прокси, обрыв) повторяется только 5xx.
      const retryable = info?.strategy ? ESTIMAT_RETRY_STRATEGIES.includes(info.strategy) : status >= 500
      if (retryable && attempts < allowed(maxRetries)) {
        attempts += 1
        const wait = info?.strategy ? waitFor(backoff(attempts)) : backoff(attempts)
        note('warn', { status, apiError: info?.apiError, attempt: attempts, waitMs: wait }, 'estimat retry')
        await sleep(wait, signal)
        continue
      }
      throw refusal(status, info)
    }
  }

  // Поля ошибки из ответа сервера (requestId, missing …) — тоже через redact: сервер мог вернуть в них что угодно.
  const scrub = (err) => Object.fromEntries(['status', 'apiError', 'failureClass', 'strategy', 'requestId', 'missing', 'contentToken', 'retryAfterMs', 'limitBytes'].map((k) => {
    const v = err[k]
    if (typeof v === 'string') return [k, redact(v, secrets)]
    if (Array.isArray(v)) return [k, v.map((x) => redact(x, secrets))]
    return [k, v]
  }))

  // Последний рубеж: какой бы ни была ошибка, ключа в её тексте и полях нет.
  async function guarded(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof EstimatError) {
        const out = new EstimatError(err.code, clean(err.message), scrub(err))
        if (err.code === 'aborted') out.reason = err.reason
        else if (err.reason === 'content_changed' && typeof out.contentToken === 'string'
          && out.contentToken.length === 71 && /^sha256:[0-9a-f]{64}$/.test(out.contentToken)) out.reason = err.reason
        else delete out.contentToken
        throw out
      }
      throw new EstimatError('http', clean(err?.message || 'EstiMat: сбой'))
    }
  }

  // Один вызов: ключ настроен, срок всей операции (если задан), последний рубеж redact. finish(out, checkOperation) — разбор ответа.
  const call = (path, request, { signal, onRequest } = {}, finish) => guarded(async () => {
    if (!configured) throw new EstimatError('not_configured', 'EstiMat не настроен: нужен ESTIMAT_TOKEN')
    // Runtime ограничивает и ожидание общей очереди/повторов метаданных.
    // Старый CLI сохраняет прежние тайм-ауты отдельных попыток.
    const bound = Number.isSafeInteger(operationTimeoutMs) && operationTimeoutMs > 0
    const controller = bound ? new AbortController() : null
    const expires = bound ? performance.now() + operationTimeoutMs : Infinity
    const timer = bound ? setTimeout(() => controller.abort(), operationTimeoutMs) : null
    const combined = controller ? AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]) : signal
    const expire = () => { if (bound && performance.now() >= expires) controller.abort() }
    const checkOperation = bound ? () => { expire(); if (combined.aborted) throw abortedError(combined) } : undefined
    try {
      const out = await exchange(path, { ...request, onRequest, checkOperation }, combined)
      checkOperation?.()
      return finish(out, checkOperation)
    } catch (err) {
      expire()
      if (controller?.signal.aborted && !signal?.aborted) {
        throw new EstimatError('timeout', 'Истекло время операции EstiMat', { status: err?.status, retryAfterMs: err?.retryAfterMs })
      }
      throw err
    } finally { clearTimeout(timer) }
  })

  return {
    configured,
    origin,
    // GET известного пути (без префикса /api/external/v1) → { status, data, etag, contractSha256 }.
    // ifNoneMatch — ETag прежнего ответа: 304 даёт { status: 304, data: null }.
    get: (path, { query, ifNoneMatch } = {}, { signal, content = false, onRequest } = {}) => call(path, { query, ifNoneMatch, content },
      { signal, onRequest }, (out, checkOperation) => {
        if (out.status === 304) return { status: 304, data: null, etag: out.etag, contractSha256: out.contractSha256 }
        let data
        try { data = JSON.parse(out.text) } catch { throw new EstimatError('invalid', 'EstiMat: ответ — не JSON') }
        checkOperation?.()
        return { status: out.status, data, etag: out.etag, contractSha256: out.contractSha256 }
      }),
    // Двоичный GET (книга ВОР): только 200, тело — байты не больше maxBytes, без разбора и без автоповторов; отказы — как у
    // содержимого. → { status, bytes, contentType, contentToken, contractSha256 } (заголовки — как пришли или null).
    getBinary: (path, { query } = {}, { signal, onRequest } = {}) => call(path, { query, binary: true }, { signal, onRequest },
      (out) => ({ status: out.status, bytes: out.bytes, contentType: out.contentType, contentToken: out.contentToken,
        contractSha256: out.contractSha256 })),
  }
}
