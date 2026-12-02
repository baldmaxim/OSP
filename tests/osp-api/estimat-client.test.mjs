// Клиент и адаптер внешнего API EstiMat (server/osp-api/src/lib/estimatClient.js, estimatApi.js) против поддельного EstiMat на этой
// машине (tests/osp-api/lib/fake-estimat.mjs). Живого EstiMat, базы и сети не нужно. Проверяем этап 1 плана
// (.local/estimat-vor-plan-2026-12-01.md): курсорный обход, limit_clamped и cursor_ignored, 429 и Retry-After, стратегии recovery,
// запрет перенаправлений и белый список хостов, ключ не попадает в журнал и ошибки, права /capabilities, ограничитель частоты,
// а также что поддельный сервер отвечает по выжимке спецификации, а адаптер ходит только по её путям и только GET.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  createEstimatClient, createRateLimiter, EstimatError, estimatBaseUrl, parseRetryAfter, redact, tokenSecrets,
  ESTIMAT_API_PREFIX, ESTIMAT_CLIENT_DEFAULTS, ESTIMAT_DEFAULT_URL,
} from '../../server/osp-api/src/lib/estimatClient.js'
import {
  createEstimatApi, checkCapabilities, normalizeItem, specOperations, walkCursor,
  ESTIMAT_OPERATIONS, ESTIMAT_REQUIRED_SCOPES, ESTIMAT_VOR_DETAIL_OPERATIONS,
} from '../../server/osp-api/src/lib/estimatApi.js'
import { buildDigest } from '../../scripts/estimat-openapi-digest.mjs'
import { startFakeEstimat, makeItem, fakeId, DIGEST, DIGEST_FILE, TOKEN, CONTRACT_SHA, PREFIX, REQUIRED_SCOPES } from './lib/fake-estimat.mjs'
import { checkSchema } from './lib/openapi-check.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LIB = path.resolve(HERE, '..', '..', 'server', 'osp-api', 'src', 'lib')
const SECRET_PART = TOKEN.slice(TOKEN.indexOf('.') + 1)

describe('estimatBaseUrl: точные хосты, https, без учётки, порта и пути', () => {
  it('принимает https и хост из списка, по умолчанию — хост самого адреса', () => {
    assert.equal(estimatBaseUrl(ESTIMAT_DEFAULT_URL).origin, 'https://api.estimat.su10.ru')
    assert.equal(estimatBaseUrl('https://API.ESTIMAT.SU10.RU/', { hosts: ['api.estimat.su10.ru'] }).origin, 'https://api.estimat.su10.ru')
  })
  it('отказывает: http, чужой и похожий хост, учётка, порт, путь (в том числе префикс API), параметры', () => {
    const bad = [
      ['http://api.estimat.su10.ru', {}, /https/],
      ['https://evil.example', { hosts: ['api.estimat.su10.ru'] }, /ESTIMAT_HOSTS/],
      ['https://api.estimat.su10.ru.evil.example', { hosts: ['api.estimat.su10.ru'] }, /ESTIMAT_HOSTS/],
      ['https://u:p@api.estimat.su10.ru', {}, /учётка/],
      ['https://api.estimat.su10.ru:8443', {}, /порт/],
      ['https://api.estimat.su10.ru/api/external/v1', {}, /без пути/],
      ['https://api.estimat.su10.ru/?a=1', {}, /без пути/],
      ['', {}, /не разобран/],
    ]
    for (const [url, opts, re] of bad) assert.throws(() => estimatBaseUrl(url, opts), re, url)
  })
  it('http и порт — только к этой же машине и только при allowLoopback', () => {
    assert.throws(() => estimatBaseUrl('http://127.0.0.1:8080'), /https/)
    assert.equal(estimatBaseUrl('http://127.0.0.1:8080', { allowLoopback: true }).origin, 'http://127.0.0.1:8080')
    assert.throws(() => estimatBaseUrl('http://example.com:8080', { allowLoopback: true, hosts: ['example.com'] }), /https/)
  })
})

