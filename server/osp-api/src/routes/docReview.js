// GET /api/doc-review/v1/{me,index,requests/:id,contracts/:id,files/:id} и HEAD …/files/:id — API выгрузки заявок ДП/ДС для программы
// на ПК (ТЗ «API выгрузки заявок ДП/ДС», раздел 4): чтение, по ключу API портала с разделом doc_review, в заголовке X-API-Key. Тот же ключ
// пишет и читает журнал обработки ИИ корпуса документов заявки (п. 4.10, docs/DOC_REVIEW_API.md, разд. 7), пишет сообщения в
// обсуждение (разд. 8) и прикладывает «.md» к файлу заявки (разд. 5.1) — больше ничего этим доступом изменить нельзя; поля заявок,
// сами файлы и реестр не меняются.
// Проверка ключа и журнал вызовов — src/lib/docReviewGuard.js, пакеты и индекс — src/lib/docReviewData.js (один снимок базы),
// Range, If-Range и заголовки файла — src/lib/docReviewFiles.js, журнал обработки — src/lib/docReviewProcessing.js.
//
//   GET /me                — проверка ключа: название, раздел, срок (ТЗ, п. 4.1);
//   GET /index             — все заявки и записи реестра в охвате с хешами; ETag = хеш тела, If-None-Match → 304 (п. 4.2);
//   GET /requests/:id      — пакет заявки (п. 4.3);   GET /contracts/:id — пакет записи реестра (п. 4.4);
//   GET, HEAD /files/:id   — оригинал файла из хранилища с докачкой (п. 4.6), описан ниже;
//   PUT /requests/:id/processing/:corpusHash — событие обработки версии корпуса { status, at? } (п. 4.10), описан ниже;
//   GET /requests/:id/processing             — журнал заявки: записи всех ключей, признак current;
//   GET /processing                          — сводка по всем заявкам: status, since, cursor, limit;
//   PUT /requests/:id/messages/:messageId    — сообщение в обсуждение карточки заявки от имени ключа: { text, fileIds } (разд. 8
//                                              инструкции), ID сообщения — UUID клиента, повтор безопасен (lib/docReviewMessages.js);
//   PUT /requests/:id/files/:fileId          — черновик вложения для сообщения: тело — байты файла (до 25 МиБ), имя — заголовок
//                                              X-File-Name (UTF-8, кодирование процентами), ID файла — UUID клиента;
//   PUT /files/:id/md                        — приложить или заменить «.md» (распознанный текст) у файла заявки: тело — байты
//                                              text/markdown или text/plain, UTF-8, до 5 МиБ (разд. 5.1, lib/docCheckMd.js).
//   /analysis/*                              — «ИИ-анализ»: очередь, захват, файлы, результат и сбой (routes/docReviewAnalysis.js).
// Нет заявки, записи, файла или они вне охвата → 404 OSP_NOT_FOUND одинаково для «нет», «удалено» и «вне охвата». ID не UUID → 400
// OSP_BAD_REQUEST. Ошибка базы при сборке → 503 OSP_UNAVAILABLE + Retry-After. Ответы — JSON UTF-8, Cache-Control: no-store.
// HEAD, CORS и методы кроме GET у адресов, кроме /files/:id, не заведены (exposeHeadRoute: false): клиент — не браузер. Маршруты
// регистрируются всегда, снимок прав не зависит от настроек; выключенная выгрузка (OSP_DOC_REVIEW) и недоступная база — 503 из
// проверки ключа. Расширить: новый метод — ещё один route(...) ниже с вызовом для журнала (DOC_REVIEW_CALLS) и записью в
// src/open-routes.js.
//
// Файл (п. 4.6). Отдаются только файлы пакетов индекса (data.fileForDownload: тот же отбор, что у пакетов; черновик обсуждения,
// файл тендера и чужой ID — 404). Содержимое отдаёт сам osp-api потоком из хранилища, без перенаправления и без чтения в память:
// ключ API никогда не уходит на другой адрес, временных ссылок нет. Порядок:
//   1. HeadObject: объекта нет → 410 OSP_FILE_MISSING (и для HEAD); у файла записан отпечаток подтверждённой загрузки
//      (s3_documents.content_etag) и он не равен ETag объекта → 409 OSP_FILE_CHANGED, байты не отдаются — для файлов любых
//      владельцев выгрузки (на портале так сверяются только файлы заявок: routes/s3Presign.js);
//   2. Range и If-Range по ETag объекта (docReviewFiles.planFile): 200 целиком, 206 с Content-Range, 416 с Content-Range: bytes */<размер>;
//   3. HEAD — на этом всё: GetObject не вызывается, те же заголовки без тела;
//   4. GET — GetObject с IfMatch: <ETag из HeadObject>: объект подменили между двумя вызовами → 409 (412 хранилища) или 410, байты
//      не отдаются. Не больше docReviewDownloadsPerKey (4) одновременных GET на ключ, сверх — 429 OSP_RATE_LIMIT с Retry-After;
//      слот освобождается при завершении, обрыве клиента и ошибке потока, поток хранилища при обрыве закрывается.
// У ключа службы может не быть ListBucket — тогда хранилище отвечает 403 (а не 404) на отсутствующий объект: такой 403 на HeadObject и
// GetObject считается «нет объекта» (410), если проба несуществующего ключа даёт 403 (калибровка, раз в час); если проба даёт 404,
// 403 на файле — сбой прав (503). После GetObject проверяется, что хранилище отдало ровно запрошенное (длина и Content-Range диапазона),
// иначе поток закрывается и ответ — 503.
// Хранилище не настроено или не отвечает → 503 OSP_UNAVAILABLE с Retry-After.
//
// Журнал обработки (п. 4.10). PUT: выгрузка выключена → 503; ключ → 401/403/429 в onRequest, до чтения тела (проверка одна на запрос:
// config.access берёт её итог); ID заявки не UUID, хеш не 64 знака [0-9a-f] → 400 (тоже в onRequest, раньше тела); тело: тип не
// application/json → 415, больше 1 КиБ → 413, не JSON → 400, лишнее поле или неизвестный статус → 400 (zod, строго); at позже времени
// сервера + 5 мин → 400; барьер записи → 503 OSP_READONLY; дальше — транзакция хранилища (ключ ещё раз под FOR SHARE → 401, заявки нет → 404, переход по таблице → 409
// OSP_PROCESSING_CONFLICT). Ошибки разбора тела Fastify отдаёт errorHandler маршрута в формате { error, code } (у общего обработчика
// app.js поля code нет). 201 — запись создана, 200 — изменена или повтор без изменений: { schema, changed, record }. Нет таблицы журнала
// (миграция 20270406 не применена) → 503 OSP_UNAVAILABLE с Retry-After у трёх методов журнала; остальные методы работают.
//
// Функции и таблица отметок о прочтении (doc_check_talk_*) не используются; таблицы заявок, файлов и реестра не меняются: пакеты и индекс
// читает только createDocReviewData (db.read), пишет только журнал обработки (createDocReviewProcessing, своя закрытая таблица) и
// журнал вызовов (apiKeys.logCall).
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { access } from '../lib/access.js'
import { createDocReviewData, isUuid, plainName, SCHEMA_VERSION, INDEX_TOO_LARGE } from '../lib/docReviewData.js'
import { CORPUS_HASH_RE } from '../lib/docReviewCorpus.js'
import {
  createDocReviewProcessing, ProcessingError, PROCESSING_STATUSES, AT_SKEW_MS, LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX, parseEventTime, decodeCursor,
} from '../lib/docReviewProcessing.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import {
  createDocReviewMessages, MessageError, MESSAGE_MAX_LENGTH, MAX_MESSAGE_FILES, MAX_FILE_BYTES, fileNameOk,
} from '../lib/docReviewMessages.js'
import { createDocCheckMd, DocCheckMdError, MD_MAX_BYTES } from '../lib/docCheckMd.js'
import { registerDocReviewAnalysis } from './docReviewAnalysis.js'
import { createConcurrency } from '../lib/limits.js'
import { createDocReviewGuard, sendError, RETRY_AFTER_SECONDS, DOWNLOAD_RETRY_AFTER_SECONDS, TEXT } from '../lib/docReviewGuard.js'
import { planFile, fileHeaders } from '../lib/docReviewFiles.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, dbUnavailable, dbDeadlineError } from '../lib/db.js'
import { DOC_REVIEW_SCOPE } from '../lib/apiKeys.js'

