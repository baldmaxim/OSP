// Клиентский ключ «Заявки на ДС: только создание» (server/osp-api/src/lib/dcRequestsCreateApi.js, routes/dcRequestsCreate.js): настоящая служба
// (buildApp) и настоящий PostgreSQL — таблицы заявок из слепка схемы прода с миграциями Яндекса, ключи — настоящие миграции семейств.
//   • границы: шлюз /api/db, файлы и адреса других ключей закрыты (403), правки и удаления нет ни по одному адресу; чужие ключи сюда не проходят;
//   • списки: только ID, название (и ИНН), удалённых контрагентов нет, страницы без пропусков;
//   • создание: поля, стадия, автор, строка истории; незнакомое поле (стадия, договор, согласованная сумма) — отказ; повтор не создаёт вторую заявку,
//     одновременные повторы — тоже; тот же id с другими полями и чужой id — отказ без изменений;
//   • файлы: upload и confirm — только к своей заявке, сутки после создания, не к удалённой; прочие действия — отказ;
//   • база без миграции — 503; барьер записи — 503; пределы ключа; инструкция docs/DC_REQUESTS_CREATE_API.md сверена с полями сервера.
// Хранилище файлов — подмена (HeadObject), PostgREST — подмена поверх той же базы. Нужны зависимости сервера и PostgreSQL (бинарники или Docker).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, projectKey, userToken } from './lib/tokens.mjs'
import { startFakeSupabase } from './lib/fakes.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const yandex = (name) => read('migration', 'yandex', `${name}.sql`)
const depsOk = ['pg', 'fastify'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)'

const BASE = '/api/dc-requests-create/v1'
const DB_PASSWORD = 'dc-create-test-db-password'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const id = (n) => `7c000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OBJECT = id(1)
const CP = id(101)
const CP_DELETED = id(102)
const op = (n) => `019b5000-0000-7000-8000-${String(n).padStart(12, '0')}`
const MIGRATION = '20270419_api_keys_dc_requests_create'

const prodTable = (name) => {
  const schema = read('migration', 'schema', 'prod-schema.sql')
  const from = schema.indexOf(`CREATE TABLE public.${name} (`)
  assert.ok(from > 0, name)
  return schema.slice(from, schema.indexOf('\n);', from) + 3)
}
const closed = (table) => `alter table ${table} enable row level security; alter table ${table} force row level security;
  create policy osp_internal on ${table} for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));`
// Примечание заявки — сообщением обсуждения (20270424 и 20270427). Из того, на что опираются эти миграции, стенду не хватает охвата,
// прав раздела и правил сотрудника на файлы и историю: здесь они заглушками, на доступ стенда не влияют.
const TALK_STUBS = `
create schema osp_meta;
create table osp_meta.policy_roles (schema_name text not null, table_name text not null, policy_name text not null, roles text[] not null,
  primary key (schema_name, table_name, policy_name));
alter table public.user_roles add column object_ids uuid[] not null default '{}', add column created_at timestamptz default now();
create function osp_private.role_in(variadic text[]) returns boolean language sql stable as $$ select false $$;
create function public.osp_object_scope() returns uuid[] language sql stable as $$ select null::uuid[] $$;
create function public.osp_can(text, text) returns boolean language sql stable as $$ select false $$;
create function public.is_admin() returns boolean language sql stable as $$ select false $$;
create policy portal_employee_all on public.s3_documents for select to public
  using (case owner_type when 'dc_request' then false else false end);
create policy portal_history on public.dc_request_audit_log for select to public using (false);
insert into osp_meta.policy_roles values ('public', 'dc_request_audit_log', 'portal_history', array['authenticated']);
`
const SETUP_SQL = `
create role api_login login password '${DB_PASSWORD}';
grant create, connect on database psdc_test to api_login;
grant create on schema public to api_login;
set role api_login;
${read('migration', 'target', 'compat', 'auth.sql')}
create schema osp_private;
create function osp_private.bypass() returns boolean language sql stable
  as $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' or coalesce(auth.role(), '') = 'service_role' $$;
create table public.user_roles (id uuid primary key default gen_random_uuid(), user_id uuid not null unique, role text not null,
  is_approved boolean not null default false, is_blocked boolean not null default false, counterparty_id uuid, full_name text, email text);
