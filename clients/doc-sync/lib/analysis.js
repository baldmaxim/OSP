// Служба «ИИ-анализа» заявки (docs/DOC_CHECK_AI.md): берёт с портала запросы юристов, передаёт задание сайдкару Antigravity
// через рабочую папку, проверяет ответ и записывает результат на портал. Работает только в `run`, по одной заявке за раз.
// Выгрузке она не мешает и от неё не зависит: свои таймеры, свои ошибки; общее у них — клиент API (предел частоты) и взаимное
// исключение на время раскладки файлов.
//
// ── Состояние (.sync/analysis.json) ──────────────────────────────────────────────────────────────────────────────────
//   { "format": 1,
//     "job": null | { jobId, requestId, number, corpusHash, firstSeenAt, stage, leaseUntil, comment, attempt, errors,
//                     items, task, stats, upload, failure },
//     "seen": { "<jobId>": "<когда задание впервые увидено в очереди>" },
//     "finished": [ "<jobId>" ],          чтобы поздний ответ прежнего задания не принять за негодный ответ нового
//     "lastFailure": null | { at, number, code, text },  "lastDone": null | { at, number } }
// Шаг (stage) записывается ДО действия, поэтому после перезапуска работа продолжается с него; каждое действие можно
// повторить без вреда:
//   claim    взять задание (аренда 30 минут, её продлевает отдельный таймер каждые 5);
//   prepare  собрать пути и записать jobs/<номер>/job.json (копия задания остаётся здесь — по ней сверяется ответ);
//   wait     ждать output/<номер>/result.json или срок; негодный ответ — один повтор (снова prepare с attempt 2 и причинами);
//   send     файлы (их копии и ID записаны в .sync/analysis-out до первой отправки), затем результат;
//   fail     сообщить код сбоя.
// Отозванное или заменённое задание (409 OSP_ANALYSIS_GONE, 404) убирается молча: папка, копии и состояние, одна строка
// в журнале.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ApiAuthError, ApiError, TRANSIENT_KINDS } from './api.js'
import { collectFiles, inspectRequest, requestPaths, unchangedFiles } from './analysis-job.js'
import { checkAnswer, readAnswer } from './analysis-result.js'
import { AbortedError, HASH_RE, UUID_RE, atomicWriteFile, isPlainObject, readJsonFile, sleep as defaultSleep } from './util.js'
import { WORK_FORMAT, sidecarState, workPaths } from './workdir.js'

export const ANALYSIS_STATE_FILE = 'analysis.json'
export const STAGING_DIR = 'analysis-out'
export const TIMINGS = {
  queueMs: 60_000, // очередь портала и всё, что ждёт (выгрузку, связь)
  pollMs: 5000, // ответ агента на диске
  renewMs: 5 * 60_000,
  filesWaitMs: 2 * 3600_000, // сколько ждать выгрузки файлов с первого появления задания в очереди
  takenSkipMs: 5 * 60_000,
  settleMs: 10_000, // только что изменённый нечитаемый result.json — ещё пишется
}
const MAX_FINISHED = 50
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
const emptyState = () => ({ format: 1, job: null, seen: {}, finished: [], lastFailure: null, lastDone: null })

