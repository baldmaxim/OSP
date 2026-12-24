// Внутренний API «Контур.Фокус» портала (/api/counterparty-focus, server/osp-api/src/routes/counterpartyFocus.js) на настоящей службе (buildApp, настоящий сокет,
// режимы входа own и keycloak) и настоящем PostgreSQL: сессии — настоящий модуль lib/auth/sessions.js, схемы — настоящие миграции Яндекса (вход, СУ-10, допуск,
// ключи API, «Контур.Фокус», очередь с владельцем-сотрудником). Данные вымышленные. Проверяем обещанное (план этапа 3, §1, §2 п. 5, §6 п. 1, 3, 4):
//   • чтение отчёта: право «Контрагенты: просмотр» (раздел «Тендеры» без него — 403), подрядчик и без сессии — отказ, удалённая карточка — 404, version и unchanged
//     (сравнение как timestamptz, а не текстом), id и version в каждом ответе;
//   • приём файла: каждый отказ приходит ДО чтения тела (заявлено 20 МиБ, передано 64 КиБ — ответ сразу) и не оставляет ни задания, ни занятого бюджета:
//     нет сессии, неверная защита запроса, смена временного пароля, нет права (свежее, а не из кэша), переключатели, граница выпуска, барьер, схема, чужая
//     ожидаемая учётка (обе очереди без изменений), закрытый допуск и ненастроенный служебный канал СУ-10, неверные заголовки, предел загрузок;
//   • обрыв клиента во время проверки сессии и во время передачи тела освобождает бюджет; право и допуск, отозванные за время передачи, проверяются заново;
//   • 202 / 200 повтор / 409 конфликт / 429 квота, общие квоты и общий бюджет с внешним API, владелец задания сотрудника (пароль и СУ-10);
//   • ход задания и поиск по ключу — только своё, при выключенном приёме доступны; Cache-Control: no-store; в журнале службы нет имени файла и ключа повтора;
//   • сквозное применение настоящего XLSX под учёткой службы с принудительными правилами по строкам (метки транзакции действуют): пароль и СУ-10 — succeeded, отчёт в
//     карточке, автор в журнале базы — сотрудник, ID задания в журнале; право или допуск, отозванные после постановки, — actor_forbidden;
//   • готовность служебного канала СУ-10 — по живой пробе Admin API, а не по наличию настроек (неверный секрет, нет права view-users — 503 до тела);
//   • сессия, закрытая за время передачи файла, — 401, задания нет; база без колонок допуска (20270402) — приём сотрудника СУ-10 отвечает 503 OSP_SCHEMA_MISSING до тела.
// Нужны зависимости сервера (npm ci --prefix server/osp-api) и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них набор пропускается — это не прохождение.
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { createFakeKeycloak, orgGroup, userGroupsOf } from './lib/fake-keycloak.mjs'
import { focusBook, text, num, STYLE, fakeInn10 } from './lib/focus-xlsx-builder.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { GUARD_CAPABILITY } from '../../server/osp-api/src/lib/dbProtectedColumns.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const depsOk = ['pg', 'fastify', 'zod', 'jose', 'openid-client'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skipDeps = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : false
const skip = skipDeps || (pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)')

const BASE = '/api/counterparty-focus'
const UPLOAD = `${BASE}/imports`
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MIB = 1024 * 1024
const DB_PASSWORD = 'focus-routes-test-db-password'
const ORIGIN = 'https://tender.test'
const ISSUER = 'https://auth.test/realms/su10'
const CLIENT_SECRET = 'focus-routes-client-secret-NEVER-IN-LOGS'
const ADMIN_SECRET = 'focus-routes-admin-secret-NEVER-IN-LOGS'
const KEYS = `t1:${crypto.randomBytes(32).toString('base64')}`
const FILE_NAME = 'Мои_контрагенты-2026-12-10.xlsx'
const ACTOR = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const junk = (size, seed = 1) => Buffer.alloc(size, seed)

// Учётки портала (вымышленные) и их права: раздел «Контрагенты» — просмотр и изменение (editor), только просмотр (viewer), его нет вовсе (tender).
const U = {
  admin: { id: '22222222-2222-4222-8222-222222222222', role: 'admin', approved: true },
  editor: { id: '11111111-1111-4111-8111-111111111111', role: 'cp_edit', approved: true },
  editor2: { id: '12121212-1212-4212-8212-121212121212', role: 'cp_edit', approved: true },
  viewer: { id: '33333333-3333-4333-8333-333333333333', role: 'cp_view', approved: true },
  tender: { id: '44444444-4444-4444-8444-444444444444', role: 'tender_only', approved: true },
  contractor: { id: '55555555-5555-4555-8555-555555555555', role: 'contractor', approved: true, cp: 'c0000000-0000-4000-8000-0000000000c1' },
  pending: { id: '66666666-6666-4666-8666-666666666666', role: 'cp_edit', approved: false },
  sso: { id: '77777777-7777-4777-8777-777777777777', role: 'cp_edit', approved: true },
  sso2: { id: '78787878-7878-4878-8878-787878787878', role: 'cp_edit', approved: true },
}
const KC = { sso: 'a7777777-7777-4777-8777-777777777777', sso2: 'a7878787-7878-4878-8878-787878787878' }
const OWN_ORG = 'f0000000-0000-4000-8000-000000000001'
const OWN_GROUP = orgGroup({ id: OWN_ORG, kind: 'own', name: 'СУ-10' })
const member = (subject) => ({ id: subject, username: `${subject}@su10.test`, email: `${subject}@su10.test`, firstName: 'Тест', lastName: 'Тестов', enabled: true })
// Вымышленные ИНН с верными контрольными цифрами: у каждого теста свои карточки.
let innSeq = 0
const nextInn = () => fakeInn10(String(993000000 + ++innSeq))
// Строка выгрузки образца: деньги в тысячах рублей, значения вымышленные.
const companyRow = ({ name, inn }) => ({
  A: text(name), B: text(inn), E: text(`Общество «${name}»`), F: text('Действующая организация'), G: num('44197', STYLE.date), J: text('41.20'),
  Y: num('2025'), Z: num('327500'), AA: num('125000'), AB: num('-310'), BD: text('Активность в течение года'),
})

const FOCUS_DETAILS_MIGRATION = read('migration', 'yandex', '20270405_counterparty_focus_details.sql')

const SETUP_SQL = `
create role api_login login password '${DB_PASSWORD}';
grant create, connect on database psdc_test to api_login;
grant create on schema public to api_login;
set role api_login;
${read('migration', 'target', 'compat', 'auth.sql')}
create schema osp_private;
create function osp_private.bypass() returns boolean language sql stable
  as $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' or coalesce(auth.role(), '') = 'service_role' $$;
create table osp_private.data_audit_log (id bigserial primary key, table_name text, row_id uuid, op text, actor uuid, program text, changes jsonb);
create function osp_private.data_audit_write(p_table text, p_row uuid, p_op text, p_actor uuid, p_program text, p_changes jsonb)
  returns void language sql as $$ insert into osp_private.data_audit_log (table_name, row_id, op, actor, program, changes) values (p_table, p_row, p_op, p_actor, p_program, p_changes) $$;
create table auth.users (id uuid primary key, aud text, role text, email text, email_confirmed_at timestamptz,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, raw_user_meta_data jsonb);
create type counterparty_status as enum ('active', 'limited', 'blacklist', 'inactive');
create table public.counterparties (
  id uuid primary key default gen_random_uuid(), counterparty_number int generated always as identity,
  name text not null, inn text, kpp text, legal_address text, actual_address text, website text,
  status counterparty_status default 'active', deleted_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.counterparty_contacts (id uuid primary key default gen_random_uuid(), counterparty_id uuid references public.counterparties(id), email text);
create table public.contracts (id uuid primary key default gen_random_uuid(), counterparty_id uuid);
create table public.contract_counterparties (contract_id uuid, counterparty_id uuid);
create table public.tender_counterparties (tender_id uuid, counterparty_id uuid);
create table public.counterparty_relations (counterparty_id uuid, related_counterparty_id uuid);
create table public.counterparty_audit_log (id uuid primary key default gen_random_uuid(), counterparty_id uuid, event_type text,
  description text, changed_by_role text, changed_by_name text, changed_at timestamptz default now());
create table public.roles (key text primary key, label text);
create table public.role_permissions (role text not null, section text not null, can_view boolean not null default true, can_edit boolean not null default false,
  primary key (role, section));
create table public.user_roles (id uuid primary key default gen_random_uuid(), user_id uuid not null unique, role text not null default 'engineer',
  is_approved boolean not null default false, email text, full_name text, work_phone text, requested_company text,
  counterparty_id uuid references public.counterparties(id) on delete set null, object_ids uuid[] not null default '{}', last_login_at timestamptz,
  is_blocked boolean not null default false, self_registered boolean not null default false,
  constraint user_roles_blocked_not_approved check (not (is_blocked and is_approved)));
create table public.superadmins (user_id uuid primary key);
${read('migration', 'yandex', '20261019_own_auth.sql')}
${read('migration', 'yandex', '20270112_keycloak_identity.sql')}
${read('migration', 'yandex', '20270201_su10_org_links.sql')}
${read('migration', 'yandex', '20261111_api_keys.sql')}
${read('migration', 'yandex', '20270320_estimat_api_key_scope.sql')}
${read('migration', 'yandex', '20270327_api_keys_doc_review.sql')}
${read('migration', 'yandex', '20270328_api_keys_tenders.sql')}
${read('migration', 'yandex', '20270330_counterparty_focus.sql')}
${read('migration', 'yandex', '20270331_api_keys_counterparties.sql')}
${read('migration', 'yandex', '20270401_counterparty_focus_user_jobs.sql')}
-- Расширенные сведения отчёта: настоящая миграция 20270405 (после 20270401, как на проде): колонка focus_details, CHECK формы, очистка триггером, скрытый столбец журнала.
${FOCUS_DETAILS_MIGRATION}
${read('migration', 'yandex', '20270402_identity_access_grants.sql')}
-- Правила по строкам на таблицах прав (как на проде): читать их можно только под служебной отметкой, поэтому метка транзакции (tx.mark) в применении задания
-- сотрудника — не формальность: без неё воркер не видит роль и права владельца.
alter table public.user_roles enable row level security; alter table public.user_roles force row level security;
create policy osp_internal on public.user_roles for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
alter table public.role_permissions enable row level security; alter table public.role_permissions force row level security;
create policy osp_internal on public.role_permissions for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
alter table public.superadmins enable row level security; alter table public.superadmins force row level security;
create policy osp_internal on public.superadmins for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
`

describe('внутренний API «Контур.Фокус»: маршруты сотрудников на настоящей службе и базе', { skip, timeout: 1800000 }, () => {
  let pgdb
  let dbUrl
  let tmp
  let buildApp
  let defaultDeps
  let runFocusParseChild
  let mods
  let kc
  let upstream
  let unitDb
  let unitSessions
  let app // основное приложение: вход по паролю (own), всё включено
  let appKc // вход через СУ-10 (keycloak), служебный канал настроен
  const apps = []
  let logs = []
  let parseGate = null // не null — разбор ждёт (задания остаются активными)
  const K = {}
  const hooks = { before: null, fake: null, kcFetch: null } // подмена базы (задержка запроса, подставной ответ) и ответов СУ-10 (kcFetch → Response | undefined)

  const sql = (query) => pgdb.exec(`set role api_login;\n${query}`).trim()
  const internal = (query) => sql(`set application_name = 'osp:internal';\n${query}`).split('\n').filter(Boolean).at(-1) ?? ''
  const table = (query) => sql(`set application_name = 'osp:internal';\n${query}`).split('\n').filter(Boolean).map((l) => l.split('|'))
  const jobsOf = (userId) => Number(internal(`select count(*) from osp_private.counterparty_focus_import_jobs where user_id = '${userId}'`))
  const allJobs = () => Number(internal('select count(*) from osp_private.counterparty_focus_import_jobs'))
  const jobRow = (id) => table(`select coalesce(user_id::text, ''), coalesce(owner_auth_source, ''), coalesce(owner_kc_issuer, ''), coalesce(owner_kc_subject::text, ''),
    coalesce(owner_access_grant::text, ''), file_name from osp_private.counterparty_focus_import_jobs where id = '${id}'`)[0]
  const grantOf = (subject) => sql(`set application_name = 'osp:auth';\nselect access_grant from osp_auth.identity_links where subject = '${subject}'`).split('\n').filter(Boolean).at(-1)
  const setRight = (role, view, edit) => internal(`update public.role_permissions set can_view = ${view}, can_edit = ${edit} where role = '${role}' and section = 'counterparties'`)
  const closeGrant = (subject) => sql(`set application_name = 'osp:auth';\nupdate osp_auth.identity_links set access_revoked_at = now(), access_revoked_reason = 'test', access_grant = gen_random_uuid() where subject = '${subject}'`)
  const openGrant = (subject) => sql(`set application_name = 'osp:auth';\nupdate osp_auth.identity_links set access_revoked_at = null, access_revoked_reason = null, access_grant = gen_random_uuid() where subject = '${subject}'`)

  let seq = 0x2000
  // kind — вид источника отчёта (source.kind: 'company' — карточка компании); details — расширенные сведения (focus_details).
  function card({ name = 'ООО «Тест»', inn = '7707083893', kpp = null, deleted = false, focus = false, updatedAt = null, kind = null, details = null } = {}) {
    const id = `00000000-0000-4000-8000-${(seq++).toString(16).padStart(12, '0')}`
    const data = focus ? `${lit(JSON.stringify({ company: { status: 'Действует' }, checks: [{ text: 'Проверка', tone: 'positive' }], finance: { year: 2025, revenue: '327500000.00' },
      arbitration: {}, enforcement: {}, source: { fileName: FILE_NAME, sheet: 'Лист1', row: 2, ...(kind ? { kind } : {}) } }))}::jsonb, '2026-12-10', now()` : 'null, null, null'
    internal(`insert into public.counterparties (id, name, inn, kpp, deleted_at, focus_data, focus_report_date, focus_imported_at, focus_details${updatedAt ? ', updated_at' : ''})
      values (${lit(id)}, ${lit(name)}, ${lit(inn)}, ${lit(kpp)}, ${deleted ? 'now()' : 'null'}, ${data}, ${details ? `${lit(JSON.stringify(details))}::jsonb` : 'null'}${updatedAt ? `, ${lit(updatedAt)}` : ''})`)
    return id
  }

  // Сессии — настоящим модулем входа. СУ-10: связь issuer/subject → учётка есть в базе (идентификатор допуска у неё свой).
  async function session(user, { source = 'password', mustChange = false } = {}) {
    const out = await unitDb.write(null, async (tx) => {
      await tx.mark('internal')
      return unitSessions.createInTx(tx, source === 'keycloak'
        ? { userId: user.id, keycloak: { issuer: ISSUER, subject: KC[user.key], sid: 'sid-test', refreshToken: 'rt-test', idToken: null } }
        : { userId: user.id, mustChange })
    })
    return { ...out, id: user.id }
  }
  const asUser = (key, over) => session({ ...U[key], key }, over)
  const headersOf = (s, extra = {}) => ({
    cookie: `__Host-osp_session=${s.token}; __Host-osp_csrf=${s.csrf}`, 'x-osp-csrf': s.csrf, origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...extra,
  })

  async function makeApp({ limits = {}, flag = true, userImport = true, pinned = true, barrier = false, authMode = 'own', admin = true, createDb = null, ttl = 0, schemaTtl = 0, worker = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    if (pinned) fs.writeFileSync(path.join(dir, 'required-capabilities'), `${GUARD_CAPABILITY}\n`)
    if (barrier) fs.writeFileSync(readOnlyFile, '')
    const oidc = authMode === 'keycloak' ? {
      issuer: ISSUER, clientId: 'osp', clientSecret: CLIENT_SECRET, redirectUri: `${ORIGIN}/api/auth/oidc/callback`, postLogoutRedirectUri: `${ORIGIN}/login`,
      scopes: 'openid email profile', linkByEmail: false, recheckSec: 300, activityWindowSec: 1800, maxOfflineSec: 3600,
      ...(admin ? { admin: { clientId: 'osp-access-sync', clientSecret: ADMIN_SECRET, group: 'osp-access', syncIntervalSec: 300 } } : {}),
    } : null
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: dbUrl, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: ttl,
        dbGateway: { upstream: upstream.url, secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile },
        focusImport: { enabled: flag, userImport, capabilitiesFile: '' },
        estimat: { live: false, inbound: false, timers: false },
        authMode, authCleanup: false, accessSyncTimer: false,
        auth: { keys: KEYS, pilotIds: [], publicOrigin: ORIGIN, idleDays: 14, absoluteDays: 30, sessionCacheMs: 0 },
        ...(oidc ? { oidc } : {}),
      },
      deps: {
        ...defaultDeps, ...(createDb ? { createDb } : {}), ...(authMode === 'keycloak' ? { oidcFetch: (input, init) => hooks.kcFetch?.(input, init) ?? kc.fetch(input, init) } : {}),
        // Готовность служебного канала СУ-10 — проба при запуске, «не готов» перепроверяется на каждом приёме (в тестах), «готов» держится долго.
        ssoReadiness: { okMs: 3_600_000, missMs: 0 },
        // Две службы (own и СУ-10) берут задания из одной очереди. Служба без служебного канала СУ-10 (own) может взять задание сотрудника из СУ-10 раньше
        // службы СУ-10 (такт 60 мс против пробуждения после постановки): проверить допуск ей нечем, и с паузами по умолчанию (2+4+8+15+30 с) она держала бы
        // задание около минуты. Короткие паузы и отложение возвращают его в очередь за доли секунды — берёт любая служба, допуск проверяет та, у которой он есть.
        focusImport: { parseChild: (bytes, options) => Promise.resolve(parseGate).then(() => runFocusParseChild(bytes, options)),
          options: { worker: { firstDelayMs: 20, tickMs: 60, schemaRecheckMs: 100, retryDelaysMs: [0, 0], applyRetryDelaysMs: [30, 30], deferralBaseMs: 50, deferralMaxMs: 200, ...worker } } },
        counterpartyFocus: { schemaCheckMs: { ok: schemaTtl, miss: schemaTtl } },
      },
      limits: {
        ...DEFAULT_LIMITS, counterpartiesPerKey: { max: 1e6, windowMs: 60_000 }, counterpartiesImportPerKey: { max: 1e6, windowMs: 60_000 },
        focusUserImportPerUser: { max: 1e6, windowMs: 60_000 }, authFailPerIp: { max: 1e6, windowMs: 60_000 }, ...limits,
      },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    await instance.listen({ port: 0, host: '127.0.0.1' })
    instance.testDir = dir
    apps.push(instance)
    return instance
  }
  // Обёртка над настоящей базой: задержка запроса по тексту (before → Promise) и подставной ответ (fake → { rows } | undefined).
  const wrapDb = (opts) => {
    const real = defaultDeps.createDb(opts)
    const wrap = (tx) => ({ ...tx, query: async (text, params) => {
      const hold = hooks.before?.(String(text))
      if (hold) await hold
      return hooks.fake?.(String(text)) ?? tx.query(text, params)
    } })
    return { ...real, read: (who, fn, o) => real.read(who, (tx) => fn(wrap(tx)), o), write: (who, fn, o) => real.write(who, (tx) => fn(wrap(tx)), o) }
  }

  // Запрос к настоящему сокету (тело — Buffer; chunked — без Content-Length). → { status, headers, text, json() }.
  function call(target, { method = 'GET', url, headers = {}, body = null, chunked = false }) {
    return new Promise((resolve, reject) => {
      const { port } = target.server.address()
      const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => { const t = Buffer.concat(parts).toString('utf8'); resolve({ status: res.statusCode, headers: res.headers, text: t, json: () => JSON.parse(t) }) })
      })
      req.on('error', reject)
      if (body && chunked) { req.write(body); req.end() } else if (body) { req.setHeader('content-length', body.length); req.end(body) } else req.end()
    })
  }
  const get = (s, url, { target = app, extra = {} } = {}) => call(target, { url, headers: s ? headersOf(s, extra) : extra })
  const uploadHeaders = (s, { name = FILE_NAME, date = null, idem = null, expected = s?.id, type = XLSX_TYPE, extra = {} } = {}) => ({
    ...(s ? headersOf(s) : {}), ...(type ? { 'content-type': type } : {}), ...(name !== null ? { 'x-focus-file-name': encodeURIComponent(name) } : {}),
    ...(date ? { 'x-focus-report-date': date } : {}), ...(idem ? { 'idempotency-key': idem } : {}), ...(expected ? { 'x-osp-expected-user': expected } : {}), ...extra,
  })
  const upload = (s, body, { target = app, chunked = false, ...opts } = {}) => call(target, { method: 'POST', url: UPLOAD, headers: uploadHeaders(s, opts), body, chunked })

  function assertError(res, status, code) {
    assert.equal(res.status, status, res.text)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/, 'текст ошибки по-русски')
    assert.equal(res.headers['cache-control'], 'no-store')
    return body
  }

  // Сырой запрос по сокету: заголовки и sendBytes байт тела, остальное не отправляется. declared — Content-Length; null — chunked.
  function raw(target, { headers, declared = 20 * MIB, sendBytes = 64 * 1024 }) {
    const { port } = target.server.address()
    const socket = net.connect({ host: '127.0.0.1', port })
    const t0 = Date.now()
    const response = new Promise((resolve) => {
      let got = Buffer.alloc(0)
      socket.on('data', (c) => {
        got = Buffer.concat([got, c])
        const end = got.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = got.subarray(0, end).toString('latin1')
        const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)
        if (got.length < end + 4 + length) return
        const bodyText = got.subarray(end + 4, end + 4 + length).toString('utf8')
        resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)[1]), head, ms: Date.now() - t0, json: () => JSON.parse(bodyText) })
      })
      socket.on('error', () => resolve({ status: null, ms: Date.now() - t0 }))
      socket.on('close', () => resolve({ status: null, ms: Date.now() - t0 }))
    })
    const lines = [`POST ${UPLOAD} HTTP/1.1`, 'Host: 127.0.0.1', ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      declared === null ? 'Transfer-Encoding: chunked' : `Content-Length: ${declared}`]
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    const send = (n) => { if (n) socket.write(declared === null ? Buffer.concat([Buffer.from(`${n.toString(16)}\r\n`), junk(n), Buffer.from('\r\n')]) : junk(n)) }
    send(sendBytes)
    return { socket, response, send, destroy: () => socket.destroy() }
  }
  // Отказ приходит до конца тела: заявлено много, передано мало, ответ — сразу, без задания в очереди.
  async function refusedBeforeBody(target, s, status, code, opts = {}) {
    const before = allJobs()
    const r = raw(target, { headers: uploadHeaders(s, opts.headers), ...opts.raw })
    try {
      const res = await Promise.race([r.response, sleep(4000).then(() => ({ status: undefined, timeout: true }))])
      assert.ok(!res.timeout, 'ответа до конца тела нет')
      assert.equal(res.status, status, res.json ? JSON.stringify(res.json()) : res.head)
      const body = res.json()
      assert.equal(body.code ?? null, code)
      assert.match(res.head, /cache-control: no-store/i)
      assert.ok(res.ms < 3000, `ответ за ${res.ms} мс`)
      assert.equal(allJobs(), before, 'задание не поставлено')
      return body
    } finally {
      r.destroy()
    }
  }
  // Бюджет свободен: тело без Content-Length резервирует весь предел файла — оно принимается только при полностью свободном бюджете.
  async function assertBudgetFree(target, s) {
    const res = await upload(s, junk(64), { target, chunked: true, idem: `probe-${crypto.randomUUID()}` })
    assert.equal(res.status, 202, `бюджет не освобождён: ${res.text}`)
  }
  // Ход задания до конца: succeeded | failed (GET /imports/:jobId от имени владельца), с пределом ожидания.
  async function waitJob(s, jobId, { target = app, timeoutMs = 30000 } = {}) {
    const until = Date.now() + timeoutMs
    for (;;) {
      const res = await get(s, `${UPLOAD}/${jobId}`, { target })
      assert.equal(res.status, 200, res.text)
      const job = res.json()
      if (job.status === 'succeeded' || job.status === 'failed') return job
      if (Date.now() > until) throw new Error(`задание не завершилось: ${res.text}`)
      await sleep(100)
    }
  }
  // Записи журнала базы об изменении карточки с ID задания импорта: [[автор, ID задания]].
  const importAudit = (cardId) => table(`select coalesce(actor::text, ''), changes ->> '_focus_import_job' from osp_private.data_audit_log
    where table_name = 'counterparties' and row_id = '${cardId}' and op = 'UPDATE' and changes ? '_focus_import_job' order by id`)
  const focusOf = (cardId) => internal(`select coalesce(focus_data ->> 'source', '') from public.counterparties where id = '${cardId}'`)
  let releaseGate = null
  const holdParse = () => {
    let release
    parseGate = new Promise((resolve) => { release = resolve })
    releaseGate = () => { parseGate = null; release() }
    return releaseGate
  }
  async function idle(timeoutMs = 60000) {
    const until = Date.now() + timeoutMs
    for (;;) {
      if (Number(internal("select count(*) from osp_private.counterparty_focus_import_jobs where status in ('queued', 'running')")) === 0) return
      if (Date.now() > until) {
        const rows = table("select status, coalesce(error_code, ''), attempts from osp_private.counterparty_focus_import_jobs where status in ('queued', 'running')")
        throw new Error(`очередь не опустела: ${JSON.stringify(rows)}`)
      }
      await sleep(100)
    }
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    ;({ runFocusParseChild } = await import(path.join(SERVER, 'src', 'lib', 'focus', 'index.js')))
    mods = {
      db: await import(path.join(SERVER, 'src', 'lib', 'db.js')),
      sessions: await import(path.join(SERVER, 'src', 'lib', 'auth', 'sessions.js')),
      box: await import(path.join(SERVER, 'src', 'lib', 'auth', 'secretBox.js')),
    }
    const jose = await import(path.join(SERVER, 'node_modules', 'jose', 'dist', 'webapi', 'index.js'))
    kc = await createFakeKeycloak(jose, { issuer: ISSUER, clientSecret: CLIENT_SECRET, adminSecret: ADMIN_SECRET })
    upstream = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]') }) })
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    upstream.url = `http://127.0.0.1:${upstream.address().port}`

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-cpfocus-'))
    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP_SQL)
    dbUrl = `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`
    const users = Object.values(U).map((u) => `('${u.id}', 'authenticated', 'authenticated', '${u.id.slice(0, 8)}@su10.test', now(), now(), now(), '{}')`).join(',')
    const roles = Object.values(U).map((u) => `('${u.id}', '${u.role}', ${u.approved}, '${u.id.slice(0, 8)}@su10.test', ${u.cp ? lit(u.cp) : 'null'})`).join(',')
    internal(`insert into public.counterparties (id, name, status) values ('${U.contractor.cp}', 'ООО «Подрядчик»', 'active');
      insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at, raw_user_meta_data) values ${users};
      insert into public.roles values ('admin', 'Администратор'), ('cp_edit', 'Редактор'), ('cp_view', 'Просмотр'), ('tender_only', 'Тендеры'), ('contractor', 'Подрядчик');
      insert into public.role_permissions (role, section, can_view, can_edit) values ('cp_edit', 'counterparties', true, true), ('cp_view', 'counterparties', true, false),
        ('tender_only', 'tenders', true, true), ('tender_only', 'counterparties', false, false);
      insert into public.user_roles (user_id, role, is_approved, email, counterparty_id) values ${roles};
      select 1`)
    const box = mods.box.createSecretBox(KEYS)
    sql(`set application_name = 'osp:auth';\ninsert into osp_auth.meta (key, value) values ('canary', '${box.encrypt('osp-auth-canary', 'osp-auth-canary')}')`)
    for (const k of ['sso', 'sso2']) {
      sql(`set application_name = 'osp:auth';\ninsert into osp_auth.identity_links (issuer, subject, user_id, source) values ('${ISSUER}', '${KC[k]}', '${U[k].id}', 'link_file')`)
    }
    unitDb = mods.db.createDb({ url: dbUrl, max: 8, logger: { warn() {}, error() {} } })
    unitSessions = mods.sessions.createSessions({ db: unitDb, box })
    // СУ-10: сотрудники в группе доступа и в своей организации (проба готовности и служебная проверка воркера).
    kc.members = [member(KC.sso), member(KC.sso2)]
    kc.orgGroups = [OWN_GROUP]
    for (const subject of [KC.sso, KC.sso2]) kc.userGroups.set(subject, userGroupsOf(OWN_GROUP))
    app = await makeApp()
    appKc = await makeApp({ authMode: 'keycloak' })
    await appKc.orgs.refreshRegistry({ force: true })
    K.import = await app.apiKeys.issue({ actor: ACTOR, name: 'Загрузка', scopes: ['counterparties_focus_import'] })
    K.import2 = await app.apiKeys.issue({ actor: ACTOR, name: 'Загрузка, второй ключ', scopes: ['counterparties_focus_import'] })
    K.import3 = await app.apiKeys.issue({ actor: ACTOR, name: 'Загрузка, третий ключ', scopes: ['counterparties_focus_import'] })
  })

  afterEach(async () => {
    releaseGate?.()
    parseGate = null
    hooks.before = null
    hooks.fake = null
    hooks.kcFetch = null
    kc.forbid.clear()
    kc.members = [member(KC.sso), member(KC.sso2)]
    for (const instance of apps.splice(2)) await instance.close().catch(() => {})
    await idle().catch(() => {})
    internal('delete from osp_private.counterparty_focus_import_jobs')
    setRight('cp_edit', true, true)
    setRight('cp_view', true, false)
    openGrant(KC.sso)
    openGrant(KC.sso2)
  })

  after(async () => {
    releaseGate?.()
    parseGate = null
    for (const instance of apps) await instance.close().catch(() => {})
    await unitDb?.close()
    await new Promise((resolve) => upstream?.close(resolve))
    pgdb?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  // ── Чтение отчёта карточки ────────────────────────────────────────────────────────────────────────────
  describe('GET /cards/:id', () => {
    it('сотрудник с правом просмотра: ready / empty / no-inn; id и version в каждом ответе; Cache-Control: no-store', async () => {
      const s = await asUser('viewer')
      const ready = await get(s, `${BASE}/cards/${card({ focus: true, name: 'ООО «Готов»' })}`)
      assert.equal(ready.status, 200, ready.text)
      const body = ready.json()
      assert.deepEqual(Object.keys(body).sort(), ['id', 'report', 'state', 'version'])
      assert.equal(body.state, 'ready')
      assert.match(body.version, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
      assert.equal(body.report.company.name, 'ООО «Готов»')
      assert.equal(body.report.reportDate, '2026-12-10')
      assert.equal(ready.headers['cache-control'], 'no-store')
      const empty = (await get(s, `${BASE}/cards/${card({ name: 'ООО «Пусто»' })}`)).json()
      assert.deepEqual([empty.state, empty.report, typeof empty.version, typeof empty.id], ['empty', null, 'string', 'string'])
      const noInn = (await get(s, `${BASE}/cards/${card({ inn: '  ' })}`)).json()
      assert.deepEqual([noInn.state, noInn.report, typeof noInn.version], ['no-inn', null, 'string'])
    })

    it('расширенные сведения: details белым списком (лишних ключей нет), kind источника; нет значения — null; сверка по version их не пересылает; база без колонки — отчёт читается', async () => {
      const s = await asUser('viewer')
      const LEAK = 'не должно выйти наружу'
      const details = {
        version: 1, reportDate: '2026-12-22', heads: [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29', passport: LEAK }],
        finance: { years: [2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2025: 123, 2010: 1 } }] }, ekg: { grade: 'BB - Пример', score: 61 }, hidden: LEAK,
      }
      const id = card({ focus: true, kind: 'company', details, updatedAt: '2026-12-22 10:00:00.250000+00' })
      const body = (await get(s, `${BASE}/cards/${id}`)).json()
      assert.equal(body.state, 'ready')
      assert.equal(body.report.source.kind, 'company')
      assert.equal(body.report.details.reportDate, '2026-12-22')
      assert.deepEqual(body.report.details.heads, [{
        position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: '500100732160', ogrn: null, sharePercent: null, amountRub: null,
        since: '2021-03-29', firstRecordAt: null, group: null, note: null,
      }])
      assert.deepEqual(body.report.details.sources, { heads: 'company', finance: 'company', ekg: 'company' })
      assert.deepEqual(body.report.details.finance.rows[0].values, { 2025: 123 })
      assert.equal(body.report.details.ekg.grade, 'BB - Пример')
      assert.ok(!JSON.stringify(body).includes(LEAK))
      // Внешний API и вкладка собирают отчёт одной функцией: тот же details у ключа API.
      assert.deepEqual(body.report.details, (await app.apiKeys.issue({ actor: ACTOR, name: 'Сверка', scopes: ['counterparties_focus_read'] })
        .then((key) => app.inject({ method: 'GET', url: `/api/counterparties/v1/${id}/focus`, headers: { 'x-api-key': key.secret } }))).json().report.details)

      // Совпала version — только метаданные: ни отчёта, ни сведений.
      const same = (await get(s, `${BASE}/cards/${id}?version=${body.version}`)).json()
      assert.deepEqual(same, { id, version: body.version, unchanged: true })
      // Тексты судов: принимается только texts=1, у лёгкого отчёта ответ тот же.
      assert.deepEqual((await get(s, `${BASE}/cards/${id}?texts=1`)).json().report, body.report)
      for (const bad of ['texts=0', 'texts=true', 'texts=']) assertError(await get(s, `${BASE}/cards/${id}?${bad}`), 400, 'OSP_BAD_REQUEST')
      // Реестровый отчёт без сведений — details: null, kind «registry».
      const plain = (await get(s, `${BASE}/cards/${card({ focus: true })}`)).json().report
      assert.equal(plain.details, null)
      assert.equal(plain.source.kind, 'registry')

      // Образ раньше migrate: колонки нет — вкладка читает отчёт без сведений, а не получает 503.
      try {
        internal('alter table public.counterparties drop column focus_details')
        const old = await get(s, `${BASE}/cards/${id}`)
        assert.equal(old.status, 200, old.text)
        assert.equal(old.json().state, 'ready')
        assert.equal(old.json().report.details, null)
        assert.equal(old.json().report.source.kind, 'company')
      } finally {
        internal(FOCUS_DETAILS_MIGRATION) // миграция идемпотентна: возвращает колонку вместе с CHECK формы и триггерами (drop column снёс ограничение)
      }
    })

    it('version: совпала — только метаданные (unchanged); сравнение как timestamptz, а не текстом; иная отметка и правка карточки — полный ответ', async () => {
      const s = await asUser('viewer')
      const id = card({ focus: true, updatedAt: '2026-12-17 10:00:00.500000+00' })
      const first = (await get(s, `${BASE}/cards/${id}`)).json()
      assert.equal(first.version, '2026-12-17T10:00:00.500000Z')
      const same = await get(s, `${BASE}/cards/${id}?version=${first.version}`)
      assert.deepEqual(same.json(), { id, version: first.version, unchanged: true })
      assert.equal((await get(s, `${BASE}/cards/${id}?version=2026-12-17T10:00:00.5Z`)).json().unchanged, true, '«.5» и «.500000» — один и тот же момент')
      for (const other of ['2026-12-17T10:00:00.500001Z', '2026-12-17T10:00:00.499999Z', '2026-12-17T10:00:00Z']) {
        const full = (await get(s, `${BASE}/cards/${id}?version=${other}`)).json()
        assert.equal(full.state, 'ready', other)
        assert.equal(full.version, first.version, other)
      }
      internal(`update public.counterparties set name = 'ООО «Переименована»', updated_at = '2026-12-17 10:00:01.000001+00' where id = '${id}'`)
      const changed = (await get(s, `${BASE}/cards/${id}?version=${first.version}`)).json()
      assert.equal(changed.version, '2026-12-17T10:00:01.000001Z')
      assert.equal(changed.report.company.name, 'ООО «Переименована»')
      for (const bad of ['x', '2026-02-30T00:00:00Z', '2026-12-17 10:00:00Z', '2026-12-17T10:00:00+03:00', '2026-12-17T24:00:00Z']) {
        assertError(await get(s, `${BASE}/cards/${id}?version=${encodeURIComponent(bad)}`), 400, 'OSP_BAD_REQUEST')
      }
      assertError(await get(s, `${BASE}/cards/${id}?other=1`), 400, 'OSP_BAD_REQUEST')
    })

    it('права и отказы: «Тендеры» без «Контрагентов» — 403, отозванное право — сразу, подрядчик, неодобренный, без сессии; удалённая и чужой ID — 404; не UUID — 400', async () => {
      const id = card({ focus: true })
      const viewer = await asUser('viewer')
      assert.equal((await get(viewer, `${BASE}/cards/${id}`)).status, 200)
      setRight('cp_view', false, false)
      assertError(await get(viewer, `${BASE}/cards/${id}`), 403, 'OSP_FORBIDDEN')
      assertError(await get(await asUser('tender'), `${BASE}/cards/${id}`), 403, 'OSP_FORBIDDEN')
      assert.equal((await get(await asUser('admin'), `${BASE}/cards/${id}`)).status, 200)
      for (const key of ['contractor', 'pending']) assert.equal((await get(await asUser(key), `${BASE}/cards/${id}`)).status, 403, key)
      assert.equal((await get(null, `${BASE}/cards/${id}`)).status, 401)
      setRight('cp_view', true, false)
      assertError(await get(viewer, `${BASE}/cards/${card({ deleted: true })}`), 404, 'OSP_NOT_FOUND')
      assertError(await get(viewer, `${BASE}/cards/0f0e0d0c-0b0a-4908-8706-050403020100`), 404, 'OSP_NOT_FOUND')
      assertError(await get(viewer, `${BASE}/cards/not-a-uuid`), 400, 'OSP_BAD_REQUEST')
    })

    it('сессия СУ-10 читает отчёт так же; без схемы Контур.Фокус — 503 OSP_FOCUS_UNAVAILABLE (база подменена)', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      assert.equal((await get(s, `${BASE}/cards/${card({ focus: true })}`, { target: appKc })).status, 200)
      hooks.fake = (text) => { if (/focus_report_date/.test(text)) throw Object.assign(new Error('нет столбца'), { code: '42703' }) }
      const noSchema = await makeApp({ createDb: wrapDb })
      const viewer = await asUser('viewer')
      const res = await get(viewer, `${BASE}/cards/${card()}`, { target: noSchema })
      assertError(res, 503, 'OSP_FOCUS_UNAVAILABLE')
      assert.ok(res.headers['retry-after'])
    })
  })

  // ── Карточки с отчётом: число и фильтр реестра ────────────────────────────────────────────────────────
  describe('GET /cards', () => {
    it('ID ровно тех карточек, у которых вкладка показывает отчёт (state: ready); только ID, no-store; параметры не принимаются', async () => {
      const s = await asUser('viewer')
      const made = {
        ready: card({ focus: true, name: 'ООО «Готов»' }), spaced: card({ focus: true, inn: ' 7707 083893 ' }), empty: card(),
        noInn: card({ focus: true, inn: '\u00a0 ' }), deleted: card({ focus: true, deleted: true }),
      }
      const res = await get(s, `${BASE}/cards`)
      assert.equal(res.status, 200, res.text)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['ids'])
      assert.ok(body.ids.every((id) => typeof id === 'string'))
      const ids = new Set(body.ids)
      assert.equal(ids.size, body.ids.length)
      for (const [name, id] of Object.entries(made)) {
        const one = await get(s, `${BASE}/cards/${id}`)
        assert.equal(ids.has(id), one.status === 200 && one.json().state === 'ready', name)
      }
      assert.deepEqual(Object.entries(made).filter(([, id]) => ids.has(id)).map(([name]) => name), ['ready', 'spaced'])
      // Смена ИНН убирает отчёт (триггер 20270330) — карточка уходит из списка.
      internal(`update public.counterparties set inn = '7707083894' where id = '${made.ready}'`)
      assert.ok(!(await get(s, `${BASE}/cards`)).json().ids.includes(made.ready))
      assertError(await get(s, `${BASE}/cards?limit=1`), 400, 'OSP_BAD_REQUEST')
    })

    it('права: без «Контрагентов» — 403, подрядчик и неодобренный — 403, без сессии — 401; без схемы — 503 OSP_FOCUS_UNAVAILABLE', async () => {
      assertError(await get(await asUser('tender'), `${BASE}/cards`), 403, 'OSP_FORBIDDEN')
      for (const key of ['contractor', 'pending']) assert.equal((await get(await asUser(key), `${BASE}/cards`)).status, 403, key)
      assert.equal((await get(null, `${BASE}/cards`)).status, 401)
      hooks.fake = (text) => { if (/focus_data/.test(text)) throw Object.assign(new Error('нет столбца'), { code: '42703' }) }
      const noSchema = await makeApp({ createDb: wrapDb })
      assertError(await get(await asUser('viewer'), `${BASE}/cards`, { target: noSchema }), 503, 'OSP_FOCUS_UNAVAILABLE')
    })
  })

  // ── Ход задания и поиск по ключу ──────────────────────────────────────────────────────────────────────
  describe('GET /imports/:jobId и GET /imports?idempotencyKey=', () => {
    it('только своё задание: чужое (другого сотрудника и ключа API), истёкшее и несуществующее — одинаковый 404; нужно право «изменение»; не UUID и лишний параметр — 400', async () => {
      const a = await asUser('editor')
      const b = await asUser('editor2')
      const accepted = await upload(a, junk(100), { idem: 'own-job-1' })
      assert.equal(accepted.status, 202, accepted.text)
      const { jobId } = accepted.json()
      const mine = await get(a, `${UPLOAD}/${jobId}`)
      assert.equal(mine.status, 200, mine.text)
      assert.equal(mine.json().jobId, jobId)
      assert.equal(mine.headers['cache-control'], 'no-store')
      const foreign = assertError(await get(b, `${UPLOAD}/${jobId}`), 404, 'OSP_NOT_FOUND')
      assert.deepEqual(assertError(await get(a, `${UPLOAD}/0f0e0d0c-0b0a-4908-8706-050403020100`), 404, 'OSP_NOT_FOUND'), foreign, 'чужое и несуществующее неразличимы')
      const byKey = await app.focusImport.enqueue({ owner: { type: 'apiKey', id: K.import.key.id }, idempotencyKey: null, fileName: FILE_NAME, reportDate: '2026-12-10', bytes: junk(10), sha256: crypto.createHash('sha256').update(junk(10)).digest('hex') })
      assertError(await get(a, `${UPLOAD}/${byKey.jobId}`), 404, 'OSP_NOT_FOUND')
      await idle() // воркер завершает задание и сам ставит срок хранения: правка срока — только после него
      internal(`update osp_private.counterparty_focus_import_jobs set retain_until = now() - interval '1 minute' where id = '${jobId}'`)
      assertError(await get(a, `${UPLOAD}/${jobId}`), 404, 'OSP_NOT_FOUND')
      assertError(await get(a, `${UPLOAD}/not-a-uuid`), 400, 'OSP_BAD_REQUEST')
      assertError(await get(a, `${UPLOAD}/${jobId}?x=1`), 400, 'OSP_BAD_REQUEST')
      assertError(await get(await asUser('viewer'), `${UPLOAD}/${jobId}`), 403, 'OSP_FORBIDDEN')
      assert.equal((await get(null, `${UPLOAD}/${jobId}`)).status, 401)
    })

    it('поиск по ключу: { jobId } только по своему ключу; чужой, неизвестный и просроченный — 404; без ключа, слишком длинный, не ASCII — 400; работает при выключенном приёме', async () => {
      const a = await asUser('editor')
      const b = await asUser('editor2')
      const { jobId } = (await upload(a, junk(100), { idem: 'find-me' })).json()
      const found = await get(a, `${UPLOAD}?idempotencyKey=find-me`)
      assert.equal(found.status, 200, found.text)
      assert.deepEqual(found.json(), { jobId })
      assertError(await get(b, `${UPLOAD}?idempotencyKey=find-me`), 404, 'OSP_NOT_FOUND')
      assertError(await get(a, `${UPLOAD}?idempotencyKey=other`), 404, 'OSP_NOT_FOUND')
      for (const bad of ['', '?idempotencyKey=', `?idempotencyKey=${'k'.repeat(201)}`, `?idempotencyKey=${encodeURIComponent('ключ')}`, '?idempotencyKey=a&idempotencyKey=b', '?x=1']) {
        assertError(await get(a, `${UPLOAD}${bad}`), 400, 'OSP_BAD_REQUEST')
      }
      const off = await makeApp({ flag: false })
      assert.deepEqual((await get(a, `${UPLOAD}?idempotencyKey=find-me`, { target: off })).json(), { jobId }, 'приём выключен — поиск доступен')
      assert.equal((await get(a, `${UPLOAD}/${jobId}`, { target: off })).status, 200, 'и ход задания')
      assertError(await upload(a, junk(100), { target: off }), 503, 'OSP_IMPORT_DISABLED')
      await idle()
      internal(`update osp_private.counterparty_focus_import_jobs set retain_until = now() - interval '1 minute' where id = '${jobId}'`)
      assertError(await get(a, `${UPLOAD}?idempotencyKey=find-me`), 404, 'OSP_NOT_FOUND')
    })
  })

  // ── Приём файла: отказы до чтения тела ───────────────────────────────────────────────────────────────
  describe('POST /imports: отказ до чтения тела, очередь и бюджет не затронуты', () => {
    it('нет сессии — 401; неверная или чужая защита запроса, не с портала — 403 OSP_CSRF; временный пароль; подрядчик, неодобренный, без права — 403; токен Supabase не принимается', async () => {
      const a = await asUser('editor')
      await refusedBeforeBody(app, null, 401, null, { headers: { expected: a.id } })
      await refusedBeforeBody(app, a, 403, 'OSP_CSRF', { headers: { extra: { 'x-osp-csrf': 'wrong' } } })
      await refusedBeforeBody(app, a, 403, 'OSP_CSRF', { headers: { extra: { 'x-osp-csrf': (await asUser('editor2')).csrf } } })
      await refusedBeforeBody(app, a, 403, 'OSP_CSRF', { headers: { extra: { origin: 'https://evil.example.invalid' } } })
      await refusedBeforeBody(app, a, 403, 'OSP_CSRF', { headers: { extra: { 'sec-fetch-site': 'cross-site' } } })
      await refusedBeforeBody(app, await asUser('editor', { mustChange: true }), 403, 'OSP_PASSWORD_CHANGE_REQUIRED')
      await refusedBeforeBody(app, await asUser('contractor'), 403, null)
      await refusedBeforeBody(app, await asUser('pending'), 403, 'OSP_ACCOUNT_DISABLED')
      await refusedBeforeBody(app, await asUser('viewer'), 403, 'OSP_FORBIDDEN')
      await refusedBeforeBody(app, await asUser('tender'), 403, 'OSP_FORBIDDEN')
      // Токен Supabase вместо сессии: в режиме own он отвергается входом (смена вида входа), задания без сессии не бывает.
      await refusedBeforeBody(app, null, 401, 'OSP_AUTH_MODE', { headers: { extra: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x' }, expected: a.id } })
      await assertBudgetFree(app, a)
    })

    it('право проверяется свежим чтением, а не из кэша прав: при кэше в 30 с отозванное право отказывает приёму сразу, а чтение хода ещё пускает', async () => {
      const cached = await makeApp({ ttl: 30_000 })
      const a = await asUser('editor2')
      const { jobId } = (await upload(a, junk(100), { target: cached, idem: 'fresh-1' })).json()
      assert.equal((await get(a, `${UPLOAD}/${jobId}`, { target: cached })).status, 200, 'кэш прав заполнен')
      setRight('cp_edit', true, false)
      assert.equal((await get(a, `${UPLOAD}/${jobId}`, { target: cached })).status, 200, 'чтение живёт на кэше (до 30 с)')
      await refusedBeforeBody(cached, a, 403, 'OSP_FORBIDDEN', { headers: { idem: 'fresh-2' } })
      setRight('cp_edit', true, true)
      assert.equal((await upload(a, junk(100), { target: cached, idem: 'fresh-3' })).status, 202)
    })

    it('переключатели, граница выпуска, барьер и схема: 503 до тела; причина клиенту не называется; ход задания при этом читается', async () => {
      const a = await asUser('editor')
      const off = await makeApp({ flag: false })
      const noUser = await makeApp({ userImport: false })
      const noGate = await makeApp({ pinned: false })
      const barrier = await makeApp({ barrier: true })
      for (const [title, target] of [['OSP_FOCUS_IMPORT=0', off], ['OSP_FOCUS_USER_IMPORT=0', noUser], ['граница не закреплена', noGate]]) {
        const body = await refusedBeforeBody(target, a, 503, 'OSP_IMPORT_DISABLED')
        assert.ok(!/OSP_FOCUS|граница|флаг|capabilit/i.test(JSON.stringify(body)), `${title}: причина не раскрыта`)
      }
      await refusedBeforeBody(barrier, a, 503, 'OSP_READONLY')
      hooks.fake = (text) => (/pg_attribute/.test(text) ? { rows: [{ ok: false }] } : undefined)
      const noSchema = await makeApp({ createDb: wrapDb })
      await refusedBeforeBody(noSchema, a, 503, 'OSP_SCHEMA_MISSING')
      // Образ без поддержки заданий сотрудников в схеме тоже отказывает: проба смотрит столбцы владельца, а не только таблицу.
      assert.ok(/user_id/.test(read('server', 'osp-api', 'src', 'routes', 'counterpartiesImports.js')), 'проба схемы называет столбец user_id')
      assert.ok(logs.some((l) => /import_disabled/.test(l)), 'причина — в журнале службы')
    })

    it('ожидаемая учётка: чужая — 409 OSP_SESSION_MISMATCH, обе очереди без изменений; нет заголовка или не UUID — 400; регистр не важен', async () => {
      const a = await asUser('editor')
      const b = await asUser('editor2')
      const [ja, jb] = [jobsOf(a.id), jobsOf(b.id)]
      const body = await refusedBeforeBody(app, a, 409, 'OSP_SESSION_MISMATCH', { headers: { expected: b.id } })
      assert.match(body.error, /[Сс]ессия/)
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { headers: { expected: null } })
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { headers: { expected: 'not-a-uuid' } })
      assert.deepEqual([jobsOf(a.id), jobsOf(b.id)], [ja, jb])
      const upper = await upload(a, junk(100), { expected: a.id.toUpperCase(), idem: 'upper-1' })
      assert.equal(upper.status, 202, upper.text)
      assert.equal(jobsOf(a.id), ja + 1)
      assert.equal(jobsOf(b.id), jb)
      await assertBudgetFree(app, a)
    })

    it('заголовки, тип и размер — до тела: нет имени, нет даты, будущая дата, тип не XLSX, размер больше предела, пустое тело', async () => {
      const a = await asUser('editor')
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { headers: { name: null } })
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { headers: { name: 'выгрузка.xlsx' } })
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { headers: { name: 'выгрузка.xlsx', date: '2999-01-01' } })
      await refusedBeforeBody(app, a, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', { headers: { type: 'application/json' } })
      await refusedBeforeBody(app, a, 413, 'OSP_PAYLOAD_TOO_LARGE', { raw: { declared: 26 * MIB } })
      await refusedBeforeBody(app, a, 400, 'OSP_BAD_REQUEST', { raw: { declared: 0, sendBytes: 0 } })
      await assertBudgetFree(app, a)
    })

    it('предел загрузок сотрудника в минуту — 429 с Retry-After до тела; у другого сотрудника свой предел', async () => {
      const limited = await makeApp({ limits: { focusUserImportPerUser: { max: 2, windowMs: 60_000 } } })
      const a = await asUser('editor')
      const b = await asUser('editor2')
      for (let i = 0; i < 2; i++) assert.equal((await upload(a, junk(64), { target: limited, idem: `rate-${i}` })).status, 202)
      const res = await call(limited, { method: 'POST', url: UPLOAD, headers: uploadHeaders(a, { idem: 'rate-x' }), body: junk(64) })
      assertError(res, 429, 'OSP_RATE_LIMIT')
      assert.ok(Number(res.headers['retry-after']) >= 1)
      assert.equal((await upload(b, junk(64), { target: limited, idem: 'rate-b' })).status, 202)
    })
  })

  // ── Приём файла: сессия СУ-10 ─────────────────────────────────────────────────────────────────────────
  describe('POST /imports: вход через СУ-10', () => {
    it('действующий допуск: 202, владелец задания — учётка СУ-10 с действующим идентификатором допуска; пароль — без полей СУ-10', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      const res = await upload(s, junk(100), { target: appKc, idem: 'sso-1' })
      assert.equal(res.status, 202, res.text)
      assert.deepEqual(jobRow(res.json().jobId), [s.id, 'keycloak', ISSUER, KC.sso, grantOf(KC.sso), FILE_NAME])
      const p = await asUser('editor')
      const pw = await upload(p, junk(100), { idem: 'pw-1' })
      assert.deepEqual(jobRow(pw.json().jobId), [p.id, 'password', '', '', '', FILE_NAME])
    })

    it('допуск закрыт (отзыв) или связи нет: 403 OSP_SSO_REAUTH_REQUIRED до тела, задания нет; после нового допуска — принимается', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      closeGrant(KC.sso)
      const body = await refusedBeforeBody(appKc, s, 403, 'OSP_SSO_REAUTH_REQUIRED')
      assert.match(body.error, /войдите заново/i)
      openGrant(KC.sso)
      assert.equal((await upload(s, junk(100), { target: appKc, idem: 'sso-2' })).status, 202)
      // Связь переехала на другую учётку (чужая) или исчезла — допуска у этой сессии нет.
      sql(`set application_name = 'osp:auth';\nupdate osp_auth.identity_links set user_id = '${U.editor2.id}' where subject = '${KC.sso}'`)
      await refusedBeforeBody(appKc, s, 403, 'OSP_SSO_REAUTH_REQUIRED')
      sql(`set application_name = 'osp:auth';\nupdate osp_auth.identity_links set user_id = '${U.sso.id}' where subject = '${KC.sso}'`)
      assert.equal((await upload(s, junk(100), { target: appKc, idem: 'sso-3' })).status, 202)
    })

    it('служебный канал проверки допуска не настроен (нет KC_ADMIN_*): 503 OSP_SSO_CHECK_UNAVAILABLE до тела; вход по паролю канала не требует', async () => {
      const noAdmin = await makeApp({ authMode: 'keycloak', admin: false })
      const s = await asUser('sso', { source: 'keycloak' })
      await refusedBeforeBody(noAdmin, s, 503, 'OSP_SSO_CHECK_UNAVAILABLE')
      assert.equal((await upload(await asUser('editor'), junk(100), { idem: 'pw-2' })).status, 202)
    })

    it('служебный канал настроен, но проба не проходит (неверный секрет клиента, нет права view-users, нет участника группы): 503 OSP_SSO_CHECK_UNAVAILABLE до тела, задания нет; после исправления — 202', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      // Служебный токен не выдаётся (401): настройки есть, а канал не работает — прежняя проверка «настроено ли» ответила бы 202, воркер потом откладывал бы задание.
      // Подмена действует с запуска службы: первая проба (при старте) уже не проходит.
      const denyToken = (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url)
        return url.pathname.endsWith('/protocol/openid-connect/token') && String(init?.body).includes('grant_type=client_credentials')
          ? new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401, headers: { 'content-type': 'application/json' } }) : undefined
      }
      hooks.kcFetch = denyToken
      const fresh = await makeApp({ authMode: 'keycloak' })
      const body = await refusedBeforeBody(fresh, s, 503, 'OSP_SSO_CHECK_UNAVAILABLE')
      assert.match(body.error, /СУ-10/)
      assert.equal(jobsOf(U.sso.id), 0)
      hooks.kcFetch = null
      // Нет права view-users: Admin API отвечает 403 на чтение учётки — шаг user_access пробы не проходит.
      kc.forbid.add('user_get')
      await refusedBeforeBody(fresh, s, 503, 'OSP_SSO_CHECK_UNAVAILABLE')
      kc.forbid.delete('user_get')
      // В группе доступа нет включённого участника: допуск проверить нечем.
      kc.members = []
      await refusedBeforeBody(fresh, s, 503, 'OSP_SSO_CHECK_UNAVAILABLE')
      kc.members = [member(KC.sso), member(KC.sso2)]
      assert.equal(jobsOf(U.sso.id), 0)
      // Канал исправлен — приём открыт без перезапуска службы.
      const ok = await upload(s, junk(100), { target: fresh, idem: 'probe-ready' })
      assert.equal(ok.status, 202, ok.text)
      assert.ok(logs.some((l) => /служебный канал СУ-10 не готов/.test(l)), 'смена состояния — в журнале службы')
      assert.ok(!logs.some((l) => l.includes(ADMIN_SECRET)), 'секрет клиента не в журнале')
    })

    it('база без колонок допуска (20270402 не применена): приём сотрудника СУ-10 — 503 OSP_SCHEMA_MISSING до тела, задания нет; пароль принимается; после миграции — 202', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      const p = await asUser('editor')
      sql(read('migration', 'rollback', '20270402_identity_access_grants_rollback.sql'))
      try {
        await refusedBeforeBody(appKc, s, 503, 'OSP_SCHEMA_MISSING')
        assert.equal((await upload(p, junk(100), { idem: 'legacy-pw' })).status, 202, 'пароль допуска не требует')
      } finally {
        sql(read('migration', 'yandex', '20270402_identity_access_grants.sql'))
      }
      assert.equal((await upload(s, junk(100), { target: appKc, idem: 'legacy-sso' })).status, 202)
    })

    it('допуск закрыт за время передачи файла: 403 после тела, задания нет; право отозвано за время передачи — то же', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      const r = raw(appKc, { headers: uploadHeaders(s), declared: 1024, sendBytes: 100 })
      await sleep(300)
      closeGrant(KC.sso)
      r.send(924)
      const res = await r.response
      assert.equal(res.status, 403, res.head)
      assert.equal(res.json().code, 'OSP_SSO_REAUTH_REQUIRED')
      assert.equal(jobsOf(U.sso.id), 0)
      const a = await asUser('editor')
      const r2 = raw(app, { headers: uploadHeaders(a), declared: 1024, sendBytes: 100 })
      await sleep(300)
      setRight('cp_edit', true, false)
      r2.send(924)
      const res2 = await r2.response
      assert.equal(res2.status, 403, res2.head)
      assert.equal(res2.json().code, 'OSP_FORBIDDEN')
      assert.equal(jobsOf(a.id), 0)
    })
  })

  describe('POST /imports: сессия за время передачи файла', () => {
    it('сессия закрыта (выход, отзыв) пока шла передача тела: 401 OSP_SESSION_REVOKED, задания нет; у действующей — 202', async () => {
      for (const [target, key, source] of [[app, 'editor', 'password'], [appKc, 'sso', 'keycloak']]) {
        const s = await asUser(key, { source })
        const r = raw(target, { headers: uploadHeaders(s), declared: 1024, sendBytes: 100 })
        await sleep(300)
        internal(`update osp_session.sessions set revoked_at = now(), revoke_reason = 'test_logout' where id_hash = '${s.idHash}'`)
        r.send(924)
        const res = await r.response
        assert.equal(res.status, 401, `${source}: ${res.head}`)
        assert.equal(res.json().code, 'OSP_SESSION_REVOKED')
        assert.equal(jobsOf(U[key].id), 0, `${source}: задания нет`)
        // Новая сессия того же сотрудника — принимается.
        assert.equal((await upload(await asUser(key, { source }), junk(100), { target, idem: `alive-${source}` })).status, 202, source)
      }
    })
  })

  // ── Сквозное применение: настоящий XLSX, воркер и база под учёткой службы (метки транзакции действуют) ─────────
  describe('сквозное применение задания сотрудника', () => {
    it('пароль: 202 → воркер → succeeded; отчёт в карточке; автор в журнале базы — сотрудник, ID задания в журнале; чужой сотрудник задание не видит', async () => {
      const s = await asUser('editor')
      const inn = nextInn()
      const cardId = card({ inn, name: 'ООО «Сквозная пароль»' })
      const res = await upload(s, focusBook([companyRow({ name: 'Сквозная пароль', inn })]), { idem: 'e2e-password' })
      assert.equal(res.status, 202, res.text)
      const { jobId } = res.json()
      const job = await waitJob(s, jobId)
      assert.equal(job.status, 'succeeded', JSON.stringify(job))
      assert.equal(job.result.updated, 1)
      assert.deepEqual(importAudit(cardId), [[U.editor.id, jobId]], 'автор — сотрудник, а не служебная операция; задание названо')
      const report = (await get(s, `${BASE}/cards/${cardId}`)).json()
      assert.equal(report.state, 'ready')
      assert.match(focusOf(cardId), /Мои_контрагенты|fileName/)
      assert.equal((await get(await asUser('editor2'), `${UPLOAD}/${jobId}`)).status, 404)
    })

    it('СУ-10: 202 → служебная проверка допуска → succeeded; допуск и отчёт на месте, автор — сотрудник, ID задания в журнале', async () => {
      const s = await asUser('sso', { source: 'keycloak' })
      const inn = nextInn()
      const cardId = card({ inn, name: 'ООО «Сквозная СУ-10»' })
      const grantBefore = grantOf(KC.sso)
      const res = await upload(s, focusBook([companyRow({ name: 'Сквозная СУ-10', inn })]), { target: appKc, idem: 'e2e-sso' })
      assert.equal(res.status, 202, res.text)
      const { jobId } = res.json()
      const job = await waitJob(s, jobId, { target: appKc })
      assert.equal(job.status, 'succeeded', JSON.stringify(job))
      assert.equal(job.result.updated, 1)
      assert.deepEqual(importAudit(cardId), [[U.sso.id, jobId]])
      assert.equal(grantOf(KC.sso), grantBefore, 'успешное применение допуск не меняет')
      assert.equal((await get(s, `${BASE}/cards/${cardId}`, { target: appKc })).json().state, 'ready')
    })

    it('право отозвано после постановки — actor_forbidden: карточка не тронута, файл очищен; допуск СУ-10 закрыт после постановки — то же', async () => {
      for (const [key, source, target, close] of [
        ['editor', 'password', app, () => setRight('cp_edit', true, false)],
        ['sso', 'keycloak', appKc, () => closeGrant(KC.sso)],
        ['sso', 'keycloak', appKc, () => setRight('cp_edit', true, false)],
      ]) {
        const s = await asUser(key, { source })
        const inn = nextInn()
        const cardId = card({ inn, name: `ООО «Отзыв ${key}»` })
        const release = holdParse()
        const res = await upload(s, focusBook([companyRow({ name: 'Отзыв', inn })]), { target, idem: `revoke-${key}-${inn}` })
        assert.equal(res.status, 202, res.text)
        close()
        release()
        await idle()
        const row = table(`select status, coalesce(error_code, ''), file_bytes is null from osp_private.counterparty_focus_import_jobs where id = '${res.json().jobId}'`)[0]
        assert.deepEqual(row, ['failed', 'actor_forbidden', 't'], source)
        assert.equal(focusOf(cardId), '', 'карточка не тронута')
        assert.deepEqual(importAudit(cardId), [])
        setRight('cp_edit', true, true)
        openGrant(KC.sso)
        internal('delete from osp_private.counterparty_focus_import_jobs')
      }
    })
  })

  // ── Приём файла: постановка, повтор, квоты, бюджет ───────────────────────────────────────────────────
  describe('POST /imports: постановка, повтор, квоты и бюджет', () => {
    it('202 с ID и Location; повтор с тем же ключом и данными — 200 repeated; другие данные — 409; журнал службы без имени файла и ключа повтора', async () => {
      const release = holdParse()
      const a = await asUser('editor')
      const key = `secret-key-${crypto.randomUUID()}`
      const name = 'Мои_контрагенты-2026-12-11.xlsx'
      const first = await upload(a, junk(100, 7), { idem: key, name })
      assert.equal(first.status, 202, first.text)
      assert.equal(first.headers['cache-control'], 'no-store')
      const accepted = first.json()
      assert.deepEqual(Object.keys(accepted).sort(), ['jobId', 'status'])
      assert.equal(accepted.status, 'queued')
      assert.equal(first.headers.location, `${UPLOAD}/${accepted.jobId}`)
      const again = await upload(a, junk(100, 7), { idem: key, name })
      assert.equal(again.status, 200, again.text)
      assert.equal(again.json().jobId, accepted.jobId)
      assert.equal(again.json().repeated, true)
      assert.ok(['queued', 'running'].includes(again.json().status))
      assertError(await upload(a, junk(100, 8), { idem: key, name }), 409, 'OSP_IDEMPOTENCY_CONFLICT')
      assertError(await upload(a, junk(100, 7), { idem: key, name: 'Мои_контрагенты-2026-12-12.xlsx' }), 409, 'OSP_IDEMPOTENCY_CONFLICT')
      assert.equal(jobsOf(a.id), 1)
      release()
      const text = logs.join('')
      assert.ok(!text.includes(key) && !text.includes(encodeURIComponent(name)) && !text.includes('2026-12-11'), 'ни ключа повтора, ни имени файла в журнале службы')
    })

    it('квоты: у сотрудника не больше трёх активных заданий (429 OSP_IMPORT_QUOTA), повтор принимается и при исчерпанной квоте; у другого сотрудника квота своя', async () => {
      const release = holdParse()
      const a = await asUser('editor')
      for (let i = 0; i < 3; i++) assert.equal((await upload(a, junk(64), { idem: `q-${i}` })).status, 202)
      const quota = assertError(await upload(a, junk(64), { idem: 'q-3' }), 429, 'OSP_IMPORT_QUOTA')
      assert.match(quota.error, /У вас/)
      assert.equal((await upload(a, junk(64), { idem: 'q-0' })).status, 200, 'повтор — до квот')
      assert.equal((await upload(await asUser('editor2'), junk(64), { idem: 'q-b' })).status, 202)
      release()
    })

    it('очередь одна на сотрудников и ключи API: десять активных заданий вместе — следующее задание сотрудника получает 429, и наоборот', async () => {
      const release = holdParse()
      const a = await asUser('editor')
      const b = await asUser('editor2')
      const viaKey = (key, n) => app.focusImport.enqueue({ owner: { type: 'apiKey', id: key.key.id }, idempotencyKey: `k-${key.key.id}-${n}`, fileName: FILE_NAME, reportDate: '2026-12-10',
        bytes: junk(64, n), sha256: crypto.createHash('sha256').update(junk(64, n)).digest('hex') })
      for (const key of [K.import, K.import2, K.import3]) for (let n = 1; n <= 3; n++) await viaKey(key, n)
      assert.equal((await upload(a, junk(64), { idem: 'shared-1' })).status, 202, 'десятое активное задание')
      const full = assertError(await upload(b, junk(64), { idem: 'shared-2' }), 429, 'OSP_IMPORT_QUOTA')
      assert.match(full.error, /Очередь/)
      await assert.rejects(viaKey(K.import, 9), (e) => e.code === 'quota')
      release()
    })

    it('бюджет памяти: передача файла держит место сотрудника и общий бюджет с внешним API (429); обрыв передачи освобождает его, задания нет', async () => {
      const tight = await makeApp({ limits: { counterpartiesImportBodyBudgetBytes: 40 * MIB, focusUserImportBytes: 30 * MIB } })
      const a = await asUser('editor')
      const b = await asUser('editor2')
      const r = raw(tight, { headers: uploadHeaders(a, { idem: 'budget-1' }), declared: 20 * MIB, sendBytes: 1 * MIB })
      await sleep(400)
      const own = assertError(await upload(a, junk(64), { target: tight, chunked: true, idem: 'budget-2' }), 429, 'OSP_RATE_LIMIT')
      assert.match(own.error, /предельного размера/, 'доля сотрудника')
      const total = assertError(await upload(b, junk(64), { target: tight, chunked: true, idem: 'budget-3' }), 429, 'OSP_RATE_LIMIT')
      assert.match(total.error, /другие файлы/, 'общий бюджет (его делит внешний API)')
      const before = allJobs()
      r.destroy()
      await sleep(500)
      await assertBudgetFree(tight, a)
      assert.equal(allJobs(), before + 1, 'оборванная передача задания не создала — только проверочное')
    })

    it('обрыв во время проверки сессии: бюджета не заняли, задания нет; одновременных загрузок сотрудника не больше двух', async () => {
      const tight = await makeApp({ createDb: wrapDb, limits: { counterpartiesImportBodyBudgetBytes: 30 * MIB, focusUserImportBytes: 30 * MIB } })
      const a = await asUser('editor')
      let reached
      const hit = new Promise((resolve) => { reached = resolve })
      let free
      const wait = new Promise((resolve) => { free = resolve })
      hooks.before = (text) => { if (/self_registered/.test(text)) { hooks.before = null; reached(); return wait } return null }
      // Заявлено 20 МиБ: потерянное место (20 + 25 для проверочной загрузки без длины) не поместилось бы в бюджет 30 МиБ.
      const r = raw(tight, { headers: uploadHeaders(a, { idem: 'abort-1' }), declared: 20 * MIB, sendBytes: 1024 })
      await hit
      r.destroy()
      await sleep(100)
      free()
      await sleep(500)
      assert.equal(jobsOf(a.id), 0)
      await assertBudgetFree(tight, a)
      // Два одновременных файла — предел; третий отказывает «предыдущие загрузки ещё идут».
      const roomy = await makeApp({ limits: { counterpartiesImportBodyBudgetBytes: 500 * MIB, focusUserImportBytes: 500 * MIB } })
      const t1 = raw(roomy, { headers: uploadHeaders(a, { idem: 'busy-1' }), declared: 1 * MIB, sendBytes: 1024 })
      const t2 = raw(roomy, { headers: uploadHeaders(a, { idem: 'busy-2' }), declared: 1 * MIB, sendBytes: 1024 })
      await sleep(400)
      assert.match(assertError(await upload(a, junk(64), { target: roomy, idem: 'busy-3' }), 429, 'OSP_RATE_LIMIT').error, /ещё идут/)
      t1.destroy()
      t2.destroy()
      await sleep(400)
      assert.equal((await upload(a, junk(64), { target: roomy, idem: 'busy-4' })).status, 202)
    })

    it('общий бюджет с внешним API: пока ключ API передаёт большой файл, файл сотрудника отказывает 429', async () => {
      const tight = await makeApp({ limits: { counterpartiesImportBodyBudgetBytes: 40 * MIB } })
      const a = await asUser('editor')
      const { port } = tight.server.address()
      const socket = net.connect({ host: '127.0.0.1', port })
      socket.write(['POST /api/counterparties/v1/imports HTTP/1.1', 'Host: 127.0.0.1', `X-API-Key: ${K.import.secret}`, `Content-Type: ${XLSX_TYPE}`,
        `X-Focus-File-Name: ${encodeURIComponent(FILE_NAME)}`, `Content-Length: ${20 * MIB}`, '', ''].join('\r\n'))
      socket.write(junk(64 * 1024))
      await sleep(500)
      assertError(await upload(a, junk(64), { target: tight, chunked: true, idem: 'ext-1' }), 429, 'OSP_RATE_LIMIT')
      socket.destroy()
      await sleep(500)
      await assertBudgetFree(tight, a)
    })
  })
})
