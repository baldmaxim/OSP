// Связка ядра: настройки, ключ, журнал, замок, буфер, клиент API и цикл. Команды once и run (lib/cli.js)
// и тесты работают через эти две функции; все внешние зависимости внедряются.
//
//   runOnce(opts) -> { exitCode, outcome, result, stopped }     один цикл
//   runLoop(opts) -> { exitCode }                               цикл каждые pollMinutes до сигнала остановки
//
// opts: { config, paths, secret, signal, fetchImpl, sleep, now, apply, reconcile, makeApply, makeReconcile, env, pollMs,
//         apiOptions, platform, aiDeps, notifyDeps, analysisDeps, onReady, onStopRequest, lockAddress }
//   onStopRequest — вызывается, когда установщик шлёт в канал замка команду stop (lock.js): cli останавливает run так же,
//   как по сигналу. lockAddress — адрес замка вместо именованного канала (тесты).
//   apply и reconcile — готовые функции (cycle.js); makeApply и makeReconcile — фабрики, которым передаётся
//   { api, buffer, log, config, paths }: клиент API, узкий фасад буфера (buffer.facade()), журнал, настройки и пути.
//   Так этап 6 получает доступ к API и буферу, когда ключ, замок и буфер уже готовы. Без makeApply и apply работает
//   настоящая раскладка заявок (apply.js) и шаг 0 (reconcile.js); makeApply: null отключает их (тесты ядра).
//
// Остановка опроса. 401 с кодом ключа (OSP_API_KEY_MISSING|INVALID|REVOKED|EXPIRED|REMOVED), 403 с OSP_API_KEY_SCOPE
// (ТЗ, п. 4.8) и отсутствие ключа останавливают опрос; 401 и 403 без таких кодов (прокси, nginx) — обычная ошибка
// цикла, опрос продолжается. Retry-After дольше интервала откладывает следующий цикл на это время. Остановка: в status.json появляется
// «опрос остановлен: <текст сервера>», запросов к порталу больше нет. В `run` процесс остаётся жить и раз в интервал
// проверяет, не заменили ли ключ (set-key): новый ключ снимает остановку без перезапуска. Тот же ключ остановку не
// снимает — отозванный ключ не гоняют по порталу.
//
// Очередь ИИ (ai.js). Заявки ставятся в очередь из apply (обёртка над apply любого происхождения); команду ИИ запускает только
// `run`, в этом же процессе, не дожидаясь циклов опроса (цикл лишь «толкает» исполнителя); `once` очередь пополняет, команду не
// запускает. aiDeps — подмены исполнителя (spawn, terminate, setTimer, timeoutMs, retryMs, env…), notifyDeps — подмены уведомления
// (platform, spawn, env). Остановка (сигнал, выход): команда ИИ завершается раньше, чем снимается замок.
// «ИИ-анализ» (analysis.js, настройка analysis.enabled): служба работает только в `run`, своими таймерами, рядом с циклом.
// Общее у них — клиент API и взаимное исключение: пока цикл раскладывает файлы, служба не собирает пути. analysisDeps —
// подмены службы (timings, now…).
// Уведомление (notify.js): при остановке опроса из-за ключа, один раз на остановку; только `run` (в `once` человек видит код 3 и
// текст в консоли).
//
// Коды выхода: 0 — цикл завершён (или остановка по сигналу), 1 — ошибка или неполный цикл, 3 — опрос остановлен
// (ключ не принят), 4 — уже запущена другая копия.
import { ApiAuthError, createApiClient } from './api.js'
import { createAnalysisService } from './analysis.js'
import { makeApply as defaultMakeApply } from './apply.js'
import { makeReconcile as defaultMakeReconcile } from './reconcile.js'
import { createAiService } from './ai.js'
import { createBuffer } from './buffer.js'
import { proxyActive } from './config.js'
import { runCycle } from './cycle.js'
import { acquireLock, LockHeldError } from './lock.js'
import { createLogger, createStatus, patchStatusFile } from './log.js'
import { createNotifier, stopNotice } from './notify.js'
import { AbortedError, createMutex, sleep as defaultSleep } from './util.js'
import { VERSION } from './version.js'

