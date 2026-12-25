// Внешний API «Тендеры» (server/osp-api/src/lib/tendersApi.js; допуск — lib/serviceApi.js): служебный ключ в шлюзе /api/db/*.
//   • решение по настоящей карте разделов (db-sections.json) — только разделы тендеров, справочники из короткого списка;
//   • шлюз: ключ → роль service_role во внутреннем токене, без пользователя; чужие таблицы — 403; ключ вместе со входом — 400;
//     отказы ключа (неизвестный, отозванный, чужого вида) и журнал вызовов.
// Права ключа в маршрутах файлов и замер кодов — tests/osp-api/access.test.mjs; таблицы ключей на базе — tests/osp-api/api-keys.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BAD_FUNCTIONS, BAD_WIRE } from './lib/protected-columns-cases.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const KEY_ID = '7a000000-0000-4000-8000-000000000001'

describe('API «Тендеры»: права служебного ключа', { skip }, () => {
  let decideSections, loadSectionMap, TENDERS_PROFILE
  before(async () => {
    ;({ decideSections, loadSectionMap } = await import(path.join(SERVER, 'src', 'lib', 'dbSections.js')))
    ;({ TENDERS_PROFILE } = await import(path.join(SERVER, 'src', 'lib', 'tendersApi.js')))
  })
  const decideWith = (map, method, kind, name, { select = '', actions } = {}) => decideSections(map, TENDERS_PROFILE.rights, {
    kind, name, method, actions: actions || (kind === 'rpc' ? [] : [{ GET: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' }[method]]),
    select, params: new URLSearchParams(select ? { select } : {}), modes: TENDERS_PROFILE.modes,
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
    'tn-good': { ok: true, key: { id: KEY_ID, limitKey: KEY_ID, name: 'Робот', source: 'portal', resources: ['tenders'] } },
    'tn-revoked': { ok: false, key: { id: KEY_ID, name: 'Робот', resources: ['tenders'] }, reason: 'revoked' },
    'tn-rates': { ok: false, key: { id: KEY_ID, name: 'Расценки', resources: [] }, reason: 'forbidden_resource' },
  }
  before(async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const { createServiceApi } = await import(path.join(SERVER, 'src', 'lib', 'serviceApi.js'))
    const apiKeys = {
      resolveService: async (k) => keys[k] || null,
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
      serviceApi: createServiceApi({ apiKeys, limiters: {} }),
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

// Слияние с «Контур.Фокус»: справочное чтение counterparties ключу «Тендеры» открыто (REFERENCE_TABLES), но защищённые колонки отчёта
// (src/data/db-protected-columns.json) закрыты на всех путях шлюза, в том числе на пути служебного ключа без учётки: проверка колонок стоит
// до карты разделов и роль service_role её не отключает.
describe('API «Тендеры»: защищённые колонки counterparties на пути ключа', { skip }, () => {
  const HIDDEN = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name', 'focus_details']
  let app
  let guard
  let upstream
  const logged = []
  const makeApp = async ({ protectedColumns } = {}) => {
    await app?.close()
    upstream = []
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const { createServiceApi } = await import(path.join(SERVER, 'src', 'lib', 'serviceApi.js'))
    const apiKeys = {
      resolveService: async (k) => (k === 'tn-good' ? { ok: true, key: { id: KEY_ID, limitKey: KEY_ID, name: 'Робот', source: 'portal', resources: ['tenders'] } } : null),
      logCall: (row) => logged.push(row),
    }
    app = Fastify({ logger: false })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: 'http://127.0.0.1:9' }, auth: {} },
      gatewayOn: true,
      allow: {
        tables: Object.fromEntries(['tenders', 'tender_counterparties', 'counterparties', 'objects'].map((t) => [t, { authenticated: ['select', 'insert', 'update', 'delete'] }])),
        rpc: {},
      },
      mint: createInternalTokens({ secret: SECRET, dbRole: 'api_login' }),
      serviceApi: createServiceApi({ apiKeys, limiters: {} }),
      ...(protectedColumns ? { protectedColumns } : {}),
      fetch: async (url, init) => {
        upstream.push({ url, method: init.method })
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await app.ready()
  }
  before(async () => {
    guard = await import(path.join(SERVER, 'src', 'lib', 'dbProtectedColumns.js'))
    await makeApp()
  })
  after(async () => { await app?.close() })

  const key = { 'x-api-key': 'tn-good' }
  const get = (url) => app.inject({ method: 'GET', url, headers: key })
  const send = (method, url, body) => app.inject({ method, url, headers: { ...key, 'content-type': 'application/json' }, payload: JSON.stringify(body) })

  it('справочное чтение counterparties ключу открыто, обычные колонки уходят в PostgREST как есть', async () => {
    upstream.length = 0
    const res = await get('/api/db/counterparties?select=id,name,inn&order=name')
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(upstream.length, 1)
    assert.equal(decodeURIComponent(upstream[0].url), 'http://127.0.0.1:9/counterparties?select=id,name,inn&order=name')
  })

  it('явная колонка отчёта — отказ 403 до PostgREST: в select, фильтре, order, во вложенной связи (все шесть колонок)', async () => {
    for (const col of HIDDEN) {
      for (const url of [
        `/api/db/counterparties?select=id,${col}`,
        `/api/db/counterparties?select=id&${col}=not.is.null`,
        `/api/db/counterparties?select=id&order=${col}.desc`,
        `/api/db/counterparties?select=id&or=(${col}.eq.1,name.eq.x)`,
        `/api/db/tenders?select=id,counterparties(id,${col})`,
        `/api/db/tenders?select=id,cp:counterparties(${col})`,
        `/api/db/tenders?select=id,tender_counterparties(counterparties(${col}))`,
        `/api/db/tenders?select=id,counterparties(id)&counterparties.${col}=eq.1`,
      ]) {
        upstream.length = 0
        const res = await get(url)
        assert.equal(res.statusCode, 403, `${col}: ${url} → ${res.statusCode} ${res.body}`)
        assert.equal(res.json().code, '42501', url)
        assert.doesNotMatch(res.json().message, /ключ API «Тендеры»/, `${url}: отказ даёт проверка колонок, а не карта разделов`)
        assert.equal(upstream.length, 0, `${url}: до PostgREST не дошло`)
      }
    }
  })

  it('отказ по защищённой колонке пишется в журнал ключа с причиной «ресурс ключу не открыт»', async () => {
    logged.length = 0
    const res = await get('/api/db/counterparties?select=id,ogrn')
    assert.equal(res.statusCode, 403)
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(logged.map((l) => [l.keyId, l.resource, l.status, l.reason]), [[KEY_ID, 'tenders:counterparties', 403, 'forbidden_resource']])
  })

  it('«*» (верхний, вложенный, пустой select) раскрывается в явный перечень без защищённых колонок', async () => {
    const listed = guard.loadProtectedColumns().tables.get('counterparties').columns
    for (const url of [
      '/api/db/counterparties?select=*',
      '/api/db/counterparties',
      '/api/db/tenders?select=id,counterparties(*)',
      '/api/db/tenders?select=*,tender_counterparties(counterparties(*))',
    ]) {
      upstream.length = 0
      const res = await get(url)
      assert.equal(res.statusCode, 200, `${url}: ${res.body}`)
      assert.equal(upstream.length, 1)
      const sent = decodeURIComponent(upstream[0].url)
      for (const col of HIDDEN) assert.ok(!sent.includes(col), `${url}: «${col}» ушла в PostgREST: ${sent}`)
      assert.ok(sent.includes(listed.join(',')), `${url}: явный перечень базовых колонок: ${sent}`)
    }
  })

  it('запись: добавление контрагента ключу открыто (правило раздела), но ключ защищённой колонки в теле — отказ 403, ответ записи — без этих колонок', async () => {
    const send = (method, url, body, headers = {}) => app.inject({ method, url, headers: { ...key, 'content-type': 'application/json', ...headers }, payload: JSON.stringify(body) })
    upstream.length = 0
    const ok = await send('POST', '/api/db/counterparties', { name: 'ООО «Вымышленная»' })
    assert.equal(ok.statusCode, 200, ok.body)
    assert.equal(upstream.length, 1, 'обычное добавление уходит в PostgREST')
    for (const col of HIDDEN) {
      for (const body of [{ name: 'ООО', [col]: 'x' }, [{ name: 'ООО А' }, { name: 'ООО Б', [col]: 'x' }]]) {
        upstream.length = 0
        const res = await send('POST', '/api/db/counterparties', body)
        assert.equal(res.statusCode, 403, `${col}: ${res.body}`)
        assert.match(res.json().message, new RegExp(`колонка ${col}`), 'отказ называет колонку из списка')
        assert.equal(upstream.length, 0, `${col}: до PostgREST не дошло`)
      }
      // Правка и удаление контрагента ключу не открыты вовсе (правило «любой сотрудник» — только чтение).
      assert.equal((await send('PATCH', '/api/db/counterparties?id=eq.1', { [col]: 'x' })).statusCode, 403, `PATCH ${col}`)
    }
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/db/counterparties?id=eq.1', headers: key })).statusCode, 403)
    // Ответ записи без select получает явный перечень: защищённые колонки не возвращаются «с телом».
    upstream.length = 0
    const rep = await send('POST', '/api/db/counterparties', { name: 'ООО «Ответ»' }, { prefer: 'return=representation' })
    assert.equal(rep.statusCode, 200, rep.body)
    const sent = decodeURIComponent(upstream[0].url)
    assert.match(sent, /[?&]select=/, 'у ответа записи появился явный select')
    for (const col of HIDDEN) assert.ok(!sent.includes(col), `«${col}» ушла в PostgREST: ${sent}`)
  })

  it('самопроверка: без списка защищённых колонок те же запросы ключа доходят до PostgREST (проверка выше держится на этом списке, не на карте разделов)', async () => {
    await makeApp({ protectedColumns: guard.validateProtectedColumns({ tables: {} }) })
    upstream.length = 0
    assert.equal((await get('/api/db/counterparties?select=id,ogrn,full_name,focus_data')).statusCode, 200)
    assert.equal((await get('/api/db/tenders?select=id,counterparties(id,ogrn)')).statusCode, 200)
    assert.equal(upstream.length, 2, 'с пустым списком запросы ушли в базу')
    await makeApp()
    upstream.length = 0
    assert.equal((await get('/api/db/counterparties?select=id,ogrn,full_name,focus_data')).statusCode, 403)
    assert.equal((await get('/api/db/tenders?select=id,counterparties(id,ogrn)')).statusCode, 403)
    assert.equal(upstream.length, 0)
  })
})

// Адрес запроса проверка колонок и PostgREST обязаны читать одинаково. Здесь — настоящий сокет и подделка PostgREST за HTTP: то, что
// служба перешлёт в базу, проходит тот же разбор адреса (new URL), что на сервере, а app.inject отрезает «#…» ещё до службы.
describe('API «Тендеры»: защищённые колонки и формы адреса, которые читаются по-разному', { skip }, () => {
  const HIDDEN = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name', 'focus_details']
  let app
  let upstreamServer
  const seen = []
  before(async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens, SECTION_MAP } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const { createServiceApi } = await import(path.join(SERVER, 'src', 'lib', 'serviceApi.js'))
    upstreamServer = http.createServer((req, res) => {
      seen.push(req.url)
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('[]')
    })
    await new Promise((r) => upstreamServer.listen(0, '127.0.0.1', r))
    app = Fastify({ logger: false })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: `http://127.0.0.1:${upstreamServer.address().port}` }, auth: {} },
      gatewayOn: true,
      // Настоящий список шлюза и настоящая карта разделов: отказ не должен держаться на урезанном списке теста.
      allow: JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', 'allow.json'), 'utf8')),
      sectionMap: SECTION_MAP,
      mint: createInternalTokens({ secret: SECRET, dbRole: 'api_login' }),
      serviceApi: createServiceApi({ apiKeys: { resolveService: async () => ({ ok: true, key: { id: KEY_ID, limitKey: KEY_ID, name: 'Робот', resources: ['tenders'] } }), logCall: () => {} }, limiters: {} }),
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
  })
  after(async () => {
    app?.server.closeAllConnections()
    await app?.close()
    await new Promise((r) => (upstreamServer ? upstreamServer.close(r) : r()))
  })

  // Адрес уходит в службу байт в байт (клиент не чинит и не отрезает его). → { status, body }
  const get = (target) => new Promise((resolve, reject) => {
    const socket = net.connect(app.server.address().port, '127.0.0.1', () => {
      socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\nx-api-key: tn-good\r\nconnection: close\r\n\r\n`)
    })
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (c) => { data += c })
    socket.on('error', reject)
    socket.on('close', () => resolve({ status: Number(data.split(' ')[1]), body: data.slice(data.indexOf('\r\n\r\n') + 4) }))
  })
  const refused = async (target, status) => {
    seen.length = 0
    const res = await get(target)
    assert.equal(res.status, status, `${target} → ${res.status} ${res.body}; в базу ушло: ${seen.join(' ')}`)
    assert.equal(seen.length, 0, `${target}: до PostgREST не дошло`)
  }
  const q = (text) => encodeURIComponent(text)

  it('обычные запросы ключа по настоящим спискам проходят: колонки, связи, or с текстом в кавычках, пример из «Доступа к API»', async () => {
    const { API_RESOURCES } = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    const example = API_RESOURCES.find((r) => r.code === 'tenders').examplePath
    assert.match(example, /work_description/, 'колонки description у тендеров нет')
    for (const target of [
      example,
      '/api/db/counterparties?select=id,name,inn&order=name.asc',
      `/api/db/counterparties?select=id,name&or=${q('(name.ilike."*а (б), в*",inn.ilike.*77*)')}`,
      `/api/db/tenders?select=id,counterparties(name)&work_description=ilike.${q('*№\\1 #2*')}`,
      '/api/db/tenders?select=id,cp:counterparties!winner_counterparty_id(id,name)&order=cp(name).asc',
    ]) {
      seen.length = 0
      const res = await get(target)
      assert.equal(res.status, 200, `${target} → ${res.body}`)
      assert.equal(seen.length, 1, target)
    }
  })

  it('связь по имени колонки-ключа, разворот и json-путь — отказ по настоящим спискам', async () => {
    for (const col of HIDDEN) {
      await refused(`/api/db/tenders?select=id,w:winner_counterparty_id(id,${col})`, 403)
      await refused(`/api/db/tender_counterparties?select=id,...counterparties(${col})`, 403)
      await refused(`/api/db/tenders?select=id,tender_winners(counterparties(x:${col}->>a))`, 403)
      await refused(`/api/db/counterparties?select=id&${col}->>a=eq.1`, 403)
    }
  })

  it('«#» в параметрах — отказ: PostgREST получил бы только часть адреса, и «select» после «#» пропал бы', async () => {
    await refused('/api/db/counterparties?order=name#&select=id', 400)
    await refused('/api/db/counterparties?id=neq.00000000-0000-4000-8000-000000000000#&select=id', 400)
    await refused('/api/db/tenders?select=id#,counterparties(ogrn)', 400)
  })

  it('обратная косая черта в имени колонки — отказ: PostgREST читает «"og\\rn"» как ogrn', async () => {
    await refused(`/api/db/counterparties?select=id&order=${q('"og\\rn".desc')}`, 400)
    await refused(`/api/db/tenders?select=id,cp:counterparties(id)&order=${q('cp("og\\rn").desc')}`, 400)
    await refused(`/api/db/counterparties?select=id&${q('"focus\\_data"->>company')}=like.*`, 400)
    await refused(`/api/db/tenders?select=id,counterparties(id)&${q('counterparties."og\\rn"->x')}=eq.1`, 400)
  })

  it('or / and: защищённая колонка видна при любой расстановке кавычек, скобок и пробелов', async () => {
    for (const value of [
      '(name.eq.a",ogrn.eq.1,name.eq.b")',
      '(and (name.eq.x,ogrn.eq.1))',
      '(name.eq.x,not.or\t(name.eq.y,full_name.like.A*))',
      '(name.cs.{(},ogrn.eq.1,name.cs.{)})',
      '(name.eq.a",focus_data->company->>name.like.A*,name.eq.b")',
      '(name.eq.a","og\\rn".eq.1,name.eq.b")',
    ]) {
      await refused(`/api/db/counterparties?select=id&or=${q(value)}`, 403)
      await refused(`/api/db/tenders?select=id,cp:counterparties(id)&cp.or=${q(value)}`, 403)
    }
  })

  // PostgREST обрезает любое имя на первом NUL (trimNullChars): «ogrn%00zz» уходит в базу как ogrn, а проверка по словам видит другое имя.
  it('байт NUL в любом имени или значении параметра — отказ 400 до PostgREST', async () => {
    for (const target of [
      `/api/db/counterparties?select=id&or=${q('(name.eq.a","ogrn\u0000".eq.222,name.eq.b")')}`,
      '/api/db/counterparties?select=id&%22ogrn%00zz%22=like.1*',
      '/api/db/counterparties?select=id&%22focus_data%00%22->>x=eq.7',
      '/api/db/counterparties?select=id&ogrn%00=eq.1',
      '/api/db/counterparties?select=id,%22ogrn%00%22',
      '/api/db/counterparties?select=id&order=%22ogrn%00%22.desc',
      '/api/db/counterparties?select=id&name=eq.a%00',
      `/api/db/tenders?select=id,counterparties(id)&counterparties.or=${q('("ogrn\u0000".eq.222)')}`,
      '/api/db/tenders?select=id,counterparties(id)&counterparties.%22full_name%00%22=eq.1',
    ]) await refused(target, 400)
  })

  it('NUL в имени колонки тела записи и аргумента функции — отказ 400: на любой глубине, в повторном ключе и в форме', async () => {
    const post = async (target, body, type = 'application/json') => {
      seen.length = 0
      const res = await app.inject({ method: 'POST', url: target, headers: { 'x-api-key': 'tn-good', 'content-type': type }, payload: body })
      assert.equal(res.statusCode, 400, `${target} ${body} → ${res.statusCode} ${res.body}`)
      assert.equal(seen.length, 0, `${target} ${body}: до PostgREST не дошло`)
    }
    for (const body of [
      '{"work_description":"x","work\\u0000":"y"}',
      '[{"work_description":"x"},{"work_description\\u0000zz":"y"}]',
      '{"work_description":"x","a":{"b":[{"c\\u0000":1}]}}',
      '{"work\\u0000":"x","work\\u0000":"y"}',
    ]) await post('/api/db/tenders', body)
    await post('/api/db/rpc/supply_autofill', '{"p_tender\\u0000":"x"}')
    await post('/api/db/tenders', 'work_description%00=x', 'application/x-www-form-urlencoded')
    // Экранированный обратный слеш перед «u0000» — это не NUL: такой ключ проверка не путает.
    seen.length = 0
    const plain = await app.inject({ method: 'POST', url: '/api/db/tenders', headers: { 'x-api-key': 'tn-good', 'content-type': 'application/json' }, payload: '{"work_description":"a\\u0000b"}' })
    assert.equal(plain.statusCode, 200, `значение с \\u0000 не имя: ${plain.body}`)
    assert.equal(seen.length, 1)
  })

  // Неизвестное имя колонки PostgREST передаёт в базу как "таблица"."имя", а PostgreSQL читает это как функцию от строки.
  it('функция от строки («to_jsonb», «row_to_json», «record_out» …) у защищённой таблицы — отказ до PostgREST', async () => {
    // projects ключу неизвестна (404 до проверки колонок) — эти формы проверяет tests/db/protected-columns-postgrest.test.mjs.
    for (const [table, query] of [...BAD_FUNCTIONS, ...BAD_WIRE].filter(([t]) => t !== 'projects')) {
      seen.length = 0
      const res = await get(`/api/db/${table}?${query}`)
      assert.ok(res.status === 400 || res.status === 403, `${table}?${query} → ${res.status} ${res.body}; в базу ушло: ${seen.join(' ')}`)
      assert.equal(seen.length, 0, `${table}?${query}: до PostgREST не дошло`)
    }
  })
})
