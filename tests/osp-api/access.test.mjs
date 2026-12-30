// Права на маршрутах osp-api (server/osp-api/src/lib/access.js).
//   • закрыто по умолчанию: маршрут без объявленных прав не регистрируется;
//   • открытые адреса — только из утверждённого списка; новый открытый адрес валит набор;
//   • снимок «маршрут → права» и замер «кто → маршрут → код ответа» лежат в репозитории
//     (tests/osp-api/baseline): любое расширение доступа видно строкой в diff;
//   • тело запроса — по схеме: лишние поля до обработчика не доходят.
// Новый эталон после намеренного изменения: UPDATE_BASELINE=1 npm run test:api.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeSupabase, startFakeS3 } from './lib/fakes.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const BASELINE = path.join(HERE, 'baseline')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const UPDATE = process.env.UPDATE_BASELINE === '1'

// Классы пользователей — как в tests/db: по одному представителю.
const U = {
  employee: { token: 'tok-emp', id: '11111111-1111-4111-8111-111111111111' },
  admin: { token: 'tok-admin', id: '22222222-2222-4222-8222-222222222222' },
  unapproved: { token: 'tok-unapproved', id: '33333333-3333-4333-8333-333333333333' },
  contractor: { token: 'tok-contractor', id: '44444444-4444-4444-8444-444444444444' },
  contractor_noorg: { token: 'tok-cnoorg', id: '55555555-5555-4555-8555-555555555555' },
  no_user_roles: { token: 'tok-norole', id: '66666666-6666-4666-8666-666666666666' },
  blocked: { token: 'tok-blocked', id: '88888888-8888-4888-8888-888888888888' },
}
const roles = {
  [U.employee.id]: { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Инженер' },
  [U.admin.id]: { role: 'admin', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Админ' },
  [U.unapproved.id]: { role: 'engineer', counterparty_id: null, is_approved: false },
  [U.contractor.id]: { role: 'contractor', counterparty_id: 'cp-1', is_approved: true },
  [U.contractor_noorg.id]: { role: 'contractor', counterparty_id: null, is_approved: true },
  [U.blocked.id]: { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: true },
}

function compareWithBaseline(name, actual) {
  const file = path.join(BASELINE, name)
  const text = JSON.stringify(actual, null, 2) + '\n'
  if (UPDATE) {
    fs.mkdirSync(BASELINE, { recursive: true })
    fs.writeFileSync(file, text)
    return
  }
  assert.ok(fs.existsSync(file), `нет эталона ${name}: UPDATE_BASELINE=1 npm run test:api`)
  assert.deepEqual(actual, JSON.parse(fs.readFileSync(file, 'utf8')),
    `права изменились против эталона ${name}. Если так задумано — UPDATE_BASELINE=1 npm run test:api и коммит эталона`)
}

describe('osp-api: права объявлены на маршруте, закрыто по умолчанию', { skip }, () => {
  let buildApp
  let access
  let installAccess
  let OPEN_ROUTES
  let z
  let supa
  let s3
  let app
  let newPortalApp

  before(async () => {
    const { buildApp: build, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    buildApp = build
    ;({ access, installAccess } = await import(path.join(SERVER, 'src', 'lib', 'access.js')))
    ;({ OPEN_ROUTES } = await import(path.join(SERVER, 'src', 'open-routes.js')))
    ;({ z } = await import(path.join(SERVER, 'node_modules', 'zod', 'index.js')))
    supa = await startFakeSupabase({
      users: Object.fromEntries(Object.values(U).map((u) => [u.token, { id: u.id }])),
      roles, docs: {}, can: { [U.admin.id]: 'all' }, myContracts: {}, owners: {},
      views: { kp_rates_registry: [], supply_rates_registry: [] }, viewTotal: 0,
    })
    s3 = await startFakeS3()
    const baseConfig = {
        host: '127.0.0.1', port: 0, supabaseUrl: supa.url, supabaseAnonKey: 'anon-test-key', supabaseServiceKey: 'service-test-key',
        s3: { endpoint: s3.url, region: 'ru-central-1', bucket: 'osp', accessKeyId: 'AKIDTEST', secretAccessKey: 'secret-test' },
        anthropicApiKey: 'anthropic-test-key', ratesApiKeys: ['rk-one'], security: { apiKeysSource: 'env' },
        docCheckAi: { enabled: true },
    }
    app = buildApp({ logger: false, config: baseConfig })
    // Новый портал регистрирует два утверждённых межсистемных адреса, даже
    // выключенных флагом. На старом Supabase адресов вообще нет.
    const fakeDb = { read: async (_who, fn) => fn({ query: async () => ({ rows: [] }) }),
      write: async () => { throw Object.assign(new Error('Нет схемы'), { code: '42P01' }) },
      close: async () => {}, recovery: () => null, stats: () => ({}) }
    newPortalApp = buildApp({ logger: false, config: { ...baseConfig,
      db: { url: 'postgres://fake:fake@localhost/fake', poolMax: 2 },
      dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login' },
      webGate: { enabled: true, token: 'synthetic-web-gate' },
      estimat: { live: false, inbound: false, timers: false },
      // Выгрузка заявок ДП/ДС включена (OSP_DOC_REVIEW=1), ключей в фальшивой базе нет: замер ответов на ключ и его отсутствие.
      docReview: { enabled: true },
      // «ИИ-анализ» включён (OSP_DOC_CHECK_AI=1) на обоих приложениях: выключенный отвечает 503 до проверки прав, и замерять было бы нечего.
      docCheckAi: { enabled: true },
    }, deps: { ...defaultDeps, createDb: () => fakeDb } })
  })
  after(async () => {
    await app?.close()
    await newPortalApp?.close()
    await supa?.close()
    await s3?.close()
  })

  it('маршрут без объявленных прав не регистрируется; открытый не из списка — тоже', () => {
    const handler = async () => ({ ok: true })
    assert.throws(() => app.get('/api/new', handler), /не объявлены права — закрыто по умолчанию/)
    assert.throws(() => app.route({ method: 'POST', url: '/api/new', config: {}, handler }), /не объявлены права/)
    assert.throws(() => app.route({ method: 'GET', url: '/api/new-open', config: { access: access.open('так удобнее') }, handler }),
      /открыт без входа, но его нет в утверждённом списке/)
    // Адрес из списка, но другого вида (ключ вместо «без входа») — тоже отказ.
    assert.throws(() => app.route({ method: 'GET', url: '/api/rates', config: { access: access.open('без ключа') }, handler }),
      /нет в утверждённом списке/)
    // HEAD, который создаёт сам Fastify, идёт за GET; HEAD со своим обработчиком (exposeHeadRoute: false) — отдельный маршрут и требует
    // своей записи в списке: запись GET его не покрывает (так у GET и HEAD /api/doc-review/v1/files/:id — две строки снимка).
    assert.throws(() => app.route({ method: 'HEAD', url: '/api/rates', exposeHeadRoute: false, config: { access: access.apiKey({ reason: 'так удобнее', check: async () => true }) }, handler }),
      /нет в утверждённом списке/)
    assert.throws(() => app.route({ method: 'GET', url: '/api/x', config: { access: access.user({ require: 'кто угодно' }) }, handler }),
      /неизвестное требование к учётке/)
    assert.throws(() => app.route({ method: 'GET', url: '/api/y', config: { access: access.user({ require: 'employee' }), body: {} }, handler }),
      /схема тела — не схема zod/)
    assert.ok(!app.accessTable.some((r) => r.url.startsWith('/api/new') || r.url === '/api/x' || r.url === '/api/y'), 'отказанные маршруты в таблицу не попали')
  })

  it('снимок «маршрут → права»: новый маршрут, новое открытое право или новое поле тела видны в diff', async () => {
    await app.ready() // шлюз данных регистрируется со своим разбором тела — виден после запуска
    await newPortalApp.ready()
    const conditional = newPortalApp.accessTable.filter(r => OPEN_ROUTES.some(o => o.newPortalOnly && o.method === r.method && o.url === r.url))
    // Два адреса EstiMat и шесть внешнего API «Контрагенты» (четыре чтения, POST и GET загрузки выгрузки) — только на новом портале (OPEN_ROUTES.newPortalOnly).
    assert.equal(conditional.length, 8)
    assert.equal(OPEN_ROUTES.filter(o => o.newPortalOnly && o.url.startsWith('/api/counterparties/v1')).length, 6)
    assert.equal(app.accessTable.filter(r => r.url.startsWith('/api/counterparties/')).length, 0, 'на прежнем портале адресов «Контрагентов» нет')
    const table = [...app.accessTable, ...conditional].sort((a, b) => `${a.url} ${a.method}`.localeCompare(`${b.url} ${b.method}`))
    compareWithBaseline('routes.json', table)
    // Утверждённый список и зарегистрированные открытые маршруты совпадают в обе стороны.
    const open = table.filter((r) => r.kind !== 'user').map((r) => `${r.method} ${r.url} ${r.kind}`).sort()
    assert.deepEqual(open, OPEN_ROUTES.map((r) => `${r.method} ${r.url} ${r.kind}`).sort())
    assert.deepEqual(app.accessTable.filter(r => r.kind !== 'user').map(r => `${r.method} ${r.url} ${r.kind}`).sort(),
      OPEN_ROUTES.filter(r => !r.newPortalOnly).map(r => `${r.method} ${r.url} ${r.kind}`).sort())
    for (const r of OPEN_ROUTES) assert.ok(r.reason && r.reason.length > 20, `у открытого маршрута нет обоснования: ${r.method} ${r.url}`)
    // Шлюз данных передаёт запрос в PostgREST как есть: схемы тела у него нет, зато есть список
    // разрешённого (allow.json) и правила по строкам в базе — принятое исключение, docs/API_RULES.md.
    // Второе исключение — приём выгрузки XLSX (POST /api/counterparties/v1/imports): тело — бинарный файл, не JSON; ключ, флаг, граница выпуска, бюджет памяти и
    // заголовки проверяются до чтения тела (routes/counterpartiesImports.js, tests/osp-api/counterparties-imports.test.mjs), содержимое — воркером.
    // Третье — тот же приём от сотрудника портала (POST /api/counterparty-focus/imports): сессия, защита запроса, право и переключатели — до чтения тела
    // (режим access.user({ preBody: true }), routes/counterpartyFocus.js, tests/osp-api/counterparty-focus-routes.test.mjs).
    const BINARY_BODY = ['/api/db/*', '/api/counterparties/v1/imports', '/api/counterparty-focus/imports']
    for (const r of table.filter((x) => x.method === 'POST' && !BINARY_BODY.includes(x.url))) assert.ok(Array.isArray(r.body), `у ${r.url} нет схемы тела`)
    assert.equal(table.find((x) => x.method === 'POST' && x.url === '/api/counterparties/v1/imports').body, null, 'схемы тела у приёма выгрузки нет: тело бинарное')
    // «Контур.Фокус» портала: пять маршрутов сотрудника есть всегда (и на прежнем портале — тогда 503), открытых среди них нет; режим «проверка до тела» объявил только приём.
    const focusRoutes = table.filter((x) => x.url.startsWith('/api/counterparty-focus/'))
    assert.deepEqual(focusRoutes.map((x) => `${x.method} ${x.url}`).sort(), [
      'GET /api/counterparty-focus/cards', 'GET /api/counterparty-focus/cards/:id', 'GET /api/counterparty-focus/imports', 'GET /api/counterparty-focus/imports/:jobId', 'POST /api/counterparty-focus/imports'])
    assert.ok(focusRoutes.every((x) => x.kind === 'user' && x.require === 'employee'), 'только вошедший сотрудник')
    assert.deepEqual(focusRoutes.filter((x) => x.preBody).map((x) => `${x.method} ${x.url}`), ['POST /api/counterparty-focus/imports'])
    assert.equal(focusRoutes.find((x) => x.method === 'POST').body, null, 'схемы тела у приёма файла нет: тело бинарное')
    // Второй приём байтов сотрудника — «.md» к PDF заявки (routes/docCheckMd.js).
    assert.deepEqual(table.filter((x) => !x.url.startsWith('/api/counterparty-focus/') && 'preBody' in x).map((x) => `${x.method} ${x.url}`),
      ['PUT /api/doc-check-md/files/:sourceId'], 'режим preBody — только у приёма файла')
  })

  it('замер «кто → маршрут → код ответа»: каждый класс пользователей на каждом маршруте, включая запрос без входа', async () => {
    await app.ready()
    const who = {
      'без токена': {},
      'неверный токен': { authorization: 'Bearer tok-unknown' },
      ...Object.fromEntries(Object.entries(U).map(([name, u]) => [name, { authorization: `Bearer ${u.token}` }])),
    }
    // Запросы — без полезной нагрузки: пропущенный правами получает 400 «не хватает полей», отказ — 401 / 403.
    const requests = {
      'POST /api/fn/ai-assist clause_suggest': { method: 'POST', url: '/api/fn/ai-assist', payload: { action: 'clause_suggest' } },
      'POST /api/fn/s3-presign upload': { method: 'POST', url: '/api/fn/s3-presign', payload: { action: 'upload' } },
      'POST /api/fn/s3-presign confirm': { method: 'POST', url: '/api/fn/s3-presign', payload: { action: 'confirm' } },
      'POST /api/fn/s3-presign download': { method: 'POST', url: '/api/fn/s3-presign', payload: { action: 'download' } },
      'POST /api/fn/s3-presign delete': { method: 'POST', url: '/api/fn/s3-presign', payload: { action: 'delete' } },
      'POST /api/fn/bid-vor-file': { method: 'POST', url: '/api/fn/bid-vor-file', payload: {} },
      'POST /api/fn/bid-supply-doc': { method: 'POST', url: '/api/fn/bid-supply-doc', payload: {} },
      'POST /api/fn/bid-contract-template': { method: 'POST', url: '/api/fn/bid-contract-template', payload: {} },
      'POST /api/fn/bid-file': { method: 'POST', url: '/api/fn/bid-file', payload: {} },
      'POST /api/admin/bid-file': { method: 'POST', url: '/api/admin/bid-file', payload: {} },
      'POST /api/fn/cover-upload': { method: 'POST', url: '/api/fn/cover-upload', payload: {} },
      'GET /api/health': { method: 'GET', url: '/api/health' },
      // Свой вход — здесь режим supabase: вход и учётки в Supabase Auth, маршруты своего входа отвечают 404 (кроме
      // config и me). Права своего входа в режимах both и own — tests/osp-api/own-auth.test.mjs.
      'GET /api/auth/config': { method: 'GET', url: '/api/auth/config' },
      'GET /api/auth/me': { method: 'GET', url: '/api/auth/me' },
      'POST /api/auth/login': { method: 'POST', url: '/api/auth/login', payload: {} },
      'POST /api/auth/logout': { method: 'POST', url: '/api/auth/logout', payload: {} },
      'POST /api/auth/password': { method: 'POST', url: '/api/auth/password', payload: {} },
      'POST /api/auth/admin/users': { method: 'POST', url: '/api/auth/admin/users', payload: {} },
      'POST /api/auth/admin/reset-password': { method: 'POST', url: '/api/auth/admin/reset-password', payload: {} },
      // Регистрация подрядчика — здесь режим supabase, она закрыта: адрес отвечает 404, а тело не по схеме — 400 раньше
      // обработчика. Работа и права на настоящей базе — tests/osp-api/contractor-signup.test.mjs.
      'GET /api/auth/register/challenge': { method: 'GET', url: '/api/auth/register/challenge' },
      'POST /api/auth/register': { method: 'POST', url: '/api/auth/register', payload: {} },
      'POST /api/auth/register/preview': { method: 'POST', url: '/api/auth/register/preview', payload: { token: 'a'.repeat(43), kind: 'confirm' } },
      'POST /api/auth/register/confirm': { method: 'POST', url: '/api/auth/register/confirm', payload: { token: 'a'.repeat(43), password: 'x' } },
      'POST /api/auth/register/claim': { method: 'POST', url: '/api/auth/register/claim', payload: { token: 'a'.repeat(43), decision: 'approve' } },
      'POST /api/auth/password/forgot': { method: 'POST', url: '/api/auth/password/forgot', payload: {} },
      'POST /api/auth/password/reset': { method: 'POST', url: '/api/auth/password/reset', payload: { token: 'a'.repeat(43), newPassword: 'x' } },
      'GET /api/admin/contractor-signups': { method: 'GET', url: '/api/admin/contractor-signups' },
      'POST /api/admin/contractor-signups/:id/decision': { method: 'POST', url: '/api/admin/contractor-signups/0f0e0d0c-0b0a-4908-8706-050403020100/decision', payload: { decision: 'approve' } },
      // Следующий номер договора подряда — только сотрудник; своей базы здесь нет — 503 после проверки прав. Работа — tests/osp-api/contract-numbers.test.mjs.
      'GET /api/contract-numbers/next': { method: 'GET', url: '/api/contract-numbers/next?object_id=0f0e0d0c-0b0a-4908-8706-050403020100' },
      // Ключи API — только администратор. Здесь своей базы нет: пропущенный правами получает 503 (ключи хранятся в
      // ней) или 400 (тело не по схеме). Работа на настоящей базе — tests/osp-api/api-keys.test.mjs.
      'GET /api/admin/api-keys': { method: 'GET', url: '/api/admin/api-keys' },
      'POST /api/admin/api-keys': { method: 'POST', url: '/api/admin/api-keys', payload: {} },
      'POST /api/admin/api-keys/:id': { method: 'POST', url: '/api/admin/api-keys/0f0e0d0c-0b0a-4908-8706-050403020100', payload: {} },
      'POST /api/admin/api-keys/:id/revoke': { method: 'POST', url: '/api/admin/api-keys/0f0e0d0c-0b0a-4908-8706-050403020100/revoke', payload: {} },
      'POST /api/admin/api-keys/:id/delete': { method: 'POST', url: '/api/admin/api-keys/0f0e0d0c-0b0a-4908-8706-050403020100/delete', payload: {} },
      'GET /api/admin/api-keys/calls': { method: 'GET', url: '/api/admin/api-keys/calls' },
      'GET /api/ready через nginx': { method: 'GET', url: '/api/ready', headers: { 'x-forwarded-for': '203.0.113.7' } },
      // Вход через СУ-10 и заявки на доступ — здесь режим supabase: адреса отвечают 404 (у администраторских — после проверки
      // прав). Работа и права в режиме keycloak — tests/osp-api/keycloak.test.mjs.
      'GET /api/auth/oidc/login': { method: 'GET', url: '/api/auth/oidc/login' },
      'GET /api/auth/oidc/callback': { method: 'GET', url: '/api/auth/oidc/callback?code=x&state=y' },
      'GET /api/admin/identity-requests': { method: 'GET', url: '/api/admin/identity-requests' },
      'POST /api/admin/identity-requests/sync': { method: 'POST', url: '/api/admin/identity-requests/sync', payload: {} },
      'POST /api/admin/identity-requests/:id/create-user': { method: 'POST', url: '/api/admin/identity-requests/0f0e0d0c-0b0a-4908-8706-050403020100/create-user', payload: { role: 'engineer' } },
      'POST /api/admin/identity-requests/:id/link': { method: 'POST', url: '/api/admin/identity-requests/0f0e0d0c-0b0a-4908-8706-050403020100/link', payload: { userId: '0f0e0d0c-0b0a-4908-8706-050403020100' } },
      'POST /api/admin/identity-requests/:id/reject': { method: 'POST', url: '/api/admin/identity-requests/0f0e0d0c-0b0a-4908-8706-050403020100/reject', payload: {} },
      'POST /api/admin/identity-requests/:id/reopen': { method: 'POST', url: '/api/admin/identity-requests/0f0e0d0c-0b0a-4908-8706-050403020100/reopen', payload: {} },
      'GET /api/admin/identities': { method: 'GET', url: '/api/admin/identities' },
      'DELETE /api/admin/users/:id/identity': { method: 'DELETE', url: '/api/admin/users/0f0e0d0c-0b0a-4908-8706-050403020100/identity', payload: {} },
      // Организации СУ-10 (src/routes/orgAdmin.js): в режиме supabase — 404 после проверки прав.
      'GET /api/admin/su10-orgs': { method: 'GET', url: '/api/admin/su10-orgs' },
      'POST /api/admin/su10-orgs/refresh': { method: 'POST', url: '/api/admin/su10-orgs/refresh', payload: {} },
      'GET /api/admin/su10-orgs/:id/candidates': { method: 'GET', url: '/api/admin/su10-orgs/0f0e0d0c-0b0a-4908-8706-050403020100/candidates' },
      'POST /api/admin/su10-orgs/:id/link': { method: 'POST', url: '/api/admin/su10-orgs/0f0e0d0c-0b0a-4908-8706-050403020100/link', payload: { counterpartyId: '0f0e0d0c-0b0a-4908-8706-050403020100' } },
      'DELETE /api/admin/su10-orgs/:id/link': { method: 'DELETE', url: '/api/admin/su10-orgs/0f0e0d0c-0b0a-4908-8706-050403020100/link', payload: {} },
      'POST /api/admin/su10-orgs/:id/create-counterparty': { method: 'POST', url: '/api/admin/su10-orgs/0f0e0d0c-0b0a-4908-8706-050403020100/create-counterparty', payload: {} },
      'GET /api/admin/counterparties/:id/su10-org': { method: 'GET', url: '/api/admin/counterparties/0f0e0d0c-0b0a-4908-8706-050403020100/su10-org' },
      'POST /api/admin/su10-org-exceptions': { method: 'POST', url: '/api/admin/su10-org-exceptions', payload: { subject: '0f0e0d0c-0b0a-4908-8706-050403020100', reason: 'проверка' } },
      'DELETE /api/admin/su10-org-exceptions/:subject': { method: 'DELETE', url: '/api/admin/su10-org-exceptions/0f0e0d0c-0b0a-4908-8706-050403020100', payload: {} },
      // Живые ВОР EstiMat: все пять маршрутов — только администратор; без своего шлюза status выключен,
      // остальные команды 503 после проверки прав. Подключение и запись в Э4а — estimat-runtime.test.mjs.
      'GET /api/estimat/status': { method: 'GET', url: '/api/estimat/status' },
      'GET /api/estimat/admin/projects': { method: 'GET', url: '/api/estimat/admin/projects' },
      'PUT /api/estimat/admin/bindings/:objectId': { method: 'PUT', url: '/api/estimat/admin/bindings/0f0e0d0c-0b0a-4908-8706-050403020100', payload: { projectId: '0f0e0d0c-0b0a-4908-8706-050403020101' } },
      'PATCH /api/estimat/admin/bindings/:objectId/live': { method: 'PATCH', url: '/api/estimat/admin/bindings/0f0e0d0c-0b0a-4908-8706-050403020100/live', payload: { liveEnabled: false } },
      'DELETE /api/estimat/admin/bindings/:objectId': { method: 'DELETE', url: '/api/estimat/admin/bindings/0f0e0d0c-0b0a-4908-8706-050403020100', payload: {} },
      // Э5: сотрудник с реальным правом просмотра и охватом; на прежнем портале 503.
      'GET /api/estimat/tenders/:id/live': { method: 'GET', url: '/api/estimat/tenders/0f0e0d0c-0b0a-4908-8706-050403020100/live' },
      'GET /api/estimat/links/:id/live': { method: 'GET', url: '/api/estimat/links/0f0e0d0c-0b0a-4908-8706-050403020100/live?baseline=release' },
      'POST /api/estimat/tenders/:id/live/refresh': { method: 'POST', url: '/api/estimat/tenders/0f0e0d0c-0b0a-4908-8706-050403020100/live/refresh', payload: {} },
      'POST /api/estimat/links/:id/unlink': { method: 'POST', url: '/api/estimat/links/0f0e0d0c-0b0a-4908-8706-050403020100/unlink', payload: { expectedTargetVersion: '1' } },
      // Э7: выпуск и уведомления — только сотрудник; на старом портале 503.
      'POST /api/estimat/links/:id/acknowledge': { method: 'POST', url: '/api/estimat/links/0f0e0d0c-0b0a-4908-8706-050403020100/acknowledge', payload: { expectedContentToken: 'sha256:'+'a'.repeat(64) } },
      'POST /api/estimat/links/:id/releases': { method: 'POST', url: '/api/estimat/links/0f0e0d0c-0b0a-4908-8706-050403020100/releases', headers: { 'idempotency-key': '0f0e0d0c-0b0a-4908-8706-050403020101' }, payload: { expectedContentToken: 'sha256:'+'a'.repeat(64) } },
      'GET /api/estimat/releases/:id/download': { method: 'GET', url: '/api/estimat/releases/0f0e0d0c-0b0a-4908-8706-050403020100/download' },
      'GET /api/estimat/notifications': { method: 'GET', url: '/api/estimat/notifications' },
      // Э8: два независимых действия и чтение сопоставления обычных файлов.
      'POST /api/estimat/releases/:id/publish': { method: 'POST', url: '/api/estimat/releases/0f0e0d0c-0b0a-4908-8706-050403020100/publish', payload: { expectedTargetVersion: '1' } },
      'POST /api/estimat/releases/:id/load-estimate': { method: 'POST', url: '/api/estimat/releases/0f0e0d0c-0b0a-4908-8706-050403020100/load-estimate', payload: { expectedTargetVersion: '1', expectedEstimateVersion: null } },
      'GET /api/estimat/tenders/:id/supply-mapping': { method: 'GET', url: '/api/estimat/tenders/0f0e0d0c-0b0a-4908-8706-050403020100/supply-mapping' },
      // Сверка договоров с Signal (src/routes/signal.js): здесь своей базы нет — возможность выключена: status отвечает «выключено»,
      // остальное — 503 после проверки прав. Работа, права на настоящей базе и охват — tests/osp-api/signal-routes.test.mjs.
      'GET /api/signal/status': { method: 'GET', url: '/api/signal/status' },
      'GET /api/signal/marks': { method: 'GET', url: '/api/signal/marks' },
      'GET /api/signal/contracts/:id': { method: 'GET', url: '/api/signal/contracts/0f0e0d0c-0b0a-4908-8706-050403020100' },
      'GET /api/signal/folders': { method: 'GET', url: '/api/signal/folders?contractId=0f0e0d0c-0b0a-4908-8706-050403020100' },
      'POST /api/signal/match': { method: 'POST', url: '/api/signal/match', payload: { contractIds: ['0f0e0d0c-0b0a-4908-8706-050403020100'] } },
      'POST /api/signal/contracts/:id/confirm': { method: 'POST', url: '/api/signal/contracts/0f0e0d0c-0b0a-4908-8706-050403020100/confirm', payload: { nodeId: '0f0e0d0c-0b0a-4908-8706-050403020101', replace: false, expectedSignalLink: null, expectedStateVersion: 0, idempotencyKey: '0f0e0d0c-0b0a-4908-8706-050403020102' } },
      'POST /api/signal/contracts/:id/reject': { method: 'POST', url: '/api/signal/contracts/0f0e0d0c-0b0a-4908-8706-050403020100/reject', payload: { nodeId: '0f0e0d0c-0b0a-4908-8706-050403020101', expectedStateVersion: 0, idempotencyKey: '0f0e0d0c-0b0a-4908-8706-050403020102' } },
      'POST /api/signal/contracts/:id/unlink': { method: 'POST', url: '/api/signal/contracts/0f0e0d0c-0b0a-4908-8706-050403020100/unlink', payload: { expectedSignalLink: 'https://signal.example/x', expectedStateVersion: 0, idempotencyKey: '0f0e0d0c-0b0a-4908-8706-050403020102' } },
      'GET /api/signal/aliases': { method: 'GET', url: '/api/signal/aliases' },
      'POST /api/signal/aliases': { method: 'POST', url: '/api/signal/aliases', payload: { objectId: '0f0e0d0c-0b0a-4908-8706-050403020100', text: 'Тест' } },
      'DELETE /api/signal/aliases/:id': { method: 'DELETE', url: '/api/signal/aliases/1', payload: {} },
      'POST /api/signal/sources': { method: 'POST', url: '/api/signal/sources', payload: { url: 'https://signal.example/p', objectIds: [] } },
      'PATCH /api/signal/sources/:id': { method: 'PATCH', url: '/api/signal/sources/1', payload: { enabled: true } },
      'POST /api/signal/sync': { method: 'POST', url: '/api/signal/sync', payload: {} },
      'GET /api/signal/runs': { method: 'GET', url: '/api/signal/runs' },
      'GET /api/signal/unassigned': { method: 'GET', url: '/api/signal/unassigned?sourceId=1' },
      'POST /api/signal/bindings': { method: 'POST', url: '/api/signal/bindings', payload: { sourceId: 1, nodeId: '0f0e0d0c-0b0a-4908-8706-050403020101', objectId: null } },
      'GET /api/signal/tree': { method: 'GET', url: '/api/signal/tree?sourceId=1' },
      'GET /api/signal/bindings': { method: 'GET', url: '/api/signal/bindings?sourceId=1' },
      'POST /api/signal/bindings/preview': { method: 'POST', url: '/api/signal/bindings/preview', payload: { sourceId: 1, nodeId: '0f0e0d0c-0b0a-4908-8706-050403020101', objectId: '0f0e0d0c-0b0a-4908-8706-050403020100' } },
      // Загрузка файла заявки в Signal (src/routes/signalUpload.js): сотрудник (редактор договоров или исполнитель заявки — решает база),
      // подрядчик — 403. Здесь возможность выключена — 503 после проверки прав. Права на настоящей базе — signal-upload-db.test.mjs.
      'GET /api/signal/requests/:requestId/upload': { method: 'GET', url: '/api/signal/requests/0f0e0d0c-0b0a-4908-8706-050403020100/upload' },
      'GET /api/signal/requests/:requestId/upload/folders': { method: 'GET', url: '/api/signal/requests/0f0e0d0c-0b0a-4908-8706-050403020100/upload/folders' },
      'GET /api/signal/requests/:requestId/upload/files': { method: 'GET', url: '/api/signal/requests/0f0e0d0c-0b0a-4908-8706-050403020100/upload/files?parent=0f0e0d0c-0b0a-4908-8706-050403020101' },
      'POST /api/signal/requests/:requestId/upload': { method: 'POST', url: '/api/signal/requests/0f0e0d0c-0b0a-4908-8706-050403020100/upload', payload: {
        documentId: '0f0e0d0c-0b0a-4908-8706-050403020101', parentNodeId: '0f0e0d0c-0b0a-4908-8706-050403020102', newPath: [], fileName: 'Акт.pdf',
        idempotencyKey: '0f0e0d0c-0b0a-4908-8706-050403020103', expectedSignalLink: null } },
    }
    // «Контур.Фокус» портала (src/routes/counterpartyFocus.js): здесь прежний портал (режим supabase, своей базы нет) — сотрудник проходит права и получает
    // 503 OSP_FOCUS_UNAVAILABLE; остальные — отказ раньше. Приём файла проверяет вход ДО чтения тела: тело бинарное, схемы нет. Работа на настоящей базе —
    // tests/osp-api/counterparty-focus-routes.test.mjs.
    const FOCUS_ID = '0f0e0d0c-0b0a-4908-8706-050403020100'
    Object.assign(requests, {
      'GET /api/counterparty-focus/cards': { method: 'GET', url: '/api/counterparty-focus/cards' },
      'GET /api/counterparty-focus/cards/:id': { method: 'GET', url: `/api/counterparty-focus/cards/${FOCUS_ID}` },
      // «.md» к PDF заявки ДП/ДС (routes/docCheckMd.js): только вошедший сотрудник; здесь своей базы нет — пропущенный правами получает 503.
      // Права на настоящей базе — tests/osp-api/doc-check-md.test.mjs и tests/db/doc-check-file-md-db.test.mjs.
      'GET /api/doc-check-md/requests/:requestId': { method: 'GET', url: '/api/doc-check-md/requests/0f0e0d0c-0b0a-4908-8706-050403020100' },
      'GET /api/doc-check-md/files/:sourceId': { method: 'GET', url: '/api/doc-check-md/files/0f0e0d0c-0b0a-4908-8706-050403020100' },
      'PUT /api/doc-check-md/files/:sourceId': { method: 'PUT', url: '/api/doc-check-md/files/0f0e0d0c-0b0a-4908-8706-050403020100', headers: { 'content-type': 'text/markdown' }, payload: '# synthetic' },
      'DELETE /api/doc-check-md/files/:sourceId': { method: 'DELETE', url: '/api/doc-check-md/files/0f0e0d0c-0b0a-4908-8706-050403020100', payload: {} },
      // «ИИ-анализ» заявки (routes/docCheckAi.js): только юрист и администратор; своей базы нет — администратор получает 503.
      // Юрист и права на настоящей базе — tests/osp-api/doc-check-ai.test.mjs.
      'GET /api/doc-check-ai/requests/:requestId': { method: 'GET', url: '/api/doc-check-ai/requests/0f0e0d0c-0b0a-4908-8706-050403020100' },
      'POST /api/doc-check-ai/requests/:requestId/job': { method: 'POST', url: '/api/doc-check-ai/requests/0f0e0d0c-0b0a-4908-8706-050403020100/job', payload: {} },
      'DELETE /api/doc-check-ai/requests/:requestId/job': { method: 'DELETE', url: '/api/doc-check-ai/requests/0f0e0d0c-0b0a-4908-8706-050403020100/job', payload: {} },
      'PUT /api/doc-check-ai/requests/:requestId/comment': { method: 'PUT', url: '/api/doc-check-ai/requests/0f0e0d0c-0b0a-4908-8706-050403020100/comment', payload: { text: 'x', version: 0 } },
      'GET /api/doc-check-ai/files/:fileId/link': { method: 'GET', url: '/api/doc-check-ai/files/0f0e0d0c-0b0a-4908-8706-050403020100/link' },
      'POST /api/counterparty-focus/imports': { method: 'POST', url: '/api/counterparty-focus/imports', payload: Buffer.from('PK-synthetic'),
        headers: { 'content-type': 'application/octet-stream', 'x-osp-expected-user': FOCUS_ID, 'x-focus-file-name': encodeURIComponent('Мои_контрагенты-2026-12-10.xlsx') } },
      'GET /api/counterparty-focus/imports/:jobId': { method: 'GET', url: `/api/counterparty-focus/imports/${FOCUS_ID}` },
      'GET /api/counterparty-focus/imports': { method: 'GET', url: '/api/counterparty-focus/imports?idempotencyKey=synthetic-key' },
    })
    const measured = {}
    for (const [title, req] of Object.entries(requests)) {
      measured[title] = {}
      for (const [name, headers] of Object.entries(who)) {
        const res = await app.inject({ ...req, headers: { ...headers, ...(req.headers || {}) } })
        measured[title][name] = res.statusCode
      }
    }
    // Реестр расценок — по ключу, вход пользователя не при чём.
    const code = async (method, url, headers = {}) => (await app.inject({ method, url, headers })).statusCode
    measured['GET /api/rates/*'] = {
      'без ключа': await code('GET', '/api/rates/kp'),
      'неверный ключ': await code('GET', '/api/rates/kp', { 'x-api-key': 'rk-wrong' }),
      'токен пользователя вместо ключа': await code('GET', '/api/rates/kp', { authorization: `Bearer ${U.admin.token}` }),
      'верный ключ': await code('GET', '/api/rates/kp', { 'x-api-key': 'rk-one' }),
    }
    measured['GET /api/rates'] = {
      'без ключа': await code('GET', '/api/rates'),
      'верный ключ': await code('GET', '/api/rates', { 'x-api-key': 'rk-one' }),
    }
    for (const [title, req] of [
      ['GET /api/integration/v1/tenders', { method: 'GET', url: '/api/integration/v1/tenders' }],
      ['POST /api/integration/v1/tenders/:tenderId/vor-links', { method: 'POST', url: '/api/integration/v1/tenders/0f0e0d0c-0b0a-4908-8706-050403020100/vor-links', payload: {} }],
    ]) {
      assert.equal((await app.inject(req)).statusCode, 404, 'на старом портале адрес отсутствует')
      measured[title] = {}
      for (const [label,headers] of [['без ключа',{}],['неверный ключ',{'x-api-key':'fake-invalid'}],['токен пользователя',{authorization:`Bearer ${U.admin.token}`}]]) {
        const r=await newPortalApp.inject({...req,headers})
        measured[title][label]=r.statusCode
        assert.equal(r.json().error,'integration_disabled')
      }
    }
    const inboundPost='/api/integration/v1/tenders/0f0e0d0c-0b0a-4908-8706-050403020100/vor-links'
    const malformed=await newPortalApp.inject({method:'POST',url:inboundPost,headers:{'content-type':'application/json'},payload:'{broken'})
    assert.equal(malformed.statusCode,503,'флаг проверен до общего parser')
    assert.equal(malformed.json().error,'integration_disabled')
    assert.equal(malformed.json().correlationId,malformed.headers['x-correlation-id'])
    const gate=await newPortalApp.inject({method:'POST',url:inboundPost,headers:{'x-forwarded-for':'203.0.113.2','content-type':'application/json'},payload:'{broken'})
    assert.equal(gate.statusCode,401,'общий web gate остаётся закрытым, только wire-конверт унифицирован')
    assert.equal(gate.json().error,'api_key_invalid')
    assert.equal(gate.json().correlationId,gate.headers['x-correlation-id'])
    // Выгрузка заявок ДП/ДС (src/routes/docReview.js): ключ только в заголовке X-API-Key, ?key= не принимается, вход пользователя не
    // при чём. `app` — выгрузка выключена (по умолчанию): 503 на всё, ключ даже не читается. `newPortalApp` — включена, база
    // фальшивая и ключей в ней нет: без ключа и с ключом только в адресе — 401 (ключ не передан), неизвестный ключ — 401.
    // Ключи и права на настоящей базе — tests/osp-api/doc-review-routes.test.mjs.
    const REQ_ID = '0f0e0d0c-0b0a-4908-8706-050403020100'
    for (const [title, url] of [
      ['GET /api/doc-review/v1/me', '/api/doc-review/v1/me'],
      ['GET /api/doc-review/v1/index', '/api/doc-review/v1/index'],
      ['GET /api/doc-review/v1/requests/:id', `/api/doc-review/v1/requests/${REQ_ID}`],
      ['GET /api/doc-review/v1/contracts/:id', `/api/doc-review/v1/contracts/${REQ_ID}`],
      ['GET /api/doc-review/v1/files/:id', `/api/doc-review/v1/files/${REQ_ID}`],
      ['HEAD /api/doc-review/v1/files/:id', `/api/doc-review/v1/files/${REQ_ID}`],
      // Журнал обработки ИИ (п. 4.10): запись — PUT с телом; ключ проверяется в onRequest, до тела, — отказы те же.
      // «.md» к PDF: тоже PUT без тела в замере — ключ проверяется в onRequest, отказ тот же.
      ['PUT /api/doc-review/v1/files/:id/md', `/api/doc-review/v1/files/${REQ_ID}/md`],
      ['PUT /api/doc-review/v1/requests/:id/processing/:corpusHash', `/api/doc-review/v1/requests/${REQ_ID}/processing/${'c'.repeat(64)}`],
      ['GET /api/doc-review/v1/requests/:id/processing', `/api/doc-review/v1/requests/${REQ_ID}/processing`],
      ['GET /api/doc-review/v1/processing', '/api/doc-review/v1/processing'],
      // Сообщение в обсуждение карточки заявки: PUT с телом { text }, ключ — тоже до тела.
      ['PUT /api/doc-review/v1/requests/:id/messages/:messageId', `/api/doc-review/v1/requests/${REQ_ID}/messages/${REQ_ID}`],
      // Черновик вложения: тело — байты файла, имя — X-File-Name; ключ — тоже до тела.
      ['PUT /api/doc-review/v1/requests/:id/files/:fileId', `/api/doc-review/v1/requests/${REQ_ID}/files/${REQ_ID}`],
      // «ИИ-анализ» (routes/docReviewAnalysis.js): тот же ключ и те же отказы. Права на настоящей базе — tests/osp-api/doc-check-ai-key.test.mjs.
      ['GET /api/doc-review/v1/analysis/queue', '/api/doc-review/v1/analysis/queue'],
      ['PUT /api/doc-review/v1/analysis/jobs/:jobId/claim', `/api/doc-review/v1/analysis/jobs/${REQ_ID}/claim`],
      ['PUT /api/doc-review/v1/analysis/jobs/:jobId/files/:fileId', `/api/doc-review/v1/analysis/jobs/${REQ_ID}/files/${REQ_ID}`],
      ['PUT /api/doc-review/v1/analysis/jobs/:jobId/result', `/api/doc-review/v1/analysis/jobs/${REQ_ID}/result`],
      ['PUT /api/doc-review/v1/analysis/jobs/:jobId/failure', `/api/doc-review/v1/analysis/jobs/${REQ_ID}/failure`],
    ]) {
      const method = title.split(' ')[0]
      const upload = title.includes('/files/:fileId')
      const body = method === 'PUT' ? { payload: upload ? Buffer.from('x') : title.includes('/messages/') ? { text: 'x' } : { status: 'done' } } : {}
      const own = upload ? { 'content-type': 'application/octet-stream', 'x-file-name': 'a.txt' } : {}
      const off = async (headers = {}, query = '') => (await app.inject({ method, url: url + query, headers: { ...own, ...headers }, ...body })).statusCode
      const on = async (headers = {}, query = '') => (await newPortalApp.inject({ method, url: url + query, headers: { ...own, ...headers }, ...body })).statusCode
      measured[title] = {
        'выгрузка выключена: без ключа': await off(),
        'выгрузка выключена: ключ в заголовке': await off({ 'x-api-key': 'dr-synthetic-key' }),
        'включена: без ключа': await on(),
        'включена: ключ только в ?key=': await on({}, '?key=dr-synthetic-key'),
        'включена: токен пользователя вместо ключа': await on({ authorization: `Bearer ${U.admin.token}` }),
        'включена: неизвестный ключ': await on({ 'x-api-key': 'dr-synthetic-key' }),
      }
    }
    // Внешний API «Контрагенты» (src/routes/counterparties.js, counterpartiesImports.js): только новый портал (на прежнем адресов нет — 404); ключ — только в заголовке
    // X-API-Key, ?key= не принимается, вход пользователя не при чём. База фальшивая и ключей в ней нет: без ключа, с ключом только
    // в адресе и с токеном пользователя — 401 (ключ не передан), неизвестный ключ — 401. Права на настоящей базе —
    // tests/osp-api/counterparties-api.test.mjs.
    for (const [title, url] of [
      ['GET /api/counterparties/v1', '/api/counterparties/v1'],
      ['GET /api/counterparties/v1/me', '/api/counterparties/v1/me'],
      ['GET /api/counterparties/v1/:id', `/api/counterparties/v1/${REQ_ID}`],
      ['GET /api/counterparties/v1/:id/focus', `/api/counterparties/v1/${REQ_ID}/focus`],
      // Загрузка выгрузки: ключ проверяется в onRequest, до чтения тела (routes/counterpartiesImports.js) — отказ тот же 401.
      ['POST /api/counterparties/v1/imports', '/api/counterparties/v1/imports'],
      ['GET /api/counterparties/v1/imports/:jobId', `/api/counterparties/v1/imports/${REQ_ID}`],
    ]) {
      const method = title.split(' ')[0]
      const off = async (headers = {}) => (await app.inject({ method, url, headers })).statusCode
      const on = async (headers = {}, query = '') => (await newPortalApp.inject({ method, url: url + query, headers })).statusCode
      measured[title] = {
        'прежний портал: без ключа': await off(),
        'прежний портал: ключ в заголовке': await off({ 'x-api-key': 'cp-synthetic-key' }),
        'новый портал: без ключа': await on(),
        'новый портал: ключ только в ?key=': await on({}, '?key=cp-synthetic-key'),
        'новый портал: токен пользователя вместо ключа': await on({ authorization: `Bearer ${U.admin.token}` }),
        'новый портал: неизвестный ключ': await on({ 'x-api-key': 'cp-synthetic-key' }),
      }
    }
    // Внешние API «Тендеры» и «Заявки на ДС» (src/lib/serviceApi.js): служебный ключ только в заголовке X-API-Key. `app` — прежний портал (без шлюза):
    // 503 на ключ. `newPortalApp` — шлюз есть, ключей в фальшивой базе нет: без ключа — 401, ключ с входом пользователя — 400,
    // неизвестный ключ — 401. Права ключа в шлюзе — tests/osp-api/tenders-api.test.mjs и dc-requests-api.test.mjs.
    // Клиентский ключ «Заявки на ДС: только создание» — те же правила передачи ключа; его границы — dc-requests-create.test.mjs.
    for (const [method, url, owner_type] of [['GET', '/api/tenders-api/v1/me'], ['POST', '/api/tenders-api/v1/files', 'tender'],
      ['GET', '/api/dc-requests-api/v1/me'], ['POST', '/api/dc-requests-api/v1/files', 'dc_request'],
      ...['me', 'objects', 'counterparties'].map((name) => ['GET', `/api/dc-requests-create/v1/${name}`]),
      ['POST', '/api/dc-requests-create/v1/requests'], ['POST', '/api/dc-requests-create/v1/files']]) {
      const payload = method === 'POST' ? { ...(owner_type ? { action: 'list', owner_type } : {}), owner_id: '0f0e0d0c-0b0a-4908-8706-050403020100' } : undefined
      const off = async (headers = {}) => (await app.inject({ method, url, headers, payload })).statusCode
      const on = async (headers = {}, query = '') => (await newPortalApp.inject({ method, url: url + query, headers, payload })).statusCode
      measured[`${method} ${url}`] = {
        'прежний портал: без ключа': await off(),
        'прежний портал: ключ в заголовке': await off({ 'x-api-key': 'tn-synthetic-key' }),
        'новый портал: без ключа': await on(),
        'новый портал: ключ только в ?key=': await on({}, '?key=tn-synthetic-key'),
        'новый портал: ключ и токен пользователя': await on({ 'x-api-key': 'tn-synthetic-key', authorization: `Bearer ${U.admin.token}` }),
        'новый портал: неизвестный ключ': await on({ 'x-api-key': 'tn-synthetic-key' }),
      }
    }
    // Шлюз данных здесь не настроен (данные в Supabase): маршрут закрыт для всех. Права самого шлюза —
    // tests/osp-api/db-gateway.test.mjs.
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      measured[`${method} /api/db/*`] = {
        'без токена': await code(method, '/api/db/tenders?select=id'),
        'администратор': await code(method, '/api/db/tenders?select=id', { authorization: `Bearer ${U.admin.token}` }),
      }
    }
    // Обложки: картинку показывает <img> без токена — открыто, но только имя «UUID.расширение».
    measured['GET /api/covers/:name'] = {
      'без токена': await code('GET', '/api/covers/0f0e0d0c-0b0a-4908-8706-050403020100.jpg'),
      'имя не по шаблону': await code('GET', '/api/covers/..%2Fcontracts%2Fx.docx'),
    }
    measured['GET /api/covers/:name/thumb'] = {
      'без токена': await code('GET', '/api/covers/0f0e0d0c-0b0a-4908-8706-050403020100.jpg/thumb'),
      'имя не по шаблону': await code('GET', '/api/covers/..%2Fcontracts%2Fx.docx/thumb'),
    }
    measured['OPTIONS /api/rates/*'] = { 'без ключа': await code('OPTIONS', '/api/rates/kp') }
    measured['OPTIONS /api/rates'] = { 'без ключа': await code('OPTIONS', '/api/rates') }
    compareWithBaseline('access.json', measured)

    // Замер покрывает каждый зарегистрированный маршрут — маршрут без теста прав считается незаконченным.
    const covered = new Set(Object.keys(measured).map((title) => title.split(' ').slice(0, 2).join(' ')))
    for (const r of app.accessTable) assert.ok(covered.has(`${r.method} ${r.url}`), `маршрут без замера прав: ${r.method} ${r.url}`)

    // Инварианты, не зависящие от эталона: без входа и с чужим токеном закрыто всё, кроме списка открытых.
    for (const [title, row] of Object.entries(measured)) {
      if (!title.startsWith('POST /api/fn/')) continue
      assert.equal(row['без токена'], 401, title)
      assert.equal(row['неверный токен'], 401, title)
      for (const denied of ['unapproved', 'blocked', 'no_user_roles']) assert.equal(row[denied], 403, `${title}: ${denied}`)
    }
    // Ключи API и заявки на регистрацию: кроме администратора — никто, ни сотрудник, ни подрядчик.
    for (const [title, row] of Object.entries(measured)) {
      if (!title.includes('/api/admin/api-keys') && !title.includes('/api/admin/contractor-signups') && !title.includes('/api/admin/identit')
        && !title.includes('/api/admin/users/')) continue
      assert.equal(row['без токена'], 401, title)
      for (const denied of ['employee', 'unapproved', 'contractor', 'contractor_noorg', 'no_user_roles', 'blocked']) assert.equal(row[denied], 403, `${title}: ${denied}`)
      assert.ok(row.admin !== 401 && row.admin !== 403, `${title}: администратор`)
    }
    // «Контур.Фокус» портала: без входа и с чужим токеном — 401; неодобренный, заблокированный, без роли, подрядчик (в том числе без организации) — 403; сотрудник и
    // администратор прошли права и на прежнем портале получили 503 (нет базы), а не 404: маршруты есть всегда.
    const focusTitles = Object.keys(measured).filter((t) => t.includes(' /api/counterparty-focus/'))
    assert.equal(focusTitles.length, 5)
    for (const title of focusTitles) {
      const row = measured[title]
      assert.equal(row['без токена'], 401, title)
      assert.equal(row['неверный токен'], 401, title)
      for (const denied of ['unapproved', 'contractor', 'contractor_noorg', 'no_user_roles', 'blocked']) assert.equal(row[denied], 403, `${title}: ${denied}`)
      assert.equal(row.employee, 503, `${title}: сотрудник`)
      assert.equal(row.admin, 503, `${title}: администратор`)
    }
    // «.md» к PDF: без входа и с чужим токеном — 401; подрядчик, неодобренный, заблокированный, без роли — 403; сотрудник и администратор
    // прошли права (503: своей базы нет).
    const mdTitles = Object.keys(measured).filter((t) => t.includes(' /api/doc-check-md/'))
    assert.equal(mdTitles.length, 4)
    for (const title of mdTitles) {
      const row = measured[title]
      assert.equal(row['без токена'], 401, title)
      assert.equal(row['неверный токен'], 401, title)
      for (const denied of ['unapproved', 'contractor', 'contractor_noorg', 'no_user_roles', 'blocked']) assert.equal(row[denied], 403, `${title}: ${denied}`)
      assert.equal(row.employee, 503, `${title}: сотрудник`)
      assert.equal(row.admin, 503, `${title}: администратор`)
    }
    // «ИИ-анализ» в карточке заявки: без входа и с чужим токеном — 401; прочие сотрудники, подрядчик, неодобренный, заблокированный,
    // без роли — 403; администратор прошёл права (503: своей базы нет).
    const aiTitles = Object.keys(measured).filter((t) => t.includes(' /api/doc-check-ai/'))
    assert.equal(aiTitles.length, 5)
    for (const title of aiTitles) {
      const row = measured[title]
      assert.equal(row['без токена'], 401, title)
      assert.equal(row['неверный токен'], 401, title)
      for (const denied of ['employee', 'unapproved', 'contractor', 'contractor_noorg', 'no_user_roles', 'blocked']) assert.equal(row[denied], 403, `${title}: ${denied}`)
      assert.equal(row.admin, 503, `${title}: администратор`)
    }
    // Сверка с Signal: все 20 маршрутов и 4 маршрута загрузки файла заявки (контекст, папки, файлы папки, загрузка) — только вошедший сотрудник
    // (ни одного открытого), подрядчик и неодобренный — отказ, администраторские — только администратор.
    const signalTitles = Object.keys(measured).filter((t) => t.includes(' /api/signal/'))
    assert.equal(signalTitles.length, 24)
    assert.equal(app.accessTable.filter((r) => r.url.startsWith('/api/signal/') && r.kind !== 'user').length, 0, 'открытых маршрутов Signal нет')
    assert.equal(OPEN_ROUTES.filter((r) => r.url.startsWith('/api/signal')).length, 0, 'в списке открытых маршрутов Signal нет')
    // Список названий (aliases) — сотруднику с правкой: свои, решает база (С-2); прочие маршруты разметки и обхода — только администратору.
    const signalAdmin = new Set(['POST /api/signal/sources', 'PATCH /api/signal/sources/:id', 'POST /api/signal/sync',
      'GET /api/signal/runs', 'GET /api/signal/unassigned', 'POST /api/signal/bindings', 'GET /api/signal/tree', 'GET /api/signal/bindings',
      'POST /api/signal/bindings/preview'])
    for (const title of signalTitles) {
      const row = measured[title]
      assert.equal(row['без токена'], 401, title)
      assert.equal(row['неверный токен'], 401, title)
      for (const denied of ['unapproved', 'contractor', 'contractor_noorg', 'no_user_roles', 'blocked']) assert.equal(row[denied], 403, `${title}: ${denied}`)
      if (signalAdmin.has(title)) assert.equal(row.employee, 403, `${title}: сотрудник`)
      else assert.ok(row.employee !== 403, `${title}: сотрудник`)
      assert.ok(row.admin !== 401 && row.admin !== 403, `${title}: администратор`)
    }
    // Требование к учётке: сотрудницкие маршруты пускают ещё и суперадминистратора без строки user_roles (решение 24.11.2026),
    // администраторские — только admin. Здесь режим supabase без своей базы: суперадминистраторов нет, класс «без строки» — отказ
    // (работа суперадминистратора на настоящей базе — tests/osp-api/signal-superadmin.test.mjs).
    const requireOf = Object.fromEntries(app.accessTable.filter((r) => r.url.startsWith('/api/signal/')).map((r) => [`${r.method} ${r.url}`, r.require]))
    for (const title of signalTitles) assert.equal(requireOf[title], signalAdmin.has(title) ? 'admin' : 'employeeOrSuperadmin', `${title}: требование`)
    assert.equal(measured['GET /api/signal/status'].employee, 200, 'status отвечает «выключено» тому, кто вошёл')
    assert.equal(measured['POST /api/signal/match'].employee, 503, 'возможность выключена — 503 после проверки прав')
    assert.equal(measured['POST /api/fn/ai-assist clause_suggest'].contractor, 403)
    assert.equal(measured['POST /api/fn/cover-upload'].contractor, 403, 'обложку загружает только сотрудник')
    // Файл ВОР: подрядчик с организацией доходит до проверки тела (и функции базы), остальным — отказ раньше.
    assert.equal(measured['POST /api/fn/bid-vor-file'].contractor, 400)
    for (const denied of ['employee', 'admin', 'contractor_noorg', 'unapproved', 'blocked', 'no_user_roles']) {
      assert.equal(measured['POST /api/fn/bid-vor-file'][denied], 403, denied)
    }
    // Счёт снабжения к взятой цене (20270302): как файл ВОР — только подрядчик с организацией, право на файл решает функция базы.
    assert.equal(measured['POST /api/fn/bid-supply-doc'].contractor, 400)
    for (const denied of ['employee', 'admin', 'contractor_noorg', 'unapproved', 'blocked', 'no_user_roles']) {
      assert.equal(measured['POST /api/fn/bid-supply-doc'][denied], 403, denied)
    }
    // Шаблон договора подряда в пакете (20270414): только подрядчик с организацией, кому и по какому тендеру — решает функция базы.
    assert.equal(measured['POST /api/fn/bid-contract-template'].contractor, 400)
    for (const denied of ['employee', 'admin', 'contractor_noorg', 'unapproved', 'blocked', 'no_user_roles']) {
      assert.equal(measured['POST /api/fn/bid-contract-template'][denied], 403, denied)
    }
    // Свой ВОР с расценками (20270113): подрядчику с организацией — загрузка, скачивание, удаление; администратору — только скачивание.
    assert.equal(measured['POST /api/fn/bid-file'].contractor, 400)
    assert.equal(measured['POST /api/admin/bid-file'].admin, 400)
    for (const denied of ['employee', 'contractor_noorg', 'unapproved', 'blocked', 'no_user_roles']) {
      assert.equal(measured['POST /api/fn/bid-file'][denied], 403, denied)
      assert.equal(measured['POST /api/admin/bid-file'][denied], 403, denied)
    }
    assert.equal(measured['POST /api/fn/bid-file'].admin, 403)
    assert.equal(measured['POST /api/admin/bid-file'].contractor, 403)
    assert.equal(measured['GET /api/covers/:name']['имя не по шаблону'], 404)
    assert.equal(measured['GET /api/covers/:name/thumb']['имя не по шаблону'], 404)
    for (const action of ['upload', 'confirm', 'delete']) {
      assert.equal(measured[`POST /api/fn/s3-presign ${action}`].contractor, 403, action)
      // Роль подрядчика без организации — тот же подрядчик, а не сотрудник.
      assert.equal(measured[`POST /api/fn/s3-presign ${action}`].contractor_noorg, 403, action)
    }
  })

  it('тело запроса — по схеме: лишние поля до обработчика не доходят, права проверяются раньше тела', async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const mini = Fastify()
    const calls = []
    const fakeSupabase = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: roles[U.employee.id] }) }) }) }) }
    installAccess(mini, {
      openRoutes: [],
      limiters: { tight: { take: () => calls.push('limit') < 3 } },
      authenticate: async (request, reply) => {
        if (!request.headers.authorization) { reply.code(401).send({ error: 'Unauthorized' }); return null }
        return { supabase: fakeSupabase, user: { id: U.employee.id } }
      },
    })
    mini.route({ method: 'POST', url: '/api/echo', config: {
      access: access.user({ require: 'employee', rate: { limiter: 'tight', deny: 'слишком часто' } }),
      body: z.object({ title: z.string(), count: z.number().int().optional() }),
    }, handler: async (request) => ({ body: request.body, user: request.auth.user.id, role: request.auth.roleRow.role }) })
    await mini.ready()
    const post = (payload, headers = { authorization: 'Bearer x' }) => mini.inject({ method: 'POST', url: '/api/echo', payload, headers })

    const ok = await post({ title: 'План', count: 2, role: 'admin', created_by: 'чужой', is_approved: true })
    assert.equal(ok.statusCode, 200)
    assert.deepEqual(ok.json(), { body: { title: 'План', count: 2 }, user: U.employee.id, role: 'engineer' }, 'роль и авторство из тела отброшены')
    assert.equal((await post({ title: 5 })).statusCode, 400, 'не тот тип — отказ')
    assert.equal((await post({ title: 'x' }, {})).statusCode, 401, 'без входа до схемы дело не доходит')
    assert.equal((await post({ title: 'x' })).statusCode, 429, 'лимит объявлен на маршруте и срабатывает до обработчика')
    await mini.close()
  })

  it('режим preBody: вход, защита запроса и право проверяются до чтения тела, один раз; без него те же проверки идут после тела', async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const order = []
    const build = async (preBody) => {
      const mini = Fastify()
      mini.removeAllContentTypeParsers()
      mini.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => { order.push('body'); done(null, body) })
      const fakeSupabase = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: roles[U.employee.id] }) }) }) }) }
      installAccess(mini, {
        openRoutes: [], limiters: {},
        authenticate: async (request, reply, opts = {}) => {
          order.push(`auth:${opts.preBody === true}`)
          if (request.headers['x-osp-csrf'] !== 'good') { reply.code(403).send({ code: 'OSP_CSRF' }); return null }
          return { supabase: fakeSupabase, user: { id: U.employee.id }, session: { authSource: 'password' }, who: { userId: U.employee.id } }
        },
      })
      mini.route({ method: 'POST', url: '/bin', config: { access: access.user({ require: 'employee', preBody }) },
        onRequest: async (request) => { order.push(`own:${request.auth ? 'auth-ready' : 'no-auth'}`) },
        handler: async (request) => { order.push('handler'); return { size: request.body.length, user: request.auth.user.id } } })
      await mini.ready()
      return mini
    }
    const send = (mini, csrf) => mini.inject({ method: 'POST', url: '/bin', payload: Buffer.alloc(1024), headers: { 'content-type': 'application/octet-stream', 'x-osp-csrf': csrf } })

    const pre = await build(true)
    order.length = 0
    const refused = await send(pre, 'bad')
    assert.equal(refused.statusCode, 403)
    assert.deepEqual(order, ['auth:true'], 'неверная защита запроса: тело не читалось, обработчик не вызывался')
    order.length = 0
    const ok = await send(pre, 'good')
    assert.equal(ok.statusCode, 200, ok.body)
    assert.deepEqual(ok.json(), { size: 1024, user: U.employee.id })
    assert.deepEqual(order, ['auth:true', 'own:auth-ready', 'body', 'handler'], 'вход — один раз, до собственных проверок маршрута и до тела')
    assert.equal(pre.accessTable.find((r) => r.url === '/bin').preBody, true, 'режим виден в снимке прав')
    await pre.close()

    const post = await build(false)
    order.length = 0
    assert.equal((await send(post, 'bad')).statusCode, 403)
    assert.deepEqual(order, ['own:no-auth', 'body', 'auth:false'], 'обычный маршрут: сначала тело, потом вход')
    assert.ok(!('preBody' in post.accessTable.find((r) => r.url === '/bin')), 'у обычного маршрута поля нет')
    await post.close()
  })
})
