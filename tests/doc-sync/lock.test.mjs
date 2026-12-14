// Замок одного экземпляра (lock.js): взять, не дать второму, снять протухший (владелец не жив или ПК перезагружался).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { LockHeldError, acquireLock, currentBootTime, isProcessAlive } from '../../clients/doc-sync/lib/lock.js'
import { makeDirs } from './lib/helpers.mjs'

const lockFile = (dir) => path.join(dir, 'doc-sync.lock')
const writeLock = (dir, info) => fs.writeFileSync(lockFile(dir), JSON.stringify(info))

// Номер завершившегося процесса: заведомо не жив.
async function deadPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise((resolve) => child.on('close', resolve))
  return child.pid
}

describe('Замок одного экземпляра', () => {
  it('берётся, не даёт второму экземпляру, снимается и берётся снова', async () => {
    const dirs = makeDirs()
    try {
      const first = await acquireLock({ dir: dirs.dataDir })
      assert.ok(fs.existsSync(lockFile(dirs.dataDir)))
      assert.equal(JSON.parse(fs.readFileSync(lockFile(dirs.dataDir), 'utf8')).pid, process.pid)
      await assert.rejects(acquireLock({ dir: dirs.dataDir }), (err) => err instanceof LockHeldError && /уже запущена/.test(err.message))
      await first.release()
      assert.equal(fs.existsSync(lockFile(dirs.dataDir)), false)
      const again = await acquireLock({ dir: dirs.dataDir })
      await again.release()
      await again.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('замок завершившегося процесса протух: снимается и берётся заново', async () => {
    const dirs = makeDirs()
    try {
      const pid = await deadPid()
      assert.equal(isProcessAlive(pid), false)
      writeLock(dirs.dataDir, { pid, token: 'old', bootTime: currentBootTime(), startedAt: '2026-01-01T00:00:00.000Z' })
      const lock = await acquireLock({ dir: dirs.dataDir })
      assert.equal(JSON.parse(fs.readFileSync(lockFile(dirs.dataDir), 'utf8')).pid, process.pid)
      await lock.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('замок живого чужого процесса не снимается', async () => {
    const dirs = makeDirs()
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })
    try {
      assert.equal(isProcessAlive(child.pid), true)
      writeLock(dirs.dataDir, { pid: child.pid, token: 'live', bootTime: currentBootTime(), startedAt: '2026-12-14T00:00:00.000Z' })
      await assert.rejects(acquireLock({ dir: dirs.dataDir }), LockHeldError)
      assert.equal(JSON.parse(fs.readFileSync(lockFile(dirs.dataDir), 'utf8')).token, 'live')
    } finally {
      child.kill()
      dirs.cleanup()
    }
  })

  it('замок до перезагрузки ПК протух, даже если номер процесса снова занят другим', async () => {
    const dirs = makeDirs()
    try {
      writeLock(dirs.dataDir, { pid: process.pid, token: 'before-reboot', bootTime: currentBootTime() - 3_600_000 })
      const lock = await acquireLock({ dir: dirs.dataDir })
      assert.notEqual(JSON.parse(fs.readFileSync(lockFile(dirs.dataDir), 'utf8')).token, 'before-reboot')
      await lock.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('пустой свежий файл замка — другой процесс ещё пишет: не снимать; старый пустой — протух', async () => {
    const dirs = makeDirs()
    try {
      fs.writeFileSync(lockFile(dirs.dataDir), '')
      await assert.rejects(acquireLock({ dir: dirs.dataDir }), LockHeldError)
      const old = new Date(Date.now() - 60_000)
      fs.utimesSync(lockFile(dirs.dataDir), old, old)
      const lock = await acquireLock({ dir: dirs.dataDir })
      await lock.release()
    } finally {
      dirs.cleanup()
    }
  })

  it('снять замок может только его владелец: чужой замок release не трогает', async () => {
    const dirs = makeDirs()
    try {
      const lock = await acquireLock({ dir: dirs.dataDir })
      writeLock(dirs.dataDir, { pid: 1, token: 'чужой', bootTime: currentBootTime() })
      await lock.release()
      assert.equal(JSON.parse(fs.readFileSync(lockFile(dirs.dataDir), 'utf8')).token, 'чужой')
    } finally {
      dirs.cleanup()
    }
  })
})
