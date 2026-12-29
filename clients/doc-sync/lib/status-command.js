// Команда `doc-sync status` (ярлык «Состояние.cmd»): человекочитаемое состояние программы по status.json (его пишет работающий
// процесс, log.js) и очереди ИИ (.sync/ai-queue.json). Ничего не запускает, замок не берёт, портал не опрашивает, ключа не
// читает: безопасно запускать, пока программа работает.
//
// Что показывает: процесс (работает, не запущен, «уже запущена другая копия»), состояние («опрос остановлен: <текст>» при 401 и 403,
// ход цикла), последний цикл (начало, конец, итог, счётчики), последний успешный, время следующего цикла, последние ошибки с HTTP и
// `code`, «ИИ-анализ» (включён ли, отвечает ли сайдкар, текущая заявка, последний сбой), очередь ИИ (длина, текущая заявка,
// последний запуск, «не удалось»), путь к журналу.
// Код выхода: 0 — сведения показаны (в том числе «программа ещё не запускалась»); 3 — опрос остановлен (ключ не принят).
// Даты — по московскому календарю, как в карточках (util.js).
import fs from 'node:fs'
import path from 'node:path'
import { createAiQueue, AI_QUEUE_FILE, AI_REASON_LABELS } from './ai.js'
import { ConfigError, loadConfig as defaultLoadConfig, resolvePaths } from './config.js'
import { isProcessAlive } from './lock.js'
import { stopAdvice } from './notify.js'
import { CorruptFileError, formatDateTime, isPlainObject, readJsonFile } from './util.js'
import { VERSION } from './version.js'
import { sidecarState, workPaths } from './workdir.js'

export const STATUS_EXIT = { OK: 0, STOPPED: 3 }
const SHOWN_ERRORS = 5

const OUTCOME_LABELS = {
  complete: 'выгрузка завершена',
  not_modified: 'без изменений (304)',
  partial: 'частично: часть пакетов не принята',
  failed: 'цикл не удался',
}

