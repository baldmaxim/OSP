// Контракт Tender ↔ EstiMat v1 ред.4. Ровно два межсистемных адреса и
// внутренняя отвязка; создание/замена с сайта ОСП запрещены.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { access, isEmployeeRole } from '../lib/access.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { ESTIMAT_NO_SCHEMA_CODES } from '../lib/estimatCapability.js'
import { TENDER_LIST_REFUSALS, TENDER_VOR_LINK_REFUSALS, isEstimatContentToken } from '../lib/estimatVorContract.js'
import { EstimatIntegrationError, fingerprintEstimatRequest, ESTIMAT_LINK_ROUTE } from '../lib/estimatIntegrationStore.js'
import { DB_DEADLINE, dbDeadlineError } from '../lib/db.js'

export const ESTIMAT_LIST_URL = '/api/integration/v1/tenders'
export const ESTIMAT_ATTACH_URL = '/api/integration/v1/tenders/:tenderId/vor-links'
export const ESTIMAT_LIST_REASON = 'Контракт EstiMat v1: отдельный ключ estimat и сопоставленный sub сотрудника; только тендеры его охвата'
export const ESTIMAT_ATTACH_REASON = 'Контракт EstiMat v1: отдельный ключ estimat, действительный actor и идемпотентная проверенная связь ВОР'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const validUuid = v => typeof v === 'string' && v.length === 36 && UUID.test(v)
const uuid = z.string().refine(validUuid).transform(v => v.toLowerCase())
const text = max => z.string().max(max).refine(v => !v.includes('\u0000'))
const version = text(200).refine(v => v.length > 0)
const EMPTY = z.strictObject({})
const LIST = z.strictObject({ estimatProjectId: uuid, active: z.literal('true'), q: text(300).optional(),
  cursor: z.string().min(1).max(4096).regex(/^[A-Za-z0-9_-]+$/).optional() })
const ATTACH = z.strictObject({
  estimatProjectId: uuid, estimateId: uuid, sourceVorId: uuid,
  sourceContentToken: z.string().refine(isEstimatContentToken),
  targetVorId: uuid.nullable(), expectedTargetVersion: version.nullable(),
  replaceConfirmed: z.boolean(), name: text(500).nullable(), actorName: text(1000),
}).refine(v => v.targetVorId === null ? Boolean(v.name?.trim()) : v.expectedTargetVersion !== null)
const ATTACH_PARAMS = z.strictObject({ tenderId: uuid })
const UNLINK = z.strictObject({ expectedTargetVersion: version })
const LINK_PARAMS = z.strictObject({ id: uuid })
const STATE = Symbol('estimatIntegration')
const fail = (code, details) => new EstimatIntegrationError(code, details)
const parse = (schema, v) => { const r = schema.safeParse(v); if (!r.success) throw fail('invalid_request'); return r.data }
const stopping = err => err?.noSchema === true || ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)
const opaqueKey = v => typeof v === 'string' && v.length >= 1 && v.length <= 512 && /^[\x21-\x7e]+$/.exec(v)?.[0] === v
function providedKey(headers) {
  const auth = headers.authorization
  const x = headers['x-api-key']
  const bearer = typeof auth === 'string' ? /^Bearer ([\x21-\x7e]+)$/i.exec(auth)?.[1] : undefined
  if (auth !== undefined && !opaqueKey(bearer) || x !== undefined && !opaqueKey(x)) return null
  if (bearer !== undefined && x !== undefined && bearer !== x) return null
  return bearer ?? x ?? null
}

// Только согласованные details. В частности, API-ответ, SQL detail, ключ,
// произвольное сообщение ошибки и сами сметные цены никогда не копируются.
function detailsOf(code, details, maxBytes) {
  if (code === 'source_too_large') return { limitBytes: maxBytes }
  if (code === 'source_changed' && isEstimatContentToken(details?.contentToken)) return { contentToken: details.contentToken }
  if (code === 'target_version_conflict' && (details?.currentTargetVersion === null ||
      typeof details?.currentTargetVersion === 'string' && details.currentTargetVersion.length <= 200)) {
    return { currentTargetVersion: details.currentTargetVersion }
  }
  if (code === 'replace_confirmation_required' && validUuid(details?.linkId) && validUuid(details?.sourceVorId)
      && Number.isSafeInteger(details.sourceVorNo) && (details.linkedByName === null || typeof details.linkedByName === 'string')) {
    return { linkId: details.linkId, sourceVorId: details.sourceVorId, sourceVorNo: details.sourceVorNo, linkedByName: details.linkedByName }
  }
  return undefined
}

