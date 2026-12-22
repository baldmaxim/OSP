// Задания сотрудников «Контур.Фокус» (этап 3, шаг S3): воркер применяет задание только при ДЕЙСТВУЮЩИХ правах владельца и допуске СУ-10
// (план этапа 3 §2 п. 2–4, §6 п. 3) на настоящей PostgreSQL: слепок схемы прода с мини-заготовкой базы Яндекса (tests/db/lib/focus-stand.mjs),
// миграции этапов 2–3 (20270330, 20270331, 20270401), вход (20261019, 20270112, 20270201) и допуск связи (20270402); Keycloak — в памяти
// (tests/osp-api/lib/fake-keycloak.mjs), служебный клиент, организации и сессии — настоящие модули службы. Проверяем:
//   • пароль: право есть — применено, автор в журнале базы — сотрудник, ID задания в журнале, значений скрытых полей нет; право отозвано после
//     постановки или пока воркер ждёт блокировку реестра, учётка заблокирована, роль не та — actor_forbidden, файл очищен, карточки не тронуты;
//     администратор и суперадминистратор без прав раздела — применено;
//   • СУ-10: допуск и ответ СУ-10 проверяются до применения; «нет» от СУ-10 закрывает допуск (сначала отзыв, потом отказ), задание, поставленное при
//     прежнем допуске, не оживает после входа, а новое задание после входа применяется; запоздалый отказ допуск, восстановленный входом, не закрывает;
//     смена организации и снятие исключения — отказ; сбой СУ-10, нет служебного канала, чужой издатель — отложенный повтор без траты попытки и без
//     закрытия допуска; срок проверки вписан в остаток срока захвата;
//   • обычный выход и конец сессии на принятое задание не влияют;
//   • параллельно с применением: связь занята отзывом — отложено; отзыв, начатый внутри применения, ждёт коммита (карточки применены законно); удаление
//     учётки не даёт взаимной блокировки.
// Нужны Docker, psql и зависимости сервера (npm ci --prefix server/osp-api). Организации, люди, ИНН, ключи и файлы вымышлены.
import { describe, it as nodeIt, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, psqlAt } from '../db/lib/stand.mjs'
import { startFocusBaseStand } from '../db/lib/focus-stand.mjs'
import { fakeInn10 } from './lib/focus-xlsx-builder.mjs'
import { fileRow, parsedBook } from './lib/focus-rows.mjs'
import { createFakeKeycloak, orgGroup, userGroupsOf } from './lib/fake-keycloak.mjs'
// Имя защиты — текущее (GUARD_CAPABILITY): приём и воркер ищут в границе именно его (при повышении версии тест не отстаёт).
import { GUARD_CAPABILITY as GUARD } from '../../server/osp-api/src/lib/dbProtectedColumns.js'

const SERVER = path.join(ROOT, 'server', 'osp-api')
const require = createRequire(import.meta.url)
const depsOk = ['pg', 'jose', 'openid-client'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = skipReason() || (!depsOk && 'нет зависимостей: npm ci --prefix server/osp-api')

const ISSUER = 'https://auth.test/realms/su10'
const CLIENT_SECRET = 'actor-client-secret-NEVER-IN-LOGS'
const ADMIN_SECRET = 'actor-admin-secret-NEVER-IN-LOGS'
const KEYS = `t1:${randomBytes(32).toString('base64')}`
const OWN = 'f0000000-0000-4000-8000-000000000001'
const ORG_A = 'f0000000-0000-4000-8000-00000000000a'
const G = {
  own: orgGroup({ id: OWN, kind: 'own', name: 'СУ-10' }),
  a: orgGroup({ id: ORG_A, name: 'Альфа ООО', inn: fakeInn10('990100001') }),
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Любой тест дольше минуты — падение, а не ожидание (ждать нечего: стенд локальный, воркер и СУ-10 — в памяти).
const TEST_TIMEOUT_MS = 60_000
const it = (name, fn) => nodeIt(name, { timeout: TEST_TIMEOUT_MS }, fn)
// Ожидание события теста с пределом: не наступило — ошибка с названием, а не вечное ожидание.
const within = (promise, ms, what) => {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`не дождались: ${what}`)), ms); timer.unref?.() })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }
let counter = 0
const nextInn = () => fakeInn10(String(992000000 + ++counter))

