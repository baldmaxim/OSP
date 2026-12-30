// OpenAPI выгрузки заявок ДП/ДС (docs/doc-review-api.v1.yaml, OpenAPI 3.1) и инструкция (docs/DOC_REVIEW_API.md) против кода и ТЗ
// «API выгрузки заявок ДП/ДС» (п. 4.1–4.11, 8). Без базы и без Docker. Проверяем обещанное:
//   • методы OpenAPI — ровно зарегистрированные маршруты выгрузки (GET me, index, requests/{id}, contracts/{id}, files/{id}, HEAD files/{id} и
//     журнал обработки ИИ: PUT requests/{id}/processing/{corpusHash}, GET requests/{id}/processing, GET processing; сообщение в
//     обсуждение: PUT requests/{id}/messages/{messageId} и черновик вложения PUT requests/{id}/files/{fileId}; «.md»: PUT files/{id}/md;
//     «ИИ-анализ»: GET analysis/queue и PUT analysis/jobs/{jobId}/claim, …/files/{fileId}, …/result, …/failure);
//   • схемы ответов описывают ровно поля из перечня тестов пакетов (tests/osp-api/lib/doc-review-shapes.mjs — один источник): те же имена,
//     типы, форматы и допустимые null; все поля обязательны (каждое поле присутствует всегда, ТЗ, раздел 4);
//   • словари значений (тип и этап заявки, вид и статус записи реестра, категории файлов, события и поля истории, роли, приоритет, статусы
//     журнала обработки) совпадают с тем, что записано в миграциях и коде портала; коды ошибок — перечень ТЗ, п. 4.8; набор кодов ответа
//     каждого метода — по ТЗ; у методов «ИИ-анализа» коды отказов, тексты и словарь сбоев — как в сервере;
//   • примеры в документе проходят проверку по своим схемам, hash примеров пакетов — настоящий хеш состояния, hash в индексе и ETag индекса
//     совпадают с примерами пакетов и индекса, corpusHash заявки — хеш корпуса по примерам пакетов её записей (цепочка не оборвана), примеры
//     журнала обработки согласованы со статусами и датами, текстовые ошибки примеров — те же, что отдаёт сервер;
//   • в документе и инструкции нет настоящих ключей; инструкция называет каждый метод, каждый код ошибки, настройки сервера и OpenAPI.
// Проверка настоящих пакетов на настоящей базе по этим схемам — tests/osp-api/doc-review-data.test.mjs, настоящих ответов «ИИ-анализа» —
// tests/osp-api/doc-check-ai-key.test.mjs.
import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSchema } from './lib/openapi-check.mjs'
import {
  NULLABLE, ME, INDEX, REQUEST_PACKAGE, CONTRACT_PACKAGE, REQUEST_TYPES, REQUEST_STATUSES, RECORD_TYPES,
  PROCESSING_STATUS_VALUES, PROCESSING_RECORD, PROCESSING_PUT_RESULT, REQUEST_PROCESSING, PROCESSING_LIST, MESSAGE_PUT_RESULT,
  FILE_PUT_RESULT, MD_PUT_RESULT,
} from './lib/doc-review-shapes.mjs'
import { stateHash, etagOf } from '../../server/osp-api/src/lib/docReviewHash.js'
import { corpusFromPackages, corpusHashOf } from '../../server/osp-api/src/lib/docReviewCorpus.js'
import { STATUS_OPTIONS } from '../../src/utils/contractStatus.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const noDeps = !fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) && 'нет зависимостей: npm ci --prefix server/osp-api'
const BASE = '/api/doc-review/v1'

// Литералы «'a', 'b'» из первой группы регулярного выражения.
const literals = (text, re) => {
  const m = re.exec(text)
  assert.ok(m, `в тексте нет ${re}`)
  return [...m[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map((x) => x[1])
}
const sorted = (list) => [...list].sort()

// Верхнеуровневые запятые строки (вне скобок и кавычек SQL).
function splitTop(text) {
  const parts = []
  let depth = 0
  let quote = false
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === "'") quote = false; continue }
    if (c === "'") quote = true
    else if (c === '(' || c === '[') depth += 1
    else if (c === ')' || c === ']') depth -= 1
    else if (c === ',' && depth === 0) { parts.push(text.slice(from, i).trim()); from = i + 1 }
  }
  parts.push(text.slice(from).trim())
  return parts
}