export const DOC_REVIEW_BASE = '/api/doc-review/v1'
export const DOC_REVIEW_ME_URL = `${DOC_REVIEW_BASE}/me`
export const DOC_REVIEW_INDEX_URL = `${DOC_REVIEW_BASE}/index`
export const DOC_REVIEW_REQUEST_URL = `${DOC_REVIEW_BASE}/requests/:id`
export const DOC_REVIEW_CONTRACT_URL = `${DOC_REVIEW_BASE}/contracts/:id`
export const DOC_REVIEW_FILE_URL = `${DOC_REVIEW_BASE}/files/:id`
export const DOC_REVIEW_PROCESSING_PUT_URL = `${DOC_REVIEW_BASE}/requests/:id/processing/:corpusHash`
export const DOC_REVIEW_PROCESSING_GET_URL = `${DOC_REVIEW_BASE}/requests/:id/processing`
export const DOC_REVIEW_PROCESSING_LIST_URL = `${DOC_REVIEW_BASE}/processing`
export const DOC_REVIEW_MESSAGE_PUT_URL = `${DOC_REVIEW_BASE}/requests/:id/messages/:messageId`
export const DOC_REVIEW_MESSAGE_FILE_URL = `${DOC_REVIEW_BASE}/requests/:id/files/:fileId`
export const DOC_REVIEW_MD_URL = `${DOC_REVIEW_BASE}/files/:id/md`

// Причины открытого маршрута (src/open-routes.js): ключ, заголовок, только чтение, ссылка на ТЗ.
const reasonOf = (what, clause) => `Выгрузка заявок ДП/ДС для программы на ПК: ${what}; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key, только чтение (ТЗ «API выгрузки заявок ДП/ДС», ${clause})`
export const DOC_REVIEW_ME_REASON = reasonOf('проверка ключа', 'п. 4.1')
export const DOC_REVIEW_INDEX_REASON = reasonOf('индекс заявок и записей реестра с хешами', 'п. 4.2')
export const DOC_REVIEW_REQUEST_REASON = reasonOf('пакет заявки', 'п. 4.3')
export const DOC_REVIEW_CONTRACT_REASON = reasonOf('пакет записи реестра', 'п. 4.4')
export const DOC_REVIEW_FILE_REASON = reasonOf('оригинал файла из пакета с докачкой (Range)', 'п. 4.6')
export const DOC_REVIEW_FILE_HEAD_REASON = reasonOf('заголовки оригинала файла из пакета без содержимого', 'п. 4.6')
// Запись журнала обработки — отдельная причина: это единственный метод выгрузки, который пишет в базу.
export const DOC_REVIEW_PROCESSING_PUT_REASON = `Журнал обработки ИИ выгрузки заявок ДП/ДС: запись состояния обработки по хешу корпуса документов заявки в закрытый журнал; данные заявки не меняются; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key (ТЗ «API выгрузки заявок ДП/ДС», п. 4.10)`
export const DOC_REVIEW_PROCESSING_GET_REASON = reasonOf('журнал обработки ИИ заявки по версиям корпуса', 'п. 4.10')
export const DOC_REVIEW_PROCESSING_LIST_REASON = reasonOf('сводка журнала обработки ИИ по всем заявкам', 'п. 4.10')
// Загрузка черновика вложения и сообщение в обсуждение карточки заявки — записи ключа выгрузки: заявка и реестр не меняются.
export const DOC_REVIEW_MESSAGE_FILE_REASON = `Выгрузка заявок ДП/ДС: загрузка черновика вложения (файл до 25 МиБ, категория обсуждения) для сообщения в обсуждение карточки заявки от имени ключа; до отправки сообщением файл в выгрузку не входит, заявка и реестр не меняются; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key (ТЗ «API выгрузки заявок ДП/ДС», п. 4.11)`
export const DOC_REVIEW_MD_PUT_REASON = `Выгрузка заявок ДП/ДС: приложить или заменить «.md» (распознанный текст) у файла заявки от имени ключа; не больше одного на файл, сами файлы заявки, её поля и реестр не меняются; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key (docs/DOC_REVIEW_API.md, разд. 5.1)`
export const DOC_REVIEW_MESSAGE_PUT_REASON = `Выгрузка заявок ДП/ДС: сообщение (текст и вложения — свои загруженные черновики) в обсуждение карточки заявки от имени ключа; заявка и реестр не меняются; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key (ТЗ «API выгрузки заявок ДП/ДС», п. 4.11)`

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

