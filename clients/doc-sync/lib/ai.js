// Очередь проверки ИИ (ТЗ, п. 5.7; план, п. 3.2). Программа даёт только точку подключения: ведёт очередь и вызывает команду из
// настроек, передавая ей папку заявки. Выбор ИИ и его инструкций — отдельная задача. На портал ничего не пишется.
//
// ── Постановка в очередь (aiReasons, onApplied) ──────────────────────────────────────────────────────────────────────
// Из apply заявки (обёртка wrapApply в runner.js), после того как файлы разложены. ИИ не запускается для исходного состояния:
// сущность с ctx.initial (первая полная выгрузка, восстановление буфера) очередь не пополняет, как и reason 'restored' и
// 'missing' (пакет не менялся). Для 'new' (не initial) и 'changed' заявка ставится в очередь, если её этап (status пакета)
// входит в ai.statuses и есть изменение вида из ai.triggers относительно ПРИНЯТОГО пакета (prev):
//   files     в пакете есть файл, ID которого не было в прежнем пакете (у новой заявки — любой файл);
//   messages  есть сообщение с новым ID;
//   card      изменились поля карточки (весь объект `request`; у новой заявки — всегда);   — по умолчанию выключен
//   history   есть запись истории с новым ID.                                              — по умолчанию выключен
// Прежний пакет не заменяется до принятия: повторный apply той же заявки (обрыв, повтор) даёт те же причины, а они сливаются
// в одну запись очереди. Сбой записи очереди (диск) не мешает принять пакет: запись остаётся в памяти и сохранится позже.
//
// ── Очередь (.sync/ai-queue.json) ────────────────────────────────────────────────────────────────────────────────────
//   { "format": 1,
//     "items":  [ { "requestId": "<uuid заявки>", "number": 1051, "reasons": ["files","messages","card","history"],
//                   "queuedAt": "<ISO>", "attempts": 0, "nextAttemptAt": null | "<ISO>",
//                   "lastError": null | { "at": "<ISO>", "message": "код выхода 1", "code": 1 | null } } ],
//     "failed": [ { "requestId", "number", "reasons", "queuedAt", "failedAt", "attempts", "lastError" } ],   «не удалось», последние 20
//     "running": null | { "requestId", "pid", "startedAt": "<ISO>", "image": "<ai.command>" } }   команда, запущенная сейчас
// Запись атомарная (временный файл и переименование), переживает перезапуск. Одна заявка — одна запись: причины сливаются.
// Если изменение пришло, пока команда для этой заявки работает, запись остаётся после успешного запуска (с новыми причинами)
// и после неудачного (с новыми причинами и сброшенными попытками: это новая работа, а не исчерпанные повторы).
// Постановка не считается выполненной, пока очередь не записана на диск: apply заявки ждёт запись (onApplied → flush), а при
// остановке программы очередь переписывается, если последняя запись не удалась.
//
// ── Исполнитель (createAiRunner) ─────────────────────────────────────────────────────────────────────────────────────
// В том же процессе `run`, по одному запуску за раз, асинхронно относительно циклов: цикл опроса только «толкает» (kick) и не
// ждёт команду. Команда ai.command (ПОЛНЫЙ путь: Windows ищет имя без пути сначала в текущей папке, а это папка заявки) с
// ai.args. В аргументах допустимы только подстановки {requestId} (UUID) и {requestNumber} (целое число): пути и имена из данных
// портала («ЖК King & Sons», `& ' ; % $()` в именах) в аргументы не попадают, иначе при обёртке `cmd.exe /c …` или
// `powershell -Command …` чужие данные стали бы кодом. Папка заявки — рабочая папка команды и переменные OSP_REQUEST_DIR и
// OSP_RESULT_DIR; проверка настроек (config.js) отвергает прочие подстановки, а при запуске оболочки или интерпретатора сценариев
// (cmd.exe, powershell.exe, pwsh.exe, wscript.exe, cscript.exe, mshta.exe) в журнал пишется предупреждение. shell: false,
// windowsHide: true; stdin, stdout и stderr отброшены (программа не читает и не пишет вывод команды: диагностику команда ведёт
// сама в OSP_RESULT_DIR). Окружение — окружение процесса БЕЗ переменных OSP_*, без прокси-переменных с учётными данными и без
// любых значений, содержащих ключ API, плюс OSP_REQUEST_ID (UUID заявки), OSP_REQUEST_NUMBER (номер: «ID 1051» в имени папки),
// OSP_REQUEST_DIR и OSP_RESULT_DIR («6. Проверка ИИ»). В Windows команда запускается без оболочки, поэтому нужен исполняемый
// файл (.exe), а не .cmd или .bat.
//
// ВАЖНО О КЛЮЧЕ. Программа не передаёт ключ команде ни в окружении, ни в аргументах, ни в stdin, но НЕ ограждает от него: команда
// работает под той же учётной записью Windows, а ключ зашифрован DPAPI этой учётной записи (secret.js, CurrentUser), поэтому
// команда технически может его прочитать и расшифровать. Агенту ИИ нельзя давать оболочку и сеть либо его надо запускать под
// отдельной учётной записью или в песочнице — это требование к задаче выбора ИИ, а не гарантия этой программы.
// Таймаут ai.timeoutMin: дерево процессов завершается (Windows — taskkill /T /F; прочие — SIGTERM группе процессов, через
// 5 секунд SIGKILL). Код выхода ≠ 0, таймаут или невозможность запустить команду — ошибка: повтор не раньше чем через час,
// всего не больше 3 попыток, затем запись «не удалось» в журнал и status.json (заявка уходит из очереди в `failed`).
// Команда не задана — очередь копится, status показывает её длину. Остановка программы (сигнал): текущая команда
// завершается (дерево процессов), попытка не засчитывается, очередь сохраняется и продолжится при следующем запуске.
// `once` очередь пополняет, но команду не запускает.
//
// Сироты (recover). Пока команда работает, в ai-queue.json лежит `running` { requestId, pid, startedAt, image }: он записывается
// сразу после запуска и снимается по окончании запуска (в том числе при остановке программы). Если процесс программы погиб, не
// завершив команду (аварийное завершение, питание, Планировщик), команда осталась работать без таймаута, а новый `run` запустил бы
// ту же заявку параллельно. Поэтому `run` при старте, до первого запуска, читает `running`: если записанный процесс жив, это тот
// же образ (путь исполняемого файла) и он начался не позже startedAt (защита от повторного использования номера процесса) — его
// дерево завершается; если проверить нельзя (чужая учётная запись, нет /proc, PowerShell недоступен), процесс не трогается, а в
// журнал пишется предупреждение. Прерванный запуск засчитывается как попытка (повтор не раньше чем через час).
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { AI_DIR } from './layout.js'
import { jcs } from './hash.js'
import { createScrubber } from './log.js'
import { powerShellArgs, powerShellPath } from './secret.js'
import { CorruptFileError, MAX_TIMER_MS, UUID_RE, atomicWriteFile, isPlainObject, readJsonFile } from './util.js'

