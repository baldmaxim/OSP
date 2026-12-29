// «.md» к файлам заявок ДП/ДС и заявок на ДС на портале (lib/docCheckMd.js, миграции 20270411_doc_check_file_md и
// 20270425_request_file_md). Сотрудник; права и охват объектов решает база. Адреса — общие для обеих досок. Байты идут через API, а не по временной ссылке: файл маленький, а проверка UTF-8 нужна на сервере.
//
//   GET    /api/doc-check-md/requests/:requestId  — { items: [{ sourceId, id, size, uploadedAt, uploadedBy: { name, kind } }] };
//   GET    /api/doc-check-md/files/:sourceId      — текст .md (скачивание и просмотр), сверка с тем, что загружали;
//   PUT    /api/doc-check-md/files/:sourceId      — загрузить или заменить, тело — байты (до 5 МиБ): { changed, md };
//   DELETE /api/doc-check-md/files/:sourceId      — удалить: { deleted }.
//
// requestId — заявка любой из двух досок, sourceId — ID файла в s3_documents (любого, кроме текстового). Без своей базы нового портала и без миграции — 503 OSP_UNAVAILABLE: карточка заявки
// работает как раньше, без значков.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createDocCheckMd, DocCheckMdError, MD_CONTENT_TYPE, MD_MAX_BYTES } from '../lib/docCheckMd.js'
import { contentDisposition } from '../lib/docReviewFiles.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, dbDeadlineError } from '../lib/db.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'

export const DOC_CHECK_MD_LIST_URL = '/api/doc-check-md/requests/:requestId'
export const DOC_CHECK_MD_FILE_URL = '/api/doc-check-md/files/:sourceId'

const EMPLOYEE = { require: 'employee', deny: 'Только для сотрудников' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = z.string().regex(UUID_RE).transform((v) => v.toLowerCase())
const LIST_PARAMS = z.object({ requestId: uuid })
const FILE_PARAMS = z.object({ sourceId: uuid })
const RETRY_AFTER_SECONDS = 60

export const DOC_CHECK_MD_TEXT = Object.freeze({
  invalid: 'Неверный запрос',
  empty: 'Файл .md пустой',
  tooLarge: `Файл .md больше ${MD_MAX_BYTES / 1024 / 1024} МиБ`,
  encoding: 'Файл .md должен быть текстом в кодировке UTF-8',
  notFound: 'Файл не найден',
  forbidden: 'Нет права менять файлы этой заявки',
  notPdf: 'К текстовому файлу (md, txt, Word, rtf) расшифровка .md не прикладывается',
  notRequestFile: 'Текст .md прикладывается только к файлам заявки',
  requestDeleted: 'Заявка удалена: файлы только для чтения',
  objectMissing: 'Файла .md нет в хранилище — загрузите его заново',
  objectChanged: 'Файл .md в хранилище изменён после загрузки — выдача остановлена. Сообщите администратору портала',
  storage: 'Хранилище файлов временно недоступно, повторите через минуту',
  expired: 'Загрузка заняла слишком много времени — повторите',
})

// Отказ библиотеки → [код ответа, код, текст].
const REFUSALS = Object.freeze({
  empty: [400, 'bad_file', DOC_CHECK_MD_TEXT.empty],
  not_utf8: [400, 'bad_file', DOC_CHECK_MD_TEXT.encoding],
  nul: [400, 'bad_file', DOC_CHECK_MD_TEXT.encoding],
  too_large: [413, 'OSP_PAYLOAD_TOO_LARGE', DOC_CHECK_MD_TEXT.tooLarge],
  not_found: [404, 'not_found', DOC_CHECK_MD_TEXT.notFound],
  forbidden: [403, 'forbidden', DOC_CHECK_MD_TEXT.forbidden],
  not_pdf: [409, 'not_pdf', DOC_CHECK_MD_TEXT.notPdf],
  not_request_file: [409, 'not_request_file', DOC_CHECK_MD_TEXT.notRequestFile],
  request_deleted: [409, 'request_deleted', DOC_CHECK_MD_TEXT.requestDeleted],
  object_missing: [410, 'OSP_FILE_MISSING', DOC_CHECK_MD_TEXT.objectMissing],
  object_changed: [409, 'OSP_FILE_CHANGED', DOC_CHECK_MD_TEXT.objectChanged],
  readonly: [503, READONLY_CODE, READONLY_TEXT],
  upload_expired: [503, DB_UNAVAILABLE, DOC_CHECK_MD_TEXT.expired],
  storage_unavailable: [503, DB_UNAVAILABLE, DOC_CHECK_MD_TEXT.storage],
  schema_missing: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT],
  busy: [503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT],
})

