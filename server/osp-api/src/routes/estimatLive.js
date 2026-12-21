// Внутренний просмотр живых ВОР (Э5). Не API межсистемных связей, не выпуск книги.
// config.access отсеивает подрядчика; DEFINER-функции store проверяют реальные who, право и охват.
import { z } from 'zod'
import { access, isEmployeeRole } from '../lib/access.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { ESTIMAT_NO_SCHEMA_CODES } from '../lib/estimatCapability.js'
import { isEstimatContentToken } from '../lib/estimatVorContract.js'
import { EstimatLiveStoreError } from '../lib/estimatLiveStore.js'
import { projectEstimatPriceView } from '../lib/estimatPriceView.js'
import { compareEstimatContent, projectEstimatBasis, estimatActuality } from '../shared/estimatLiveDiff.js'

const EMPLOYEE = { require: 'employee', deny: 'Только сотрудники' }
const REFRESH = { ...EMPLOYEE, rate: { limiter: 'estimatRefresh', deny: 'Слишком часто — повторите через минуту' } }
const EMPTY = z.strictObject({})
const ID = z.strictObject({ id: z.guid().transform(value => value.toLowerCase()) })
const DETAIL_QUERY = z.strictObject({ baseline: z.enum(['ack', 'release']).default('ack') })
const parse = (schema, data) => {
  const out = schema.safeParse(data)
  return out.success ? out.data : null
}
const problem = (reply, status, code, error) => reply.code(status).send({ code, error })
const invalid = reply => problem(reply, 400, 'invalid', 'Неверный запрос')
const disabled = (reply, reason) => problem(reply, 503, reason, 'Живые ВОР EstiMat временно недоступны')
const readonly = reply => problem(reply, 503, READONLY_CODE, READONLY_TEXT)

const SQL_ERRORS = Object.freeze({
  EM403: [403, 'forbidden', 'Недостаточно прав'],
  EM404: [404, 'not_found', 'Тендер или связь не найдены'],
  EM409: [409, 'conflict', 'Состояние связи изменилось'],
  EM422: [422, 'invalid', 'Неверные данные'],
})
const SOURCE_STATUS = new Set(['ok', 'not_found', 'selection_unknown', 'forbidden', 'error'])
const SOURCE_ERRORS = new Set([
  'not_found','source_not_found','selection_unknown','vor_selection_unknown','source_selection_unknown',
  'forbidden','scope','insufficient_scope','auth','api_token_required','api_token_invalid',
  'api_token_revoked','api_token_expired','rate_limited','database_busy','timeout','http','network',
  'invalid','invalid_response','validation_failed','rejected','state_conflict','too_large','source_too_large',
  'source_mismatch','project_mismatch','cache_corrupt','not_configured','aborted','estimat_unavailable','error',
])

// Метаданные SQL тоже повторно проецируем на границе маршрута. Не возвращаем
// произвольные вложенные свойства (даже если они появятся в следующей миграции).
const badShape = () => { throw new EstimatLiveStoreError('cache_corrupt') }
const str = value => typeof value === 'string' ? value : badShape()
const bool = value => typeof value === 'boolean' ? value : badShape()
const integer = value => Number.isSafeInteger(value) ? value : badShape()
const nullable = (fn, value) => value == null ? null : fn(value)
const guid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(value)?.[0] === value ? value : badShape()
const token = value => isEstimatContentToken(value) ? value : badShape()
const array = value => Array.isArray(value) ? value : badShape()
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : badShape()