export const AI_QUEUE_FILE = 'ai-queue.json'
export const AI_QUEUE_FORMAT = 1
export const AI_REASONS = ['files', 'messages', 'card', 'history']
export const AI_REASON_LABELS = { files: 'новые файлы', messages: 'новые сообщения', card: 'изменена карточка', history: 'новые записи истории' }
export const MAX_ATTEMPTS = 3
export const RETRY_MS = 3600 * 1000
export const KILL_GRACE_MS = 5000
// Если команда не отзывается даже после принудительного завершения, исполнитель не ждёт её вечно.
export const KILL_WAIT_MS = 10_000
export const MAX_FAILED_KEPT = 20
// Подстановки в аргументах команды: только числа и UUID, не данные портала (см. шапку). config.js проверяет по этому списку.
export const ARG_PLACEHOLDERS = ['requestId', 'requestNumber']
// Оболочки и интерпретаторы сценариев: данные портала в их аргументах стали бы кодом.
export const SHELL_COMMANDS = new Set(['cmd.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe', 'mshta.exe'])
// Время старта процесса, посчитанное по /proc, неточно (секунда загрузки и часы): запас при сверке со startedAt.
export const START_TOLERANCE_MS = 10_000
const ORPHAN_POLL_MS = 100

const PROXY_VARS = new Set(['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'])
// Адрес с учётными данными: `[схема://]имя[:пароль]@хост`.
const HAS_CREDENTIALS = /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#\s]*@/i

// ── Постановка: что изменилось ───────────────────────────────────────────────────────────────────────────────────────

const idsOf = (list) => new Set((Array.isArray(list) ? list : []).map((item) => item?.id))
const hasNew = (list, prevList) => {
  const known = idsOf(prevList)
  return (Array.isArray(list) ? list : []).some((item) => !known.has(item?.id))
}
const sameCard = (a, b) => {
  try { return jcs(a) === jcs(b) } catch { return false }
}

// Причины запуска ИИ по разнице пакетов: подмножество AI_REASONS в фиксированном порядке. prev — принятый пакет или null.
export function aiReasons(prev, next, ai) {
  const request = next?.request
  if (!request || !Array.isArray(ai?.statuses) || !ai.statuses.includes(request.status)) return []
  const wanted = new Set(ai.triggers ?? [])
  const out = []
  if (wanted.has('files') && hasNew(next.files, prev?.files)) out.push('files')
  if (wanted.has('messages') && hasNew(next.messages, prev?.messages)) out.push('messages')
  if (wanted.has('card') && (!prev?.request || !sameCard(prev.request, request))) out.push('card')
  if (wanted.has('history') && hasNew(next.history, prev?.history)) out.push('history')
  return out
}

const orderedUnion = (a, b) => AI_REASONS.filter((r) => (a ?? []).includes(r) || (b ?? []).includes(r))
const asIso = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null)

function normalizeError(raw) {
  if (!isPlainObject(raw)) return null
  return { at: asIso(raw.at), message: typeof raw.message === 'string' ? raw.message.slice(0, 300) : '', code: Number.isInteger(raw.code) ? raw.code : null }
}

function normalizeItem(raw, fallbackAt) {
  if (!isPlainObject(raw) || !UUID_RE.test(String(raw.requestId))) return null
  const reasons = orderedUnion(Array.isArray(raw.reasons) ? raw.reasons : [], [])
  return {
    requestId: raw.requestId,
    number: Number.isInteger(raw.number) ? raw.number : null,
    reasons: reasons.length ? reasons : ['files'],
    queuedAt: asIso(raw.queuedAt) ?? fallbackAt,
    attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? Math.min(raw.attempts, MAX_ATTEMPTS) : 0,
    nextAttemptAt: asIso(raw.nextAttemptAt),
    lastError: normalizeError(raw.lastError),
  }
}

