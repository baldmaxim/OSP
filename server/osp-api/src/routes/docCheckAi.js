// «ИИ-анализ» в карточке заявки ДП/ДС (docs/DOC_CHECK_AI.md, разд. 2; lib/docCheckAi.js, миграция 20270422_doc_check_ai_analysis).
// Юрист или администратор; охват заявки решает база: вне охвата и несуществующая — одинаковый 404.
//
//   GET    /api/doc-check-ai/requests/:requestId          — состояние: задание, вердикт с файлами, комментарий;
//   POST   /api/doc-check-ai/requests/:requestId/job      — оставить заявку на анализ или запросить повторно: { comment?, commentVersion?, contractId? };
//   DELETE /api/doc-check-ai/requests/:requestId/job      — отозвать ждущую заявку;
//   PUT    /api/doc-check-ai/requests/:requestId/comment  — комментарий юриста: { text, version }, пустой текст удаляет;
//   GET    /api/doc-check-ai/files/:fileId/link           — временная ссылка на файл анализа (?download=1 — скачивание).
//
// Как у прочих маршрутов с входом, у POST, PUT и DELETE тело — объект JSON: без значений — {} (app.js, authenticate).
//
// Выключено (OSP_DOC_CHECK_AI) — 503 до проверки входа и без обращения к базе. Без своей базы нового портала и без миграции — тоже 503:
// карточка заявки работает как раньше.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createDocCheckAi, DocCheckAiError, COMMENT_MAX_LENGTH } from '../lib/docCheckAi.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, dbDeadlineError } from '../lib/db.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'

export const DOC_CHECK_AI_STATE_URL = '/api/doc-check-ai/requests/:requestId'
export const DOC_CHECK_AI_JOB_URL = '/api/doc-check-ai/requests/:requestId/job'
export const DOC_CHECK_AI_COMMENT_URL = '/api/doc-check-ai/requests/:requestId/comment'
export const DOC_CHECK_AI_LINK_URL = '/api/doc-check-ai/files/:fileId/link'

const LAWYER = { require: 'lawyerOrAdmin', deny: 'Только для юристов и администраторов' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = z.string().regex(UUID_RE).transform((v) => v.toLowerCase())
const REQUEST_PARAMS = z.object({ requestId: uuid })
const FILE_PARAMS = z.object({ fileId: uuid })
// 4000 знаков в JSON занимают до 12 байт каждый.
const BODY_LIMIT = 64 * 1024
const RETRY_AFTER_SECONDS = 60

// Текст комментария: без крайних пробелов, до 4000 знаков (кодовых точек, как char_length базы), без U+0000 и одиночных суррогатов.
const commentText = z.string().transform((v) => v.trim())
  .refine((v) => [...v].length <= COMMENT_MAX_LENGTH && !v.includes('\u0000') && v.isWellFormed())
const version = z.number().int().min(0).max(2_147_483_647)
// contractId — основной договор заявки на ДС: UUID — выбрал юрист, null — без договора, нет поля — находит портал.
const JOB_BODY = z.object({ comment: commentText.optional(), commentVersion: version.optional(), contractId: uuid.nullable().optional() }).strict()
  .refine((v) => (v.comment === undefined) === (v.commentVersion === undefined))
const COMMENT_BODY = z.object({ text: commentText, version }).strict()
// Перечни полей для снимка прав (lib/access.js). Они ничего не отклоняют и не отбрасывают: тело проверяют JOB_BODY и COMMENT_BODY выше,
// с отказом в общем виде { error, code }.
const JOB_FIELDS = z.object({ comment: z.unknown().optional(), commentVersion: z.unknown().optional(), contractId: z.unknown().optional() }).passthrough()
const COMMENT_FIELDS = z.object({ text: z.unknown().optional(), version: z.unknown().optional() }).passthrough()

export const DOC_CHECK_AI_TEXT = Object.freeze({
  off: 'ИИ-анализ выключен на сервере',
  invalid: `Неверный запрос. Комментарий — до ${COMMENT_MAX_LENGTH} знаков`,
  notFound: 'Заявка не найдена',
  fileNotFound: 'Файл не найден',
  forbidden: 'Нет права на ИИ-анализ',
  jobActive: 'Заявка на анализ уже ждёт или в работе',
  jobProcessing: 'Анализ уже выполняется — отозвать нельзя',
  commentConflict: 'Комментарий уже изменён другим пользователем',
  requestDeleted: 'Заявка удалена: только чтение',
  contractChanged: 'Список договоров изменился — выберите договор ещё раз',
  objectMissing: 'Файла нет в хранилище',
  objectChanged: 'Файл в хранилище изменён после загрузки — открыть его нельзя. Сообщите администратору.',
  storage: 'Хранилище файлов временно недоступно, повторите через минуту',
})

// Отказ библиотеки → [код ответа, код, текст].
const REFUSALS = Object.freeze({
  invalid: [400, 'invalid', DOC_CHECK_AI_TEXT.invalid],
  forbidden: [403, 'forbidden', DOC_CHECK_AI_TEXT.forbidden],
  not_found: [404, 'not_found', DOC_CHECK_AI_TEXT.notFound],
  job_active: [409, 'job_active', DOC_CHECK_AI_TEXT.jobActive],
  job_processing: [409, 'job_processing', DOC_CHECK_AI_TEXT.jobProcessing],
  comment_conflict: [409, 'comment_conflict', DOC_CHECK_AI_TEXT.commentConflict],
  request_deleted: [409, 'request_deleted', DOC_CHECK_AI_TEXT.requestDeleted],
  contract_changed: [409, 'contract_changed', DOC_CHECK_AI_TEXT.contractChanged],
  object_missing: [404, 'not_found', DOC_CHECK_AI_TEXT.objectMissing],
  object_changed: [409, 'OSP_FILE_CHANGED', DOC_CHECK_AI_TEXT.objectChanged],
  readonly: [503, READONLY_CODE, READONLY_TEXT],
  storage_unavailable: [503, DB_UNAVAILABLE, DOC_CHECK_AI_TEXT.storage],
  schema_missing: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT],
  busy: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT],
})

