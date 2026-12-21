// Книга ВОР EstiMat (getVorBook, API 1.38.0): двоичный GET клиента, адаптер, runtime.readBook вне FIFO содержимого,
// признак книги в возможности и настройки ESTIMAT_BOOK_*. Синтетический loopback и подмена fetch; настоящих ключей нет.
// Отказы EstiMat — образцы content ред. 4: контракт книги объявляет те же отказы, что у getVorContent.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { setImmediate } from 'node:timers'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { createEstimatClient, ESTIMAT_XLSX_TYPE } from '../../server/osp-api/src/lib/estimatClient.js'
import { createEstimatApi } from '../../server/osp-api/src/lib/estimatApi.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { createEstimatCapability, ESTIMAT_LIVE_SCOPES, ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'
import { parseEstimat, ESTIMAT_LIVE_DEFAULTS } from '../../server/osp-api/src/config.js'

const sample = name => JSON.parse(readFileSync(new URL(`../../integration/osp-tender/samples/content-${name}.json`, import.meta.url))).response
const regular = sample('200-regular')
const vorId = regular.body.data.vorId
const contentToken = regular.body.data.contentToken
const otherToken = 'sha256:' + '0'.repeat(64)
const token = 'estm_example.synthetic-book-key'
const sha = 'a'.repeat(64)
// Байты книги не разбираются на этом уровне: достаточно сигнатуры zip.
const book = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(4096, 7)])
const bookHeaders = (over = {}) => ({ 'content-type': ESTIMAT_XLSX_TYPE, 'x-vor-content-token': contentToken,
  'content-disposition': 'attachment; filename="vor.xlsx"', 'cache-control': 'no-store', ...over })
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const assertCode = (run, code, extra = {}) => assert.rejects(run, err => {
  assert.equal(err.code, code, err.message)
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(err[key], value, key)
  assert.doesNotMatch(JSON.stringify(err) + err.message, /synthetic-book-key/)
  return true
})
const refusalOf = name => {
  const s = sample(name)
  return new Response(JSON.stringify(s.body), { status: s.status, headers: { 'content-type': 'application/json', ...s.headers } })
}

