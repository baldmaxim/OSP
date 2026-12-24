// Клиент внутреннего API «Контур.Фокус» (src/api/counterpartyFocusClient.js): пути, заголовки, тело, безопасные ошибки.
// Узел без браузера: транспорт — подмена fetch.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FOCUS_ERROR_TEXT,
  XLSX_TYPE,
  createCounterpartyFocusClient,
} from '../../src/api/counterpartyFocusClient.js'

const CARD = '11111111-1111-4111-8111-111111111111'
const JOB = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

function recorder(respond) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init })
    return respond(url, init, calls.length)
  }
  return { calls, client: createCounterpartyFocusClient({ fetchImpl }) }
}

describe('Клиент «Контур.Фокус»: запросы', () => {
  it('читает отчёт карточки по точному пути, с отметкой версии и отменой', async () => {
    const { calls, client } = recorder(() => json({ id: CARD, version: 'v1', state: 'empty', report: null }))
    const signal = new AbortController().signal
    const first = await client.getCard(CARD, { signal })
    await client.getCard(CARD, { version: '2026-12-21T09:00:00.000123+00:00', signal })

    assert.deepEqual(first, { id: CARD, version: 'v1', state: 'empty', report: null })
    assert.equal(calls[0].url, `/api/counterparty-focus/cards/${CARD}`)
    assert.equal(calls[1].url, `/api/counterparty-focus/cards/${CARD}?version=2026-12-21T09%3A00%3A00.000123%2B00%3A00`)
    assert.ok(calls.every((c) => c.method === 'GET' && c.signal === signal && c.credentials === 'same-origin'))
    assert.ok(calls.every((c) => c.body === undefined && !c.headers))
  })

  it('тексты судов просятся параметром texts=1; без них параметра нет', async () => {
    const { calls, client } = recorder(() => json({ id: CARD, version: 'v1', state: 'empty', report: null }))
    await client.getCard(CARD, { texts: true })
    await client.getCard(CARD, { version: 'v1', texts: true })
    await client.getCard(CARD, { texts: false })
    assert.deepEqual(calls.map((c) => c.url.slice(`/api/counterparty-focus/cards/${CARD}`.length)), ['?texts=1', '?version=v1&texts=1', ''])
  })

  it('экранирует идентификатор карточки в пути', async () => {
    const { calls, client } = recorder(() => json({ id: 'a/b', version: 'v', unchanged: true }))
    await client.getCard('a/b?x=1')
    assert.equal(calls[0].url, '/api/counterparty-focus/cards/a%2Fb%3Fx%3D1')
  })

  it('короткий ответ сверки отдаёт как есть: только метаданные', async () => {
    const { client } = recorder(() => json({ id: CARD, version: 'v7', unchanged: true }))
    assert.deepEqual(await client.getCard(CARD, { version: 'v7' }), { id: CARD, version: 'v7', unchanged: true })
  })

  it('список карточек с отчётом: точный путь, массив ID; не массив — не успех', async () => {
    const { calls, client } = recorder(() => json({ ids: [CARD] }))
    assert.deepEqual(await client.listReady(), [CARD])
    assert.equal(calls[0].url, '/api/counterparty-focus/cards')
    assert.equal(calls[0].method, 'GET')
    const broken = recorder(() => json({ ids: null })).client
    await assert.rejects(broken.listReady(), (err) => err.code === 'invalid_response')
  })

  it('отправляет файл телом, имя — percent-кодировкой, остальное — заголовками', async () => {
    const { calls, client } = recorder(() => json({ jobId: JOB, status: 'queued' }, 202))
    const file = new Blob([new Uint8Array([80, 75, 3, 4])], { type: 'application/octet-stream' })
    const signal = new AbortController().signal
    const answer = await client.uploadImport(file, {
      fileName: 'Мои_контрагенты-2026-12-20.xlsx',
      reportDate: '2026-12-20',
      idempotencyKey: 'osp-1700000000-abc',
      expectedUserId: USER,
      signal,
    })

    assert.deepEqual(answer, { jobId: JOB, status: 'queued' })
    const call = calls[0]
    assert.equal(call.url, '/api/counterparty-focus/imports')
    assert.equal(call.method, 'POST')
    assert.equal(call.body, file)
    assert.equal(call.signal, signal)
    assert.deepEqual(call.headers, {
      'Content-Type': XLSX_TYPE,
      'X-Focus-File-Name': '%D0%9C%D0%BE%D0%B8_%D0%BA%D0%BE%D0%BD%D1%82%D1%80%D0%B0%D0%B3%D0%B5%D0%BD%D1%82%D1%8B-2026-12-20.xlsx',
      'X-OSP-Expected-User': USER,
      'X-Focus-Report-Date': '2026-12-20',
      'Idempotency-Key': 'osp-1700000000-abc',
    })
    assert.match(call.headers['X-Focus-File-Name'], /^[\x20-\x7e]+$/)
    assert.equal(decodeURIComponent(call.headers['X-Focus-File-Name']), 'Мои_контрагенты-2026-12-20.xlsx')
  })

  it('без даты и ключа не добавляет пустых заголовков', async () => {
    const { calls, client } = recorder(() => json({ jobId: JOB, status: 'queued', repeated: true }, 200))
    const answer = await client.uploadImport(new Blob(['x']), { fileName: 'a.xlsx', expectedUserId: USER })
    assert.equal(answer.repeated, true)
    assert.deepEqual(Object.keys(calls[0].headers).sort(), ['Content-Type', 'X-Focus-File-Name', 'X-OSP-Expected-User'])
  })

  it('не отправляет загрузку без файла, имени или ожидаемого пользователя', async () => {
    const { calls, client } = recorder(() => json({}))
    const file = new Blob(['x'])
    await assert.rejects(client.uploadImport(null, { fileName: 'a.xlsx', expectedUserId: USER }), TypeError)
    await assert.rejects(client.uploadImport(file, { expectedUserId: USER }), TypeError)
    await assert.rejects(client.uploadImport(file, { fileName: 'a.xlsx' }), TypeError)
    assert.equal(calls.length, 0)
  })

  it('читает ход задания и страницы причин пропусков', async () => {
    const { calls, client } = recorder(() => json({ jobId: JOB, status: 'running' }))
    await client.getImport(JOB)
    await client.getImport(JOB, { skipsAfter: 0, skipsLimit: 50 })
    await client.getImport(JOB, { skipsAfter: 120 })
    assert.equal(calls[0].url, `/api/counterparty-focus/imports/${JOB}`)
    assert.equal(calls[1].url, `/api/counterparty-focus/imports/${JOB}?skipsAfter=0&skipsLimit=50`)
    assert.equal(calls[2].url, `/api/counterparty-focus/imports/${JOB}?skipsAfter=120`)
  })

  it('ищет задание по ключу повтора; «нет такого» — null, остальное — ошибка', async () => {
    const found = recorder(() => json({ jobId: JOB }))
    assert.deepEqual(await found.client.findImport('osp key/1'), { jobId: JOB })
    assert.equal(found.calls[0].url, '/api/counterparty-focus/imports?idempotencyKey=osp+key%2F1')

    const missing = recorder(() => json({ error: 'Задание не найдено', code: 'OSP_NOT_FOUND' }, 404))
    assert.equal(await missing.client.findImport('k'), null)

    const noRoute = recorder(() => new Response('<html>нет маршрута</html>', { status: 404 }))
    await assert.rejects(noRoute.client.findImport('k'), (e) => e.status === 404 && e.unavailable === true)

    const broken = recorder(() => json({ error: 'сбой', code: 'OSP_UNAVAILABLE' }, 503))
    await assert.rejects(broken.client.findImport('k'), (e) => e.status === 503 && e.code === 'OSP_UNAVAILABLE')
  })
})

