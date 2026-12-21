// Запуск проверки книги ВОР EstiMat (getVorBook) в дочернем процессе: estimatBookCheckChild.js читает книгу библиотекой Excel
// под своим потолком памяти, родитель держит срок и отмену.
//
//   const out = await runCheckChild(bytes, expected, { signal, deadlineAt, hold })
//
// Ответ — сводка checkEstimatBook (shared/estimatBookCheck.js) или отказ запуска:
//   { ok: true, code: null, … }                                                   — книга годится;
//   { ok: false, code: 'unsupported_content', details: { kpRow, reason }, … }     — читатель кабинета пропускает строку «КП»;
//   { ok: false, code: 'verification_failed', mismatch: { kind, kpRow? }, … }     — расхождение, сбой, срок, нехватка памяти;
//   { ok: false, code: 'aborted' }                                                — отменено вызывающим (signal).
//
// Ресурс книг (withWorkbookResource) эта функция НЕ берёт: его уже держит вызывающий (formRelease), и вложенный захват — как у
// parseInChild — повис бы до тайм-аута. Вместо этого hold(closed) обязателен: сразу после запуска процесса вызывающий получает
// промис, который выполняется по событию close (в том числе при ошибке запуска), и освобождает очередь содержимого и ресурс книг
// (holdUntil / workbookHold) только после него: итог (ответ, срок, отмена, сбой) возвращается сразу, а память процесса
// освобождена лишь после close. Не запущен процесс (отменено заранее, нет времени) — hold не вызывается.
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BID_POSITIONS_DEFAULTS } from './bidPositions.js'
import { ESTIMAT_BOOK_MISMATCH_KINDS, ESTIMAT_BOOK_PROCESS_KINDS, ESTIMAT_BOOK_SKIP_REASONS } from '../shared/estimatBookCheck.js'

export const ESTIMAT_BOOK_CHECK_TIMEOUT_MS = 120_000
// Потолок памяти процесса — как у разбора кабинета: проверка не должна пропустить книгу, которую кабинет потом не разберёт с тем же
// потолком. Значение уточнит замер выпуска; параметр heapMb оставлен.
export const ESTIMAT_BOOK_CHECK_HEAP_MB = BID_POSITIONS_DEFAULTS.parseHeapMb
const CHILD = fileURLToPath(new URL('./estimatBookCheckChild.js', import.meta.url))
const STDERR_LIMIT = 4000
const MAX_TIMER_MS = 2_147_483_647

const aborted = () => ({ ok: false, code: 'aborted' })
const failure = (kind) => {
  if (!ESTIMAT_BOOK_PROCESS_KINDS.includes(kind)) throw new Error(`неизвестный вид сбоя проверки: ${kind}`)
  return { ok: false, code: 'verification_failed', mismatch: { kind } }
}

// Ответ процесса — только форма и значения из перечней проверки: остальное (в том числе чужой текст) в итог не попадает.
function validAnswer(out) {
  if (!out || typeof out !== 'object' || Array.isArray(out) || typeof out.ok !== 'boolean') return false
  if (out.ok) return out.code === null
  if (out.code === 'unsupported_content') {
    return !!out.details && Number.isInteger(out.details.kpRow) && ESTIMAT_BOOK_SKIP_REASONS.includes(out.details.reason)
  }
  if (out.code === 'verification_failed') return ESTIMAT_BOOK_MISMATCH_KINDS.includes(out.mismatch?.kind)
  return false
}

// deadlineAt — абсолютный момент на часах performance.now() (как deadlineAt ядра выпуска); процесс живёт не дольше
// min(timeoutMs, deadlineAt − сейчас). heapMb, childFile — потолок памяти процесса и его файл (подставной — в тестах).
export function runCheckChild(bytes, expected, {
  signal, deadlineAt, hold, timeoutMs = ESTIMAT_BOOK_CHECK_TIMEOUT_MS, heapMb = ESTIMAT_BOOK_CHECK_HEAP_MB, childFile = CHILD,
} = {}) {
  if (typeof hold !== 'function') throw new TypeError('runCheckChild: нужен hold(closed) — освобождение ресурсов только после close процесса')
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS) throw new TypeError('runCheckChild: timeoutMs — положительное число до 2^31−1 мс')
  if (!Number.isInteger(heapMb) || heapMb <= 0) throw new TypeError('runCheckChild: heapMb должен быть положительным целым')
  if (deadlineAt !== undefined && !Number.isFinite(deadlineAt)) throw new TypeError('runCheckChild: deadlineAt — момент performance.now()')
  if (signal?.aborted) return Promise.resolve(aborted())
  const budget = Math.min(timeoutMs, deadlineAt === undefined ? Infinity : deadlineAt - performance.now())
  if (!(budget > 0)) return Promise.resolve(failure('timeout'))

  return new Promise((resolve) => {
    const child = fork(childFile, [], {
      execArgv: [`--max-old-space-size=${heapMb}`],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let result = null
    let stderr = ''
    let timer = null
    const kill = () => { try { child.kill('SIGKILL') } catch { /* процесса уже нет */ } }
    // Итог фиксируется один раз и возвращается сразу; процесс снимается после фиксации, иначе его обработчик записал бы
    // «нехватку памяти» вместо причины (срока, отмены).
    const settle = (out) => {
      if (result) return false
      result = out
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(out)
      return true
    }
    function onAbort() { if (settle(aborted())) kill() }

    // Обработчики — до hold: ошибка запуска не должна остаться без слушателя (необработанное событие error роняет службу).
    child.on('error', () => { if (settle(failure('crash'))) kill() })
    child.stderr.on('data', (d) => { if (stderr.length < STDERR_LIMIT) stderr += d })
    child.once('message', (out) => { if (settle(validAnswer(out) ? out : failure('no_answer'))) kill() })
    // Ответа нет: решаем, когда процесс закрыт и канал IPC прочитан до конца (сообщение может прийти позже exit/close). stderr к
    // этому моменту полон. SIGKILL не от нас или «heap / out of memory» — не хватило памяти.
    let exitSignal = null
    const noAnswer = () => settle(failure(exitSignal === 'SIGKILL' || /heap|out of memory/i.test(stderr) ? 'memory' : 'crash'))
    const closed = new Promise((done) => {
      child.once('close', (_code, sig) => {
        exitSignal = sig
        done()
        if (child.connected) child.once('disconnect', noAnswer)
        else noAnswer()
      })
    })
    try {
      hold(closed)
    } catch (e) {
      kill()
      throw e
    }

    timer = setTimeout(() => { if (settle(failure('timeout'))) kill() }, budget)
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      child.send({ bytes, expected }, (e) => { if (e && settle(failure('crash'))) kill() })
    } catch {
      if (settle(failure('crash'))) kill()
    }
  })
}