describe('Мелкие части: redact, секреты ключа, Retry-After, ограничитель частоты', () => {
  it('tokenSecrets — весь ключ и его секретная часть; redact их убирает', () => {
    assert.deepEqual(tokenSecrets(TOKEN), [TOKEN, SECRET_PART])
    assert.equal(redact(`a ${TOKEN} b ${SECRET_PART}`, tokenSecrets(TOKEN)), 'a *** b ***')
    assert.deepEqual(tokenSecrets(''), [])
  })
  it('Retry-After: секунды, дата, пусто, нижняя и верхняя граница', () => {
    const o = { now: Date.parse('2026-12-02T10:00:00Z'), minMs: 1000, maxMs: 120_000, defaultMs: 2000 }
    assert.equal(parseRetryAfter('7', o), 7000)
    assert.equal(parseRetryAfter('0', o), 1000)
    assert.equal(parseRetryAfter('9999', o), 120_000)
    assert.equal(parseRetryAfter('Wed, 02 Dec 2026 10:00:30 GMT', o), 30_000)
    assert.equal(parseRetryAfter(null, o), 2000)
  })
  it('ограничитель: burst подряд без ожидания, дальше — пауза по скорости; параллельные вызовы встают в очередь', async () => {
    let t = 0
    const waits = []
    const limiter = createRateLimiter({ ratePerMinute: 60, burst: 3, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms } })
    await Promise.all([limiter.take(), limiter.take(), limiter.take(), limiter.take(), limiter.take()])
    assert.deepEqual(waits, [1000, 1000], '60 в минуту — по секунде на каждый запрос сверх burst')
    t += 10_000
    waits.length = 0
    await limiter.take()
    await limiter.take()
    assert.deepEqual(waits, [], 'ведро пополнилось за время простоя')
  })
  it('ограничитель по умолчанию — 200 в минуту, ниже лимита EstiMat (300)', () => {
    assert.equal(ESTIMAT_CLIENT_DEFAULTS.ratePerMinute, 200)
    assert.ok(ESTIMAT_CLIENT_DEFAULTS.ratePerMinute < 300)
  })
})

