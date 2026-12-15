// Команда остановки в канале замка (lock.js, cli.js): владелец замка отвечает на `stop` номером процесса и завершает run как
// по сигналу; молчащие, чужие и слишком длинные обращения закрываются; настоящий дочерний процесс run выходит по stop с кодом 0.
// Использование установщиком (обновление, смена ключа, удаление, запасной путь по номеру процесса) — windows.test.mjs.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireServerLock, requestStop } from '../../clients/doc-sync/lib/lock.js'
import { makeDirs } from './lib/helpers.mjs'
import { startFakeApi } from './lib/fake-api.mjs'

const connect = (address) => new Promise((resolve, reject) => {
  const socket = net.createConnection(address)
  socket.once('connect', () => resolve(socket))
  socket.once('error', reject)
})
const closed = (socket) => new Promise((resolve) => socket.once('close', resolve))

describe('Канал замка: команда stop', () => {
  let dirs
  let address
  beforeEach(() => { dirs = makeDirs(); address = path.join(dirs.base, 'lock.sock') })
  afterEach(() => dirs.cleanup())

  it('stop → ответ «stopping <номер>», onStop вызывается один раз, клиент получает номер процесса', async () => {
    let stops = 0
    const lock = await acquireServerLock({ address, pid: 31337, onStop: () => { stops += 1 } })
    try {
      assert.deepEqual(await requestStop({ address }), { responded: true, pid: 31337 })
      assert.equal(stops, 1)
    } finally {
      await lock.release()
    }
  })

  it('программа без команды stop (старая версия): соединение закрывается, ответа нет; замок остаётся занятым', async () => {
    const lock = await acquireServerLock({ address })
    try {
      const reply = await requestStop({ address })
      assert.equal(reply.responded, false)
      await assert.rejects(acquireServerLock({ address }), /уже запущена/)
    } finally {
      await lock.release()
    }
  })

  it('чужая и слишком длинная строка, молчащее соединение: закрываются, замок не страдает; release закрывает висящие соединения сразу', async () => {
    let stops = 0
    const lock = await acquireServerLock({ address, onStop: () => { stops += 1 } })
    const garbage = await connect(address)
    garbage.write('hello\n')
    await closed(garbage)
    const long = await connect(address)
    long.write('x'.repeat(200))
    await closed(long)
    assert.equal(stops, 0)
    const silent = await connect(address)
    const silentClosed = closed(silent)
    const started = Date.now()
    await lock.release()
    await silentClosed
    assert.ok(Date.now() - started < 1500, 'release не ждёт таймаута молчащего соединения')
    assert.equal(fs.existsSync(address), false)
  })

  it('канала нет (замок свободен): ответа нет, без исключения', async () => {
    assert.deepEqual(await requestStop({ address }), { responded: false, reason: 'ENOENT' })
  })

  it('ошибка в onStop не роняет замок и ответ уходит', async () => {
    const lock = await acquireServerLock({ address, pid: 5, onStop: () => { throw new Error('сбой') } })
    try {
      assert.deepEqual(await requestStop({ address }), { responded: true, pid: 5 })
    } finally {
      await lock.release()
    }
  })
})

describe('Команда stop завершает настоящий run', () => {
  it('отдельный процесс run: stop по каналу → код 0, причина signal в журнале, замок снят, состояние idle; stderr называет команду остановки', async () => {
    const api = await startFakeApi()
    const dirs = makeDirs()
    try {
      api.addRequest({ n: 1051 })
      fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ apiBase: api.baseUrl, root: dirs.root, pollMinutes: 5 }))
      const address = path.join(dirs.base, 'run.sock')
      const child = spawn(process.execPath, [fileURLToPath(new URL('./lib/run-child-stop.mjs', import.meta.url))], { env: { ...process.env, OSP_DOC_SYNC_HOME: dirs.dataDir, OSP_TEST_LOCK_ADDRESS: address }, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
      const statusFile = path.join(dirs.dataDir, 'status.json')
      const deadline = Date.now() + 15_000
      for (;;) {
        let done = false
        try { done = JSON.parse(fs.readFileSync(statusFile, 'utf8')).lastCycle?.outcome === 'complete' } catch { /* файла ещё нет */ }
        if (done) break
        assert.ok(Date.now() < deadline, `первый цикл не завершился за 15 с: ${stderr}`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).pid, child.pid, 'номер процесса — в status.json (запасной путь установщика)')
      const started = Date.now()
      const reply = await requestStop({ address })
      assert.deepEqual(reply, { responded: true, pid: child.pid })
      const { code, signal } = await exited
      assert.equal(signal, null)
      assert.equal(code, 0, stderr)
      assert.ok(Date.now() - started < 10_000, 'остановка не ждёт следующего опроса')
      assert.match(stderr, /Получена команда остановки \(stop\)/)
      assert.equal(fs.existsSync(address), false, 'замок снят')
      const records = fs.readdirSync(path.join(dirs.dataDir, 'logs')).flatMap((name) => fs.readFileSync(path.join(dirs.dataDir, 'logs', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
      assert.equal(records.find((r) => r.event === 'stop').reason, 'signal')
      const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
      assert.equal(status.state, 'idle')
      assert.equal(status.pid, null)
      assert.deepEqual(await requestStop({ address }), { responded: false, reason: 'ENOENT' })
    } finally {
      await api.close()
      dirs.cleanup()
    }
  })
})
