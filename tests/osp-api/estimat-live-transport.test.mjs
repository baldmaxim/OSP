// Фактические ответы ред. 4, синтетический loopback вместо EstiMat; никаких настоящих ключей.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { gzipSync, deflateSync } from 'node:zlib'
import { createEstimatClient, createRateLimiter, sleepAbortable } from '../../server/osp-api/src/lib/estimatClient.js'
import { createEstimatApi } from '../../server/osp-api/src/lib/estimatApi.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES, ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'

const sample = name => JSON.parse(readFileSync(new URL(`../../integration/osp-tender/samples/content-${name}.json`, import.meta.url))).response
const regular = sample('200-regular')
const vorId = regular.body.data.vorId
const otherId = '00000000-0000-4000-8000-000000000123'
const contentToken = regular.body.data.contentToken
const token = 'estm_example.synthetic-transport-key'
const sha = 'a'.repeat(64)
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const assertCode = (run, code, extra = {}) => assert.rejects(run, err => {
  assert.equal(err.code, code)
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(err[key], value, key)
  assert.doesNotMatch(JSON.stringify(err) + err.message, /synthetic-transport-key/)
  return true
})

describe('Транспорт content по реальным образцам ред. 4', () => {
  let server, baseUrl, reply, calls, defer
  before(async () => {
    server = createServer((req, res) => {
      calls.push({ url: req.url, headers: req.headers })
      res.writeHead(reply.status, reply.headers)
      res.end(reply.raw ?? (reply.body === undefined ? undefined : JSON.stringify(reply.body)))
    })
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    baseUrl = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    if (!server?.listening) return
    await new Promise(resolve => server.close(resolve))
  })
  const api = (over = {}) => {
    calls = []; defer = []
    return createEstimatApi({ client: createEstimatClient({ baseUrl, token, allowLoopback: true,
      limiter: { take: async () => {}, defer: ms => defer.push(ms) }, now: () => Date.parse('2026-12-11T10:00:00Z'), ...over }) })
  }

  it('200: четыре реальные формы, opaque token и цены внутри DTO без преобразования', async () => {
    const a = api()
    for (const name of ['regular', 'archived', 'deletion-marked', 'removed']) {
      reply = sample('200-' + name)
      const got = await a.getVorContent(reply.body.data.vorId)
      assert.deepEqual(got, { notModified: false, etag: reply.headers.ETag, data: reply.body.data, contractSha256: null })
      assert.equal(calls.at(-1).headers['accept-encoding'], 'gzip, deflate')
      assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + token)
      assert.equal(calls.at(-1).headers['if-none-match'], undefined)
    }
    assert.equal(calls.length, 4)
  })
  it('304 только с одиночным ETag и weak equality; без заголовка — прежний ETag', async () => {
    const a = api()
    reply = sample('304-not-modified')
    const etag = reply.headers.ETag
    assert.deepEqual(await a.getVorContent(vorId, { etag }), { notModified: true, etag, data: null, contractSha256: null })
    assert.equal(calls[0].headers['if-none-match'], etag)
    reply = { ...reply, headers: { ETag: etag.replace(/^W\//, '') } }
    assert.equal((await a.getVorContent(vorId, { etag })).etag, reply.headers.ETag)
    reply = { ...reply, headers: {} }
    assert.equal((await a.getVorContent(vorId, { etag })).etag, etag)
    reply = { ...reply, headers: { ETag: '"other"' } }
    await assertCode(() => a.getVorContent(vorId, { etag }), 'cache_corrupt')
    await assertCode(() => a.getVorContent(vorId), 'cache_corrupt')
    for (const bad of ['*', '"one", "two"', 'unquoted', '"tag"\n']) {
      await assertCode(() => a.getVorContent(vorId, { etag: bad }), 'invalid')
    }
    assert.equal(calls.length, 5)
  })
  it('expectedToken всегда без If-None-Match, 409 и защитный отказ при другом токене в 200', async () => {
    const a = api()
    reply = regular
    await a.getVorContent(vorId, { expectedToken: contentToken })
    assert.equal(new URL(calls[0].url, baseUrl).searchParams.get('expectedToken'), contentToken)
    assert.equal(calls[0].headers['if-none-match'], undefined)
    const expectedToken = 'sha256:' + '0'.repeat(64)
    await assertCode(() => a.getVorContent(vorId, { expectedToken }), 'source_changed', { tenderError: 'source_changed', contentToken })
    reply = sample('409-state-conflict')
    await assertCode(() => a.getVorContent(vorId, { expectedToken }), 'rejected',
      { tenderError: 'source_changed', contentToken: reply.body.details.contentToken, reason: 'content_changed' })
    reply.body.details.reason = 'другая причина'
    await assertCode(() => a.getVorContent(vorId, { expectedToken }), 'rejected', { tenderError: 'estimat_unavailable', contentToken: undefined })
    await assertCode(() => a.getVorContent(vorId, { expectedToken, etag: '"tag"' }), 'invalid')
    await assertCode(() => a.getVorContent(vorId, { expectedToken: 'invalid' }), 'invalid')
    await assertCode(() => a.getVorContent('not-uuid'), 'invalid')
    assert.equal(calls.length, 4)
  })
  it('ответ другой ВОР, 206 и неверный ETag не принимаются', async () => {
    const a = api()
    reply = regular
    await assertCode(() => a.getVorContent(otherId), 'invalid')
    reply = { ...regular, status: 206 }
    await assertCode(() => a.getVorContent(vorId), 'invalid')
    reply = { ...regular, headers: { ETag: '*' } }
    await assertCode(() => a.getVorContent(vorId), 'invalid')
    reply = { ...regular, headers: {} }
    assert.equal((await a.getVorContent(vorId)).etag, null)
  })
  it('gzip и deflate распакованы Node; предел по фактическим байтам, без частичного JSON', async () => {
    const data = Buffer.from(JSON.stringify(regular.body))
    for (const [encoding, compress] of [['gzip', gzipSync], ['deflate', deflateSync]]) {
      const compressed = compress(data)
      reply = { status: 200, headers: { ETag: regular.headers.ETag, 'content-encoding': encoding, 'content-length': compressed.length }, raw: compressed }
      assert.deepEqual((await api({ maxBytes: data.length }).getVorContent(vorId)).data, regular.body.data)
      const huge = compress(Buffer.from(' '.repeat(data.length * 4)))
      reply = { status: 200, headers: { 'content-encoding': encoding, 'content-length': huge.length }, raw: huge }
      assert.ok(huge.length < data.length)
      await assertCode(() => api({ maxBytes: data.length }).getVorContent(vorId), 'too_large',
        { limitBytes: data.length, tenderError: 'source_too_large' })
      assert.equal(calls.length, 1)
    }
    reply = { ...regular, raw: Buffer.from([0xff, 0xfe]) }
    await assertCode(() => api().getVorContent(vorId), 'invalid')
  })
  it('машинные отказы из контракта, без повтора, сырых details и message', async () => {
    const a = api()
    const cases = [
      ['400-validation-failed','rejected','estimat_unavailable'],
      ['401-api-token-required','auth','estimat_unavailable'],
      ['401-api-token-invalid','auth','estimat_unavailable'],
      ['401-api-token-expired','auth','estimat_unavailable'],
      ['401-api-token-revoked','auth','estimat_unavailable'],
      ['403-insufficient-scope','scope','estimat_unavailable'],
      ['404-not-found','not_found','source_not_found'],
      ['409-vor-selection-unknown','rejected','source_selection_unknown'],
      ['429-rate-limited','rate_limited','estimat_unavailable'],
      ['503-database-busy','http','estimat_unavailable'],
    ]
    for (const [name,code,tenderError] of cases) {
      reply = sample(name)
      reply.body.message = token
      reply.body.details = { ...reply.body.details, other: token }
      await assertCode(() => a.getVorContent(vorId), code, { tenderError, status: reply.status, details: undefined })
    }
    assert.equal(calls.length, cases.length)
    assert.equal(defer.length, 2)
  })
  it('Retry-After: секунды больше локального cap, дата и recovery при неверном заголовке', async () => {
    const a = api()
    reply = sample('429-rate-limited')
    reply.headers['Retry-After'] = '3600'
    await assertCode(() => a.getVorContent(vorId), 'rate_limited', { retryAfterMs: 3_600_000 })
    reply = sample('503-database-busy')
    reply.headers['Retry-After'] = 'Fri, 11 Dec 2026 10:05:00 GMT'
    await assertCode(() => a.getVorContent(vorId), 'http', { retryAfterMs: 300_000 })
    reply.headers['Retry-After'] = 'invalid'
    reply.body.recovery.retryAfterSec = 17
    await assertCode(() => a.getVorContent(vorId), 'http', { retryAfterMs: 17_000 })
    assert.deepEqual(defer, [3_600_000, 300_000, 17_000])
    assert.equal(calls.length, 3)
  })
})

function runtimeOf({ realSleep = false, live = true, liveSchema = true, fetchContent } = {}) {
  let t = Date.parse('2026-12-11T10:00:00Z')
  const state = { requests: [], liveSchema }
  const clock = realSleep ? Date.now : () => t
  const response = (data, headers = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', ...headers } })
  const runtime = createEstimatRuntime({
    db: { read: async (_who, run) => run({ query: async (sql) => {
      assert.equal(sql, ESTIMAT_SCHEMA_QUERY)
      return { rows: [{ ready: true, liveReady: state.liveSchema }] }
    } }) },
    config: { live, baseUrl: 'https://estimat.example.invalid', token, timeoutMs: 10_000 },
    deps: { now: clock, estimatClient: { sleep: realSleep ? sleepAbortable : async ms => { t += ms },
      fetch: async (url, opts) => {
        const path = new URL(url).pathname
        state.requests.push({ path, at: clock() })
        if (path.endsWith('/capabilities')) {
          return response({ data: { role: 'engineer', scopes: ESTIMAT_LIVE_SCOPES, projectId: null, expiresAt: null,
            apiVersion: '1.32.0', contractSha256: sha } })
        }
        if (path.endsWith('/openapi.json')) {
          return response({ info: { version: '1.32.0' }, paths: { '/vors/{vorId}/content': { get: {} } } }, { 'x-contract-sha256': sha, etag: '"spec"' })
        }
        if (fetchContent) return fetchContent(url, opts)
        return response(regular.body, { etag: regular.headers.ETag })
      },
    } },
  })
  return { runtime, state, clock }
}
describe('Общий runtime: одно содержимое до конца потребителя', () => {
  it('FIFO через fetch, обработку и decode; checkedAt после общего rate limiter, не время очереди', async () => {
    const { runtime, state } = runtimeOf()
    try {
      await runtime.capability.refresh()
      assert.equal(runtime.capability.active(), true)
      const started = deferred(), done = deferred(), order = []
      const first = runtime.readContent(vorId, {}, async (result, { checkedAt }) => {
        assert.equal(checkedAt.getTime(), state.requests.at(-1).at)
        assert.equal(result.data.vorId, vorId)
        order.push('fetch1'); started.resolve()
        await done.promise
        order.push('consume1')
        return 'ok'
      })
      await started.promise
      const decode = runtime.withContent(async () => { order.push('decode') })
      const second = runtime.readContent(vorId, {}, async () => { order.push('fetch2') })
      assert.equal(state.requests.filter(x => x.path.endsWith('/content')).length, 1)
      done.resolve()
      assert.equal(await first, 'ok')
      await Promise.all([decode, second])
      assert.deepEqual(order, ['fetch1','consume1','decode','fetch2'])
    } finally { await runtime.stop() }
  })
  it('отмена и deadline ожидающих удаляют их из FIFO; ни HTTP, ни потребителя после освобождения', async () => {
    const { runtime, state } = runtimeOf()
    try {
      await runtime.capability.refresh()
      const hold = deferred(), entered = deferred()
      const owner = runtime.withContent(async () => { entered.resolve(); await hold.promise })
      await entered.promise
      const controller = new AbortController()
      const never = () => assert.fail('отменённый потребитель не запускается')
      const cancelled = assertCode(() => runtime.readContent(vorId, { signal: controller.signal }, never), 'aborted')
      const timed = assertCode(() => runtime.readContent(vorId, { expectedToken: contentToken, deadlineMs: 15 }, never), 'timeout', { checkedAt: undefined })
      controller.abort()
      await Promise.all([cancelled, timed])
      hold.resolve(); await owner
      await runtime.readContent(vorId, {}, () => {})
      assert.equal(state.requests.filter(x => x.path.endsWith('/content')).length, 1)
    } finally { await runtime.stop() }
  })
  it('ожидание общего ограничителя входит в deadline, checkedAt отсутствует до реального запроса', async () => {
    const { runtime, state } = runtimeOf({ realSleep: true })
    try {
      await runtime.capability.refresh()
      runtime.limiter.defer(3_000)
      await assertCode(() => runtime.readContent(vorId, { expectedToken: contentToken, deadlineMs: 20 }, () => assert.fail()), 'timeout', { checkedAt: undefined })
      assert.equal(state.requests.filter(x => x.path.endsWith('/content')).length, 0)
    } finally { await runtime.stop() }
  })
  it('остановка отменяет и начатый HTTP, и ожидающий decode, дожидается освобождения семафора', async () => {
    const entered = deferred()
    const { runtime } = runtimeOf({ fetchContent: async (_url, { signal }) => {
      entered.resolve()
      await sleepAbortable(60_000, signal)
      assert.fail('HTTP должен быть отменён')
    } })
    await runtime.capability.refresh()
    const read = assertCode(() => runtime.readContent(vorId, {}, () => assert.fail()), 'aborted')
    await entered.promise
    const decode = assertCode(() => runtime.withContent(() => assert.fail()), 'aborted')
    await runtime.stop()
    await Promise.all([read, decode])
  })
  it('deadline во время реального HTTP: checkedAt есть, потребителя нет, нет повтора', async () => {
    const { runtime, state } = runtimeOf({ fetchContent: async (_url, { signal }) => {
      await sleepAbortable(60_000, signal)
      assert.fail('HTTP должен быть отменён')
    } })
    try {
      await runtime.capability.refresh()
      await assert.rejects(() => runtime.readContent(vorId, { expectedToken: contentToken, deadlineMs: 20 }, () => assert.fail()), err => {
        assert.equal(err.code, 'timeout')
        assert.equal(err.checkedAt.getTime(), state.requests.at(-1).at)
        return true
      })
      assert.equal(state.requests.filter(x => x.path.endsWith('/content')).length, 1)
    } finally { await runtime.stop() }
  })
  it('отказ служебного ключа и смена отпечатка снимка немедленно гасят готовность', async () => {
    const cases = [
      () => new Response(JSON.stringify(sample('401-api-token-revoked').body), { status: 401 }),
      () => new Response(JSON.stringify(regular.body), { headers: { 'x-contract-sha256': 'b'.repeat(64) } }),
    ]
    for (const [i, fetchContent] of cases.entries()) {
      const { runtime } = runtimeOf({ fetchContent })
      try {
        await runtime.capability.refresh()
        assert.equal(runtime.capability.active(), true)
        await assertCode(() => runtime.readContent(vorId, {}, () => assert.fail()), i === 0 ? 'auth' : 'invalid')
        assert.equal(runtime.capability.active(), false)
        await assertCode(() => runtime.readContent(vorId, {}, () => assert.fail()), 'integration_disabled')
      } finally { await runtime.stop() }
    }
  })
  it('схема Э4а без Э5b: админская команда работает, фон и чтение выключены', async () => {
    const { runtime, state } = runtimeOf({ liveSchema: false })
    try {
      await runtime.capability.refresh()
      assert.equal(runtime.capability.schemaReady(), true)
      assert.equal(runtime.capability.liveSchemaReady(), false)
      assert.equal(runtime.capability.reason(), 'no_schema')
      assert.equal(state.requests.length, 0)
      await runtime.capability.refresh({ external: true, admin: true })
      assert.equal(runtime.capability.keyReady(), true)
      assert.equal(runtime.capability.active(), false)
      await assertCode(() => runtime.readContent(vorId, {}, () => assert.fail()), 'integration_disabled')
      assert.equal(state.requests.length, 2)
    } finally { await runtime.stop() }
  })
  it('отложенный gate отменяет ожидающего без расхода токена и соблюдает общий Retry-After', async () => {
    let now = 0
    const waits = []
    const gate = createRateLimiter({ ratePerMinute: 60, burst: 1, now: () => now,
      sleep: async ms => { waits.push(ms); now += ms } })
    gate.defer(3600_000)
    await gate.take()
    assert.deepEqual(waits, [3600_000])
    await gate.take()
    assert.deepEqual(waits, [3600_000, 1000])
    const ctl = new AbortController()
    ctl.abort()
    await assertCode(() => gate.take(ctl.signal), 'aborted')
    await gate.take()
    assert.deepEqual(waits, [3600_000, 1000, 1000])
  })
})
