// Каркас Э4б: настоящий клиент/адаптер с подменой fetch, Fastify с действующим access,
// подставная БД с сигнатурами функций Э4а. Ни внешней сети, ни тяжёлого прогона БД.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import { parseEstimat, loadConfig } from '../../server/osp-api/src/config.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { createEstimatCapability, ESTIMAT_SCHEMA_QUERY, ESTIMAT_LIVE_SCOPES, ESTIMAT_CAPABILITY_DEFAULTS } from '../../server/osp-api/src/lib/estimatCapability.js'
import { EstimatError, ESTIMAT_API_PREFIX, sleepAbortable } from '../../server/osp-api/src/lib/estimatClient.js'
import { createEstimatApi } from '../../server/osp-api/src/lib/estimatApi.js'
import { installAccess } from '../../server/osp-api/src/lib/access.js'
import { registerEstimat } from '../../server/osp-api/src/routes/estimat.js'
import { buildApp, defaultDeps } from '../../server/osp-api/src/app.js'

const key = 'estm_test-synthetic-secr'
const origin = 'https://estimat.example.invalid'
const envOf = (over = {}) => ({ ESTIMAT_TOKEN: key, ESTIMAT_BASE_URL: origin, ...over })
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const admin = id(1), employee = id(2), contractor = id(3), blocked = id(4), unapproved = id(5), adminWithOrg = id(6)
const objectId = id(11), otherObjectId = id(12), projectId = id(21), otherProjectId = id(22)
const sha = 'a'.repeat(64), newSha = 'b'.repeat(64)
const caps = (over = {}) => ({ role: 'engineer', scopes: [...ESTIMAT_LIVE_SCOPES], projectId: null, expiresAt: null,
  apiVersion: '1.32.0', contractSha256: sha, ...over })
const spec = (over = {}) => ({ notModified: false, etag: 'W/"a"', apiVersion: '1.32.0', contractSha256: sha,
  operations: ['GET /vors/{}/content'], ...over })
const adminPath = '/api/estimat/admin/bindings'
const statusPath = '/api/estimat/status'
const projectsPath = '/api/estimat/admin/projects'
const dbErr = (code, message = 'секретная ошибка ' + key) => Object.assign(new Error(message), { code })
const instant = async () => {}
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Настройки runtime живых ВОР отделены от прежнего CLI', () => {
  it('флаги выключены, пределы и интервал заданы по умолчанию', () => {
    const cfg = parseEstimat({})
    assert.deepEqual([cfg.live, cfg.inbound, cfg.contentMaxBytes, cfg.liveIntervalSec, cfg.liveRatePerMinute], [false, false, 33554432, 300, 45])
    assert.deepEqual(cfg.runtimeConfigErrors, [])
  })
  it('явное включение и крайние значения пределов', () => {
    const cfg = parseEstimat(envOf({ ESTIMAT_LIVE: '1', ESTIMAT_INBOUND: '1', ESTIMAT_CONTENT_MAX_BYTES: '67108864',
      ESTIMAT_LIVE_INTERVAL_SEC: '60', ESTIMAT_LIVE_RATE_PER_MIN: '60' }))
    assert.deepEqual([cfg.live, cfg.inbound, cfg.contentMaxBytes, cfg.liveIntervalSec, cfg.liveRatePerMinute], [true, true, 67108864, 60, 60])
    assert.deepEqual(cfg.runtimeConfigErrors, [])
    assert.equal(parseEstimat({ ESTIMAT_LIVE_INTERVAL_SEC: '1800' }).liveIntervalSec, 1800)
  })
  it('ошибки runtime — только имена; не ломают запуск даже при выключенном live', () => {
    const cfg = loadConfig(envOf({ ESTIMAT_LIVE: 'да', ESTIMAT_INBOUND: '2', ESTIMAT_TOKEN: 'Bearer секрет',
      ESTIMAT_BASE_URL: 'http://example.invalid', ESTIMAT_HOSTS: 'bad!', ESTIMAT_CONTENT_MAX_BYTES: '33554431',
      ESTIMAT_LIVE_INTERVAL_SEC: '59', ESTIMAT_LIVE_RATE_PER_MIN: '61', ESTIMAT_TIMEOUT_MS: 'abc', ESTIMAT_MAX_BYTES: '12' })).estimat
    assert.deepEqual(cfg.runtimeConfigErrors.sort(), ['ESTIMAT_LIVE','ESTIMAT_INBOUND','ESTIMAT_TOKEN','ESTIMAT_BASE_URL','ESTIMAT_HOSTS',
      'ESTIMAT_CONTENT_MAX_BYTES','ESTIMAT_LIVE_INTERVAL_SEC','ESTIMAT_LIVE_RATE_PER_MIN','ESTIMAT_TIMEOUT_MS','ESTIMAT_MAX_BYTES'].sort())
    assert.equal(cfg.live, false)
    assert.equal(cfg.inbound, false)
    assert.equal(cfg.contentMaxBytes, 33554432)
    assert.equal(cfg.liveRatePerMinute, 45)
    assert.doesNotMatch(JSON.stringify(cfg.runtimeConfigErrors), /секрет|example\.invalid/)
  })
  it('старый ESTIMAT_SYNC и предел для CLI не включают runtime', () => {
    const cfg = parseEstimat(envOf({ ESTIMAT_SYNC: '1', ESTIMAT_RATE_PER_MIN: '200' }), { strict: true })
    assert.equal(cfg.sync, true)
    assert.equal(cfg.live, false)
    assert.equal(cfg.ratePerMinute, 200)
    assert.deepEqual(cfg.configErrors, [])
    assert.deepEqual(cfg.runtimeConfigErrors, [])
    assert.equal(cfg.liveRatePerMinute, 45)
  })
})

