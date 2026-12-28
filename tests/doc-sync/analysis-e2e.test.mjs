// «ИИ-анализ» целиком: настоящая программа (`run`) против фальшивого портала, настоящий процесс сайдкара, подделка agentapi.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { runLoop } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { baseConfig, makeDirs, storedFile, treeOf } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi } from './lib/fake-api.mjs'
import { fakeAgentapi } from './lib/fake-agentapi.mjs'
import { readJson, seedRequest } from './lib/analysis-env.mjs'

const SIDECAR = fileURLToPath(new URL('../../clients/doc-sync/sidecar/main.js', import.meta.url))
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what) => {
  for (let i = 0; i < 400; i += 1) {
    if (await check()) return
    await pause(25)
  }
  assert.fail(`не дождались: ${what}`)
}
const TIMINGS = { queueMs: 50, pollMs: 25, renewMs: 100 }

describe('«ИИ-анализ»: программа, сайдкар и Antigravity', { skip: process.platform === 'win32' && 'подделка agentapi.exe — сценарий с shebang' }, () => {
  let api
  let dirs
  let agent
  let workDir
  let running

  beforeEach(async () => {
    api = await startFakeApi()
    dirs = makeDirs()
    agent = fakeAgentapi(dirs.base)
    workDir = path.join(dirs.base, 'work')
    running = []
  })
  afterEach(async () => {
    for (const stop of running.reverse()) await stop()
    await api.close()
    dirs.cleanup()
  })

  function startSidecar() {
    const env = { ...agent.env(), ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(dirs.base, 'sidecar-data') }
    fs.mkdirSync(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR, { recursive: true })
    const child = spawn(process.execPath, [SIDECAR, '--dir', workDir, '--beat-ms', '50', '--scan-ms', '50'], { env, stdio: 'ignore' })
    const exited = new Promise((resolve) => child.on('exit', resolve))
    running.push(async () => { child.kill('SIGTERM'); await exited })
  }

  // `run`: цикл выгрузки повторяется по команде теста (cycle()), служба анализа — своими таймерами.
  function startProgram({ enabled = true, analysisDeps = { timings: TIMINGS } } = {}) {
    const controller = new AbortController()
    let wake = null
    let cycles = 0
    const sleep = (ms, signal) => new Promise((resolve, reject) => {
      cycles += 1
      const abort = () => reject(new AbortedError())
      signal.addEventListener('abort', abort, { once: true })
      wake = () => { signal.removeEventListener('abort', abort); resolve() }
    })
    const config = baseConfig({ apiBase: api.baseUrl, root: dirs.root, analysis: { enabled, dir: workDir, timeoutMin: 60 } })
    if (enabled) config.ai.triggers = []
    const paths = resolvePaths({ dataDir: dirs.dataDir })
    const done = runLoop({
      config, paths, secret: createMemorySecretStore(TEST_KEY), apiOptions: { maxPerMinute: null }, sleep, signal: controller.signal, analysisDeps,
    })
    const stop = async () => { controller.abort(); await done }
    running.push(stop)
    return {
      stop,
      async cycle() {
        const before = cycles
        await until(() => wake !== null, 'первый цикл')
        wake()
        await until(() => cycles > before, 'следующий цикл')
      },
      ready: () => until(() => cycles > 0, 'первый цикл'),
      status: () => readJson(paths.statusFile),
    }
  }

  it('запрос юриста проходит весь путь: выгрузка, задание, сайдкар, ответ ИИ, запись на портал', async () => {
    const ids = seedRequest(api)
    agent.control({ answer: true })
    startSidecar()
    const program = startProgram()
    await program.ready()
    const jobId = api.addJob(ids.requestId, { comment: 'Проверь суммы' })
    await until(() => api.job(jobId).state === 'done', 'результат на портале')
    const job = api.job(jobId)
    assert.equal(job.result.verdict, 'Проверено документов: 3')
    assert.deepEqual([...job.files.values()].map((f) => f.name), ['Отчёт.md'])
    assert.equal(job.result.documentIds.length, 1)
    await until(() => program.status().analysis?.lastDone?.number === 1, 'состояние')
    assert.equal(agent.calls().length, 1)

    // Второй запрос по той же заявке — в тот же диалог.
    const again = api.addJob(ids.requestId)
    await until(() => api.job(again).state === 'done', 'второй результат')
    assert.deepEqual(agent.calls().map((c) => c.command), ['new-conversation', 'send-message'])
  })

  it('приложение закрыто: заявка ждёт в очереди, выгрузка идёт; открыли — выполняется', async () => {
    const ids = seedRequest(api)
    agent.control({ answer: true })
    const jobId = api.addJob(ids.requestId)
    const program = startProgram()
    await program.ready()
    await pause(300)
    assert.equal(api.job(jobId).state, 'waiting')
    api.patchRequest(ids.requestId, (pkg) => { pkg.files.push(storedFile(api, { n: 55, name: 'Досланный.docx' })) })
    await program.cycle()
    assert.ok(treeOf(dirs.root).some((p) => p.endsWith('/Досланный.docx')))
    startSidecar()
    await until(() => api.job(jobId).state === 'done', 'результат после открытия приложения')
    assert.equal(api.job(jobId).result.verdict, 'Проверено документов: 4')
  })

  it('прежний портал без очереди анализа: выгрузка идёт, в журнале одна строка', async () => {
    seedRequest(api)
    api.fault({ match: '/analysis/', status: 404, times: 1000 })
    startSidecar()
    const program = startProgram()
    await program.ready()
    await until(() => api.analysisCalls().length >= 3, 'повторные опросы')
    await program.cycle()
    await program.stop()
    assert.ok(treeOf(dirs.root).some((p) => p.endsWith('/Смета.xlsx')))
    const logs = fs.readdirSync(path.join(dirs.dataDir, 'logs')).map((f) => fs.readFileSync(path.join(dirs.dataDir, 'logs', f), 'utf8')).join('')
    assert.equal(logs.split('analysis_queue_unavailable').length - 1, 1)
    assert.equal(program.status().analysis.problem, 'портал не принимает запросы анализа')
  })

  it('анализ выключен: при живом сайдкаре и запросе в очереди — ни одного обращения к анализу', async () => {
    const ids = seedRequest(api)
    const jobId = api.addJob(ids.requestId)
    startSidecar()
    await until(() => fs.existsSync(path.join(workDir, 'alive.json')), 'отметка сайдкара')
    const program = startProgram({ enabled: false })
    await program.ready()
    await pause(300)
    await program.cycle()
    assert.equal(api.analysisCalls().length, 0)
    assert.equal(api.job(jobId).state, 'waiting')
    assert.equal(fs.existsSync(path.join(workDir, 'jobs')), false)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'analysis.json')), false)
    assert.deepEqual(program.status().analysis, { enabled: false })
  })

  it('пока служба собирает пути файлов, цикл выгрузки их не раскладывает', async () => {
    const ids = seedRequest(api)
    startSidecar()
    // Сбор путей «зависает» на первом обращении к файлу архива, пока тест не отпустит.
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let held = false
    const fsp = { ...fs.promises, lstat: async (file) => {
      if (String(file).startsWith(dirs.root)) { held = true; await gate }
      return fs.promises.lstat(file)
    } }
    const program = startProgram({ analysisDeps: { timings: TIMINGS, fsp } })
    await program.ready()
    api.addJob(ids.requestId)
    await until(() => held, 'служба начала собирать пути')
    api.patchRequest(ids.requestId, (pkg) => { pkg.files.push(storedFile(api, { n: 57, name: 'Во время анализа.docx' })) })
    const arrived = () => treeOf(dirs.root).some((p) => p.endsWith('/Во время анализа.docx'))
    const cycle = program.cycle()
    try {
      await pause(500)
      assert.equal(arrived(), false, 'цикл ждёт')
    } finally {
      release()
      await cycle
    }
    assert.equal(arrived(), true)
  })

  it('ошибка службы анализа не останавливает выгрузку', async () => {
    const ids = seedRequest(api)
    startSidecar()
    const program = startProgram({ analysisDeps: { timings: TIMINGS, onStatus: () => { throw new Error('сбой службы') } } })
    await program.ready()
    api.patchRequest(ids.requestId, (pkg) => { pkg.files.push(storedFile(api, { n: 56, name: 'Ещё.docx' })) })
    await program.cycle()
    assert.ok(treeOf(dirs.root).some((p) => p.endsWith('/Ещё.docx')))
    await program.stop()
  })
})