describe('Клиент «Контур.Фокус»: ошибки', () => {
  it('различает сеть и ответ сервера', async () => {
    const down = createCounterpartyFocusClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch') } })
    await assert.rejects(down.getCard(CARD), (e) => e.network === true && e.status === 0 && e.unavailable === true && e.idle === false)

    const server = recorder(() => json({ error: 'Внутренняя ошибка', code: 'OSP_INTERNAL' }, 500))
    await assert.rejects(server.client.getCard(CARD), (e) => e.network === false && e.status === 500 && e.code === 'OSP_INTERNAL')
  })

  it('распознаёт синтетический 401 режима простоя как паузу, а не «нет доступа»', async () => {
    const idle = recorder(() => json({ error: 'Вкладка простаивает — продолжите работу', code: 'OSP_IDLE' }, 401))
    await assert.rejects(idle.client.getCard(CARD), (e) => e.idle === true && e.status === 401 && e.network === false)
    const revoked = recorder(() => json({ error: 'x', code: 'OSP_SESSION_REVOKED' }, 401))
    await assert.rejects(revoked.client.getCard(CARD), (e) => e.idle === false && e.status === 401)
  })

  it('отдаёт 403 и 404 с кодом без текстов тела ответа', async () => {
    const forbidden = recorder(() => json({ error: 'СЕКРЕТ: нет права counterparties.view', code: 'OSP_FORBIDDEN' }, 403))
    await assert.rejects(forbidden.client.getCard(CARD), (e) => e.status === 403 && e.code === 'OSP_FORBIDDEN' && !e.message.includes('СЕКРЕТ') && e.detail === null)
    const gone = recorder(() => json({ error: 'СЕКРЕТ', code: 'OSP_NOT_FOUND' }, 404))
    await assert.rejects(gone.client.getCard(CARD), (e) => e.status === 404 && e.code === 'OSP_NOT_FOUND' && e.unavailable === false && !e.message.includes('СЕКРЕТ'))
  })

  it('берёт из тела только безопасный код; чужой текст кода не принимает', async () => {
    const odd = recorder(() => json({ code: '<script>alert(1)</script>', error: 'СЕКРЕТ' }, 500))
    await assert.rejects(odd.client.getCard(CARD), (e) => e.code === null && !e.message.includes('СЕКРЕТ') && !e.message.includes('<'))
    const long = recorder(() => json({ code: 'A'.repeat(81) }, 500))
    await assert.rejects(long.client.getCard(CARD), (e) => e.code === null)
  })

  it('текст проверки запроса (400) передаёт только для OSP_BAD_REQUEST и не длиннее предела', async () => {
    const bad = recorder(() => json({ code: 'OSP_BAD_REQUEST', error: 'Дата отчёта не может быть в будущем' }, 400))
    await assert.rejects(bad.client.getCard(CARD), (e) => e.detail === 'Дата отчёта не может быть в будущем')
    const huge = recorder(() => json({ code: 'OSP_BAD_REQUEST', error: 'х'.repeat(301) }, 400))
    await assert.rejects(huge.client.getCard(CARD), (e) => e.detail === null)
    const other = recorder(() => json({ code: 'OSP_IMPORT_QUOTA', error: 'Очередь заполнена' }, 429))
    await assert.rejects(other.client.getCard(CARD), (e) => e.detail === null && e.message === FOCUS_ERROR_TEXT.OSP_IMPORT_QUOTA)
  })

  it('передаёт Retry-After только в разумных пределах', async () => {
    const quota = recorder(() => json({ code: 'OSP_IMPORT_QUOTA' }, 429, { 'retry-after': '30' }))
    await assert.rejects(quota.client.getCard(CARD), (e) => e.retryAfter === 30)
    for (const value of ['0', '99999', 'soon', '-5', '1.5']) {
      const odd = recorder(() => json({ code: 'OSP_BUSY' }, 503, { 'retry-after': value }))
      await assert.rejects(odd.client.getCard(CARD), (e) => e.retryAfter === null, value)
    }
  })

  it('503 и 502 — сервис не готов; ответ не-JSON и пустой — не успех', async () => {
    for (const status of [502, 503, 504]) {
      const down = recorder(() => new Response('', { status }))
      await assert.rejects(down.client.getCard(CARD), (e) => e.unavailable === true && e.status === status)
    }
    const html = recorder(() => new Response('<html>ok</html>', { status: 200 }))
    await assert.rejects(html.client.getCard(CARD), (e) => e.code === 'invalid_response' && e.status === 502)
    const list = recorder(() => json([1, 2, 3]))
    await assert.rejects(list.client.getCard(CARD), (e) => e.code === 'invalid_response')
    const nothing = recorder(() => json(null))
    await assert.rejects(nothing.client.getCard(CARD), (e) => e.code === 'invalid_response')
  })

  it('отмена — AbortError на любом этапе, а не ошибка сети', async () => {
    const early = new AbortController()
    early.abort()
    const never = recorder(() => json({}))
    await assert.rejects(never.client.getCard(CARD, { signal: early.signal }), { name: 'AbortError' })
    assert.equal(never.calls.length, 0)

    const mid = new AbortController()
    const hung = createCounterpartyFocusClient({
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    })
    const pending = hung.getCard(CARD, { signal: mid.signal })
    mid.abort()
    await assert.rejects(pending, { name: 'AbortError' })

    const late = new AbortController()
    const slowBody = createCounterpartyFocusClient({
      fetchImpl: async () => {
        const res = json({ id: CARD, version: 'v', unchanged: true })
        late.abort()
        return res
      },
    })
    await assert.rejects(slowBody.getCard(CARD, { signal: late.signal }), { name: 'AbortError' })
  })
})