// Тексты ошибок выдачи файла (ТЗ, п. 4.8).
const FILE_TEXT = Object.freeze({
  notFound: 'Файл не найден или недоступен этому ключу',
  missing: 'Файл есть в пакете, но объекта нет в хранилище',
  changed: 'Файл в хранилище изменён после загрузки — выдача остановлена. Сообщите администратору портала',
  range: 'Запрошенный диапазон вне файла',
  storage: 'Хранилище файлов временно недоступно, повторите через минуту',
})
const statusOf = (err) => err?.$metadata?.httpStatusCode
const objectMissing = (err) => err?.name === 'NotFound' || err?.name === 'NoSuchKey' || statusOf(err) === 404
const preconditionFailed = (err) => err?.name === 'PreconditionFailed' || statusOf(err) === 412
const forbidden = (err) => statusOf(err) === 403 || err?.name === 'Forbidden' || err?.name === 'AccessDenied'
// Калибровка «как хранилище сообщает об отсутствующем объекте». У ключа службы может не быть права ListBucket (src/app.js, READY_S3_KEY):
// тогда хранилище отвечает 403, а не 404, на HeadObject и GetObject несуществующего ключа. Один и тот же 403 — «нет объекта» (410) или
// «нет прав» (503) — решает проба: HeadObject заведомо несуществующего ключа. 403 на пробу — хранилище так и сообщает «нет объекта»;
// 404 — значит, 403 на файле — сбой прав. Результат помнится в процессе и пересматривается раз в час (права и бакет могут смениться).
export const MISSING_PROBE_PREFIX = 'osp-api/doc-review-missing-probe/'
export const CALIBRATION_TTL_MS = 60 * 60_000