function normalizeRunning(raw) {
  if (!isPlainObject(raw) || !UUID_RE.test(String(raw.requestId))) return null
  return {
    requestId: raw.requestId,
    pid: Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : null,
    startedAt: asIso(raw.startedAt),
    image: typeof raw.image === 'string' && raw.image ? raw.image : null,
  }
}

const publicItem = (item) => ({
  requestId: item.requestId, number: item.number, reasons: item.reasons, queuedAt: item.queuedAt,
  attempts: item.attempts, nextAttemptAt: item.nextAttemptAt, lastError: item.lastError,
})

// ── Очередь на диске ─────────────────────────────────────────────────────────────────────────────────────────────────

export function createAiQueue({ file, now = () => new Date(), fsp = fs.promises, log = null, scrub = (text) => text } = {}) {
  if (!file) throw new Error('Не указан файл очереди ИИ')
  let items = []
  let failed = []
  let running = null // команда, запущенная сейчас (или оставшаяся после гибели процесса): см. «Сироты» в шапке
  let chain = Promise.resolve(true)
  let warnedWrite = false
  let dirty = false // последняя запись на диск не удалась: в файле не то, что в памяти
  // Состояние запуска живёт только в памяти: после перезапуска запись просто ждёт своей очереди.
  const runtime = new Map() // requestId → { running: true, late: [причины, пришедшие во время запуска] }

  const serialize = () => `${JSON.stringify({ format: AI_QUEUE_FORMAT, items: items.map(publicItem), failed, running }, null, 2)}\n`

  // Записи идут по одной, в порядке вызова. Результат — true, если запись удалась; сбой не бросается: очередь вторична.
  function save() {
    const text = serialize()
    chain = chain.then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await atomicWriteFile(file, text, { fsp, mode: 0o644 })
      dirty = false
      return true
    }).catch((err) => {
      // Запись остаётся в памяти и сохранится со следующей правкой или при остановке. О сбое — один раз в журнал.
      dirty = true
      if (!warnedWrite) {
        warnedWrite = true
        log?.warn?.('ai_queue_write_failed', { message: scrub(err?.message ?? String(err)), code: err?.code ?? null })
      }
      return false
    })
    return chain
  }
  const clearRunningOf = (requestId) => {
    if (running?.requestId === requestId) running = null
  }

  return {
    file,
    get size() { return items.length },
    get items() { return items.map(publicItem) },
    get failed() { return failed.map((f) => ({ ...f })) },
    get running() { return running ? { ...running } : null },
    // Ждёт все начатые записи; true — последняя запись удалась.
    flush: () => chain,
    // Если последняя запись не удалась, пробует записать очередь ещё раз (при остановке программы). true — файл актуален.
    async retryIfDirty() {
      await chain
      if (dirty) await save()
      return !dirty
    },

    // Читает файл очереди. Нет файла — пусто; повреждённый или нечитаемый — пусто и предупреждение в журнал: очередь не должна
    // мешать запуску выгрузки (следующая успешная запись заменит файл).
    async load() {
      let data = null
      try {
        data = await readJsonFile(file, { fsp })
      } catch (err) {
        if (err instanceof CorruptFileError) log?.warn?.('ai_queue_corrupt', { file: path.basename(file) })
        else log?.warn?.('ai_queue_unreadable', { file: path.basename(file), message: scrub(err?.message ?? String(err)), code: err?.code ?? null })
      }
      const at = now().toISOString()
      items = []
      failed = []
      running = null
      if (isPlainObject(data) && data.format === AI_QUEUE_FORMAT) {
        running = normalizeRunning(data.running)
        const seen = new Set()
        for (const raw of Array.isArray(data.items) ? data.items : []) {
          const item = normalizeItem(raw, at)
          if (!item || seen.has(item.requestId)) continue
          seen.add(item.requestId)
          items.push(item)
        }
        for (const raw of Array.isArray(data.failed) ? data.failed : []) {
          const item = normalizeItem(raw, at)
          if (!item) continue
          failed.push({ ...publicItem(item), failedAt: asIso(raw.failedAt) ?? at })
        }
        failed = failed.slice(-MAX_FAILED_KEPT)
      }
      return items.length
    },

    // Постановка: одна запись на заявку, причины сливаются. Возвращает true, если запись новая.
    enqueue({ requestId, number = null, reasons }) {
      const existing = items.find((item) => item.requestId === requestId)
      if (existing) {
        existing.reasons = orderedUnion(existing.reasons, reasons)
        if (Number.isInteger(number)) existing.number = number
        const state = runtime.get(requestId)
        if (state?.running) state.late = orderedUnion(state.late, reasons)
        void save()
        return false
      }
      items.push({ requestId, number: Number.isInteger(number) ? number : null, reasons: orderedUnion(reasons, []), queuedAt: now().toISOString(), attempts: 0, nextAttemptAt: null, lastError: null })
      void save()
      return true
    },

    // Первая запись, которой пора и которая не запущена сейчас.
    next(atMs = now().getTime()) {
      return items.find((item) => !runtime.get(item.requestId)?.running && (!item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= atMs)) ?? null
    },
    // Ближайший срок повтора среди записей, которым ещё рано (мс) или null.
    nextDueAt(atMs = now().getTime()) {
      let best = null
      for (const item of items) {
        if (runtime.get(item.requestId)?.running || !item.nextAttemptAt) continue
        const due = Date.parse(item.nextAttemptAt)
        if (due > atMs && (best === null || due < best)) best = due
      }
      return best
    },

    begin(requestId) {
      runtime.set(requestId, { running: true, late: [] })
    },
    // Команда запущена: в файл очереди записывается, какой процесс и когда (для поиска сирот после гибели программы).
    setRunning(record) {
      running = normalizeRunning(record)
      void save()
    },
    // Снять отметку о запуске без решения об итоге (сирота обработан).
    clearRunning() {
      if (!running) return
      running = null
      void save()
    },
    // Запуск прерван остановкой программы: попытка не засчитывается.
    release(requestId) {
      runtime.delete(requestId)
      if (running?.requestId === requestId) {
        running = null
        void save()
      }
    },
    // Успех: запись уходит из очереди, если за время запуска не пришло новое изменение.
    succeed(requestId) {
      const state = runtime.get(requestId)
      runtime.delete(requestId)
      clearRunningOf(requestId)
      const item = items.find((i) => i.requestId === requestId)
      if (!item) {
        void save()
        return
      }
      failed = failed.filter((f) => f.requestId !== requestId)
      if (state?.late?.length) {
        item.reasons = state.late
        item.attempts = 0
        item.nextAttemptAt = null
        item.lastError = null
        item.queuedAt = now().toISOString()
      } else {
        items = items.filter((i) => i !== item)
      }
      void save()
    },
    // Ошибка запуска: повтор не раньше чем через retryMs; после maxAttempts попыток запись уходит в `failed`.
    // Возвращает { gaveUp, attempts, nextAttemptAt }.
    // Если пока команда работала, пришли новые причины, это новая работа: попытки сбрасываются, заявка остаётся в очереди и не
    // попадает в `failed` (иначе изменение, о котором ИИ не знает, потерялось бы).
    fail(requestId, error, { retryMs = RETRY_MS, maxAttempts = MAX_ATTEMPTS } = {}) {
      const state = runtime.get(requestId)
      runtime.delete(requestId)
      clearRunningOf(requestId)
      const item = items.find((i) => i.requestId === requestId)
      if (!item) {
        void save()
        return { gaveUp: false, attempts: 0, nextAttemptAt: null }
      }
      const at = now()
      item.attempts += 1
      item.lastError = { at: at.toISOString(), message: String(error.message ?? '').slice(0, 300), code: Number.isInteger(error.code) ? error.code : null }
      let result
      if (state?.late?.length) {
        item.reasons = orderedUnion(item.reasons, state.late)
        item.attempts = 0
        item.nextAttemptAt = null
        result = { gaveUp: false, attempts: 0, nextAttemptAt: null, reset: true }
      } else if (item.attempts >= maxAttempts) {
        items = items.filter((i) => i !== item)
        failed = [...failed.filter((f) => f.requestId !== requestId), { ...publicItem(item), failedAt: at.toISOString() }].slice(-MAX_FAILED_KEPT)
        result = { gaveUp: true, attempts: item.attempts, nextAttemptAt: null }
      } else {
        item.nextAttemptAt = new Date(at.getTime() + retryMs).toISOString()
        result = { gaveUp: false, attempts: item.attempts, nextAttemptAt: item.nextAttemptAt }
      }
      void save()
      return result
    },
  }
}

