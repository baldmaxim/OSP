// Ход импорта выгрузки «Контур.Фокус» (реестр «Мои контрагенты» или карточка компании): выбор файла → отпечаток → отправка → очередь → обработка → итог. Без React: окно
// (FocusImportDialog) подписывается на состояние; вызовы сервера, хранилище, часы и учётка приходят снаружи — модуль проверяется
// без браузера (tests/tender/counterparty-focus-import-flow.test.mjs).
//
// Привязка к сессии: при выборе файла запоминаются учётка (UUID сотрудника) и отметка сессии (значение cookie CSRF). Каждое
// продолжение — после вычисления отпечатка, перед отправкой, после ответа сервера — сверяет их с текущими; расхождение
// останавливает операцию (в сеть ничего не уходит, ответ не показывается). Задание, уже принятое сервером, остаётся у владельца:
// его вернёт восстановление попыток при следующем открытии окна под той же учёткой.
//
// Попытки (sessionStorage, в пределах учётки): до POST — ключ повтора, отпечаток, имя, дата и время первой отправки; после
// ответа — jobId; отказ сервера до создания задания — refusedCode. Ответ потерян → поиск задания по ключу (он работает и при паузе
// приёма). Закрытие окна (stop) гасит опрос; открытие (start) восстанавливает незавершённые попытки: с jobId — опрос, с отказом —
// «не принято» без поиска, остальные — поиск по ключу. «Убрать» у операции без jobId забывает попытку. Окончательный итог опрос
// останавливает. Хранилище попыток одно на учётку в пределах хода: его запасная память держит ключ, если sessionStorage недоступен.
import { FOCUS_ERROR_TEXT } from '../../../api/counterpartyFocusClient.js'
import {
  MAX_FILE_BYTES, SESSION_403_CODES, SKIPS_PAGE, backoffDelay, classifyUploadError, createAttemptStore, dateFromFileName, fileNameProblem, fingerprintOf,
  moscowToday, normalizeFileName, pollDelay, reportDateProblem, sha256Hex, skipsPage,
} from './focusImportModel.js'

export const STOP_TEXT = 'Учётная запись или сессия изменилась: операция остановлена, ответ сервера не показан. Войдите заново и выберите файл ещё раз.'
export const SESSION_ENDED_TEXT = 'Сессия завершилась. Войдите снова: незавершённые загрузки продолжатся при следующем открытии окна.'
export const UNKNOWN_TEXT = 'Исход неизвестен: связь оборвалась, и неясно, принял ли сервер файл. Идёт поиск принятого задания по ключу повтора.'
export const NOT_FOUND_TEXT = 'Сервер не нашёл задание с этим ключом: файл, вероятно, не дошёл. Отправьте его снова — повтор тем же ключом не создаст дубликат.'
export const GONE_TEXT = 'Результат больше не хранится на сервере: срок хранения итога (30 суток) истёк или задание недоступно. Выберите файл ещё раз, если нужно повторить загрузку.'
export const NO_FILE_TEXT = 'Файл после закрытия окна или перезагрузки страницы не сохранён: выберите тот же файл и ту же дату ещё раз — повтор использует прежний ключ.'
export const REFUSED_RESTORED_TEXT = 'Сервер не принял файл, задание не создано. Файл после закрытия окна или перезагрузки страницы не сохранён: выберите тот же файл и ту же дату ещё раз, чтобы отправить его снова, или уберите запись.'
export const DISABLED_TEXT = 'Приём файлов Контур.Фокуса сейчас выключен администратором: файл не принят, задание не создано. Попробуйте позже.'
export const ABORTED_TEXT = 'Передача прервана: неясно, успел ли сервер принять файл. Проверьте ещё раз чуть позже или отправьте файл снова — повтор тем же ключом дубликата не создаст.'