export function registerDocReview(app, { config, db, limiters, apiKeys, getS3 = null, options = {}, now = Date.now, isReadOnly = () => false }) {
  app.decorateRequest('docReview', null)
  const guard = createDocReviewGuard({ config, apiKeys, limiters })
  const data = db ? createDocReviewData(db, { maxItems: config.docReview?.maxIndexItems, ...options }) : null
  // Журнал обработки: options.processing — крючки и пределы тестов (beforeCommit, afterKeyCheck, requestLogLimit).
  const processing = db ? createDocReviewProcessing({ db, isReadOnly, options: { dbOptions: options.dbOptions, ...options.processing } }) : null
  // Сообщения в обсуждение: options.messages — крючки тестов (beforeCommit, afterKeyCheck).
  const messages = db ? createDocReviewMessages({ db, isReadOnly, getS3, bucket: config.s3?.bucket || '',
    options: { dbOptions: options.dbOptions, ...options.messages } }) : null
  // «.md» к файлу: options.md — крючки тестов (afterPut, beforeCommit).
  const md = db ? createDocCheckMd({ db, isReadOnly, getS3, bucket: config.s3?.bucket || '', options: { dbOptions: options.dbOptions, ...options.md } }) : null
  app.decorateRequest('docReviewUpload', null)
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

  // extra — свойства маршрута записи: bodyLimit, onRequest, errorHandler; target — область Fastify (свой разбор тела у загрузки файла).
  const route = (url, call, reason, handler, method = 'GET', { target = app, ...extra } = {}) => target.route({
    method, url, exposeHeadRoute: false,
    config: { access: access.apiKey({ reason, check: guard.check(call) }) },
    onResponse: guard.log,
    handler: handle(handler),
    ...extra,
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

  // ── Файл (ТЗ, п. 4.6) ─────────────────────────────────────────────────────────────────────────────────
  // Ошибка хранилища (сеть, срок, отказ службы) — не «нет файла»: клиент повторит позже. В журнал службы — только имя и код.
  // quiet — клиент уже ушёл (запрос хранилищу прерван нами же): в журнале службы это не сбой хранилища.
  const storageDown = (request, reply, err, quiet = false) => {
    if (!quiet) request.log.error({ name: String(err?.name || 'Error'), code: String(err?.code || ''), status: statusOf(err) ?? null }, 'doc-review storage')
    guard.note(request, { reason: 'storage_unavailable' })
    return sendError(reply, 503, DB_UNAVAILABLE, FILE_TEXT.storage, RETRY_AFTER_SECONDS)
  }
  const fileChanged = (request, reply, id) => {
    request.log.error({ document: id }, 'doc-review file differs from the confirmed upload')
    guard.note(request, { reason: 'file_changed' })
    return sendError(reply, 409, 'OSP_FILE_CHANGED', FILE_TEXT.changed)
  }
  const fileMissing = (request, reply) => {
    guard.note(request, { reason: 'file_missing' })
    return sendError(reply, 410, 'OSP_FILE_MISSING', FILE_TEXT.missing)
  }

  // Отвечает ли хранилище 403 на несуществующий объект: true — да (403 на файле = «нет объекта»), false — нет (404; 403 на файле = сбой
  // прав), null — проба не удалась (сеть, неожиданный ответ): не кешируется, файл получает 503. Одновременные пробы делят один запрос.
  // В журнал службы — одна строка при смене результата (и при первой калибровке).
  const calibration = { absentIs403: null, at: 0 }
  let calibrating = null
  const absentAnswersForbidden = (s3, bucket) => {
    const age = now() - calibration.at
    if (calibration.absentIs403 !== null && age >= 0 && age < CALIBRATION_TTL_MS) return Promise.resolve(calibration.absentIs403)
    calibrating ??= (async () => {
      let result = null
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: `${MISSING_PROBE_PREFIX}${randomUUID()}` }))
      } catch (err) {
        if (objectMissing(err)) result = false
        else if (forbidden(err)) result = true
      }
      if (result !== null) {
        if (result !== calibration.absentIs403) {
          app.log.warn({ absentObjectAnswers: result ? 403 : 404 },
            result ? 'doc-review storage: absent object answers 403, so 403 on a file means missing (410)'
              : 'doc-review storage: absent object answers 404, so 403 on a file means no access (503)')
        }
        calibration.absentIs403 = result
        calibration.at = now()
      }
      return result
    })().finally(() => { calibrating = null })
    return calibrating
  }
  // Ошибка хранилища на HeadObject и GetObject: «нет объекта» (404; 403 — если хранилище так отвечает на отсутствующие ключи), иначе сбой.
  const missingObject = async (err, s3, bucket) => objectMissing(err) || (forbidden(err) && await absentAnswersForbidden(s3, bucket) === true)

  const serveFile = (head) => async (request, reply) => {
    const id = ID.safeParse(request.params.id)
    if (!id.success) return badId(request, reply, 'файла')
    const file = await data.fileForDownload(id.data)
    if (!file) return notFound(request, reply, FILE_TEXT.notFound)

    // Слот скачивания — на ключ, пока идёт передача байт; HEAD содержимого не читает и слота не занимает.
    let release = null
    if (!head) {
      release = limiters.docReviewDownloads.acquire(request.docReview.key.limitKey)
      if (!release) {
        guard.note(request, { reason: 'download_limit' })
        return sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.downloads, DOWNLOAD_RETRY_AFTER_SECONDS)
      }
    }
    // Любой конец ответа — дошёл, клиент ушёл, поток упал — закрывает событие close: слот освобождается, а если ответ не дошёл до
    // конца, запрос и поток хранилища обрываются и в журнале ключа остаётся причина aborted.
    const aborter = new AbortController()
    let body = null
    let streaming = false
    const closed = () => {
      release?.()
      // end() не вызван — ответ не договорили (клиент ушёл или поток хранилища упал): запрос и поток хранилища обрываются.
      if (!reply.raw.writableEnded) {
        guard.logAborted(request, reply)
        aborter.abort()
        body?.destroy()
      }
    }
    reply.raw.once('close', closed)
    if (reply.raw.destroyed) closed() // клиент ушёл, пока читали базу: события close уже не будет
    try {
      let s3
      try { s3 = getS3() } catch (err) { return storageDown(request, reply, err) }
      const bucket = config.s3.bucket

      let meta
      try {
        meta = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: file.key }), { abortSignal: aborter.signal })
      } catch (err) {
        if (aborter.signal.aborted) return storageDown(request, reply, err, true)
        return await missingObject(err, s3, bucket) ? fileMissing(request, reply) : storageDown(request, reply, err)
      }
      const etag = typeof meta.ETag === 'string' && meta.ETag ? meta.ETag : null
      const size = Number(meta.ContentLength)
      if (!etag || !Number.isSafeInteger(size) || size < 0) return storageDown(request, reply, Object.assign(new Error('no object fingerprint'), { name: 'NoFingerprint' }))
      if (file.contentEtag && file.contentEtag !== etag) return fileChanged(request, reply, file.id)

      const plan = planFile({ size, etag, range: request.headers.range, ifRange: request.headers['if-range'] })
      if (plan.status === 416) {
        guard.note(request, { reason: 'range', rows: 0 })
        return reply.code(416).headers({ 'content-range': `bytes */${size}`, etag, 'accept-ranges': 'bytes', 'cache-control': 'no-store' })
          .send({ error: FILE_TEXT.range })
      }
      const headers = fileHeaders({ plan, size, etag, mime: file.mime, name: file.name })
      guard.note(request, { rows: 1 })
      if (head) return reply.code(plan.status).headers(headers).send()

      let object
      try {
        object = await s3.send(new GetObjectCommand({
          Bucket: bucket, Key: file.key, IfMatch: etag, ...(plan.status === 206 ? { Range: `bytes=${plan.start}-${plan.end}` } : {}),
        }), { abortSignal: aborter.signal })
      } catch (err) {
        if (aborter.signal.aborted) return storageDown(request, reply, err, true)
        if (preconditionFailed(err)) return fileChanged(request, reply, file.id)
        return await missingObject(err, s3, bucket) ? fileMissing(request, reply) : storageDown(request, reply, err)
      }
      body = object.Body
      if (!body || typeof body.pipe !== 'function') return storageDown(request, reply, Object.assign(new Error('no object body'), { name: 'NoBody' }))
      // Хранилище отдало ровно то, что просили: длина — запрошенная, у диапазона — тот же Content-Range. Иначе (хранилище проигнорировало
      // Range, объект другого размера) клиент получил бы не те байты под заголовками плана: поток закрывается, ответ — 503.
      const gotLength = Number(object.ContentLength)
      const gotRange = typeof object.ContentRange === 'string' ? object.ContentRange : null
      const wantRange = `bytes ${plan.start}-${plan.end}/${size}`
      if (gotLength !== plan.length || (plan.status === 206 && gotRange !== wantRange)) {
        body.destroy()
        request.log.error({ document: file.id, expected: plan.length, got: Number.isFinite(gotLength) ? gotLength : null, partial: plan.status === 206,
          rangeAsked: plan.status === 206, rangeMatches: plan.status === 206 ? gotRange === wantRange : null }, 'doc-review storage returned not what was asked')
        guard.note(request, { reason: 'storage_mismatch' })
        return sendError(reply, 503, DB_UNAVAILABLE, FILE_TEXT.storage, RETRY_AFTER_SECONDS)
      }
      if (reply.raw.destroyed) { body.destroy(); return reply }
      streaming = true
      return reply.code(plan.status).headers(headers).send(body)
    } finally {
      if (!streaming) release?.()
    }
  }

  route(DOC_REVIEW_FILE_URL, 'file', DOC_REVIEW_FILE_REASON, serveFile(false))
  route(DOC_REVIEW_FILE_URL, 'file', DOC_REVIEW_FILE_HEAD_REASON, serveFile(true), 'HEAD')

  // ── Журнал обработки ИИ (ТЗ, п. 4.10) ─────────────────────────────────────────────────────────────────
  const badRequest = (request, reply, text) => {
    guard.note(request, { reason: 'bad_param', rows: null })
    return sendError(reply, 400, 'OSP_BAD_REQUEST', text)
  }
  // Отказы хранилища журнала → ответ. Нет таблицы (миграция не применена) — как «база недоступна», администратору — строка журнала службы.
  const processingFailed = (request, reply, err) => {
    switch (err.kind) {
      case 'readonly':
        guard.note(request, { reason: 'read_only', rows: null })
        return sendError(reply, 503, READONLY_CODE, READONLY_TEXT, RETRY_AFTER_SECONDS)
      case 'key_changed':
        guard.note(request, { reason: 'key_changed', rows: null })
        return sendError(reply, 401, 'OSP_API_KEY_INVALID', PROCESSING_TEXT.keyChanged)
      case 'not_found':
        return notFound(request, reply, PROCESSING_TEXT.notFound)
      case 'bad_time':
        return badRequest(request, reply, PROCESSING_TEXT.beforeRequest)
      case 'conflict':
        guard.note(request, { reason: 'processing_conflict', rows: null })
        return sendError(reply, 409, 'OSP_PROCESSING_CONFLICT', PROCESSING_TEXT.conflict(err.current))
      case 'stale':
        guard.note(request, { reason: 'processing_stale', rows: null })
        return sendError(reply, 409, 'OSP_PROCESSING_CONFLICT', PROCESSING_TEXT.stale)
      case 'schema_missing':
        request.log.error({ code: String(err.cause?.code || '') }, 'doc-review processing: no journal table (migration 20270406)')
        guard.note(request, { reason: 'schema_missing', rows: null })
        return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      default:
        throw err
    }
  }
  const withStore = (fn) => async (request, reply) => {
    if (!processing) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    try {
      return await fn(request, reply)
    } catch (err) {
      if (err instanceof ProcessingError) return processingFailed(request, reply, err)
      throw err
    }
  }

  // Запись: ключ — в onRequest, до чтения и разбора тела (неверный ключ и исчерпанный предел не тратят разбор); config.access повторяет ту
  // же проверку без второго обращения к базе и пределу. Ошибки разбора тела — в формате выгрузки { error, code }.
  const checkPut = guard.check('processing_put')
  // Ошибки разбора тела у маршрутов записи; tooLarge — текст своего предела тела.
  const bodyErrors = (tooLarge, mediaType = PROCESSING_TEXT.mediaType) => async (err, request, reply) => {
    const code = String(err?.code || '')
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || err?.statusCode === 415) {
      guard.note(request, { reason: 'bad_param', rows: null })
      return sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', mediaType)
    }
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err?.statusCode === 413) {
      guard.note(request, { reason: 'bad_param', rows: null })
      return sendError(reply, 413, 'OSP_PAYLOAD_TOO_LARGE', tooLarge)
    }
    if (code === 'FST_ERR_CTP_INVALID_JSON_BODY' || code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err instanceof SyntaxError
      || (err?.statusCode >= 400 && err?.statusCode < 500)) {
      return badRequest(request, reply, PROCESSING_TEXT.badJson)
    }
    throw err
  }
  route(DOC_REVIEW_PROCESSING_PUT_URL, 'processing_put', DOC_REVIEW_PROCESSING_PUT_REASON, withStore(async (request, reply) => {
    const id = ID.safeParse(request.params.id)
    if (!id.success) return badId(request, reply, 'заявки')
    const corpusHash = String(request.params.corpusHash ?? '')
    if (!CORPUS_HASH_RE.test(corpusHash)) return badRequest(request, reply, PROCESSING_TEXT.badHash)
    if (!isJson(request.headers['content-type'])) {
      guard.note(request, { reason: 'bad_param', rows: null })
      return sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', PROCESSING_TEXT.mediaType)
    }
    const body = PUT_BODY.safeParse(request.body)
    if (!body.success) return badRequest(request, reply, PROCESSING_TEXT.badBody)
    // at обязателен (решение владельца 23.12.2026): повтор события несёт исходное время, поэтому запоздавший повтор распознаётся (409), а не
    // получает свежее время сервера и не откатывает «обработано».
    const at = parseEventTime(body.data.at)
    if (at === null) return badRequest(request, reply, PROCESSING_TEXT.badAt)
    if (at > now() + AT_SKEW_MS) return badRequest(request, reply, PROCESSING_TEXT.future)
    const result = await processing.record({ requestId: id.data, corpusHash, keyId: request.docReview.key.id, status: body.data.status, at })
    guard.note(request, { rows: 1 })
    return send(reply, result.created ? 201 : 200, { schema: SCHEMA_VERSION, changed: result.changed, record: result.record })
  }), 'PUT', {
    bodyLimit: PUT_BODY_LIMIT,
    // Порядок проверок плана (3.3): ключ → ID заявки → хеш → тело. Разбор тела Fastify идёт до обработчика, поэтому ID и хеш проверяются
    // здесь же, в onRequest: неверный адрес отвечает про адрес, даже если и тело негодное (битый JSON, чужой тип, больше 1 КиБ).
    onRequest: async (request, reply) => {
      if (!await checkPut(request, reply)) return reply
      if (!ID.safeParse(request.params.id).success) { badId(request, reply, 'заявки'); return reply }
      if (!CORPUS_HASH_RE.test(String(request.params.corpusHash ?? ''))) { badRequest(request, reply, PROCESSING_TEXT.badHash); return reply }
    },
    errorHandler: bodyErrors(PROCESSING_TEXT.tooLarge),
  })

  route(DOC_REVIEW_PROCESSING_GET_URL, 'processing_get', DOC_REVIEW_PROCESSING_GET_REASON, withStore(async (request, reply) => {
    const id = ID.safeParse(request.params.id)
    if (!id.success) return badId(request, reply, 'заявки')
    const log = await processing.requestLog(id.data, { keyId: request.docReview.key.id })
    if (!log) return notFound(request, reply, PROCESSING_TEXT.notFound)
    guard.note(request, { rows: log.items.length })
    return send(reply, 200, { schema: SCHEMA_VERSION, requestId: id.data.toLowerCase(), corpusHash: log.corpusHash, items: log.items, truncated: log.truncated })
  }))

  route(DOC_REVIEW_PROCESSING_LIST_URL, 'processing_list', DOC_REVIEW_PROCESSING_LIST_REASON, withStore(async (request, reply) => {
    const query = parseListQuery(request.query)
    if (query.error) return badRequest(request, reply, query.error)
    const page = await processing.list({ keyId: request.docReview.key.id, ...query })
    guard.note(request, { rows: page.items.length })
    return send(reply, 200, { schema: SCHEMA_VERSION, items: page.items, next: page.next })
  }))

  // ── Сообщение в обсуждение карточки заявки ──────────────────────────────────────────────────────────────
  // Порядок, как у записи журнала: выгрузка выключена → 503; ключ, ID заявки и ID сообщения — в onRequest, до тела; тело { text } (zod,
  // строго; после обрезки пробелов 1…4000 знаков) → 400; барьер → 503 OSP_READONLY; транзакция хранилища: ключ ещё раз → 401, заявки
  // нет → 404, ID сообщения занят другим текстом или заявкой → 409 OSP_MESSAGE_CONFLICT, заявка удалена → 409 OSP_REQUEST_DELETED.
  const checkMessage = guard.check('message_put')
  const messageFailed = (request, reply, err) => {
    switch (err.kind) {
      case 'readonly':
        guard.note(request, { reason: 'read_only', rows: null })
        return sendError(reply, 503, READONLY_CODE, READONLY_TEXT, RETRY_AFTER_SECONDS)
      case 'key_changed':
        guard.note(request, { reason: 'key_changed', rows: null })
        return sendError(reply, 401, 'OSP_API_KEY_INVALID', PROCESSING_TEXT.keyChanged)
      case 'not_found':
        return notFound(request, reply, PROCESSING_TEXT.notFound)
      case 'conflict':
        guard.note(request, { reason: 'message_conflict', rows: null })
        return sendError(reply, 409, 'OSP_MESSAGE_CONFLICT', MESSAGE_TEXT.conflict)
      case 'request_deleted':
        guard.note(request, { reason: 'request_deleted', rows: null })
        return sendError(reply, 409, 'OSP_REQUEST_DELETED', MESSAGE_TEXT.deleted)
      case 'file_conflict':
        guard.note(request, { reason: 'file_conflict', rows: null })
        return sendError(reply, 409, 'OSP_FILE_CONFLICT', MESSAGE_TEXT.fileConflict)
      case 'file_unavailable':
        guard.note(request, { reason: 'file_unavailable', rows: null })
        return sendError(reply, 409, 'OSP_FILE_UNAVAILABLE', MESSAGE_TEXT.fileUnavailable)
      case 'storage_unavailable':
        request.log.error({ name: String(err.cause?.name || 'Error'), code: String(err.cause?.code || '') }, 'doc-review message file: storage')
        guard.note(request, { reason: 'storage_unavailable', rows: null })
        return sendError(reply, 503, DB_UNAVAILABLE, FILE_TEXT.storage, RETRY_AFTER_SECONDS)
      case 'schema_missing':
        request.log.error({ code: String(err.cause?.code || '') }, 'doc-review message: no discussion table')
        guard.note(request, { reason: 'schema_missing', rows: null })
        return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      default:
        throw err
    }
  }
  route(DOC_REVIEW_MESSAGE_PUT_URL, 'message_put', DOC_REVIEW_MESSAGE_PUT_REASON, async (request, reply) => {
    if (!messages) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    if (!isJson(request.headers['content-type'])) {
      guard.note(request, { reason: 'bad_param', rows: null })
      return sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', PROCESSING_TEXT.mediaType)
    }
    const body = MESSAGE_BODY.safeParse(request.body)
    const text = body.success ? (body.data.text ?? '').trim() : ''
    const fileIds = body.success ? body.data.fileIds ?? [] : []
    // U+0000 база не принимает (вышла бы 500), а одиночный суррогат сохранила бы как другой знак — повтор того же PUT стал бы конфликтом.
    // Длина — в знаках (кодовых точках), как char_length базы: эмодзи — один знак, а не два. Пустой текст — только с вложениями.
    const length = [...text].length
    if (!body.success || (length < 1 && fileIds.length === 0) || length > MESSAGE_MAX_LENGTH || text.includes('\u0000') || !text.isWellFormed()
      || !fileIds.every((id) => isUuid(id))) {
      return badRequest(request, reply, MESSAGE_TEXT.badBody)
    }
    let result
    try {
      result = await messages.post({ requestId: request.params.id, messageId: request.params.messageId, keyId: request.docReview.key.id, text, fileIds })
    } catch (err) {
      if (err instanceof MessageError) return messageFailed(request, reply, err)
      throw err
    }
    guard.note(request, { rows: 1 })
    return send(reply, result.created ? 201 : 200, { schema: SCHEMA_VERSION, created: result.created, message: result.message })
  }, 'PUT', {
    bodyLimit: MESSAGE_BODY_LIMIT,
    onRequest: async (request, reply) => {
      if (!await checkMessage(request, reply)) return reply
      if (!ID.safeParse(request.params.id).success) { badId(request, reply, 'заявки'); return reply }
      if (!ID.safeParse(request.params.messageId).success) { badId(request, reply, 'сообщения'); return reply }
    },
    errorHandler: bodyErrors(MESSAGE_TEXT.tooLarge),
  })

  // ── Черновик вложения: PUT /requests/:id/files/:fileId ──────────────────────────────────────────────────
  // До тела (onRequest): ключ, UUID заявки и файла, имя X-File-Name, Content-Length не больше предела, место в очереди загрузок (на ключ
  // FILE_UPLOADS_PER_KEY, всего FILE_UPLOADS_TOTAL: тело держится в памяти службы) — иначе 429 с Retry-After. Тело — любой тип: байты
  // как есть (своя область Fastify с одним разбором «*» в буфер), тип файла — Content-Type запроса. Ответ 201/200 { schema, created, file }.
  const checkFile = guard.check('file_put')
  const uploadsPerKey = createConcurrency(FILE_UPLOADS_PER_KEY)
  const uploadsTotal = createConcurrency(FILE_UPLOADS_TOTAL)
  // До чтения тела: заявленный размер и место в очереди загрузок (общей у вложений и .md). false — отказ уже отправлен или клиент ушёл.
  const admitUpload = (request, reply, maxBytes, tooLarge) => {
    const declared = Number(request.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      guard.note(request, { reason: 'bad_param', rows: null })
      sendError(reply, 413, 'OSP_PAYLOAD_TOO_LARGE', tooLarge)
      return false
    }
    const mine = uploadsPerKey.acquire(request.docReview.key.limitKey)
    const all = mine ? uploadsTotal.acquire('all') : null
    if (!mine || !all) {
      mine?.()
      guard.note(request, { reason: 'upload_limit', rows: null })
      sendError(reply, 429, 'OSP_RATE_LIMIT', FILE_UPLOAD_TEXT.busy, DOWNLOAD_RETRY_AFTER_SECONDS)
      return false
    }
    // Место освобождается с концом ответа (дошёл, оборван или отказ).
    const release = () => { all(); mine() }
    reply.raw.once('close', release)
    // Клиент мог уйти, пока проверялся ключ (await выше): «close» уже был, второго не будет. Подписка и эта проверка — без await между ними.
    if (reply.raw.destroyed) {
      release()
      reply.hijack() // отвечать некому: разбор запроса на этом кончается, тело не читается и обработчик не вызывается
      return false
    }
    return true
  }
  // ── «.md» к файлу: PUT /files/:id/md ────────────────────────────────────────────────────────────────────
  // До тела: ключ, UUID файла, тип (text/markdown или text/plain), размер, место в очереди. Дальше — lib/docCheckMd.js: байты
  // (UTF-8, не пустые) → 400; барьер → 503 OSP_READONLY; файл вне выгрузки → 404; текстовый файл или файл записи реестра → 409
  // OSP_MD_SOURCE; заявка удалена → 409 OSP_REQUEST_DELETED. 201 — создан, 200 — заменён или повтор тех же байтов (changed:false).
  const checkMd = guard.check('md_put')
  const mdFailed = (request, reply, err) => {
    const refuse = (reason, status, code, text, retryAfter = null) => {
      guard.note(request, { reason, rows: null })
      return sendError(reply, status, code, text, retryAfter)
    }
    if (err.cause) {
      request.log.error({ kind: err.kind, name: String(err.cause?.name || 'Error'), code: String(err.cause?.code || '') }, 'doc-review md')
    }
    switch (err.kind) {
      case 'empty': return refuse('bad_param', 400, 'OSP_BAD_REQUEST', MD_TEXT.empty)
      case 'not_utf8':
      case 'nul': return refuse('bad_param', 400, 'OSP_BAD_REQUEST', MD_TEXT.encoding)
      case 'too_large': return refuse('bad_param', 413, 'OSP_PAYLOAD_TOO_LARGE', MD_TEXT.tooLarge)
      case 'readonly': return refuse('read_only', 503, READONLY_CODE, READONLY_TEXT, RETRY_AFTER_SECONDS)
      case 'key_invalid':
      case 'forbidden': return refuse('key_changed', 401, 'OSP_API_KEY_INVALID', PROCESSING_TEXT.keyChanged)
      case 'not_found': return notFound(request, reply, FILE_TEXT.notFound)
      case 'not_pdf':
      case 'not_request_file': return refuse('md_source', 409, 'OSP_MD_SOURCE', MD_TEXT.source)
      case 'request_deleted': return refuse('request_deleted', 409, 'OSP_REQUEST_DELETED', MD_TEXT.deleted)
      case 'storage_unavailable': return refuse('storage_unavailable', 503, DB_UNAVAILABLE, FILE_TEXT.storage, RETRY_AFTER_SECONDS)
      case 'schema_missing': return refuse('schema_missing', 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      case 'upload_expired':
      case 'busy': return refuse(null, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      default: throw err
    }
  }
  // Вид .md в ответе — как files[].md пакета: у загрузки ключом uploadedBy.id — null, имя со знаком «@» — null.
  const mdOut = (view) => ({
    id: view.id,
    name: view.name,
    size: Number(view.size),
    sha256: view.sha256,
    uploadedAt: view.uploadedAt,
    uploadedBy: { id: view.uploadedBy ?? null, name: plainName(view.uploadedByName) },
  })
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (req, payload, done) => done(null, payload))
    route(DOC_REVIEW_MESSAGE_FILE_URL, 'file_put', DOC_REVIEW_MESSAGE_FILE_REASON, async (request, reply) => {
      if (!messages) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      const bytes = request.body
      if (!Buffer.isBuffer(bytes) || bytes.length < 1) return badRequest(request, reply, FILE_UPLOAD_TEXT.empty)
      const mime = String(request.headers['content-type'] || '').split(';')[0].trim()
      let result
      try {
        result = await messages.upload({ requestId: request.params.id, fileId: request.params.fileId, keyId: request.docReview.key.id,
          name: request.docReviewUpload.name, mime, bytes })
      } catch (err) {
        if (err instanceof MessageError) return messageFailed(request, reply, err)
        throw err
      }
      guard.note(request, { rows: 1 })
      return send(reply, result.created ? 201 : 200, { schema: SCHEMA_VERSION, created: result.created, file: result.file })
    }, 'PUT', {
      target: scope,
      bodyLimit: MAX_FILE_BYTES,
      onRequest: async (request, reply) => {
        if (!await checkFile(request, reply)) return reply
        if (!ID.safeParse(request.params.id).success) { badId(request, reply, 'заявки'); return reply }
        if (!ID.safeParse(request.params.fileId).success) { badId(request, reply, 'файла'); return reply }
        // Имя — только ASCII с кодированием процентами: незакодированная кириллица пришла бы искажённой (заголовки читаются как latin1).
        const rawName = String(request.headers['x-file-name'] ?? '')
        let name = null
        if (/^[\x21-\x7e]+$/.test(rawName)) { try { name = decodeURIComponent(rawName) } catch { name = null } }
        if (!fileNameOk(name)) { badRequest(request, reply, FILE_UPLOAD_TEXT.badName); return reply }
        if (!admitUpload(request, reply, MAX_FILE_BYTES, FILE_UPLOAD_TEXT.tooLarge)) return reply
        request.docReviewUpload = { name }
      },
      errorHandler: bodyErrors(FILE_UPLOAD_TEXT.tooLarge, FILE_UPLOAD_TEXT.mediaType),
    })

    route(DOC_REVIEW_MD_URL, 'md_put', DOC_REVIEW_MD_PUT_REASON, async (request, reply) => {
      if (!md) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      let result
      try {
        result = await md.save({ keyId: request.docReview.key.id, sourceId: request.params.id, bytes: request.body })
      } catch (err) {
        if (err instanceof DocCheckMdError) return mdFailed(request, reply, err)
        throw err
      }
      guard.note(request, { rows: 1 })
      return send(reply, result.status === 'created' ? 201 : 200, { schema: SCHEMA_VERSION, changed: result.status !== 'unchanged', md: mdOut(result.md) })
    }, 'PUT', {
      target: scope,
      bodyLimit: MD_MAX_BYTES,
      onRequest: async (request, reply) => {
        if (!await checkMd(request, reply)) return reply
        if (!ID.safeParse(request.params.id).success) { badId(request, reply, 'файла'); return reply }
        const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
        if (!MD_TYPES.has(type)) {
          guard.note(request, { reason: 'bad_param', rows: null })
          sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', MD_TEXT.mediaType)
          return reply
        }
        if (!admitUpload(request, reply, MD_MAX_BYTES, MD_TEXT.tooLarge)) return reply
      },
      errorHandler: bodyErrors(MD_TEXT.tooLarge, MD_TEXT.mediaType),
    })
  })

  // ── «ИИ-анализ»: методы ключа /analysis/* (routes/docReviewAnalysis.js) ─────────────────────────────────
  registerDocReviewAnalysis(app, { config, db, getS3, isReadOnly, options: { dbOptions: options.dbOptions, ...options.ai },
    kit: { guard, route, admitUpload, badId, badRequest, bodyErrors, send, isJson,
      jsonOnly: (request, reply) => {
        guard.note(request, { reason: 'bad_param', rows: null })
        return sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', PROCESSING_TEXT.mediaType)
      } } })

  return { guard, data, processing, messages }
}

