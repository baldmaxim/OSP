// Допуск СУ-10 на связи учётки (server/osp-api/src/lib/auth/accessGrants.js; миграция
// migration/yandex/20270402_identity_access_grants.sql) на настоящем PostgreSQL, Keycloak — в памяти
// (tests/osp-api/lib/fake-keycloak.mjs). Этап 3 «Контур.Фокус», шаг S2. Проверяем обещанное в плане (§2 п. 3–4, §6 п. 3):
//   • миграция: прежние связи — действующий допуск с собственным идентификатором; проверка до применения отвечает FAIL, а не
//     ошибкой; откат отказывает, пока в очереди есть задание сотрудника с идентификатором допуска;
//   • readGrantTx / revokeGrantTx / restoreGrantTx на настоящей базе: отзыв без сессий, новый идентификатор, повторный отзыв
//     сдвигает отметку (вход, начатый между отзывами, не восстанавливает допуск), восстановление только проверкой, начатой после
//     отзыва, запоздалый ответ — без восстановления; потребители смотрят revokedAt (S4 — отказ «войдите заново», S3 — допуск и grant);
//   • каждый путь отзыва закрывает допуск: сверка группы (в том числе у учёток без сессий), перепроверка (группа, организация),
//     отказ организации при входе, снятие исключения; предохранитель сверки действует и для допусков;
//   • вход восстанавливает допуск по правилу; отзыв во время входа (запоздалый ответ) не восстанавливается;
//   • вход, отзыв, перепроверка и снятие исключения параллельно не дают взаимоблокировки (счётчик базы);
//   • principal.resolve отдаёт kcIssuer / kcSubject; hasAccess и checkSubjectAccess на тестовом Keycloak.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { createFakeKeycloak, orgGroup, userGroupsOf } from './lib/fake-keycloak.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const MIGRATIONS = ['20261019_own_auth.sql', '20270112_keycloak_identity.sql', '20270201_su10_org_links.sql']
  .map((f) => path.join(ROOT, 'migration', 'yandex', f))
const GRANTS_SQL = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270402_identity_access_grants.sql'), 'utf8')
const GRANTS_CHECK = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270402_identity_access_grants.check.sql'), 'utf8')
const GRANTS_ROLLBACK = fs.readFileSync(path.join(ROOT, 'migration', 'rollback', '20270402_identity_access_grants_rollback.sql'), 'utf8')
const depsOk = ['openid-client', 'jose', 'pg', 'fastify'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)'

const DB_PASSWORD = 'grant-test-db-password'
const GATEWAY_SECRET = 'grant-test-gateway-secret-0123456789-abcdefghij'
const ORIGIN = 'https://tender.test'
const ISSUER = 'https://auth.test/realms/su10'
const CLIENT_SECRET = 'grant-client-secret-NEVER-IN-LOGS'
const ADMIN_SECRET = 'grant-admin-secret-NEVER-IN-LOGS'
const KEYS = `t1:${crypto.randomBytes(32).toString('base64')}`
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Организации реестра СУ-10 и контрагенты ОСП.
const OWN = 'f0000000-0000-4000-8000-000000000001'
const ORG_A = 'f0000000-0000-4000-8000-00000000000a'
const ORG_B = 'f0000000-0000-4000-8000-00000000000b'
const G = {
  own: orgGroup({ id: OWN, kind: 'own', name: 'СУ-10' }),
  a: orgGroup({ id: ORG_A, name: 'Альфа ООО', inn: '7707083893' }),
  b: orgGroup({ id: ORG_B, name: 'Бета ООО' }),
}
const CP = {
  a: { id: 'c0000000-0000-4000-8000-00000000000a', name: 'ООО «Альфа»', inn: '7707083893' },
  b: { id: 'c0000000-0000-4000-8000-00000000000b', name: 'ООО «Бета»', inn: null },
}

// Учётки портала и учётки СУ-10 (вымышленные).
const U = {
  emp: { id: '11111111-1111-4111-8111-111111111111', email: 'emp@su10.ru', role: 'engineer' },
  admin: { id: '22222222-2222-4222-8222-222222222222', email: 'admin@su10.ru', role: 'admin' },
  boss: { id: '33333333-3333-4333-8333-333333333333', email: 'boss@su10.ru', role: 'engineer' },
  con: { id: '44444444-4444-4444-8444-444444444444', email: 'con@alfa.ru', role: 'contractor', cp: CP.a.id },
  ghost: { id: '55555555-5555-4555-8555-555555555555', email: 'ghost@su10.ru', role: 'engineer' },
}
const KC = {
  emp: { sub: 'a1111111-1111-4111-8111-111111111111', email: 'emp@su10.ru', given: 'Иван', family: 'Иванов', org: [OWN] },
  admin: { sub: 'a2222222-2222-4222-8222-222222222222', email: 'admin@su10.ru', given: 'Анна', family: 'Админова', org: [OWN] },
  boss: { sub: 'a3333333-3333-4333-8333-333333333333', email: 'boss@su10.ru', given: 'Борис', family: 'Главный', org: [OWN] },
  con: { sub: 'a4444444-4444-4444-8444-444444444444', email: 'con@alfa.ru', given: 'Пётр', family: 'Подрядов', org: [ORG_A] },
  ghost: { sub: 'a5555555-5555-4555-8555-555555555555', email: 'ghost@su10.ru', given: 'Глеб', family: 'Призраков', org: [OWN] },
}
const LINKED = ['emp', 'admin', 'boss', 'con', 'ghost']
const member = (u, enabled = true) => ({ id: u.sub, username: u.email, email: u.email, firstName: u.given, lastName: u.family, enabled })
const allMembers = () => LINKED.map((k) => member(KC[k]))

const policy = (table) => `alter table ${table} enable row level security; alter table ${table} force row level security;
create policy osp_internal on ${table} for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));`

const SETUP_SQL = (dbPassword) => `
create role api_login login password '${dbPassword}';
grant create, connect on database psdc_test to api_login;
grant create on schema public to api_login;
set role api_login;
${fs.readFileSync(path.join(ROOT, 'migration', 'target', 'compat', 'auth.sql'), 'utf8')}
create schema osp_private;
create function osp_private.bypass() returns boolean language sql stable
  as $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' or coalesce(auth.role(), '') = 'service_role' $$;
create table auth.users (id uuid primary key, aud text, role text, email text, email_confirmed_at timestamptz,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, raw_user_meta_data jsonb);
${policy('auth.users')}
create table public.counterparties (id uuid primary key default gen_random_uuid(), counterparty_number int generated always as identity,
  name text not null, inn text, status text not null default 'active', deleted_at timestamptz);
${policy('public.counterparties')}
create table public.counterparty_contacts (id uuid primary key default gen_random_uuid(), counterparty_id uuid references public.counterparties(id), email text);
${policy('public.counterparty_contacts')}
create table public.contracts (id uuid primary key default gen_random_uuid(), counterparty_id uuid);
${policy('public.contracts')}
create table public.contract_counterparties (contract_id uuid, counterparty_id uuid);
${policy('public.contract_counterparties')}
create table public.tender_counterparties (tender_id uuid, counterparty_id uuid);
${policy('public.tender_counterparties')}
create table public.counterparty_relations (counterparty_id uuid, related_counterparty_id uuid);
${policy('public.counterparty_relations')}
create table public.counterparty_audit_log (id uuid primary key default gen_random_uuid(), counterparty_id uuid, event_type text,
  description text, changed_by_role text, changed_by_name text, changed_at timestamptz default now());
${policy('public.counterparty_audit_log')}
create table public.roles (key text primary key, label text);
insert into public.roles values ('admin', 'Администратор'), ('engineer', 'Инженер'), ('contractor', 'Подрядчик');
create table public.user_roles (id uuid primary key default gen_random_uuid(), user_id uuid not null unique, role text not null default 'engineer',
  is_approved boolean not null default false, email text, full_name text, work_phone text, requested_company text,
  counterparty_id uuid references public.counterparties(id) on delete set null, object_ids uuid[] not null default '{}', last_login_at timestamptz,
  is_blocked boolean not null default false, self_registered boolean not null default false,
  constraint user_roles_blocked_not_approved check (not (is_blocked and is_approved)));
${policy('public.user_roles')}
create policy test_gateway on public.user_roles for all to public
  using (current_setting('application_name', true) = 'gateway-test') with check (current_setting('application_name', true) = 'gateway-test');
create table public.superadmins (user_id uuid primary key);
${policy('public.superadmins')}
${MIGRATIONS.map((f) => fs.readFileSync(f, 'utf8')).join('\n')}
`

