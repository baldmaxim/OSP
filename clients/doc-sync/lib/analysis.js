// Служба «ИИ-анализа» заявки (docs/DOC_CHECK_AI.md): берёт с портала запросы юристов, передаёт задание сайдкару Antigravity
// через рабочую папку, проверяет ответ и записывает результат на портал. Работает только в `run`, по одной заявке за раз.
// Выгрузке она не мешает и от неё не зависит: свои таймеры, свои ошибки; общее у них — клиент API (предел частоты) и взаимное
// исключение на время раскладки файлов.
//
// ── Состояние (.sync/analysis.json) ──────────────────────────────────────────────────────────────────────────────────
//   { "format": 1, "savedAt": "<когда записано>",
//     "job": null | { jobId, requestId, number, corpusHash, stage, leaseUntil, comment, attempt, errors, items, task,
//                     codeHash, sends, moved, stats, upload, failure },
//     "waited": { "<jobId>": { ms, at } },  сколько программа сама видела папку неготовой и когда смотрела в прошлый раз
//     "codes": [ "<SHA-256 кода передачи>" ],  ответ с кодом прежней передачи — опоздавший
//     "lastFailure": null | { at, number, code, text },  "lastDone": null | { at, number } }
// Самих кодов здесь нет: .sync лежит в архиве, который агент читает. Код — только в send/<номер>/send.json.
// Шаг (stage) записывается ДО действия, поэтому после перезапуска работа продолжается с него; каждое действие можно
// повторить без вреда:
//   claim    взять задание (аренда 30 минут, её продлевает отдельный таймер каждые 5);
//   prepare  собрать пути и записать jobs/<номер>/job.json, затем поручение сайдкару с новым кодом передачи (не больше пяти
//            передач одного задания);
//   wait     ждать output/<номер>/result.json с этим кодом или срок; негодный ответ — один повтор (снова prepare с attempt 2
//            и причинами); переехавшие файлы задания — одна повторная передача с новыми путями;
//   send     файлы (их копии и ID записаны в .sync/analysis-out до первой отправки), затем результат;
//   fail     сообщить код сбоя.
// Ожидание файлов — только наблюдаемое: сон, выключенный компьютер и неготовый сайдкар в него не входят. После простоя
// (программа не работала или компьютер спал) задание снова берётся у портала и, если ответа всё ещё нет, передаётся агенту ещё
// раз.
// Отозванное или заменённое задание (409 OSP_ANALYSIS_GONE, 404) убирается молча: папка, копии и состояние, одна строка
// в журнале.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ApiAuthError, ApiError, TRANSIENT_KINDS } from './api.js'
import { collectFiles, inspectRequest, requestPaths, unchangedFiles } from './analysis-job.js'
import { checkAnswer, readAnswer } from './analysis-result.js'
import { writeTexts } from './analysis-texts.js'
import { AbortedError, CorruptFileError, HASH_RE, UUID_RE, atomicWriteFile, isPlainObject, readJsonFile, sleep as defaultSleep } from './util.js'
import { WORK_FORMAT, sidecarState, workPaths } from './workdir.js'

export const ANALYSIS_STATE_FILE = 'analysis.json'
export const STAGING_DIR = 'analysis-out'
export const TIMINGS = {
  queueMs: 60_000, // очередь портала и всё, что ждёт (выгрузку, связь)
  pollMs: 5000, // ответ агента на диске
  renewMs: 5 * 60_000,
  filesWaitMs: 2 * 3600_000, // сколько всего ждать выгрузки файлов (считается только наблюдаемое время)
  takenSkipMs: 5 * 60_000,
  settleMs: 10_000, // только что изменённый нечитаемый result.json — ещё пишется
  gapMs: 10 * 60_000, // пауза между шагами дольше этой — простой, а не работа
}
const MAX_CODES = 100
const MAX_HANDOFFS = 5
const MAX_STEP_FAULTS = 5
const STAGES = ['claim', 'prepare', 'wait', 'send', 'fail']

