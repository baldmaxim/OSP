// Фоновый воркер импорта «Контур.Фокус» внутри процесса osp-api (этап 2, план §4 пп. 2–6): берёт задания очереди, разбирает XLSX
// в дочернем процессе и применяет отчёт к карточкам одной транзакцией (focusImportStore.apply).
//
//   const focus = createFocusImport({ db, isReadOnly, config: config.focusImport, log, kcAdmin, orgs, sessions })
//   focus.start()                        // такт: первый через 3 с, далее каждые 5 с (реже — 30 с, пока импорт не может работать); wake() — сразу после постановки
//   await focus.worker.tick()            // один такт (тесты)
//   await focus.enqueue(…) / focus.getJob(…) / focus.findJobByKey(…)   // для маршрутов; enqueue будит воркер
//   await focus.stop()
//
// Что обещано (tests/osp-api/focus-import-db.test.mjs, focus-import-app.test.mjs):
//   • захват и применение работают, только если включён флаг и граница выпуска закрепляет защиту колонок (gate); барьер записи и отсутствие
//     схемы (образ выложен до migrate) — простой с одним предупреждением в журнале, процесс не падает. УБОРКА по сроку хранения идёт и когда
//     импорт выключен или граница не закреплена (без захвата, разбора и применения), но не при барьере записи;
//   • сначала слот withWorkbookResource с ограниченным ожиданием, потом атомарный захват задания (SKIP LOCKED); занятый слот — разбор
//     не начинается; слот держится до close дочернего процесса (holdUntil) и освобождается сразу после разбора: применение идёт вне слота;
//   • постоянная ошибка файла (не XLSX, нет обязательных столбцов, пределы, предел кучи разбора parse_memory) — failed сразу; временный
//     сбой разбора (время, падение процесса, снятие его внешним сигналом) — повтор с задержкой, пока есть попытки; остановка службы
//     возвращает задание с попыткой;
//   • занятая карточка («Обмен справочников») или таблица: применение откатывается и повторяется В ПРОЦЕССЕ (разобранный файл в памяти, срок
//     захвата продлевается) с паузами applyRetryDelaysMs; не помогло — задание уходит в очередь с отложением и ВОЗВРАТОМ попытки (бюджет попыток
//     не тратится), число отложений ограничено (maxDeferrals, хранится в result задания до завершения): затем failed/apply_busy;
//   • ошибка данных или ограничения базы при применении (SQLSTATE классов 22 и 23) — failed/apply_failed сразу, пакет откатился целиком;
//   • задание сотрудника (этап 3) применяется, только пока у владельца действуют права и допуск: подтверждённый отказ (право снято, учётка
//     выключена, допуск СУ-10 закрыт или сменён, СУ-10 ответил «нет») — failed/actor_forbidden сразу, файл очищен, карточки не тронуты (отзыв
//     допуска фиксируется до отказа). Временный сбой (СУ-10 не ответил, связь или права заняты чужой правкой) — тот же отложенный повтор
//     с возвратом попытки, что и занятые карточки; по исчерпании лимита отложений — failed/apply_unavailable (СУ-10) либо apply_busy;
//   • прочие сбои применения не оставляют задание «висеть» до конца срока захвата: база недоступна (обрыв, перегрузка и т. п., см.
//     unavailable) или импорт выключили — возврат в очередь с попыткой; обрывы связи расходуют тот же лимит отложений, что и занятые карточки,
//     и по его исчерпании дают failed/apply_unavailable (занятые карточки — apply_busy); тайм-аут и ошибка кода — повтор с задержкой, попытка НЕ
//     возвращается (следующий захват — новая попытка), исчерпаны — failed/apply_failed. Взаимная блокировка (40P01) хранилище переводит в busy
//     (откат и отложенный повтор с возвратом попытки). Исключение — барьер записи: писать нельзя, задание ждёт конца срока захвата;
//   • база ещё не принимает расширенные сведения (образ выложен раньше migrate: нет колонки focus_details — до 20270405, или сведения больше
//     прежнего предела 262144 — до 20270410): failed/details_unavailable сразу, без повторов, файл очищен, карточки не тронуты (пакет откатился
//     целиком), воркер НЕ простаивает; после migrate файл загружают заново. Расширенные сведения есть у каждой строки и реестровой выгрузки,
//     поэтому без колонки (до 20270405) она закрывается так же; при прежнем пределе (20270405 без 20270410) принимается, если сведения каждой
//     карточки пакета в него укладываются. Нет схемы совсем — пауза до повторной проверки (schemaRecheckMs) и отложение реестровых заданий;
//   • запись воркера допустима, только пока задание running, токен свой и срок не истёк; иначе попытка завершается локально;
//   • журнал: id задания, коды и счётчики — без ключа, байтов, значений ячеек и ИНН.
import { dbUnavailable } from './db.js'
import { createAccessGrants, checkSubjectAccess } from './auth/accessGrants.js'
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
  // Занята карточка или таблица: применение повторяется в процессе (разобранный файл в памяти, срок захвата продлевается) с этими паузами,
  // и только потом задание уходит в очередь с отложением — иначе каждое отложение заново разбирало бы файл под общим слотом книг.
  applyRetryDelaysMs: Object.freeze([2_000, 4_000, 8_000, 15_000, 30_000]),
  deferralBaseMs: 5_000, // отложение: 5, 10, 20, 40 с … не больше deferralMaxMs
  deferralMaxMs: 60_000,
  maxDeferrals: 20,
  idleTickMs: 30_000, // такт, пока импорт не включён (идёт только уборка)
})
// Временные сбои разбора: повтор, пока есть попытки. Остальные коды ошибок файла — постоянные, в том числе parse_memory (предел кучи V8:
// тот же файл упрётся в него снова, а каждый повтор — тяжёлый прогон под общим слотом книг). Снятие процесса внешним сигналом
// (OOM-killer контейнера) приходит как parse_crashed — это временный сбой.
const TRANSIENT_PARSE = new Set(['parse_timeout', 'parse_crashed'])
const silent = { info() {}, warn() {} }
const DEFER_MESSAGES = Object.freeze({
  busy: 'focus import: карточки или права заняты, применение отложено',
  unavailable: 'focus import: база недоступна, применение отложено',
  access: 'focus import: допуск сотрудника в СУ-10 проверить не удалось, применение отложено',
  schema: 'focus import: в базе нет нужной схемы (образ выложен раньше migrate), применение отложено',
})

