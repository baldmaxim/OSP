// Очередь и воркер импорта «Контур.Фокус» (этап 2, шаг C) на настоящей PostgreSQL: слепок схемы прода с мини-заготовкой базы Яндекса
// (tests/db/lib/focus-stand.mjs) и настоящими миграциями 20270330 и 20270331; служба подключается через createDb, как в osp-api.
// Проверяем обещанное планом (§4, §7 п. 3): постановка (повтор, квоты, барьер, граница выпуска, схема), захват, сверка с реестром,
// атомарное применение с блокировками и свежей проверкой барьера, гонки с «Обменом справочников» и правками реестра, перехват попытки,
// отзыв ключа, откат вместе с итогом задания, уборка. Нужны Docker, psql и зависимости сервера (npm ci --prefix server/osp-api).
// Подключение к базе — суперпользователь стенда (доверие по сети): правила по строкам не проверяются (их проверяет tests/db/counterparty-focus-db).
// Организации, ИНН (с верными контрольными цифрами), ключи и файлы вымышлены.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, skipReason, psqlAt } from '../db/lib/stand.mjs'
import { startFocusBaseStand } from '../db/lib/focus-stand.mjs'
import { COMPANY_INN, companyFields, fakeInn10, fakeOgrn13, focusBook, focusCompanyBook, num, text } from './lib/focus-xlsx-builder.mjs'
import { fileRow, parsedBook } from './lib/focus-rows.mjs'
import { FOCUS_BLOCK_PATHS } from '../../server/osp-api/src/lib/focus/focusData.js'
import { mergeRegistryPart } from '../../server/osp-api/src/lib/focus/reconcile.js'
// Имя защиты — текущее (GUARD_CAPABILITY): приём и воркер ищут в границе именно его (при повышении версии тест не отстаёт).
import { GUARD_CAPABILITY as GUARD } from '../../server/osp-api/src/lib/dbProtectedColumns.js'

const SERVER = path.join(ROOT, 'server', 'osp-api')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const depsOk = fs.existsSync(path.join(SERVER, 'node_modules', 'pg'))
const skip = skipReason() || (!depsOk && 'нет зависимостей: npm ci --prefix server/osp-api')

const IMPORT = 'counterparties_focus_import'
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const apiKey = (id) => ({ type: 'apiKey', id })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let counter = 0
// Уникальные вымышленные ИНН: каждому тесту — свои, чтобы остатки прежних тестов не влияли на сверку.
const nextInn = () => fakeInn10(String(991000000 + ++counter))

