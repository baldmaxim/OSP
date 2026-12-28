// Общие мелочи ядра: атомарная запись файла, чтение JSON, прерываемая пауза, проверка UUID, даты по Москве.
// Только встроенные модули Node (22 и 24).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

// UUID в нижнем регистре, как во всех ответах API (ТЗ, раздел 4, «Общие правила»).
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const HASH_RE = /^[0-9a-f]{64}$/

export const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

// Остановка по сигналу или по просьбе вызывающего. Имя совпадает с DOMException от fetch, но класс свой:
// так цикл отличает «нас остановили» от сетевого сбоя.
export class AbortedError extends Error {
  constructor(message = 'Операция прервана') {
    super(message)
    this.name = 'AbortError'
    this.code = 'ABORT_ERR'
  }
}

export const throwIfAborted = (signal) => {
  if (signal?.aborted) throw new AbortedError()
}

// Взаимное исключение в порядке очереди: вызовы выполняются по одному, и каждый дождётся своей очереди. Им цикл выгрузки
// (раскладка файлов) и служба анализа (сбор путей) не мешают друг другу.
export function createMutex() {
  let tail = Promise.resolve()
  return (fn) => {
    const run = tail.then(() => fn())
    tail = run.then(() => {}, () => {})
    return run
  }
}

// Предел одного таймера Node: сверх 2^31−1 мс значение превращается в 1 мс, и пауза «в сутки» выродилась бы в мгновенную.
export const MAX_TIMER_MS = 2 ** 31 - 1

// Пауза, которую можно прервать сигналом. Длинную паузу ждёт кусками не больше MAX_TIMER_MS. Тесты подставляют свою
// `sleep` и не ждут по-настоящему; третий параметр — подмена таймеров для проверки самой нарезки.
export function sleep(ms, signal, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortedError())
      return
    }
    let remaining = Number.isNaN(ms) ? 0 : Math.max(0, ms)
    let timer = null
    let onAbort = null
    const step = () => {
      const chunk = Math.min(remaining, MAX_TIMER_MS)
      remaining -= chunk
      timer = setTimer(() => {
        if (remaining > 0) {
          step()
          return
        }
        if (onAbort) signal.removeEventListener('abort', onAbort)
        resolve()
      }, chunk)
    }
    if (signal) {
      onAbort = () => {
        clearTimer(timer)
        reject(new AbortedError())
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    step()
  })
}

const RENAME_RETRY = new Set(['EPERM', 'EBUSY', 'EACCES'])
const plainPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// В Windows переименование поверх существующего файла бывает занято антивирусом или индексатором на доли секунды.
async function renameWithRetry(fsp, from, to, pause) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rename(from, to)
      return
    } catch (err) {
      if (attempt >= 5 || !RENAME_RETRY.has(err?.code)) throw err
      await pause(40 * attempt)
    }
  }
}

// Временные файлы лежат рядом с целью и называются `.<имя>.<pid>.<случайное>.tmp`: переименование в пределах одной
// папки атомарно. После сбоя временный файл удаляется, прежнее содержимое цели остаётся.
export const TEMP_FILE_RE = /^\..+\.tmp$/

export async function atomicWriteFile(file, data, { fsp = fs.promises, mode = 0o600, pause = plainPause } = {}) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
  let handle = null
  try {
    handle = await fsp.open(tmp, 'w', mode)
    await handle.writeFile(data)
    await handle.sync()
    await handle.close()
    handle = null
    await renameWithRetry(fsp, tmp, file, pause)
  } catch (err) {
    if (handle) await handle.close().catch(() => {})
    await fsp.unlink(tmp).catch(() => {})
    throw err
  }
}

export class CorruptFileError extends Error {
  constructor(file, cause) {
    super(`Файл повреждён или не JSON: ${file}`)
    this.name = 'CorruptFileError'
    this.file = file
    this.cause = cause
  }
}

// Файла нет — null. Файл есть, но не JSON — CorruptFileError (решает вызывающий: буфер считает такой файл
// отсутствующим и получит данные заново, настройки — отказ с понятным текстом).
export async function readJsonFile(file, { fsp = fs.promises } = {}) {
  let text
  try {
    text = await fsp.readFile(file, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch (err) {
    throw new CorruptFileError(file, err)
  }
}

// Удаляет следы оборванной записи (`.…tmp`) в папке. Вызывается под замком — другой записи в это время нет.
export async function removeStaleTemp(dir, { fsp = fs.promises } = {}) {
  let names
  try {
    names = await fsp.readdir(dir)
  } catch (err) {
    if (err?.code === 'ENOENT') return 0
    throw err
  }
  let removed = 0
  for (const name of names) {
    if (!TEMP_FILE_RE.test(name)) continue
    await fsp.unlink(path.join(dir, name)).then(() => { removed++ }, () => {})
  }
  return removed
}

// ── Даты по Москве ────────────────────────────────────────────────────────────────────────────────────────────────
// Карточки и имена файлов показывают даты по московскому календарю (ТЗ, п. 4: «Дата без времени — по московскому
// календарю»). С 2014 года в Москве нет перехода на летнее время, поэтому достаточно сдвига +3 часа; так результат не
// зависит ни от часового пояса ПК, ни от наличия в сборке Node полных данных локали (Intl).
const MOSCOW_OFFSET_MS = 3 * 3600 * 1000
const pad2 = (n) => String(n).padStart(2, '0')

function moscowParts(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''))
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms + MOSCOW_OFFSET_MS)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() }
}

// Момент времени (ISO или Date) -> «ДД.ММ.ГГГГ»; не время — пустая строка.
export function formatDate(value) {
  const p = moscowParts(value)
  return p ? `${pad2(p.d)}.${pad2(p.m)}.${p.y}` : ''
}

// Момент времени -> «ДД.ММ.ГГГГ ЧЧ:ММ».
export function formatDateTime(value) {
  const p = moscowParts(value)
  return p ? `${pad2(p.d)}.${pad2(p.m)}.${p.y} ${pad2(p.hh)}:${pad2(p.mm)}` : ''
}

// Дата без времени из пакета («ГГГГ-ММ-ДД», уже московская) -> «ДД.ММ.ГГГГ»; иное возвращается как есть.
export function formatCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''))
  return match ? `${match[3]}.${match[2]}.${match[1]}` : String(value ?? '')
}