// ── Черновик вложения: вход ─────────────────────────────────────────────────────────────────────────────
// Одновременных загрузок: на ключ — 2, всего — 4 (до 100 МиБ тел в памяти службы).
export const FILE_UPLOADS_PER_KEY = 2
export const FILE_UPLOADS_TOTAL = 4
export const FILE_UPLOAD_TEXT = Object.freeze({
  empty: 'Тело — байты файла: пустой файл не принимается',
  badName: 'Имя файла — заголовок X-File-Name (UTF-8, кодирование процентами): непустое, до 255 знаков, без управляющих знаков и \\ / : * ? " < > |',
  tooLarge: `Файл больше ${MAX_FILE_BYTES / 1024 / 1024} МиБ`,
  mediaType: 'Заголовок Content-Type — тип файла, например application/pdf или application/octet-stream',
  busy: 'Слишком много одновременных загрузок файлов по этому ключу или на сервере — повторите позже',
})

// ── «.md» к файлу: вход ─────────────────────────────────────────────────────────────────────────────────
const MD_TYPES = new Set(['text/markdown', 'text/plain'])
export const MD_TEXT = Object.freeze({
  empty: 'Тело — текст .md: пустой файл не принимается',
  encoding: 'Тело — текст в кодировке UTF-8 без нулевых байтов',
  tooLarge: `Файл .md больше ${MD_MAX_BYTES / 1024 / 1024} МиБ`,
  mediaType: 'Заголовок Content-Type: text/markdown или text/plain',
  source: 'Текст .md прикладывается к файлу заявки, кроме текстовых (md, txt, Word, rtf)',
  deleted: 'Заявка удалена: файлы только для чтения',
})

