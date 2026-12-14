// Замок одного экземпляра (lock.js).
//   Windows: именованный канал (проверяется здесь на сокете в папке через тот же код: сам канал Windows на этой машине
//   не проверить). Прочие системы: файл замка — живой владелец не снимается, часы не участвуют, протухший замок
//   снимается атомарно (переименование и проверка token), гонка двух претендентов не даёт двух владельцев.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { LockHeldError, acquireLock, isProcessAlive, pipeAddress } from '../../clients/doc-sync/lib/lock.js'
import { makeDirs } from './lib/helpers.mjs'

const lockFile = (dir) => path.join(dir, 'doc-sync.lock')
const writeLock = (dir, info) => fs.writeFileSync(lockFile(dir), JSON.stringify(info))
const readLock = (dir) => JSON.parse(fs.readFileSync(lockFile(dir), 'utf8'))

// Номер завершившегося процесса: заведомо не жив.
async function deadPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise((resolve) => child.on('close', resolve))
  return child.pid
}

describe('Замок одного экземпляра: файл (вне Windows)', () => {
  it('берётся, не даёт второму экземпляру, снимается и берётся снова', async () => {
    const dirs = makeDirs()
    try {
      const first = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      assert.equal(readLock(dirs.dataDir).pid, process.pid)
      await assert.rejects(acquireLock({ dir: dirs.dataDir, platform: 'linux' }), (err) => err instanceof LockHeldError && /уже запущена/.test(err.message) && err.message.includes(lockFile(dirs.dataDir)))
      await first.release()
      assert.equal(fs.existsSync(lockFile(dirs.dataDir)), false)
      const again = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      await again.release()
      await again.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('замок завершившегося процесса протух: снимается и берётся заново, следов переименования не остаётся', async () => {
    const dirs = makeDirs()
    try {
      const pid = await deadPid()
      assert.equal(isProcessAlive(pid), false)
      writeLock(dirs.dataDir, { pid, token: 'old', startedAt: '2026-01-01T00:00:00.000Z' })
      const lock = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      assert.equal(readLock(dirs.dataDir).pid, process.pid)
      assert.deepEqual(fs.readdirSync(dirs.dataDir), ['doc-sync.lock'])
      await lock.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('живой замок чужого процесса не снимается — какие бы часы и время запуска в нём ни были записаны', async () => {
    const dirs = makeDirs()
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })
    try {
      assert.equal(isProcessAlive(child.pid), true)
      for (const startedAt of ['2026-12-14T00:00:00.000Z', '1999-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', 'не время']) {
        writeLock(dirs.dataDir, { pid: child.pid, token: 'live', startedAt, bootTime: Date.now() - 86_400_000 })
        await assert.rejects(acquireLock({ dir: dirs.dataDir, platform: 'linux', now: () => Date.now() + 10 * 365 * 86_400_000 }), LockHeldError, startedAt)
        assert.equal(readLock(dirs.dataDir).token, 'live')
      }
    } finally {
      child.kill()
      dirs.cleanup()
    }
  })

  it('пустой свежий файл замка — другой процесс ещё пишет: не снимать; старый пустой — протух', async () => {
    const dirs = makeDirs()
    try {
      fs.writeFileSync(lockFile(dirs.dataDir), '')
      await assert.rejects(acquireLock({ dir: dirs.dataDir, platform: 'linux' }), LockHeldError)
      const old = new Date(Date.now() - 60_000)
      fs.utimesSync(lockFile(dirs.dataDir), old, old)
      const lock = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      await lock.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('мьютекс снятия протухшего замка: свежий занят — претендент ждёт и берёт замок после его освобождения; старше 30 секунд — след убитого процесса, снимается', async () => {
    const dirs = makeDirs()
    try {
      const pid = await deadPid()
      const mutex = `${lockFile(dirs.dataDir)}.takeover`
      writeLock(dirs.dataDir, { pid, token: 'протухший', startedAt: '2026-01-01T00:00:00.000Z' })
      fs.mkdirSync(mutex)
      let pauses = 0
      const lock = await acquireLock({ dir: dirs.dataDir, platform: 'linux', pause: async () => { pauses += 1; fs.rmdirSync(mutex) } })
      assert.equal(pauses, 1, 'пока мьютекс занят, претендент ждёт')
      assert.equal(readLock(dirs.dataDir).pid, process.pid)
      await lock.release()

      writeLock(dirs.dataDir, { pid, token: 'протухший-2', startedAt: '2026-01-01T00:00:00.000Z' })
      fs.mkdirSync(mutex)
      const old = new Date(Date.now() - 120_000)
      fs.utimesSync(mutex, old, old)
      const second = await acquireLock({ dir: dirs.dataDir, platform: 'linux', pause: async () => {} })
      assert.equal(readLock(dirs.dataDir).pid, process.pid)
      assert.equal(fs.existsSync(mutex), false)
      await second.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('снять замок может только его владелец: чужой замок release не трогает', async () => {
    const dirs = makeDirs()
    try {
      const lock = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      writeLock(dirs.dataDir, { pid: 1, token: 'чужой' })
      await lock.release()
      assert.equal(readLock(dirs.dataDir).token, 'чужой')
    } finally {
      dirs.cleanup()
    }
  })

  it('гонка: B прочёл протухший замок, A успел снять его и взять свой, B не должен снять замок A', async () => {
    const dirs = makeDirs()
    try {
      const pid = await deadPid()
      writeLock(dirs.dataDir, { pid, token: 'протухший', startedAt: '2026-01-01T00:00:00.000Z' })
      // B остановлен перед первым изменением (мьютекс снятия, rename или unlink), пока A не станет владельцем.
      let aDone
      const aFinished = new Promise((resolve) => { aDone = resolve })
      let gated = false
      const gate = async () => { if (!gated) { gated = true; await aFinished } }
      const fspB = {
        ...fs.promises,
        mkdir: async (...args) => { await gate(); return fs.promises.mkdir(...args) },
        rename: async (...args) => { await gate(); return fs.promises.rename(...args) },
        unlink: async (...args) => { await gate(); return fs.promises.unlink(...args) },
      }
      const b = acquireLock({ dir: dirs.dataDir, platform: 'linux', fsp: fspB })
      const a = await acquireLock({ dir: dirs.dataDir, platform: 'linux' })
      const ownerAfterA = readLock(dirs.dataDir)
      aDone()
      await assert.rejects(b, LockHeldError, 'B не получает замок: владелец A жив')
      assert.deepEqual(readLock(dirs.dataDir), ownerAfterA, 'замок A цел и на месте')
      assert.deepEqual(fs.readdirSync(dirs.dataDir), ['doc-sync.lock'], 'временных файлов нет')
      await a.release()
      assert.equal(fs.existsSync(lockFile(dirs.dataDir)), false)
    } finally {
      dirs.cleanup()
    }
  })

  it('два претендента на протухший замок одновременно: владелец ровно один', async () => {
    const dirs = makeDirs()
    try {
      const pid = await deadPid()
      for (let round = 0; round < 60; round++) {
        writeLock(dirs.dataDir, { pid, token: `протухший-${round}`, startedAt: '2026-01-01T00:00:00.000Z' })
        const results = await Promise.allSettled(Array.from({ length: 4 }, () => acquireLock({ dir: dirs.dataDir, platform: 'linux' })))
        const holders = results.filter((r) => r.status === 'fulfilled')
        assert.equal(holders.length, 1, `раунд ${round}: владельцев ${holders.length}`)
        for (const r of results.filter((x) => x.status === 'rejected')) assert.ok(r.reason instanceof LockHeldError)
        await holders[0].value.release()
        assert.deepEqual(fs.readdirSync(dirs.dataDir), [])
      }
    } finally {
      dirs.cleanup()
    }
  })
})

describe('Замок одного экземпляра: именованный канал (Windows)', () => {
  it('имя канала — \\\\.\\pipe\\osp-doc-sync-<32 знака>: стабильно для папки, не зависит от регистра, различает папки', () => {
    const a = pipeAddress('D:\\Архив\\.sync')
    assert.match(a, /^\\\\\.\\pipe\\osp-doc-sync-[0-9a-f]{32}$/)
    assert.equal(pipeAddress('d:\\архив\\.SYNC'), a)
    assert.notEqual(pipeAddress('D:\\Другой архив\\.sync'), a)
  })

  it('на win32 замок — сервер net: второй претендент получает LockHeldError, после release замок берётся снова (на сокете вместо канала)', async () => {
    const dirs = makeDirs()
    try {
      const address = path.join(dirs.dataDir, 'lock.sock')
      const first = await acquireLock({ dir: dirs.dataDir, platform: 'win32', address })
      await assert.rejects(acquireLock({ dir: dirs.dataDir, platform: 'win32', address }), (err) => err instanceof LockHeldError && /уже запущена/.test(err.message))
      assert.equal(fs.existsSync(lockFile(dirs.dataDir)), false, 'файла замка в Windows нет — протухать нечему')
      await first.release()
      await first.release()
      const again = await acquireLock({ dir: dirs.dataDir, platform: 'win32', address })
      await again.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('чужая ошибка сервера (не «занят») не маскируется под LockHeldError', async () => {
    const dirs = makeDirs()
    try {
      const address = path.join(dirs.dataDir, 'нет-такой-папки', 'lock.sock')
      await assert.rejects(acquireLock({ dir: dirs.dataDir, platform: 'win32', address }), (err) => !(err instanceof LockHeldError))
    } finally {
      dirs.cleanup()
    }
  })
})