// db — своя база нового портала (null на прежнем: маршруты есть, но отвечают 503). options — крючки тестов (dbOptions).
export function registerDocCheckAi(app, { config, db = null, getS3 = null, isReadOnly = () => false, options = {} }) {
  const store = db ? createDocCheckAi({ db, isReadOnly, getS3, bucket: config.s3?.bucket || '', options }) : null
  const enabled = () => config.docCheckAi?.enabled === true

  const problem = (reply, status, code, error, extra = {}) => {
    if (status === 503) reply.header('retry-after', String(RETRY_AFTER_SECONDS))
    return reply.code(status).header('cache-control', 'no-store').send({ error, code, ...extra })
  }
  const bad = (reply) => problem(reply, 400, 'invalid', DOC_CHECK_AI_TEXT.invalid)

  const handle = (schema, work, { body = null, status: success = 200, notFound = DOC_CHECK_AI_TEXT.notFound } = {}) => async (request, reply) => {
    if (!store) return problem(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT)
    const params = schema.safeParse(request.params)
    const input = body ? body.safeParse(request.body ?? {}) : null
    if (!params.success || input?.success === false) return bad(reply)
    try {
      const out = await work({ ...params.data, body: input?.data, query: request.query }, request.auth.who)
      return reply.code(success).header('cache-control', 'no-store').send(out)
    } catch (err) {
      if (dbDeadlineError(err)) return problem(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT)
      if (!(err instanceof DocCheckAiError) || !REFUSALS[err.kind]) throw err
      if (err.cause || err.kind === 'object_changed') {
        request.log.error({ route: request.routeOptions?.url, kind: err.kind, name: String(err.cause?.name || ''),
          code: String(err.cause?.code || '') }, 'doc-check ai')
      }
      const [status, code, error] = REFUSALS[err.kind]
      if (err.kind === 'comment_conflict') {
        return problem(reply, status, code, error, { comment: err.comment, commentVersion: err.commentVersion })
      }
      return problem(reply, status, code, err.kind === 'not_found' ? notFound : error)
    }
  }

  const route = (method, url, handler, { fields = null, ...extra } = {}) => app.route({
    method, url, exposeHeadRoute: false,
    config: { access: access.user(LAWYER), ...(fields ? { body: fields } : {}) },
    onRequest: async (request, reply) => {
      if (!enabled()) return problem(reply, 503, DB_UNAVAILABLE, DOC_CHECK_AI_TEXT.off)
    },
    // Негодное тело (не JSON, чужой тип, больше предела) — в том же виде, что прочие отказы.
    errorHandler: (err, request, reply) => {
      if (err?.statusCode >= 400 && err?.statusCode < 500) return problem(reply, err.statusCode, 'invalid', DOC_CHECK_AI_TEXT.invalid)
      throw err
    },
    handler,
    ...extra,
  })

  route('GET', DOC_CHECK_AI_STATE_URL, handle(REQUEST_PARAMS, ({ requestId }, who) => store.state(who, requestId)))

  route('POST', DOC_CHECK_AI_JOB_URL, handle(REQUEST_PARAMS, ({ requestId, body }, who) =>
    store.createJob(who, requestId, { comment: body.comment ?? null, version: body.commentVersion ?? null, contractId: body.contractId }),
  { body: JOB_BODY, status: 201 }), { fields: JOB_FIELDS, bodyLimit: BODY_LIMIT })

  route('DELETE', DOC_CHECK_AI_JOB_URL, handle(REQUEST_PARAMS, ({ requestId }, who) => store.withdraw(who, requestId)))

  route('PUT', DOC_CHECK_AI_COMMENT_URL, handle(REQUEST_PARAMS, ({ requestId, body }, who) =>
    store.saveComment(who, requestId, body), { body: COMMENT_BODY }), { fields: COMMENT_FIELDS, bodyLimit: BODY_LIMIT })

  route('GET', DOC_CHECK_AI_LINK_URL, handle(FILE_PARAMS, ({ fileId, query }, who) =>
    store.link(who, fileId, { download: query?.download === '1' }), { notFound: DOC_CHECK_AI_TEXT.fileNotFound }))

  return { store }
}
