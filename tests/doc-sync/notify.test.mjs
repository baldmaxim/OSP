// Уведомление об остановке опроса из-за ключа (notify.js, runner.js): Windows — PowerShell с неизменным сценарием, текст через stdin,
// один раз на остановку; прочие системы — только журнал; сбой уведомления — только журнал; ключа нет ни в аргументах, ни в stdin.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { NOTIFY_SCRIPT, NOTIFY_TITLE, createNotifier, notifyPayload } from '../../clients/doc-sync/lib/notify.js'
import { EXIT, runLoop, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { SecretError, createMemorySecretStore, powerShellArgs } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { baseConfig, fakeSleep, makeDirs, memoryLog } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi } from './lib/fake-api.mjs'

const NEW_KEY = 'osp_SecondKeyAfterRotation_abcdef0123'
const SYSTEM_ROOT = 'C:\\Windows'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

// PowerShell, которого нет: запоминает запуски и всё, что записано в stdin. exit — код завершения; hang — не завершается сам.
function fakePowerShell({ exit = 0, stderr = '', hang = false, throws = null, error = null } = {}) {
  const calls = []
  const spawn = (command, args, options) => {
    if (throws) throw throws
    const child = new EventEmitter()
    const chunks = []
    child.stdin = new Writable({ write(chunk, enc, cb) { chunks.push(chunk); cb() } })
    child.stderr = new PassThrough()
    child.killed = false
    child.kill = () => {
      child.killed = true
      setImmediate(() => child.emit('close', null))
      return true
    }
    calls.push({ command, args, options, child, stdin: () => Buffer.concat(chunks).toString('utf8') })
    if (error) setImmediate(() => child.emit('error', error))
    else if (!hang) {
      child.stdin.on('finish', () => setImmediate(() => {
        if (stderr) child.stderr.write(stderr)
        child.emit('close', exit)
      }))
    }
    return child
  }
  spawn.calls = calls
  return spawn
}
const decode = (call) => JSON.parse(Buffer.from(call.stdin(), 'base64').toString('utf8'))