// ── Сообщение в обсуждение: вход ────────────────────────────────────────────────────────────────────────
// Предел тела: 4000 знаков текста — до 16 000 байт UTF-8 и экранирование JSON.
export const MESSAGE_BODY_LIMIT = 20 * 1024
const MESSAGE_BODY = z.object({ text: z.string().optional(), fileIds: z.array(z.string()).max(MAX_MESSAGE_FILES).optional() }).strict()
export const MESSAGE_TEXT = Object.freeze({
  badBody: `Тело — { "text": "<текст>", "fileIds": ["<ID файла>", …] }: текст до ${MESSAGE_MAX_LENGTH} знаков без крайних пробелов (пустой — только с вложениями), вложений — до ${MAX_MESSAGE_FILES}, других полей нет`,
  fileConflict: 'Файл с этим ID уже есть, с другим содержимым, именем или в другой заявке: для нового файла нужен новый ID',
  fileUnavailable: 'Вложение недоступно: файла нет, он не загружен этим ключом в эту заявку или уже отправлен другим сообщением',
  tooLarge: `Тело больше ${MESSAGE_BODY_LIMIT} байт`,
  conflict: 'Сообщение с этим ID уже есть — с другим текстом, вложениями, автором или в другой заявке: для нового сообщения нужен новый ID',
  deleted: 'Заявка удалена: обсуждение только для чтения',
})