describe('Код клиента и адаптера: только чтение, только пути выжимки', () => {
  const sources = ['estimatClient.js', 'estimatApi.js'].map((f) => fs.readFileSync(path.join(LIB, f), 'utf8'))
  it('в коде нет методов записи: ни POST, ни PUT, ни PATCH, ни DELETE', () => {
    for (const src of sources) {
      const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
      assert.doesNotMatch(code, /['"`](POST|PUT|PATCH|DELETE)['"`]/)
      assert.doesNotMatch(code, /method:\s*['"`](?!GET['"`])/)
    }
  })
  it('каждая операция адаптера есть в выжимке, с теми же правами, что ждёт ОСП', () => {
    const ops = Object.keys(DIGEST.operations)
    for (const op of ESTIMAT_OPERATIONS) assert.ok(ops.includes(op), `${op} нет в выжимке`)
    const scopes = new Set(ESTIMAT_OPERATIONS.flatMap((op) => DIGEST.operations[op].requiredScopes))
    assert.deepEqual([...scopes].sort(), [...ESTIMAT_REQUIRED_SCOPES].sort(), 'нужные права = права операций ОСП')
    assert.deepEqual([...REQUIRED_SCOPES].sort(), [...ESTIMAT_REQUIRED_SCOPES].sort())
  })
  it('выжимка воспроизводится из спецификации EstiMat (если её копия есть на машине)', (t) => {
    // Копия EstiMat рядом с репозиторием ОСП или путь в ESTIMAT_OPENAPI_SNAPSHOT; нет — пропуск (не успех).
    const snapshot = process.env.ESTIMAT_OPENAPI_SNAPSHOT || path.resolve(HERE, '..', '..', '..', 'EstiMat', 'server', 'openapi.snapshot.json')
    if (!fs.existsSync(snapshot)) { t.skip('нет openapi.snapshot.json EstiMat'); return }
    const spec = JSON.parse(fs.readFileSync(snapshot, 'utf8'))
    if (spec.info?.version !== DIGEST.apiVersion) { t.skip(`спецификация EstiMat ${spec.info?.version}, выжимка ${DIGEST.apiVersion}`); return }
    assert.deepEqual(buildDigest(spec), JSON.parse(fs.readFileSync(DIGEST_FILE, 'utf8')))
  })
})

describe('Поддельный EstiMat соответствует выжимке спецификации', () => {
  let fake
  let seed
  before(async () => {
    fake = await startFakeEstimat()
    seed = fake.seedProject({ items: 3, vors: 2 })
    fake.state.changes.set(seed.estimateId, ({ limit }) => ({
      data: { items: [makeItem(77, { estimateId: seed.estimateId })], materials: [], deleted: [{ id: fakeId('item', 78), type: 'item' }] },
      meta: { limit, nextSince: '2026-12-02T10:00:00.000Z', truncated: false },
    }))
  })
  after(async () => { await fake.close() })

  const call = async (p, headers = { authorization: `Bearer ${TOKEN}` }) => {
    const res = await fetch(`${fake.url}${PREFIX}${p}`, { headers })
    return { status: res.status, body: res.status === 304 ? null : await res.json(), headers: res.headers }
  }
  const sample = (op) => op.path.replace('{id}', op.path.startsWith('/estimates') ? seed.estimateId : seed.projectId)

  it('каждая операция выжимки: ответ 200 по схеме (с материалами и без)', async () => {
    for (const [key, op] of Object.entries(DIGEST.operations)) {
      for (const suffix of key === 'GET /estimates/{}/items' ? ['?include=materials', '?limit=2'] : ['']) {
        const { status, body } = await call(sample(op) + suffix)
        assert.equal(status, 200, key)
        const errors = checkSchema(op.responses['200'].schema, body, DIGEST.components)
        assert.deepEqual(errors, [], `${key}${suffix}`)
      }
    }
    assert.deepEqual(fake.violations, [])
  })
  it('ошибки — по схеме ApiError и с объявленными в выжимке статусами', async () => {
    const cases = [
      ['GET /projects', '/projects', {}, 401],
      ['GET /projects/{}', `/projects/${fakeId('project', 999)}`, undefined, 404],
      ['GET /estimates/{}/items', `/estimates/${seed.estimateId}/items?cursor=испорчен`, undefined, 400],
    ]
    for (const [key, p, headers, status] of cases) {
      const res = await call(p, headers)
      assert.equal(res.status, status, key)
      assert.ok(DIGEST.operations[key].responses[String(status)], `${key}: статус ${status} не объявлен`)
      assert.deepEqual(checkSchema(DIGEST.operations[key].responses[String(status)].schema, res.body, DIGEST.components), [], key)
    }
    fake.state.scopes = ['estimates:read']
    try {
      const res = await call('/catalog/types')
      assert.equal(res.status, 403)
      assert.deepEqual(res.body.details.missing, ['catalog:read'])
      assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ApiError' }, res.body, DIGEST.components), [])
    } finally {
      fake.state.scopes = [...REQUIRED_SCOPES]
    }
  })
  it('openapi.json — без ключа, с ETag и 304; операции выжимки на месте', async () => {
    const first = await call('/openapi.json', {})
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('x-contract-sha256'), CONTRACT_SHA)
    for (const op of ESTIMAT_OPERATIONS) assert.ok(specOperations(first.body).includes(op), op)
    const again = await call('/openapi.json', { 'if-none-match': first.headers.get('etag') })
    assert.equal(again.status, 304)
  })
})

describe('Клиент EstiMat против поддельного EstiMat', () => {
  let fake
  let waits
  let logs
  const log = { warn: (obj, msg) => logs.push({ msg, obj }), info: (obj, msg) => logs.push({ msg, obj }) }
  const sleep = async (ms) => { waits.push(ms) }
  const mk = (over = {}) => createEstimatClient({ baseUrl: fake.url, token: TOKEN, allowLoopback: true, sleep, log, ratePerMinute: 6000, burst: 1000, ...over })
  const noSecrets = (text) => {
    for (const s of [TOKEN, SECRET_PART]) assert.ok(!String(text).includes(s), 'в тексте есть ключ')
  }
  const rejects = async (fn, code, extra = {}) => {
    await assert.rejects(fn, (err) => {
      assert.ok(err instanceof EstimatError, String(err))
      assert.equal(err.code, code, err.message)
      for (const [k, v] of Object.entries(extra)) assert.deepEqual(err[k], v, k)
      noSecrets(err.message)
      noSecrets(JSON.stringify(err))
      return true
    })
  }
  const dataRequests = () => fake.requests.filter((r) => r.path !== '/elsewhere')

  before(async () => { fake = await startFakeEstimat() })
  after(async () => { await fake.close() })
  beforeEach(() => {
    fake.reset()
    fake.seedProject({ items: 5 })
    waits = []
    logs = []
  })

  it('шлёт ключ в Authorization, ходит по префиксу /api/external/v1, только GET', async () => {
    const res = await mk().get('/projects')
    assert.equal(res.status, 200)
    assert.equal(res.data.data.length, 1)
    assert.equal(fake.requests[0].path, `${ESTIMAT_API_PREFIX}/projects`)
    assert.equal(fake.requests[0].tokenOk, true)
    assert.equal(fake.requests[0].method, 'GET')
    assert.deepEqual(fake.violations, [])
  })
  it('без ключа — not_configured, в сеть не ходит; ключ с пробелом — отказ при создании, без значения в тексте', async () => {
    const client = mk({ token: '' })
    assert.equal(client.configured, false)
    await rejects(() => client.get('/projects'), 'not_configured')
    assert.equal(fake.requests.length, 0)
    assert.throws(() => mk({ token: 'estm_abc def-ghijklmnop' }), (err) => !err.message.includes('def-ghijklmnop'))
  })
  it('недопустимые пути и параметры отвергаются до сети', async () => {
    const client = mk()
    for (const p of ['/../admin', 'projects', '/projects/', '//evil.example/x', '/a?b=1', '/a%2e%2e', 'https://evil.example/x', '/a.js']) {
      await rejects(() => client.get(p), 'invalid')
    }
    await rejects(() => client.get('/projects', { query: { 'a b': 1 } }), 'invalid')
    await rejects(() => client.get('/projects', { query: { a: { x: 1 } } }), 'invalid')
    assert.equal(fake.requests.length, 0)
  })
  it('перенаправление не выполняется — ни на свой, ни на чужой адрес; без повторов', async () => {
    fake.fail('/projects', { status: 302, location: `${fake.url}/elsewhere`, times: 5 })
    await rejects(() => mk().get('/projects'), 'http')
    assert.equal(fake.elsewhereHits, 0)
    assert.equal(dataRequests().length, 1, 'перенаправление не повторяется')
    fake.clearFaults()
    fake.fail('/projects', { status: 307, location: 'https://evil.example.invalid/x', times: 5 })
    await rejects(() => mk().get('/projects'), 'http')
  })
  it('429 — ждёт Retry-After и повторяет; лимит повторов — отказ rate_limited', async () => {
    fake.fail('/projects', { status: 429, error: 'rate_limited', headers: { 'retry-after': '7' }, times: 2 })
    const res = await mk().get('/projects')
    assert.equal(res.status, 200)
    assert.deepEqual(waits, [7000, 7000])
    assert.ok(logs.some((l) => l.msg === 'estimat rate limit'))
    fake.clearFaults()
    waits = []
    fake.fail('/projects', { status: 429, error: 'rate_limited', headers: { 'retry-after': '0' }, times: 50 })
    await rejects(() => mk({ maxRateRetries: 3 }).get('/projects'), 'rate_limited', { status: 429 })
    assert.deepEqual(waits, [1000, 1000, 1000], '«0» — не меньше retryAfterMinMs')
  })
  it('429 без Retry-After — пауза из recovery.retryAfterSec; maxAttempts EstiMat ограничивает повторы', async () => {
    fake.fail('/projects', { status: 429, error: 'rate_limited', retryAfterSec: 3, times: 50 })
    await rejects(() => mk().get('/projects'), 'rate_limited')
    assert.deepEqual(waits, [3000, 3000, 3000, 3000], 'maxAttempts 5 — четыре повтора')
  })
  it('recovery retry_new_key (503 database_busy, 409 estimate_busy) — повтор после паузы EstiMat', async () => {
    fake.fail('/projects', { error: 'database_busy', times: 1 })
    fake.fail('/projects', { error: 'estimate_busy', headers: { 'retry-after': '4' }, times: 1 })
    const res = await mk().get('/projects')
    assert.equal(res.status, 200)
    assert.deepEqual(waits, [2000, 4000])
    assert.equal(dataRequests().length, 3)
  })
  it('recovery retry: не больше maxAttempts попыток всего и не больше retries повторов', async () => {
    fake.fail('/projects', { error: 'internal_error', times: 50 })
    await rejects(() => mk().get('/projects'), 'http', { status: 500, apiError: 'internal_error', strategy: 'retry_new_key' })
    assert.equal(dataRequests().length, 3, 'maxAttempts 3')
    fake.resetRequests()
    await rejects(() => mk({ retries: 1 }).get('/projects'), 'http')
    assert.equal(dataRequests().length, 2, 'retries 1')
  })
  it('fix_input, escalate_to_human, reread_then_retry — сразу отказ, без повтора', async () => {
    const cases = [
      [{ error: 'validation_failed' }, 'rejected', { status: 400, strategy: 'fix_input' }],
      [{ error: 'invalid_cursor' }, 'invalid_cursor', { status: 400, strategy: 'fix_input' }],
      [{ error: 'forbidden', status: 403 }, 'scope', { status: 403, strategy: 'escalate_to_human' }],
      [{ error: 'not_found' }, 'not_found', { status: 404, strategy: 'reread_then_retry' }],
      [{ error: 'api_token_revoked' }, 'auth', { status: 401, apiError: 'api_token_revoked' }],
    ]
    for (const [spec, code, extra] of cases) {
      fake.clearFaults()
      fake.resetRequests()
      fake.fail('/projects', { ...spec, times: 5 })
      await rejects(() => mk().get('/projects'), code, extra)
      assert.equal(dataRequests().length, 1, `${code}: без повтора`)
    }
    assert.deepEqual(waits, [])
  })
  it('403 insufficient_scope — код scope и список недостающих прав', async () => {
    fake.state.scopes = ['estimates:read']
    await rejects(() => mk().get('/catalog/types'), 'scope', { status: 403, apiError: 'insufficient_scope', missing: ['catalog:read'] })
  })
  it('401: чужой и отозванный ключ — auth без повтора', async () => {
    await rejects(() => mk({ token: 'estm_ffffffff.Wrong-Key-Value-For-Tests-Only-000000000000' }).get('/projects'), 'auth', { status: 401, apiError: 'api_token_invalid' })
    fake.revoked = true
    await rejects(() => mk().get('/projects'), 'auth', { apiError: 'api_token_revoked' })
    assert.equal(dataRequests().length, 2)
  })
  it('5xx без тела EstiMat (страница прокси) — ограниченные повторы с задержкой; затем http', async () => {
    fake.fail('/projects', { status: 502, body: '<html>Bad gateway</html>', headers: { 'content-type': 'text/html' }, times: 2 })
    assert.equal((await mk().get('/projects')).status, 200)
    assert.deepEqual(waits, [500, 1500])
    fake.fail('/projects', { status: 502, body: '<html/>', times: 50 })
    waits = []
    await rejects(() => mk().get('/projects'), 'http', { status: 502 })
    assert.deepEqual(waits, [500, 1500, 4000])
  })
  it('ключ в ответе сервера не попадает ни в ошибку, ни в журнал', async () => {
    fake.fail('/projects', { error: 'internal_error', echoToken: true, times: 50 })
    await rejects(() => mk().get('/projects'), 'http')
    for (const l of logs) noSecrets(JSON.stringify(l))
    fake.clearFaults()
    fake.fail('/projects', { status: 400, body: `{"error":"validation_failed","message":"${TOKEN}","requestId":"${SECRET_PART}"}`, times: 1 })
    await rejects(() => mk().get('/projects'), 'rejected')
  })
  it('предел времени и размера ответа', async () => {
    fake.fail('/projects', { hangMs: 600, times: 1 })
    await rejects(() => mk({ timeoutMs: 100 }).get('/projects'), 'timeout')
    fake.fail('/projects', { bigDeclared: 50 * 1024 * 1024, times: 1 })
    await rejects(() => mk({ maxBytes: 1024 * 1024 }).get('/projects'), 'too_large')
    fake.fail('/projects', { bigBody: 3 * 1024 * 1024, times: 1 })
    await rejects(() => mk({ maxBytes: 1024 * 1024 }).get('/projects'), 'too_large')
  })
  it('ответ не JSON — invalid; отмена вызвавшим — aborted', async () => {
    fake.fail('/projects', { status: 200, body: 'не json', times: 1 })
    await rejects(() => mk().get('/projects'), 'invalid')
    const ac = new AbortController()
    ac.abort()
    await rejects(() => mk().get('/projects', {}, { signal: ac.signal }), 'aborted')
  })
  it('ETag: 304 — data null, тот же etag', async () => {
    const client = mk()
    const first = await client.get('/openapi.json')
    assert.equal(first.status, 200)
    assert.equal(first.contractSha256, CONTRACT_SHA)
    const again = await client.get('/openapi.json', { ifNoneMatch: first.etag })
    assert.deepEqual(again, { status: 304, data: null, etag: first.etag, contractSha256: CONTRACT_SHA })
  })
})

describe('Адаптер EstiMat против поддельного EstiMat', () => {
  let fake
  let seed
  let api
  before(async () => { fake = await startFakeEstimat() })
  after(async () => { await fake.close() })
  beforeEach(() => {
    fake.reset()
    seed = fake.seedProject({ items: 230, materials: 2, vors: 120 })
    api = createEstimatApi({ client: createEstimatClient({ baseUrl: fake.url, token: TOKEN, allowLoopback: true, sleep: async () => {}, ratePerMinute: 60_000, burst: 1000 }) })
  })

  it('capabilities и checkCapabilities: роль, права, сужение, срок', async () => {
    const caps = await api.capabilities()
    assert.equal(caps.role, 'rp')
    assert.equal(caps.apiVersion, '1.18.0')
    assert.equal(caps.contractSha256, CONTRACT_SHA)
    assert.deepEqual(checkCapabilities(caps), { ok: true, missing: [], narrowed: false, expiresAt: null })
    fake.state.scopes = ['estimates:read']
    fake.state.projectId = seed.projectId
    fake.state.expiresAt = '2027-01-01T00:00:00.000Z'
    const narrow = checkCapabilities(await api.capabilities())
    assert.deepEqual(narrow, { ok: false, missing: ['vor:read', 'catalog:read'], narrowed: true, expiresAt: '2027-01-01T00:00:00.000Z' })
  })
  it('openapi: операции волны EstiMat видны, когда появились; ETag даёт notModified', async () => {
    const first = await api.openapi()
    assert.equal(first.apiVersion, '1.18.0')
    assert.ok(ESTIMAT_VOR_DETAIL_OPERATIONS.every((op) => !first.operations.includes(op)))
    assert.equal((await api.openapi({ etag: first.etag })).notModified, true)
    fake.extraOperations = ['GET /vors/{vorId}', 'GET /vors/{vorId}/items']
    const wave = await api.openapi({ etag: first.etag })
    assert.equal(wave.notModified, false, 'документ сменился — новый ETag')
    assert.ok(ESTIMAT_VOR_DETAIL_OPERATIONS.every((op) => wave.operations.includes(op)))
  })
  it('проект, смета, 404 сметы — null; multiple передаётся', async () => {
    assert.equal((await api.getProject(seed.projectId)).code, '100001')
    assert.deepEqual(await api.getProjectEstimate(seed.projectId), { estimateId: seed.estimateId, status: 'active', multiple: false })
    const empty = fake.seedProject({ n: 2, estimate: false })
    assert.equal(await api.getProjectEstimate(empty.projectId), null)
    const many = fake.seedProject({ n: 3, multiple: true })
    assert.equal((await api.getProjectEstimate(many.projectId)).multiple, true)
    await assert.rejects(() => api.getProject('не uuid'), (e) => e.code === 'invalid')
  })
  it('курсорный обход состава: все строки по порядку, страницами по 100, с материалами; в памяти — страница', async () => {
    const pages = []
    const out = await api.walkItems(seed.estimateId, { onPage: (rows, { page }) => { pages.push([page, rows.length]) } })
    assert.deepEqual(pages, [[1, 100], [2, 100], [3, 30]])
    assert.equal(out.rows, 230)
    assert.deepEqual(out.warnings, [])
    const q = fake.requests.filter((r) => r.path.endsWith('/items')).map((r) => r.query)
    assert.ok(q.every((x) => x.limit === '100' && x.include === 'materials'))
    assert.equal(q[0].cursor, undefined)
    assert.ok(q[1].cursor && q[2].cursor)
  })
  it('limit_clamped: EstiMat урезал страницу — предупреждение доходит до вызвавшего, обход всё равно полный', async () => {
    fake.maxLimit = 50
    let rows = 0
    const out = await api.walkItems(seed.estimateId, { onPage: (r) => { rows += r.length } })
    assert.equal(rows, 230)
    assert.equal(out.pages, 5)
    assert.equal(out.warnings.length, 1)
    assert.match(out.warnings[0], /^limit_clamped:/)
  })
  it('400 invalid_cursor посреди обхода — один перезапуск с начала, onRestart; второй раз — отказ', async () => {
    let rows = 0
    let restarts = 0
    let invalidated = false
    const out = await api.walkItems(seed.estimateId, {
      onPage: (r, { page }) => {
        rows += r.length
        if (page === 2 && !invalidated) { invalidated = true; fake.invalidateCursors() }
      },
      onRestart: () => { restarts += 1; rows = 0 },
    })
    assert.equal(restarts, 1)
    assert.equal(out.restarts, 1)
    assert.equal(rows, 230)
    await assert.rejects(api.walkItems(seed.estimateId, { onPage: () => fake.invalidateCursors() }), (e) => e.code === 'invalid_cursor')
  })
  it('cursor_ignored: EstiMat отдал первую страницу вместо следующей — тоже перезапуск, без задвоения строк', async () => {
    fake.ignoreCursor = 1
    const ids = []
    const out = await api.walkItems(seed.estimateId, { onPage: (r) => ids.push(...r.map((x) => x.id)), onRestart: () => { ids.length = 0 } })
    assert.equal(out.restarts, 1)
    assert.equal(ids.length, 230)
    assert.equal(new Set(ids).size, 230)
  })
  it('walkCursor: повтор курсора и предел страниц — invalid', async () => {
    await assert.rejects(walkCursor(async () => ({ rows: [1], nextCursor: 'same', warnings: [] })), (e) => e.code === 'invalid')
    let n = 0
    await assert.rejects(walkCursor(async () => ({ rows: [], nextCursor: `c${n++}`, warnings: [] }), { maxPages: 5 }), (e) => e.code === 'invalid' && /5 страниц/.test(e.message))
  })
  it('строка сметы: поля по выжимке, переводы строк в описании сохраняются, rdCiphers не берётся', async () => {
    const { rows } = await api.listItemsPage(seed.estimateId, { limit: 1 })
    const item = rows[0]
    assert.equal(item.description, 'Работа 100001\nвторая строка описания')
    assert.deepEqual(item.locations, [{ zoneId: seed.zoneId, floors: [1, 2] }])
    assert.equal(item.materials.length, 2)
    assert.equal(item.materials[0].itemId, item.id)
    assert.equal('rdCiphers' in item, false)
    const bare = await api.listItemsPage(seed.estimateId, { limit: 1, materials: false })
    assert.equal('materials' in bare.rows[0], false)
    await assert.rejects(() => api.listItemsPage(seed.estimateId, { limit: 101 }), (e) => e.code === 'invalid')
  })
  it('строка сметы не той формы — invalid; текст с NUL и непарным суррогатом — чистится, не отвергается', () => {
    const good = makeItem(1, { estimateId: seed.estimateId })
    assert.throws(() => normalizeItem({ ...good, id: 'x' }), (e) => e.code === 'invalid')
    assert.throws(() => normalizeItem({ ...good, quantity: '1' }), (e) => e.code === 'invalid')
    assert.throws(() => normalizeItem({ ...good, locations: [{ zoneId: 'x' }] }), (e) => e.code === 'invalid')
    assert.throws(() => normalizeItem({ ...good, materials: [{ ...good.materials[0], itemId: fakeId('item', 999) }] }), /чужой работы/)
    assert.equal(normalizeItem({ ...good, description: 'a\u0000b\ud800' }).description, 'ab�')
    assert.deepEqual(normalizeItem({ ...good, locations: null }).locations, [])
  })
  it('дельта: строки, материалы, удаления, nextSince как есть; truncated; since проверяется', async () => {
    const seen = []
    fake.state.changes.set(seed.estimateId, ({ since, limit }) => {
      seen.push(since)
      return {
        data: { items: [makeItem(5, { estimateId: seed.estimateId, materials: 0 })], materials: [], deleted: [{ id: fakeId('item', 9), type: 'item' }, { id: fakeId('material', 9), type: 'material' }] },
        meta: { limit, nextSince: since || '2026-12-02T09:59:55.123Z', truncated: Boolean(since) },
      }
    })
    const first = await api.listChanges(seed.estimateId)
    assert.equal(first.nextSince, '2026-12-02T09:59:55.123Z')
    assert.equal(first.truncated, false)
    assert.deepEqual(first.deleted.map((d) => d.type), ['item', 'material'])
    const next = await api.listChanges(seed.estimateId, { since: first.nextSince })
    assert.equal(next.truncated, true)
    assert.equal(next.nextSince, first.nextSince, 'при truncated EstiMat возвращает тот же since')
    assert.deepEqual(seen, [null, '2026-12-02T09:59:55.123Z'])
    await assert.rejects(() => api.listChanges(seed.estimateId, { since: 'вчера' }), (e) => e.code === 'invalid')
    fake.state.changes.set(seed.estimateId, ({ limit }) => ({ data: { items: [], materials: [], deleted: [{ id: fakeId('item', 1), type: 'comment' }] }, meta: { limit, nextSince: null, truncated: false } }))
    await assert.rejects(() => api.listChanges(seed.estimateId), (e) => e.code === 'invalid')
  })
  it('справочники, шифры и наборы шифров', async () => {
    assert.equal((await api.listZones(seed.projectId))[0].id, seed.zoneId)
    assert.equal((await api.listLocationTypes(seed.projectId))[0].name, 'Квартира')
    assert.equal((await api.listLocationTags(seed.projectId))[0].name, 'Санузел')
    assert.equal((await api.listCategories())[0].id, seed.categoryId)
    assert.equal((await api.listCostTypes())[0].categoryId, seed.categoryId)
    const [cipher] = await api.listCiphers(seed.projectId)
    assert.deepEqual(cipher.versions[0], { id: fakeId('cversion', 1), date: '2026-11-01', source: 'manual' })
    const [set] = await api.listCostTypeCiphers(seed.estimateId)
    assert.equal(set.costTypeId, seed.typeId)
    assert.equal(set.ciphers[0].id, seed.cipherId)
  })
  it('реестр ВОР целиком по курсору; повторный обход после invalid_cursor не задваивает', async () => {
    const all = await api.readAllVors(seed.estimateId)
    assert.equal(all.vors.length, 120)
    assert.equal(new Set(all.vors.map((v) => v.id)).size, 120)
    assert.equal(all.vors[0].contracts[0].isPending, false)
    fake.ignoreCursor = 1
    const again = await api.readAllVors(seed.estimateId)
    assert.equal(again.vors.length, 120)
    assert.equal(again.restarts, 1)
  })
  it('за весь набор тестов адаптер не вышел за пути выжимки и не прислал ничего, кроме GET', () => {
    assert.deepEqual(fake.violations, [])
  })
})