function discovery({ live = true, dbReady = true, apiConfigured = true } = {}) {
  const state = { calls: [], dbReady, dbError: null, caps: caps(), spec: spec(), capsError: null, specError: null }
  const db = { read: async (who, run) => {
    assert.equal(who, null, 'обнаружение — только метаданные схемы')
    return run({ query: async (sql, args) => {
      assert.equal(sql, ESTIMAT_SCHEMA_QUERY)
      assert.match(sql, /to_regclass/)
      assert.match(sql, /to_regprocedure/)
      assert.match(sql, /live_enabled/)
      assert.doesNotMatch(sql, /estimat_meta/)
      assert.ok(args[0].includes('osp_private.estimat_live_sources'))
      assert.ok(args[1].includes('osp_private.estimat_binding_live_set(uuid,boolean)'))
      assert.ok(args[1].includes('osp_private.estimat_admin_state()'))
      state.calls.push('schema')
      if (state.dbError) throw state.dbError
      return { rows: [{ ready: state.dbReady, liveReady: state.liveReady ?? state.dbReady, inboundReady: state.inboundReady,
        releaseReady: state.releaseReady, notificationsReady: state.notificationsReady, publicationReady: state.publicationReady, mappingReady: state.mappingReady }] }
    } })
  } }
  const api = { configured: apiConfigured,
    capabilities: async () => { state.calls.push('capabilities'); state.onCaps?.(); if (state.capsError) throw state.capsError; return state.caps },
    openapi: async ({ etag }) => { state.calls.push(['openapi', etag]); state.onSpec?.(); if (state.specError) throw state.specError; return state.spec },
  }
  const c = createEstimatCapability({ db, api, config: { live }, now: () => Date.parse('2026-12-11T10:00:00Z') })
  return { state, db, api, c }
}

