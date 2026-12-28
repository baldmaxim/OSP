// Журнал и status.json (ТЗ, п. 5.8).
//
// Журнал — JSON-строки в папке журналов, по файлу в сутки (`doc-sync-ГГГГ-ММ-ДД.log`, день по местному времени ПК),
// хранение 30 дней. Строка: { ts, level, event, ...поля }. В журнале нет ключа API, заголовков запросов и содержимого
// файлов: логгер сам выбрасывает поля с именами ключей и вычищает известные секреты из любой строки.
//
// status.json (в папке данных) — для команды status и для человека: последний цикл, счётчики, последние ошибки с
// HTTP-кодом и `code`, состояние «опрос остановлен: <текст>», сводка очереди ИИ (`ai`, ai.js) и «ИИ-анализа» (`analysis`,
// analysis.js). Пишется атомарно.
import fs from 'node:fs'
import path from 'node:path'
import { atomicWriteFile } from './util.js'
import { VERSION } from './version.js'

export const LOG_KEEP_DAYS = 30
const LOG_FILE_RE = /^doc-sync-(\d{4})-(\d{2})-(\d{2})\.log$/
const SECRET_FIELDS = new Set(['key', 'apikey', 'xapikey', 'secret', 'token', 'password', 'authorization'])
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }
export const MAX_STATUS_ERRORS = 20

const pad = (n) => String(n).padStart(2, '0')
const localDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

// Секреты, которые нельзя записывать: ключ и (в тестах) любые строки. secrets — функция, чтобы ключ можно было сменить.
export function createScrubber(secrets = () => []) {
  const scrubText = (text) => {
    let out = String(text)
    for (const secret of secrets()) {
      if (!secret) continue
      out = out.split(secret).join('***')
      const escaped = JSON.stringify(secret).slice(1, -1)
      if (escaped !== secret) out = out.split(escaped).join('***')
    }
    return out
  }
  const clean = (value, depth = 0) => {
    if (typeof value === 'string') return scrubText(value)
    if (value === null || typeof value !== 'object') return value
    if (depth > 6) return '[вложенность]'
    if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1))
    const out = {}
    for (const [name, inner] of Object.entries(value)) {
      if (SECRET_FIELDS.has(name.toLowerCase().replace(/[-_]/g, ''))) continue
      out[name] = clean(inner, depth + 1)
    }
    return out
  }
  return { scrubText, clean }
}

export function createLogger({ dir, now = () => new Date(), secrets = () => [], level = 'info', keepDays = LOG_KEEP_DAYS, fsImpl = fs, onWriteError = null } = {}) {
  if (!dir) throw new Error('Не указана папка журналов')
  const { clean } = createScrubber(secrets)
  const min = LEVELS[level] ?? LEVELS.info
  let lastDay = null
  let warnedWrite = false

  const prune = () => {
    const limit = new Date(now())
    limit.setDate(limit.getDate() - keepDays)
    const cutoff = localDay(limit)
    let names = []
    try {
      names = fsImpl.readdirSync(dir)
    } catch { return }
    for (const name of names) {
      const match = LOG_FILE_RE.exec(name)
      if (!match) continue
      if (`${match[1]}-${match[2]}-${match[3]}` < cutoff) {
        try { fsImpl.unlinkSync(path.join(dir, name)) } catch { /* файл занят — удалим в следующий раз */ }
      }
    }
  }

  const write = (levelName, event, fields) => {
    if (LEVELS[levelName] < min) return
    const date = new Date(now())
    const record = { ts: date.toISOString(), level: levelName, event, ...clean(fields ?? {}) }
    const line = JSON.stringify(record)
    try {
      fsImpl.mkdirSync(dir, { recursive: true })
      const day = localDay(date)
      if (day !== lastDay) {
        lastDay = day
        prune()
      }
      fsImpl.appendFileSync(path.join(dir, `doc-sync-${day}.log`), `${line}\n`, 'utf8')
    } catch (err) {
      // Журнал недоступен (диск полон, папка занята): работа не прерывается, о сбое — один раз в stderr.
      if (!warnedWrite) {
        warnedWrite = true
        try { (onWriteError ?? ((e) => process.stderr.write(`doc-sync: журнал недоступен: ${e.code || e.message}\n`)))(err) } catch { /* нечем сообщить */ }
      }
    }
    return record
  }

  return {
    dir,
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  }
}

const freshStatus = () => ({
  version: VERSION,
  pid: null,
  state: 'idle',
  startedAt: null,
  updatedAt: null,
  stopped: null,
  nextCycleAt: null,
  progress: null,
  lastCycle: null,
  lastSuccessAt: null,
  ai: null,
  analysis: null,
  counters: { cycles: 0, complete: 0, notModified: 0, partial: 0, failed: 0, packages: 0, errors: 0 },
  errors: [],
})

// status.json: чтение предыдущего состояния (счётчики копятся между запусками) и последовательная атомарная запись.
export async function createStatus({ file, now = () => new Date(), secrets = () => [], fsp = fs.promises } = {}) {
  const { clean } = createScrubber(secrets)
  let data = freshStatus()
  try {
    const previous = JSON.parse(await fsp.readFile(file, 'utf8'))
    data = { ...data, counters: { ...data.counters, ...(previous.counters ?? {}) }, errors: Array.isArray(previous.errors) ? previous.errors.slice(-MAX_STATUS_ERRORS) : [], lastCycle: previous.lastCycle ?? null, lastSuccessAt: previous.lastSuccessAt ?? null, ai: previous.ai ?? null, analysis: previous.analysis ?? null }
  } catch { /* первого статуса ещё нет или он повреждён — начинаем с чистого */ }
  let chain = Promise.resolve()

  const flush = () => {
    data.updatedAt = new Date(now()).toISOString()
    const text = `${JSON.stringify(clean(data), null, 2)}\n`
    chain = chain.then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await atomicWriteFile(file, text, { fsp, mode: 0o644 })
    }).catch(() => { /* статус вторичен: сбой записи не должен ронять цикл */ })
    return chain
  }

  return {
    file,
    get data() { return data },
    // Применяет изменение к состоянию и записывает файл.
    update(mutator) {
      mutator(data)
      return flush()
    },
    addError(entry) {
      data.errors = [...data.errors, { at: new Date(now()).toISOString(), ...entry }].slice(-MAX_STATUS_ERRORS)
      data.counters.errors += 1
      return flush()
    },
    flush,
    settled: () => chain,
  }
}

// Дописывает поля в status.json, не трогая остальное: так вторая копия программы сообщает «уже запущена другая
// копия», не затирая состояние первой. Первая копия при следующей записи статуса уберёт эту отметку сама.
export async function patchStatusFile(file, patch, { fsp = fs.promises, now = () => new Date() } = {}) {
  let data = {}
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed
  } catch { /* файла нет или он повреждён — начинаем с отметки */ }
  data = { ...data, ...patch, updatedAt: new Date(now()).toISOString() }
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await atomicWriteFile(file, `${JSON.stringify(data, null, 2)}\n`, { fsp, mode: 0o644 })
}
