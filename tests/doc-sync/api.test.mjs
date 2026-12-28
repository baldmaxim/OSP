// Клиент API (api.js) против фальшивого сервера: заголовки, ключ, разбор ошибок ТЗ п. 4.8, повторы и паузы,
// отказ от перенаправлений, только GET/HEAD, ключ не попадает в тексты ошибок.
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ApiAuthError, ApiError, CorruptBodyError, MAX_RETRY_AFTER_MS, createApiClient, parseRetryAfter } from '../../clients/doc-sync/lib/api.js'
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

  it('остановка опроса — только по ответу портала об отказе по ключу: JSON с error и кодом OSP_API_KEY_* (или без кода); ответ прокси и чужой код — unexpected', async () => {
    const { api: c, sleep } = client()
    // 401 и 403 с кодом семьи OSP_API_KEY_* — остановка; точный перечень кодов клиент не навязывает.
    for (const [status, code] of [[401, 'OSP_API_KEY_MISSING'], [401, 'OSP_API_KEY_INVALID'], [401, 'OSP_API_KEY_REVOKED'], [401, 'OSP_API_KEY_EXPIRED'], [401, 'OSP_API_KEY_REMOVED'], [403, 'OSP_API_KEY_SCOPE'], [403, 'OSP_API_KEY_BRAND_NEW_CODE']]) {
      api.fault({ match: '/me', status, code, error: 'Ключ не принят' })
      await assert.rejects(c.getMe(), (err) => err instanceof ApiAuthError && err.code === code && err.status === status, `${status} ${code}`)
    }
    // JSON портала без code — тоже отказ по ключу.
    api.fault({ match: '/me', status: 401, noCode: true, error: 'Требуется ключ API' })
    await assert.rejects(c.getMe(), (err) => err instanceof ApiAuthError && err.code === null && err.serverMessage === 'Требуется ключ API')
    api.fault({ match: '/me', status: 403, noCode: true, error: 'Доступ закрыт' })
    await assert.rejects(c.getMe(), (err) => err instanceof ApiAuthError && err.status === 403)
    // Ответ прокси или nginx: тело не JSON.
    api.fault({ match: '/me', status: 403, html: true })
    await assert.rejects(c.getMe(), (err) => !(err instanceof ApiAuthError) && err.kind === 'unexpected' && err.status === 403 && err.code === null)
    api.fault({ match: '/me', status: 401, html: true })
    await assert.rejects(c.getMe(), (err) => !(err instanceof ApiAuthError) && err.kind === 'unexpected' && err.status === 401)
    // JSON без строки error (не тело портала).
    api.fault({ match: '/me', status: 403, plainJson: true })
    await assert.rejects(c.getMe(), (err) => !(err instanceof ApiAuthError) && err.kind === 'unexpected')
    // JSON портала, но с чужим кодом: другая беда, не ключ.
    api.fault({ match: '/me', status: 403, code: 'OSP_RATE_LIMIT', error: 'Много запросов' })
    await assert.rejects(c.getMe(), (err) => !(err instanceof ApiAuthError) && err.kind === 'unexpected' && err.code === 'OSP_RATE_LIMIT')
    api.fault({ match: '/me', status: 401, code: 'OSP_FORBIDDEN_BY_POLICY', error: 'Политика' })
    await assert.rejects(c.getMe(), (err) => !(err instanceof ApiAuthError) && err.kind === 'unexpected')
    assert.equal(sleep.waits.length, 0, 'повторов нет')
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

  it('Retry-After: не меньше секунды; до пяти минут — ждём внутри клиента', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, retryAfter: 0 })
    api.fault({ match: '/me', status: 429, retryAfter: 300 })
    await c.getMe()
    assert.deepEqual(sleep.waits, [1000, 300_000])
  })

  it('Retry-After больше пяти минут: внутри клиента не ждём и не повторяем, ошибка несёт retryAfterMs для runner', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, code: 'OSP_RATE_LIMIT', error: 'Много запросов', retryAfter: 3600 })
    await assert.rejects(c.getMe(), (err) => err.kind === 'rate_limit' && err.status === 429 && err.retryAfterMs === 3_600_000 && err.code === 'OSP_RATE_LIMIT')
    assert.equal(sleep.waits.length, 0)
    assert.equal(api.calls.length, 1)
    api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', retryAfter: 301 })
    await assert.rejects(c.getIndex(), (err) => err.kind === 'unavailable' && err.retryAfterMs === 301_000)
    assert.equal(sleep.waits.length, 0)
    assert.equal(api.calls.length, 2)
  })

  it('Retry-After без верхней границы режется до часа: переполнения таймера не будет', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/me', status: 429, retryAfter: 99_999_999 })
    await assert.rejects(c.getMe(), (err) => err.kind === 'rate_limit' && err.retryAfterMs === MAX_RETRY_AFTER_MS && MAX_RETRY_AFTER_MS === 3_600_000)
    api.fault({ match: '/index', status: 503, retryAfter: 3600 })
    await assert.rejects(c.getIndex(), (err) => err.retryAfterMs === 3_600_000)
    assert.equal(sleep.waits.length, 0)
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

  describe('api.stream — тело потоком (файлы)', () => {
    const readAll = async (body) => {
      const chunks = []
      for await (const chunk of body) chunks.push(Buffer.from(chunk))
      return Buffer.concat(chunks)
    }

    it('тело отдаётся потоком; ключ, User-Agent и метод те же, что у request; в адресе параметров нет', async () => {
      const { api: c } = client()
      api.setFile(uuid(0x31), { content: 'содержимое файла по кускам', chunkSize: 5 })
      const res = await c.stream(`/files/${uuid(0x31)}`)
      assert.equal(res.status, 200)
      assert.match(res.headers.get('etag'), /^"e-[0-9a-f]{16}"$/)
      assert.equal((await readAll(res.body)).toString('utf8'), 'содержимое файла по кускам')
      const call = api.calls.at(-1)
      assert.equal(call.method, 'GET')
      assert.equal(call.keyOk, true)
      assert.equal(call.userAgent, `osp-doc-sync/${VERSION}`)
      assert.ok(!call.url.includes('?'))
    })

    it('тело не читается целиком заранее: заголовки приходят до тела, а общий таймаут не ограничивает долгую загрузку', async () => {
      // timeoutMs 120 мс, а тело идёт ~400 мс кусками каждые 40 мс: до тела доходит, пока куски приходят чаще порога простоя.
      const { api: c } = client({ timeoutMs: 120, idleTimeoutMs: 120 })
      api.setFile(uuid(0x32), { content: 'x'.repeat(40), chunkSize: 4, delayMs: 40 })
      const started = Date.now()
      const res = await c.stream(`/files/${uuid(0x32)}`)
      assert.ok(Date.now() - started < 120, 'заголовки получены сразу')
      const body = await readAll(res.body)
      assert.equal(body.length, 40)
      assert.ok(Date.now() - started > 300, `тело шло дольше общего таймаута: ${Date.now() - started} мс`)
    })

    it('простой дольше порога — ошибка timeout у потока, а не вечное ожидание; соединение закрывается', async () => {
      const { api: c } = client({ timeoutMs: 1000, idleTimeoutMs: 80 })
      api.setFile(uuid(0x33), { content: 'y'.repeat(40), chunkSize: 4, delayMs: 10, stallAfter: 3 })
      const res = await c.stream(`/files/${uuid(0x33)}`)
      await assert.rejects(readAll(res.body), (err) => err instanceof ApiError && err.kind === 'timeout' && /не присылал данные/.test(err.message))
    })

    it('медленный потребитель таймаут не вызывает: отсчёт простоя идёт, только пока ждут данные', async () => {
      const { api: c } = client({ idleTimeoutMs: 80 })
      api.setFile(uuid(0x34), { content: 'z'.repeat(12), chunkSize: 4 })
      const res = await c.stream(`/files/${uuid(0x34)}`)
      const chunks = []
      for await (const chunk of res.body) {
        chunks.push(chunk.length)
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      assert.deepEqual(chunks.reduce((a, b) => a + b, 0), 12)
    })

    it('повторы до получения заголовков: 503 и обрыв повторяются с паузами, затем поток', async () => {
      const { api: c, sleep } = client()
      api.setFile(uuid(0x35), { content: 'abcdefgh', chunkSize: 4 })
      api.fault({ match: `/files/${uuid(0x35)}`, status: 503, code: 'OSP_UNAVAILABLE', retryAfter: 2 })
      api.fault({ match: `/files/${uuid(0x35)}`, drop: true })
      const res = await c.stream(`/files/${uuid(0x35)}`)
      assert.equal((await readAll(res.body)).toString(), 'abcdefgh')
      assert.deepEqual(sleep.waits, [2000, 4000])
    })

    it('статусы из accept возвращаются как есть, прочие — ошибки по тем же правилам; перенаправление не выполняется', async () => {
      const { api: c } = client()
      const missing = await c.stream(`/files/${uuid(0x36)}`, { accept: [200, 404] })
      assert.equal(missing.status, 404)
      await missing.body?.cancel()
      await assert.rejects(c.stream(`/files/${uuid(0x36)}`), (err) => err.kind === 'not_found')
      api.fault({ match: '/files/', status: 401, code: 'OSP_API_KEY_REVOKED', error: 'Ключ API отозван' })
      await assert.rejects(c.stream(`/files/${uuid(0x36)}`, { accept: [200] }), (err) => err instanceof ApiAuthError && err.code === 'OSP_API_KEY_REVOKED')
      api.fault({ match: '/files/', redirect: true })
      await assert.rejects(c.stream(`/files/${uuid(0x36)}`), (err) => err.kind === 'redirect')
    })

    it('отмена потока закрывает соединение; только GET и HEAD; параметры в адресе отвергаются', async () => {
      const { api: c } = client()
      api.setFile(uuid(0x37), { content: 'q'.repeat(100), chunkSize: 4, delayMs: 20 })
      const res = await c.stream(`/files/${uuid(0x37)}`)
      await res.body.cancel()
      await assert.rejects(c.stream('/files/x', { method: 'POST' }), (err) => err.kind === 'config')
      await assert.rejects(c.stream('/files/x?key=1'), (err) => err.kind === 'config')
      const head = await c.stream(`/files/${uuid(0x37)}`, { method: 'HEAD', accept: [200] })
      assert.equal(head.status, 200)
    })

    it('остановка по сигналу прерывает чтение потока', async () => {
      const controller = new AbortController()
      const { api: c } = client({ idleTimeoutMs: 5000 })
      api.setFile(uuid(0x38), { content: 'w'.repeat(100), chunkSize: 4, delayMs: 30 })
      const res = await c.stream(`/files/${uuid(0x38)}`, { signal: controller.signal })
      setTimeout(() => controller.abort(), 60)
      await assert.rejects(readAll(res.body), AbortedError)
    })
  })
})