function wireCode(err, method, expired = false) {
  const list = method === 'GET' || method === 'HEAD'
  if (expired || err?.dbDeadline === true || err?.code === DB_DEADLINE) return list ? 'integration_disabled' : 'estimat_unavailable'
  if (stopping(err)) return 'integration_disabled'
  if (dbDeadlineError(err)) return 'integration_disabled'
  const allowed = list ? TENDER_LIST_REFUSALS : TENDER_VOR_LINK_REFUSALS
  const candidate = err instanceof EstimatIntegrationError ? err.code : err?.tenderError
  return Object.hasOwn(allowed, candidate) ? candidate : list ? 'integration_disabled' : 'estimat_unavailable'
}
function safeError(err, method, maxBytes, expired) {
  const code = wireCode(err, method, expired)
  return fail(code, detailsOf(code, err?.details ?? (code === 'source_changed' ? { contentToken: err?.contentToken } : null), maxBytes))
}

// Срок от входа запроса, не только от HTTP к EstiMat. Уже запущенная SQL
// транзакция не отрывается от вызывающего: после её COMMIT повтор возвращает
// исходный результат, а отмена до COMMIT откатывает запись на checkpoints.
function requestState(request, reply, lifecycle, budgetMs) {
  if (request[STATE]) return request[STATE]
  const incoming = request.headers['x-correlation-id']
  const correlationId = validUuid(incoming) ? incoming : randomUUID()
  const controller = new AbortController(), disconnected = new AbortController()
  const end = performance.now() + budgetMs
  const timer = setTimeout(() => controller.abort(), budgetMs)
  timer.unref?.()
  const onDisconnect = () => { if (!reply.raw.writableEnded) disconnected.abort() }
  request.raw.once('aborted', onDisconnect); reply.raw.once('close', onDisconnect)
  if (request.raw.aborted || reply.raw.destroyed) onDisconnect()
  const signal = AbortSignal.any([controller.signal, disconnected.signal, lifecycle])
  const expired = () => {
    if (performance.now() >= end) controller.abort()
    return controller.signal.aborted
  }
  const state = { correlationId, invalidCorrelation: incoming !== undefined && !validUuid(incoming), signal, deadlineAt: end,
    expired, remaining: () => Math.floor(end - performance.now()),
    cleanup() { clearTimeout(timer); request.raw.removeListener('aborted', onDisconnect); reply.raw.removeListener('close', onDisconnect) },
  }
  request[STATE] = state
  reply.header('X-Correlation-Id', correlationId)
  return state
}
const codeFromGeneric = status => status === 429 ? 'rate_limited' : status === 401 || status === 403 ? 'api_key_invalid'
  : [400, 413, 415, 422].includes(status) ? 'invalid_request' : 'integration_disabled'
const validOrigin = value => {
  try {
    const u = new URL(value)
    return value === u.origin && !u.username && !u.password && (u.protocol === 'https:' ||
      u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
  } catch { return false }
}
const validIssuer = value => {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash } catch { return false }
}

