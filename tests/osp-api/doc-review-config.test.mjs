// API выгрузки заявок ДП/ДС без базы: флаг OSP_DOC_REVIEW, разбор If-None-Match и порядок проверок ключа
// (server/osp-api/src/lib/docReviewGuard.js, routes/docReview.js) на подменённом хранилище ключей. Данные и права на настоящей
// базе — tests/osp-api/doc-review-routes.test.mjs (нужен PostgreSQL); здесь то, что обязано работать и без неё:
//   • OSP_DOC_REVIEW: пусто и 0 — выключено, 1 — включено, любое другое значение — ошибка запуска;
//   • If-None-Match: «*», список тегов, слабая форма W/"…"; неверная запись отвергается;
//   • проверка ключа: выключена — 503 без чтения ключа; ключ только в ?key= или заголовка нет — 401 без обращения к хранилищу;
//     исчерпан предел неверных ключей адреса — 429 без обращения к хранилищу; причины хранилища → коды ТЗ, п. 4.8;
//   • журнал вызовов: ресурс doc_review:<вызов>, код, число элементов, причина, адрес; ключа и адреса с параметрами нет.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'

const KEY_ID = '0a0a0a0a-0000-4000-8000-000000000011'
const REQ_ID = 'f1f1f1f1-0000-4000-8000-0000000010f1'
const BASE = '/api/doc-review/v1'