describe('задания сотрудников «Контур.Фокус»: права и допуск при применении', { skip, timeout: 3600000 }, () => {
  let stand
  let tmp
  let app // createDb osp-api
  let mods
  let pgLib
  let kc
  let kcAdmin
  let sessions
  let orgs
  let grants
  let barrierFile
  let capsFile
  let keyId
  const direct = []

  // ── Вспомогательное ───────────────────────────────────────────────────────────────────────────────
  const q = async (text_, values = []) => (await app.write(null, (tx) => tx.query(text_, values))).rows
  const one = async (text_, values = []) => (await q(text_, values))[0]
  const jobRow = (id) => one('select j.* from osp_private.counterparty_focus_import_jobs j where j.id = $1', [id])
  const cardRow = (id) => one('select c.* from public.counterparties c where c.id = $1', [id])
  const dueNow = (id) => q(`update osp_private.counterparty_focus_import_jobs set not_before = clock_timestamp() - interval '1 second' where id = $1`, [id])
  const deadlocks = async () => Number((await one(`select deadlocks from pg_stat_database where datname = current_database()`)).deadlocks)
  const logs = []
  const quiet = { info: (o, m) => logs.push(['info', o, m]), warn: (o, m) => logs.push(['warn', o, m]) }

  async function seedCard() {
    const inn = nextInn()
    const row = await one(`insert into public.counterparties (name, inn, status) values ('ООО «Тест»', $1, 'active') returning id`, [inn])
    return { id: row.id, inn }
  }

  // Сотрудник портала: учётка, роль с правом раздела «Контрагенты», при необходимости связь с СУ-10 и членство в группе доступа.
  async function seedEmployee({ sso = false, perms = true, canEdit = true, approved = true, blocked = false, role = null, counterparty = null, org = 'own' } = {}) {
    const id = (await one('select gen_random_uuid() as id')).id
    const subject = (await one('select gen_random_uuid() as id')).id
    const roleKey = role ?? `eng${++counter}`
    const fullName = `Тестов Т. Т. ${counter}`
    await q(`insert into auth.users (id, aud, role, email) values ($1, 'authenticated', 'authenticated', $2)`, [id, `${id}@example.invalid`])
    await q(`insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id) values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, roleKey, approved && !blocked, blocked, fullName, `${id}@example.invalid`, counterparty])
    if (perms) await q(`insert into public.role_permissions (role, section, can_view, can_edit) values ($1, 'counterparties', true, $2)`, [roleKey, canEdit])
    const user = { id, subject, role: roleKey, fullName }
    if (sso) {
      await q(`insert into osp_auth.identity_links (issuer, subject, user_id, source) values ($1, $2, $3, 'link_file')`, [ISSUER, subject, id])
      kc.members.push({ id: subject, username: `${id}@example.invalid`, email: `${id}@example.invalid`, firstName: 'Тест', lastName: 'Тестов', enabled: true })
      if (org === 'own') kc.userGroups.set(subject, userGroupsOf(G.own))
      else if (org === 'a') kc.userGroups.set(subject, userGroupsOf(G.a))
    }
    return user
  }
  const userOwner = (u) => ({ type: 'user', id: u.id, authSource: 'password' })
  const grantOf = async (u) => (await one('select access_grant as g from osp_auth.identity_links where issuer = $1 and subject = $2', [ISSUER, u.subject])).g
  // Владелец задания СУ-10 — как его собирает маршрут из сессии: идентификатор допуска на момент постановки.
  const ssoOwner = async (u, over = {}) => ({ type: 'user', id: u.id, authSource: 'keycloak', kcIssuer: ISSUER, kcSubject: u.subject, accessGrant: await grantOf(u), ...over })
  const linkOf = (u) => one(`select user_id, access_grant, access_revoked_at, access_revoked_reason from osp_auth.identity_links where issuer = $1 and subject = $2`, [ISSUER, u.subject])
  const setMembers = (list) => { kc.members = list }
  const dropMember = (u) => setMembers(kc.members.filter((m) => m.id !== u.subject))

  const pin = (on = true) => (on ? fs.writeFileSync(capsFile, `${GUARD}\n`) : fs.rmSync(capsFile, { force: true }))

  // Фокус (хранилище, воркер) на стенде. parse — подмена разбора: «файл» — это JSON результата разбора.
  function makeFocus({ options = {}, db = app, kcAdmin: kcAdminOverride, sessions: sessionsOverride, issuer = ISSUER, access, orgs: orgsOverride } = {}) {
    const parseChild = (buf) => Promise.resolve(JSON.parse(buf.toString('utf8')))
    const focus = mods.worker.createFocusImport({
      db, log: quiet, parseChild,
      isReadOnly: mods.barrier.createWriteBarrier({ file: barrierFile, intervalMs: 1000 }),
      config: { enabled: true, readOnlyFile: barrierFile },
      kcAdmin: kcAdminOverride === undefined ? kcAdmin : kcAdminOverride,
      orgs: orgsOverride === undefined ? orgs : orgsOverride,
      sessions: sessionsOverride === undefined ? sessions : sessionsOverride,
      issuer, access,
      options: { store: options.store, worker: { slotWaitMs: 300, retryDelaysMs: [0, 0], applyRetryDelaysMs: [30, 30], cleanupEveryMs: 1e12, stopWaitMs: 5000, ...options.worker } },
    })
    return { focus, store: focus.store, worker: focus.worker }
  }
  const fr = (inn, over = {}) => fileRow({ inn, innRaw: inn, ...over })
  const put = (focus, { rows, owner, date = '2026-12-10', idem = null }) => {
    const buf = Buffer.from(JSON.stringify(parsedBook(rows)))
    return focus.enqueue({ owner, idempotencyKey: idem, fileName: 'Мои_контрагенты.xlsx', reportDate: date, bytes: buf, sha256: sha(buf) })
  }
  const jobOf = (ctx, owner, jobId) => ctx.focus.getJob({ owner: { type: 'user', id: owner.id }, jobId, skipsLimit: 1000 })
  // Задание сотрудника: постановка → один такт → итог.
  async function run(ctx, user, owner, card = null) {
    const c = card ?? await seedCard()
    const { jobId } = await put(ctx.focus, { rows: [fr(c.inn)], owner })
    const stats = await ctx.worker.tick()
    return { card: c, jobId, stats, job: await jobOf(ctx, user, jobId) }
  }
  // Задание закрыто отказом владельцу: файл очищен, карточка и журнал карточек не тронуты.
  async function assertForbidden(res, why) {
    assert.deepEqual(res.stats.outcomes, ['failed'], why)
    assert.equal(res.job.status, 'failed', why)
    assert.equal(res.job.errorCode, 'actor_forbidden', why)
    assert.equal(res.job.result, null, why)
    const raw = await jobRow(res.jobId)
    assert.equal(raw.file_bytes, null, `${why}: файл очищен`)
    assert.equal(raw.lease_token, null, why)
    assert.ok(raw.retain_until > raw.finished_at, why)
    assert.equal((await cardRow(res.card.id)).focus_data, null, `${why}: карточка не записана`)
    assert.equal((await one(`select count(*)::int as n from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE'`, [res.card.id])).n, 0,
      `${why}: журнал карточки пуст`)
  }
  async function assertApplied(res, why) {
    assert.deepEqual(res.stats.outcomes, ['succeeded'], why)
    assert.equal(res.job.status, 'succeeded', why)
    assert.equal(res.job.result.updated, 1, why)
    const row = await cardRow(res.card.id)
    assert.ok(row.focus_data, `${why}: карточка записана`)
    assert.equal(row.focus_data.source.jobId, res.jobId, why)
    assert.equal((await jobRow(res.jobId)).file_bytes, null, why)
  }
  const auditOf = async (cardId) => (await q(`select actor, actor_name, actor_role, changes from osp_private.data_audit_log
    where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [cardId]))[0]

  async function holder() {
    const c = new pgLib.Client({ host: '127.0.0.1', port: stand.db.port, user: 'postgres', database: 'postgres', application_name: 'osp:internal' })
    await c.connect()
    direct.push(c)
    return c
  }
  const waitFor = async (cond, what, timeoutMs = 10000) => {
    const until = Date.now() + timeoutMs
    while (!(await cond())) {
      if (Date.now() > until) throw new Error(`не дождались: ${what}`)
      await sleep(25)
    }
  }
  // Воркер упёрся в блокировку таблицы контрагентов (держатель — наш).
  const waitForTableWait = () => waitFor(async () => (await one(`select count(*)::int as n from pg_locks where not granted and relation = 'public.counterparties'::regclass`)).n > 0,
    'ожидание блокировки реестра')
  // Чужая команда ждёт блокировку (отзыв, начатый внутри применения).
  const waitForLockedQuery = (like) => waitFor(async () => (await one(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, [like])).n > 0,
    `ожидание блокировки: ${like}`)
  // Обёртка над app: после каждого запроса транзакции записи вызывает hook(text).
  const hookedDb = (hook) => ({
    ...app,
    write: (who, fn, opts) => app.write(who, (tx) => fn({ ...tx, query: async (text_, values) => { const r = await tx.query(text_, values); await hook(text_); return r } }), opts),
  })
  const addSession = (u) => app.write(null, async (tx) => {
    await tx.mark('internal')
    return sessions.createInTx(tx, { userId: u.id, keycloak: { issuer: ISSUER, subject: u.subject, sid: 'sid-1', refreshToken: 'rt-test', idToken: null } })
  })
  const liveSessions = async (u) => (await one(`select count(*)::int as n from osp_session.sessions where user_id = $1 and revoked_at is null`, [u.id])).n
  const restore = async (u) => {
    // Отметка начала проверки — «уже после отзыва». Date из драйвера отбрасывает микросекунды (до 1 мс вниз), а отзыв пишется часами базы с микросекундами:
    // без запаса отметка, снятая сразу после отзыва, оказывалась раньше него и допуск не восстанавливался (в ~20 % прогонов). Запас — одна миллисекунда вверх.
    const startedAt = new Date((await one('select clock_timestamp() as t')).t.getTime() + 1)
    return app.write(null, async (tx) => { await tx.mark('auth'); return grants.restoreGrantTx(tx, ISSUER, u.subject, { checkStartedAt: startedAt }) })
  }

  before(async () => {
    stand = startFocusBaseStand()
    tmp = stand.tmp
    psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', '20270317_counterparty_status_inactive.sql') })
    const apply = (m) => psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', `${m}.sql`) })
    for (const m of ['20270330_counterparty_focus', '20270331_api_keys_counterparties', '20270401_counterparty_focus_user_jobs', '20261019_own_auth', '20270112_keycloak_identity']) apply(m)
    // Тонкая заготовка стенда (связь организации без источника и правила) мешала бы настоящей таблице организаций СУ-10: накатываем её миграцию как есть.
    psqlAt(stand.db.port, 'DROP TABLE IF EXISTS osp_auth.org_links')
    for (const m of ['20270201_su10_org_links', '20270402_identity_access_grants']) apply(m)
    barrierFile = path.join(tmp, 'db-readonly')
    capsFile = path.join(tmp, 'required-capabilities')
    const imp = (p) => import(path.join(SERVER, 'src', p))
    mods = {
      db: await imp('lib/db.js'), worker: await imp('lib/focusImportWorker.js'), barrier: await imp('lib/writeBarrier.js'),
      sessions: await imp('lib/auth/sessions.js'), box: await imp('lib/auth/secretBox.js'), kcAdmin: await imp('lib/auth/kcAdmin.js'),
      orgs: await imp('lib/auth/orgs.js'), status: await imp('lib/userStatus.js'), grants: await imp('lib/auth/accessGrants.js'),
    }
    pgLib = require(path.join(SERVER, 'node_modules', 'pg'))
    const jose = await import(path.join(SERVER, 'node_modules', 'jose', 'dist', 'webapi', 'index.js'))
    app = mods.db.createDb({ url: `postgres://postgres@127.0.0.1:${stand.db.port}/postgres`, max: 12, lockTimeoutMs: 15000, logger: { warn() {}, error() {} } })
    kc = await createFakeKeycloak(jose, { issuer: ISSUER, clientSecret: CLIENT_SECRET, adminSecret: ADMIN_SECRET })
    kc.orgGroups = [G.own, G.a]
    kcAdmin = mods.kcAdmin.createKcAdmin({ issuer: ISSUER, admin: { clientId: 'osp-access-sync', clientSecret: ADMIN_SECRET, group: 'osp-access' }, fetch: kc.fetch })
    sessions = mods.sessions.createSessions({ db: app, box: mods.box.createSecretBox(KEYS) })
    orgs = mods.orgs.createOrgs({ db: app, kcAdmin, issuer: ISSUER, sessions, userStatus: mods.status.createUserStatus({ db: app, ttlMs: 0 }), log: quiet, options: { throttleMs: 200 } })
    grants = mods.grants.createAccessGrants({ sessions })
    await orgs.refreshRegistry({ force: true })
  })
  after(async () => {
    for (const c of direct) { try { await c.end() } catch { /* уже закрыто */ } }
    await app?.close()
    stand?.db.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })
  beforeEach(async () => {
    for (const c of direct.splice(0)) { try { await c.query('rollback'); await c.end() } catch { /* закрыто */ } }
    fs.rmSync(barrierFile, { force: true })
    pin(true)
    await q('delete from osp_private.counterparty_focus_import_jobs')
    await q('delete from osp_auth.org_exceptions')
    keyId = (await one('select gen_random_uuid() as id')).id
    await q(`insert into osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source) values ($1, 'Ключ теста', 'osp_test', $2, array['counterparties_focus_import'], 'portal')`,
      [keyId, sha(Buffer.from(keyId))])
    kc.members = []
    kc.userGroups.clear()
    kc.down = false
    kc.delayMs = 0
    kc.forbid.clear()
    logs.length = 0
  })

  // ── Пароль ─────────────────────────────────────────────────────────────────────────────────────────
  describe('вход по паролю: права и учётка', () => {
    it('право есть — применено: автор в журнале базы сотрудник, ID задания в журнале, значений скрытых полей нет; задание ключа API — служебная операция', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee()
      const res = await run(ctx, u, userOwner(u))
      await assertApplied(res, 'пароль')
      const audit = await auditOf(res.card.id)
      assert.equal(audit.actor, u.id, 'автор — сотрудник')
      assert.equal(audit.actor_name, u.fullName)
      assert.equal(audit.actor_role, u.role)
      assert.equal(audit.changes._focus_import_job, res.jobId, 'ID задания в журнале')
      for (const name of ['focus_data', 'focus_imported_at', 'focus_report_date']) assert.ok(audit.changes._hidden_columns.includes(name), name)
      const text_ = JSON.stringify(audit.changes)
      assert.ok(!text_.includes('Строительство') && !text_.includes('Действует'), 'значений отчёта в журнале нет')
      // Контраст: задание ключа API пишется служебной операцией без автора.
      const keyCard = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(keyCard.inn)], owner: { type: 'apiKey', id: keyId } })
      await ctx.worker.tick()
      assert.equal((await jobRow(jobId)).status, 'succeeded')
      const keyAudit = await auditOf(keyCard.id)
      assert.equal(keyAudit.actor, null)
      assert.match(keyAudit.actor_name, /служебная операция/)
      assert.equal(keyAudit.changes._focus_import_job, jobId)
    })

    it('право снято после постановки — actor_forbidden, файл очищен, карточка не тронута; вернули право — новое задание применяется', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: userOwner(u) })
      await q(`update public.role_permissions set can_edit = false where role = $1 and section = 'counterparties'`, [u.role])
      const stats = await ctx.worker.tick()
      await assertForbidden({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'право снято')
      await q(`update public.role_permissions set can_edit = true where role = $1 and section = 'counterparties'`, [u.role])
      await assertApplied(await run(ctx, u, userOwner(u), card), 'право вернули — новое задание')
    })

    it('право снято, пока воркер ждёт блокировку реестра — тот же отказ; строки, дающие право, берутся под совместной блокировкой на время применения', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: userOwner(u) })
      const h = await holder()
      await h.query('begin')
      await h.query('lock table public.counterparties in share row exclusive mode')
      const tick = ctx.worker.tick()
      await waitForTableWait()
      await q(`update public.role_permissions set can_edit = false where role = $1 and section = 'counterparties'`, [u.role])
      await h.query('commit')
      const stats = await tick
      await assertForbidden({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'отзыв при ожидании реестра')
    })

    it('учётка заблокирована или не одобрена, роль подрядчика или с организацией, нет строки роли, нет права раздела — actor_forbidden', async () => {
      const ctx = makeFocus()
      const cases = {
        'заблокирована': await seedEmployee({ blocked: true }),
        'не одобрена': await seedEmployee({ approved: false }),
        'роль подрядчика': await seedEmployee({ role: 'contractor' }),
        'есть организация': await seedEmployee({ counterparty: (await seedCard()).id }),
        'нет права раздела': await seedEmployee({ perms: false }),
        'право только просмотра': await seedEmployee({ canEdit: false }),
      }
      for (const [why, u] of Object.entries(cases)) await assertForbidden(await run(ctx, u, userOwner(u)), why)
      const ghost = await seedEmployee()
      await q('delete from public.user_roles where user_id = $1', [ghost.id])
      await assertForbidden(await run(ctx, ghost, userOwner(ghost)), 'нет строки роли')
      // Блокировка после постановки.
      const later = await seedEmployee()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: userOwner(later) })
      await q('update public.user_roles set is_approved = false, is_blocked = true where user_id = $1', [later.id])
      await assertForbidden({ card, jobId, stats: await ctx.worker.tick(), job: await jobOf(ctx, later, jobId) }, 'блокировка после постановки')
    })

    it('администратор без прав раздела и суперадминистратор без строки роли — применено; смена роли с правом на роль без права после постановки — отказ', async () => {
      const ctx = makeFocus()
      const admin = await seedEmployee({ role: 'admin', perms: false })
      await assertApplied(await run(ctx, admin, userOwner(admin)), 'администратор')
      const boss = await seedEmployee({ perms: false })
      await q('delete from public.user_roles where user_id = $1', [boss.id])
      await q('insert into public.superadmins (user_id) values ($1)', [boss.id])
      await assertApplied(await run(ctx, boss, userOwner(boss)), 'суперадминистратор без строки роли')
      const u = await seedEmployee()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: userOwner(u) })
      await q(`update public.user_roles set role = 'other-role' where user_id = $1`, [u.id])
      await assertForbidden({ card, jobId, stats: await ctx.worker.tick(), job: await jobOf(ctx, u, jobId) }, 'роль сменили на роль без права')
    })

    it('выход и конец сессии на принятое задание не влияют: решают права учётки', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee({ sso: true })
      await addSession(u)
      assert.equal(await liveSessions(u), 1)
      const card = await seedCard()
      const owner = await ssoOwner(u)
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      await app.write(null, async (tx) => { await tx.mark('internal'); await sessions.revokeAllInTx(tx, u.id, 'logout') }) // обычный выход
      await q(`update osp_session.sessions set idle_expires_at = now() - interval '1 hour', absolute_expires_at = now() - interval '1 minute' where user_id = $1`, [u.id]) // и срок вышел
      assert.equal(await liveSessions(u), 0)
      const stats = await ctx.worker.tick()
      await assertApplied({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'после выхода')
      assert.equal((await linkOf(u)).access_revoked_at, null, 'выход допуск не трогает')
    })
  })

  // ── СУ-10 ──────────────────────────────────────────────────────────────────────────────────────────
  describe('вход через СУ-10: допуск и ответ СУ-10', () => {
    it('допуск действует и СУ-10 подтверждает — применено (ответ СУ-10 спрошен), автор — сотрудник, допуск остаётся', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee({ sso: true })
      const before = kc.calls.userGet
      const res = await run(ctx, u, await ssoOwner(u))
      await assertApplied(res, 'СУ-10')
      assert.ok(kc.calls.userGet > before, 'СУ-10 спрошен до применения')
      assert.equal((await auditOf(res.card.id)).actor, u.id)
      assert.equal((await linkOf(u)).access_revoked_at, null)
    })

    it('«нет» от СУ-10: допуск закрыт (отзыв раньше отказа), сессии СУ-10 отозваны, задание actor_forbidden; вход до обработки второго задания его не оживляет, новое задание после входа применяется', async () => {
      const ctx = makeFocus({ options: { worker: { maxJobsPerTick: 1 } } })
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      await addSession(u)
      const a = await seedCard()
      const b = await seedCard()
      const first = await put(ctx.focus, { rows: [fr(a.inn)], owner })
      const second = await put(ctx.focus, { rows: [fr(b.inn)], owner })
      dropMember(u) // доступ в СУ-10 отозван
      const t1 = await ctx.worker.tick()
      await assertForbidden({ card: a, jobId: first.jobId, stats: t1, job: await jobOf(ctx, u, first.jobId) }, 'задание 1: СУ-10 ответил «нет»')
      const closed = await linkOf(u)
      assert.notEqual(closed.access_revoked_at, null, 'допуск закрыт')
      assert.equal(closed.access_revoked_reason, 'sso_access_revoked')
      assert.notEqual(closed.access_grant, owner.accessGrant, 'идентификатор допуска сменился')
      assert.equal(await liveSessions(u), 0, 'сессии СУ-10 отозваны')
      // Доступ вернули, человек вошёл (допуск восстановлен) ДО обработки второго задания.
      setMembers([...kc.members, { id: u.subject, username: 'u', email: 'u@example.invalid', firstName: 'Тест', lastName: 'Тестов', enabled: true }])
      assert.equal((await restore(u)).restored, true)
      const reopened = await linkOf(u)
      assert.equal(reopened.access_revoked_at, null)
      assert.notEqual(reopened.access_grant, owner.accessGrant)
      const calls = kc.calls.admin
      const t2 = await ctx.worker.tick()
      await assertForbidden({ card: b, jobId: second.jobId, stats: t2, job: await jobOf(ctx, u, second.jobId) }, 'задание 2: допуск при постановке прежний')
      assert.equal(kc.calls.admin, calls, 'допуск уже не тот — СУ-10 не спрашивали')
      assert.equal((await linkOf(u)).access_revoked_at, null, 'новый допуск отказом задания не закрыт')
      // Новое задание после входа — при новом допуске — применяется.
      await assertApplied(await run(ctx, u, await ssoOwner(u), b), 'новое задание после входа')
    })

    it('запоздалый отказ: проверка начата при прежнем допуске, за время проверки допуск отозван и восстановлен входом — новый допуск не закрывается, задание отказано', async () => {
      const reached = deferred()
      const hold = deferred()
      const gated = { ...kcAdmin, hasAccess: async (sub) => { const r = await kcAdmin.hasAccess(sub); reached.resolve(); await hold.promise; return r } }
      const ctx = makeFocus({ kcAdmin: gated })
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      dropMember(u) // ответ СУ-10 — «нет»
      const tick = ctx.worker.tick()
      try {
        await within(reached.promise, 15_000, 'начало служебной проверки допуска')
      } catch (err) {
        hold.resolve() // тест падает, а не висит; воркер, ждущий шлюз, отпускается
        await tick.catch(() => {})
        throw err
      }
      // Пока проверка идёт: отзыв (другой путь) и вход, восстановивший допуск.
      await app.write(null, async (tx) => { await tx.mark('auth'); return grants.revokeGrantTx(tx, ISSUER, u.subject, 'org_changed') })
      assert.equal((await restore(u)).restored, true)
      const renewed = await linkOf(u)
      hold.resolve()
      const stats = await tick
      await assertForbidden({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'запоздалый отказ')
      const after = await linkOf(u)
      assert.equal(after.access_revoked_at, null, 'восстановленный допуск не закрыт запоздалым «нет»')
      assert.equal(after.access_grant, renewed.access_grant)
    })

    it('допуск закрыт или сменён, связь снята или чужая — actor_forbidden без обращения к СУ-10', async () => {
      const ctx = makeFocus()
      const cases = {}
      cases['допуск закрыт'] = async (u) => { await app.write(null, async (tx) => { await tx.mark('auth'); return grants.revokeGrantTx(tx, ISSUER, u.subject, 'org_denied') }) }
      cases['допуск сменён'] = async (u) => { await q(`update osp_auth.identity_links set access_grant = gen_random_uuid() where subject = $1`, [u.subject]) }
      cases['связь снята'] = async (u) => { await q('delete from osp_auth.identity_links where subject = $1', [u.subject]) }
      cases['связь другого пользователя'] = async (u) => {
        const other = await seedEmployee()
        await q('update osp_auth.identity_links set user_id = $2 where subject = $1', [u.subject, other.id])
      }
      for (const [why, breakIt] of Object.entries(cases)) {
        const u = await seedEmployee({ sso: true })
        const owner = await ssoOwner(u)
        const card = await seedCard()
        const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
        await breakIt(u)
        const calls = kc.calls.admin
        const stats = await ctx.worker.tick()
        await assertForbidden({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, why)
        assert.equal(kc.calls.admin, calls, `${why}: СУ-10 не спрашивали`)
      }
    })

    it('смена организации при действующем членстве и снятие исключения — «нет» от СУ-10: отказ и закрытый допуск; исключение суперадминистратора — допуск', async () => {
      const ctx = makeFocus()
      const moved = await seedEmployee({ sso: true, org: 'a' }) // сотрудник числится в организации подрядчика
      await assertForbidden(await run(ctx, moved, await ssoOwner(moved)), 'организация подрядчика без исключения')
      assert.notEqual((await linkOf(moved)).access_revoked_at, null, 'допуск закрыт по правилу организации')
      // Исключение для той же организации — допуск; снимаем — отказ.
      const excepted = await seedEmployee({ sso: true, org: 'a' })
      await q(`insert into osp_auth.org_exceptions (issuer, subject, su10_org_id, reason, created_by) values ($1, $2, $3, 'тест', $4)`, [ISSUER, excepted.subject, ORG_A, excepted.id])
      await assertApplied(await run(ctx, excepted, await ssoOwner(excepted)), 'исключение действует')
      await q('delete from osp_auth.org_exceptions where subject = $1', [excepted.subject])
      await assertForbidden(await run(ctx, excepted, await ssoOwner(excepted)), 'исключение снято')
      assert.equal((await linkOf(excepted)).access_revoked_reason, 'sso_access_revoked')
    })

    it('СУ-10 не ответил (сбой, 403 Admin API, нет служебного канала, чужой издатель) — отложено: попытка не потрачена, допуск не закрыт, потом применено', async () => {
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      const ctx = makeFocus()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      kc.down = true
      const stats = await ctx.worker.tick()
      assert.deepEqual(stats.outcomes, ['deferred'])
      let raw = await jobRow(jobId)
      assert.equal(raw.status, 'queued')
      assert.equal(raw.attempts, 0, 'попытка возвращена')
      assert.equal(raw.result.deferrals, 1)
      assert.ok(raw.file_bytes, 'файл на месте')
      assert.equal((await linkOf(u)).access_revoked_at, null, '«не ответил» допуск не закрывает')
      assert.equal((await cardRow(card.id)).focus_data, null)
      // Другие виды сбоя: 403 Admin API и чужой издатель; служебный клиент не настроен; модуль сессий не передан.
      kc.down = false
      kc.forbid.add('user_groups')
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      kc.forbid.clear()
      for (const [why, other] of Object.entries({ 'чужой издатель': { issuer: 'https://other.test/realms/x' }, 'нет служебного клиента': { kcAdmin: null }, 'нет правила организации': { orgs: null }, 'нет модуля сессий': { sessions: null } })) {
        await dueNow(jobId)
        assert.deepEqual((await makeFocus(other).worker.tick()).outcomes, ['deferred'], why)
        assert.equal((await linkOf(u)).access_revoked_at, null, `${why}: допуск цел`)
        assert.equal((await jobRow(jobId)).attempts, 0, `${why}: попытка не потрачена`)
      }
      // СУ-10 вернулся — то же задание применяется; попытка одна.
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
      raw = await jobRow(jobId)
      assert.equal(raw.attempts, 1)
      assert.ok((await cardRow(card.id)).focus_data)
    })

    it('база без колонок допуска (образ выложен раньше migrate или 20270402 откатили): задание СУ-10 откладывается (access_unavailable), а не отклоняется: попытка не потрачена, связь и карточка не тронуты; после migrate допуск читается снова', async () => {
      const run_ = (kind, name) => psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', kind, `${name}.sql`) })
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u) // идентификатор допуска, как его запомнила бы постановка до отката
      const ctx = makeFocus()
      const card = await seedCard()
      run_('rollback', '20270402_identity_access_grants_rollback')
      try {
        const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
        const stats = await ctx.worker.tick()
        assert.deepEqual(stats.outcomes, ['deferred'], 'применение отложено, задание не закрыто отказом')
        const raw = await jobRow(jobId)
        assert.equal(raw.status, 'queued')
        assert.equal(raw.attempts, 0, 'попытка возвращена')
        assert.ok(raw.file_bytes, 'файл на месте')
        assert.equal((await cardRow(card.id)).focus_data, null)
        assert.equal(Number((await one(`select count(*)::int as n from information_schema.columns where table_schema = 'osp_auth' and table_name = 'identity_links' and column_name like 'access_%'`)).n), 0)
        assert.equal((await one('select count(*)::int as n from osp_auth.identity_links where issuer = $1 and subject = $2', [ISSUER, u.subject])).n, 1, 'связь цела')
        // Повторный такт — то же: допуска нет, значит, ни отказа, ни применения.
        await dueNow(jobId)
        assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      } finally {
        run_('yandex', '20270402_identity_access_grants')
        await q('delete from osp_private.counterparty_focus_import_jobs')
      }
      // После migrate допуск читается: новое задание с актуальным идентификатором применяется.
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: await ssoOwner(u) })
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
      assert.equal((await jobRow(jobId)).status, 'succeeded')
    })

    it('лимит отложений при недоступном СУ-10 исчерпан — failed/apply_unavailable (не actor_forbidden), файл очищен, допуск цел', async () => {
      const ctx = makeFocus({ options: { worker: { maxDeferrals: 1 } } })
      const u = await seedEmployee({ sso: true })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: await ssoOwner(u) })
      kc.down = true
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['failed'])
      const job = await jobOf(ctx, u, jobId)
      assert.equal(job.errorCode, 'apply_unavailable')
      assert.equal((await jobRow(jobId)).file_bytes, null)
      assert.equal((await linkOf(u)).access_revoked_at, null)
      assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('срок проверки вписан в остаток срока захвата: не больше CHECK_TIMEOUT_MS и не больше остатка за вычетом запаса; запас не помещается — проверка не начинается', async () => {
      const seen = []
      const access = { grants, check: async (args) => { seen.push(args.timeoutMs); return 'allowed' } }
      const u = await seedEmployee({ sso: true })
      // Обычный срок захвата: проверка ограничена общим пределом.
      const ctx = makeFocus({ access })
      await assertApplied(await run(ctx, u, await ssoOwner(u)), 'обычный срок')
      assert.deepEqual(seen, [mods.grants.CHECK_TIMEOUT_MS])
      // Остаток ≈ 61 с, запас 50 с — на проверку остаётся ≈ 11 с.
      seen.length = 0
      const tight = makeFocus({ access, options: { store: { leaseSeconds: 61, accessReserveMs: 50_000 }, worker: { parseTimeoutMs: 1000 } } })
      await assertApplied(await run(tight, u, await ssoOwner(u)), 'узкий срок')
      assert.equal(seen.length, 1)
      assert.ok(seen[0] > 8000 && seen[0] <= 11_000, `срок вписан в остаток: ${seen[0]}`)
      // Запас не оставляет времени на проверку: СУ-10 не спрашиваем, задание откладывается.
      seen.length = 0
      const none = makeFocus({ access, options: { store: { leaseSeconds: 61, accessReserveMs: 60_500 }, worker: { parseTimeoutMs: 1000 } } })
      const card = await seedCard()
      const { jobId } = await put(none.focus, { rows: [fr(card.inn)], owner: await ssoOwner(u) })
      assert.deepEqual((await none.worker.tick()).outcomes, ['deferred'])
      assert.deepEqual(seen, [])
      assert.equal((await jobRow(jobId)).attempts, 0)
    })

    it('служебная проверка отвечает не из набора (ошибка кода) — как «не ответил»: допуск не закрывается', async () => {
      const u = await seedEmployee({ sso: true })
      const ctx = makeFocus({ access: { grants, check: async () => 'возможно' } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: await ssoOwner(u) })
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      assert.equal((await jobRow(jobId)).status, 'queued')
      assert.equal((await linkOf(u)).access_revoked_at, null)
    })
  })

  // ── Параллельно с применением ───────────────────────────────────────────────────────────────────────────
  describe('параллельные отзывы, вход и удаление учётки', () => {
    it('связь занята отзывом (FOR UPDATE) — применение отложено без траты попытки; после отзыва задание, поставленное при прежнем допуске, закрыто', async () => {
      const ctx = makeFocus()
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      const h = await holder()
      await h.query('begin')
      await h.query('select 1 from osp_auth.identity_links where subject = $1 for update', [u.subject])
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'], 'связь занята — не ждём, откладываем')
      const raw = await jobRow(jobId)
      assert.equal(raw.status, 'queued')
      assert.equal(raw.attempts, 0)
      assert.ok(raw.file_bytes)
      assert.equal((await cardRow(card.id)).focus_data, null)
      // Отзыв зафиксирован (в той же транзакции) — повтор закрывает задание, допуск не тот.
      await h.query(`update osp_auth.identity_links set access_grant = gen_random_uuid(), access_revoked_at = clock_timestamp(), access_revoked_reason = 'sso_access_revoked' where subject = $1`, [u.subject])
      await h.query('commit')
      await dueNow(jobId)
      const stats = await ctx.worker.tick()
      await assertForbidden({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'после отзыва')
    })

    it('отзыв допуска и вход, начатые внутри применения, ждут коммита: карточки применены законно, допуск закрывается после', async () => {
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      const card = await seedCard()
      let revoke = null
      let fired = false
      const hooked = hookedDb(async (text_) => {
        // Связь и права взяты — отзыв стартует на этом шаге и упирается в нашу совместную блокировку.
        if (!fired && /from public\.superadmins where/.test(text_)) {
          fired = true
          revoke = app.write(null, async (tx) => { await tx.mark('auth'); return grants.revokeGrantTx(tx, ISSUER, u.subject, 'org_changed') })
          await waitForLockedQuery('%identity_links%')
        }
      })
      const ctx = makeFocus({ db: hooked })
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      const stats = await ctx.worker.tick()
      assert.equal(fired, true)
      await assertApplied({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'отзыв ждал коммита')
      assert.equal((await auditOf(card.id)).actor, u.id)
      assert.ok(await revoke)
      assert.notEqual((await linkOf(u)).access_revoked_at, null, 'отзыв вступил после применения')
    })

    it('право снимается внутри применения: правка прав ждёт коммита, пакет применён законно; следующее задание — отказ', async () => {
      const u = await seedEmployee()
      const card = await seedCard()
      let revoke = null
      let fired = false
      const hooked = hookedDb(async (text_) => {
        if (!fired && /from public\.superadmins where/.test(text_)) {
          fired = true
          revoke = q(`update public.role_permissions set can_edit = false where role = $1 and section = 'counterparties'`, [u.role])
          await waitForLockedQuery('%role_permissions%')
        }
      })
      const ctx = makeFocus({ db: hooked })
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner: userOwner(u) })
      const stats = await ctx.worker.tick()
      await assertApplied({ card, jobId, stats, job: await jobOf(ctx, u, jobId) }, 'правка прав ждала коммита')
      await revoke
      await assertForbidden(await run(ctx, u, userOwner(u)), 'следующее задание')
    })

    it('удаление учётки параллельно с применением: без взаимной блокировки (40P01); задание теряется или применяется целиком, карточки согласованы', async () => {
      const u = await seedEmployee({ sso: true })
      const owner = await ssoOwner(u)
      const card = await seedCard()
      const before = await deadlocks()
      let deletion = null
      let fired = false
      const hooked = hookedDb(async (text_) => {
        // Строка задания взята (FOR UPDATE): удаление учётки каскадом упрётся в неё.
        if (!fired && /counterparty_focus_import_jobs/.test(text_) && /for update$/.test(text_.trim())) {
          fired = true
          const c = await holder()
          deletion = c.query('delete from auth.users where id = $1', [u.id])
          deletion.catch(() => {})
          await waitForLockedQuery('delete from auth.users%')
        }
      })
      const ctx = makeFocus({ db: hooked })
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)], owner })
      const stats = await ctx.worker.tick()
      await deletion
      assert.equal(fired, true)
      assert.equal(await deadlocks(), before, 'взаимной блокировки нет')
      assert.equal((await one('select count(*)::int as n from auth.users where id = $1', [u.id])).n, 0, 'учётка удалена')
      assert.equal((await jobRow(jobId)), undefined, 'задание удалено каскадом')
      const written = (await cardRow(card.id)).focus_data !== null
      assert.ok(['lost', 'deferred', 'succeeded'].includes(stats.outcomes[0]), `исход ${stats.outcomes}`)
      assert.equal(written, stats.outcomes[0] === 'succeeded', 'карточка записана только при завершённом применении')
      assert.ok(!logs.some(([, o]) => o?.code === '40P01'), 'в журнале нет взаимной блокировки')
    })
  })
})