// ── Окружение и аргументы команды ────────────────────────────────────────────────────────────────────────────────────

// Окружение команды: окружение процесса без OSP_* (программа может получить ключ только из них), без прокси-переменных
// с учётными данными и без любых значений, содержащих ключ; плюс переменные заявки.
export function aiEnvironment(parentEnv, { secrets = [], extra = {} } = {}) {
  const out = {}
  const known = secrets.filter(Boolean)
  for (const [name, value] of Object.entries(parentEnv ?? {})) {
    if (typeof value !== 'string') continue
    const upper = name.toUpperCase()
    if (upper.startsWith('OSP_')) continue
    if (PROXY_VARS.has(upper) && HAS_CREDENTIALS.test(value.trim())) continue
    if (known.some((secret) => value.includes(secret))) continue
    out[name] = value
  }
  return { ...out, ...extra }
}

// Подстановки в аргументах: только {requestId} (UUID) и {requestNumber} (целое). Остальные фигурные скобки остаются как есть
// (config.js отвергает прочие подстановки ещё при чтении настроек).
export const substituteArgs = (args, vars) => args.map((arg) => arg.replace(new RegExp(`\\{(${ARG_PLACEHOLDERS.join('|')})\\}`, 'g'), (_, name) => vars[name]))

// ── Завершение дерева процессов ──────────────────────────────────────────────────────────────────────────────────────