// Текст остановки по отказу сессии: известный код — его текст (СУ-10, защита запроса, отключённая учётка…), иначе общий.
function sessionText(error) {
  if (error.status === 403 && !SESSION_403_CODES.has(error.code)) return 'Недостаточно прав для работы с загрузкой.'
  return error.code && FOCUS_ERROR_TEXT[error.code] ? error.message : SESSION_ENDED_TEXT
}

const BUSY = new Set(['checking', 'sending'])
const SETTLED = new Set(['succeeded', 'failed', 'gone', 'stopped', 'rejected', 'invalid'])
const STATUS_TEXT = { 413: 'Файл больше допустимого размера (25 МиБ)', 415: 'Нужен файл XLSX' }

export const isBusyPhase = (phase) => BUSY.has(phase)
export const isSettledPhase = (phase) => SETTLED.has(phase)

/**
 * @param {object} deps
 * @param {{uploadImport: Function, getImport: Function, findImport: Function}} deps.client адаптер src/api/counterpartyFocus.js
 * @param {{getItem: Function, setItem: Function} | null} [deps.storage] sessionStorage
 * @param {() => {userId: string | null, csrf: string | null}} deps.getSession учётка и отметка сессии «сейчас» (читаются при каждой проверке)
 * @param {() => number} [deps.now]
 * @param {() => string} [deps.uuid]
 * @param {SubtleCrypto} [deps.subtle]
 * @param {(fn: () => void, ms: number) => unknown} [deps.schedule]
 * @param {(handle: unknown) => void} [deps.cancel]
 * @param {() => void} [deps.onApplied] итог с обновлениями: открытая вкладка перечитает отчёт
 * @param {((bytes: ArrayBuffer, file: File) => Promise<string | null> | string | null) | null} [deps.precheck] проверка содержимого файла до отправки (окно
 *   «Обновить из файла Фокуса» в карточке: файл должен быть о той же компании). → текст отказа или null; отказ — операция «не принят», в сеть ничего не уходит.
 *   Исключение при проверке — «Не удалось прочитать файл».
 */
