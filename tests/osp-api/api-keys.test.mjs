// «Администрирование» → «Доступ к API»: ключи для смежных систем на настоящем PostgreSQL — схема как в базе Яндекса
// под одной учёткой (правила по строкам на владельце, пропуск служебных операций), поверх — настоящая миграция
// migration/yandex/20261111_api_keys.sql (дважды: повтор безопасен) и её проверка. Проверяем обещанное:
//   • ключ выпускает только администратор; сам ключ — только в ответе выпуска: в базе — sha256 и первые знаки,
//     в списке и в журнале службы ключа нет;
//   • права ключа — ресурсы /api/rates/*: чужой ресурс — 403; правка прав действует со следующего запроса;
//   • отдельные типы ключа — EstiMat (20270320) и выгрузка заявок ДП/ДС, раздел doc_review (20270327): ровно одно право,
//     только ключ портала, расценок не открывают (403 на /api/rates/*), тип выданного ключа не меняется, откат миграции
//     после выпуска отказывает;
//   • срок — по Москве, прошедшую дату не выпустить; истёкший, отозванный и удалённый ключ — 401 с причиной;
//   • ключи из настроек сервера (RATES_API_KEYS) заносятся в список: права — из строки, отозвать можно в портале,
//     убранный из строки — не действует, права из портала у них не меняются;
//   • журнал вызовов: ресурс, код, строк, причина отказа; фильтр по ключу и «только ошибки»; старше 90 дней — чистится;
//   • без пропуска служебных операций таблицы ключей не читаются даже владельцем.
// Нужны зависимости сервера (npm ci --prefix server/osp-api) и PostgreSQL (бинарники или Docker).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, userToken, projectKey } from './lib/tokens.mjs'
import { startFakeSupabase } from './lib/fakes.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const MIGRATION = path.join(ROOT, 'migration', 'yandex', '20261111_api_keys.sql')
const CHECK = path.join(ROOT, 'migration', 'yandex', '20261111_api_keys.check.sql')
const SCOPE_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270320_estimat_api_key_scope.sql'), 'utf8')
const SCOPE_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270320_estimat_api_key_scope.check.sql'), 'utf8')
const SCOPE_BACKUP_CHECK = fs.readFileSync(path.join(ROOT, 'migration/backup/checks/20270320_estimat_api_key_scope.sql'), 'utf8')
const SCOPE_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270320_estimat_api_key_scope_rollback.sql'), 'utf8')
const DR_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270327_api_keys_doc_review.sql'), 'utf8')
const DR_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270327_api_keys_doc_review.check.sql'), 'utf8')
const DR_BACKUP_CHECK = fs.readFileSync(path.join(ROOT, 'migration/backup/checks/20270327_api_keys_doc_review.sql'), 'utf8')
const DR_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270327_api_keys_doc_review_rollback.sql'), 'utf8')
const TN_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270328_api_keys_tenders.sql'), 'utf8')
const TN_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270328_api_keys_tenders.check.sql'), 'utf8')
const TN_BACKUP_CHECK = fs.readFileSync(path.join(ROOT, 'migration/backup/checks/20270328_api_keys_tenders.sql'), 'utf8')
const TN_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270328_api_keys_tenders_rollback.sql'), 'utf8')
const CP_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270331_api_keys_counterparties.sql'), 'utf8')
const CP_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270331_api_keys_counterparties.check.sql'), 'utf8')
const DC_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270418_api_keys_dc_requests.sql'), 'utf8')
const DC_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270418_api_keys_dc_requests.check.sql'), 'utf8')
const DC_BACKUP_CHECK = fs.readFileSync(path.join(ROOT, 'migration/backup/checks/20270418_api_keys_dc_requests.sql'), 'utf8')
const DC_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270418_api_keys_dc_requests_rollback.sql'), 'utf8')
const DCC_MIGRATION = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270419_api_keys_dc_requests_create.sql'), 'utf8')
const DCC_CHECK = fs.readFileSync(path.join(ROOT, 'migration/yandex/20270419_api_keys_dc_requests_create.check.sql'), 'utf8')
const DCC_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270419_api_keys_dc_requests_create_rollback.sql'), 'utf8')
const CP_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration/rollback/20270331_api_keys_counterparties_rollback.sql'), 'utf8')

// Последняя миграция, задающая api_keys_scopes_check: новый вид ключа меняет это ограничение новым файлом, и список прав
// сервера должен совпасть с ним, а не с исходной миграцией 20261111.
function latestScopesMigration() {
  const dir = path.join(ROOT, 'migration', 'yandex')
  const name = fs.readdirSync(dir).filter((f) => /^\d{8}_[a-z0-9_]+\.sql$/.test(f)).sort()
    .filter((f) => /ADD CONSTRAINT api_keys_scopes_check/.test(fs.readFileSync(path.join(dir, f), 'utf8'))).at(-1)
  const body = fs.readFileSync(path.join(dir, name), 'utf8').replace(/--.*$/gm, '')
  const literals = (list) => [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
  const from = body.indexOf('ADD CONSTRAINT api_keys_scopes_check')
  const arrays = [...body.slice(from, body.indexOf(';', from)).matchAll(/scopes\s*(<@|=)\s*ARRAY\[([^\]]*)\]/g)]
  // Подмножества прав: набор расценок и (с 20270331) семейство «Контрагенты» — оно отдельная группа, не часть расценок.
  const subsets = arrays.filter((m) => m[1] === '<@').map((m) => literals(m[2]))
  const isCounterparties = (list) => list.every((s) => s.startsWith('counterparties_'))
  return {
    name,
    rates: subsets.filter((list) => !isCounterparties(list)).flat(),
    counterparties: subsets.filter(isCounterparties).flat(),
    dedicated: arrays.filter((m) => m[1] === '=').flatMap((m) => literals(m[2])),
  }
}
const depsOk = ['pg', 'fastify'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)'

const DB_PASSWORD = 'api-keys-test-db-password'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const ENGINEER = '11111111-1111-4111-8111-111111111111'
const MISSING_ID = '0f0e0d0c-0b0a-4908-8706-050403020100'

// База — как в Яндексе под одной учёткой: всё принадлежит api_login, правила по строкам действуют и на неё.
const SETUP_SQL = `
create role api_login login password '${DB_PASSWORD}';
grant create, connect on database psdc_test to api_login;
grant create on schema public to api_login;
set role api_login;
${fs.readFileSync(path.join(ROOT, 'migration', 'target', 'compat', 'auth.sql'), 'utf8')}
create schema osp_private;
create function osp_private.bypass() returns boolean language sql stable
  as $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' or coalesce(auth.role(), '') = 'service_role' $$;
create table public.user_roles (id uuid primary key default gen_random_uuid(), user_id uuid not null unique, role text not null,
  is_approved boolean not null default false, is_blocked boolean not null default false, counterparty_id uuid, full_name text);
alter table public.user_roles enable row level security; alter table public.user_roles force row level security;
create policy osp_internal on public.user_roles for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
${fs.readFileSync(MIGRATION, 'utf8')}
${fs.readFileSync(MIGRATION, 'utf8')}
`