create table public.roles (key text primary key, label text);
create table public.objects (id uuid primary key, name varchar(255) not null, address text);
create table public.counterparties (id uuid primary key, name text not null, inn text, kpp text, status text default 'active', deleted_at timestamptz);
create table public.contacts (id uuid primary key);
create table public.contracts (id uuid primary key, counterparty_id uuid, object_id uuid, contract_number text, record_type text, deleted_at timestamptz);
${prodTable('dc_requests')}
alter table public.dc_requests add primary key (id), add foreign key (object_id) references public.objects(id) on delete cascade,
  add foreign key (counterparty_id) references public.counterparties(id) on delete set null;
${prodTable('dc_request_audit_log')}
alter table public.dc_request_audit_log add primary key (id), add foreign key (dc_request_id) references public.dc_requests(id) on delete cascade;
${prodTable('s3_documents')}
alter table public.s3_documents add primary key (id), add column sha256 text, add column content_etag text;
set application_name = 'osp:internal';
${['20261106_dc_request_number', '20261108_dc_request_submission_check', '20261109_contracts_dc_requests', '20261117_dc_request_submission_responsible',
    '20261118_dc_request_submission_access', '20261230_dc_request_notes', '20270104_dc_request_amounts_vor', '20270311_dc_request_sto_status',
    '20261111_api_keys', '20270320_estimat_api_key_scope', '20270327_api_keys_doc_review', '20270328_api_keys_tenders', '20270331_api_keys_counterparties',
    '20270418_api_keys_dc_requests'].map(yandex).join('\n')}