describe('Клиент и адаптер: getVorBook по loopback', () => {
  let server, baseUrl, reply, calls, defer, buckets
  before(async () => {
    server = createServer((req, res) => {
      calls.push({ url: req.url, headers: req.headers })
      res.writeHead(reply.status, reply.headers)
      if (reply.chunks) {
        for (const part of reply.chunks.slice(0, -1)) res.write(part)
        res.end(reply.chunks.at(-1))
        return
      }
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
    calls = []; defer = []; buckets = []
    return createEstimatApi({ client: createEstimatClient({ baseUrl, token, allowLoopback: true, retries: 3, maxRateRetries: 3,
      limiter: { take: async (_signal, bucket) => { buckets.push(bucket) }, defer: ms => defer.push(ms) },
      now: () => Date.parse('2026-12-11T10:00:00Z'), sleep: async () => {}, ...over }) })
  }
  const ok = (over = {}) => ({ status: 200, headers: bookHeaders(over), raw: book })

  it('200: байты как есть, токен снимка; запрос — xlsx и JSON, без сжатия, ключ, expectedToken, корзина search', async () => {
    const a = api()
    reply = ok()
    const got = await a.getVorBook(vorId, { expectedToken: contentToken })
    assert.deepEqual(got, { bytes: book, contentToken, contractSha256: null })
    assert.equal(calls.length, 1)
    const url = new URL(calls[0].url, baseUrl)
    assert.equal(url.pathname, `/api/external/v1/vors/${vorId}/book`)
    assert.deepEqual([...url.searchParams], [['expectedToken', contentToken]])
    assert.equal(calls[0].headers.accept, `${ESTIMAT_XLSX_TYPE}, application/json`)
    assert.equal(calls[0].headers['accept-encoding'], 'identity')
    assert.equal(calls[0].headers.authorization, 'Bearer ' + token)
    assert.deepEqual(buckets, ['search'])
    // Параметры типа допустимы; отпечаток контракта берётся, только если пришёл и верной формы.
    reply = ok({ 'content-type': `${ESTIMAT_XLSX_TYPE}; charset=binary`, 'x-contract-sha256': sha })
    assert.equal((await a.getVorBook(vorId, { expectedToken: contentToken })).contractSha256, sha)
    reply = ok({ 'x-contract-sha256': 'not-a-sha256' })
    assert.equal((await a.getVorBook(vorId, { expectedToken: contentToken })).contractSha256, null)
  })
  it('X-Vor-Content-Token: другой — source_changed с текущим токеном; нет или не той формы — invalid', async () => {
    const a = api()
    reply = ok({ 'x-vor-content-token': otherToken })
    await assertCode(() => a.getVorBook(vorId, { expectedToken: contentToken }), 'source_changed',
      { tenderError: 'source_changed', contentToken: otherToken, reason: 'content_changed' })
    const headers = bookHeaders()
    delete headers['x-vor-content-token']
    for (const h of [headers, bookHeaders({ 'x-vor-content-token': contentToken.toUpperCase() })]) {
      reply = { status: 200, headers: h, raw: book }
      await assertCode(() => a.getVorBook(vorId, { expectedToken: contentToken }), 'invalid',
        { tenderError: 'estimat_unavailable', contentToken: undefined })
    }
    assert.equal(calls.length, 3)
  })
  it('не книга: JSON в 200, другой тип, не zip, пустое тело, 206 и 304 — invalid, без повторов', async () => {
    const a = api()
    const cases = [
      { status: 200, headers: { 'content-type': 'application/json', 'x-vor-content-token': contentToken }, body: { data: {} } },
      ok({ 'content-type': 'application/zip' }),
      ok({ 'content-type': '' }),
      { ...ok(), raw: Buffer.from('это не книга') },
      { ...ok(), raw: Buffer.from([0x50, 0x4b, 0x05, 0x06]) },
      { ...ok(), raw: Buffer.alloc(0) },
      { ...ok(), status: 206 },
      { status: 304, headers: {} },
    ]
    for (const r of cases) {
      reply = r
      await assertCode(() => a.getVorBook(vorId, { expectedToken: contentToken }), 'invalid', { tenderError: 'estimat_unavailable' })
    }
    assert.equal(calls.length, cases.length)
  })
  it('аргументы — до сети: id ВОР — uuid, expectedToken обязателен и по формату', async () => {
    const a = api()
    reply = ok()
    await assertCode(() => a.getVorBook('not-uuid', { expectedToken: contentToken }), 'invalid')
    for (const expectedToken of [undefined, null, '', 'sha256:123', contentToken + ' ']) {
      await assertCode(() => a.getVorBook(vorId, { expectedToken }), 'invalid')
    }
    assert.equal(calls.length, 0)
  })
  it('предел тела: по Content-Length до чтения, по фактическим байтам — потоком и при сжатии вопреки identity', async () => {
    reply = ok()
    assert.deepEqual((await api({ maxBytes: book.length }).getVorBook(vorId, { expectedToken: contentToken })).bytes, book)
    const limit = book.length - 1
    const tooLarge = { limitBytes: limit, tenderError: 'source_too_large' }
    await assertCode(() => api({ maxBytes: limit }).getVorBook(vorId, { expectedToken: contentToken }), 'too_large', tooLarge)
    reply = { status: 200, headers: bookHeaders(), chunks: [book.subarray(0, 1000), book.subarray(1000)] }
    await assertCode(() => api({ maxBytes: limit }).getVorBook(vorId, { expectedToken: contentToken }), 'too_large', tooLarge)
    const packed = gzipSync(Buffer.concat([book, Buffer.alloc(book.length * 4)]))
    assert.ok(packed.length < limit)
    reply = { status: 200, headers: bookHeaders({ 'content-encoding': 'gzip', 'content-length': packed.length }), raw: packed }
    await assert.rejects(api({ maxBytes: limit }).getVorBook(vorId, { expectedToken: contentToken }), err => {
      assert.equal(err.code, 'too_large')
      assert.match(err.message, /ESTIMAT_BOOK_MAX_BYTES/)
      return true
    })
  })
  it('отказы content из контракта: те же коды, без повторов, Retry-After — в отсрочку search, ключ не в ошибке', async () => {
    const a = api()
    const cases = [
      ['400-validation-failed', 'rejected', 'estimat_unavailable'],
      ['401-api-token-invalid', 'auth', 'estimat_unavailable'],
      ['403-insufficient-scope', 'scope', 'estimat_unavailable'],
      ['404-not-found', 'not_found', 'source_not_found'],
      ['409-vor-selection-unknown', 'rejected', 'source_selection_unknown'],
      ['409-state-conflict', 'rejected', 'source_changed'],
      ['429-rate-limited', 'rate_limited', 'estimat_unavailable'],
      ['503-database-busy', 'http', 'estimat_unavailable'],
    ]
    for (const [name, code, tenderError] of cases) {
      reply = sample(name)
      reply.body.message = token
      reply.body.details = { ...reply.body.details, other: token }
      const extra = { tenderError, status: reply.status, details: undefined }
      if (name === '409-state-conflict') Object.assign(extra, { contentToken: reply.body.details.contentToken, reason: 'content_changed' })
      await assertCode(() => a.getVorBook(vorId, { expectedToken: otherToken }), code, extra)
    }
    reply = { status: 502, headers: { 'content-type': 'text/html' }, raw: Buffer.from('<html>шлюз</html>') }
    await assertCode(() => a.getVorBook(vorId, { expectedToken: contentToken }), 'http', { tenderError: 'estimat_unavailable' })
    assert.equal(calls.length, cases.length + 1, 'ни одного автоповтора')
    assert.deepEqual(defer, [1_000, 5_000], 'Retry-After 429 и 503 из образцов')
  })
  it('сбой сети и обрыв тела — без повтора', async () => {
    let n = 0
    await assertCode(() => api({ fetch: async () => { n++; throw new TypeError('fetch failed') } })
      .getVorBook(vorId, { expectedToken: contentToken }), 'http', { tenderError: 'estimat_unavailable' })
    assert.equal(n, 1)
    await assertCode(() => api({ fetch: async () => { n++; return new Response(new ReadableStream({
      start(controller) { controller.enqueue(book.subarray(0, 10)); controller.error(new Error('Обрыв')) },
    }), { headers: bookHeaders() }) } }).getVorBook(vorId, { expectedToken: contentToken }), 'http')
    assert.equal(n, 2)
  })
})

function runtimeOf({ book: withBook = true, config: over = {} } = {}) {
  let t = Date.parse('2026-12-11T10:00:00Z')
  const state = { requests: [], book: withBook, fetchBook: null, fetchContent: null }
  const json = (data, headers = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', ...headers } })
  const runtime = createEstimatRuntime({
    db: { read: async (_who, run) => run({ query: async (sql) => {
      assert.equal(sql, ESTIMAT_SCHEMA_QUERY)
      return { rows: [{ ready: true, liveReady: true }] }
    } }) },
    config: { live: true, baseUrl: 'https://estimat.example.invalid', token, timeoutMs: 10_000, ...over },
    deps: { now: () => t, estimatClient: { sleep: async ms => { t += ms }, fetch: async (url, opts) => {
      const u = new URL(url)
      state.requests.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), headers: opts.headers })
      if (u.pathname.endsWith('/capabilities')) {
        return json({ data: { role: 'engineer', scopes: ESTIMAT_LIVE_SCOPES, projectId: null, expiresAt: null, apiVersion: '1.38.0', contractSha256: sha } })
      }
      if (u.pathname.endsWith('/openapi.json')) {
        return json({ info: { version: '1.38.0' }, paths: { '/vors/{vorId}/content': { get: {} },
          ...(state.book ? { '/vors/{vorId}/book': { get: {} } } : {}) } }, { 'x-contract-sha256': sha, etag: '"spec"' })
      }
      if (u.pathname.endsWith('/book')) return state.fetchBook ? state.fetchBook(url, opts) : new Response(book, { headers: bookHeaders() })
      if (state.fetchContent) return state.fetchContent(url, opts)
      return json(regular.body, { etag: regular.headers.ETag })
    } } },
  })
  const bookCalls = () => state.requests.filter(r => r.path.endsWith('/book'))
  return { runtime, state, bookCalls }
}
const untilAbort = (_url, opts) => new Promise((_resolve, reject) => {
  opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
})

describe('Возможность: книга ВОР — отдельный признак спецификации', () => {
  it('книга в спецификации — available; нет — живые ВОР работают, not_in_api; до проверки и при отказе ключа — unknown', async () => {
    const a = runtimeOf(), b = runtimeOf({ book: false })
    try {
      assert.equal(a.runtime.capability.releaseBook(), 'unknown')
      assert.equal(a.runtime.capability.bookAvailable(), false)
      await a.runtime.capability.refresh()
      assert.equal(a.runtime.capability.active(), true)
      assert.equal(a.runtime.capability.bookAvailable(), true)
      assert.equal(a.runtime.capability.releaseBook(), 'available')
      await b.runtime.capability.refresh()
      assert.equal(b.runtime.capability.active(), true, 'живые ВОР не зависят от книги')
      assert.equal(b.runtime.capability.reason(), null)
      assert.equal(b.runtime.capability.liveVor(), 'available')
      assert.equal(b.runtime.capability.bookAvailable(), false)
      assert.equal(b.runtime.capability.releaseBook(), 'not_in_api')
      a.runtime.capability.keyFailed()
      assert.equal(a.runtime.capability.bookAvailable(), false)
      assert.equal(a.runtime.capability.releaseBook(), 'unknown')
    } finally { await Promise.all([a.runtime.stop(), b.runtime.stop()]) }
  })
  it('304 сохраняет признак; смена отпечатка — unknown до перечитывания; книга исчезла — not_in_api', async () => {
    const ops = ['GET /vors/{}/content', 'GET /vors/{}/book']
    const state = { etags: [], caps: { role: 'engineer', scopes: [...ESTIMAT_LIVE_SCOPES], projectId: null, expiresAt: null,
      apiVersion: '1.38.0', contractSha256: sha }, spec: { notModified: false, etag: 'W/"a"', apiVersion: '1.38.0', contractSha256: sha, operations: ops } }
    const c = createEstimatCapability({
      db: { read: async (_who, run) => run({ query: async () => ({ rows: [{ ready: true, liveReady: true }] }) }) },
      api: { configured: true, capabilities: async () => state.caps,
        openapi: async ({ etag }) => { state.etags.push(etag); await state.gate?.promise; return state.spec } },
      config: { live: true }, now: () => Date.parse('2026-12-11T10:00:00Z'),
    })
    try {
      await c.refresh()
      assert.equal(c.releaseBook(), 'available')
      state.spec = { notModified: true, etag: 'W/"a"', apiVersion: null, contractSha256: sha, operations: null }
      await c.refresh()
      assert.equal(state.etags.at(-1), 'W/"a"')
      assert.equal(c.releaseBook(), 'available')
      const other = 'b'.repeat(64)
      state.caps = { ...state.caps, contractSha256: other }
      state.gate = deferred()
      state.spec = { notModified: false, etag: 'W/"b"', apiVersion: '1.38.0', contractSha256: other, operations: [ops[0]] }
      const changing = c.refresh()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(c.bookAvailable(), false)
      assert.equal(c.releaseBook(), 'unknown')
      state.gate.resolve()
      await changing
      assert.equal(state.etags.at(-1), null)
      assert.equal(c.active(), true)
      assert.equal(c.releaseBook(), 'not_in_api')
    } finally { await c.stop() }
  })
})

describe('Runtime: readBook', () => {
  it('байты книги того же снимка, отдельный клиент: identity, корзина search; checkedAt — время реального запроса', async () => {
    const { runtime, state, bookCalls } = runtimeOf()
    try {
      await runtime.capability.refresh()
      const got = await runtime.readBook(vorId, { expectedToken: contentToken })
      assert.deepEqual(got.bytes, book)
      assert.equal(got.contentToken, contentToken)
      assert.equal(got.contractSha256, null, 'у книги нет X-Contract-Sha256 — не отказ')
      assert.ok(got.checkedAt instanceof Date)
      assert.equal(bookCalls().length, 1)
      assert.deepEqual(bookCalls()[0].query, { expectedToken: contentToken })
      assert.equal(bookCalls()[0].headers['accept-encoding'], 'identity')
      assert.equal(state.requests.at(-1).path.endsWith('/book'), true)
    } finally { await runtime.stop() }
  })
  it('не занимает FIFO содержимого: идёт, пока содержимое держит семафор, и не задерживает его', async () => {
    const { runtime, state } = runtimeOf()
    try {
      await runtime.capability.refresh()
      const hold = deferred(), entered = deferred()
      const content = runtime.withContent(async () => { entered.resolve(); await hold.promise })
      await entered.promise
      assert.deepEqual((await runtime.readBook(vorId, { expectedToken: contentToken })).bytes, book)
      hold.resolve()
      await content
      const started = deferred(), release = deferred()
      state.fetchBook = async () => { started.resolve(); await release.promise; return new Response(book, { headers: bookHeaders() }) }
      const reading = runtime.readBook(vorId, { expectedToken: contentToken })
      await started.promise
      let ran = false
      await runtime.withContent(async () => { ran = true })
      assert.equal(ran, true, 'разбор содержимого не ждёт скачивания книги')
      release.resolve()
      assert.deepEqual((await reading).bytes, book)
    } finally { await runtime.stop() }
  })
  it('нет операции книги — book_not_in_api без HTTP; живые ВОР не готовы — integration_disabled', async () => {
    const b = runtimeOf({ book: false }), c = runtimeOf()
    try {
      await b.runtime.capability.refresh()
      await assertCode(() => b.runtime.readBook(vorId, { expectedToken: contentToken }), 'book_not_in_api', { tenderError: 'book_not_in_api' })
      assert.equal(b.bookCalls().length, 0)
      await assertCode(() => c.runtime.readBook(vorId, { expectedToken: contentToken }), 'integration_disabled', { tenderError: 'integration_disabled' })
      assert.deepEqual(c.state.requests, [])
    } finally { await Promise.all([b.runtime.stop(), c.runtime.stop()]) }
  })
  it('canStart — до очереди и перед HTTP: false — integration_disabled, исключение — как есть; HTTP нет', async () => {
    const { runtime, bookCalls } = runtimeOf()
    try {
      await runtime.capability.refresh()
      let n = 0
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken, canStart: () => ++n < 2 }), 'integration_disabled',
        { tenderError: 'integration_disabled' })
      assert.equal(n, 2)
      const busy = Object.assign(new Error('Не хватает памяти для книги'), { code: 'release_busy' })
      let m = 0
      await assert.rejects(runtime.readBook(vorId, { expectedToken: contentToken, canStart: () => { if (++m > 1) throw busy; return true } }),
        err => err === busy)
      assert.equal(bookCalls().length, 0)
    } finally { await runtime.stop() }
  })
  it('срок стадии: истёк во время HTTP — timeout (estimat_unavailable) с checkedAt; срок — положительное целое', async () => {
    const { runtime, state } = runtimeOf()
    try {
      await runtime.capability.refresh()
      state.fetchBook = untilAbort
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken, deadlineMs: 30 }), 'timeout',
        { tenderError: 'estimat_unavailable' })
      await assert.rejects(runtime.readBook(vorId, { expectedToken: contentToken, deadlineMs: 30 }), err => err.checkedAt instanceof Date)
      for (const deadlineMs of [0, -1, 1.5, '100']) {
        await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken, deadlineMs }), 'invalid')
      }
    } finally { await runtime.stop() }
  })
  it('попытка HTTP ограничена ESTIMAT_BOOK_TIMEOUT_MS, а не ESTIMAT_TIMEOUT_MS', async () => {
    const { runtime, state } = runtimeOf({ config: { timeoutMs: 60, bookTimeoutMs: 10_000 } })
    try {
      await runtime.capability.refresh()
      const slow = async () => { await new Promise(resolve => setTimeout(resolve, 150)) }
      state.fetchBook = async () => { await slow(); return new Response(book, { headers: bookHeaders() }) }
      assert.deepEqual((await runtime.readBook(vorId, { expectedToken: contentToken })).bytes, book)
      state.fetchContent = async (_url, opts) => {
        await slow()
        if (opts.signal.aborted) throw opts.signal.reason
        return new Response(JSON.stringify(regular.body), { headers: { 'content-type': 'application/json' } })
      }
      await assert.rejects(runtime.readContent(vorId, {}, async () => {}), err => err.code === 'timeout')
    } finally { await runtime.stop() }
  })
  it('остановка runtime отменяет начатое скачивание и дожидается его', async () => {
    const { runtime, state } = runtimeOf()
    await runtime.capability.refresh()
    const started = deferred()
    state.fetchBook = (url, opts) => { started.resolve(); return untilAbort(url, opts) }
    const reading = runtime.readBook(vorId, { expectedToken: contentToken })
    await started.promise
    let settled = false
    void reading.catch(() => {}).finally(() => { settled = true })
    await runtime.stop()
    assert.equal(settled, true)
    await assertCode(() => reading, 'aborted', { tenderError: 'estimat_unavailable' })
  })
  it('без автоповторов: 503 и 429 — один запрос, Retry-After — в общую отсрочку search; 401 гасит готовность', async () => {
    const { runtime, state, bookCalls } = runtimeOf()
    try {
      await runtime.capability.refresh()
      state.fetchBook = async () => refusalOf('503-database-busy')
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken }), 'http', { tenderError: 'estimat_unavailable', retryAfterMs: 5_000 })
      assert.equal(bookCalls().length, 1)
      assert.equal(runtime.limiter.isDeferred('search'), true)
      assert.equal(runtime.limiter.isDeferred('read'), false)
      state.fetchBook = async () => refusalOf('429-rate-limited')
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken }), 'rate_limited', { tenderError: 'estimat_unavailable' })
      assert.equal(bookCalls().length, 2)
      state.fetchBook = async () => refusalOf('401-api-token-revoked')
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken }), 'auth', { tenderError: 'estimat_unavailable' })
      assert.equal(runtime.capability.active(), false)
      assert.equal(runtime.capability.releaseBook(), 'unknown')
    } finally { await runtime.stop() }
  })
  it('X-Contract-Sha256 проверяется, только если пришёл: другой отпечаток гасит готовность', async () => {
    const { runtime, state } = runtimeOf()
    try {
      await runtime.capability.refresh()
      state.fetchBook = async () => new Response(book, { headers: bookHeaders({ 'x-contract-sha256': sha }) })
      assert.equal((await runtime.readBook(vorId, { expectedToken: contentToken })).contractSha256, sha)
      state.fetchBook = async () => new Response(book, { headers: bookHeaders({ 'x-contract-sha256': 'b'.repeat(64) }) })
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken }), 'invalid', { tenderError: 'estimat_unavailable' })
      assert.equal(runtime.capability.active(), false)
    } finally { await runtime.stop() }
  })
  it('предел тела — ESTIMAT_BOOK_MAX_BYTES, а не предел содержимого', async () => {
    const { runtime, state } = runtimeOf({ config: { bookMaxBytes: 1024 * 1024 } })
    try {
      await runtime.capability.refresh()
      const big = Buffer.concat([book, Buffer.alloc(1024 * 1024)])
      state.fetchBook = async () => new Response(big, { headers: bookHeaders() })
      await assertCode(() => runtime.readBook(vorId, { expectedToken: contentToken }), 'too_large',
        { tenderError: 'source_too_large', limitBytes: 1024 * 1024 })
    } finally { await runtime.stop() }
  })
})