export const EXIT = { OK: 0, ERROR: 1, USAGE: 2, STOPPED: 3, LOCKED: 4 }

async function openRuntime(opts) {
  const {
    config, paths, secret, fetchImpl = globalThis.fetch, sleep = defaultSleep, now = () => new Date(),
    makeApply, makeReconcile, env = process.env, apiOptions = {}, platform = process.platform, signal,
    aiDeps = {}, notifyDeps = {}, analysisDeps = {}, background = false,
  } = opts
  let { apply, reconcile } = opts
  let currentKey = await secret.load().catch((err) => ({ error: err }))
  const keyFailure = currentKey && typeof currentKey === 'object' ? currentKey.error : null
  if (keyFailure) currentKey = null
  const secrets = () => [currentKey]

  const log = createLogger({ dir: paths.logDir, now, secrets })
  const status = await createStatus({ file: paths.statusFile, now, secrets })
  const buffer = createBuffer({ root: config.root, log, platform })

  // Сбой подготовки (нет диска архива, нет прав на папку) — в журнал и в статус, чтобы его увидел человек.
  const startFailed = async (err) => {
    log.error('start_failed', { message: err?.message ?? String(err), code: err?.code ?? null })
    await status.update((s) => { s.state = 'error' })
    await status.addError({ message: `Запуск не удался: ${err?.message ?? err}`, kind: 'start' })
  }
  let lock
  try {
    await buffer.init()
    lock = await acquireLock({ dir: buffer.dir, platform, now: () => now().getTime(), address: opts.lockAddress, onStop: opts.onStopRequest })
  } catch (err) {
    if (err instanceof LockHeldError) {
      log.warn('lock_held', { message: err.message })
      // Видно и в статусе: иначе при «призрачном» замке человек не узнает, почему программа не работает.
      await patchStatusFile(paths.statusFile, { otherInstance: { at: now().toISOString(), message: err.message } }, { now }).catch(() => {})
    } else await startFailed(err)
    throw err
  }
  let counts
  try {
    await buffer.cleanTemp()
    counts = await buffer.load()
  } catch (err) {
    await lock.release()
    await startFailed(err)
    throw err
  }

  const api = createApiClient({
    baseUrl: config.apiBase,
    getKey: () => currentKey,
    fetchImpl, sleep, now: () => now().getTime(),
    onRetry: (info) => log.warn('api_retry', info),
    ...apiOptions,
  })

  // Очередь ИИ: ставится из apply (обёртка ниже), исполнитель работает только в `run` (background).
  const ai = createAiService({
    dir: buffer.dir, config, buffer: buffer.facade(), log, now, secrets, run: background, env, platform, lastRun: status.data.ai?.lastRun ?? null,
    onChange: (snapshot) => { void status.update((s) => { s.ai = snapshot }) },
    ...aiDeps,
  })
  try {
    await ai.load()
  } catch (err) {
    await lock.release()
    await startFailed(err)
    throw err
  }
  // Уведомление об остановке опроса — только в `run`, и только на Windows (notify.js).
  const notifier = background ? createNotifier({ platform, env, log, secrets, ...notifyDeps }) : null
  const notices = new Set()
  const announce = (text) => {
    if (!notifier?.enabled) return
    const pending = notifier.notify({ text, signal }).catch(() => false).finally(() => notices.delete(pending))
    notices.add(pending)
  }

  const hookDeps = { api, buffer: buffer.facade(), log, config, paths }
  // Настоящая раскладка (apply.js) и шаг 0 (reconcile.js) включены, пока не подставлены свои apply или makeApply; makeApply: null
  // отключает обе (тесты ядра).
  const realLayout = apply === undefined && makeApply === undefined
  apply = apply ?? (makeApply === undefined ? defaultMakeApply : makeApply)?.(hookDeps)
  reconcile = reconcile ?? (makeReconcile === undefined ? (realLayout ? defaultMakeReconcile : null) : makeReconcile)?.(hookDeps)

  apply = ai.wrapApply(apply)

  const analysisOn = config.analysis?.enabled === true
  const exclusive = createMutex()
  let stopped = null
  const analysis = background && analysisOn ? createAnalysisService({
    api, buffer: buffer.facade(), config, log, syncDir: buffer.dir, now, getKey: () => currentKey, isStopped: () => stopped !== null,
    exclusive, onStatus: (snapshot) => { void status.update((s) => { s.analysis = snapshot }) }, ...analysisDeps,
  }) : null

  log.info('start', { version: VERSION, pid: process.pid, apiBase: config.apiBase, root: config.root, pollMinutes: config.pollMinutes, ...counts })
  if (config.proxy && !proxyActive({ env })) {
    log.warn('proxy_not_active', { message: 'Прокси задан в настройках, но программа запущена без --use-env-proxy: запросы идут напрямую' })
  }
  await status.update((s) => {
    s.version = VERSION
    s.pid = process.pid
    s.startedAt = now().toISOString()
    s.state = 'idle'
    if (!analysisOn) s.analysis = { enabled: false }
  })

  const stop = async (reason, message, extra = {}) => {
    stopped = { reason, failedKey: currentKey, message }
    log.error('polling_stopped', { reason, message, ...extra })
    await status.update((s) => {
      s.state = 'stopped'
      s.progress = null
      s.stopped = { at: now().toISOString(), reason, message: `опрос остановлен: ${message}`, http: extra.http ?? null, code: extra.code ?? null }
    })
    await status.addError({ message, http: extra.http ?? null, code: extra.code ?? null, kind: 'auth' })
    announce(stopNotice(reason, message))
  }
  if (keyFailure) await stop('key_unreadable', `${keyFailure.message}`)
  else if (!currentKey) await stop('no_key', 'ключ API не задан — задайте ключ командой set-key')

  const record = async (result) => {
    const failedOrPartial = result.outcome === 'failed' || result.outcome === 'partial'
    await status.update((s) => {
      s.state = 'idle'
      s.progress = null
      s.lastCycle = {
        startedAt: result.startedAt, finishedAt: result.finishedAt, durationMs: result.durationMs,
        outcome: result.outcome, firstSync: result.firstSync, counts: result.counts, errors: result.errors.length,
      }
      s.counters.cycles += 1
      s.counters.packages += result.counts.accepted
      if (result.outcome === 'complete') s.counters.complete += 1
      else if (result.outcome === 'not_modified') s.counters.notModified += 1
      else if (result.outcome === 'partial') s.counters.partial += 1
      else s.counters.failed += 1
      if (!failedOrPartial) s.lastSuccessAt = result.finishedAt
    })
    for (const err of result.errors) {
      await status.addError({ message: err.message, http: err.http ?? null, code: err.code ?? null, kind: err.kind ?? null, retryAfterMs: err.retryAfterMs ?? null, entity: err.id ? `${err.kind ?? ''} ${err.id}`.trim() : null })
    }
  }

  return {
    log, status, buffer, api, lock, ai, analysis,
    get stopped() { return stopped },

    // Один цикл. Сбой авторизации останавливает опрос; остановка по сигналу пробрасывается.
    async cycle() {
      await status.update((s) => {
        s.state = 'syncing'
        s.nextCycleAt = null
        s.progress = { done: 0, total: null }
      })
      let lastProgress = 0
      try {
        const result = await runCycle({
          api, buffer, log, settings: config, apply, reconcile, now, signal, exclusive,
          onProgress: ({ done, total }) => {
            if (done - lastProgress >= 25 || done === total) {
              lastProgress = done
              void status.update((s) => { s.progress = { done, total } })
            }
          },
        })
        await record(result)
        return result
      } catch (err) {
        if (err instanceof ApiAuthError) {
          await stop('auth', err.serverMessage || err.message, { http: err.status, code: err.code })
          return null
        }
        if (err instanceof AbortedError) {
          await status.update((s) => { s.state = 'idle'; s.progress = null })
          throw err
        }
        log.error('cycle_crashed', { message: err?.message ?? String(err) })
        await status.update((s) => { s.state = 'idle'; s.progress = null })
        await status.addError({ message: `Цикл прерван: ${err?.message ?? err}`, kind: 'internal' })
        return { outcome: 'failed', errors: [{ message: err?.message ?? String(err) }], counts: null, firstSync: false }
      }
    },

    // Не заменили ли ключ. Тот же ключ остановку не снимает.
    async tryResume() {
      if (!stopped) return true
      let next
      try {
        next = await secret.load()
      } catch (err) {
        log.warn('secret_load_failed', { message: err?.message ?? String(err) })
        return false
      }
      if (!next || next === stopped.failedKey) return false
      currentKey = next
      stopped = null
      log.info('polling_resumed', { message: 'ключ заменён, опрос возобновлён' })
      await status.update((s) => { s.stopped = null; s.state = 'idle' })
      return true
    },

    async close(reason = 'exit') {
      // Служба анализа и команда ИИ завершаются до снятия замка: после выхода не должно остаться работы, о которой замок
      // не знает.
      await analysis?.stop()
      await ai.stop().catch((err) => log.warn('ai_stop_failed', { message: err?.message ?? String(err) }))
      await Promise.allSettled([...notices])
      log.info('stop', { reason })
      await status.update((s) => { if (s.state !== 'stopped') s.state = 'idle'; s.pid = null; s.progress = null; s.nextCycleAt = null })
      await status.settled()
      await lock.release()
    },
  }
}