describe('Обнаружение: схема, ключ и операция живых ВОР', () => {
  it('нет новой схемы — нет внешней сети; сбой БД гасит подтверждённую готовность', async () => {
    const { c, state } = discovery({ dbReady: false })
    await c.refresh()
    assert.equal(c.reason(), 'no_schema')
    assert.deepEqual(state.calls, ['schema'])
    state.dbReady = true
    await c.refresh()
    assert.equal(c.active(), true)
    state.dbError = dbErr('08006')
    await c.refresh()
    assert.equal(c.active(), false)
    assert.equal(c.reason(), 'db_error')
    state.dbError = null
    await c.refresh({ external: false })
    assert.equal(c.schemaReady(), true)
    assert.equal(c.active(), true, 'сбой БД не опровергает ключ: готовность возвращается с первой удачной проверкой схемы')
    state.dbError = dbErr('42P01')
    await c.refresh({ external: false })
    assert.equal(c.reason(), 'no_schema')
    state.dbError = null
    await c.refresh({ external: false })
    assert.equal(c.schemaReady(), true)
    assert.equal(c.active(), false, 'после доказанного отсутствия схемы ключ подтверждается заново')
    await c.stop()
  })
  it('временный сбой БД в проверке из запроса не держит интеграцию выключенной дольше retryMs', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }
    const { c, state } = discovery()
    try {
      c.start()
      t.mock.timers.tick(0)
      await flush()
      assert.equal(c.active(), true)
      // Фоновый такт уже назначен через intervalMs; сбой приходит из входящего запроса.
      state.dbError = dbErr('08006')
      await c.refresh({ external: false, dbOptions: {} })
      assert.equal(c.active(), false)
      assert.equal(c.reason(), 'db_error')
      state.dbError = null
      t.mock.timers.tick(ESTIMAT_CAPABILITY_DEFAULTS.retryMs)
      await flush()
      assert.equal(c.active(), true, 'фоновая проверка вернула готовность не позже retryMs')
      // После восстановления — обычный интервал, а не частые повторы.
      const capsCalls = state.calls.filter((call) => call === 'capabilities').length
      t.mock.timers.tick(ESTIMAT_CAPABILITY_DEFAULTS.intervalMs - 1)
      await flush()
      assert.equal(state.calls.filter((call) => call === 'capabilities').length, capsCalls)
    } finally {
      await c.stop()
    }
  })
  it('готовность Э7 и ленты отдельна от опроса, входящего API и друг друга',async()=>{
    const {c,state}=discovery()
    try{
      state.inboundReady=true;state.releaseReady=true;state.notificationsReady=true
      await c.refresh();assert.equal(c.active(),true);assert.equal(c.inboundSchemaReady(),true)
      assert.equal(c.releaseSchemaReady(),true);assert.equal(c.notificationsSchemaReady(),true)
      c.releaseSchemaFailed();assert.equal(c.releaseSchemaReady(),false);assert.equal(c.active(),true);assert.equal(c.inboundSchemaReady(),true);assert.equal(c.notificationsSchemaReady(),true)
      state.releaseReady=false;await c.refresh({external:false});assert.equal(c.releaseSchemaReady(),false)
      c.notificationsSchemaFailed();assert.equal(c.notificationsSchemaReady(),false);assert.equal(c.active(),true)
      state.releaseReady=true;state.notificationsReady=false;await c.refresh({external:false});assert.equal(c.releaseSchemaReady(),true);assert.equal(c.notificationsSchemaReady(),false)
      c.liveSchemaFailed();assert.equal(c.releaseSchemaReady(),false);assert.equal(c.notificationsSchemaReady(),false);assert.equal(c.active(),false)
    }finally{await c.stop()}
  })
  it('готовность публикации зависит от SQL24/25, сопоставление снабжения — нет',async()=>{
    const {c,state}=discovery()
    try{
      state.releaseReady=true;state.publicationReady=true;state.mappingReady=true
      await c.refresh();assert.equal(c.publicationSchemaReady(),true);assert.equal(c.mappingSchemaReady(),true);assert.equal(c.mappingSchemaKnown(),true)
      c.publicationSchemaFailed();assert.equal(c.publicationSchemaReady(),false);assert.equal(c.releaseSchemaReady(),true);assert.equal(c.mappingSchemaReady(),true)
      state.liveReady=false;state.releaseReady=false;await c.refresh({external:false});assert.equal(c.active(),false);assert.equal(c.publicationSchemaReady(),false);assert.equal(c.mappingSchemaReady(),true)
      state.dbError=dbErr('08006');await c.refresh({external:false});assert.equal(c.mappingSchemaReady(),false);assert.equal(c.mappingSchemaKnown(),false);assert.equal(c.schemaReason(),'db_error')
    }finally{await c.stop()}
  })
  it('без live нет фоновой сети; явная команда подтверждает ключ, но не включает live', async () => {
    const { c, state } = discovery({ live: false })
    c.start()
    await tick(5)
    assert.deepEqual(state.calls, [])
    await c.refresh()
    assert.deepEqual(state.calls, ['schema'])
    await c.refresh({ external: true })
    assert.equal(c.keyReady(), true)
    assert.equal(c.reason(), 'off')
    assert.equal(c.liveVor(), 'off')
    assert.equal(c.active(), false)
    await c.stop()
  })
  it('ключ не настроен или отвергнут, не читаем даже OpenAPI', async () => {
    const a = discovery({ apiConfigured: false })
    await a.c.refresh()
    assert.equal(a.c.reason(), 'not_configured')
    assert.deepEqual(a.state.calls, ['schema'])
    for (const [code, reason] of [['auth','unauthorized'], ['scope','missing_scope'], ['http','estimat_unavailable']]) {
      const { c, state } = discovery()
      state.capsError = new EstimatError(code, key)
      await c.refresh()
      assert.equal(c.reason(), reason)
      assert.equal(c.active(), false)
      assert.deepEqual(state.calls, ['schema','capabilities'])
      assert.doesNotMatch(JSON.stringify(c.info()), /synthetic/)
      await c.stop()
    }
    await a.c.stop()
  })
  it('нужны именно новые scopes, инженер-сметчик, полный охват и действующий срок', async () => {
    for (const [over, reason] of [
      [{ scopes: ['estimates:read'] }, 'missing_scope'],
      [{ role: 'rp' }, 'wrong_role'],
      [{ projectId }, 'key_narrowed'],
      [{ expiresAt: '2026-12-10T00:00:00Z' }, 'key_expired'],
    ]) {
      const { c, state } = discovery()
      state.caps = caps(over)
      await c.refresh()
      assert.equal(c.reason(), reason)
      assert.equal(c.keyReady(), false)
      assert.deepEqual(state.calls, ['schema','capabilities'])
      await c.stop()
    }
    const { c } = discovery()
    await c.refresh()
    assert.equal(c.active(), true, 'catalog:read прежнему runtime не требуется')
    assert.equal(c.info().role, 'engineer')
    await c.stop()
  })
  it('старый OpenAPI даже с карточкой и items — not_in_api, ключ годится для привязки', async () => {
    const { c, state } = discovery()
    state.caps = caps({ apiVersion: '1.18.0' })
    state.spec = spec({ apiVersion: '1.18.0', operations: ['GET /vors/{}','GET /vors/{}/items'] })
    await c.refresh()
    assert.equal(c.keyReady(), true)
    assert.equal(c.active(), false)
    assert.equal(c.reason(), 'not_in_api')
    assert.equal(c.liveVor(), 'not_in_api')
    await c.stop()
  })
  it('200 → условное чтение 304; смена контракта/версии → без ETag и пересмотр готовности', async () => {
    const { c, state } = discovery()
    await c.refresh()
    assert.equal(c.active(), true)
    assert.equal(c.info().apiVersion, '1.32.0')
    assert.equal(c.info().contractSha256, sha)
    state.spec = spec({ notModified: true, apiVersion: null, operations: null })
    await c.refresh()
    assert.equal(c.active(), true)
    assert.deepEqual(state.calls.at(-1), ['openapi', 'W/"a"'])
    state.caps = caps({ apiVersion: '1.33.0', contractSha256: newSha })
    state.spec = spec({ apiVersion: '1.33.0', contractSha256: newSha, operations: [] })
    await c.refresh()
    assert.deepEqual(state.calls.at(-1), ['openapi', null])
    assert.equal(c.reason(), 'not_in_api')
    await c.stop()
  })
  it('обычное обновление подтверждённой доступности не выключает live; новый отпечаток — немедленно выключает до OpenAPI', async () => {
    const { c, state } = discovery()
    await c.refresh()
    assert.equal(c.active(), true)
    let capReady, specReady, capEntered, specEntered
    state.caps = new Promise((resolve) => { capReady = resolve })
    state.spec = new Promise((resolve) => { specReady = resolve })
    const capStarted = new Promise((resolve) => { capEntered = resolve })
    const specStarted = new Promise((resolve) => { specEntered = resolve })
    state.onCaps = capEntered
    state.onSpec = specEntered
    const refreshing = c.refresh()
    await capStarted
    assert.equal(c.active(), true)
    assert.equal(c.reason(), null)
    capReady(caps())
    await specStarted
    assert.equal(c.active(), true)
    specReady(spec({ notModified: true, apiVersion: null, operations: null }))
    await refreshing
    assert.equal(c.active(), true)
    state.caps = caps({ contractSha256: newSha })
    state.spec = new Promise((resolve) => { specReady = resolve })
    const changedStarted = new Promise((resolve) => { state.onSpec = resolve })
    const changed = c.refresh()
    await changedStarted
    assert.equal(c.active(), false)
    assert.equal(c.liveVor(), 'unknown')
    assert.deepEqual(state.calls.at(-1), ['openapi', null])
    specReady(spec({ contractSha256: newSha }))
    await changed
    assert.equal(c.active(), true)
    await c.stop()
  })
  it('первый 304, несовпадающая/неполная спецификация, сбой проверки после успеха — не готовы', async () => {
    const { c, state } = discovery()
    for (const s of [spec({ notModified: true, operations: null }), spec({ contractSha256: newSha }), spec({ contractSha256: null })]) {
      state.spec = s
      await c.refresh()
      assert.equal(c.active(), false)
      assert.equal(c.liveVor(), 'unknown')
    }
    state.spec = spec()
    await c.refresh()
    assert.equal(c.active(), true)
    state.specError = new EstimatError('http', key)
    await c.refresh()
    assert.equal(c.active(), false)
    assert.equal(c.reason(), 'estimat_unavailable')
    state.capsError = new EstimatError('auth', key)
    await c.refresh()
    assert.equal(c.reason(), 'unauthorized')
    assert.equal(c.keyReady(), false)
    await c.stop()
  })
  it('отказ ключа во время проверки не может быть затёрт прежним ответом capabilities', async () => {
    const { db } = discovery()
    let send, entered
    const pending = new Promise((resolve) => { send = resolve })
    const started = new Promise((resolve) => { entered = resolve })
    const c = createEstimatCapability({ db, config: { live: true }, api: {
      configured: true, capabilities: () => { entered(); return pending },
      openapi: async () => { assert.fail('ответ прежней проверки больше не действителен') },
    } })
    const checking = c.refresh()
    await started
    c.keyFailed(new EstimatError('auth', 'Отказ'))
    send(caps())
    await checking
    assert.equal(c.reason(), 'unauthorized')
    assert.equal(c.active(), false)
    await c.stop()
  })
  it('параллельные проверки объединяются, остановка прерывает запрос и таймер', async () => {
    const { db } = discovery()
    let count = 0
    let entered
    const started = new Promise((resolve) => { entered = resolve })
    const c = createEstimatCapability({ db, config: { live: true }, options: { intervalMs: 5, retryMs: 5 }, api: {
      configured: true,
      capabilities: ({ signal }) => new Promise((_, reject) => {
        count++
        signal.addEventListener('abort', () => reject(new EstimatError('aborted', 'Отменён')), { once: true })
        entered()
      }),
      openapi: async () => { assert.fail('спецификация без подтверждения ключа') },
    } })
    c.start()
    // Первый таймер unref, держим тест живым ожиданием с конечным сроком.
    await Promise.race([started, tick(100).then(() => { if (!count) assert.fail('проверка не стартовала') })])
    const a = c.refresh(), b = c.refresh()
    assert.strictEqual(a, b)
    await c.stop()
    await a
    await tick(15)
    assert.equal(count, 1)
    assert.equal(c.active(), false)
  })
})

