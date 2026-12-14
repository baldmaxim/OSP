// Один экземпляр программы на архив (план, п. 3.2): замок `<корень>/.sync/doc-sync.lock`.
//
// Замок создаётся атомарно (open с флагом wx) и содержит { pid, token, bootTime, startedAt }. Замок протух, если
// процесс-владелец не жив либо ПК с тех пор перезагружался (номера процессов после перезагрузки используются
// повторно, поэтому одного pid мало). Протухший замок снимается и берётся заново; чужой живой — LockHeldError.
// Файл замка пишет сам владелец, снимает его только владелец (по token).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export class LockHeldError extends Error {
  constructor(info) {
    super(`Программа уже запущена (процесс ${info?.pid ?? '?'}${info?.startedAt ? `, с ${info.startedAt}` : ''})`)
    this.name = 'LockHeldError'
    this.info = info ?? null
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

// Время загрузки ПК с точностью до секунды; два замера отличаются на доли секунды, поэтому сравнение с допуском.
export const currentBootTime = (nowMs = Date.now(), uptimeSec = os.uptime()) => Math.round((nowMs - uptimeSec * 1000) / 1000) * 1000
const BOOT_TOLERANCE_MS = 120_000
// Файл замка только что создан и ещё пуст: другой процесс не успел записать содержимое.
const FRESH_MS = 5000

export async function acquireLock({
  dir,
  fsp = fs.promises,
  pid = process.pid,
  isAlive = isProcessAlive,
  now = () => Date.now(),
  bootTime = currentBootTime(),
} = {}) {
  const file = path.join(dir, 'doc-sync.lock')
  const token = crypto.randomBytes(8).toString('hex')
  const info = { pid, token, bootTime, startedAt: new Date(now()).toISOString() }

  const readOwner = async () => {
    let text
    let mtimeMs
    try {
      text = await fsp.readFile(file, 'utf8')
      mtimeMs = (await fsp.stat(file)).mtimeMs
    } catch (err) {
      if (err?.code === 'ENOENT') return { gone: true }
      throw err
    }
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') return { info: parsed }
    } catch { /* ниже: пустой или повреждённый файл */ }
    return { unreadable: true, fresh: now() - mtimeMs < FRESH_MS }
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const handle = await fsp.open(file, 'wx')
      try {
        await handle.writeFile(JSON.stringify(info))
        await handle.sync()
      } finally {
        await handle.close()
      }
      let released = false
      return {
        file,
        info,
        async release() {
          if (released) return
          released = true
          try {
            const current = JSON.parse(await fsp.readFile(file, 'utf8'))
            if (current?.token === token) await fsp.unlink(file)
          } catch { /* замка уже нет или он чужой */ }
        },
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
    const owner = await readOwner()
    if (owner.gone) continue
    if (owner.unreadable) {
      if (owner.fresh) throw new LockHeldError(null)
    } else {
      const other = owner.info
      const sameBoot = Math.abs((other.bootTime ?? 0) - bootTime) <= BOOT_TOLERANCE_MS
      if (sameBoot && isAlive(other.pid)) throw new LockHeldError(other)
    }
    // Протухший замок: снять и попробовать снова. Если рядом так же поступил другой процесс, один из нас получит
    // EEXIST на следующем круге и увидит живого владельца.
    await fsp.unlink(file).catch((err) => {
      if (err?.code !== 'ENOENT') throw err
    })
  }
  throw new LockHeldError(null)
}
