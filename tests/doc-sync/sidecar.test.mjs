// Сайдкар Antigravity: чем он не располагает, как находит agentapi и как передаёт задания в диалоги.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { analysisPrompt } from '../../clients/doc-sync/sidecar/prompt.js'
import { conversationIdOf, exeFromBat, findAgentapi } from '../../clients/doc-sync/sidecar/agentapi.js'
import { createSidecar, SIDECAR_STATE_FILE } from '../../clients/doc-sync/sidecar/service.js'
import { workPaths } from '../../clients/doc-sync/lib/workdir.js'
import { memoryLog, readAllFiles, rmDir, tempDir } from './lib/helpers.mjs'
import { uuid } from './lib/fake-api.mjs'
import { fakeAgentapi } from './lib/fake-agentapi.mjs'
import { readJson, writeJson } from './lib/analysis-env.mjs'

const SIDECAR = fileURLToPath(new URL('../../clients/doc-sync/sidecar/main.js', import.meta.url))
const posix = process.platform !== 'win32'

let base
let work
let agent
let log
let clock
beforeEach(() => {
  base = tempDir()
  work = workPaths(path.join(base, 'Рабочая папка'))
  agent = fakeAgentapi(base)
  agent.watchState(path.join(base, 'data', SIDECAR_STATE_FILE))
  fs.mkdirSync(path.join(base, 'data'), { recursive: true })
  log = memoryLog()
  clock = new Date('2027-01-11T09:00:00.000Z')
})
afterEach(() => rmDir(base))

const sidecar = (extra = {}) => createSidecar({ dir: work.dir, stateDir: path.join(base, 'data'), log, env: agent.env(), platform: 'linux', now: () => new Date(clock), ...extra })
const writeTask = ({ number = 1051, requestId = uuid(1), jobId = uuid(0x7001), attempt = 1, ...patch } = {}) => {
  const folders = work.job(number)
  fs.mkdirSync(folders.folder, { recursive: true })
  fs.mkdirSync(folders.output, { recursive: true })
  writeJson(folders.jobFile, { format: 1, jobId, requestId, number, attempt, lawyerComment: 'СЕКРЕТНЫЙ КОММЕНТАРИЙ', files: [{ id: uuid(5), name: 'Имя документа.docx' }] })
  const code = uuid(0x9000 + (handOffs += 1))
  writeJson(folders.sendFile, { format: 1, code, jobId, requestId, number, attempt, deadlineAt: new Date(clock.getTime() + 3600_000).toISOString(), ...patch })
  return { folders, jobId, requestId, code }
}
let handOffs = 0
const dispatchOf = (folders) => readJson(folders.dispatchFile)
// Ключ записи сайдкара о поручении: сам код в его состоянии не лежит.
const codeKey = (code) => crypto.createHash('sha256').update(code).digest('hex')

describe('Сайдкар без ключа и адреса портала', () => {
  it('не загружает secret.js, api.js и config.js — ни прямо, ни через другие модули', () => {
    const seen = new Set()
    const walk = (file) => {
      if (seen.has(file)) return
      seen.add(file)
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!/\bimport\(/.test(text), `${file}: динамический импорт не проверить`)
      for (const [, from, bare] of text.matchAll(/^\s*(?:import|export)\s[^'"]*?\sfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
        const spec = from ?? bare
        if (spec?.startsWith('.')) walk(path.resolve(path.dirname(file), spec))
        else assert.ok(spec.startsWith('node:'), `${file}: ${spec}`)
      }
    }
    walk(SIDECAR)
    const names = [...seen].map((f) => path.basename(f))
    assert.ok(names.includes('workdir.js') && names.includes('agentapi.js'), 'обход дошёл до модулей')
    for (const forbidden of ['secret.js', 'api.js', 'config.js']) assert.ok(!names.includes(forbidden), forbidden)
  })
})

describe('Шаблон правил анализа', () => {
  it('образца ответа в нём нет: формат называет только запрос, в правилах — смысл тех же полей', () => {
    const rules = fs.readFileSync(fileURLToPath(new URL('../../clients/doc-sync/sidecar/Правила анализа.md', import.meta.url)), 'utf8')
    assert.ok(!/```|[{}]|"format"|jobId|code/.test(rules))
    const format = analysisPrompt('job.json', 'x').split('\n').find((line) => line.startsWith('{"format"'))
    for (const field of ['verdict', 'files', 'documentIds']) {
      assert.ok(rules.includes(`\`${field}\``), field)
      assert.ok(format.includes(`"${field}"`), field)
    }
  })
})

