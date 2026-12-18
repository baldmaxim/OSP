// GET /api/counterparties/v1{,/me,/:id,/:id/focus} — внешний API «Контрагенты» (этап 2 «Контур.Фокус», план ред. 4, §5): поиск и
// постраничный список контрагентов, карточка по ID и актуальный отчёт Контур.Фокуса в форме FocusReport. Только чтение. Приём
// XLSX (POST /imports, GET /imports/:jobId) — отдельный файл routes/counterpartiesImports.js. Описание для потребителя — docs/COUNTERPARTIES_API.md.
//
//   GET /                 — counterparties_read: список (id, name, inn, kpp, status); ?inn= точный ИНН, ?q= часть наименования,
//                           ?limit= до 100 (по умолчанию 50), ?cursor= — продолжение; порядок name, id; { items, nextCursor };
//   GET /:id              — counterparties_read: карточка (плюс ogrn, fullName, legalAddress, actualAddress, website);
//   GET /:id/focus        — counterparties_focus_read: { id, state: ready | empty | no-inn, report } (report — FocusReport);
//   GET /me               — любое право семейства: проверка ключа, его права и срок.
// Ключ — ключ API портала семейства counterparties в заголовке X-API-Key (src/lib/counterpartiesGuard.js); сессии сотрудников и
// подрядчиков к этим адресам не допускаются (ключ — единственный способ входа). Параметры — только по схемам zod (лишние запрещены),
// ошибки — { error, code }, Cache-Control: no-store. Данные — прямым SQL (src/lib/counterpartiesData.js, db.read), не через шлюз.
// Нет схемы (42P01/42703: миграции 20270330/20270331 не применены) — 503 OSP_SCHEMA_MISSING, база недоступна — 503 OSP_UNAVAILABLE;
// служба и воркер при этом не падают. Маршруты регистрируются только на новом портале (своя база): запись в src/open-routes.js
// помечена newPortalOnly, снимок прав — tests/osp-api/baseline.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createCounterpartiesData, BadCursorError, isUuid, stripSpaces, LIST_MAX, LIST_DEFAULT, MAX_CURSOR_CHARS } from '../lib/counterpartiesData.js'
import { createCounterpartiesGuard, sendError, RETRY_AFTER_SECONDS } from '../lib/counterpartiesGuard.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, dbUnavailable, dbDeadlineError } from '../lib/db.js'
import { CP_READ, CP_FOCUS_READ } from '../lib/apiKeys.js'

export const COUNTERPARTIES_BASE = '/api/counterparties/v1'
export const COUNTERPARTIES_LIST_URL = COUNTERPARTIES_BASE
export const COUNTERPARTIES_ME_URL = `${COUNTERPARTIES_BASE}/me`
export const COUNTERPARTIES_CARD_URL = `${COUNTERPARTIES_BASE}/:id`
export const COUNTERPARTIES_FOCUS_URL = `${COUNTERPARTIES_BASE}/:id/focus`

// Причины открытых маршрутов (src/open-routes.js): ключ, заголовок, только чтение, право маршрута.
const reasonOf = (what, right) => `Внешний API «Контрагенты» для смежных систем: ${what}; межсистемный ключ API портала семейства counterparties в заголовке X-API-Key${right ? ` с правом ${right}` : ' (любое право семейства)'}, только чтение`
export const COUNTERPARTIES_LIST_REASON = reasonOf('поиск и список контрагентов (id, наименование, ИНН, КПП, статус)', CP_READ)
export const COUNTERPARTIES_CARD_REASON = reasonOf('карточка контрагента по ID', CP_READ)
export const COUNTERPARTIES_FOCUS_REASON = reasonOf('актуальный отчёт Контур.Фокуса по ID контрагента', CP_FOCUS_READ)
export const COUNTERPARTIES_ME_REASON = reasonOf('проверка ключа и его прав', null)

// Ошибки схемы базы (нет таблицы, схемы, колонки или функции — миграции не применены): клиенту «данные ещё не готовы», повтор позже;
// администратору — запись в журнале службы (только код).
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])
export const SCHEMA_MISSING = 'OSP_SCHEMA_MISSING'
export const SCHEMA_MISSING_TEXT = 'Данные контрагентов ещё не подготовлены на сервере: не применены миграции базы. Повторите позже'
// Временные отказы базы (срок запроса, блокировка во время migrate, откат из-за гонки, закрытый по простою сеанс): запрос безопасно повторить.
const TRANSIENT_CODES = new Set(['57014', '55P03', '40001', '40P01', '25P03'])
export const codeOf = (err) => String(err?.code || '')
export const schemaMissing = (err) => SCHEMA_CODES.has(codeOf(err)) || SCHEMA_CODES.has(codeOf(err?.cause))
export const unavailable = (err) => dbUnavailable(err) || dbUnavailable(err?.cause) || dbDeadlineError(err) || TRANSIENT_CODES.has(codeOf(err)) || TRANSIENT_CODES.has(codeOf(err?.cause))

