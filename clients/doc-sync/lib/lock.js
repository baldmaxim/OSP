// Один экземпляр программы на архив (план, п. 3.2).
//
// Windows (рабочая платформа): замок — именованный канал `\\.\pipe\osp-doc-sync-<sha256(папка .sync)>`.
// `net.createServer().listen(...)` занимает канал, `EADDRINUSE` значит «канал занят живым процессом» —
// LockHeldError. Когда процесс завершается (даже аварийно, после перезагрузки, быстрого запуска), система сама
// освобождает канал: протухших замков, номеров процессов и часов тут нет вовсе.
//
// Прочие системы (разработка и тесты): файл `<корень>/.sync/doc-sync.lock` с { pid, token, startedAt }.
//   • замок берётся созданием файла с флагом wx; живой владелец (процесс с таким pid существует) — LockHeldError;
//   • часы не участвуют: сдвиг времени живой замок не снимет;
//   • протухший замок (владелец не жив) снимается атомарно: файл ПЕРЕИМЕНОВЫВАЕТСЯ во временное имя, и только если
//     внутри оказался тот самый token, который признали протухшим, он удаляется. Если за время между чтением и
//     переименованием другой процесс уже снял протухший замок и взял свой, переименован оказался его замок:
//     он возвращается на место, а мы видим живого владельца и отказываемся. Остаточное окно (между переименованием
//     и возвратом третий процесс может создать замок) — микросекунды и только вне Windows;
//   • номер процесса после перезагрузки может совпасть с чужим живым: тогда замок снимают вручную (текст ошибки
//     называет файл).
// Файл замка пишет сам владелец, снимает его тоже только владелец (по token).
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'

export class LockHeldError extends Error {
  constructor(info, hint = null) {
    super(`Программа уже запущена${info?.pid ? ` (процесс ${info.pid}${info.startedAt ? `, с ${info.startedAt}` : ''})` : ''}${hint ? `. ${hint}` : ''}`)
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

// Имя канала зависит от папки .sync (регистр пути в Windows не важен), чтобы архивы в разных папках не мешали друг другу.
export const pipeAddress = (dir) => `\\\\.\\pipe\\osp-doc-sync-${crypto.createHash('sha256').update(path.win32.resolve(dir).toLowerCase()).digest('hex').slice(0, 32)}`

// Замок сервером net: адрес — именованный канал (Windows) либо любой другой адрес net (в тестах — сокет в папке).
export async function acquireServerLock({ address, netImpl = net, pid = process.pid } = {}) {
  const server = netImpl.createServer((socket) => socket.destroy())
  server.on('error', () => { /* ошибки после захвата не должны ронять процесс */ })
  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err)
      server.once('error', onError)
      server.listen(address, () => {
        server.off('error', onError)
        resolve()
      })
    })
  } catch (err) {
    if (err?.code === 'EADDRINUSE') throw new LockHeldError(null)
    throw err
  }
  server.unref()
  let released = false
  return {
    address,
    info: { pid },
    async release() {
      if (released) return
      released = true
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

// Файл замка вне Windows. now нужен только для «свежести» пустого файла (другой процесс ещё пишет).
const FRESH_MS = 5000

export async function acquireFileLock({ dir, fsp = fs.promises, pid = process.pid, isAlive = isProcessAlive, now = () => Date.now() } = {}) {
  const file = path.join(dir, 'doc-sync.lock')
  const token = crypto.randomBytes(8).toString('hex')
  const info = { pid, token, startedAt: new Date(now()).toISOString() }
  const hint = `Если другой копии нет, удалите файл ${file}`

  // Чтение файла замка по заданному пути: { gone } | { info } | { unreadable, fresh, text }.
  const readOwner = async (target) => {
    let text
    let mtimeMs
    try {
      text = await fsp.readFile(target, 'utf8')
      mtimeMs = (await fsp.stat(target)).mtimeMs
    } catch (err) {
      if (err?.code === 'ENOENT') return { gone: true }
      throw err
    }
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') return { info: parsed, text }
    } catch { /* ниже: пустой или повреждённый файл */ }
    return { unreadable: true, fresh: now() - mtimeMs < FRESH_MS, text }
  }

  // Создать файл с содержимым; false — файл уже есть.
  const createFile = async (text) => {
    let handle
    try {
      handle = await fsp.open(file, 'wx')
    } catch (err) {
      if (err?.code === 'EEXIST') return false
      throw err
    }
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    return true
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    if (await createFile(JSON.stringify(info))) {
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
    }
    const owner = await readOwner(file)
    if (owner.gone) continue
    let expected = null // token, который признан протухшим (null — файл нечитаем)
    if (owner.unreadable) {
      if (owner.fresh) throw new LockHeldError(null, hint)
    } else {
      if (isAlive(owner.info.pid)) throw new LockHeldError(owner.info, hint)
      expected = owner.info.token ?? null
    }
    // Снять протухший замок атомарно: переименовать и убедиться, что это именно он.
    const moved = `${file}.stale.${token}`
    try {
      await fsp.rename(file, moved)
    } catch (err) {
      if (err?.code === 'ENOENT') continue
      throw err
    }
    const captured = await readOwner(moved)
    const capturedToken = captured.unreadable ? null : (captured.info?.token ?? null)
    if (captured.gone || capturedToken === expected) {
      await fsp.unlink(moved).catch(() => {})
      continue
    }
    // Переименован чужой, уже живой замок (его взял другой процесс после нашего чтения): вернуть на место.
    const restored = await createFile(captured.text)
    await fsp.unlink(moved).catch(() => {})
    if (!restored) continue
  }
  throw new LockHeldError(null, hint)
}

// Точка входа. address — переопределение адреса сервера-замка (тесты); platform — для проверки веток.
export function acquireLock({ dir, platform = process.platform, address, ...rest } = {}) {
  if (platform === 'win32' || address) return acquireServerLock({ address: address ?? pipeAddress(dir), pid: rest.pid })
  return acquireFileLock({ dir, ...rest })
}
