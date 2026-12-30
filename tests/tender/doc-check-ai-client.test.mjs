// «ИИ-анализ» заявки ДП/ДС: клиент своего сервера (src/api/docCheckAiClient.js) без браузера — адреса и тела запросов по
// договору docs/DOC_CHECK_AI.md, разд. 2, и три вида отказа: функции нет, отказ с кодом, нет сети.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createDocCheckAiClient, DocCheckAiError } from '../../src/api/docCheckAiClient.js'

const STATE = { requestId: 'r 1', readOnly: false, job: null, result: null, outdated: false, comment: null, commentVersion: 0 }
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function client(answer) {
  const calls = []
  const api = createDocCheckAiClient({
    getToken: async () => 'tok',
    fetchImpl: async (path, init) => {
      calls.push({ method: init.method, path, body: init.body ?? null, headers: init.headers, credentials: init.credentials })
      return answer(path, init)
    },
  })
  return { api, calls }
}
const fail = (promise) => promise.then(() => assert.fail('ждали отказ'), (e) => { assert.ok(e instanceof DocCheckAiError, String(e)); return e })

describe('Клиент «ИИ-анализа»', () => {
  it('адреса, методы и тела — по договору; токен и cookie — как у остальных методов своего сервера', async () => {
    const { api, calls } = client((path) => (path.includes('/files/')
      ? json(200, { url: 'https://s3.invalid/x', name: 'Отчёт.docx', mimeType: 'x', size: 1 }) : json(200, STATE)))
    assert.deepEqual(await api.get('r 1'), STATE)
    await api.request('r 1')
    await api.request('r 1', { comment: '', commentVersion: 3 })
    await api.request('r 1', { contractId: 'k-1' })
    await api.request('r 1', { contractId: null })
    await api.cancel('r 1')
    await api.saveComment('r 1', { text: 'Текст', version: 2 })
    assert.equal((await api.link('f/1')).url, 'https://s3.invalid/x')
    await api.link('f/1', { download: true })
    assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
      ['GET', '/api/doc-check-ai/requests/r%201', null],
      ['POST', '/api/doc-check-ai/requests/r%201/job', '{}'],
      ['POST', '/api/doc-check-ai/requests/r%201/job', '{"comment":"","commentVersion":3}'],
      // null — «Без договора», а не «поле забыли».
      ['POST', '/api/doc-check-ai/requests/r%201/job', '{"contractId":"k-1"}'],
      ['POST', '/api/doc-check-ai/requests/r%201/job', '{"contractId":null}'],
      // Сервер ждёт у DELETE тело-объект (authenticate в app.js).
      ['DELETE', '/api/doc-check-ai/requests/r%201/job', '{}'],
      ['PUT', '/api/doc-check-ai/requests/r%201/comment', '{"text":"Текст","version":2}'],
      ['GET', '/api/doc-check-ai/files/f%2F1/link', null],
      ['GET', '/api/doc-check-ai/files/f%2F1/link?download=1', null],
    ])
    assert.ok(calls.every((c) => c.credentials === 'same-origin' && c.headers.authorization === 'Bearer tok'))
    // POST и DELETE шлют объект JSON даже без значений: иначе общая проверка входа отвечает 400 «Invalid JSON».
    assert.deepEqual(calls.filter((c) => c.method !== 'GET').map((c) => c.headers['content-type']), Array(6).fill('application/json'))
  })

  it('функции нет: 503, 404, 403 и страница сайта вместо ответа (прежний портал)', async () => {
    const answers = [
      () => json(503, { error: 'База недоступна', code: 'OSP_UNAVAILABLE' }),
      () => json(404, { error: 'Заявка не найдена', code: 'not_found' }),
      () => json(403, { error: 'Нет прав' }),
      () => new Response('<!doctype html><title>ОСП</title>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => json(200, { items: [] }),
    ]
    for (const answer of answers) assert.equal((await fail(client(answer).api.get('r'))).unavailable, true)
  })

  it('отказ с кодом: сообщение сервера; при comment_conflict — действующие комментарий и версия', async () => {
    const comment = { text: 'Чужой', by: 'Коллегин К. К.', at: '2026-12-28T12:00:00.000Z' }
    const conflict = await fail(client(() => json(409, { error: 'Комментарий изменён', code: 'comment_conflict', comment, commentVersion: 4 }))
      .api.saveComment('r', { text: 'Свой', version: 3 }))
    assert.deepEqual([conflict.status, conflict.code, conflict.message, conflict.comment, conflict.commentVersion, conflict.unavailable],
      [409, 'comment_conflict', 'Комментарий изменён', comment, 4, false])
    const busy = await fail(client(() => json(409, { error: 'Анализ уже запрошен', code: 'job_active' })).api.request('r'))
    assert.deepEqual([busy.code, busy.message, busy.unavailable], ['job_active', 'Анализ уже запрошен', false])
    assert.equal((await fail(client(() => json(500, null)).api.get('r'))).message, 'Сервер ответил 500')
  })

  it('нет сети — не «функции нет»: status 0', async () => {
    const e = await fail(client(() => { throw new TypeError('Failed to fetch') }).api.get('r'))
    assert.deepEqual([e.status, e.unavailable, e.message], [0, false, 'Сервер недоступен'])
  })

  it('ответ без ссылки вместо ссылки на файл — отказ', async () => {
    assert.equal((await fail(client(() => json(200, STATE)).api.link('f'))).message, 'Неожиданный ответ сервера')
  })
})