// ── Журнал обработки: вход ──────────────────────────────────────────────────────────────────────────────
// Предел тела записи: событие — пара коротких полей.
export const PUT_BODY_LIMIT = 1024
const PUT_BODY = z.object({ status: z.enum(PROCESSING_STATUSES), at: z.string().max(64) }).strict()
// application/json, в том числе с параметрами (charset=utf-8).
const isJson = (value) => typeof value === 'string' && value.split(';')[0].trim().toLowerCase() === 'application/json'

const STATUS_LABELS = Object.freeze({ exported: 'выгружено', processing: 'в работе', done: 'обработано', failed: 'сбой обработки' })
export const PROCESSING_TEXT = Object.freeze({
  notFound: 'Заявка не найдена или недоступна этому ключу',
  badHash: 'Хеш корпуса — 64 знака 0–9 и a–f в нижнем регистре',
  mediaType: 'Тело — JSON: заголовок Content-Type: application/json',
  tooLarge: `Тело больше ${PUT_BODY_LIMIT} байт`,
  badJson: 'Тело — не JSON',
  badBody: `Тело — { "status": ${PROCESSING_STATUSES.map((s) => `"${s}"`).join(' | ')}, "at": "<время RFC 3339>" }: оба поля обязательны, других нет`,
  badAt: 'Время события at — RFC 3339 со смещением, например 2026-12-22T10:00:00.000Z',
  future: 'Время события at позже времени сервера больше чем на 5 минут',
  beforeRequest: 'Время события at раньше создания заявки',
  keyChanged: 'Ключ больше не действует: отозван, удалён или истёк срок во время запроса',
  conflict: (current) => `Запись уже в статусе ${current} (${STATUS_LABELS[current] ?? current}): переход в этот статус недопустим`,
  stale: 'Событие запоздало: его время раньше последней даты записи',
  badQuery: `Параметры — status, since, cursor, limit (1–${LIST_LIMIT_MAX})`,
  badStatus: `status — один или несколько через запятую: ${PROCESSING_STATUSES.join(', ')}`,
  badSince: 'since — время RFC 3339 со смещением',
  badCursor: 'cursor — значение next предыдущей страницы',
  badLimit: `limit — целое от 1 до ${LIST_LIMIT_MAX}`,
})

