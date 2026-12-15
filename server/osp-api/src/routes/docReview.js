// GET /api/doc-review/v1/{me,index,requests/:id,contracts/:id,files/:id} и HEAD …/files/:id — API выгрузки заявок ДП/ДС для программы
// на ПК (ТЗ «API выгрузки заявок ДП/ДС», раздел 4): только чтение, по ключу API портала с разделом doc_review, в заголовке X-API-Key.
// Проверка ключа и журнал вызовов — src/lib/docReviewGuard.js, пакеты и индекс — src/lib/docReviewData.js (один снимок базы),
// Range, If-Range и заголовки файла — src/lib/docReviewFiles.js.
//
//   GET /me                — проверка ключа: название, раздел, срок (ТЗ, п. 4.1);
//   GET /index             — все заявки и записи реестра в охвате с хешами; ETag = хеш тела, If-None-Match → 304 (п. 4.2);
//   GET /requests/:id      — пакет заявки (п. 4.3);   GET /contracts/:id — пакет записи реестра (п. 4.4);
//   GET, HEAD /files/:id   — оригинал файла из хранилища с докачкой (п. 4.6), описан ниже.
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
// Функции и таблица отметок о прочтении (doc_check_talk_*), запись в базу из этих маршрутов не используются: данные
// читаются только createDocReviewData (db.read), в журнал пишет только apiKeys.logCall.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { access } from '../lib/access.js'
import { createDocReviewData, isUuid, SCHEMA_VERSION, INDEX_TOO_LARGE } from '../lib/docReviewData.js'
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

// Причины открытого маршрута (src/open-routes.js): ключ, заголовок, только чтение, ссылка на ТЗ.
const reasonOf = (what, clause) => `Выгрузка заявок ДП/ДС для программы на ПК: ${what}; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key, только чтение (ТЗ «API выгрузки заявок ДП/ДС», ${clause})`
export const DOC_REVIEW_ME_REASON = reasonOf('проверка ключа', 'п. 4.1')
export const DOC_REVIEW_INDEX_REASON = reasonOf('индекс заявок и записей реестра с хешами', 'п. 4.2')
export const DOC_REVIEW_REQUEST_REASON = reasonOf('пакет заявки', 'п. 4.3')
export const DOC_REVIEW_CONTRACT_REASON = reasonOf('пакет записи реестра', 'п. 4.4')
export const DOC_REVIEW_FILE_REASON = reasonOf('оригинал файла из пакета с докачкой (Range)', 'п. 4.6')
export const DOC_REVIEW_FILE_HEAD_REASON = reasonOf('заголовки оригинала файла из пакета без содержимого', 'п. 4.6')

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

export function registerDocReview(app, { config, db, limiters, apiKeys, getS3 = null, options = {}, now = Date.now }) {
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

  const route = (url, call, reason, handler, method = 'GET') => app.route({
    method, url, exposeHeadRoute: false,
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

  return { guard, data }
}
