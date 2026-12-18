// Фоновый воркер импорта «Контур.Фокус» внутри процесса osp-api (этап 2, план §4 пп. 2–6): берёт задания очереди, разбирает XLSX
// в дочернем процессе и применяет отчёт к карточкам одной транзакцией (focusImportStore.apply).
//
//   const focus = createFocusImport({ db, isReadOnly, config: config.focusImport, log })
//   focus.start()                        // такт OSP_FOCUS_IMPORT=1: первый через 3 с, далее каждые 5 с; wake() — сразу после постановки
//   await focus.worker.tick()            // один такт (тесты)
//   await focus.enqueue(…) / focus.getJob(…)   // для маршрутов; enqueue будит воркер
//   await focus.stop()
//
// Что обещано (tests/osp-api/focus-import-worker.test.mjs):
//   • воркер работает, только если включён флаг и граница выпуска закрепляет защиту колонок (gate); барьер записи и отсутствие схемы
//     (образ выложен до migrate) — простой с одним предупреждением в журнале, процесс не падает;
//   • сначала слот withWorkbookResource с ограниченным ожиданием, потом атомарный захват задания (SKIP LOCKED); занятый слот — разбор
//     не начинается; слот держится до close дочернего процесса (holdUntil);
//   • постоянная ошибка файла (не XLSX, нет обязательных столбцов, пределы) — failed сразу; временный сбой разбора (время, память,
//     падение процесса) — повтор с задержкой, пока есть попытки; остановка службы возвращает задание с попыткой;
//   • ошибка данных или ограничения базы при применении (SQLSTATE классов 22 и 23) — failed/apply_failed сразу, пакет откатился целиком;
//   • занятая карточка («Обмен справочников») или таблица — откат применения и отложенный повтор с ВОЗВРАТОМ попытки: бюджет попыток
//     не тратится, но число отложений ограничено (maxDeferrals, хранится в result задания до завершения): затем failed apply_busy;
//   • запись воркера допустима, только пока задание running, токен свой и срок не истёк; иначе попытка завершается локально;
//   • журнал: id задания, коды и счётчики — без ключа, байтов, значений ячеек и ИНН.
import { WorkbookResourceError, withWorkbookResource } from './workbookResource.js'
import { runFocusParseChild } from './focus/index.js'
import { createFocusImportGate } from './focusImportGate.js'
import { createFocusImportStore } from './focusImportStore.js'

export const FOCUS_WORKER_DEFAULTS = Object.freeze({
  tickMs: 5_000,
  firstDelayMs: 3_000,
  slotWaitMs: 5_000, // ожидание общего слота книг; занят — такт пропускается
  parseTimeoutMs: 120_000, // предел разбора (запас срока захвата — leaseSeconds хранилища)
  maxJobsPerTick: 5,
  cleanupEveryMs: 600_000,
  schemaRecheckMs: 60_000,
  stopWaitMs: 30_000,
  retryDelaysMs: Object.freeze([60_000, 300_000]), // после 1-й и 2-й неудачной попытки разбора
  deferralBaseMs: 5_000, // отложенный повтор: 5, 10, 20, 40 с … не больше deferralMaxMs
  deferralMaxMs: 60_000,
  maxDeferrals: 20,
})
// Временные сбои разбора: повтор, пока есть попытки. Остальные коды ошибок файла — постоянные.
const TRANSIENT_PARSE = new Set(['parse_timeout', 'parse_memory', 'parse_crashed'])
const silent = { info() {}, warn() {} }

