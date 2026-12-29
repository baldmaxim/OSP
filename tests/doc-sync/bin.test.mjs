// Командная строка (bin/doc-sync.js и lib/cli.js): разбор команд, once и run через main() с внедрёнными зависимостями,
// отдельный процесс для кодов выхода. Ключа в аргументах нет и быть не может.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../../clients/doc-sync/lib/cli.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { fakeSleep, makeDirs } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi } from './lib/fake-api.mjs'

const BIN = fileURLToPath(new URL('../../clients/doc-sync/bin/doc-sync.js', import.meta.url))
const collector = () => { const chunks = []; return { write: (text) => { chunks.push(String(text)); return true }, text: () => chunks.join('') } }
const run = (args, env = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })

describe('Командная строка: отдельный процесс', () => {
  it('без команды — справка и код 2; help и --version — код 0', () => {
    const none = run([])
    assert.equal(none.status, 2)
    assert.match(none.stdout, /once/)
    assert.match(none.stdout, /run/)
    assert.equal(run(['help']).status, 0)
    const version = run(['--version'])
    assert.equal(version.status, 0)
    assert.equal(version.stdout.trim(), JSON.parse(fs.readFileSync(path.join(path.dirname(BIN), '..', 'package.json'), 'utf8')).version)
  })

  it('запуск через символьную ссылку на файл или на папку работает так же, как прямой (раньше молча ничего не делал, код 0)', () => {
    const dirs = makeDirs()
    try {
      const version = JSON.parse(fs.readFileSync(path.join(path.dirname(BIN), '..', 'package.json'), 'utf8')).version
      const fileLink = path.join(dirs.base, 'doc-sync-link.js')
      const dirLink = path.join(dirs.base, 'linked-app')
      fs.symlinkSync(BIN, fileLink)
      fs.symlinkSync(path.join(path.dirname(BIN), '..'), dirLink, 'junction')
      for (const target of [fileLink, path.join(dirLink, 'bin', 'doc-sync.js')]) {
        const out = spawnSync(process.execPath, [target, '--version'], { encoding: 'utf8' })
        assert.equal(out.status, 0, `${target}: ${out.stderr}`)
        assert.equal(out.stdout.trim(), version, target)
      }
      // Не «--version»: команда должна действительно выполниться через ссылку (без настроек — код 1 с путём к config.json).
      const viaLink = spawnSync(process.execPath, [fileLink, 'once'], { encoding: 'utf8', env: { ...process.env, OSP_DOC_SYNC_HOME: dirs.dataDir } })
      assert.equal(viaLink.status, 1)
      assert.match(viaLink.stderr, /файла настроек нет/)
    } finally {
      dirs.cleanup()
    }
  })

  it('неизвестная команда — код 2', () => {
    const out = run(['launch'])
    assert.equal(out.status, 2)
    assert.match(out.stderr, /Неизвестная команда/)
  })

  it('заглушек больше нет: команды установки и состояние — настоящие (неизвестный параметр — код 2, состояние без данных — код 0)', () => {
    const dirs = makeDirs()
    try {
      for (const command of ['check', 'set-key', 'install', 'uninstall']) {
        const out = run([command, '--нет-такого'])
        assert.equal(out.status, 2, command)
        assert.doesNotMatch(out.stderr, /будет на этапе/, command)
      }
      const status = run(['status'], { OSP_DOC_SYNC_HOME: dirs.dataDir })
      assert.equal(status.status, 0, status.stderr)
      assert.doesNotMatch(status.stderr, /будет на этапе/)
    } finally {
      dirs.cleanup()
    }
  })

  it('команды «ИИ-анализа» есть в справке, неизвестный параметр — код 2, вне Windows — код 1 без изменений', () => {
    const help = run(['help']).stdout
    for (const command of ['analysis-setup', 'analysis-check']) {
      assert.match(help, new RegExp(`^\\s+${command}\\s`, 'm'))
      assert.equal(run([command, '--лишнее']).status, 2)
      if (process.platform === 'win32') continue
      const result = run([command])
      assert.equal(result.status, 1)
      assert.match(result.stderr, /работает только в Windows/)
    }
  })

  it('once без настроек — код 1 и понятный текст с путём к config.json', () => {
    const dirs = makeDirs()
    try {
      const out = run(['once'], { OSP_DOC_SYNC_HOME: dirs.dataDir })
      assert.equal(out.status, 1)
      assert.match(out.stderr, /файла настроек нет/)
      assert.ok(out.stderr.includes(path.join(dirs.dataDir, 'config.json')))
    } finally {
      dirs.cleanup()
    }
  })

  it('аргументы после once и run отвергаются: ключ в командной строке не принимается и не печатается', () => {
    const out = run(['once', TEST_KEY])
    assert.equal(out.status, 2)
    assert.ok(!out.stdout.includes(TEST_KEY) && !out.stderr.includes(TEST_KEY))
    assert.match(out.stderr, /Ключ API в командной строке не передаётся/)
  })
})