const PUBLICATION_ERRORS = new Set(['empty','too_large','too_many','bid_position_limits'])
function publicationOf(raw) {
  return { publicationId: guid(raw.publicationId), releaseId: guid(raw.releaseId),
    s3DocumentId: guid(raw.s3DocumentId), publishedAt: timestamp(raw.publishedAt) }
}
function releaseOf(raw, publicationReady) {
  const checked = raw.publicationChecked === true && typeof raw.empty === 'boolean' &&
    (raw.publicationError === null || PUBLICATION_ERRORS.has(raw.publicationError)) && raw.empty === (raw.publicationError === 'empty')
  return {
    releaseId: guid(raw.releaseId), seq: integer(raw.seq), contentToken: token(raw.contentToken),
    generatorVersion: str(raw.generatorVersion), fileSize: integer(raw.fileSize), createdAt: timestamp(raw.createdAt),
    publishedAt: nullable(timestamp, raw.publishedAt), publishedBy: nullable(guid, raw.publishedBy),
    s3DocumentId: nullable(guid, raw.s3DocumentId), createdByName: nullable(str, raw.createdByName),
    empty: raw.empty === true, publicationChecked: checked,
    publicationError: checked ? raw.publicationError : null,
    ...(publicationReady && Object.hasOwn(raw, 'publications') ? { publications: array(raw.publications).map(event => {
      const p = publicationOf(event)
      if (p.releaseId !== raw.releaseId) badShape()
      return { ...p, publishedBy: guid(event.publishedBy) }
    }) } : {}),
  }
}
function sourceOf(raw) {
  if (raw == null) return null
  const status = SOURCE_STATUS.has(raw.status) ? raw.status : badShape()
  const errorCode = raw.errorCode == null ? null : SOURCE_ERRORS.has(raw.errorCode) ? raw.errorCode : 'error'
  return {
    status, errorCode, checkedAt: nullable(timestamp, raw.checkedAt), okAt: nullable(timestamp, raw.okAt),
    nextDueAt: timestamp(raw.nextDueAt), contentToken: nullable(token, raw.contentToken),
    hashSchemaVersion: nullable(integer, raw.hashSchemaVersion), currentRevisionId: nullable(guid, raw.currentRevisionId),
    name: nullable(str, raw.name), archived: nullable(bool, raw.archived), deletionMarked: nullable(bool, raw.deletionMarked),
    hasPayload: bool(raw.hasPayload), intervalMultiplier: [1, 3].includes(raw.intervalMultiplier) ? raw.intervalMultiplier : badShape(),
  }
}
function linkOf(raw, availability, now) {
  const state = ['active', 'frozen', 'ended'].includes(raw.state) ? raw.state : badShape()
  const current = bool(raw.current) && state === 'active'
  const source = current ? sourceOf(raw.source) : null
  const releasedToken = nullable(token, raw.releasedToken)
  // Скрытый признак принудительного полного чтения не отдаём клиенту.
  // Он запрещает freshness даже если последнее HTTP состояние ещё ok.
  const actual = source?.status === 'ok' && (raw.source?.forceFull !== false || source.errorCode !== null)
    ? { actuality: 'unknown', fresh: false }
    : estimatActuality(source, releasedToken, { now, intervalSec: availability.intervalSec })
  // При остановленном опросе прежний кэш остаётся видимым, но не объявляется
  // свежим; известное отсутствие/неизвестный отбор источника не скрываем.
  const freshness = !availability.enabled && actual.fresh ? { actuality: 'unknown', fresh: false } : actual
  return {
    linkId: guid(raw.linkId), slotId: guid(raw.slotId), tenderId: guid(raw.tenderId), objectId: guid(raw.objectId),
    projectId: guid(raw.projectId), estimateId: guid(raw.estimateId), sourceVorId: guid(raw.sourceVorId),
    sourceVorNo: integer(raw.sourceVorNo), sourceName: str(raw.sourceName), state, current,
    linkedAt: timestamp(raw.linkedAt), endedAt: nullable(timestamp, raw.endedAt),
    endReason: raw.endReason == null ? null : ['replaced', 'unlinked'].includes(raw.endReason) ? raw.endReason : badShape(),
    linkedByName: nullable(str, raw.linkedByName), source,
    acknowledgedToken: nullable(token, raw.acknowledgedToken), releasedToken,
    lastReleaseId: nullable(guid, raw.lastReleaseId), acknowledgedAt: nullable(timestamp, raw.acknowledgedAt),
    acknowledgedByName: nullable(str, raw.acknowledgedByName),
    priceChanged: current && bool(raw.priceChanged), releases: array(raw.releases).map(release => releaseOf(release, availability.publicationReady)),
    ...freshness,
  }
}
function tenderOf(raw, availability) {
  return {
    tenderId: guid(raw.tenderId), objectId: guid(raw.objectId), status: str(raw.status), deletedAt: nullable(timestamp, raw.deletedAt),
    canEdit: bool(raw.canEdit) && availability.enabled,
    // Готовая неизменяемая книга — локальная операция, не проверка EstiMat.
    // Отдельные флаги не наследуют внешний key и право редактирования ВОР
    // не даёт права загрузить смету тендера. Raw canLoad проверен в SQL25.
    canPublish: availability.publicationEnabled && availability.publicationStorageReady && raw.canEdit === true,
    canLoad: availability.publicationEnabled && raw.canLoad === true,
    binding: raw.binding == null ? null : { projectId: guid(raw.binding.projectId), liveEnabled: bool(raw.binding.liveEnabled) },
  }
}
function slotOf(raw, publicationReady) {
  const targetVersion = typeof raw.targetVersion === 'string' && /^[1-9]\d*$/.exec(raw.targetVersion)?.[0] === raw.targetVersion
    ? raw.targetVersion : badShape()
  return {
    slotId: guid(raw.slotId), name: str(raw.name), targetVersion, versionGroupId: nullable(guid, raw.versionGroupId),
    estimateName: nullable(str, raw.estimateName), archivedAt: nullable(timestamp, raw.archivedAt),
    ...(publicationReady && Object.hasOwn(raw, 'currentPublication') ? {
      currentPublication: nullable(publicationOf, raw.currentPublication),
    } : {}),
  }
}