describe('ключи API на настоящей базе', { skip, timeout: 600000 }, () => {
  let pgdb
  let dbUrl
  let supa
  let buildApp
  let lib
  let app
  let beforeScope, beforeTables
  let logs = []

  const sql = (text) => pgdb.exec(`set role api_login;\n${text}`).trim()
  const internal = (text) => sql(`set application_name = 'osp:internal';\n${text}`).split('\n').filter(Boolean).at(-1) ?? ''

  async function makeApp(ratesApiKeys = []) {
    await app?.close()
    logs = []
    app = buildApp({
      // В одном синтетическом сценарии много админских выпусков/правок; лимиты проверяются отдельно.
      limits: { ...DEFAULT_LIMITS, authAdminPerUser: { max: 1000, windowMs: 60_000 } },
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: supa.url, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys,
        db: { url: dbUrl, caFile: '', poolMax: 3, secondLockRole: '' }, userStatusTtlMs: 0,
      },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await app.ready()
    return app
  }

  const as = (userId) => ({ authorization: `Bearer ${userToken(supa.url, userId)}` })
  const adminGet = (url, userId = ADMIN) => app.inject({ method: 'GET', url, headers: as(userId) })
  const adminPost = (url, payload = {}, userId = ADMIN) => app.inject({ method: 'POST', url, payload, headers: as(userId) })
  const rates = (resource, key) => app.inject({ method: 'GET', url: `/api/rates/${resource}`, headers: { 'x-api-key': key } })
  const list = async () => {
    const res = await adminGet('/api/admin/api-keys')
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const calls = async (query = '') => {
    await app.apiKeys.idle()
    const res = await adminGet(`/api/admin/api-keys/calls${query}`)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const issue = async (body) => {
    const res = await adminPost('/api/admin/api-keys', body)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }

  before(async () => {
    ;({ buildApp } = await import(path.join(SERVER, 'src', 'app.js')))
    lib = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    supa = await startFakeSupabase({
      users: {}, roles: {}, docs: {}, can: {}, myContracts: {}, owners: {},
      views: {
        kp_rates_registry: Array.from({ length: 3 }, (_, i) => ({ id: `k${i}`, object_id: 'o1', object_name: 'Объект', counterparty_id: 'cp-1',
          counterparty_name: 'ООО', tender_id: 't1', tender_desc: 'd', item_type: 'material', item_name: `Бетон ${i}`, unit: 'м3', price: 10 + i, proposal_date: '2026-09-01' })),
        supply_rates_registry: [{ id: 's0', object_id: 'o1', object_name: 'Объект', tender_id: 't1', tender_desc: 'd', item_name: 'Бетон', unit: 'м3', price: 50, rate_date: '2026-09-02' }],
      },
      viewTotal: 3,
    })
    pgdb = new TestDatabase()
    pgdb.start()
    beforeTables = pgdb.exec(SCOPE_BACKUP_CHECK)
    pgdb.exec(SETUP_SQL)
    beforeScope = sql(SCOPE_CHECK)
    sql(SCOPE_MIGRATION)
    sql(SCOPE_MIGRATION)
    dbUrl = `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`
    internal(`insert into public.user_roles (user_id, role, is_approved, full_name) values
      ('${ADMIN}', 'admin', true, 'Админов Админ Админович'), ('${ENGINEER}', 'engineer', true, 'Инженер');`)
    await makeApp()
  })

  after(async () => {
    await app?.close()
    await supa?.close()
    pgdb?.stop()
  })

  it('миграция EstiMat: старая схема/повтор/откат до выпуска, прежний ключ сохраняет права', async () => {
    assert.match(beforeTables, /^FAIL /m)
    assert.match(beforeScope, /^FAIL /m)
    assert.equal(SCOPE_BACKUP_CHECK, SCOPE_CHECK)
    const verify = () => {
      const result = sql(SCOPE_CHECK)
      assert.doesNotMatch(result, /^FAIL /m, result)
      assert.equal(result.split('\n').filter((l) => l.startsWith('OK ')).length, 3)
    }
    verify()
    const { key, secret } = await issue({ name: 'Прежние расценки при откате', scopes: ['kp','supply'] })
    try {
      sql(SCOPE_ROLLBACK)
      assert.match(sql(SCOPE_CHECK), /^FAIL /m)
      assert.deepEqual((await rates('health', secret)).json(), { ok: true, resources: ['kp','supply'] })
      const r = await adminPost('/api/admin/api-keys', { name: 'Пока нет миграции', scopes: ['estimat'] })
      assert.equal(r.statusCode, 503, r.body)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE_MISSING')
    } finally {
      sql(SCOPE_MIGRATION)
      sql(SCOPE_MIGRATION)
    }
    verify()
    assert.deepEqual((await list()).keys.find((k) => k.id === key.id).scopes, ['kp','supply'])
    assert.deepEqual((await rates('health', secret)).json(), { ok: true, resources: ['kp','supply'] })
  })

  it('миграция: проверка проходит, перечень ресурсов — тот же, что у сервера; без пропуска ключи не читаются', async () => {
    const lines = sql(`set application_name = 'osp:internal';\n${fs.readFileSync(CHECK, 'utf8')}`).split('\n').filter(Boolean)
    assert.ok(lines.length >= 7, lines.join('\n'))
    for (const line of lines) assert.match(line, /^OK /, line)
    const listed = /scopes <@ ARRAY\[([^\]]+)\]/.exec(fs.readFileSync(MIGRATION, 'utf8'))[1].match(/'([a-z]+)'/g).map((s) => s.slice(1, -1))
    assert.deepEqual(listed, lib.RATE_RESOURCE_CODES, 'права прежних ключей расценок совпадают с прежним CHECK')
    assert.deepEqual(lib.RESOURCE_CODES, [...lib.RATE_RESOURCE_CODES, 'estimat', 'doc_review', 'tenders', 'dc_requests', 'dc_requests_create', ...lib.COUNTERPARTIES_SCOPES])
    // Перечень сервера — по последней миграции ограничения (в имени раздела бывает «_»).
    const latest = latestScopesMigration()
    assert.deepEqual(latest.rates, lib.RATE_RESOURCE_CODES, latest.name)
    assert.deepEqual(latest.dedicated, lib.DEDICATED_SCOPES, latest.name)
    assert.deepEqual(latest.counterparties, lib.COUNTERPARTIES_SCOPES, `${latest.name}: права семейства «Контрагенты» совпадают с константой сервера`)
    assert.deepEqual(lib.RESOURCE_CODES, [...latest.rates, ...latest.dedicated, ...latest.counterparties], `${latest.name}: перечень прав сервера совпадает с ограничением базы`)

    await issue({ name: 'Проверка правил', scopes: ['kp'] })
    assert.notEqual(internal('select count(*) from osp_private.api_keys'), '0')
    assert.equal(sql(`set application_name = 'osp-api';\nselect count(*) from osp_private.api_keys`).split('\n').at(-1), '0', 'вошедшему без пропуска — ни строки')
    assert.equal(sql(`set application_name = 'osp:auth';\nselect count(*) from osp_private.api_key_calls`).split('\n').at(-1), '0')
  })

  it('выпуск: ключ — только в ответе; в базе — отпечаток и первые знаки, в списке и журнале службы ключа нет', async () => {
    const { key, secret } = await issue({ name: '  Сметный отдел  ', scopes: ['larix', 'kp'], note: 'Иванов, доб. 214' })
    assert.match(secret, /^osp_[A-Za-z0-9_-]{43}$/)
    assert.equal(key.name, 'Сметный отдел')
    assert.equal(key.prefix, secret.slice(0, 12))
    assert.deepEqual(key.scopes, ['kp', 'larix'], 'порядок — как в перечне ресурсов')
    assert.deepEqual([key.source, key.status, key.expiresOn, key.createdByName, key.note], ['portal', 'active', null, 'Админов Админ Админович', 'Иванов, доб. 214'])

    const hash = crypto.createHash('sha256').update(secret).digest('hex')
    assert.equal(internal(`select count(*) from osp_private.api_keys where key_hash = '${hash}'`), '1')
    assert.equal(internal(`select count(*) from osp_private.api_keys k where k::text like '%${secret.slice(12)}%'`), '0', 'ключа в строке нет')
    const body = (await adminGet('/api/admin/api-keys')).body
    assert.ok(!body.includes(hash) && !body.includes(secret), 'в списке ни ключа, ни отпечатка')
    assert.ok(!logs.join('\n').includes(secret.slice(12)), 'ключа нет в журнале службы')
    const shown = (await list()).keys.find((k) => k.id === key.id)
    assert.equal(shown.prefix, secret.slice(0, 12))

    // Тело не по схеме и прошедший срок — отказ.
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'x', scopes: [] })).statusCode, 400)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'x', scopes: ['users'] })).statusCode, 400)
    assert.equal((await adminPost('/api/admin/api-keys', { name: '', scopes: ['kp'] })).statusCode, 400)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'x', scopes: ['kp'], expiresOn: '2026-02-30' })).statusCode, 400)
    const past = await adminPost('/api/admin/api-keys', { name: 'x', scopes: ['kp'], expiresOn: '2020-01-01' })
    assert.equal(past.statusCode, 400)
    assert.equal(past.json().code, 'OSP_API_KEY_DATE')
  })

  it('выдаёт и видит ключи только администратор', async () => {
    for (const res of [
      await adminGet('/api/admin/api-keys', ENGINEER),
      await adminPost('/api/admin/api-keys', { name: 'Себе', scopes: ['kp'] }, ENGINEER),
      await adminGet('/api/admin/api-keys/calls', ENGINEER),
    ]) assert.equal(res.statusCode, 403)
    assert.equal((await app.inject({ method: 'GET', url: '/api/admin/api-keys' })).statusCode, 401)
    assert.equal((await adminPost(`/api/admin/api-keys/${MISSING_ID}/revoke`)).statusCode, 404)
    assert.equal((await adminPost('/api/admin/api-keys/not-a-uuid', { name: 'x' })).statusCode, 404)
  })

  it('права: открытые ресурсы работают, чужой — 403; правка прав — со следующего запроса; журнал вызовов', async () => {
    const { key, secret } = await issue({ name: 'Тендерный отдел', scopes: ['kp'] })
    assert.deepEqual((await rates('health', secret)).json(), { ok: true, resources: ['kp'] })
    const kp = await rates('kp', secret)
    assert.equal(kp.statusCode, 200, kp.body)
    assert.equal(kp.json().rows.length, 3)
    const supply = await rates('supply', secret)
    assert.equal(supply.statusCode, 403)
    assert.match(supply.json().error, /не открыт/)
    assert.equal((await app.inject({ method: 'GET', url: `/api/rates/kp?key=${secret}` })).statusCode, 200, 'ключ в адресе — для Excel')
    assert.equal((await rates('kp', `${secret}x`)).statusCode, 401)

    const journal = await calls(`?key=${key.id}`)
    assert.deepEqual(journal.calls.map((c) => [c.resource, c.status, c.rows, c.reason]),
      [['kp', 200, 3, ''], ['supply', 403, null, 'forbidden_resource'], ['kp', 200, 3, ''], ['health', 200, null, '']])
    assert.equal(journal.calls[0].keyName, 'Тендерный отдел')
    assert.ok(journal.calls.every((c) => typeof c.ms === 'number' && c.ip))
    assert.deepEqual((await calls(`?key=${key.id}&errors=1`)).calls.map((c) => c.status), [403])
    const page = await calls(`?key=${key.id}&limit=2`)
    assert.equal(page.hasMore, true)
    assert.deepEqual((await calls(`?key=${key.id}&limit=2&before=${page.calls[1].id}`)).calls.map((c) => c.resource), ['kp', 'health'])
    const row = (await list()).keys.find((k) => k.id === key.id)
    assert.deepEqual([row.callsDay, row.errorsDay], [4, 1])
    assert.ok(row.lastUsedAt)

    const upd = await adminPost(`/api/admin/api-keys/${key.id}`, { name: 'Тендерный отдел (снабжение)', scopes: ['supply'] })
    assert.equal(upd.statusCode, 200, upd.body)
    assert.deepEqual([upd.json().key.name, upd.json().key.scopes, upd.json().key.updatedByName], ['Тендерный отдел (снабжение)', ['supply'], 'Админов Админ Админович'])
    assert.equal((await rates('supply', secret)).statusCode, 200)
    assert.equal((await rates('kp', secret)).statusCode, 403)
  })

  it('EstiMat: отдельный ключ, права persisted-only, запрет API расценок и смены семейства', async () => {
    const mixed = await adminPost('/api/admin/api-keys', { name: 'Недопустимый совмещённый ключ', scopes: ['kp','estimat'] })
    assert.equal(mixed.statusCode, 400)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Двойной scope', scopes: ['estimat','estimat'] })).statusCode, 400)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Не администратор', scopes: ['estimat'] }, ENGINEER)).statusCode, 403)
    const { key, secret } = await issue({ name: 'Синтетический ключ EstiMat', scopes: ['estimat'] })
    assert.match(secret, /^osp_est_[A-Za-z0-9_-]{43}$/)
    assert.equal(key.prefix, secret.slice(0,16))
    assert.deepEqual(key.scopes, ['estimat'])
    assert.equal(key.source, 'portal')
    const hash = lib.hashKey(secret)
    assert.equal(internal(`select count(*) from osp_private.api_keys where key_hash = '${hash}' and scopes = array['estimat']`), '1')
    const state = await list()
    assert.equal(state.resources.find((r) => r.code === 'estimat').path, '/api/integration/v1/tenders')
    assert.ok(!JSON.stringify(state).includes(secret))
    const resolved = await app.apiKeys.resolveEstimat(secret)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.key.id, key.id)
    assert.deepEqual(resolved.key.resources, ['estimat'])
    supa.reset()
    for (const resource of ['health','kp','supply','larix','estimat']) {
      const r = await rates(resource, secret)
      assert.equal(r.statusCode, 403, resource)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE')
    }
    assert.equal((await app.inject({ method: 'GET', url: '/api/rates', headers: { 'x-api-key': secret } })).statusCode, 403)
    assert.ok(!supa.requests.some((r) => /rates_registry/.test(r.path)))
    assert.equal((await calls(`?key=${key.id}`)).calls.length, 6)
    assert.ok((await calls(`?key=${key.id}`)).calls.every((r) => r.status === 403 && r.reason === 'forbidden_resource'))
    assert.ok(!logs.join('\n').includes(secret.slice(16)))

    const rate = await issue({ name: 'Обычный отдельный ключ', scopes: ['kp'] })
    assert.equal((await app.apiKeys.resolveEstimat(rate.secret)).reason, 'forbidden_resource')
    for (const [row, scopes] of [[rate.key, ['estimat']], [key, ['kp']]]) {
      const r = await adminPost(`/api/admin/api-keys/${row.id}`, { scopes })
      assert.equal(r.statusCode, 409)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE_FAMILY')
      assert.throws(() => internal(`update osp_private.api_keys set scopes = array['${scopes[0]}'] where id = '${row.id}'`), /api_keys_scope_family|Тип ключа API нельзя менять/)
    }
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['estimat','supply'] })).statusCode, 400)
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { note: 'Только пилот' })).statusCode, 200)
    assert.deepEqual((await rates('health', rate.secret)).json(), { ok: true, resources: ['kp'] })
    assert.equal((await rates('estimat', rate.secret)).statusCode, 404)
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = '${key.id}'`)
    assert.equal((await app.apiKeys.resolveEstimat(secret)).reason, 'expired')
    await adminPost(`/api/admin/api-keys/${key.id}/revoke`)
    assert.equal((await app.apiKeys.resolveEstimat(secret)).reason, 'revoked')
    await adminPost(`/api/admin/api-keys/${key.id}/delete`)
    assert.equal((await app.apiKeys.resolveEstimat(secret)).reason, 'revoked')
    // Даже удалённый из списка ключ сохраняет метаданные: откат не удаляет строку или журнал.
    assert.throws(() => sql(SCOPE_ROLLBACK), /Откат запрещён/)
    assert.doesNotMatch(sql(SCOPE_CHECK), /^FAIL /m)
    assert.equal(internal(`select count(*) from osp_private.api_keys where id = '${key.id}' and deleted_at is not null`), '1')
    assert.equal(internal(`select count(*) from osp_private.api_key_calls where key_id = '${key.id}'`), '6')
  })

  it('миграция выгрузки заявок 20270327: до применения выпуск отказывает, повтор безопасен, откат до выпуска возвращает 20270320', async () => {
    assert.equal(DR_BACKUP_CHECK, DR_CHECK)
    const verify = () => {
      const result = sql(DR_CHECK)
      assert.doesNotMatch(result, /^FAIL /m, result)
      assert.equal(result.split('\n').filter((l) => l.startsWith('OK ')).length, 3)
    }
    const before = sql(DR_CHECK)
    assert.match(before, /^FAIL .*права ключа/m, 'до миграции прав doc_review нет')
    assert.match(before, /^FAIL .*блокирует триггер/m, 'триггер ещё не знает doc_review')
    assert.match(before, /^OK .*таблицы закрыты/m)
    const early = await adminPost('/api/admin/api-keys', { name: 'До миграции выгрузки', scopes: ['doc_review'] })
    assert.equal(early.statusCode, 503, early.body)
    assert.equal(early.json().code, 'OSP_API_KEY_SCOPE_MISSING')
    assert.match(early.json().error, /20270327_api_keys_doc_review/)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Расценки до миграции', scopes: ['kp'] })).statusCode, 200)

    sql(DR_MIGRATION)
    sql(DR_MIGRATION)
    verify()
    // Проверка 20270320 после 20270327 остаётся зелёной (на проде её запускают и после выкатки): ограничение с ветвью
    // doc_review не должно давать ложный FAIL; ключи прежних семей допустимы по-прежнему.
    const old320 = sql(SCOPE_CHECK)
    assert.doesNotMatch(old320, /^FAIL /m, old320)
    assert.equal(old320.split('\n').filter((l) => l.startsWith('OK ')).length, 3)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'EstiMat после миграции', scopes: ['estimat'] })).statusCode, 200)
    // Откат до выпуска ключей выгрузки возвращает состояние 20270320, повтор миграции — снова 20270327.
    sql(DR_ROLLBACK)
    assert.match(sql(DR_CHECK), /^FAIL /m)
    const old = sql(SCOPE_CHECK)
    assert.doesNotMatch(old, /^FAIL /m, old)
    assert.equal(old.split('\n').filter((l) => l.startsWith('OK ')).length, 3)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'После отката', scopes: ['doc_review'] })).statusCode, 503)
    sql(DR_MIGRATION)
    verify()
    assert.equal(internal("select count(*) from osp_private.api_keys where name = 'EstiMat после миграции' and scopes = array['estimat']"), '1')
  })

  it('миграция ключа «Тендеры» 20270328: до применения выпуск отказывает, повтор безопасен, проверки 20270327 зелёные, откат после выпуска отказывает', async () => {
    assert.equal(TN_BACKUP_CHECK, TN_CHECK)
    assert.match(sql(TN_CHECK), /^FAIL .*права ключа/m, 'до миграции прав tenders нет')
    const early = await adminPost('/api/admin/api-keys', { name: 'Робот тендеров до миграции', scopes: ['tenders'] })
    assert.equal(early.statusCode, 503, early.body)
    assert.match(early.json().error, /20270328_api_keys_tenders/)
    sql(TN_MIGRATION)
    sql(TN_MIGRATION)
    for (const check of [TN_CHECK, DR_CHECK, SCOPE_CHECK]) {
      const result = sql(check)
      assert.doesNotMatch(result, /^FAIL /m, result)
    }
    for (const scopes of [['tenders', 'kp'], ['tenders', 'doc_review'], ['tenders', 'tenders']]) {
      assert.equal((await adminPost('/api/admin/api-keys', { name: 'Смешанный', scopes })).statusCode, 400, JSON.stringify(scopes))
    }
    const { key, secret } = await issue({ name: 'Робот тендеров', scopes: ['tenders'] })
    assert.deepEqual([key.scopes, key.source, key.status], [['tenders'], 'portal', 'active'])
    const found = await app.apiKeys.resolveService(secret, 'tenders')
    assert.deepEqual([found.ok, found.key.id, found.key.resources], [true, key.id, ['tenders']])
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'forbidden_resource', 'ключ «Тендеры» — не ключ выгрузки')
    assert.equal((await rates('health', secret)).statusCode, 403, 'API расценок ключу «Тендеры» закрыт')
    assert.throws(() => sql(TN_ROLLBACK), /Откат запрещён/)
    assert.doesNotMatch(sql(TN_CHECK), /^FAIL /m)
  })

  it('журнал вызовов: «только ошибки» показывает и строки с причиной, даже с кодом 2xx (обрыв скачивания выгрузки); у ключей расценок отбор прежний', async () => {
    const { key } = await issue({ name: 'ПК для журнала причин', scopes: ['doc_review'] })
    const log = (resource, status, reason) => app.apiKeys.logCall({ keyId: key.id, resource, status, rows: null, ms: 5, ip: '203.0.113.7', reason })
    log('doc_review:file', 200, null)
    log('doc_review:file', 206, null)
    log('doc_review:file', 200, 'aborted') // скачивание оборвано посреди тела: заголовки уже ушли, код журнала — 200
    log('doc_review:file', 409, 'file_changed')
    log('doc_review:file', 410, 'file_missing')
    log('doc_review:file', 416, 'range')
    log('doc_review:file', 429, 'download_limit')
    log('doc_review:file', 503, 'storage_unavailable')
    log('doc_review:file', 503, 'storage_mismatch')
    log('doc_review:index', 304, null)
    log('doc_review:index', 200, null)
    const all = await calls(`?key=${key.id}`)
    assert.equal(all.calls.length, 11)
    const errors = await calls(`?key=${key.id}&errors=1`)
    assert.deepEqual(errors.calls.map((c) => [c.status, c.reason]).sort(), [
      [200, 'aborted'], [409, 'file_changed'], [410, 'file_missing'], [416, 'range'], [429, 'download_limit'], [503, 'storage_mismatch'], [503, 'storage_unavailable'],
    ].sort(), 'успешные 200, 206 и 304 без причины в отбор не входят, строка обрыва — входит')
    // Число ошибок за сутки в списке ключей считается по тому же правилу, что и отбор: цифра и отбор не расходятся.
    const row = (await list()).keys.find((k) => k.id === key.id)
    assert.deepEqual([row.callsDay, row.errorsDay], [11, 7])
    // Постраничный просмотр отбора не теряет строк.
    const page = await calls(`?key=${key.id}&errors=1&limit=3`)
    assert.equal(page.hasMore, true)
    const rest = await calls(`?key=${key.id}&errors=1&limit=10&before=${page.calls[2].id}`)
    assert.equal(page.calls.length + rest.calls.length, 7)
    // Ключ расценок: причина бывает только у отказов, поэтому отбор прежний — успешные вызовы без причины не показываются.
    const rate = await issue({ name: 'Расценки для журнала причин', scopes: ['kp'] })
    assert.equal((await rates('kp', rate.secret)).statusCode, 200)
    assert.equal((await rates('supply', rate.secret)).statusCode, 403)
    assert.equal((await rates('kp', `${rate.secret}x`)).statusCode, 401)
    const rateErrors = await calls(`?key=${rate.key.id}&errors=1`)
    assert.deepEqual(rateErrors.calls.map((c) => [c.status, c.reason]), [[403, 'forbidden_resource']])
    assert.equal((await calls(`?key=${rate.key.id}`)).calls.length, 2)
  })

  it('ограничение БД: пустой, смешанный, двойной scope и env EstiMat не принимаются; без пропуска записи нет', () => {
    const insert = (scopes, source, name) => `insert into osp_private.api_keys(name,key_prefix,key_hash,scopes,source)
      values ('${name}','test','${lib.hashKey(name)}',${scopes},'${source}')`
    for (const [scopes, source, name] of [
      ["ARRAY[]::text[]",'portal','Пустые права'],
      ["ARRAY['kp','estimat']",'portal','Смешанные права'],
      ["ARRAY['estimat','estimat']",'portal','Двойной EstiMat'],
      ["ARRAY['estimat']",'env','EstiMat из среды'],
      ["ARRAY['kp',null]::text[]",'portal','Пустой элемент'],
      ["ARRAY['doc_review']",'env','Выгрузка из среды'],
      ["ARRAY['kp','doc_review']",'portal','Расценки и выгрузка'],
      ["ARRAY['doc_review','estimat']",'portal','Выгрузка и EstiMat'],
      ["ARRAY['doc_review','doc_review']",'portal','Двойная выгрузка'],
      ["ARRAY['doc_review',null]::text[]",'portal','Пустой элемент выгрузки'],
    ]) assert.throws(() => internal(insert(scopes, source, name)), /api_keys_scopes_check/)
    assert.throws(() => sql("set application_name = 'osp-api';\n" + insert("ARRAY['estimat']", 'portal', 'Без пропуска')), /row-level security policy/)
    assert.throws(() => sql("set application_name = 'osp-api';\n" + insert("ARRAY['doc_review']", 'portal', 'Выгрузка без пропуска')), /row-level security policy/)
  })

  it('триггер семьи ключа: расценки, EstiMat и выгрузка заявок друг в друга не переводятся', () => {
    const insert = (scopes, name) => `insert into osp_private.api_keys(name,key_prefix,key_hash,scopes,source)
      values ('${name}','test','${lib.hashKey(name)}',${scopes},'portal')`
    const rows = { rate: 'Семья: расценки', estimat: 'Семья: EstiMat', docs: 'Семья: выгрузка' }
    internal(insert("ARRAY['kp','larix']", rows.rate))
    internal(insert("ARRAY['estimat']", rows.estimat))
    internal(insert("ARRAY['doc_review']", rows.docs))
    const set = (name, scopes) => internal(`update osp_private.api_keys set scopes = ${scopes} where name = '${name}'`)
    try {
      for (const [name, to] of [
        [rows.rate, "ARRAY['doc_review']"], [rows.docs, "ARRAY['kp']"], [rows.docs, "ARRAY['estimat']"], [rows.estimat, "ARRAY['doc_review']"],
      ]) assert.throws(() => set(name, to), /api_keys_scope_family|Тип ключа API нельзя менять/, `${name} → ${to}`)
      // Внутри семьи правка возможна.
      set(rows.rate, "ARRAY['supply']")
      set(rows.docs, "ARRAY['doc_review']")
      assert.equal(internal(`select scopes::text from osp_private.api_keys where name = '${rows.rate}'`), '{supply}')
    } finally {
      internal(`delete from osp_private.api_keys where name in ('${Object.values(rows).join("','")}')`)
    }
  })

  it('выгрузка заявок: ключ портала с одним правом doc_review, права не смешиваются, расценок не открывает, откат миграции отказывает', async () => {
    for (const scopes of [['kp', 'doc_review'], ['doc_review', 'estimat'], ['doc_review', 'doc_review'], ['larix', 'supply', 'doc_review']]) {
      const mixed = await adminPost('/api/admin/api-keys', { name: 'Недопустимая смесь', scopes })
      // Тело не проходит проверку формата (zod) до хранилища; код OSP_API_KEY_SCOPES — у самого хранилища (api-keys-source).
      assert.equal(mixed.statusCode, 400, scopes.join('+'))
      assert.deepEqual(mixed.json(), { error: 'Invalid request body' }, scopes.join('+'))
    }
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Не администратор', scopes: ['doc_review'] }, ENGINEER)).statusCode, 403)
    const { key, secret } = await issue({ name: 'ПК юриста ОСП, к. 305', scopes: ['doc_review'], note: 'Программа выгрузки' })
    assert.match(secret, /^osp_[A-Za-z0-9_-]{43}$/)
    assert.doesNotMatch(secret, /^osp_est_/)
    assert.equal(key.prefix, secret.slice(0, 12))
    assert.deepEqual([key.scopes, key.source, key.status], [['doc_review'], 'portal', 'active'])
    const hash = lib.hashKey(secret)
    assert.equal(internal(`select count(*) from osp_private.api_keys where key_hash = '${hash}' and scopes = array['doc_review'] and source = 'portal'`), '1')

    // Перечень ресурсов для вкладки: у каждой записи свои адреса проверки и примера.
    const state = await list()
    assert.ok(!JSON.stringify(state).includes(secret))
    const byCode = Object.fromEntries(state.resources.map((r) => [r.code, r]))
    assert.deepEqual(Object.keys(byCode), ['kp', 'supply', 'larix', 'estimat', 'doc_review', 'tenders', 'dc_requests', 'dc_requests_create', ...lib.COUNTERPARTIES_SCOPES])
    assert.deepEqual([byCode.doc_review.label, byCode.doc_review.path, byCode.doc_review.checkPath, byCode.doc_review.examplePath],
      ['Заявки на проверку ДП/ДС: выгрузка', '/api/doc-review/v1', '/api/doc-review/v1/me', '/api/doc-review/v1/index'])
    for (const code of lib.RATE_RESOURCE_CODES) {
      assert.deepEqual([byCode[code].checkPath, byCode[code].examplePath], ['/api/rates/health', `/api/rates/${code}?limit=10`], code)
    }
    assert.equal(byCode.estimat.checkPath, '/api/integration/v1/tenders')
    assert.equal(byCode.estimat.examplePath, '/api/integration/v1/tenders?estimatProjectId=<UUID-проекта>&active=true')
    for (const r of state.resources) assert.ok(r.hint && r.label && r.path.startsWith('/api/'), r.code)

    // Проверка ключа выгрузки: действует, только семья doc_review, только ключ портала.
    const found = await app.apiKeys.resolveDocReview(secret)
    assert.equal(found.ok, true)
    assert.equal(found.key.id, key.id)
    assert.deepEqual(found.key.resources, ['doc_review'])
    assert.equal(await app.apiKeys.resolveDocReview(`${secret}x`), null, 'неизвестный ключ')
    const rate = await issue({ name: 'Обычные расценки', scopes: ['kp'] })
    const est = await issue({ name: 'Ключ EstiMat рядом', scopes: ['estimat'] })
    assert.equal((await app.apiKeys.resolveDocReview(rate.secret)).reason, 'forbidden_resource', 'ключ расценок выгрузку не открывает')
    assert.equal((await app.apiKeys.resolveDocReview(est.secret)).reason, 'forbidden_resource', 'ключ EstiMat выгрузку не открывает')
    assert.equal((await app.apiKeys.resolveEstimat(secret)).reason, 'forbidden_resource', 'ключ выгрузки EstiMat не открывает')

    // /api/rates/*: ключ выгрузки не открывает ничего, даже health; данные расценок не читаются; отказ — в журнале.
    supa.reset()
    for (const resource of ['health', 'kp', 'supply', 'larix', 'estimat', 'doc_review']) {
      const r = await rates(resource, secret)
      assert.equal(r.statusCode, 403, resource)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE', resource)
      assert.match(r.json().error, /выгрузки заявок/)
    }
    assert.equal((await app.inject({ method: 'GET', url: '/api/rates', headers: { 'x-api-key': secret } })).statusCode, 403)
    assert.equal((await app.inject({ method: 'GET', url: `/api/rates/kp?key=${secret}` })).statusCode, 403, 'ключ в адресе тем более')
    assert.ok(!supa.requests.some((r) => /rates_registry/.test(r.path)))
    const journal = (await calls(`?key=${key.id}`)).calls
    assert.equal(journal.length, 8)
    assert.ok(journal.every((c) => c.status === 403 && c.reason === 'forbidden_resource'))
    assert.ok(!logs.join('\n').includes(secret.slice(12)), 'ключа нет в журнале службы')

    // Ресурса doc_review у расценок нет: «нет такого ресурса», как у любого неизвестного.
    const unknown = await rates('doc_review', rate.secret)
    assert.equal(unknown.statusCode, 404)
    assert.match(unknown.json().error, /Неизвестный ресурс «doc_review»\. Доступны: kp, supply, larix$/)
    assert.deepEqual((await rates('health', rate.secret)).json(), { ok: true, resources: ['kp'] })

    // Тип выданного ключа не меняется ни API, ни базой; правка названия, примечания и срока — можно.
    for (const [row, scopes] of [[rate.key, ['doc_review']], [key, ['kp']], [key, ['estimat']], [est.key, ['doc_review']]]) {
      const r = await adminPost(`/api/admin/api-keys/${row.id}`, { scopes })
      assert.equal(r.statusCode, 409, `${row.name} → ${scopes}`)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE_FAMILY')
    }
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['kp', 'doc_review'] })).statusCode, 400)
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['doc_review'], note: 'Кабинет 305' })).statusCode, 200)
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { expiresOn: '2099-12-31' })).statusCode, 200)
    assert.equal((await app.apiKeys.resolveDocReview(secret)).ok, true)

    // Срок, отзыв, удаление — как у остальных ключей.
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = '${key.id}'`)
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'expired')
    internal(`update osp_private.api_keys set expires_on = null where id = '${key.id}'`)
    assert.equal((await app.apiKeys.resolveDocReview(secret)).ok, true)
    await adminPost(`/api/admin/api-keys/${key.id}/revoke`, { reason: 'Замена ПК' })
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'revoked')
    await adminPost(`/api/admin/api-keys/${key.id}/delete`)
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'revoked')

    // Откат 20270327 после выпуска (даже отозванного и удалённого ключа) отказывает: данные не удаляются.
    assert.throws(() => sql(DR_ROLLBACK), /Откат запрещён.*doc_review/)
    assert.doesNotMatch(sql(DR_CHECK), /^FAIL /m)
    assert.equal(internal(`select count(*) from osp_private.api_keys where id = '${key.id}' and deleted_at is not null and scopes = array['doc_review']`), '1')
    assert.equal(internal(`select count(*) from osp_private.api_key_calls where key_id = '${key.id}'`), '8')
  })

  it('миграция «Контрагенты» 20270331: после 20270328 («Тендеры») сохраняет семейство tenders; до применения выпуск отказывает, повтор безопасен, проверка зелёная, откат до выпуска возвращает 20270328', async () => {
    const verify = () => {
      const result = sql(CP_CHECK)
      assert.doesNotMatch(result, /^FAIL /m, result)
      assert.equal(result.split('\n').filter((l) => l.startsWith('OK ')).length, 4)
    }
    // Порядок как на проде: 20270328 применена раньше (повтор безопасен), ключ «Тендеры» уже выдан — миграция 20270331 пересоздаёт CHECK
    // списком литералов и без семейства tenders не создала бы ограничение (или тихо выбросила бы семейство).
    sql(TN_MIGRATION)
    assert.match(sql(CP_CHECK), /^FAIL .*Контрагенты/m, 'до миграции прав «Контрагентов» нет')
    const tn = await issue({ name: 'Тендеры до миграции «Контрагентов»', scopes: ['tenders'] })
    const tendersOk = async (label) => {
      assert.equal((await app.apiKeys.resolveService(tn.secret, 'tenders')).ok, true, `${label}: выданный ключ «Тендеры» действует`)
      assert.equal((await adminPost('/api/admin/api-keys', { name: `Тендеры ${label}`, scopes: ['tenders'] })).statusCode, 200, `${label}: ключ «Тендеры» выпускается`)
      const result = sql(TN_CHECK)
      assert.doesNotMatch(result, /^FAIL /m, `${label}: проверка 20270328\n${result}`)
      assert.equal(internal(`select count(*) from osp_private.api_keys where id = '${tn.key.id}' and scopes = array['tenders']`), '1')
      for (const scopes of [['tenders', 'counterparties_read'], ['tenders', 'kp']]) {
        assert.equal((await adminPost('/api/admin/api-keys', { name: 'Смесь с «Тендерами»', scopes })).statusCode, 400, JSON.stringify(scopes))
      }
    }
    const early = await adminPost('/api/admin/api-keys', { name: 'До миграции «Контрагентов»', scopes: ['counterparties_read'] })
    assert.equal(early.statusCode, 503, early.body)
    assert.equal(early.json().code, 'OSP_API_KEY_SCOPE_MISSING')
    assert.match(early.json().error, /20270331_api_keys_counterparties/)
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Выгрузка до миграции «Контрагентов»', scopes: ['doc_review'] })).statusCode, 200)

    sql(CP_MIGRATION)
    sql(CP_MIGRATION)
    verify()
    // Прежние проверки остаются зелёными, прежние ключи — на месте (в том числе «Тендеры»).
    assert.doesNotMatch(sql(DR_CHECK), /^FAIL /m)
    assert.doesNotMatch(sql(SCOPE_CHECK), /^FAIL /m)
    await tendersOk('после 20270331')
    // Откат до выпуска — состояние 20270328 (с «Тендерами»); повтор — снова 20270331.
    sql(CP_ROLLBACK)
    assert.match(sql(CP_CHECK), /^FAIL /m)
    await tendersOk('после отката 20270331')
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'После отката «Контрагентов»', scopes: ['counterparties_read'] })).statusCode, 503)
    sql(CP_MIGRATION)
    verify()
    await tendersOk('после повторного наката 20270331')
    assert.equal(internal("select count(*) from osp_private.api_keys where name = 'Выгрузка до миграции «Контрагентов»' and scopes = array['doc_review']"), '1')
  })

  it('миграция ключа «Заявки на ДС» 20270418: до применения выпуск отказывает, повтор безопасен, прежние проверки зелёные; откат до выпуска возвращает 20270331, после — отказывает', async () => {
    const verify = () => {
      for (const check of [DC_CHECK, CP_CHECK, TN_CHECK, DR_CHECK, SCOPE_CHECK]) {
        const result = sql(check)
        assert.doesNotMatch(result, /^FAIL /m, result)
      }
    }
    assert.equal(DC_BACKUP_CHECK, DC_CHECK)
    assert.match(sql(DC_CHECK), /^FAIL .*права ключа/m, 'до миграции прав dc_requests нет')
    const early = await adminPost('/api/admin/api-keys', { name: 'Робот ДС до миграции', scopes: ['dc_requests'] })
    assert.equal(early.statusCode, 503, early.body)
    assert.match(early.json().error, /20270418_api_keys_dc_requests/)
    const tn = await issue({ name: 'Тендеры до ключа «Заявки на ДС»', scopes: ['tenders'] })
    const cp = await issue({ name: 'Контрагенты до ключа «Заявки на ДС»', scopes: ['counterparties_read'] })
    sql(DC_MIGRATION)
    sql(DC_MIGRATION)
    verify()
    sql(DC_ROLLBACK)
    assert.match(sql(DC_CHECK), /^FAIL /m)
    assert.doesNotMatch(sql(CP_CHECK), /^FAIL /m, 'после отката — состояние 20270331')
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'После отката «Заявок на ДС»', scopes: ['dc_requests'] })).statusCode, 503)
    sql(DC_MIGRATION)
    verify()
    for (const scopes of [['dc_requests', 'kp'], ['dc_requests', 'tenders'], ['dc_requests', 'counterparties_read'], ['dc_requests', 'dc_requests']]) {
      assert.equal((await adminPost('/api/admin/api-keys', { name: 'Смешанный', scopes })).statusCode, 400, JSON.stringify(scopes))
    }
    const { key, secret } = await issue({ name: 'Робот ДС', scopes: ['dc_requests'] })
    assert.deepEqual([key.scopes, key.source, key.status], [['dc_requests'], 'portal', 'active'])
    // Служебный допуск: свой раздел или любой служебный (шлюз); чужие маршруты и прочие API ключ не открывает.
    for (const scope of ['dc_requests', null]) {
      const found = await app.apiKeys.resolveService(secret, scope)
      assert.deepEqual([found.ok, found.key.id, found.key.resources], [true, key.id, ['dc_requests']], String(scope))
    }
    assert.deepEqual((await app.apiKeys.resolveService(tn.secret)).key.resources, ['tenders'])
    assert.equal((await app.apiKeys.resolveService(secret, 'tenders')).reason, 'forbidden_resource')
    assert.equal((await app.apiKeys.resolveService(tn.secret, 'dc_requests')).reason, 'forbidden_resource')
    assert.deepEqual([(await app.apiKeys.resolveService(cp.secret)).reason, (await app.apiKeys.resolveService(cp.secret)).key.resources], ['forbidden_resource', []])
    await assert.rejects(app.apiKeys.resolveService(secret, 'kp'), /неизвестный служебный раздел/)
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'forbidden_resource')
    assert.equal((await app.apiKeys.resolveCounterparties(secret)).reason, 'forbidden_resource')
    const health = await rates('health', secret)
    assert.equal(health.statusCode, 403)
    assert.match(health.json().error, /«Заявки на ДС» не предназначен для API расценок/)
    // Тип выданного ключа не меняется ни через API, ни в базе; из настроек сервера такого ключа не бывает.
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['tenders'] })).json().code, 'OSP_API_KEY_SCOPE_FAMILY')
    assert.throws(() => internal(`update osp_private.api_keys set scopes = array['dc_requests'] where id = '${tn.key.id}'`), /api_keys_scope_family|Тип ключа API нельзя менять/)
    assert.throws(() => internal(`insert into osp_private.api_keys(name,key_prefix,key_hash,scopes,source)
      values ('ДС из среды','test','${lib.hashKey('ДС из среды')}',ARRAY['dc_requests'],'env')`), /api_keys_scopes_check/)
    // Отозванный: журнал узнаёт раздел ключа.
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}/revoke`, {})).statusCode, 200)
    const revoked = await app.apiKeys.resolveService(secret)
    assert.deepEqual([revoked.ok, revoked.reason, revoked.key.resources], [false, 'revoked', ['dc_requests']])
    assert.throws(() => sql(DC_ROLLBACK), /Откат запрещён.*dc_requests/)
    verify()
  })

  it('миграция клиентского ключа 20270419: до применения выпуск отказывает; служебный допуск и чужие API ключ не открывает; после выпуска откат отказывает', async () => {
    // Таблица заявок — на неё ссылается запись «какой ключ создал заявку»; полный путь — tests/osp-api/dc-requests-create.test.mjs.
    sql('create table if not exists public.dc_requests (id uuid primary key)')
    assert.match(sql(DCC_CHECK), /^FAIL .*права ключа/m, 'до миграции прав dc_requests_create нет')
    const early = await adminPost('/api/admin/api-keys', { name: 'Клиент до миграции', scopes: ['dc_requests_create'] })
    assert.equal(early.statusCode, 503, early.body)
    assert.match(early.json().error, /20270419_api_keys_dc_requests_create/)
    const full = await issue({ name: 'Полный «Заявки на ДС»', scopes: ['dc_requests'] })
    sql(DCC_MIGRATION)
    sql(DCC_ROLLBACK)
    assert.doesNotMatch(sql(DC_CHECK), /^FAIL /m, 'после отката — состояние 20270418')
    sql(DCC_MIGRATION)
    const verify = () => { for (const check of [DCC_CHECK, DC_CHECK, CP_CHECK, TN_CHECK, DR_CHECK, SCOPE_CHECK]) assert.doesNotMatch(sql(check), /^FAIL /m) }
    verify()
    for (const other of ['kp', 'dc_requests', 'tenders', 'counterparties_read', 'dc_requests_create']) {
      assert.equal((await adminPost('/api/admin/api-keys', { name: 'Смешанный', scopes: ['dc_requests_create', other] })).statusCode, 400, other)
    }
    const { key, secret } = await issue({ name: 'ООО «Клиент»', scopes: ['dc_requests_create'] })
    assert.deepEqual([key.scopes, key.source, key.status], [['dc_requests_create'], 'portal', 'active'])
    const own = await app.apiKeys.resolveService(secret, 'dc_requests_create')
    assert.deepEqual([own.ok, own.key.id, own.key.resources], [true, key.id, ['dc_requests_create']])
    // Шлюз данных спрашивает допуск без раздела: клиентский ключ его не получает.
    for (const scope of [null, 'dc_requests', 'tenders']) {
      const found = await app.apiKeys.resolveService(secret, scope)
      assert.deepEqual([found.ok, found.reason], [false, 'forbidden_resource'], String(scope))
    }
    assert.equal((await app.apiKeys.resolveService(full.secret, 'dc_requests_create')).reason, 'forbidden_resource', 'полный ключ — другой тип')
    assert.equal((await app.apiKeys.resolveDocReview(secret)).reason, 'forbidden_resource')
    assert.equal((await app.apiKeys.resolveCounterparties(secret)).reason, 'forbidden_resource')
    assert.equal((await rates('health', secret)).statusCode, 403)
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['dc_requests'] })).json().code, 'OSP_API_KEY_SCOPE_FAMILY')
    assert.throws(() => sql(DCC_ROLLBACK), /Откат запрещён.*dc_requests_create/)
    verify()
  })

  it('«Контрагенты»: ключ портала с любым непустым подмножеством трёх прав, без смешения; расценок, EstiMat и выгрузку не открывает и они его не открывают', async () => {
    const [read, focusRead, focusImport] = lib.COUNTERPARTIES_SCOPES
    // Недопустимые наборы не проходят проверку формата (zod): смесь с другими семействами, неизвестное право, пусто.
    for (const scopes of [['kp', read], [focusRead, 'larix'], ['doc_review', read], [read, 'estimat'], [], ['counterparties_all'], [read, read, read, read]]) {
      const bad = await adminPost('/api/admin/api-keys', { name: 'Недопустимая смесь', scopes })
      assert.equal(bad.statusCode, 400, scopes.join('+'))
    }
    assert.equal((await adminPost('/api/admin/api-keys', { name: 'Не администратор', scopes: [read] }, ENGINEER)).statusCode, 403)
    const all = await issue({ name: 'Система закупок: всё', scopes: [focusImport, read, focusRead], note: 'Сверка контрагентов' })
    assert.match(all.secret, /^osp_[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(all.key.scopes, [read, focusRead, focusImport], 'порядок — как в перечне ресурсов')
    assert.deepEqual([all.key.source, all.key.status], ['portal', 'active'])
    assert.equal(internal(`select count(*) from osp_private.api_keys where key_hash = '${lib.hashKey(all.secret)}' and scopes = array['${read}','${focusRead}','${focusImport}'] and source = 'portal'`), '1')
    const subsets = [[read], [focusRead], [focusImport], [read, focusRead], [read, focusImport], [focusRead, focusImport]]
    const issued = []
    for (const [i, scopes] of subsets.entries()) issued.push(await issue({ name: `Подмножество ${i + 1}`, scopes }))
    assert.deepEqual(issued.map((k) => k.key.scopes), subsets, 'любое непустое подмножество допустимо')

    // Перечень ресурсов для вкладки: подписи по-русски, один адрес проверки у трёх прав.
    const byCode = Object.fromEntries((await list()).resources.map((r) => [r.code, r]))
    assert.deepEqual([read, focusRead, focusImport].map((c) => byCode[c].label), ['Контрагенты — чтение', 'Отчёт Контур.Фокуса — чтение', 'Отчёт Контур.Фокуса — загрузка'])
    for (const c of lib.COUNTERPARTIES_SCOPES) assert.equal(byCode[c].checkPath, '/api/counterparties/v1/me', c)

    // Разрешение ключа для нового API: источник portal, семейство и точное право маршрута.
    const only = issued[0]
    assert.deepEqual((await app.apiKeys.resolveCounterparties(only.secret, read)).key.resources, [read])
    assert.equal((await app.apiKeys.resolveCounterparties(only.secret, null)).ok, true, 'любое право семейства — для /me')
    const noRight = await app.apiKeys.resolveCounterparties(only.secret, focusRead)
    assert.deepEqual([noRight.ok, noRight.reason, noRight.missing], [false, 'forbidden_resource', 'right'])
    assert.equal(await app.apiKeys.resolveCounterparties(`${only.secret}x`, read), null, 'неизвестный ключ')
    await assert.rejects(app.apiKeys.resolveCounterparties(only.secret, 'kp'), /неизвестное право/)
    // Чужие семейства «Контрагентов» не открывают — и наоборот.
    const rate = await issue({ name: 'Расценки рядом', scopes: ['kp'] })
    const est = await issue({ name: 'EstiMat рядом', scopes: ['estimat'] })
    const docs = await issue({ name: 'Выгрузка рядом', scopes: ['doc_review'] })
    for (const other of [rate, est, docs]) {
      const refused = await app.apiKeys.resolveCounterparties(other.secret, read)
      assert.deepEqual([refused.ok, refused.reason, refused.missing], [false, 'forbidden_resource', 'family'], other.key.name)
      assert.equal((await app.apiKeys.resolveCounterparties(other.secret, null)).ok, false, `${other.key.name}: и /me`)
    }
    assert.equal((await app.apiKeys.resolveDocReview(only.secret)).reason, 'forbidden_resource')
    assert.equal((await app.apiKeys.resolveEstimat(only.secret)).reason, 'forbidden_resource')
    // Ключ из настроек сервера «Контрагентов» не получает: он семейства rates.
    assert.equal((await app.apiKeys.resolveCounterparties(rate.secret, null)).missing, 'family')

    // /api/rates/*: ключ «Контрагентов» не открывает ничего, даже health; данные расценок не читаются; отказ — в журнале.
    supa.reset()
    for (const resource of ['health', 'kp', 'supply', 'larix', 'counterparties_read', 'counterparties']) {
      const r = await rates(resource, all.secret)
      assert.equal(r.statusCode, 403, resource)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE', resource)
      assert.match(r.json().error, /«Контрагентов»/)
    }
    assert.equal((await app.inject({ method: 'GET', url: '/api/rates', headers: { 'x-api-key': all.secret } })).statusCode, 403)
    assert.equal((await app.inject({ method: 'GET', url: `/api/rates/kp?key=${all.secret}` })).statusCode, 403, 'ключ в адресе тем более')
    assert.ok(!supa.requests.some((r) => /rates_registry/.test(r.path)))
    const journal = (await calls(`?key=${all.key.id}`)).calls
    assert.equal(journal.length, 8)
    assert.ok(journal.every((c) => c.status === 403 && c.reason === 'forbidden_resource'))
    assert.ok(!logs.join('\n').includes(all.secret.slice(12)), 'ключа нет в журнале службы')
    // Ключ расценок по-прежнему работает (в том числе health).
    assert.deepEqual((await rates('health', rate.secret)).json(), { ok: true, resources: ['kp'] })

    // Права правятся внутри семейства — со следующего запроса; тип выданного ключа не меняется ни API, ни базой.
    assert.equal((await adminPost(`/api/admin/api-keys/${only.key.id}`, { scopes: [read, focusRead] })).statusCode, 200)
    assert.equal((await app.apiKeys.resolveCounterparties(only.secret, focusRead)).ok, true)
    assert.equal((await adminPost(`/api/admin/api-keys/${only.key.id}`, { scopes: [focusImport] })).statusCode, 200)
    assert.equal((await app.apiKeys.resolveCounterparties(only.secret, read)).missing, 'right')
    for (const [row, scopes] of [[only.key, ['kp']], [only.key, ['doc_review']], [only.key, ['estimat']], [rate.key, [read]], [docs.key, [read]], [est.key, [focusRead]]]) {
      const r = await adminPost(`/api/admin/api-keys/${row.id}`, { scopes })
      assert.equal(r.statusCode, 409, `${row.name} → ${scopes}`)
      assert.equal(r.json().code, 'OSP_API_KEY_SCOPE_FAMILY')
    }
    assert.equal((await adminPost(`/api/admin/api-keys/${only.key.id}`, { scopes: ['kp', read] })).statusCode, 400)
    // База сама не даёт перевести ключ между семействами и смешать права.
    const set = (name, scopes) => internal(`update osp_private.api_keys set scopes = ${scopes} where name = '${name}'`)
    for (const [name, to] of [['Подмножество 1', "ARRAY['kp']"], ['Подмножество 1', "ARRAY['doc_review']"], ['Расценки рядом', `ARRAY['${read}']`], ['Выгрузка рядом', `ARRAY['${read}']`]]) {
      assert.throws(() => set(name, to), /api_keys_scope_family|api_keys_scopes_check|Тип ключа API нельзя менять/, `${name} → ${to}`)
    }
    set('Подмножество 2', `ARRAY['${read}','${focusImport}']`)
    for (const [scopes, source] of [
      ["ARRAY['counterparties_read']", 'env'], ["ARRAY['counterparties_read','kp']", 'portal'], ["ARRAY['counterparties_read','estimat']", 'portal'],
      ["ARRAY['counterparties_all']", 'portal'], ["ARRAY[]::text[]", 'portal'], ["ARRAY['counterparties_read',null]::text[]", 'portal'],
    ]) {
      assert.throws(() => internal(`insert into osp_private.api_keys(name,key_prefix,key_hash,scopes,source)
        values ('Недопустимо ${source}','test','${lib.hashKey(`${scopes}${source}`)}',${scopes},'${source}')`), /api_keys_scopes_check/, `${scopes} ${source}`)
    }

    // Срок (по Москве), отзыв, удаление — как у остальных ключей.
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = '${all.key.id}'`)
    assert.equal((await app.apiKeys.resolveCounterparties(all.secret, read)).reason, 'expired')
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date where id = '${all.key.id}'`)
    assert.equal((await app.apiKeys.resolveCounterparties(all.secret, read)).ok, true, 'последний день действия — сегодня по Москве')
    internal(`update osp_private.api_keys set expires_on = null where id = '${all.key.id}'`)
    assert.equal((await adminPost(`/api/admin/api-keys/${all.key.id}/revoke`, { reason: 'Замена системы' })).statusCode, 200)
    assert.equal((await app.apiKeys.resolveCounterparties(all.secret, read)).reason, 'revoked')
    assert.equal((await adminPost(`/api/admin/api-keys/${all.key.id}`, { scopes: [read] })).statusCode, 409, 'права отозванного не меняются')
    assert.equal((await adminPost(`/api/admin/api-keys/${all.key.id}/delete`)).statusCode, 200)
    assert.equal((await app.apiKeys.resolveCounterparties(all.secret, read)).reason, 'revoked')

    // Откат 20270331 после выпуска (даже отозванного и удалённого ключа) отказывает: данные не удаляются.
    assert.throws(() => sql(CP_ROLLBACK), /Откат запрещён.*Контрагенты/)
    assert.doesNotMatch(sql(CP_CHECK), /^FAIL /m)
    assert.equal(internal(`select count(*) from osp_private.api_keys where id = '${all.key.id}' and deleted_at is not null and scopes @> array['${read}']`), '1')
  })

  it('срок, отзыв, удаление: отказ 401 с причиной, в журнале — причина', async () => {
    const { key, secret } = await issue({ name: 'Подрядный отдел', scopes: ['kp'], expiresOn: '2099-12-31' })
    assert.equal(key.expiresOn, '2099-12-31')
    assert.equal((await rates('health', secret)).statusCode, 200)
    // Последний день действия — сегодня по Москве: ещё действует.
    const today = (await list()).today
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { expiresOn: today })).statusCode, 200)
    assert.equal((await rates('health', secret)).statusCode, 200)
    // Вчера: истёк (выпустить так нельзя — пишем в базу напрямую).
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = '${key.id}'`)
    const expired = await rates('kp', secret)
    assert.equal(expired.statusCode, 401)
    assert.equal(expired.json().code, 'OSP_API_KEY_EXPIRED')
    assert.equal((await list()).keys.find((k) => k.id === key.id).status, 'expired')
    // Продлить можно — и ключ снова действует.
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { expiresOn: null })).statusCode, 200)
    assert.equal((await rates('health', secret)).statusCode, 200)

    const revoked = await adminPost(`/api/admin/api-keys/${key.id}/revoke`, { reason: 'Ключ попал в общий чат' })
    assert.equal(revoked.statusCode, 200, revoked.body)
    assert.deepEqual([revoked.json().key.status, revoked.json().key.revokeReason, revoked.json().key.revokedByName],
      ['revoked', 'Ключ попал в общий чат', 'Админов Админ Админович'])
    const refused = await rates('kp', secret)
    assert.equal(refused.statusCode, 401)
    assert.equal(refused.json().code, 'OSP_API_KEY_REVOKED')
    assert.match(refused.json().error, /отозван/)
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}/revoke`)).json().key.revokeReason, 'Ключ попал в общий чат', 'повторный отзыв ничего не меняет')
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { scopes: ['kp', 'supply'] })).statusCode, 409, 'права отозванного не меняются')
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}`, { note: 'заменён ключом «Подрядный отдел 2»' })).statusCode, 200)

    const journal = await calls(`?key=${key.id}&errors=1`)
    assert.deepEqual(journal.calls.map((c) => [c.status, c.reason]), [[401, 'revoked'], [401, 'expired']])

    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}/delete`)).statusCode, 200)
    assert.ok(!(await list()).keys.some((k) => k.id === key.id), 'удалённого в списке нет')
    assert.equal((await rates('kp', secret)).json().code, 'OSP_API_KEY_REVOKED', 'удалённый ключ — отозван, а не неизвестен')
    assert.ok((await calls(`?key=${key.id}`)).calls.every((c) => c.keyDeleted), 'журнал удалённого остаётся')
    assert.equal((await adminPost(`/api/admin/api-keys/${key.id}/delete`)).statusCode, 404)

    // Удалить можно и действующий: он отзывается тем же действием.
    const live = await issue({ name: 'Временный', scopes: ['kp'] })
    assert.equal((await adminPost(`/api/admin/api-keys/${live.key.id}/delete`)).statusCode, 200)
    assert.equal((await rates('health', live.secret)).statusCode, 401)
  })

  it('ключи из настроек сервера: в списке, права — из строки, отозвать можно, убранный из строки — не действует', async () => {
    await makeApp(['rk-env-one:kp+larix', 'rk-env-two', 'rk-env-three:supply'])
    // Служба заносит ключи из настроек сама, фоном, при запуске: без ожидания первый запрос гоняется с этой записью
    // (тест то получал 503, то 200). Дожидаемся записи и убираем строки: состояние «в настройках есть, в списке ещё нет».
    for (let i = 0; i < 200 && internal("select count(*) from osp_private.api_keys where source = 'env'") !== '3'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(internal("select count(*) from osp_private.api_keys where source = 'env'"), '3', 'служба занесла ключи при запуске')
    internal("delete from osp_private.api_keys where source = 'env'")
    // Режим db (по умолчанию): пока ключа из настроек нет в списке, проверить его нечем — 503, а не допуск (src/lib/apiKeys.js).
    assert.equal((await rates('health', 'rk-env-one')).statusCode, 503)
    // Служба заносит их сама при запуске (фоном); повтор безопасен — здесь дожидаемся результата.
    assert.equal((await app.apiKeys.syncEnv()).registered, 3)
    const env = (await list()).keys.filter((k) => k.source === 'env').sort((a, b) => a.name.localeCompare(b.name))
    assert.deepEqual(env.map((k) => [k.name, k.prefix, k.scopes, k.status]), [
      ['Ключ из настроек сервера № 1', 'rk-e', ['kp', 'larix'], 'active'],
      ['Ключ из настроек сервера № 2', 'rk-e', ['kp', 'supply'], 'active'],
      ['Ключ из настроек сервера № 3', 'rk-e', ['supply'], 'active'],
    ])
    const [one, two, three] = env
    assert.ok(!internal('select string_agg(key_prefix, \',\') from osp_private.api_keys').includes('rk-env'), 'ключ целиком не хранится')

    assert.equal((await rates('kp', 'rk-env-one')).statusCode, 200)
    assert.equal((await rates('supply', 'rk-env-one')).statusCode, 403)
    const journal = await calls(`?key=${one.id}`)
    assert.deepEqual(journal.calls.map((c) => [c.resource, c.status]), [['supply', 403], ['kp', 200]])

    // Переименовать — можно, права и срок — только строкой на сервере.
    assert.equal((await adminPost(`/api/admin/api-keys/${one.id}`, { name: 'Тендерный отдел (старый ключ)' })).statusCode, 200)
    const env409 = await adminPost(`/api/admin/api-keys/${one.id}`, { scopes: ['kp', 'supply', 'larix'] })
    assert.equal(env409.statusCode, 409)
    assert.equal(env409.json().code, 'OSP_API_KEY_ENV')
    assert.equal((await adminPost(`/api/admin/api-keys/${one.id}`, { expiresOn: '2099-01-01' })).statusCode, 409)

    // Отозванный в портале не действует, хотя остался в строке.
    assert.equal((await adminPost(`/api/admin/api-keys/${two.id}/revoke`)).statusCode, 200)
    assert.equal((await rates('kp', 'rk-env-two')).json().code, 'OSP_API_KEY_REVOKED')

    // Перезапуск с другой строкой: права первого — из новой строки, третий убран — не действует.
    await makeApp(['rk-env-one:kp', 'rk-env-two'])
    assert.equal((await app.apiKeys.syncEnv()).registered, 2)
    const after = Object.fromEntries((await list()).keys.filter((k) => k.source === 'env').map((k) => [k.id, k]))
    assert.deepEqual([after[one.id].name, after[one.id].scopes, after[one.id].status], ['Тендерный отдел (старый ключ)', ['kp'], 'active'])
    assert.equal(after[two.id].status, 'revoked', 'возврат в строку отозванный ключ не оживляет')
    assert.equal(after[three.id].status, 'removed')
    assert.deepEqual((await rates('health', 'rk-env-one')).json(), { ok: true, resources: ['kp'] })
    const removed = await rates('health', 'rk-env-three')
    assert.equal(removed.statusCode, 401)
    assert.equal(removed.json().code, 'OSP_API_KEY_REMOVED')
    assert.equal((await rates('health', 'rk-env-two')).statusCode, 401)
  })

  it('ключ из настроек сервера не получает выгрузку заявок: запись с doc_review пропускается, а не становится ключом расценок', async () => {
    await makeApp(['rk-doc-env:doc_review', 'rk-doc-env-two:kp+doc_review', 'rk-doc-env-three:kp'])
    // В список заносится только запись без отдельного вида ключа; две остальные пропущены с ошибкой в журнале службы (без ключа).
    assert.equal((await app.apiKeys.syncEnv()).registered, 1)
    const skipped = logs.filter((line) => line.includes('запись пропущена — EstiMat и выгрузка заявок'))
    assert.equal(skipped.length, 2)
    assert.ok(skipped.every((line) => !line.includes('rk-doc-env')), 'ключей в журнале службы нет')
    const env = (await list()).keys.filter((k) => k.source === 'env')
    assert.ok(env.every((k) => !k.scopes.includes('doc_review')), 'в правах ключей из настроек doc_review нет')
    // Ни ключ целиком, ни его часть до «:» права расценок не получают: API расценок их не знает, проверки выгрузки нет.
    for (const secret of ['rk-doc-env:doc_review', 'rk-doc-env', 'rk-doc-env-two:kp+doc_review', 'rk-doc-env-two']) {
      assert.equal((await rates('health', secret)).statusCode, 401, secret)
      assert.equal(await app.apiKeys.resolveDocReview(secret), null, secret)
    }
    assert.deepEqual((await rates('health', 'rk-doc-env-three')).json(), { ok: true, resources: ['kp'] })
    assert.equal((await app.apiKeys.resolveDocReview('rk-doc-env-three')).reason, 'forbidden_resource', 'ключ из настроек выгрузку не открывает')
    assert.equal(internal("select count(*) from osp_private.api_keys where source = 'env' and scopes @> array['doc_review']"), '0')
  })

  it('ключ из настроек сервера не получает права «Контрагентов»: запись с counterparties_* пропускается, а не становится ключом расценок', async () => {
    await makeApp(['rk-cp-env:counterparties_read', 'rk-cp-env-two:kp+counterparties_focus_read', 'rk-cp-env-three:counterparties_focus_import+counterparties_read', 'rk-cp-env-four:kp'])
    assert.equal((await app.apiKeys.syncEnv()).registered, 1)
    const skipped = logs.filter((line) => line.includes('запись пропущена — EstiMat и выгрузка заявок'))
    assert.equal(skipped.length, 3)
    assert.ok(skipped.every((line) => !line.includes('rk-cp-env')), 'ключей в журнале службы нет')
    const env = (await list()).keys.filter((k) => k.source === 'env')
    assert.ok(env.every((k) => k.scopes.every((s) => !s.startsWith('counterparties_'))), 'в правах ключей из настроек «Контрагентов» нет')
    // Ни ключ целиком, ни его часть до «:» права расценок не получают.
    for (const secret of ['rk-cp-env:counterparties_read', 'rk-cp-env', 'rk-cp-env-two:kp+counterparties_focus_read', 'rk-cp-env-two', 'rk-cp-env-three']) {
      assert.equal((await rates('health', secret)).statusCode, 401, secret)
      assert.equal(await app.apiKeys.resolveCounterparties(secret, null), null, secret)
    }
    assert.deepEqual((await rates('health', 'rk-cp-env-four')).json(), { ok: true, resources: ['kp'] })
    assert.equal((await app.apiKeys.resolveCounterparties('rk-cp-env-four', null)).missing, 'family', 'ключ из настроек «Контрагентов» не открывает')
    assert.equal(internal("select count(*) from osp_private.api_keys where source = 'env' and scopes && array['counterparties_read','counterparties_focus_read','counterparties_focus_import']"), '0')
  })

  it('ключ из настроек сервера не получает служебный ключ «Тендеры»: запись с tenders пропускается, а не становится ключом расценок', async () => {
    await makeApp(['rk-tn-env:tenders', 'rk-tn-env-two:kp+tenders', 'rk-tn-env-three:kp'])
    assert.equal((await app.apiKeys.syncEnv()).registered, 1)
    // Имя «tenders» без «_» разбирается как суффикс прав и отвергается как неизвестный ресурс расценок (как и estimat): запись пропущена в любом случае.
    const skipped = logs.filter((line) => line.includes('запись пропущена'))
    assert.equal(skipped.length, 2)
    assert.ok(skipped.every((line) => !line.includes('rk-tn-env')), 'ключей в журнале службы нет')
    const env = (await list()).keys.filter((k) => k.source === 'env')
    assert.ok(env.every((k) => !k.scopes.includes('tenders')), 'в правах ключей из настроек tenders нет')
    for (const secret of ['rk-tn-env:tenders', 'rk-tn-env', 'rk-tn-env-two:kp+tenders', 'rk-tn-env-two']) {
      assert.equal((await rates('health', secret)).statusCode, 401, secret)
      assert.equal(await app.apiKeys.resolveService(secret, 'tenders'), null, secret)
    }
    assert.deepEqual((await rates('health', 'rk-tn-env-three')).json(), { ok: true, resources: ['kp'] })
    assert.equal((await app.apiKeys.resolveService('rk-tn-env-three', 'tenders')).reason, 'forbidden_resource', 'ключ из настроек «Тендеры» не открывает')
    assert.equal(internal("select count(*) from osp_private.api_keys where source = 'env' and scopes @> array['tenders']"), '0')
  })

  it('журнал старше 90 дней чистится', async () => {
    const { key } = await issue({ name: 'Старый журнал', scopes: ['kp'] })
    internal(`insert into osp_private.api_key_calls (key_id, at, resource, status) values
      ('${key.id}', now() - interval '91 days', 'kp', 200), ('${key.id}', now() - interval '89 days', 'kp', 200)`)
    assert.equal(await app.apiKeys.cleanup(), 1)
    assert.equal(internal(`select count(*) from osp_private.api_key_calls where key_id = '${key.id}'`), '1')
  })
})
