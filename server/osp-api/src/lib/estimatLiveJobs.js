// Последовательный опрос только действующих связей, выбранных закрытым хранилищем.
// Сетевой ответ и кодирование/распаковка выполняются под общим семафором runtime.
import { isEstimatContentEtag } from './estimatApi.js'
import { ESTIMAT_NO_SCHEMA_CODES } from './estimatCapability.js'
import { ESTIMAT_VOR_CONTENT_REFUSALS } from './estimatVorContract.js'

const TICK_MS = 30_000
const MAX_DUE = 20
const knownCodes = new Set([
  'auth', 'scope', 'timeout', 'http', 'invalid', 'rejected', 'rate_limited',
  'cache_corrupt', 'too_large', 'source_mismatch', 'not_found', 'estimat_unavailable',
])
const failureOf = err => {
  const status = err?.tenderError === 'source_not_found' ? 'not_found'
    : err?.tenderError === 'source_selection_unknown' ? 'selection_unknown'
      : err?.code === 'auth' || err?.code === 'scope' ? 'forbidden' : 'error'
  const refusal = Object.hasOwn(ESTIMAT_VOR_CONTENT_REFUSALS, err?.apiError) && ESTIMAT_VOR_CONTENT_REFUSALS[err.apiError]
  const errorCode = err?.tenderError === 'source_too_large' ? 'source_too_large'
    : refusal && refusal.status === err?.status ? err.apiError
      : knownCodes.has(err?.code) ? err.code : 'error'
  const retryAfterMs = Number.isSafeInteger(err?.retryAfterMs) && err.retryAfterMs >= 0 ? err.retryAfterMs : 0
  return { status, errorCode, retryAfterMs }
}
const missingSchema = err => ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)

export function createEstimatLiveJobs({ runtime, store, isReadOnly = () => true, now = Date.now, log, tickMs = TICK_MS }) {
  if (!runtime || !store) throw new Error('Для опроса живых ВОР нужны runtime и хранилище')
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, runtime.abortSignal])
  let inFlight = null
  let timer = null
  let started = false
  let wakeRequested = false
  let deferredUntil = 0
  const writable = () => !signal.aborted && !isReadOnly()
  const active = () => writable() && runtime.capability.active()
  const noteError = err => {
    if (missingSchema(err)) runtime.capability.liveSchemaFailed()
    log?.warn({ reason: missingSchema(err) ? 'no_schema' : 'db_error' }, 'estimat: не удалось опросить живые ВОР')
  }
  async function poll() {
    const stats = { attempted: 0, applied: 0, failed: 0 }
    if (!active() || now() < deferredUntil) return stats
    try {
      const due = await store.listDue({ limit: MAX_DUE })
      const seen = new Set()
      for (const target of due.slice(0, MAX_DUE)) {
        if (!active() || now() < deferredUntil) break
        const key = target.sourceVorId.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        // Без предыдущего payload/конкретного валидатора нужен полный снимок.
        const etag = target.hasPayload && isEstimatContentEtag(target.etag) ? target.etag : null
        const intervalSec = runtime.config.liveIntervalSec
        let checkedAt
        try {
          await runtime.readContent(target.sourceVorId, { etag, signal, canStart: active }, async (result, request) => {
            checkedAt = request.checkedAt
            stats.attempted++
            if (!active() || request.signal.aborted) return
            const options = { checkedAt, intervalSec, etag: result.etag, signal: request.signal }
            // Хранилище дополнительно проверяет project/estimate/vor и текущую связь.
            const applied = result.notModified ? await store.markNotModified(target, options)
              : await store.saveContent(target, result.data, options)
            if (applied) stats.applied++
          })
        } catch (err) {
          // До реальной попытки (например, истёк срок ожидания gate) ничего
          // не записываем от имени внешней проверки. Следующий тик попробует снова.
          const startedAt = err?.checkedAt ?? checkedAt
          if (!startedAt || !writable()) break
          if (!checkedAt) stats.attempted++
          if (err?.code === 'aborted' || err?.code === 'integration_disabled') break
          const failure = failureOf(err)
          if (err?.status === 429 || err?.status === 503) {
            deferredUntil = Math.max(deferredUntil, now() + Math.max(failure.retryAfterMs, 1000))
          }
          if (missingSchema(err)) { noteError(err); break }
          try {
            if (await store.markFailure(target, { ...failure, checkedAt: startedAt, intervalSec, signal })) stats.failed++
          } catch (storeError) { noteError(storeError); break }
          // Общая корзина EstiMat: не расходуем остаток списка на заведомый отказ.
          if (err?.status === 429 || err?.status === 503) break
        }
      }
    } catch (err) {
      if (!signal.aborted) noteError(err)
    }
    return stats
  }

  function tick() {
    if (!inFlight) {
      inFlight = poll().finally(() => { inFlight = null })
    }
    return inFlight
  }
  function schedule(ms) {
    if (!started || signal.aborted || timer !== null) return
    timer = setTimeout(async () => {
      timer = null
      try { await tick() } finally {
        const wait = wakeRequested ? 0 : tickMs
        wakeRequested = false
        schedule(wait)
      }
    }, ms)
    timer.unref?.()
  }
  return {
    tick,
    start() {
      if (started || signal.aborted) return
      started = true
      schedule(0)
    },
    wake() {
      if (!started || signal.aborted) return
      if (inFlight) { wakeRequested = true; return }
      clearTimeout(timer)
      timer = null
      schedule(0)
    },
    async stop() {
      started = false
      controller.abort()
      clearTimeout(timer)
      timer = null
      await inFlight
    },
  }
}