describe('выгрузка заявок ДП/ДС: настройка и проверка ключа без базы', { skip }, () => {
  let lib
  let config
  let routes
  let hash
  let limits

  before(async () => {
    config = await import(path.join(SERVER, 'src', 'config.js'))
    routes = await import(path.join(SERVER, 'src', 'routes', 'docReview.js'))
    hash = await import(path.join(SERVER, 'src', 'lib', 'docReviewHash.js'))
    limits = await import(path.join(SERVER, 'src', 'lib', 'limits.js'))
    lib = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
  })

  it('OSP_DOC_REVIEW: пусто и 0 — выключено, 1 — включено, другое значение — ошибка запуска', () => {
    for (const raw of [undefined, '', '  ', '0']) assert.deepEqual(config.parseDocReview({ OSP_DOC_REVIEW: raw }), { enabled: false, maxIndexItems: 20000 }, `«${raw}»`)
    for (const raw of ['1', ' 1 ']) assert.deepEqual(config.parseDocReview({ OSP_DOC_REVIEW: raw }), { enabled: true, maxIndexItems: 20000 })
    for (const raw of ['true', 'yes', 'on', '2', '01', 'да', '1,0']) assert.throws(() => config.parseDocReview({ OSP_DOC_REVIEW: raw }), /OSP_DOC_REVIEW/, raw)
    assert.equal(config.loadConfig({}).docReview.enabled, false, 'по умолчанию выключено')
    assert.equal(config.loadConfig({ OSP_DOC_REVIEW: '1' }).docReview.enabled, true)
    assert.throws(() => config.loadConfig({ OSP_DOC_REVIEW: 'включить' }), /OSP_DOC_REVIEW/)
  })

  // ТЗ, п. 4.2: «если элементов станет больше 20 000, способ выдачи пересматривается» — предел памяти службы, настройка.
  it('OSP_DOC_REVIEW_MAX_ITEMS: по умолчанию 20 000, целое от 1; нецелое, ноль, минус, текст — ошибка запуска', () => {
    assert.equal(config.DOC_REVIEW_MAX_ITEMS, 20000)
    assert.equal(config.loadConfig({}).docReview.maxIndexItems, 20000)
    assert.equal(config.parseDocReview({ OSP_DOC_REVIEW_MAX_ITEMS: '' }).maxIndexItems, 20000)
    assert.equal(config.parseDocReview({ OSP_DOC_REVIEW: '1', OSP_DOC_REVIEW_MAX_ITEMS: ' 5000 ' }).maxIndexItems, 5000)
    assert.equal(config.loadConfig({ OSP_DOC_REVIEW_MAX_ITEMS: '40000' }).docReview.maxIndexItems, 40000)
    for (const raw of ['0', '-5', '1.5', '2e4', '20 000', 'много', '0x10', '1234567890']) {
      assert.throws(() => config.parseDocReview({ OSP_DOC_REVIEW_MAX_ITEMS: raw }), /OSP_DOC_REVIEW_MAX_ITEMS/, raw)
    }
  })

  it('пределы по умолчанию — ТЗ, п. 4.8: 300 запросов в минуту на ключ и 4 одновременных скачивания', () => {
    assert.deepEqual(limits.DEFAULT_LIMITS.docReviewPerKey, { max: 300, windowMs: 60_000 })
    assert.equal(limits.DEFAULT_LIMITS.docReviewDownloadsPerKey, 4)
  })

  it('If-None-Match: «*», список, слабая форма; пусто — нет заголовка; неверная запись — null', () => {
    const etag = `"${'a'.repeat(64)}"`
    const other = `"${'b'.repeat(64)}"`
    assert.deepEqual(routes.parseIfNoneMatch(undefined), [])
    assert.deepEqual(routes.parseIfNoneMatch(''), [])
    assert.deepEqual(routes.parseIfNoneMatch('*'), ['*'])
    assert.deepEqual(routes.parseIfNoneMatch(`W/${etag}, ${other}`), [etag, other])
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch(etag), etag), true)
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch(`W/${etag}`), etag), true, 'слабый тег — слабое сравнение')
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch(`${other}, ${etag}`), etag), true)
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch('*'), etag), true)
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch(other), etag), false)
    assert.equal(routes.etagMatches([], etag), false)
    for (const bad of ['abc', etag.slice(1, -1), 'W/abc', `${etag} ${other}`, '*, "x"', '"a', 'W/', '"a"b', `${etag},abc`, `${etag}, W/`, '*,', ', *', '* *']) {
      assert.equal(routes.parseIfNoneMatch(bad), null, bad)
    }
  })

  // RFC 9110, п. 5.6.1.2: получатель обязан разобрать и игнорировать разумное число пустых элементов списка.
  it('If-None-Match: пустые элементы списка пропускаются, неверный непустой элемент по-прежнему — null', () => {
    const etag = `"${'a'.repeat(64)}"`
    const other = `"${'b'.repeat(64)}"`
    for (const header of [`${etag},`, `, ${etag}`, `,${etag}`, `${etag}, , ${other}`, `${etag},,${other}`, ` , ${etag} , `, `W/${etag},`]) {
      const tags = routes.parseIfNoneMatch(header)
      assert.ok(Array.isArray(tags), `«${header}» разобрано`)
      assert.equal(routes.etagMatches(tags, etag), true, `«${header}» совпадает с ETag`)
    }
    assert.deepEqual(routes.parseIfNoneMatch(`${etag}, , ${other}`), [etag, other])
    assert.deepEqual(routes.parseIfNoneMatch(`, ${etag}`), [etag])
    // Из одних пустых элементов — нет ни одного тега: как отсутствие заголовка (совпадения нет), а не ошибка.
    for (const header of [',', ', ,', ' ,, ,']) assert.deepEqual(routes.parseIfNoneMatch(header), [], header)
    assert.equal(routes.etagMatches(routes.parseIfNoneMatch(`${other},`), etag), false)
  })

  describe('проверка ключа и методы на подменённом хранилище ключей', () => {
    let app
    let journal
    let lookups
    let store
    let authFail
    let nowMs
    const index = { schema: 1, requests: [{ id: REQ_ID, number: 1051, hash: 'c'.repeat(64) }], contracts: [] }

    // Хранилище: ключ → результат resolveDocReview (или исключение); журнал — в массив.
    const keys = new Map()
    const fastifyOptions = { logger: false }

    async function build({ enabled = true, authFailMax = 5, rateMax = 3 } = {}) {
      const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
      const { installAccess } = await import(path.join(SERVER, 'src', 'lib', 'access.js'))
      const { OPEN_ROUTES } = await import(path.join(SERVER, 'src', 'open-routes.js'))
      journal = []
      lookups = 0
      nowMs = Date.parse('2026-12-14T06:05:00.123Z')
      store = {
        resolveDocReview: async (secret) => {
          lookups += 1
          const value = keys.get(secret)
          if (value instanceof Error) throw value
          return value ?? null
        },
        logCall: (entry) => journal.push(entry),
      }
      authFail = limits.createRateLimit({ max: authFailMax, windowMs: 60_000 })
      const limiters = { authFail, docReviewRate: limits.createRateLimit({ max: rateMax, windowMs: 60_000 }) }
      app = Fastify(fastifyOptions)
      installAccess(app, { authenticate: () => assert.fail('вход пользователя не нужен'), limiters, openRoutes: OPEN_ROUTES })
      // База не нужна: пакеты и индекс подменяются ниже.
      routes.registerDocReview(app, { config: { docReview: { enabled } }, db: { read: async () => assert.fail('чтение базы не подменено') },
        limiters, apiKeys: store, now: () => nowMs })
      app.docReviewData.index = async () => ({ body: index, etag: hash.etagOf(index) })
      app.docReviewData.requestPackage = async (id) => (id === REQ_ID ? { schema: 1, hash: 'd'.repeat(64), request: { id } } : null)
      app.docReviewData.contractPackage = async () => null
      await app.ready()
      return app
    }
    const key = (extra = {}) => ({ ok: true, key: { id: KEY_ID, limitKey: KEY_ID, name: 'ПК юриста', source: 'portal', prefix: 'osp_Ab12Cd34', expiresOn: null, resources: ['doc_review'], ...extra } })
    const call = (url, headers = {}, remoteAddress = '203.0.113.5') => app.inject({ method: 'GET', url: `${BASE}${url}`, headers, remoteAddress })
    const wait = () => new Promise((resolve) => setTimeout(resolve, 20))
    after(async () => { await app?.close() })

    it('выключена: 503 OSP_UNAVAILABLE с Retry-After, хранилище ключей не читается, журнал пуст', async () => {
      await build({ enabled: false })
      keys.set('good-key', key())
      for (const headers of [{}, { 'x-api-key': 'good-key' }]) {
        const res = await call('/me', headers)
        assert.equal(res.statusCode, 503)
        assert.deepEqual(res.json(), { error: 'Выгрузка заявок выключена на сервере', code: 'OSP_UNAVAILABLE' })
        assert.equal(res.headers['retry-after'], '60')
      }
      await wait()
      assert.equal(lookups, 0)
      assert.deepEqual(journal, [])
      await app.close()
    })

    it('ключа нет или он только в ?key=: 401 OSP_API_KEY_MISSING без обращения к хранилищу и к пределу неверных ключей', async () => {
      await build()
      keys.set('good-key', key())
      for (const url of ['/me', '/me?key=good-key', '/index?api_key=good-key&key=good-key', `/requests/${REQ_ID}?key=good-key`]) {
        const res = await call(url)
        assert.equal(res.statusCode, 401, url)
        assert.equal(res.json().code, 'OSP_API_KEY_MISSING')
      }
      for (let i = 0; i < 10; i++) await call('/me?key=good-key')
      assert.equal(lookups, 0)
      assert.equal(authFail.blocked('203.0.113.5'), false)
      assert.equal((await call('/me?key=junk', { 'x-api-key': 'good-key' })).statusCode, 200, 'решает заголовок')
      await wait()
      await app.close()
    })

    it('причины хранилища → коды ТЗ, п. 4.8; журнал пишет обращения известных ключей причиной, неизвестных — нет', async () => {
      await build({ authFailMax: 50 })
      keys.set('revoked', { ok: false, reason: 'revoked', key: key().key })
      keys.set('expired', { ok: false, reason: 'expired', key: key().key })
      keys.set('removed', { ok: false, reason: 'removed', key: key().key })
      keys.set('foreign', { ok: false, reason: 'forbidden_resource', key: key().key })
      const cases = [['revoked', 401, 'OSP_API_KEY_REVOKED', lib.REFUSALS.revoked], ['expired', 401, 'OSP_API_KEY_EXPIRED', lib.REFUSALS.expired],
        ['removed', 401, 'OSP_API_KEY_REMOVED', lib.REFUSALS.removed], ['foreign', 403, 'OSP_API_KEY_SCOPE', null], ['unknown', 401, 'OSP_API_KEY_INVALID', null]]
      for (const [secret, status, code, text] of cases) {
        const res = await call('/index', { 'x-api-key': secret })
        assert.equal(res.statusCode, status, secret)
        assert.equal(res.json().code, code)
        if (text) assert.equal(res.json().error, text)
        assert.deepEqual(Object.keys(res.json()).sort(), ['code', 'error'])
        assert.equal(res.headers['cache-control'], 'no-store')
      }
      await wait()
      assert.deepEqual(journal.map((e) => [e.resource, e.status, e.reason]), [
        ['doc_review:index', 401, 'revoked'], ['doc_review:index', 401, 'expired'], ['doc_review:index', 401, 'removed'], ['doc_review:index', 403, 'forbidden_resource'],
      ], 'неизвестному ключу журнал не нужен: ему некуда записаться')
      await app.close()
    })

    it('хранилище ключей недоступно: 503 OSP_UNAVAILABLE с Retry-After, а не «неверный ключ»; неверные ключи тратят предел адреса', async () => {
      await build({ authFailMax: 2 })
      keys.set('down', Object.assign(new Error('нет подключения'), { code: 'OSP_API_KEYS_NO_DB' }))
      const down = await call('/me', { 'x-api-key': 'down' })
      assert.equal(down.statusCode, 503)
      assert.equal(down.json().code, 'OSP_UNAVAILABLE')
      assert.equal(down.headers['retry-after'], '60')
      assert.equal(authFail.blocked('203.0.113.5'), false, 'сбой хранилища — не вина клиента')
      for (let i = 0; i < 2; i++) assert.equal((await call('/me', { 'x-api-key': 'unknown' })).statusCode, 401)
      keys.set('good-key', key())
      const blocked = await call('/me', { 'x-api-key': 'good-key' })
      assert.equal(blocked.statusCode, 429)
      assert.equal(blocked.json().code, 'OSP_RATE_LIMIT')
      assert.equal(blocked.headers['retry-after'], '60')
      assert.equal(lookups, 3, 'заблокированный адрес до хранилища не доходит')
      await app.close()
    })

    it('me, index, пакеты: ответ по ТЗ; If-None-Match — 304 без тела; 400, 404; журнал вызовов', async () => {
      await build({ rateMax: 100 })
      keys.set('good-key', key({ expiresOn: '2027-01-31' }))
      const h = { 'x-api-key': 'good-key' }
      const me = await call('/me', h)
      assert.equal(me.statusCode, 200)
      assert.deepEqual(me.json(), { schema: 1, key: { id: KEY_ID, name: 'ПК юриста', prefix: 'osp_Ab12Cd34', expiresOn: '2027-01-31' },
        resources: ['doc_review'], objects: 'all', serverTime: '2026-12-14T06:05:00.123Z' })
      assert.equal(me.headers['cache-control'], 'no-store')
      const full = await call('/index', h)
      assert.equal(full.statusCode, 200)
      assert.deepEqual(full.json(), index)
      const etag = full.headers.etag
      assert.equal(etag, hash.etagOf(index))
      const same = await call('/index', { ...h, 'if-none-match': `W/${etag}` })
      assert.equal(same.statusCode, 304)
      assert.equal(same.body, '')
      assert.equal(same.headers.etag, etag)
      assert.equal((await call('/index', { ...h, 'if-none-match': 'x' })).json().code, 'OSP_BAD_REQUEST')
      assert.equal((await call(`/requests/${REQ_ID}`, h)).json().hash, 'd'.repeat(64))
      assert.equal((await call('/requests/f1f1f1f1-0000-4000-8000-0000000010f2', h)).statusCode, 404)
      assert.equal((await call('/contracts/f1f1f1f1-0000-4000-8000-0000000010f1', h)).json().code, 'OSP_NOT_FOUND')
      assert.equal((await call('/requests/not-a-uuid', h)).json().code, 'OSP_BAD_REQUEST')
      await wait()
      assert.deepEqual(journal.map((e) => [e.keyId, e.resource, e.status, e.rows, e.reason, e.ip]), [
        [KEY_ID, 'doc_review:me', 200, null, null, '203.0.113.5'],
        [KEY_ID, 'doc_review:index', 200, 1, null, '203.0.113.5'],
        [KEY_ID, 'doc_review:index', 304, 0, null, '203.0.113.5'],
        [KEY_ID, 'doc_review:index', 400, null, 'bad_param', '203.0.113.5'],
        [KEY_ID, 'doc_review:request', 200, 1, null, '203.0.113.5'],
        [KEY_ID, 'doc_review:request', 404, 0, 'not_found', '203.0.113.5'],
        [KEY_ID, 'doc_review:contract', 404, 0, 'not_found', '203.0.113.5'],
        [KEY_ID, 'doc_review:request', 400, null, 'bad_param', '203.0.113.5'],
      ])
      for (const entry of journal) assert.ok(!JSON.stringify(entry).includes('good-key'), 'ключа в журнале нет')
      await app.close()
    })

    it('предел запросов на ключ: после исчерпания 429 OSP_RATE_LIMIT с Retry-After, причина rate_limit в журнале', async () => {
      await build({ rateMax: 2 })
      keys.set('good-key', key())
      const h = { 'x-api-key': 'good-key' }
      assert.equal((await call('/me', h)).statusCode, 200)
      assert.equal((await call('/me', h)).statusCode, 200)
      const res = await call('/me', h)
      assert.equal(res.statusCode, 429)
      assert.equal(res.json().code, 'OSP_RATE_LIMIT')
      assert.equal(res.headers['retry-after'], '60')
      await wait()
      assert.deepEqual(journal.map((e) => [e.status, e.reason]), [[200, null], [200, null], [429, 'rate_limit']])
      await app.close()
    })

    it('только GET: HEAD, POST, PUT, PATCH, DELETE и OPTIONS на каждый адрес — 404 без ключа и с ключом', async () => {
      await build()
      keys.set('good-key', key())
      for (const url of ['/me', '/index', `/requests/${REQ_ID}`, `/contracts/${REQ_ID}`]) {
        for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
          for (const headers of [{}, { 'x-api-key': 'good-key' }]) {
            const res = await app.inject({ method, url: `${BASE}${url}`, headers, ...(method === 'POST' ? { payload: {} } : {}) })
            assert.equal(res.statusCode, 404, `${method} ${url}`)
          }
        }
      }
      await wait()
      assert.equal(lookups, 0, 'ключ у таких запросов не проверяется и ничего не пишется')
      assert.deepEqual(journal, [])
      await app.close()
    })
  })
})