describe('Настройки книги ВОР: ESTIMAT_BOOK_TIMEOUT_MS, ESTIMAT_BOOK_MAX_BYTES', () => {
  it('по умолчанию 45 с и 30 МиБ; крайние значения принимаются', () => {
    const cfg = parseEstimat({})
    assert.deepEqual([cfg.bookTimeoutMs, cfg.bookMaxBytes], [45_000, 30 * 1024 * 1024])
    assert.deepEqual([ESTIMAT_LIVE_DEFAULTS.bookTimeoutMs, ESTIMAT_LIVE_DEFAULTS.bookMaxBytes], [45_000, 31_457_280])
    for (const [timeout, bytes] of [['10000', '1048576'], ['120000', '31457280']]) {
      const c = parseEstimat({ ESTIMAT_BOOK_TIMEOUT_MS: timeout, ESTIMAT_BOOK_MAX_BYTES: bytes })
      assert.deepEqual([c.bookTimeoutMs, c.bookMaxBytes, c.runtimeConfigErrors], [Number(timeout), Number(bytes), []])
    }
  })
  it('вне границ — только имя переменной в ошибках runtime и значение по умолчанию', () => {
    for (const [timeout, bytes] of [['9999', '1048575'], ['120001', '31457281'], ['45 000', '30МиБ'], ['-1', '1e6']]) {
      const c = parseEstimat({ ESTIMAT_BOOK_TIMEOUT_MS: timeout, ESTIMAT_BOOK_MAX_BYTES: bytes })
      assert.deepEqual(c.runtimeConfigErrors.sort(), ['ESTIMAT_BOOK_MAX_BYTES', 'ESTIMAT_BOOK_TIMEOUT_MS'])
      assert.deepEqual([c.bookTimeoutMs, c.bookMaxBytes], [45_000, 30 * 1024 * 1024])
    }
  })
  it('runtime перепроверяет значения: неверное — подключение выключено, как у предела содержимого', async () => {
    const r = createEstimatRuntime({ db: { read: async () => ({}) }, config: { live: true, token, baseUrl: 'https://estimat.example.invalid',
      bookTimeoutMs: 5, bookMaxBytes: 64 * 1024 * 1024 } })
    try {
      assert.deepEqual(r.config.configErrors.sort(), ['ESTIMAT_BOOK_MAX_BYTES', 'ESTIMAT_BOOK_TIMEOUT_MS'])
      assert.deepEqual([r.config.bookTimeoutMs, r.config.bookMaxBytes], [45_000, 30 * 1024 * 1024])
      await assertCode(() => r.readBook(vorId, { expectedToken: contentToken }), 'integration_disabled')
    } finally { await r.stop() }
  })
})