describe('допуск СУ-10 на связи: отзыв, восстановление, проверка (настоящая база)', { skip, timeout: 900000 }, () => {
  let pgdb
  let dbUrl
  let buildApp
  let defaultDeps
  let blocklist
  let jose
  let kc
  let upstream
  let app
  let logs
  let unitDb
  let unitSessions
  let grants
  let kcAdmin
  let mods
  let pre = null // состояние до применения миграции

  const sql = (text) => pgdb.exec(`set role api_login;\n${text}`)
  const one = (text) => sql(text).trim().split('\n').filter(Boolean).at(-1) ?? ''
  const asMark = (mark, text) => one(`set application_name = '${mark}';\n${text}`)
  const internal = (text) => asMark('osp:internal', text)
  const authSql = (text) => asMark('osp:auth', text)

  // Вход идёт через настоящий маршрут; обмен кода можно задержать (gate.hold) — «запоздалый ответ».
  const gate = { hold: null }
  const hookedFetch = async (input, init = {}) => {
    const res = await kc.fetch(input, init)
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (gate.hold && url.pathname.endsWith('/protocol/openid-connect/token') && String(init.body).includes('grant_type=authorization_code')) {
      const h = gate.hold
      gate.hold = null
      h.reached()
      await h.release
    }
    return res
  }

  const config = (over = {}) => {
    const base = {
      host: '127.0.0.1', port: 0,
      supabaseUrl: 'https://testproject.supabase.co', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: '', supabaseJwtSecret: SECRET,
      s3: { endpoint: '', region: 'x', bucket: '', accessKeyId: '', secretAccessKey: '' },
      anthropicApiKey: '', ratesApiKeys: [], required: ['db', 'gateway', 'auth'],
      db: { url: dbUrl, caFile: '', poolMax: 8, secondLockRole: '' },
      dbGateway: { upstream: upstream.url, secret: GATEWAY_SECRET, dbRole: 'api_login', readOnlyFile: '' },
      authMode: 'keycloak',
      auth: { keys: KEYS, pilotIds: [], publicOrigin: ORIGIN, idleDays: 14, absoluteDays: 30, sessionCacheMs: 0 },
      oidc: {
        issuer: ISSUER, clientId: 'osp', clientSecret: CLIENT_SECRET, redirectUri: `${ORIGIN}/api/auth/oidc/callback`,
        postLogoutRedirectUri: `${ORIGIN}/login`, scopes: 'openid email profile', linkByEmail: false,
        recheckSec: 300, activityWindowSec: 1800, maxOfflineSec: 3600,
        admin: { clientId: 'osp-access-sync', clientSecret: ADMIN_SECRET, group: 'osp-access', syncIntervalSec: 300 },
      },
      userStatusTtlMs: 0, authCleanup: false, accessSyncTimer: false,
    }
    return { ...base, ...over, oidc: over.oidc === null ? {} : { ...base.oidc, ...(over.oidc || {}) } }
  }

  async function makeApp() {
    await app?.close()
    logs = []
    app = buildApp({
      config: config(),
      deps: { ...defaultDeps, blocklist, oidcFetch: hookedFetch, recheckOptions: { waitMs: 3000, pollMs: 50 },
        orgsOptions: { throttleMs: 200, unknownWaitMs: 3000 } },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await app.ready()
    return app
  }

  const cookiesOf = (res) => {
    const raw = [].concat(res.headers['set-cookie'] || [])
    const get = (name) => raw.find((c) => c.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') ?? null
    return { session: get('__Host-osp_session'), csrf: get('__Host-osp_csrf') }
  }
  const sessionHeaders = (c, { unsafe = false, activity = false } = {}) => ({
    cookie: `__Host-osp_session=${c.session}; __Host-osp_csrf=${c.csrf}`,
    ...(unsafe ? { 'x-osp-csrf': c.csrf, origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' } : {}),
    ...(activity ? { 'x-osp-activity': c.csrf } : {}),
  })
  async function loginAs(user) {
    const res0 = await app.inject({ method: 'GET', url: '/api/auth/oidc/login?returnUrl=%2Ftenders', headers: NAV })
    assert.equal(res0.statusCode, 302, res0.body)
    const loc = new URL(res0.headers.location)
    const cookie = [].concat(res0.headers['set-cookie']).find((c) => c.startsWith('__Host-osp_oidc_') && !/Max-Age=0/.test(c)).split(';')[0]
    const code = crypto.randomBytes(16).toString('hex')
    kc.codes.set(code, { user, nonce: loc.searchParams.get('nonce'), challenge: loc.searchParams.get('code_challenge'), redirectUri: loc.searchParams.get('redirect_uri') })
    const query = `code=${code}&state=${encodeURIComponent(loc.searchParams.get('state'))}&session_state=ss&iss=${encodeURIComponent(ISSUER)}`
    const res = await app.inject({ method: 'GET', url: `/api/auth/oidc/callback?${query}`, headers: { ...NAV, cookie } })
    return { res, location: res.headers.location, c: cookiesOf(res) }
  }
  const me = (c, opts) => app.inject({ method: 'GET', url: '/api/auth/me', headers: sessionHeaders(c, opts) })
  const ageCheck = (c) => internal(`update osp_session.sessions set kc_checked_at = date_trunc('milliseconds', now() - interval '10 minutes')
    where id_hash = encode(sha256('${c.session}'::bytea), 'hex')`)
  const adminCall = (c, method, url, payload) => app.inject({ method, url, headers: sessionHeaders(c, { unsafe: method !== 'GET' }), ...(method !== 'GET' ? { payload: payload ?? {} } : {}) })

  const events = (kind) => Number(authSql(`select count(*) from osp_auth.events where kind = '${kind}'`))
  const linkRow = (k) => {
    const [grant, at, reason] = authSql(`select access_grant::text || '|' || coalesce(access_revoked_at::text, '-') || '|' || coalesce(access_revoked_reason, '-')
      from osp_auth.identity_links where issuer = '${ISSUER}' and subject = '${KC[k].sub}'`).split('|')
    return { grant, at: at === '-' ? null : at, reason: reason === '-' ? null : reason }
  }
  const closed = (k) => linkRow(k).at !== null
  const openGrant = (k) => authSql(`update osp_auth.identity_links set access_grant = gen_random_uuid(), access_revoked_at = null,
    access_revoked_reason = null where subject = '${KC[k].sub}'`)
  const setOrg = (kcUser, claim) => kc.orgOf.set(kcUser.sub, claim)
  const resetCon = () => internal(`update public.user_roles set counterparty_id = '${CP.a.id}', counterparty_source = 'su10', role = 'contractor' where user_id = '${U.con.id}'`)
  const deadlocks = () => Number(sql("select deadlocks from pg_stat_database where datname = 'psdc_test'").trim().split('\n').at(-1))
  // Сессия СУ-10 / парольная — прямо в базе, минуя вход (для проверки отзыва).
  const addSession = (k, source = 'keycloak') => unitDb.write(null, async (tx) => {
    await tx.mark('internal')
    return unitSessions.createInTx(tx, source === 'keycloak'
      ? { userId: U[k].id, keycloak: { issuer: ISSUER, subject: KC[k].sub, sid: 'sid-u', refreshToken: 'rt-unit', idToken: null } }
      : { userId: U[k].id })
  })
  const sessionsOf = (k, source) => Number(internal(`select count(*) from osp_session.sessions where user_id = '${U[k].id}' and auth_source = '${source}' and revoked_at is null`))

  before(async () => {
    ({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    mods = {
      db: await import(path.join(SERVER, 'src', 'lib', 'db.js')),
      grants: await import(path.join(SERVER, 'src', 'lib', 'auth', 'accessGrants.js')),
      sessions: await import(path.join(SERVER, 'src', 'lib', 'auth', 'sessions.js')),
      kcAdmin: await import(path.join(SERVER, 'src', 'lib', 'auth', 'kcAdmin.js')),
      principal: await import(path.join(SERVER, 'src', 'lib', 'principal.js')),
      identity: await import(path.join(SERVER, 'src', 'lib', 'auth', 'identity.js')),
      box: await import(path.join(SERVER, 'src', 'lib', 'auth', 'secretBox.js')),
    }
    const { loadBlocklist } = await import(path.join(SERVER, 'src', 'lib', 'auth', 'policy.js'))
    jose = await import(path.join(SERVER, 'node_modules', 'jose', 'dist', 'webapi', 'index.js'))
    blocklist = loadBlocklist()
    kc = await createFakeKeycloak(jose, { issuer: ISSUER, clientSecret: CLIENT_SECRET, adminSecret: ADMIN_SECRET })
    kc.orgGroups = [G.own, G.a, G.b]
    kc.members = allMembers()

    upstream = { server: http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]') }) }) }
    await new Promise((r) => upstream.server.listen(0, '127.0.0.1', r))
    upstream.url = `http://127.0.0.1:${upstream.server.address().port}`

    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP_SQL(DB_PASSWORD))
    dbUrl = `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`
    const cps = Object.values(CP).map((c) => `('${c.id}', '${c.name.replace(/'/g, "''")}', ${c.inn ? `'${c.inn}'` : 'null'}, 'active')`).join(',')
    const users = Object.values(U).map((u) => `('${u.id}', 'authenticated', 'authenticated', '${u.email}', now(), now(), now(), '{}')`).join(',')
    const roles = Object.values(U).map((u) => `('${u.id}', '${u.role}', true, '${u.email}', ${u.cp ? `'${u.cp}'` : 'null'})`).join(',')
    internal(`insert into public.counterparties (id, name, inn, status) values ${cps};
      insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at, raw_user_meta_data) values ${users};
      insert into public.user_roles (user_id, role, is_approved, email, counterparty_id) values ${roles};
      insert into public.superadmins values ('${U.boss.id}');
      select 1`)
    const box = mods.box.createSecretBox(KEYS)
    authSql(`insert into osp_auth.meta (key, value) values ('canary', '${box.encrypt('osp-auth-canary', 'osp-auth-canary')}')`)
    for (const k of LINKED) {
      authSql(`insert into osp_auth.identity_links (issuer, subject, user_id, source) values ('${ISSUER}', '${KC[k].sub}', '${U[k].id}', 'link_file')`)
    }

    // До миграции: проверка отвечает FAIL (не ошибкой), состояние связей — «как было».
    pre = { check: sql(`set application_name = 'osp:internal';\n${GRANTS_CHECK}`) }
    sql(GRANTS_SQL)
    pre.afterOnce = authSql(`select count(*) || '|' || count(distinct access_grant) || '|' || count(*) filter (where access_revoked_at is null) from osp_auth.identity_links`)
    sql(GRANTS_SQL)
    pre.afterTwice = authSql(`select count(*) || '|' || count(distinct access_grant) from osp_auth.identity_links`)
    pre.check2 = sql(`set application_name = 'osp:internal';\n${GRANTS_CHECK}`)

    unitDb = mods.db.createDb({ url: dbUrl, max: 8, logger: { warn() {}, error() {} } })
    unitSessions = mods.sessions.createSessions({ db: unitDb, box })
    grants = mods.grants.createAccessGrants({ sessions: unitSessions })
    kcAdmin = mods.kcAdmin.createKcAdmin({
      issuer: ISSUER, admin: { clientId: 'osp-access-sync', clientSecret: ADMIN_SECRET, group: 'osp-access' }, fetch: kc.fetch,
    })

    await makeApp()
    await app.orgs.refreshRegistry({ force: true })
    for (const [org, cp] of [[ORG_A, CP.a.id], [ORG_B, CP.b.id]]) {
      authSql(`insert into osp_auth.org_links (issuer, su10_org_id, counterparty_id, source, match, linked_by)
        values ('${ISSUER}', '${org}', '${cp}', 'admin', 'admin', '${U.admin.id}') on conflict do nothing`)
    }
  })

  after(async () => {
    await app?.close()
    await unitDb?.close()
    upstream?.server.close()
    pgdb?.stop()
  })

  beforeEach(() => {
    // Чистое состояние: все допуски действуют, сессий нет, группа и организации — как в начале.
    for (const k of LINKED) openGrant(k)
    internal(`update osp_session.sessions set revoked_at = now(), revoke_reason = 'test_reset' where revoked_at is null`)
    authSql(`delete from osp_auth.org_exceptions`)
    kc.members = allMembers()
    kc.noAccess.clear()
    kc.orgOf.clear()
    kc.userGroups.clear()
    kc.users.clear()
    kc.forbid.clear()
    kc.down = false
    kc.delayMs = 0
    kc.groupFillers = 0
    kc.groupMissing = false
    kc.userGetMode = 'ok'
    kc.userGroupsMode = 'ok'
    gate.hold = null
    resetCon()
  })

  // ── Миграция ───────────────────────────────────────────────────────────────────────────────────────────────────
  it('миграция: до применения проверка отвечает FAIL; прежние связи — действующий допуск со своим идентификатором; повтор безопасен; после — только OK', () => {
    assert.match(pre.check, /^FAIL /m, 'до миграции проверка видит, что её нет')
    assert.ok(pre.check.split('\n').filter(Boolean).every((l) => /^(OK|FAIL) /.test(l)), pre.check)
    const [count, distinct, open] = pre.afterOnce.split('|').map(Number)
    assert.equal(count, LINKED.length)
    assert.equal(distinct, count, 'у каждой прежней связи свой идентификатор допуска')
    assert.equal(open, count, 'прежние связи — допуск действует')
    const [count2, distinct2] = pre.afterTwice.split('|').map(Number)
    assert.deepEqual([count2, distinct2], [count, distinct], 'повтор миграции безопасен')
    assert.ok(!/^FAIL/m.test(pre.check2), pre.check2)
    assert.equal(pre.check2.split('\n').filter((l) => l.startsWith('OK ')).length, 5, pre.check2)
    // Копия проверки для restore-copy.sh — слово в слово.
    assert.equal(fs.readFileSync(path.join(ROOT, 'migration', 'backup', 'checks', '20270402_identity_access_grants.sql'), 'utf8'), GRANTS_CHECK)
    // Согласованность отзыва (время и причина — вместе) держит база.
    assert.throws(() => authSql(`update osp_auth.identity_links set access_revoked_at = now() where subject = '${KC.emp.sub}'`), /identity_links_access_check/)
    assert.throws(() => authSql(`update osp_auth.identity_links set access_revoked_at = now(), access_revoked_reason = '' where subject = '${KC.emp.sub}'`), /identity_links_access_check/)
  })

  // ── Модуль: чтение, отзыв, восстановление ──────────────────────────────────────────────────────────────────────
  it('readGrantTx: нет связи и негодный subject — null; поля допуска; update ждёт, share отказывает сразу (55P03); неизвестная блокировка — ошибка', async () => {
    const { readGrantTx } = mods.grants
    const read = (sub, opts) => unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, sub, opts))
    assert.equal(await read(crypto.randomUUID()), null)
    assert.equal(await read('не-uuid'), null)
    assert.equal(await read(undefined), null)
    const g = await read(KC.emp.sub.toUpperCase())
    assert.equal(g.userId, U.emp.id)
    assert.equal(g.grant, linkRow('emp').grant)
    assert.equal(g.revokedAt, null)
    await assert.rejects(() => read(KC.emp.sub, { lock: 'exclusive' }), TypeError)

    let letGo
    const hold = new Promise((r) => { letGo = r })
    let locked
    const lockedP = new Promise((r) => { locked = r })
    const a = unitDb.write(null, async (tx) => { await readGrantTx(tx, ISSUER, KC.emp.sub, { lock: 'update' }); locked(); await hold })
    await lockedP
    await assert.rejects(() => read(KC.emp.sub, { lock: 'share' }), (err) => err.code === '55P03')
    const order = []
    const b = unitDb.write(null, async (tx) => { await readGrantTx(tx, ISSUER, KC.emp.sub, { lock: 'update' }); order.push('b') })
    await sleep(150)
    order.push('release')
    letGo()
    await Promise.all([a, b])
    assert.deepEqual(order, ['release', 'b'], 'update ждёт, пока первая транзакция не закончится')
    const shared = await read(KC.emp.sub, { lock: 'share' })
    assert.equal(shared.userId, U.emp.id, 'без конкурента share читает')
  })

  it('revokeGrantTx: без сессий закрывает допуск (новый идентификатор, причина, событие); повтор сдвигает отметку и идентификатор, причина остаётся первой, без нового события; сессии СУ-10 отзывает, парольные нет; связи нет — null', async () => {
    const before0 = linkRow('ghost')
    assert.equal(sessionsOf('ghost', 'keycloak'), 0, 'сессий нет')
    const revokes = events('sso.access.revoke')
    const r = await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.ghost.sub, 'sso_access_revoked'))
    assert.deepEqual(r, { userId: U.ghost.id, changed: true, sessions: 0 })
    const after1 = linkRow('ghost')
    assert.notEqual(after1.grant, before0.grant, 'новый идентификатор допуска')
    assert.ok(after1.at)
    assert.equal(after1.reason, 'sso_access_revoked')
    assert.equal(events('sso.access.revoke'), revokes + 1)
    assert.equal(authSql(`select detail->>'reason' from osp_auth.events where kind = 'sso.access.revoke' order by id desc limit 1`), 'sso_access_revoked')

    // Повторный отзыв закрытого допуска — подтверждённый отказ: отметка и идентификатор сдвигаются, причина остаётся первой, события
    // «закрыт» повторно нет; сессии СУ-10, появившиеся при закрытом допуске, отзываются.
    await addSession('ghost')
    await addSession('ghost', 'password')
    await sleep(20)
    const again = await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.ghost.sub, 'org_denied'))
    assert.deepEqual(again, { userId: U.ghost.id, changed: false, sessions: 1 })
    const after2 = linkRow('ghost')
    assert.ok(Date.parse(after2.at) > Date.parse(after1.at), 'отметка отзыва сдвинулась вперёд')
    assert.notEqual(after2.grant, after1.grant, 'идентификатор допуска сменился')
    assert.equal(after2.reason, 'sso_access_revoked', 'причина — первая, повтор её не затирает')
    assert.equal(events('sso.access.revoke'), revokes + 1, 'события без дублей')
    assert.equal(sessionsOf('ghost', 'keycloak'), 0)
    assert.equal(sessionsOf('ghost', 'password'), 1, 'парольная сессия не затронута')
    // readGrantTx отдаёт revokedAt надёжно: Date у закрытого допуска, null — у действующего (на этом строится отказ S4 и проверка S3).
    const { readGrantTx } = mods.grants
    const closedRead = await unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, KC.ghost.sub))
    assert.ok(closedRead.revokedAt instanceof Date)
    assert.equal(closedRead.grant, after2.grant)
    assert.equal((await unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, KC.emp.sub))).revokedAt, null)

    assert.equal(await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, crypto.randomUUID(), 'x')), null)
    assert.equal(await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, 'https://other.test/realms/x', KC.ghost.sub, 'x')), null)
    // Причина длиннее 100 знаков урезается (CHECK таблицы).
    openGrant('ghost')
    await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.ghost.sub, 'я'.repeat(300)))
    assert.equal(linkRow('ghost').reason.length, 100)
  })

  it('повторный отзыв, пока вход ждёт связь: отметка новее начала проверки — вход допуск не восстанавливает (restored: false, why: late)', async () => {
    const { restoreGrantTx } = mods.grants
    const dbNow = async () => (await unitDb.read(null, (tx) => tx.query('select clock_timestamp() as t'))).rows[0].t
    await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'sso_access_revoked')) // R1 (T1)
    await sleep(20)
    const startedAt = await dbNow() // начало входа (TL > T1)
    await sleep(20)
    let locked
    const lockedP = new Promise((r) => { locked = r })
    let commit
    const hold = new Promise((r) => { commit = r })
    // R2: подтверждённый отказ после начала входа; держит связь до COMMIT, вход встаёт в очередь.
    const second = unitDb.write(null, async (tx) => {
      await grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'sso_access_revoked')
      locked()
      await hold
    })
    await lockedP
    const login = unitDb.write(null, (tx) => restoreGrantTx(tx, ISSUER, KC.emp.sub, { checkStartedAt: startedAt }))
    const waiting = async () => Number(sql(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%identity_links%'`).trim().split('\n').at(-1))
    for (let i = 0; i < 100 && (await waiting()) === 0; i++) await sleep(50)
    assert.equal(await waiting(), 1, 'вход ждёт связь')
    commit()
    await second
    assert.deepEqual(await login, { restored: false, why: 'late' })
    assert.ok(closed('emp'), 'допуск остался закрытым')
  })

  it('restoreGrantTx: только проверкой, начатой после отзыва и при том же допуске; запоздалый ответ и смена допуска за время проверки — без восстановления', async () => {
    const { readGrantTx, restoreGrantTx } = mods.grants
    const revoke = () => unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'sso_access_revoked'))
    const restore = (opts) => unitDb.write(null, (tx) => restoreGrantTx(tx, ISSUER, KC.emp.sub, opts))
    const readNow = () => unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, KC.emp.sub))
    const dbNow = async () => (await unitDb.read(null, (tx) => tx.query('select clock_timestamp() as t'))).rows[0].t
    await assert.rejects(() => restore({}), TypeError)
    await assert.rejects(() => restore({ checkStartedAt: 'вчера' }), TypeError)

    // Допуск действует — нечего восстанавливать; связи нет.
    assert.deepEqual(await restore({ checkStartedAt: await dbNow() }), { restored: false, why: 'active' })
    assert.deepEqual(await unitDb.write(null, (tx) => restoreGrantTx(tx, ISSUER, crypto.randomUUID(), { checkStartedAt: new Date() })), { restored: false, why: 'no_link' })

    // Проверка начата ДО отзыва (допуск прочитан до неё): ответ запоздал — ничего.
    const g0 = (await readNow()).grant
    const startedEarly = await dbNow()
    await sleep(15)
    await revoke()
    const closed1 = linkRow('emp')
    assert.notEqual(closed1.grant, g0)
    assert.deepEqual(await restore({ checkStartedAt: startedEarly }), { restored: false, why: 'late' })
    assert.deepEqual(await restore({ checkStartedAt: startedEarly, grantBeforeCheck: g0 }), { restored: false, why: 'changed' })
    assert.deepEqual(linkRow('emp'), closed1, 'запоздалый ответ ничего не меняет')

    // Проверка начата ПОСЛЕ отзыва. Допуск «до проверки» — уже закрытый.
    await sleep(15)
    const startedLate = await dbNow()
    assert.deepEqual(await restore({ checkStartedAt: startedLate, grantBeforeCheck: g0 }), { restored: false, why: 'changed' }, 'не тот допуск, что был прочитан')
    const restores = events('sso.access.restore')
    const ok = await restore({ checkStartedAt: startedLate, grantBeforeCheck: closed1.grant })
    assert.equal(ok.restored, true)
    const reopened = linkRow('emp')
    assert.equal(reopened.at, null)
    assert.equal(reopened.reason, null)
    assert.notEqual(reopened.grant, closed1.grant, 'восстановление выдаёт новый идентификатор')
    assert.notEqual(reopened.grant, g0)
    assert.equal(events('sso.access.restore'), restores + 1)

    // Отзыв, восстановление, новый отзыв во время следующей проверки: допуск сменился — запоздалый ответ.
    await revoke()
    const closed2 = linkRow('emp')
    await sleep(15)
    const started2 = await dbNow()
    const grantBefore = (await readNow()).grant
    await sleep(15)
    openGrant('emp') // допуск «сменился» за время проверки (другой путь)
    await revoke()
    assert.deepEqual(await restore({ checkStartedAt: started2, grantBeforeCheck: grantBefore }), { restored: false, why: 'changed' })
    assert.deepEqual(await restore({ checkStartedAt: started2 }), { restored: false, why: 'late' }, 'без сверки допуска решает время: отзыв новее начала проверки')
    assert.notEqual(linkRow('emp').grant, closed2.grant)
    assert.ok(closed('emp'))
  })

  it('повторный отзыв не затирает причину: после org_exception_removed сверка группы причину не меняет, а отметка и идентификатор сдвигаются', async () => {
    await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'org_exception_removed'))
    const first = linkRow('emp')
    assert.equal(first.reason, 'org_exception_removed')
    kc.members = allMembers().filter((m) => m.id !== KC.emp.sub)
    await sleep(20)
    const r = await app.accessSync.run({ force: false })
    assert.equal(r.grantsClosed, 0, 'допуск уже был закрыт')
    const second = linkRow('emp')
    assert.equal(second.reason, 'org_exception_removed', 'причина первая')
    assert.ok(Date.parse(second.at) > Date.parse(first.at))
    assert.notEqual(second.grant, first.grant)
  })

  it('revokeGrantTx с expectedGrant: запоздалый отказ восстановленного допуска не закрывает (stale), сессии целы; закрытый допуск подтверждается; допуск тот же — закрывается', async () => {
    const { readGrantTx, restoreGrantTx } = mods.grants
    const revoke = (opts) => unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'sso_access_revoked', opts))
    // Допуск был закрыт; проверка начата, допуск до неё прочитан (закрытый).
    await revoke()
    const beforeCheck = (await unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, KC.emp.sub))).grant
    assert.equal(beforeCheck, linkRow('emp').grant)
    // Идёт проверка (ответ «denied» ещё не пришёл); новый вход восстанавливает допуск.
    await sleep(20)
    const startedAfter = (await unitDb.read(null, (tx) => tx.query('select clock_timestamp() as t'))).rows[0].t
    const restored = await unitDb.write(null, (tx) => restoreGrantTx(tx, ISSUER, KC.emp.sub, { checkStartedAt: startedAfter }))
    assert.equal(restored.restored, true)
    await addSession('emp')
    const open = linkRow('emp')
    assert.equal(open.at, null)
    // Запоздалый отказ с прежним expectedGrant: допуск действует и идентификатор другой — ничего не меняется.
    const stale = await revoke({ expectedGrant: beforeCheck })
    assert.deepEqual(stale, { userId: U.emp.id, changed: false, sessions: 0, stale: true })
    assert.deepEqual(linkRow('emp'), open, 'допуск действует, идентификатор прежний')
    assert.equal(sessionsOf('emp', 'keycloak'), 1, 'сессии целы')
    // Регистр идентификатора не важен; допуск тот же, что прочитан до проверки, — отказ закрывает.
    const fresh = await revoke({ expectedGrant: open.grant.toUpperCase() })
    assert.equal(fresh.stale, undefined)
    assert.equal(fresh.changed, true)
    assert.equal(fresh.sessions, 1)
    assert.ok(closed('emp'))
    // Закрытый допуск подтверждается и при чужом expectedGrant (сдвиг отметки), без пометки stale.
    const closedBefore = linkRow('emp')
    await sleep(20)
    const confirmed = await revoke({ expectedGrant: crypto.randomUUID() })
    assert.deepEqual(confirmed, { userId: U.emp.id, changed: false, sessions: 0 })
    assert.ok(Date.parse(linkRow('emp').at) > Date.parse(closedBefore.at))
  })

  // ── Сессия ─────────────────────────────────────────────────────────────────────────────────────────────────────
  it('principal.resolve: у сессии СУ-10 — kcIssuer и kcSubject, у парольной — null', async () => {
    const { createPrincipalResolver } = mods.principal
    const okRecheck = { ensure: async () => ({ ok: true }) }
    const userStatus = { get: async () => ({ is_approved: true, is_blocked: false }) }
    const isSuperadmin = async () => false
    const request = (token) => ({ headers: { cookie: `__Host-osp_session=${token}` }, ip: '127.0.0.1' })
    const kcSession = await addSession('emp')
    const own = await addSession('emp', 'password')
    const rKc = await createPrincipalResolver({ mode: 'keycloak', sessions: unitSessions, userStatus, isSuperadmin, recheck: okRecheck }).resolve(request(kcSession.token))
    assert.equal(rKc.kind, 'user')
    assert.equal(rKc.session.authSource, 'keycloak')
    assert.equal(rKc.session.kcIssuer, ISSUER)
    assert.equal(rKc.session.kcSubject, KC.emp.sub)
    const rOwn = await createPrincipalResolver({ mode: 'own', sessions: unitSessions, userStatus, isSuperadmin }).resolve(request(own.token))
    assert.equal(rOwn.kind, 'user')
    assert.equal(rOwn.session.authSource, 'password')
    assert.equal(rOwn.session.kcIssuer, null)
    assert.equal(rOwn.session.kcSubject, null)
    assert.deepEqual(Object.keys(rOwn.session).sort(), ['authSource', 'csrf', 'idHash', 'kcIssuer', 'kcSubject', 'mustChange', 'token'], 'других изменений контракта сессии нет')
  })

  // ── Служебная проверка ─────────────────────────────────────────────────────────────────────────────────────────
  it('hasAccess: член группы — true; не член, отключён, нет в realm — false; 403, сбой, нет группы, неверный вид ответа, не UUID — исключение; страницы по 100', async () => {
    const stranger = crypto.randomUUID()
    assert.equal(await kcAdmin.hasAccess(KC.emp.sub), true)
    assert.equal(await kcAdmin.hasAccess(KC.emp.sub.toUpperCase()), true)
    assert.equal(await kcAdmin.hasAccess(stranger), false, 'нет в realm — 404 после успешного поиска группы')
    kc.users.set(stranger, { enabled: true })
    assert.equal(await kcAdmin.hasAccess(stranger), false, 'учётка есть, в группе доступа не состоит')
    kc.members = [...allMembers(), member({ sub: stranger, email: 'x@su10.ru', given: 'И', family: 'Ф' }, false)]
    kc.users.delete(stranger)
    assert.equal(await kcAdmin.hasAccess(stranger), false, 'отключённый участник группы допуска не имеет')
    // Много групп у учётки: нужная — на второй странице.
    kc.groupFillers = 150
    assert.equal(await kcAdmin.hasAccess(KC.emp.sub), true)
    kc.groupFillers = 0

    kc.forbid.add('user_get')
    await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => err.code === 'http' && err.status === 403)
    kc.forbid.clear()
    kc.forbid.add('user_groups')
    await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => err.code === 'http' && err.status === 403)
    kc.forbid.clear()
    kc.groupMissing = true
    await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => err.code === 'group_not_found')
    // Группа не найдена — решение о человеке не принято, даже если учётки в realm нет (раньше первым шёл поиск учётки и отвечал false).
    await assert.rejects(() => kcAdmin.hasAccess(stranger), (err) => err.code === 'group_not_found')
    kc.groupMissing = false
    kc.down = true
    await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => /^(network|token|discovery)/.test(err.code))
    kc.down = false
    await assert.rejects(() => kcAdmin.hasAccess('не-uuid'), (err) => err.code === 'subject_shape')
    // Неверный вид ответа — исключение, а не «нет допуска».
    for (const mode of ['array', 'string', 'no_enabled']) {
      kc.userGetMode = mode
      await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => err.code === 'user_shape', mode)
    }
    kc.userGetMode = 'ok'
    kc.userGroupsMode = 'object'
    await assert.rejects(() => kcAdmin.hasAccess(KC.emp.sub), (err) => err.code === 'user_groups_shape')
    kc.userGroupsMode = 'ok'
  })

  it('проба прав (probe): включённый участник группы обязан получить true — ложное «нет» (неверный путь учётки) проваливает шаг user_access; пропуск отключённых', async () => {
    const stepOf = (res, name) => res.steps.find((x) => x.step === name)
    const good = await kcAdmin.probe()
    assert.equal(stepOf(good, 'user_access')?.ok, true, JSON.stringify(good.steps))
    assert.equal(good.ok, true, JSON.stringify(good.steps))
    // Первый участник — отключённый: проба берёт первого ВКЛЮЧЁННОГО (для отключённого «нет» — верный ответ).
    kc.members = [{ ...member(KC.ghost), enabled: false }, member(KC.emp)]
    const withDisabledFirst = await kcAdmin.probe()
    assert.equal(stepOf(withDisabledFirst, 'user_access')?.ok, true, JSON.stringify(withDisabledFirst.steps))
    kc.members = allMembers()
    // Адрес учётки отвечает 404 для всех (чужой путь): hasAccess вернул бы false каждому — проба это ловит.
    kc.userGetMode = 'not_found_all'
    assert.equal(await kcAdmin.hasAccess(KC.emp.sub), false, 'сам вызов не отличает это от «учётки нет»')
    const broken = await kcAdmin.probe()
    assert.equal(broken.ok, false)
    const step = stepOf(broken, 'user_access')
    assert.equal(step.ok, false)
    assert.equal(step.code, 'access_check_false_negative')
    kc.userGetMode = 'ok'
    // Группа без включённых участников: проверять нечего — шаг не запускается.
    kc.members = [{ ...member(KC.ghost), enabled: false }]
    const none = await kcAdmin.probe()
    assert.equal(stepOf(none, 'user_access'), undefined)
    kc.members = allMembers()
  })

  it('checkSubjectAccess: allowed / denied / unavailable; организация с исключением и без; срок; без служебного клиента', async () => {
    const { checkSubjectAccess } = mods.grants
    const warns = []
    const log = { warn: (fields, msg) => warns.push({ fields, msg }) }
    const check = (k, over = {}) => checkSubjectAccess({ db: unitDb, orgs: app.orgs, kcAdmin, issuer: ISSUER, subject: KC[k].sub, userId: U[k].id, log, ...over })
    kc.userGroups.set(KC.emp.sub, userGroupsOf(G.own))
    assert.equal(await check('emp'), 'allowed', 'член группы, своя организация')

    kc.members = allMembers().filter((m) => m.id !== KC.emp.sub)
    assert.equal(await check('emp'), 'denied', 'не в группе доступа')
    kc.members = allMembers().map((m) => (m.id === KC.emp.sub ? { ...m, enabled: false } : m))
    assert.equal(await check('emp'), 'denied', 'учётка отключена')
    kc.members = allMembers()

    // Организация: сотрудник не в своей — отказ; исключение для той же организации — допуск; для другой — отказ.
    kc.userGroups.set(KC.emp.sub, userGroupsOf(G.a))
    assert.equal(await check('emp'), 'denied', 'сотрудник в организации подрядчика без исключения')
    authSql(`insert into osp_auth.org_exceptions (issuer, subject, su10_org_id, reason, created_by) values ('${ISSUER}', '${KC.emp.sub}', '${ORG_A}', 'тест', '${U.boss.id}')`)
    assert.equal(await check('emp'), 'allowed', 'исключение суперадминистратора для той же организации')
    kc.userGroups.set(KC.emp.sub, userGroupsOf(G.b))
    assert.equal(await check('emp'), 'denied', 'исключение для другой организации не действует')
    kc.userGroups.set(KC.emp.sub, userGroupsOf(G.own, G.a))
    assert.equal(await check('emp'), 'denied', 'две организации — исключением не покрывается')
    kc.userGroups.set(KC.emp.sub, [])
    assert.equal(await check('emp'), 'denied', 'организации нет вовсе')
    // Подрядчик: контрагент из связи организации — допуск; другая организация (смена контрагента) — отказ.
    kc.userGroups.set(KC.con.sub, userGroupsOf(G.a))
    assert.equal(await check('con'), 'allowed')
    kc.userGroups.set(KC.con.sub, userGroupsOf(G.b))
    assert.equal(await check('con'), 'denied')

    // Нет решения о человеке — unavailable (не denied): сбой, 403 Admin API, нет группы в realm, срок, нет служебного клиента.
    kc.userGroups.set(KC.emp.sub, userGroupsOf(G.own))
    kc.down = true
    assert.equal(await check('emp'), 'unavailable')
    kc.down = false
    kc.forbid.add('user_groups')
    assert.equal(await check('emp'), 'unavailable')
    kc.forbid.clear()
    kc.groupMissing = true
    assert.equal(await check('emp'), 'unavailable')
    kc.groupMissing = false
    kc.delayMs = 400
    const t0 = Date.now()
    assert.equal(await check('emp', { timeoutMs: 100 }), 'unavailable')
    assert.ok(Date.now() - t0 < 350, 'проверка ограничена по времени')
    await sleep(1800) // обращения, ушедшие к Keycloak до срока, дорабатывают сами
    kc.delayMs = 0
    assert.equal(await check('emp', { kcAdmin: null }), 'unavailable', 'служебный клиент не настроен')
    assert.equal(await check('emp'), 'allowed', 'после сбоя Keycloak снова отвечает')
    assert.equal(await check('emp', { subject: 'не-uuid' }), 'denied')
    // Правило организации отключается только явно (orgs: false).
    assert.equal(await check('emp', { orgs: false }), 'allowed', 'явное отключение правила организации')
    // Правило организации нельзя пропустить молча: без orgs (забыли передать) — ошибка, а не «allowed».
    await assert.rejects(() => check('emp', { orgs: null }), TypeError)
    await assert.rejects(() => check('emp', { orgs: undefined }), TypeError)
    await assert.rejects(() => check('emp', { orgs: {} }), TypeError)
    assert.ok(warns.length >= 3, 'сбои записаны')
    assert.ok(warns.every((w) => Object.keys(w.fields).every((key) => ['code', 'status'].includes(key))), 'в журнал — только код и статус, без ответов Admin API')
  })

  // ── Пути отзыва ────────────────────────────────────────────────────────────────────────────────────────────────
  it('сверка группы: допуск закрывается у ВСЕХ не из группы — и без сессий; остальные не тронуты; повторная сверка подтверждает отказ (отметка вперёд, без новых событий)', async () => {
    await loginAs(KC.emp)
    assert.equal(sessionsOf('emp', 'keycloak'), 1)
    assert.equal(sessionsOf('ghost', 'keycloak'), 0)
    const adminBefore = linkRow('admin')
    kc.members = allMembers().filter((m) => m.id !== KC.emp.sub && m.id !== KC.ghost.sub)
    const r = await app.accessSync.run({ force: false })
    assert.equal(r.held, false, JSON.stringify(r))
    assert.equal(r.revoked, 1, 'сессии — как прежде: одна учётка')
    assert.equal(r.grantsClosed, 2, 'допуски — две учётки, в том числе без сессий')
    for (const k of ['emp', 'ghost']) {
      assert.ok(closed(k), k)
      assert.equal(linkRow(k).reason, 'sso_access_revoked')
    }
    assert.equal(sessionsOf('emp', 'keycloak'), 0)
    assert.deepEqual(linkRow('admin'), adminBefore, 'остальные не тронуты')
    const revokes = events('sso.access.revoke')
    const snapshot = [linkRow('emp'), linkRow('ghost')]
    await sleep(20)
    const r2 = await app.accessSync.run({ force: false })
    assert.equal(r2.grantsClosed, 0)
    assert.equal(r2.revoked, 0)
    assert.equal(events('sso.access.revoke'), revokes, 'повторная сверка не пишет событий закрытия')
    const again = [linkRow('emp'), linkRow('ghost')]
    again.forEach((row, i) => {
      assert.ok(Date.parse(row.at) > Date.parse(snapshot[i].at), 'подтверждённый отказ сдвинул отметку отзыва')
      assert.notEqual(row.grant, snapshot[i].grant)
    })
    // Возврат в группу допуск сам не восстанавливает — только вход.
    kc.members = allMembers()
    await app.accessSync.run({ force: false })
    assert.ok(closed('emp') && closed('ghost'))
  })

  it('предохранитель допусков без сессий — отдельный: 15 связей без сессий и одна с живой сессией вне группы — сессия отозвана, допуски без сессий задержаны; --force принимает', async () => {
    const bulk = Array.from({ length: 15 }, (_, i) => ({ id: crypto.randomUUID(), sub: crypto.randomUUID(), email: `bulk${i}@su10.ru` }))
    internal(`insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at, raw_user_meta_data) values
      ${bulk.map((b) => `('${b.id}', 'authenticated', 'authenticated', '${b.email}', now(), now(), now(), '{}')`).join(',')};
      insert into public.user_roles (user_id, role, is_approved, email) values ${bulk.map((b) => `('${b.id}', 'engineer', true, '${b.email}')`).join(',')};
      select 1`)
    authSql(`insert into osp_auth.identity_links (issuer, subject, user_id, source) values ${bulk.map((b) => `('${ISSUER}', '${b.sub}', '${b.id}', 'link_file')`).join(',')}`)
    try {
      await loginAs(KC.emp)
      assert.equal(sessionsOf('emp', 'keycloak'), 1)
      kc.members = allMembers().filter((m) => m.id !== KC.emp.sub) // emp — с живой сессией вне группы; 15 bulk — без сессий
      const warnsBefore = logs.length
      const held = await app.accessSync.run({ force: false })
      assert.equal(held.held, false, 'прежний предохранитель (по сессиям) не сработал: ' + JSON.stringify(held))
      assert.equal(held.revoked, 1, 'сессия отозвана, как до допусков')
      assert.equal(sessionsOf('emp', 'keycloak'), 0)
      assert.equal(held.grantsHeld, true, JSON.stringify(held))
      assert.equal(held.grantsPending, 15, 'без сессий и с действующим допуском — 15 bulk (emp закрывается вместе с сессией): ' + JSON.stringify(held))
      assert.equal(held.grantsClosed, 1, 'закрыт только допуск учётки с сессией')
      assert.ok(closed('emp'))
      assert.equal(authSql(`select count(*) from osp_auth.identity_links where access_revoked_at is not null`), '1', 'допуски без сессий не тронуты')
      assert.equal(events('sso.sync.grants_held'), 1, 'заметное событие в журнале')
      assert.ok(logs.slice(warnsBefore).some((l) => /закрытие допусков СУ-10 без сессий задержано/.test(l)), 'предупреждение в журнале службы')
      const forced = await app.accessSync.run({ force: true })
      assert.equal(forced.held, false)
      assert.equal(forced.grantsHeld, false)
      assert.equal(forced.grantsClosed, 15)
      assert.equal(authSql(`select count(*) from osp_auth.identity_links where access_revoked_at is not null`), '16')
    } finally {
      authSql(`delete from osp_auth.identity_links where subject = any(array[${bulk.map((b) => `'${b.sub}'::uuid`).join(',')}])`)
      internal(`delete from public.user_roles where user_id = any(array[${bulk.map((b) => `'${b.id}'::uuid`).join(',')}]);
        delete from auth.users where id = any(array[${bulk.map((b) => `'${b.id}'::uuid`).join(',')}]); select 1`)
    }
  })

  it('прежний предохранитель по сессиям остаётся: массовый отзыв сессий задерживает всё (в том числе допуски), --force принимает', async () => {
    const bulk = Array.from({ length: 12 }, (_, i) => ({ id: crypto.randomUUID(), sub: crypto.randomUUID(), email: `sess${i}@su10.ru` }))
    internal(`insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at, raw_user_meta_data) values
      ${bulk.map((b) => `('${b.id}', 'authenticated', 'authenticated', '${b.email}', now(), now(), now(), '{}')`).join(',')};
      insert into public.user_roles (user_id, role, is_approved, email) values ${bulk.map((b) => `('${b.id}', 'engineer', true, '${b.email}')`).join(',')};
      select 1`)
    authSql(`insert into osp_auth.identity_links (issuer, subject, user_id, source) values ${bulk.map((b) => `('${ISSUER}', '${b.sub}', '${b.id}', 'link_file')`).join(',')}`)
    try {
      for (const b of bulk) {
        await unitDb.write(null, async (tx) => {
          await tx.mark('internal')
          await unitSessions.createInTx(tx, { userId: b.id, keycloak: { issuer: ISSUER, subject: b.sub, sid: 's', refreshToken: 'rt', idToken: null } })
        })
      }
      kc.members = allMembers()
      const held = await app.accessSync.run({ force: false })
      assert.equal(held.held, true, JSON.stringify(held))
      assert.ok(held.reasons.includes('revoke'))
      assert.equal(held.revoked, 0)
      assert.equal(held.grantsClosed, 0)
      assert.equal(authSql(`select count(*) from osp_auth.identity_links where access_revoked_at is not null`), '0')
      const forced = await app.accessSync.run({ force: true })
      assert.equal(forced.revoked, 12)
      assert.equal(forced.grantsClosed, 12)
    } finally {
      authSql(`delete from osp_auth.identity_links where subject = any(array[${bulk.map((b) => `'${b.sub}'::uuid`).join(',')}])`)
      internal(`delete from public.user_roles where user_id = any(array[${bulk.map((b) => `'${b.id}'::uuid`).join(',')}]);
        delete from auth.users where id = any(array[${bulk.map((b) => `'${b.id}'::uuid`).join(',')}]); select 1`)
    }
  })

  it('перепроверка: отказ по группе — допуск закрыт и все сессии СУ-10; отказ организации и смена контрагента — тоже', async () => {
    // Группа доступа: роли доступа в токене нет.
    const e1 = (await loginAs(KC.emp)).c
    const e2 = (await loginAs(KC.emp)).c
    kc.noAccess.add(KC.emp.sub)
    ageCheck(e1)
    const r1 = await me(e1, { activity: true })
    assert.equal(r1.statusCode, 403)
    assert.equal(r1.json().code, 'OSP_NO_PORTAL_ACCESS')
    assert.ok(closed('emp'))
    assert.equal(linkRow('emp').reason, 'sso_access_revoked')
    assert.equal((await me(e2)).statusCode, 401, 'закрыты все сессии СУ-10 пользователя, а не одна')
    kc.noAccess.clear()

    // Организация сотрудника: не своя — 403, допуск закрыт.
    openGrant('emp')
    const e3 = (await loginAs(KC.emp)).c
    setOrg(KC.emp, [ORG_A])
    ageCheck(e3)
    const r2 = await me(e3, { activity: true })
    assert.equal(r2.statusCode, 403)
    assert.equal(r2.json().code, 'OSP_ORG_DENIED')
    assert.equal(linkRow('emp').reason, 'org_denied')

    // Подрядчик: другая организация — смена контрагента, допуск закрыт; без связи — отказ.
    resetCon()
    const c1 = (await loginAs(KC.con)).c
    assert.ok(!closed('con'))
    setOrg(KC.con, [ORG_B])
    ageCheck(c1)
    const r3 = await me(c1, { activity: true })
    assert.equal(r3.statusCode, 401)
    assert.equal(r3.json().code, 'OSP_ORG_CHANGED')
    assert.equal(linkRow('con').reason, 'org_changed')
  })

  it('вход: отказ организации закрывает допуск; смена организации при входе — нет; успешный вход после отзыва восстанавливает (новый идентификатор)', async () => {
    // Отказ организации при входе: допуск закрыт, сессии нет.
    setOrg(KC.emp, [ORG_A])
    const denied = await loginAs(KC.emp)
    assert.equal(denied.location, '/login?sso_error=org_denied')
    assert.ok(closed('emp'))
    assert.equal(linkRow('emp').reason, 'org_denied')
    // Вход подрядчика с другой организацией: контрагент сменился, допуск при этом не закрывается.
    setOrg(KC.con, [ORG_B])
    const moved = await loginAs(KC.con)
    assert.equal(moved.location, `${ORIGIN}/tenders`)
    assert.ok(!closed('con'))
    kc.orgOf.clear()

    // Восстановление: отзыв (сверка группы) раньше входа — вход его снимает, идентификатор новый.
    openGrant('emp')
    kc.members = allMembers().filter((m) => m.id !== KC.emp.sub)
    await app.accessSync.run({ force: false })
    const revoked = linkRow('emp')
    assert.ok(revoked.at)
    kc.members = allMembers()
    await sleep(30)
    const restores = events('sso.access.restore')
    const ok = await loginAs(KC.emp)
    assert.equal(ok.location, `${ORIGIN}/tenders`)
    const after = linkRow('emp')
    assert.equal(after.at, null)
    assert.equal(after.reason, null)
    assert.notEqual(after.grant, revoked.grant)
    assert.equal(events('sso.access.restore'), restores + 1)
    // Вход при действующем допуске ничего не меняет (идентификатор тот же).
    await loginAs(KC.emp)
    assert.equal(linkRow('emp').grant, after.grant)
    assert.equal(events('sso.access.restore'), restores + 1)
  })

  it('вход без роли доступа в токене (/no-access): подтверждённый отказ закрывает допуск и сессии СУ-10; учётка без связи — просто /no-access', async () => {
    const live = (await loginAs(KC.emp)).c
    assert.ok(!closed('emp'))
    const revokes = events('sso.access.revoke')
    kc.noAccess.add(KC.emp.sub)
    const r = await loginAs(KC.emp)
    assert.equal(r.location, '/no-access')
    assert.equal(r.c.session, null, 'сессии нет')
    assert.ok(closed('emp'))
    assert.equal(linkRow('emp').reason, 'sso_access_revoked')
    assert.equal(events('sso.access.revoke'), revokes + 1)
    assert.equal((await me(live)).statusCode, 401, 'сессии СУ-10 пользователя закрыты')
    // Нет связи (чужая учётка без заявки) — отказ без ошибок.
    const stranger = { sub: crypto.randomUUID(), email: 'nobody@su10.ru', given: 'Н', family: 'Икто', org: [OWN] }
    kc.noAccess.add(stranger.sub)
    const r2 = await loginAs(stranger)
    assert.equal(r2.location, '/no-access')
    assert.equal(events('sso.access.revoke'), revokes + 1)
  })

  it('снятие исключения закрывает допуск и сессии СУ-10', async () => {
    const boss = (await loginAs(KC.boss)).c
    setOrg(KC.emp, [ORG_A])
    assert.equal((await loginAs(KC.emp)).location, '/login?sso_error=org_denied', 'организация учётки записана, исключения ещё нет')
    const add = await adminCall(boss, 'POST', '/api/admin/su10-org-exceptions', { subject: KC.emp.sub, reason: 'Совместитель' })
    assert.equal(add.statusCode, 200, add.body)
    await sleep(30)
    const e = (await loginAs(KC.emp)).c
    assert.equal((await me(e)).statusCode, 200)
    assert.ok(!closed('emp'))
    const del = await adminCall(boss, 'DELETE', `/api/admin/su10-org-exceptions/${KC.emp.sub}`)
    assert.equal(del.statusCode, 200, del.body)
    assert.equal(del.json().revoked, 1)
    assert.ok(closed('emp'))
    assert.equal(linkRow('emp').reason, 'org_exception_removed')
    assert.equal((await me(e)).statusCode, 401)
    // Без живых сессий допуск закрывается так же.
    openGrant('ghost')
    authSql(`insert into osp_auth.org_exceptions (issuer, subject, su10_org_id, reason, created_by) values ('${ISSUER}', '${KC.ghost.sub}', '${OWN}', 'тест', '${U.boss.id}')`)
    const del2 = await adminCall(boss, 'DELETE', `/api/admin/su10-org-exceptions/${KC.ghost.sub}`)
    assert.equal(del2.statusCode, 200, del2.body)
    assert.equal(del2.json().revoked, 0)
    assert.ok(closed('ghost'))
  })

  it('запоздалый ответ: отзыв во время входа — вход выдаёт сессию (вход не менялся), допуск остаётся закрытым (revokedAt !== null: S4 откажет «войдите заново», S3 не применит); следующий вход, начатый после отзыва, восстанавливает', async () => {
    let reached
    const reachedP = new Promise((r) => { reached = r })
    let release
    const releaseP = new Promise((r) => { release = r })
    gate.hold = { reached, release: releaseP }
    const login = loginAs(KC.emp)
    await reachedP // обмен кода идёт: проверка уже началась
    kc.members = allMembers().filter((m) => m.id !== KC.emp.sub)
    const sync = await app.accessSync.run({ force: false })
    assert.equal(sync.grantsClosed, 1, JSON.stringify(sync))
    const revoked = linkRow('emp')
    release()
    const r = await login
    assert.equal(r.location, `${ORIGIN}/tenders`, 'вход прошёл: токен был выдан до отзыва')
    assert.deepEqual(linkRow('emp'), revoked, 'отзыв новее начала проверки — вход его не снимает')
    // Правило потребителей: сессия есть, а допуск закрыт — это видно по revokedAt, и только по нему.
    assert.equal((await me(r.c)).statusCode, 200, 'сессия выдана')
    const seen = await unitDb.write(null, (tx) => mods.grants.readGrantTx(tx, ISSUER, KC.emp.sub))
    assert.ok(seen.revokedAt instanceof Date, 'revokedAt !== null')
    assert.equal(seen.grant, revoked.grant)
    kc.members = allMembers()
    await sleep(30)
    await loginAs(KC.emp)
    assert.equal(linkRow('emp').at, null, 'следующий вход начат после отзыва — восстановление')
    assert.notEqual(linkRow('emp').grant, revoked.grant)
  })

  it('completeLogin: без отметки начала проверки, с негодной (Date.now(), будущее) и с отметкой до отзыва допуск не восстанавливается; с отметкой после — восстанавливается', async () => {
    const identity = mods.identity.createIdentity({
      db: unitDb, issuer: ISSUER, sessions: unitSessions, createUserTx: async () => ({ ok: false }), isSuperadmin: async () => false, orgs: app.orgs,
    })
    const login = (checkStartedMono) => identity.completeLogin({
      subject: KC.emp.sub, email: KC.emp.email, fullName: 'Иванов Иван', orgIds: [OWN], checkStartedMono,
      keycloak: { sid: 'sid-c', refreshToken: 'rt-complete', idToken: null },
    })
    await unitDb.write(null, (tx) => grants.revokeGrantTx(tx, ISSUER, KC.emp.sub, 'sso_access_revoked'))
    const revoked = linkRow('emp')
    await sleep(30)
    const none = await login(null)
    assert.equal(none.kind, 'user')
    assert.ok(none.session, 'сессия выдана')
    assert.deepEqual(linkRow('emp'), revoked, 'без отметки начала — не восстанавливается')
    const early = await login(performance.now() - 60_000)
    assert.equal(early.kind, 'user')
    assert.deepEqual(linkRow('emp'), revoked, 'проверка начата до отзыва — не восстанавливается')
    // Негодная отметка — ошибка вызова, закрыто по умолчанию: Date.now() вместо performance.now(), начало «в будущем», не число.
    for (const wrong of [Date.now(), performance.now() + 60_000, '12', NaN, undefined]) {
      const w = await login(wrong)
      assert.equal(w.kind, 'user', String(wrong))
      assert.deepEqual(linkRow('emp'), revoked, `${String(wrong)} — допуск не восстановлен`)
    }
    const fresh = await login(performance.now())
    assert.equal(fresh.kind, 'user')
    assert.equal(linkRow('emp').at, null)
    assert.notEqual(linkRow('emp').grant, revoked.grant)
  })

  // ── Блокировки ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('вход, отзыв, перепроверка и снятие исключения параллельно — взаимоблокировок нет', async () => {
    const boss = (await loginAs(KC.boss)).c
    const baseline = deadlocks()
    const rounds = 10
    for (let i = 0; i < rounds; i++) {
      openGrant('emp')
      openGrant('con')
      resetCon()
      kc.orgOf.clear()
      kc.members = allMembers().filter((m) => m.id !== KC.emp.sub)
      // Живые сессии для перепроверки (организация — как у всех).
      const empSession = (await loginAs(KC.emp)).c
      const conSession = (await loginAs(KC.con)).c
      // Сотрудник — в организации подрядчика, но с исключением: вход и перепроверка проходят, а снятие исключения и сверка группы
      // закрывают допуск. Подрядчик переходит в другую организацию: перепроверка и вход меняют контрагента.
      setOrg(KC.emp, [ORG_A])
      setOrg(KC.con, [ORG_B])
      authSql(`insert into osp_auth.org_exceptions (issuer, subject, su10_org_id, reason, created_by) values ('${ISSUER}', '${KC.emp.sub}', '${ORG_A}', 'тест', '${U.boss.id}')
        on conflict (issuer, subject) do nothing`)
      ageCheck(empSession)
      ageCheck(conSession)
      const results = await Promise.allSettled([
        loginAs(KC.emp), loginAs(KC.con),
        app.accessSync.run({ force: true }),
        me(empSession, { activity: true }), me(conSession, { activity: true }),
        adminCall(boss, 'DELETE', `/api/admin/su10-org-exceptions/${KC.emp.sub}`),
      ])
      for (const r of results) {
        assert.equal(r.status, 'fulfilled', String(r.reason?.stack || r.reason))
        const code = r.value?.statusCode ?? r.value?.res?.statusCode
        if (code !== undefined) assert.ok(code < 500, `${code} ${r.value?.body ?? ''}`)
      }
    }
    assert.equal(deadlocks(), baseline, 'счётчик взаимоблокировок базы не вырос')
    assert.ok(!logs.some((l) => /deadlock|40P01/i.test(l)), 'в журнале нет взаимоблокировок')
  })

  it('порядок блокировок: путь отзыва ждёт связь, не держа ни роль, ни организацию, — вход, державший связь, берёт их без ожидания', async () => {
    const { readGrantTx } = mods.grants
    const orgsMod = await import(path.join(SERVER, 'src', 'lib', 'auth', 'orgs.js'))
    let held
    const heldP = new Promise((r) => { held = r })
    let letGo
    const hold = new Promise((r) => { letGo = r })
    // «Вход»: связь уже под замком; после того как отзыв встал в очередь, берёт роль и организацию — NOWAIT / try: ждать нечего.
    const login = unitDb.write(null, async (tx) => {
      await readGrantTx(tx, ISSUER, KC.emp.sub, { lock: 'update' })
      held()
      await hold
      await tx.mark('internal')
      await tx.query('select 1 from public.user_roles where user_id = $1 for update nowait', [U.emp.id])
      await tx.mark('auth')
      const org = (await tx.query('select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as ok', [orgsMod.lockKey(ISSUER, ORG_A)])).rows[0]
      assert.equal(org.ok, true, 'организация свободна: отзыв её не держит')
      return true
    })
    await heldP
    // «Отзыв»: отказ организации (сотрудник в чужой организации) — applyTx.
    const revoke = app.orgs.applyOnRecheck({ userId: U.emp.id, subject: KC.emp.sub, orgIds: [ORG_A] })
    const waiting = async () => Number(sql(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%identity_links%'`).trim().split('\n').at(-1))
    for (let i = 0; i < 100 && (await waiting()) === 0; i++) await sleep(50)
    assert.equal(await waiting(), 1, 'отзыв стоит в очереди на связь')
    letGo()
    assert.equal(await login, true)
    const r = await revoke
    assert.deepEqual(r, { ok: false, key: 'denied' })
    assert.equal(linkRow('emp').reason, 'org_denied')
  })

  // ── Откат миграции (последним: меняет схему) ───────────────────────────────────────────────────────────────────
  it('откат миграции: очередь закрыта от записи на время проверки; отказывает при задании сотрудника с идентификатором допуска; иначе убирает колонки, повторная выкладка возвращает их', async () => {
    internal(`create table osp_private.counterparty_focus_import_jobs (id uuid primary key default gen_random_uuid(), owner_access_grant uuid); select 1`)
    // Задание ставится параллельно откату: вставка в очередь не закоммичена — откат ждёт (LOCK … SHARE MODE), а после COMMIT видит строку и отказывает.
    let committed
    const holdInsert = new Promise((r) => { committed = r })
    let inserted
    const insertedP = new Promise((r) => { inserted = r })
    const writer = unitDb.write(null, async (tx) => {
      await tx.query('insert into osp_private.counterparty_focus_import_jobs (owner_access_grant) values (gen_random_uuid())')
      inserted()
      await holdInsert
    })
    await insertedP
    const bin = process.env.PG_BIN ? path.join(process.env.PG_BIN, 'psql') : 'psql'
    const child = spawn(bin, pgdb.args(), { env: pgdb.env })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)))
    let done = false
    exited.then(() => { done = true })
    child.stdin.end(`set role api_login;\n${GRANTS_ROLLBACK}`)
    await sleep(800)
    assert.equal(done, false, 'откат ждёт закрытия записи в очередь, а не проверяет, не дождавшись её')
    committed()
    await writer
    assert.notEqual(await exited, 0)
    assert.match(out, /Откат запрещён: в очереди импорта есть задания сотрудников/)
    assert.equal(authSql(`select count(*) from information_schema.columns where table_schema = 'osp_auth' and table_name = 'identity_links' and column_name like 'access_%'`), '3')
    internal('delete from osp_private.counterparty_focus_import_jobs; select 1')
    sql(GRANTS_ROLLBACK)
    assert.equal(authSql(`select count(*) from information_schema.columns where table_schema = 'osp_auth' and table_name = 'identity_links' and column_name like 'access_%'`), '0')
    assert.equal(authSql(`select count(*) from osp_auth.identity_links`), String(LINKED.length), 'связи остались')
    // Служба выложена раньше миграции (колонок нет): не ошибка базы, а деградация — связь без допуска (legacy), прежнее поведение входа (отдельный тест ниже).
    assert.deepEqual(await unitDb.write(null, (tx) => mods.grants.readGrantTx(tx, ISSUER, KC.emp.sub)),
      { userId: U.emp.id, grant: null, revokedAt: null, legacy: true })
    sql(GRANTS_ROLLBACK) // повтор безопасен
    sql(GRANTS_SQL)
    assert.equal(authSql(`select count(*) from osp_auth.identity_links where access_revoked_at is null`), String(LINKED.length))
    const out2 = sql(`set application_name = 'osp:internal';\n${GRANTS_CHECK}`)
    assert.ok(!/^FAIL/m.test(out2), out2)
    internal('drop table osp_private.counterparty_focus_import_jobs; select 1')
  })

  it('служба на базе без 20270402 (образ выложен раньше migrate или миграцию откатили): вход, перепроверка (группа, организация), сверка группы, отказ организации при входе и снятие исключения работают как до этапа 3 — отзывают сессии и ничего не пишут в колонки допуска', async () => {
    const { readGrantTx, restoreGrantTx } = mods.grants
    sql(GRANTS_ROLLBACK)
    try {
      assert.equal(authSql(`select count(*) from information_schema.columns where table_schema = 'osp_auth' and table_name = 'identity_links' and column_name like 'access_%'`), '0')
      const revokeEvents = () => events('sso.access.revoke') + events('sso.access.restore')
      const eventsBefore = revokeEvents()

      // Чтение и восстановление: допуска нет — отдаётся связь с признаком legacy, записи нет.
      const link = await unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, KC.emp.sub, { lock: 'update' }))
      assert.deepEqual(link, { userId: U.emp.id, grant: null, revokedAt: null, legacy: true })
      assert.equal(await unitDb.write(null, (tx) => readGrantTx(tx, ISSUER, crypto.randomUUID())), null, 'связи нет — null, как раньше')
      assert.deepEqual(await unitDb.write(null, (tx) => restoreGrantTx(tx, ISSUER, KC.emp.sub, { checkStartedAt: new Date() })), { restored: false, why: 'legacy' })

      // Вход через СУ-10: сессия выдана (прежде здесь был сбой 42703), восстанавливать нечего.
      const login1 = await loginAs(KC.emp)
      assert.equal(login1.res.statusCode, 302)
      assert.equal(login1.location, `${ORIGIN}/tenders`, 'вход без колонок допуска проходит')
      assert.equal((await me(login1.c)).statusCode, 200)
      assert.equal(sessionsOf('emp', 'keycloak'), 1)

      // Перепроверка с проверкой организации: отказ по организации закрывает сессию (допуск не пишется).
      setOrg(KC.emp, [ORG_A])
      ageCheck(login1.c)
      const orgDenied = await me(login1.c, { activity: true })
      assert.equal(orgDenied.statusCode, 403, orgDenied.body)
      assert.equal(orgDenied.json().code, 'OSP_ORG_DENIED')
      assert.equal(sessionsOf('emp', 'keycloak'), 0)
      // Перепроверка: отказ по группе доступа — те же последствия.
      kc.orgOf.clear()
      const login2 = (await loginAs(KC.emp)).c
      kc.noAccess.add(KC.emp.sub)
      ageCheck(login2)
      const noAccess = await me(login2, { activity: true })
      assert.equal(noAccess.statusCode, 403, noAccess.body)
      assert.equal(noAccess.json().code, 'OSP_NO_PORTAL_ACCESS')
      assert.equal(sessionsOf('emp', 'keycloak'), 0)
      kc.noAccess.clear()
      // Перепроверка, успешная: сессия живёт.
      const login3 = (await loginAs(KC.emp)).c
      ageCheck(login3)
      assert.equal((await me(login3, { activity: true })).statusCode, 200)

      // Отказ организации при входе: сессии нет, без ошибки базы.
      setOrg(KC.emp, [ORG_A])
      assert.equal((await loginAs(KC.emp)).location, '/login?sso_error=org_denied')
      kc.orgOf.clear()
      assert.equal(sessionsOf('emp', 'keycloak'), 0, 'отказ организации при входе закрыл прежние сессии')

      // Снятие исключения: сессии учётки закрыты, допуска нет — запись не нужна.
      const boss = (await loginAs(KC.boss)).c
      setOrg(KC.emp, [ORG_A])
      assert.equal((await adminCall(boss, 'POST', '/api/admin/su10-org-exceptions', { subject: KC.emp.sub, reason: 'Совместитель' })).statusCode, 200)
      await sleep(30)
      const excepted = (await loginAs(KC.emp)).c
      assert.equal((await me(excepted)).statusCode, 200)
      const del = await adminCall(boss, 'DELETE', `/api/admin/su10-org-exceptions/${KC.emp.sub}`)
      assert.equal(del.statusCode, 200, del.body)
      assert.equal(del.json().revoked, 1)
      assert.equal((await me(excepted)).statusCode, 401)
      kc.orgOf.clear()

      // Сверка группы: учётка не из группы — сессия отозвана, допусков нет (ни закрытых, ни «ожидающих»), предохранитель допусков не срабатывает.
      await loginAs(KC.emp)
      assert.equal(sessionsOf('emp', 'keycloak'), 1)
      kc.members = allMembers().filter((m) => m.id !== KC.emp.sub && m.id !== KC.ghost.sub)
      const sync = await app.accessSync.run({ force: false })
      assert.equal(sync.held, false, JSON.stringify(sync))
      assert.equal(sync.revoked, 1)
      assert.equal(sync.grantsClosed, 0)
      assert.equal(sync.grantsPending, 0)
      assert.equal(sessionsOf('emp', 'keycloak'), 0)

      assert.equal(revokeEvents(), eventsBefore, 'события допуска не пишутся')
    } finally {
      sql(GRANTS_SQL)
    }
    assert.equal(authSql(`select count(*) from information_schema.columns where table_schema = 'osp_auth' and table_name = 'identity_links' and column_name like 'access_%'`), '3')
  })
})
