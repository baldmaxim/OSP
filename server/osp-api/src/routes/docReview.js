// GET /api/doc-review/v1/{me,index,requests/:id,contracts/:id} — API выгрузки заявок ДП/ДС для программы на ПК
// (ТЗ «API выгрузки заявок ДП/ДС», раздел 4): только чтение, по ключу API портала с разделом doc_review, в заголовке X-API-Key.
// Проверка ключа и журнал вызовов — src/lib/docReviewGuard.js, пакеты и индекс — src/lib/docReviewData.js (один снимок базы).
//
//   GET /me                — проверка ключа: название, раздел, срок (ТЗ, п. 4.1);
//   GET /index             — все заявки и записи реестра в охвате с хешами; ETag = хеш тела, If-None-Match → 304 (п. 4.2);
//   GET /requests/:id      — пакет заявки (п. 4.3);   GET /contracts/:id — пакет записи реестра (п. 4.4).
// Нет заявки, записи или она вне охвата → 404 OSP_NOT_FOUND одинаково для «нет», «удалено» и «вне охвата». ID не UUID → 400
// OSP_BAD_REQUEST. Ошибка базы при сборке → 503 OSP_UNAVAILABLE + Retry-After. Ответы — JSON UTF-8, Cache-Control: no-store.
// HEAD, CORS и методы кроме GET у этих адресов не заведены (exposeHeadRoute: false): клиент — не браузер. HEAD бывает только
// у GET /files/:id (ТЗ, п. 4.6). Маршруты регистрируются всегда, снимок прав не зависит от настроек; выключенная выгрузка
// (OSP_DOC_REVIEW) и недоступная база — 503 из проверки ключа. Расширить: новый метод — ещё один route(...) ниже с вызовом
// для журнала (DOC_REVIEW_CALLS) и записью в src/open-routes.js.
//
// Функции и таблица отметок о прочтении (doc_check_talk_*), запись в базу из этих маршрутов не используются: данные
// читаются только createDocReviewData (db.read), в журнал пишет только apiKeys.logCall.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createDocReviewData, isUuid, SCHEMA_VERSION, INDEX_TOO_LARGE } from '../lib/docReviewData.js'
import { createDocReviewGuard, sendError, RETRY_AFTER_SECONDS } from '../lib/docReviewGuard.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, dbUnavailable, dbDeadlineError } from '../lib/db.js'
import { DOC_REVIEW_SCOPE } from '../lib/apiKeys.js'

export const DOC_REVIEW_BASE = '/api/doc-review/v1'
export const DOC_REVIEW_ME_URL = `${DOC_REVIEW_BASE}/me`
export const DOC_REVIEW_INDEX_URL = `${DOC_REVIEW_BASE}/index`
export const DOC_REVIEW_REQUEST_URL = `${DOC_REVIEW_BASE}/requests/:id`
export const DOC_REVIEW_CONTRACT_URL = `${DOC_REVIEW_BASE}/contracts/:id`

// Причины открытого маршрута (src/open-routes.js): ключ, заголовок, только чтение, ссылка на ТЗ.
const reasonOf = (what, clause) => `Выгрузка заявок ДП/ДС для программы на ПК: ${what}; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key, только чтение (ТЗ «API выгрузки заявок ДП/ДС», ${clause})`
export const DOC_REVIEW_ME_REASON = reasonOf('проверка ключа', 'п. 4.1')
export const DOC_REVIEW_INDEX_REASON = reasonOf('индекс заявок и записей реестра с хешами', 'п. 4.2')
export const DOC_REVIEW_REQUEST_REASON = reasonOf('пакет заявки', 'п. 4.3')
export const DOC_REVIEW_CONTRACT_REASON = reasonOf('пакет записи реестра', 'п. 4.4')

// Ошибки схемы базы (нет таблицы, схемы, колонки, функции — миграции не применены) для клиента то же, что «база недоступна»: повтор
// позже; администратору — запись в журнале службы (только код).
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])
// Временные отказы базы: запрос не уложился в срок (57014 — statement_timeout), ждал блокировку (55P03 — lock_timeout, бывает во
// время migrate), откат из-за гонки (40001 — сериализация, 40P01 — взаимная блокировка) или сеанс закрыт по простою в транзакции
// (25P03). Запрос безопасно повторить: клиенту — 503 с Retry-After, а не 500. Для пула соединений db.js это обычные ошибки запроса
// (dbUnavailable их не признаёт), поэтому список здесь, у маршрутов выгрузки.
const TRANSIENT_CODES = new Set(['57014', '55P03', '40001', '40P01', '25P03'])
const codeOf = (err) => String(err?.code || '')
// Индекс больше предела памяти (OSP_DOC_REVIEW_MAX_ITEMS, ТЗ, п. 4.2) тоже «недоступно»: клиент ждёт, администратор видит в журнале
// службы число элементов и предел.
const unavailable = (err) => dbUnavailable(err) || dbUnavailable(err?.cause) || dbDeadlineError(err) || codeOf(err) === INDEX_TOO_LARGE
  || SCHEMA_CODES.has(codeOf(err)) || TRANSIENT_CODES.has(codeOf(err)) || TRANSIENT_CODES.has(codeOf(err?.cause))

const ID = z.string().refine(isUuid)

