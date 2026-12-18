// OpenAPI выгрузки заявок ДП/ДС (docs/doc-review-api.v1.yaml, OpenAPI 3.1) и инструкция (docs/DOC_REVIEW_API.md) против кода и ТЗ
// «API выгрузки заявок ДП/ДС» (п. 4.1–4.9, 8). Без базы и без Docker. Проверяем обещанное:
//   • методы OpenAPI — ровно зарегистрированные маршруты выгрузки (GET me, index, requests/{id}, contracts/{id}, files/{id} и HEAD files/{id});
//   • схемы ответов описывают ровно поля из перечня тестов пакетов (tests/osp-api/lib/doc-review-shapes.mjs — один источник): те же имена,
//     типы, форматы и допустимые null; все поля обязательны (каждое поле присутствует всегда, ТЗ, раздел 4);
//   • словари значений (тип и этап заявки, вид и статус записи реестра, категории файлов, события и поля истории, роли, приоритет) совпадают с
//     тем, что записано в миграциях и коде портала; коды ошибок — перечень ТЗ, п. 4.8; набор кодов ответа каждого метода — по ТЗ;
//   • примеры в документе проходят проверку по своим схемам, hash примеров пакетов — настоящий хеш состояния, hash в индексе и ETag индекса
//     совпадают с примерами пакетов и индекса, текстовые ошибки примеров — те же, что отдаёт сервер;
//   • в документе и инструкции нет настоящих ключей; инструкция называет каждый метод, каждый код ошибки, настройки сервера и OpenAPI.
// Проверка настоящих пакетов на настоящей базе по этим схемам — tests/osp-api/doc-review-data.test.mjs.
import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSchema } from './lib/openapi-check.mjs'
import { NULLABLE, ME, INDEX, REQUEST_PACKAGE, CONTRACT_PACKAGE, REQUEST_TYPES, REQUEST_STATUSES, RECORD_TYPES } from './lib/doc-review-shapes.mjs'
import { stateHash, etagOf } from '../../server/osp-api/src/lib/docReviewHash.js'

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
    assert.equal(doc.info.version, '1.0.0')
    assert.deepEqual(doc.servers.map((s) => s.url), ['https://tender.su10.ru/api/doc-review/v1'])
    assert.deepEqual(doc.security, [{ ApiKey: [] }])
    assert.deepEqual(doc.components.securitySchemes.ApiKey, { ...doc.components.securitySchemes.ApiKey, type: 'apiKey', in: 'header', name: 'X-API-Key' })
    // Ключ не передаётся ни в параметрах адреса, ни где-либо ещё.
    const params = JSON.stringify(doc.paths) + JSON.stringify(doc.components.parameters)
    assert.ok(!/"in":"query"/.test(params), 'параметров адреса нет — ключ в ?key= не принимается')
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
    assert.equal(ids.length, 6)
    assert.equal(new Set(ids).size, ids.length)
  })

  it('методы OpenAPI — ровно зарегистрированные маршруты выгрузки: GET me, index, requests/{id}, contracts/{id}, files/{id} и HEAD files/{id}', () => {
    const declared = Object.entries(doc.paths).flatMap(([url, ops]) => Object.keys(ops).map((method) => `${method.toUpperCase()} ${url}`))
    assert.deepEqual(sorted(declared), sorted(routes))
    assert.deepEqual(sorted(routes), sorted(['GET /me', 'GET /index', 'GET /requests/{id}', 'GET /contracts/{id}', 'GET /files/{id}', 'HEAD /files/{id}']))
    for (const [url, ops] of Object.entries(doc.paths)) {
      for (const method of Object.keys(ops)) assert.ok(['get', 'head'].includes(method), `${method} ${url}: только чтение`)
    }
  })

  it('схемы ответов — ровно поля из перечня тестов пакетов: имена, типы, форматы, допустимые null, все поля обязательны', () => {
    sameAs(ME, components.schemas.Me, 'me')
    sameAs(INDEX, components.schemas.Index, 'index')
    sameAs(REQUEST_PACKAGE, components.schemas.RequestPackage, 'requestPackage')
    sameAs(CONTRACT_PACKAGE, components.schemas.ContractPackage, 'contractPackage')
    // Методы ссылаются на эти схемы.
    const body = (url, method = 'get', status = '200') => responseSchema(status, doc.paths[url][method]).content['application/json'].schema
    assert.deepEqual(body('/me'), { $ref: '#/components/schemas/Me' })
    assert.deepEqual(body('/index'), { $ref: '#/components/schemas/Index' })
    assert.deepEqual(body('/requests/{id}'), { $ref: '#/components/schemas/RequestPackage' })
    assert.deepEqual(body('/contracts/{id}'), { $ref: '#/components/schemas/ContractPackage' })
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
    const status = literals(read('migration', 'yandex', '20270202_doc_check_tax_clause_remove.sql'), /doc_check_requests_status_check\s+CHECK \(status IN \(([^)]*)\)\)/)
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
    assert.deepEqual(components.schemas.RequestStatus.enum, ['new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan'])
    assert.deepEqual(components.schemas.RequestType.enum, ['dp', 'ds', 'dp_conclusion'])
  })

  it('словари: статус записи реестра — STATUS_OPTIONS из utils/contractStatus; роли — ROLES портала; категории файлов — константы кода и умолчание базы', () => {
    const options = read('src', 'utils', 'contractStatus.js')
    const block = options.slice(options.indexOf('export const STATUS_OPTIONS = ['), options.indexOf(']', options.indexOf('export const STATUS_OPTIONS = [')))
    assert.deepEqual(dictionary('ContractStatus'), [...block.matchAll(/value: '([a-z_]+)'/g)].map((m) => m[1]))
    const roles = read('src', 'contexts', 'roleConstants.js')
    assert.deepEqual(sorted(dictionary('ActorRole')), sorted([...roles.slice(roles.indexOf('export const ROLES'), roles.indexOf('}', roles.indexOf('export const ROLES'))).matchAll(/'([a-z_]+)'/g)].map((m) => m[1])))
    // Категории: у заявки — две константы кода и «general» (загрузка без категории, умолчание колонки); у записи реестра — понятийное соглашение,
    // шаблон договора и тот же «general».
    const helpers = read('src', 'utils', 'docCheckHelpers.js')
    const concept = /export const DOC_CHECK_CONCEPT_CATEGORY = '([a-z_]+)'/.exec(helpers)[1]
    const chat = /export const DOC_CHECK_CHAT_CATEGORY = '([a-z_]+)'/.exec(helpers)[1]
    const contractConcept = /const CATEGORY = '([a-z_]+)'/.exec(read('src', 'components', 'ConceptAgreementCell.jsx'))[1]
    const template = /const TEMPLATE_CATEGORY = '([a-z_]+)'/.exec(read('src', 'components', 'ContractClausesTab.jsx'))[1]
    assert.match(read('migration', 'schema', 'prod-schema.sql'), /doc_category[^\n]*DEFAULT 'general'/)
    const dict = components.schemas.FileCategory['x-dictionary']
    assert.deepEqual(sorted(dict.map((e) => e.value)), sorted(['general', concept, chat, contractConcept, template]))
    const owners = Object.fromEntries(dict.map((e) => [e.value, e.owners]))
    assert.deepEqual(owners, { general: ['doc_check_request', 'contract'], [concept]: ['doc_check_request'], [chat]: ['doc_check_request'], [contractConcept]: ['contract'], [template]: ['contract'] })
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
      'OSP_NOT_FOUND', 'OSP_FILE_CHANGED', 'OSP_FILE_MISSING', 'OSP_RATE_LIMIT', 'OSP_UNAVAILABLE']
    assert.deepEqual(components.schemas.ErrorCode.enum, tz)
    assert.deepEqual(dictionary('ErrorCode'), tz)
    const source = ['routes/docReview.js', 'lib/docReviewGuard.js', 'lib/db.js'].map((f) => fs.readFileSync(path.join(SERVER, 'src', f), 'utf8')).join('\n')
    const guard = fs.readFileSync(path.join(SERVER, 'src', 'lib', 'docReviewGuard.js'), 'utf8')
    assert.ok(/OSP_API_KEY_\$\{found\.reason\.toUpperCase\(\)\}/.test(guard), 'коды отказа ключа собираются из причины хранилища')
    const reasons = ['revoked', 'expired', 'removed']
    for (const code of tz) {
      const derived = reasons.some((r) => code === `OSP_API_KEY_${r.toUpperCase()}`)
      assert.ok(derived || source.includes(`'${code}'`) || source.includes(`= '${code}'`), `кода ${code} нет в сервере`)
    }
    // Коды, которые маршруты и проверка ключа отдают клиенту. OSP_DOC_REVIEW_TOO_LARGE — внутренний код ошибки сборки индекса: клиенту он
    // уходит как OSP_UNAVAILABLE (503), в перечень ответов не входит.
    const own = ['routes/docReview.js', 'lib/docReviewGuard.js'].map((f) => fs.readFileSync(path.join(SERVER, 'src', f), 'utf8')).join('\n')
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
    // Тексты и коды в примерах ошибок — те же, что отдаёт сервер.
    const example = (name) => Object.values(components.responses[name].content['application/json'].examples)[0].value
    assert.deepEqual(example('BadRequest'), { error: 'ID заявки — UUID', code: 'OSP_BAD_REQUEST' })
    assert.deepEqual(example('RateLimited'), { error: 'Слишком много запросов по этому ключу — повторите через минуту', code: 'OSP_RATE_LIMIT' })
    assert.deepEqual(example('Unavailable'), { error: 'Сервис временно недоступен, повторите через минуту', code: 'OSP_UNAVAILABLE' })
    assert.deepEqual(example('FileChanged').code, 'OSP_FILE_CHANGED')
    assert.deepEqual(example('FileMissing').code, 'OSP_FILE_MISSING')
    for (const name of ['BadRequest', 'Unauthorized', 'Forbidden', 'NotFound', 'FileChanged', 'FileMissing', 'RateLimited', 'Unavailable']) {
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
  })

  it('примеры проходят проверку по схемам; hash примеров пакетов — настоящий хеш состояния; индекс и его ETag согласованы с примерами пакетов', () => {
    const jsonExamples = (op, status = '200') => Object.values(responseSchema(status, op).content['application/json'].examples).map((e) => e.value)
    const me = jsonExamples(doc.paths['/me'].get)[0]
    const index = jsonExamples(doc.paths['/index'].get)[0]
    const request = jsonExamples(doc.paths['/requests/{id}'].get)[0]
    const contract = jsonExamples(doc.paths['/contracts/{id}'].get)[0]
    for (const [name, value] of [['Me', me], ['Index', index], ['RequestPackage', request], ['ContractPackage', contract]]) {
      assert.deepEqual(checkSchema({ $ref: `#/components/schemas/${name}` }, value, components), [], name)
    }
    assert.equal(stateHash(request), request.hash, 'hash примера заявки = хеш состояния по приложению А')
    assert.equal(stateHash(contract), contract.hash, 'hash примера записи реестра')
    assert.equal(index.requests.find((r) => r.id === request.request.id).hash, request.hash, 'индекс и пакет заявки: один hash')
    assert.equal(index.contracts.find((c) => c.id === contract.contract.id).hash, contract.hash, 'индекс и пакет записи: один hash')
    assert.equal(request.request.contractId, contract.contract.id)
    assert.equal(contract.contract.requestId, request.request.id)
    assert.equal(components.headers.ETag.example, etagOf(index), 'ETag индекса в примере — хеш тела примера индекса')
    assert.deepEqual(index.requests.map((r) => r.number), [...index.requests.map((r) => r.number)].sort((a, b) => a - b))
    assert.deepEqual(index.contracts.map((c) => c.displayId), [...index.contracts.map((c) => c.displayId)].sort((a, b) => a - b))
    // Вложения сообщения есть среди файлов; почты и сумм в примерах нет.
    for (const message of request.messages) for (const id of message.fileIds) assert.ok(request.files.some((f) => f.id === id))
    assert.ok(!/@|₽|\d{3} \d{3}/.test(JSON.stringify([request, contract, index, me])), 'в примерах нет почты и сумм')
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
      'sha256', 'JCS', 'RFC 8785', 'hash-vectors.json', '20270327_api_keys_doc_review', 'osp-doc-sync']) {
      assert.ok(guide.includes(need), `инструкция не упоминает «${need}»`)
    }
    assert.match(guide, /только HTTPS/i)
    assert.match(guide, /20 000/)
  })

  it('README службы: таблица маршрутов выгрузки, раздел ключа, флаг OSP_DOC_REVIEW и предел индекса', () => {
    const readme = read('server', 'osp-api', 'README.md')
    for (const route of routes) {
      const [method, url] = route.split(' ')
      assert.ok(readme.includes(`${method}`) && readme.includes(`${BASE}${url.replace('{id}', ':id')}`) || readme.includes(url), `README не называет ${route}`)
    }
    for (const need of ['OSP_DOC_REVIEW', 'OSP_DOC_REVIEW_MAX_ITEMS', 'docReviewDownloadsPerKey', 'doc_review', 'DOC_REVIEW_API.md', 'doc-review-api.v1.yaml', 'location ^~ /api/doc-review/']) {
      assert.ok(readme.includes(need), `README не упоминает «${need}»`)
    }
  })
})