export function createFocusImportWorker({ store, gate, isReadOnly = () => false, log = null, now = Date.now, parseChild = runFocusParseChild, options = {} }) {
  if (!store || !gate) throw new Error('focusImportWorker: нужны store и gate')
  const o = { ...FOCUS_WORKER_DEFAULTS, ...options }
  const logger = log || silent
  const controller = new AbortController()
  let inFlight = null
  let timer = null
  let started = false
  let wakeRequested = false
  let stopped = false
  let lastCleanup = -Infinity
  let schemaMissingUntil = 0
  let idleReason = null

  // Простой пишет одно предупреждение на смену причины, а не по строке на такт.
  const idle = (reason) => {
    if (idleReason !== reason) {
      idleReason = reason
      logger.warn({ reason }, 'focus import: воркер простаивает')
    }
  }
  const active = () => { idleReason = null }
  const errorCode = (err) => String(err?.code || err?.name || 'error').slice(0, 40)

  async function onParseFailure(job, code) {
    if (code === 'parse_aborted') {
      // Остановка службы: попытка возвращается, задание ждёт следующего запуска.
      await store.requeue(job, { delayMs: 0, refund: true })
      return 'requeued'
    }
    if (TRANSIENT_PARSE.has(code) && job.attempts < job.maxAttempts) {
      const delay = o.retryDelaysMs[Math.min(job.attempts - 1, o.retryDelaysMs.length - 1)] ?? 0
      const ok = await store.requeue(job, { delayMs: delay })
      logger.info({ job: job.id, code, attempt: job.attempts, written: ok }, 'focus import: временный сбой разбора, повтор позже')
      return ok ? 'requeued' : 'lost'
    }
    const ok = await store.fail(job, code)
    logger.info({ job: job.id, code, written: ok }, 'focus import: файл не принят')
    return ok ? 'failed' : 'lost'
  }

  async function deferApply(job) {
    if (job.deferrals >= o.maxDeferrals) {
      const ok = await store.fail(job, 'apply_busy')
      logger.warn({ job: job.id, deferrals: job.deferrals, written: ok }, 'focus import: карточки заняты слишком долго, задание закрыто')
      return ok ? 'failed' : 'lost'
    }
    const delay = Math.min(o.deferralMaxMs, o.deferralBaseMs * 2 ** job.deferrals)
    const ok = await store.requeue(job, { delayMs: delay, refund: true, deferral: true })
    logger.info({ job: job.id, deferrals: job.deferrals + 1, delayMs: delay, written: ok }, 'focus import: карточки заняты, применение отложено')
    return ok ? 'deferred' : 'lost'
  }

  async function applyJob(job, parsed) {
    try {
      const res = await store.apply(job, parsed)
      logger.info({ job: job.id, outcome: res.outcome, ...(res.counts ? { rows: res.counts.rows, updated: res.counts.updated, unchanged: res.counts.unchanged, skipped: res.counts.skippedRows } : { code: res.code }) },
        'focus import: задание завершено')
      return res.outcome
    } catch (err) {
      if (err?.code === 'busy') return deferApply(job)
      if (err?.code === 'lease_lost') {
        logger.warn({ job: job.id }, 'focus import: захват потерян, попытка завершена локально')
        return 'lost'
      }
      if (err?.code === 'commit_uncertain') {
        // Потеря ответа после COMMIT разрешается чтением терминального статуса.
        const done = await store.outcome(job.id)
        logger.warn({ job: job.id, status: done?.status ?? 'running' }, 'focus import: подтверждение COMMIT потеряно')
        return done ? done.status : 'unknown'
      }
      // Ошибка данных или ограничения базы (классы 22 и 23) для этого файла детерминирована: повтор даст то же, а ждать конца срока захвата
      // и израсходованных попыток незачем — задание закрывается сразу, пакет откатился целиком. Блокировки, обрывы и прочее — временные.
      if (/^(22|23)/.test(String(err?.code ?? ''))) {
        const ok = await store.fail(job, 'apply_failed')
        logger.warn({ job: job.id, code: errorCode(err), written: ok }, 'focus import: база отвергла запись, задание закрыто')
        return ok ? 'failed' : 'lost'
      }
      throw err
    }
  }

  // Одно задание → 'idle' (нечего брать) | 'slot_busy' | 'succeeded' | 'failed' | 'requeued' | 'deferred' | 'lost' | 'unknown'.
  async function processOne() {
    let job = null
    let parsed
    try {
      parsed = await withWorkbookResource(async (holdUntil) => {
        job = await store.claim()
        if (!job) return null
        const child = parseChild(job.bytes, { timeoutMs: o.parseTimeoutMs, signal: controller.signal })
        holdUntil(child) // слот — до close дочернего процесса, даже если ожидание оборвётся
        return child
      }, { waitMs: o.slotWaitMs, signal: controller.signal })
    } catch (err) {
      if (err instanceof WorkbookResourceError) return err.code === 'busy' ? 'slot_busy' : 'idle'
      if (!job) throw err
      // Захват был, а разбор сорвался в нашем коде: временный сбой.
      logger.warn({ job: job.id, code: errorCode(err) }, 'focus import: разбор не запущен')
      parsed = { ok: false, code: 'parse_crashed' }
    }
    if (!job) return 'idle'
    job.bytes = null // файл дальше не нужен: память освобождается до применения
    if (!parsed.ok) return onParseFailure(job, parsed.code)
    return applyJob(job, parsed)
  }

  async function maybeCleanup() {
    if (now() - lastCleanup < o.cleanupEveryMs) return
    lastCleanup = now()
    const res = await store.cleanup()
    if (res.failed || res.removed) logger.info({ failed: res.failed, removed: res.removed }, 'focus import: уборка очереди')
  }

  async function run() {
    const stats = { processed: 0, outcomes: [] }
    if (stopped) return stats
    const g = gate.resolve()
    if (!g.ok) { idle(`gate_${g.reason}`); return stats }
    if (isReadOnly({ fresh: true })) { idle('barrier'); return stats }
    if (now() < schemaMissingUntil) return stats
    try {
      await maybeCleanup()
      for (let i = 0; i < o.maxJobsPerTick && !stopped; i++) {
        if (!(await store.hasWork())) break
        const outcome = await processOne()
        if (outcome === 'idle' || outcome === 'slot_busy') break
        stats.processed += 1
        stats.outcomes.push(outcome)
      }
      active()
    } catch (err) {
      if (err?.code === 'schema_missing') {
        schemaMissingUntil = now() + o.schemaRecheckMs
        idle('schema_missing')
      } else if (err?.code === 'barrier') idle('barrier')
      else if (err?.code === 'disabled') idle(`gate_${err.reason || 'disabled'}`)
      else if (!controller.signal.aborted) logger.warn({ code: errorCode(err) }, 'focus import: такт не удался')
    }
    return stats
  }

  function tick() {
    if (!inFlight) inFlight = run().finally(() => { inFlight = null })
    return inFlight
  }
  function schedule(ms) {
    if (!started || stopped || timer !== null) return
    timer = setTimeout(async () => {
      timer = null
      try { await tick() } catch (err) {
        // Такт уже ловит свои ошибки; сюда попадает только непредвиденное — служба из-за него не падает.
        if (!controller.signal.aborted) logger.warn({ code: errorCode(err) }, 'focus import: такт прерван')
      } finally {
        const wait = wakeRequested ? 0 : o.tickMs
        wakeRequested = false
        schedule(wait)
      }
    }, ms)
    timer.unref?.()
  }

  return Object.freeze({
    options: o,
    tick,
    start() {
      if (started || stopped) return
      started = true
      schedule(o.firstDelayMs)
    },
    // После постановки: не ждать конца такта.
    wake() {
      if (!started || stopped) return
      if (inFlight) { wakeRequested = true; return }
      clearTimeout(timer)
      timer = null
      schedule(0)
    },
    async stop() {
      stopped = true
      started = false
      controller.abort()
      clearTimeout(timer)
      timer = null
      if (inFlight) {
        let to
        await Promise.race([inFlight, new Promise((resolve) => { to = setTimeout(resolve, o.stopWaitMs); to.unref?.() })])
        clearTimeout(to)
      }
    },
  })
}

