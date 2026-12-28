// Методы ключа выгрузки «ИИ-анализа» (docs/DOC_CHECK_AI.md, разд. 3): очередь заданий, захват, файлы, результат и сбой. Регистрирует их
// registerDocReview (routes/docReview.js): проверка ключа, журнал вызовов, формат ошибок и очередь загрузок — общие с остальной
// выгрузкой. Переходы и отказы — lib/docCheckAi.js и функции базы doc_check_ai_*.
//
//   GET /analysis/queue                          — ждущие задания и свои в работе;
//   PUT /analysis/jobs/:jobId/claim              — захват и продление аренды: { corpusHash };
//   PUT /analysis/jobs/:jobId/files/:fileId      — файл результата: тело — байты (до 25 МиБ), имя — X-File-Name;
//   PUT /analysis/jobs/:jobId/result             — вердикт: { verdict, fileIds, documentIds };
//   PUT /analysis/jobs/:jobId/failure            — сбой: { code }.
// Выключатели OSP_DOC_REVIEW и OSP_DOC_CHECK_AI проверяются в guard раньше ключа. Тела — строгие: лишнее поле → 400, комментарий
// юриста ключом не меняется. ФИО в ответах нет.
import { z } from 'zod'
import { createDocCheckAi, DocCheckAiError, analysisFileType, KEY_FAILURE_CODES, MAX_JOB_FILES, MAX_RESULT_ITEMS, VERDICT_MAX_LENGTH } from '../lib/docCheckAi.js'
import { isUuid, SCHEMA_VERSION } from '../lib/docReviewData.js'
import { CORPUS_HASH_RE } from '../lib/docReviewCorpus.js'
import { MAX_FILE_BYTES, fileNameOk } from '../lib/docReviewMessages.js'
import { sendError, RETRY_AFTER_SECONDS } from '../lib/docReviewGuard.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from '../lib/db.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { DOC_REVIEW_SCOPE } from '../lib/apiKeys.js'

const BASE = '/api/doc-review/v1/analysis'
export const DOC_REVIEW_ANALYSIS_QUEUE_URL = `${BASE}/queue`
export const DOC_REVIEW_ANALYSIS_CLAIM_URL = `${BASE}/jobs/:jobId/claim`
export const DOC_REVIEW_ANALYSIS_FILE_URL = `${BASE}/jobs/:jobId/files/:fileId`
export const DOC_REVIEW_ANALYSIS_RESULT_URL = `${BASE}/jobs/:jobId/result`
export const DOC_REVIEW_ANALYSIS_FAILURE_URL = `${BASE}/jobs/:jobId/failure`

// Причины открытого маршрута (src/open-routes.js).
const reasonOf = (what) => `«ИИ-анализ» заявок ДП/ДС для программы на ПК: ${what}; поля, файлы заявки и реестр не меняются; межсистемный ключ API портала с разделом ${DOC_REVIEW_SCOPE} в заголовке X-API-Key (docs/DOC_CHECK_AI.md, разд. 3)`
export const DOC_REVIEW_ANALYSIS_QUEUE_REASON = reasonOf('очередь заданий на анализ; истёкшая аренда возвращает задание в очередь')
export const DOC_REVIEW_ANALYSIS_CLAIM_REASON = reasonOf('захват задания и продление аренды')
export const DOC_REVIEW_ANALYSIS_FILE_REASON = reasonOf('загрузка файла результата (до 25 МиБ) в своё задание')
export const DOC_REVIEW_ANALYSIS_RESULT_REASON = reasonOf('запись вердикта и ссылок на файлы своего задания')
export const DOC_REVIEW_ANALYSIS_FAILURE_REASON = reasonOf('запись сбоя своего задания')

const SMALL_BODY_LIMIT = 1024
// 20 000 знаков в JSON занимают до 12 байт каждый (\uXXXX парой); сверху — 20 ID.
export const RESULT_BODY_LIMIT = 256 * 1024

