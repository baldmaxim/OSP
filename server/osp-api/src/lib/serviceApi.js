// Допуск служебных ключей внешних API: «Тендеры» (src/lib/tendersApi.js) и «Заявки на ДС» (src/lib/dcRequestsApi.js). Ключ передаётся только
// в заголовке X-API-Key: ключ в параметре адреса не принимается (адреса попадают в журналы). Общий шлюз /api/db/* принимает ключ любого
// из профилей SERVICE_PROFILES и дальше решает по правам этого профиля; маршруты /me и /files — только ключ своего.
// Клиентский ключ «Заявки на ДС: только создание» (src/lib/dcRequestsCreateApi.js) — тот же допуск, но только на своих адресах: шлюз его не принимает.
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './db.js'
import { REFUSALS } from './apiKeys.js'
import { TENDERS_PROFILE } from './tendersApi.js'
import { DC_REQUESTS_PROFILE } from './dcRequestsApi.js'
import { DC_REQUESTS_CREATE_PROFILE } from './dcRequestsCreateApi.js'

export const SERVICE_PROFILES = Object.freeze([TENDERS_PROFILE, DC_REQUESTS_PROFILE])
// Без шлюза данных: только свои маршруты.
export const CLIENT_PROFILES = Object.freeze([DC_REQUESTS_CREATE_PROFILE])
const PROFILE_BY_SCOPE = new Map([...SERVICE_PROFILES, ...CLIENT_PROFILES].map((p) => [p.scope, p]))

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
  return `${REFUSALS.forbidden_resource}: нужен отдельный ${need[0].kind} ключ — ${need.map((p) => `API ${p.title} (раздел ${p.scope})`).join(' или ')}`
}

export function providedKey(request) {
  const raw = request.headers['x-api-key']
  if (raw === undefined || raw === null) return ''
  return String(Array.isArray(raw) ? raw.join(',') : raw).trim()
}
export const hasKeyHeader = (request) => request.headers['x-api-key'] !== undefined

// apiKeys — хранилище ключей (src/lib/apiKeys.js); limiters — authFail и пределы профиля (serviceApiRate, serviceApiConcurrent; у клиентского
// ключа — свои: src/app.js).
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
    const rate = limiters[profile.rate]
    const concurrent = limiters[profile.concurrent]
    if (rate && !rate.take(key.limitKey || key.id)) {
      return refuse(429, 'OSP_RATE_LIMIT', TEXT.rate, { retryAfter: 60, ...own, reason: 'rate_limit' })
    }
    let release = () => {}
    if (concurrent) {
      const slot = concurrent.acquire(key.limitKey || key.id)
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

// Проверка ключа на маршруте (config.access) и строка журнала после ответа — общие у /me и /files служебных ключей (src/routes/s3Presign.js) и у
// маршрутов клиентского ключа (src/routes/dcRequestsCreate.js). ready — у сервера своя база и шлюз; иначе ключ проверить нечем — 503.
//   check(profile, resource) → проверка: при успехе request.serviceCall = { key, profile, resource, release }; отказ — ответ { error, code }.
export function createKeyRoutes(app, { serviceApi, ready }) {
  const check = (profile, resource) => async (request, reply) => {
    request.serviceCall = { key: null, profile, resource, reason: null, rows: null, release: null }
    const fail = (status, code, error, retryAfter = null) => {
      if (retryAfter) reply.header('retry-after', String(retryAfter))
      reply.code(status).header('cache-control', 'no-store').send({ error, code })
      return false
    }
    if (!hasKeyHeader(request)) return fail(401, 'OSP_API_KEY_MISSING', TEXT.query)
    if (request.headers.authorization) return fail(400, 'OSP_API_KEY_AUTH', TEXT.both)
    if (!serviceApi || !ready) return fail(503, 'OSP_UNAVAILABLE', TEXT.off, 60)
    const r = await serviceApi.admit(request, profile.scope)
    request.serviceCall.key = r.key || null
    if (!r.ok) {
      request.serviceCall.reason = r.reason || null
      return fail(r.status, r.code, r.message, r.retryAfter || null)
    }
    request.serviceCall.release = r.release
    reply.raw.once('close', r.release)
    // Клиент мог уйти, пока проверялся ключ: «close» уже был, второго не будет — место одновременного запроса осталось бы занятым.
    if (reply.raw.destroyed) {
      r.release()
      return fail(499, 'OSP_CLIENT_CLOSED', 'Клиент закрыл соединение до ответа')
    }
    return true
  }
  const done = async (request, reply) => {
    const call = request.serviceCall
    if (!call) return
    call.release?.()
    serviceApi?.log(request, reply, call)
  }
  if (!app.hasRequestDecorator('serviceCall')) app.decorateRequest('serviceCall', null)
  return { check, done }
}