// Обёртка: ошибки подготовки (замок, настройки, диск) — в код выхода, а не в падение процесса.
async function withRuntime(opts, body) {
  let rt
  try {
    rt = await openRuntime(opts)
  } catch (err) {
    if (err instanceof LockHeldError) return { exitCode: EXIT.LOCKED, outcome: 'locked', error: err }
    throw err
  }
  try {
    opts.onReady?.(rt) // для тестов: доступ к исполнителю ИИ, чтобы дождаться его без опроса файлов
    return await body(rt)
  } finally {
    await rt.close(opts.signal?.aborted ? 'signal' : 'exit')
  }
}

export function runOnce(opts) {
  return withRuntime(opts, async (rt) => {
    if (rt.stopped) return { exitCode: EXIT.STOPPED, outcome: 'stopped', result: null, stopped: rt.stopped }
    let result
    try {
      result = await rt.cycle()
    } catch (err) {
      if (err instanceof AbortedError) return { exitCode: EXIT.ERROR, outcome: 'aborted', result: null, stopped: null }
      throw err
    }
    if (rt.stopped) return { exitCode: EXIT.STOPPED, outcome: 'stopped', result: null, stopped: rt.stopped }
    const ok = result.outcome === 'complete' || result.outcome === 'not_modified'
    return { exitCode: ok && result.errors.length === 0 ? EXIT.OK : EXIT.ERROR, outcome: result.outcome, result, stopped: null }
  })
}

