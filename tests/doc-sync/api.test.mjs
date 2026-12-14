// Клиент API (api.js) против фальшивого сервера: заголовки, ключ, разбор ошибок ТЗ п. 4.8, повторы и паузы,
// отказ от перенаправлений, только GET/HEAD, ключ не попадает в тексты ошибок.
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ApiAuthError, ApiError, CorruptBodyError, createApiClient, parseRetryAfter } from '../../clients/doc-sync/lib/api.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { fakeSleep } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi, uuid } from './lib/fake-api.mjs'

const VERSION = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../clients/doc-sync/package.json', import.meta.url)), 'utf8')).version

describe('Клиент API', () => {
  let api
  before(async () => { api = await startFakeApi() })
  after(async () => { await api.close() })
  afterEach(() => { api.clearFaults(); api.resetCalls() })

  const client = (options = {}) => {
    const sleep = options.sleep ?? fakeSleep()
    return { sleep, api: createApiClient({ baseUrl: api.baseUrl, getKey: () => TEST_KEY, sleep, maxPerMinute: null, ...options }) }
  }

  it('ключ идёт только в заголовке X-API-Key, User-Agent — osp-doc-sync/<версия из package.json>, в адресе параметров нет', async () => {
    const { api: c } = client()
    const me = await c.getMe()
    assert.equal(me.resources[0], 'doc_review')
    const call = api.calls[0]
    assert.equal(call.userAgent, `osp-doc-sync/${VERSION}`)
    assert.equal(call.keyOk, true)
    assert.equal(call.method, 'GET')
    assert.ok(!call.url.includes('key') && !call.url.includes('?'), call.url)
  })

  it('401 и 403 — ошибка «остановить опрос» с текстом error и кодом сервера; повторов нет', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 401, code: 'OSP_API_KEY_EXPIRED', error: 'Срок действия ключа истёк' })
    await assert.rejects(c.getMe(), (err) => {
      assert.ok(err instanceof ApiAuthError)
      assert.equal(err.kind, 'auth')
      assert.equal(err.status, 401)
      assert.equal(err.code, 'OSP_API_KEY_EXPIRED')
      assert.equal(err.serverMessage, 'Срок действия ключа истёк')
      assert.equal(err.message, 'Срок действия ключа истёк')
      return true
    })
    api.fault({ match: '/index', status: 403, code: 'OSP_API_KEY_SCOPE', error: 'Раздел doc_review ключу не открыт' })
    await assert.rejects(c.getIndex(), (err) => err instanceof ApiAuthError && err.status === 403 && err.code === 'OSP_API_KEY_SCOPE')
    assert.equal(sleep.waits.length, 0)
    assert.equal(api.calls.length, 2)
  })

  it('отозванный ключ: код OSP_API_KEY_REVOKED из ответа сервера', async () => {
    const revoked = await startFakeApi()
    try {
      revoked.revokeKey()
      const c = createApiClient({ baseUrl: revoked.baseUrl, getKey: () => TEST_KEY, sleep: fakeSleep(), maxPerMinute: null })
      await assert.rejects(c.getIndex(), (err) => err instanceof ApiAuthError && err.code === 'OSP_API_KEY_REVOKED' && err.serverMessage === 'Ключ API отозван')
    } finally {
      await revoked.close()
    }
  })

  it('429 с Retry-After: пауза ровно столько, потом повтор', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, code: 'OSP_RATE_LIMIT', error: 'Много запросов', retryAfter: 7 })
    const me = await c.getMe()
    assert.ok(me)
    assert.deepEqual(sleep.waits, [7000])
    assert.equal(api.calls.length, 2)
  })

  it('429 без Retry-After (так отвечает nginx): 10 секунд с нарастанием', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, html: true, times: 3 })
    await c.getMe()
    assert.deepEqual(sleep.waits, [10_000, 20_000, 40_000])
  })

  it('503: Retry-After или нарастание; после исчерпания попыток — ошибка вида unavailable', async () => {
    const { api: c, sleep } = client({ maxAttempts: 3 })
    api.fault({ match: '/me', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', retryAfter: 30, times: 2 })
    await c.getMe()
    assert.deepEqual(sleep.waits, [30_000, 30_000])
    sleep.waits.length = 0
    api.fault({ match: '/me', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', times: 10 })
    await assert.rejects(c.getMe(), (err) => err instanceof ApiError && err.kind === 'unavailable' && err.status === 503 && err.code === 'OSP_UNAVAILABLE' && err.attempts === 3)
    assert.deepEqual(sleep.waits, [10_000, 20_000])
  })

  it('Retry-After ограничен снизу секундой и сверху пятью минутами', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, retryAfter: 0 })
    api.fault({ match: '/me', status: 429, retryAfter: 99_999 })
    await c.getMe()
    assert.deepEqual(sleep.waits, [1000, 300_000])
  })

  it('Retry-After в виде даты HTTP разбирается', () => {
    const now = Date.parse('2026-12-14T10:00:00Z')
    assert.equal(parseRetryAfter('120', now), 120_000)
    assert.equal(parseRetryAfter('Mon, 14 Dec 2026 10:00:30 GMT', now), 30_000)
    assert.equal(parseRetryAfter('Mon, 14 Dec 2026 09:00:00 GMT', now), 0)
    assert.equal(parseRetryAfter('вскоре', now), null)
    assert.equal(parseRetryAfter(null, now), null)
  })

  it('обрыв соединения: повтор с нарастающей паузой 2, 4 секунды; затем успех', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', drop: true, times: 2 })
    assert.ok(await c.getMe())
    assert.deepEqual(sleep.waits, [2000, 4000])
  })

  it('обрыв посреди тела и ответ 502 повторяются так же; постоянный сбой даёт ошибку network или server', async () => {
    const { api: c, sleep } = client({ maxAttempts: 3 })
    api.fault({ match: '/me', truncate: true })
    api.fault({ match: '/me', status: 502, code: 'OSP_BAD_GATEWAY', error: 'Шлюз' })
    assert.ok(await c.getMe())
    assert.deepEqual(sleep.waits, [2000, 4000])
    api.fault({ match: '/index', drop: true, times: 99 })
    await assert.rejects(c.getIndex(), (err) => err.kind === 'network' && /Сетевая ошибка/.test(err.message) && err.attempts === 3)
    api.clearFaults()
    api.fault({ match: '/index', status: 500, times: 99 })
    await assert.rejects(c.getIndex(), (err) => err.kind === 'server' && err.status === 500)
  })

  it('сервер не отвечает: таймаут, повтор, затем ошибка timeout', async () => {
    const { api: c, sleep } = client({ timeoutMs: 40, maxAttempts: 2 })
    api.fault({ match: '/me', hang: true, times: 99 })
    await assert.rejects(c.getMe(), (err) => err.kind === 'timeout' && /не ответил/.test(err.message))
    assert.deepEqual(sleep.waits, [2000])
  })

  it('индекс: If-None-Match уходит как сохранён, ответ 304 — без тела, слабая форма принимается', async () => {
    const { api: c } = client()
    api.addRequest({ n: 1 })
    const first = await c.getIndex()
    assert.equal(first.status, 200)
    assert.match(first.etag, /^"[0-9a-f]{64}"$/)
    assert.equal(first.body.requests.length, 1)
    const second = await c.getIndex({ etag: first.etag })
    assert.deepEqual(second, { status: 304 })
    assert.equal(api.calls[1].ifNoneMatch, first.etag)
    api.setWeakEtag(true)
    const weak = await c.getIndex({ etag: first.etag })
    assert.equal(weak.status, 304)
    api.setWeakEtag(false)
    api.removeRequest(first.body.requests[0].id)
  })

  it('304 на запрос без If-None-Match — ошибка сервера, а не «нет изменений»', async () => {
    const { api: c } = client()
    api.fault({ match: '/index', status: 304 })
    await assert.rejects(c.getIndex(), (err) => err.kind === 'unexpected')
  })

  it('пакет: 200 отдаёт тело, 404 — отдельный результат, а не ошибка', async () => {
    const { api: c } = client()
    const id = api.addRequest({ n: 2 })
    const found = await c.getPackage('request', id)
    assert.equal(found.status, 200)
    assert.equal(found.body.request.id, id)
    assert.deepEqual(await c.getPackage('request', uuid(404)), { status: 404 })
    assert.deepEqual(await c.getPackage('contract', uuid(405)), { status: 404 })
    api.removeRequest(id)
  })

  it('404 на метод, где он не ожидается, — ошибка not_found без повторов', async () => {
    const { api: c, sleep } = client()
    await assert.rejects(c.request('GET', `/files/${uuid(1)}`), (err) => err.kind === 'not_found' && err.status === 404)
    assert.equal(sleep.waits.length, 0)
  })

  it('400 — ошибка программы без повторов; текст сервера очищается от ключа', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 400, code: 'OSP_BAD_REQUEST', error: `Неверный заголовок ${TEST_KEY}` })
    await assert.rejects(c.getMe(), (err) => {
      assert.equal(err.kind, 'bad_request')
      assert.ok(!err.message.includes(TEST_KEY) && !String(err.serverMessage).includes(TEST_KEY), err.message)
      assert.match(err.message, /\*\*\*/)
      return true
    })
    assert.equal(sleep.waits.length, 0)
  })

  it('тело не JSON — CorruptBodyError, повторов внутри клиента нет (счёт попыток — в цикле)', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', invalidJson: true })
    await assert.rejects(c.getMe(), CorruptBodyError)
    assert.equal(sleep.waits.length, 0)
    assert.equal(api.calls.length, 1)
  })

  it('перенаправление не выполняется: ошибка redirect, один запрос, повторов нет', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', redirect: true, times: 5 })
    await assert.rejects(c.getMe(), (err) => err.kind === 'redirect' && /перенаправлением/.test(err.message))
    assert.equal(api.calls.length, 1)
    assert.equal(sleep.waits.length, 0)
  })

  it('разрешены только GET и HEAD; параметры и ключ в адресе не передаются; сеть при этом не задействована', async () => {
    const { api: c } = client()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await assert.rejects(c.request(method, '/me'), (err) => err.kind === 'config' && /только читает/.test(err.message), method)
    }
    await assert.rejects(c.request('GET', '/index?key=abc'), (err) => err.kind === 'config')
    await assert.rejects(c.request('GET', '/index?limit=1'), (err) => err.kind === 'config')
    assert.equal(api.calls.length, 0)
  })

  it('ID пакета — только UUID: путь нельзя подменить', async () => {
    const { api: c } = client()
    await assert.rejects(c.getPackage('request', '../me'), (err) => err.kind === 'config')
    await assert.rejects(c.getPackage('request', 'ABCDEF00-0000-4000-8000-000000000001'), (err) => err.kind === 'config')
    await assert.rejects(c.getPackage('file', uuid(1)), (err) => err.kind === 'config')
    assert.equal(api.calls.length, 0)
  })

  it('ключ с недопустимыми знаками или пустой: ошибка авторизации до запроса, текст без ключа', async () => {
    const sleep = fakeSleep()
    for (const key of ['', null, 'ключ с пробелом\nи переводом', 'a b']) {
      const c = createApiClient({ baseUrl: api.baseUrl, getKey: () => key, sleep, maxPerMinute: null })
      await assert.rejects(c.getMe(), (err) => err instanceof ApiAuthError && !err.message.includes('перевод'))
    }
    assert.equal(api.calls.length, 0)
  })

  it('остановка по сигналу прерывает паузу повтора', async () => {
    const controller = new AbortController()
    const sleep = async (ms, signal) => { controller.abort(); if (signal.aborted) throw new AbortedError() }
    const c = createApiClient({ baseUrl: api.baseUrl, getKey: () => TEST_KEY, sleep, maxPerMinute: null })
    api.fault({ match: '/me', status: 503, times: 5 })
    await assert.rejects(c.getMe({ signal: controller.signal }), AbortedError)
    assert.equal(api.calls.length, 1)
  })

  it('предел частоты клиента: сверх maxPerMinute запрос ждёт, пока окно освободится', async () => {
    let clock = 1_000_000
    const waits = []
    const sleep = async (ms) => { waits.push(ms); clock += ms }
    const c = createApiClient({ baseUrl: api.baseUrl, getKey: () => TEST_KEY, sleep, now: () => clock, maxPerMinute: 3 })
    for (let i = 0; i < 3; i++) await c.getMe()
    assert.deepEqual(waits, [])
    await c.getMe()
    assert.equal(waits.length, 1)
    assert.ok(waits[0] >= 50 && waits[0] <= 60_000, String(waits[0]))
    assert.equal(api.calls.length, 4)
  })
})