const ID_PARAMS = z.strictObject({ id: z.string().refine(isUuid) })
const NO_PARAMS = z.strictObject({})
const INN = z.string().max(64).transform(stripSpaces).pipe(z.string().regex(/^(?:\d{10}|\d{12})$/))
const Q = z.string().max(400).transform((v) => v.trim()).pipe(z.string().min(1).max(100))
const LIMIT = z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(LIST_MAX))
const CURSOR = z.string().min(1).max(MAX_CURSOR_CHARS).regex(/^[A-Za-z0-9_-]+$/)
const LIST_QUERY = z.strictObject({ inn: INN.optional(), q: Q.optional(), limit: LIMIT.optional(), cursor: CURSOR.optional() })

export function registerCounterparties(app, { db, apiKeys, limiters }) {
  app.decorateRequest('counterparties', null)
  const guard = createCounterpartiesGuard({ apiKeys, limiters })
  const data = createCounterpartiesData(db)
  const send = (reply, body) => reply.code(200).header('cache-control', 'no-store').send(body)

  // Обработчик с общими правилами: схемы базы нет — 503 OSP_SCHEMA_MISSING, база не ответила — 503 OSP_UNAVAILABLE (оба с Retry-After),
  // курсор от другого запроса — 400 OSP_BAD_CURSOR, иное — наверх (500 общего обработчика).
  const handle = (fn) => async (request, reply) => {
    try {
      return await fn(request, reply)
    } catch (err) {
      if (err instanceof BadCursorError) {
        guard.note(request, { reason: 'bad_param' })
        return sendError(reply, 400, err.code, 'Курсор не подходит к этому запросу: начните список с первой страницы или передайте те же inn и q')
      }
      if (schemaMissing(err)) {
        request.log.error({ code: codeOf(err) || codeOf(err?.cause) }, 'counterparties data: schema')
        return sendError(reply, 503, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, RETRY_AFTER_SECONDS)
      }
      if (unavailable(err)) {
        request.log.error({ code: codeOf(err) || codeOf(err?.cause) || 'CONNECT' }, 'counterparties data')
        return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      }
      throw err
    }
  }

  const badRequest = (request, reply, text) => {
    guard.note(request, { reason: 'bad_param' })
    return sendError(reply, 400, 'OSP_BAD_REQUEST', text)
  }
  const notFound = (request, reply) => {
    guard.note(request, { reason: 'not_found', rows: 0 })
    return sendError(reply, 404, 'OSP_NOT_FOUND', 'Контрагент не найден')
  }
  const parse = (schema, value) => schema.safeParse(value ?? {})

  const route = (url, right, reason, handler) => app.route({
    method: 'GET', url, exposeHeadRoute: false,
    config: { access: access.apiKey({ reason, check: guard.check(right) }) },
    onResponse: guard.log,
    handler: handle(handler),
  })

  route(COUNTERPARTIES_LIST_URL, CP_READ, COUNTERPARTIES_LIST_REASON, async (request, reply) => {
    const query = parse(LIST_QUERY, request.query)
    if (!query.success) return badRequest(request, reply, 'Неверные параметры: inn — 10 или 12 цифр, q — от 1 до 100 знаков, limit — от 1 до 100, cursor — из прежнего ответа')
    const { inn, q, limit, cursor } = query.data
    const page = await data.list({ inn: inn ?? null, q: q ?? null, limit: limit ?? LIST_DEFAULT, cursor: cursor ?? null })
    guard.note(request, { rows: page.items.length })
    return send(reply, page)
  })

  route(COUNTERPARTIES_ME_URL, null, COUNTERPARTIES_ME_REASON, async (request, reply) => {
    const query = parse(NO_PARAMS, request.query)
    if (!query.success) return badRequest(request, reply, 'Параметры у этого адреса не принимаются')
    const key = request.counterparties.key
    guard.note(request, { rows: 1 })
    return send(reply, { key: { id: key.id, name: key.name, prefix: key.prefix ?? null, expiresOn: key.expiresOn ?? null }, resources: key.resources })
  })

  route(COUNTERPARTIES_CARD_URL, CP_READ, COUNTERPARTIES_CARD_REASON, async (request, reply) => {
    const params = parse(ID_PARAMS, request.params)
    if (!params.success) return badRequest(request, reply, 'ID контрагента — UUID')
    if (!parse(NO_PARAMS, request.query).success) return badRequest(request, reply, 'Параметры у этого адреса не принимаются')
    const card = await data.get(params.data.id.toLowerCase())
    if (!card) return notFound(request, reply)
    guard.note(request, { rows: 1 })
    return send(reply, card)
  })

  route(COUNTERPARTIES_FOCUS_URL, CP_FOCUS_READ, COUNTERPARTIES_FOCUS_REASON, async (request, reply) => {
    const params = parse(ID_PARAMS, request.params)
    if (!params.success) return badRequest(request, reply, 'ID контрагента — UUID')
    if (!parse(NO_PARAMS, request.query).success) return badRequest(request, reply, 'Параметры у этого адреса не принимаются')
    const focus = await data.focus(params.data.id.toLowerCase())
    if (!focus) return notFound(request, reply)
    guard.note(request, { rows: focus.state === 'ready' ? 1 : 0 })
    return send(reply, focus)
  })

  return { data }
}