const CLAIM_BODY = z.object({ corpusHash: z.string().regex(CORPUS_HASH_RE) }).strict()
const ids = z.array(z.string().refine(isUuid).transform((v) => v.toLowerCase())).max(MAX_RESULT_ITEMS)
const RESULT_BODY = z.object({ verdict: z.string(), fileIds: ids, documentIds: ids }).strict()
const FAILURE_BODY = z.object({ code: z.enum(KEY_FAILURE_CODES) }).strict()

export const ANALYSIS_TEXT = Object.freeze({
  notFound: 'Задание не найдено',
  badClaim: 'Тело — { "corpusHash": "<64 знака 0–9 и a–f>" }, других полей нет',
  badResult: `Тело — { "verdict": "<текст>", "fileIds": […], "documentIds": […] }: текст 1–${VERDICT_MAX_LENGTH} знаков без крайних пробелов, файлов и ссылок вместе до ${MAX_RESULT_ITEMS} без повторов, других полей нет`,
  badFailure: `Тело — { "code": "<код>" }: ${KEY_FAILURE_CODES.join(', ')}; других полей нет`,
  tooLarge: 'Тело запроса слишком большое',
  empty: 'Тело — байты файла: пустой файл не принимается',
  badName: 'Имя файла — заголовок X-File-Name (UTF-8, кодирование процентами): непустое, до 255 знаков, без управляющих знаков и \\ / : * ? " < > |',
  fileTooLarge: `Файл больше ${MAX_FILE_BYTES / 1024 / 1024} МиБ`,
  mediaType: 'Тип файла не разрешён или не соответствует содержимому: pdf, docx, xlsx, md, txt, png, jpg',
  keyChanged: 'Ключ больше не действует: отозван, удалён или истёк срок во время запроса',
  storage: 'Хранилище файлов временно недоступно, повторите через минуту',
})

// Отказ библиотеки → [код ответа, код, текст, причина в журнале вызовов].
export const ANALYSIS_REFUSALS = Object.freeze({
  invalid: [400, 'OSP_BAD_REQUEST', 'Неверный запрос', 'bad_param'],
  key_invalid: [401, 'OSP_API_KEY_INVALID', ANALYSIS_TEXT.keyChanged, 'key_changed'],
  forbidden: [401, 'OSP_API_KEY_INVALID', ANALYSIS_TEXT.keyChanged, 'key_changed'],
  not_found: [404, 'OSP_NOT_FOUND', ANALYSIS_TEXT.notFound, 'not_found'],
  gone: [409, 'OSP_ANALYSIS_GONE', 'Задание отозвано или заменено новым, либо заявка удалена', 'analysis_gone'],
  request_deleted: [409, 'OSP_ANALYSIS_GONE', 'Заявка удалена', 'analysis_gone'],
  taken: [409, 'OSP_ANALYSIS_TAKEN', 'Задание в работе у другого ключа', 'analysis_taken'],
  corpus_changed: [409, 'OSP_ANALYSIS_CORPUS_CHANGED', 'Документы заявки изменились: corpusHash не совпадает с нынешним', 'analysis_corpus'],
  lease: [409, 'OSP_ANALYSIS_LEASE', 'Нет действующей аренды: возьмите задание снова и повторите', 'analysis_lease'],
  conflict: [409, 'OSP_ANALYSIS_CONFLICT', 'По этому заданию уже записан другой результат или другой исход', 'analysis_conflict'],
  file_conflict: [409, 'OSP_FILE_CONFLICT', 'fileId занят другим файлом: для нового файла нужен новый ID', 'file_conflict'],
  file_unavailable: [409, 'OSP_FILE_UNAVAILABLE', 'Файл недоступен: в fileIds — не из этого задания, в documentIds — не из документов заявки', 'file_unavailable'],
  file_limit: [409, 'OSP_ANALYSIS_FILE_LIMIT', `В задание уже загружено ${MAX_JOB_FILES} файлов`, 'file_limit'],
  media_type: [415, 'OSP_UNSUPPORTED_MEDIA_TYPE', ANALYSIS_TEXT.mediaType, 'bad_param'],
  readonly: [503, READONLY_CODE, READONLY_TEXT, 'read_only'],
  upload_expired: [503, DB_UNAVAILABLE, 'Загрузка заняла слишком много времени — повторите', null],
  storage_unavailable: [503, DB_UNAVAILABLE, ANALYSIS_TEXT.storage, 'storage_unavailable'],
  schema_missing: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, 'schema_missing'],
  busy: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, null],
})