describe('Клиент API: запись результата анализа', () => {
  let api
  before(async () => { api = await startFakeApi() })
  after(async () => { await api.close() })
  afterEach(() => { api.clearFaults(); api.resetCalls() })

  const client = () => {
    const sleep = fakeSleep()
    return { sleep, api: createApiClient({ baseUrl: api.baseUrl, getKey: () => TEST_KEY, sleep, maxPerMinute: null }) }
  }
  const claimPath = () => {
    const requestId = api.addRequest({ n: 1051 + api.state.requests.size })
    const jobId = api.addJob(requestId)
    return { path: `/analysis/jobs/${jobId}/claim`, body: { corpusHash: api.corpusHashOf(requestId) }, jobId }
  }

  it('пишет только PUT по адресам /analysis/: остальные адреса и методы отвергаются до запроса', async () => {
    const { api: c } = client()
    for (const path of ['/requests/x', '/index', '/analysis', '/analysis/', '/analysis/../requests/x', '/analysis/jobs/%2e%2e/claim', '/analysis/jobs/x/claim?key=1']) {
      await assert.rejects(c.putJson(path, {}), (err) => err.kind === 'config', path)
      await assert.rejects(c.putBytes(path, Buffer.from('x')), (err) => err.kind === 'config', path)
    }
    for (const method of ['PUT', 'POST', 'DELETE']) await assert.rejects(c.request(method, '/requests/x'), (err) => err.kind === 'config', method)
    await assert.rejects(c.request('POST', '/analysis/jobs/x/claim'), (err) => err.kind === 'config')
    assert.equal(api.calls.length, 0, 'ни одного запроса не ушло')
    const { path, body, jobId } = claimPath()
    const res = await c.putJson(path, body)
    assert.equal(res.status, 200)
    assert.equal(res.body.jobId, jobId)
    assert.equal(api.calls[0].keyOk, true)
  })

  it('запись повторяется при обрыве связи, 429 и 503; 4xx и прочие 5xx — сразу ошибка', async () => {
    const { api: c, sleep } = client()
    const { path, body } = claimPath()
    api.fault({ match: path, drop: true })
    api.fault({ match: path, status: 429, retryAfter: 3 })
    api.fault({ match: path, status: 503, code: 'OSP_UNAVAILABLE', retryAfter: 4 })
    assert.equal((await c.putJson(path, body)).status, 200)
    assert.equal(api.calls.length, 4)
    assert.deepEqual(sleep.waits.slice(1), [3000, 4000])
    for (const status of [400, 404, 409, 413, 500]) {
      api.resetCalls()
      api.fault({ match: path, status, code: 'OSP_X' })
      await assert.rejects(c.putJson(path, body), (err) => err.status === status && err.code === 'OSP_X', String(status))
      assert.equal(api.calls.length, 1, `${status}: без повторов`)
    }
  })

  it('очередь анализа спрашивается одним запросом: старый портал (404, 503) повторами не заваливается', async () => {
    const { api: c, sleep } = client()
    api.fault({ match: '/analysis/queue', status: 503, code: 'OSP_UNAVAILABLE', times: 9 })
    await assert.rejects(c.getAnalysisQueue(), (err) => err.status === 503)
    assert.equal(api.calls.length, 1)
    assert.equal(sleep.waits.length, 0)
  })
})