// Параметры сводки: только status, since, cursor, limit, каждый не больше одного раза.
const LIST_PARAMS = new Set(['status', 'since', 'cursor', 'limit'])
export function parseListQuery(query) {
  const q = query && typeof query === 'object' ? query : {}
  for (const [name, value] of Object.entries(q)) {
    if (!LIST_PARAMS.has(name) || typeof value !== 'string') return { error: PROCESSING_TEXT.badQuery }
  }
  const out = { statuses: null, since: null, cursor: null, limit: LIST_LIMIT_DEFAULT }
  if (q.status !== undefined) {
    const list = q.status.split(',').map((s) => s.trim())
    if (list.length === 0 || list.some((s) => !PROCESSING_STATUSES.includes(s))) return { error: PROCESSING_TEXT.badStatus }
    out.statuses = [...new Set(list)]
  }
  if (q.since !== undefined) {
    out.since = parseEventTime(q.since)
    if (out.since === null) return { error: PROCESSING_TEXT.badSince }
  }
  if (q.cursor !== undefined) {
    out.cursor = decodeCursor(q.cursor)
    if (!out.cursor) return { error: PROCESSING_TEXT.badCursor }
  }
  if (q.limit !== undefined) {
    if (!/^\d{1,4}$/.test(q.limit) || Number(q.limit) < 1 || Number(q.limit) > LIST_LIMIT_MAX) return { error: PROCESSING_TEXT.badLimit }
    out.limit = Number(q.limit)
  }
  return out
}
