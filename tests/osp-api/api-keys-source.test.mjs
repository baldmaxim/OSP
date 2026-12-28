// Ключ API из настроек сервера (RATES_API_KEYS) не оживает, когда проверить его по списку ключей нельзя
// (src/lib/apiKeys.js, режим OSP_API_KEYS_SOURCE):
//   • db (по умолчанию): нет подключения к базе, нет таблицы, база не ответила, ключа ещё нет в списке — исключение (маршрут
//     /api/rates отвечает 503), в том числе у нового процесса (после перезапуска службы) и у ключа, который отозвали;
//   • env — прежнее поведение до миграции 20261111: задаётся только явно.
// Без базы и Docker: подделка подключения (как в db-down.test.mjs).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { startFakeSupabase } from './lib/fakes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const depsOk = ['fastify'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = depsOk ? false : 'нет зависимостей: npm ci --prefix server/osp-api'

const ENV_KEY = 'env-key-0123456789abcdefghijklmnop'
const err = (code) => Object.assign(new Error(`db ${code}`), { code })

// Подключение, которое отвечает на поиск ключа как задано: 'missing' (нет таблицы), 'down' (база не ответила),
// { row } — строка ключа, null — ключа нет.
function fakeDb(state) {
  const run = async (_who, fn) => fn({
    query: async () => {
      if (state.lookup === 'missing') throw err('42P01')
      if (state.lookup === 'down') throw err('57P01')
      return { rows: state.lookup ? [state.lookup] : [], rowCount: state.lookup ? 1 : 0 }
    },
    mark: async () => {},
  })
  return { read: run, write: run }
}
const envRow = (extra = {}) => ({ id: '33333333-3333-4333-8333-333333333333', name: 'Ключ из настроек сервера № 1', scopes: ['kp'], source: 'env', revoked: false, expired: false, ...extra })

