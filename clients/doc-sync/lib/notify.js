// Уведомление пользователя об остановке опроса из-за ключа (ТЗ, п. 5.8: «401 и 403 — опрос останавливается, пользователь видит
// уведомление с текстом error»). Только Windows: всплывающее уведомление в области уведомлений через PowerShell. На прочих
// системах уведомления нет — остановка видна в журнале (polling_stopped), в status.json и в команде status.
//
// Как вызывается PowerShell — так же, как в secret.js. Журнал блоков сценариев (событие 4104) записывает ТЕКСТ СЦЕНАРИЯ, поэтому
// сценарий неизменный и без данных: он передаётся аргументом `-Command <сценарий>` и одинаков для любого текста. Заголовок и
// текст идут только через stdin: JSON в UTF-8, записанный в base64 (кодовая страница консоли PowerShell 5.1 не UTF-8, а
// base64 — чистый ASCII). Ключа нет ни в аргументах, ни в stdin: текст берётся из ответа портала (`error`) и дополнительно
// очищается от известного ключа и длинных base64-подобных строк. Абсолютный путь к powershell.exe — из %SystemRoot%.
//
// Сбой уведомления (нет PowerShell, ограниченный режим языка, таймаут) только пишется в журнал: работа не прерывается. Один вызов
// notify — одно уведомление; «один раз на остановку» обеспечивает runner.js (вызов из stop(), которое срабатывает один раз
// на остановку, пока ключ не заменят). Показ на настоящем Windows — пункт проверки владельца (план, п. 6.7).
import { spawn as nodeSpawn } from 'node:child_process'
import { createScrubber } from './log.js'
import { powerShellArgs, powerShellPath, scrubSecretText } from './secret.js'

export const NOTIFY_TITLE = 'ОСП — выгрузка заявок'
const MAX_TITLE = 60
const MAX_TEXT = 250
export const NOTIFY_TIMEOUT_MS = 30_000

// Неизменный сценарий (одна строка). Показывает всплывающее уведомление примерно на 12 секунд и убирает значок.
export const NOTIFY_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$raw=[Console]::In.ReadToEnd().Trim()',
  '$d=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($raw))|ConvertFrom-Json',
  '$n=New-Object System.Windows.Forms.NotifyIcon',
  '$n.Icon=[System.Drawing.SystemIcons]::Warning',
  '$n.BalloonTipIcon=[System.Windows.Forms.ToolTipIcon]::Warning',
  '$n.BalloonTipTitle=[string]$d.title',
  '$n.BalloonTipText=[string]$d.text',
  '$n.Visible=$true',
  '$n.ShowBalloonTip(20000)',
  'Start-Sleep -Seconds 12',
  '$n.Visible=$false',
  '$n.Dispose()',
].join(';')

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// Содержимое stdin для сценария: base64 от JSON { title, text }.
export function notifyPayload({ title = NOTIFY_TITLE, text }, secrets = []) {
  const { scrubText } = createScrubber(() => secrets)
  const clean = (value, max) => clip(scrubSecretText(scrubText(value), secrets).replace(/\s+/g, ' ').trim(), max)
  return Buffer.from(JSON.stringify({ title: clean(title, MAX_TITLE), text: clean(text, MAX_TEXT) }), 'utf8').toString('base64')
}

// Уведомитель. notify({ title, text, signal }) -> Promise<boolean>: true — PowerShell отработал; никогда не отклоняется.
export function createNotifier({
  platform = process.platform, spawn = nodeSpawn, env = process.env, log = null, secrets = () => [], timeoutMs = NOTIFY_TIMEOUT_MS,
} = {}) {
  const warn = (message) => log?.warn?.('notify_failed', { message })
  return {
    enabled: platform === 'win32',
    async notify({ title = NOTIFY_TITLE, text, signal } = {}) {
      if (platform !== 'win32') return false
      const known = secrets().filter(Boolean)
      const payload = notifyPayload({ title, text: String(text ?? '') }, known)
      return new Promise((resolve) => {
        let child
        try {
          child = spawn(powerShellPath(env), powerShellArgs(NOTIFY_SCRIPT), { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
        } catch (err) {
          warn(scrubSecretText(err?.message ?? err, known))
          resolve(false)
          return
        }
        let done = false
        let stderr = ''
        let timer = null
        const finish = (ok, message = null) => {
          if (done) return
          done = true
          clearTimeout(timer)
          signal?.removeEventListener?.('abort', onAbort)
          if (!ok && message) warn(scrubSecretText(message, known))
          resolve(ok)
        }
        const kill = () => { try { child.kill() } catch { /* процесс уже завершён */ } }
        function onAbort() {
          kill()
          finish(false, 'остановка программы: уведомление прервано')
        }
        timer = setTimeout(() => {
          kill()
          finish(false, 'PowerShell не ответил вовремя')
        }, timeoutMs)
        if (signal?.aborted) {
          onAbort()
          return
        }
        signal?.addEventListener?.('abort', onAbort, { once: true })
        child.stderr?.setEncoding?.('utf8')
        child.stderr?.on?.('data', (chunk) => { stderr += chunk })
        child.on('error', (err) => finish(false, `не удалось запустить PowerShell: ${err?.message ?? err}`))
        child.on('close', (code) => finish(code === 0, `PowerShell завершился с кодом ${code}${stderr ? `: ${stderr}` : ''}`))
        child.stdin?.on?.('error', () => { /* ошибка записи придёт как код завершения */ })
        child.stdin?.end?.(payload)
      })
    },
  }
}