// Windows: `taskkill /pid <pid> /T /F` (абсолютный путь из %SystemRoot%: имя без пути Windows ищет сначала в текущей папке).
// Прочие системы: команда запущена лидером своей группы (detached), поэтому SIGTERM уходит всей группе, а по окончании
// ожидания (или после выхода лидера) — SIGKILL, чтобы не осталось внуков. kill подменяется в тестах.
export async function terminateTree(child, closed, {
  platform = process.platform, spawn = nodeSpawn, env = process.env, kill = process.kill.bind(process),
  graceMs = KILL_GRACE_MS, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const pid = child?.pid
  if (!Number.isInteger(pid) || pid <= 1) {
    try { child?.kill?.() } catch { /* процесса уже нет */ }
    return
  }
  if (platform === 'win32') {
    const exe = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    await new Promise((resolve) => {
      let killer
      try {
        killer = spawn(exe, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } catch {
        resolve()
        return
      }
      killer.on('error', resolve)
      killer.on('close', resolve)
    })
    try { child.kill() } catch { /* уже завершён */ }
    return
  }
  const signalGroup = (signal) => {
    try {
      kill(-pid, signal)
    } catch {
      try { child.kill(signal) } catch { /* уже завершён */ }
    }
  }
  signalGroup('SIGTERM')
  let timer
  await Promise.race([closed, new Promise((resolve) => { timer = setTimer(resolve, graceMs) })])
  clearTimer(timer)
  signalGroup('SIGKILL')
}

// ── Поиск процессов-сирот ────────────────────────────────────────────────────────────────────────────────────────────

// Неизменный сценарий PowerShell (как в secret.js: без данных в тексте сценария); номер процесса идёт через stdin.
// Ответ — JSON { path, start } или пустой вывод, если процесса нет.
export const INSPECT_SCRIPT = "$ErrorActionPreference='Stop';$id=[int]([Console]::In.ReadToEnd().Trim());$p=Get-Process -Id $id -ErrorAction SilentlyContinue;if($p){[Console]::Out.Write((@{path=[string]$p.Path;start=$p.StartTime.ToUniversalTime().ToString('o')}|ConvertTo-Json -Compress))}"

function runInspectScript(pid, { spawn, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(powerShellPath(env), powerShellArgs(INSPECT_SCRIPT), { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    } catch (err) {
      reject(err)
      return
    }
    let out = ''
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* уже завершён */ }
      finish(reject, new Error('PowerShell не ответил вовремя'))
    }, timeoutMs)
    child.stdout?.setEncoding?.('utf8')
    child.stdout?.on?.('data', (chunk) => { out += chunk })
    child.on('error', (err) => finish(reject, err))
    child.on('close', (code) => (code === 0 ? finish(resolve, out.trim()) : finish(reject, new Error(`PowerShell завершился с кодом ${code}`))))
    child.stdin?.on?.('error', () => { /* ошибка записи придёт как код завершения */ })
    child.stdin?.end?.(String(pid))
  })
}