describe('ключ API из настроек сервера при сбое проверки', { skip }, () => {
  it('режим db: нет таблицы, сбой базы, нет подключения, ключа нет в списке — исключение (503), а не допуск', async () => {
    const { createApiKeyStore, ApiKeyError } = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    const envEntries = [{ key: ENV_KEY, resources: ['kp', 'supply'] }]
    for (const lookup of ['missing', 'down', null]) {
      // Новый процесс каждый раз: «таблицу уже видели» не помнится — решает только режим.
      const store = createApiKeyStore({ db: fakeDb({ lookup }), envEntries })
      await assert.rejects(store.resolve(ENV_KEY), (e) => e instanceof ApiKeyError || e?.code === '57P01', `поиск: ${lookup}`)
    }
    const noDb = createApiKeyStore({ db: null, envEntries })
    await assert.rejects(noDb.resolve(ENV_KEY), (e) => e instanceof ApiKeyError && e.code === 'OSP_API_KEYS_NO_DB')
    // Отозванный ключ из настроек — отказ при любом ответе базы; действующий — допуск только по строке.
    const revoked = createApiKeyStore({ db: fakeDb({ lookup: envRow({ revoked: true }) }), envEntries })
    assert.deepEqual((await revoked.resolve(ENV_KEY)).ok, false)
    const active = createApiKeyStore({ db: fakeDb({ lookup: envRow() }), envEntries })
    const found = await active.resolve(ENV_KEY)
    assert.equal(found.ok, true)
    assert.deepEqual(found.key.resources, ['kp', 'supply'], 'права ключа из настроек — из строки RATES_API_KEYS')
    // Неизвестный ключ (строки нет и в настройках его нет) — «неверный ключ» (null), не 503.
    const unknown = createApiKeyStore({ db: fakeDb({ lookup: null }), envEntries })
    assert.equal(await unknown.resolve('some-other-key'), null)
  })

  it('режим env (до миграции, только явно): ключ из настроек действует и без базы', async () => {
    const { createApiKeyStore } = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    const envEntries = [{ key: ENV_KEY, resources: ['kp'] }]
    for (const lookup of ['missing', 'down', null]) {
      const store = createApiKeyStore({ db: fakeDb({ lookup }), envEntries, source: 'env' })
      assert.equal((await store.resolve(ENV_KEY)).ok, true, `поиск: ${lookup}`)
    }
    assert.throws(() => createApiKeyStore({ db: null, source: 'other' }), /источник/)
  })

  it('новый ресурс не становится ресурсом расценок или ключом из RATES_API_KEYS', async () => {
    const { createApiKeyStore, isDedicatedEstimatKey, RATE_RESOURCE_CODES, RESOURCE_CODES, COUNTERPARTIES_SCOPES } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const { parseRatesKeys, RESOURCES } = await import(path.join(SERVER, 'src/routes/rates.js'))
    const est = 'osp_est_' + 'E'.repeat(43)
    const oldSimilar = 'osp_est_' + 'R'.repeat(39) // 47 знаков, прежний формат osp_ + 43
    const wholeLegacy = est + ':2026' // суффикс не соответствует грамматике scopes, это весь прежний секрет
    assert.equal(isDedicatedEstimatKey(est), true)
    assert.equal(isDedicatedEstimatKey(oldSimilar), false)
    assert.deepEqual(RESOURCES, RATE_RESOURCE_CODES)
    assert.deepEqual(RESOURCE_CODES, ['kp','supply','larix','estimat','doc_review','tenders','dc_requests','dc_requests_create', ...COUNTERPARTIES_SCOPES])
    assert.deepEqual(COUNTERPARTIES_SCOPES, ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import'])
    const logs = []
    const parsed = parseRatesKeys([est, est + ':kp', 'legacy:estimat', 'legacy:kp+estimat', oldSimilar + ':kp', wholeLegacy, ENV_KEY],
      { error: (...args) => logs.push(args) })
    assert.deepEqual(parsed, [
      { key: oldSimilar, resources: ['kp'] },
      { key: wholeLegacy, resources: ['kp','supply'] },
      { key: ENV_KEY, resources: ['kp','supply'] },
    ])
    assert.ok(!JSON.stringify(logs).includes(est), 'ключа нет в журнале')
    // Даже ошибочная прямая передача envEntries (минуя парсер) не открывает EstiMat.
    const badEnv = [{ key: est, resources: ['kp'] }, { key: ENV_KEY, resources: ['estimat'] }]
    const noDb = createApiKeyStore({ db: null, source: 'env', envEntries: badEnv })
    assert.equal(await noDb.resolve(est), null)
    assert.equal(await noDb.resolve(ENV_KEY), null)
    // Раздел выгрузки заявок — не ресурс расценок: ни разбор строки RATES_API_KEYS, ни список ключей из настроек его не выдают.
    // Запись «ключ:doc_review» не должна молча стать ключом расценок kp+supply (суффикс с «_» не подходил под грамматику прав):
    // она пропускается, в журнале — номер записи без ключа. Прежние записи разбираются как раньше.
    const docsLogs = []
    const docs = parseRatesKeys(['secretA:doc_review', 'secretB:kp+doc_review'], { error: (...args) => docsLogs.push(args) })
    assert.deepEqual(docs, [])
    assert.deepEqual(docsLogs.map(([meta]) => meta), [{ entry: 1 }, { entry: 2 }])
    assert.ok(!JSON.stringify(docsLogs).includes('secret'), 'ключей в журнале нет')
    const mixedLogs = []
    assert.deepEqual(parseRatesKeys(['secretC:Doc_Review+kp', 'secretD:kp', 'secretE', 'old-secret:2026', 'old_secret:some_text'], { error: (...args) => mixedLogs.push(args) }), [
      { key: 'secretD', resources: ['kp'] },
      { key: 'secretE', resources: ['kp', 'supply'] },
      { key: 'old-secret:2026', resources: ['kp', 'supply'] },
      { key: 'old_secret:some_text', resources: ['kp', 'supply'] },
    ])
    assert.deepEqual(mixedLogs.map(([meta]) => meta), [{ entry: 1 }], 'пропущена только запись с отдельным видом ключа')
    // Права «Контрагентов» (суффикс с «_», как у doc_review) тоже не превращают запись в целый «старый секрет» расценок: запись
    // пропускается, в журнале — номер записи без ключа; ключи семейства выдаются только в портале.
    const cpLogs = []
    assert.deepEqual(parseRatesKeys(['secretF:counterparties_read', 'secretG:kp+counterparties_focus_read', 'secretH:counterparties_focus_import+counterparties_read', 'secretI:kp'],
      { error: (...args) => cpLogs.push(args) }), [{ key: 'secretI', resources: ['kp'] }])
    assert.deepEqual(cpLogs.map(([meta]) => meta), [{ entry: 1 }, { entry: 2 }, { entry: 3 }])
    assert.ok(!JSON.stringify(cpLogs).includes('secret'), 'ключей в журнале нет')
    const badCp = createApiKeyStore({ db: null, source: 'env',
      envEntries: [{ key: 'cp-only', resources: ['counterparties_read'] }, { key: 'cp-mixed', resources: ['kp', 'counterparties_focus_read'] }, { key: ENV_KEY, resources: ['kp'] }] })
    assert.equal(await badCp.resolve('cp-only'), null)
    assert.equal(await badCp.resolve('cp-mixed'), null)
    assert.equal((await badCp.resolve(ENV_KEY)).ok, true)
    const badDocs = createApiKeyStore({ db: null, source: 'env',
      envEntries: [{ key: 'docs-only', resources: ['doc_review'] }, { key: 'docs-mixed', resources: ['kp', 'doc_review'] }, { key: ENV_KEY, resources: ['kp'] }] })
    assert.equal(await badDocs.resolve('docs-only'), null)
    assert.equal(await badDocs.resolve('docs-mixed'), null)
    assert.equal((await badDocs.resolve(ENV_KEY)).ok, true)
    const legacy = createApiKeyStore({ db: null, source: 'env', envEntries: parsed })
    assert.equal((await legacy.resolve(oldSimilar)).ok, true)
    assert.equal((await legacy.resolve(wholeLegacy)).ok, true)
    const verifiedRate = createApiKeyStore({ db: fakeDb({ lookup: envRow({ source: 'portal', scopes: ['kp'] }) }), source: 'env' })
    assert.deepEqual((await verifiedRate.resolve(est)).key.resources, ['kp'], 'права существующей строки определяет БД, не префикс')
  })

  it('старая Edge Function и osp-api отвергают точно формат EstiMat; похожие полные ключи расценок остаются', async () => {
    // Node24 исполняет тот же чистый TS-модуль, что импортирует обработчик на Deno.
    // Сеть и запуск Deno в этой проверке не используются.
    const edge = await import('../../supabase/functions/rates-api/keyAccess.ts')
    const { isDedicatedEstimatKey, createApiKeyStore } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const { parseRatesKeys } = await import(path.join(SERVER, 'src/routes/rates.js'))
    const exact = 'osp_est_' + 'X'.repeat(43)
    const variants = [exact, 'osp_est_' + 'Q'.repeat(39), exact + ':2026', exact + 'x', ENV_KEY]
    for (const [i, key] of variants.entries()) {
      assert.equal(edge.isDedicatedEstimatKey(key), isDedicatedEstimatKey(key), 'точная форма совпадает')
      const allowed = i !== 0
      const configured = `  ${key} , другой-синтетический-ключ  `
      const url = new URL('https://example.invalid/rates-api/health')
      assert.equal(edge.checkLegacyRatesKey(configured, new Request(url, { headers: { 'x-api-key': key } }), url), allowed)
      url.searchParams.set('key', key)
      assert.equal(edge.checkLegacyRatesKey(configured, new Request(url), url), allowed)
      const store = createApiKeyStore({ db: null, source: 'env', envEntries: parseRatesKeys([key]) })
      assert.equal(Boolean(await store.resolve(key)), allowed)
    }
    // Edge функция реально вызывает helper до чтения представлений, а не только отдельный тест.
    const entry = fs.readFileSync(path.join(ROOT, 'supabase/functions/rates-api/index.ts'), 'utf8')
    assert.match(entry, /import \{ checkLegacyRatesKey \} from '\.\/keyAccess\.ts'/)
    assert.match(entry, /return checkLegacyRatesKey\(Deno\.env\.get\('RATES_API_KEYS'\) \|\| '', req, url\)/)
    // Заголовок имеет прежний приоритет; зарезервированный ключ не оживает за счёт ?key.
    const url = new URL('https://example.invalid/rates-api/kp?key=' + ENV_KEY)
    assert.equal(edge.checkLegacyRatesKey(ENV_KEY + ',' + exact, new Request(url, { headers: { 'x-api-key': exact } }), url), false)
  })

  it('отказ ключу EstiMat на rates расходует лимит неверных ключей по IP: затем 429 без БД и журнала', async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules/fastify/fastify.js'))
    const { installAccess } = await import(path.join(SERVER, 'src/lib/access.js'))
    const { OPEN_ROUTES } = await import(path.join(SERVER, 'src/open-routes.js'))
    const { createRateLimit } = await import(path.join(SERVER, 'src/lib/limits.js'))
    const { createApiKeyStore } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const { registerRates } = await import(path.join(SERVER, 'src/routes/rates.js'))
    let lookups = 0
    const journal = []
    const db = {
      read: async (who, run) => {
        assert.equal(who, null)
        return run({ query: async (sql) => {
          assert.match(sql, /where key_hash = \$1/)
          lookups++
          return { rows: [envRow({ source: 'portal', scopes: ['estimat'] })] }
        } })
      },
      write: async (who, run) => {
        assert.equal(who, null)
        return run({ query: async (sql, args) => {
          if (sql.includes('insert into osp_private.api_key_calls')) journal.push(args)
          else assert.match(sql, /update osp_private.api_keys set last_used_at/)
          return { rows: [], rowCount: 1 }
        } })
      },
    }
    const store = createApiKeyStore({ db })
    const limiters = { authFail: createRateLimit({ max: 1, windowMs: 60_000 }),
      ratesRate: { take: () => assert.fail('отказ до лимита разрешённых запросов') } }
    const app = Fastify({ logger: false })
    installAccess(app, { authenticate: () => assert.fail('вход сотрудника не нужен'), limiters, openRoutes: OPEN_ROUTES })
    registerRates(app, { config: {}, getServiceClient: () => assert.fail('данные расценок не читаются'), limiters, db, apiKeys: store })
    const call = (url) => app.inject({ method: 'GET', url, headers: { 'x-api-key': 'osp_est_' + 'K'.repeat(43) } })
    try {
      const first = await call('/api/rates/health')
      assert.equal(first.statusCode, 403)
      assert.equal(first.json().code, 'OSP_API_KEY_SCOPE')
      await store.idle()
      assert.equal(lookups, 1)
      assert.equal(journal.length, 1)
      assert.equal(journal[0][6], 'forbidden_resource')
      const second = await call('/api/rates/kp')
      assert.equal(second.statusCode, 429)
      assert.equal(second.headers['retry-after'], '60')
      await store.idle()
      assert.equal(lookups, 1, 'повтор не проверяется в БД')
      assert.equal(journal.length, 1, 'повтор не раздувает журнал')
    } finally {
      await store.idle()
      await app.close()
    }
  })

  it('resolveEstimat: даже при legacy source=env только persisted portal id, точный scope, срок и отзыв', async () => {
    const { createApiKeyStore, ApiKeyError } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const est = 'osp_est_' + 'Z'.repeat(43)
    const envEntries = [{ key: ENV_KEY, resources: ['kp'] }, { key: est, resources: ['estimat'] }]
    for (const lookup of ['missing', 'down']) {
      const s = createApiKeyStore({ db: fakeDb({ lookup }), source: 'env', envEntries })
      await assert.rejects(s.resolveEstimat(est), (e) => e instanceof ApiKeyError || e.code === '57P01')
      await assert.rejects(s.resolveEstimat(ENV_KEY), (e) => e instanceof ApiKeyError || e.code === '57P01')
    }
    await assert.rejects(createApiKeyStore({ db: null, source: 'env', envEntries }).resolveEstimat(est), /Ключи API/)
    assert.equal(await createApiKeyStore({ db: fakeDb({ lookup: null }), source: 'env', envEntries }).resolveEstimat(est), null)
    const valid = envRow({ source: 'portal', scopes: ['estimat'] })
    const store = (lookup) => createApiKeyStore({ db: fakeDb({ lookup }), source: 'env', envEntries })
    assert.equal((await store(valid).resolveEstimat(est)).ok, true)
    assert.equal((await store(valid).resolveEstimat(est)).key.id, valid.id)
    assert.equal((await store(valid).resolveEstimat('synthetic-older-format')).ok, true, 'проверяем запись, не префикс')
    for (const [extra, reason] of [
      [{ source: 'env' },'forbidden_resource'], [{ scopes: ['kp'] },'forbidden_resource'],
      [{ scopes: ['estimat','kp'] },'forbidden_resource'], [{ scopes: ['estimat','estimat'] },'forbidden_resource'],
      [{ revoked: true },'revoked'], [{ expired: true },'expired'],
    ]) assert.equal((await store({ ...valid, ...extra }).resolveEstimat(est)).reason, reason)
    assert.equal(await store({ ...valid, id: null }).resolveEstimat(est), null)
  })

  it('resolveDocReview: даже при source=env только сохранённый ключ портала с одним правом doc_review, срок и отзыв', async () => {
    const { createApiKeyStore, ApiKeyError } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const secret = 'osp_' + 'D'.repeat(43)
    const envEntries = [{ key: ENV_KEY, resources: ['kp'] }, { key: secret, resources: ['doc_review'] }]
    for (const lookup of ['missing', 'down']) {
      const s = createApiKeyStore({ db: fakeDb({ lookup }), source: 'env', envEntries })
      await assert.rejects(s.resolveDocReview(secret), (e) => e instanceof ApiKeyError || e.code === '57P01')
      await assert.rejects(s.resolveDocReview(ENV_KEY), (e) => e instanceof ApiKeyError || e.code === '57P01')
    }
    await assert.rejects(createApiKeyStore({ db: null, source: 'env', envEntries }).resolveDocReview(secret), /Ключи API/)
    assert.equal(await createApiKeyStore({ db: fakeDb({ lookup: null }), source: 'env', envEntries }).resolveDocReview(secret), null)
    const valid = envRow({ source: 'portal', scopes: ['doc_review'] })
    const store = (lookup) => createApiKeyStore({ db: fakeDb({ lookup }), source: 'env', envEntries })
    const ok = await store(valid).resolveDocReview(secret)
    assert.deepEqual([ok.ok, ok.key.id, ok.key.resources], [true, valid.id, ['doc_review']])
    assert.equal((await store(valid).resolveDocReview('osp_est_' + 'D'.repeat(43))).ok, true, 'проверяем запись, не префикс')
    for (const [extra, reason] of [
      [{ source: 'env' }, 'forbidden_resource'], [{ scopes: ['kp'] }, 'forbidden_resource'], [{ scopes: ['estimat'] }, 'forbidden_resource'],
      [{ scopes: ['doc_review', 'kp'] }, 'forbidden_resource'], [{ scopes: ['doc_review', 'doc_review'] }, 'forbidden_resource'],
      [{ revoked: true }, 'revoked'], [{ expired: true }, 'expired'],
    ]) assert.equal((await store({ ...valid, ...extra }).resolveDocReview(secret)).reason, reason, JSON.stringify(extra))
    assert.equal(await store({ ...valid, id: null }).resolveDocReview(secret), null)
    // Ключ EstiMat и ключ выгрузки друг другу не подходят.
    assert.equal((await store(valid).resolveEstimat(secret)).reason, 'forbidden_resource')
    assert.equal((await store(envRow({ source: 'portal', scopes: ['estimat'] })).resolveDocReview(secret)).reason, 'forbidden_resource')
  })

  it('ключ выгрузки заявок на /api/rates/*: 403 OSP_API_KEY_SCOPE, лимит неверных ключей расходуется, данные и журнал — как у EstiMat', async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules/fastify/fastify.js'))
    const { installAccess } = await import(path.join(SERVER, 'src/lib/access.js'))
    const { OPEN_ROUTES } = await import(path.join(SERVER, 'src/open-routes.js'))
    const { createRateLimit } = await import(path.join(SERVER, 'src/lib/limits.js'))
    const { createApiKeyStore } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const { registerRates } = await import(path.join(SERVER, 'src/routes/rates.js'))
    let lookups = 0
    const journal = []
    const db = {
      read: async (who, run) => run({ query: async () => { lookups++; return { rows: [envRow({ source: 'portal', scopes: ['doc_review'] })] } } }),
      write: async (who, run) => run({ query: async (sql, args) => {
        if (sql.includes('insert into osp_private.api_key_calls')) journal.push(args)
        return { rows: [], rowCount: 1 }
      } }),
    }
    const store = createApiKeyStore({ db })
    const limiters = { authFail: createRateLimit({ max: 1, windowMs: 60_000 }),
      ratesRate: { take: () => assert.fail('отказ до лимита разрешённых запросов') } }
    const app = Fastify({ logger: false })
    installAccess(app, { authenticate: () => assert.fail('вход сотрудника не нужен'), limiters, openRoutes: OPEN_ROUTES })
    registerRates(app, { config: {}, getServiceClient: () => assert.fail('данные расценок не читаются'), limiters, db, apiKeys: store })
    const call = (url) => app.inject({ method: 'GET', url, headers: { 'x-api-key': 'osp_' + 'K'.repeat(43) } })
    try {
      const first = await call('/api/rates/health')
      assert.equal(first.statusCode, 403)
      assert.equal(first.json().code, 'OSP_API_KEY_SCOPE')
      assert.match(first.json().error, /выгрузки заявок на проверку ДП\/ДС не предназначен для API расценок/)
      await store.idle()
      assert.equal(lookups, 1)
      assert.equal(journal.length, 1)
      assert.equal(journal[0][6], 'forbidden_resource')
      const second = await call('/api/rates/doc_review')
      assert.equal(second.statusCode, 429)
      assert.equal(second.headers['retry-after'], '60')
      await store.idle()
      assert.equal(lookups, 1, 'повтор не проверяется в БД')
      assert.equal(journal.length, 1, 'повтор не раздувает журнал')
    } finally {
      await store.idle()
      await app.close()
    }
  })

  it('store до обращения к БД также отвергает смешанный или дублированный scope', async () => {
    const { createApiKeyStore } = await import(path.join(SERVER, 'src/lib/apiKeys.js'))
    const store = createApiKeyStore({ db: null })
    for (const scopes of [['kp','estimat'], ['estimat','estimat'], [], ['unknown'], ['kp','doc_review'], ['doc_review','estimat'], ['doc_review','doc_review']]) {
      await assert.rejects(store.issue({ scopes }), (err) => err.status === 400 && err.code === 'OSP_API_KEY_SCOPES')
      await assert.rejects(store.update('synthetic', { scopes }), (err) => err.status === 400 && err.code === 'OSP_API_KEY_SCOPES')
    }
  })

  it('маршрут /api/rates: база не ответила — 503 и запрос не идёт дальше; режим по умолчанию — db', async () => {
    const { buildApp } = await import(path.join(SERVER, 'src', 'app.js'))
    const supa = await startFakeSupabase({ users: {}, roles: {} })
    const app = buildApp({
      logger: false,
      config: {
        host: '127.0.0.1', port: 0, supabaseUrl: supa.url, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: projectKey('service_role'),
        supabaseJwtSecret: SECRET, s3: {}, anthropicApiKey: '', ratesApiKeys: [`${ENV_KEY}:kp`], required: ['supabase'],
        db: { url: 'postgres://api_login:x@127.0.0.1:1/db', poolMax: 1 },
      },
      deps: { createDb: () => ({ ...fakeDb({ lookup: 'down' }), recovery: () => null, stats: () => ({}), close: async () => {} }) },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/api/rates/kp?limit=1', headers: { 'x-api-key': ENV_KEY } })
      assert.equal(res.statusCode, 503, res.body)
    } finally {
      await app.close()
      await supa.close()
    }
  })
})

