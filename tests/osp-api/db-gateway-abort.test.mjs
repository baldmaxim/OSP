// Шлюз данных: клиент закрыл соединение, пока шлюз ждал проверки входа, прав или ключа. «close» ответа к этому моменту уже прошёл, и
// место в пределе одновременных запросов (и в бюджете больших тел), занятое после ожидания, оставалось занятым до перезапуска службы.
// Здесь настоящий сокет (app.inject обрыва не повторяет), PostgREST — подделка вместо fetch.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const USER = '22222222-2222-4222-8222-222222222222'

describe('osp-api: шлюз /api/db — обрыв клиентом во время ожидания освобождает место', { skip }, () => {
  let Fastify
  let gateway
  let limits
  let serviceApiLib
  let app

  before(async () => {
    Fastify = (await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))).default
    gateway = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    limits = await import(path.join(SERVER, 'src', 'lib', 'limits.js'))
    serviceApiLib = await import(path.join(SERVER, 'src', 'lib', 'serviceApi.js'))
  })
  const close = async () => {
    app?.server.closeAllConnections()
    await app?.close()
    app = null
  }
  after(close)

  // Служба с пределом «один запрос» и остановкой на выбранном ожидании: stage — 'key' | 'principal' | 'rights'.
  async function start({ stage, profile = 'employee' }) {
    await close()
    const state = { upstream: 0, taken: 0, freed: 0, closed: null, entered: null, open: null, armed: false }
    // Предел, который считает занятые и отданные места: отдать каждое можно только один раз.
    const counted = (limiter) => ({
      ...limiter,
      acquire: (...args) => {
        const release = limiter.acquire(...args)
        if (!release) return null
        state.taken += 1
        return () => { state.freed += 1; release() }
      },
    })
    // Остановить только первый запрос: следующий должен пройти без ожидания.
    const wait = async (name) => {
      if (name !== stage || !state.armed) return
      state.armed = false
      state.entered()
      await new Promise((resolve) => { state.open = resolve })
    }
    const contractor = profile !== 'employee'
    const limiters = {
      dbRestrictedKey: counted(limits.createConcurrency(1)),
      dbRestrictedTotal: counted(limits.createConcurrency(1)),
      dbContractorTotal: counted(limits.createConcurrency(1)),
      dbLargeBodyKey: counted(limits.createConcurrency(1)),
      dbBodyBudget: counted(limits.createByteBudget(1000)),
      dbLargeBodyBytes: 10,
    }
    const tableRule = { authenticated: ['select', 'insert'] }
    app = Fastify({ logger: false })
    // Закрытие ответа службой — чтобы отпускать ожидание только после того, как «close» уже прошёл.
    app.addHook('onRequest', async (request, reply) => {
      if (state.armed) state.closed = new Promise((resolve) => reply.raw.once('close', resolve))
    })
    gateway.registerDbGateway(app, {
      config: { dbGateway: { upstream: 'http://127.0.0.1:9' }, auth: {} },
      gatewayOn: true,
      allow: { tables: { tender_bid_forms: tableRule, tenders: tableRule }, rpc: {} },
      contractorAllow: { tables: { tender_bid_forms: tableRule, tenders: tableRule }, rpc: {} },
      sectionMap: gateway.SECTION_MAP,
      security: { dbSectionsWrite: 'log', dbSectionsReadReference: 'log' },
      mint: gateway.createInternalTokens({ secret: SECRET, dbRole: 'api_login' }),
      limiters,
      principal: {
        resolve: async () => {
          await wait('principal')
          return { kind: 'user', user: { id: USER, email: '' }, roleRow: { self_registered: profile === 'selfRegistered' } }
        },
      },
      sectionRights: {
        get: async () => {
          await wait('rights')
          return { contractor, employee: !contractor, admin: !contractor, superadmin: false, role: 'admin', roleLabel: '', can: () => true }
        },
      },
      serviceApi: serviceApiLib.createServiceApi({
        apiKeys: {
          resolveService: async () => { await wait('key'); return { ok: true, key: { id: 'k1', limitKey: 'k1', name: 'Робот', resources: ['tenders'] } } },
          logCall: () => {},
        },
        limiters: { serviceApiConcurrent: counted(limits.createConcurrency(1)) },
      }),
      fetch: async () => {
        state.upstream += 1
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
    return state
  }

  // Послать запрос, дождаться остановки шлюза на ожидании, оборвать соединение и только потом отпустить ожидание.
  async function abortWhileWaiting(state, { method = 'GET', table = 'tender_bid_forms', headers = {}, body = '' }) {
    state.armed = true
    const entered = new Promise((resolve) => { state.entered = resolve })
    const head = [`${method} /api/db/${table}?select=id HTTP/1.1`, 'host: x',
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), ...(body ? ['content-type: application/json', `content-length: ${body.length}`] : [])]
    const socket = net.connect(app.server.address().port, '127.0.0.1', () => socket.write(`${head.join('\r\n')}\r\n\r\n${body}`))
    socket.on('error', () => {})
    await entered
    socket.destroy()
    await state.closed
    state.open()
    // Шлюзу — доработать после ожидания: место занимается и тут же отдаётся.
    for (let i = 0; i < 200 && !(state.taken > 0 && state.freed === state.taken); i += 1) await new Promise((r) => setTimeout(r, 10))
  }

  const next = async ({ method = 'GET', table = 'tender_bid_forms', headers = {}, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/db/${table}?select=id`, {
      method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body, signal: AbortSignal.timeout(5000),
    })
    await res.text()
    return res.status
  }

  const check = async (options, request = {}) => {
    const state = await start(options)
    await abortWhileWaiting(state, request)
    assert.ok(state.taken > 0, 'предел этой учётки задействован')
    assert.equal(state.freed, state.taken, `занято мест: ${state.taken}, отдано: ${state.freed}`)
    assert.equal(state.upstream, 0, 'запрос ушедшего клиента в базу не идёт')
    assert.equal(await next(request), 200, 'следующий запрос того же клиента не получает 429')
    assert.equal(state.upstream, 1)
    for (let i = 0; i < 100 && state.freed !== state.taken; i += 1) await new Promise((r) => setTimeout(r, 10))
    assert.equal(state.freed, state.taken, 'после обычного ответа каждое место отдано ровно один раз')
  }

  const key = { 'x-api-key': 'tn-good' }
  // Ключу «Тендеры» и сотруднику — таблица тендеров; подрядчикам — таблица их кабинета.

  it('служебный ключ «Тендеры»: обрыв во время проверки ключа (чтение)', async () => {
    await check({ stage: 'key' }, { table: 'tenders', headers: key })
  })

  it('служебный ключ «Тендеры»: обрыв во время проверки ключа (запись)', async () => {
    await check({ stage: 'key' }, { method: 'POST', table: 'tenders', headers: key, body: '{}' })
  })

  it('учётка с регистрации: обрыв во время проверки входа', async () => {
    await check({ stage: 'principal', profile: 'selfRegistered' })
  })

  it('подрядчик от администратора: обрыв во время проверки прав', async () => {
    await check({ stage: 'rights', profile: 'contractor' })
  })

  it('сотрудник с большим телом: обрыв во время проверки прав отдаёт и место тела, и его байты', async () => {
    await check({ stage: 'rights' }, { method: 'POST', table: 'tenders', body: JSON.stringify({ notes: 'x'.repeat(20) }) })
  })
})