export function registerEstimatLive(app, { estimat, isReadOnly, now = Date.now, detailDeadlineMs = 15_000 }) {
  const { capability, store, jobs, abortSignal, config } = estimat
  const writable = () => !abortSignal.aborted && !isReadOnly() && capability.active()
  const availability = () => {
    const readOnly = Boolean(isReadOnly())
    const enabled = !readOnly && !abortSignal.aborted && capability.active()
    const publicationReady = capability.publicationSchemaReady?.() === true
    const publicationEnabled = !readOnly && !abortSignal.aborted && config.live === true && publicationReady
    return {
      enabled, disabledReason: enabled ? null : readOnly ? 'read_only' : abortSignal.aborted ? 'estimat_stopping' : capability.reason() || 'estimat_unavailable',
      readOnly, intervalSec: config.liveIntervalSec, publicationReady, publicationEnabled,
      publicationStorageReady: estimat.publicationStorageReady?.() === true,
      // Есть ли в подтверждённой спецификации EstiMat книга ВОР: без неё «Сформировать выпуск» недоступен.
      releaseBook: capability.releaseBook?.() ?? 'unknown',
    }
  }
  async function requireSchema(reply) {
    if (abortSignal.aborted) { disabled(reply, 'estimat_stopping'); return false }
    // Только локальные метаданные. Ни открытие экрана, ни чтение кэша
    // не принуждают внешний API проверять ключ или состав.
    await capability.refresh({ external: false })
    if (abortSignal.aborted) { disabled(reply, 'estimat_stopping'); return false }
    if (!store || !capability.liveSchemaReady()) {
      disabled(reply, capability.schemaReason() === 'db_error' ? 'db_error' : 'no_schema')
      return false
    }
    return true
  }
  const requireWritable = reply => {
    if (isReadOnly()) { readonly(reply); return false }
    if (!writable()) { disabled(reply, abortSignal.aborted ? 'estimat_stopping' : 'integration_disabled'); return false }
    return true
  }
  const route = ({ method, url, body, handler }) => app.route({
    method, url,
    config: { access: access.user(body ? REFRESH : EMPLOYEE), ...(body ? { body } : {}) },
    onSend: async (_request, reply, payload) => { reply.header('Cache-Control', 'private, no-store'); return payload },
    handler: async (request, reply) => {
      const who = request.auth?.who
      if (!who?.userId || !isEmployeeRole(request.auth.roleRow)) return problem(reply, 403, 'forbidden', 'Недостаточно прав')
      try { return await handler(request, reply, who) }
      catch (err) {
        const code = err?.code || err?.cause?.code
        if (Object.hasOwn(SQL_ERRORS, code)) return problem(reply, ...SQL_ERRORS[code])
        if (ESTIMAT_NO_SCHEMA_CODES.includes(code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)) {
          capability.liveSchemaFailed()
          return disabled(reply, 'no_schema')
        }
        if (code === 'blocked') {
          if (isReadOnly()) return readonly(reply)
          return disabled(reply, abortSignal.aborted ? 'estimat_stopping' : 'integration_disabled')
        }
        if (code === 'aborted' && abortSignal.aborted) return disabled(reply, 'estimat_stopping')
        if (code === 'timeout') {
          reply.header('Retry-After', '2')
          return problem(reply, 503, 'busy', 'Состав ВОР сейчас занят — повторите через несколько секунд')
        }
        if (code === 'cache_corrupt' || code === 'too_large') {
          return problem(reply, 503, code, code === 'too_large' ? 'Содержимое ВОР превышает допустимый размер' : 'Кэш ВОР повреждён — ожидается повторная проверка')
        }
        request.log.warn({ route: url }, 'estimat: не удалось прочитать или обновить состояние живых ВОР')
        return disabled(reply, 'db_error')
      }
    },
  })

  route({
    method: 'GET', url: '/api/estimat/tenders/:id/live',
    handler: async (request, reply, who) => {
      const p = parse(ID, request.params)
      if (!p || !parse(EMPTY, request.query)) return invalid(reply)
      if (!(await requireSchema(reply))) return reply
      const raw = await store.readTender(who, p.id)
      if (abortSignal.aborted) return disabled(reply, 'estimat_stopping')
      const avail = availability(), at = now()
      return { ...avail, ...tenderOf(raw, avail), slots: array(raw.slots).map(slot => ({
        ...slotOf(slot, avail.publicationReady), links: array(slot.links).map(link => linkOf(link, avail, at)),
      })) }
    },
  })
  route({
    method: 'GET', url: '/api/estimat/links/:id/live',
    handler: async (request, reply, who) => {
      const p = parse(ID, request.params), q = parse(DETAIL_QUERY, request.query)
      if (!p || !q) return invalid(reply)
      if (!(await requireSchema(reply))) return reply
      // Семафор держим до окончания decode И сравнения. Вне него выходит
      // только безопасная проекция, не внутренний data или basis.
      const client = new AbortController()
      const disconnected = () => { if (!reply.raw.writableEnded) client.abort() }
      request.raw.once('aborted', disconnected)
      reply.raw.once('close', disconnected)
      if (request.raw.aborted || reply.raw.destroyed) disconnected()
      try { return await estimat.withContent(async signal => {
        if (signal.aborted) throw new EstimatLiveStoreError('aborted')
        const result = await store.readLink(who, p.id, { baseline: q.baseline, signal, canRecover: writable })
        if (signal.aborted) throw new EstimatLiveStoreError('aborted')
        const avail = availability(), link = linkOf(result.link, avail, now())
        const tender = tenderOf(result.tender, avail), slot = slotOf(result.slot, avail.publicationReady)
        if (link.linkId !== p.id || link.tenderId !== tender.tenderId || link.slotId !== slot.slotId) badShape()
        let compared, basis, prices
        try {
          const data = link.current ? result.data : null
          if (data && (guid(data.vorId).toLowerCase() !== link.sourceVorId.toLowerCase()
              || guid(data.projectId).toLowerCase() !== link.projectId.toLowerCase()
              || guid(data.estimateId).toLowerCase() !== link.estimateId.toLowerCase())) badShape()
          compared = data ? compareEstimatContent(data, result.basis) : null
          basis = compared ? compared.basis : result.basis == null ? null : projectEstimatBasis(result.basis)
          // Единственное место выдачи цен: тот же SQL-снимок уже проверил
          // право estimat_prices на конкретную текущую связь. Никаких цен
          // из basis, истории или полей запроса, даже у администратора.
          // Последний успешный снимок остаётся видимым без цен при сбое,
          // устаревании, выключении или архивном источнике. Право просмотра
          // само по себе не превращает исторический кэш в текущую цену.
          if (data && result.canViewPrices === true && avail.enabled && link.current && link.fresh &&
              link.source?.status === 'ok' && link.source.archived === false && link.source.deletionMarked === false &&
              data.archived === false && data.deletionMarked === false && data.contentToken === link.source.contentToken) {
            prices = projectEstimatPriceView(data)
          }
        } catch { badShape() }
        return {
          ...avail, tender, slot, link, baseline: q.baseline, basis,
          content: compared?.content ?? null, diff: compared?.diff ?? null,
          ...(prices ? { prices } : {}),
        }
      }, { signal: client.signal, deadlineMs: detailDeadlineMs }) } finally {
        request.raw.removeListener('aborted', disconnected)
        reply.raw.removeListener('close', disconnected)
      }
    },
  })
  route({
    method: 'POST', url: '/api/estimat/tenders/:id/live/refresh', body: EMPTY,
    handler: async (request, reply, who) => {
      const p = parse(ID, request.params)
      if (!p || !parse(EMPTY, request.query)) return invalid(reply)
      if (!(await requireSchema(reply)) || !requireWritable(reply)) return reply
      const refreshedCount = integer(await store.refreshTender(who, p.id, { signal: abortSignal, canStart: writable }))
      // Только сдвиг срока в авторизованном SQL, не немедленное чтение EstiMat
      // от имени пользователя. Существующий Retry-After сохраняется.
      if (refreshedCount > 0 && writable()) jobs?.wake()
      return { refreshedCount }
    },
  })
}