const project = (p = projectId, name = 'ЖК Синтетический') => ({ id: p, name, code: p === projectId ? '1001' : '2002', address: null, status: 'active' })
function fakeFetch(state) {
  return async (raw, init) => {
    const url = new URL(raw)
    assert.equal(url.origin, origin)
    assert.equal(init.method, 'GET')
    assert.equal(init.headers.authorization, 'Bearer ' + key)
    const p = url.pathname.slice(ESTIMAT_API_PREFIX.length)
    state.calls.push(['external', p, init.headers['if-none-match'] ?? null])
    if (state.fetchError) {
      return new Response(JSON.stringify({ error: 'api_token_revoked', message: key }), { status: state.fetchError })
    }
    const json = (v, headers = {}) => new Response(JSON.stringify(v), { status: 200, headers })
    if (p === '/capabilities') return json({ data: state.caps || caps() })
    if (p === '/openapi.json') {
      const s = state.spec || spec()
      if (init.headers['if-none-match'] && s.etag === init.headers['if-none-match']) return new Response(null, {
        status: 304, headers: { etag: s.etag, 'x-contract-sha256': s.contractSha256 },
      })
      return json({ info: { version: s.apiVersion }, paths: Object.fromEntries(s.operations.map((op) => {
        const path = op.slice(4).replace('{}', '{vorId}')
        return [path, { get: {} }]
      })) }, { etag: s.etag, 'x-contract-sha256': s.contractSha256 })
    }
    if (p === '/projects') return json({ data: [project(), project(otherProjectId, 'Другой проект')], meta: { nextCursor: null } })
    if (p === '/projects/' + projectId) {
      if (state.projectError) return new Response(JSON.stringify({ error: 'api_token_revoked', message: key }), { status: state.projectError })
      if (state.projectMissing) return new Response(JSON.stringify({ error: 'not_found', message: key }), { status: 404 })
      if (state.beforeProjectReturn) await state.beforeProjectReturn(init)
      return json({ data: project(state.projectMismatch ? otherProjectId : projectId) })
    }
    assert.fail('runtime не должен вызывать ' + p)
  }
}
const makeState = () => ({ calls: [], schemaReady: true, dbAuthorized: true, readOnly: false, bindings: [], writeError: null })
const objects = [{ objectId, objectName: 'Синтетический' }, { objectId: otherObjectId, objectName: 'Другой объект' }]
const binding = (over = {}) => ({
  ...objects[0], projectId, projectCode: '1001', projectName: 'ЖК Синтетический', boundBy: admin,
  boundAt: '2026-12-11T10:00:00Z', updatedAt: '2026-12-11T10:00:00Z', liveEnabled: false, ...over,
})
function fakeDb(state) {
  return {
    read: async (who, fn) => fn({ query: async (sql, values) => {
      if (sql === ESTIMAT_SCHEMA_QUERY) {
        assert.equal(who, null)
        state.calls.push(['schema'])
        return { rows: [{ ready: state.schemaReady, liveReady: state.schemaReady }] }
      }
      state.calls.push(['read', who?.userId, sql])
      assert.equal(sql, 'select osp_private.estimat_admin_state() as r')
      assert.equal(who.userId, admin)
      if (!state.dbAuthorized) throw dbErr('EM403')
      assert.equal(values, undefined)
      return { rows: [{ r: { bindings: state.bindings.map((b) => ({ ...b, unitPrice: 123 })), objects } }] }
    } }),
    write: async (who, fn) => {
      if (state.beforeWriteAcquire) await state.beforeWriteAcquire()
      return fn({ query: async (sql, values) => {
        state.calls.push(['write', who?.userId, sql, values])
        assert.equal(who.userId, admin)
        if (state.writeError) throw state.writeError
        const existing = state.bindings.find((b) => b.objectId === values[0])
        if (sql.includes('estimat_binding_set(')) {
          assert.deepEqual(values, [objectId, projectId, '1001', 'ЖК Синтетический'])
          const b = binding({ liveEnabled: existing?.liveEnabled || false })
          state.bindings = [b]
          return { rows: [{ r: { ...b, changed: !existing, unitPrice: 123 } }] }
        }
        if (sql.includes('estimat_binding_live_set(')) {
          assert.equal(typeof values[1], 'boolean')
          if (!existing) throw dbErr('EM404')
          const changed = existing.liveEnabled !== values[1]
          existing.liveEnabled = values[1]
          return { rows: [{ r: { ...existing, changed } }] }
        }
        assert.match(sql, /estimat_binding_delete/)
        state.bindings = state.bindings.filter((b) => b.objectId !== values[0])
        return { rows: [{ r: { deleted: Boolean(existing) } }] }
      } })
    },
  }
}
const users = new Map([
  [admin, { role: 'admin', is_approved: true }], [employee, { role: 'engineer', is_approved: true }],
  [contractor, { role: 'contractor', counterparty_id: id(9), is_approved: true }],
  [blocked, { role: 'admin', is_approved: true, is_blocked: true }], [unapproved, { role: 'admin', is_approved: false }],
  [adminWithOrg, { role: 'admin', is_approved: true, counterparty_id: id(9) }],
])