export function registerEstimatIntegration(app, { estimat, identity, issuer, publicOrigin, apiKeys, limiters, isReadOnly,
  newPortal, requestReadMs = 8_000, requestWriteMs = 18_000 }) {
  const { capability, integration: core, abortSignal, config } = estimat
  const staticReady = () => Boolean(newPortal && core && identity?.userBySubject && identity.userBySubjectTx && identity.issuer === issuer && validIssuer(issuer) && validOrigin(publicOrigin) && config.inbound)
  const enabled = () => staticReady() && !abortSignal.aborted && capability.active() && capability.inboundSchemaReady()
  const canUnlink = () => Boolean(core && !abortSignal.aborted && capability.active() && capability.inboundSchemaReady() && !isReadOnly())
  const stateOf = (request, reply) => requestState(request, reply, abortSignal, request.method === 'POST' ? requestWriteMs : requestReadMs)
  const wire = (request, reply, error) => {
    const state = stateOf(request, reply)
    state.wired = true
    state.reason = error.code
    if (error.code === 'rate_limited') reply.header('Retry-After', '60')
    if (error.code === 'idempotency_in_progress') reply.header('Retry-After', '5')
    return reply.code(error.status).send({ error: error.code, message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }), correlationId: state.correlationId })
  }
  function lostResponse(request, reply, s) {
    // COMMIT мог завершиться. Не отправляем HTTP-отказ с обещанием «ничего
    // не поменялось». Это именно потерянный ответ: EstiMat повторит тот же
    // Idempotency-Key и получит сохранённый результат после авторизации.
    s.lostResponse = true
    s.cleanup()
    request.log.warn({ correlationId: s.correlationId, reason: 'commit_uncertain' }, 'estimat integration: response lost')
    if (s.keyId) apiKeys.logCall({ keyId: s.keyId, resource: 'estimat', status: 499, rows: null,
      ms: reply.elapsedTime, ip: request.ip, reason: 'commit_uncertain' }) // только внутренний журнал, не HTTP
    reply.hijack()
    reply.raw.destroy()
    return reply
  }
  const ensureBudget = state => {
    if (state.expired()) throw fail('estimat_unavailable')
    if (state.signal.aborted || !enabled()) throw fail('integration_disabled')
  }
  const dbOptions = (state, canStart) => ({ deadlineAt: state.deadlineAt, signal: state.signal, ...(canStart ? { canStart } : {}) })
  const verifyActor = (who, subject, lock = false) => async tx => {
    // Не доверяем снимку первоначального lookup: mapping проверяется под
    // тем же who и в том же SQL-снимке, где проверяются права на тендер.
    const found = await identity.userBySubjectTx(tx, issuer, subject, { lock, expectedUserId: who.userId, restoreMark: 'user' })
    if (!found?.who || found.who.userId !== who.userId) throw fail('actor_unknown')
    if (found.contractor) throw fail('actor_forbidden')
  }
  async function actorOf(subject, state, expected = null) {
    ensureBudget(state)
    let found
    try { found = await identity.userBySubject(issuer, subject, dbOptions(state)) } catch (err) {
      if (dbDeadlineError(err)) throw err
      if (stopping(err)) capability.inboundSchemaFailed()
      throw fail('integration_disabled')
    }
    ensureBudget(state)
    if (!found?.who?.userId || !validUuid(found.who.userId) || expected && found.who.userId !== expected.userId) throw fail('actor_unknown')
    if (found.contractor) throw fail('actor_forbidden')
    return found.who
  }

  const checkKey = async (request, reply) => {
    const s = stateOf(request, reply)
    if (s.keyChecked) return s.keyOk === true
    s.keyChecked = true
    try {
      if (!enabled()) throw fail('integration_disabled')
      ensureBudget(s)
      if (limiters.authFail?.blocked(request.ip)) throw fail('rate_limited')
      const provided = providedKey(request.headers)
      const found = provided ? await apiKeys.resolveEstimat(provided, dbOptions(s)) : null
      if (validUuid(found?.key?.id)) s.keyId = found.key.id
      if (!found?.ok || !validUuid(found.key?.id)) {
        limiters.authFail?.take(request.ip)
        throw fail('api_key_invalid')
      }
      ensureBudget(s)
      const limiter = request.method === 'POST' ? limiters.estimatInboundWrite : limiters.estimatInboundRead
      if (!limiter.take(found.key.limitKey)) throw fail('rate_limited')
      // После подтверждения ключа проверяем текущие метаданные схемы локально;
      // входящий вызов не заставляет делать внешний discovery.
      await capability.refresh({ external: false, dbOptions: dbOptions(s) })
      ensureBudget(s)
      s.keyOk = true
      return true
    } catch (err) {
      if (stopping(err)) capability.inboundSchemaFailed()
      wire(request, reply, safeError(err instanceof EstimatIntegrationError || dbDeadlineError(err) ? err : fail('integration_disabled'), request.method, config.contentMaxBytes, s.expired()))
      return false
    }
  }
  function inboundRoute({ method, url, reason, body, handler }) {
    app.route({
      method, url, bodyLimit: 16 * 1024, ...(method === 'GET' ? { exposeHeadRoute: false } : {}),
      config: { access: access.apiKey({ reason, check: checkKey }), ...(body ? { body } : {}) },
      onRequest: async (request, reply) => {
        const s = stateOf(request, reply)
        // До чтения/разбора тела: неверный ключ и исчерпанный лимит не
        // получают parser budget. Страж config.access использует тот же результат.
        if (!await checkKey(request, reply)) return reply
        if (s.invalidCorrelation) return wire(request, reply, fail('invalid_request'))
      },
      // Разбор JSON/тип тела/предел Fastify происходят раньше access и handler.
      errorHandler: async (err, request, reply) => {
        const s = stateOf(request, reply)
        const code = err?.statusCode && err.statusCode < 500 ? codeFromGeneric(err.statusCode) : 'integration_disabled'
        return wire(request, reply, safeError(fail(code), request.method, config.contentMaxBytes, s.expired()))
      },
      onSend: async (request, reply, payload) => {
        const s = stateOf(request, reply)
        reply.header('X-Correlation-Id', s.correlationId).header('Cache-Control', 'private, no-store')
        // Строгая config.body zod проверка общей защиты (или ранний отказ
        // внешнего стража) остаётся на месте; меняем лишь формат её отказа.
        if (reply.statusCode >= 400 && !s.wired) {
          const error = fail(codeFromGeneric(reply.statusCode))
          s.reason = error.code
          s.wired = true
          reply.code(error.status).type('application/json; charset=utf-8')
          if (error.code === 'rate_limited') reply.header('Retry-After', '60')
          return JSON.stringify({ error: error.code, message: error.message, correlationId: s.correlationId })
        }
        return payload
      },
      onResponse: async (request, reply) => {
        const s = request[STATE]
        if (!s) return
        s.cleanup()
        if (s.lostResponse) return
        if (s.keyId) apiKeys.logCall({ keyId: s.keyId, resource: 'estimat', status: reply.statusCode, rows: s.rows ?? null,
          ms: reply.elapsedTime, ip: request.ip, reason: s.reason ?? null })
        request.log.info({ correlationId: s.correlationId, status: reply.statusCode, reason: s.reason ?? null }, 'estimat integration')
      },
      handler: async (request, reply) => {
        const s = stateOf(request, reply)
        try {
          const subject = parse(uuid, request.headers['x-actor-kc-sub'])
          return await handler(request, reply, s, subject)
        } catch (err) {
          if (stopping(err)) capability.inboundSchemaFailed()
          return wire(request, reply, safeError(err, request.method, config.contentMaxBytes, s.expired()))
        }
      },
    })
  }

  // На прежнем портале адреса не существуют даже при ошибочном флаге.
  if (newPortal) {
    inboundRoute({
      method: 'GET', url: ESTIMAT_LIST_URL, reason: ESTIMAT_LIST_REASON,
      handler: async (request, _reply, s, subject) => {
        const q = parse(LIST, request.query)
        const who = await actorOf(subject, s)
        const result = await core.listTenders(who, { estimatProjectId: q.estimatProjectId, q: q.q, cursor: q.cursor },
          { dbOptions: dbOptions(s), verifyActor: verifyActor(who, subject) })
        ensureBudget(s)
        s.rows = result.items.length
        return result
      },
    })
    inboundRoute({
      method: 'POST', url: ESTIMAT_ATTACH_URL, reason: ESTIMAT_ATTACH_REASON, body: ATTACH,
      handler: async (request, reply, s, subject) => {
        const { tenderId } = parse(ATTACH_PARAMS, request.params)
        parse(EMPTY, request.query)
        const body = parse(ATTACH, request.body)
        const idempotencyKey = parse(uuid, request.headers['idempotency-key'])
        const who = await actorOf(subject, s)
        const canStart = () => !s.expired() && !s.signal.aborted && enabled() && !isReadOnly()
        if (!canStart()) throw fail('integration_disabled')
        const requestSha256 = fingerprintEstimatRequest({ body, actorSub: subject, tenderId })
        let claim
        try {
          const requestClaim = await core.claimRequest({ apiKeyId: s.keyId, idempotencyKey, requestSha256,
            route: ESTIMAT_LINK_ROUTE, correlationId: s.correlationId, signal: s.signal, canStart, dbOptions: dbOptions(s, canStart) })
          if (requestClaim.kind === 'replay') {
            const current = await actorOf(subject, s, who)
            const result = await core.authorizeReplay(current, tenderId, requestClaim,
              { dbOptions: dbOptions(s), verifyActor: verifyActor(current, subject) })
            ensureBudget(s)
            return reply.code(result.httpStatus).send(result.body)
          }
          if (requestClaim.kind !== 'claimed') throw fail('estimat_unavailable')
          claim = requestClaim
          if (!canStart()) throw fail('integration_disabled')
          await core.preflightAttach(who, tenderId, body, { dbOptions: dbOptions(s, canStart), verifyActor: verifyActor(who, subject) })
          if (!canStart()) throw fail('integration_disabled')
          // Оставляем время для транзакции; ожидание семафора и search limiter
          // уже входят в эти 12 секунд. Не повторяем и не используем ETag.
          const budget = Math.min(12_000, s.remaining() - 1_500)
          if (budget < 1) throw fail('estimat_unavailable')
          const result = await estimat.readContent(body.sourceVorId, { expectedToken: body.sourceContentToken,
            deadlineMs: budget, signal: s.signal, canStart }, async (snapshot, { checkedAt, signal, holdUntil }) => {
            if (!canStart() || signal.aborted) throw fail('integration_disabled')
            const current = await actorOf(subject, s, who)
            if (!canStart() || signal.aborted) throw fail('integration_disabled')
            return core.attachLink(current, tenderId, body, { data: snapshot.data, etag: snapshot.etag, checkedAt,
              apiKeyId: s.keyId, claim, correlationId: s.correlationId, actorSub: subject, signal, canStart,
              dbOptions: { ...dbOptions(s, canStart), reportCommitUncertain: true, onOutstanding: holdUntil },
              verifyActor: verifyActor(current, subject, true) })
          })
          // COMMIT уже состоялся. Даже если клиент потерял ответ, повтор
          // обязан получить тот же статус/тело, а не ложный отказ.
          claim = null
          return reply.code(result.httpStatus).send(result.body)
        } catch (err) {
          if (!err?.commitUncertain) throw err
          const observedClaim = claim
          claim = null // ни release, ни новая claim при неопределённом COMMIT
          if (observedClaim && !s.expired() && !s.signal.aborted && s.remaining() > 20) {
            try {
              const saved = await core.resolveCommitted(who, tenderId, observedClaim,
                { dbOptions: dbOptions(s), verifyActor: verifyActor(who, subject) })
              if (saved) return reply.code(saved.httpStatus).send(saved.body)
            } catch (probeError) {
              if (stopping(probeError)) capability.inboundSchemaFailed()
              // Не раскрываем результат, если актуальная авторизация не подтверждена.
            }
          }
          return lostResponse(request, reply, s)
        } finally {
          if (claim?.kind === 'claimed' && !s.expired() && !abortSignal.aborted && s.remaining() > 10) {
            // Не продлеваем запрос за общий срок ради уборки. При отозванном
            // ключе ещё можно освободить свой lease, но не чужой и не done.
            const deadlineAt = Math.min(s.deadlineAt, performance.now() + 500)
            try { await core.releaseClaim(claim, { dbOptions: { deadlineAt, signal: abortSignal } }) } catch { /* lease истечёт */ }
          }
        }
      },
    })
  }

  // ОСП только отвязывает; новый источник/замена доступны исключительно EstiMat.
  app.route({
    method: 'POST', url: '/api/estimat/links/:id/unlink',
    config: { access: access.user({ require: 'employee', deny: 'Только сотрудники', rate: { limiter: 'estimatRefresh', deny: 'Слишком часто — повторите через минуту' } }), body: UNLINK },
    onSend: async (_request, reply, payload) => { reply.header('Cache-Control', 'private, no-store'); return payload },
    handler: async (request, reply) => {
      if (!request.auth?.who?.userId || !isEmployeeRole(request.auth.roleRow)) return reply.code(403).send({ code: 'actor_forbidden', error: 'Недостаточно прав' })
      try {
        const { id } = parse(LINK_PARAMS, request.params); parse(EMPTY, request.query)
        if (isReadOnly()) return reply.code(503).send({ code: READONLY_CODE, error: READONLY_TEXT })
        const deadlineAt=performance.now()+18_000
        await capability.refresh({ external: false, dbOptions: { deadlineAt, signal: abortSignal } })
        if (!canUnlink()) throw fail('integration_disabled')
        return await core.unlink(request.auth.who, id, { expectedTargetVersion: request.body.expectedTargetVersion,
          correlationId: randomUUID(), signal: abortSignal, canStart: canUnlink,
          dbOptions: { deadlineAt, signal: abortSignal, canStart: canUnlink } })
      } catch (err) {
        if (stopping(err)) capability.inboundSchemaFailed()
        const e = safeError(err, 'POST', config.contentMaxBytes)
        return reply.code(e.status).send({ code: e.code, error: e.message, ...(e.details === undefined ? {} : { details: e.details }) })
      }
    },
  })
}