export function runLoop(opts) {
  const { config, signal, sleep = defaultSleep, now = () => new Date() } = opts
  const pollMs = opts.pollMs ?? config.pollMinutes * 60_000
  return withRuntime({ ...opts, background: true }, async (rt) => {
    try {
      // Команда ИИ, оставшаяся от погибшего процесса программы, завершается до первого запуска; затем очередь прошлого запуска
      // продолжается сразу, не дожидаясь первого цикла.
      await rt.ai.recover().catch((err) => rt.log.warn('ai_recover_failed', { message: err?.message ?? String(err) }))
      rt.ai.kick()
      rt.analysis?.start()
      while (!signal?.aborted) {
        if (rt.stopped) await rt.tryResume()
        const result = rt.stopped ? null : await rt.cycle()
        rt.ai.kick() // исполнитель ИИ не ждёт и не задерживает опрос; работает и при остановленном опросе
        // Портал просил подождать дольше обычного интервала (Retry-After): следующий цикл — не раньше.
        const delay = Math.max(pollMs, result?.retryAfterMs ?? 0)
        if (delay > pollMs) rt.log.warn('next_cycle_delayed', { delayMs: delay, reason: 'Retry-After' })
        const nextCycleAt = new Date(now().getTime() + delay).toISOString()
        await rt.status.update((s) => { s.nextCycleAt = nextCycleAt })
        await sleep(delay, signal)
      }
    } catch (err) {
      if (!(err instanceof AbortedError)) throw err
    }
    return { exitCode: EXIT.OK, outcome: 'signal' }
  })
}