// db — своя база нового портала (null на прежнем: маршруты есть, но отвечают 503). options — крючки тестов (afterPut,
// beforeCommit, dbOptions).
export function registerDocCheckMd(app, { config, db = null, getS3 = null, isReadOnly = () => false, options = {} }) {
  const store = db ? createDocCheckMd({ db, isReadOnly, getS3, bucket: config.s3?.bucket || '', options }) : null

  const problem = (reply, status, code, error) => {
    if (status === 503) reply.header('retry-after', String(RETRY_AFTER_SECONDS))
    return reply.code(status).header('cache-control', 'no-store').send({ error, code })
  }
  const bad = (reply) => problem(reply, 400, 'invalid', DOC_CHECK_MD_TEXT.invalid)
  const handle = (schema, work) => async (request, reply) => {
    if (!store) return problem(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT)
    const params = schema.safeParse(request.params)
    if (!params.success) return bad(reply)
    try {
      return await work(request, reply, params.data, request.auth.who)
    } catch (err) {
      if (dbDeadlineError(err)) return problem(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT)
      if (!(err instanceof DocCheckMdError) || !REFUSALS[err.kind]) throw err
      if (err.cause || err.kind === 'object_changed') {
        request.log.error({ route: request.routeOptions?.url, kind: err.kind, name: String(err.cause?.name || ''),
          code: String(err.cause?.code || '') }, 'doc-check md')
      }
      return problem(reply, ...REFUSALS[err.kind])
    }
  }

  // Автор: имя и вид (сотрудник или ключ выгрузки). Ключ объекта, отпечаток и ID учётки наружу не уходят.
  const item = (md) => ({
    sourceId: md.sourceId,
    id: md.id,
    size: Number(md.size),
    uploadedAt: md.uploadedAt,
    uploadedBy: { name: md.uploadedByName, kind: md.uploadedBy ? 'user' : 'key' },
  })

  const route = (method, url, handler, extra = {}, target = app) => target.route({
    method, url, exposeHeadRoute: false,
    config: { access: access.user({ ...EMPLOYEE, preBody: extra.preBody === true }) },
    handler,
    ...(extra.options || {}),
  })

  route('GET', DOC_CHECK_MD_LIST_URL, handle(LIST_PARAMS, async (request, reply, { requestId }, who) => {
    const items = await store.list(who, requestId)
    return reply.header('cache-control', 'no-store').send({ items: items.map(item) })
  }))

  route('GET', DOC_CHECK_MD_FILE_URL, handle(FILE_PARAMS, async (request, reply, { sourceId }, who) => {
    const file = await store.read(who, sourceId)
    return reply.headers({
      'content-type': MD_CONTENT_TYPE,
      'content-disposition': contentDisposition(file.name),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }).send(file.bytes)
  }))

  route('DELETE', DOC_CHECK_MD_FILE_URL, handle(FILE_PARAMS, async (request, reply, { sourceId }, who) => {
    const out = await store.remove(who, sourceId)
    return reply.header('cache-control', 'no-store').send({ deleted: out.deleted })
  }))

  // Тело — байты файла: своя область с одним разбором «*» в буфер; проверки входа — до чтения тела (preBody).
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MD_MAX_BYTES }, (req, body, done) => done(null, body))
    scope.setErrorHandler((err, request, reply) => {
      if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err?.statusCode === 413) return problem(reply, ...REFUSALS.too_large)
      if (err?.statusCode && err.statusCode < 500) return problem(reply, err.statusCode, 'invalid', DOC_CHECK_MD_TEXT.invalid)
      throw err
    })
    route('PUT', DOC_CHECK_MD_FILE_URL, handle(FILE_PARAMS, async (request, reply, { sourceId }, who) => {
      const out = await store.save({ who, sourceId, bytes: request.body })
      return reply.code(out.status === 'created' ? 201 : 200).header('cache-control', 'no-store')
        .send({ changed: out.status !== 'unchanged', md: item(out.md) })
    }), { preBody: true, options: { bodyLimit: MD_MAX_BYTES } }, scope)
  })

  return { store }
}