// kit — общие части маршрутов выгрузки из routes/docReview.js: { guard, route, admitUpload, badId, badRequest, bodyErrors, send, isJson,
// jsonOnly }. options — крючки тестов (afterPut, beforeCommit, dbOptions).
export function registerDocReviewAnalysis(app, { config, db, getS3, isReadOnly, options = {}, kit }) {
  const { guard, route, admitUpload, badId, badRequest, bodyErrors, send, isJson, jsonOnly } = kit
  const ai = db ? createDocCheckAi({ db, isReadOnly, getS3, bucket: config.s3?.bucket || '', options }) : null
  app.decorateRequest('analysisUpload', null)

  const refuse = (request, reply, err) => {
    const known = ANALYSIS_REFUSALS[err.kind]
    if (!known) throw err
    const [status, code, error, reason] = known
    if (err.cause) {
      request.log.error({ kind: err.kind, name: String(err.cause?.name || 'Error'), code: String(err.cause?.code || '') }, 'doc-review analysis')
    }
    guard.note(request, { reason, rows: null })
    // Два отказа несут ещё и данные для повтора.
    if (err.kind === 'corpus_changed') return send(reply, status, { error, code, corpusHash: err.corpusHash })
    if (err.kind === 'file_unavailable') return send(reply, status, { error, code, documentIds: err.documentIds })
    return sendError(reply, status, code, error, status === 503 ? RETRY_AFTER_SECONDS : null)
  }
  const stored = (work) => async (request, reply) => {
    if (!ai) return sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    try {
      return await work(request, reply, request.docReview.key.id)
    } catch (err) {
      if (err instanceof DocCheckAiError) return refuse(request, reply, err)
      throw err
    }
  }
  // Ключ и ID задания — в onRequest, до чтения тела. false — отказ уже отправлен (сам reply из async-функции не возвращать под await:
  // он thenable и пропал бы).
  const jobAllowed = (call) => {
    const check = guard.check(call)
    return async (request, reply) => {
      if (!await check(request, reply)) return false
      if (!isUuid(request.params.jobId)) { badId(request, reply, 'задания'); return false }
      return true
    }
  }
  const jsonRoute = (url, call, reason, schema, badText, bodyLimit, work) => {
    const allowed = jobAllowed(call)
    route(url, call, reason, stored(async (request, reply, keyId) => {
      if (!isJson(request.headers['content-type'])) return jsonOnly(request, reply)
      const body = schema.safeParse(request.body)
      if (!body.success) return badRequest(request, reply, badText)
      return work(request, reply, { jobId: request.params.jobId.toLowerCase(), keyId, body: body.data })
    }), 'PUT', {
      bodyLimit,
      onRequest: async (request, reply) => { if (!await allowed(request, reply)) return reply },
      errorHandler: bodyErrors(ANALYSIS_TEXT.tooLarge),
    })
  }

  route(DOC_REVIEW_ANALYSIS_QUEUE_URL, 'analysis_queue', DOC_REVIEW_ANALYSIS_QUEUE_REASON, stored(async (request, reply, keyId) => {
    const items = await ai.queue(keyId)
    guard.note(request, { rows: items.length })
    return send(reply, 200, { schema: SCHEMA_VERSION, items })
  }))

  jsonRoute(DOC_REVIEW_ANALYSIS_CLAIM_URL, 'analysis_claim', DOC_REVIEW_ANALYSIS_CLAIM_REASON, CLAIM_BODY, ANALYSIS_TEXT.badClaim,
    SMALL_BODY_LIMIT, async (request, reply, { jobId, keyId, body }) => {
      const out = await ai.claim({ jobId, keyId, corpusHash: body.corpusHash })
      guard.note(request, { rows: 1 })
      return send(reply, 200, { schema: SCHEMA_VERSION, ...out })
    })

  jsonRoute(DOC_REVIEW_ANALYSIS_RESULT_URL, 'analysis_result', DOC_REVIEW_ANALYSIS_RESULT_REASON, RESULT_BODY, ANALYSIS_TEXT.badResult,
    RESULT_BODY_LIMIT, async (request, reply, { jobId, keyId, body }) => {
      const verdict = body.verdict.trim()
      const all = [...body.fileIds, ...body.documentIds]
      // U+0000 база не принимает, одиночный суррогат сохранила бы другим знаком. Длина — в кодовых точках, как char_length базы.
      const length = [...verdict].length
      if (length < 1 || length > VERDICT_MAX_LENGTH || verdict.includes('\u0000') || !verdict.isWellFormed()
        || all.length > MAX_RESULT_ITEMS || new Set(all).size !== all.length) {
        return badRequest(request, reply, ANALYSIS_TEXT.badResult)
      }
      const out = await ai.result({ jobId, keyId, verdict, fileIds: body.fileIds, documentIds: body.documentIds })
      guard.note(request, { rows: 1 })
      return send(reply, out.created ? 201 : 200, { schema: SCHEMA_VERSION, created: out.created, jobId: out.jobId, verdictAt: out.verdictAt })
    })

  jsonRoute(DOC_REVIEW_ANALYSIS_FAILURE_URL, 'analysis_failure', DOC_REVIEW_ANALYSIS_FAILURE_REASON, FAILURE_BODY, ANALYSIS_TEXT.badFailure,
    SMALL_BODY_LIMIT, async (request, reply, { jobId, keyId, body }) => {
      const out = await ai.failure({ jobId, keyId, code: body.code })
      guard.note(request, { rows: 1 })
      return send(reply, 200, { schema: SCHEMA_VERSION, changed: out.changed, jobId: out.jobId })
    })

  // Файл: тело — байты любого типа (своя область с одним разбором «*» в буфер). До тела: ключ, ID, имя и его расширение, место в очереди
  // загрузок. Content-Type запроса не используется: тип файла сервер выводит из расширения и сверяет с началом содержимого.
  const fileAllowed = jobAllowed('analysis_file')
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (req, payload, done) => done(null, payload))
    route(DOC_REVIEW_ANALYSIS_FILE_URL, 'analysis_file', DOC_REVIEW_ANALYSIS_FILE_REASON, stored(async (request, reply, keyId) => {
      const bytes = request.body
      if (!Buffer.isBuffer(bytes) || bytes.length < 1) return badRequest(request, reply, ANALYSIS_TEXT.empty)
      const out = await ai.upload({ jobId: request.params.jobId.toLowerCase(), fileId: request.params.fileId.toLowerCase(), keyId,
        name: request.analysisUpload.name, bytes })
      guard.note(request, { rows: 1 })
      return send(reply, out.created ? 201 : 200, { schema: SCHEMA_VERSION, created: out.created, file: out.file })
    }), 'PUT', {
      target: scope,
      bodyLimit: MAX_FILE_BYTES,
      onRequest: async (request, reply) => {
        if (!await fileAllowed(request, reply)) return reply
        if (!isUuid(request.params.fileId)) { badId(request, reply, 'файла'); return reply }
        // Имя — только ASCII с кодированием процентами: заголовки читаются как latin1.
        const rawName = String(request.headers['x-file-name'] ?? '')
        let name = null
        if (/^[\x21-\x7e]+$/.test(rawName)) { try { name = decodeURIComponent(rawName) } catch { name = null } }
        if (!fileNameOk(name)) { badRequest(request, reply, ANALYSIS_TEXT.badName); return reply }
        if (!analysisFileType(name)) {
          guard.note(request, { reason: 'bad_param', rows: null })
          sendError(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', ANALYSIS_TEXT.mediaType)
          return reply
        }
        if (!admitUpload(request, reply, MAX_FILE_BYTES, ANALYSIS_TEXT.fileTooLarge)) return reply
        request.analysisUpload = { name }
      },
      errorHandler: bodyErrors(ANALYSIS_TEXT.fileTooLarge, ANALYSIS_TEXT.mediaType),
    })
  })
}