describe('Поиск agentapi', () => {
  it('из agentapi.bat берётся путь к exe, переменные раскрываются', async () => {
    assert.equal(exeFromBat('@echo off\r\n"%LOCALAPPDATA%\\Programs\\antigravity\\resources\\bin\\language_server.exe" agentapi %*\r\n', { LocalAppData: 'C:\\Users\\u\\AppData\\Local' }),
      'C:\\Users\\u\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe')
    assert.equal(exeFromBat('"%НЕТ_ТАКОЙ%\\x.exe" agentapi %*', {}), null)
    assert.equal(exeFromBat('@echo off', {}), null)
    assert.deepEqual(await findAgentapi({ env: agent.env(), platform: 'linux' }), { command: agent.exe, args: ['agentapi'] })
    assert.equal(await findAgentapi({ env: { PATH: base }, platform: 'linux' }), null)
  })

  it('нет в PATH — ищется в .gemini\\antigravity\\bin профиля: exe прежде .bat; найденное в PATH — прежде профиля', async () => {
    const profile = path.join(base, 'профиль')
    const home = path.join(profile, '.gemini', 'antigravity', 'bin')
    fs.mkdirSync(home, { recursive: true })
    const env = { PATH: base, UserProfile: profile, FAKE_ANTIGRAVITY: agent.home }
    assert.equal(await findAgentapi({ env, platform: 'linux' }), null)
    fs.copyFileSync(path.join(agent.bin, 'agentapi.bat'), path.join(home, 'agentapi.bat'))
    assert.deepEqual(await findAgentapi({ env, platform: 'linux' }), { command: agent.exe, args: ['agentapi'] })
    fs.writeFileSync(path.join(home, 'agentapi.exe'), '')
    assert.deepEqual(await findAgentapi({ env, platform: 'linux' }), { command: path.join(home, 'agentapi.exe'), args: [] })
    assert.deepEqual(await findAgentapi({ env: { ...env, PATH: agent.bin }, platform: 'linux' }), { command: agent.exe, args: ['agentapi'] })
  })

  it('agentapi.exe в PATH берётся прежде .bat; на Windows переменная называется Path, разделитель «;»', async () => {
    const dir = path.join(base, 'exe')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'agentapi.exe'), '')
    const env = { Path: `${path.join(base, 'пусто')};${agent.bin};${dir}`, FAKE_ANTIGRAVITY: agent.home }
    assert.deepEqual(await findAgentapi({ env, platform: 'win32' }), { command: path.join(dir, 'agentapi.exe'), args: [] })
  })

  it('номер диалога находится на любой глубине, поле conversationId предпочтительнее', () => {
    assert.equal(conversationIdOf({ response: { a: { b: [{ id: uuid(1) }, { conversation_id: uuid(2) }] } } }), uuid(2))
    assert.equal(conversationIdOf({ response: { deep: { value: uuid(3) } } }), uuid(3))
    assert.equal(conversationIdOf({ response: {} }), null)
  })

  it('отметка alive.json: agentapi true — только когда exe найден и есть ANTIGRAVITY_LS_ADDRESS', async () => {
    const mark = async (env) => {
      await sidecar({ env }).beat()
      return readJson(work.aliveFile)
    }
    assert.equal((await mark(agent.env())).agentapi, true)
    assert.equal((await mark(agent.env({ ANTIGRAVITY_LS_ADDRESS: '' }))).agentapi, false)
    assert.equal((await mark(agent.env({ PATH: base }))).agentapi, false)
    const alive = readJson(work.aliveFile)
    assert.deepEqual(Object.keys(alive), ['format', 'at', 'pid', 'version', 'agentapi'])
  })
})