// Что за процесс с этим номером: { alive: false } или { alive: true, image, startedAtMs } (image и startedAtMs — null, если узнать
// нельзя). Linux — /proc; Windows — Get-Process через PowerShell; прочие системы — только «жив ли» (образ неизвестен, процесс не
// считается проверенным). Ошибку бросает, если проверка не удалась (тогда процесс не трогается).
export async function inspectProcess(pid, { platform = process.platform, spawn = nodeSpawn, env = process.env, fsp = fs.promises, timeoutMs = 15_000 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return { alive: false }
  if (platform === 'linux') {
    let stat
    try {
      stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ESRCH') return { alive: false }
      throw err
    }
    // Поля после «(имя)»: состояние — первое, время старта в тактах от загрузки системы — двадцатое (stat(5), поле 22).
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (fields[0] === 'Z' || fields[0] === 'X') return { alive: false }
    let image = null
    try { image = await fsp.readlink(`/proc/${pid}/exe`) } catch { /* чужой процесс: образ недоступен */ }
    let startedAtMs = null
    try {
      const boot = /^btime (\d+)$/m.exec(await fsp.readFile('/proc/stat', 'utf8'))
      const ticks = Number(fields[19])
      // 100 тактов в секунду (USER_HZ) — значение Linux на всех распространённых платформах.
      if (boot && Number.isFinite(ticks)) startedAtMs = Number(boot[1]) * 1000 + ticks * 10
    } catch { /* время старта неизвестно */ }
    return { alive: true, image: image?.replace(/ \(deleted\)$/, '') ?? null, startedAtMs }
  }
  if (platform === 'win32') {
    const text = await runInspectScript(pid, { spawn, env, timeoutMs })
    if (!text) return { alive: false }
    const info = JSON.parse(text)
    const startedAtMs = Date.parse(info.start)
    return { alive: true, image: info.path || null, startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null }
  }
  try {
    process.kill(pid, 0)
  } catch (err) {
    if (err?.code === 'ESRCH') return { alive: false }
  }
  return { alive: true, image: null, startedAtMs: null }
}

// ── Исполнитель ──────────────────────────────────────────────────────────────────────────────────────────────────────

const describeExit = ({ code, signal }) => (signal ? `команда завершена сигналом ${signal}` : `код выхода ${code}`)
const formatDuration = (ms) => (ms >= 60_000 ? `${Math.round(ms / 6000) / 10} мин` : `${Math.max(1, Math.round(ms / 1000))} с`)

export function createAiRunner({
  queue, ai, root, readLayout, log, now = () => new Date(), spawn = nodeSpawn, env = process.env, platform = process.platform,
  secrets = () => [], fsp = fs.promises, setTimer = setTimeout, clearTimer = clearTimeout, kill = process.kill.bind(process),
  timeoutMs = ai.timeoutMin * 60_000, retryMs = RETRY_MS, graceMs = KILL_GRACE_MS, killWaitMs = KILL_WAIT_MS, maxAttempts = MAX_ATTEMPTS,
  terminate = null, onChange = () => {}, lastRun: initialLastRun = null, inspect = null,
} = {}) {
  const { scrubText } = createScrubber(secrets)
  const stop = terminate ?? ((child, closed) => terminateTree(child, closed, { platform, spawn, env, kill, graceMs, setTimer, clearTimer }))
  const look = inspect ?? ((pid) => inspectProcess(pid, { platform, spawn, env, fsp }))
  let stopped = false
  let busy = false // true от «толчка» до пустого результата выбора: не даёт потерять пробуждение
  let loop = Promise.resolve()
  let current = null // { item, startedAt, interrupted, abort }
  let wake = null
  let lastRun = isPlainObject(initialLastRun) ? initialLastRun : null // последний запуск до перезапуска программы: из status.json

  // Состояние для status.json и команды status.
  function snapshot() {
    const nowMs = now().getTime()
    const waiting = queue.items.filter((item) => item.nextAttemptAt && Date.parse(item.nextAttemptAt) > nowMs)
    const due = queue.nextDueAt(nowMs)
    return {
      configured: Boolean(ai.command),
      command: ai.command ?? null,
      queue: queue.size,
      retrying: waiting.length,
      nextAttemptAt: due === null ? null : new Date(due).toISOString(),
      current: current ? { requestId: current.item.requestId, number: current.item.number, startedAt: current.startedAt } : null,
      lastRun,
      failed: queue.failed.map((f) => ({ requestId: f.requestId, number: f.number, failedAt: f.failedAt, attempts: f.attempts, error: f.lastError?.message ?? '' })),
    }
  }
  const publish = () => {
    try { onChange(snapshot()) } catch { /* статус вторичен */ }
  }

  // Где лежит папка заявки: из раскладки буфера. Нет папки или её удалили — ошибка попытки.
  async function locate(item) {
    const layout = await readLayout(item.requestId)
    if (!layout?.folder) throw new Error('папка заявки в буфере не определена')
    const requestDir = path.join(root, ...layout.folder.split('/'))
    const st = await fsp.stat(requestDir).catch(() => null)
    if (!st?.isDirectory()) throw new Error('папка заявки не найдена на диске')
    const resultDir = path.join(requestDir, AI_DIR)
    await fsp.mkdir(resultDir, { recursive: true })
    return { requestDir, resultDir }
  }

  // Один запуск команды. Возвращает { ok } | { ok:false, error, code? } | { interrupted:true }.
  function execute(item, target) {
    return new Promise((resolve) => {
      const vars = { requestId: item.requestId, requestNumber: item.number === null ? '' : String(item.number) }
      const childEnv = aiEnvironment(env, {
        secrets: secrets(),
        extra: { OSP_REQUEST_ID: vars.requestId, OSP_REQUEST_NUMBER: vars.requestNumber, OSP_REQUEST_DIR: target.requestDir, OSP_RESULT_DIR: target.resultDir },
      })
      let child
      try {
        child = spawn(ai.command, substituteArgs(ai.args ?? [], vars), {
          cwd: target.requestDir, env: childEnv, shell: false, windowsHide: true, stdio: 'ignore', detached: platform !== 'win32',
        })
      } catch (err) {
        resolve({ ok: false, error: `не удалось запустить команду: ${scrubText(err?.code ?? err?.message ?? err)}` })
        return
      }
      // Запись о запуске сразу после старта: если программа погибнет, следующий `run` найдёт и завершит команду (recover).
      queue.setRunning({ requestId: item.requestId, pid: child.pid, startedAt: now().toISOString(), image: ai.command })
      let done = false
      let timedOut = false
      let timer = null
      let guard = null
      let closeIt = () => {}
      const closed = new Promise((res) => { closeIt = res })
      const finish = (result) => {
        if (done) return
        done = true
        clearTimer(timer)
        clearTimer(guard)
        closeIt()
        resolve(result)
      }
      // Завершить дерево и дождаться выхода; если команда не отзывается, не ждать вечно.
      const killTree = (result) => {
        void Promise.resolve(stop(child, closed)).catch(() => {}).then(() => {
          if (done) return
          guard = setTimer(() => {
            log.error('ai_unkillable', { requestId: item.requestId, number: item.number })
            finish(result)
          }, killWaitMs)
        })
      }
      current.abort = () => {
        current.interrupted = true
        killTree({ interrupted: true })
      }
      child.on('error', (err) => finish({ ok: false, error: `не удалось запустить команду: ${scrubText(err?.code ?? err?.message ?? err)}` }))
      child.on('close', (code, signal) => {
        if (current.interrupted) finish({ interrupted: true })
        else if (timedOut) finish({ ok: false, error: `таймаут ${formatDuration(timeoutMs)}: команда остановлена`, timedOut: true })
        else if (code === 0) finish({ ok: true })
        else finish({ ok: false, error: describeExit({ code, signal }), code: Number.isInteger(code) ? code : null })
      })
      timer = setTimer(() => {
        timedOut = true
        killTree({ ok: false, error: 'таймаут: команду не удалось остановить', timedOut: true })
      }, Math.min(timeoutMs, MAX_TIMER_MS))
    })
  }

  async function runOne(item) {
    queue.begin(item.requestId)
    const startedAt = now()
    current = { item, startedAt: startedAt.toISOString(), interrupted: false, abort: () => { current.interrupted = true } }
    publish()
    log.info('ai_start', { requestId: item.requestId, number: item.number, reasons: item.reasons, attempt: item.attempts + 1 })
    let outcome
    try {
      const target = await locate(item)
      outcome = current.interrupted ? { interrupted: true } : await execute(item, target)
    } catch (err) {
      outcome = { ok: false, error: scrubText(err?.message ?? String(err)) }
    }
    const finishedAt = now()
    const durationMs = finishedAt - startedAt
    if (outcome.interrupted) {
      queue.release(item.requestId)
      log.info('ai_interrupted', { requestId: item.requestId, number: item.number })
    } else if (outcome.ok) {
      queue.succeed(item.requestId)
      lastRun = { requestId: item.requestId, number: item.number, finishedAt: finishedAt.toISOString(), ok: true, durationMs, error: null }
      log.info('ai_done', { requestId: item.requestId, number: item.number, durationMs })
    } else {
      const result = queue.fail(item.requestId, { message: outcome.error, code: outcome.code }, { retryMs, maxAttempts })
      lastRun = { requestId: item.requestId, number: item.number, finishedAt: finishedAt.toISOString(), ok: false, durationMs, error: outcome.error }
      if (result.gaveUp) log.error('ai_gave_up', { requestId: item.requestId, number: item.number, attempts: result.attempts, message: outcome.error })
      else log.warn('ai_attempt_failed', { requestId: item.requestId, number: item.number, attempts: result.attempts, nextAttemptAt: result.nextAttemptAt, message: outcome.error })
    }
    current = null
    publish()
  }

  function scheduleWake() {
    clearTimer(wake)
    wake = null
    if (stopped) return
    const due = queue.nextDueAt()
    if (due === null) return
    wake = setTimer(() => { wake = null; kick() }, Math.min(Math.max(due - now().getTime(), 0), MAX_TIMER_MS))
    wake?.unref?.()
  }

  async function drain() {
    for (;;) {
      if (stopped || !ai.command) break
      const item = queue.next()
      if (!item) break
      await runOne(item)
    }
    busy = false
    scheduleWake()
  }

  // Одинаков ли образ процесса с записанным: Windows — без учёта регистра, прочие — по реальному пути.
  async function sameImage(recorded, actual) {
    if (!recorded || !actual) return false
    if (platform === 'win32') return path.win32.normalize(recorded).toLowerCase() === path.win32.normalize(actual).toLowerCase()
    const real = (p) => fsp.realpath(p).catch(() => p)
    return (await real(recorded)) === (await real(actual))
  }

  // Можно ли завершать записанный процесс: жив, тот же образ и начат не позже startedAt (номер процесса мог достаться чужому).
  async function judgeOrphan(record) {
    if (!record.pid) return { action: 'none', reason: 'pid-unknown' }
    let proc
    try {
      proc = await look(record.pid)
    } catch (err) {
      return { action: 'skip', reason: 'unverified', detail: scrubText(err?.message ?? String(err)) }
    }
    if (!proc.alive) return { action: 'none', reason: 'gone' }
    if (!proc.image || !Number.isFinite(proc.startedAtMs)) return { action: 'skip', reason: 'unverified' }
    if (!(await sameImage(record.image, proc.image))) return { action: 'skip', reason: 'other-image' }
    const startedAt = Date.parse(record.startedAt)
    if (!Number.isFinite(startedAt) || proc.startedAtMs > startedAt + START_TOLERANCE_MS) return { action: 'skip', reason: 'other-start' }
    return { action: 'kill' }
  }

  // Ждёт, пока процесс исчезнет; true — исчез.
  async function waitGone(pid) {
    const deadline = Date.now() + graceMs + killWaitMs
    for (;;) {
      const proc = await look(pid).catch(() => ({ alive: true }))
      if (!proc.alive) return true
      if (Date.now() > deadline) return false
      await new Promise((resolve) => { setTimer(resolve, ORPHAN_POLL_MS) })
    }
  }

  // Команда, оставшаяся от погибшего процесса программы (запись `running` в очереди): завершить её дерево, прежде чем что-либо
  // запускать, и засчитать прерванный запуск как попытку. Вызывается один раз при старте `run`. Возвращает итог или null.
  async function recover() {
    const record = queue.running
    if (!record) return null
    const verdict = await judgeOrphan(record)
    const fields = { requestId: record.requestId, pid: record.pid, reason: verdict.reason ?? null }
    if (verdict.action === 'kill') {
      const closed = waitGone(record.pid)
      await Promise.resolve(stop({ pid: record.pid, kill: (signal) => process.kill(record.pid, signal) }, closed)).catch(() => {})
      if (await closed) log.warn('ai_orphan_killed', fields)
      else log.error('ai_orphan_unkillable', fields)
    } else if (verdict.action === 'skip') {
      log.warn('ai_orphan_not_stopped', { ...fields, message: verdict.detail ?? 'процесс не удалось проверить или это другой процесс: не завершается' })
    } else {
      log.info('ai_orphan_gone', fields)
    }
    // Попытка засчитывается; сначала снимается отметка, затем запись очереди получает ошибку и срок повтора (не раньше чем через час).
    queue.clearRunning()
    const failedAttempt = queue.fail(record.requestId, { message: 'запуск прерван: программа остановилась, не дождавшись завершения команды' }, { retryMs, maxAttempts })
    if (failedAttempt.gaveUp) log.error('ai_gave_up', { requestId: record.requestId, attempts: failedAttempt.attempts, message: 'запуск прерван: программа остановилась, не дождавшись завершения команды' })
    publish()
    return { requestId: record.requestId, action: verdict.action, reason: verdict.reason ?? null, gaveUp: failedAttempt.gaveUp }
  }

  // Сообщить, что очередь пополнилась или пора проверить сроки. Не ждёт команду.
  function kick() {
    if (stopped || busy || !ai.command) return
    busy = true
    loop = drain().catch((err) => {
      busy = false
      log.error('ai_loop_crashed', { message: scrubText(err?.message ?? String(err)) })
    })
  }

  return {
    kick,
    recover,
    publish,
    snapshot,
    // Ждёт, пока исполнитель отработает всё, что сейчас можно (для тестов и остановки).
    idle: () => loop,
    // Остановка программы: текущая команда завершается, попытка не засчитывается, очередь сохраняется.
    async stop() {
      stopped = true
      clearTimer(wake)
      wake = null
      if (current) current.abort()
      await loop
      await queue.flush()
      // Последняя запись очереди не удалась (диск был недоступен): при остановке пробуем ещё раз, иначе постановка потеряется.
      if (!(await queue.retryIfDirty())) log.error('ai_queue_not_saved', { items: queue.size })
      publish()
    },
  }
}

// ── Служба: очередь + исполнитель + постановка из apply ──────────────────────────────────────────────────────────────

export function createAiService({
  dir, config, buffer, log, now = () => new Date(), secrets = () => [], fsp = fs.promises, run = false, onChange = () => {}, ...runnerDeps
} = {}) {
  const ai = config.ai
  const { scrubText } = createScrubber(secrets)
  const queue = createAiQueue({ file: path.join(dir, AI_QUEUE_FILE), now, fsp, log, scrub: scrubText })
  const runner = createAiRunner({
    queue, ai, root: config.root, readLayout: (id) => buffer.readLayout('request', id), log, now, secrets, fsp, onChange, ...runnerDeps,
  })

  // Вызывается после apply заявки. Не бросает: очередь не должна мешать приёму пакета.
  async function onApplied({ kind, prev, next, ctx }) {
    if (kind !== 'request' || ctx?.initial === true || (ctx?.reason !== 'new' && ctx?.reason !== 'changed')) return
    let reasons
    try {
      reasons = aiReasons(prev?.package ?? null, next?.package, ai)
    } catch (err) {
      log.warn('ai_reasons_failed', { message: scrubText(err?.message ?? String(err)) })
      return
    }
    if (!reasons.length) return
    const request = next.package.request
    const fresh = queue.enqueue({ requestId: request.id, number: request.number, reasons })
    log.info('ai_queued', { requestId: request.id, number: request.number, reasons, fresh, queue: queue.size })
    runner.publish()
    // Пакет принимается после apply: постановка должна быть на диске до этого, иначе при сбое между принятием и записью очереди
    // изменение осталось бы без проверки ИИ (следующий цикл увидит пакет уже принятым).
    if (!(await queue.flush())) log.warn('ai_enqueue_not_persisted', { requestId: request.id, number: request.number })
  }

  return {
    queue,
    runner,
    onApplied,
    async load() {
      const count = await queue.load()
      if (count) log.info('ai_queue_loaded', { items: count })
      // Команда — оболочка или интерпретатор сценариев: данные портала в аргументы не подставляются (config.js), но человеку стоит знать.
      const name = ai.command ? path.win32.basename(ai.command).toLowerCase() : null
      if (name && (SHELL_COMMANDS.has(name) || SHELL_COMMANDS.has(`${name}.exe`))) {
        log.warn('ai_command_is_shell', { command: name, message: 'ai.command — оболочка или интерпретатор сценариев: не передавайте ей в аргументах данные портала и не давайте ей лишних прав' })
      }
      runner.publish()
      return count
    },
    // apply, который после своей работы ставит заявку в очередь ИИ. Отсутствующий apply заменяется пустым.
    wrapApply(apply) {
      const inner = apply ?? (async () => undefined)
      return async (args) => {
        const out = await inner(args)
        await onApplied(args).catch((err) => log.warn('ai_enqueue_failed', { message: scrubText(err?.message ?? String(err)) }))
        return out
      }
    },
    // Команда, оставшаяся от погибшего процесса, завершается до первого запуска (только в `run`).
    recover: () => (run ? runner.recover() : Promise.resolve(null)),
    kick: () => { if (run) runner.kick() },
    stop: () => runner.stop(),
  }
}