// Журнал вызовов в админке (src/utils/apiKeys.js) подписывает каждый вызов выгрузки заявок (DOC_REVIEW_CALLS) и каждую причину, которую
// пишут маршруты выгрузки (routes/docReview.js, lib/docReviewGuard.js): новый вызов или причина без подписи показались бы кодом.
describe('подписи вызовов и причин выгрузки заявок в журнале вызовов', () => {
  it('каждый вызов doc_review:* и каждая причина маршрутов выгрузки имеют подпись', async () => {
    const { DOC_REVIEW_CALLS, callResource } = await import(path.join(ROOT, 'server', 'osp-api', 'src', 'lib', 'docReviewGuard.js'))
    const { CALL_RESOURCES, CALL_REASONS } = await import(path.join(ROOT, 'src', 'utils', 'apiKeys.js'))
    assert.ok(DOC_REVIEW_CALLS.includes('processing_put') && DOC_REVIEW_CALLS.includes('processing_get') && DOC_REVIEW_CALLS.includes('processing_list'))
    for (const call of DOC_REVIEW_CALLS) assert.ok(CALL_RESOURCES[callResource(call)], `нет подписи вызова ${callResource(call)}`)
    const code = ['routes/docReview.js', 'lib/docReviewGuard.js'].map((f) => fs.readFileSync(path.join(ROOT, 'server', 'osp-api', 'src', f), 'utf8')).join('\n')
    const reasons = new Set([...code.matchAll(/reason: '([a-z_]+)'/g)].map((m) => m[1]))
    for (const r of ['bad_param', 'not_found', 'read_only', 'schema_missing', 'key_changed', 'processing_conflict', 'processing_stale']) {
      assert.ok(reasons.has(r), `маршруты выгрузки пишут причину ${r}`)
    }
    for (const r of reasons) assert.ok(CALL_REASONS[r], `нет подписи причины ${r}`)
  })
})