// База «недоступна» для применения — временная неготовность, а не вина файла: общий классификатор db.js (обрыв связи, реплика, остановка сервера) плюс
// то, что он не охватывает, потому что для других модулей это обычная ошибка запроса: нехватка ресурсов сервера (класс 53: число подключений,
// диск, память), сбой оператора или системы (класс 58), 57P04/57P05 (база удалена, сеанс закрыт по простою), 25P03 (простой в транзакции) и
// соединение прошлого поколения (OSP_DB_STALE). db.js не меняем: его classifier решает судьбу запросов пользователей.
const UNAVAILABLE_EXTRA = new Set(['57P04', '57P05', '25P03', 'OSP_DB_STALE'])
export function unavailable(err) {
  if (dbUnavailable(err)) return true
  const code = String(err?.code ?? '')
  return code.startsWith('53') || code.startsWith('58') || UNAVAILABLE_EXTRA.has(code)
}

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
  let quiet = false // последний такт ничего не мог делать (импорт выключен, барьер, нет схемы): следующий — реже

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

  // Отложение через очередь с возвратом попытки. Лимит отложений общий (result.deferrals); по исчерпании код называет причину последнего сбоя:
  // apply_busy — карточки, таблица, связь или права заняты, apply_unavailable — база или СУ-10 (проверка допуска сотрудника) недоступны.
  async function deferApply(job, kind = 'busy') {
    if (job.deferrals >= o.maxDeferrals) {
      const code = kind === 'busy' ? 'apply_busy' : 'apply_unavailable'
      const ok = await store.fail(job, code)
      logger.warn({ job: job.id, code, deferrals: job.deferrals, written: ok }, 'focus import: лимит отложений исчерпан, задание закрыто')
      return ok ? 'failed' : 'lost'
    }
    const delay = Math.min(o.deferralMaxMs, o.deferralBaseMs * 2 ** job.deferrals)
    const ok = await store.requeue(job, { delayMs: delay, refund: true, deferral: true })
    logger.info({ job: job.id, kind, deferrals: job.deferrals + 1, delayMs: delay, written: ok }, DEFER_MESSAGES[kind] ?? DEFER_MESSAGES.busy)
    return ok ? 'deferred' : 'lost'
  }

  // Пауза, которую прерывает остановка службы. Подписка на abort снимается при любом исходе, иначе она копилась бы на каждую паузу.
  const pause = (ms) => new Promise((resolve) => {
    let t
    const done = () => {
      clearTimeout(t)
      controller.signal.removeEventListener('abort', done)
      resolve()
    }
    t = setTimeout(done, ms)
    t.unref?.()
    controller.signal.addEventListener('abort', done, { once: true })
  })

  // Применение с повторами в процессе, пока карточка или таблица заняты («Обмен справочников» и др.) или СУ-10 не ответил на проверку допуска
  // сотрудника: файл уже разобран и лежит в памяти, срок захвата продлевается отдельной записью с проверкой токена и срока. Не вышло — отложение
  // через очередь (с новым разбором).
  async function applyWithRetries(job, parsed) {
    for (let i = 0; ; i++) {
      try {
        return await store.apply(job, parsed)
      } catch (err) {
        if ((err?.code !== 'busy' && err?.code !== 'access_unavailable') || i >= o.applyRetryDelaysMs.length || controller.signal.aborted) throw err
        if (!(await store.extendLease(job))) throw Object.assign(new Error('lease lost'), { code: 'lease_lost' })
        await pause(o.applyRetryDelaysMs[i])
        if (controller.signal.aborted) throw err
      }
    }
  }

  // База ещё не принимает расширенные сведения: повтор до migrate даст то же — задание закрывается сразу, воркер на паузу не встаёт.
  // Запись не прошла (база недоступна) — исходная ошибка уходит дальше, задание дождётся конца срока захвата.
  async function closeDetailsUnavailable(job, err) {
    let ok
    try { ok = await store.fail(job, 'details_unavailable') } catch { throw err }
    logger.warn({ job: job.id, code: 'details_unavailable', written: ok }, 'focus import: расширенные сведения база пока не принимает, задание закрыто')
    return ok ? 'failed' : 'lost'
  }

  // Сбой применения, которого нет среди обычных исходов. Что безопасно записать, зависит от причины:
  //   • барьер записи — писать нельзя вовсе (так задумано: переносу данных не должна мешать запись состояния очереди); задание остаётся
  //     running до конца срока захвата, и попытка расходуется — редкий случай, повторять нечем;
  //   • база недоступна (unavailable) — вернуть задание с попыткой, если запись пройдёт (нет — срок захвата истечёт сам); общий лимит отложений;
  //   • импорт выключили (флаг, граница) — вернуть задание с попыткой: оно дождётся включения;
  //   • прочее (тайм-аут команды, ошибка кода) — повтор с задержкой; попытка не возвращается (следующий захват — новая попытка): пока
  //     попытки есть, затем apply_failed. Взаимная блокировка (40P01) сюда не доходит: хранилище переводит её в busy (отложение с возвратом попытки).
  async function onApplyError(job, err, parsed) {
    if (err?.code === 'barrier') throw err
    const safe = async (write) => { try { return await write() } catch { return null } }
    if (err?.code === 'schema_missing') {
      // Детальная выгрузка одной компании (kind: 'company') без схемы: задание закрывается сразу — failed/details_unavailable с понятным текстом
      // «повторите позже» — и воркер НЕ встаёт на паузу: реестровые выгрузки не должны задерживаться из-за детальных. Если схемы нет целиком,
      // следующее реестровое задание упадёт тем же schema_missing и поставит паузу, как раньше. Отсутствие самой колонки или прежний предел
      // хранилище называет само (details_unavailable, applyJob).
      if (parsed?.kind === 'company') return closeDetailsUnavailable(job, err)
      // Реестровое задание: схемы нет совсем (образ выложен раньше migrate). Карточки не тронуты (пакет откатился). Задание — в очередь с возвратом
      // попытки и отложением (иначе оно висело бы running до конца срока захвата, а попытки сгорали); по исчерпании лимита отложений —
      // failed/apply_unavailable. Воркер при этом ждёт схему (schemaRecheckMs), как и раньше.
      await safe(() => deferApply(job, 'schema'))
      throw err
    }
    if (err?.code === 'disabled') {
      await safe(() => store.requeue(job, { delayMs: 0, refund: true }))
      throw err
    }
    if (unavailable(err)) {
      const outcome = await safe(() => deferApply(job, 'unavailable'))
      if (outcome) return outcome
      throw err
    }
    logger.warn({ job: job.id, code: errorCode(err), attempt: job.attempts }, 'focus import: применение не удалось')
    if (job.attempts < job.maxAttempts) {
      const delay = o.retryDelaysMs[Math.min(job.attempts - 1, o.retryDelaysMs.length - 1)] ?? 0
      const ok = await safe(() => store.requeue(job, { delayMs: delay }))
      if (ok === null) throw err
      return ok ? 'requeued' : 'lost'
    }
    const ok = await safe(() => store.fail(job, 'apply_failed'))
    if (ok === null) throw err
    return ok ? 'failed' : 'lost'
  }

  async function applyJob(job, parsed) {
    try {
      const res = await applyWithRetries(job, parsed)
      logger.info({ job: job.id, outcome: res.outcome, ...(res.counts ? { rows: res.counts.rows, updated: res.counts.updated, unchanged: res.counts.unchanged, skipped: res.counts.skippedRows, ...(res.counts.detailsUpdated ? { detailsUpdated: res.counts.detailsUpdated } : {}), ...(res.counts.warned ? { warned: res.counts.warned } : {}) } : { code: res.code }) },
        'focus import: задание завершено')
      return res.outcome
    } catch (err) {
      if (err?.code === 'busy') return deferApply(job)
      if (err?.code === 'access_unavailable') return deferApply(job, 'access')
      if (err?.code === 'details_unavailable') return closeDetailsUnavailable(job, err)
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
      // и израсходованных попыток незачем — задание закрывается сразу, пакет откатился целиком.
      if (/^(22|23)/.test(String(err?.code ?? ''))) {
        const ok = await store.fail(job, 'apply_failed')
        logger.warn({ job: job.id, code: errorCode(err), written: ok }, 'focus import: база отвергла запись, задание закрыто')
        return ok ? 'failed' : 'lost'
      }
      return onApplyError(job, err, parsed)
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
        const child = parseChild(job.bytes, { timeoutMs: o.parseTimeoutMs, signal: controller.signal, reportDate: job.reportDate })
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
    quiet = false
    if (stopped) return stats
    // Барьер записи останавливает всё, в том числе уборку.
    if (isReadOnly({ fresh: true })) { idle('barrier'); quiet = true; return stats }
    if (now() < schemaMissingUntil) { quiet = true; return stats }
    const g = gate.resolve()
    try {
      // Уборка по сроку хранения — всегда, даже если импорт выключен или граница не закреплена (без захвата, разбора и применения): файлы
      // и записи заданий не должны жить дольше срока из-за того, что воркер сейчас не работает.
      await maybeCleanup()
      if (!g.ok) {
        if (g.reason !== 'flag_off') idle(`gate_${g.reason}`)
        quiet = true
        return stats
      }
      for (let i = 0; i < o.maxJobsPerTick && !stopped; i++) {
        if (!(await store.hasWork())) break
        const outcome = await processOne()
        if (outcome === 'idle' || outcome === 'slot_busy') break
        stats.processed += 1
        stats.outcomes.push(outcome)
      }
      active()
    } catch (err) {
      quiet = true
      if (err?.code === 'schema_missing') {
        // Выключенному импорту схема не обязана быть: без предупреждений и с редкой повторной проверкой.
        schemaMissingUntil = now() + (g.reason === 'flag_off' ? o.cleanupEveryMs : o.schemaRecheckMs)
        if (g.reason !== 'flag_off') idle('schema_missing')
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
        const wait = wakeRequested ? 0 : quiet ? o.idleTickMs : o.tickMs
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
//   Для заданий сотрудников со входом через СУ-10 (применение только при действующем допуске):
//   kcAdmin — служебный клиент Admin API СУ-10 (createKcAdmin), orgs — createOrgs (правило организации), sessions — createSessions (отзыв сессий
//   СУ-10 при закрытии допуска), issuer — настроенный издатель СУ-10 (задание другого издателя живьём не проверяется — откладывается).
//   Чего нет — того канала нет: проверка недоступна, такое задание откладывается, а не применяется и не закрывается. access — готовое
//   { grants, check } вместо сборки из kcAdmin/orgs/sessions (тесты).
export function createFocusImport({ db, isReadOnly = () => false, config = {}, log = null, now = Date.now, parseChild, options = {}, kcAdmin = null, orgs = null, sessions = null, issuer = null, access = null }) {
  const gate = createFocusImportGate({ enabled: config.enabled, readOnlyFile: config.readOnlyFile, capabilitiesFile: config.capabilitiesFile })
  const ssoAccess = access ?? (sessions ? {
    grants: createAccessGrants({ sessions }),
    check: (args) => (kcAdmin && orgs && (!issuer || issuer === args.issuer)
      ? checkSubjectAccess({ db, orgs, kcAdmin, log, ...args })
      : Promise.resolve('unavailable')),
  } : null)
  const store = createFocusImportStore({ db, gate, isReadOnly, now, log, options: options.store, access: ssoAccess })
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
    findJobByKey: store.findJobByKey,
    // Воркер запускается и при выключенном импорте: он только убирает записи заданий и файлы по сроку хранения.
    start: () => worker.start(),
    stop: () => worker.stop(),
  })
}