async function harness(t, env = envOf(), state = makeState()) {
  const db = fakeDb(state)
  let now = Date.parse('2026-12-11T10:00:00Z')
  const estimat = createEstimatRuntime({ db, config: parseEstimat(env), deps: {
    now: () => now, estimatClient: {
      fetch: fakeFetch(state), retries: 0, maxRateRetries: 0, ...state.clientOptions,
      sleep: async (ms, signal) => {
        if (ms === state.retryDelay && state.onRetrySleep) {
          state.onRetrySleep(signal)
          return sleepAbortable(ms, signal)
        }
        now += ms
      },
    },
  } })
  const app = Fastify({ logger: false })
  installAccess(app, {
    authenticate: async (request, reply) => {
      const uid = request.headers.authorization
      if (!users.has(uid)) { reply.code(401).send({ error: 'Не авторизован' }); return null }
      return { user: { id: uid }, who: { userId: uid, email: 'test@example.invalid' } }
    },
    userStatus: { get: async (uid) => users.get(uid) }, limiters: { estimatAdmin: { take: () => true } }, openRoutes: [],
  })
  registerEstimat(app, { db, isReadOnly: () => state.readOnly, estimat })
  await app.ready()
  t.after(async () => { await estimat.capability.stop(); await app.close() })
  const request = async (method, url, payload, who = admin) => app.inject({
    method, url, ...(payload === undefined ? {} : { payload }), headers: who ? { authorization: who } : {},
  })
  return { request, state, estimat }
}

describe('Runtime: один лимит для всех клиентов', () => {
  it('создание второго клиента делит тот же gate, runtime не открывает старые методы обхода', async () => {
    let now = 0
    const waits = [], state = makeState()
    const e = createEstimatRuntime({ db: fakeDb(state), config: parseEstimat(envOf()), deps: {
      now: () => now, estimatClient: { fetch: fakeFetch(state), sleep: async (ms) => { waits.push(ms); now += ms } },
    } })
    assert.deepEqual(Object.keys(e.api).sort(), ['capabilities','configured','getProject','listProjects','openapi'])
    await e.api.capabilities()
    await e.makeClient({ maxBytes: e.config.contentMaxBytes }).get('/capabilities')
    assert.deepEqual(waits, [Math.ceil(60000 / 45)])
    assert.doesNotMatch(JSON.stringify(e.config), /synthetic|estimat\.example/)
    await e.capability.stop()
  })
})