describe('OpenAPI выгрузки заявок ДП/ДС и инструкция: методы, поля, словари, коды, примеры', { skip: noDeps }, () => {
  let doc
  let components
  let routes
  let yamlText

  const resolve = (schema) => {
    let s = schema
    while (s && s.$ref) {
      const name = String(s.$ref).replace('#/components/schemas/', '')
      s = components.schemas[name]
      assert.ok(s, `нет схемы ${schema.$ref}`)
    }
    return s
  }
  // Допускает ли схема null и что остаётся без него.
  function unwrapNullable(schema) {
    const s = resolve(schema)
    if (Array.isArray(s.type) && s.type.includes('null')) return { nullable: true, schema: { ...s, type: s.type.filter((t) => t !== 'null')[0] } }
    if (s.anyOf) {
      const rest = s.anyOf.filter((a) => !(a.type === 'null'))
      if (rest.length !== s.anyOf.length) {
        assert.equal(rest.length, 1, 'anyOf с null — ровно одна ветка кроме null')
        return { nullable: true, schema: rest[0] }
      }
    }
    return { nullable: false, schema: s }
  }
  // Форма из tests/osp-api/lib/doc-review-shapes.mjs ↔ схема OpenAPI: поля, типы, форматы, допустимые null.
  function sameAs(shape, schema, where) {
    if (shape && shape[NULLABLE]) {
      const { nullable, schema: inner } = unwrapNullable(schema)
      assert.ok(nullable, `${where}: значение допускает null, а схема — нет`)
      return sameAs(shape[NULLABLE], inner, where)
    }
    if (typeof shape === 'function') {
      if (shape.kind === 'any') {
        const s = resolve(schema)
        assert.equal(s.type, undefined, `${where}: любое значение — схема без type`)
        return
      }
      const { nullable, schema: s0 } = unwrapNullable(schema)
      assert.equal(nullable, false, `${where}: схема допускает null, а поле — нет`)
      const s = resolve(s0)
      switch (shape.kind) {
        case 'uuid': assert.deepEqual([s.type, s.format], ['string', 'uuid'], where); break
        case 'string': assert.equal(s.type, 'string', where); break
        case 'integer': assert.equal(s.type, 'integer', where); break
        case 'boolean': assert.equal(s.type, 'boolean', where); break
        case 'date-time': assert.deepEqual([s.type, s.format], ['string', 'date-time'], where); break
        case 'date': assert.deepEqual([s.type, s.format], ['string', 'date'], where); break
        case 'hex64': assert.deepEqual([s.type, s.pattern], ['string', '^[0-9a-f]{64}$'], where); break
        case 'enum': assert.deepEqual(s.enum, shape.values, `${where}: перечень значений`); break
        default: assert.fail(`${where}: неизвестный вид поля ${shape.kind}`)
      }
      return
    }
    const { nullable, schema: s0 } = unwrapNullable(schema)
    assert.equal(nullable, false, `${where}: схема допускает null, а значение — нет`)
    const s = resolve(s0)
    if (Array.isArray(shape)) {
      assert.equal(s.type, 'array', where)
      return sameAs(shape[0], s.items, `${where}[]`)
    }
    assert.equal(s.type, 'object', where)
    assert.deepEqual(sorted(Object.keys(s.properties)), sorted(Object.keys(shape)), `${where}: поля схемы и перечня ТЗ`)
    assert.deepEqual(sorted(s.required), sorted(Object.keys(shape)), `${where}: обязательны все поля (каждое поле присутствует всегда)`)
    for (const key of Object.keys(shape)) sameAs(shape[key], s.properties[key], `${where}.${key}`)
  }
  const dictionary = (name) => {
    const s = components.schemas[name]
    assert.ok(s?.['x-dictionary'], `у схемы ${name} нет x-dictionary`)
    const values = s['x-dictionary'].map((e) => e.value)
    assert.equal(new Set(values).size, values.length, `${name}: значения словаря не повторяются`)
    for (const e of s['x-dictionary']) assert.ok(typeof e.title === 'string' && e.title.length > 2, `${name}.${e.value}: нет названия`)
    return values
  }
  const responseSchema = (status, op) => {
    const r = op.responses[status]
    const resolved = r.$ref ? doc.components.responses[r.$ref.split('/').pop()] : r
    return resolved
  }

  before(async () => {
    const { default: yaml } = await import('js-yaml')
    yamlText = read('docs', 'doc-review-api.v1.yaml')
    doc = yaml.load(yamlText)
    components = doc.components
    // Маршруты — настоящие: Fastify с проверкой прав (installAccess) и регистрацией выгрузки, без базы.
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { installAccess } = await import(path.join(SERVER, 'src', 'lib', 'access.js'))
    const { OPEN_ROUTES } = await import(path.join(SERVER, 'src', 'open-routes.js'))
    const { createRateLimit } = await import(path.join(SERVER, 'src', 'lib', 'limits.js'))
    const { registerDocReview } = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    const limiters = { authFail: createRateLimit({ max: 5, windowMs: 60_000 }), docReviewRate: createRateLimit({ max: 5, windowMs: 60_000 }) }
    const app = Fastify({ logger: false })
    installAccess(app, { authenticate: () => assert.fail('вход пользователя не нужен'), limiters, openRoutes: OPEN_ROUTES })
    registerDocReview(app, { config: { docReview: { enabled: true } }, db: null, limiters, apiKeys: {} })
    await app.ready()
    routes = app.accessTable.filter((r) => r.url.startsWith(BASE)).map((r) => `${r.method} ${r.url.slice(BASE.length).replace(/:(\w+)/g, '{$1}')}`)
    await app.close()
  })

  it('документ — OpenAPI 3.1: сервер, ключ только в заголовке X-API-Key, все ссылки разрешаются, operationId уникальны', () => {
    assert.match(doc.openapi, /^3\.1\.\d+$/)
    assert.equal(doc.info.version, '1.5.0')
    assert.deepEqual(doc.servers.map((s) => s.url), ['https://tender.su10.ru/api/doc-review/v1'])
    assert.deepEqual(doc.security, [{ ApiKey: [] }])
    assert.deepEqual(doc.components.securitySchemes.ApiKey, { ...doc.components.securitySchemes.ApiKey, type: 'apiKey', in: 'header', name: 'X-API-Key' })
    // Ключ не передаётся ни в параметрах адреса, ни где-либо ещё: параметры адреса есть только у сводки журнала обработки, и среди них нет ключа.
    const queries = []
    for (const [url, ops] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        for (const param of op.parameters || []) {
          const found = param.$ref ? doc.components.parameters[param.$ref.split('/').pop()] : param
          if (found.in === 'query') queries.push(`${method} ${url} ${found.name}`)
        }
      }
    }
    assert.deepEqual(queries.sort(), ['get /processing cursor', 'get /processing limit', 'get /processing since', 'get /processing status'],
      'параметры адреса — только у сводки журнала; ключ в ?key= не принимается')
    assert.ok(!/"in":"query"/.test(JSON.stringify(doc.components.parameters)), 'общих параметров адреса нет')
    const ids = []
    const walk = (value) => {
      if (Array.isArray(value)) return value.forEach(walk)
      if (!value || typeof value !== 'object') return
      if (typeof value.$ref === 'string') {
        const parts = value.$ref.replace(/^#\//, '').split('/')
        let target = doc
        for (const part of parts) { target = target?.[part]; assert.ok(target !== undefined, `ссылка ${value.$ref} не разрешается`) }
      }
      if (typeof value.operationId === 'string') ids.push(value.operationId)
      Object.values(value).forEach(walk)
    }
    walk(doc)
    assert.equal(ids.length, 17)
    assert.equal(new Set(ids).size, ids.length)
  })

  it('методы OpenAPI — ровно зарегистрированные маршруты выгрузки: семнадцать строк, из них записывают восемь PUT — журнал обработки, сообщение в обсуждение, черновик вложения, «.md» к PDF и четыре метода задания «ИИ-анализа»', () => {
    const declared = Object.entries(doc.paths).flatMap(([url, ops]) => Object.keys(ops).map((method) => `${method.toUpperCase()} ${url}`))
    assert.deepEqual(sorted(declared), sorted(routes))
    assert.deepEqual(sorted(routes), sorted([
      'GET /me', 'GET /index', 'GET /requests/{id}', 'GET /contracts/{id}', 'GET /files/{id}', 'HEAD /files/{id}',
      'PUT /requests/{id}/processing/{corpusHash}', 'GET /requests/{id}/processing', 'GET /processing', 'PUT /requests/{id}/messages/{messageId}',
      'PUT /requests/{id}/files/{fileId}', 'PUT /files/{id}/md', 'GET /analysis/queue', 'PUT /analysis/jobs/{jobId}/claim',
      'PUT /analysis/jobs/{jobId}/files/{fileId}', 'PUT /analysis/jobs/{jobId}/result', 'PUT /analysis/jobs/{jobId}/failure',
    ]))
    for (const [url, ops] of Object.entries(doc.paths)) {
      for (const method of Object.keys(ops)) {
        const write = method === 'put' && ['/requests/{id}/processing/{corpusHash}', '/requests/{id}/messages/{messageId}', '/requests/{id}/files/{fileId}', '/files/{id}/md',
          '/analysis/jobs/{jobId}/claim', '/analysis/jobs/{jobId}/files/{fileId}', '/analysis/jobs/{jobId}/result', '/analysis/jobs/{jobId}/failure'].includes(url)
        assert.ok(write || ['get', 'head'].includes(method), `${method} ${url}: кроме перечисленных записей — только чтение`)
      }
    }
    // Права записи не шире обещанных: журнал обработки, сообщения в обсуждение, «.md» к PDF и задания «ИИ-анализа»; карточка, файлы и
    // реестр — только чтение.
    assert.match(doc.info.description, /Изменить через этот доступ можно четыре вещи: журнал обработки ИИ/)
    assert.match(doc.info.description, /сообщения в обсуждение карточки заявки/)
    assert.match(doc.info.description, /задания «ИИ-анализа»/)
    assert.ok(!/Только чтение \(/.test(doc.info.description), 'прежняя фраза «Только чтение (GET, HEAD)» убрана')
    assert.ok(!/не хранит состояние клиента/.test(doc.info.description), 'прежняя фраза «не хранит состояние клиента» убрана: журнал обработки сервер хранит')
  })

  it('схемы ответов — ровно поля из перечня тестов пакетов: имена, типы, форматы, допустимые null, все поля обязательны', () => {
    sameAs(ME, components.schemas.Me, 'me')
    sameAs(INDEX, components.schemas.Index, 'index')
    sameAs(REQUEST_PACKAGE, components.schemas.RequestPackage, 'requestPackage')
    sameAs(CONTRACT_PACKAGE, components.schemas.ContractPackage, 'contractPackage')
    // Журнал обработки: запись, ответ записи, журнал заявки, сводка.
    sameAs(PROCESSING_RECORD, components.schemas.ProcessingRecord, 'processingRecord')
    sameAs(PROCESSING_PUT_RESULT, components.schemas.ProcessingPutResult, 'processingPutResult')
    sameAs(REQUEST_PROCESSING, components.schemas.RequestProcessing, 'requestProcessing')
    sameAs(PROCESSING_LIST, components.schemas.ProcessingList, 'processingList')
    // Тело записи: status и at обязательны (at — решение владельца 23.12.2026); лишних полей нет (сервер строг), at — время со смещением.
    const put = components.schemas.ProcessingPut
    assert.deepEqual([put.type, put.additionalProperties, put.required, Object.keys(put.properties)], ['object', false, ['status', 'at'], ['status', 'at']])
    assert.deepEqual(put.properties.status, { $ref: '#/components/schemas/ProcessingStatus' })
    assert.deepEqual([put.properties.at.type, put.properties.at.format], ['string', 'date-time'])
    // corpusHash — обязательное поле с форматом хеша (в элементе индекса и в пакете заявки; sameAs выше сверил его с перечнем).
    assert.deepEqual([components.schemas.CorpusHash.type, components.schemas.CorpusHash.pattern], ['string', '^[0-9a-f]{64}$'])
    assert.ok(components.schemas.RequestPackage.required.includes('corpusHash'))
    assert.ok(components.schemas.Index.properties.requests.items.required.includes('corpusHash'))
    // Методы ссылаются на эти схемы.
    const body = (url, method = 'get', status = '200') => responseSchema(status, doc.paths[url][method]).content['application/json'].schema
    assert.deepEqual(body('/me'), { $ref: '#/components/schemas/Me' })
    assert.deepEqual(body('/index'), { $ref: '#/components/schemas/Index' })
    assert.deepEqual(body('/requests/{id}'), { $ref: '#/components/schemas/RequestPackage' })
    assert.deepEqual(body('/contracts/{id}'), { $ref: '#/components/schemas/ContractPackage' })
    const putUrl = '/requests/{id}/processing/{corpusHash}'
    assert.deepEqual(body(putUrl, 'put', '200'), { $ref: '#/components/schemas/ProcessingPutResult' })
    assert.deepEqual(body(putUrl, 'put', '201'), { $ref: '#/components/schemas/ProcessingPutResult' })
    assert.deepEqual(doc.paths[putUrl].put.requestBody.content['application/json'].schema, { $ref: '#/components/schemas/ProcessingPut' })
    assert.equal(doc.paths[putUrl].put.requestBody.required, true)
    assert.deepEqual(body('/requests/{id}/processing'), { $ref: '#/components/schemas/RequestProcessing' })
    assert.deepEqual(body('/processing'), { $ref: '#/components/schemas/ProcessingList' })
  })

  it('отправка сообщения: тело и ответ — по коду; message — та же схема, что в пакете; примеры и тексты ошибок — из сервера', async () => {
    sameAs(MESSAGE_PUT_RESULT, components.schemas.MessagePutResult, 'messagePutResult')
    const op = doc.paths['/requests/{id}/messages/{messageId}'].put
    const put = components.schemas.MessagePut
    assert.deepEqual([put.type, put.additionalProperties, put.required, Object.keys(put.properties)], ['object', false, undefined, ['text', 'fileIds']])
    assert.deepEqual([put.properties.fileIds.type, put.properties.fileIds.maxItems], ['array', 20])
    assert.deepEqual(op.requestBody.content['application/json'].schema, { $ref: '#/components/schemas/MessagePut' })
    assert.equal(op.requestBody.required, true)
    assert.deepEqual(components.schemas.MessagePutResult.properties.message, { $ref: '#/components/schemas/Message' })
    for (const sample of Object.values(op.requestBody.content['application/json'].examples)) {
      // maxItems проверка схем (lib/openapi-check.mjs) не знает — предел сверен выше, пример проверяется по схеме без него.
      const { maxItems, ...fileIds } = put.properties.fileIds
      assert.ok((sample.value.fileIds || []).length <= maxItems)
      assert.deepEqual(checkSchema({ ...put, properties: { ...put.properties, fileIds } }, sample.value, components), [], 'MessagePut')
    }
    const results = ['201', '200'].map((status) => {
      assert.deepEqual(op.responses[status].content['application/json'].schema, { $ref: '#/components/schemas/MessagePutResult' })
      return Object.values(op.responses[status].content['application/json'].examples)[0].value
    })
    for (const value of results) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/MessagePutResult' }, value, components), [], 'MessagePutResult')
    assert.deepEqual(results.map((r) => r.created), [true, false])
    assert.deepEqual(results[1].message, results[0].message, 'повтор отдаёт прежнее сообщение')
    assert.equal(results[0].message.author.id, null)
    assert.deepEqual(results[0].message.fileIds, [])

    const { MESSAGE_TEXT, MESSAGE_BODY_LIMIT, PROCESSING_TEXT } = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    const named = (name) => components.responses[name].content['application/json'].examples
    assert.deepEqual(named('MessageConflict').conflict.value, { error: MESSAGE_TEXT.conflict, code: 'OSP_MESSAGE_CONFLICT' })
    assert.deepEqual(named('MessageConflict').deleted.value, { error: MESSAGE_TEXT.deleted, code: 'OSP_REQUEST_DELETED' })
    assert.deepEqual(named('MessageTooLarge').tooLarge.value, { error: MESSAGE_TEXT.tooLarge, code: 'OSP_PAYLOAD_TOO_LARGE' })
    assert.equal(MESSAGE_BODY_LIMIT, 20 * 1024)
    assert.deepEqual(named('MessageConflict').fileUnavailable.value, { error: MESSAGE_TEXT.fileUnavailable, code: 'OSP_FILE_UNAVAILABLE' })
    assert.equal(named('BadRequest').badMessageBody.value.error, MESSAGE_TEXT.badBody)
    assert.equal(named('BadRequest').badMessageId.value.error, 'ID сообщения — UUID')
    assert.equal(named('UnsupportedMediaType').mediaType.value.error, PROCESSING_TEXT.mediaType)
    for (const name of ['MessageConflict', 'MessageTooLarge']) {
      for (const sample of Object.values(named(name))) assert.deepEqual(checkSchema(components.schemas.Error, sample.value, components), [], name)
    }
  })

  it('«.md» к PDF: тело — текст, ответ — по коду; md — та же схема, что у файла пакета; примеры и тексты ошибок — из сервера', async () => {
    const op = doc.paths['/files/{id}/md'].put
    assert.deepEqual(Object.keys(op.requestBody.content), ['text/markdown', 'text/plain'])
    sameAs(MD_PUT_RESULT, { $ref: '#/components/schemas/MdPutResult' }, 'MdPutResult')
    for (const status of ['200', '201']) {
      for (const example of Object.values(op.responses[status].content['application/json'].examples)) {
        assert.deepEqual(checkSchema({ $ref: '#/components/schemas/MdPutResult' }, example.value, components), [], status)
      }
    }
    const { MD_TEXT } = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    const values = (name) => Object.values(components.responses[name].content['application/json'].examples).map((e) => e.value)
    assert.deepEqual(values('MdConflict'), [{ error: MD_TEXT.source, code: 'OSP_MD_SOURCE' }, { error: MD_TEXT.deleted, code: 'OSP_REQUEST_DELETED' }])
    assert.deepEqual(values('MdTooLarge'), [{ error: MD_TEXT.tooLarge, code: 'OSP_PAYLOAD_TOO_LARGE' }])
    assert.deepEqual(values('MdUnsupportedMediaType'), [{ error: MD_TEXT.mediaType, code: 'OSP_UNSUPPORTED_MEDIA_TYPE' }])
  })

  it('черновик вложения: тело — байты, имя — X-File-Name; file — та же схема, что в пакете; примеры и тексты ошибок — из сервера', async () => {
    sameAs(FILE_PUT_RESULT, components.schemas.FilePutResult, 'filePutResult')
    assert.deepEqual(components.schemas.FilePutResult.properties.file, { $ref: '#/components/schemas/File' })
    const op = doc.paths['/requests/{id}/files/{fileId}'].put
    assert.equal(op.requestBody.required, true)
    assert.deepEqual(op.requestBody.content, { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } })
    const header = op.parameters.find((p) => p.name === 'X-File-Name')
    assert.deepEqual([header.in, header.required, header.schema.type], ['header', true, 'string'])
    assert.equal(decodeURIComponent(header.example), 'Замечания.pdf')
    const results = ['201', '200'].map((status) => {
      assert.deepEqual(op.responses[status].content['application/json'].schema, { $ref: '#/components/schemas/FilePutResult' })
      return Object.values(op.responses[status].content['application/json'].examples)[0].value
    })
    for (const value of results) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/FilePutResult' }, value, components), [], 'FilePutResult')
    assert.deepEqual(results.map((r) => r.created), [true, false])
    assert.deepEqual(results[1].file, results[0].file, 'повтор отдаёт прежний файл')
    assert.deepEqual([results[0].file.category, results[0].file.uploadedBy.id], ['doc_check_chat', null])
    assert.deepEqual(op.responses['409'], { $ref: '#/components/responses/FileUploadConflict' })
    assert.deepEqual(op.responses['413'], { $ref: '#/components/responses/FileTooLarge' })
    assert.deepEqual(op.responses['503'], { $ref: '#/components/responses/UploadUnavailable' })

    const { MESSAGE_TEXT, FILE_UPLOAD_TEXT } = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    const { MAX_FILE_BYTES, MAX_MESSAGE_FILES } = await import(path.join(SERVER, 'src', 'lib', 'docReviewMessages.js'))
    const { READONLY_TEXT } = await import(path.join(SERVER, 'src', 'lib', 'writeBarrier.js'))
    assert.deepEqual([MAX_FILE_BYTES, MAX_MESSAGE_FILES], [25 * 1024 * 1024, 20])
    const named = (name) => components.responses[name].content['application/json'].examples
    assert.deepEqual(named('FileUploadConflict').conflict.value, { error: MESSAGE_TEXT.fileConflict, code: 'OSP_FILE_CONFLICT' })
    assert.deepEqual(named('FileUploadConflict').deleted.value, { error: MESSAGE_TEXT.deleted, code: 'OSP_REQUEST_DELETED' })
    assert.deepEqual(named('FileTooLarge').tooLarge.value, { error: FILE_UPLOAD_TEXT.tooLarge, code: 'OSP_PAYLOAD_TOO_LARGE' })
    assert.equal(named('BadRequest').badFileName.value.error, FILE_UPLOAD_TEXT.badName)
    assert.equal(named('BadRequest').emptyFile.value.error, FILE_UPLOAD_TEXT.empty)
    assert.equal(named('BadRequest').badFileId.value.error, 'ID файла — UUID')
    assert.deepEqual(named('RateLimited').upload.value, { error: FILE_UPLOAD_TEXT.busy, code: 'OSP_RATE_LIMIT' })
    assert.ok(read('server', 'osp-api', 'src', 'routes', 'docReview.js').includes(named('UploadUnavailable').storage.value.error))
    assert.equal(named('UploadUnavailable').readOnly.value.error, READONLY_TEXT)
    for (const name of ['FileUploadConflict', 'FileTooLarge', 'UploadUnavailable']) {
      for (const sample of Object.values(named(name))) assert.deepEqual(checkSchema(components.schemas.Error, sample.value, components), [], name)
    }
  })

  it('«ИИ-анализ»: тела строгие, поля ответов, примеры, коды и тексты отказов, словарь сбоев и пределы — как в сервере', async () => {
    const { ANALYSIS_TEXT, ANALYSIS_REFUSALS, RESULT_BODY_LIMIT } = await import(path.join(SERVER, 'src', 'routes', 'docReviewAnalysis.js'))
    const { FAILURE_TEXT, KEY_FAILURE_CODES, MAX_RESULT_ITEMS, MAX_JOB_FILES, VERDICT_MAX_LENGTH } = await import(path.join(SERVER, 'src', 'lib', 'docCheckAi.js'))
    const { TEXT } = await import(path.join(SERVER, 'src', 'lib', 'docReviewGuard.js'))
    const { READONLY_TEXT } = await import(path.join(SERVER, 'src', 'lib', 'writeBarrier.js'))
    const fields = (schema) => { assert.deepEqual(sorted(schema.required), sorted(Object.keys(schema.properties)), 'все поля обязательны'); return schema.required }
    const S = components.schemas
    assert.deepEqual(fields(S.AnalysisQueue), ['schema', 'items'])
    assert.deepEqual(fields(S.AnalysisQueue.properties.items.items), ['jobId', 'requestId', 'number', 'state', 'requestedAt', 'leaseUntil', 'corpusHash'])
    assert.deepEqual(fields(S.AnalysisClaimResult), ['schema', 'jobId', 'requestId', 'state', 'attempt', 'leaseUntil', 'comment'])
    assert.deepEqual(fields(S.AnalysisClaimResult.properties.comment), ['text', 'at'])
    assert.deepEqual(fields(S.AnalysisFilePutResult), ['schema', 'created', 'file'])
    assert.deepEqual(fields(S.AnalysisFilePutResult.properties.file), ['id', 'name', 'size', 'sha256'])
    assert.deepEqual(fields(S.AnalysisResultPutResult), ['schema', 'created', 'jobId', 'verdictAt'])
    assert.deepEqual(fields(S.AnalysisFailureResult), ['schema', 'changed', 'jobId'])
    for (const [name, keys] of [['AnalysisClaim', ['corpusHash']], ['AnalysisResult', ['verdict', 'fileIds', 'documentIds']], ['AnalysisFailure', ['code']]]) {
      assert.deepEqual([S[name].additionalProperties, fields(S[name])], [false, keys], name)
    }
    // Примеры тел и ответов — по своим схемам; методы ссылаются на эти схемы.
    const ops = [
      ['/analysis/queue', 'get', null, 'AnalysisQueue', ['200']],
      ['/analysis/jobs/{jobId}/claim', 'put', 'AnalysisClaim', 'AnalysisClaimResult', ['200']],
      ['/analysis/jobs/{jobId}/files/{fileId}', 'put', null, 'AnalysisFilePutResult', ['201', '200']],
      ['/analysis/jobs/{jobId}/result', 'put', 'AnalysisResult', 'AnalysisResultPutResult', ['201', '200']],
      ['/analysis/jobs/{jobId}/failure', 'put', 'AnalysisFailure', 'AnalysisFailureResult', ['200']],
    ]
    for (const [url, method, bodyName, resultName, statuses] of ops) {
      const op = doc.paths[url][method]
      assert.deepEqual(op.tags, ['ИИ-анализ'], url)
      if (bodyName) {
        const content = op.requestBody.content['application/json']
        assert.deepEqual(content.schema, { $ref: `#/components/schemas/${bodyName}` })
        for (const sample of Object.values(content.examples)) assert.deepEqual(checkSchema(content.schema, sample.value, components), [], bodyName)
      }
      for (const status of statuses) {
        const content = op.responses[status].content['application/json']
        assert.deepEqual(content.schema, { $ref: `#/components/schemas/${resultName}` })
        for (const sample of Object.values(content.examples)) assert.deepEqual(checkSchema(content.schema, sample.value, components), [], `${resultName} ${status}`)
      }
    }
    // Словарь сбоев: коды ключа и подписи, которые видит юрист.
    assert.deepEqual(S.AnalysisFailureCode.enum, KEY_FAILURE_CODES)
    assert.deepEqual(dictionary('AnalysisFailureCode'), KEY_FAILURE_CODES)
    assert.deepEqual(S.AnalysisFailureCode['x-dictionary'].map((e) => e.title), KEY_FAILURE_CODES.map((code) => FAILURE_TEXT[code]))
    // Примеры отказов — пары «код — текст», которые отдаёт сервер.
    const values = (name) => Object.values(components.responses[name].content['application/json'].examples).map((e) => e.value)
    const refusal = (kind) => ({ error: ANALYSIS_REFUSALS[kind][2], code: ANALYSIS_REFUSALS[kind][1] })
    const corpusChanged = values('AnalysisClaimConflict')[0]
    assert.deepEqual({ error: corpusChanged.error, code: corpusChanged.code }, refusal('corpus_changed'))
    assert.match(corpusChanged.corpusHash, /^[0-9a-f]{64}$/)
    assert.deepEqual(values('AnalysisClaimConflict').slice(1), ['gone', 'taken', 'conflict'].map(refusal))
    assert.deepEqual(values('AnalysisFileConflict'), ['gone', 'taken', 'lease', 'conflict', 'file_conflict', 'file_limit'].map(refusal))
    const resultConflicts = values('AnalysisResultConflict')
    assert.deepEqual(resultConflicts.slice(0, -1), ['gone', 'taken', 'lease', 'conflict'].map(refusal))
    const { documentIds, ...unavailable } = resultConflicts.at(-1)
    assert.deepEqual(unavailable, refusal('file_unavailable'))
    assert.deepEqual(checkSchema(components.schemas.Error.properties.documentIds, documentIds, components), [], 'documentIds примера')
    assert.equal(documentIds.length, 1)
    assert.match(doc.paths['/analysis/jobs/{jobId}/result'].put.description, /OSP_FILE_UNAVAILABLE[^]*documentIds/)
    assert.equal(MAX_JOB_FILES, 60)
    assert.equal(ANALYSIS_REFUSALS.file_limit[2], 'В задание уже загружено 60 файлов')
    assert.ok(components.schemas.ErrorCode['x-dictionary'].some((e) => e.value === 'OSP_ANALYSIS_FILE_LIMIT' && /60 файлов/.test(e.title)))
    assert.deepEqual(values('AnalysisFailureConflict'), ['gone', 'taken', 'lease', 'conflict'].map(refusal))
    assert.deepEqual(values('AnalysisNotFound'), [refusal('not_found')])
    assert.deepEqual(values('AnalysisFileType'), [refusal('media_type')])
    assert.deepEqual(values('AnalysisBadRequest').map((v) => v.error),
      [ANALYSIS_TEXT.badClaim, ANALYSIS_TEXT.badResult, ANALYSIS_TEXT.badFailure, ANALYSIS_TEXT.badName, ANALYSIS_TEXT.empty])
    assert.deepEqual(values('AnalysisTooLarge').map((v) => v.error), [ANALYSIS_TEXT.tooLarge, ANALYSIS_TEXT.fileTooLarge])
    assert.deepEqual(values('AnalysisUnavailable').map((v) => v.error),
      [TEXT.analysisOff, components.responses.Unavailable.content['application/json'].examples.unavailable.value.error, ANALYSIS_TEXT.storage, READONLY_TEXT])
    for (const name of Object.keys(components.responses).filter((n) => n.startsWith('Analysis'))) {
      for (const value of values(name)) assert.deepEqual(checkSchema(components.schemas.Error, value, components), [], name)
    }
    // Пределы, названные в описаниях.
    assert.deepEqual([RESULT_BODY_LIMIT, MAX_RESULT_ITEMS, VERDICT_MAX_LENGTH], [256 * 1024, 20, 20_000])
    assert.match(components.responses.AnalysisTooLarge.description, /256 КиБ у результата/)
    assert.match(doc.paths['/analysis/jobs/{jobId}/result'].put.description, /1–20 000 знаков[^]*не больше 20/)
    assert.match(doc.paths['/analysis/jobs/{jobId}/files/{fileId}'].put.description, /не больше 60 файлов/)
  })

  it('сама проверка ловит расхождение: лишнее и недостающее поле, потерянный null, чужой тип', () => {
    const copy = () => JSON.parse(JSON.stringify(components.schemas.Index))
    const extra = copy(); extra.properties.extra = { type: 'string' }
    assert.throws(() => sameAs(INDEX, extra, 'index'), /поля схемы и перечня/)
    const optional = copy(); optional.required = ['schema', 'requests']
    assert.throws(() => sameAs(INDEX, optional, 'index'), /обязательны все поля/)
    const wrongType = copy(); wrongType.properties.requests.items.properties.number = { type: 'string' }
    assert.throws(() => sameAs(INDEX, wrongType, 'index'), /integer|string/)
    const lostNull = JSON.parse(JSON.stringify(components.schemas.File)); lostNull.properties.size = { type: 'integer' }
    assert.throws(() => sameAs(REQUEST_PACKAGE.files[0], lostNull, 'file'), /допускает null/)
    const extraNull = JSON.parse(JSON.stringify(components.schemas.File)); extraNull.properties.id = { anyOf: [{ $ref: '#/components/schemas/Uuid' }, { type: 'null' }] }
    assert.throws(() => sameAs(REQUEST_PACKAGE.files[0], extraNull, 'file'), /допускает null, а поле — нет/)
  })

  it('словари: тип и этап заявки, вид записи — перечни базы (CHECK миграций) и ТЗ; значения схем — enum', () => {
    const type = literals(read('migration', 'yandex', '20270219_doc_check_dp_conclusion.sql'), /doc_type IN \(([^)]*)\)\)/)
    const status = literals(read('migration', 'yandex', '20270421_doc_check_cancelled.sql'), /doc_check_requests_status_check\s+CHECK \(status IN \(([^)]*)\)\)/)
    const record = literals(read('supabase', 'migrations', '20260906_contract_amendments.sql'), /record_type\s+IN\s+\(([^)]*)\)/i)
    const priority = literals(read('migration', 'yandex', '20261113_doc_check_board.sql'), /priority IS NULL OR priority IN \(([^)]*)\)/)
    assert.deepEqual(REQUEST_TYPES, type, 'перечень в тестах пакетов = CHECK базы')
    assert.deepEqual(REQUEST_STATUSES, status)
    assert.deepEqual(RECORD_TYPES, record)
    for (const [name, values] of [['RequestType', type], ['RequestStatus', status], ['RecordType', record]]) {
      assert.deepEqual(components.schemas[name].enum, values, `${name}: enum`)
      assert.deepEqual(dictionary(name), values, `${name}: словарь`)
    }
    assert.deepEqual(sorted(dictionary('Priority')), sorted(priority))
    // Этапы доски и типы — по ТЗ, раздел 2.
    assert.deepEqual(components.schemas.RequestStatus.enum, ['cancelled', 'no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'])
    assert.deepEqual(components.schemas.RequestType.enum, ['dp', 'ds', 'dp_conclusion'])
  })

  it('шесть новых типов доски (20270430) отдаются прежними тремя значениями — как doc_check_type_base в базе', async () => {
    const { REQUEST_TYPE_BASE } = await import(path.join(SERVER, 'src', 'lib', 'docReviewData.js'))
    const sql = read('migration', 'yandex', '20270430_doc_check_doc_types.sql')
    const all = literals(sql, /doc_type IN \(([^)]*)\)\)/)
    assert.equal(all.length, 9)
    const base = Object.fromEntries([...sql.matchAll(/WHEN p IN \(([^)]*)\) THEN '(\w+)'/g)]
      .flatMap(([, list, to]) => [...list.matchAll(/'(\w+)'/g)].map((m) => [m[1], to])))
    assert.deepEqual(Object.keys(base).sort(), [...all].sort(), 'у каждого типа колонки есть поведение')
    for (const type of all) {
      assert.equal(REQUEST_TYPE_BASE[type] ?? type, base[type], type)
      assert.ok(REQUEST_TYPES.includes(base[type]), type)
    }
  })

  it('словарь: статусы журнала обработки — CHECK таблицы миграции 20270406, код сервера и перечень тестов; значения схемы — enum', async () => {
    const { PROCESSING_STATUSES } = await import(path.join(SERVER, 'src', 'lib', 'docReviewProcessing.js'))
    const check = literals(read('migration', 'yandex', '20270406_doc_check_request_processing.sql'), /doc_check_request_processing_status_check CHECK \(status IN \(([^)]*)\)\)/)
    assert.deepEqual([...PROCESSING_STATUSES], check, 'код сервера = CHECK таблицы')
    assert.deepEqual(PROCESSING_STATUS_VALUES, check, 'перечень в тестах = CHECK таблицы')
    assert.deepEqual(components.schemas.ProcessingStatus.enum, check, 'ProcessingStatus: enum')
    assert.deepEqual(dictionary('ProcessingStatus'), check, 'ProcessingStatus: словарь')
  })

  it('словари: статус записи реестра — STATUS_OPTIONS из utils/contractStatus; роли — ROLES портала; категории файлов — константы кода и умолчание базы', () => {
    assert.deepEqual(dictionary('ContractStatus'), STATUS_OPTIONS.map((s) => s.value))
    const roles = read('src', 'contexts', 'roleConstants.js')
    assert.deepEqual(sorted(dictionary('ActorRole')), sorted([...roles.slice(roles.indexOf('export const ROLES'), roles.indexOf('}', roles.indexOf('export const ROLES'))).matchAll(/'([a-z_]+)'/g)].map((m) => m[1])))
    // Категории: у заявки — три константы кода и «general» (загрузка без категории, умолчание колонки); у записи реестра — понятийное соглашение,
    // шаблон договора и тот же «general».
    const helpers = read('src', 'utils', 'docCheckHelpers.js')
    const concept = /export const DOC_CHECK_CONCEPT_CATEGORY = '([a-z_]+)'/.exec(helpers)[1]
    const chat = /export const DOC_CHECK_CHAT_CATEGORY = '([a-z_]+)'/.exec(helpers)[1]
    const chatMoved = /export const DOC_CHECK_CHAT_MOVED_CATEGORY = '([a-z_]+)'/.exec(helpers)[1]
    const contractConcept = /const CATEGORY = '([a-z_]+)'/.exec(read('src', 'components', 'ConceptAgreementCell.jsx'))[1]
    const template = /const TEMPLATE_CATEGORY = '([a-z_]+)'/.exec(read('src', 'components', 'ContractClausesTab.jsx'))[1]
    assert.match(read('migration', 'schema', 'prod-schema.sql'), /doc_category[^\n]*DEFAULT 'general'/)
    const dict = components.schemas.FileCategory['x-dictionary']
    assert.deepEqual(sorted(dict.map((e) => e.value)), sorted(['general', concept, chat, chatMoved, contractConcept, template]))
    const owners = Object.fromEntries(dict.map((e) => [e.value, e.owners]))
    assert.deepEqual(owners, { general: ['doc_check_request', 'contract'], [concept]: ['doc_check_request'], [chat]: ['doc_check_request'], [chatMoved]: ['doc_check_request'],
      [contractConcept]: ['contract'], [template]: ['contract'] })
  })

  it('словари: события и поля истории — те, что пишут миграции базы (журнал заявки), без цвета карточки', () => {
    const dir = path.join(ROOT, 'migration', 'yandex')
    const events = new Set()
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.endsWith('.check.sql'))) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8')
      for (const m of text.matchAll(/(?:doc_check_history_write|registry_note)\s*\([^,]+,\s*'([a-z_]+)'/g)) events.add(m[1])
      for (const m of text.matchAll(/INSERT INTO public\.doc_check_request_audit_log\s*\(([^)]*)\)\s*(?:VALUES\s*\(|SELECT\s+)([^;]*)/g)) {
        const columns = m[1].split(',').map((c) => c.trim())
        const literal = /^'([a-z_]+)'$/.exec(splitTop(m[2])[columns.indexOf('event_type')] || '')
        if (literal) events.add(literal[1])
      }
    }
    assert.deepEqual(sorted(dictionary('HistoryEvent')), sorted(events))
    assert.ok(events.size >= 14)
    const fields = literals(read('migration', 'yandex', '20270216_doc_check_chat_history.sql'), /v_fields constant text\[\] := ARRAY\[([^\]]*)\]/).filter((f) => f !== 'color')
    assert.deepEqual(sorted(dictionary('HistoryField')), sorted([...fields, 'status', 'file']))
  })

  it('коды ошибок — перечень ТЗ, п. 4.8; каждый код есть в коде сервера; набор кодов ответа каждого метода — по ТЗ', () => {
    const tz = ['OSP_BAD_REQUEST', 'OSP_API_KEY_MISSING', 'OSP_API_KEY_INVALID', 'OSP_API_KEY_REVOKED', 'OSP_API_KEY_EXPIRED', 'OSP_API_KEY_REMOVED', 'OSP_API_KEY_SCOPE',
      'OSP_NOT_FOUND', 'OSP_FILE_CHANGED', 'OSP_FILE_MISSING', 'OSP_RATE_LIMIT', 'OSP_UNAVAILABLE',
      // журнал обработки ИИ (п. 4.10): 409, 413, 415 и 503 при переносе данных
      'OSP_PROCESSING_CONFLICT', 'OSP_PAYLOAD_TOO_LARGE', 'OSP_UNSUPPORTED_MEDIA_TYPE', 'OSP_READONLY',
      // сообщение в обсуждение (п. 4.11)
      'OSP_MESSAGE_CONFLICT', 'OSP_REQUEST_DELETED',
      // вложения сообщения (п. 4.11)
      'OSP_FILE_CONFLICT', 'OSP_FILE_UNAVAILABLE',
      // «.md» к PDF заявки (DOC_REVIEW_API.md, разд. 5.1)
      'OSP_MD_SOURCE',
      // задания «ИИ-анализа» (DOC_CHECK_AI.md, разд. 3)
      'OSP_ANALYSIS_GONE', 'OSP_ANALYSIS_TAKEN', 'OSP_ANALYSIS_CORPUS_CHANGED', 'OSP_ANALYSIS_LEASE', 'OSP_ANALYSIS_CONFLICT',
      'OSP_ANALYSIS_FILE_LIMIT']
    assert.deepEqual(components.schemas.ErrorCode.enum, tz)
    assert.deepEqual(dictionary('ErrorCode'), tz)
    const source = ['routes/docReview.js', 'routes/docReviewAnalysis.js', 'lib/docReviewGuard.js', 'lib/db.js', 'lib/writeBarrier.js'].map((f) => fs.readFileSync(path.join(SERVER, 'src', f), 'utf8')).join('\n')
    const guard = fs.readFileSync(path.join(SERVER, 'src', 'lib', 'docReviewGuard.js'), 'utf8')
    assert.ok(/OSP_API_KEY_\$\{found\.reason\.toUpperCase\(\)\}/.test(guard), 'коды отказа ключа собираются из причины хранилища')
    const reasons = ['revoked', 'expired', 'removed']
    for (const code of tz) {
      const derived = reasons.some((r) => code === `OSP_API_KEY_${r.toUpperCase()}`)
      assert.ok(derived || source.includes(`'${code}'`) || source.includes(`= '${code}'`), `кода ${code} нет в сервере`)
    }
    // Коды, которые маршруты и проверка ключа отдают клиенту. OSP_DOC_REVIEW_TOO_LARGE — внутренний код ошибки сборки индекса: клиенту он
    // уходит как OSP_UNAVAILABLE (503), в перечень ответов не входит.
    const own = ['routes/docReview.js', 'routes/docReviewAnalysis.js', 'lib/docReviewGuard.js'].map((f) => fs.readFileSync(path.join(SERVER, 'src', f), 'utf8')).join('\n')
    const used = new Set([...own.matchAll(/'(OSP_[A-Z_]+)'/g)].map((m) => m[1]))
    for (const code of used) assert.ok(tz.includes(code) || code === 'OSP_DOC_REVIEW_TOO_LARGE', `сервер отдаёт код ${code}, которого нет в перечне`)
    // Коды ответа методов.
    const expected = {
      'get /me': ['200', '401', '403', '429', '503'],
      'get /index': ['200', '304', '400', '401', '403', '429', '503'],
      'get /requests/{id}': ['200', '400', '401', '403', '404', '429', '503'],
      'get /contracts/{id}': ['200', '400', '401', '403', '404', '429', '503'],
      'get /files/{id}': ['200', '206', '400', '401', '403', '404', '409', '410', '416', '429', '503'],
      'head /files/{id}': ['200', '206', '400', '401', '403', '404', '409', '410', '416', '429', '503'],
      'put /requests/{id}/processing/{corpusHash}': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'get /requests/{id}/processing': ['200', '400', '401', '403', '404', '429', '503'],
      'get /processing': ['200', '400', '401', '403', '429', '503'],
      'put /requests/{id}/messages/{messageId}': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'put /requests/{id}/files/{fileId}': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'put /files/{id}/md': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'get /analysis/queue': ['200', '401', '403', '429', '503'],
      'put /analysis/jobs/{jobId}/claim': ['200', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'put /analysis/jobs/{jobId}/files/{fileId}': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'put /analysis/jobs/{jobId}/result': ['200', '201', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
      'put /analysis/jobs/{jobId}/failure': ['200', '400', '401', '403', '404', '409', '413', '415', '429', '503'],
    }
    for (const [key, statuses] of Object.entries(expected)) {
      const [method, url] = key.split(' ')
      assert.deepEqual(Object.keys(doc.paths[url][method].responses).sort(), statuses, key)
    }
    // HEAD: ответы об ошибках без тела; 429 есть и у HEAD (общая проверка ключа и пределы), заголовки 200 и 206 — как у GET; у каждой ошибки
    // сказано, что тела нет и что код ошибки узнают повтором через GET.
    const get = doc.paths['/files/{id}'].get.responses
    const head = doc.paths['/files/{id}'].head.responses
    assert.deepEqual(Object.keys(head['206'].headers).sort(), Object.keys(get['206'].headers).sort(), 'заголовки 206 у HEAD — как у GET')
    assert.deepEqual(Object.keys(head['200'].headers).sort(), Object.keys(get['200'].headers).sort())
    for (const status of Object.keys(head).filter((s) => Number(s) >= 400)) {
      assert.equal(head[status].content, undefined, `HEAD ${status}: тела нет`)
      assert.equal(head[status].$ref, undefined, `HEAD ${status}: не ссылка на ответ с JSON-телом`)
      assert.match(head[status].description, /[Тт]ела нет/, `HEAD ${status}`)
      if (status !== '416') assert.match(head[status].description, /код ошибки — повторить запрос через `GET`/, `HEAD ${status}`)
    }
    assert.deepEqual(Object.keys(head['416'].headers), ['Content-Range'])
    assert.deepEqual(Object.keys(head['429'].headers), ['Retry-After'])
    assert.deepEqual(Object.keys(head['503'].headers), ['Retry-After'])
    // Новые ответы журнала: ссылки и коды в примерах.
    const processingPut = doc.paths['/requests/{id}/processing/{corpusHash}'].put.responses
    assert.deepEqual(processingPut['409'], { $ref: '#/components/responses/ProcessingConflict' })
    assert.deepEqual(processingPut['413'], { $ref: '#/components/responses/PayloadTooLarge' })
    assert.deepEqual(processingPut['415'], { $ref: '#/components/responses/UnsupportedMediaType' })
    assert.deepEqual(processingPut['503'], { $ref: '#/components/responses/UnavailableOrReadOnly' })
    const codesOf = (name) => Object.values(components.responses[name].content['application/json'].examples).map((e) => e.value.code)
    assert.deepEqual(codesOf('ProcessingConflict'), ['OSP_PROCESSING_CONFLICT', 'OSP_PROCESSING_CONFLICT'])
    assert.deepEqual(codesOf('PayloadTooLarge'), ['OSP_PAYLOAD_TOO_LARGE'])
    assert.deepEqual(codesOf('UnsupportedMediaType'), ['OSP_UNSUPPORTED_MEDIA_TYPE'])
    assert.deepEqual(codesOf('UnavailableOrReadOnly'), ['OSP_UNAVAILABLE', 'OSP_READONLY'])
    assert.deepEqual(Object.keys(components.responses.UnavailableOrReadOnly.headers), ['Retry-After'])
    // Тексты и коды в примерах ошибок — те же, что отдаёт сервер.
    const example = (name) => Object.values(components.responses[name].content['application/json'].examples)[0].value
    assert.deepEqual(example('BadRequest'), { error: 'ID заявки — UUID', code: 'OSP_BAD_REQUEST' })
    assert.deepEqual(example('RateLimited'), { error: 'Слишком много запросов по этому ключу — повторите через минуту', code: 'OSP_RATE_LIMIT' })
    assert.deepEqual(example('Unavailable'), { error: 'Сервис временно недоступен, повторите через минуту', code: 'OSP_UNAVAILABLE' })
    assert.deepEqual(example('FileChanged').code, 'OSP_FILE_CHANGED')
    assert.deepEqual(example('FileMissing').code, 'OSP_FILE_MISSING')
    for (const name of ['BadRequest', 'Unauthorized', 'Forbidden', 'NotFound', 'FileChanged', 'FileMissing', 'RateLimited', 'Unavailable',
      'ProcessingConflict', 'PayloadTooLarge', 'UnsupportedMediaType', 'UnavailableOrReadOnly']) {
      for (const sample of Object.values(components.responses[name].content['application/json'].examples)) {
        assert.deepEqual(checkSchema(components.schemas.Error, sample.value, components), [], name)
      }
    }
  })

  it('тексты ошибок в примерах — те же, что в коде сервера', async () => {
    const { TEXT } = await import(path.join(SERVER, 'src', 'lib', 'docReviewGuard.js'))
    const example = (name) => Object.values(components.responses[name].content['application/json'].examples)[0].value
    assert.equal(example('Unauthorized').error, TEXT.missing)
    assert.equal(example('Forbidden').error, TEXT.scope)
    assert.equal(example('RateLimited').error, TEXT.rate)
    const routesText = read('server', 'osp-api', 'src', 'routes', 'docReview.js')
    for (const name of ['FileChanged', 'FileMissing', 'NotFound']) assert.ok(routesText.includes(example(name).error), `${name}: текст примера не найден в routes/docReview.js`)
    // Журнал обработки: тексты примеров — те же, что отдаёт маршрут (PROCESSING_TEXT) и барьер записи.
    const { PROCESSING_TEXT } = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    const { READONLY_TEXT } = await import(path.join(SERVER, 'src', 'lib', 'writeBarrier.js'))
    const named = (name) => components.responses[name].content['application/json'].examples
    assert.equal(named('BadRequest').badHash.value.error, PROCESSING_TEXT.badHash)
    assert.equal(named('BadRequest').badBody.value.error, PROCESSING_TEXT.badBody)
    assert.equal(named('Unauthorized').keyChanged.value.error, PROCESSING_TEXT.keyChanged)
    assert.equal(named('NotFound').requestNotFound.value.error, PROCESSING_TEXT.notFound)
    assert.equal(named('ProcessingConflict').conflict.value.error, PROCESSING_TEXT.conflict('done'))
    assert.equal(named('ProcessingConflict').stale.value.error, PROCESSING_TEXT.stale)
    assert.equal(named('PayloadTooLarge').tooLarge.value.error, PROCESSING_TEXT.tooLarge)
    assert.equal(named('UnsupportedMediaType').mediaType.value.error, PROCESSING_TEXT.mediaType)
    assert.equal(named('UnavailableOrReadOnly').readOnly.value.error, READONLY_TEXT)
    assert.equal(named('UnavailableOrReadOnly').unavailable.value.error, example('Unavailable').error)
  })

  it('примеры проходят проверку по схемам; hash примеров пакетов — настоящий хеш состояния; индекс и его ETag согласованы с примерами пакетов', () => {
    const jsonExamples = (op, status = '200') => Object.values(responseSchema(status, op).content['application/json'].examples).map((e) => e.value)
    const me = jsonExamples(doc.paths['/me'].get)[0]
    const index = jsonExamples(doc.paths['/index'].get)[0]
    const request = jsonExamples(doc.paths['/requests/{id}'].get)[0]
    const contracts = jsonExamples(doc.paths['/contracts/{id}'].get)
    const contract = contracts[0]
    for (const [name, value] of [['Me', me], ['Index', index], ['RequestPackage', request]]) {
      assert.deepEqual(checkSchema({ $ref: `#/components/schemas/${name}` }, value, components), [], name)
    }
    for (const value of contracts) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ContractPackage' }, value, components), [], 'ContractPackage')
    assert.equal(stateHash(request), request.hash, 'hash примера заявки = хеш состояния по приложению А (corpusHash входит в hash)')
    for (const value of contracts) assert.equal(stateHash(value), value.hash, 'hash примера записи реестра')
    assert.equal(index.requests.find((r) => r.id === request.request.id).hash, request.hash, 'индекс и пакет заявки: один hash')
    for (const value of contracts) assert.equal(index.contracts.find((c) => c.id === value.contract.id).hash, value.hash, 'индекс и пакет записи: один hash')
    assert.deepEqual(sorted(index.contracts.map((c) => c.id)), sorted(contracts.map((c) => c.contract.id)), 'для каждой записи индекса есть пример пакета')
    assert.equal(request.request.contractId, contract.contract.id)
    assert.equal(contract.contract.requestId, request.request.id)
    // corpusHash: хеш корпуса по примерам пакета заявки и пакетов записей её цепочки (запись заявки и родители до основного договора) —
    // тот же расчёт «как на ПК», что у сервера; цепочка примера не оборвана, и индекс отдаёт то же значение.
    const packages = new Map(contracts.map((c) => [c.contract.id, c]))
    const corpus = corpusFromPackages(request, (id) => packages.get(id))
    assert.equal(corpusHashOf(corpus), request.corpusHash, 'corpusHash примера заявки = хеш корпуса по примерам пакетов')
    assert.equal(index.requests.find((r) => r.id === request.request.id).corpusHash, request.corpusHash, 'индекс и пакет заявки: один corpusHash')
    assert.deepEqual(sorted([...new Set(corpus.files.filter((f) => f.section === 'registry').map((f) => f.recordId))]), sorted([...packages.keys()]),
      'в корпусе файлы всех записей цепочки: запись заявки и основной договор')
    assert.deepEqual(corpus.files.map((f) => f.section), ['chat', 'registry', 'registry', 'uploads'], 'порядок корпуса: section, recordId, id')
    assert.ok(corpus.files.some((f) => f.sha256 === null) && corpus.files.some((f) => f.size === null), 'в примере есть null у sha256 и size — они входят в хеш как null')
    assert.equal(components.headers.ETag.example, etagOf(index), 'ETag индекса в примере — хеш тела примера индекса')
    assert.deepEqual(index.requests.map((r) => r.number), [...index.requests.map((r) => r.number)].sort((a, b) => a - b))
    assert.deepEqual(index.contracts.map((c) => c.displayId), [...index.contracts.map((c) => c.displayId)].sort((a, b) => a - b))
    // Вложения сообщения есть среди файлов; почты и сумм в примерах нет.
    for (const message of request.messages) for (const id of message.fileIds) assert.ok(request.files.some((f) => f.id === id))
    assert.ok(!/@|₽|\d{3} \d{3}/.test(JSON.stringify([request, contracts, index, me])), 'в примерах нет почты и сумм')
  })

  it('примеры журнала обработки проходят проверку по схемам и согласованы с примерами пакета: хеши, статусы и даты, порядок, признак current', () => {
    const examplesOf = (op, status = '200') => Object.values(responseSchema(status, op).content['application/json'].examples).map((e) => e.value)
    const request = examplesOf(doc.paths['/requests/{id}'].get)[0]
    const putOp = doc.paths['/requests/{id}/processing/{corpusHash}'].put
    const results = [...examplesOf(putOp, '201'), ...examplesOf(putOp, '200')]
    const logs = examplesOf(doc.paths['/requests/{id}/processing'].get)
    const lists = examplesOf(doc.paths['/processing'].get)
    for (const value of results) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ProcessingPutResult' }, value, components), [], 'ProcessingPutResult')
    for (const value of logs) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/RequestProcessing' }, value, components), [], 'RequestProcessing')
    for (const value of lists) assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ProcessingList' }, value, components), [], 'ProcessingList')
    for (const body of Object.values(putOp.requestBody.content['application/json'].examples)) {
      assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ProcessingPut' }, body.value, components), [], 'ProcessingPut')
    }
    // Статус и даты записи — как в CHECK таблицы: у «выгружено» есть только exportedAt, у «в работе» — startedAt без finishedAt, у «обработано» и «сбой» — finishedAt;
    // события идут по порядку, а createdAt не позже updatedAt.
    const records = [...results.map((r) => r.record), ...logs.flatMap((l) => l.items), ...lists.flatMap((l) => l.items)]
    assert.ok(records.length >= 6)
    for (const r of records) {
      if (r.status === 'exported') assert.ok(r.exportedAt && !r.startedAt && !r.finishedAt, `exported: ${JSON.stringify(r)}`)
      if (r.status === 'processing') assert.ok(r.startedAt && !r.finishedAt, 'processing')
      if (r.status === 'done' || r.status === 'failed') assert.ok(r.finishedAt, r.status)
      const events = [r.exportedAt, r.startedAt, r.finishedAt].filter(Boolean)
      assert.deepEqual(events, [...events].sort(), 'даты событий идут по порядку')
      assert.ok(r.createdAt <= r.updatedAt, 'createdAt не позже updatedAt')
      assert.equal(r.requestId, request.request.id)
    }
    // Запись создана событием «выгружено»; повтор — тот же результат без изменений.
    const [created] = examplesOf(putOp, '201')
    assert.equal(created.changed, true)
    assert.equal(created.record.createdAt, created.record.updatedAt, 'новая запись: createdAt = updatedAt')
    const { changed, repeat } = Object.fromEntries(Object.entries(putOp.responses['200'].content['application/json'].examples).map(([k, v]) => [k, v.value]))
    assert.equal(changed.changed, true)
    assert.equal(repeat.changed, false)
    assert.deepEqual(repeat.record, changed.record, 'повтор ничего не меняет: запись и updatedAt прежние')
    // Журнал заявки: верхний corpusHash — текущий хеш корпуса заявки; current сверяется с ним; новые сверху; mine — у «моего» ключа.
    for (const log of logs) {
      assert.equal(log.requestId, request.request.id)
      assert.equal(log.corpusHash, request.corpusHash, 'журнал заявки: текущий corpusHash — как в пакете')
      for (const item of log.items) assert.equal(item.current, item.corpusHash === log.corpusHash, 'current = совпадение с текущим corpusHash')
      assert.ok(log.items.some((i) => i.current) && log.items.some((i) => !i.current), 'в примере есть текущая и прежняя версия корпуса')
      assert.deepEqual(log.items.map((i) => i.updatedAt), log.items.map((i) => i.updatedAt).sort().reverse(), 'журнал заявки — новые сверху')
      assert.equal(log.truncated, false)
    }
    // Сводка: по updatedAt по возрастанию; number — номер заявки; признака current нет.
    for (const list of lists) {
      assert.deepEqual(list.items.map((i) => i.updatedAt), list.items.map((i) => i.updatedAt).sort(), 'сводка — по updatedAt по возрастанию')
      for (const item of list.items) assert.equal(item.number, request.request.number)
      assert.ok(list.items.every((i) => !('current' in i)), 'у сводки нет признака current')
      assert.equal(typeof list.next, 'string')
    }
    assert.equal(results.at(-1).record.corpusHash, request.corpusHash)
    assert.ok(!/@|₽/.test(JSON.stringify([results, logs, lists])), 'в примерах журнала нет почты и сумм')
  })

  it('схемы проверяют по-настоящему: значение вне словаря enum, лишний null, плохой формат времени и хеша отклоняются', () => {
    const request = JSON.parse(JSON.stringify(Object.values(doc.paths['/requests/{id}'].get.responses['200'].content['application/json'].examples)[0].value))
    const check = (mutate) => { const copy = JSON.parse(JSON.stringify(request)); mutate(copy); return checkSchema({ $ref: '#/components/schemas/RequestPackage' }, copy, components) }
    assert.deepEqual(check(() => {}), [])
    assert.ok(check((r) => { r.request.status = 'tax_clause' }).length > 0, 'прежний этап вне перечня')
    assert.ok(check((r) => { r.request.type = 'amendment' }).length > 0)
    assert.ok(check((r) => { r.request.number = null }).length > 0, 'номер заявки не бывает null')
    assert.ok(check((r) => { r.request.createdAt = '2026-12-10T07:12:31Z' }).length > 0, 'время без миллисекунд')
    assert.ok(check((r) => { r.hash = 'ABC' }).length > 0)
    assert.ok(check((r) => { r.files[0].size = '10' }).length > 0)
    assert.deepEqual(check((r) => { r.files[0].size = null; r.files[0].mime = null; r.files[0].sha256 = null; r.history[0].old = { x: 1 }; r.history[0].field = null }), [])
    assert.ok(check((r) => { r.request.id = r.request.id.toUpperCase() }).length > 0, 'UUID только в нижнем регистре')
  })

  it('в документе и инструкции нет настоящих ключей: только заполнитель <ключ> и начало примера osp_Ab12Cd34', () => {
    const guide = read('docs', 'DOC_REVIEW_API.md')
    for (const [name, text] of [['doc-review-api.v1.yaml', yamlText], ['DOC_REVIEW_API.md', guide], ['README osp-api', read('server', 'osp-api', 'README.md')]]) {
      // Настоящий ключ — «osp_» и 43 знака (EstiMat — «osp_est_» и 43); начало для узнавания (osp_Ab12Cd34) и имена вроде osp_object_scope — не ключи.
      for (const m of text.matchAll(/osp_(?:est_)?[A-Za-z0-9_-]{40,}/g)) assert.fail(`${name}: похоже на настоящий ключ — ${m[0].slice(0, 12)}…`)
      // В README общий для всех API службы (у расценок ключ в ?key= допустим) — адрес с ключом проверяется только в документах выгрузки.
      if (!name.startsWith('README')) assert.ok(!/[?&]key=[^<\s]/i.test(text.replace(/параметр[^\n]*\?key=/gi, '')), `${name}: ключ в адресе`)
    }
    assert.match(guide, /X-API-Key: <ключ>/)
    assert.ok(!/\?key=<ключ>/.test(guide.replace(/[^\n]*(не принимается|нельзя|без)[^\n]*/g, '')), 'пример с ключом в адресе не приводится')
  })

  it('инструкция называет каждый метод, каждый код ошибки, настройки сервера, OpenAPI и приложение с хешем', () => {
    const guide = read('docs', 'DOC_REVIEW_API.md')
    for (const route of routes) {
      const [method, url] = route.split(' ')
      assert.ok(guide.includes(`${method} ${url}`) || guide.includes(`\`${method}\` \`${url}\``) || guide.includes(`${method}, `) && guide.includes(url), `инструкция не называет ${route}`)
    }
    for (const code of components.schemas.ErrorCode.enum) assert.ok(guide.includes(code), `инструкция не называет ${code}`)
    for (const need of ['OSP_DOC_REVIEW', 'OSP_DOC_REVIEW_MAX_ITEMS', 'doc-review-api.v1.yaml', 'doc_review', 'If-Range', 'Range', 'Retry-After', 'ETag', 'If-None-Match',
      'sha256', 'JCS', 'RFC 8785', 'hash-vectors.json', '20270327_api_keys_doc_review', 'osp-doc-sync',
      // журнал обработки ИИ: корпус, миграция, досчёт sha256, откат
      'corpusHash', '20270406_doc_check_request_processing', 'backfill-sha256', 'docReviewCorpus.js']) {
      assert.ok(guide.includes(need), `инструкция не упоминает «${need}»`)
    }
    assert.match(guide, /только HTTPS/i)
    assert.match(guide, /20 000/)
    // Фраза о «нельзя ничего изменить» заменена: записи перечислены поимённо.
    assert.ok(!/нельзя ничего изменить/.test(guide), 'прежняя фраза «нельзя ничего изменить» заменена')
    assert.match(guide, /записать можно четыре вещи/)
    assert.match(guide, /Изменить через этот доступ можно только журнал обработки \(разд\. 7\), сообщения в обсуждение заявки \(разд\. 8\),\s+«\.md» к файлу заявки \(разд\. 5\.1\) и задания «ИИ-анализа» \(разд\. 9\)/)
    assert.ok(!/Сервер не хранит состояние клиента/.test(guide), 'прежняя фраза «Сервер не хранит состояние клиента» заменена')
    // Перечень статусов и таблица переходов названы: каждый статус и каждое из четырёх новых кодов.
    for (const status of PROCESSING_STATUS_VALUES) assert.ok(guide.includes(`\`${status}\``), `инструкция не называет статус ${status}`)
    // Ссылки «разд. N» на документ из других мест существуют: разделов в инструкции 13.
    const headings = [...guide.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]))
    assert.deepEqual(headings, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 'разделы инструкции: 1–13 подряд')
    assert.match(guide, /^## 7\. Журнал обработки ИИ/m)
    assert.match(guide, /^## 8\. Сообщения в обсуждение заявки/m)
    assert.match(guide, /^## 9\. ИИ-анализ/m)
    assert.match(guide, /^## 11\. Ошибки/m)
    assert.match(guide, /^## 12\. Для администратора/m)
    for (const need of ['DOC_CHECK_AI.md', 'OSP_DOC_CHECK_AI', '20270422_doc_check_ai_analysis', 'doc_review:analysis_queue', 'lease_expired']) {
      assert.ok(guide.includes(need), `инструкция не упоминает «${need}»`)
    }
    for (const need of ['messages/{messageId}', 'doc_review:message_put', 'message_conflict', 'request_deleted', 'uuidgen',
      'files/{fileId}', 'doc_review:file_put', 'file_conflict', 'file_unavailable', 'upload_limit', 'storage_unavailable', 'X-File-Name', '--data-binary', 'fileIds', '26m']) {
      assert.ok(guide.includes(need), `инструкция не упоминает «${need}»`)
    }
  })

  it('README службы: таблица маршрутов выгрузки, раздел ключа, флаг OSP_DOC_REVIEW и предел индекса', () => {
    const readme = read('server', 'osp-api', 'README.md')
    for (const route of routes) {
      const [method, url] = route.split(' ')
      // В README адреса записаны в стиле Fastify: /requests/:id/processing/:corpusHash.
      assert.ok(readme.includes(`${method}`) && readme.includes(`${BASE}${url.replace(/\{(\w+)\}/g, ':$1')}`) || readme.includes(url), `README не называет ${route}`)
    }
    for (const need of ['OSP_DOC_REVIEW', 'OSP_DOC_REVIEW_MAX_ITEMS', 'docReviewDownloadsPerKey', 'doc_review', 'DOC_REVIEW_API.md', 'doc-review-api.v1.yaml', 'location ^~ /api/doc-review/',
      'corpusHash', 'doc_check_request_processing']) {
      assert.ok(readme.includes(need), `README не упоминает «${need}»`)
    }
  })
})
