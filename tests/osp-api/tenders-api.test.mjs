// Внешний API «Тендеры» (server/osp-api/src/lib/tendersApi.js): служебный ключ в шлюзе /api/db/*.
//   • решение по настоящей карте разделов (db-sections.json) — только разделы тендеров, справочники из короткого списка;
//   • шлюз: ключ → роль service_role во внутреннем токене, без пользователя; чужие таблицы — 403; ключ вместе со входом — 400;
//     отказы ключа (неизвестный, отозванный, чужого вида) и журнал вызовов.
// Права ключа в маршрутах файлов и замер кодов — tests/osp-api/access.test.mjs; таблицы ключей на базе — tests/osp-api/api-keys.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const KEY_ID = '7a000000-0000-4000-8000-000000000001'

describe('API «Тендеры»: права служебного ключа', { skip }, () => {
  let decideSections, loadSectionMap, TENDERS_API_RIGHTS, TENDERS_API_MODES
  before(async () => {
    ;({ decideSections, loadSectionMap } = await import(path.join(SERVER, 'src', 'lib', 'dbSections.js')))
    ;({ TENDERS_API_RIGHTS, TENDERS_API_MODES } = await import(path.join(SERVER, 'src', 'lib', 'tendersApi.js')))
  })
  const decideWith = (map, method, kind, name, { select = '', actions } = {}) => decideSections(map, TENDERS_API_RIGHTS, {
    kind, name, method, actions: actions || (kind === 'rpc' ? [] : [{ GET: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' }[method]]),
    select, params: new URLSearchParams(select ? { select } : {}), modes: TENDERS_API_MODES,
  })

  it('тендеры, участники, победители, ВОР — чтение и запись; справочники — только чтение', () => {
    const map = loadSectionMap()
    const ok = (...a) => assert.deepEqual(decideWith(map, ...a).denied, [], `${a[0]} ${a[2]}`)
    ok('GET', 'table', 'tenders', { select: '*, objects(name), counterparties(name)' })
    ok('POST', 'table', 'tenders')
    ok('PATCH', 'table', 'tenders')
    ok('POST', 'table', 'tender_counterparties')
    ok('DELETE', 'table', 'tender_counterparties')
    ok('POST', 'table', 'tender_winners')
    ok('PATCH', 'table', 'tender_docs')
    ok('POST', 'table', 'vor_rd_sets')
    ok('GET', 'table', 'objects')
    ok('GET', 'table', 'employee_directory')
    ok('POST', 'rpc', 'tender_compare_proposals')
    ok('POST', 'rpc', 'supply_autofill')
  })

  it('чужие разделы, задачи, функции «любого сотрудника», запись справочников и файлов — отказ', () => {
    const map = loadSectionMap()
    const no = (...a) => assert.ok(decideWith(map, ...a).denied.length > 0, `${a[0]} ${a[2]} должно быть закрыто`)
    no('GET', 'table', 'contracts')
    no('GET', 'table', 'tasks')
    no('GET', 'table', 'object_documents')
    no('GET', 'table', 's3_documents')
    no('GET', 'table', 'tenders', { select: '*, contracts(id)' })
    no('GET', 'table', 'tenders', { select: '*, s3:s3_documents(id)' })
    no('POST', 'table', 'objects')
    no('POST', 'table', 'app_settings')
    no('POST', 'table', 's3_documents')
    no('POST', 'rpc', 'dp_request_my_alerts')
    no('GET', 'table', 'user_roles')
    no('POST', 'table', 'bid_form_fields')
  })
})

describe('API «Тендеры»: шлюз /api/db/* по ключу', { skip }, () => {
  let app
  const upstream = []
  const logged = []
  const keys = {
    'tn-good': { ok: true, key: { id: KEY_ID, limitKey: KEY_ID, name: 'Робот', source: 'portal' } },
    'tn-revoked': { ok: false, key: { id: KEY_ID, name: 'Робот' }, reason: 'revoked' },
    'tn-rates': { ok: false, key: { id: KEY_ID, name: 'Расценки' }, reason: 'forbidden_resource' },
  }
  before(async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const { createTendersApi } = await import(path.join(SERVER, 'src', 'lib', 'tendersApi.js'))
    const apiKeys = {
      resolveTenders: async (k) => keys[k] || null,
      logCall: (row) => logged.push(row),
    }
    app = Fastify({ logger: false })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: 'http://127.0.0.1:9' }, auth: {} },
      gatewayOn: true,
      allow: {
        tables: Object.fromEntries(['tenders', 'contracts', 'tasks', 'objects'].map((t) => [t, { authenticated: ['select', 'insert', 'update', 'delete'] }])),
        rpc: {},
      },
      mint: createInternalTokens({ secret: SECRET, dbRole: 'api_login' }),
      tendersApi: createTendersApi({ apiKeys, limiters: {} }),
      fetch: async (url, init) => {
        const token = init.headers.authorization.slice('Bearer '.length)
        upstream.push({ url, method: init.method, claims: JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) })
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await app.ready()
  })
  after(async () => { await app?.close() })

  const call = (method, url, headers = {}) => app.inject({ method, url, headers: { 'content-type': 'application/json', ...headers }, payload: method === 'GET' ? undefined : '{}' })

  it('ключ читает и пишет тендеры: в PostgREST — service_role без пользователя; вызов — в журнал ключа', async () => {
    upstream.length = 0
    logged.length = 0
    const read = await call('GET', '/api/db/tenders?select=id', { 'x-api-key': 'tn-good' })
    assert.equal(read.statusCode, 200)
    const write = await call('PATCH', '/api/db/tenders?id=eq.1', { 'x-api-key': 'tn-good' })
    assert.equal(write.statusCode, 200)
    assert.equal(upstream.length, 2)
    for (const u of upstream) {
      assert.equal(u.claims.osp_role, 'service_role')
      assert.equal(u.claims.sub, undefined)
    }
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(logged.map((l) => [l.keyId, l.resource, l.status]), [[KEY_ID, 'tenders:tenders', 200], [KEY_ID, 'tenders:tenders', 200]])
  })

  it('чужая таблица, задачи — 403 без запроса в базу; ключ вместе со входом — 400', async () => {
    upstream.length = 0
    assert.equal((await call('GET', '/api/db/contracts?select=id', { 'x-api-key': 'tn-good' })).statusCode, 403)
    assert.equal((await call('GET', '/api/db/tasks?select=id', { 'x-api-key': 'tn-good' })).statusCode, 403)
    assert.equal((await call('GET', '/api/db/tenders?select=id,contracts(id)', { 'x-api-key': 'tn-good' })).statusCode, 403)
    assert.equal((await call('POST', '/api/db/objects', { 'x-api-key': 'tn-good' })).statusCode, 403)
    assert.equal((await call('GET', '/api/db/tenders?select=id', { 'x-api-key': 'tn-good', authorization: 'Bearer x' })).statusCode, 400)
    assert.equal(upstream.length, 0)
  })

  it('неизвестный и отозванный ключ — 401, ключ другого вида — 403', async () => {
    upstream.length = 0
    const unknown = await call('GET', '/api/db/tenders?select=id', { 'x-api-key': 'tn-nope' })
    assert.equal(unknown.statusCode, 401)
    assert.equal(unknown.json().code, 'OSP_API_KEY_INVALID')
    const revoked = await call('GET', '/api/db/tenders?select=id', { 'x-api-key': 'tn-revoked' })
    assert.equal(revoked.statusCode, 401)
    assert.equal(revoked.json().code, 'OSP_API_KEY_REVOKED')
    const rates = await call('GET', '/api/db/tenders?select=id', { 'x-api-key': 'tn-rates' })
    assert.equal(rates.statusCode, 403)
    assert.equal(rates.json().code, 'OSP_API_KEY_SCOPE')
    assert.equal(upstream.length, 0)
  })
})
