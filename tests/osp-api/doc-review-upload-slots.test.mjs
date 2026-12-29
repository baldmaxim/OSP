// Места в очереди загрузок выгрузки ДП/ДС (routes/docReview.js, admitUpload: на ключ 2, всего 4) при обрыве клиента, пока в onRequest
// проверяется ключ: «close» ответа к подписке уже прошло, и место оставалось бы занятым до перезапуска службы. Настоящее приложение
// (buildApp) без базы: место занимается и освобождается до обработчика, а он без базы отвечает 503 — отличие от 429 «мест нет».
// Проверка ключа подменена, чтобы задержать её. Сами загрузки на настоящей базе — tests/osp-api/doc-review-messages.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECRET, projectKey } from './lib/tokens.mjs'

const SERVER = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const BASE = '/api/doc-review/v1'
const REQUEST = 'f1f1f1f1-0000-4000-8000-0000000010f1'
const ITEM = 'e0e0e0e0-0000-4000-8000-000000000001'
const ROUTES = [
  { name: 'черновик вложения', url: `${BASE}/requests/${REQUEST}/files/${ITEM}`, type: 'text/plain' },
  { name: '«.md» к файлу', url: `${BASE}/files/${ITEM}/md`, type: 'text/markdown' },
  { name: 'файл «ИИ-анализа»', url: `${BASE}/analysis/jobs/${REQUEST}/files/${ITEM}`, type: 'text/plain' },
]
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('выгрузка ДП/ДС: обрыв клиента во время проверки ключа не занимает место загрузки', { skip, timeout: 60000 }, () => {
  let buildApp
  let defaultDeps
  let limits
  let hold = null // задержка проверки ключа
  let checked = 0
  const apps = []

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    ;({ DEFAULT_LIMITS: limits } = await import(path.join(SERVER, 'src', 'lib', 'limits.js')))
  })
  after(async () => { for (const app of apps) { app.server.closeAllConnections(); await app.close() } })

  // Своё приложение на каждый тест: занятые (утёкшие) места одного не видны другому.
  async function listening() {
    const app = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [], docReview: { enabled: true }, docCheckAi: { enabled: true },
      },
      deps: { ...defaultDeps },
      limits: { ...limits, docReviewPerKey: { max: 1e6, windowMs: 60_000 } },
      logger: { level: 'silent' },
    })
    await app.ready()
    // Ключ — по значению заголовка: «a», «b», «c» — три разных ключа.
    app.apiKeys.resolveDocReview = async (secret) => {
      await hold?.()
      checked += 1
      return { ok: true, key: { id: `key-${secret}`, limitKey: `key-${secret}`, name: `Ключ ${secret}`, resources: ['doc_review'] } }
    }
    await app.listen({ host: '127.0.0.1', port: 0 })
    apps.push(app)
    return app
  }

  const headers = (route, key) => ({ 'x-api-key': key, 'content-type': route.type, 'x-file-name': 'a.txt' })
  const upload = (app, route, key) => app.inject({ method: 'PUT', url: route.url, headers: headers(route, key), payload: Buffer.from('файл') })
  // Запрос с заголовками без тела: место занимается в onRequest и держится, пока соединение открыто.
  const open = (app, route, key) => {
    const req = http.request({ host: '127.0.0.1', port: app.server.address().port, path: route.url, method: 'PUT', agent: false,
      headers: { ...headers(route, key), 'content-length': '1000' } })
    req.on('error', () => {})
    req.flushHeaders()
    return req
  }
  // Клиент уходит, пока проверяется ключ: сервер увидел «close» раньше, чем дошёл до очереди загрузок.
  async function abortDuringCheck(app, route, key) {
    let entered
    let go
    const started = new Promise((resolve) => { entered = resolve })
    const gate = new Promise((resolve) => { go = resolve })
    hold = async () => { entered(); await gate }
    const closed = new Promise((resolve) => app.server.once('request', (_, res) => res.once('close', resolve)))
    const req = open(app, route, key)
    await started
    req.destroy()
    await closed
    hold = null
    go()
    await tick()
    await tick()
  }
  const free = async (app, route, key) => {
    const res = await upload(app, route, key)
    // 503 — запрос прошёл очередь и дошёл до обработчика (базы в стенде нет); 429 — место осталось занятым.
    assert.deepEqual([res.statusCode, res.json().code], [503, 'OSP_UNAVAILABLE'], `${route.name}, ключ ${key}: ${res.body}`)
  }

  for (const route of ROUTES) {
    it(`${route.name}: места на ключ и общие свободны после обрывов`, async () => {
      const app = await listening()
      // По два обрыва на два ключа — весь предел ключа (2) и весь общий (4).
      for (const key of ['a', 'a', 'b', 'b']) await abortDuringCheck(app, route, key)
      for (const key of ['a', 'b', 'c']) await free(app, route, key)
    })
  }

  it('после обрывов пределы прежние: место освобождается один раз', async () => {
    const app = await listening()
    const route = ROUTES[0]
    for (const key of ['a', 'a', 'b', 'b']) await abortDuringCheck(app, route, key)
    const held = []
    const occupy = async (key) => {
      const before = checked
      held.push(open(app, route, key))
      while (checked === before) await tick()
      await tick()
    }
    const busy = async (key) => {
      const res = await upload(app, route, key)
      assert.deepEqual([res.statusCode, res.json().code], [429, 'OSP_RATE_LIMIT'], `ключ ${key}: ${res.body}`)
    }
    try {
      await occupy('a')
      await occupy('a')
      await busy('a')
      await occupy('b')
      await occupy('b')
      await busy('c')
    } finally { for (const req of held) req.destroy() }
  })
})