describe('Уведомление: notify.js', () => {
  it('Windows: один запуск PowerShell по абсолютному пути, неизменный сценарий в -Command, текст и заголовок — только через stdin в base64', async () => {
    const spawn = fakePowerShell()
    const log = memoryLog()
    const notifier = createNotifier({ platform: 'win32', spawn, env: { SystemRoot: SYSTEM_ROOT }, log })
    assert.equal(notifier.enabled, true)
    assert.equal(await notifier.notify({ text: 'Опрос остановлен: Ключ API отозван' }), true)
    assert.equal(spawn.calls.length, 1)
    const call = spawn.calls[0]
    assert.equal(call.command, POWERSHELL)
    assert.deepEqual(call.args, powerShellArgs(NOTIFY_SCRIPT))
    assert.deepEqual(call.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
    assert.equal(call.options.windowsHide, true)
    assert.notEqual(call.options.shell, true)
    // Сценарий неизменный: текст уведомления в нём не встречается ни целиком, ни частью.
    assert.ok(!call.args.join('\n').includes('Ключ API отозван'))
    assert.ok(!NOTIFY_SCRIPT.includes('отозван'))
    assert.ok(!/[^\x20-\x7e]/.test(call.stdin()), 'stdin — чистый ASCII (base64): кодовая страница консоли не искажает кириллицу')
    assert.deepEqual(decode(call), { title: NOTIFY_TITLE, text: 'Опрос остановлен: Ключ API отозван' })
    assert.deepEqual(log.records.filter((r) => r.event === 'notify_failed'), [])
  })

  it('прочие системы: PowerShell не запускается, уведомитель выключен (остаётся журнал)', async () => {
    const spawn = fakePowerShell()
    const notifier = createNotifier({ platform: 'linux', spawn })
    assert.equal(notifier.enabled, false)
    assert.equal(await notifier.notify({ text: 'x' }), false)
    assert.equal(spawn.calls.length, 0)
  })

  it('ключ из известных секретов, длинные base64-подобные строки и переводы строк из текста убираются; текст и заголовок укорочены', () => {
    const payload = notifyPayload({ text: `Ключ ${TEST_KEY}\nи ещё ${'A'.repeat(60)} длинно ${'я'.repeat(400)}` }, [TEST_KEY])
    const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))
    assert.ok(!decoded.text.includes(TEST_KEY))
    assert.ok(!decoded.text.includes('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))
    assert.ok(!decoded.text.includes('\n'))
    assert.ok(decoded.text.length <= 250 && decoded.title.length <= 60)
  })

  it('сбои уведомления (код выхода, запуск, событие error, таймаут) только в журнал, наружу не бросаются, ключа в записи нет', async () => {
    for (const [name, opts, expected] of [
      ['код выхода', { exit: 1, stderr: `Add-Type: ограниченный режим языка ${TEST_KEY}` }, /завершился с кодом 1/],
      ['запуск', { throws: new Error(`spawn powershell.exe ENOENT ${TEST_KEY}`) }, /ENOENT/],
      ['событие error', { error: new Error('EACCES') }, /не удалось запустить PowerShell: EACCES/],
    ]) {
      const log = memoryLog()
      const notifier = createNotifier({ platform: 'win32', spawn: fakePowerShell(opts), env: { SystemRoot: SYSTEM_ROOT }, log, secrets: () => [TEST_KEY] })
      assert.equal(await notifier.notify({ text: 'Опрос остановлен' }), false, name)
      const failed = log.records.filter((r) => r.event === 'notify_failed')
      assert.equal(failed.length, 1, name)
      assert.match(failed[0].message, expected, name)
      assert.ok(!JSON.stringify(log.records).includes(TEST_KEY), `${name}: ключ в журнале`)
    }
  })

  it('зависший PowerShell снимается по таймауту; остановка программы тоже прерывает уведомление', async () => {
    const log = memoryLog()
    const spawn = fakePowerShell({ hang: true })
    const notifier = createNotifier({ platform: 'win32', spawn, env: { SystemRoot: SYSTEM_ROOT }, log, timeoutMs: 30 })
    assert.equal(await notifier.notify({ text: 'x' }), false)
    assert.equal(spawn.calls[0].child.killed, true)
    assert.match(log.records.at(-1).message, /не ответил вовремя/)

    const controller = new AbortController()
    const second = fakePowerShell({ hang: true })
    const waiting = createNotifier({ platform: 'win32', spawn: second, env: { SystemRoot: SYSTEM_ROOT }, log, timeoutMs: 60_000 }).notify({ text: 'x', signal: controller.signal })
    controller.abort()
    assert.equal(await waiting, false)
    assert.equal(second.calls[0].child.killed, true)
  })
})

describe('Уведомление в программе (run)', () => {
  let api
  let dirs
  let keys
  let secret
  let base
  let spawn

  const logRecords = () => fs.readdirSync(path.join(dirs.dataDir, 'logs')).flatMap((name) => fs.readFileSync(path.join(dirs.dataDir, 'logs', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
  const loop = async (onSleep, extra = {}) => {
    const controller = new AbortController()
    let n = 0
    const sleep = async (ms, signal) => {
      n += 1
      await onSleep(n, controller)
      if (signal.aborted) throw new AbortedError()
    }
    return runLoop({ ...base, ...extra, sleep, signal: controller.signal })
  }

  beforeEach(async () => {
    keys = [TEST_KEY]
    api = await startFakeApi({ keys })
    dirs = makeDirs()
    secret = createMemorySecretStore(TEST_KEY)
    spawn = fakePowerShell()
    base = {
      config: baseConfig({ apiBase: api.baseUrl, root: dirs.root }), paths: resolvePaths({ dataDir: dirs.dataDir }), secret, sleep: fakeSleep(),
      apiOptions: { maxPerMinute: null }, notifyDeps: { platform: 'win32', spawn, env: { SystemRoot: SYSTEM_ROOT } },
    }
    api.addRequest({ n: 1051 })
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  it('401 при опросе: одно уведомление с текстом error, сколько бы циклов ни прошло, пока ключ не заменят; новая остановка — новое уведомление', async () => {
    keys.push(NEW_KEY)
    const out = await loop(async (n, controller) => {
      if (n === 1) { api.revokeKey(); return } // опрос остановится на втором цикле
      if (n === 2 || n === 3) { assert.equal(spawn.calls.length, 1, `после остановки и пустых проходов (${n}) уведомление одно`); return }
      if (n === 4) { await secret.save(NEW_KEY); return } // ключ заменён: опрос возобновляется
      if (n === 5) { assert.equal(spawn.calls.length, 1); api.revokeKey(NEW_KEY); return }
      assert.equal(spawn.calls.length, 2, 'вторая остановка — второе уведомление')
      controller.abort()
    })
    assert.equal(out.exitCode, EXIT.OK)
    const first = decode(spawn.calls[0])
    assert.equal(first.title, NOTIFY_TITLE)
    assert.match(first.text, /^Опрос остановлен: Ключ API отозван\./)
    assert.match(first.text, /Сменить ключ/)
    for (const call of spawn.calls) {
      assert.equal(call.command, POWERSHELL)
      assert.deepEqual(call.args, powerShellArgs(NOTIFY_SCRIPT))
      assert.ok(!call.args.join('\n').includes(TEST_KEY) && !call.args.join('\n').includes(NEW_KEY), 'ключа в аргументах нет')
      assert.ok(!call.stdin().includes(TEST_KEY) && !JSON.stringify(decode(call)).includes(TEST_KEY) && !JSON.stringify(decode(call)).includes(NEW_KEY), 'ключа в stdin нет')
    }
    assert.equal(logRecords().filter((r) => r.event === 'polling_stopped').length, 2)
  })

  it('ключа нет в хранилище: уведомление при запуске с текстом про set-key', async () => {
    base.secret = createMemorySecretStore()
    await loop(async (n, controller) => { controller.abort() })
    assert.equal(spawn.calls.length, 1)
    assert.match(decode(spawn.calls[0]).text, /^Опрос остановлен: ключ API не задан\. Задайте его \(«Сменить ключ\.cmd»\)\.$/)
  })

  it('ключ есть, но не расшифровывается (другая учётная запись, ограниченный режим PowerShell): своя причина и свой текст уведомления', async () => {
    base.secret = { kind: 'test', async load() { throw new SecretError('Ключ не расшифровывается (другая учётная запись или ограниченный режим PowerShell)') }, async save() {}, async remove() {} }
    await loop(async (n, controller) => { controller.abort() })
    assert.equal(spawn.calls.length, 1)
    const text = decode(spawn.calls[0]).text
    assert.match(text, /^Опрос остановлен: ключ не расшифровывается\. Запустите программу под той же учётной записью Windows, под которой задан ключ, или задайте ключ заново/)
    assert.ok(!text.includes(TEST_KEY))
    assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8')).stopped.reason, 'key_unreadable')
    assert.equal(logRecords().find((r) => r.event === 'polling_stopped').reason, 'key_unreadable')
  })

  it('текст ответа с ключом внутри в уведомление не попадает', async () => {
    api.fault({ match: '/index', status: 401, code: 'OSP_API_KEY_INVALID', error: `Ключ ${TEST_KEY} не принят`, times: 99 })
    await loop(async (n, controller) => { controller.abort() })
    assert.equal(spawn.calls.length, 1)
    const call = spawn.calls[0]
    assert.ok(!decode(call).text.includes(TEST_KEY))
    assert.match(decode(call).text, /не принят/)
    assert.ok(!call.args.join('\n').includes(TEST_KEY))
    assert.ok(!JSON.stringify(logRecords()).includes(TEST_KEY))
  })

  it('на системе не Windows уведомления нет: остановка видна в журнале и в status.json', async () => {
    base.notifyDeps = { platform: 'linux', spawn }
    api.revokeKey()
    await loop(async (n, controller) => { controller.abort() })
    assert.equal(spawn.calls.length, 0)
    assert.ok(logRecords().some((r) => r.event === 'polling_stopped' && r.level === 'error'))
    assert.match(JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8')).stopped.message, /опрос остановлен: Ключ API отозван/)
  })

  it('сбой PowerShell не останавливает программу: опрос остановлен как обычно, причина сбоя уведомления — в журнале', async () => {
    spawn = fakePowerShell({ exit: 1, stderr: 'ConstrainedLanguage' })
    base.notifyDeps = { platform: 'win32', spawn, env: { SystemRoot: SYSTEM_ROOT } }
    api.revokeKey()
    const out = await loop(async (n, controller) => { if (n >= 2) controller.abort() })
    assert.equal(out.exitCode, EXIT.OK)
    assert.equal(spawn.calls.length, 1)
    const failed = logRecords().filter((r) => r.event === 'notify_failed')
    assert.equal(failed.length, 1)
    assert.match(failed[0].message, /ConstrainedLanguage/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8')).state, 'stopped')
  })

  it('once уведомления не показывает: человек видит код 3 и текст в консоли', async () => {
    api.revokeKey()
    const out = await runOnce(base)
    assert.equal(out.exitCode, EXIT.STOPPED)
    assert.equal(spawn.calls.length, 0)
  })
})