function normalizeState(raw) {
  const state = emptyState()
  if (!isPlainObject(raw) || raw.format !== 1) return state
  const job = raw.job
  if (isPlainObject(job) && UUID_RE.test(String(job.jobId)) && UUID_RE.test(String(job.requestId)) && Number.isInteger(job.number) && job.number > 0 && STAGES.includes(job.stage)) state.job = job
  if (isPlainObject(raw.seen)) state.seen = raw.seen
  if (Array.isArray(raw.finished)) state.finished = raw.finished.slice(-MAX_FINISHED)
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
    })()
    return loading
  }
  // Записи идут по очереди и берут состояние на момент записи: продление аренды и очередной шаг не затирают друг друга.
  const save = () => {
    const next = saving.then(() => atomicWriteFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { fsp }))
    saving = next.catch(() => {})
    publish()
    return next
  }

  function snapshot() {
    const job = state?.job
    return {
      enabled: true,
      sidecar: { ready: sidecar.ready, alive: sidecar.alive, agentapi: sidecar.agentapi, at: sidecar.at },
      current: job ? { number: job.number, jobId: job.jobId, stage: job.stage, attempt: job.attempt, since: job.firstSeenAt, deadlineAt: job.task?.deadlineAt ?? null } : null,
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

  const remember = (jobId) => { state.finished = [...state.finished.filter((id) => id !== jobId), jobId].slice(-MAX_FINISHED) }
  // Занятый файл (открыт в другой программе) не должен мешать закрыть задание: остаток уберётся при следующей подготовке
  // папки с этим номером.
  async function removeFolders(job) {
    const { folder, output } = work.job(job.number)
    for (const dir of [folder, output, stagingOf(job.jobId)]) {
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
        .catch((err) => log.warn('analysis_cleanup_failed', { number: job.number, code: err?.code ?? null }))
    }
  }

  async function drop(reason) {
    const job = state.job
    if (!job) return
    await removeFolders(job)
    // После смены версии документов то же задание вернётся из очереди: срок ожидания файлов считается с первого раза.
    if (reason !== 'corpus_changed') {
      delete state.seen[job.jobId]
      remember(job.jobId)
    }
    state.job = null
    await save()
    log.info('analysis_dropped', { number: job.number, reason })
  }

  async function finish(failure) {
    const job = state.job
    await removeFolders(job)
    if (failure) state.lastFailure = { at: nowIso(), number: job.number, code: failure, text: FAILURE_TEXT[failure] }
    else state.lastDone = { at: nowIso(), number: job.number }
    delete state.seen[job.jobId]
    remember(job.jobId)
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
    Object.assign(job, { attempt: 2, errors, stage: 'prepare', upload: null })
    await save()
    return 'now'
  }

  // ── Очередь ───────────────────────────────────────────────────────────────────────────────────────────────────────
  async function pick() {
    await readSidecar()
    publish()
    // Сайдкар не готов — заявку не берём: на портале она остаётся «в очереди».
    if (!sidecar.ready) return 'idle'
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
    for (const id of Object.keys(state.seen)) {
      if (!listed.has(id)) { delete state.seen[id]; dirty = true }
    }
    for (const item of items) {
      if ((skip.get(item.jobId) ?? 0) > now().getTime()) continue
      if (!state.seen[item.jobId]) { state.seen[item.jobId] = nowIso(); dirty = true }
      const look = await exclusive(() => inspectRequest({ root, buffer, requestId: item.requestId, corpusHash: item.corpusHash, fsp }))
      let failure = null
      if (!look.ready) {
        if (look.gone) failure = 'files_missing'
        else if (now().getTime() - Date.parse(state.seen[item.jobId]) >= times.filesWaitMs) failure = 'files_incomplete'
        else {
          logOnce(`wait:${item.jobId}:${look.reason}`, 'info', 'analysis_waiting_files', { number: item.number, reason: look.reason })
          continue
        }
      }
      state.job = {
        jobId: item.jobId, requestId: item.requestId, number: item.number, corpusHash: item.corpusHash, firstSeenAt: state.seen[item.jobId],
        stage: 'claim', failure, items: look.items ?? [], attempt: 1, errors: [], leaseUntil: null, comment: null, task: null, stats: null, upload: null,
      }
      faults = 0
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
      lawyerComment: job.comment,
      errors: job.errors,
    }
  }

  async function prepare() {
    const job = state.job
    const collected = await exclusive(async () => {
      const found = await collectFiles({ root, buffer, requestId: job.requestId, items: job.items, fsp })
      return found.ready ? { ...found, paths: await requestPaths({ root, buffer, requestId: job.requestId, fsp }) } : found
    })
    if (!collected.ready) {
      if (collected.gone) return failWith('files_missing')
      if (now().getTime() - Date.parse(job.firstSeenAt) >= times.filesWaitMs) return failWith('files_incomplete')
      logOnce(`wait:${job.jobId}:${collected.reason}`, 'info', 'analysis_waiting_files', { number: job.number, reason: collected.reason })
      return 'idle'
    }
    const folders = work.job(job.number)
    // Остатки прежней заявки с тем же номером убираются до нового задания.
    for (const dir of [folders.folder, folders.output]) await fsp.rm(dir, { recursive: true, force: true })
    for (const dir of [folders.folder, folders.output]) await fsp.mkdir(dir, { recursive: true })
    job.task = taskOf(job, collected, collected.paths)
    job.stats = collected.stats
    job.stage = 'wait'
    await save()
    await ensureJobFile()
    log.info('analysis_job_written', { number: job.number, attempt: job.attempt, files: collected.files.length })
    return 'poll'
  }

  // job.json может не появиться (обрыв между записью состояния и файла) — пишется из копии.
  async function ensureJobFile() {
    const job = state.job
    const folders = work.job(job.number)
    const present = await readJsonFile(folders.jobFile, { fsp }).catch(() => null)
    if (present?.jobId === job.jobId && present.attempt === job.attempt) return
    for (const dir of [folders.folder, folders.output]) await fsp.mkdir(dir, { recursive: true })
    await atomicWriteFile(folders.jobFile, `${JSON.stringify(job.task, null, 2)}\n`, { fsp })
  }

  async function wait() {
    const job = state.job
    const folders = work.job(job.number)
    await ensureJobFile()
    const dispatch = await readJsonFile(folders.dispatchFile, { fsp }).catch(() => null)
    if (dispatch?.jobId === job.jobId && dispatch.attempt === job.attempt && dispatch.state === 'error') return failWith('agent_unavailable')
    const answer = await readAnswer(folders.resultFile, { fsp })
    const expired = now().getTime() >= Date.parse(job.task.deadlineAt)
    const late = answer.state === 'ok' && answer.data.jobId !== job.jobId && state.finished.includes(answer.data.jobId)
    if (late) logOnce(`late:${answer.data.jobId}`, 'info', 'analysis_late_answer', { number: job.number })
    if (answer.state === 'none' || late) return expired ? failWith('timeout') : 'poll'
    if (answer.state === 'unreadable' && !expired && now().getTime() - answer.mtimeMs < times.settleMs) return 'poll'
    if (answer.state === 'unreadable') return invalid(['result.json не читается как объект JSON'])

    const checked = await checkAnswer({
      data: answer.data, jobId: job.jobId, documentIds: job.task.files.map((f) => f.id), output: folders.output, key: getKey(), fsp,
    })
    const errors = [...checked.errors]
    if (!errors.length && !(await exclusive(() => unchangedFiles(job.stats, fsp)))) {
      errors.push('файлы заявки перемещены или изменены, пока шёл анализ: прочитай задание заново')
    }
    if (errors.length) return invalid(errors)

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
    // Отказ по существу, который повтором не исправить.
    log.error('analysis_refused', { number: job.number, stage: job.stage, http: err.status, code: err.code })
    if (job.stage === 'send' && err.code === 'OSP_UNSUPPORTED_MEDIA_TYPE') return invalid(['портал не принял тип приложенного файла'])
    if (job.stage === 'send' && err.code === 'OSP_FILE_UNAVAILABLE') return failWith('invalid_result')
    if (job.stage === 'claim' || job.stage === 'fail') {
      skip.set(job.jobId, now().getTime() + times.takenSkipMs)
      await drop('refused')
      return 'idle'
    }
    return failWith('internal')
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
      if (!state.job) return await pick()
      // Готовность сайдкара видна в статусе и пока задание в работе.
      await readSidecar()
      const next = await STEPS[state.job.stage]()
      return next
    } catch (err) {
      return onError(err)
    }
  }

  // Продление аренды — отдельным таймером: долгая раскладка файлов, ожидание ответа и отправка его не задерживают.
  async function renew() {
    if (isStopped()) return
    await load()
    const job = state.job
    if (!job || job.stage === 'claim') return
    try {
      const res = await claimCall(job)
      job.leaseUntil = res.body?.leaseUntil ?? job.leaseUntil
      if (state.job === job) await save()
    } catch (err) {
      if (err instanceof AbortedError) throw err
      const reason = !(err instanceof ApiError) ? null
        : isGone(err) ? 'withdrawn'
          : { OSP_ANALYSIS_TAKEN: 'taken', OSP_ANALYSIS_CORPUS_CHANGED: 'corpus_changed', OSP_ANALYSIS_CONFLICT: 'conflict' }[err.code] ?? null
      if (reason) lost = { jobId: job.jobId, reason }
      else log.warn('analysis_renew_failed', { number: job.number, message: err?.message ?? String(err) })
    }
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
