// Тонкие обёртки над системой Windows для установки (план, п. 6): Планировщик задач (schtasks), ввод ключа без
// отображения и разбор вывода консольных программ. Бизнес-правил здесь нет — они в install.js, check.js и task.js.
//
// Системные программы запускаются по абсолютному пути из %SystemRoot%\System32: имя без пути Windows ищет сначала в
// текущей папке (так же сделано в secret.js для powershell.exe). Ключ API в аргументы этих программ не попадает: schtasks
// получает только имя задачи и путь к XML-файлу, а ключ вводится в окне консоли (readHidden) и дальше идёт только в
// заголовок запроса и в stdin сценария DPAPI (secret.js).
import { spawn as nodeSpawn } from 'node:child_process'
import path from 'node:path'

// Имя задачи в Планировщике (план, п. 6.2).
export const TASK_NAME = 'ОСП — выгрузка заявок'

export class WindowsError extends Error {
  constructor(message) {
    super(message)
    this.name = 'WindowsError'
  }
}

export const systemPath = (env, ...parts) => path.win32.join(env?.SystemRoot || env?.windir || 'C:\\Windows', 'System32', ...parts)
export const schtasksPath = (env = process.env) => systemPath(env, 'schtasks.exe')
export const cmdPath = (env = process.env) => systemPath(env, 'cmd.exe')
export const powerShellExe = (env = process.env) => systemPath(env, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
export const taskkillPath = (env = process.env) => systemPath(env, 'taskkill.exe')

// Вывод консольных программ идёт в OEM-кодировке (в русской Windows — cp866), а не в UTF-8. Сначала строгий UTF-8
// (ASCII и тесты), затем ibm866; если таблицы нет в сборке Node — latin1, чтобы текст хотя бы не терялся.
export function decodeConsole(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch { /* не UTF-8 */ }
  try {
    return new TextDecoder('ibm866').decode(buf)
  } catch {
    return buf.toString('latin1')
  }
}

// Одна короткая строка из вывода программы — для сообщения об ошибке.
export const oneLine = (text, max = 240) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

// Запускает программу без оболочки и возвращает { code, stdout, stderr }. Не бросает при ненулевом коде: решает вызывающий.
export function runProgram(spawn, command, args, { timeoutMs = 30_000, options = {}, input = null } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, args, { stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, ...options })
    } catch (err) {
      reject(new WindowsError(`Не удалось запустить ${path.win32.basename(command)}: ${oneLine(err?.message)}`))
      return
    }
    const out = []
    const errOut = []
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* процесс уже завершён */ }
      finish(reject, new WindowsError(`${path.win32.basename(command)} не ответил за ${Math.round(timeoutMs / 1000)} с`))
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => out.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => errOut.push(Buffer.from(chunk)))
    child.on('error', (err) => finish(reject, new WindowsError(`Не удалось запустить ${path.win32.basename(command)}: ${oneLine(err?.message)}`)))
    child.on('close', (code) => finish(resolve, { code, stdout: decodeConsole(Buffer.concat(out)), stderr: decodeConsole(Buffer.concat(errOut)) }))
    if (input !== null) {
      child.stdin?.on('error', () => { /* ошибка записи придёт кодом завершения */ })
      child.stdin?.end(input)
    }
  })
}

// Планировщик задач. Аргументы — только имя задачи и путь к XML (без секретов). Ответы — { code, stdout, stderr };
// «задачи нет» и «не запущена» — обычные ненулевые коды schtasks, их трактует вызывающий.
export function createTaskScheduler({ spawn = nodeSpawn, env = process.env, name = TASK_NAME, timeoutMs } = {}) {
  const command = schtasksPath(env)
  const call = (args) => runProgram(spawn, command, args, { timeoutMs })
  return {
    name,
    command,
    create: (xmlFile) => call(['/Create', '/XML', xmlFile, '/TN', name, '/F']),
    run: () => call(['/Run', '/TN', name]),
    end: () => call(['/End', '/TN', name]),
    // Отключённая задача не запускается по расписанию: на время обновления повтор каждые 15 минут не поднимет программу
    // посреди замены файлов. /Create /F создаёт задачу заново включённой; при отказе обновления — enable().
    disable: () => call(['/Change', '/TN', name, '/DISABLE']),
    enable: () => call(['/Change', '/TN', name, '/ENABLE']),
    remove: () => call(['/Delete', '/TN', name, '/F']),
    // Описание задачи: по нему видно, запускает ли она эту программу.
    xml: () => call(['/Query', '/TN', name, '/XML']),
    async query() {
      const result = await call(['/Query', '/TN', name])
      return { ...result, exists: result.code === 0 }
    },
  }
}

export class PromptCancelled extends Error {
  constructor(message = 'Ввод отменён') {
    super(message)
    this.name = 'PromptCancelled'
  }
}

