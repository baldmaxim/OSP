// Общий runtime для обнаружения, админских команд, чтения content и книги ВОР.
// Один ограничитель корзины search и не более одного полного снимка в обработке на процесс.
import { ESTIMAT_BOOK_LIMITS, ESTIMAT_LIVE_DEFAULTS } from '../config.js'
import { createEstimatClient, createRateLimiter, EstimatError } from './estimatClient.js'
import { createEstimatApi } from './estimatApi.js'
import { createEstimatCapability } from './estimatCapability.js'

const EXPECTED_READ_MS = 12_000
const timeoutError = (err, text = 'Истекло время чтения живой ВОР') => Object.assign(new EstimatError('timeout', text, {
  status: err?.status, retryAfterMs: err?.retryAfterMs,
}), { tenderError: 'estimat_unavailable' })
const cancelled = () => Object.assign(new EstimatError('aborted', 'Чтение живой ВОР отменено'), { tenderError: 'estimat_unavailable' })
const disabled = () => Object.assign(new EstimatError('integration_disabled', 'Живые ВОР недоступны'), { tenderError: 'integration_disabled' })
const bookMissing = () => Object.assign(new EstimatError('book_not_in_api', 'EstiMat пока не отдаёт книгу ВОР'), { tenderError: 'book_not_in_api' })
const inRange = (v, [min, max]) => Number.isInteger(v) && v >= min && v <= max
const check = signal => { if (signal.aborted) throw cancelled() }

// Отменяемая очередь FIFO. Отмена ожидающего не оставляет отложенную работу;
// владелец освобождает семафор только ПОСЛЕ окончания потребителя (в том числе записи/распаковки).
function contentGate() {
  const queue = []
  let held = false
  function advance() {
    if (held || !queue.length) return
    const entry = queue.shift()
    entry.signal.removeEventListener('abort', entry.abort)
    if (entry.signal.aborted) { entry.reject(cancelled()); advance(); return }
    held = true
    entry.resolve(() => { held = false; advance() })
  }
  return signal => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(cancelled()); return }
    const entry = { signal, resolve, reject, abort: () => {
      const at = queue.indexOf(entry)
      if (at >= 0) queue.splice(at, 1)
      reject(cancelled())
    } }
    signal.addEventListener('abort', entry.abort, { once: true })
    queue.push(entry)
    advance()
  })
}

