// Связка ядра (runner.js): once и run — настройки, замок, буфер, журнал, status.json, остановка опроса при 401 и
// возобновление при смене ключа, остановка по сигналу, ключ не попадает ни в один файл.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { EXIT, runLoop, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { acquireLock } from '../../clients/doc-sync/lib/lock.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { baseConfig, fakeSleep, makeDirs, readAllFiles } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi, uuid } from './lib/fake-api.mjs'

const SECOND_KEY = 'osp_SecondKeyAfterRotation_abcdef0123'

describe('Связка ядра', () => {
  let api
  let dirs
  let keys
  let secret
  let base

  beforeEach(async () => {
    keys = [TEST_KEY]
    api = await startFakeApi({ keys })
    dirs = makeDirs()
    secret = createMemorySecretStore(TEST_KEY)
    base = { config: baseConfig({ apiBase: api.baseUrl, root: dirs.root }), paths: resolvePaths({ dataDir: dirs.dataDir }), secret, sleep: fakeSleep(), apiOptions: { maxPerMinute: null } }
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  const seed = () => {
    const c1 = api.addContract({ n: 134, type: 'dp' })
    const r1 = api.addRequest({ n: 1051, contractId: c1 })
    const r2 = api.addRequest({ n: 1052 })
    return { c1, r1, r2 }
  }
  const status = () => JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8'))
  const logRecords = () => fs.readdirSync(path.join(dirs.dataDir, 'logs')).flatMap((name) => fs.readFileSync(path.join(dirs.dataDir, 'logs', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
  // run с управляемым ходом: onSleep(n) вызывается вместо ожидания; сигнал останавливает цикл.
  const loop = async (onSleep, extra = {}) => {
    const controller = new AbortController()
    let n = 0
    const waits = []
    const sleep = async (ms, signal) => {
      waits.push(ms)
      n += 1
      await onSleep(n, controller)
      if (signal.aborted) throw new AbortedError()
    }
    const outcome = await runLoop({ ...base, ...extra, sleep, signal: controller.signal })
    return { outcome, waits }
  }

  it('once: первая выгрузка → код 0, пакеты и индекс в .sync, статус и журнал записаны, замок снят', async () => {
    seed()
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.OK)
    assert.equal(out.outcome, 'complete')
    assert.ok(fs.existsSync(path.join(dirs.root, '.sync', 'index.json')))
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 3)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
    const s = status()
    assert.equal(s.state, 'idle')
    assert.equal(s.stopped, null)
    assert.equal(s.lastCycle.outcome, 'complete')
    assert.equal(s.lastCycle.firstSync, true)
    assert.equal(s.lastCycle.counts.accepted, 3)
    assert.equal(s.counters.cycles, 1)
    assert.equal(s.counters.packages, 3)
    assert.ok(s.lastSuccessAt)
    assert.equal(s.pid, null)
    const events = logRecords().map((r) => r.event)
    assert.deepEqual(events.filter((e) => ['start', 'cycle_start', 'cycle_end', 'stop'].includes(e)), ['start', 'cycle_start', 'cycle_end', 'stop'])
  })

  it('once: повтор без изменений → 304, код 0, счётчик «без изменений»', async () => {
    seed()
    await runOnce(base)
    api.resetCalls()
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.OK)
    assert.equal(out.outcome, 'not_modified')
    assert.equal(api.calls.length, 1)
    assert.equal(status().counters.notModified, 1)
    assert.equal(status().counters.cycles, 2)
  })

  it('once: 401 → код 3, в status.json «опрос остановлен: <текст error>» с HTTP и code, индекс не тронут', async () => {
    seed()
    await runOnce(base)
    const indexBefore = fs.readFileSync(path.join(dirs.root, '.sync', 'index.json'), 'utf8')
    api.revokeKey()
    api.addRequest({ n: 1099 })
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.STOPPED)
    assert.equal(out.outcome, 'stopped')
    const s = status()
    assert.equal(s.state, 'stopped')
    assert.equal(s.stopped.message, 'опрос остановлен: Ключ API отозван')
    assert.equal(s.stopped.http, 401)
    assert.equal(s.stopped.code, 'OSP_API_KEY_REVOKED')
    assert.equal(s.errors.at(-1).http, 401)
    assert.equal(s.errors.at(-1).code, 'OSP_API_KEY_REVOKED')
    assert.equal(fs.readFileSync(path.join(dirs.root, '.sync', 'index.json'), 'utf8'), indexBefore)
    assert.ok(logRecords().some((r) => r.event === 'polling_stopped' && r.level === 'error'))
  })

  it('once: ключ не задан → код 3 без единого запроса к порталу', async () => {
    seed()
    base.secret = createMemorySecretStore()
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.STOPPED)
    assert.equal(api.calls.length, 0)
    assert.match(status().stopped.message, /ключ API не задан.*set-key/)
  })

  it('once: корень архива недоступен (нет диска, нет прав) — ошибка запуска, в журнале и статусе причина, запросов нет', async () => {
    const blocker = path.join(dirs.base, 'это-файл')
    fs.writeFileSync(blocker, 'x')
    await assert.rejects(runOnce({ ...base, config: { ...base.config, root: path.join(blocker, 'архив') } }), (err) => ['ENOTDIR', 'ENOENT', 'EEXIST'].includes(err.code))
    assert.equal(status().state, 'error')
    assert.match(status().errors.at(-1).message, /Запуск не удался/)
    assert.ok(logRecords().some((r) => r.event === 'start_failed'))
    assert.equal(api.calls.length, 0)
  })

  it('once: ошибка хранилища ключа (не расшифровывается) → код 3, текст в статусе', async () => {
    base.secret = { load: async () => { throw new Error('Ключ не расшифровывается (другая учётная запись)') }, save: async () => {}, remove: async () => {} }
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.STOPPED)
    assert.match(status().stopped.message, /не расшифровывается/)
    assert.equal(api.calls.length, 0)
  })

  it('once: сбой портала → код 1; частично принятое остаётся; ошибки в status.json с http и code', async () => {
    const ids = seed()
    base.apiOptions = { maxAttempts: 2, maxPerMinute: null }
    api.fault({ match: `/requests/${ids.r2}`, status: 503, code: 'OSP_UNAVAILABLE', times: 9 })
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.ERROR)
    assert.equal(out.outcome, 'partial')
    const s = status()
    assert.equal(s.lastCycle.outcome, 'partial')
    assert.equal(s.counters.partial, 1)
    assert.equal(s.errors.at(-1).http, 503)
    assert.equal(s.errors.at(-1).code, 'OSP_UNAVAILABLE')
    assert.equal(s.lastSuccessAt, null)
  })

  it('once: apply не справился → код 1, ошибка с сущностью в статусе', async () => {
    const ids = seed()
    const out = await runOnce({ ...base, apply: async ({ id }) => { if (id === ids.r1) throw new Error('занято') } })
    assert.equal(out.exitCode, EXIT.ERROR)
    assert.match(status().errors.at(-1).entity, new RegExp(ids.r1))
  })

  it('второй экземпляр при работающем первом: код 4, а замок первого цел', async () => {
    seed()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let entered
    const inside = new Promise((resolve) => { entered = resolve })
    const first = runOnce({ ...base, apply: async () => { entered(); await gate } })
    await inside
    const second = await runOnce(base)
    assert.equal(second.exitCode, EXIT.LOCKED)
    assert.ok(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')))
    // «Уже запущена другая копия» видно и в status.json, а состояние первой копии не затёрто.
    assert.match(status().otherInstance.message, /уже запущена/)
    assert.equal(status().state, 'syncing')
    assert.ok(logRecords().some((r) => r.event === 'lock_held'))
    release()
    assert.equal((await first).exitCode, EXIT.OK)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
    assert.equal(status().otherInstance, undefined, 'первая копия при следующей записи статуса убирает отметку')
  })

  it('протухший замок и следы оборванной записи при запуске убираются', async () => {
    seed()
    fs.mkdirSync(path.join(dirs.root, '.sync'), { recursive: true })
    fs.writeFileSync(path.join(dirs.root, '.sync', '.index.json.99.ab.tmp'), 'x')
    fs.writeFileSync(path.join(dirs.root, '.sync', 'doc-sync.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, token: 'мёртвый', bootTime: Date.now() }))
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.OK)
    assert.deepEqual(fs.readdirSync(path.join(dirs.root, '.sync')).filter((n) => n.endsWith('.tmp')), [])
  })

  it('run: цикл каждые pollMinutes, остановка по сигналу — код 0, замок снят, в журнале причина signal', async () => {
    seed()
    const { outcome, waits } = await loop(async (n, controller) => {
      if (n === 1) api.addRequest({ n: 1100 })
      if (n === 3) controller.abort()
    })
    assert.equal(outcome.exitCode, EXIT.OK)
    assert.deepEqual(waits, [300_000, 300_000, 300_000])
    assert.equal(status().counters.cycles, 3)
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 4, 'изменение, появившееся между циклами, подхвачено')
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
    assert.equal(logRecords().find((r) => r.event === 'stop').reason, 'signal')
  })

  it('run: настоящая пауза прерывается сигналом сразу, а не через pollMinutes', async () => {
    seed()
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 150)
    const out = await runLoop({ ...base, sleep: undefined, signal: controller.signal })
    assert.equal(out.exitCode, EXIT.OK)
    assert.ok(Date.now() - started < 5000)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
  })

  it('run: сигнал посреди цикла — цикл прерывается на границе пакета, ETag не сохранён, замок снят', async () => {
    seed()
    const controller = new AbortController()
    const out = await runLoop({ ...base, signal: controller.signal, apply: async () => { controller.abort() } })
    assert.equal(out.exitCode, EXIT.OK)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'index.json')), false)
    assert.equal(status().state, 'idle')
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
  })

  it('run: после 401 опрос остановлен и запросов нет, пока ключ тот же; новый ключ снимает остановку без перезапуска', async () => {
    seed()
    api.revokeKey()
    let callsAtStop = null
    const { outcome } = await loop(async (n, controller) => {
      if (n === 1) {
        assert.equal(status().state, 'stopped')
        callsAtStop = api.calls.length
      }
      if (n === 4) {
        assert.equal(api.calls.length, callsAtStop, 'три интервала подряд — ни одного запроса с отозванным ключом')
        keys.push(SECOND_KEY)
        await secret.save(SECOND_KEY)
      }
      if (n === 5) {
        assert.equal(status().state, 'idle')
        assert.equal(status().stopped, null)
        controller.abort()
      }
    })
    assert.equal(outcome.exitCode, EXIT.OK)
    assert.equal(callsAtStop, 1)
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 3, 'после смены ключа выгрузка прошла')
    assert.ok(logRecords().some((r) => r.event === 'polling_resumed'))
    assert.equal(status().lastCycle.outcome, 'complete')
  })

  it('run: ключ не задан — процесс ждёт и подхватывает ключ, заданный позже', async () => {
    seed()
    base.secret = createMemorySecretStore()
    const { outcome } = await loop(async (n, controller) => {
      if (n === 2) await base.secret.save(TEST_KEY)
      if (n === 3) controller.abort()
    })
    assert.equal(outcome.exitCode, EXIT.OK)
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 3)
  })

  it('прокси задан, а процесс запущен без --use-env-proxy: предупреждение в журнале; с флагом окружения — тихо', async () => {
    await runOnce({ ...base, config: { ...base.config, proxy: 'http://proxy.local:3128' }, env: {} })
    assert.ok(logRecords().some((r) => r.event === 'proxy_not_active'))
    fs.rmSync(path.join(dirs.dataDir, 'logs'), { recursive: true })
    await runOnce({ ...base, config: { ...base.config, proxy: 'http://proxy.local:3128' }, env: { NODE_USE_ENV_PROXY: '1' } })
    assert.ok(!logRecords().some((r) => r.event === 'proxy_not_active'))
  })

  it('фабрики makeApply и makeReconcile получают { api, buffer, log, config, paths } и подставляют свои apply и reconcile', async () => {
    const ids = seed()
    let deps = null
    let reconcileDeps = null
    const seen = []
    const out = await runOnce({
      ...base,
      makeApply: (d) => {
        deps = d
        return async ({ id, ctx }) => {
          seen.push([id, typeof ctx.api.getMe, Object.keys(ctx.buffer).sort().join()])
          await ctx.checkpointLayout({ folder: 'F', files: {} })
          return { layout: { folder: 'итог', files: {} } }
        }
      },
      makeReconcile: (d) => {
        reconcileDeps = d
        return async (ctx) => { assert.equal(ctx.reason, 'reconcile') }
      },
    })
    assert.equal(out.exitCode, EXIT.OK)
    assert.deepEqual(Object.keys(deps).sort(), ['api', 'buffer', 'config', 'log', 'paths'])
    assert.equal(deps.config, base.config)
    assert.equal(deps.paths, base.paths)
    assert.equal(typeof deps.api.stream, 'function')
    assert.deepEqual(Object.keys(deps.buffer).sort(), ['listCheckpoints', 'listEntities', 'readEntity', 'readLayout', 'updateLayout'])
    assert.equal(typeof deps.log.info, 'function')
    assert.equal(reconcileDeps.api, deps.api, 'фабрики получают один и тот же клиент API')
    assert.equal(seen.length, 3)
    assert.ok(seen.every(([, getMe, keys]) => getMe === 'function' && keys === 'listCheckpoints,listEntities,readEntity,readLayout,updateLayout'))
    const record = JSON.parse(fs.readFileSync(path.join(dirs.root, '.sync', 'entities', `request-${ids.r1}.json`), 'utf8'))
    assert.equal(record.layout.folder, 'итог')
  })

  it('готовые apply и reconcile важнее фабрик', async () => {
    seed()
    let factoryCalled = false
    const calls = []
    await runOnce({ ...base, apply: async ({ id }) => { calls.push(id) }, makeApply: () => { factoryCalled = true } })
    assert.equal(factoryCalled, false)
    assert.equal(calls.length, 3)
  })

  it('run: Retry-After сверх интервала откладывает следующий цикл не меньше чем на него', async () => {
    seed()
    api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', retryAfter: 900 })
    const { waits } = await loop(async (n, controller) => { if (n === 2) controller.abort() })
    assert.deepEqual(waits, [900_000, 300_000], 'после отказа ждём 15 минут, после успеха — обычный интервал')
    assert.equal(api.calls.filter((c) => c.path.endsWith('/index')).length, 2)
    assert.ok(logRecords().some((r) => r.event === 'next_cycle_delayed' && r.delayMs === 900_000))
    assert.equal(status().errors.find((e) => e.http === 503).retryAfterMs, 900_000)
  })

  it('run: Retry-After 99999999 режется до часа, а отложенный цикл виден в status.json как nextCycleAt', async () => {
    seed()
    const fixed = new Date('2026-12-14T10:00:00.000Z')
    api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', retryAfter: 99_999_999 })
    const marks = []
    const { waits } = await loop(async (n, controller) => {
      marks.push(status().nextCycleAt)
      if (n === 2) controller.abort()
    }, { now: () => fixed })
    assert.deepEqual(waits, [3_600_000, 300_000], 'час, а не 27 часов и не 1 мс от переполнения таймера')
    assert.deepEqual(marks, ['2026-12-14T11:00:00.000Z', '2026-12-14T10:05:00.000Z'])
    assert.equal(status().nextCycleAt, null, 'после остановки следующего цикла нет')
    assert.ok(logRecords().some((r) => r.event === 'next_cycle_delayed' && r.delayMs === 3_600_000))
    assert.equal(status().errors.find((e) => e.http === 503).retryAfterMs, 3_600_000)
  })

  it('run: 403 с HTML от прокси опрос не останавливает — следующий цикл повторяет; once отвечает кодом 1, а не 3', async () => {
    seed()
    api.fault({ match: '/index', status: 403, html: true, times: 2 })
    const { outcome } = await loop(async (n, controller) => {
      assert.notEqual(status().state, 'stopped')
      if (n === 3) controller.abort()
    })
    assert.equal(outcome.exitCode, EXIT.OK)
    assert.equal(status().stopped, null)
    assert.equal(status().counters.failed, 2)
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 3, 'когда прокси починили, выгрузка прошла')
    assert.equal(logRecords().filter((r) => r.event === 'polling_stopped').length, 0)

    api.fault({ match: '/index', status: 401, html: true })
    const once = await runOnce(base)
    assert.equal(once.exitCode, EXIT.ERROR)
    assert.equal(status().state, 'idle')
  })

  it('ключ не попадает ни в журнал, ни в status.json, ни в .sync: поиск строки ключа и её base64 по всем файлам', async () => {
    const ids = seed()
    // Сбои разных видов, в том числе ответ сервера, повторяющий ключ в тексте ошибки.
    api.fault({ match: '/index', status: 400, code: 'OSP_BAD_REQUEST', error: `Неверный заголовок X-API-Key: ${TEST_KEY}` })
    await runOnce(base)
    api.fault({ match: `/requests/${ids.r1}`, corrupt: true, times: 3 })
    api.fault({ match: `/requests/${ids.r2}`, status: 429, retryAfter: 1 })
    api.fault({ match: `/contracts/${ids.c1}`, drop: true })
    await runOnce(base)
    await runOnce(base)
    api.revokeKey()
    api.addRequest({ n: 2000 })
    await runOnce(base)
    const b64 = Buffer.from(TEST_KEY).toString('base64')
    const files = [...readAllFiles(dirs.dataDir), ...readAllFiles(dirs.root)]
    assert.ok(files.length >= 6, `проверено файлов: ${files.length}`)
    for (const { file, text } of files) {
      assert.ok(!text.includes(TEST_KEY), `ключ найден в ${file}`)
      assert.ok(!text.includes(b64), `base64 ключа найден в ${file}`)
      assert.ok(!text.includes('osp_FakeKey'), `префикс ключа найден в ${file}`)
    }
    assert.ok(files.some((f) => f.file.endsWith('status.json')) && files.some((f) => /doc-sync-.*\.log$/.test(f.file)) && files.some((f) => f.file.endsWith('index.json')))
  })

  it('все запросы цикла идут по GET с ключом в заголовке и без перенаправлений; метода, кроме GET, у программы нет', async () => {
    seed()
    await runOnce(base)
    assert.ok(api.calls.length > 0)
    for (const call of api.calls) {
      assert.equal(call.method, 'GET')
      assert.equal(call.keyOk, true)
      assert.ok(!/key=/i.test(call.url))
      assert.match(call.userAgent, /^osp-doc-sync\/\d+\.\d+\.\d+$/)
    }
    assert.equal(uuid(1).length, 36)
  })
})
