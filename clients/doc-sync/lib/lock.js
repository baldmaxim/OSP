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
//   • протухший замок (владелец не жив) снимается под мьютексом `doc-sync.lock.takeover` (создаётся mkdir — атомарно):
//     претендент берёт мьютекс, ЗАНОВО читает замок и удаляет его, только если в нём всё тот же token, который он признал
//     протухшим. Живой замок при этом никогда не переносится и не удаляется: заменить файл замка может лишь тот, кто
//     держит мьютекс, а новый замок создаётся флагом wx и возможен только при отсутствии файла. Если мьютекс занят,
//     претендент ждёт и перечитывает замок (увидит либо нового живого владельца, либо отсутствие замка). Мьютекс старше
//     30 секунд — след убитого процесса — снимается;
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

// Файл замка вне Windows. now нужен для «свежести» пустого файла (другой процесс ещё пишет) и для возраста мьютекса.
const FRESH_MS = 5000
const MUTEX_STALE_MS = 30_000
const MUTEX_WAIT_MS = 25
const defaultPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function acquireFileLock({ dir, fsp = fs.promises, pid = process.pid, isAlive = isProcessAlive, now = () => Date.now(), pause = defaultPause } = {}) {
  const file = path.join(dir, 'doc-sync.lock')
  const mutex = `${file}.takeover`
  const token = crypto.randomBytes(8).toString('hex')
  const info = { pid, token, startedAt: new Date(now()).toISOString() }
  const hint = `Если другой копии нет, удалите файл ${file}`

  // Чтение файла замка: { gone } | { info } | { unreadable, fresh }.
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

  // Создать замок с содержимым; false — файл уже есть.
  const createLock = async () => {
    let handle
    try {
      handle = await fsp.open(file, 'wx')
    } catch (err) {
      if (err?.code === 'EEXIST') return false
      throw err
    }
    try {
      await handle.writeFile(JSON.stringify(info))
      await handle.sync()
    } finally {
      await handle.close()
    }
    return true
  }

  const held = () => {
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

  // Взять мьютекс снятия протухшего замка: true — взят, false — занят живым претендентом.
  const takeMutex = async () => {
    try {
      await fsp.mkdir(mutex)
      return true
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
    let mtimeMs
    try {
      mtimeMs = (await fsp.stat(mutex)).mtimeMs
    } catch (err) {
      if (err?.code === 'ENOENT') return false
      throw err
    }
    if (now() - mtimeMs > MUTEX_STALE_MS) await fsp.rmdir(mutex).catch(() => {})
    return false
  }

  for (let attempt = 0; attempt < 80; attempt++) {
    if (await createLock()) return held()
    const owner = await readOwner()
    if (owner.gone) continue
    let expected = null // token, который признан протухшим (null — файл нечитаем)
    if (owner.unreadable) {
      if (owner.fresh) throw new LockHeldError(null, hint)
    } else {
      if (isAlive(owner.info.pid)) throw new LockHeldError(owner.info, hint)
      expected = owner.info.token ?? null
    }
    // Протухший замок: снять под мьютексом, перечитав замок прямо перед удалением.
    if (!(await takeMutex())) {
      await pause(MUTEX_WAIT_MS)
      continue
    }
    try {
      const again = await readOwner()
      if (again.gone) continue
      const sameStale = again.unreadable ? expected === null : (again.info.token ?? null) === expected
      if (!sameStale) continue // замок уже сменили: снова оценить, кто владелец
      await fsp.unlink(file).catch((err) => {
        if (err?.code !== 'ENOENT') throw err
      })
      if (await createLock()) return held()
    } finally {
      await fsp.rmdir(mutex).catch(() => {})
    }
  }
  throw new LockHeldError(null, hint)
}

// Точка входа. address — переопределение адреса сервера-замка (тесты); platform — для проверки веток.
export function acquireLock({ dir, platform = process.platform, address, ...rest } = {}) {
  if (platform === 'win32' || address) return acquireServerLock({ address: address ?? pipeAddress(dir), pid: rest.pid })
  return acquireFileLock({ dir, ...rest })
}
