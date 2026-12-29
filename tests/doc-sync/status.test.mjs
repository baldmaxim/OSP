// Команда status (status-command.js, cli.js): последний цикл, ошибки с HTTP и code, «опрос остановлен», «уже запущена другая копия»,
// следующий цикл, очередь ИИ (длина, текущая заявка, последний запуск, «не удалось»), путь к журналу; код выхода 0, при остановке — 3.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AI_QUEUE_FILE } from '../../clients/doc-sync/lib/ai.js'
import { main } from '../../clients/doc-sync/lib/cli.js'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { acquireLock } from '../../clients/doc-sync/lib/lock.js'
import { EXIT, runLoop, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { SecretError, createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { STATUS_EXIT, formatStatus, runStatus } from '../../clients/doc-sync/lib/status-command.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { baseConfig, fakeSleep, makeDirs, readAllFiles, storedFile } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi, uuid } from './lib/fake-api.mjs'

const BIN = fileURLToPath(new URL('../../clients/doc-sync/bin/doc-sync.js', import.meta.url))
// Полный путь к «команде ИИ» в системе тестов (настройки требуют полный путь) и он же в шаблоне для проверки текста.
const AI_EXE = process.platform === 'win32' ? 'C:\\Tools\\ai.exe' : '/opt/tools/ai'
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const collector = () => { const chunks = []; return { write: (text) => { chunks.push(String(text)); return true }, text: () => chunks.join('') } }

describe('Команда status', () => {
  let api
  let dirs
  let env
  let base
  let statusFile

  const writeConfig = (extra = {}) => fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ apiBase: api.baseUrl, root: dirs.root, pollMinutes: 5, ...extra }))
  const writeStatus = (patch) => fs.writeFileSync(statusFile, JSON.stringify(patch))
  const show = async (extra = {}) => {
    const out = collector()
    const code = await runStatus({ env, stdout: out, ...extra })
    return { code, text: out.text() }
  }
  const queueFile = () => path.join(dirs.root, '.sync', AI_QUEUE_FILE)
  const writeQueue = (data) => {
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), JSON.stringify({ format: 1, items: [], failed: [], ...data }))
  }
  const loop = async (onSleep, extra = {}) => {
    const controller = new AbortController()
    let n = 0
    let runtime = null
    const sleep = async (ms, signal) => {
      n += 1
      await onSleep(n, controller, runtime)
      if (signal.aborted) throw new AbortedError()
    }
    return runLoop({ ...base, ...extra, sleep, signal: controller.signal, onReady: (rt) => { runtime = rt } })
  }

  beforeEach(async () => {
    api = await startFakeApi()
    dirs = makeDirs()
    env = { OSP_DOC_SYNC_HOME: dirs.dataDir }
    statusFile = path.join(dirs.dataDir, 'status.json')
    base = {
      config: baseConfig({ apiBase: api.baseUrl, root: dirs.root }), paths: resolvePaths({ dataDir: dirs.dataDir }), secret: createMemorySecretStore(TEST_KEY),
      sleep: fakeSleep(), apiOptions: { maxPerMinute: null },
    }
    writeConfig()
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  it('программа ещё не запускалась: понятный текст, код 0, путь к журналу', async () => {
    const { code, text } = await show()
    assert.equal(code, STATUS_EXIT.OK)
    assert.match(text, /программа ещё не запускалась/)
    assert.ok(text.includes(path.join(dirs.dataDir, 'logs')))
    assert.match(text, /Проверка ИИ: команда не задана/)
  })

  it('после цикла: начало, конец, итог, счётчики, последний успешный цикл, «ошибок нет», процесс не запущен; код 0', async () => {
    api.addContract({ n: 134, type: 'dp' })
    api.addRequest({ n: 1051 })
    api.addRequest({ n: 1052 })
    assert.equal((await runOnce(base)).exitCode, EXIT.OK)
    const { code, text } = await show()
    assert.equal(code, 0)
    assert.match(text, /^ОСП — выгрузка заявок ДП\/ДС, версия \d+\.\d+\.\d+$/m)
    assert.match(text, /^Процесс: не запущен\.$/m)
    assert.match(text, /^Состояние: простой\.$/m)
    assert.match(text, /^Последний цикл: начало \d\d\.\d\d\.\d{4} \d\d:\d\d, конец \d\d\.\d\d\.\d{4} \d\d:\d\d.*итог: выгрузка завершена \(первая выгрузка\)\.$/m)
    assert.match(text, /в индексе: заявок 2, записей реестра 1; новых 3, изменённых 0, принято пакетов 3, не принято 0; ошибок в цикле: 0\./)
    assert.match(text, /^Последний успешный цикл: \d\d\.\d\d\.\d{4}/m)
    assert.match(text, /^Всего циклов: 1 \(завершено 1, без изменений 0, частично 0, неудачных 0\); принято пакетов: 3\.$/m)
    assert.match(text, /^Ошибок нет\.$/m)
    assert.ok(text.includes(`Журнал: ${path.join(dirs.dataDir, 'logs')}`))
    assert.ok(!text.includes('Следующий цикл'), 'у остановленной программы следующего цикла нет')
  })

  it('время — по московскому календарю: 07:00 UTC — 10:00', () => {
    const text = formatStatus({
      status: { pid: null, state: 'idle', startedAt: '2026-12-15T07:00:00.000Z', lastCycle: { startedAt: '2026-12-15T07:00:00.000Z', finishedAt: '2026-12-15T07:01:05.000Z', durationMs: 65_000, outcome: 'not_modified', firstSync: false, counts: {}, errors: 0 }, errors: [] },
      paths: { logDir: 'L', dataDir: 'D' },
    })
    assert.match(text, /начало 15\.12\.2026 10:00, конец 15\.12\.2026 10:01 \(65 с\), итог: без изменений \(304\)\./)
  })

  it('работающая программа: PID, ожидание, время следующего цикла (nextCycleAt)', async () => {
    api.addRequest({ n: 1051 })
    let seen = null
    await loop(async (n, controller, rt) => {
      await rt.status.settled()
      seen = await show() // этот же процесс жив: PID из status.json есть в системе
      controller.abort()
    })
    assert.match(seen.text, new RegExp(`^Процесс: работает \\(PID ${process.pid}\\), запущен \\d\\d\\.\\d\\d\\.\\d{4}`, 'm'))
    assert.match(seen.text, /^Состояние: ожидание следующего цикла\.$/m)
    assert.match(seen.text, /^Следующий цикл: \d\d\.\d\d\.\d{4} \d\d:\d\d\.$/m)
    assert.equal(seen.code, 0)
  })

  it('процесс из status.json не найден — «завершилась аварийно», следующего цикла не обещает', async () => {
    writeStatus({ pid: 99_999_999, state: 'idle', startedAt: '2026-12-15T07:00:00.000Z', nextCycleAt: '2026-12-15T07:05:00.000Z', errors: [], counters: {} })
    const { code, text } = await show({ isAlive: () => false })
    assert.equal(code, 0)
    assert.match(text, /Процесс: не найден \(последний PID 99999999\)/)
    assert.ok(!text.includes('Следующий цикл'))
  })

  it('идёт цикл: ход обработки пакетов', async () => {
    writeStatus({ pid: process.pid, state: 'syncing', progress: { done: 25, total: 400 }, errors: [], counters: {} })
    const { text } = await show()
    assert.match(text, /^Состояние: идёт цикл опроса \(обработано 25 из 400\)\.$/m)
  })

  it('опрос остановлен из-за ключа (401): текст сервера, HTTP и code, подсказка про смену ключа; код выхода 3', async () => {
    api.addRequest({ n: 1051 })
    await runOnce(base)
    api.revokeKey()
    api.addRequest({ n: 1052 })
    assert.equal((await runOnce(base)).exitCode, EXIT.STOPPED)
    const { code, text } = await show()
    assert.equal(code, STATUS_EXIT.STOPPED)
    assert.equal(STATUS_EXIT.STOPPED, 3)
    assert.match(text, /^Состояние: опрос остановлен: Ключ API отозван$/m)
    assert.match(text, /HTTP 401, код OSP_API_KEY_REVOKED, с \d\d\.\d\d\.\d{4}/)
    assert.match(text, /Сменить ключ/)
    assert.match(text, /Последние ошибки.*:\n.*HTTP 401, код OSP_API_KEY_REVOKED: Ключ API отозван/s)
  })

  it('ключ не задан: «опрос остановлен», код 3, ключа в выводе нет', async () => {
    base.secret = createMemorySecretStore()
    assert.equal((await runOnce(base)).exitCode, EXIT.STOPPED)
    const { code, text } = await show()
    assert.equal(code, 3)
    assert.match(text, /опрос остановлен: ключ API не задан/)
  })

  it('ошибки с HTTP и code: 503 портала и повреждённый ответ; код 0 (опрос не остановлен)', async () => {
    api.addRequest({ n: 1051 })
    api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', times: 99 })
    assert.equal((await runOnce(base)).exitCode, EXIT.ERROR)
    const { code, text } = await show()
    assert.equal(code, 0)
    assert.match(text, /итог: цикл не удался/)
    assert.match(text, /HTTP 503, код OSP_UNAVAILABLE: сервис недоступен/)
    assert.match(text, /Последние ошибки \(\d+ из \d+\):/)
  })

  it('«уже запущена другая копия»: вторая копия видна в состоянии; команда status работает, пока замок занят, и замка не берёт', async () => {
    api.addRequest({ n: 1051 })
    await runOnce(base)
    const lock = await acquireLock({ dir: path.join(dirs.root, '.sync'), platform: process.platform })
    try {
      const out = await runOnce(base)
      assert.equal(out.exitCode, EXIT.LOCKED)
      const before = fs.readFileSync(statusFile, 'utf8')
      const { code, text } = await show()
      assert.equal(code, 0)
      assert.match(text, /^Уже запущена другая копия программы \(попытка запуска \d\d\.\d\d\.\d{4} \d\d:\d\d\)\. Вторая копия не нужна\.$/m)
      assert.equal(fs.readFileSync(statusFile, 'utf8'), before, 'status ничего не пишет')
    } finally {
      await lock.release()
    }
  })

  it('очередь ИИ, команда не задана: длина очереди и записи с причинами', async () => {
    writeQueue({
      items: [
        { requestId: uuid(1), number: 1051, reasons: ['files', 'messages'], queuedAt: '2026-12-15T07:00:00.000Z', attempts: 0, nextAttemptAt: null, lastError: null },
        { requestId: uuid(2), number: 1052, reasons: ['card'], queuedAt: '2026-12-15T07:10:00.000Z', attempts: 0, nextAttemptAt: null, lastError: null },
      ],
    })
    const { code, text } = await show()
    assert.equal(code, 0)
    assert.match(text, /^Проверка ИИ: команда не задана \(ai\.command в настройках\), очередь копится: 2\.$/m)
    assert.match(text, /в очереди: заявка ID 1051 — новые файлы, новые сообщения \(с 15\.12\.2026 10:00\)/)
    assert.match(text, /в очереди: заявка ID 1052 — изменена карточка/)
  })

  it('очередь ИИ, команда задана: текущая заявка, последний запуск, ожидание повтора, «не удалось»', async () => {
    writeConfig({ ai: { command: AI_EXE, args: ['--id={requestId}'] } })
    const future = new Date(Date.now() + 3600 * 1000).toISOString()
    writeQueue({
      items: [{ requestId: uuid(1), number: 1051, reasons: ['files'], queuedAt: '2026-12-15T07:00:00.000Z', attempts: 1, nextAttemptAt: future, lastError: { at: '2026-12-15T07:30:00.000Z', message: 'код выхода 3', code: 3 } }],
      failed: [{ requestId: uuid(2), number: 1052, reasons: ['messages'], queuedAt: '2026-12-14T07:00:00.000Z', failedAt: '2026-12-15T05:00:00.000Z', attempts: 3, lastError: { at: '2026-12-15T05:00:00.000Z', message: 'таймаут 30 мин: команда остановлена', code: null } }],
    })
    writeStatus({
      pid: null, state: 'idle', errors: [], counters: {},
      ai: {
        configured: true, command: AI_EXE, queue: 1, current: { requestId: uuid(3), number: 1053, startedAt: '2026-12-15T07:40:00.000Z' },
        lastRun: { requestId: uuid(1), number: 1051, finishedAt: '2026-12-15T07:30:00.000Z', ok: false, durationMs: 1000, error: 'код выхода 3' }, failed: [],
      },
    })
    const { code, text } = await show()
    assert.equal(code, 0)
    assert.match(text, new RegExp(`^Проверка ИИ: команда «${escapeRe(AI_EXE)}», в очереди: 1 \\(ждут повтора: 1\\)\\.$`, 'm'))
    assert.match(text, /в очереди: заявка ID 1051 — новые файлы \(с 15\.12\.2026 10:00, попыток: 1, повтор не раньше /)
    // Процесса нет (pid null): запись о текущей заявке — след оборвавшегося запуска, а не сведение о работе.
    assert.match(text, /запуск ИИ прерван: заявка ID 1053, начат 15\.12\.2026 10:40; программа остановилась/)
    assert.ok(!text.includes('сейчас проверяется'))
    assert.match(text, /последний запуск: заявка ID 1051, ошибка: код выхода 3, 15\.12\.2026 10:30/)
    assert.match(text, /не удалось \(после 3 попыток\): заявка ID 1052 — таймаут 30 мин: команда остановлена, 15\.12\.2026 08:00/)
  })

  it('очередь ИИ при работающей программе: сводка из status.json, пока файл очереди недоступен', async () => {
    writeConfig({ root: path.join(dirs.base, 'нет-такого-диска'), ai: { command: AI_EXE } })
    writeStatus({ pid: null, state: 'idle', errors: [], counters: {}, ai: { configured: true, command: AI_EXE, queue: 4, retrying: 1, current: null, lastRun: null, failed: [] } })
    const { text } = await show()
    assert.match(text, new RegExp(`Проверка ИИ: команда «${escapeRe(AI_EXE)}», в очереди: 4 \\(ждут повтора: 1\\)\\.`))
    assert.match(text, /сейчас: команда не запущена/)
  })

  it('м1: процесс не найден, а в файле «идёт цикл» и «текущая заявка ИИ» — цикл прерван и запуск ИИ прерван; Планировщик — только подсказка', async () => {
    const ai = { configured: true, command: AI_EXE, queue: 1, current: { requestId: uuid(3), number: 1053, startedAt: '2026-12-15T07:40:00.000Z' }, lastRun: null, failed: [] }
    writeConfig({ ai: { command: AI_EXE } })
    writeStatus({ pid: 99_999_999, state: 'syncing', progress: { done: 25, total: 400 }, errors: [], counters: {}, ai })
    const dead = await show({ isAlive: () => false })
    assert.equal(dead.code, 0)
    assert.match(dead.text, /^Состояние: цикл прерван — процесс завершился, не закончив его \(обработано 25 из 400\)\.$/m)
    assert.ok(!dead.text.includes('идёт цикл опроса'), 'устаревшее «идёт цикл» не показывается')
    assert.ok(!dead.text.includes('сейчас проверяется'), 'устаревшее «сейчас проверяется» не показывается')
    assert.match(dead.text, /запуск ИИ прерван: заявка ID 1053, начат 15\.12\.2026 10:40/)
    assert.match(dead.text, /Процесс: не найден \(последний PID 99999999\).*Подсказка: если задача Планировщика заданий настроена, она запустит программу снова\./)

    // Тот же файл при живом процессе: цикл идёт, заявка проверяется.
    const alive = await show({ isAlive: () => true })
    assert.match(alive.text, /^Состояние: идёт цикл опроса \(обработано 25 из 400\)\.$/m)
    assert.match(alive.text, /сейчас проверяется: заявка ID 1053, с 15\.12\.2026 10:40/)
    assert.ok(!alive.text.includes('прерван'))
  })

  it('м2: подсказка зависит от причины остановки — ключ не задан, не расшифровывается, отвергнут порталом; при неработающей программе — «запустите её»', async () => {
    const stopped = (reason, message) => writeStatus({ pid: process.pid, state: 'stopped', stopped: { at: '2026-12-15T07:00:00.000Z', reason, message: `опрос остановлен: ${message}`, http: null, code: null }, errors: [], counters: {} })
    stopped('auth', 'Ключ API отозван')
    let out = await show({ isAlive: () => true })
    assert.equal(out.code, 3)
    assert.match(out.text, /Выпустите новый ключ на портале и задайте его \(«Сменить ключ\.cmd»\)\. Работающая программа подхватит новый ключ сама\./)

    stopped('no_key', 'ключ API не задан — задайте ключ командой set-key')
    out = await show({ isAlive: () => true })
    assert.match(out.text, /Ключ API не задан: задайте его \(«Сменить ключ\.cmd»\)/)
    assert.ok(!out.text.includes('Выпустите новый ключ'))

    stopped('key_unreadable', 'Ключ не расшифровывается (другая учётная запись или ограниченный режим PowerShell)')
    out = await show({ isAlive: () => true })
    assert.match(out.text, /Ключ не расшифровывается: программа запущена под другой учётной записью Windows.*ограниченном режиме языка.*«Сменить ключ\.cmd»/)
    assert.ok(!out.text.includes('Выпустите новый ключ'))

    out = await show({ isAlive: () => false })
    assert.match(out.text, /Программа сейчас не запущена: после смены ключа запустите её\./)
    assert.ok(!out.text.includes('подхватит'))
  })

  it('м2: ключ есть, но не расшифровывается (DPAPI) — причина key_unreadable в status.json и в отчёте; ключ не задан — no_key', async () => {
    const unreadable = {
      kind: 'test',
      async load() { throw new SecretError('Ключ не расшифровывается (другая учётная запись или ограниченный режим PowerShell). PowerShell завершился с кодом 1') },
      async save() {}, async remove() {},
    }
    base.secret = unreadable
    assert.equal((await runOnce(base)).exitCode, EXIT.STOPPED)
    assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).stopped.reason, 'key_unreadable')
    assert.equal(api.calls.length, 0, 'к порталу без ключа не обращаемся')
    let out = await show({ isAlive: () => false })
    assert.equal(out.code, 3)
    assert.match(out.text, /Состояние: опрос остановлен: Ключ не расшифровывается/)
    assert.match(out.text, /другой учётной записью Windows/)

    base.secret = createMemorySecretStore()
    assert.equal((await runOnce(base)).exitCode, EXIT.STOPPED)
    assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).stopped.reason, 'no_key')
    out = await show({ isAlive: () => false })
    assert.match(out.text, /Ключ API не задан: задайте его/)
  })

  it('неверные настройки и повреждённый status.json: сообщение вместо падения, код 0', async () => {
    fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ downloads: 9 }))
    let { code, text } = await show()
    assert.equal(code, 0)
    assert.match(text, /Настройки не прочитаны: .*downloads/)
    fs.writeFileSync(statusFile, '{"state":')
    ;({ code, text } = await show())
    assert.equal(code, 0)
    assert.match(text, /файл состояния повреждён/)
  })

  it('ключа в выводе нет, даже если он попал в текст ошибки сервера; в архив и данные команда ничего не пишет', async () => {
    api.addRequest({ n: 1051 })
    api.fault({ match: '/index', status: 401, code: 'OSP_API_KEY_INVALID', error: `Сбой для ключа ${TEST_KEY}`, times: 99 })
    await runOnce(base)
    const filesBefore = readAllFiles(dirs.base).map((f) => [f.file, f.text.length]).sort()
    const { text } = await show()
    assert.ok(!text.includes(TEST_KEY))
    assert.match(text, /Сбой для ключа \*\*\*/)
    assert.deepEqual(readAllFiles(dirs.base).map((f) => [f.file, f.text.length]).sort(), filesBefore)
  })

  describe('«ИИ-анализ»', () => {
    const workDir = () => path.join(dirs.base, 'work')
    const markAlive = (patch = {}) => {
      fs.mkdirSync(workDir(), { recursive: true })
      fs.writeFileSync(path.join(workDir(), 'alive.json'), JSON.stringify({ format: 1, at: new Date().toISOString(), pid: 1, agentapi: true, ...patch }))
    }
    const analysis = { enabled: true, sidecar: { ready: true, at: new Date().toISOString() }, current: null, lastFailure: null, lastDone: null, problem: null }

    it('выключен — одна строка, проверка ИИ по новым файлам показывается как раньше', async () => {
      const { text } = await show()
      assert.match(text, /^ИИ-анализ: выключен\.$/m)
      assert.match(text, /^Проверка ИИ: команда не задана/m)
    })

    it('включён: сайдкар по отметке на диске — работает, не отвечает, без agentapi', async () => {
      writeConfig({ analysis: { enabled: true, dir: workDir() } })
      assert.match((await show()).text, /Сайдкар: не отвечает — откройте приложение Antigravity/)
      markAlive()
      const { text } = await show()
      assert.match(text, /^ИИ-анализ: включён\.$/m)
      assert.match(text, /^  Сайдкар: работает \(отметка \d\d\.\d\d/m)
      assert.match(text, /^  Сейчас: заявок в работе нет\.$/m)
      assert.match(text, /выключена, пока включён ИИ-анализ/)
      assert.ok(!text.includes('Проверка ИИ: команда не задана'))
      markAlive({ agentapi: false })
      assert.match((await show()).text, /передать задание ИИ не может/)
      markAlive({ at: new Date(Date.now() - 3 * 60_000).toISOString() })
      assert.match((await show()).text, /Сайдкар: не отвечает/)
    })

    it('текущая заявка и последний сбой; без работающей программы — «прервано»', () => {
      const status = {
        pid: 1, state: 'idle', startedAt: '2026-12-15T07:00:00.000Z', errors: [],
        analysis: { ...analysis, current: { number: 12, stage: 'wait', deadlineAt: '2026-12-15T08:00:00.000Z' }, lastFailure: { at: '2026-12-15T07:30:00.000Z', number: 11, text: 'истекло время ожидания ответа' } },
      }
      const config = { analysis: { enabled: true }, ai: { command: null } }
      const running = formatStatus({ status, config, paths: { logDir: 'L', dataDir: 'D' }, alive: true })
      assert.match(running, /Сейчас: заявка ID 12 — ждёт ответа ИИ \(срок до 15\.12\.2026 11:00\)\./)
      assert.match(running, /Последний сбой: заявка ID 11 — истекло время ожидания ответа, 15\.12\.2026 10:30\./)
      assert.match(formatStatus({ status, config, paths: { logDir: 'L', dataDir: 'D' }, alive: false }), /Прервано: заявка ID 12/)
    })

    it('в status.json пишется состояние службы, а с выключенным анализом — только «выключен»', async () => {
      await runOnce(base)
      assert.deepEqual(JSON.parse(fs.readFileSync(statusFile, 'utf8')).analysis, { enabled: false })
    })
  })

  it('через main(): status выводит отчёт в stdout; код 0, код 3 при остановке; аргументы не принимаются', async () => {
    api.addRequest({ n: 1051 })
    await runOnce(base)
    const out = collector()
    const err = collector()
    assert.equal(await main(['status'], { env, stdout: out, stderr: err }), 0)
    assert.match(out.text(), /Последний цикл:/)
    assert.equal(err.text(), '')

    const extra = collector()
    assert.equal(await main(['status', 'лишнее'], { env, stdout: collector(), stderr: extra }), 2)
    assert.match(extra.text(), /не принимает аргументов/)

    api.revokeKey()
    api.addRequest({ n: 1052 })
    await runOnce(base)
    const stopped = collector()
    assert.equal(await main(['status'], { env, stdout: stopped, stderr: collector() }), 3)
    assert.match(stopped.text(), /опрос остановлен: Ключ API отозван/)
  })

  it('в отдельном процессе: bin/doc-sync.js status — код 0 без данных, код 3 при остановленном опросе', async () => {
    const run = () => spawnSync(process.execPath, [BIN, 'status'], { encoding: 'utf8', env: { ...process.env, OSP_DOC_SYNC_HOME: dirs.dataDir } })
    const empty = run()
    assert.equal(empty.status, 0, empty.stderr)
    assert.match(empty.stdout, /программа ещё не запускалась/)
    api.revokeKey()
    api.addRequest({ n: 1051 })
    await runOnce(base)
    const stopped = run()
    assert.equal(stopped.status, 3, stopped.stderr)
    assert.match(stopped.stdout, /опрос остановлен: Ключ API отозван/)
  })

  it('справка упоминает status; «заглушки» этапа 7 больше нет', () => {
    const help = spawnSync(process.execPath, [BIN, 'help'], { encoding: 'utf8' })
    assert.match(help.stdout, /status\s+состояние/)
    assert.ok(!/этап 7/.test(help.stdout))
  })

  it('status не требует принятых записей буфера и скачанных файлов: нужны только status.json, настройки и очередь', async () => {
    // Страховка от регрессии: status не должен требовать скачанных файлов или буфера, только status.json и очередь.
    const id = api.addRequest({ n: 1051 })
    api.patchRequest(id, (pkg) => { pkg.files.push(storedFile(api, { n: 1 })) })
    await runOnce(base)
    fs.rmSync(path.join(dirs.root, '.sync', 'entities'), { recursive: true, force: true })
    const { code } = await show()
    assert.equal(code, 0)
  })
})
