// Допуск служебных ключей внешних API: «Тендеры» (src/lib/tendersApi.js) и «Заявки на ДС» (src/lib/dcRequestsApi.js). Ключ передаётся только
// в заголовке X-API-Key: ключ в параметре адреса не принимается (адреса попадают в журналы). Общий шлюз /api/db/* принимает ключ любого
// из профилей и дальше решает по правам этого профиля; маршруты /me и /files — только ключ своего.
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './db.js'
import { REFUSALS } from './apiKeys.js'
import { TENDERS_PROFILE } from './tendersApi.js'
import { DC_REQUESTS_PROFILE } from './dcRequestsApi.js'

export const SERVICE_PROFILES = Object.freeze([TENDERS_PROFILE, DC_REQUESTS_PROFILE])
const PROFILE_BY_SCOPE = new Map(SERVICE_PROFILES.map((p) => [p.scope, p]))

export const TEXT = Object.freeze({
  query: 'Ключ доступа передаётся только в заголовке X-API-Key (параметр адреса ?key= не принимается)',
  both: 'Укажите либо ключ API (X-API-Key), либо вход пользователя — не оба',
  invalid: 'Неверный ключ доступа (X-API-Key)',
  failBlocked: 'Слишком много запросов с неверным ключом — повторите через минуту',
  rate: 'Слишком много запросов по этому ключу — повторите через минуту',
  busy: 'Слишком много одновременных запросов по этому ключу — повторите через несколько секунд',
  off: 'API по служебному ключу недоступен: у сервера нет базы ключей',
})
const scopeText = (scope) => {
  const need = scope ? [PROFILE_BY_SCOPE.get(scope)] : SERVICE_PROFILES
  return `${REFUSALS.forbidden_resource}: нужен отдельный служебный ключ — ${need.map((p) => `API ${p.title} (раздел ${p.scope})`).join(' или ')}`
}

export function providedKey(request) {
  const raw = request.headers['x-api-key']
  if (raw === undefined || raw === null) return ''
  return String(Array.isArray(raw) ? raw.join(',') : raw).trim()
}
export const hasKeyHeader = (request) => request.headers['x-api-key'] !== undefined

// apiKeys — хранилище ключей (src/lib/apiKeys.js); limiters — authFail, serviceApiRate, serviceApiConcurrent (src/app.js).
export function createServiceApi({ apiKeys, limiters = {} }) {
  // scope — раздел, ключ которого нужен маршруту; null — ключ любого профиля (шлюз).
  // → { ok: true, key, profile, release } | { ok: false, status, code, message, retryAfter?, key?, profile? }
  // release — освободить место одновременного запроса (вызвать один раз, после ответа).
  async function admit(request, scope = null) {
    const refuse = (status, code, message, extra = {}) => ({ ok: false, status, code, message, ...extra })
    if (!apiKeys?.resolveService) return refuse(503, DB_UNAVAILABLE, TEXT.off, { retryAfter: 60 })
    const provided = providedKey(request)
    if (!provided) return refuse(401, 'OSP_API_KEY_MISSING', TEXT.invalid)
    const failLimit = limiters.authFail
    if (failLimit?.blocked(request.ip)) return refuse(429, 'OSP_RATE_LIMIT', TEXT.failBlocked, { retryAfter: 60 })
    let found
    try {
      found = await apiKeys.resolveService(provided, scope)
    } catch (err) {
      request.log?.error({ code: err?.code || err?.name }, 'service api key')
      return refuse(503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, { retryAfter: 60 })
    }
    if (!found) {
      failLimit?.take(request.ip)
      return refuse(401, 'OSP_API_KEY_INVALID', TEXT.invalid)
    }
    const profile = PROFILE_BY_SCOPE.get(found.key?.resources?.[0]) || null
    const own = { key: found.key, profile: profile || PROFILE_BY_SCOPE.get(scope) || null }
    if (!found.ok) {
      failLimit?.take(request.ip)
      if (found.reason === 'forbidden_resource') return refuse(403, 'OSP_API_KEY_SCOPE', scopeText(scope), { ...own, reason: found.reason })
      return refuse(401, `OSP_API_KEY_${String(found.reason).toUpperCase()}`, REFUSALS[found.reason] || TEXT.invalid, { ...own, reason: found.reason })
    }
    // Ключ действует, но его профиля здесь нет: граница доступа неизвестна — отказ.
    if (!profile || (scope && profile.scope !== scope)) return refuse(403, 'OSP_API_KEY_SCOPE', scopeText(scope), { ...own, reason: 'forbidden_resource' })
    const key = found.key
    if (limiters.serviceApiRate && !limiters.serviceApiRate.take(key.limitKey || key.id)) {
      return refuse(429, 'OSP_RATE_LIMIT', TEXT.rate, { retryAfter: 60, ...own, reason: 'rate_limit' })
    }
    let release = () => {}
    if (limiters.serviceApiConcurrent) {
      const slot = limiters.serviceApiConcurrent.acquire(key.limitKey || key.id)
      if (!slot) return refuse(429, 'OSP_RATE_LIMIT', TEXT.busy, { retryAfter: 5, ...own, reason: 'rate_limit' })
      let done = false
      release = () => { if (!done) { done = true; slot() } }
    }
    return { ok: true, key, profile, release }
  }

  // Журнал вызовов ключа (osp_private.api_key_calls) — после ответа, без ожидания. resource — «<раздел ключа>:<что>», до 40 знаков; у
  // ключа чужого вида — «api:<что>».
  function log(request, reply, { key, profile, resource, reason = null }) {
    if (!key?.id || !apiKeys?.logCall) return
    apiKeys.logCall({
      keyId: key.id,
      resource: `${profile?.scope || 'api'}:${resource}`.slice(0, 40),
      status: reply.statusCode,
      ms: typeof reply.elapsedTime === 'number' ? reply.elapsedTime : null,
      ip: request.ip,
      reason,
    })
  }

  return { admit, log }
}