describe('очередь и воркер «Контур.Фокус» на настоящей базе', { skip, timeout: 3600000 }, () => {
  let stand
  let tmp
  let app // createDb osp-api
  let createFocusImport
  let createWriteBarrier
  let createDbFn
  let withWorkbookResource
  let runFocusParseChild
  let DB_COMMIT_UNCERTAIN
  let pgLib
  const direct = [] // прямые подключения теста (держатели блокировок)
  let barrierFile
  let capsFile
  let keyId
  let otherKeyId

  // ── Вспомогательное ───────────────────────────────────────────────────────────────────────────────
  const q = async (text_, values = []) => (await app.write(null, (tx) => tx.query(text_, values))).rows
  const one = async (text_, values = []) => (await q(text_, values))[0]
  const pin = (on = true) => (on ? fs.writeFileSync(capsFile, `${GUARD}\n`) : fs.rmSync(capsFile, { force: true }))
  const barrierOn = (on = true) => (on ? fs.writeFileSync(barrierFile, '') : fs.rmSync(barrierFile, { force: true }))
  const jobRow = (id) => one(`select j.*, j.report_date::text as report_date_text from osp_private.counterparty_focus_import_jobs j where j.id = $1`, [id])
  const cardRow = (id) => one(`select c.*, c.focus_report_date::text as report_date_text from public.counterparties c where c.id = $1`, [id])

  async function seedKey({ scopes = [IMPORT], expiresOn = null, revoked = false, source = 'portal' } = {}) {
    const id = (await one(`select gen_random_uuid() as id`)).id
    await q(`insert into osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source, expires_on, revoked_at)
      values ($1, 'Ключ теста', 'osp_test', $2, $3::text[], $4, $5::date, case when $6::boolean then now() end)`,
    [id, sha(Buffer.from(id)), scopes, source, expiresOn, revoked])
    return id
  }
  // Сотрудник — строка auth.users (внешний ключ владельца задания); способ входа — как у сессии.
  async function seedUser() {
    const id = (await one(`select gen_random_uuid() as id`)).id
    await q(`insert into auth.users (id, aud, role, email) values ($1, 'authenticated', 'authenticated', $2)`, [id, `${id}@example.invalid`])
    return id
  }
  const userOwner = (id) => ({ type: 'user', id, authSource: 'password' })
  const ssoOwner = (id, over = {}) => ({
    type: 'user', id, authSource: 'keycloak', kcIssuer: 'https://sso.example.invalid/realms/test',
    kcSubject: '5b1f0c2e-7d3a-4c58-9a46-0d2e8f6b1a01', accessGrant: '9c4e7a10-2b6d-4f83-8e15-3a7d0b9c5e22', ...over,
  })
  async function seedCard({ inn = nextInn(), kpp = null, name = 'ООО «Тест»', status = 'active', ogrn = null, deleted = false } = {}) {
    const row = await one(`insert into public.counterparties (name, inn, kpp, status, ogrn, deleted_at)
      values ($1, $2, $3, $4::public.counterparty_status, $5, case when $6::boolean then now() end) returning id`, [name, inn, kpp, status, ogrn, deleted])
    return { id: row.id, inn }
  }

  // Фокус (хранилище, воркер) на стенде. parse — подмена разбора: по умолчанию «файл» — это JSON результата разбора.
  function makeFocus({ parse, options = {}, isReadOnly, db = app, now, enabled = true } = {}) {
    const logs = []
    const log = { info: (o, m) => logs.push(['info', o, m]), warn: (o, m) => logs.push(['warn', o, m]) }
    const parseChild = parse ?? ((buf) => Promise.resolve(JSON.parse(buf.toString('utf8'))))
    const focus = createFocusImport({
      db, log, now, parseChild,
      isReadOnly: isReadOnly ?? createWriteBarrier({ file: barrierFile, intervalMs: 1000 }),
      config: { enabled, readOnlyFile: barrierFile },
      options: { store: options.store, worker: { slotWaitMs: 300, retryDelaysMs: [0, 0], applyRetryDelaysMs: [30, 30], cleanupEveryMs: 1e12, stopWaitMs: 5000, ...options.worker } },
    })
    return { focus, store: focus.store, worker: focus.worker, logs }
  }
  const book = (rows, over) => Buffer.from(JSON.stringify(parsedBook(rows, over)))
  const put = (focus, { rows, date = '2026-12-10', key = keyId, owner = apiKey(key), idem = null, name = 'Мои_контрагенты.xlsx', bytes } = {}) => {
    const buf = bytes ?? book(rows)
    return focus.enqueue({ owner, idempotencyKey: idem, fileName: name, reportDate: date, bytes: buf, sha256: sha(buf) })
  }
  const importFile = async (ctx, args) => {
    const { jobId } = await put(ctx.focus, args)
    const stats = await ctx.worker.tick()
    return { jobId, stats, job: await ctx.focus.getJob({ owner: args?.owner ?? apiKey(args?.key ?? keyId), jobId, skipsLimit: 1000 }) }
  }
  const skipsOf = (job) => job.skips.items.map((s) => `${s.row}:${s.code}`)

  // Прямое подключение: держатель блокировок («Обмен справочников», вставка дубля, отзыв ключа).
  async function holder() {
    const c = new pgLib.Client({ host: '127.0.0.1', port: stand.db.port, user: 'postgres', database: 'postgres', application_name: 'osp:internal' })
    await c.connect()
    direct.push(c)
    return c
  }
  // Ждёт, пока в базе появится ожидающая блокировку таблицы контрагентов (воркер упёрся в чужую транзакцию).
  async function waitForTableWait(timeoutMs = 10000) {
    const until = Date.now() + timeoutMs
    for (;;) {
      const r = await one(`select count(*)::int as n from pg_locks where not granted and relation = 'public.counterparties'::regclass`)
      if (r.n > 0) return
      if (Date.now() > until) throw new Error('воркер не дошёл до ожидания блокировки таблицы')
      await sleep(50)
    }
  }
  // То же для замка постановки (advisory): постановка уже стоит в очереди за держателем.
  async function waitForEnqueueWait(timeoutMs = 10000) {
    const until = Date.now() + timeoutMs
    for (;;) {
      const r = await one(`select count(*)::int as n from pg_locks where not granted and locktype = 'advisory'`)
      if (r.n > 0) return
      if (Date.now() > until) throw new Error('постановка не дошла до ожидания замка')
      await sleep(50)
    }
  }
  const expireLease = (id) => q(`update osp_private.counterparty_focus_import_jobs set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1`, [id])
  const dueNow = (id) => q(`update osp_private.counterparty_focus_import_jobs set not_before = clock_timestamp() - interval '1 second' where id = $1`, [id])

  before(async () => {
    stand = startFocusBaseStand()
    tmp = stand.tmp
    // Статус «Неактивна» (20270317): слепок схемы прода его ещё не знает, а сверка обязана находить и неактивные карточки.
    psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', '20270317_counterparty_status_inactive.sql') })
    // 20270405 — колонка focus_details (расширенные сведения обеих выгрузок), 20270410 — предел её размера 4 МиБ.
    for (const m of ['20270330_counterparty_focus', '20270331_api_keys_counterparties', '20270401_counterparty_focus_user_jobs', '20270405_counterparty_focus_details', '20270410_counterparty_focus_details_limit']) {
      psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', `${m}.sql`) })
    }
    barrierFile = path.join(tmp, 'db-readonly')
    capsFile = path.join(tmp, 'required-capabilities')
    ;({ createDb: createDbFn, DB_COMMIT_UNCERTAIN } = await import(path.join(SERVER, 'src/lib/db.js')))
    ;({ createFocusImport } = await import(path.join(SERVER, 'src/lib/focusImportWorker.js')))
    ;({ createWriteBarrier } = await import(path.join(SERVER, 'src/lib/writeBarrier.js')))
    ;({ withWorkbookResource } = await import(path.join(SERVER, 'src/lib/workbookResource.js')))
    ;({ runFocusParseChild } = await import(path.join(SERVER, 'src/lib/focus/index.js')))
    pgLib = require(path.join(SERVER, 'node_modules', 'pg'))
    app = createDbFn({ url: `postgres://postgres@127.0.0.1:${stand.db.port}/postgres`, max: 10, lockTimeoutMs: 15000 })
  })
  after(async () => {
    for (const c of direct) { try { await c.end() } catch { /* уже закрыто */ } }
    await app?.close()
    stand?.db.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })
  beforeEach(async () => {
    for (const c of direct.splice(0)) { try { await c.query('rollback'); await c.end() } catch { /* закрыто */ } }
    barrierOn(false)
    pin(true)
    await q(`delete from osp_private.counterparty_focus_import_jobs`)
    keyId = await seedKey()
    otherKeyId = await seedKey()
  })

  // ── Постановка ─────────────────────────────────────────────────────────────────────────────────────
  describe('постановка в очередь (enqueue)', () => {
    it('создаёт задание queued с файлом; getJob не отдаёт байты; чужое задание — «не найдено»', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const buf = book(rows)
      const res = await ctx.focus.enqueue({ owner: apiKey(keyId), idempotencyKey: null, fileName: 'a/b\\Мои.xlsx', reportDate: '2026-12-10', bytes: buf, sha256: sha(buf) })
      assert.equal(res.status, 'created')
      const raw = await jobRow(res.jobId)
      assert.equal(raw.status, 'queued')
      assert.equal(raw.file_name, 'Мои.xlsx', 'имя файла — безопасное, без пути')
      assert.equal(raw.file_size, buf.length)
      assert.equal(Buffer.compare(raw.file_bytes, buf), 0)
      assert.equal(raw.attempts, 0)
      assert.equal(raw.report_date_text, '2026-12-10')
      const job = await ctx.focus.getJob({ owner: apiKey(keyId), jobId: res.jobId })
      assert.equal(job.status, 'queued')
      assert.equal(job.fileName, 'Мои.xlsx')
      assert.equal(job.reportDate, '2026-12-10')
      assert.equal(job.result, null)
      assert.deepEqual(job.skips, { total: 0, items: [], nextAfter: null })
      assert.ok(!JSON.stringify(job).includes('file_bytes') && !('bytes' in job))
      assert.equal(await ctx.focus.getJob({ owner: apiKey(otherKeyId), jobId: res.jobId }), null, 'чужое задание')
      assert.equal(await ctx.focus.getJob({ owner: apiKey(keyId), jobId: '00000000-0000-4000-8000-000000000000' }), null)
      assert.equal(await ctx.focus.getJob({ owner: apiKey(keyId), jobId: 'не-uuid' }), null)
    })

    it('неверные данные: хэш не тот, пустой или слишком большой файл, дата не календарная, ключ не UUID', async () => {
      const ctx = makeFocus({ options: { store: { maxFileBytes: 100 } } })
      const ok = { owner: apiKey(keyId), idempotencyKey: null, fileName: 'a.xlsx', reportDate: '2026-12-10', bytes: Buffer.from('x'), sha256: sha(Buffer.from('x')) }
      await ctx.focus.enqueue(ok)
      const bad = async (over, why) => assert.rejects(ctx.focus.enqueue({ ...ok, ...over }), (e) => e.code === 'invalid_request' && e.why === why, why)
      await bad({ sha256: sha(Buffer.from('y')) }, 'sha256')
      await bad({ sha256: 'zz' }, 'sha256')
      await bad({ bytes: Buffer.alloc(0), sha256: sha(Buffer.alloc(0)) }, 'bytes')
      await bad({ bytes: Buffer.alloc(101), sha256: sha(Buffer.alloc(101)) }, 'bytes')
      await bad({ bytes: 'строка' }, 'bytes')
      await bad({ reportDate: '2026-02-30' }, 'report_date')
      await bad({ reportDate: '2026/12/10' }, 'report_date')
      await bad({ owner: apiKey('ключ') }, 'api_key_id')
      await bad({ idempotencyKey: '' }, 'idempotency_key')
      await bad({ idempotencyKey: 'x'.repeat(201) }, 'idempotency_key')
      await bad({ fileName: 5 }, 'file_name')
      assert.equal((await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs`)).n, 1)
    })

    it('дата отчёта не в будущем по деловому дню Europe/Moscow: граница суток', async () => {
      const at = (iso) => makeFocus({ now: () => Date.parse(iso) }).focus
      const buf = book([fileRow({ inn: nextInn() })])
      const call = (focus, reportDate) => focus.enqueue({ owner: apiKey(keyId), fileName: 'a.xlsx', reportDate, bytes: buf, sha256: sha(buf) })
      // 20:59:59 UTC 18 декабря — ещё 23:59:59 по Москве, 18-е; 19-е в будущем.
      const before = at('2026-12-18T20:59:59Z')
      await assert.rejects(call(before, '2026-12-19'), (e) => e.code === 'invalid_request' && e.why === 'report_date_future')
      assert.equal((await call(before, '2026-12-18')).status, 'created')
      // 21:00:00 UTC — уже 19-е по Москве.
      const after_ = at('2026-12-18T21:00:00Z')
      assert.equal((await call(after_, '2026-12-19')).status, 'created')
      await assert.rejects(call(after_, '2026-12-20'), (e) => e.why === 'report_date_future')
      // Дата далёкого прошлого допустима: отчёт «старее» отсеет сверка, а не приём.
      assert.equal((await call(after_, '2020-01-01')).status, 'created')
    })

    it('повтор: тот же ключ и те же данные — тот же id; другие данные (файл, дата, имя) — conflict; без ключа — отдельные задания; чужой ключ — отдельное задание', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const a = await put(ctx.focus, { rows, idem: 'повтор-1' })
      const b = await put(ctx.focus, { rows, idem: 'повтор-1' })
      assert.deepEqual([a.status, b.status], ['created', 'existing'])
      assert.equal(a.jobId, b.jobId)
      await assert.rejects(put(ctx.focus, { rows: [fileRow({ inn: nextInn() })], idem: 'повтор-1' }), (e) => e.code === 'conflict')
      await assert.rejects(put(ctx.focus, { rows, idem: 'повтор-1', date: '2026-12-09' }), (e) => e.code === 'conflict')
      await assert.rejects(put(ctx.focus, { rows, idem: 'повтор-1', name: 'другое.xlsx' }), (e) => e.code === 'conflict')
      const c = await put(ctx.focus, { rows })
      const d = await put(ctx.focus, { rows })
      assert.notEqual(c.jobId, d.jobId)
      const e = await put(ctx.focus, { rows, idem: 'повтор-1', key: otherKeyId })
      assert.equal(e.status, 'created')
      assert.notEqual(e.jobId, a.jobId)
    })

    it('повтор после завершения: итог и ключ хранятся до retain_until; потом ключ свободен', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const a = await put(ctx.focus, { rows, idem: 'срок-1' })
      await ctx.worker.tick()
      const done = await jobRow(a.jobId)
      assert.equal(done.status, 'succeeded')
      const days = (await one(`select extract(epoch from (retain_until - finished_at)) / 86400 as d from osp_private.counterparty_focus_import_jobs where id = $1`, [a.jobId])).d
      assert.ok(Math.abs(Number(days) - 30) < 0.01, `срок хранения ≈ 30 суток: ${days}`)
      const again = await put(ctx.focus, { rows, idem: 'срок-1' })
      assert.deepEqual([again.status, again.jobId], ['existing', a.jobId], 'завершённое задание отвечает прежним id')
      await q(`update osp_private.counterparty_focus_import_jobs set retain_until = clock_timestamp() - interval '1 second' where id = $1`, [a.jobId])
      const fresh = await put(ctx.focus, { rows, idem: 'срок-1' })
      assert.equal(fresh.status, 'created')
      assert.notEqual(fresh.jobId, a.jobId)
      assert.equal(await jobRow(a.jobId), undefined, 'просроченное задание с тем же ключом убрано при постановке')
    })

    it('квоты: активные задания и байты по ключу и по всей очереди; завершённые не считаются', async () => {
      const ctx = makeFocus({ options: { store: { keyActiveJobs: 2, queueActiveJobs: 3 } } })
      const mk = () => ({ rows: [fileRow({ inn: nextInn() })] })
      const a = await put(ctx.focus, mk())
      await put(ctx.focus, mk())
      await assert.rejects(put(ctx.focus, mk()), (e) => e.code === 'quota' && e.scope === 'key')
      await put(ctx.focus, { ...mk(), key: otherKeyId })
      await assert.rejects(put(ctx.focus, { ...mk(), key: otherKeyId }), (e) => e.code === 'quota' && e.scope === 'queue')
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'failed', error_code = 'x', file_bytes = null, finished_at = now(), retain_until = now() + interval '1 day' where id = $1`, [a.jobId])
      assert.equal((await put(ctx.focus, mk())).status, 'created', 'завершённое задание освободило место')
      const bytesCtx = makeFocus({ options: { store: { keyActiveJobs: 100, queueActiveJobs: 100, keyActiveBytes: 5000 } } })
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      const big = (n) => ({ bytes: Buffer.from(JSON.stringify(parsedBook([fileRow({ inn: nextInn(), fullName: 'я'.repeat(n) })]))) })
      await put(bytesCtx.focus, big(1500)) // ≈ 3 КБ в UTF-8
      await assert.rejects(put(bytesCtx.focus, big(1500)), (e) => e.code === 'quota' && e.scope === 'key')
      const queueBytes = makeFocus({ options: { store: { keyActiveJobs: 100, queueActiveJobs: 100, keyActiveBytes: 1e9, queueActiveBytes: 5000 } } })
      await assert.rejects(put(queueBytes.focus, { ...big(1500), key: otherKeyId }), (e) => e.code === 'quota' && e.scope === 'queue')
    })

    it('два параллельных enqueue на последний слот квоты: один создан, другой — quota', async () => {
      const ctx = makeFocus({ options: { store: { keyActiveJobs: 1, queueActiveJobs: 50 } } })
      for (let i = 0; i < 4; i++) {
        await q(`delete from osp_private.counterparty_focus_import_jobs`)
        const results = await Promise.allSettled([1, 2, 3].map(() => put(ctx.focus, { rows: [fileRow({ inn: nextInn() })] })))
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, `итерация ${i}`)
        assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'quota'))
        assert.equal((await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs`)).n, 1)
      }
    })

    it('параллельный повтор одного запроса с ключом: одно задание, остальные — existing', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const results = await Promise.all([1, 2, 3, 4].map(() => put(ctx.focus, { rows, idem: 'параллельно' })))
      assert.equal(new Set(results.map((r) => r.jobId)).size, 1)
      assert.deepEqual(results.map((r) => r.status).sort(), ['created', 'existing', 'existing', 'existing'])
    })

    it('ключ без права на импорт, отозванный, просроченный или удалённый — api_key_invalid; ключ со сроком «сегодня» по Москве действует', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const read = await seedKey({ scopes: ['counterparties_read'] })
      const revoked = await seedKey({ revoked: true })
      const yesterday = await seedKey({ expiresOn: (await one(`select ((now() at time zone 'Europe/Moscow')::date - 1)::text as d`)).d })
      const today = await seedKey({ expiresOn: (await one(`select (now() at time zone 'Europe/Moscow')::date::text as d`)).d })
      const deleted = await seedKey()
      await q(`update osp_private.api_keys set revoked_at = now(), deleted_at = now() where id = $1`, [deleted])
      for (const key of [read, revoked, yesterday, deleted, '00000000-0000-4000-8000-000000000001']) {
        await assert.rejects(put(ctx.focus, { rows, key }), (e) => e.code === 'api_key_invalid', key)
      }
      assert.equal((await put(ctx.focus, { rows, key: today })).status, 'created')
    })

    it('барьер записи: файл есть — отказ без записи; файл появился во время ожидания замка постановки — отказ; в кэше секунды — тоже', async () => {
      const ctx = makeFocus()
      const rows = [fileRow({ inn: nextInn() })]
      const count = async () => (await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs`)).n
      barrierOn(true)
      await assert.rejects(put(ctx.focus, { rows }), (e) => e.code === 'barrier')
      assert.equal(await count(), 0)
      barrierOn(false)
      // Замок постановки занят: enqueue ждёт, за это время появляется файл-переключатель.
      const h = await holder()
      await h.query('begin')
      await h.query(`select pg_advisory_xact_lock(hashtextextended('osp:counterparty-focus-import:enqueue', 0))`)
      const waiting = put(ctx.focus, { rows })
      // Обработчик — сразу: отказ может прийти раньше ответа на commit держателя. Без обработчика node:test засчитал бы провал, а тело
      // теста доигрывало бы параллельно следующим и включало барьер посреди чужого теста.
      waiting.catch(() => {})
      await waitForEnqueueWait()
      barrierOn(true)
      await h.query('commit')
      await assert.rejects(waiting, (e) => e.code === 'barrier')
      assert.equal(await count(), 0)
      barrierOn(false)
      // Файл создан сразу после записи задания, до COMMIT, а кэш барьера ещё «чистый»: откат.
      const stale = () => false
      assert.equal((await put(makeFocus({ isReadOnly: stale }).focus, { rows })).status, 'created', 'контроль: без свежей проверки запись прошла бы')
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      const hooked = hookedDb((text_) => { if (/insert into osp_private\.counterparty_focus_import_jobs/i.test(text_)) barrierOn(true) })
      const ctx2 = makeFocus({ db: hooked, isReadOnly: createWriteBarrier({ file: barrierFile, intervalMs: 1000 }) })
      await assert.rejects(put(ctx2.focus, { rows }), (e) => e.code === 'barrier')
      assert.equal(await count(), 0, 'задание откатилось вместе с барьером')
    })

    it('флаг выключен и граница не закреплена — disabled с причиной; закрепили — работает без перезапуска', async () => {
      const rows = [fileRow({ inn: nextInn() })]
      const off = makeFocus({ enabled: false })
      await assert.rejects(put(off.focus, { rows }), (e) => e.code === 'disabled' && e.reason === 'flag_off')
      const ctx = makeFocus()
      pin(false)
      await assert.rejects(put(ctx.focus, { rows }), (e) => e.code === 'disabled' && e.reason === 'missing')
      fs.writeFileSync(capsFile, 'other-capability\n')
      await assert.rejects(put(ctx.focus, { rows }), (e) => e.code === 'disabled' && e.reason === 'not_pinned')
      fs.writeFileSync(capsFile, 'мусор\n')
      await assert.rejects(put(ctx.focus, { rows }), (e) => e.code === 'disabled' && e.reason === 'corrupt')
      pin(true)
      assert.equal((await put(ctx.focus, { rows })).status, 'created')
      assert.equal((await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs`)).n, 1)
    })

    it('потеря подтверждения COMMIT: с ключом повтора исход читается по ключу, без ключа — commit_uncertain', async () => {
      const lossy = { ...app, write: async (who, fn, opts) => { await app.write(who, fn, opts); throw Object.assign(new Error('ack lost'), { code: DB_COMMIT_UNCERTAIN }) } }
      const ctx = makeFocus({ db: lossy })
      const rows = [fileRow({ inn: nextInn() })]
      const withKey = await put(ctx.focus, { rows, idem: 'потеря-1' })
      assert.equal((await jobRow(withKey.jobId)).idempotency_key, 'потеря-1')
      await assert.rejects(put(ctx.focus, { rows }), (e) => e.code === 'commit_uncertain')
      assert.equal((await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs`)).n, 2, 'запись состоялась')
    })
  })

  // ── Владельцы заданий: ключ API и сотрудник (миграция 20270401) ───────────────────────────────────────────
  describe('владельцы заданий: ключ API и сотрудник', () => {
    let userA
    let userB
    beforeEach(async () => {
      userA = await seedUser()
      userB = await seedUser()
    })
    const mk = () => ({ rows: [fileRow({ inn: nextInn() })] })
    const countAudit = async () => (await one(`select count(*)::int as n from osp_private.data_audit_log where table_name = 'counterparties'`)).n
    const countJobs = async (where = 'true', values = []) => (await one(`select count(*)::int as n from osp_private.counterparty_focus_import_jobs where ${where}`, values)).n

    it('задание сотрудника ставится, читается и находится по ключу повтора только своим владельцем; поля владельца записаны', async () => {
      const ctx = makeFocus()
      const a = await put(ctx.focus, { ...mk(), owner: userOwner(userA), idem: 'мой-запрос' })
      assert.equal(a.status, 'created')
      const raw = await jobRow(a.jobId)
      assert.deepEqual([raw.api_key_id, raw.user_id, raw.owner_auth_source, raw.owner_kc_issuer, raw.owner_kc_subject, raw.owner_access_grant],
        [null, userA, 'password', null, null, null])
      assert.equal(raw.status, 'queued')
      assert.equal((await ctx.focus.getJob({ owner: userOwner(userA), jobId: a.jobId })).status, 'queued')
      // Чужие владельцы: другой сотрудник, ключ API и сотрудник с тем же id, но ключом API, — «не найдено».
      for (const other of [userOwner(userB), apiKey(keyId), apiKey(userA)]) {
        assert.equal(await ctx.focus.getJob({ owner: other, jobId: a.jobId }), null, JSON.stringify(other))
        assert.equal(await ctx.store.findJobByKey({ owner: other, idempotencyKey: 'мой-запрос' }), null, JSON.stringify(other))
      }
      assert.deepEqual(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'мой-запрос' }), { jobId: a.jobId, status: 'queued' })
      assert.equal(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'другой-ключ' }), null)
      assert.equal(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: '' }), null)
      assert.equal(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'я'.repeat(201) }), null)
      // Вход через СУ-10: издатель, субъект и допуск при постановке хранятся в задании и отдаются захватом.
      const sso = ssoOwner(userB)
      const b = await put(ctx.focus, { ...mk(), owner: sso, idem: 'через-су10' })
      const rawB = await jobRow(b.jobId)
      assert.deepEqual([rawB.user_id, rawB.owner_auth_source, rawB.owner_kc_issuer, rawB.owner_kc_subject, rawB.owner_access_grant],
        [userB, 'keycloak', sso.kcIssuer, sso.kcSubject, sso.accessGrant])
      assert.equal((await ctx.focus.getJob({ owner: userOwner(userB), jobId: b.jobId })).status, 'queued', 'читает владелец по id, а не по способу входа')
      // Задание ключа API читается только ключом; захват отдаёт владельца в виде, который принимает хранилище.
      const k = await put(ctx.focus, { ...mk(), idem: 'ключ-1' })
      assert.equal(await ctx.focus.getJob({ owner: userOwner(userA), jobId: k.jobId }), null)
      const claimed = []
      for (let i = 0; i < 3; i++) claimed.push(await ctx.store.claim())
      const byId = new Map(claimed.map((j) => [j.id, j.owner]))
      assert.deepEqual(byId.get(a.jobId), { type: 'user', id: userA, authSource: 'password', kcIssuer: null, kcSubject: null, accessGrant: null })
      assert.deepEqual(byId.get(b.jobId), sso)
      assert.deepEqual(byId.get(k.jobId), apiKey(keyId))
    })

    it('повтор сотрудника — до квот и только в пределах его же id; ключ повтора не конфликтует между сотрудниками и с ключом API', async () => {
      const ctx = makeFocus({ options: { store: { keyActiveJobs: 1, queueActiveJobs: 10 } } })
      const rows = [fileRow({ inn: nextInn() })]
      const a = await put(ctx.focus, { rows, owner: userOwner(userA), idem: 'общий-ключ' })
      assert.equal(a.status, 'created')
      // Квота сотрудника исчерпана, но повтор того же запроса отвечает прежним заданием, а не квотой.
      const again = await put(ctx.focus, { rows, owner: userOwner(userA), idem: 'общий-ключ' })
      assert.deepEqual([again.status, again.jobId], ['existing', a.jobId])
      await assert.rejects(put(ctx.focus, { ...mk(), owner: userOwner(userA), idem: 'новый-ключ' }), (e) => e.code === 'quota' && e.scope === 'user')
      await assert.rejects(put(ctx.focus, { rows: mk().rows, owner: userOwner(userA), idem: 'общий-ключ' }), (e) => e.code === 'conflict', 'другие данные с тем же ключом')
      // Тот же ключ у другого сотрудника и у ключа API — отдельные задания; у каждого свой повтор и свой конфликт.
      const b = await put(ctx.focus, { rows, owner: ssoOwner(userB), idem: 'общий-ключ' })
      const k = await put(ctx.focus, { rows, idem: 'общий-ключ' })
      assert.deepEqual([b.status, k.status], ['created', 'created'])
      assert.equal(new Set([a.jobId, b.jobId, k.jobId]).size, 3)
      assert.deepEqual([(await put(ctx.focus, { rows, owner: ssoOwner(userB), idem: 'общий-ключ' })).jobId, (await put(ctx.focus, { rows, idem: 'общий-ключ' })).jobId], [b.jobId, k.jobId])
      await assert.rejects(put(ctx.focus, { rows: mk().rows, idem: 'общий-ключ' }), (e) => e.code === 'conflict')
      assert.equal(await countJobs(), 3)
      // Один и тот же сотрудник при другом способе входа остаётся тем же владельцем: повтор находит его задание.
      const viaSso = await put(ctx.focus, { rows, owner: ssoOwner(userA), idem: 'общий-ключ' })
      assert.deepEqual([viaSso.status, viaSso.jobId], ['existing', a.jobId])
    })

    it('квоты: сотрудник — те же значения, что ключ (3 задания, 60 МиБ); общие квоты очереди — на оба типа владельцев вместе', async () => {
      const dflt = makeFocus().store.options
      assert.deepEqual([dflt.keyActiveJobs, dflt.keyActiveBytes], [3, 60 * 1024 * 1024], 'сотруднику — те же значения, что ключу')
      const ctx = makeFocus({ options: { store: { keyActiveJobs: 2, queueActiveJobs: 4 } } })
      await put(ctx.focus, { ...mk(), owner: userOwner(userA) })
      await put(ctx.focus, { ...mk(), owner: userOwner(userA) })
      await assert.rejects(put(ctx.focus, { ...mk(), owner: userOwner(userA) }), (e) => e.code === 'quota' && e.scope === 'user')
      await put(ctx.focus, { ...mk() })
      await put(ctx.focus, { ...mk() })
      await assert.rejects(put(ctx.focus, { ...mk() }), (e) => e.code === 'quota' && e.scope === 'key')
      // Очередь: два задания сотрудника и два ключа API заполнили её; другому сотруднику и другому ключу места нет.
      await assert.rejects(put(ctx.focus, { ...mk(), owner: ssoOwner(userB) }), (e) => e.code === 'quota' && e.scope === 'queue')
      await assert.rejects(put(ctx.focus, { ...mk(), key: otherKeyId }), (e) => e.code === 'quota' && e.scope === 'queue')
      // Завершённое место освобождает; байты считаются и у сотрудника.
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'failed', error_code = 'x', file_bytes = null, finished_at = now(), retain_until = now() + interval '1 day' where user_id = $1`, [userA])
      assert.equal((await put(ctx.focus, { ...mk(), owner: ssoOwner(userB) })).status, 'created')
      const bytesCtx = makeFocus({ options: { store: { keyActiveJobs: 100, queueActiveJobs: 100, keyActiveBytes: 5000 } } })
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      const big = (n) => ({ bytes: Buffer.from(JSON.stringify(parsedBook([fileRow({ inn: nextInn(), fullName: 'я'.repeat(n) })]))) })
      await put(bytesCtx.focus, { ...big(1500), owner: userOwner(userA) }) // ≈ 3 КБ в UTF-8
      await assert.rejects(put(bytesCtx.focus, { ...big(1500), owner: userOwner(userA) }), (e) => e.code === 'quota' && e.scope === 'user')
      assert.equal((await put(bytesCtx.focus, { ...big(1500), owner: userOwner(userB) })).status, 'created', 'квота байтов — на сотрудника')
    })

    it('владелец проверяется до постановки: учётки нет — user_invalid без записи; неверная форма владельца — invalid_request с названием поля', async () => {
      const ctx = makeFocus()
      const ghost = (await one(`select gen_random_uuid() as id`)).id
      await assert.rejects(put(ctx.focus, { ...mk(), owner: userOwner(ghost) }), (e) => e.code === 'user_invalid')
      assert.equal(await countJobs(), 0)
      // onRead: форма негодна и для чтения (тип и id); иначе чтению хватает { type, id }, а поля входа не проверяются и игнорируются.
      const bad = async (owner, why, { onRead = false } = {}) => {
        const buf = book(mk().rows)
        await assert.rejects(ctx.focus.enqueue({ owner, fileName: 'a.xlsx', reportDate: '2026-12-10', bytes: buf, sha256: sha(buf) }), (e) => e.code === 'invalid_request' && e.why === why, why)
        if (onRead) {
          await assert.rejects(ctx.focus.getJob({ owner, jobId: ghost }), (e) => e.code === 'invalid_request' && e.why === why, `getJob: ${why}`)
          await assert.rejects(ctx.store.findJobByKey({ owner, idempotencyKey: 'к' }), (e) => e.code === 'invalid_request' && e.why === why, `findJobByKey: ${why}`)
        } else {
          assert.equal(await ctx.focus.getJob({ owner, jobId: ghost }), null, `getJob: ${why}`)
          assert.equal(await ctx.store.findJobByKey({ owner, idempotencyKey: 'к' }), null, `findJobByKey: ${why}`)
        }
      }
      await bad(undefined, 'owner', { onRead: true })
      await bad(null, 'owner', { onRead: true })
      await bad({ type: 'service', id: userA }, 'owner', { onRead: true })
      await bad({ type: 'apiKey', id: 'не-uuid' }, 'api_key_id', { onRead: true })
      await bad({ type: 'user', id: 'не-uuid', authSource: 'password' }, 'user_id', { onRead: true })
      await bad({ type: 'user', id: userA }, 'owner_auth_source')
      await bad({ type: 'user', id: userA, authSource: 'sso' }, 'owner_auth_source')
      await bad(ssoOwner(userA, { kcIssuer: '' }), 'owner_kc_issuer')
      await bad(ssoOwner(userA, { kcSubject: 'не-uuid' }), 'owner_kc_subject')
      await bad(ssoOwner(userA, { accessGrant: undefined }), 'owner_access_grant')
      await bad({ ...userOwner(userA), kcSubject: '5b1f0c2e-7d3a-4c58-9a46-0d2e8f6b1a01' }, 'owner_fields')
      assert.equal(await countJobs(), 0)
    })

    it('срок хранения проверяется в самом запросе: getJob и findJobByKey не видят завершённое задание после retain_until, пока уборка его не удалила', async () => {
      const ctx = makeFocus()
      const owners = [userOwner(userA), apiKey(keyId)]
      for (const [i, owner] of owners.entries()) {
        const idem = `срок-${i}`
        const { jobId } = await put(ctx.focus, { ...mk(), owner, idem })
        await ctx.worker.tick()
        assert.ok(['succeeded', 'failed'].includes((await jobRow(jobId)).status))
        assert.ok(await ctx.focus.getJob({ owner, jobId }))
        assert.deepEqual((await ctx.store.findJobByKey({ owner, idempotencyKey: idem })).jobId, jobId)
        await q(`update osp_private.counterparty_focus_import_jobs set retain_until = clock_timestamp() - interval '1 second' where id = $1`, [jobId])
        assert.equal(await ctx.focus.getJob({ owner, jobId }), null, 'срок вышел — «не найдено»')
        assert.equal(await ctx.store.findJobByKey({ owner, idempotencyKey: idem }), null)
        assert.ok(await jobRow(jobId), 'строку фоновая уборка ещё не убрала: проверка не зависит от неё')
      }
    })

    it('findJobByKey работает при выключенном приёме и незакреплённой границе: постановка — нет', async () => {
      const ctx = makeFocus()
      const { jobId } = await put(ctx.focus, { ...mk(), owner: userOwner(userA), idem: 'потеря-ответа' })
      pin(false)
      await assert.rejects(put(ctx.focus, { ...mk(), owner: userOwner(userA) }), (e) => e.code === 'disabled')
      assert.deepEqual(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'потеря-ответа' }), { jobId, status: 'queued' })
      assert.equal((await ctx.focus.getJob({ owner: userOwner(userA), jobId })).id, jobId)
      const off = makeFocus({ enabled: false })
      assert.equal((await off.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'потеря-ответа' })).jobId, jobId)
    })

    it('потеря подтверждения COMMIT: задание сотрудника с ключом повтора находится по владельцу и ключу, без ключа — commit_uncertain', async () => {
      const lossy = { ...app, write: async (who, fn, opts) => { await app.write(who, fn, opts); throw Object.assign(new Error('ack lost'), { code: DB_COMMIT_UNCERTAIN }) } }
      const ctx = makeFocus({ db: lossy })
      // Чужие владельцы с тем же ключом повтора и тем же отпечатком (те же байты, дата и имя): восстановление обязано вернуть своё задание.
      const buf = book(mk().rows)
      const foreign = [await put(makeFocus().focus, { bytes: buf, owner: userOwner(userB), idem: 'коммит-1' }), await put(makeFocus().focus, { bytes: buf, idem: 'коммит-1' })]
      const withKey = await put(ctx.focus, { bytes: buf, owner: userOwner(userA), idem: 'коммит-1' })
      assert.equal(withKey.status, 'created')
      assert.ok(!foreign.some((f) => f.jobId === withKey.jobId), 'свой jobId, а не чужой с тем же ключом и отпечатком')
      assert.equal((await jobRow(withKey.jobId)).user_id, userA)
      assert.deepEqual(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'коммит-1' }), { jobId: withKey.jobId, status: 'queued' })
      await assert.rejects(put(ctx.focus, { ...mk(), owner: userOwner(userA) }), (e) => e.code === 'commit_uncertain')
    })

    it('чтение по краткому владельцу { type, id }: задание входа СУ-10 читается и находится без издателя, субъекта и допуска; чужой id — «не найдено»', async () => {
      const ctx = makeFocus()
      const sso = ssoOwner(userA)
      const a = await put(ctx.focus, { ...mk(), owner: sso, idem: 'краткая-форма' })
      const pw = await put(ctx.focus, { ...mk(), owner: userOwner(userB), idem: 'краткая-форма' })
      const k = await put(ctx.focus, { ...mk(), idem: 'краткая-форма' })
      const short = (type, id) => ({ type, id })
      for (const [owner, job] of [[short('user', userA), a], [short('user', userB), pw], [short('apiKey', keyId), k], [sso, a]]) {
        assert.equal((await ctx.focus.getJob({ owner, jobId: job.jobId })).id, job.jobId, JSON.stringify(owner))
        assert.deepEqual(await ctx.store.findJobByKey({ owner, idempotencyKey: 'краткая-форма' }), { jobId: job.jobId, status: 'queued' }, JSON.stringify(owner))
      }
      // Чужой id (и тот же id другого типа) — «не найдено»; лишние поля не расширяют доступ.
      assert.equal(await ctx.focus.getJob({ owner: short('user', userB), jobId: a.jobId }), null)
      assert.equal(await ctx.focus.getJob({ owner: short('apiKey', userA), jobId: a.jobId }), null)
      assert.equal(await ctx.store.findJobByKey({ owner: { ...short('user', userB), kcSubject: sso.kcSubject, accessGrant: sso.accessGrant }, idempotencyKey: 'краткая-форма' }).then((r) => r.jobId), pw.jobId)
    })

    it('взаимная блокировка (40P01) при постановке и применении — штатный busy: постановка отвечает busy и ничего не оставляет, применение повторяется без траты попытки', async () => {
      const deadlockOnce = (match) => {
        let fired = false
        return (text_) => { if (!fired && match.test(text_)) { fired = true; throw Object.assign(new Error('deadlock detected'), { code: '40P01' }) } }
      }
      const enq = makeFocus({ db: hookedDb(deadlockOnce(/insert into osp_private\.counterparty_focus_import_jobs/i)) })
      await assert.rejects(put(enq.focus, { ...mk(), owner: userOwner(userA) }), (e) => e.code === 'busy')
      assert.equal(await countJobs(), 0, 'транзакция откатилась: задания нет')
      assert.equal((await put(enq.focus, { ...mk(), owner: userOwner(userA) })).status, 'created', 'повтор проходит')
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      // Применение (задание ключа API): взаимная блокировка на записи карточек — повтор в процессе, попытка одна.
      const card = await seedCard()
      const apply = makeFocus({ db: hookedDb(deadlockOnce(/for no key update nowait/i)) })
      const { jobId, stats } = await importFile(apply, { rows: [fileRow({ inn: card.inn })] })
      assert.deepEqual(stats.outcomes, ['succeeded'])
      assert.equal((await jobRow(jobId)).attempts, 1)
      assert.ok((await cardRow(card.id)).focus_data)
    })

    it('таблица заданий: «ровно один владелец» и согласованность способа входа проверяет сама база', async () => {
      const raw = (cols) => {
        const base = { report_date: '2026-12-10', file_name: 'a.xlsx', file_sha256: 'a'.repeat(64), file_size: 1, file_bytes: Buffer.from('x'), ...cols }
        const names = Object.keys(base)
        return q(`insert into osp_private.counterparty_focus_import_jobs (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, names.map((n) => base[n]))
      }
      const refused = (cols, what) => assert.rejects(raw(cols), (e) => e.code === '23514', what)
      const sso = ssoOwner(userA)
      const kc = { owner_auth_source: 'keycloak', owner_kc_issuer: sso.kcIssuer, owner_kc_subject: sso.kcSubject, owner_access_grant: sso.accessGrant }
      await refused({}, 'ни одного владельца')
      await refused({ api_key_id: keyId, user_id: userA, owner_auth_source: 'password' }, 'оба владельца')
      await refused({ user_id: userA }, 'сотрудник без способа входа')
      await refused({ user_id: userA, owner_auth_source: 'sso' }, 'неизвестный способ входа')
      await refused({ user_id: userA, owner_auth_source: 'password', owner_kc_issuer: sso.kcIssuer }, 'password со связью СУ-10')
      await refused({ user_id: userA, owner_auth_source: 'password', owner_access_grant: sso.accessGrant }, 'password с допуском')
      await refused({ user_id: userA, ...kc, owner_access_grant: null }, 'keycloak без допуска')
      await refused({ user_id: userA, ...kc, owner_kc_subject: null }, 'keycloak без субъекта')
      await refused({ user_id: userA, ...kc, owner_kc_issuer: null }, 'keycloak без издателя')
      await refused({ user_id: userA, ...kc, owner_kc_issuer: '' }, 'keycloak с пустым издателем')
      await refused({ api_key_id: keyId, owner_auth_source: 'password' }, 'ключ API со способом входа')
      await refused({ api_key_id: keyId, owner_kc_issuer: sso.kcIssuer }, 'ключ API с издателем')
      assert.equal(await countJobs(), 0, 'ни одна смешанная строка не записана')
      for (const cols of [{ api_key_id: keyId }, { user_id: userA, owner_auth_source: 'password' }, { user_id: userA, ...kc }]) await raw(cols)
      assert.equal(await countJobs(), 3)
      // Внешний ключ: несуществующая учётка не может владеть заданием.
      await assert.rejects(raw({ user_id: (await one(`select gen_random_uuid() as id`)).id, owner_auth_source: 'password' }), (e) => e.code === '23503')
    })

    it('уникальность ключа повтора — отдельно у каждого типа владельца; у одного сотрудника дубль отклоняется базой', async () => {
      const raw = (cols) => {
        const base = { report_date: '2026-12-10', file_name: 'a.xlsx', file_sha256: 'a'.repeat(64), file_size: 1, file_bytes: Buffer.from('x'), idempotency_key: 'один', request_fingerprint: 'f', ...cols }
        const names = Object.keys(base)
        return q(`insert into osp_private.counterparty_focus_import_jobs (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map((n) => base[n]))
      }
      await raw({ user_id: userA, owner_auth_source: 'password' })
      await raw({ user_id: userB, owner_auth_source: 'password' })
      await raw({ api_key_id: keyId })
      await raw({ api_key_id: otherKeyId })
      await assert.rejects(raw({ user_id: userA, owner_auth_source: 'password' }), (e) => e.code === '23505' && /user_idem_idx/.test(e.constraint ?? e.message))
      await assert.rejects(raw({ api_key_id: keyId }), (e) => e.code === '23505' && /idem_idx/.test(e.constraint ?? e.message))
      assert.equal(await countJobs(), 4)
    })

    it('удаление учётки: задания сотрудника уходят каскадом, задания ключей API целы; воркер, чьё задание исчезло, получает «захват потерян»', async () => {
      const ctx = makeFocus()
      const queued = await put(ctx.focus, { ...mk(), owner: userOwner(userA), idem: 'в-очереди' })
      const other = await put(ctx.focus, { ...mk(), owner: userOwner(userB) })
      const byKey = await put(ctx.focus, { ...mk() })
      await q(`delete from auth.users where id = $1`, [userA])
      assert.equal(await jobRow(queued.jobId), undefined, 'задание удалённой учётки убрано вместе с файлом')
      assert.equal(await ctx.store.findJobByKey({ owner: userOwner(userA), idempotencyKey: 'в-очереди' }), null)
      assert.ok(await jobRow(other.jobId) && await jobRow(byKey.jobId))
      // Учётку удалили, пока задание выполнялось (после захвата, до применения): применение — штатный lease_lost, записи нет, воркер не падает.
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      const second = await seedUser()
      const rows = mk().rows
      const running = await put(ctx.focus, { rows, owner: userOwner(second) })
      const claimed = await ctx.store.claim()
      assert.equal(claimed.id, running.jobId)
      await q(`delete from auth.users where id = $1`, [second])
      await assert.rejects(ctx.store.apply(claimed, parsedBook(rows)), (e) => e.code === 'lease_lost')
      assert.equal(await jobRow(running.jobId), undefined)
      // То же через воркер: разбор в процессе, учётка удалена до применения — исход «lost», без исключения.
      const third = await seedUser()
      const gate = (() => { let release; const wait = new Promise((r) => { release = r }); return { wait, release } })()
      const slow = makeFocus({ parse: async (buf) => { await gate.wait; return JSON.parse(buf.toString('utf8')) } })
      await put(slow.focus, { rows, owner: userOwner(third) })
      const tick = slow.worker.tick()
      for (let i = 0; i < 200 && !(await one(`select 1 as x from osp_private.counterparty_focus_import_jobs where user_id = $1 and status = 'running'`, [third])); i++) await sleep(25)
      await q(`delete from auth.users where id = $1`, [third])
      gate.release()
      assert.deepEqual((await tick).outcomes, ['lost'])
    })

    it('задание сотрудника без права в apply: отказ actor_forbidden, файл очищен, карточки и журнал не тронуты; итог читает владелец (права, допуск СУ-10 и порядок блокировок — tests/osp-api/focus-import-actor.test.mjs)', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const auditBefore = await countAudit()
      const { jobId, stats, job } = await importFile(ctx, { rows: [fileRow({ inn: card.inn })], owner: userOwner(userA) })
      assert.deepEqual(stats.outcomes, ['failed'])
      assert.equal(job.status, 'failed')
      assert.equal(job.errorCode, 'actor_forbidden', 'у учётки нет строки ролей и права «Контрагенты»')
      assert.equal(job.result, null)
      const raw = await jobRow(jobId)
      assert.equal(raw.file_bytes, null, 'файл очищен')
      assert.equal(raw.lease_token, null)
      assert.ok(raw.retain_until > raw.finished_at)
      assert.equal((await cardRow(card.id)).focus_data, null, 'карточка не записана')
      assert.equal(await countAudit(), auditBefore, 'в журнале базы записей о карточках нет')
      assert.equal(await ctx.focus.getJob({ owner: apiKey(keyId), jobId }), null, 'чужой ключ итога не видит')
    })

    it('задание ключа API в apply — как прежде: succeeded, служебная операция без автора; соседнее задание сотрудника без права закрывается отказом, не мешая ему', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const user = await put(ctx.focus, { ...mk(), owner: userOwner(userA) })
      const key = await put(ctx.focus, { rows: [fileRow({ inn: card.inn })] })
      assert.deepEqual((await ctx.worker.tick()).outcomes.slice().sort(), ['failed', 'succeeded'], 'такт разбирает очередь до конца: оба задания')
      assert.equal((await jobRow(user.jobId)).error_code, 'actor_forbidden')
      assert.equal((await jobRow(key.jobId)).status, 'succeeded')
      assert.ok((await cardRow(card.id)).focus_data)
      const audit = (await q(`select actor, actor_name from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [card.id]))[0]
      assert.equal(audit.actor, null, 'ключ API пишет служебной операцией: автора нет')
      assert.match(audit.actor_name, /служебная операция/)
    })
  })

  // ── Захват, сверка и применение ───────────────────────────────────────────────────────────────────────
  describe('воркер: захват, сверка с реестром и атомарное применение', () => {
    const fr = (inn, over = {}) => fileRow({ inn, innRaw: inn, ...over })
    const waitFor = async (cond, what, timeoutMs = 10000) => {
      const until = Date.now() + timeoutMs
      while (!(await cond())) {
        if (Date.now() > until) throw new Error(`не дождались: ${what}`)
        await sleep(25)
      }
    }
    // Разбор, который отдаёт результат только по команде теста.
    function gatedParse() {
      const calls = []
      const parse = (buf, opts) => new Promise((resolve) => { calls.push({ buf, opts, resolve }) })
      return { parse, calls, ready: (n = 1) => waitFor(() => calls.length >= n, 'вызов разбора') }
    }
    const parsedOf = (buf) => JSON.parse(buf.toString('utf8'))

    it('успех: карточки active, inactive и blacklist обновлены целиком; удалённая и неизвестная — card_not_found; статус и ИНН не тронуты; итог и очистка файла', async () => {
      const ctx = makeFocus()
      const a = await seedCard({ kpp: '770101001', name: 'ООО «Альфа»' })
      const b = await seedCard({ status: 'inactive' })
      const c = await seedCard({ status: 'blacklist' })
      const d = await seedCard({ deleted: true })
      const e = await seedCard()
      const ogrn = fakeOgrn13(`1990${String(counter).padStart(8, '0')}`)
      const rows = [
        fr(a.inn, { row: 2, kpp: '770101001', ogrn, fullName: 'Общество «Альфа»' }), fr(b.inn, { row: 3 }), fr(c.inn, { row: 4 }),
        fr(d.inn, { row: 5 }), fr(nextInn(), { row: 6 }),
      ]
      const { jobId, stats, job } = await importFile(ctx, { rows })
      assert.deepEqual(stats.outcomes, ['succeeded'])
      assert.equal(job.status, 'succeeded')
      assert.deepEqual(job.result, { v: 1, sheet: 'Список организаций', rows: 5, updated: 3, unchanged: 0, skipped: 2, codes: { card_not_found: 2 }, skipsTruncated: false, missingOptional: [] })
      assert.deepEqual(job.skips.items, [{ row: 5, code: 'card_not_found', field: 'inn' }, { row: 6, code: 'card_not_found', field: 'inn' }])
      assert.equal(job.attempts, 1)
      const raw = await jobRow(jobId)
      assert.equal(raw.file_bytes, null, 'файл очищен')
      assert.equal(raw.lease_token, null)
      assert.ok(raw.retain_until > raw.finished_at)
      for (const [card, status] of [[a, 'active'], [b, 'inactive'], [c, 'blacklist']]) {
        const row = await cardRow(card.id)
        assert.equal(row.status, status, 'внутренний статус не меняется')
        assert.equal(row.inn, card.inn)
        assert.equal(row.report_date_text, '2026-12-10')
        assert.ok(row.focus_imported_at)
        assert.equal(row.focus_data.source.jobId, jobId)
        assert.equal(row.focus_data.source.fileName, 'Мои_контрагенты.xlsx')
        assert.deepEqual(Object.keys(row.focus_data).sort(), ['arbitration', 'checks', 'company', 'enforcement', 'finance', 'source'])
      }
      const rowA = await cardRow(a.id)
      assert.equal(rowA.ogrn, ogrn)
      assert.equal(rowA.full_name, 'Общество «Альфа»')
      assert.equal(rowA.kpp, '770101001')
      assert.equal(rowA.name, 'ООО «Альфа»')
      for (const untouched of [d, e]) assert.equal((await cardRow(untouched.id)).focus_data, null)
      // Журнал базы: запись об импорте есть, значений Фокуса в ней нет — только имена скрытых столбцов (миграция 20270330).
      const audit = (await q(`select changes::text as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [a.id]))[0]
      assert.ok(audit.t.includes('_hidden_columns'))
      assert.ok(!audit.t.includes('Общество «Альфа»') && !audit.t.includes(ogrn) && !audit.t.includes('Строительство'))
      // Миграция 20270401: запись о каждой записанной карточке называет задание (параметр транзакции osp.focus_import_job), рядом с именами столбцов.
      for (const card of [a, b, c]) {
        const changes = JSON.parse((await q(`select changes::text as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [card.id]))[0].t)
        assert.equal(changes._focus_import_job, jobId)
        for (const name of ['focus_data', 'focus_imported_at', 'focus_report_date']) assert.ok(changes._hidden_columns.includes(name), `${name} назван среди скрытых столбцов`)
      }
      // Параметр действует только внутри транзакции применения: правка карточки после него в журнале задания не называет.
      await q(`update public.counterparties set notes = 'правка после импорта' where id = $1`, [a.id])
      const later = JSON.parse((await q(`select changes::text as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [a.id]))[0].t)
      assert.equal(later._focus_import_job, undefined)
      assert.ok(later.notes)
    })

    it('пакетный UPDATE не содержит inn и kpp в SET (иначе триггер инвалидации обнулил бы записанный отчёт); пишутся ровно пять столбцов', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const card = await seedCard({ kpp: '770101001' })
      await importFile(ctx, { rows: [fr(card.inn, { row: 2, kpp: '770101001' })] })
      const update = texts.find((t) => /^\s*update public\.counterparties/i.test(t))
      assert.ok(update, 'UPDATE карточек выполнен')
      const set = update.slice(update.search(/\bset\b/i) + 3, update.search(/\bfrom\b/i))
      const columns = set.split(',').map((part) => part.split('=')[0].trim()).sort()
      assert.deepEqual(columns, ['focus_data', 'focus_imported_at', 'focus_report_date', 'full_name', 'ogrn'])
      assert.doesNotMatch(set, /\b(inn|kpp)\b/)
      assert.ok((await cardRow(card.id)).focus_data, 'запись осталась: триггер инвалидации не сработал')
    })

    it('дубли ИНН: в файле — обе строки пропущены; в реестре — две карточки с точным ИНН; остальные строки файла обновляются', async () => {
      const ctx = makeFocus()
      const dupFile = nextInn()
      const dupCard = nextInn()
      const fileCard = await seedCard({ inn: dupFile })
      const c1 = await seedCard({ inn: dupCard })
      const c2 = await seedCard({ inn: dupCard })
      const good = await seedCard()
      const rows = [fr(dupFile, { row: 2 }), fr(dupCard, { row: 3 }), fr(dupFile, { row: 4 }), fr(good.inn, { row: 5 })]
      const { job } = await importFile(ctx, { rows })
      assert.deepEqual(skipsOf(job), ['2:inn_duplicate', '3:card_ambiguous', '4:inn_duplicate'])
      assert.equal(job.result.updated, 1)
      assert.equal(job.result.skipped, 3)
      for (const card of [fileCard, c1, c2]) assert.equal((await cardRow(card.id)).focus_data, null)
      assert.ok((await cardRow(good.id)).focus_data)
    })

    it('пара чистого и исторического ИНН и только исторические формы (потерян ноль, КПП через «/», несколько ИНН в ячейке): запись не идёт', async () => {
      const ctx = makeFocus()
      const pairInn = nextInn()
      const clean = await seedCard({ inn: pairInn })
      const hist = await seedCard({ inn: `${pairInn}/770101001` })
      const zeroInn = fakeInn10(`02${String(++counter).padStart(7, '0')}`)
      const lostZero = await seedCard({ inn: zeroInn.slice(1) })
      const withKpp = nextInn()
      const kppCard = await seedCard({ inn: `${withKpp}/770101001` })
      const m1 = nextInn()
      const m2 = nextInn()
      const multi = await seedCard({ inn: `${m1}, ${m2}` })
      const spaced = nextInn()
      const spacedCard = await seedCard({ inn: ` ${spaced.slice(0, 3)}\u00a0${spaced.slice(3, 6)} ${spaced.slice(6)} ` })
      const rows = [fr(pairInn, { row: 2 }), fr(zeroInn, { row: 3 }), fr(withKpp, { row: 4 }), fr(m1, { row: 5 }), fr(m2, { row: 6 }), fr(spaced, { row: 7 })]
      const { job } = await importFile(ctx, { rows })
      assert.deepEqual(skipsOf(job), ['2:card_ambiguous', '3:card_historical_form', '4:card_historical_form', '5:card_historical_form', '6:card_historical_form'])
      for (const card of [clean, hist, lostZero, kppCard, multi]) assert.equal((await cardRow(card.id)).focus_data, null, card.inn)
      assert.ok((await cardRow(spacedCard.id)).focus_data, 'пробелы и неразрывные пробелы в ИНН карточки — точное совпадение')
      assert.equal((await cardRow(spacedCard.id)).inn, ` ${spaced.slice(0, 3)}\u00a0${spaced.slice(3, 6)} ${spaced.slice(6)} `, 'запись ИНН карточки не меняется')
    })

    it('SQL-отбор кандидатов совпадает с SAME_INN из регистрации по набору записей ИНН', async () => {
      const { isHistoricalInnForm } = await import(path.join(SERVER, 'src/lib/focus/reconcile.js'))
      const inn = fakeInn10('990500001')
      const zero = fakeInn10('020500002')
      const forms = [inn, ` ${inn} `, `${inn}/770101001`, `770101001/${inn}`, `${inn}, ${nextInn()}`, `${inn.slice(0, 5)} ${inn.slice(5)}`, `00${inn}`, `0${inn}`,
        zero.slice(1), zero, `${zero}/770101001`, `${inn}1`, `1${inn}`, nextInn(), '', `ИНН ${inn}`, `${inn};${zero}`, inn.slice(0, 9)]
      // Тот же текст, что у SAME_INN (lib/auth/signup.js:99), с $1 — ИНН.
      const same = `(regexp_replace(coalesce(c.inn, ''), '[^0-9]', '', 'g') = $1 or coalesce(c.inn, '') ~ ('(^|[^0-9])0*' || ltrim($1, '0') || '([^0-9]|$)'))`
      for (const target of [inn, zero]) {
        for (const form of forms) {
          const r = await one(`select ${same} as hit from (select $2::text as inn) c`, [target, form])
          assert.equal(isHistoricalInnForm(form, target), r.hit, `форма «${form}» для ${target}`)
        }
      }
    })

    it('КПП и ОГРН: конфликт при заполнении с обеих сторон — пропуск; пустой КПП с любой стороны — запись', async () => {
      const ctx = makeFocus()
      const o1 = fakeOgrn13(`1991${String(++counter).padStart(8, '0')}`)
      const o2 = fakeOgrn13(`1992${String(++counter).padStart(8, '0')}`)
      const kppConflict = await seedCard({ kpp: '770101001' })
      const ogrnConflict = await seedCard({ ogrn: o1 })
      const both = await seedCard({ kpp: '770101001', ogrn: o1 })
      const emptyCard = await seedCard({ kpp: null })
      const emptyFile = await seedCard({ kpp: '770101001' })
      const sameBoth = await seedCard({ kpp: '7701a1001', ogrn: o1 })
      const rows = [
        fr(kppConflict.inn, { row: 2, kpp: '770101002' }), fr(ogrnConflict.inn, { row: 3, ogrn: o2 }), fr(both.inn, { row: 4, kpp: '770101002', ogrn: o2 }),
        fr(emptyCard.inn, { row: 5, kpp: '770101003' }), fr(emptyFile.inn, { row: 6, kpp: null }), fr(sameBoth.inn, { row: 7, kpp: '7701A1001', ogrn: o1 }),
      ]
      const { job } = await importFile(ctx, { rows })
      assert.deepEqual(skipsOf(job), ['2:kpp_mismatch', '3:ogrn_mismatch', '4:kpp_mismatch', '4:ogrn_mismatch'])
      assert.deepEqual(job.skips.items.map((s) => s.field), ['kpp', 'ogrn', 'kpp', 'ogrn'])
      assert.equal(job.result.updated, 3)
      for (const card of [kppConflict, ogrnConflict, both]) assert.equal((await cardRow(card.id)).focus_data, null)
      assert.equal((await cardRow(emptyCard.id)).kpp, null, 'КПП карточки воркер не заполняет и не меняет')
      assert.ok((await cardRow(emptyCard.id)).focus_data)
      assert.equal((await cardRow(sameBoth.id)).kpp, '7701a1001')
    })

    it('ОГРН карточки заполняется из файла, когда пуст; полное наименование — при непустом E, иначе прежнее остаётся', async () => {
      const ctx = makeFocus()
      const o = fakeOgrn13(`1993${String(++counter).padStart(8, '0')}`)
      const keepName = await seedCard()
      await q(`update public.counterparties set full_name = 'Прежнее полное', ogrn = $2 where id = $1`, [keepName.id, o])
      const fill = await seedCard()
      await importFile(ctx, { rows: [fr(keepName.inn, { row: 2, ogrn: null, fullName: null }), fr(fill.inn, { row: 3, ogrn: o, fullName: 'Новое полное' })] })
      const k = await cardRow(keepName.id)
      assert.deepEqual([k.ogrn, k.full_name], [o, 'Прежнее полное'])
      const f = await cardRow(fill.id)
      assert.deepEqual([f.ogrn, f.full_name], [o, 'Новое полное'])
    })

    it('актуальность: ранняя дата пропуск; та же дата и то же содержание — unchanged без записи; другое — same_date_conflict; свежая — замена блока целиком', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const base = (over = {}) => [fr(card.inn, { row: 2, ...over })]
      const first = await importFile(ctx, { rows: base() })
      assert.equal(first.job.result.updated, 1)
      const afterFirst = await cardRow(card.id)
      // более ранняя дата
      const older = await importFile(ctx, { rows: base(), date: '2026-12-09' })
      assert.deepEqual(skipsOf(older.job), ['2:report_older'])
      assert.equal(older.job.result.updated, 0)
      // та же дата, то же содержание (другой файл, другая строка): запись не нужна
      const same = await importFile(ctx, { rows: base({ row: 9 }), name: 'повтор.xlsx' })
      assert.equal(same.job.result.unchanged, 1)
      assert.equal(same.job.result.updated, 0)
      assert.equal(same.job.skips.total, 0)
      const afterSame = await cardRow(card.id)
      assert.equal(afterSame.updated_at.getTime(), afterFirst.updated_at.getTime(), 'карточка не записывалась')
      assert.equal(afterSame.focus_data.source.jobId, first.jobId)
      assert.equal(afterSame.focus_imported_at.getTime(), afterFirst.focus_imported_at.getTime())
      // та же дата, другое содержание
      const conflict = await importFile(ctx, { rows: base({ values: { finance: { revenue: '1' } } }) })
      assert.deepEqual(skipsOf(conflict.job), ['2:same_date_conflict'])
      assert.equal((await cardRow(card.id)).focus_data.finance.revenue, afterFirst.focus_data.finance.revenue)
      // более свежая: блок заменён целиком, пустые поля — тоже
      const newer = await importFile(ctx, { rows: base({ values: { company: { status: null, okvedCode: null }, finance: { year: null, revenue: null, netProfit: null, balance: null }, checks: [] } }), date: '2026-12-11' })
      assert.equal(newer.job.result.updated, 1)
      const row = await cardRow(card.id)
      assert.equal(row.report_date_text, '2026-12-11')
      assert.equal(row.focus_data.source.jobId, newer.jobId)
      assert.equal(row.focus_data.company.status, null)
      assert.deepEqual(row.focus_data.finance, { year: null, revenue: null, netProfit: null, balance: null })
      assert.deepEqual(row.focus_data.checks, [])
    })

    it('ноль совпадений: итог описывает пропуски, карточки и журнал карточек не затронуты; ошибки строк разбора — причины с полем', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const before = await cardRow(card.id)
      const auditBefore = (await one(`select count(*)::int as n from osp_private.data_audit_log where table_name = 'counterparties'`)).n
      const rows = [fr(nextInn(), { row: 2 }), fr(card.inn, { row: 3, errors: [{ code: 'balance_invalid', field: 'balance', column: 'Z' }] }), fr(null, { row: 4, errors: [{ code: 'inn_missing', field: 'inn', column: 'B' }] })]
      const { job } = await importFile(ctx, { rows })
      assert.equal(job.status, 'succeeded')
      assert.deepEqual(job.result.codes, { card_not_found: 1, balance_invalid: 1, inn_missing: 1 })
      assert.deepEqual(job.skips.items, [{ row: 2, code: 'card_not_found', field: 'inn' }, { row: 3, code: 'balance_invalid', field: 'balance' }, { row: 4, code: 'inn_missing', field: 'inn' }])
      assert.equal(job.result.updated + job.result.unchanged, 0)
      const after = await cardRow(card.id)
      assert.equal(after.updated_at.getTime(), before.updated_at.getTime())
      assert.equal((await one(`select count(*)::int as n from osp_private.data_audit_log where table_name = 'counterparties'`)).n, auditBefore)
    })

    it('постраничный список пропусков: строка, код, поле; без байтов и значений', async () => {
      const ctx = makeFocus({ options: { store: { maxStoredSkips: 5 } } })
      const rows = Array.from({ length: 8 }, (_, i) => fr(nextInn(), { row: i + 2 }))
      const { jobId, job } = await importFile(ctx, { rows })
      assert.equal(job.result.skipped, 8, 'счётчики полные')
      assert.deepEqual(job.result.codes, { card_not_found: 8 })
      assert.equal(job.result.skipsTruncated, true)
      assert.equal(job.skips.total, 5, 'хранится не больше maxStoredSkips записей')
      const pages = []
      let after = 0
      for (;;) {
        const page = await ctx.focus.getJob({ owner: apiKey(keyId), jobId, skipsAfter: after, skipsLimit: 2 })
        pages.push(page.skips.items.map((s) => s.row))
        if (page.skips.nextAfter === null) break
        after = page.skips.nextAfter
      }
      assert.deepEqual(pages, [[2, 3], [4, 5], [6]])
      assert.ok(!JSON.stringify(await ctx.focus.getJob({ owner: apiKey(keyId), jobId })).includes(rows[0].inn))
    })

    it('смена ИНН карточки между постановкой и применением (правка и «Обмен справочников»): старая запись не совпадает, отчёт очищен, новый ИНН не получает чужой отчёт', async () => {
      const adminId = (await one(`select gen_random_uuid() as id`)).id
      await q(`insert into public.roles (key, label) values ('admin', 'Администратор') on conflict (key) do nothing`)
      await q(`insert into public.user_roles (user_id, role, is_approved, full_name, email) values ($1, 'admin', true, 'Админов А. А.', $2)`, [adminId, `a${counter}@example.invalid`])
      const exchange = (id, values) => app.write({ userId: adminId, email: 'a@example.invalid' }, async (tx) => {
        const expect = (await tx.query(`select jsonb_build_object('name', t.name, 'inn', t.inn, 'kpp', t.kpp, 'legal_address', t.legal_address,
          'actual_address', t.actual_address, 'website', t.website, 'department', t.department, 'work_type', t.work_type, 'status', t.status,
          'vat_rate', t.vat_rate, 'vat_exempt', t.vat_exempt, 'notes', t.notes) as e from public.counterparties t where t.id = $1`, [id])).rows[0].e
        const rows = [{ op: 'update', id, values, expect }]
        return (await tx.query(`select public.ref_exchange_apply('counterparties', $1::jsonb, $2::jsonb) as r`, [JSON.stringify({ name: 'справочник.xlsx', rows_total: 1, excluded: 0 }), JSON.stringify(rows)])).rows[0].r
      })
      const ctx = makeFocus()
      for (const how of ['правка', 'обмен']) {
        const card = await seedCard({ kpp: '770101001' })
        const first = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
        assert.equal(first.job.result.updated, 1, how)
        const newInn = nextInn()
        const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })], date: '2026-12-11' })
        if (how === 'правка') await q(`update public.counterparties set inn = $2 where id = $1`, [card.id, newInn])
        else assert.equal((await exchange(card.id, { inn: newInn })).updated, 1)
        const cleared = await cardRow(card.id)
        assert.equal(cleared.focus_data, null, `${how}: смена ИНН очистила отчёт`)
        await ctx.worker.tick()
        const job = await ctx.focus.getJob({ owner: apiKey(keyId), jobId })
        assert.deepEqual(skipsOf(job), ['2:card_not_found'], how)
        const after = await cardRow(card.id)
        assert.equal(after.inn, newInn)
        assert.equal(after.focus_data, null, `${how}: старый ИНН файла не записал отчёт в карточку с новым ИНН`)
      }
    })

    it('смена ИНН между разбором файла и применением: решение принимается по свежему реестру', async () => {
      const gate = gatedParse()
      const ctx = makeFocus({ parse: gate.parse })
      const card = await seedCard()
      const other = nextInn()
      const rows = [fr(card.inn, { row: 2 })]
      const { jobId } = await put(ctx.focus, { rows })
      const ticking = ctx.worker.tick()
      await gate.ready()
      await q(`update public.counterparties set inn = $2 where id = $1`, [card.id, other])
      gate.calls[0].resolve(parsedBook(rows))
      await ticking
      const job = await ctx.focus.getJob({ owner: apiKey(keyId), jobId })
      assert.deepEqual(skipsOf(job), ['2:card_not_found'])
      assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('изменение только форматирования ИНН: связь с отчётом сохраняется, повтор той же даты — unchanged', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const rows = [fr(card.inn, { row: 2 })]
      assert.equal((await importFile(ctx, { rows })).job.result.updated, 1)
      await q(`update public.counterparties set inn = $2 where id = $1`, [card.id, ` ${card.inn.slice(0, 5)}\u00a0${card.inn.slice(5)}`])
      assert.ok((await cardRow(card.id)).focus_data, 'отчёт на месте')
      const again = await importFile(ctx, { rows })
      assert.equal(again.job.result.unchanged, 1)
    })

    it('гонка со вставкой дубля: вставка, начатая до блокировки таблицы, доводится до конца; воркер видит дубль и карточку не пишет', async () => {
      const ctx = makeFocus({ options: { store: { lockWaitMs: 10000 } } })
      const card = await seedCard()
      const rows = [fr(card.inn, { row: 2 })]
      const { jobId } = await put(ctx.focus, { rows })
      const h = await holder()
      await h.query('begin')
      await h.query(`insert into public.counterparties (name, inn) values ('ООО «Дубль»', $1)`, [card.inn])
      const ticking = ctx.worker.tick()
      await waitForTableWait()
      await h.query('commit')
      await ticking
      const job = await ctx.focus.getJob({ owner: apiKey(keyId), jobId })
      assert.deepEqual(skipsOf(job), ['2:card_ambiguous'])
      assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('отзыв ключа во время ожидания блокировки: задание закрыто failed/api_key_invalid, карточки не тронуты, файл очищен', async () => {
      const ctx = makeFocus({ options: { store: { lockWaitMs: 10000 } } })
      const card = await seedCard()
      const bystander = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const h = await holder()
      await h.query('begin')
      await h.query(`update public.counterparties set notes = 'правка' where id = $1`, [bystander.id])
      const ticking = ctx.worker.tick()
      await waitForTableWait()
      await q(`update osp_private.api_keys set revoked_at = now() where id = $1`, [keyId])
      await h.query('commit')
      const stats = await ticking
      assert.deepEqual(stats.outcomes, ['failed'])
      const job = await ctx.focus.getJob({ owner: apiKey(keyId), jobId })
      assert.equal(job.status, 'failed')
      assert.equal(job.errorCode, 'api_key_invalid')
      assert.equal((await jobRow(jobId)).file_bytes, null)
      assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('ключ перестал действовать иначе (срок истёк, право снято): применение закрывает задание', async () => {
      const ctx = makeFocus()
      const expired = await seedKey()
      const lost = await seedKey()
      const c1 = await seedCard()
      const c2 = await seedCard()
      const j1 = await put(ctx.focus, { rows: [fr(c1.inn)], key: expired })
      const j2 = await put(ctx.focus, { rows: [fr(c2.inn)], key: lost })
      await q(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = $1`, [expired])
      await q(`update osp_private.api_keys set scopes = array['counterparties_read']::text[] where id = $1`, [lost])
      await ctx.worker.tick()
      for (const [id, key] of [[j1.jobId, expired], [j2.jobId, lost]]) assert.equal((await ctx.focus.getJob({ owner: apiKey(key), jobId: id })).errorCode, 'api_key_invalid')
      for (const card of [c1, c2]) assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('ключ взят под FOR SHARE на время применения: отзыв, начатый внутри применения, ждёт его конца', async () => {
      const card = await seedCard()
      const revoker = await holder()
      let revoke = null
      let settledEarly = null
      let armed = false
      const hooked = hookedDb(async (text_) => {
        if (armed && /from osp_private\.api_keys/i.test(text_) && /for share/i.test(text_) && revoke === null) {
          revoke = revoker.query(`update osp_private.api_keys set revoked_at = now() where id = $1`, [keyId]).then(() => { settledEarly = settledEarly ?? 'settled' })
          await sleep(400)
          settledEarly = settledEarly ?? 'pending'
        }
      })
      const ctx = makeFocus({ db: hooked })
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn)] })
      armed = true
      const stats = await ctx.worker.tick()
      assert.deepEqual(stats.outcomes, ['succeeded'], 'ключ был действителен на момент применения')
      assert.equal(settledEarly, 'pending', 'отзыв не мог завершиться, пока применение держит строку ключа')
      await revoke
      assert.ok((await one(`select revoked_at from osp_private.api_keys where id = $1`, [keyId])).revoked_at)
      assert.equal((await ctx.focus.getJob({ owner: apiKey(keyId), jobId })).status, 'succeeded')
    })

    it('перехват попытки во время ожидания блокировки: запоздавшая попытка не пишет ничего, перехватившая завершает задание', async () => {
      const ctx = makeFocus({ options: { store: { lockWaitMs: 10000 } } })
      const card = await seedCard()
      const bystander = await seedCard()
      const rows = [fr(card.inn, { row: 2 })]
      const { jobId } = await put(ctx.focus, { rows })
      const jobA = await ctx.store.claim()
      assert.equal(jobA.attempts, 1)
      const h = await holder()
      await h.query('begin')
      await h.query(`update public.counterparties set notes = 'правка' where id = $1`, [bystander.id])
      const applyA = ctx.store.apply(jobA, parsedBook(rows))
      applyA.catch(() => {})
      await waitForTableWait()
      await expireLease(jobId)
      const jobB = await ctx.store.claim()
      assert.equal(jobB.id, jobId)
      assert.equal(jobB.attempts, 2)
      assert.notEqual(jobB.leaseToken, jobA.leaseToken)
      await h.query('commit')
      await assert.rejects(applyA, (e) => e.code === 'lease_lost')
      assert.equal((await cardRow(card.id)).focus_data, null, 'запоздавшая попытка карточку не писала')
      assert.equal((await jobRow(jobId)).status, 'running')
      assert.equal(await ctx.store.fail(jobA, 'late_error'), false)
      assert.equal(await ctx.store.requeue(jobA, { delayMs: 0 }), false)
      assert.equal((await jobRow(jobId)).status, 'running', 'запоздалая ошибка перехваченной попытки ничего не записала')
      const done = await ctx.store.apply(jobB, parsedBook(rows))
      assert.equal(done.outcome, 'succeeded')
      assert.ok((await cardRow(card.id)).focus_data)
      assert.equal((await jobRow(jobId)).attempts, 2)
    })

    it('срок захвата истёк, но задание никто не перехватил: применение карточек не пишет', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const rows = [fr(card.inn, { row: 2 })]
      const { jobId } = await put(ctx.focus, { rows })
      const job = await ctx.store.claim()
      await expireLease(jobId)
      await assert.rejects(ctx.store.apply(job, parsedBook(rows)), (e) => e.code === 'lease_lost')
      assert.equal((await cardRow(card.id)).focus_data, null)
      assert.equal(await ctx.store.fail(job, 'x'), false, 'просроченный захват не пишет и ошибку')
      assert.equal((await jobRow(jobId)).status, 'running')
    })

    it('запоздалый сбой разбора перехваченной попытки (воркер): завершается локально, задание остаётся у перехватившего', async () => {
      const gate = gatedParse()
      const ctx = makeFocus({ parse: gate.parse })
      const { jobId } = await put(ctx.focus, { rows: [fr(nextInn())] })
      const ticking = ctx.worker.tick()
      await gate.ready()
      await expireLease(jobId)
      const jobB = await ctx.store.claim()
      assert.equal(jobB.attempts, 2)
      gate.calls[0].resolve({ ok: false, code: 'parse_crashed' })
      const stats = await ticking
      assert.deepEqual(stats.outcomes, ['lost'])
      const raw = await jobRow(jobId)
      assert.equal(raw.status, 'running')
      assert.equal(raw.lease_token, jobB.leaseToken)
      assert.equal(raw.attempts, 2)
    })

    it('захват читает файл порциями SUBSTRING без hex-всплеска: байты, размер и хэш целы при любом соотношении порции и размера', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }), options: { store: { fileReadChunkBytes: 1000 } } })
      const claimed = async (size) => {
        const buf = randomBytes(size)
        const { jobId } = await put(ctx.focus, { bytes: buf })
        texts.length = 0
        const job = await ctx.store.claim()
        assert.equal(job.id, jobId)
        assert.ok(Buffer.isBuffer(job.bytes))
        assert.equal(Buffer.compare(job.bytes, buf), 0, `размер ${size}: байты совпали`)
        assert.equal(job.attempts, 1)
        const parts = texts.filter((t) => /substring\(file_bytes/i.test(t)).length
        const claimUpdate = texts.find((t) => /set status = 'running'/i.test(t))
        assert.ok(claimUpdate && !/file_bytes/.test(claimUpdate), 'захватывающая команда не возвращает файл целиком')
        // завершаем задание: захваченное running не должно мешать следующему размеру (порядок захвата, квоты)
        await ctx.store.fail(job, 'test_cleanup')
        return parts
      }
      assert.equal(await claimed(5003), 6, '5 полных порций и остаток')
      assert.equal(await claimed(3000), 3, 'размер кратен порции')
      assert.equal(await claimed(1000), 1, 'ровно одна порция')
      assert.equal(await claimed(1), 1, 'один байт')
      const whole = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const big = randomBytes(5003)
      await put(whole.focus, { bytes: big })
      texts.length = 0
      assert.equal(Buffer.compare((await whole.store.claim()).bytes, big), 0)
      assert.equal(texts.filter((t) => /substring\(file_bytes/i.test(t)).length, 1, 'порция по умолчанию (2 МиБ) больше файла — одно чтение')
    })

    it('файл задания, не совпавший с принятым по хэшу, закрывает задание (failed/file_corrupted) и не блокирует очередь; воркер берёт следующее', async () => {
      const ctx = makeFocus({ options: { store: { fileReadChunkBytes: 1000 } } })
      const bad = await put(ctx.focus, { rows: [fr(nextInn())] })
      const card = await seedCard()
      const good = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      // тот же размер (проверка размера в базе проходит), другое содержимое: хэш не сойдётся
      await q(`update osp_private.counterparty_focus_import_jobs set file_bytes = decode(repeat('00', file_size), 'hex') where id = $1`, [bad.jobId])
      assert.equal(await ctx.store.claim(), null, 'повреждённый файл не отдаётся воркеру')
      const raw = await jobRow(bad.jobId)
      assert.deepEqual([raw.status, raw.error_code, raw.attempts, raw.file_bytes, raw.lease_token], ['failed', 'file_corrupted', 1, null, null])
      assert.ok(ctx.logs.some(([level, o, msg]) => level === 'warn' && o.job === bad.jobId && /не прошёл проверку/.test(msg)))
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'], 'очередь не заблокирована: следующее задание обработано')
      assert.equal((await jobRow(good.jobId)).status, 'succeeded')
    })

    it('рестарт на последней попытке: просроченное running без остатка попыток не берётся — его закрывает уборка (failed/attempts_exhausted, файл очищен); с остатком — берётся заново', async () => {
      const ctx = makeFocus()
      const last = await put(ctx.focus, { rows: [fr(nextInn())] })
      const spare = await put(ctx.focus, { rows: [fr(nextInn())] })
      const expireRunning = (id, attempts) => q(`update osp_private.counterparty_focus_import_jobs set status = 'running', lease_token = gen_random_uuid(),
        lease_expires_at = clock_timestamp() - interval '1 minute', attempts = $2 where id = $1`, [id, attempts])
      await expireRunning(last.jobId, 3)
      await expireRunning(spare.jobId, 2)
      assert.equal(await ctx.store.claim().then((j) => j.id), spare.jobId, 'берётся задание с остатком попыток, а не исчерпанное')
      assert.equal(await ctx.store.claim(), null, 'исчерпанное просроченное running не берётся')
      assert.equal(await ctx.store.hasWork(), false)
      assert.equal((await jobRow(spare.jobId)).attempts, 3)
      assert.deepEqual(await ctx.store.cleanup(), { failed: 1, removed: 0 })
      const closed = await jobRow(last.jobId)
      assert.deepEqual([closed.status, closed.error_code, closed.file_bytes, closed.lease_token], ['failed', 'attempts_exhausted', null, null])
      assert.ok(closed.retain_until)
      assert.deepEqual(await ctx.store.cleanup(), { failed: 0, removed: 0 })
      // Воркер делает то же сам: на первом такте после запуска.
      const again = await put(ctx.focus, { rows: [fr(nextInn())] })
      await expireRunning(again.jobId, 3)
      await ctx.worker.tick()
      assert.equal((await jobRow(again.jobId)).error_code, 'attempts_exhausted')
    })

    it('откат до COMMIT вместе с итогом задания: сбой финализации откатывает пакет карточек; задание не висит до конца срока захвата, а возвращается в очередь', async () => {
      const ctx = makeFocus({ options: { worker: { maxJobsPerTick: 1, retryDelaysMs: [60000, 60000] } } })
      const card = await seedCard()
      await q(`create function osp_private.test_fail_job() returns trigger language plpgsql as $$ begin
        if new.status = 'succeeded' then raise exception 'test: сбой финализации'; end if; return new; end $$`)
      await q(`create trigger test_fail_job before update on osp_private.counterparty_focus_import_jobs for each row execute function osp_private.test_fail_job()`)
      let jobId
      try {
        const res = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
        jobId = res.jobId
        assert.deepEqual(res.stats.outcomes, ['requeued'])
        assert.equal((await cardRow(card.id)).focus_data, null, 'карточка откатилась вместе с итогом')
        const raw = await jobRow(jobId)
        assert.deepEqual([raw.status, raw.attempts, raw.lease_token], ['queued', 1, null], 'задание в очереди сразу, без ожидания срока захвата')
        assert.ok(raw.not_before.getTime() > Date.now() + 50_000, 'повтор с задержкой')
        assert.ok(raw.file_bytes, 'файл не очищен: итог не опубликован')
        assert.ok(ctx.logs.some(([lvl, , msg]) => lvl === 'warn' && /применение не удалось/.test(msg)))
      } finally {
        await q(`drop trigger test_fail_job on osp_private.counterparty_focus_import_jobs`)
        await q(`drop function osp_private.test_fail_job()`)
      }
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
      assert.ok((await cardRow(card.id)).focus_data)
      assert.equal((await jobRow(jobId)).attempts, 2)
    })

    it('запись карточки не подтверждена (RETURNING: отчёт обнулён чужим триггером): пакет откатывается, попытки расходуются, затем failed/apply_failed', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await q(`create function public.test_wipe_focus() returns trigger language plpgsql as $$ begin
        new.focus_data := null; new.focus_report_date := null; new.focus_imported_at := null; return new; end $$`)
      await q(`create trigger test_wipe_focus before update on public.counterparties for each row execute function public.test_wipe_focus()`)
      try {
        const { jobId, stats } = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
        assert.deepEqual(stats.outcomes, ['requeued', 'requeued', 'failed'], 'три попытки без ожидания срока захвата')
        const raw = await jobRow(jobId)
        assert.deepEqual([raw.status, raw.error_code, raw.attempts, raw.file_bytes], ['failed', 'apply_failed', 3, null])
        assert.equal((await cardRow(card.id)).focus_data, null)
        assert.ok(ctx.logs.some(([lvl, o, msg]) => lvl === 'warn' && /применение не удалось/.test(msg) && o.code))
      } finally {
        await q(`drop trigger test_wipe_focus on public.counterparties`)
        await q(`drop function public.test_wipe_focus()`)
      }
    })

    it('база отвергла запись детерминированно (ошибка данных или ограничения): пакет откатывается, задание закрывается failed/apply_failed без ожидания срока захвата', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await q(`create function public.test_reject_focus() returns trigger language plpgsql as $$ begin
        raise exception 'test: отказ ограничения' using errcode = '23514'; end $$`)
      await q(`create trigger test_reject_focus before update on public.counterparties for each row execute function public.test_reject_focus()`)
      try {
        const { jobId, stats } = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
        assert.deepEqual(stats.outcomes, ['failed'])
        const raw = await jobRow(jobId)
        assert.deepEqual([raw.status, raw.error_code, raw.file_bytes, raw.attempts], ['failed', 'apply_failed', null, 1])
        assert.equal((await cardRow(card.id)).focus_data, null)
      } finally {
        await q(`drop trigger test_reject_focus on public.counterparties`)
        await q(`drop function public.test_reject_focus()`)
      }
    })

    it('срок захвата должен покрывать разбор: меньшая настройка — ошибка при сборке', () => {
      assert.throws(() => makeFocus({ options: { store: { leaseSeconds: 60 } } }), /срок захвата/)
      assert.doesNotThrow(() => makeFocus({ options: { store: { leaseSeconds: 200 } } }))
    })

    it('«Обмен справочников» держит строку карточки до пакетной записи: воркер откатывается без ожидания, обмен завершается, повтор записывает отчёт без траты попыток', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      const started = Date.now()
      const stats = await ctx.worker.tick()
      assert.deepEqual(stats.outcomes, ['deferred'])
      assert.ok(Date.now() - started < 5000, 'воркер не ждал строку')
      // Обмен дописывает свою запись: таблица не заблокирована воркером, взаимной блокировки нет.
      await exchange.query(`update public.counterparties set name = 'Имя после обмена' where id = $1`, [card.id])
      await exchange.query('commit')
      const raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.result], ['queued', 0, { deferrals: 1 }], 'попытка возвращена, отложение посчитано')
      assert.ok(raw.not_before > new Date(), 'повтор с задержкой')
      assert.ok(raw.file_bytes)
      assert.equal((await ctx.focus.getJob({ owner: apiKey(keyId), jobId })).result, null, 'внутренний счётчик отложений наружу не идёт')
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
      const after = await cardRow(card.id)
      assert.equal(after.name, 'Имя после обмена')
      assert.ok(after.focus_data)
      assert.equal((await jobRow(jobId)).attempts, 1)
    })

    it('занятая карточка слишком долго: после maxDeferrals отложений задание закрывается failed/apply_busy; таблица, занятая чужой записью, — тоже отложение', async () => {
      const ctx = makeFocus({ options: { worker: { maxDeferrals: 1 }, store: { lockWaitMs: 300 } } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['failed'])
      await exchange.query('commit')
      const closed = await jobRow(jobId)
      assert.deepEqual([closed.status, closed.error_code, closed.file_bytes, closed.attempts], ['failed', 'apply_busy', null, 1])
      // Таблицу держит чужая запись (ROW EXCLUSIVE): ожидание блокировки ограничено, затем отложение.
      const second = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const writer = await holder()
      await writer.query('begin')
      await writer.query(`update public.counterparties set notes = 'пишу' where id = $1`, [card.id])
      const started = Date.now()
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      assert.ok(Date.now() - started >= 250 && Date.now() - started < 5000)
      await writer.query('commit')
      assert.equal((await jobRow(second.jobId)).status, 'queued')
    })

    it('барьер: файл создан сразу после последней SQL-команды (в пределах секундного кэша) — откат карточек и итога; перед пакетным UPDATE — тоже', async () => {
      const card = await seedCard()
      // Первый случай: файл появляется после финализации и остаётся — ловит только проверка перед COMMIT. Второй: файл появляется после
      // блокировки строк и исчезает сразу после пакетного UPDATE — ловит только проверка перед пакетным UPDATE.
      const cases = [
        ['после финализации', (t) => { if (/set status = 'succeeded'/i.test(t)) barrierOn(true) }],
        ['перед пакетным UPDATE', (t) => { if (/for no key update nowait/i.test(t)) barrierOn(true); if (/update public\.counterparties c/i.test(t)) barrierOn(false) }],
      ]
      for (const [name, hook] of cases) {
        const ctx = makeFocus({ db: hookedDb(hook), isReadOnly: createWriteBarrier({ file: barrierFile, intervalMs: 1000 }) })
        const { jobId, stats } = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
        assert.deepEqual(stats.outcomes, [], name)
        assert.equal((await cardRow(card.id)).focus_data, null, `карточка откатилась (${name})`)
        const raw = await jobRow(jobId)
        assert.equal(raw.status, 'running', `итог задания откатился (${name})`)
        assert.ok(raw.file_bytes)
        assert.ok(ctx.logs.some(([, o]) => o.reason === 'barrier'), 'простой по барьеру записан в журнал')
        barrierOn(false)
        await q(`delete from osp_private.counterparty_focus_import_jobs`)
      }
      // Контроль: настоящий барьер, но вызов без fresh (как у прочих потребителей): его кэш на секунду «чистый» — с замороженными часами навсегда,
      // — и появление файла он не замечает, запись прошла бы. Значит, откат выше — заслуга свежего чтения файла, а не самого файла.
      const cached = createWriteBarrier({ file: barrierFile, intervalMs: 1000, now: () => 0 })
      assert.equal(cached(), false)
      const stale = makeFocus({ db: hookedDb((text_) => { if (/set status = 'succeeded'/i.test(text_)) barrierOn(true) }), isReadOnly: () => cached() })
      const control = await importFile(stale, { rows: [fr(card.inn, { row: 2 })] })
      assert.deepEqual(control.stats.outcomes, ['succeeded'])
      assert.ok((await cardRow(card.id)).focus_data)
      assert.equal(cached(), false, 'кэш так и не увидел файл')
    })

    it('барьер останавливает захват и уборку; после снятия задание подбирается по правилам захвата', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const old = await put(ctx.focus, { rows: [fr(nextInn())] })
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'failed', error_code = 'x', file_bytes = null, finished_at = now(), retain_until = now() - interval '1 day' where id = $1`, [old.jobId])
      barrierOn(true)
      const stats = await ctx.worker.tick()
      assert.deepEqual(stats, { processed: 0, outcomes: [] })
      await assert.rejects(ctx.store.claim(), (e) => e.code === 'barrier')
      await assert.rejects(ctx.store.cleanup(), (e) => e.code === 'barrier')
      assert.equal((await jobRow(jobId)).attempts, 0)
      assert.ok(await jobRow(old.jobId), 'уборка не работала')
      assert.equal(ctx.logs.filter(([, o]) => o.reason === 'barrier').length, 1)
      barrierOn(false)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
    })

    it('потеря подтверждения COMMIT применения разрешается чтением итога: воркер видит завершённое задание', async () => {
      const lossy = { ...app, write: async (who, fn, opts) => {
        const r = await app.write(who, fn, opts)
        if (opts?.reportCommitUncertain && opts?.statementTimeoutMs) throw Object.assign(new Error('ack lost'), { code: DB_COMMIT_UNCERTAIN })
        return r
      } }
      const ctx = makeFocus({ db: lossy })
      const card = await seedCard()
      const { jobId, stats } = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
      assert.deepEqual(stats.outcomes, ['succeeded'])
      assert.equal((await jobRow(jobId)).status, 'succeeded')
      assert.ok((await cardRow(card.id)).focus_data)
      assert.ok(ctx.logs.some(([, , msg]) => /подтверждение COMMIT потеряно/.test(msg)))
    })

    it('разбор: постоянная ошибка файла (в том числе предел кучи parse_memory) — failed сразу с кодом и очисткой файла; временный сбой (время, падение, SIGKILL извне) — повтор с задержкой, пока есть попытки; остановка возвращает попытку', async () => {
      const results = []
      const ctx = makeFocus({ parse: () => Promise.resolve(results.shift()), options: { worker: { retryDelaysMs: [60000, 300000], maxJobsPerTick: 1 } } })
      const row = fr(nextInn())
      // постоянная
      results.push({ ok: false, code: 'header_missing' })
      const perm = await importFile(ctx, { rows: [row] })
      assert.deepEqual(perm.stats.outcomes, ['failed'])
      assert.deepEqual([perm.job.status, perm.job.errorCode, perm.job.attempts], ['failed', 'header_missing', 1])
      assert.equal((await jobRow(perm.jobId)).file_bytes, null)
      // предел кучи V8 — тоже постоянная: тот же файл упрётся в него снова, повторы были бы тремя тяжёлыми прогонами
      results.push({ ok: false, code: 'parse_memory' })
      const heavy = await importFile(ctx, { rows: [row] })
      assert.deepEqual(heavy.stats.outcomes, ['failed'])
      assert.deepEqual([heavy.job.status, heavy.job.errorCode, heavy.job.attempts], ['failed', 'parse_memory', 1])
      assert.equal((await jobRow(heavy.jobId)).file_bytes, null)
      // временная: попытка 1 — в очередь с задержкой, попытка 3 — конец
      results.push({ ok: false, code: 'parse_timeout' })
      const { jobId } = await put(ctx.focus, { rows: [row] })
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['requeued'])
      let raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts], ['queued', 1])
      assert.ok(raw.not_before.getTime() > Date.now() + 50_000)
      assert.deepEqual((await ctx.worker.tick()).outcomes, [], 'до срока задание не берётся')
      await dueNow(jobId)
      results.push({ ok: false, code: 'parse_crashed' }) // в том числе процесс, снятый внешним SIGKILL (OOM-killer контейнера)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['requeued'])
      raw = await jobRow(jobId)
      assert.ok(raw.not_before.getTime() > Date.now() + 250_000, 'вторая задержка длиннее')
      await dueNow(jobId)
      results.push({ ok: false, code: 'parse_crashed' })
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['failed'])
      raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.error_code, raw.attempts, raw.file_bytes], ['failed', 'parse_crashed', 3, null])
      // остановка службы: попытка возвращается
      results.push({ ok: false, code: 'parse_aborted' })
      const stopped = await put(ctx.focus, { rows: [row] })
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['requeued'])
      raw = await jobRow(stopped.jobId)
      assert.deepEqual([raw.status, raw.attempts], ['queued', 0])
    })

    it('сбой самого запуска разбора (исключение) — временный сбой: задание не теряется', async () => {
      const ctx = makeFocus({ parse: () => { throw new Error('boom') }, options: { worker: { maxJobsPerTick: 1 } } })
      const { jobId, stats } = await importFile(ctx, { rows: [fr(nextInn())] })
      assert.deepEqual(stats.outcomes, ['requeued'])
      assert.equal((await jobRow(jobId)).status, 'queued')
      assert.ok(ctx.logs.some(([lvl, o]) => lvl === 'warn' && o.code === 'Error'))
    })

    it('слот книг занят: попытка разбора не начинается, задание не захватывается; освободился — берётся', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      let release
      const held = withWorkbookResource(() => new Promise((resolve) => { release = resolve }))
      await sleep(20)
      const stats = await ctx.worker.tick()
      assert.deepEqual(stats.outcomes, [])
      const raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts], ['queued', 0])
      release()
      await held
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
    })

    it('слот держится до завершения разбора: второй такт параллельно не стартует разбор', async () => {
      const gate = gatedParse()
      const ctx = makeFocus({ parse: gate.parse, options: { worker: { maxJobsPerTick: 1 } } })
      const second = makeFocus({ parse: gate.parse })
      await put(ctx.focus, { rows: [fr(nextInn())] })
      await put(ctx.focus, { rows: [fr(nextInn())] })
      const first = ctx.worker.tick()
      await gate.ready()
      assert.deepEqual((await second.worker.tick()).outcomes, [], 'слот занят — разбор второго не начинается')
      assert.equal(gate.calls.length, 1)
      gate.calls[0].resolve(parsedOf(gate.calls[0].buf))
      await first
    })

    it('граница выпуска и флаг: пока защита не закреплена или флаг выключен, воркер ничего не берёт и пишет одно предупреждение', async () => {
      const ctx = makeFocus()
      const { jobId } = await put(ctx.focus, { rows: [fr(nextInn())] })
      pin(false)
      for (let i = 0; i < 3; i++) assert.deepEqual(await ctx.worker.tick(), { processed: 0, outcomes: [] })
      assert.equal(ctx.logs.filter(([lvl]) => lvl === 'warn').length, 1)
      assert.deepEqual([(await jobRow(jobId)).status, (await jobRow(jobId)).attempts], ['queued', 0])
      const off = makeFocus({ enabled: false })
      pin(true)
      assert.deepEqual(await off.worker.tick(), { processed: 0, outcomes: [] })
      off.focus.start()
      await sleep(100)
      assert.equal((await jobRow(jobId)).attempts, 0, 'выключенный воркер не запускается')
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'], 'закрепили — работает без перезапуска')
    })

    it('нет схемы (образ выложен до migrate): воркер простаивает с одним предупреждением, процесс не падает; enqueue и getJob — schema_missing', async () => {
      psqlAt(stand.db.port, 'create database focus_nodb')
      const bare = createDbFn({ url: `postgres://postgres@127.0.0.1:${stand.db.port}/focus_nodb`, max: 2 })
      try {
        const ctx = makeFocus({ db: bare })
        for (let i = 0; i < 3; i++) assert.deepEqual(await ctx.worker.tick(), { processed: 0, outcomes: [] })
        const warns = ctx.logs.filter(([lvl]) => lvl === 'warn')
        assert.equal(warns.length, 1)
        assert.equal(warns[0][1].reason, 'schema_missing')
        await assert.rejects(put(ctx.focus, { rows: [fr(nextInn())] }), (e) => e.code === 'schema_missing')
        await assert.rejects(ctx.focus.getJob({ owner: apiKey(keyId), jobId: '00000000-0000-4000-8000-000000000000' }), (e) => e.code === 'schema_missing')
      } finally { await bare.close() }
    })

    it('схема без таблицы заданий (миграция применена частично): тот же отказ schema_missing', async () => {
      psqlAt(stand.db.port, 'create database focus_halfdb')
      const half = createDbFn({ url: `postgres://postgres@127.0.0.1:${stand.db.port}/focus_halfdb`, max: 2 })
      try {
        await half.write(null, (tx) => tx.query('create schema osp_private'))
        await half.write(null, (tx) => tx.query(`create table osp_private.api_keys (id uuid primary key, source text, scopes text[], revoked_at timestamptz, deleted_at timestamptz, expires_on date)`))
        const ctx = makeFocus({ db: half })
        assert.deepEqual(await ctx.worker.tick(), { processed: 0, outcomes: [] })
        assert.equal(ctx.logs.filter(([lvl]) => lvl === 'warn').length, 1)
      } finally { await half.close() }
    })

    it('уборка: завершённые задания после retain_until удаляются, карточки не затрагиваются; не истёкшие остаются', async () => {
      const ctx = makeFocus({ options: { worker: { cleanupEveryMs: 0 } } })
      const card = await seedCard()
      const done = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
      const keep = await put(ctx.focus, { rows: [fr(nextInn())] })
      await ctx.worker.tick()
      await q(`update osp_private.counterparty_focus_import_jobs set retain_until = clock_timestamp() - interval '1 second' where id = $1`, [done.jobId])
      const before = await cardRow(card.id)
      await ctx.worker.tick()
      assert.equal(await jobRow(done.jobId), undefined, 'просроченное задание убрано')
      assert.ok(await jobRow(keep.jobId), 'не просроченное осталось')
      const after = await cardRow(card.id)
      assert.deepEqual(after.focus_data, before.focus_data)
      assert.equal(after.focus_data.source.jobId, done.jobId, 'ссылка source.jobId остаётся и после уборки задания (запись источника, не внешний ключ)')
    })

    it('фоновый цикл: start подбирает задание сам, wake после постановки — без ожидания такта; незавершённое после перезапуска подбирается; stop завершает работу', async () => {
      const worker = { tickMs: 60000, firstDelayMs: 20 }
      const ctx = makeFocus({ options: { worker } })
      const card = await seedCard()
      ctx.focus.start()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      await waitFor(async () => (await jobRow(jobId)).status === 'succeeded', 'фоновая обработка задания')
      assert.ok((await cardRow(card.id)).focus_data)
      await ctx.focus.stop()
      // Незавершённое после перезапуска: новый экземпляр берёт просроченное running с остатком попыток.
      const restarted = makeFocus({ options: { worker } })
      const pending = await put(restarted.focus, { rows: [fr(nextInn())] })
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'running', lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() - interval '1 second', attempts = 1 where id = $1`, [pending.jobId])
      restarted.focus.start()
      await waitFor(async () => (await jobRow(pending.jobId)).status === 'succeeded', 'подбор после перезапуска')
      assert.equal((await jobRow(pending.jobId)).attempts, 2)
      await restarted.focus.stop()
    })

    it('DateStyle сеанса (German, SQL, Postgres с DMY) не влияет на сверку: старая выгрузка не пишется поверх свежей, даты наружу — ISO', async () => {
      const styles = [['ds_german', 'German, DMY'], ['ds_sql', 'SQL, DMY'], ['ds_postgres', 'Postgres, DMY']]
      for (const [role, style] of styles) {
        await q(`create role ${role} login superuser`)
        await q(`alter role ${role} set datestyle = '${style}'`)
        const session = createDbFn({ url: `postgres://${role}@127.0.0.1:${stand.db.port}/postgres`, max: 3, lockTimeoutMs: 15000 })
        try {
          const shown = (await session.read(null, (tx) => tx.query('show datestyle'))).rows[0].DateStyle
          assert.match(shown, new RegExp(style.split(',')[0], 'i'), `сеанс действительно в ${style}: ${shown}`)
          const ctx = makeFocus({ db: session })
          const card = await seedCard()
          const rows = [fr(card.inn, { row: 2 })]
          const first = await importFile(ctx, { rows, date: '2026-12-01' })
          assert.equal(first.job.result.updated, 1, style)
          // В виде ДД.ММ.ГГГГ «20.11.2026» > «01.12.2026»: сравнение строк записало бы старую выгрузку поверх свежей.
          const older = await importFile(ctx, { rows, date: '2026-11-20' })
          assert.deepEqual(skipsOf(older.job), ['2:report_older'], style)
          assert.equal(older.job.result.updated, 0)
          assert.equal((await cardRow(card.id)).report_date_text, '2026-12-01', 'карточка не перезаписана более старой выгрузкой')
          const same = await importFile(ctx, { rows, date: '2026-12-01' })
          assert.equal(same.job.result.unchanged, 1, style)
          const newer = await importFile(ctx, { rows, date: '2026-12-02' })
          assert.equal(newer.job.result.updated, 1, style)
          assert.equal((await cardRow(card.id)).report_date_text, '2026-12-02')
          for (const j of [first, older, same, newer]) {
            assert.match(j.job.reportDate, /^\d{4}-\d{2}-\d{2}$/, 'getJob.reportDate — ГГГГ-ММ-ДД')
            for (const field of ['createdAt', 'startedAt', 'finishedAt']) {
              assert.match(j.job[field], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `${field} — ISO в UTC`)
              assert.ok(Math.abs(Date.parse(j.job[field]) - Date.now()) < 60_000, `${field} — настоящее время`)
            }
          }
          const updated = await cardRow(card.id)
          assert.ok(Math.abs(updated.focus_imported_at.getTime() - Date.now()) < 60_000, 'время записи отчёта не исказилось')
        } finally { await session.close() }
      }
    })

    it('карточка занята ненадолго: применение повторяется в процессе без нового разбора, слот книг свободен, срок захвата продлевается, попытка одна', async () => {
      let parses = 0
      const ctx = makeFocus({ parse: (buf) => { parses += 1; return Promise.resolve(JSON.parse(buf.toString('utf8'))) }, options: { worker: { applyRetryDelaysMs: [200, 200, 200, 200, 200] } } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      const ticking = ctx.worker.tick()
      await sleep(120)
      const lease1 = (await jobRow(jobId)).lease_expires_at.getTime()
      assert.equal((await jobRow(jobId)).status, 'running')
      // Пока идут повторы, разобранный файл ждёт в памяти, а слот книг уже свободен.
      assert.equal(await withWorkbookResource(async () => 'свободен', { waitMs: 50 }), 'свободен')
      await sleep(300)
      assert.ok((await jobRow(jobId)).lease_expires_at.getTime() >= lease1, 'срок захвата не сократился')
      await exchange.query('commit')
      assert.deepEqual((await ticking).outcomes, ['succeeded'])
      assert.equal(parses, 1, 'файл разобран один раз')
      const raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts], ['succeeded', 1])
      assert.ok((await cardRow(card.id)).focus_data)
    })

    it('карточка занята дольше повторов: одно отложение через очередь с возвратом попытки; новый разбор — только при следующем захвате', async () => {
      let parses = 0
      const ctx = makeFocus({ parse: (buf) => { parses += 1; return Promise.resolve(JSON.parse(buf.toString('utf8'))) }, options: { worker: { applyRetryDelaysMs: [30, 30, 30] } } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['deferred'])
      assert.equal(parses, 1, 'повторы применения не разбирали файл заново')
      const raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.result], ['queued', 0, { deferrals: 1 }])
      await exchange.query('commit')
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['succeeded'])
      assert.equal(parses, 2)
    })

    it('повторы применения продлевают срок захвата: задание, чей срок подходил к концу, доживает до освобождения карточки', async () => {
      const ctx = makeFocus({ options: { worker: { applyRetryDelaysMs: [400, 400, 400, 400, 400] } } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      const ticking = ctx.worker.tick()
      await sleep(150)
      // Срок захвата почти вышел (0,7 с): без продления на каждом повторе попытка потеряла бы захват раньше, чем освободится карточка.
      await q(`update osp_private.counterparty_focus_import_jobs set lease_expires_at = clock_timestamp() + interval '700 milliseconds' where id = $1`, [jobId])
      await sleep(1300)
      await exchange.query('commit')
      assert.deepEqual((await ticking).outcomes, ['succeeded'])
      assert.equal((await jobRow(jobId)).attempts, 1)
    })

    it('срок захвата истёк на паузе между повторами: попытка завершается локально, карточка не записана', async () => {
      const ctx = makeFocus({ options: { worker: { applyRetryDelaysMs: [300, 300], maxJobsPerTick: 1 } } })
      const card = await seedCard()
      const { jobId } = await put(ctx.focus, { rows: [fr(card.inn, { row: 2 })] })
      const exchange = await holder()
      await exchange.query('begin')
      await exchange.query(`select id from public.counterparties where id = $1 for no key update`, [card.id])
      const ticking = ctx.worker.tick()
      await sleep(100)
      await expireLease(jobId)
      assert.deepEqual((await ticking).outcomes, ['lost'])
      await exchange.query('commit')
      assert.equal((await cardRow(card.id)).focus_data, null)
      assert.equal((await jobRow(jobId)).status, 'running')
    })

    it('временный сбой применения не оставляет задание «висеть» до конца срока захвата: тайм-аут — повтор с задержкой без возврата попытки, недоступность базы и выключение импорта — возврат с попыткой', async () => {
      const failOnce = (code, match) => {
        let fired = false
        return (text_) => { if (!fired && match.test(text_)) { fired = true; throw Object.assign(new Error('test: сбой'), { code }) } }
      }
      const card = await seedCard()
      const rows = [fr(card.inn, { row: 2 })]
      // 57014 — тайм-аут команды: попытка потрачена, повтор с задержкой.
      const timeout = makeFocus({ db: hookedDb(failOnce('57014', /for no key update nowait/i)), options: { worker: { maxJobsPerTick: 1, retryDelaysMs: [60000, 60000] } } })
      const a = await importFile(timeout, { rows })
      assert.deepEqual(a.stats.outcomes, ['requeued'])
      let raw = await jobRow(a.jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.lease_token], ['queued', 1, null])
      assert.ok(raw.not_before.getTime() > Date.now() + 50_000)
      await dueNow(a.jobId)
      assert.deepEqual((await timeout.worker.tick()).outcomes, ['succeeded'])
      assert.equal((await jobRow(a.jobId)).attempts, 2)
      // 08006 — обрыв связи: попытка возвращается, отложение посчитано.
      const card2 = await seedCard()
      const lost = makeFocus({ db: hookedDb(failOnce('08006', /for no key update nowait/i)), options: { worker: { maxJobsPerTick: 1 } } })
      const b = await importFile(lost, { rows: [fr(card2.inn, { row: 2 })] })
      assert.deepEqual(b.stats.outcomes, ['deferred'])
      raw = await jobRow(b.jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.result], ['queued', 0, { deferrals: 1 }])
      // Импорт выключили между захватом и применением (границу сняли): попытка возвращается, задание ждёт включения.
      const card3 = await seedCard()
      let unpinned = false
      const disabled = makeFocus({ db: hookedDb((t) => { if (!unpinned && /set status = 'running'/i.test(t)) { unpinned = true; pin(false) } }), options: { worker: { maxJobsPerTick: 1 } } })
      const c = await put(disabled.focus, { rows: [fr(card3.inn, { row: 2 })] })
      assert.deepEqual((await disabled.worker.tick()).outcomes, [])
      raw = await jobRow(c.jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.lease_token], ['queued', 0, null], 'без попытки и без «висящего» захвата')
      assert.equal((await cardRow(card3.id)).focus_data, null)
      pin(true)
      assert.deepEqual((await disabled.worker.tick()).outcomes, ['succeeded'])
    })

    it('нехватка ресурсов сервера (53300) — временная неготовность: отложения общим лимитом, затем failed/apply_unavailable (не apply_busy и не apply_failed)', async () => {
      const ctx = makeFocus({ db: hookedDb((t) => { if (/for no key update nowait/i.test(t)) throw Object.assign(new Error('test: too many connections'), { code: '53300' }) }),
        options: { worker: { maxJobsPerTick: 1, maxDeferrals: 1 } } })
      const card = await seedCard()
      const { jobId, stats } = await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
      assert.deepEqual(stats.outcomes, ['deferred'])
      let raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.attempts, raw.result], ['queued', 0, { deferrals: 1 }])
      await dueNow(jobId)
      assert.deepEqual((await ctx.worker.tick()).outcomes, ['failed'])
      raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.error_code, raw.file_bytes], ['failed', 'apply_unavailable', null])
      assert.equal((await cardRow(card.id)).focus_data, null)
    })

    it('уборка по сроку хранения идёт и при выключенном импорте, и при незакреплённой границе — без захвата, разбора и применения; при барьере — нет', async () => {
      const setup = async (ctx) => {
        const old = await put(ctx.focus, { rows: [fr(nextInn())] })
        await q(`update osp_private.counterparty_focus_import_jobs set status = 'failed', error_code = 'x', file_bytes = null, finished_at = now(),
          retain_until = now() - interval '1 day' where id = $1`, [old.jobId])
        const stuck = await put(ctx.focus, { rows: [fr(nextInn())] })
        await q(`update osp_private.counterparty_focus_import_jobs set status = 'running', lease_token = gen_random_uuid(), attempts = max_attempts,
          lease_expires_at = clock_timestamp() - interval '1 minute' where id = $1`, [stuck.jobId])
        const waiting = await put(ctx.focus, { rows: [fr(nextInn())] })
        return { old, stuck, waiting }
      }
      for (const how of ['флаг выключен', 'граница не закреплена']) {
        await q(`delete from osp_private.counterparty_focus_import_jobs`)
        // Задания ставит включённый экземпляр (выключенный их не примет), а убирает выключенный.
        const enabled = makeFocus()
        const jobs = await setup(enabled)
        if (how === 'граница не закреплена') pin(false)
        const ctx = makeFocus({ enabled: how !== 'флаг выключен' })
        assert.deepEqual(await ctx.worker.tick(), { processed: 0, outcomes: [] })
        assert.equal(await jobRow(jobs.old.jobId), undefined, `${how}: просроченное задание удалено`)
        const stuck = await jobRow(jobs.stuck.jobId)
        assert.deepEqual([stuck.status, stuck.error_code, stuck.file_bytes], ['failed', 'attempts_exhausted', null], `${how}: исчерпанное закрыто, файл очищен`)
        const waiting = await jobRow(jobs.waiting.jobId)
        assert.deepEqual([waiting.status, waiting.attempts], ['queued', 0], `${how}: ожидающее не захвачено`)
        pin(true)
      }
      // Барьер записи останавливает и уборку.
      await q(`delete from osp_private.counterparty_focus_import_jobs`)
      const ctx = makeFocus()
      const jobs = await setup(ctx)
      barrierOn(true)
      await ctx.worker.tick()
      assert.ok(await jobRow(jobs.old.jobId), 'при барьере уборка стоит')
    })

    it('квота считает только задания, которые ещё могут идти: просроченное running без попыток и ожидающее без попыток место не держат', async () => {
      const ctx = makeFocus({ options: { store: { keyActiveJobs: 1, queueActiveJobs: 50 } } })
      const dead = await put(ctx.focus, { rows: [fr(nextInn())] })
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'running', lease_token = gen_random_uuid(), attempts = max_attempts,
        lease_expires_at = clock_timestamp() - interval '1 minute' where id = $1`, [dead.jobId])
      const next = await put(ctx.focus, { rows: [fr(nextInn())] })
      assert.equal(next.status, 'created', 'упавшая на последней попытке служба не занимает квоту ключа')
      await assert.rejects(put(ctx.focus, { rows: [fr(nextInn())] }), (e) => e.code === 'quota' && e.scope === 'key', 'ожидающее задание место держит')
      await q(`update osp_private.counterparty_focus_import_jobs set attempts = max_attempts where id = $1`, [next.jobId])
      assert.equal((await put(ctx.focus, { rows: [fr(nextInn())] })).status, 'created', 'ожидающее без попыток не занимает место')
      const live = await put(ctx.focus, { rows: [fr(nextInn())], key: otherKeyId })
      await q(`update osp_private.counterparty_focus_import_jobs set status = 'running', lease_token = gen_random_uuid(), attempts = max_attempts,
        lease_expires_at = clock_timestamp() + interval '1 minute' where id = $1`, [live.jobId])
      await assert.rejects(put(ctx.focus, { rows: [fr(nextInn())], key: otherKeyId }), (e) => e.code === 'quota', 'running под действующим сроком место держит даже на последней попытке')
    })

    it('срок ключа проверяется после взятия блокировки строки ключа, отдельной командой', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const card = await seedCard()
      await importFile(ctx, { rows: [fr(card.inn, { row: 2 })] })
      const lockAt = texts.map((t, i) => (/from osp_private\.api_keys/i.test(t) && /for share/i.test(t) ? i : -1)).filter((i) => i >= 0)
      const termAt = texts.map((t, i) => (/expires_on is null or expires_on >=/i.test(t) && !/for share/i.test(t) ? i : -1)).filter((i) => i >= 0)
      assert.equal(lockAt.length, 2, 'постановка и применение')
      assert.equal(termAt.length, 2)
      for (let k = 0; k < 2; k++) assert.equal(termAt[k], lockAt[k] + 1, 'срок — следующей командой после блокировки')
    })

    it('настоящий разбор XLSX в дочернем процессе: книга → задание succeeded; сломанная книга — failed с кодом файла', async () => {
      const ctx = makeFocus({ parse: runFocusParseChild, options: { worker: { parseTimeoutMs: 60000 } } })
      const a = await seedCard({ kpp: '770101001' })
      const innRow = (inn, extra = {}) => ({ B: text(inn), A: text('ООО «Тест»'), F: text('Действует'), BD: text('Активность в течение года'), ...extra })
      const good = focusBook([innRow(a.inn, { C: text('770101001'), Z: num('327500'), AC: text('1250,40') }), innRow(nextInn())])
      const { job } = await importFile(ctx, { bytes: good })
      assert.equal(job.status, 'succeeded')
      assert.deepEqual([job.result.rows, job.result.updated, job.result.skipped], [2, 1, 1])
      const row = await cardRow(a.id)
      assert.equal(row.focus_data.finance.balance, '327500000')
      assert.equal(row.focus_data.enforcement.amount, '1250.40')
      assert.deepEqual(row.focus_data.checks, [{ text: 'Активность в течение года', tone: 'positive' }])
      const broken = await importFile(ctx, { bytes: Buffer.from('это не xlsx') })
      assert.equal(broken.job.status, 'failed')
      assert.equal(broken.job.errorCode, 'not_zip')
      assert.equal((await jobRow(broken.jobId)).file_bytes, null)
    })
  })

  // ── Детальная выгрузка одной компании: focus_data + focus_details одним UPDATE ─────────────────────────────────
  describe('детальная выгрузка одной компании: расширенные сведения (focus_details)', () => {
    const fr = (inn, over = {}) => fileRow({ inn, innRaw: inn, row: 1, ...over })
    const detailsOf = (extra = {}) => ({ version: 1, heads: [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: null, since: null }], warnings: [], truncated: {}, ...extra })
    const companyBytes = (rows) => book(rows, { kind: 'company', sheet: 'Сводка и история' })
    const company = (ctx, inn, { date = '2026-12-10', details = detailsOf(), over = {}, name = 'Ромашка-1999000000001-2026-12-10.xlsx' } = {}) =>
      importFile(ctx, { bytes: companyBytes([fr(inn, { details, ...over })]), date, name })
    const registry = (ctx, inn, { date = '2026-12-10', over = {} } = {}) => importFile(ctx, { rows: [fr(inn, { row: 2, ...over })], date })

    it('детальная: focus_data с source.kind = company и focus_details = {…details, reportDate} — одним UPDATE; журнал не содержит значений', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const card = await seedCard()
      const { jobId, job } = await company(ctx, card.inn)
      assert.equal(job.status, 'succeeded')
      assert.equal(job.result.updated, 1)
      const row = await cardRow(card.id)
      assert.equal(row.focus_data.source.kind, 'company')
      assert.equal(row.focus_data.source.sheet, 'Сводка и история')
      assert.equal(row.focus_data.source.jobId, jobId)
      assert.deepEqual(row.focus_details, { ...detailsOf(), reportDate: '2026-12-10' })
      const update = texts.find((t) => /^\s*update public\.counterparties/i.test(t))
      assert.match(update, /focus_details = coalesce\(u\.focus_details::jsonb \|\| case when c\.focus_details -> 'registry' is not null/)
      assert.doesNotMatch(update.slice(update.search(/\bset\b/i), update.search(/\bfrom\b/i)), /\b(inn|kpp)\b/)
      const audit = JSON.parse((await q(`select changes::text as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [card.id]))[0].t)
      assert.ok(!JSON.stringify(audit).includes('Иванов Иван Иванович'), 'значения расширенных сведений в журнале базы не светятся')
    })

    it('реестровая выгрузка без расширенных сведений колонку не упоминает вовсе (образ раньше миграции продолжает принимать реестр)', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const card = await seedCard()
      await registry(ctx, card.inn)
      const update = texts.find((t) => /^\s*update public\.counterparties/i.test(t))
      assert.doesNotMatch(update, /focus_details/)
      const row = await cardRow(card.id)
      assert.equal(row.focus_data.source.kind, 'registry')
      assert.equal(row.focus_details, null)
    })

    it('реестровая выгрузка новее не стирает расширенные сведения: focus_data заменён, focus_details со своей датой остался', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await company(ctx, card.inn, { date: '2026-12-10' })
      const before = (await cardRow(card.id)).focus_details
      const newer = await registry(ctx, card.inn, { date: '2026-12-11' })
      assert.equal(newer.job.result.updated, 1)
      const row = await cardRow(card.id)
      assert.equal(row.report_date_text, '2026-12-11')
      assert.equal(row.focus_data.source.kind, 'registry')
      assert.deepEqual(row.focus_details, before)
      assert.equal(row.focus_details.reportDate, '2026-12-10')
    })

    it('правило одной даты: детальная поверх реестровой — замена; реестровая поверх детальной — unchanged без записи; детальная повторно — unchanged', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await registry(ctx, card.inn)
      assert.equal((await cardRow(card.id)).focus_details, null)
      const over = await company(ctx, card.inn)
      assert.equal(over.job.result.updated, 1, 'детальная заменяет реестровую той же даты')
      const afterCompany = await cardRow(card.id)
      assert.equal(afterCompany.focus_data.source.kind, 'company')
      assert.ok(afterCompany.focus_details)
      const back = await registry(ctx, card.inn, { over: { values: { finance: { revenue: '1' } } } })
      assert.equal(back.job.result.unchanged, 1, 'реестровая той же даты после детальной — без изменений даже при другом содержании')
      assert.equal(back.job.result.updated, 0)
      assert.equal(back.job.skips.total, 0)
      const afterBack = await cardRow(card.id)
      assert.equal(afterBack.updated_at.getTime(), afterCompany.updated_at.getTime(), 'карточка не записывалась')
      assert.equal(afterBack.focus_data.source.kind, 'company')
      const again = await company(ctx, card.inn, { name: 'повтор-1999000000001-2026-12-10.xlsx' })
      assert.equal(again.job.result.unchanged, 1)
      assert.equal((await cardRow(card.id)).updated_at.getTime(), afterCompany.updated_at.getTime())
      const conflict = await company(ctx, card.inn, { over: { values: { finance: { revenue: '2' } } } })
      assert.deepEqual(skipsOf(conflict.job), ['1:same_date_conflict'])
    })

    it('report_older не затирает более новые сведения; детальная новее заменяет их целиком (без слияния со старыми)', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await company(ctx, card.inn, { date: '2026-12-10', details: detailsOf({ lists: ['Список А'] }) })
      const older = await company(ctx, card.inn, { date: '2026-12-09', details: detailsOf({ lists: ['Другой'] }) })
      assert.deepEqual(skipsOf(older.job), ['1:report_older'])
      assert.deepEqual((await cardRow(card.id)).focus_details.lists, ['Список А'])
      const newer = await company(ctx, card.inn, { date: '2026-12-12', details: { version: 1, warnings: ['только новое'] } })
      assert.equal(newer.job.result.updated, 1)
      const row = await cardRow(card.id)
      assert.deepEqual(row.focus_details, { version: 1, warnings: ['только новое'], reportDate: '2026-12-12' })
    })

    it('отчёт карточки новее файла (реестр от 11.12, файл компании от 10.12): отчёт не меняется, сведения записываются отдельным UPDATE со своей датой; журнал без значений; версия карточки сдвигается', async () => {
      const texts = []
      const ctx = makeFocus({ db: hookedDb((t) => { texts.push(t) }) })
      const card = await seedCard()
      await registry(ctx, card.inn, { date: '2026-12-11', over: { fullName: 'Общество «Реестр»' } })
      const before = await cardRow(card.id)
      assert.equal(before.report_date_text, '2026-12-11')
      assert.equal(before.focus_details, null)
      texts.length = 0
      const { job } = await company(ctx, card.inn, { date: '2026-12-10', details: detailsOf({ lists: ['Метка-детальной'] }) })
      assert.equal(job.status, 'succeeded')
      assert.deepEqual([job.result.rows, job.result.updated, job.result.unchanged, job.result.skipped, job.result.detailsUpdated], [1, 0, 0, 1, 1])
      assert.deepEqual(job.result.codes, { report_older: 1 })
      assert.deepEqual(skipsOf(job), ['1:report_older'], 'причина по стандартному блоку остаётся в итоге')
      const after = await cardRow(card.id)
      assert.deepEqual(after.focus_details, { ...detailsOf({ lists: ['Метка-детальной'] }), reportDate: '2026-12-10' }, 'сведения — со своей датой, а не с датой отчёта карточки')
      assert.deepEqual(after.focus_data, before.focus_data, 'отчёт не тронут')
      assert.equal(after.report_date_text, before.report_date_text)
      assert.equal(after.focus_imported_at.getTime(), before.focus_imported_at.getTime())
      assert.equal(after.ogrn, before.ogrn)
      assert.equal(after.full_name, before.full_name)
      assert.ok(after.updated_at.getTime() > before.updated_at.getTime(), 'версия карточки сдвинулась: вкладка перечитает отчёт')
      const writes = texts.filter((t) => /^\s*update public\.counterparties/i.test(t))
      assert.equal(writes.length, 1, 'один пакетный UPDATE — одних сведений')
      const set = writes[0].slice(writes[0].search(/\bset\b/i), writes[0].search(/\bfrom\b/i))
      assert.match(set, /focus_details/)
      assert.doesNotMatch(set, /focus_data|focus_report_date|focus_imported_at|ogrn|full_name|\binn\b|\bkpp\b/)
      const audit = (await q(`select changes::text as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1 and op = 'UPDATE' order by id desc limit 1`, [card.id]))[0].t
      assert.ok(!audit.includes('Метка-детальной') && !audit.includes('Иванов Иван Иванович'), 'значения сведений в журнале базы не светятся')
    })

    it('сведения со своей датой: старше файла — обновляются, те же — не пишутся (карточка не трогается), новее файла — не затираются, иные при той же дате — обновляются; при unchanged и same_date_conflict тоже', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await registry(ctx, card.inn, { date: '2026-12-15' })
      const A = detailsOf({ lists: ['А'] })
      const B = detailsOf({ lists: ['Б'] })
      // нет сведений → записать (отчёт новее)
      const first = await company(ctx, card.inn, { date: '2026-12-10', details: A })
      assert.equal(first.job.result.detailsUpdated, 1)
      assert.deepEqual((await cardRow(card.id)).focus_details, { ...A, reportDate: '2026-12-10' })
      // те же сведения той же даты → нет записи, нет detailsUpdated, версия карточки прежняя
      const stamp = (await cardRow(card.id)).updated_at.getTime()
      const same = await company(ctx, card.inn, { date: '2026-12-10', details: A, name: 'повтор-1999000000001-2026-12-10.xlsx' })
      assert.equal(same.job.result.detailsUpdated, undefined)
      assert.equal((await cardRow(card.id)).updated_at.getTime(), stamp, 'карточка не записывалась')
      // сведения старше файла (файл от 12.12) → заменяются целиком
      const newer = await company(ctx, card.inn, { date: '2026-12-12', details: B, name: 'новее-1999000000001-2026-12-12.xlsx' })
      assert.equal(newer.job.result.detailsUpdated, 1)
      assert.deepEqual((await cardRow(card.id)).focus_details, { ...B, reportDate: '2026-12-12' })
      // файл старше сохранённых сведений → не затирает
      const older = await company(ctx, card.inn, { date: '2026-12-11', details: A, name: 'старше-1999000000001-2026-12-11.xlsx' })
      assert.equal(older.job.result.detailsUpdated, undefined)
      assert.equal((await cardRow(card.id)).focus_details.reportDate, '2026-12-12')
      assert.deepEqual((await cardRow(card.id)).focus_details.lists, ['Б'])
      // та же дата (12.12), иные сведения → обновляются
      const changed = await company(ctx, card.inn, { date: '2026-12-12', details: A, name: 'иное-1999000000001-2026-12-12.xlsx' })
      assert.equal(changed.job.result.detailsUpdated, 1)
      assert.deepEqual((await cardRow(card.id)).focus_details.lists, ['А'])

      // стандартный блок unchanged (та же дата, то же содержание): сведения иные → только сведения, строка остаётся «уже актуальной»
      const other = await seedCard()
      const full = await company(ctx, other.inn, { date: '2026-12-10', details: A })
      assert.equal(full.job.result.updated, 1)
      assert.equal(full.job.result.detailsUpdated, undefined, 'при записи отчёта сведения идут тем же UPDATE и отдельно не считаются')
      const unchangedRow = await company(ctx, other.inn, { date: '2026-12-10', details: B, name: 'иные-1999000000001-2026-12-10.xlsx' })
      assert.deepEqual([unchangedRow.job.result.updated, unchangedRow.job.result.unchanged, unchangedRow.job.result.skipped, unchangedRow.job.result.detailsUpdated], [0, 1, 0, 1])
      assert.deepEqual((await cardRow(other.id)).focus_details.lists, ['Б'])
      // стандартный блок same_date_conflict (иное содержание той же даты): конфликт в причинах, а сведения — иные → записаны
      const conflict = await company(ctx, other.inn, { date: '2026-12-10', details: A, over: { values: { finance: { revenue: '2' } } }, name: 'конфликт-1999000000001-2026-12-10.xlsx' })
      assert.deepEqual(skipsOf(conflict.job), ['1:same_date_conflict'])
      assert.equal(conflict.job.result.detailsUpdated, 1)
      const row = await cardRow(other.id)
      assert.deepEqual(row.focus_details.lists, ['А'])
      assert.equal(row.focus_data.finance.revenue, '1500000', 'отчёт при конфликте не менялся')
    })

    it('прочие причины пропуска и реестровая выгрузка сведений не пишут: нет карточки, расхождение КПП, реестровая выгрузка новее файла компании', async () => {
      const ctx = makeFocus()
      const card = await seedCard({ kpp: '770201001' })
      await registry(ctx, card.inn, { date: '2026-12-11' })
      const kpp = await company(ctx, card.inn, { date: '2026-12-10', over: { kpp: '770101001' } })
      assert.deepEqual(skipsOf(kpp.job), ['1:kpp_mismatch'])
      assert.equal(kpp.job.result.detailsUpdated, undefined)
      const missing = await company(ctx, nextInn())
      assert.deepEqual(skipsOf(missing.job), ['1:card_not_found'])
      const reg = await registry(ctx, card.inn, { date: '2026-12-10' })
      assert.deepEqual(skipsOf(reg.job), ['2:report_older'])
      assert.equal((await cardRow(card.id)).focus_details, null)
    })

    it('несколько карточек в одном пакете (одна детальная = одна строка): сведения попадают в свою карточку; чужие карточки не затронуты', async () => {
      const ctx = makeFocus()
      const a = await seedCard()
      const b = await seedCard()
      await company(ctx, a.inn, { details: detailsOf({ lists: ['А'] }) })
      assert.equal((await cardRow(b.id)).focus_details, null)
      await company(ctx, b.inn, { details: detailsOf({ lists: ['Б'] }) })
      assert.deepEqual((await cardRow(a.id)).focus_details.lists, ['А'])
      assert.deepEqual((await cardRow(b.id)).focus_details.lists, ['Б'])
    })

    it('образ выложен раньше migrate (колонки focus_details нет, подделка 42703): реестровая выгрузка принимается, детальная закрывается failed/details_unavailable (файл очищен, карточка цела), воркер не встаёт на паузу; после migrate повторная загрузка применяется', async () => {
      // «База без колонки»: UPDATE, упоминающий focus_details, отвечает 42703 — как отвечала бы база до миграции 20270405.
      const noColumnDb = {
        ...app,
        write: (who, fn, opts) => app.write(who, (tx) => fn({
          ...tx,
          query: async (text_, values) => {
            if (/^\s*update public\.counterparties/i.test(text_) && /focus_details/.test(text_)) {
              throw Object.assign(new Error('column "focus_details" of relation "counterparties" does not exist'), { code: '42703' })
            }
            return tx.query(text_, values)
          },
        }), opts),
      }
      const cardA = await seedCard()
      const cardB = await seedCard()
      const cardC = await seedCard()
      const old = makeFocus({ db: noColumnDb })
      // реестровая выгрузка в окне между выкладкой образа и migrate работает как раньше
      const reg = await registry(old, cardA.inn)
      assert.equal(reg.job.status, 'succeeded')
      assert.equal((await cardRow(cardA.id)).focus_data.source.kind, 'registry')
      // детальная: пакет откатился, карточка не тронута, задание закрыто сразу понятным кодом, файл очищен, попытка не возвращалась
      const old2 = makeFocus({ db: noColumnDb })
      const detailsBytes = companyBytes([fr(cardB.inn, { details: detailsOf() })])
      const { jobId } = await put(old2.focus, { bytes: detailsBytes, name: 'Ромашка-1999000000001-2026-12-10.xlsx' })
      assert.deepEqual(await old2.worker.tick(), { processed: 1, outcomes: ['failed'] })
      const raw = await jobRow(jobId)
      assert.deepEqual([raw.status, raw.error_code, raw.file_bytes, raw.attempts], ['failed', 'details_unavailable', null, 1], 'закрыто сразу, файл очищен')
      assert.equal((await old2.focus.getJob({ owner: apiKey(keyId), jobId })).errorCode, 'details_unavailable', 'код виден клиенту и внешнему API')
      assert.equal((await cardRow(cardB.id)).focus_data, null)
      assert.equal((await cardRow(cardB.id)).focus_details, null)
      assert.equal(old2.logs.filter(([lvl]) => lvl === 'warn').length, 1, 'одно предупреждение (задание закрыто), процесс не падает')
      // воркер не на паузе: следующая реестровая выгрузка принимается тем же воркером сразу, без ожидания повторной проверки схемы
      const reg2 = await registry(old2, cardC.inn)
      assert.equal(reg2.job.status, 'succeeded')
      assert.equal((await cardRow(cardC.id)).focus_data.source.kind, 'registry')
      // после migrate (обычная база) повторная загрузка того же файла применяется
      const fresh = makeFocus()
      const again = await put(fresh.focus, { bytes: detailsBytes, name: 'Ромашка-1999000000001-2026-12-10.xlsx' })
      assert.deepEqual((await fresh.worker.tick()).outcomes, ['succeeded'])
      assert.equal((await jobRow(again.jobId)).status, 'succeeded')
      const done = await cardRow(cardB.id)
      assert.equal(done.focus_data.source.kind, 'company')
      assert.deepEqual(done.focus_details, { ...detailsOf(), reportDate: '2026-12-10' })
    })

    it('размер: сведения на пределе разбора (с запасом под reportDate) проходят CHECK базы; оценка jsonbTextBytes совпадает с octet_length(jsonb::text)', async () => {
      const { jsonbTextBytes } = await import(path.join(SERVER, 'src/lib/focus/companyCells.js'))
      const { DETAILS_LIMITS } = await import(path.join(SERVER, 'src/lib/focus/limits.js'))
      const ctx = makeFocus()
      const card = await seedCard()
      // Наращиваем список строк по 500 знаков, пока оценка с запасом под reportDate не упрётся в предел.
      const details = detailsOf({ statistics: [] })
      const line = 'ж'.repeat(500)
      while (jsonbTextBytes({ ...details, statistics: [...details.statistics, line] }) + 40 <= DETAILS_LIMITS.totalBytes) details.statistics.push(line)
      const estimated = jsonbTextBytes({ ...details, reportDate: '2026-12-10' })
      assert.ok(estimated > DETAILS_LIMITS.totalBytes - 1200, `сведения у предела: ${estimated}`)
      const { job } = await company(ctx, card.inn, { details })
      assert.equal(job.status, 'succeeded', JSON.stringify(job.errorCode))
      const real = (await one(`select octet_length(focus_details::text) as n from public.counterparties where id = $1`, [card.id])).n
      assert.equal(real, estimated, 'оценка размера совпала с размером jsonb::text в базе')
      assert.ok(real <= 4194304)
    })

    it('сведения больше предела базы: CHECK отвергает, пакет откатывается, задание закрыто failed/apply_failed, карточка не тронута', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const details = detailsOf({ statistics: Array.from({ length: 4500 }, () => 'ж'.repeat(500)) })
      const { job } = await company(ctx, card.inn, { details })
      assert.equal(job.status, 'failed')
      assert.equal(job.errorCode, 'apply_failed')
      const row = await cardRow(card.id)
      assert.equal(row.focus_data, null)
      assert.equal(row.focus_details, null)
    })

    it('настоящий разбор детальной книги в дочернем процессе: дата отчёта задания — окно арбитража; карточка получает блок и сведения', async () => {
      const ctx = makeFocus({ parse: runFocusParseChild, options: { worker: { parseTimeoutMs: 60000 } } })
      const card = await seedCard({ inn: COMPANY_INN })
      const { job } = await importFile(ctx, { bytes: focusCompanyBook(), date: '2026-12-10', name: 'Ромашка-1990000001011-2026-12-10.xlsx' })
      assert.equal(job.status, 'succeeded', JSON.stringify(job))
      assert.deepEqual([job.result.rows, job.result.updated, job.result.skipped], [1, 1, 0])
      const row = await cardRow(card.id)
      assert.equal(row.focus_data.source.kind, 'company')
      assert.equal(row.focus_data.finance.year, 2025)
      assert.deepEqual(row.focus_data.arbitration.defendant, { count: 2, amount: '2800000.5' })
      assert.equal(row.focus_details.reportDate, '2026-12-10')
      assert.equal(row.focus_details.heads[0].position, 'Генеральный директор')
      assert.equal(row.focus_details.arbitration.defendant.length, 3)
      assert.equal(row.ogrn, '1990000001011')
      assert.equal(row.full_name, 'Общество с ограниченной ответственностью «Ромашка»')
    })

    it('книга детальной выгрузки без ИНН — failed/company_inn_missing, карточки не тронуты', async () => {
      const ctx = makeFocus({ parse: runFocusParseChild, options: { worker: { parseTimeoutMs: 60000 } } })
      const card = await seedCard({ inn: COMPANY_INN })
      const { job } = await importFile(ctx, { bytes: focusCompanyBook({ fields: companyFields({ set: { ИНН: null } }) }), date: '2026-12-10', name: 'Ромашка-1990000001011-2026-12-10.xlsx' })
      assert.equal(job.status, 'failed')
      assert.equal(job.errorCode, 'company_inn_missing')
      assert.equal((await cardRow(card.id)).focus_data, null)
    })
  })

  // Обёртка над app: после каждого запроса транзакции записи вызывает hook(text) — например, создаёт файл барьера «сразу после DML».
  // ── Обе выгрузки в одной записи: часть карточки компании и ключ registry ──────────────────────────────────
  describe('две части расширенных сведений: слияние в SQL, даты, очистка, пределы и замечания', () => {
    const DATE = '2026-12-10'
    const OLDER = '2026-12-09'
    const NEWER = '2026-12-11'
    const person = { position: 'Директор', name: 'Выдуман Пётр Петрович', inn: null, since: null }
    const registryPart = (over = {}) => ({
      enforcement: { count: 2, amount: '1500.50' }, otherInfo: 'МЕТКА-ДРУГАЯ-ИНФОРМАЦИЯ', supplierContracts: { amountRub: 120000, count: 3 },
      notes: null, warnings: [], truncated: {}, ...over,
    })
    const companyPart = (over = {}) => ({ version: 2, heads: [person], lists: [], warnings: [], truncated: {}, ...over })
    const companyValues = { enforcement: { count: null, amount: null }, company: { otherInfo: null } }
    let n = 0
    const registry = (ctx, inn, { date = DATE, details = registryPart(), over = {}, parsed } = {}) =>
      importFile(ctx, { bytes: book([fileRow({ inn, innRaw: inn, details, ...over })], parsed), date, name: `реестр-${++n}.xlsx` })
    const company = (ctx, inn, { date = DATE, details = companyPart(), over = {} } = {}) =>
      importFile(ctx, { bytes: book([fileRow({ inn, innRaw: inn, row: 1, details, values: companyValues, ...over })], { kind: 'company', sheet: 'Сводка и история' }), date, name: `компания-${++n}.xlsx` })
    const details = async (id) => (await cardRow(id)).focus_details

    it('реестр пишет только ключ registry: записи не было — {version: 2, reportDate: null}; следующий файл без столбца прежнее значение оставляет', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const first = await registry(ctx, card.inn)
      assert.equal(first.job.status, 'succeeded')
      assert.equal(first.job.result.updated, 1)
      assert.equal(first.job.result.detailsUpdated, undefined, 'сведения идут тем же UPDATE, что и отчёт')
      assert.deepEqual(await details(card.id), { version: 2, reportDate: null, registry: { ...registryPart(), reportDate: DATE } })
      const { otherInfo, ...less } = registryPart({ sites: ['example.invalid'] })
      await registry(ctx, card.inn, { date: NEWER, details: less })
      assert.deepEqual((await details(card.id)).registry, { ...registryPart({ sites: ['example.invalid'] }), reportDate: NEWER, keptDates: { otherInfo: DATE } },
        'слияние неглубокое: прежний ключ остался со своей датой')
      // Ключ есть в новом файле с пустой ячейкой — прежнее значение заменяется на «нет данных».
      await registry(ctx, card.inn, { date: '2026-12-12', details: registryPart({ enforcement: { count: null, amount: null }, otherInfo: null }) })
      const last = (await details(card.id)).registry
      assert.deepEqual([last.enforcement, last.otherInfo, last.sites], [{ count: null, amount: null }, null, ['example.invalid']])
      assert.deepEqual(last.keptDates, { sites: NEWER }, 'пришедший ключ из keptDates выбыл, не пришедший — получил дату прежней части')
    })

    it('даты и отметки усечения перенесённых ключей реестра: SQL даёт то же, что mergeRegistryPart; подтверждение той же датой записывается', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const files = [
        [OLDER, registryPart({ sites: ['a.invalid'], shares: ['доля'], truncated: { sites: 600, 'sites.x': 3, shares: 120 } })],
        [DATE, { shares: ['новая'], warnings: [], truncated: {} }],
        [NEWER, { notes: 'есть', warnings: [], truncated: {} }],
      ]
      let expected = null
      for (const [date, part] of files) {
        const { job } = await registry(ctx, card.inn, { date, details: part })
        assert.equal(job.status, 'succeeded')
        expected = mergeRegistryPart(expected, { ...part, reportDate: date })
        assert.deepEqual((await details(card.id)).registry, expected, date)
      }
      assert.deepEqual(expected.keptDates, { enforcement: OLDER, otherInfo: OLDER, supplierContracts: OLDER, sites: OLDER, shares: DATE })
      assert.deepEqual(expected.truncated, { sites: 600, 'sites.x': 3 })
      // Та же дата, значение то же, но ключ был перенесён со старой датой: файл его подтверждает — запись; повтор — без изменений.
      const confirm = { notes: 'есть', sites: ['a.invalid'], warnings: [], truncated: {} }
      const first = await registry(ctx, card.inn, { date: NEWER, details: confirm })
      assert.equal(first.job.result.detailsUpdated, 1)
      const stored = (await details(card.id)).registry
      assert.deepEqual(stored, mergeRegistryPart(expected, { ...confirm, reportDate: NEWER }))
      assert.equal('sites' in stored.keptDates, false)
      assert.equal('truncated' in stored && 'sites' in stored.truncated, false, 'ключ пришёл из файла — прежняя отметка не нужна')
      const repeat = await registry(ctx, card.inn, { date: NEWER, details: confirm })
      assert.deepEqual([repeat.job.result.unchanged, repeat.job.result.detailsUpdated], [1, undefined])
    })

    const fromRegistry = (paths, date) => Object.fromEntries(paths.map((path) => [path, { date, kind: 'registry' }]))

    it('карточка компании поверх реестра и наоборот: в focus_data остаётся то, чего в файле нет (row.present), с отметками source.kept (дата и вид) и source.absent', async () => {
      const companyPaths = FOCUS_BLOCK_PATHS.filter((p) => p !== 'company.otherInfo' && !p.startsWith('enforcement.'))
      const regOver = { present: [...FOCUS_BLOCK_PATHS], values: { enforcement: { count: 3, amount: '500.25' }, company: { otherInfo: 'Выдуманная другая информация', staff: 12 } } }
      const compOver = (present = companyPaths, staff = 77) => ({ present, values: { ...companyValues, company: { otherInfo: null, staff } } })
      for (const date of [NEWER, DATE]) {
        const ctx = makeFocus()
        const card = await seedCard()
        await registry(ctx, card.inn, { over: regOver })
        const comp = await company(ctx, card.inn, { date, over: compOver() })
        assert.deepEqual([comp.job.status, comp.job.result.updated], ['succeeded', 1])
        const { focus_data: data } = await cardRow(card.id)
        assert.deepEqual([data.enforcement, data.company.otherInfo, data.company.staff], [{ count: 3, amount: '500.25' }, 'Выдуманная другая информация', 77])
        assert.deepEqual([data.source.kind, data.source.kept, data.source.absent],
          ['company', fromRegistry(['company.otherInfo', 'enforcement.count', 'enforcement.amount'], DATE), []])
        const repeat = await company(ctx, card.inn, { date, over: compOver() })
        assert.deepEqual([repeat.job.result.unchanged, repeat.job.result.updated], [1, 0])
      }
      // Реестр без столбца численности поверх карточки компании.
      const ctx = makeFocus()
      const card = await seedCard()
      await company(ctx, card.inn, { over: compOver() })
      await registry(ctx, card.inn, {
        date: NEWER, over: { present: FOCUS_BLOCK_PATHS.filter((p) => p !== 'company.staff'), values: { ...regOver.values, company: { otherInfo: null, staff: null } } },
      })
      const { focus_data: data } = await cardRow(card.id)
      assert.deepEqual([data.source.kind, data.company.staff, data.source.kept], ['registry', 77, { 'company.staff': { date: DATE, kind: 'company' } }])
    })

    for (const [relation, second] of [['старше', OLDER], ['той же даты', DATE], ['новее', NEWER]]) {
      it(`карточка компании и затем реестр ${relation}; и наоборот: исп. производства, «Другая информация» и госзакупки не пропадают`, async () => {
        const ctx = makeFocus()
        // карточка → реестр
        const a = await seedCard()
        await company(ctx, a.inn)
        const reg = await registry(ctx, a.inn, { date: second })
        assert.equal(reg.job.status, 'succeeded')
        const rowA = await cardRow(a.id)
        assert.deepEqual(rowA.focus_details.registry, { ...registryPart(), reportDate: second })
        assert.deepEqual([rowA.focus_details.heads, rowA.focus_details.reportDate, rowA.focus_details.version], [[person], DATE, 2])
        assert.equal(reg.job.result.detailsUpdated, second === NEWER ? undefined : 1)
        assert.equal(rowA.focus_data.source.kind, second === NEWER ? 'registry' : 'company')
        // реестр → карточка
        const b = await seedCard()
        await registry(ctx, b.inn)
        const comp = await company(ctx, b.inn, { date: second })
        assert.equal(comp.job.status, 'succeeded')
        const rowB = await cardRow(b.id)
        assert.deepEqual(rowB.focus_details.registry, { ...registryPart(), reportDate: DATE }, 'часть реестра карточка компании сохраняет')
        assert.deepEqual([rowB.focus_details.heads, rowB.focus_details.reportDate], [[person], second])
        assert.equal(comp.job.result.detailsUpdated, second === OLDER ? 1 : undefined)
      })
    }

    it('повтор той же даты поверх записи v1 дописывает (карточка компании и реестр), второй повтор — без изменений и без записи', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      await company(ctx, card.inn)
      const v1 = { version: 1, reportDate: DATE, heads: [person], leasing: [{ number: 'Л-ВЫДУМ-1' }], ekg: null, warnings: [] }
      await q(`update public.counterparties set focus_details = $2::jsonb where id = $1`, [card.id, JSON.stringify(v1)])
      const again = await company(ctx, card.inn)
      assert.deepEqual([again.job.result.unchanged, again.job.result.detailsUpdated], [1, 1])
      const merged = await details(card.id)
      assert.deepEqual([merged.version, merged.leasing, merged.ekg], [2, v1.leasing, null], 'листов в новом файле нет — перенесены')
      const reg = await registry(ctx, card.inn)
      assert.deepEqual([reg.job.result.unchanged, reg.job.result.detailsUpdated], [1, 1], 'части реестра не было — дописана при той же дате')
      const stamp = (await cardRow(card.id)).updated_at.getTime()
      for (const repeat of [await company(ctx, card.inn), await registry(ctx, card.inn)]) {
        assert.equal(repeat.job.result.unchanged, 1)
        assert.equal(repeat.job.result.detailsUpdated, undefined)
      }
      assert.equal((await cardRow(card.id)).updated_at.getTime(), stamp, 'карточка не записывалась')
    })

    it('несколько строк реестра в одном пакете: части попадают в свои карточки; строка без details колонку не меняет', async () => {
      const ctx = makeFocus()
      const [a, b, c] = [await seedCard(), await seedCard(), await seedCard()]
      await company(ctx, c.inn)
      const before = await details(c.id)
      const row = (card, i, det) => fileRow({ inn: card.inn, innRaw: card.inn, row: i, ...(det ? { details: det } : {}) })
      const { job } = await importFile(ctx, { rows: [row(a, 2, registryPart({ otherInfo: 'А' })), row(b, 3, registryPart({ otherInfo: 'Б' })), row(c, 4, null)], date: NEWER })
      assert.equal(job.result.updated, 3)
      assert.equal((await details(a.id)).registry.otherInfo, 'А')
      assert.equal((await details(b.id)).registry.otherInfo, 'Б')
      assert.deepEqual(await details(c.id), before)
    })

    it('смена ИНН и КПП очищает всё, включая registry; журнал базы значений не содержит', async () => {
      const ctx = makeFocus()
      const card = await seedCard({ kpp: '770101001' })
      const fill = async () => {
        await company(ctx, card.inn)
        await registry(ctx, card.inn)
        assert.ok((await details(card.id)).registry)
      }
      await fill()
      await q(`update public.counterparties set kpp = '770101002' where id = $1`, [card.id])
      assert.equal(await details(card.id), null)
      await q(`update public.counterparties set kpp = '770101001' where id = $1`, [card.id])
      await fill()
      await q(`update public.counterparties set inn = $2 where id = $1`, [card.id, nextInn()])
      assert.equal(await details(card.id), null)
      const audit = (await q(`select coalesce(string_agg(changes::text, ' '), '') as t from osp_private.data_audit_log where table_name = 'counterparties' and row_id = $1`, [card.id]))[0].t
      for (const mark of ['МЕТКА-ДРУГАЯ-ИНФОРМАЦИЯ', 'Выдуман Пётр Петрович', 'supplierContracts']) assert.ok(!audit.includes(mark), mark)
      assert.ok(audit.includes('focus_details'), 'имя скрытого столбца названо')
    })

    it('итог задания: warned и unknownColumns — только когда есть; замечания строку не пропускают', async () => {
      const ctx = makeFocus()
      const card = await seedCard()
      const warnings = [{ code: 'authorizedCapital_invalid', field: 'authorizedCapital', column: 'H' }]
      const { job } = await registry(ctx, card.inn, { over: { warnings }, parsed: { unknownColumns: ['Новый выдуманный столбец', 'я'.repeat(300)] } })
      assert.equal(job.status, 'succeeded')
      assert.deepEqual([job.result.updated, job.result.skipped, job.result.warned], [1, 0, 1])
      assert.deepEqual(job.result.unknownColumns, ['Новый выдуманный столбец', 'я'.repeat(100)])
      const clean = await registry(ctx, card.inn, { date: NEWER, parsed: { unknownColumns: [] } })
      assert.equal('warned' in clean.job.result, false)
      assert.equal('unknownColumns' in clean.job.result, false)
    })

    it('до 20270410 (прежний предел 256 КиБ) крупные сведения — failed/details_unavailable без повторов и паузы; реестр и небольшие принимаются; после migrate файл применяется', async () => {
      const dir = path.join(ROOT, 'migration')
      const NAME = '20270410_counterparty_focus_details_limit'
      await q(`update public.counterparties set focus_details = null where octet_length(focus_details::text) > 262144`)
      psqlAt(stand.db.port, null, { file: path.join(dir, 'rollback', `${NAME}_rollback.sql`) })
      try {
        const ctx = makeFocus()
        const [a, b] = [await seedCard(), await seedCard()]
        const big = 'ж'.repeat(150000)
        for (const [card, run] of [[a, () => company(ctx, a.inn, { details: companyPart({ note: big }) })], [b, () => registry(ctx, b.inn, { details: registryPart({ notes: big }) })]]) {
          const { job, stats, jobId } = await run()
          assert.deepEqual([stats.outcomes, job.status, job.errorCode], [['failed'], 'failed', 'details_unavailable'])
          const raw = await jobRow(jobId)
          assert.deepEqual([raw.file_bytes, raw.attempts], [null, 1], 'закрыто сразу, файл очищен')
          const row = await cardRow(card.id)
          assert.deepEqual([row.focus_data, row.focus_details], [null, null], 'пакет откатился целиком')
        }
        assert.equal((await registry(ctx, a.inn)).job.status, 'succeeded', 'небольшие сведения принимаются, воркер не на паузе')
      } finally {
        psqlAt(stand.db.port, null, { file: path.join(dir, 'yandex', `${NAME}.sql`) })
      }
      const ctx = makeFocus()
      const card = await seedCard()
      const after = await company(ctx, card.inn, { details: companyPart({ note: 'ж'.repeat(150000) }) })
      assert.equal(after.job.status, 'succeeded')
      assert.equal((await details(card.id)).note.length, 150000)
    })
  })

  function hookedDb(hook) {
    return {
      ...app,
      write: (who, fn, opts) => app.write(who, (tx) => fn({ ...tx, query: async (text_, values) => { const r = await tx.query(text_, values); await hook(text_); return r } }), opts),
    }
  }
})