describe('Передача заданий', { skip: !posix && 'подделка agentapi.exe — сценарий с shebang' }, () => {
  it('новый диалог с постоянным текстом и путём к job.json; второй раз и после перезапуска — ничего', async () => {
    const { folders, requestId, code } = writeTask()
    const first = sidecar()
    await first.scan()
    await first.scan()
    await sidecar().scan()
    const calls = agent.calls()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].first, 'agentapi')
    assert.equal(calls[0].command, 'new-conversation')
    assert.equal(calls[0].args[0], '--title=ИИ-анализ заявки ID 1051')
    const prompt = calls[0].args[1]
    assert.equal(prompt.split('\n')[1], folders.jobFile)
    assert.ok(prompt.includes(`"code": "${code}"`), 'код передачи — в запросе диалога')
    assert.ok(!JSON.stringify(log.records).includes(code), 'в журнале кода нет')
    assert.ok(!fs.readFileSync(folders.jobFile, 'utf8').includes(code))
    assert.ok(!prompt.includes('СЕКРЕТНЫЙ') && !prompt.includes('Имя документа'))
    assert.equal(calls[0].sidecarState.sent[codeKey(code)].intentAt, clock.toISOString(), 'намерение записано до вызова')
    assert.ok(!fs.readFileSync(path.join(base, 'data', SIDECAR_STATE_FILE), 'utf8').includes(code), 'в состоянии сайдкара кода нет')
    assert.deepEqual(dispatchOf(folders), { format: 1, code, state: 'sent', at: clock.toISOString(), error: null })
    assert.ok(readJson(path.join(base, 'data', SIDECAR_STATE_FILE)).requests[requestId].conversationId)

    fs.rmSync(folders.dispatchFile)
    await sidecar().scan()
    assert.equal(dispatchOf(folders).state, 'sent', 'отметка восстанавливается без новой отправки')
    assert.equal(agent.calls().length, 1)
  })

  it('повтор и новый запрос по той же заявке идут в тот же диалог, другая заявка — в свой', async () => {
    const conversations = () => readJson(path.join(base, 'data', SIDECAR_STATE_FILE)).requests
    writeTask()
    await sidecar().scan()
    const mine = conversations()[uuid(1)].conversationId
    writeTask({ attempt: 2 })
    await sidecar().scan()
    writeTask({ jobId: uuid(0x7002) })
    await sidecar().scan()
    writeTask({ number: 7, requestId: uuid(2), jobId: uuid(0x7003) })
    await sidecar().scan()
    const calls = agent.calls()
    assert.deepEqual(calls.map((c) => c.command), ['new-conversation', 'send-message', 'send-message', 'new-conversation'])
    assert.deepEqual([calls[1].args[0], calls[2].args[0]], [mine, mine])
    assert.notEqual(conversations()[uuid(2)].conversationId, mine)
  })

  it('диалога больше нет — создаётся новый', async () => {
    writeTask()
    await sidecar().scan()
    agent.control({ notFound: true })
    const { folders } = writeTask({ attempt: 2 })
    await sidecar().scan()
    assert.deepEqual(agent.calls().map((c) => c.command), ['new-conversation', 'send-message', 'new-conversation'])
    assert.equal(dispatchOf(folders).state, 'sent')
  })

  it('папки данных сайдкара ещё нет — создаётся, задание отправляется один раз', async () => {
    const stateDir = path.join(base, 'ещё не создана', 'data')
    const { folders } = writeTask()
    await sidecar({ stateDir }).scan()
    await sidecar({ stateDir }).scan()
    assert.equal(agent.calls().length, 1)
    assert.equal(dispatchOf(folders).state, 'sent')
  })

  it('обрыв между намерением и итогом — задание отправляется ещё раз', async () => {
    const { code } = writeTask()
    writeJson(path.join(base, 'data', SIDECAR_STATE_FILE), { format: 1, requests: {}, sent: { [codeKey(code)]: { failures: 0, intentAt: clock.toISOString() } } })
    await sidecar().scan()
    assert.equal(agent.calls().length, 1)
  })

  it('три отказа agentapi с паузами — dispatch.json «error», дальше не пробует; переменные окружения никуда не пишутся', async () => {
    const { folders } = writeTask()
    agent.control({ fail: true, leak: true })
    const service = sidecar()
    await service.scan()
    await service.scan()
    assert.equal(agent.calls().length, 1, 'до паузы повтора нет')
    assert.equal(fs.existsSync(folders.dispatchFile), false)
    clock = new Date(clock.getTime() + 15_000)
    await service.scan()
    clock = new Date(clock.getTime() + 60_000)
    await service.scan()
    clock = new Date(clock.getTime() + 600_000)
    await service.scan()
    await sidecar().scan()
    assert.equal(agent.calls().length, 3)
    assert.equal(dispatchOf(folders).state, 'error')
    assert.equal(dispatchOf(folders).error, 'Antigravity отклонил запрос (код 1)')
    const written = `${JSON.stringify(log.records)}${readAllFiles(work.dir).map((f) => f.text).join('')}${readAllFiles(path.join(base, 'data')).map((f) => f.text).join('')}`
    assert.ok(!written.includes('54321') && !written.includes('жетон-проверки'))
  })

  it('то же задание с новым кодом передаётся снова: jobId и attempt отправку не отменяют', async () => {
    writeTask()
    await sidecar().scan()
    const { folders, code } = writeTask()
    await sidecar().scan()
    assert.deepEqual(agent.calls().map((c) => c.command), ['new-conversation', 'send-message'])
    assert.equal(dispatchOf(folders).code, code)
  })

  it('в известный диалог не пишется — третья попытка идёт в новый, и его номер заменяет прежний', async () => {
    const conversation = () => readJson(path.join(base, 'data', SIDECAR_STATE_FILE)).requests[uuid(1)].conversationId
    writeTask()
    await sidecar().scan()
    const old = conversation()
    agent.control({ failSend: true })
    const { folders } = writeTask()
    const service = sidecar()
    for (const wait of [0, 15_000, 60_000]) {
      clock = new Date(clock.getTime() + wait)
      await service.scan()
    }
    assert.deepEqual(agent.calls().map((c) => c.command), ['new-conversation', 'send-message', 'send-message', 'new-conversation'])
    assert.equal(dispatchOf(folders).state, 'sent')
    assert.notEqual(conversation(), old)
    agent.control({})
    writeTask()
    await service.scan()
    assert.equal(agent.calls().at(-1).args[0], conversation())
  })

  it('без готового agentapi, после срока, с чужим номером папки, без кода и с битым send.json — не отправляет', async () => {
    writeTask()
    await sidecar({ env: agent.env({ ANTIGRAVITY_LS_ADDRESS: '' }) }).scan()
    writeTask({ deadlineAt: clock.toISOString() })
    await sidecar().scan()
    writeTask({ number: 5, jobId: 'не-uuid' })
    writeTask({ number: 4, code: 'не-uuid' })
    fs.mkdirSync(work.job(6).send, { recursive: true })
    fs.writeFileSync(work.job(6).sendFile, '{')
    const other = writeTask({ number: 8 })
    fs.renameSync(other.folders.send, work.job(9).send)
    // Одного job.json без поручения мало.
    writeJson(work.job(10).jobFile, { format: 1, jobId: uuid(0x7010), requestId: uuid(1), number: 10, attempt: 1, deadlineAt: new Date(clock.getTime() + 3600_000).toISOString() })
    await sidecar().scan()
    assert.equal(agent.calls().length, 0)
  })

  it('задание номер 0 — самопроверка: уходит с текстом проверки', async () => {
    writeTask({ number: 0, jobId: uuid(0x7005) })
    await sidecar().scan()
    assert.equal(agent.calls().length, 1)
    assert.match(agent.calls()[0].args[1], /^Проверка настройки/)
  })

  it('запуск отдельным процессом: отметка, отправка, остановка по сигналу; значения окружения не в журнале', async () => {
    const env = { ...agent.env(), ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(base, 'data') }
    const { folders } = writeTask({ deadlineAt: new Date(Date.now() + 3600_000).toISOString() })
    const child = spawn(process.execPath, [SIDECAR, '--dir', work.dir, '--beat-ms', '50', '--scan-ms', '50'], { env, stdio: 'ignore' })
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)))
    try {
      for (let i = 0; i < 200 && !fs.existsSync(folders.dispatchFile); i += 1) await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(dispatchOf(folders).state, 'sent')
      assert.equal(readJson(work.aliveFile).agentapi, true)
    } finally {
      child.kill('SIGTERM')
    }
    assert.equal(await exited, 0)
    const logs = readAllFiles(path.join(base, 'data', 'logs')).map((f) => f.text).join('')
    assert.match(logs, /sidecar_started/)
    assert.ok(!logs.includes('54321') && !logs.includes('жетон-проверки'))
  })
})