describe('Административные маршруты привязки: права и формы', () => {
  it('status admin-only, при выключенном live схема и привязки доступны без внешней сети', async (t) => {
    const { request, state } = await harness(t)
    state.bindings = [binding()]
    const res = await request('GET', statusPath)
    assert.equal(res.statusCode, 200)
    const out = res.json()
    assert.deepEqual([out.enabled, out.disabledReason, out.schemaReady, out.liveEnabled, out.inboundRequested, out.liveVor],
      [false, 'off', true, false, false, 'off'])
    assert.deepEqual(out.bindings, [binding()])
    assert.deepEqual(out.objects, objects)
    assert.equal(res.headers['cache-control'], 'private, no-store')
    assert.ok(!state.calls.some((c) => c[0] === 'external'))
    assert.doesNotMatch(res.body, /synthetic|unitPrice/)
    assert.equal(state.calls[1][1], admin)
  })
  it('все пять маршрутов отказывают сотруднику, подрядчику, заблокированному, не одобренному и admin с организацией', async (t) => {
    const { request, state } = await harness(t)
    for (const who of [null, employee, contractor, blocked, unapproved, adminWithOrg]) {
      for (const [m, url, body] of [['GET',statusPath], ['GET',projectsPath], ['PUT',adminPath+'/'+objectId,{ projectId }],
        ['PATCH',adminPath+'/'+objectId+'/live',{ liveEnabled: true }], ['DELETE',adminPath+'/'+objectId,{}]]) {
        assert.equal((await request(m, url, body, who)).statusCode, who ? 403 : 401)
      }
    }
    assert.deepEqual(state.calls, [])
  })
  it('администратор из кэша, отозванный в БД, не вызывает EstiMat и ничего не записывает', async (t) => {
    const { request, state } = await harness(t)
    state.dbAuthorized = false
    for (const [m,url,body] of [['GET',statusPath], ['GET',projectsPath+'?objectId='+objectId], ['PUT',adminPath+'/'+objectId,{ projectId }],
      ['PATCH',adminPath+'/'+objectId+'/live',{ liveEnabled: true }], ['DELETE',adminPath+'/'+objectId,{}]]) {
      const r = await request(m,url,body)
      assert.equal(r.statusCode, 403)
      assert.doesNotMatch(r.body, /synthetic/)
    }
    assert.ok(state.calls.every((c) => c[0] === 'schema' || c[0] === 'read'))
  })
  it('UUID, query и тела zod строгие: посторонние поля не доходят до БД/EstiMat', async (t) => {
    const { request, state } = await harness(t)
    for (const [m,url,body] of [
      ['GET',statusPath+'?x=1'],
      ['GET',projectsPath+'?objectId=не-uuid'],
      ['GET',projectsPath+'?x=1'],
      ['GET',projectsPath+'?q='+'а'.repeat(301)],
      ['PUT',adminPath+'/bad',{ projectId }],
      ['PUT',adminPath+'/'+objectId,{ projectId: 'bad' }],
      ['PUT',adminPath+'/'+objectId,{ projectId, projectName: 'подмена' }],
      ['PATCH',adminPath+'/'+objectId+'/live',{ liveEnabled: 'true' }],
      ['PATCH',adminPath+'/'+objectId+'/live',{ liveEnabled: true, projectId }],
      ['DELETE',adminPath+'/'+objectId,{ projectId }],
      ['DELETE',adminPath+'/'+objectId+'?projectId='+projectId,{}],
      ['DELETE',adminPath+'/'+objectId],
    ]) assert.equal((await request(m,url,body)).statusCode, 400, url)
    assert.deepEqual(state.calls, [])
  })
  it('проекты доступны только по явной админ-команде с ключом; объект сначала проверен в БД', async (t) => {
    const { request, state } = await harness(t)
    assert.equal((await request('GET',projectsPath+'?objectId='+id(99))).statusCode, 404)
    assert.ok(!state.calls.some((c) => c[0] === 'external'))
    state.calls = []
    state.bindings = [binding()]
    const r = await request('GET', projectsPath + '?objectId=' + objectId)
    assert.equal(r.statusCode, 200, r.body)
    assert.deepEqual(r.json().object, { ...objects[0], projectId })
    assert.equal(r.json().projects[0].id, projectId)
    assert.equal(r.json().projects[0].boundObjectId, objectId)
    assert.deepEqual(r.json().projects[0].match, { kind: 'exact', score: 1 })
    assert.deepEqual(state.calls.filter((c) => c[0] === 'external').map((c) => c[1]), ['/capabilities','/openapi.json','/projects'])
    assert.equal(state.calls[1][0], 'read')
    assert.equal(state.calls[1][1], admin)
    const q = await request('GET', projectsPath + '?q=2002')
    assert.deepEqual(q.json().projects.map((p) => p.id), [otherProjectId])
  })
  it('PUT сверяет id проекта и использует только код/подпись источника; флаг PATCH и повтор DELETE без сети', async (t) => {
    const { request, state } = await harness(t)
    const url = adminPath + '/' + objectId
    const r = await request('PUT',url,{ projectId })
    assert.equal(r.statusCode, 200, r.body)
    assert.deepEqual(r.json(), { ...binding(), changed: true })
    assert.deepEqual(state.calls.filter((c) => c[0] === 'external').map((c) => c[1]), ['/capabilities','/openapi.json','/projects/'+projectId])
    assert.ok(state.calls.findIndex((c) => c[0] === 'read') < state.calls.findIndex((c) => c[0] === 'external'))
    assert.deepEqual(state.calls.at(-1).slice(0,2), ['write', admin])
    state.calls = []
    assert.deepEqual((await request('PATCH',url+'/live',{ liveEnabled: true })).json(), { ...binding({ liveEnabled: true }), changed: true })
    assert.deepEqual((await request('PATCH',url+'/live',{ liveEnabled: true })).json(), { ...binding({ liveEnabled: true }), changed: false })
    assert.deepEqual((await request('DELETE',url,{})).json(), { deleted: true })
    assert.deepEqual((await request('DELETE',url,{})).json(), { deleted: false })
    assert.ok(!state.calls.some((c) => c[0] === 'external'))
  })
  it('PUT неизвестного объекта, чужого или недоступного проекта — без записи; сообщение EstiMat не выдаётся', async (t) => {
    const { request, state } = await harness(t)
    const url = adminPath + '/' + objectId
    assert.equal((await request('PUT',adminPath+'/'+id(99),{ projectId })).statusCode, 404)
    assert.ok(!state.calls.some((c) => c[0] === 'external'))
    state.projectMismatch = true
    assert.equal((await request('PUT',url,{ projectId })).statusCode, 502)
    state.projectMismatch = false
    state.projectMissing = true
    const res = await request('PUT',url,{ projectId })
    assert.equal(res.statusCode, 404)
    assert.equal(res.json().code, 'project_not_found')
    assert.doesNotMatch(res.body, /synthetic/)
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
  })
  it('барьер до вызова и повторно перед записью после внешнего ответа', async (t) => {
    const { request, state } = await harness(t)
    const url = adminPath + '/' + objectId
    state.readOnly = true
    for (const [m,u,body] of [['PUT',url,{ projectId }],['PATCH',url+'/live',{ liveEnabled: false }],['DELETE',url,{}]]) {
      const res = await request(m,u,body)
      assert.equal(res.statusCode, 503)
      assert.equal(res.json().code, 'OSP_READONLY')
    }
    assert.deepEqual(state.calls, [])
    state.readOnly = false
    state.beforeProjectReturn = () => { state.readOnly = true }
    assert.equal((await request('PUT',url,{ projectId })).json().code, 'OSP_READONLY')
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
  })
  it('SQL EM403/404/409/422 — безопасные HTTP и коды, без текста БД', async (t) => {
    const { request, state } = await harness(t)
    for (const [num, code] of [[403,'forbidden'],[404,'not_found'],[409,'project_taken'],[422,'invalid']]) {
      state.writeError = dbErr('EM'+num)
      const res = await request('PUT',adminPath+'/'+objectId,{ projectId })
      assert.equal(res.statusCode, num)
      assert.equal(res.json().code, code)
      assert.doesNotMatch(res.body, /synthetic|секретная/)
    }
  })
  it('без новой схемы status disabled, остальные команды 503 без вызовов и записи', async (t) => {
    const { request, state } = await harness(t)
    state.schemaReady = false
    const r = await request('GET',statusPath)
    assert.equal(r.statusCode, 200)
    assert.equal(r.json().disabledReason, 'no_schema')
    assert.equal((await request('GET',projectsPath)).statusCode, 503)
    assert.equal((await request('PUT',adminPath+'/'+objectId,{ projectId })).statusCode, 503)
    assert.ok(state.calls.every((c) => c[0] === 'schema'))
  })
  it('без ключа или при ошибке его настройки — проекты/PUT без сети, отключение и удаление привязки доступны', async (t) => {
    for (const [env, reason, status] of [[{},'not_configured',409], [envOf({ ESTIMAT_TOKEN: 'секрет неверный' }),'config_invalid',503]]) {
      const { request, state } = await harness(t, env)
      state.bindings = [binding({ liveEnabled: true })]
      for (const [m,u,body] of [['GET',projectsPath],['PUT',adminPath+'/'+objectId,{ projectId }]]) {
        const r = await request(m,u,body)
        assert.equal(r.statusCode, status)
        assert.equal(r.json().code, reason)
      }
      assert.equal((await request('PATCH',adminPath+'/'+objectId+'/live',{ liveEnabled: false })).statusCode, 200)
      assert.equal((await request('DELETE',adminPath+'/'+objectId,{})).statusCode, 200)
      assert.ok(!state.calls.some((c) => c[0] === 'external'))
    }
  })
  it('runtime не принимает capabilities без каждого обязательного nullable поля, CLI остаётся совместим', async (t) => {
    for (const field of ['projectId', 'expiresAt']) {
      const state = makeState()
      state.caps = caps()
      delete state.caps[field]
      const { request } = await harness(t, envOf({ ESTIMAT_LIVE: '1' }), state)
      const r = await request('GET', projectsPath)
      assert.equal(r.statusCode, 502, field)
      assert.equal(r.json().code, 'estimat_unavailable')
      assert.deepEqual(state.calls.filter((c) => c[0] === 'external').map((c) => c[1]), ['/capabilities'])
      const st = (await request('GET', statusPath)).json()
      assert.equal(st.enabled, false)
      assert.equal(st.connection.keyReady, false)
      // Прежний адаптер CLI не требует присутствия поля: отдельный режим.
      const legacy = createEstimatApi({ client: { get: async () => ({ data: { data: state.caps } }) } })
      assert.equal((await legacy.capabilities())[field], null)
    }
  })
  it('legacy лимит 200 и новый лимит 50 не конфликтуют: работает реальная админская привязка', async (t) => {
    const { request, estimat } = await harness(t, envOf({
      ESTIMAT_SYNC: '1', ESTIMAT_RATE_PER_MIN: '200', ESTIMAT_LIVE: '1', ESTIMAT_LIVE_RATE_PER_MIN: '50',
    }))
    assert.equal(estimat.config.ratePerMinute, 50)
    assert.deepEqual(estimat.config.configErrors, [])
    assert.equal((await request('PUT',adminPath+'/'+objectId,{ projectId })).statusCode, 200)
    assert.equal((await request('GET',statusPath)).json().enabled, true)
  })
  it('остановка во время getProject: сигнал передан, даже поздний ответ не создаёт SQL-записи', async (t) => {
    const { request, state, estimat } = await harness(t)
    let start, release, requestSignal
    const started = new Promise((resolve) => { start = resolve })
    const wait = new Promise((resolve) => { release = resolve })
    state.beforeProjectReturn = async ({ signal }) => { requestSignal = signal; start(); await wait }
    const pending = request('PUT',adminPath+'/'+objectId,{ projectId })
    await started
    assert.equal(requestSignal.aborted, false)
    await estimat.capability.stop()
    assert.equal(estimat.abortSignal.aborted, true)
    assert.equal(requestSignal.aborted, true)
    release()
    const r = await pending
    assert.equal(r.statusCode, 503)
    assert.equal(r.json().code, 'estimat_stopping')
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
  })
  it('остановка в паузе повтора getProject: отмена, ни повтора запроса, ни записи', async (t) => {
    const state = makeState()
    state.projectError = 503
    state.retryDelay = 60_000
    state.clientOptions = { retries: 1, backoffMs: [state.retryDelay] }
    let sleeping, retrySignal
    const entered = new Promise((resolve) => { sleeping = resolve })
    state.onRetrySleep = (signal) => { retrySignal = signal; sleeping() }
    const { request, estimat } = await harness(t, envOf(), state)
    const pending = request('PUT',adminPath+'/'+objectId,{ projectId })
    await entered
    // Теперь ожидание ограничено и сроком операции метаданных; составной
    // сигнал обязан отмениться тем же lifecycle, а не быть им по ссылке.
    assert.equal(retrySignal.aborted, false)
    await estimat.capability.stop()
    assert.equal(retrySignal.aborted, true)
    const r = await pending
    assert.equal(r.statusCode, 503)
    assert.equal(r.json().code, 'estimat_stopping')
    assert.equal(state.calls.filter((c) => c[0] === 'external' && c[1] === '/projects/'+projectId).length, 1)
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
  })
  it('остановка в ожидании соединения с БД не запускает функцию записи после получения соединения', async (t) => {
    const state = makeState()
    let enter, release
    const started = new Promise((resolve) => { enter = resolve })
    const wait = new Promise((resolve) => { release = resolve })
    state.beforeWriteAcquire = async () => { enter(); await wait }
    const { request, estimat } = await harness(t, envOf(), state)
    const pending = request('PUT',adminPath+'/'+objectId,{ projectId })
    await started
    await estimat.capability.stop()
    release()
    const r = await pending
    assert.equal(r.statusCode, 503)
    assert.equal(r.json().code, 'estimat_stopping')
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
  })
  it('старый API разрешает подготовить привязку, но status не объявляет live готовым', async (t) => {
    const { request, state } = await harness(t, envOf({ ESTIMAT_LIVE: '1', ESTIMAT_INBOUND: '1' }))
    state.caps = caps({ apiVersion: '1.18.0' })
    state.spec = spec({ apiVersion: '1.18.0', operations: [] })
    assert.equal((await request('PUT',adminPath+'/'+objectId,{ projectId })).statusCode, 200)
    const st = (await request('GET',statusPath)).json()
    assert.equal(st.enabled, false)
    assert.equal(st.disabledReason, 'not_in_api')
    assert.equal(st.inboundRequested, true)
    assert.equal(st.connection.apiVersion, '1.18.0')
    assert.equal(st.connection.contractSha256, sha)
  })
  it('ошибка ключа и полномочия после успешной проверки не превращаются в доступ к проектам', async (t) => {
    const { request, state, estimat } = await harness(t, envOf({ ESTIMAT_LIVE: '1' }))
    await estimat.capability.refresh()
    assert.equal((await request('GET',statusPath)).json().enabled, true)
    state.projectError = 401
    const failedPut = await request('PUT',adminPath+'/'+objectId,{ projectId })
    assert.equal(failedPut.statusCode, 502)
    assert.equal(failedPut.json().code, 'unauthorized')
    assert.equal((await request('GET',statusPath)).json().enabled, false)
    assert.ok(!state.calls.some((c) => c[0] === 'write'))
    state.fetchError = 401
    const r = await request('GET',projectsPath)
    assert.equal(r.statusCode, 502)
    assert.equal(r.json().code, 'unauthorized')
    assert.equal((await request('GET',statusPath)).json().enabled, false)
    assert.doesNotMatch(r.body, /synthetic/)
  })
  it('подтверждённый ключ не объявляет live включённым при барьере записи', async t => {
    const { request, state, estimat } = await harness(t, envOf({ ESTIMAT_LIVE: '1' }))
    await estimat.capability.refresh()
    assert.equal((await request('GET',statusPath)).json().enabled,true)
    state.readOnly=true
    const status=(await request('GET',statusPath)).json()
    assert.equal(status.enabled,false)
    assert.equal(status.disabledReason,'read_only')
    assert.equal(status.schemaReady,true)
    assert.equal((await request('GET',projectsPath)).statusCode,200,'явное чтение метаданных администратора разрешено')
  })
})