// Хранилище, граница выпуска и воркер вместе: то, что создаёт app.js и чем пользуются маршруты.
//   config — config.focusImport + readOnlyFile: { enabled, capabilitiesFile, readOnlyFile }
export function createFocusImport({ db, isReadOnly = () => false, config = {}, log = null, now = Date.now, parseChild, options = {} }) {
  const gate = createFocusImportGate({ enabled: config.enabled, readOnlyFile: config.readOnlyFile, capabilitiesFile: config.capabilitiesFile })
  const store = createFocusImportStore({ db, gate, isReadOnly, now, log, options: options.store })
  const worker = createFocusImportWorker({ store, gate, isReadOnly, log, now, parseChild, options: options.worker })
  // Срок захвата обязан покрывать разбор целиком и запас на применение: иначе живую попытку перехватит другая.
  if (store.options.leaseSeconds * 1000 < worker.options.parseTimeoutMs + 60_000) {
    throw new Error('focusImport: срок захвата (leaseSeconds) меньше срока разбора (parseTimeoutMs) с запасом на применение')
  }
  return Object.freeze({
    gate,
    store,
    worker,
    // Постановка будит воркер: задание обрабатывается без ожидания такта.
    async enqueue(input, opts) {
      const res = await store.enqueue(input, opts)
      worker.wake()
      return res
    },
    getJob: store.getJob,
    start: () => { if (gate.enabled) worker.start() },
    stop: () => worker.stop(),
  })
}