export function createEstimatRuntime({ db, config = {}, log, deps = {}, canDiscover } = {}) {
  const errors = [...(config.runtimeConfigErrors || [])]
  const rate = config.liveRatePerMinute ?? ESTIMAT_LIVE_DEFAULTS.ratePerMinute
  if (!Number.isInteger(rate) || rate < 1 || rate > 60) errors.push('ESTIMAT_LIVE_RATE_PER_MIN')
  const contentMaxBytes = config.contentMaxBytes ?? ESTIMAT_LIVE_DEFAULTS.contentMaxBytes
  if (!Number.isInteger(contentMaxBytes) || contentMaxBytes < 32 * 1024 * 1024 || contentMaxBytes > 64 * 1024 * 1024) errors.push('ESTIMAT_CONTENT_MAX_BYTES')
  const liveIntervalSec = config.liveIntervalSec ?? ESTIMAT_LIVE_DEFAULTS.liveIntervalSec
  if (!Number.isInteger(liveIntervalSec) || liveIntervalSec < 60 || liveIntervalSec > 1800) errors.push('ESTIMAT_LIVE_INTERVAL_SEC')
  const bookTimeoutMs = config.bookTimeoutMs ?? ESTIMAT_LIVE_DEFAULTS.bookTimeoutMs
  if (!inRange(bookTimeoutMs, ESTIMAT_BOOK_LIMITS.timeoutMs)) errors.push('ESTIMAT_BOOK_TIMEOUT_MS')
  const bookMaxBytes = config.bookMaxBytes ?? ESTIMAT_LIVE_DEFAULTS.bookMaxBytes
  if (!inRange(bookMaxBytes, ESTIMAT_BOOK_LIMITS.maxBytes)) errors.push('ESTIMAT_BOOK_MAX_BYTES')
  const limiter = createRateLimiter({ ratePerMinute: Math.min(60, Math.max(1, Number.isFinite(rate) ? rate : ESTIMAT_LIVE_DEFAULTS.ratePerMinute)),
    burst: 1, now: deps.now, sleep: deps.estimatClient?.sleep })
  // Не передаём в context ключ/адрес и legacy-настройки обхода. Только безопасные параметры runtime.
  const cfg = {
    live: config.live === true, inbound: config.inbound === true,
    contentMaxBytes: errors.includes('ESTIMAT_CONTENT_MAX_BYTES') ? ESTIMAT_LIVE_DEFAULTS.contentMaxBytes : contentMaxBytes,
    liveIntervalSec: errors.includes('ESTIMAT_LIVE_INTERVAL_SEC') ? ESTIMAT_LIVE_DEFAULTS.liveIntervalSec : liveIntervalSec,
    bookTimeoutMs: errors.includes('ESTIMAT_BOOK_TIMEOUT_MS') ? ESTIMAT_LIVE_DEFAULTS.bookTimeoutMs : bookTimeoutMs,
    bookMaxBytes: errors.includes('ESTIMAT_BOOK_MAX_BYTES') ? ESTIMAT_LIVE_DEFAULTS.bookMaxBytes : bookMaxBytes,
    ratePerMinute: rate,
    configErrors: errors,
  }
  let api = null
  let contentApi = null
  let bookApi = null
  // Все экземпляры получают один gate. Параметры content нельзя ослабить через настройки
  // прежнего CLI. deps — только тестовая подмена fetch/таймеров.
  const makeClient = ({ maxBytes, timeoutMs, retries, maxRateRetries, operationTimeoutMs = config.timeoutMs ?? 30_000 } = {}) => {
    if (!db || errors.length || !config.token) return null
    return createEstimatClient({
      ...deps.estimatClient, baseUrl: config.baseUrl, hosts: config.hosts, token: config.token,
      timeoutMs: timeoutMs ?? deps.estimatClient?.timeoutMs ?? config.timeoutMs,
      maxBytes: maxBytes ?? config.maxBytes, retries: retries ?? deps.estimatClient?.retries, maxRateRetries: maxRateRetries ?? deps.estimatClient?.maxRateRetries,
      now: deps.now, log, limiter, operationTimeoutMs,
    })
  }
  try {
    const client = makeClient()
    if (client) {
      const a = createEstimatApi({ client, strictCapabilities: true })
      api = Object.freeze({ configured: a.configured, capabilities: a.capabilities, openapi: a.openapi,
        listProjects: a.listProjects, getProject: a.getProject })
      contentApi = createEstimatApi({ client: makeClient({ maxBytes: cfg.contentMaxBytes, retries: 0, maxRateRetries: 0, operationTimeoutMs: null }) })
      // Книга: своя попытка HTTP (ESTIMAT_BOOK_TIMEOUT_MS, а не ESTIMAT_TIMEOUT_MS), свой предел тела, без автоповторов.
      bookApi = createEstimatApi({ client: makeClient({ maxBytes: cfg.bookMaxBytes, timeoutMs: cfg.bookTimeoutMs, retries: 0,
        maxRateRetries: 0, operationTimeoutMs: null }) })
    }
  } catch {
    errors.push('ESTIMAT_CONNECTION')
    api = null
    contentApi = null
    bookApi = null
  }
  if (errors.length) log?.warn({ vars: errors }, 'estimat: неверные настройки — подключение выключено')
  const capability = createEstimatCapability({ db, api, config: cfg, log, now: deps.now, options: deps.estimatCapability?.options, canDiscover })
  const lifecycle = capability.abortSignal
  const acquire = contentGate()
  const pending = new Set()

  // deadlineMs — длительность от постановки в очередь, не тайм-аут отдельной
  // попытки HTTP. Для decode (withContent) по умолчанию только отмена жизненного цикла.
  function withContent(fn, { signal, deadlineMs } = {}) {
    const work = (async () => {
      if (deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs <= 0 || deadlineMs > 2_147_483_647)) {
        throw new EstimatError('invalid', 'Некорректный предел времени чтения ВОР')
      }
      const deadline = new AbortController()
      const combined = AbortSignal.any([lifecycle, deadline.signal, ...(signal ? [signal] : [])])
      const expires = deadlineMs === undefined ? Infinity : performance.now() + deadlineMs
      const timer = deadlineMs === undefined ? null : setTimeout(() => deadline.abort(), deadlineMs)
      let deadlineEnded = false
      const expire = () => {
        // Синхронный JSON.parse/валидация не прерываются таймером. Проверяем
        // монотонное время также после очереди, перед HTTP и на любом выходе:
        // запоздавший результат (даже конфликт) никогда не считаем успешной проверкой.
        if (!deadlineEnded && performance.now() >= expires) deadline.abort()
      }
      const checkDeadline = () => {
        expire()
        check(combined)
      }
      const endDeadline = () => {
        checkDeadline()
        clearTimeout(timer)
        deadlineEnded = true
      }
      const holds = new Set()
      let released = false
      // БД может закончить ожидание транзакции по сроку раньше, чем
      // асинхронный gzip/gunzip внутри её callback. Ответ уже можно вернуть,
      // но permit тяжёлого содержимого остаётся у реальной работы.
      const holdUntil = promise => {
        if (released) throw new Error('Семафор содержимого уже освобождён')
        const settled = Promise.resolve(promise).then(() => {}, () => {})
        holds.add(settled)
        void settled.then(() => holds.delete(settled))
      }
      let release
      try {
        release = await acquire(combined)
        checkDeadline()
        const result = await fn(combined, endDeadline, checkDeadline, holdUntil)
        if (!deadlineEnded && deadlineMs !== undefined) endDeadline()
        return result
      } catch (err) {
        expire()
        if (!deadlineEnded && deadline.signal.aborted && !lifecycle.aborted && !signal?.aborted) {
          const out = timeoutError(err)
          if (err?.checkedAt) out.checkedAt = err.checkedAt
          throw out
        }
        throw err
      } finally {
        clearTimeout(timer)
        const unlock = () => { released = true; release?.() }
        if (release && holds.size) {
          const deferredRelease = (async () => {
            while (holds.size) await Promise.all([...holds])
            unlock()
          })()
          pending.add(deferredRelease)
          void deferredRelease.then(() => pending.delete(deferredRelease), () => pending.delete(deferredRelease))
        } else unlock()
      }
    })()
    pending.add(work)
    // Удаляем завершившуюся работу без создания необработанного rejection.
    void work.then(() => pending.delete(work), () => pending.delete(work))
    return work
  }

  function readContent(vorId, { etag = null, expectedToken = null, signal, deadlineMs, canStart = () => true } = {}, consume) {
    if (typeof consume !== 'function') return Promise.reject(new EstimatError('invalid', 'Для содержимого ВОР нужен обработчик'))
    const budget = expectedToken !== null ? Math.min(deadlineMs ?? EXPECTED_READ_MS, EXPECTED_READ_MS)
      : deadlineMs ?? config.timeoutMs ?? 30_000
    return withContent(async (requestSignal, endDeadline, checkDeadline, holdUntil) => {
      let checkedAt
      try {
        const beforeRead = () => {
          checkDeadline()
          if (!contentApi || !capability.active() || !canStart()) throw disabled()
        }
        beforeRead()
        const result = await contentApi.getVorContent(vorId, { etag, expectedToken, signal: requestSignal,
          onRequest() {
            // Именно начало внешней попытки, после rate limiter; не время
            // постановки в очередь. Повторно проверяем возможность после ожидания.
            beforeRead()
            checkedAt = new Date((deps.now || Date.now)())
          },
        })
        checkDeadline()
        if (!capability.active()) throw disabled()
        const sha = capability.info().contractSha256
        if (result.contractSha256 && sha && result.contractSha256 !== sha) {
          capability.keyFailed()
          throw Object.assign(new EstimatError('invalid', 'Изменилась спецификация EstiMat'), { tenderError: 'estimat_unavailable' })
        }
        // Бюджет внешнего чтения закончился. Транзакция/сжатие ещё под семафором
        // и по-прежнему получают отмену запроса и остановки приложения.
        endDeadline()
        return await consume(result, { checkedAt, signal: requestSignal, holdUntil })
      } catch (err) {
        if (err?.code === 'auth' || err?.code === 'scope') capability.keyFailed(err)
        if (err && typeof err === 'object' && checkedAt) err.checkedAt = checkedAt
        if (err?.code === 'integration_disabled') err.tenderError = 'integration_disabled'
        throw err
      }
    }, { signal, deadlineMs: budget })
  }
  // Книга ВОР (getVorBook) снимка expectedToken для выпуска. FIFO содержимого не берёт: это байты, а не разбор снимка;
  // тяжёлую проверку книги вызывающий сам ставит под withContent. deadlineMs — срок всей стадии от вызова, включая ожидание
  // общего ограничителя search; не больше ESTIMAT_BOOK_TIMEOUT_MS (по умолчанию — он). canStart() вызывается до очереди и
  // ещё раз после ограничителя, непосредственно перед HTTP: false — integration_disabled, исключение (например, нехватка
  // памяти для резерва) уходит вызвавшему как есть. Нет операции в спецификации — book_not_in_api, без HTTP.
  // → { bytes, contentToken, contractSha256, checkedAt }; ошибки несут tenderError, как у readContent.
  function readBook(vorId, { expectedToken, signal, deadlineMs, canStart = () => true } = {}) {
    const work = (async () => {
      if (deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs <= 0)) {
        throw new EstimatError('invalid', 'Некорректный предел времени чтения книги ВОР')
      }
      const budget = Math.min(deadlineMs ?? cfg.bookTimeoutMs, cfg.bookTimeoutMs)
      const deadline = new AbortController()
      const combined = AbortSignal.any([lifecycle, deadline.signal, ...(signal ? [signal] : [])])
      const expires = performance.now() + budget
      const timer = setTimeout(() => deadline.abort(), budget)
      // Монотонное время проверяем и после ответа: запоздавший результат не считается успешным чтением.
      const checkDeadline = () => {
        if (performance.now() >= expires) deadline.abort()
        check(combined)
      }
      let checkedAt
      // Отказ canStart внутри onRequest клиент обернул бы в свою ошибку сети: сохраняем исходный и отдаём его.
      let refused = null
      try {
        const beforeRead = () => {
          checkDeadline()
          if (!bookApi || !capability.active()) throw disabled()
          if (!capability.bookAvailable()) throw bookMissing()
          let allowed
          try { allowed = canStart() } catch (err) { refused = err; throw disabled() }
          if (allowed === false) throw disabled()
        }
        beforeRead()
        const result = await bookApi.getVorBook(vorId, { expectedToken, signal: combined,
          onRequest() {
            beforeRead()
            checkedAt = new Date((deps.now || Date.now)())
          },
        })
        checkDeadline()
        if (!capability.active()) throw disabled()
        const sha = capability.info().contractSha256
        if (result.contractSha256 && sha && result.contractSha256 !== sha) {
          capability.keyFailed()
          throw Object.assign(new EstimatError('invalid', 'Изменилась спецификация EstiMat'), { tenderError: 'estimat_unavailable' })
        }
        return { ...result, checkedAt }
      } catch (err) {
        if (refused) throw refused
        if (performance.now() >= expires) deadline.abort()
        let out = err
        if (deadline.signal.aborted && !lifecycle.aborted && !signal?.aborted) out = timeoutError(err, 'Истекло время чтения книги ВОР')
        if (err?.code === 'auth' || err?.code === 'scope') capability.keyFailed(err)
        // Клиент и адаптер заменяют tenderError своих отказов; коды runtime восстанавливаем.
        if (out?.code === 'integration_disabled' || out?.code === 'book_not_in_api') out.tenderError = out.code
        if (out && typeof out === 'object' && checkedAt) out.checkedAt = checkedAt
        throw out
      } finally { clearTimeout(timer) }
    })()
    pending.add(work)
    void work.then(() => pending.delete(work), () => pending.delete(work))
    return work
  }
  return { config: cfg, capability, api, limiter, makeClient, abortSignal: lifecycle, withContent, readContent, readBook,
    async stop() {
      await capability.stop()
      // Отсоединённая DB-функция регистрирует своё реальное завершение
      // при отмене; оно могло появиться уже после первого снимка pending.
      while (pending.size) await Promise.allSettled([...pending])
    },
  }
}