${['user_roles', 'objects', 'counterparties', 'contracts', 'dc_requests', 'dc_request_audit_log', 's3_documents'].map((t) => closed(`public.${t}`)).join('\n')}
${TALK_STUBS}
${['20270424_dc_request_talk', '20270427_dc_request_notes_to_talk'].map(yandex).join('\n')}
insert into public.user_roles (user_id, role, is_approved, full_name) values ('${ADMIN}', 'admin', true, 'Админов Админ');
insert into public.objects (id, name) select ('7c000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Объект ' || lpad(n::text, 2, '0') from generate_series(1, 7) n;
insert into public.counterparties (id, name, inn, kpp, status, deleted_at) values
  ('${CP}', 'ООО Ромашка', '7700 000001', '770001001', 'blacklist', null), ('${CP_DELETED}', 'ООО Удалённая', '7700000002', null, 'active', now()),
  ('${id(103)}', 'АО 100%_Монолит', '7700000003', null, 'active', null);
`

describe('клиентский ключ «Заявки на ДС: только создание»', { skip, timeout: 600000 }, () => {
  let pgdb
  let supa
  let rest
  let app
  let tmp
  let fields
  const secrets = {}
  const sent = []

  const sql = (text) => pgdb.exec(`set role api_login;\nset application_name = 'osp:internal';\n${text}`).split('\n').filter((l) => l && l !== 'SET').join('\n')
  const json = (query) => JSON.parse(sql(`select coalesce(json_agg(x), '[]') from (${query}) x`))
  const row = (requestId) => json(`select * from public.dc_requests where id = '${requestId}'`)[0]
  const counts = () => json(`select (select count(*) from public.dc_requests)::int as requests, (select count(*) from public.dc_request_audit_log)::int as log,
    (select count(*) from osp_private.dc_request_api_origins)::int as origins, (select count(*) from public.s3_documents)::int as files`)[0]

  // PostgREST поверх той же базы: выборка по id и вставка — столько нужно обработчику файлов.
  const startRest = () => new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => { body += d })
      req.on('end', () => {
        const url = new URL(req.url, 'http://rest')
        const table = url.pathname.split('/').at(-1)
        const one = String(req.headers.accept).includes('vnd.pgrst.object')
        const text = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replaceAll("'", "''")}'`)
        let rows
        if (req.method === 'POST') {
          const values = JSON.parse(body)
          const names = Object.keys(values)
          rows = json(`with n as (insert into public.${table} (${names.join(', ')}) values (${names.map((n) => text(values[n])).join(', ')}) returning *) select * from n`
            .replace(/^with n as \((.*)\) select \* from n$/s, (_, insert) => { sql(insert); return `select * from public.${table} where id = '${values.id}'` }))
        } else {
          rows = json(`select * from public.${table} where id = ${text(url.searchParams.get('id').slice(3))}`)
        }
        res.writeHead(one && !rows.length ? 406 : 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(one ? rows[0] ?? { code: 'PGRST116' } : rows))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })

  async function makeApp(limits = { dcRequestsCreatePerKey: { max: 100000, windowMs: 60_000 } }) {
    const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    const { S3Client } = createRequire(path.join(SERVER, 'package.json'))('@aws-sdk/client-s3')
    const made = buildApp({
      logger: false,
      limits: { ...DEFAULT_LIMITS, authAdminPerUser: { max: 1000, windowMs: 60_000 }, authFailPerIp: { max: 100000, windowMs: 60_000 }, ...limits },
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: supa.url, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'https://s3.example.invalid', region: 'ru', bucket: 'b', accessKeyId: 'x', secretAccessKey: 'y' }, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        dbGateway: { upstream: `http://127.0.0.1:${rest.address().port}`, secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile: path.join(tmp, 'readonly') },
        webGate: { enabled: true, token: 'synthetic-web-gate' },
        estimat: { live: false, inbound: false, timers: false },
      },
      deps: {
        ...defaultDeps,
        createS3: () => {
          const s3 = new S3Client({ region: 'ru', endpoint: 'https://s3.example.invalid', credentials: { accessKeyId: 'x', secretAccessKey: 'y' } })
          s3.send = async (cmd) => { sent.push(cmd.constructor.name); return cmd.constructor.name === 'HeadObjectCommand' ? { ContentLength: 3, ETag: '"e"' } : {} }
          return s3
        },
      },
    })
    await made.ready()
    return made
  }

  const call = (method, url, { key = 'client', payload, headers = {}, on = app } = {}) => on.inject({
    method, url, payload, headers: { ...(key ? { 'x-api-key': secrets[key] ?? key } : {}), ...headers },
  })
  const get = (url, opts) => call('GET', `${BASE}${url}`, opts)
  const create = (payload, opts) => call('POST', `${BASE}/requests`, { payload, ...opts })
  const file = (payload, opts) => call('POST', `${BASE}/files`, { payload, ...opts })
  const codeOf = (res) => [res.statusCode, res.json().code]
  const issue = async (name, scope) => {
    const res = await app.inject({ method: 'POST', url: '/api/admin/api-keys', payload: { name, scopes: [scope] }, headers: { authorization: `Bearer ${userToken(supa.url, ADMIN)}` } })
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const minimal = (n, over = {}) => ({ id: id(n), object_id: OBJECT, ...over })

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-dc-create-'))
    supa = await startFakeSupabase({ users: {}, roles: {}, docs: {}, can: {}, myContracts: {}, owners: {}, views: {}, viewTotal: 0 })
    rest = await startRest()
    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP_SQL)
    fields = await import(path.join(SERVER, 'src', 'routes', 'dcRequestsCreate.js'))
    app = await makeApp()
  })
  after(async () => {
    await app?.close()
    await supa?.close()
    rest?.closeAllConnections()
    rest?.close()
    pgdb?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('миграция: до неё ключ не выпустить; проверка, повтор, откат до выпуска и отказ отката после', async () => {
    const check = yandex(`${MIGRATION}.check`)
    assert.equal(read('migration', 'backup', 'checks', `${MIGRATION}.sql`), check)
    const rollback = read('migration', 'rollback', `${MIGRATION}_rollback.sql`)
    const result = () => sql(check).split('\n')
    assert.ok(result().filter((l) => l.startsWith('FAIL ')).length >= 4, 'до миграции — FAIL, а не ошибка')
    const early = await app.inject({ method: 'POST', url: '/api/admin/api-keys', payload: { name: 'Рано', scopes: ['dc_requests_create'] }, headers: { authorization: `Bearer ${userToken(supa.url, ADMIN)}` } })
    assert.equal(early.statusCode, 503, early.body)
    assert.match(early.json().error, /20270419_api_keys_dc_requests_create/)
    const allOk = () => {
      assert.deepEqual(result().map((l) => l.slice(0, 3)), Array(6).fill('OK '), result().join('\n'))
      for (const prev of ['20270418_api_keys_dc_requests', '20270331_api_keys_counterparties', '20270328_api_keys_tenders']) assert.doesNotMatch(sql(yandex(`${prev}.check`)), /^FAIL /m, prev)
    }
    sql(yandex(MIGRATION))
    sql(yandex(MIGRATION))
    allOk()
    sql(rollback)
    assert.match(sql(check), /^FAIL /m)
    assert.doesNotMatch(sql(yandex('20270418_api_keys_dc_requests.check')), /^FAIL /m, 'после отката — состояние 20270418')
    sql(yandex(MIGRATION))
    allOk()
    for (const [name, scope] of [['client', 'dc_requests_create'], ['other', 'dc_requests_create'], ['full', 'dc_requests'], ['tenders', 'tenders']]) {
      secrets[name] = (await issue(`Ключ ${name}`, scope)).secret
    }
    assert.throws(() => sql(rollback), /Откат запрещён.*dc_requests_create/)
    assert.throws(() => sql(`update osp_private.api_keys set scopes = array['dc_requests'] where name = 'Ключ client'`), /api_keys_scope_family|Тип ключа API нельзя менять/)
    allOk()
  })

  it('границы: шлюз, файлы и адреса других ключей закрыты; правки, удаления и чтения заявок нет; чужие ключи сюда не проходят', async () => {
    const before = counts()
    for (const [method, url, payload] of [
      ['GET', '/api/db/dc_requests?select=id'], ['GET', '/api/db/objects?select=id'], ['POST', '/api/db/dc_requests', minimal(900)],
      ['PATCH', `/api/db/dc_requests?id=eq.${id(1)}`, { notes: 'x' }], ['DELETE', `/api/db/dc_requests?id=eq.${id(1)}`], ['POST', '/api/db/rpc/osp_can', {}],
      ['GET', '/api/dc-requests-api/v1/me'], ['POST', '/api/dc-requests-api/v1/files', { action: 'list', owner_type: 'dc_request', owner_id: id(1) }],
      ['GET', '/api/tenders-api/v1/me'], ['GET', '/api/rates/health'], ['GET', '/api/counterparties/v1'], ['GET', '/api/doc-review/v1/me'],
    ]) {
      const res = await call(method, url, { payload })
      assert.ok([401, 403, 503].includes(res.statusCode), `${method} ${url}: ${res.statusCode} ${res.body}`)
      if (/^\/api\/(db|dc-requests-api|tenders-api|rates)/.test(url)) assert.deepEqual(codeOf(res), [403, 'OSP_API_KEY_SCOPE'], `${method} ${url}`)
    }
    for (const [method, url] of [['GET', '/requests'], ['GET', `/requests/${id(1)}`], ['PATCH', '/requests'], ['PATCH', `/requests/${id(1)}`], ['PUT', `/requests/${id(1)}`],
      ['DELETE', '/requests'], ['DELETE', `/requests/${id(1)}`], ['GET', '/files'], ['DELETE', '/files'], ['OPTIONS', '/requests']]) {
      const res = await call(method, `${BASE}${url}`)
      assert.ok([404, 405].includes(res.statusCode), `${method} ${url}: ${res.statusCode}`)
      assert.equal(res.headers['access-control-allow-origin'], undefined)
    }
    for (const key of ['full', 'tenders']) assert.deepEqual(codeOf(await get('/me', { key })), [403, 'OSP_API_KEY_SCOPE'], key)
    assert.deepEqual(codeOf(await create(minimal(901), { key: 'full' })), [403, 'OSP_API_KEY_SCOPE'])
    assert.deepEqual(codeOf(await get('/me', { key: null })), [401, 'OSP_API_KEY_MISSING'])
    assert.deepEqual(codeOf(await get(`/me?key=${secrets.client}`, { key: null })), [401, 'OSP_API_KEY_MISSING'], 'ключ в адресе не принимается')
    assert.deepEqual(codeOf(await get('/me', { key: 'osp_unknown' })), [401, 'OSP_API_KEY_INVALID'])
    assert.deepEqual(codeOf(await get('/me', { headers: { authorization: 'Bearer x' } })), [400, 'OSP_API_KEY_AUTH'])
    const me = await get('/me')
    assert.equal(me.statusCode, 200, me.body)
    assert.deepEqual([me.json().key.name, me.json().scope], ['Ключ client', 'dc_requests_create'])
    assert.equal(me.headers['access-control-allow-origin'], undefined, 'CORS нет')
    assert.deepEqual(counts(), before)
  })

  it('списки: только ID, название и ИНН; удалённых нет; страницы без пропусков и повторов; знаки % и _ — буквально', async () => {
    const names = []
    let cursor = null
    for (let i = 0; i < 5; i++) {
      const page = (await get(`/objects?limit=3${cursor ? `&cursor=${cursor}` : ''}`)).json()
      for (const item of page.items) assert.deepEqual(Object.keys(item), ['id', 'name'])
      names.push(...page.items.map((o) => o.name))
      cursor = page.nextCursor
      if (!cursor) break
    }
    assert.deepEqual(names, [1, 2, 3, 4, 5, 6, 7].map((n) => `Объект 0${n}`))
    assert.deepEqual((await get('/objects?q=%D0%BA%D1%82%2003')).json().items.map((o) => o.name), ['Объект 03'])
    const cps = (await get('/counterparties')).json()
    assert.deepEqual(cps, { items: [{ id: id(103), name: 'АО 100%_Монолит', inn: '7700000003' }, { id: CP, name: 'ООО Ромашка', inn: '7700000001' }], nextCursor: null })
    assert.deepEqual((await get('/counterparties?inn=7700000001')).json().items.map((c) => c.id), [CP])
    assert.deepEqual((await get('/counterparties?q=0%25_')).json().items.map((c) => c.id), [id(103)])
    assert.deepEqual((await get('/objects?q=%25')).json().items, [])
    for (const url of ['/objects?limit=101', '/objects?limit=0', '/objects?inn=7700000001', '/objects?select=address', '/counterparties?inn=1', '/counterparties?q=', '/objects?q=%00']) {
      assert.deepEqual(codeOf(await get(url)), [400, 'OSP_BAD_REQUEST'], url)
    }
    const other = (await get('/objects?limit=1')).json().nextCursor
    assert.deepEqual(codeOf(await get(`/objects?q=1&cursor=${other}`)), [400, 'OSP_BAD_CURSOR'])
  })

  it('создание: поля клиента, стадия и автор — сервера, строка истории как на странице', async () => {
    const body = minimal(10, {
      counterparty_id: CP.toUpperCase(), ds_number: ' 7 ', works_description: "Доп. работы; '--", ds_type: 'extra_in_contract', material_type: 'tolling', division: 'monolith',
      expected_approval_date: '2027-02-28', amount_before: 1200000.55, amount_contractor: -10.1, vor_amount_before: 0, notes: '',
    })
    const res = await create(body)
    assert.equal(res.statusCode, 201, res.body)
    assert.deepEqual(Object.keys(res.json()), ['id', 'request_number', 'files_until', 'created'])
    const saved = row(id(10))
    assert.equal(res.json().request_number, saved.request_number)
    const left = new Date(res.json().files_until) - Date.now()
    assert.ok(left > 23.9 * 3600_000 && left <= 24 * 3600_000, String(left))
    assert.deepEqual(
      [saved.object_id, saved.counterparty_id, saved.ds_number, saved.works_description, saved.ds_type, saved.material_type, saved.division, saved.expected_approval_date],
      [OBJECT, CP, '7', "Доп. работы; '--", 'extra_in_contract', 'tolling', 'monolith', '2027-02-28'])
    assert.deepEqual([saved.amount_before, saved.amount_contractor, saved.vor_amount_before, saved.notes], [1200000.55, -10.1, 0, null])
    assert.deepEqual([saved.status, saved.check_status, saved.submission_check, saved.sto_status, saved.created_by_name, saved.deleted_at],
      ['contract_check', 'not_checked', 'not_checked', 'not_started', 'API: Ключ client', null])
    assert.deepEqual(json(`select event_type, field_name, description, changed_by_name, changed_by_role from public.dc_request_audit_log where dc_request_id = '${id(10)}'`),
      [{ event_type: 'created', field_name: null, description: 'Заявка создана (№ ДС 7)', changed_by_name: 'API: Ключ client', changed_by_role: 'api' }])
    assert.equal((await create(minimal(11))).statusCode, 201, 'обязательны только id и объект')
    assert.equal(json(`select description from public.dc_request_audit_log where dc_request_id = '${id(11)}'`)[0].description, 'Заявка создана')
    await app.apiKeys.idle()
    assert.deepEqual(json(`select distinct resource from osp_private.api_key_calls where resource like 'dc_requests_create:%' order by 1`).map((r) => r.resource),
      ['counterparties', 'dc_requests', 'files', 'me', 'objects', 'requests', 'rpc/osp_can'].filter((r) => r !== 'files').map((r) => `dc_requests_create:${r}`))
  })

  it('поля отдела, незнакомые и неверные значения — отказ с именем поля, без записи', async () => {
    const before = counts()
    const bad = {
      status: 'completed', check_status: 'matches', submission_check: 'accepted', sto_status: 'completed', responsible_user_id: ADMIN, contract_id: id(5), amendment_id: id(5),
      amount_after: 1, vor_amount_after: 1, folder_path: 'x', deleted_at: '2026-12-28T00:00:00Z', created_by_name: 'Иванов', request_number: 1, unknown_field: 1,
      ds_type: 'other', division: '', material_type: 'x', expected_approval_date: '2027-02-30', amount_before: '100', amount_contractor: 1.001, vor_amount_before: 1e12,
      ds_number: 'x'.repeat(101), notes: 'x'.repeat(5001), works_description: 'a\u0000b', counterparty_id: 'x',
    }
    for (const [name, value] of Object.entries(bad)) {
      const res = await create(minimal(20, { [name]: value }))
      assert.deepEqual(codeOf(res), [400, 'OSP_BAD_REQUEST'], `${name}: ${res.body}`)
      assert.deepEqual(res.json().fields, [name], name)
    }
    assert.deepEqual((await create({ object_id: OBJECT })).json().fields, ['id'], 'id обязателен: без него повтор создал бы вторую заявку')
    assert.deepEqual((await create({ id: id(20) })).json().fields, ['object_id'])
    for (const payload of [undefined, [minimal(20)], 'x']) assert.equal((await create(payload, { headers: { 'content-type': 'application/json' } })).statusCode, 400)
    for (const [over, field] of [[{ object_id: id(999) }, 'object_id'], [{ counterparty_id: id(999) }, 'counterparty_id'], [{ counterparty_id: CP_DELETED }, 'counterparty_id']]) {
      const res = await create(minimal(20, over))
      assert.deepEqual([...codeOf(res), res.json().fields], [422, 'OSP_REFERENCE_NOT_FOUND', [field]])
    }
    assert.deepEqual(counts(), before)
  })

  it('повтор: та же заявка; одновременные повторы — одна; другие поля, чужой и занятый id — отказ без изменений', async () => {
    const body = minimal(30, { ds_number: '12', amount_contractor: 5 })
    const first = await create(body)
    assert.equal(first.statusCode, 201)
    const saved = row(id(30))
    const again = await create({ amount_contractor: 5, ds_number: '12', notes: null, ...minimal(30) })
    assert.deepEqual([again.statusCode, again.json()], [200, { ...first.json(), created: false }])
    const before = counts()
    for (const over of [{ ds_number: '13' }, { ds_number: '12' }, { ds_number: '12', amount_contractor: 6 }, { ds_number: '12', amount_contractor: 5, notes: 'x' }]) {
      assert.deepEqual(codeOf(await create(minimal(30, over))), [409, 'OSP_ID_CONFLICT'], JSON.stringify(over))
    }
    assert.deepEqual(codeOf(await create(body, { key: 'other' })), [409, 'OSP_ID_CONFLICT'], 'заявка другого ключа')
    sql(`insert into public.dc_requests (id, object_id) values ('${id(31)}', '${OBJECT}')`)
    assert.deepEqual(codeOf(await create(minimal(31))), [409, 'OSP_ID_CONFLICT'], 'заявка, созданная в портале')
    assert.deepEqual(row(id(30)), saved)
    assert.deepEqual(counts(), { ...before, requests: before.requests + 1 })
    // Предел одновременных запросов ключа — 2: пара запросов сразу, трижды.
    for (const n of [32, 33, 34]) {
      const pair = await Promise.all([create(minimal(n)), create(minimal(n))])
      assert.deepEqual(pair.map((r) => r.statusCode).sort(), [200, 201])
      assert.equal(new Set(pair.map((r) => r.json().request_number)).size, 1)
    }
    assert.equal(counts().requests, before.requests + 4)
  })

  it('примечание — одно сообщение «Примечание» от имени внешней программы; повтор второго не создаёт', async () => {
    const messages = (requestId) => json(`select id, author_user_id, author_name, body, is_note, created_at from public.dc_request_comments where request_id = '${requestId}'`)
    const body = minimal(60, { notes: 'Примечание из программы' })
    assert.equal((await create(body)).statusCode, 201)
    const first = messages(id(60))
    assert.deepEqual(first.map(({ author_user_id, author_name, body: text, is_note }) => [author_user_id, author_name, text, is_note]),
      [[null, 'API: внешняя программа', 'Примечание из программы', true]])
    assert.equal((await create(body)).statusCode, 200)
    assert.deepEqual(messages(id(60)), first)
    assert.equal((await create(minimal(61))).statusCode, 201)
    assert.deepEqual(messages(id(61)), [], 'без примечания сообщения нет')
  })

  it('файлы: загрузка к своей заявке; ответ без служебных полей; прочие действия и поля — отказ', async () => {
    const meta = { request_id: id(10), operation_id: op(1), file_name: 'Смета № 1.pdf', mime_type: 'application/pdf', size_bytes: 3, notes: 'Расчёт' }
    const up = await file({ action: 'upload', ...meta })
    assert.equal(up.statusCode, 200, up.body)
    assert.deepEqual(Object.keys(up.json()), ['presigned_url', 'expires_in'])
    assert.match(up.json().presigned_url, new RegExp(`/dc-requests/${id(10)}/${op(1)}-`))
    const done = await file({ action: 'confirm', ...meta })
    assert.equal(done.statusCode, 200, done.body)
    assert.deepEqual([Object.keys(done.json().document), done.json().already], [['id', 'file_name', 'mime_type', 'size_bytes', 'created_at'], false])
    const [saved] = json(`select * from public.s3_documents where id = '${op(1)}'`)
    assert.deepEqual([saved.owner_type, saved.owner_id, saved.doc_category, saved.uploaded_by, saved.uploaded_by_name, saved.notes],
      ['dc_request', id(10), 'general', null, 'API: Ключ client', 'Расчёт'])
    for (const action of ['upload', 'confirm']) assert.equal((await file({ action, ...meta })).json().already, true, `повтор ${action}`)
    assert.deepEqual(codeOf(await file({ action: 'upload', ...meta, size_bytes: 4 })), [409, 'OSP_KEY_REUSE'], 'другим файлом не заменить')

    const before = counts()
    sent.length = 0
    for (const action of ['list', 'download', 'delete', 'rename', 'describe', 'version', 'move', 'supply-notes', 'x']) {
      assert.deepEqual(codeOf(await file({ action, ...meta, s3_key: saved.s3_key, document_id: op(1) })), [403, 'OSP_ACTION_DENIED'], action)
    }
    for (const over of [{ category: 'final' }, { owner_type: 'contract' }, { owner_id: id(11) }, { version_of: op(1) }, { folder_date: '2026-01-01' }, { file_name: '../a.pdf' }, { size_bytes: 0 }, { mime_type: 'a\nb' }]) {
      const res = await file({ action: 'upload', ...meta, operation_id: op(2), ...over })
      assert.deepEqual([...codeOf(res), res.json().fields], [400, 'OSP_BAD_REQUEST', Object.keys(over)])
    }
    assert.equal((await file({ action: 'upload', ...meta, operation_id: randomUUID() })).statusCode, 400, 'ключ операции — только UUID версии 7')
    assert.deepEqual(codeOf(await file({ action: 'upload', ...meta, operation_id: op(2), size_bytes: 100 * 1024 * 1024 + 1 })), [413, 'OSP_FILE_TOO_LARGE'])
    assert.deepEqual([counts(), sent], [before, []])
  })

  it('файлы: чужая заявка, заявка портала, удалённая и старше суток — отказ', async () => {
    const meta = (request) => ({ operation_id: op(3), request_id: request, file_name: 'a.pdf', mime_type: 'application/pdf', size_bytes: 3 })
    for (const action of ['upload', 'confirm']) {
      assert.deepEqual(codeOf(await file({ action, ...meta(id(10)) }, { key: 'other' })), [404, 'OSP_NOT_FOUND'], 'заявка другого ключа')
      for (const n of [31, 999]) assert.deepEqual(codeOf(await file({ action, ...meta(id(n)) })), [404, 'OSP_NOT_FOUND'], String(n))
      sql(`update public.dc_requests set deleted_at = now() where id = '${id(11)}'`)
      assert.deepEqual(codeOf(await file({ action, ...meta(id(11)) })), [404, 'OSP_NOT_FOUND'], 'в «Удаленных»')
      sql(`update osp_private.dc_request_api_origins set created_at = now() - interval '24 hours 1 minute' where dc_request_id = '${id(32)}'`)
      assert.deepEqual(codeOf(await file({ action, ...meta(id(32)) })), [403, 'OSP_UPLOAD_CLOSED'])
      sql(`update osp_private.dc_request_api_origins set created_at = now() - interval '23 hours 59 minutes' where dc_request_id = '${id(32)}'`)
    }
    assert.equal((await file({ action: 'upload', ...meta(id(32)) })).statusCode, 200)
    // Навсегда удалённая администратором заявка уносит запись о ключе.
    sql(`delete from public.dc_requests where id = '${id(33)}'`)
    assert.deepEqual(json(`select 1 from osp_private.dc_request_api_origins where dc_request_id = '${id(33)}'`), [])
  })

  it('отзыв действует сразу; пределы ключа — свои; барьер записи и база без миграции — 503, запись не проходит', async () => {
    const tight = await makeApp({ dcRequestsCreatePerKey: { max: 2, windowMs: 60_000 } })
    try {
      const codes = []
      for (let i = 0; i < 3; i++) codes.push((await get('/me', { on: tight })).statusCode)
      assert.deepEqual(codes, [200, 200, 429])
      assert.equal((await get('/me', { on: tight, key: 'other' })).statusCode, 200, 'предел — на ключ')
      assert.equal((await call('GET', '/api/dc-requests-api/v1/me', { on: tight, key: 'full' })).statusCode, 200)
    } finally {
      await tight.close()
    }
    assert.deepEqual([DEFAULT_LIMITS.dcRequestsCreatePerKey, DEFAULT_LIMITS.dcRequestsCreateConcurrentPerKey], [{ max: 60, windowMs: 60_000 }, 2])
    const before = counts()
    fs.writeFileSync(path.join(tmp, 'readonly'), '')
    try {
      const res = await create(minimal(40))
      assert.deepEqual([...codeOf(res), res.headers['retry-after']], [503, 'OSP_READONLY', '60'])
      assert.equal((await get('/objects')).statusCode, 200, 'чтение списков работает')
    } finally {
      fs.rmSync(path.join(tmp, 'readonly'))
    }
    sql('alter table osp_private.dc_request_api_origins rename to origins_away')
    try {
      assert.deepEqual(codeOf(await create(minimal(40))), [503, 'OSP_SCHEMA_MISSING'])
      assert.deepEqual(codeOf(await file({ action: 'upload', request_id: id(10), operation_id: op(4), file_name: 'a.pdf', mime_type: 'application/pdf', size_bytes: 3 })), [503, 'OSP_SCHEMA_MISSING'])
    } finally {
      sql('alter table osp_private.origins_away rename to dc_request_api_origins')
    }
    assert.deepEqual(counts(), before)
    sql(`update osp_private.api_keys set revoked_at = now() where name = 'Ключ other'`)
    assert.deepEqual(codeOf(await create(minimal(41), { key: 'other' })), [401, 'OSP_API_KEY_REVOKED'])
  })

  it('инструкция docs/DC_REQUESTS_CREATE_API.md: поля, пример и адреса — как у сервера', async () => {
    const doc = read('docs', 'DC_REQUESTS_CREATE_API.md')
    const section = (from, to) => doc.slice(doc.indexOf(from), doc.indexOf(to))
    const table = (text) => [...text.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((m) => m[1])
    assert.deepEqual(table(section('## 4. ', '## 5. ')), Object.keys(fields.REQUEST_FIELDS))
    assert.deepEqual(table(section('## 5. ', '## 6. ')), Object.keys(fields.FILE_FIELDS))
    const example = JSON.parse(/```json\n(\{\n {2}"id": "<client-generated uuid>"[\s\S]*?\n\})\n```/.exec(doc)[1])
    const res = await create({ ...example, id: id(50), object_id: OBJECT, counterparty_id: CP })
    assert.equal(res.statusCode, 201, res.body)
    const { DC_REQUESTS_CREATE_ROUTES } = await import(path.join(SERVER, 'src', 'lib', 'dcRequestsCreateApi.js'))
    for (const { method, url } of DC_REQUESTS_CREATE_ROUTES) assert.ok(doc.includes(`| \`${method} ${url.slice(BASE.length)}\` |`), url)
  })
})