const when = (value) => formatDateTime(value) || 'неизвестно'

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${Math.round(ms)} мс`
  const seconds = Math.round(ms / 1000)
  if (seconds < 120) return `${seconds} с`
  const minutes = Math.floor(seconds / 60)
  return minutes < 120 ? `${minutes} мин ${seconds % 60} с` : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
}

const requestLabel = (item) => (item.number ? `заявка ID ${item.number}` : `заявка ${item.requestId}`)
const reasonsText = (reasons) => (reasons ?? []).map((r) => AI_REASON_LABELS[r] ?? r).join(', ')

// Сведения об очереди ИИ: из файла очереди (источник истины для длины), текущая заявка и последний запуск — из status.json.
function aiLines(status, queue, config, nowMs, running) {
  const fromStatus = isPlainObject(status?.ai) ? status.ai : null
  const lines = []
  const configured = config ? Boolean(config.ai?.command) : fromStatus?.configured === true
  const command = config?.ai?.command ?? fromStatus?.command ?? null
  const length = queue ? queue.items.length : fromStatus?.queue ?? null
  if (!config && !fromStatus && !queue) return ['Проверка ИИ: сведений нет (программа ещё не запускалась).']
  if (!configured) {
    lines.push(`Проверка ИИ: команда не задана (ai.command в настройках), очередь копится: ${length ?? 0}.`)
  } else {
    const retrying = queue
      ? queue.items.filter((item) => item.nextAttemptAt && Date.parse(item.nextAttemptAt) > nowMs).length
      : fromStatus?.retrying ?? 0
    lines.push(`Проверка ИИ: команда «${command}», в очереди: ${length ?? 0}${retrying ? ` (ждут повтора: ${retrying})` : ''}.`)
  }
  if (queue?.items.length) {
    for (const item of queue.items.slice(0, 5)) {
      const retry = item.nextAttemptAt ? `, повтор не раньше ${when(item.nextAttemptAt)}` : ''
      const failedTimes = item.attempts ? `, попыток: ${item.attempts}` : ''
      lines.push(`  в очереди: ${requestLabel(item)} — ${reasonsText(item.reasons)} (с ${when(item.queuedAt)}${failedTimes}${retry})`)
    }
    if (queue.items.length > 5) lines.push(`  … и ещё ${queue.items.length - 5}`)
  }
  // status.json остаётся от последней записи: если процесс не работает, «сейчас проверяется» было бы устаревшим сведением.
  if (fromStatus?.current && running) lines.push(`  сейчас проверяется: ${requestLabel(fromStatus.current)}, с ${when(fromStatus.current.startedAt)}`)
  else if (fromStatus?.current) lines.push(`  запуск ИИ прерван: ${requestLabel(fromStatus.current)}, начат ${when(fromStatus.current.startedAt)}; программа остановилась, не дождавшись команды — при следующем запуске программы он засчитается как попытка`)
  else if (configured) lines.push('  сейчас: команда не запущена')
  if (fromStatus?.lastRun) {
    const run = fromStatus.lastRun
    lines.push(`  последний запуск: ${requestLabel(run)}, ${run.ok ? 'успешно' : `ошибка: ${run.error ?? 'неизвестно'}`}, ${when(run.finishedAt)}`)
  }
  const failed = queue ? queue.failed : fromStatus?.failed ?? []
  for (const item of failed.slice(-5)) {
    const text = item.lastError?.message ?? item.error ?? 'неизвестно'
    lines.push(`  не удалось (после ${item.attempts} попыток): ${requestLabel(item)} — ${text}, ${when(item.failedAt)}`)
  }
  return lines
}

const STAGE_LABELS = {
  claim: 'берётся в работу', prepare: 'готовится задание', wait: 'ждёт ответа ИИ', send: 'результат отправляется на портал', fail: 'сбой сообщается порталу',
}

// «ИИ-анализ»: включён ли (настройки, а без них — status.json), отвечает ли сайдкар (его отметка на диске), что в работе и
// последний сбой (status.json).
function analysisLines(status, config, sidecar, running) {
  const saved = isPlainObject(status?.analysis) ? status.analysis : null
  const enabled = config ? config.analysis?.enabled === true : saved?.enabled === true
  if (!enabled) return ['ИИ-анализ: выключен.']
  const lines = ['ИИ-анализ: включён.']
  const state = sidecar ?? saved?.sidecar ?? null
  if (state?.ready) lines.push(`  Сайдкар: работает (отметка ${when(state.at)}).`)
  else if (state?.alive) lines.push('  Сайдкар: работает, но передать задание ИИ не может — перезапустите Antigravity. Заявки ждут в очереди.')
  else lines.push('  Сайдкар: не отвечает — откройте приложение Antigravity и проверьте, что сайдкар «ОСП — ИИ-анализ» включён. Заявки ждут в очереди.')
  const current = saved?.current
  if (!current) lines.push('  Сейчас: заявок в работе нет.')
  else if (running) lines.push(`  Сейчас: заявка ID ${current.number} — ${STAGE_LABELS[current.stage] ?? current.stage}${current.deadlineAt && current.stage === 'wait' ? ` (срок до ${when(current.deadlineAt)})` : ''}.`)
  else lines.push(`  Прервано: заявка ID ${current.number} — программа не работает, продолжит после запуска.`)
  if (saved?.problem) lines.push(`  Портал: ${saved.problem}.`)
  if (saved?.lastFailure) lines.push(`  Последний сбой: заявка ID ${saved.lastFailure.number} — ${saved.lastFailure.text}, ${when(saved.lastFailure.at)}.`)
  if (saved?.lastDone) lines.push(`  Последний результат отправлен: заявка ID ${saved.lastDone.number}, ${when(saved.lastDone.at)}.`)
  return lines
}

// Строки отчёта. status — содержимое status.json или null; queue — { items, failed } или null; config — настройки или null;
// sidecar — состояние сайдкара по alive.json или null.
export function formatStatus({ status, queue = null, config = null, paths, configProblem = null, alive = false, sidecar = null, now = () => new Date() }) {
  const lines = [`ОСП — выгрузка заявок ДП/ДС, версия ${VERSION}`]
  const running = Boolean(Number.isInteger(status?.pid) && alive)
  const stopped = Boolean(status?.stopped) || status?.state === 'stopped'
  if (!status) {
    lines.push('Состояние: программа ещё не запускалась (файла status.json нет). Запустите её и повторите команду.')
  } else {
    // Процесс.
    const pid = Number.isInteger(status.pid) ? status.pid : null
    if (pid && alive) lines.push(`Процесс: работает (PID ${pid}), запущен ${when(status.startedAt)}.`)
    else if (pid) lines.push(`Процесс: не найден (последний PID ${pid}) — программа завершилась аварийно или её закрыли. Подсказка: если задача Планировщика заданий настроена, она запустит программу снова.`)
    else lines.push('Процесс: не запущен.')
    if (status.otherInstance) lines.push(`Уже запущена другая копия программы (попытка запуска ${when(status.otherInstance.at)}). Вторая копия не нужна.`)

    // Состояние.
    if (stopped) {
      const info = status.stopped ?? {}
      lines.push(`Состояние: ${info.message ?? 'опрос остановлен'}`)
      const detail = [info.http ? `HTTP ${info.http}` : null, info.code ? `код ${info.code}` : null, info.at ? `с ${when(info.at)}` : null].filter(Boolean).join(', ')
      if (detail) lines.push(`  ${detail}`)
      lines.push(`  ${stopAdvice(info.reason, { running })}`)
    } else if (status.state === 'syncing') {
      const progress = status.progress
      const done = progress ? ` (обработано ${progress.done}${progress.total ? ` из ${progress.total}` : ''})` : ''
      // Процесса нет, а в файле остался «идёт цикл»: цикл оборвался вместе с процессом.
      lines.push(running ? `Состояние: идёт цикл опроса${done}.` : `Состояние: цикл прерван — процесс завершился, не закончив его${done}.`)
    } else if (status.state === 'error') {
      lines.push('Состояние: ошибка запуска (подробности — в списке ошибок и в журнале).')
    } else {
      lines.push(`Состояние: ${pid && alive ? 'ожидание следующего цикла' : 'простой'}.`)
    }

    // Циклы.
    const cycle = status.lastCycle
    if (cycle) {
      const length = duration(cycle.durationMs)
      lines.push(`Последний цикл: начало ${when(cycle.startedAt)}, конец ${when(cycle.finishedAt)}${length ? ` (${length})` : ''}, итог: ${OUTCOME_LABELS[cycle.outcome] ?? cycle.outcome}${cycle.firstSync ? ' (первая выгрузка)' : ''}.`)
      const c = cycle.counts
      if (c) {
        lines.push(`  в индексе: заявок ${c.indexRequests ?? 0}, записей реестра ${c.indexContracts ?? 0}; новых ${c.new ?? 0}, изменённых ${c.changed ?? 0}, принято пакетов ${c.accepted ?? 0}, не принято ${(c.rejected ?? 0) + (c.failed ?? 0) + (c.notFound ?? 0)}; ошибок в цикле: ${cycle.errors ?? 0}.`)
      }
    } else {
      lines.push('Последний цикл: ещё не было.')
    }
    if (status.lastSuccessAt) lines.push(`Последний успешный цикл: ${when(status.lastSuccessAt)}.`)
    if (status.counters) {
      const k = status.counters
      lines.push(`Всего циклов: ${k.cycles ?? 0} (завершено ${k.complete ?? 0}, без изменений ${k.notModified ?? 0}, частично ${k.partial ?? 0}, неудачных ${k.failed ?? 0}); принято пакетов: ${k.packages ?? 0}.`)
    }
    if (status.nextCycleAt && pid && alive && !stopped) lines.push(`Следующий цикл: ${when(status.nextCycleAt)}.`)

    // Ошибки.
    const errors = Array.isArray(status.errors) ? status.errors.slice(-SHOWN_ERRORS) : []
    if (errors.length) {
      lines.push(`Последние ошибки (${errors.length} из ${status.counters?.errors ?? errors.length}):`)
      for (const err of errors) {
        const tags = [err.http ? `HTTP ${err.http}` : null, err.code ? `код ${err.code}` : null].filter(Boolean).join(', ')
        lines.push(`  ${when(err.at)}${tags ? ` — ${tags}` : ''}: ${err.message}${err.entity ? ` [${err.entity}]` : ''}`)
      }
    } else {
      lines.push('Ошибок нет.')
    }
  }
  if (configProblem) lines.push(`Настройки не прочитаны: ${configProblem}`)
  lines.push(...analysisLines(status, config, sidecar, running))
  if (config?.analysis?.enabled) lines.push('Проверка ИИ по новым файлам и сообщениям: выключена, пока включён ИИ-анализ.')
  else lines.push(...aiLines(status, queue, config, now().getTime(), running))
  lines.push(`Журнал: ${paths.logDir}`)
  lines.push(`Папка данных: ${paths.dataDir}`)
  return `${lines.join('\n')}\n`
}

// Команда status. Возвращает код выхода.
export async function runStatus({ env = process.env, stdout = process.stdout, loadConfig = defaultLoadConfig, isAlive = isProcessAlive, now = () => new Date() } = {}) {
  let paths
  let config = null
  let configProblem = null
  try {
    const loaded = await loadConfig({ env })
    paths = loaded.paths
    config = loaded.config
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    paths = resolvePaths({ env })
    configProblem = err.problems.join('; ')
  }

  let status = null
  try {
    status = await readJsonFile(paths.statusFile)
  } catch (err) {
    if (!(err instanceof CorruptFileError)) throw err
    configProblem = `${configProblem ? `${configProblem}; ` : ''}файл состояния повреждён (${paths.statusFile}) — он пересоздастся при следующем запуске`
  }
  if (!isPlainObject(status)) status = null

  // Файл очереди — источник истины для длины. Нет файла (очередь ни разу не пополнялась или диск архива недоступен) — остаются
  // сведения из status.json.
  let queue = null
  if (config) {
    const file = path.join(config.root, '.sync', AI_QUEUE_FILE)
    if (await fs.promises.access(file).then(() => true, () => false)) {
      const reader = createAiQueue({ file })
      await reader.load()
      queue = { items: reader.items, failed: reader.failed }
    }
  }

  let sidecar = null
  if (config?.analysis?.enabled) {
    const mark = await readJsonFile(workPaths(config.analysis.dir).aliveFile).catch(() => null)
    sidecar = sidecarState(mark, now().getTime())
  }

  const pid = Number.isInteger(status?.pid) ? status.pid : null
  stdout.write(formatStatus({ status, queue, config, paths, configProblem, alive: pid ? isAlive(pid) : false, sidecar, now }))
  return Boolean(status?.stopped) || status?.state === 'stopped' ? STATUS_EXIT.STOPPED : STATUS_EXIT.OK
}