describe('Командная строка: once и run внутри процесса теста', () => {
  let api
  let dirs
  let env
  beforeEach(async () => {
    api = await startFakeApi()
    dirs = makeDirs()
    fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ apiBase: api.baseUrl, root: dirs.root, pollMinutes: 5 }))
    env = { OSP_DOC_SYNC_HOME: dirs.dataDir }
    api.addContract({ n: 134, type: 'dp' })
    api.addRequest({ n: 1051 })
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  it('once: цикл, итог на stdout, код 0; второй запуск сообщает об отсутствии изменений', async () => {
    const out = collector()
    const err = collector()
    const deps = { secret: createMemorySecretStore(TEST_KEY), sleep: fakeSleep(), apiOptions: { maxPerMinute: null } }
    assert.equal(await main(['once'], { env, stdout: out, stderr: err, deps }), 0)
    assert.match(out.text(), /Цикл: complete\. В индексе: заявок 1, записей реестра 1; принято пакетов 2; ошибок 0/)
    const again = collector()
    assert.equal(await main(['once'], { env, stdout: again, stderr: err, deps }), 0)
    assert.match(again.text(), /Изменений на портале нет \(304\)/)
  })

  it('once: отозванный ключ — код 3 и текст сервера на stderr', async () => {
    api.revokeKey()
    const err = collector()
    const code = await main(['once'], { env, stdout: collector(), stderr: err, deps: { secret: createMemorySecretStore(TEST_KEY), sleep: fakeSleep(), apiOptions: { maxPerMinute: null } } })
    assert.equal(code, 3)
    assert.match(err.text(), /Опрос остановлен: Ключ API отозван/)
    assert.ok(!err.text().includes(TEST_KEY))
  })

  it('run: цикл, затем сигнал SIGTERM — корректная остановка с кодом 0; обработчики сигналов сняты', async () => {
    const proc = new EventEmitter()
    const err = collector()
    const sleep = async (ms, signal) => {
      proc.emit('SIGTERM')
      if (signal.aborted) throw new AbortedError()
    }
    const deps = { secret: createMemorySecretStore(TEST_KEY), sleep, processLike: proc, apiOptions: { maxPerMinute: null } }
    const code = await main(['run'], { env, stdout: collector(), stderr: err, deps })
    assert.equal(code, 0)
    assert.match(err.text(), /Получен сигнал SIGTERM/)
    assert.equal(proc.listenerCount('SIGTERM') + proc.listenerCount('SIGINT') + proc.listenerCount('SIGBREAK'), 0)
    assert.equal(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).length, 2)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
  })

  it('once с неверными настройками — код 1, все замечания в stderr', async () => {
    fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ root: dirs.root, downloads: 9, apiKey: 'x' }))
    const err = collector()
    const code = await main(['once'], { env, stdout: collector(), stderr: err, deps: { secret: createMemorySecretStore(TEST_KEY) } })
    assert.equal(code, 1)
    assert.match(err.text(), /не больше 4/)
    assert.match(err.text(), /ключа API и других секретов/)
  })
})

describe('Командная строка: остановка настоящего процесса по сигналу', () => {
  it('run получает SIGTERM посреди ожидания следующего цикла: выходит с кодом 0, замок снят, в журнале причина signal', { skip: process.platform === 'win32' && 'Windows не доставляет SIGTERM процессу Node' }, async () => {
    const api = await startFakeApi()
    const dirs = makeDirs()
    try {
      api.addRequest({ n: 1051 })
      fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ apiBase: api.baseUrl, root: dirs.root, pollMinutes: 5 }))
      const child = spawn(process.execPath, [fileURLToPath(new URL('./lib/run-child.mjs', import.meta.url))], { env: { ...process.env, OSP_DOC_SYNC_HOME: dirs.dataDir }, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
      // Ждём первый завершённый цикл: дальше процесс спит до следующего опроса через 5 минут.
      const statusFile = path.join(dirs.dataDir, 'status.json')
      const deadline = Date.now() + 15_000
      for (;;) {
        let done = false
        try { done = JSON.parse(fs.readFileSync(statusFile, 'utf8')).lastCycle?.outcome === 'complete' } catch { /* файла ещё нет */ }
        if (done) break
        assert.ok(Date.now() < deadline, `первый цикл не завершился за 15 с: ${stderr}`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const started = Date.now()
      child.kill('SIGTERM')
      const { code, signal } = await exited
      assert.equal(signal, null)
      assert.equal(code, 0, stderr)
      assert.ok(Date.now() - started < 10_000, 'остановка не ждёт следующего опроса')
      assert.match(stderr, /Получен сигнал SIGTERM/)
      assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
      const records = fs.readdirSync(path.join(dirs.dataDir, 'logs')).flatMap((name) => fs.readFileSync(path.join(dirs.dataDir, 'logs', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
      assert.equal(records.find((r) => r.event === 'stop').reason, 'signal')
      assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).state, 'idle')
    } finally {
      await api.close()
      dirs.cleanup()
    }
  })
})