export function createImportFlow({
  client, storage = null, getSession, now = Date.now, uuid, subtle, schedule = (fn, ms) => setTimeout(fn, ms), cancel = (handle) => clearTimeout(handle), onApplied = () => {},
  precheck = null,
}) {
  let ops = []
  let seq = 0
  let running = false
  let notice = null
  let snapshot = { ops: [], notice: null }
  const listeners = new Set()

  const sessionNow = () => {
    const session = getSession() || {}
    return { userId: session.userId ?? null, csrf: session.csrf ?? null }
  }
  const sameSession = (op) => {
    const session = sessionNow()
    return session.userId === op.userId && session.csrf === op.csrf
  }
  // Одно хранилище попыток на учётку: у экземпляров своя запасная память, поэтому новый экземпляр на каждый вызов её теряет.
  const stores = new Map()
  const storeFor = (userId) => {
    const owner = String(userId ?? '')
    if (!stores.has(owner)) stores.set(owner, createAttemptStore({ storage, userId, now, uuid }))
    return stores.get(owner)
  }
  const storeOf = (op) => storeFor(op.userId)

  const view = (op) => ({
    id: op.id, phase: op.phase, message: op.message, notice: op.notice, fileName: op.fileName, fileSize: op.fileSize, reportDate: op.reportDate,
    nameDate: op.nameDate, hasFile: !!op.file, jobId: op.jobId, job: op.job, skips: op.skips, finding: op.finding, restored: op.restored, repeated: op.repeated,
    dateProblem: op.phase === 'ready' || op.phase === 'refused' || op.phase === 'unknown' ? reportDateProblem(op.reportDate, moscowToday(now())) : null,
    errorCode: op.job?.errorCode ?? null,
  })
  const emit = () => {
    snapshot = { ops: ops.map(view), notice }
    for (const listener of [...listeners]) listener()
  }

  const newOp = (init) => ({
    id: `op-${++seq}`, phase: 'checking', message: '', notice: '', file: null, fileName: '', fileSize: 0, reportDate: '', nameDate: false,
    fileHash: null, fingerprint: null, key: null, jobId: null, job: null, skips: { items: [], nextAfter: null, total: 0, loading: false, error: '' },
    finding: false, restored: false, repeated: false, applied: false, posted: false, notFound: false, userId: null, csrf: null, run: 0, ctl: null, timer: null, pollCount: 0, failures: 0, ...init,
  })

  const clearTimer = (op) => { if (op.timer != null) { cancel(op.timer); op.timer = null } }
  const abort = (op) => { op.ctl?.abort(); op.ctl = null }
  // Остановить продолжения операции (поколение run сменилось — запоздавшие ответы выбрасываются).
  const settle = (op) => { op.run += 1; abort(op); clearTimer(op); op.finding = false }
  const halt = (op, text) => { settle(op); op.phase = 'stopped'; op.message = text; op.notice = ''; emit() }

  // Продолжение операции допустимо, если окно открыто, операция в списке, поколение то же и сессия не сменилась.
  const alive = (op, run) => {
    if (!running || !ops.includes(op) || op.run !== run) return false
    if (!sameSession(op)) { halt(op, STOP_TEXT); return false }
    return true
  }
  const present = (op, run) => running && ops.includes(op) && op.run === run

  // ── Опрос задания ───────────────────────────────────────────────────────────────────────────────────
  function track(op, run, delay) {
    clearTimer(op)
    op.timer = schedule(() => { op.timer = null; poll(op, run) }, delay)
  }

  async function poll(op, run) {
    if (!alive(op, run)) return
    const ctl = new AbortController()
    op.ctl = ctl
    let job
    try {
      job = await client.getImport(op.jobId, { skipsLimit: SKIPS_PAGE, signal: ctl.signal })
    } catch (error) {
      if (error?.name === 'AbortError' || !alive(op, run)) return
      pollFailure(op, run, error)
      return
    }
    if (!alive(op, run)) return
    op.failures = 0
    op.notice = ''
    applyJob(op, run, job)
  }

  function pollFailure(op, run, error) {
    if (error.status === 404 && error.code === 'OSP_NOT_FOUND') {
      storeOf(op).update(op.fingerprint, { finished: 'gone' })
      settle(op)
      op.phase = 'gone'
      op.message = GONE_TEXT
      op.notice = ''
      emit()
      return
    }
    if ((error.status === 401 && !error.idle) || error.status === 403) {
      halt(op, sessionText(error))
      return
    }
    op.failures += 1
    op.notice = error.idle ? 'Вкладка простаивала: продолжим, как только вы вернётесь к работе.' : 'Нет связи с сервером или он занят: проверим ход загрузки ещё раз.'
    emit()
    track(op, run, backoffDelay(op.failures, error.retryAfter))
  }

  function applyJob(op, run, job) {
    op.job = job
    if (job.status === 'queued' || job.status === 'running') {
      op.phase = job.status
      op.message = ''
      op.pollCount += 1
      emit()
      track(op, run, pollDelay(op.pollCount))
      return
    }
    if (job.status === 'succeeded' || job.status === 'failed') {
      const page = skipsPage(job)
      op.skips = { items: page.items, nextAfter: page.nextAfter, total: page.total, loading: false, error: '' }
      op.phase = job.status
      op.message = ''
      storeOf(op).update(op.fingerprint, { finished: job.status })
      settle(op)
      emit()
      if (job.status === 'succeeded' && (Number(job.result?.updated) > 0 || Number(job.result?.detailsUpdated) > 0) && !op.applied) {
        op.applied = true
        onApplied()
      }
      return
    }
    // Состояние, которого нет в контракте: считаем ход продолжающимся.
    op.failures += 1
    track(op, run, backoffDelay(op.failures))
  }

  async function loadMoreSkips(id) {
    const op = ops.find((o) => o.id === id)
    if (!op || op.phase !== 'succeeded' || op.skips.nextAfter == null || op.skips.loading || !running || !sameSession(op)) return
    op.skips = { ...op.skips, loading: true, error: '' }
    emit()
    const run = op.run
    try {
      const job = await client.getImport(op.jobId, { skipsAfter: op.skips.nextAfter, skipsLimit: SKIPS_PAGE })
      if (!running || !ops.includes(op) || op.run !== run || !sameSession(op)) return
      const page = skipsPage(job)
      op.skips = { items: [...op.skips.items, ...page.items], nextAfter: page.nextAfter, total: page.total || op.skips.total, loading: false, error: '' }
    } catch (error) {
      if (!running || !ops.includes(op) || !sameSession(op)) return
      op.skips = { ...op.skips, loading: false, error: error?.message || 'Не удалось загрузить следующую страницу причин' }
    }
    emit()
  }

  // ── Поиск принятого задания по ключу ───────────────────────────────────────────────────────────────
  async function find(op, run) {
    if (!alive(op, run)) return
    abort(op)
    const ctl = new AbortController()
    op.ctl = ctl
    op.phase = 'unknown'
    op.finding = true
    op.message = UNKNOWN_TEXT
    emit()
    let found
    try {
      found = await client.findImport(op.key, { signal: ctl.signal })
    } catch (error) {
      if (error?.name === 'AbortError' || !alive(op, run)) return
      op.finding = false
      op.message = `Не удалось проверить, принят ли файл: ${error.message}. Проверьте ещё раз.`
      emit()
      return
    }
    if (!alive(op, run)) return
    op.finding = false
    op.notFound = false
    if (found?.jobId) {
      op.jobId = found.jobId
      op.pollCount = 0
      storeOf(op).update(op.fingerprint, { jobId: found.jobId })
      op.phase = 'queued'
      op.message = ''
      emit()
      track(op, run, 0)
      return
    }
    op.notFound = true
    op.message = op.file ? NOT_FOUND_TEXT : `${NOT_FOUND_TEXT.split(' Отправьте')[0]} ${NO_FILE_TEXT}`
    emit()
  }

  // ── Отправка ───────────────────────────────────────────────────────────────────────────────────────
  async function post(op, run) {
    abort(op)
    const ctl = new AbortController()
    op.ctl = ctl
    op.posted = true
    let answer
    try {
      answer = await client.uploadImport(op.file, {
        fileName: op.fileName, reportDate: op.reportDate, idempotencyKey: op.key, expectedUserId: op.userId, signal: ctl.signal,
      })
    } catch (error) {
      if (error?.name === 'AbortError' || !alive(op, run)) return
      await uploadFailed(op, run, error)
      return
    }
    // Принятый сервером ID записывается владельцу попытки, даже если окно уже не показывает ответ.
    if (present(op, run) && answer?.jobId) storeOf(op).update(op.fingerprint, { jobId: answer.jobId })
    if (!alive(op, run)) return
    op.jobId = answer.jobId
    op.repeated = answer.repeated === true
    op.pollCount = 0
    op.phase = answer.status === 'running' ? 'running' : 'queued'
    op.message = ''
    emit()
    track(op, run, answer.status === 'succeeded' || answer.status === 'failed' ? 0 : pollDelay(0))
  }

  async function uploadFailed(op, run, error) {
    const kind = classifyUploadError(error)
    if (kind === 'session') {
      halt(op, sessionText(error))
      return
    }
    if (kind === 'uncertain') {
      await find(op, run)
      return
    }
    if (kind === 'refused') {
      op.phase = 'refused'
      if (error.code === 'OSP_IMPORT_DISABLED') {
        // Приём выключен выкладкой — решение администратора, а не временный сбой: паузы для повтора нет, запись не хранится.
        storeOf(op).forget(op.fingerprint)
        op.message = DISABLED_TEXT
      } else {
        // Задание не создано; ключ остаётся для повтора, а признак отказа не даёт восстановленной записи искать задание по ключу.
        storeOf(op).update(op.fingerprint, { refusedCode: error.code || (error.idle ? 'idle' : String(error.status ?? 'refused')) })
        const wait = error.retryAfter ? ` Повторите через ${error.retryAfter} с.` : ''
        op.message = `${error.message}.${wait}`
      }
      emit()
      return
    }
    // 'conflict' и 'rejected': задание не создано, и тот же запрос не поможет — попытка забывается, выбор файла начинается заново.
    storeOf(op).forget(op.fingerprint)
    op.phase = 'rejected'
    const base = STATUS_TEXT[error.status] || error.message
    op.message = error.detail ? `${base}: ${error.detail}` : base
    emit()
  }

  async function send(id) {
    const op = ops.find((o) => o.id === id)
    if (!op || !op.file || !['ready', 'refused', 'unknown'].includes(op.phase)) return
    if (reportDateProblem(op.reportDate, moscowToday(now()))) { emit(); return }
    const run = op.run += 1
    abort(op)
    clearTimer(op)
    op.finding = false
    op.posted = false
    op.notFound = false
    if (!alive(op, run)) return
    op.phase = 'sending'
    op.message = ''
    op.notice = ''
    emit()
    let fingerprint
    try {
      fingerprint = await fingerprintOf({ fileHash: op.fileHash, reportDate: op.reportDate, fileName: op.fileName }, subtle)
    } catch {
      if (!alive(op, run)) return
      op.phase = 'invalid'
      op.message = 'Не удалось подготовить файл к отправке'
      emit()
      return
    }
    if (!alive(op, run)) return
    const twin = ops.find((o) => o !== op && o.fingerprint === fingerprint && !isSettledPhase(o.phase))
    if (twin) {
      // Тот же файл и дата уже в работе: показываем ту операцию. Восстановленной без файла возвращаем файл — её можно отправить повторно.
      ops = ops.filter((o) => o !== op)
      if ((twin.phase === 'unknown' || twin.phase === 'refused') && !twin.file) {
        twin.file = op.file
        twin.fileHash = op.fileHash
        twin.reportDate = op.reportDate
        twin.fileName = op.fileName
        twin.fileSize = op.fileSize
        twin.restored = false
        notice = null
        emit()
        await send(twin.id)
        return
      }
      notice = 'Этот файл с той же датой отчёта уже отправлен: ход загрузки показан ниже.'
      emit()
      return
    }
    op.fingerprint = fingerprint
    const record = storeOf(op).begin({ fingerprint, fileName: op.fileName, reportDate: op.reportDate, fileSize: op.fileSize })
    op.key = record.key
    if (record.refusedCode) storeOf(op).update(fingerprint, { refusedCode: null })
    notice = null
    await post(op, run)
  }

  // ── Публичное API ──────────────────────────────────────────────────────────────────────────────────
  async function select(file) {
    if (!running || !file) return
    notice = null
    const session = sessionNow()
    const fileName = normalizeFileName(file.name)
    const op = newOp({ userId: session.userId, csrf: session.csrf, file, fileName, fileSize: file.size })
    const nameDate = dateFromFileName(fileName)
    if (typeof nameDate === 'string') { op.reportDate = nameDate; op.nameDate = true }
    const problem = !session.userId ? 'Войдите в портал, чтобы загрузить файл'
      : fileNameProblem(fileName)
        || (nameDate === null ? 'В имени файла указана несуществующая дата (нужен вид «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» или «Название-ОГРН-ГГГГ-ММ-ДД.xlsx»)' : null)
        || (file.size === 0 ? 'Файл пуст' : null)
        || (file.size > MAX_FILE_BYTES ? 'Файл больше 25 МиБ' : null)
    ops = [op, ...ops]
    if (problem) {
      op.phase = 'invalid'
      op.message = problem
      op.file = null
      emit()
      return
    }
    emit()
    const run = op.run += 1
    let refusal = null
    try {
      const bytes = await file.arrayBuffer()
      if (!alive(op, run)) return
      // Содержимое проверяется до отпечатка и отправки: отказ — файл не той компании, не карточка компании, не читается.
      if (precheck) refusal = await precheck(bytes, file)
      if (!alive(op, run)) return
      if (!refusal) op.fileHash = await sha256Hex(bytes, subtle)
    } catch {
      if (!alive(op, run)) return
      op.phase = 'invalid'
      op.message = 'Не удалось прочитать файл'
      op.file = null
      emit()
      return
    }
    if (!alive(op, run)) return
    if (refusal) {
      op.phase = 'invalid'
      op.message = refusal
      op.file = null
      emit()
      return
    }
    op.phase = 'ready'
    emit()
  }

  function setDate(id, value) {
    const op = ops.find((o) => o.id === id)
    if (!op || op.nameDate || !['ready', 'refused', 'unknown'].includes(op.phase)) return
    op.reportDate = String(value || '')
    emit()
  }

  function check(id) {
    const op = ops.find((o) => o.id === id)
    if (!op || op.phase !== 'unknown' || !op.key || op.finding) return
    find(op, op.run += 1)
  }

  // «Убрать»: операция исчезает из списка. Если задания у неё нет (отказ сервера, файл не отправлялся, поиск по ключу ничего не нашёл),
  // забывается и попытка — иначе окно при следующем открытии вернуло бы её как «исход неизвестен». Остановленная по смене сессии и
  // операция с неудавшимся поиском остаются в хранилище: сервер мог принять файл, и их вернёт открытие окна под той же учёткой.
  function dismiss(id) {
    const op = ops.find((o) => o.id === id)
    if (!op || isBusyPhase(op.phase)) return
    settle(op)
    const noJob = !op.jobId && op.fingerprint
    if (noJob && (op.phase === 'ready' || op.phase === 'refused' || (op.phase === 'unknown' && op.notFound))) storeOf(op).forget(op.fingerprint)
    ops = ops.filter((o) => o !== op)
    emit()
  }

  // «Прервать передачу»: проверка файла — операция снимается; отправка — запрос отменяется. Запись остаётся (ключ сохранён до POST):
  // сервер мог принять файл, поэтому исход неизвестен, и поиск по ключу сработает при проверке или следующем открытии окна.
  function cancelTransfer(id) {
    const op = ops.find((o) => o.id === id)
    if (!op || !isBusyPhase(op.phase)) return
    settle(op)
    if (op.phase === 'checking') {
      ops = ops.filter((o) => o !== op)
    } else if (op.posted) {
      op.phase = 'unknown'
      op.message = ABORTED_TEXT
      op.notice = ''
    } else {
      op.phase = 'ready' // запрос ещё не уходил (идёт подготовка к отправке): файл выбран, отправить можно снова
      op.message = ''
    }
    emit()
  }

  function start() {
    running = true
    const session = sessionNow()
    if (session.userId) {
      for (const record of storeFor(session.userId).unfinished()) {
        if (ops.some((o) => o.fingerprint === record.fingerprint)) continue
        const op = newOp({
          userId: session.userId, csrf: session.csrf, restored: true, key: record.key, fingerprint: record.fingerprint, fileName: record.fileName,
          fileSize: record.fileSize, reportDate: record.reportDate, nameDate: dateFromFileName(record.fileName) === record.reportDate, jobId: record.jobId,
        })
        ops.push(op)
        const run = op.run += 1
        if (record.jobId) {
          op.phase = 'queued'
          track(op, run, 0)
        } else if (record.refusedCode) {
          // Сервер отказал до создания задания: искать по ключу нечего, файла после закрытия окна нет.
          op.phase = 'refused'
          op.message = REFUSED_RESTORED_TEXT
        } else find(op, run)
      }
    }
    emit()
  }

  function stop() {
    running = false
    for (const op of ops) settle(op)
    ops = []
    notice = null
    emit()
  }

  return {
    start, stop, select, setDate, send, retry: send, check, dismiss, cancel: cancelTransfer, loadMoreSkips,
    getState: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
