// Очередь ИИ (ai.js, runner.js): постановка по этапам и видам изменений, исходное состояние без ИИ, запуск команды с переменными и
// рабочей папкой, ключа нет в окружении и аргументах команды, ошибка и таймаут не останавливают выгрузку, повтор не чаще раза в час и
// не больше 3 попыток, один запуск за раз, очередь переживает перезапуск, остановка по сигналу. Настоящие процессы (node) в роли
// «команды ИИ»; окружение, время и порт фальшивого API подставлены.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn as spawnChild } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { AI_QUEUE_FILE, ARG_PLACEHOLDERS, INSPECT_SCRIPT, KILL_GRACE_MS, MAX_ATTEMPTS, aiEnvironment, aiReasons, createAiQueue, createAiRunner, createAiService, inspectProcess, substituteArgs, terminateTree } from '../../clients/doc-sync/lib/ai.js'
import { defaultConfig, resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { EXIT, runLoop, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore, powerShellArgs } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { baseConfig, fakeSleep, makeDirs, memoryLog, readAllFiles, storedFile, treeOf } from './lib/helpers.mjs'
import { TEST_KEY, sha256, startFakeApi, uuid } from './lib/fake-api.mjs'
import { corpusFromPackages, corpusHashOf } from '../../server/osp-api/src/lib/docReviewCorpus.js'

const HOUR = 3600 * 1000
const AI_DEFAULTS = defaultConfig().ai

const PROBE = `
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
const [outDir, controlFile] = process.argv.slice(2, 4)
const rest = process.argv.slice(4)
const control = JSON.parse(fs.readFileSync(controlFile, 'utf8'))
const lock = path.join(outDir, 'running.lock')
let overlap = false
if (control.lock) { try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }) } catch { overlap = true } }
fs.writeFileSync(path.join(outDir, 'run-' + Date.now() + '-' + process.pid + '.json'), JSON.stringify({ argv: rest, cwd: process.cwd(), env: process.env, number: process.env.OSP_REQUEST_NUMBER, overlap }))
const done = (code) => { if (control.lock && !overlap) fs.rmSync(lock, { force: true }); process.exit(code) }
if (control.mode === 'hang') {
  if (control.ignoreTermLeader) process.on('SIGTERM', () => {})
  if (control.grandchild) {
    const body = control.ignoreTermGrandchild ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" : 'setInterval(() => {}, 1000)'
    const child = spawn(process.execPath, ['-e', body], { stdio: 'ignore' })
    fs.writeFileSync(path.join(outDir, 'grandchild.pid'), String(child.pid))
  }
  setInterval(() => {}, 1000)
} else if (control.mode === 'sleep') setTimeout(() => done(control.exit ?? 0), control.ms ?? 150)
else done(control.exit ?? 0)
`

const NEW_KEY = 'osp_SecondKeyAfterRotation_abcdef0123'

async function waitFor(check, { timeout = 15_000, what = 'условие' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    assert.ok(Date.now() < deadline, `не дождались: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

describe('ИИ: решение о постановке (aiReasons)', () => {
  const pkg = ({ status = 'new', files = [], messages = [], history = [], notes = 'Примечание' } = {}) => ({
    request: { id: uuid(1), number: 1051, status, notes }, files, messages, history,
  })
  const file = (n) => ({ id: uuid(0x3000 + n), name: `Файл ${n}.docx` })
  const message = (n) => ({ id: uuid(0x7000 + n), text: `Сообщение ${n}` })
  const record = (n) => ({ id: uuid(0x5000 + n), description: `Запись ${n}` })

  it('новые файлы — только те, ID которых не было в прежнем пакете; переименование прежнего файла и удаление не считаются', () => {
    const prev = pkg({ files: [file(1), file(2)] })
    assert.deepEqual(aiReasons(prev, pkg({ files: [file(1), file(2), file(3)] }), AI_DEFAULTS), ['files'])
    assert.deepEqual(aiReasons(prev, pkg({ files: [file(1), file(2)] }), AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(prev, pkg({ files: [file(1)] }), AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(prev, pkg({ files: [{ ...file(1), name: 'Другое имя.docx' }, file(2)] }), AI_DEFAULTS), [])
    // Замена файла на портале — удаление и загрузка: новый ID.
    assert.deepEqual(aiReasons(prev, pkg({ files: [file(1), file(9)] }), AI_DEFAULTS), ['files'])
  })

  it('новые сообщения — сообщение с новым ID; оба вида сразу — оба в списке', () => {
    const prev = pkg({ messages: [message(1)] })
    assert.deepEqual(aiReasons(prev, pkg({ messages: [message(1), message(2)] }), AI_DEFAULTS), ['messages'])
    assert.deepEqual(aiReasons(prev, pkg({ messages: [message(1)] }), AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(prev, pkg({ messages: [message(1), message(2)], files: [file(1)] }), AI_DEFAULTS), ['files', 'messages'])
  })

  it('этап не из ai.statuses — причин нет, даже если есть новые файлы', () => {
    const prev = pkg({ status: 'done' })
    const next = pkg({ status: 'done', files: [file(1)], messages: [message(1)] })
    assert.deepEqual(aiReasons(prev, next, AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(prev, next, { ...AI_DEFAULTS, statuses: ['done'] }), ['files', 'messages'])
    assert.deepEqual(aiReasons(prev, next, { ...AI_DEFAULTS, statuses: [] }), [])
  })

  it('карточка и история по умолчанию ИИ не запускают; включаются настройкой ai.triggers', () => {
    const prev = pkg({ history: [record(1)] })
    const edited = pkg({ notes: 'Новое примечание', history: [record(1), record(2)] })
    assert.deepEqual(aiReasons(prev, edited, AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(prev, edited, { ...AI_DEFAULTS, triggers: ['files', 'messages', 'card'] }), ['card'])
    assert.deepEqual(aiReasons(prev, edited, { ...AI_DEFAULTS, triggers: ['history'] }), ['history'])
    assert.deepEqual(aiReasons(prev, edited, { ...AI_DEFAULTS, triggers: ['card', 'history'] }), ['card', 'history'])
    // Карточка не менялась: card молчит.
    assert.deepEqual(aiReasons(prev, pkg({ history: [record(1)] }), { ...AI_DEFAULTS, triggers: ['card'] }), [])
  })

  it('только нужные триггеры: files выключен — новые файлы не считаются', () => {
    const next = pkg({ files: [file(1)], messages: [message(1)] })
    assert.deepEqual(aiReasons(null, next, { ...AI_DEFAULTS, triggers: ['messages'] }), ['messages'])
    assert.deepEqual(aiReasons(null, next, { ...AI_DEFAULTS, triggers: [] }), [])
  })

  it('новая заявка (прежнего пакета нет): всё в пакете — новое; карточка — всегда', () => {
    assert.deepEqual(aiReasons(null, pkg({ files: [file(1)] }), AI_DEFAULTS), ['files'])
    assert.deepEqual(aiReasons(null, pkg(), AI_DEFAULTS), [])
    assert.deepEqual(aiReasons(null, pkg(), { ...AI_DEFAULTS, triggers: ['card'] }), ['card'])
  })
})

describe('ИИ: окружение и аргументы команды', () => {
  it('из окружения убираются OSP_*, прокси с учётными данными и значения, содержащие ключ; остальное сохраняется; переменные заявки добавляются', () => {
    const env = aiEnvironment({
      PATH: '/bin', ANTHROPIC_API_KEY: 'sk-для-самой-команды', OSP_API_KEY: TEST_KEY, osp_doc_sync_home: '/data', OSP_REQUEST_ID: 'чужой',
      HTTPS_PROXY: 'http://user:pass@proxy:3128', http_proxy: 'http://user@proxy:3128', ALL_PROXY: 'socks5://u:p@proxy:1080', https_proxy: 'user:pass@proxy:3128',
      NO_PROXY: 'localhost', LEAK: `заголовок X-API-Key: ${TEST_KEY}`, EMPTY: undefined,
    }, { secrets: [TEST_KEY, null], extra: { OSP_REQUEST_ID: 'id' } })
    assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-для-самой-команды', NO_PROXY: 'localhost', OSP_REQUEST_ID: 'id' })
  })

  it('прокси без учётных данных сохраняется: ИИ-команде нужен выход в интернет', () => {
    const env = aiEnvironment({ HTTPS_PROXY: 'http://proxy.local:3128', http_proxy: 'http://proxy.local:3128' })
    assert.deepEqual(env, { HTTPS_PROXY: 'http://proxy.local:3128', http_proxy: 'http://proxy.local:3128' })
  })

  it('подстановки в аргументах — только {requestId} и {requestNumber}; пути и прочие скобки не подставляются', () => {
    const vars = { requestId: 'U', requestNumber: '1051', requestDir: 'D & E', resultDir: 'R' }
    assert.deepEqual(
      substituteArgs(['--id={requestId}', '{requestDir}', '{resultDir}', '{requestNumber}-{requestNumber}', '{неизвестно}', '${HOME}'], vars),
      ['--id=U', '{requestDir}', '{resultDir}', '1051-1051', '{неизвестно}', '${HOME}'],
      'даже если пути переданы, подставляются только идентификаторы',
    )
    assert.deepEqual(ARG_PLACEHOLDERS, ['requestId', 'requestNumber'])
  })
})

describe('ИИ: завершение дерева процессов', () => {
  const fakeChild = (pid) => {
    const child = new EventEmitter()
    child.pid = pid
    child.killed = []
    child.kill = (signal) => { child.killed.push(signal ?? 'SIGTERM'); return true }
    return child
  }

  it('Windows: taskkill /T /F по абсолютному пути из %SystemRoot%, без оболочки и со скрытым окном', async () => {
    const calls = []
    const spawn = (command, args, options) => {
      const killer = new EventEmitter()
      calls.push({ command, args, options })
      setImmediate(() => killer.emit('close', 0))
      return killer
    }
    await terminateTree(fakeChild(4242), Promise.resolve(), { platform: 'win32', spawn, env: { SystemRoot: 'D:\\Win' }, kill: () => assert.fail('в Windows сигналы группе не посылаются') })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, 'D:\\Win\\System32\\taskkill.exe')
    assert.deepEqual(calls[0].args, ['/pid', '4242', '/T', '/F'])
    assert.equal(calls[0].options.windowsHide, true)
    assert.notEqual(calls[0].options.shell, true)
  })

  it('прочие системы: SIGTERM всей группе процессов, после выхода лидера или по истечении ожидания — SIGKILL', async () => {
    const signals = []
    const kill = (pid, signal) => { signals.push([pid, signal]) }
    let leaderExited
    const closed = new Promise((resolve) => { leaderExited = resolve })
    const pending = terminateTree(fakeChild(777), closed, { platform: 'linux', kill, graceMs: 60_000 })
    await pause(10)
    assert.deepEqual(signals, [[-777, 'SIGTERM']])
    leaderExited()
    await pending
    assert.deepEqual(signals, [[-777, 'SIGTERM'], [-777, 'SIGKILL']])

    // Лидер не отзывается — по истечении ожидания всё равно SIGKILL.
    signals.length = 0
    await terminateTree(fakeChild(778), new Promise(() => {}), { platform: 'linux', kill, graceMs: 20 })
    assert.deepEqual(signals, [[-778, 'SIGTERM'], [-778, 'SIGKILL']])
    assert.equal(KILL_GRACE_MS, 5000)
  })

  it('номер процесса неизвестен — группе не посылается ничего (чужие процессы не страдают)', async () => {
    const child = fakeChild(undefined)
    await terminateTree(child, Promise.resolve(), { platform: 'linux', kill: () => assert.fail('нельзя') })
    assert.deepEqual(child.killed, ['SIGTERM'])
  })
})

describe('ИИ: исполнитель с подменённым spawn', () => {
  let dirs
  beforeEach(() => { dirs = makeDirs() })
  afterEach(() => dirs.cleanup())

  const setup = async ({ platform = 'linux', ai = {} } = {}) => {
    const requestId = uuid(0x1000 + 1051)
    const folder = 'Объект/Контрагент/ID 1051 — ДС'
    fs.mkdirSync(path.join(dirs.root, ...folder.split('/')), { recursive: true })
    const log = memoryLog()
    const queue = createAiQueue({ file: path.join(dirs.base, 'ai-queue.json'), log })
    await queue.load()
    queue.enqueue({ requestId, number: 1051, reasons: ['files'] })
    const spawned = []
    const spawn = (command, args, options) => {
      const child = new EventEmitter()
      child.pid = 31337
      spawned.push({ command, args, options, child })
      setImmediate(() => child.emit('close', 0, null))
      return child
    }
    const runner = createAiRunner({
      queue, ai: { ...AI_DEFAULTS, command: 'ai-tool', args: ['--id={requestId}', '{requestNumber}'], ...ai }, root: dirs.root, log, platform, spawn,
      readLayout: async () => ({ folder }), env: { PATH: '/bin', OSP_API_KEY: TEST_KEY }, secrets: () => [TEST_KEY],
      terminate: async () => {},
    })
    return { runner, spawned, queue, log, folder, requestId }
  }

  it('запуск без оболочки, со скрытым окном, без stdin и вывода; рабочая папка — папка заявки; ключа нет в окружении', async () => {
    const { runner, spawned, queue, folder, requestId } = await setup()
    runner.kick()
    await runner.idle()
    assert.equal(spawned.length, 1)
    const { command, args, options } = spawned[0]
    const requestDir = path.join(dirs.root, ...folder.split('/'))
    assert.equal(command, 'ai-tool')
    assert.deepEqual(args, [`--id=${requestId}`, '1051'], 'в аргументах нет путей: только UUID и номер')
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.equal(options.stdio, 'ignore')
    assert.equal(options.cwd, requestDir)
    assert.equal(options.detached, true, 'вне Windows команда — лидер своей группы: так завершается всё дерево')
    assert.deepEqual(options.env, { PATH: '/bin', OSP_REQUEST_ID: requestId, OSP_REQUEST_NUMBER: '1051', OSP_REQUEST_DIR: requestDir, OSP_RESULT_DIR: path.join(requestDir, '6. Проверка ИИ') })
    assert.ok(!JSON.stringify([command, args, options]).includes(TEST_KEY))
    assert.ok(fs.statSync(path.join(requestDir, '6. Проверка ИИ')).isDirectory(), 'папка результатов создаётся')
    assert.equal(queue.size, 0)
  })

  it('Windows: команда не отделяется в свою группу (завершает дерево taskkill), окно скрыто, оболочки нет', async () => {
    const { runner, spawned } = await setup({ platform: 'win32' })
    runner.kick()
    await runner.idle()
    assert.equal(spawned[0].options.detached, false)
    assert.equal(spawned[0].options.windowsHide, true)
    assert.equal(spawned[0].options.shell, false)
  })

  it('команда не найдена (ENOENT) — ошибка попытки, а не падение процесса', async () => {
    const { runner, queue, log } = await setup()
    const failing = createAiRunner({
      queue, ai: { ...AI_DEFAULTS, command: 'нет-такой-команды', args: [] }, root: dirs.root, log, readLayout: async () => ({ folder: 'Объект/Контрагент/ID 1051 — ДС' }),
      spawn: () => {
        const child = new EventEmitter()
        setImmediate(() => child.emit('error', Object.assign(new Error('spawn нет-такой-команды ENOENT'), { code: 'ENOENT' })))
        return child
      },
      terminate: async () => {},
    })
    failing.kick()
    await failing.idle()
    assert.equal(queue.items[0].attempts, 1)
    assert.match(queue.items[0].lastError.message, /не удалось запустить команду: ENOENT/)
    assert.ok(log.records.some((r) => r.event === 'ai_attempt_failed'))
    void runner
  })

  it('папки заявки нет в буфере или на диске — ошибка попытки с понятным текстом', async () => {
    const { queue, log } = await setup()
    const runner = createAiRunner({ queue, ai: { ...AI_DEFAULTS, command: 'ai-tool' }, root: dirs.root, log, readLayout: async () => ({ folder: null }), spawn: () => assert.fail('команда не должна запускаться') })
    runner.kick()
    await runner.idle()
    assert.match(queue.items[0].lastError.message, /папка заявки в буфере не определена/)
    const noDisk = createAiRunner({ queue: (() => { const q = createAiQueue({ file: path.join(dirs.base, 'q2.json'), log }); q.enqueue({ requestId: uuid(7), number: 7, reasons: ['files'] }); return q })(), ai: { ...AI_DEFAULTS, command: 'ai-tool' }, root: dirs.root, log, readLayout: async () => ({ folder: 'нет/такой' }), spawn: () => assert.fail('нет') })
    noDisk.kick()
    await noDisk.idle()
    assert.ok(log.records.some((r) => r.event === 'ai_attempt_failed' && /не найдена на диске/.test(r.message)))
  })
})

describe('ИИ: очередь и запуск в программе', () => {
  let api
  let dirs
  let clock
  let secret
  let base
  let outDir
  let controlFile
  let script

  const control = (value) => fs.writeFileSync(controlFile, JSON.stringify(value))
  const aiConfig = (overrides = {}) => ({
    command: process.execPath,
    args: [script, outDir, controlFile, '{requestId}', '{requestNumber}'],
    statuses: ['new', 'in_progress'], triggers: ['files', 'messages'], timeoutMin: 30, ...overrides,
  })
  const withAi = (overrides) => { base.config = baseConfig({ apiBase: api.baseUrl, root: dirs.root, ai: aiConfig(overrides) }) }
  const runs = () => fs.readdirSync(outDir).filter((n) => /^run-.*\.json$/.test(n)).sort().map((n) => JSON.parse(fs.readFileSync(path.join(outDir, n), 'utf8')))
  const queueFile = () => path.join(dirs.root, '.sync', AI_QUEUE_FILE)
  const queueOnDisk = () => JSON.parse(fs.readFileSync(queueFile(), 'utf8'))
  const status = () => JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8'))
  const logRecords = () => fs.readdirSync(path.join(dirs.dataDir, 'logs')).flatMap((name) => fs.readFileSync(path.join(dirs.dataDir, 'logs', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
  const advance = (ms) => { clock.value = new Date(clock.value.getTime() + ms) }

  const addFile = (id, n) => api.patchRequest(id, (pkg) => { pkg.files.push(storedFile(api, { n })) })
  const addMessage = (id, n) => api.patchRequest(id, (pkg) => {
    pkg.messages.push({ id: uuid(0x6000 + n), at: '2026-12-11T08:00:00.000Z', author: { id: uuid(0x11), name: 'Юрист ОСП' }, text: `Сообщение ${n}`, fileIds: [] })
  })
  const addHistory = (id, n) => api.patchRequest(id, (pkg) => {
    pkg.history.push({ id: uuid(0x5100 + n), at: '2026-12-15T08:59:00.000Z', actor: { name: 'Юрист ОСП', role: 'lawyer' }, event: 'note', field: null, old: null, new: null, description: `Запись ${n}` })
  })

  // run с управляемым ходом: onSleep(n, controller, rt) вызывается вместо ожидания; сигнал останавливает цикл.
  const loop = async (onSleep, extra = {}) => {
    const controller = new AbortController()
    let n = 0
    let runtime = null
    const sleep = async (ms, signal) => {
      n += 1
      await onSleep(n, controller, runtime)
      if (signal.aborted) throw new AbortedError()
    }
    const outcome = await runLoop({ ...base, ...extra, sleep, signal: controller.signal, onReady: (rt) => { runtime = rt } })
    return outcome
  }
  const idleAi = async (rt) => { await rt.ai.runner.idle(); await rt.ai.queue.flush() }

  beforeEach(async () => {
    api = await startFakeApi()
    dirs = makeDirs()
    outDir = path.join(dirs.base, 'probe-out')
    fs.mkdirSync(outDir)
    controlFile = path.join(dirs.base, 'control.json')
    script = path.join(dirs.base, 'probe.mjs')
    fs.writeFileSync(script, PROBE)
    control({ mode: 'ok' })
    clock = { value: new Date('2026-12-15T09:00:00.000Z') }
    secret = createMemorySecretStore(TEST_KEY)
    base = {
      config: baseConfig({ apiBase: api.baseUrl, root: dirs.root, ai: aiConfig() }),
      paths: resolvePaths({ dataDir: dirs.dataDir }), secret, sleep: fakeSleep(), apiOptions: { maxPerMinute: null }, now: () => new Date(clock.value),
    }
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  // ── Постановка: исходное состояние, этапы, виды изменений ───────────────────────────────────────────────────────────

  describe('постановка в очередь', () => {
    // Исходная выгрузка уже прошла: заявка 1051 на этапе «в работе» с файлом и сообщением.
    const seed = async (status = 'in_progress') => {
      const id = api.addRequest({ n: 1051, status })
      addFile(id, 1)
      addMessage(id, 1)
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      return id
    }
    const items = () => (fs.existsSync(queueFile()) ? queueOnDisk().items : [])

    it('исходное состояние: первая полная выгрузка очередь не пополняет, ИИ не запускается, даже если файлы и сообщения есть', async () => {
      for (const [n, status] of [[1051, 'new'], [1052, 'in_progress'], [1053, 'done']]) {
        const id = api.addRequest({ n, status })
        addFile(id, n)
        addMessage(id, n)
      }
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      assert.deepEqual(items(), [])
      assert.equal(status().ai.queue, 0)
      assert.deepEqual(runs(), [])
    })

    it('исходная выгрузка, растянувшаяся на несколько циклов (часть пакетов не принята), тоже без ИИ', async () => {
      const ids = [1051, 1052, 1053].map((n) => { const id = api.addRequest({ n, status: 'new' }); addFile(id, n); return id })
      api.fault({ match: `/requests/${ids[1]}`, status: 503, code: 'OSP_UNAVAILABLE', times: 99 })
      const first = await runOnce(base)
      assert.notEqual(first.exitCode, EXIT.OK)
      api.clearFaults()
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      assert.deepEqual(items(), [], 'заявка, принятая вторым циклом, всё равно из исходной выгрузки')
    })

    it('восстановление буфера (потеряны индекс и принятые записи) очередь не пополняет, как и заявка, появившаяся одновременно с этим', async () => {
      const first = await seed()
      fs.rmSync(path.join(dirs.root, '.sync', 'index.json'))
      fs.rmSync(path.join(dirs.root, '.sync', 'entities'), { recursive: true, force: true })
      fs.mkdirSync(path.join(dirs.root, '.sync', 'entities'))
      const second = api.addRequest({ n: 1052, status: 'new' })
      addFile(second, 2)
      addFile(first, 3)
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      assert.deepEqual(items(), [])
    })

    it('новая заявка после исходной выгрузки на этапе из настроек с файлом — в очереди с причиной «files»; без файлов и сообщений — нет', async () => {
      await seed()
      const withFile = api.addRequest({ n: 1060, status: 'new' })
      addFile(withFile, 60)
      api.addRequest({ n: 1061, status: 'new' })
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      const queued = items()
      assert.equal(queued.length, 1)
      assert.equal(queued[0].requestId, withFile)
      assert.equal(queued[0].number, 1060)
      assert.deepEqual(queued[0].reasons, ['files'])
    })

    it('изменённая заявка: новый файл — «files», новое сообщение — «messages», оба в одном цикле — оба; без новых — ничего', async () => {
      const id = await seed()
      addFile(id, 2)
      await runOnce(base)
      assert.deepEqual(items().map((i) => i.reasons), [['files']])
      fs.rmSync(queueFile())
      addMessage(id, 2)
      await runOnce(base)
      assert.deepEqual(items().map((i) => i.reasons), [['messages']])
      fs.rmSync(queueFile())
      addFile(id, 3)
      addMessage(id, 3)
      await runOnce(base)
      assert.deepEqual(items().map((i) => i.reasons), [['files', 'messages']])
    })

    it('изменения только карточки или только истории ИИ не запускают', async () => {
      const id = await seed()
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'Другое примечание'; pkg.request.dueDate = '2026-12-31' })
      await runOnce(base)
      addHistory(id, 1)
      await runOnce(base)
      assert.deepEqual(items(), [])
    })

    it('card и history по умолчанию выключены и включаются настройкой ai.triggers', async () => {
      const id = await seed()
      withAi({ triggers: ['card', 'history'] })
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'Другое примечание' })
      await runOnce(base)
      assert.deepEqual(items().map((i) => i.reasons), [['card']])
      addHistory(id, 1)
      await runOnce(base)
      assert.deepEqual(items().map((i) => i.reasons), [['card', 'history']])
    })

    it('этапы: заявка «выполнена» не ставится; после смены ai.statuses — ставится; смена этапа без новых файлов ИИ не запускает', async () => {
      const id = await seed('done')
      addFile(id, 2)
      await runOnce(base)
      assert.deepEqual(items(), [])
      withAi({ statuses: ['done'] })
      addFile(id, 3)
      await runOnce(base)
      assert.equal(items().length, 1)
      fs.rmSync(queueFile())
      withAi({ statuses: ['new', 'in_progress'] })
      api.patchRequest(id, (pkg) => { pkg.request.status = 'in_progress' })
      await runOnce(base)
      assert.deepEqual(items(), [], 'переход в этап ИИ без новых файлов и сообщений — это изменение карточки')
    })

    it('повторная постановка той же заявки — одна запись, причины сливаются, время и счётчик первой записи сохраняются', async () => {
      const id = await seed()
      addFile(id, 2)
      await runOnce(base)
      const first = items()[0]
      advance(10 * 60_000)
      addMessage(id, 2)
      await runOnce(base)
      addFile(id, 3)
      await runOnce(base)
      const queued = items()
      assert.equal(queued.length, 1)
      assert.deepEqual(queued[0].reasons, ['files', 'messages'])
      assert.equal(queued[0].queuedAt, first.queuedAt)
      assert.equal(queued[0].attempts, 0)
    })

    it('заявка исчезла с портала и вернулась с тем же пакетом — очередь не пополняется (пакет не менялся)', async () => {
      const id = await seed()
      const pkg = structuredClone(api.state.requests.get(id))
      api.removeRequest(id)
      await runOnce(base)
      api.state.requests.set(id, pkg)
      await runOnce(base)
      assert.deepEqual(items(), [])
    })

    it('сбой записи очереди (на месте файла папка) не мешает принять пакет; о нём — в журнале', async () => {
      const id = await seed()
      fs.mkdirSync(queueFile())
      addFile(id, 2)
      const out = await runOnce(base)
      assert.equal(out.exitCode, EXIT.OK)
      assert.equal(out.result.counts.accepted, 1)
      const events = logRecords().map((r) => r.event)
      assert.ok(events.includes('ai_queue_unreadable'))
      assert.ok(events.includes('ai_queue_write_failed'))
    })
  })

  // ── Совместимость с полем corpusHash (T8) ───────────────────────────────────────────────────────────────────────────
  // Сервер журнала обработки ИИ отдаёт у пакета заявки верхнее поле `corpusHash` (вне `request`, но внутри `hash`) и в элементе индекса.
  // Программа 1.0.0 его не использует и не меняется (решение Р1): сверяется текущее поведение — что поле не вызывает ни скачиваний,
  // ни переписывания карточки, ни постановки в очередь ИИ. Фальшивый API считает хеши эталонным модулем сервера (fake-api: enableCorpusHash).

  describe('сервер с полем corpusHash (T8)', () => {
    const REQUEST_DIR = ['ЖК Тестовый', 'ООО «Тест»', 'ID 1051 — ДС']
    const ROOT_RECORD = 'ДП № 134 от 10.12.2026 (ID 134)'
    const CHILD_RECORD = 'ДС № 2168 от 10.12.2026 (ID 2168)'
    const SECTION5 = '5. Основания и согласования'
    const ALL_TRIGGERS = ['files', 'messages', 'card', 'history']
    const items = () => (fs.existsSync(queueFile()) ? queueOnDisk().items : [])
    const entityOf = (kind, id) => JSON.parse(fs.readFileSync(path.join(dirs.root, '.sync', 'entities', `${kind}-${id}.json`), 'utf8'))
    const storedIndex = () => JSON.parse(fs.readFileSync(path.join(dirs.root, '.sync', 'index.json'), 'utf8'))
    const requestPath = (...parts) => path.join(dirs.root, ...REQUEST_DIR, ...parts)
    const cardPath = () => requestPath('0. Карточка заявки.md')
    // Слепок архива (без .sync): имя → SHA-256 содержимого.
    const snapshot = () => Object.fromEntries(treeOf(dirs.root).map((rel) => [rel, sha256(fs.readFileSync(path.join(dirs.root, ...rel.split('/'))))]))
    // corpusHash «как на ПК»: из пакета заявки и пакетов записей реестра, какими их отдал сервер.
    const corpusOnPc = (id) => corpusFromPackages(api.packageOf('request', id), (cid) => api.packageOf('contract', cid))
    const calledPaths = () => api.calls.map((c) => c.path.slice(c.path.indexOf('/v1') + 3)).filter((p) => !p.startsWith('/index'))

    // Основной договор (ДП, файл) ← запись заявки (ДС, файл); заявка 1051 «в работе» с файлом и сообщением; заявка 1052 «новая» с файлом.
    const seedChain = () => {
      const rootFile = storedFile(api, { n: 61, name: 'Договор подряда.pdf', content: 'ТЕКСТ ДОГОВОРА' })
      const childFile = storedFile(api, { n: 62, name: 'ДС № 2168.pdf', content: 'ТЕКСТ ДС' })
      const root = api.addContract({ n: 134, type: 'dp', files: [rootFile] })
      const child = api.addContract({ n: 2168, type: 'ds_extra', parentId: root, rootId: root, files: [childFile] })
      const first = api.addRequest({ n: 1051, status: 'in_progress', contractId: child })
      api.patchContract(child, (pkg) => { pkg.contract.requestId = first })
      addFile(first, 1)
      addMessage(first, 1)
      const second = api.addRequest({ n: 1052, status: 'new' })
      addFile(second, 2)
      return { root, child, first, second }
    }

    it('(а) сервер начал отдавать corpusHash: у всех заявок сменился hash — пакеты перечитаны, файлы не качаются, карточка не тронута, очередь ИИ пуста даже при включённых card и history', async () => {
      withAi({ triggers: ALL_TRIGGERS })
      const ids = seedChain()
      assert.equal((await runOnce(base)).exitCode, EXIT.OK, 'исходная выгрузка до выкладки сервера')
      assert.deepEqual(items(), [])
      const staleHash = { [ids.first]: entityOf('request', ids.first).hash, [ids.second]: entityOf('request', ids.second).hash }
      assert.ok(!('corpusHash' in entityOf('request', ids.first).package), 'условие теста: до выкладки поля в пакете нет')
      const filesBefore = snapshot()
      // Карточка — со старой отметкой времени: переписанный файл (даже тем же текстом) её бы сменил.
      const cardBefore = fs.readFileSync(cardPath())
      const old = new Date('2026-12-01T00:00:00.000Z')
      fs.utimesSync(cardPath(), old, old)

      api.enableCorpusHash(true)
      for (const id of [ids.first, ids.second]) assert.notEqual(api.packageOf('request', id).hash, staleHash[id], 'условие теста: hash пакета сменился из-за нового поля')
      api.resetCalls()
      const out = await runOnce(base)

      assert.equal(out.exitCode, EXIT.OK)
      assert.equal(out.outcome, 'complete')
      assert.deepEqual(out.result.errors, [])
      assert.equal(out.result.counts.changed, 2, 'обе заявки перечитаны и приняты')
      assert.equal(out.result.counts.accepted, 2)
      assert.deepEqual(calledPaths().sort(), [`/requests/${ids.first}`, `/requests/${ids.second}`].sort(), 'пакеты записей реестра не менялись; файлы не запрашивались')
      assert.equal(api.count('/files/'), 0, 'ни одного скачивания и ни одного HEAD')
      // Буфер: принят пакет с новым полем, hash пересчитан, индекс — с corpusHash.
      const index = storedIndex().index
      for (const id of [ids.first, ids.second]) {
        const entity = entityOf('request', id)
        const served = api.packageOf('request', id)
        assert.deepEqual(entity.package, served, 'пакет принят как получен')
        assert.equal(entity.hash, served.hash)
        assert.notEqual(entity.hash, staleHash[id])
        assert.match(entity.package.corpusHash, /^[0-9a-f]{64}$/)
        assert.equal(entity.package.corpusHash, corpusHashOf(corpusOnPc(id)), 'corpusHash сходится с пересчётом «как на ПК»')
        assert.equal(index.requests.find((r) => r.id === id).corpusHash, entity.package.corpusHash, 'в индексе тот же corpusHash')
      }
      assert.deepEqual(index, api.index())
      assert.equal(corpusOnPc(ids.first).files.filter((f) => f.section === 'registry').length, 2, 'условие теста: в корпус входят файлы обеих записей цепочки')
      // Раскладка и карточка — байт в байт.
      assert.deepEqual(Buffer.compare(fs.readFileSync(cardPath()), cardBefore), 0, '«0. Карточка заявки.md» не изменилась')
      assert.equal(fs.statSync(cardPath()).mtimeMs, old.getTime(), 'и не переписывалась')
      assert.deepEqual(snapshot(), filesBefore, 'в архиве ничего не изменилось')
      // Очередь ИИ: триггер card не сработал (поле вне `request`), history и прочие тоже.
      assert.deepEqual(items(), [])
      assert.equal(status().ai.queue, 0)
      // Повтор: индекс с corpusHash принят целиком, 304.
      api.resetCalls()
      assert.equal((await runOnce(base)).outcome, 'not_modified')
      assert.deepEqual(calledPaths(), [])
      // Контроль: с новым полем очередь работает — новое сообщение заявки ставит её в очередь.
      addMessage(ids.first, 2)
      assert.equal((await runOnce(base)).exitCode, EXIT.OK)
      assert.deepEqual(items().map((i) => [i.requestId, i.reasons]), [[ids.first, ['messages']]])
    })

    for (const [label, which, folder] of [['основного договора цепочки', 'root', ROOT_RECORD], ['записи самой заявки', 'child', CHILD_RECORD]]) {
      it(`(б) новый файл записи реестра из цепочки (${label}) меняет hash заявки: файл скачан в раздел 5, очередь ИИ не пополняется`, async () => {
        withAi({ triggers: ALL_TRIGGERS })
        api.enableCorpusHash(true)
        const ids = seedChain()
        assert.equal((await runOnce(base)).exitCode, EXIT.OK, 'исходная выгрузка')
        assert.deepEqual(items(), [])
        const before = entityOf('request', ids.first)
        const untouched = entityOf('request', ids.second)
        assert.equal(api.count('/files/'), 4, 'условие теста: исходная выгрузка скачала два файла заявок и два файла записей реестра')

        const added = storedFile(api, { n: 70, name: 'Дополнительное соглашение.pdf', content: 'НОВЫЙ ФАЙЛ ЗАПИСИ' })
        api.patchContract(ids[which], (pkg) => { pkg.files.push(added) })
        const served = api.packageOf('request', ids.first)
        assert.notEqual(served.corpusHash, before.package.corpusHash, 'условие теста: корпус другой')
        assert.notEqual(served.hash, before.hash, 'условие теста: hash заявки сменился только из-за corpusHash')
        for (const field of ['request', 'files', 'messages', 'history']) assert.deepEqual(served[field], before.package[field], `${field} заявки не менялся`)
        api.resetCalls()

        const out = await runOnce(base)
        assert.equal(out.exitCode, EXIT.OK)
        assert.equal(out.outcome, 'complete')
        assert.deepEqual(out.result.errors, [])
        assert.equal(out.result.counts.changed, 2, 'запись реестра и заявка')
        assert.deepEqual(calledPaths().filter((p) => !p.startsWith('/files/')).sort(), [`/contracts/${ids[which]}`, `/requests/${ids.first}`].sort())
        assert.equal(api.downloads(added.id), 1, 'новый файл скачан один раз')
        assert.equal(fs.readFileSync(requestPath(SECTION5, folder, 'Дополнительное соглашение.pdf'), 'utf8'), 'НОВЫЙ ФАЙЛ ЗАПИСИ', 'и лежит в разделе 5 папки заявки')
        assert.equal(api.downloads(ids.root), 0)
        assert.equal(entityOf('request', ids.first).hash, served.hash, 'новый hash заявки принят')
        assert.equal(entityOf('request', ids.first).package.corpusHash, corpusHashOf(corpusOnPc(ids.first)))
        assert.deepEqual(entityOf('request', ids.second), untouched, 'соседняя заявка не тронута')
        // Очередь ИИ: триггеры программы 1.0.0 — только файлы и сообщения самой заявки; запись реестра их не меняет.
        assert.deepEqual(items(), [])
        assert.equal(status().ai.queue, 0)
        // Контроль: файл в самой заявке очередь пополняет.
        addFile(ids.first, 5)
        assert.equal((await runOnce(base)).exitCode, EXIT.OK)
        assert.deepEqual(items().map((i) => [i.requestId, i.reasons]), [[ids.first, ['files']]])
      })
    }
  })

  // ── Очередь на диске ────────────────────────────────────────────────────────────────────────────────────────────────

  describe('очередь на диске', () => {
    it('формат .sync/ai-queue.json: версия, записи с ID заявки, причинами, временем, попытками и ошибкой', async () => {
      const id = api.addRequest({ n: 1051, status: 'new' })
      await runOnce(base)
      addFile(id, 1)
      addMessage(id, 1)
      await runOnce(base)
      const data = queueOnDisk()
      assert.equal(data.format, 1)
      assert.deepEqual(data.failed, [])
      assert.equal(data.items.length, 1)
      assert.deepEqual(data.items[0], {
        requestId: id, number: 1051, reasons: ['files', 'messages'], queuedAt: clock.value.toISOString(), attempts: 0, nextAttemptAt: null, lastError: null,
      })
      assert.equal(fs.readdirSync(path.join(dirs.root, '.sync')).filter((n) => n.endsWith('.tmp')).length, 0, 'временных файлов записи нет')
    })

    it('очередь переживает перезапуск: новый запуск читает файл и показывает длину в status.json', async () => {
      const id = api.addRequest({ n: 1051, status: 'new' })
      await runOnce(base)
      addFile(id, 1)
      await runOnce(base)
      assert.equal(status().ai.queue, 1)
      fs.writeFileSync(path.join(dirs.dataDir, 'status.json'), '{}')
      await runOnce(base)
      assert.equal(status().ai.queue, 1)
      assert.equal(queueOnDisk().items[0].requestId, id)
    })

    it('повреждённый файл очереди запуск не ломает: очередь пуста, в журнале предупреждение', async () => {
      const id = api.addRequest({ n: 1051, status: 'new' })
      await runOnce(base)
      fs.writeFileSync(queueFile(), '{"format":1,"items":[')
      addFile(id, 1)
      const out = await runOnce(base)
      assert.equal(out.exitCode, EXIT.OK)
      assert.ok(logRecords().some((r) => r.event === 'ai_queue_corrupt'))
      assert.equal(queueOnDisk().items.length, 1, 'новая запись заменила повреждённый файл')
    })

    it('команда не задана — очередь копится, ничего не запускается, status.json показывает длину', async () => {
      withAi({ command: null })
      const first = api.addRequest({ n: 1051, status: 'new' })
      const second = api.addRequest({ n: 1052, status: 'in_progress' })
      let seen = null
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(first, 1); addFile(second, 2); return }
        if (n === 2) { seen = status().ai; controller.abort() }
        void rt
      })
      assert.equal(queueOnDisk().items.length, 2)
      assert.deepEqual(runs(), [])
      assert.equal(seen.configured, false)
      assert.equal(seen.queue, 2)
      assert.equal(seen.current, null)
      assert.equal(status().ai.queue, 2)
    })

    it('once очередь пополняет, но команду не запускает', async () => {
      const id = api.addRequest({ n: 1051, status: 'new' })
      await runOnce(base)
      addFile(id, 1)
      await runOnce(base)
      await pause(100)
      assert.deepEqual(runs(), [])
      assert.equal(queueOnDisk().items.length, 1)
    })
  })

  // ── Запуск команды ──────────────────────────────────────────────────────────────────────────────────────────────────

  describe('запуск команды', () => {
    const seedRun = (status = 'in_progress') => api.addRequest({ n: 1051, status })

    it('команда получает переменные заявки, аргументы с подстановками и папку заявки; ключа в окружении и аргументах нет', async () => {
      const id = seedRun()
      const env = {
        ...process.env, PATH: process.env.PATH, OSP_API_KEY: TEST_KEY, OSP_DOC_SYNC_HOME: dirs.dataDir, HTTPS_PROXY: 'http://user:secret@proxy.local:3128',
        COPY_OF_KEY: `Bearer ${TEST_KEY}`, KEEP_ME: 'на месте',
      }
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => runs().length === 1, { what: 'запуск команды' })
        await idleAi(rt)
        controller.abort()
      }, { env })
      const [probe] = runs()
      const request = JSON.parse(fs.readFileSync(path.join(dirs.root, '.sync', 'entities', `request-${id}.json`), 'utf8'))
      const requestDir = path.join(dirs.root, ...request.layout.folder.split('/'))
      const resultDir = path.join(requestDir, '6. Проверка ИИ')
      assert.equal(fs.realpathSync(probe.cwd), fs.realpathSync(requestDir))
      assert.deepEqual(probe.argv, [id, '1051'], 'аргументы — только UUID и номер заявки; пути — в рабочей папке и переменных')
      assert.equal(probe.env.OSP_REQUEST_ID, id)
      assert.equal(probe.env.OSP_REQUEST_NUMBER, '1051')
      assert.equal(probe.env.OSP_REQUEST_DIR, requestDir)
      assert.equal(probe.env.OSP_RESULT_DIR, resultDir)
      assert.ok(fs.statSync(resultDir).isDirectory())
      assert.equal(probe.env.KEEP_ME, 'на месте')
      assert.ok(probe.env.PATH)
      // Ключа нет нигде: ни в окружении, ни в аргументах, ни в именах переменных программы.
      const text = JSON.stringify(probe)
      assert.ok(!text.includes(TEST_KEY), 'ключ в окружении или аргументах команды')
      assert.equal(probe.env.OSP_API_KEY, undefined)
      assert.equal(probe.env.OSP_DOC_SYNC_HOME, undefined)
      assert.equal(probe.env.HTTPS_PROXY, undefined)
      assert.equal(probe.env.COPY_OF_KEY, undefined)
      for (const { file, text: body } of readAllFiles(dirs.base).filter((f) => !f.file.startsWith(outDir))) assert.ok(!body.includes(TEST_KEY), `ключ в ${file}`)
      assert.equal(queueOnDisk().items.length, 0, 'успешный запуск убирает запись из очереди')
      const s = status().ai
      assert.equal(s.queue, 0)
      assert.equal(s.lastRun.ok, true)
      assert.equal(s.lastRun.number, 1051)
      assert.equal(s.current, null)
      assert.ok(logRecords().some((r) => r.event === 'ai_done'))
      // Перезапуск не стирает сведения о последнем запуске.
      await runOnce(base)
      assert.equal(status().ai.lastRun.ok, true)
      assert.equal(status().ai.lastRun.number, 1051)
    })

    it('ошибка команды не останавливает выгрузку: следующие циклы принимают пакеты, запись остаётся в очереди с ошибкой и сроком повтора', async () => {
      const id = seedRun()
      control({ mode: 'ok', exit: 3 })
      let later = null
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        if (n === 2) {
          await waitFor(() => runs().length === 1, { what: 'первая попытка' })
          await idleAi(rt)
          later = api.addRequest({ n: 1099, status: 'done' })
          return
        }
        await waitFor(() => fs.existsSync(path.join(dirs.root, '.sync', 'entities', `request-${later}.json`)), { what: 'приём пакета после ошибки ИИ' })
        controller.abort()
      })
      const item = queueOnDisk().items[0]
      assert.equal(item.attempts, 1)
      assert.equal(item.lastError.message, 'код выхода 3')
      assert.equal(item.lastError.code, 3)
      assert.equal(item.nextAttemptAt, new Date(clock.value.getTime() + HOUR).toISOString())
      assert.equal(status().state, 'idle')
      assert.equal(status().lastCycle.outcome, 'complete')
      assert.equal(status().ai.lastRun.ok, false)
      assert.equal(runs().length, 1, 'повтор раньше срока не делается')
      assert.equal(logRecords().filter((r) => r.event === 'ai_attempt_failed').length, 1)
    })

    it('повтор не чаще раза в час и не больше 3 попыток; затем «не удалось» в журнале и в status.json, запись уходит из очереди', async () => {
      const id = seedRun()
      control({ mode: 'ok', exit: 1 })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        if (n === 2) { // попытка 1 провалилась; через 30 минут повтора нет
          await waitFor(() => runs().length === 1)
          await idleAi(rt)
          advance(30 * 60_000)
          return
        }
        if (n === 3) {
          await pause(150)
          await idleAi(rt)
          assert.equal(runs().length, 1, 'через 30 минут повтор запрещён')
          advance(31 * 60_000) // 61 минута с первой ошибки
          return
        }
        if (n === 4) {
          await waitFor(() => runs().length === 2, { what: 'повтор через час' })
          await idleAi(rt)
          assert.equal(queueOnDisk().items[0].attempts, 2)
          advance(2 * HOUR)
          return
        }
        if (n === 5) {
          await waitFor(() => runs().length === 3, { what: 'третья попытка' })
          await idleAi(rt)
          advance(10 * HOUR)
          return
        }
        if (n === 6) {
          await pause(150)
          await idleAi(rt)
          controller.abort()
        }
      })
      assert.equal(runs().length, 3, 'четвёртой попытки нет')
      const data = queueOnDisk()
      assert.deepEqual(data.items, [])
      assert.equal(data.failed.length, 1)
      assert.equal(data.failed[0].requestId, id)
      assert.equal(data.failed[0].attempts, 3)
      assert.equal(data.failed[0].lastError.message, 'код выхода 1')
      const given = logRecords().filter((r) => r.event === 'ai_gave_up')
      assert.equal(given.length, 1)
      assert.equal(given[0].level, 'error')
      assert.equal(given[0].attempts, 3)
      const failed = status().ai.failed
      assert.equal(failed.length, 1)
      assert.equal(failed[0].number, 1051)
      assert.equal(failed[0].attempts, 3)
      assert.equal(status().ai.queue, 0)
    })

    it('таймаут: дерево процессов завершается (внуки тоже), попытка засчитывается как ошибка, выгрузка идёт дальше', { skip: process.platform === 'win32' && 'завершение дерева в Windows — taskkill, проверено подменой' }, async () => {
      const id = seedRun()
      control({ mode: 'hang', grandchild: true })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => queueOnDisk().items[0]?.attempts === 1, { what: 'таймаут команды' })
        await idleAi(rt)
        controller.abort()
      }, { aiDeps: { timeoutMs: 400 } })
      const grandchild = Number(fs.readFileSync(path.join(outDir, 'grandchild.pid'), 'utf8'))
      await waitFor(() => !alive(grandchild), { what: 'завершение внука' })
      const item = queueOnDisk().items[0]
      assert.match(item.lastError.message, /^таймаут .*: команда остановлена$/)
      assert.equal(item.attempts, 1)
      assert.equal(status().state, 'idle', 'выгрузка не остановлена')
    })

    it('таймаут: команда и внук, игнорирующие SIGTERM, завершаются принудительно (SIGKILL)', { skip: process.platform === 'win32' && 'сигналы POSIX' }, async () => {
      const id = seedRun()
      control({ mode: 'hang', grandchild: true, ignoreTermLeader: true, ignoreTermGrandchild: true })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => queueOnDisk().items[0]?.attempts === 1, { what: 'таймаут команды' })
        await idleAi(rt)
        controller.abort()
      }, { aiDeps: { timeoutMs: 400, graceMs: 150 } })
      const grandchild = Number(fs.readFileSync(path.join(outDir, 'grandchild.pid'), 'utf8'))
      await waitFor(() => !alive(grandchild), { what: 'принудительное завершение внука' })
    })

    it('зависшая команда не задерживает синхронизацию: пока ИИ работает, циклы идут и принимают новые пакеты', async () => {
      const id = seedRun()
      control({ mode: 'hang' })
      let other = null
      let cyclesWhileHung = 0
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        if (n === 2) {
          await waitFor(() => rt.ai.runner.snapshot().current !== null, { what: 'запуск команды' })
          other = api.addRequest({ n: 1099, status: 'done' })
          return
        }
        assert.notEqual(rt.ai.runner.snapshot().current, null, 'команда всё ещё работает')
        cyclesWhileHung = status().counters.cycles
        assert.ok(fs.existsSync(path.join(dirs.root, '.sync', 'entities', `request-${other}.json`)), 'пакет принят, хотя команда ИИ не закончила')
        controller.abort()
      })
      assert.ok(cyclesWhileHung >= 3)
    })

    it('один запуск за раз: три заявки в очереди выполняются по очереди, без перекрытия', async () => {
      const ids = [1051, 1052, 1053].map((n) => api.addRequest({ n, status: 'new' }))
      control({ mode: 'sleep', ms: 120, lock: true })
      await loop(async (n, controller, rt) => {
        if (n === 1) { ids.forEach((id, i) => addFile(id, i + 1)); return }
        await waitFor(() => runs().length === 3, { what: 'три запуска' })
        await idleAi(rt)
        controller.abort()
      })
      const all = runs()
      assert.deepEqual(all.map((r) => r.number).sort(), ['1051', '1052', '1053'])
      assert.deepEqual(all.map((r) => r.overlap), [false, false, false])
      assert.equal(queueOnDisk().items.length, 0)
    })

    it('остановка по сигналу: команда завершается вместе с дочерними процессами, попытка не засчитывается, очередь сохраняется и продолжается после перезапуска', { skip: process.platform === 'win32' && 'сигналы POSIX' }, async () => {
      const id = seedRun()
      control({ mode: 'hang', grandchild: true })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => rt.ai.runner.snapshot().current !== null && runs().length === 1 && fs.existsSync(path.join(outDir, 'grandchild.pid')), { what: 'запуск команды' })
        controller.abort()
      })
      const grandchild = Number(fs.readFileSync(path.join(outDir, 'grandchild.pid'), 'utf8'))
      await waitFor(() => !alive(grandchild), { what: 'завершение внука при остановке' })
      const item = queueOnDisk().items[0]
      assert.equal(queueOnDisk().running, null, 'отметка о запущенной команде снята при остановке')
      assert.equal(item.attempts, 0, 'остановка программы не считается ошибкой команды')
      assert.equal(item.lastError, null)
      assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false, 'замок снят после завершения команды')
      assert.ok(logRecords().some((r) => r.event === 'ai_interrupted'))
      assert.equal(status().ai.current, null)

      // Перезапуск: запись из очереди выполняется сразу, не дожидаясь изменений на портале.
      control({ mode: 'ok' })
      await loop(async (n, controller, rt) => {
        await waitFor(() => runs().length === 2, { what: 'запуск после перезапуска' })
        await idleAi(rt)
        controller.abort()
      })
      assert.equal(queueOnDisk().items.length, 0)
    })

    it('изменение, пришедшее во время запуска, не теряется: запись остаётся в очереди с новыми причинами', async () => {
      const id = seedRun()
      control({ mode: 'sleep', ms: 400 })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        if (n === 2) {
          await waitFor(() => rt.ai.runner.snapshot().current !== null, { what: 'запуск команды' })
          addMessage(id, 1)
          return
        }
        if (n === 3) {
          await waitFor(() => rt.ai.queue.items[0]?.reasons.includes('messages'), { what: 'новое сообщение в очереди' })
          await idleAi(rt)
          return
        }
        await waitFor(() => runs().length === 2, { what: 'второй запуск для нового сообщения' })
        await idleAi(rt)
        controller.abort()
      })
      assert.equal(runs().length, 2)
      assert.equal(queueOnDisk().items.length, 0)
    })

    it('очередь продолжается при остановленном опросе (ключ отозван): ИИ от синхронизации не зависит', async () => {
      const id = seedRun()
      control({ mode: 'sleep', ms: 500 })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        if (n === 2) { // команда ИИ работает; опрос останавливается
          await waitFor(() => rt.ai.runner.snapshot().current !== null, { what: 'запуск команды' })
          api.revokeKey()
          return
        }
        assert.equal(rt.stopped.reason, 'auth')
        await waitFor(() => status().ai.lastRun?.ok === true, { what: 'команда доработала при остановленном опросе' })
        await idleAi(rt)
        controller.abort()
      })
      assert.equal(status().state, 'stopped')
      assert.equal(queueOnDisk().items.length, 0)
    })
  })
  // ── Б1: данные портала не попадают в аргументы ──────────────────────────────────────────────────────────────────────

  describe('данные портала и аргументы команды', () => {
    it('объект «ЖК King & Sons» (и кавычки, ; $() %) в имени папки: в аргументах только UUID и номер, путь — в рабочей папке и переменных', async () => {
      const id = api.addRequest({ n: 1051, status: 'in_progress' })
      api.patchRequest(id, (pkg) => { pkg.request.object.name = "ЖК King & Sons; $(calc) 'x' %PATH%" })
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => runs().length === 1, { what: 'запуск команды' })
        await idleAi(rt)
        controller.abort()
      })
      const [probe] = runs()
      assert.ok(probe.env.OSP_REQUEST_DIR.includes('King & Sons'), 'имя с & попало в папку заявки')
      assert.deepEqual(probe.argv, [id, '1051'])
      for (const arg of probe.argv) assert.ok(!/[&;$()'%\\/]/.test(arg), `метасимвол оболочки в аргументе «${arg}»`)
      assert.equal(fs.realpathSync(probe.cwd), fs.realpathSync(probe.env.OSP_REQUEST_DIR))
      assert.ok(probe.env.OSP_RESULT_DIR.endsWith('6. Проверка ИИ'))
    })

    it('команда — оболочка или интерпретатор сценариев: в журнале предупреждение; обычный исполняемый файл — без него', async () => {
      const config = (command) => baseConfig({ root: dirs.root, ai: { ...AI_DEFAULTS, command } })
      for (const name of ['cmd.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe', 'mshta.exe', 'POWERSHELL.EXE']) {
        const log = memoryLog()
        await createAiService({ dir: dirs.base, config: config(`C:\\Windows\\System32\\${name}`), buffer: {}, log }).load()
        const warning = log.records.find((r) => r.event === 'ai_command_is_shell')
        assert.ok(warning, name)
        assert.equal(warning.level, 'warn')
        assert.equal(warning.command, name.toLowerCase())
      }
      const log = memoryLog()
      await createAiService({ dir: dirs.base, config: config(process.execPath), buffer: {}, log }).load()
      assert.ok(!log.records.some((r) => r.event === 'ai_command_is_shell'))
    })
  })

  // ── Б2: сироты команды ИИ ───────────────────────────────────────────────────────────────────────────────────────────

  describe('команда, оставшаяся от погибшего процесса программы', () => {
    const orphans = []
    const spawnOrphan = () => {
      // Лидер своей группы процессов, как запускает команды сама программа (detached).
      const child = spawnChild(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
      child.unref()
      orphans.push(child)
      return child
    }
    afterEach(() => {
      for (const child of orphans.splice(0)) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* уже завершён */ }
      }
    })
    const queueWith = (id, running) => fs.writeFileSync(queueFile(), JSON.stringify({
      format: 1,
      items: [{ requestId: id, number: 1051, reasons: ['files'], queuedAt: clock.value.toISOString(), attempts: 0, nextAttemptAt: null, lastError: null }],
      failed: [], running,
    }))
    const linuxOnly = { skip: process.platform !== 'linux' && 'проверка процессов через /proc; Windows — подменой PowerShell (ниже)' }
    // Первая выгрузка прошла, заявка в буфере; затем run стартует с записью `running` от «погибшей» программы.
    const startWith = async (running, extra = {}) => {
      const id = api.addRequest({ n: 1051, status: 'in_progress' })
      await runOnce(base)
      queueWith(id, running(id))
      let afterRecover = null
      await loop(async (n, controller, rt) => {
        await idleAi(rt)
        afterRecover = { queue: queueOnDisk(), runsCount: runs().length }
        controller.abort()
      }, extra)
      return { id, ...afterRecover }
    }

    it('пока команда работает, в очереди записан running (pid, startedAt, образ); по окончании запуска он снят', linuxOnly, async () => {
      const id = api.addRequest({ n: 1051, status: 'in_progress' })
      control({ mode: 'sleep', ms: 300 })
      let during = null
      let probePid = null
      await loop(async (n, controller, rt) => {
        if (n === 1) { addFile(id, 1); return }
        await waitFor(() => queueOnDisk().running?.pid > 0 && runs().length === 1, { what: 'отметка о запуске и запуск пробы' })
        during = queueOnDisk().running
        probePid = Number(/-(\d+)\.json$/.exec(fs.readdirSync(outDir).find((name) => /^run-/.test(name)) ?? '')?.[1])
        await idleAi(rt)
        controller.abort()
      })
      assert.equal(during.requestId, id)
      assert.equal(during.pid, probePid, 'записан номер процесса команды')
      assert.equal(during.image, process.execPath)
      assert.ok(Number.isFinite(Date.parse(during.startedAt)))
      assert.equal(queueOnDisk().running, null)
      assert.equal(queueOnDisk().items.length, 0)
    })

    it('живая команда прежнего запуска (тот же образ, начата не позже startedAt) завершается до первого запуска; прерванный запуск — попытка', linuxOnly, async () => {
      const orphan = spawnOrphan()
      const startedAt = new Date().toISOString()
      const id = api.addRequest({ n: 1051, status: 'in_progress' })
      await runOnce(base)
      queueWith(id, { requestId: id, pid: orphan.pid, startedAt, image: process.execPath })
      await loop(async (n, controller, rt) => {
        if (n === 1) {
          await idleAi(rt)
          await waitFor(() => !alive(orphan.pid), { what: 'завершение сироты' })
          const data = queueOnDisk()
          assert.equal(runs().length, 0, 'новый запуск не начат, пока сирота работала или сразу после неё')
          assert.equal(data.running, null)
          assert.equal(data.items[0].attempts, 1)
          assert.equal(data.items[0].lastError.message, 'запуск прерван: программа остановилась, не дождавшись завершения команды')
          assert.equal(data.items[0].nextAttemptAt, new Date(clock.value.getTime() + HOUR).toISOString(), 'повтор не раньше чем через час')
          advance(61 * 60_000)
          return
        }
        await waitFor(() => runs().length === 1, { what: 'запуск через час' })
        await idleAi(rt)
        controller.abort()
      })
      const events = logRecords().map((r) => r.event)
      assert.ok(events.includes('ai_orphan_killed'))
      assert.equal(queueOnDisk().items.length, 0)
    })

    it('сирота — чужой процесс (другой образ, номер достался другой программе): не завершается, запуск засчитан как попытка', linuxOnly, async () => {
      const orphan = spawnOrphan()
      const out = await startWith((id) => ({ requestId: id, pid: orphan.pid, startedAt: new Date().toISOString(), image: '/usr/bin/другая-программа' }))
      assert.ok(alive(orphan.pid), 'чужой процесс не тронут')
      assert.equal(out.queue.running, null)
      assert.equal(out.queue.items[0].attempts, 1)
      assert.equal(out.runsCount, 0)
      const warning = logRecords().find((r) => r.event === 'ai_orphan_not_stopped')
      assert.equal(warning.reason, 'other-image')
    })

    it('номер процесса повторно использован (процесс начат позже startedAt): не завершается', linuxOnly, async () => {
      const orphan = spawnOrphan()
      const out = await startWith((id) => ({ requestId: id, pid: orphan.pid, startedAt: new Date(Date.now() - 3600 * 1000).toISOString(), image: process.execPath }))
      assert.ok(alive(orphan.pid), 'процесс, начатый после записанного запуска, не тронут')
      assert.equal(out.queue.items[0].attempts, 1)
      assert.equal(logRecords().find((r) => r.event === 'ai_orphan_not_stopped').reason, 'other-start')
    })

    it('процесса уже нет: запись снята, запуск засчитан как попытка, ошибки нет', linuxOnly, async () => {
      const finished = spawnChild(process.execPath, ['-e', ''], { stdio: 'ignore' })
      await new Promise((resolve) => finished.on('close', resolve))
      const out = await startWith((id) => ({ requestId: id, pid: finished.pid, startedAt: new Date().toISOString(), image: process.execPath }))
      assert.equal(out.queue.running, null)
      assert.equal(out.queue.items[0].attempts, 1)
      assert.ok(logRecords().some((r) => r.event === 'ai_orphan_gone'))
      assert.ok(!logRecords().some((r) => r.level === 'error'))
    })

    it('проверить процесс не удалось (например, PowerShell недоступен): он не трогается, в журнале предупреждение, попытка засчитана', async () => {
      const out = await startWith((id) => ({ requestId: id, pid: 4242, startedAt: new Date().toISOString(), image: process.execPath }), {
        aiDeps: { inspect: async () => { throw new Error('PowerShell недоступен') }, terminate: async () => assert.fail('чужой процесс не завершается') },
      })
      assert.equal(out.queue.items[0].attempts, 1)
      const warning = logRecords().find((r) => r.event === 'ai_orphan_not_stopped')
      assert.equal(warning.reason, 'unverified')
    })

    it('once сирот не трогает: отметка и очередь остаются как были', async () => {
      const id = api.addRequest({ n: 1051, status: 'in_progress' })
      await runOnce(base)
      const running = { requestId: id, pid: 4242, startedAt: clock.value.toISOString(), image: process.execPath }
      queueWith(id, running)
      await runOnce(base)
      assert.deepEqual(queueOnDisk().running, running)
      assert.equal(queueOnDisk().items[0].attempts, 0)
    })
  })

})

describe('ИИ: процессы в Windows и сироты (подмена PowerShell и taskkill)', () => {
  let dirs
  beforeEach(() => { dirs = makeDirs() })
  afterEach(() => dirs.cleanup())

  const powerShell = (answer) => {
    const calls = []
    const spawn = (command, args, options) => {
      const child = new EventEmitter()
      const chunks = []
      child.stdin = new Writable({ write(chunk, enc, cb) { chunks.push(chunk); cb() } })
      child.stdout = new PassThrough()
      child.kill = () => true
      calls.push({ command, args, options, stdin: () => Buffer.concat(chunks).toString('utf8') })
      child.stdin.on('finish', () => setImmediate(() => {
        if (answer) child.stdout.write(answer)
        child.emit('close', 0)
      }))
      return child
    }
    spawn.calls = calls
    return spawn
  }

  it('inspectProcess: неизменный сценарий PowerShell по абсолютному пути, номер процесса — через stdin; ответ разобран, пустой ответ — процесса нет', async () => {
    const answer = JSON.stringify({ path: 'C:\\Tools\\ai.exe', start: '2026-12-15T07:00:00.0000000Z' })
    const spawn = powerShell(answer)
    const info = await inspectProcess(4242, { platform: 'win32', spawn, env: { SystemRoot: 'C:\\Windows' } })
    assert.deepEqual(info, { alive: true, image: 'C:\\Tools\\ai.exe', startedAtMs: Date.parse('2026-12-15T07:00:00Z') })
    const [call] = spawn.calls
    assert.equal(call.command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    assert.deepEqual(call.args, powerShellArgs(INSPECT_SCRIPT))
    assert.equal(call.stdin(), '4242')
    assert.ok(!call.args.join(' ').includes('4242'), 'номер процесса не вшит в текст сценария')
    assert.equal(call.options.windowsHide, true)
    assert.deepEqual(await inspectProcess(4243, { platform: 'win32', spawn: powerShell(''), env: {} }), { alive: false })
  })

  it('Windows: образ сравнивается без учёта регистра, дерево завершается через terminate (taskkill /T /F), затем ждём исчезновения; без записи running recover ничего не делает', async () => {
    const log = memoryLog()
    const file = path.join(dirs.base, 'ai-queue.json')
    const requestId = uuid(0x1000 + 1051)
    const startedAt = '2026-12-15T07:00:00.000Z'
    fs.writeFileSync(file, JSON.stringify({
      format: 1, failed: [], running: { requestId, pid: 777, startedAt, image: 'C:\\Tools\\ai.exe' },
      items: [{ requestId, number: 1051, reasons: ['files'], queuedAt: startedAt, attempts: 0, nextAttemptAt: null, lastError: null }],
    }))
    const queue = createAiQueue({ file, now: () => new Date('2026-12-15T09:00:00.000Z'), log })
    await queue.load()
    let alive777 = true
    const terminated = []
    const runner = createAiRunner({
      queue, ai: { ...AI_DEFAULTS, command: 'C:\\Tools\\ai.exe' }, root: dirs.root, log, platform: 'win32', now: () => new Date('2026-12-15T09:00:00.000Z'),
      inspect: async () => (alive777 ? { alive: true, image: 'c:\\tools\\AI.EXE', startedAtMs: Date.parse(startedAt) + 200 } : { alive: false }),
      terminate: async (child) => { terminated.push(child.pid); alive777 = false },
      setTimer: (fn) => { fn(); return 0 },
    })
    const result = await runner.recover()
    assert.deepEqual(terminated, [777])
    assert.equal(result.action, 'kill')
    assert.equal(queue.running, null)
    assert.equal(queue.items[0].attempts, 1)
    assert.ok(log.records.some((r) => r.event === 'ai_orphan_killed'))
    assert.equal(await runner.recover(), null, 'второй раз записи нет')
  })

  it('последняя попытка прервана гибелью программы: после MAX_ATTEMPTS запись уходит в «не удалось»', async () => {
    const log = memoryLog()
    const file = path.join(dirs.base, 'ai-queue.json')
    const requestId = uuid(0x1000 + 1051)
    fs.writeFileSync(file, JSON.stringify({
      format: 1, failed: [], running: { requestId, pid: null, startedAt: '2026-12-15T07:00:00.000Z', image: 'x' },
      items: [{ requestId, number: 1051, reasons: ['files'], queuedAt: '2026-12-15T06:00:00.000Z', attempts: MAX_ATTEMPTS - 1, nextAttemptAt: null, lastError: null }],
    }))
    const queue = createAiQueue({ file, log })
    await queue.load()
    const runner = createAiRunner({ queue, ai: { ...AI_DEFAULTS, command: '/opt/ai' }, root: dirs.root, log })
    const result = await runner.recover()
    assert.equal(result.gaveUp, true)
    assert.equal(queue.size, 0)
    assert.equal(queue.failed.length, 1)
    assert.ok(log.records.some((r) => r.event === 'ai_gave_up'))
  })
})

describe('ИИ: окна потери постановки', () => {
  let dirs
  beforeEach(() => { dirs = makeDirs() })
  afterEach(() => dirs.cleanup())

  const requestId = uuid(0x1000 + 1051)
  const pkg = (extra = {}) => ({ request: { id: requestId, number: 1051, status: 'new' }, files: [{ id: uuid(0x3001) }], messages: [], history: [], ...extra })
  const args = { kind: 'request', prev: null, next: { package: pkg() }, ctx: { reason: 'new', initial: false } }
  const queuePath = () => path.join(dirs.base, AI_QUEUE_FILE)
  const slowRename = (ms) => ({ ...fs.promises, rename: async (...a) => { await new Promise((resolve) => setTimeout(resolve, ms)); return fs.promises.rename(...a) } })
  const service = (fsp, log = memoryLog()) => createAiService({ dir: dirs.base, config: baseConfig({ root: dirs.root, ai: { ...AI_DEFAULTS, command: null } }), buffer: {}, log, fsp })

  it('apply заявки возвращается только после записи очереди на диск: пакет не принимается раньше постановки', async () => {
    const svc = service(slowRename(80))
    await svc.load()
    const out = await svc.wrapApply(async () => 'итог apply')(args)
    assert.equal(out, 'итог apply')
    assert.deepEqual(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).items.map((i) => i.requestId), [requestId], 'очередь уже на диске к моменту возврата apply')
  })

  it('очередь не записалась: пакет всё равно принимается, в журнале — что постановка не сохранена; при остановке запись повторяется', async () => {
    let failures = 1
    const fsp = { ...fs.promises, rename: async (...a) => { if (failures-- > 0) throw Object.assign(new Error('диск недоступен'), { code: 'EIO' }); return fs.promises.rename(...a) } }
    const log = memoryLog()
    const svc = service(fsp, log)
    await svc.load()
    const out = await svc.wrapApply(async () => 'итог apply')(args)
    assert.equal(out, 'итог apply', 'сбой очереди не мешает приёму пакета')
    assert.ok(log.records.some((r) => r.event === 'ai_enqueue_not_persisted' && r.requestId === requestId))
    assert.equal(fs.existsSync(queuePath()), false)
    await svc.stop()
    assert.deepEqual(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).items.map((i) => i.requestId), [requestId], 'при остановке очередь переписана')
    assert.ok(!log.records.some((r) => r.event === 'ai_queue_not_saved'))
  })

  it('очередь так и не записалась при остановке — ошибка в журнале (постановка потеряна, но об этом известно)', async () => {
    const fsp = { ...fs.promises, rename: async () => { throw Object.assign(new Error('диск недоступен'), { code: 'EIO' }) } }
    const log = memoryLog()
    const svc = service(fsp, log)
    await svc.load()
    await svc.wrapApply(async () => undefined)(args)
    await svc.stop()
    assert.ok(log.records.some((r) => r.event === 'ai_queue_not_saved' && r.level === 'error'))
  })

  it('пока последняя попытка не удалась, пришли новые причины: попытки сбрасываются, заявка остаётся в очереди и в «не удалось» не попадает', async () => {
    const file = path.join(dirs.base, 'q.json')
    fs.writeFileSync(file, JSON.stringify({
      format: 1, failed: [], running: null,
      items: [{ requestId, number: 1051, reasons: ['files'], queuedAt: '2026-12-15T07:00:00.000Z', attempts: MAX_ATTEMPTS - 1, nextAttemptAt: null, lastError: null }],
    }))
    const log = memoryLog()
    const queue = createAiQueue({ file, log })
    await queue.load()
    fs.mkdirSync(path.join(dirs.root, 'Объект', 'Контрагент', 'ID 1051 — ДС'), { recursive: true })
    const children = []
    const runner = createAiRunner({
      queue, ai: { ...AI_DEFAULTS, command: '/opt/ai' }, root: dirs.root, log, readLayout: async () => ({ folder: 'Объект/Контрагент/ID 1051 — ДС' }),
      spawn: () => { const child = new EventEmitter(); child.pid = 5000 + children.length; children.push(child); return child },
      terminate: async () => {},
    })
    runner.kick()
    await waitFor(() => children.length === 1, { what: 'первый запуск' })
    queue.enqueue({ requestId, number: 1051, reasons: ['messages'] }) // пока команда работает, пришло сообщение
    children[0].emit('close', 1, null) // и она закончилась ошибкой третьей попытки
    await waitFor(() => children.length === 2, { what: 'повторный запуск для нового сообщения' })
    assert.deepEqual(queue.failed, [], 'в «не удалось» не попала')
    assert.equal(queue.items[0].attempts, 0, 'попытки сброшены: это новая работа')
    assert.deepEqual(queue.items[0].reasons, ['files', 'messages'])
    assert.equal(queue.items[0].lastError.message, 'код выхода 1')
    assert.ok(!log.records.some((r) => r.event === 'ai_gave_up'))
    children[1].emit('close', 0, null)
    await runner.idle()
    assert.equal(queue.size, 0)
  })

  it('контроль: без новых причин третья неудача — «не удалось»', async () => {
    const file = path.join(dirs.base, 'q.json')
    fs.writeFileSync(file, JSON.stringify({
      format: 1, failed: [], running: null,
      items: [{ requestId, number: 1051, reasons: ['files'], queuedAt: '2026-12-15T07:00:00.000Z', attempts: MAX_ATTEMPTS - 1, nextAttemptAt: null, lastError: null }],
    }))
    const queue = createAiQueue({ file })
    await queue.load()
    queue.begin(requestId)
    const result = queue.fail(requestId, { message: 'код выхода 1', code: 1 })
    assert.equal(result.gaveUp, true)
    assert.equal(queue.failed.length, 1)
    assert.equal(queue.size, 0)
  })
})