// Тексты кодов сбоя — как их видит юрист (docs/DOC_CHECK_AI.md, разд. 3).
export const FAILURE_TEXT = {
  files_incomplete: 'файлы заявки не выгрузились на рабочий компьютер полностью',
  files_missing: 'части файлов заявки нет в хранилище портала',
  timeout: 'истекло время ожидания ответа',
  invalid_result: 'ответ ИИ не прошёл проверку',
  agent_unavailable: 'ИИ недоступен на рабочем компьютере',
  internal: 'ошибка программы анализа',
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')
const codeHash = (code) => (typeof code === 'string' ? sha256(code) : null)
const emptyState = () => ({ format: 1, savedAt: null, job: null, waited: {}, codes: [], lastFailure: null, lastDone: null })
const MOVED_TEXT = 'файлы заявки перемещены или изменены, пока шёл анализ: прочитай задание заново'
// Имён документов здесь нет: их задаёт подрядчик, а errors агент обязан исполнить.
const REMOVED_TEXT = 'часть документов удалена с портала: они перечислены в removedFiles, в files их нет'

function normalizeState(raw) {
  const state = emptyState()
  if (!isPlainObject(raw) || raw.format !== 1) return state
  const job = raw.job
  if (isPlainObject(job) && UUID_RE.test(String(job.jobId)) && UUID_RE.test(String(job.requestId)) && Number.isInteger(job.number) && job.number > 0 && STAGES.includes(job.stage)) state.job = job
  if (isPlainObject(raw.waited)) state.waited = raw.waited
  if (Array.isArray(raw.codes)) state.codes = raw.codes.slice(-MAX_CODES)
  if (typeof raw.savedAt === 'string') state.savedAt = raw.savedAt
  state.lastFailure = isPlainObject(raw.lastFailure) ? raw.lastFailure : null
  state.lastDone = isPlainObject(raw.lastDone) ? raw.lastDone : null
  return state
}

const queueItem = (item) => isPlainObject(item) && UUID_RE.test(String(item.jobId)) && UUID_RE.test(String(item.requestId))
  && Number.isSafeInteger(item.number) && item.number > 0 && HASH_RE.test(String(item.corpusHash))

const GONE_CODES = new Set(['OSP_ANALYSIS_GONE', 'OSP_NOT_FOUND'])
const isGone = (err) => err.status === 404 || GONE_CODES.has(err.code)
// Не отказ по существу: повторить тот же шаг позже.
const isTransient = (err) => TRANSIENT_KINDS.has(err.kind) || err.kind === 'corrupt' || err.kind === 'redirect' || err.status === 401 || err.status === 403

export function createAnalysisService({
  api, buffer, config, log, syncDir, now = () => new Date(), getKey = () => null, isStopped = () => false,
  exclusive = (fn) => fn(), onStatus = () => {}, timings = {}, fsp = fs.promises, randomUUID = () => crypto.randomUUID(), sleep = defaultSleep,
}) {
  const times = { ...TIMINGS, ...timings }
  const root = config.root
  const work = workPaths(config.analysis.dir)
  const stateFile = path.join(syncDir, ANALYSIS_STATE_FILE)
  const stagingOf = (jobId) => path.join(syncDir, STAGING_DIR, jobId)
  let state = null
  let loading = null
  let saving = Promise.resolve()
  let lost = null // задание, о потере которого узнало продление аренды
  let sidecar = sidecarState(null, 0)
  let problem = null
  let controller = null
  let loops = []
  let faults = 0
  let stepEndedAt = null // когда кончился прошлый шаг
  let idle = false // был простой, а задание после него ещё не передано заново
  const skip = new Map()
  const logged = new Set()
  const logOnce = (key, level, event, fields) => {
    if (logged.has(key)) return
    logged.add(key)
    log[level](event, fields)
  }
  const signal = () => controller?.signal
  const nowIso = () => now().toISOString()

  const load = () => {
    loading ??= (async () => {
      let raw = null
      try {
        raw = await readJsonFile(stateFile, { fsp })
      } catch (err) {
        log.warn('analysis_state_corrupt', { message: err?.message ?? String(err) })
      }
      state = normalizeState(raw)
      idle = now().getTime() - Date.parse(state.savedAt) > times.gapMs
    })()
    return loading
  }
  // Записи идут по очереди и берут состояние на момент записи: продление аренды и очередной шаг не затирают друг друга.
  const save = () => {
    const next = saving.then(() => {
      state.savedAt = nowIso()
      return atomicWriteFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { fsp })
    })
    saving = next.catch(() => {})
    publish()
    return next
  }

  function snapshot() {
    const job = state?.job
    return {
      enabled: true,
      sidecar: { ready: sidecar.ready, alive: sidecar.alive, agentapi: sidecar.agentapi, at: sidecar.at },
      current: job ? { number: job.number, jobId: job.jobId, stage: job.stage, attempt: job.attempt, deadlineAt: job.task?.deadlineAt ?? null } : null,
      lastFailure: state?.lastFailure ?? null,
      lastDone: state?.lastDone ?? null,
      problem,
    }
  }
  function publish() {
    if (state) onStatus(snapshot())
  }

  async function readSidecar() {
    const alive = await readJsonFile(work.aliveFile, { fsp }).catch(() => null)
    sidecar = sidecarState(alive, now().getTime())
    return sidecar
  }

  // Свои job.json и send.json: null — файла нет или он повреждён. Другая ошибка чтения (файл занят) — не повод писать новый:
  // шаг повторится при следующем опросе.
  const readOwn = (file) => readJsonFile(file, { fsp }).catch((err) => { if (err instanceof CorruptFileError) return null; throw err })

  // Ожидание файлов копится из наблюдений: к нему прибавляется время с прошлого взгляда, но не больше двух интервалов
  // очереди, — сон и долгое ожидание замка задание не проваливают. -> true: ждать больше нечего.
  function waitedOut(jobId) {
    const { ms = 0, at = null } = state.waited[jobId] ?? {}
    const nowMs = now().getTime()
    const total = ms + (at === null ? 0 : Math.min(Math.max(nowMs - at, 0), 2 * times.queueMs))
    state.waited[jobId] = { ms: total, at: nowMs }
    return total >= times.filesWaitMs
  }
  // Пока сайдкар не готов, ожидание не копится: следующий взгляд начинает отсчёт заново.
  const pauseWaiting = () => { for (const entry of Object.values(state.waited)) entry.at = null }

  // Занятый файл (открыт в другой программе) не должен мешать закрыть задание: остаток уберётся при следующей подготовке
  // папки с этим номером.
  async function removeFolders(job) {
    const { folder, output, send } = work.job(job.number)
    for (const dir of [folder, output, send, stagingOf(job.jobId)]) {
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
        .catch((err) => log.warn('analysis_cleanup_failed', { number: job.number, code: err?.code ?? null }))
    }
  }

  async function drop(reason) {
    const job = state.job
    if (!job) return
    await removeFolders(job)
    // После смены версии документов то же задание вернётся из очереди: срок ожидания файлов считается с первого раза.
    if (reason !== 'corpus_changed') delete state.waited[job.jobId]
    state.job = null
    await save()
    log.info('analysis_dropped', { number: job.number, reason })
  }

  async function finish(failure) {
    const job = state.job
    await removeFolders(job)
    if (failure) state.lastFailure = { at: nowIso(), number: job.number, code: failure, text: FAILURE_TEXT[failure] }
    else state.lastDone = { at: nowIso(), number: job.number }
    delete state.waited[job.jobId]
    state.job = null
    await save()
    if (failure) log.warn('analysis_failed', { number: job.number, code: failure })
    else log.info('analysis_done', { number: job.number })
    return 'idle'
  }

  async function failWith(code) {
    Object.assign(state.job, { stage: 'fail', failure: code })
    await save()
    return 'now'
  }

  async function invalid(errors) {
    const job = state.job
    log.warn('analysis_answer_rejected', { number: job.number, attempt: job.attempt, errors })
    if (job.attempt >= 2) return failWith('invalid_result')
    Object.assign(job, { attempt: 2, errors, stage: 'prepare', upload: null, codeHash: null })
    await save()
    return 'now'
  }

  // ── Очередь ───────────────────────────────────────────────────────────────────────────────────────────────────────
  async function pick() {
    await readSidecar()
    publish()
    // Сайдкар не готов — заявку не берём: на портале она остаётся «в очереди».
    if (!sidecar.ready) {
      pauseWaiting()
      return 'idle'
    }
    let queue
    try {
      queue = await api.getAnalysisQueue({ signal: signal() })
    } catch (err) {
      // Прежний портал или выключенная на нём функция: выгрузка идёт своим чередом, в журнале — одна строка.
      if (err instanceof ApiError && !(err instanceof ApiAuthError) && (err.status === 404 || err.status === 503)) {
        problem = 'портал не принимает запросы анализа'
        logOnce('queue', 'warn', 'analysis_queue_unavailable', { http: err.status, code: err.code })
        publish()
        return 'idle'
      }
      throw err
    }
    problem = null
    logged.delete('queue')
    const items = (Array.isArray(queue?.items) ? queue.items : []).filter(queueItem)
    const listed = new Set(items.map((i) => i.jobId))
    let dirty = false
    for (const id of Object.keys(state.waited)) {
      if (!listed.has(id)) { delete state.waited[id]; dirty = true }
    }
    for (const item of items) {
      if ((skip.get(item.jobId) ?? 0) > now().getTime()) continue
      const look = await exclusive(() => inspectRequest({ root, buffer, requestId: item.requestId, corpusHash: item.corpusHash, fsp }))
      let failure = null
      if (look.ready) delete state.waited[item.jobId]
      else if (look.gone) failure = 'files_missing'
      else {
        dirty = true
        if (waitedOut(item.jobId)) failure = 'files_incomplete'
        else {
          logOnce(`wait:${item.jobId}:${look.reason}`, 'info', 'analysis_waiting_files', { number: item.number, reason: look.reason })
          continue
        }
      }
      state.job = {
        jobId: item.jobId, requestId: item.requestId, number: item.number, corpusHash: item.corpusHash,
        stage: 'claim', failure, items: look.items ?? [], attempt: 1, errors: [], leaseUntil: null, comment: null,
        task: null, codeHash: null, sends: 0, moved: false, stats: null, upload: null,
      }
      await save()
      return 'now'
    }
    if (dirty) await save()
    return 'idle'
  }

  // ── Шаги задания ──────────────────────────────────────────────────────────────────────────────────────────────────
  const claimCall = (job) => api.putJson(`/analysis/jobs/${job.jobId}/claim`, { corpusHash: job.corpusHash }, { signal: signal() })
  async function claim() {
    const job = state.job
    const res = await claimCall(job)
    job.leaseUntil = res.body?.leaseUntil ?? null
    job.comment = typeof res.body?.comment?.text === 'string' ? res.body.comment.text : null
    if (job.stage === 'claim') {
      job.stage = job.failure ? 'fail' : 'prepare'
      log.info('analysis_claimed', { number: job.number })
    }
    await save()
    return 'now'
  }

  function taskOf(job, collected, paths) {
    const at = now()
    const folders = work.job(job.number)
    return {
      format: WORK_FORMAT, jobId: job.jobId, requestId: job.requestId, number: job.number, attempt: job.attempt,
      createdAt: at.toISOString(), deadlineAt: new Date(at.getTime() + config.analysis.timeoutMin * 60_000).toISOString(),
      rulesFile: work.rulesFile, outputDir: folders.output, resultFile: folders.resultFile,
      ...paths,
      files: collected.files,
      removedFiles: collected.removed,
      lawyerComment: job.comment,
      errors: collected.removed.length ? [...job.errors, REMOVED_TEXT] : job.errors,
    }
  }

  // Тексты Word и Excel — в папку задания. Имена документов в журнал не пишутся.
  const textsFor = (job, files) => writeTexts({
    folder: work.job(job.number).folder, files, fsp,
    onError: (file, err) => log.warn('analysis_text_failed', { number: job.number, file: file.id, message: String(err?.message ?? err) }),
  })

  async function prepare() {
    const job = state.job
    // Ответ на действующую передачу, лежащий после простоя (в том числе пришедший, пока задание бралось у портала или ждало
    // файлы), принимается без новой передачи. Когда ответ отвергнут или файлы переехали, codeHash снят: result.json тогда прежний.
    if (job.codeHash) {
      const answer = await readAnswer(work.job(job.number).resultFile, { fsp })
      if (answer.state !== 'none' && !isLate(answer)) {
        job.stage = 'wait'
        await save()
        return 'now'
      }
    }
    if (job.sends >= MAX_HANDOFFS) return failWith('timeout')
    // Первая передача задания начинается с пустой папки ответа (в ней могло остаться чужое); любая повторная оставляет файлы
    // ИИ, убирает только прежний ответ и не ждёт документы, которых на портале больше нет.
    const first = job.task === null
    const collected = await exclusive(async () => {
      const found = await collectFiles({ root, buffer, requestId: job.requestId, items: job.items, fsp, repeat: !first })
      return found.ready ? { ...found, paths: await requestPaths({ root, buffer, requestId: job.requestId, fsp }) } : found
    })
    if (!collected.ready) {
      if (collected.gone) return failWith('files_missing')
      if (!sidecar.ready) pauseWaiting()
      else if (waitedOut(job.jobId)) return failWith('files_incomplete')
      await save()
      logOnce(`wait:${job.jobId}:${collected.reason}`, 'info', 'analysis_waiting_files', { number: job.number, reason: collected.reason })
      return 'idle'
    }
    delete state.waited[job.jobId]
    const folders = work.job(job.number)
    const answerFiles = first ? [folders.output] : [folders.resultFile, `${folders.resultFile}.tmp`]
    for (const stale of [folders.send, folders.folder, ...answerFiles]) await fsp.rm(stale, { recursive: true, force: true })
    for (const dir of [folders.folder, folders.output]) await fsp.mkdir(dir, { recursive: true })
    collected.files = await textsFor(job, collected.files)
    Object.assign(job, { task: taskOf(job, collected, collected.paths), stats: collected.stats, codeHash: null, stage: 'wait' })
    await save()
    await handOff()
    log.info('analysis_job_written', { number: job.number, attempt: job.attempt, files: collected.files.length })
    return 'poll'
  }

  // job.json и поручение сайдкару. Чего из них нет (в том числе после обрыва между записью состояния и файлов), пишется из копии
  // задания. send.json — последним; прежний код нигде больше не записан, поэтому без send.json код новый. Сверх предела передач
  // новый код не выдаётся: задание доживает свой срок.
  async function handOff() {
    const job = state.job
    const folders = work.job(job.number)
    const present = await readOwn(folders.jobFile)
    if (present?.jobId !== job.jobId || present.attempt !== job.attempt) {
      for (const dir of [folders.folder, folders.output]) await fsp.mkdir(dir, { recursive: true })
      job.task.files = await textsFor(job, job.task.files)
      await atomicWriteFile(folders.jobFile, `${JSON.stringify(job.task, null, 2)}\n`, { fsp })
    }
    const sent = await readOwn(folders.sendFile)
    if (job.codeHash && codeHash(sent?.code) === job.codeHash) return
    if (job.sends >= MAX_HANDOFFS) return
    job.sends += 1
    const code = randomUUID()
    job.codeHash = codeHash(code)
    state.codes = [...state.codes, job.codeHash].slice(-MAX_CODES)
    await save()
    await fsp.mkdir(folders.send, { recursive: true })
    const task = {
      format: WORK_FORMAT, code, jobId: job.jobId, requestId: job.requestId, number: job.number, attempt: job.attempt,
      deadlineAt: job.task.deadlineAt,
    }
    await atomicWriteFile(folders.sendFile, `${JSON.stringify(task)}\n`, { fsp })
  }

  // Ответ на прежнюю передачу: его не проверяют и ждут дальше.
  function isLate(answer) {
    if (answer.state !== 'ok') return false
    const hash = codeHash(answer.data.code)
    return hash !== state.job.codeHash && state.codes.includes(hash)
  }

  // Файлы задания переехали или изменены, а все документы на месте: задание стоит передать ещё раз с новыми путями.
  const movedFiles = (job) => exclusive(async () => !(await unchangedFiles(job.stats, fsp))
    && (await collectFiles({ root, buffer, requestId: job.requestId, items: job.items, fsp })).ready)

  async function wait() {
    const job = state.job
    const folders = work.job(job.number)
    await handOff()
    const dispatch = await readJsonFile(folders.dispatchFile, { fsp }).catch(() => null)
    const mark = codeHash(dispatch?.code) === job.codeHash ? dispatch.state : null
    if (mark === 'error') return failWith('agent_unavailable')
    const answer = await readAnswer(folders.resultFile, { fsp })
    const expired = now().getTime() >= Date.parse(job.task.deadlineAt)
    const late = isLate(answer)
    if (late) logOnce(`late:${job.codeHash}`, 'info', 'analysis_late_answer', { number: job.number })
    // Срок вышел: сайдкар задание так и не передал либо ИИ не ответил.
    if (answer.state === 'none' || late) return expired ? failWith(mark === 'sent' ? 'timeout' : 'agent_unavailable') : 'poll'
    if (answer.state === 'unreadable' && !expired && now().getTime() - answer.mtimeMs < times.settleMs) return 'poll'
    if (answer.state === 'unreadable') return invalid(['result.json не читается как объект JSON'])

    // Ссылаться можно на любой документ захваченной версии, в том числе на тот, которого на диске уже нет.
    const checked = await checkAnswer({
      data: answer.data, jobId: job.jobId, documentIds: job.items.map((i) => i.id), output: folders.output, key: getKey(), fsp,
    })
    const noCode = codeHash(answer.data.code) === job.codeHash ? [] : ['в code не тот код, что в запросе']
    if (noCode.length || checked.errors.length) return invalid([...noCode, ...checked.errors])
    // Передачи исчерпаны — ответ принимается как есть: новые пути передать уже нечем.
    if (!job.moved && job.sends < MAX_HANDOFFS && (await movedFiles(job))) {
      Object.assign(job, { moved: true, errors: [...job.errors, MOVED_TEXT], stage: 'prepare', codeHash: null })
      await save()
      log.info('analysis_files_moved', { number: job.number })
      return 'now'
    }

    // Копии проверенных байтов — вне папки, в которую пишет агент; они и отправляются.
    const staging = stagingOf(job.jobId)
    await fsp.rm(staging, { recursive: true, force: true })
    await fsp.mkdir(staging, { recursive: true })
    const files = []
    for (const file of checked.files) {
      const id = randomUUID()
      await atomicWriteFile(path.join(staging, id), file.bytes, { fsp })
      files.push({ id, name: file.name, mime: file.mime, size: file.size, sha256: file.sha256, done: false })
    }
    job.upload = { verdict: checked.verdict, documentIds: checked.documentIds, files }
    job.stage = 'send'
    await save()
    return 'now'
  }

  async function send() {
    const job = state.job
    for (const file of job.upload.files) {
      if (file.done) continue
      const bytes = await fsp.readFile(path.join(stagingOf(job.jobId), file.id)).catch((err) => { if (err?.code === 'ENOENT') return null; throw err })
      if (!bytes || sha256(bytes) !== file.sha256) return failWith('internal')
      await api.putBytes(`/analysis/jobs/${job.jobId}/files/${file.id}`, bytes, {
        headers: { 'x-file-name': encodeURIComponent(file.name), 'content-type': file.mime }, signal: signal(),
      })
      file.done = true
      await save()
    }
    await api.putJson(`/analysis/jobs/${job.jobId}/result`, {
      verdict: job.upload.verdict, fileIds: job.upload.files.map((f) => f.id), documentIds: job.upload.documentIds,
    }, { signal: signal() })
    return finish(null)
  }

  async function fail() {
    const job = state.job
    await api.putJson(`/analysis/jobs/${job.jobId}/failure`, { code: job.failure }, { signal: signal() })
    return finish(job.failure)
  }

  const STEPS = { claim, prepare, wait, send, fail }

  async function onError(err) {
    if (err instanceof AbortedError) throw err
    const job = state.job
    if (err instanceof ApiAuthError) {
      logOnce('auth', 'warn', 'analysis_key_rejected', { http: err.status, code: err.code })
      return 'idle'
    }
    if (!(err instanceof ApiError)) {
      log.warn('analysis_step_failed', { number: job?.number ?? null, stage: job?.stage ?? null, message: err?.message ?? String(err), code: err?.code ?? null })
      faults += 1
      // Повторяющаяся ошибка самой программы не должна держать заявку «в работе» без конца.
      if (job && job.stage !== 'fail' && faults >= MAX_STEP_FAULTS) return failWith('internal')
      return 'idle'
    }
    if (!job) {
      log.warn('analysis_queue_failed', { http: err.status, code: err.code, kind: err.kind })
      return 'idle'
    }
    if (isGone(err)) { await drop('withdrawn'); return 'idle' }
    if (err.code === 'OSP_ANALYSIS_TAKEN') {
      skip.set(job.jobId, now().getTime() + times.takenSkipMs)
      await drop('taken')
      return 'idle'
    }
    if (err.code === 'OSP_ANALYSIS_CORPUS_CHANGED') { await drop('corpus_changed'); return 'idle' }
    if (err.code === 'OSP_ANALYSIS_CONFLICT') { await drop('conflict'); return 'idle' }
    if (err.code === 'OSP_ANALYSIS_LEASE') {
      // Аренда истекла: взять задание снова и повторить шаг.
      try {
        await claim()
      } catch (again) {
        if (again.code === 'OSP_ANALYSIS_LEASE') return 'idle'
        return onError(again)
      }
      return 'poll'
    }
    if (isTransient(err)) {
      log.warn('analysis_retry_later', { number: job.number, stage: job.stage, http: err.status, code: err.code, kind: err.kind })
      return 'idle'
    }
    // Документ, на который ссылается ответ, удалили или заменили, пока шёл анализ: ссылка убирается, вывод отправляется снова.
    if (job.stage === 'send' && err.code === 'OSP_FILE_UNAVAILABLE') {
      const kept = job.upload.documentIds.filter((id) => !err.documentIds?.includes(id))
      if (kept.length < job.upload.documentIds.length) {
        log.info('analysis_documents_gone', { number: job.number, count: job.upload.documentIds.length - kept.length })
        job.upload.documentIds = kept
        await save()
        return 'now'
      }
    }
    // Отказ по существу, который повтором не исправить.
    log.error('analysis_refused', { number: job.number, stage: job.stage, http: err.status, code: err.code })
    if (job.stage === 'send' && err.code === 'OSP_UNSUPPORTED_MEDIA_TYPE') return invalid(['портал не принял тип приложенного файла'])
    if (job.stage === 'claim' || job.stage === 'fail') {
      skip.set(job.jobId, now().getTime() + times.takenSkipMs)
      await drop('refused')
      return 'idle'
    }
    return failWith('internal')
  }

  // После простоя задание, ещё не переданное или ждущее ответа, сначала снова берётся у портала: за это время его могли
  // отозвать или изменить. Передавать ли его ещё раз, решает prepare.
  async function resume() {
    const job = state.job
    if (job?.stage === 'prepare' || job?.stage === 'wait') {
      job.stage = 'claim'
      await save()
      log.info('analysis_resumed_after_idle', { number: job.number })
    }
    idle = false
  }

  // Один шаг. Возвращает, когда делать следующий: 'now', 'poll' или 'idle'.
  async function tick() {
    if (isStopped()) return 'idle'
    await load()
    if (lost) {
      const { jobId, reason } = lost
      lost = null
      if (state.job?.jobId === jobId) {
        await drop(reason)
        return 'idle'
      }
    }
    try {
      if (idle || (stepEndedAt !== null && now().getTime() - stepEndedAt > times.gapMs)) {
        idle = true
        await resume()
      }
      let next
      if (!state.job) next = await pick()
      else {
        // Готовность сайдкара видна в статусе и пока задание в работе.
        await readSidecar()
        next = await STEPS[state.job.stage]()
      }
      faults = 0
      return next
    } catch (err) {
      return await onError(err)
    } finally {
      // Долгий шаг (отправка, ожидание раскладки файлов) простоем не считается: отсчёт — от его конца.
      stepEndedAt = now().getTime()
    }
  }

  // Продление аренды — отдельным таймером: долгая раскладка файлов, ожидание ответа и отправка его не задерживают.
  async function renew() {
    if (isStopped()) return
    await load()
    const job = state.job
    if (!job) return
    try {
      if (job.stage !== 'claim') {
        const res = await claimCall(job)
        job.leaseUntil = res.body?.leaseUntil ?? job.leaseUntil
      }
    } catch (err) {
      if (err instanceof AbortedError) throw err
      const reason = !(err instanceof ApiError) ? null
        : isGone(err) ? 'withdrawn'
          : { OSP_ANALYSIS_TAKEN: 'taken', OSP_ANALYSIS_CORPUS_CHANGED: 'corpus_changed', OSP_ANALYSIS_CONFLICT: 'conflict' }[err.code] ?? null
      if (reason) lost = { jobId: job.jobId, reason }
      else log.warn('analysis_renew_failed', { number: job.number, message: err?.message ?? String(err) })
    }
    // Состояние записывается при каждом продлении, удачном и нет: по времени записи виден простой.
    if (state.job === job) await save()
  }

  async function loop(step, delayOf, abort) {
    while (!abort.aborted) {
      let next = 'idle'
      try {
        next = await step()
      } catch (err) {
        if (abort.aborted) return
        log.error('analysis_tick_failed', { message: err?.message ?? String(err) })
      }
      try {
        await sleep(delayOf(next), abort)
      } catch {
        return
      }
    }
  }

  return {
    tick,
    renew,
    snapshot,
    // Свои таймеры; ошибки анализа наружу не выходят.
    start() {
      if (controller) return
      controller = new AbortController()
      const delay = { now: 0, poll: times.pollMs, idle: times.queueMs }
      loops = [loop(tick, (next) => delay[next] ?? times.queueMs, controller.signal), loop(renew, () => times.renewMs, controller.signal)]
    },
    async stop() {
      controller?.abort()
      await Promise.allSettled(loops)
      await saving
      loops = []
      controller = null
    },
  }
}