export const isInteractive = (stdin) => Boolean(stdin?.isTTY)

// Строка с эхо (обычный режим консоли): пустой ответ — пустая строка. Конец ввода без ответа — отмена.
export function readLine({ stdin, stdout, prompt = '' }) {
  return new Promise((resolve, reject) => {
    stdout.write(prompt)
    let buffer = ''
    stdin.setEncoding?.('utf8')
    const done = (fn, value) => {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.pause?.()
      fn(value)
    }
    const onEnd = () => (buffer ? done(resolve, buffer.trim()) : done(reject, new PromptCancelled()))
    const onData = (chunk) => {
      buffer += String(chunk)
      const end = buffer.search(/[\r\n]/)
      if (end >= 0) done(resolve, buffer.slice(0, end).trim())
    }
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.resume?.()
  })
}

// Первая непустая строка из stdin без запроса (ключ из канала: `--key-stdin`). null — ввод закончился пустым.
export function readFirstLine(stdin) {
  return new Promise((resolve) => {
    let buffer = ''
    stdin.setEncoding?.('utf8')
    const done = (value) => {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.off('error', onEnd)
      stdin.pause?.()
      resolve(value || null)
    }
    const onEnd = () => done(buffer.split(/\r?\n/).map((s) => s.trim()).find(Boolean))
    const onData = (chunk) => {
      buffer += String(chunk)
      const line = buffer.split(/\r?\n/).slice(0, -1).map((s) => s.trim()).find(Boolean)
      if (line) done(line)
    }
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.on('error', onEnd)
    stdin.resume?.()
  })
}

// Ввод без отображения: сырой режим консоли, на экране — звёздочки, Backspace стирает, Enter завершает, Ctrl+C и конец
// ввода — отмена. Без настоящей консоли (stdin — канал) ввод невозможен: ключ в этом случае передают через `--key-stdin`.
export function readHidden({ stdin, stdout, prompt = '', mask = '*' }) {
  return new Promise((resolve, reject) => {
    if (!isInteractive(stdin) || typeof stdin.setRawMode !== 'function') {
      reject(new WindowsError('Ввод ключа без отображения возможен только в окне консоли. Для автоматической установки передайте ключ через stdin с параметром --key-stdin.'))
      return
    }
    stdout.write(prompt)
    let value = ''
    let escape = 0 // 0 — обычный знак, 1 — после ESC, 2 — внутри управляющей последовательности (стрелки и т. п.)
    stdin.setRawMode(true)
    stdin.setEncoding?.('utf8')
    const finish = (fn, arg) => {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      try { stdin.setRawMode(false) } catch { /* консоль уже закрыта */ }
      stdin.pause?.()
      stdout.write('\n')
      fn(arg)
    }
    const onEnd = () => finish(reject, new PromptCancelled())
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (escape === 1) { escape = ch === '[' || ch === 'O' ? 2 : 0; continue }
        if (escape === 2) { if (ch >= '@' && ch <= '~') escape = 0; continue }
        if (ch === '\x1b') { escape = 1; continue }
        if (ch === '\r' || ch === '\n') return finish(resolve, value)
        if (ch === '\x03' || ch === '\x04') return finish(reject, new PromptCancelled()) // Ctrl+C, Ctrl+D
        if (ch === '\x7f' || ch === '\b') {
          if (value) {
            value = value.slice(0, -1)
            if (mask) stdout.write('\b \b')
          }
          continue
        }
        if (ch < ' ') continue
        value += ch
        if (mask) stdout.write(mask)
      }
    }
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.resume?.()
  })
}

// Путь к файлу процесса по его номеру: PowerShell с неизменным сценарием, номер идёт через stdin (как данные). null —
// процесса нет или путь недоступен. Нужен, чтобы убедиться, что убиваемый процесс — это наш node.exe, а не чужой с
// тем же (переиспользованным) номером.
export const IMAGE_PATH_SCRIPT = '$ErrorActionPreference=\'Stop\';try{$p=[int][Console]::In.ReadToEnd().Trim();[Console]::Out.Write((Get-Process -Id $p).Path)}catch{exit 1}'

export async function processImagePath(spawn, env, pid, { timeoutMs = 15_000 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const result = await runProgram(spawn, powerShellExe(env), ['-NoProfile', '-NonInteractive', '-Command', IMAGE_PATH_SCRIPT], { timeoutMs, input: String(pid) })
  const value = result.code === 0 ? result.stdout.trim() : ''
  return value || null
}

// Завершает процесс и его потомков. /F — у консольного процесса без окна мягкого завершения нет.
export async function killProcessTree(spawn, env, pid, { timeoutMs = 15_000 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new WindowsError('Номер процесса неверен')
  return runProgram(spawn, taskkillPath(env), ['/PID', String(pid), '/T', '/F'], { timeoutMs })
}