// If-None-Match (RFC 9110, п. 13.1.2): «*» или список тегов через запятую, у каждого — необязательное «W/» и строка в кавычках.
// Слабая форма W/"…" принимается, сравнение слабое (ТЗ, п. 4.2: промежуточный узел мог подставить W/). Пустые элементы списка
// пропускаются (RFC 9110, п. 5.6.1.2: получатель обязан разобрать и игнорировать разумное число пустых элементов): `"a",`, `, "a"`,
// `"a", , "b"`; список из одних пустых элементов — как отсутствие заголовка. Пустое значение — тоже. Другая непустая запись →
// null (400 OSP_BAD_REQUEST); «*» допустима только одна, без других элементов.
const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/
export function parseIfNoneMatch(header) {
  if (header === undefined || header === null) return []
  const value = String(Array.isArray(header) ? header.join(',') : header).trim()
  if (!value) return []
  if (value === '*') return ['*']
  const tags = value.split(',').map((t) => t.trim()).filter((t) => t !== '')
  return tags.every((t) => ENTITY_TAG.test(t)) ? tags.map((t) => t.replace(/^W\//, '')) : null
}
export const etagMatches = (tags, etag) => tags.includes('*') || tags.includes(etag.replace(/^W\//, ''))

export function registerDocReview(app, { config, db, limiters, apiKeys, options = {}, now = Date.now }) {
  app.decorateRequest('docReview', null)
  const guard = createDocReviewGuard({ config, apiKeys, limiters })
  const data = db ? createDocReviewData(db, { maxItems: config.docReview?.maxIndexItems, ...options }) : null
  // Тесты сбрасывают кеш хешей индекса (до 60 с, ТЗ, п. 4.2) и читают данные напрямую.
  app.decorate('docReviewData', data)

  // Обработчик с общими правилами: база не ответила — 503 с Retry-After, иное — наверх (500 общего обработчика).
  const handle = (fn) => async (request, reply) => {
    if (!data) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    try {
      return await fn(request, reply)
    } catch (err) {
      if (!unavailable(err)) throw err
      const size = codeOf(err) === INDEX_TOO_LARGE ? { count: err.count, limit: err.limit } : {}
      request.log.error({ code: String(err?.code || err?.cause?.code || 'CONNECT'), ...size }, 'doc-review data')
      return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    }
  }
  const badId = (request, reply, what) => {
    guard.note(request, { reason: 'bad_param', rows: null })
    return sendError(reply, 400, 'OSP_BAD_REQUEST', `ID ${what} — UUID`)
  }
  // «Нет», «удалено» и «вне охвата» не различаются: иначе ответ раскрывал бы существование чужих данных (ТЗ, п. 4.8).
  const notFound = (request, reply, text) => {
    guard.note(request, { reason: 'not_found', rows: 0 })
    return sendError(reply, 404, 'OSP_NOT_FOUND', text)
  }
  const send = (reply, status, body) => reply.code(status).header('cache-control', 'no-store').send(body)

  const route = (url, call, reason, handler) => app.route({
    method: 'GET', url, exposeHeadRoute: false,
    config: { access: access.apiKey({ reason, check: guard.check(call) }) },
    onResponse: guard.log,
    handler: handle(handler),
  })

  route(DOC_REVIEW_ME_URL, 'me', DOC_REVIEW_ME_REASON, async (request, reply) => {
    const key = request.docReview.key
    return send(reply, 200, {
      schema: SCHEMA_VERSION,
      key: { id: key.id, name: key.name, prefix: key.prefix ?? null, expiresOn: key.expiresOn ?? null },
      resources: key.resources,
      objects: 'all',
      serverTime: new Date(now()).toISOString(),
    })
  })

  route(DOC_REVIEW_INDEX_URL, 'index', DOC_REVIEW_INDEX_REASON, async (request, reply) => {
    const tags = parseIfNoneMatch(request.headers['if-none-match'])
    if (tags === null) {
      guard.note(request, { reason: 'bad_param' })
      return sendError(reply, 400, 'OSP_BAD_REQUEST', 'Неверный заголовок If-None-Match')
    }
    const { body, etag } = await data.index()
    reply.header('etag', etag)
    if (etagMatches(tags, etag)) {
      // Тела нет: в журнале — 0 элементов.
      guard.note(request, { rows: 0 })
      return reply.code(304).header('cache-control', 'no-store').send()
    }
    guard.note(request, { rows: body.requests.length + body.contracts.length })
    return send(reply, 200, body)
  })

  route(DOC_REVIEW_REQUEST_URL, 'request', DOC_REVIEW_REQUEST_REASON, async (request, reply) => {
    const id = ID.safeParse(request.params.id)
    if (!id.success) return badId(request, reply, 'заявки')
    const pack = await data.requestPackage(id.data)
    if (!pack) return notFound(request, reply, 'Заявка не найдена или недоступна этому ключу')
    guard.note(request, { rows: 1 })
    return send(reply, 200, pack)
  })

  route(DOC_REVIEW_CONTRACT_URL, 'contract', DOC_REVIEW_CONTRACT_REASON, async (request, reply) => {
    const id = ID.safeParse(request.params.id)
    if (!id.success) return badId(request, reply, 'записи реестра')
    const pack = await data.contractPackage(id.data)
    if (!pack) return notFound(request, reply, 'Запись реестра не найдена или недоступна этому ключу')
    guard.note(request, { rows: 1 })
    return send(reply, 200, pack)
  })

  return { guard, data }
}