describe('Подключение к приложению: старый портал и выключенный live', () => {
  it('с собственной базой и шлюзом прежний ESTIMAT_SYNC не запускает сеть или обход', async (t) => {
    const state = makeState(), stub = fakeDb(state)
    const db = {
      read: async (who, run) => run({ query: async (sql, args) => {
        if (sql.includes('public.user_roles')) return { rows: [users.get(admin)] }
        if (sql === ESTIMAT_SCHEMA_QUERY || sql.includes('estimat_admin_state')) {
          return stub.read(who, (tx) => tx.query(sql, args))
        }
        if (sql.includes('api_keys')) throw dbErr('42P01')
        return { rows: [] }
      } }),
      write: async () => { throw dbErr('42P01') }, close: instant, recovery: () => null, stats: () => ({}),
    }
    const config = loadConfig(envOf({ ESTIMAT_SYNC: '1', OSP_DB_URL: 'postgres://fake:fake@localhost/fake',
      OSP_PGRST_URL: 'http://127.0.0.1:9', OSP_PGRST_JWT_SECRET: 'gateway-secret-0123456789-abcdefghij',
      OSP_PGRST_DB_ROLE: 'api_login', SUPABASE_URL: 'https://supabase.example.invalid', SUPABASE_ANON_KEY: 'fake-anon' }))
    const app = buildApp({ config, logger: false, deps: { ...defaultDeps, createDb: () => db,
      createSupabase: () => ({ auth: { getUser: async () => ({ data: { user: { id: admin, email: 'test@example.invalid' } } }) } }),
      estimatClient: { fetch: fakeFetch(state), sleep: instant },
    } })
    t.after(() => app.close())
    await app.ready()
    await tick(10)
    assert.deepEqual(state.calls, [])
    assert.equal(app.estimat.api.configured, true)
    const r = await app.inject({ method: 'GET', url: statusPath, headers: { authorization: 'Bearer fake' } })
    assert.equal(r.statusCode, 200, r.body)
    assert.equal(r.json().disabledReason, 'off')
    assert.equal(r.json().schemaReady, true)
    assert.ok(!state.calls.some((c) => c[0] === 'external'))
  })
  it('app.close отменяет начатое обнаружение до закрытия базы, следующий такт не запускается', async () => {
    let enter, aborted = false, calls = 0, closed = false
    const started = new Promise((resolve) => { enter = resolve })
    const db = {
      read: async (_who, run) => run({ query: async (sql) => {
        if (sql === ESTIMAT_SCHEMA_QUERY) return { rows: [{ ready: true, liveReady: true }] }
        throw dbErr('42P01')
      } }),
      write: async () => { throw dbErr('42P01') },
      close: async () => { assert.equal(aborted, true); closed = true },
      recovery: () => null, stats: () => ({}),
    }
    const config = loadConfig(envOf({ ESTIMAT_LIVE: '1', OSP_DB_URL: 'postgres://fake:fake@localhost/fake',
      OSP_PGRST_URL: 'http://127.0.0.1:9', OSP_PGRST_JWT_SECRET: 'gateway-secret-0123456789-abcdefghij',
      OSP_PGRST_DB_ROLE: 'api_login' }))
    const app = buildApp({ config, logger: false, deps: { ...defaultDeps, createDb: () => db,
      estimatCapability: { options: { intervalMs: 5, retryMs: 5 } },
      estimatClient: { fetch: async (url, { signal }) => {
        assert.ok(url.endsWith('/capabilities'))
        calls++
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => { aborted = true; reject(new Error('Отменён')) }, { once: true })
          enter()
        })
      } },
    } })
    try {
      await app.ready()
      await Promise.race([started, tick(100).then(() => { if (!calls) assert.fail('проверка не стартовала') })])
    } finally {
      await app.close()
    }
    await tick(15)
    assert.equal(closed, true)
    assert.equal(calls, 1)
  })
  it('даже с OSP_DB_URL, но без своего шлюза, и при ESTIMAT_LIVE=1 нет схемы/сети', async (t) => {
    const state = makeState()
    const db = {
      read: async (who, fn) => fn({ query: async (sql) => {
        if (sql.includes('public.user_roles')) return { rows: [users.get(admin)] }
        assert.notEqual(sql, ESTIMAT_SCHEMA_QUERY, 'на старом портале схему не проверяем')
        if (sql.includes('api_keys')) throw dbErr('42P01')
        return { rows: [] }
      } }),
      write: async () => { throw dbErr('42P01') }, close: instant, recovery: () => null, stats: () => ({}),
    }
    const config = loadConfig(envOf({ ESTIMAT_LIVE: '1', OSP_DB_URL: 'postgres://fake:fake@localhost/fake',
      SUPABASE_URL: 'https://supabase.example.invalid', SUPABASE_ANON_KEY: 'fake-anon' }))
    const app = buildApp({ config, logger: false, deps: { ...defaultDeps, createDb: () => db,
      createSupabase: () => ({ auth: { getUser: async () => ({ data: { user: { id: admin, email: 'test@example.invalid' } } }) } }),
      estimatClient: { fetch: fakeFetch(state), sleep: instant },
    } })
    t.after(() => app.close())
    await app.ready()
    const r = await app.inject({ method: 'GET', url: statusPath, headers: { authorization: 'Bearer fake' } })
    assert.equal(r.statusCode, 200, r.body)
    assert.equal(r.json().disabledReason, 'no_db')
    assert.equal(r.json().schemaReady, false)
    const p = await app.inject({ method: 'GET', url: projectsPath, headers: { authorization: 'Bearer fake' } })
    assert.equal(p.statusCode, 503)
    assert.equal(app.estimat.api, null)
    assert.deepEqual(state.calls, [])
  })
})
