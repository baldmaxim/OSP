// Хранение ключа API (ТЗ, п. 5.1). Интерфейс одинаковый у всех реализаций:
//
//   load()      -> Promise<string | null>   ключ или null, если не задан
//   save(key)   -> Promise<void>
//   remove()    -> Promise<void>
//
// Рабочая реализация — DPAPI учётной записи Windows (createDpapiSecretStore): файл key.dpapi читается только под той
// же учётной записью на том же ПК. Для тестов и разработки — createMemorySecretStore (без PowerShell).
//
// Как вызывается PowerShell. Журнал блоков сценариев Windows (событие 4104) записывает ТЕКСТ СЦЕНАРИЯ, поэтому секрета
// в тексте сценария быть не должно. Сценарий здесь неизменный и без данных: он передаётся аргументом
// `-Command <сценарий>` и одинаков для любого ключа. Данные (ключ или шифртекст, в base64) идут только через stdin:
// сценарий читает их `[Console]::In.ReadToEnd()` как данные, а не выполняет. В списке процессов видны лишь четыре
// фиксированных аргумента. Ответ PowerShell — base64 в stdout. Тексты ошибок очищаются от ключа и от длинных
// base64-строк: PowerShell в сообщении об ошибке печатает строку сценария.
// PowerShell запускается по абсолютному пути из %SystemRoot%: имя без пути Windows ищет сначала в текущей папке.
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { atomicWriteFile } from './util.js'

const KEY_RE = /^[\x21-\x7e]{8,512}$/

export class SecretError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SecretError'
  }
}

// Ключ — печатные знаки ASCII без пробелов: он идёт в заголовок X-API-Key.
export function normalizeKey(key) {
  const value = typeof key === 'string' ? key.trim() : ''
  if (!KEY_RE.test(value)) throw new SecretError('Ключ API должен состоять из 8–512 печатных знаков без пробелов')
  return value
}

export function createMemorySecretStore(initial = null) {
  let value = initial === null ? null : normalizeKey(initial)
  return {
    kind: 'memory',
    async load() { return value },
    async save(key) { value = normalizeKey(key) },
    async remove() { value = null },
  }
}

// Убирает из текста ошибки всё, что может быть секретом: сам ключ, его base64 и любые длинные base64-подобные строки.
export function scrubSecretText(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) if (secret) out = out.split(secret).join('***')
  out = out.replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, '***')
  return out.replace(/\s+/g, ' ').trim().slice(0, 240)
}

// Сценарии неизменны и без секрета. Одна строка: так аргумент не зависит от разбора переводов строк.
const PS_HEAD = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$in=[Console]::In.ReadToEnd().Trim();$data=[Convert]::FromBase64String($in);"
const PS_TAIL = "[Console]::Out.Write([Convert]::ToBase64String($out))"
export const PROTECT_SCRIPT = `${PS_HEAD}$out=[System.Security.Cryptography.ProtectedData]::Protect($data,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);${PS_TAIL}`
export const UNPROTECT_SCRIPT = `${PS_HEAD}$out=[System.Security.Cryptography.ProtectedData]::Unprotect($data,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);${PS_TAIL}`

// Windows ищет powershell.exe без пути сначала в текущей папке: берём абсолютный путь.
export const powerShellPath = (env = process.env) => path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
export const powerShellArgs = (script) => ['-NoProfile', '-NonInteractive', '-Command', script]

// Запускает PowerShell с неизменным сценарием в аргументе, передаёт данные в stdin и возвращает stdout.
function runPowerShell(spawn, command, script, input, { timeoutMs, secrets }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, powerShellArgs(script), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      reject(new SecretError(`Не удалось запустить PowerShell: ${scrubSecretText(err?.message, secrets)}`))
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* процесс уже завершён */ }
      finish(reject, new SecretError('PowerShell не ответил вовремя'))
    }, timeoutMs)
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.on('error', (err) => finish(reject, new SecretError(`Не удалось запустить PowerShell: ${scrubSecretText(err?.message, secrets)}`)))
    child.on('close', (code) => {
      if (code === 0) finish(resolve, stdout.trim())
      else finish(reject, new SecretError(`PowerShell завершился с кодом ${code}${stderr ? `: ${scrubSecretText(stderr, secrets)}` : ''}`))
    })
    child.stdin?.on('error', () => { /* ошибка записи придёт как код завершения */ })
    child.stdin?.end(input)
  })
}

// DPAPI учётной записи. На другом ПК и под другой учётной записью файл не расшифровывается.
export function createDpapiSecretStore({ file, spawn = nodeSpawn, fsp = fs.promises, platform = process.platform, env = process.env, timeoutMs = 30_000 } = {}) {
  if (!file) throw new SecretError('Не указан файл ключа')
  const command = powerShellPath(env)
  const requireWindows = () => {
    if (platform !== 'win32') throw new SecretError('Хранение ключа через DPAPI работает только в Windows')
  }
  return {
    kind: 'dpapi',
    file,
    async load() {
      requireWindows()
      let blob
      try {
        blob = (await fsp.readFile(file, 'utf8')).trim()
      } catch (err) {
        if (err?.code === 'ENOENT') return null
        throw err
      }
      if (!blob) return null
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) throw new SecretError('Файл ключа повреждён — задайте ключ заново (set-key)')
      let out
      try {
        out = await runPowerShell(spawn, command, UNPROTECT_SCRIPT, blob, { timeoutMs, secrets: [blob] })
      } catch (err) {
        throw new SecretError(`Ключ не расшифровывается (другая учётная запись или ограниченный режим PowerShell). ${err.message}`)
      }
      return normalizeKey(Buffer.from(out, 'base64').toString('utf8'))
    },
    async save(key) {
      requireWindows()
      const value = normalizeKey(key)
      const secretB64 = Buffer.from(value, 'utf8').toString('base64')
      let blob
      try {
        blob = await runPowerShell(spawn, command, PROTECT_SCRIPT, secretB64, { timeoutMs, secrets: [value, secretB64] })
      } catch (err) {
        throw new SecretError(`Ключ не удалось зашифровать. ${err.message}`)
      }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) throw new SecretError('PowerShell вернул неожиданный ответ при шифровании ключа')
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await atomicWriteFile(file, `${blob}\n`, { fsp })
    },
    async remove() {
      await fsp.rm(file, { force: true })
    },
  }
}
