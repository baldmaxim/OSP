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
// Итог собирается заново из ответа процесса по белому списку полей (normalizeEstimatBookCheck): лишние поля, произвольные details
// и значения вне перечней не проходят — такой ответ считается отсутствующим (verification_failed / no_answer).
//
// Ресурс книг (withWorkbookResource) эта функция НЕ берёт: его уже держит вызывающий (formRelease), и вложенный захват — как у
// parseInChild — повис бы до тайм-аута. Вместо этого hold(closed) обязателен: сразу после запуска процесса вызывающий получает
// промис, который выполняется по событию close (в том числе при ошибке запуска), и освобождает очередь содержимого и ресурс книг
// (holdUntil / workbookHold) только после него: итог (ответ, срок, отмена, сбой) возвращается сразу, а память процесса
// освобождена лишь после close.
//
// Сбой запуска — тоже итог, а не исключение: fork бросил (нехватка памяти и т. п.), вернул не процесс или процесс без pid (EMFILE /
// ENFILE: процесса нет, ждать нечего) — verification_failed / crash, hold не вызывается. Процесс есть, но без stderr или канала IPC —
// снимается SIGKILL, итог crash, hold вызывается с живым close. Не запущен процесс совсем (отменено заранее, нет времени) — hold не
// вызывается. Исключение бросает только вызов с неверными параметрами (TypeError) и hold, который сам бросил (процесс снимается).
import { fork as nodeFork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BID_POSITIONS_DEFAULTS } from './bidPositions.js'
import { ESTIMAT_BOOK_PROCESS_KINDS, normalizeEstimatBookCheck } from '../shared/estimatBookCheck.js'

export const ESTIMAT_BOOK_CHECK_TIMEOUT_MS = 120_000
// Потолок памяти процесса — как у разбора кабинета: проверка не должна пропустить книгу, которую кабинет потом не разберёт с тем же
// потолком. Значение уточнит замер выпуска; параметр heapMb оставлен.
export const ESTIMAT_BOOK_CHECK_HEAP_MB = BID_POSITIONS_DEFAULTS.parseHeapMb
// Оценка пика RSS процесса проверки при куче по умолчанию (ESTIMAT_BOOK_CHECK_HEAP_MB): по ней ядро выпуска резервирует память
// (reserveNew) перед запуском, к ней добавляется 2 × размер книги (копия байтов в процессе и буферы распаковки — запас, не замер).
// RSS заметно больше кучи: буферы архива и строк лежат вне old-space. Замеры 2026-12-21, куча 192 МБ: книга large (6 МБ, 6000 работ ×
// 4 материала = 30 000 позиций, 30 005 строк структуры с разделами) — пик RSS процесса 320–351 МБ; книга 2× (11,4 МиБ) падает
// `memory` у потолка кучи при RSS 450–460 МБ — резерв должен покрывать и путь до отказа `memory`. Берём 480 МБ. Родитель при этом
// держит книгу и ожидание (≈160 МБ RSS) — в оценку не входит.
export const ESTIMAT_BOOK_CHECK_RSS_MB = 480
const CHILD = fileURLToPath(new URL('./estimatBookCheckChild.js', import.meta.url))
const STDERR_LIMIT = 4000
const MAX_TIMER_MS = 2_147_483_647

const aborted = () => ({ ok: false, code: 'aborted' })
const failure = (kind) => {
  if (!ESTIMAT_BOOK_PROCESS_KINDS.includes(kind)) throw new Error(`неизвестный вид сбоя проверки: ${kind}`)
  return { ok: false, code: 'verification_failed', mismatch: { kind } }
}

// deadlineAt — абсолютный момент на часах performance.now() (как deadlineAt ядра выпуска); процесс живёт не дольше
// min(timeoutMs, deadlineAt − сейчас). heapMb, childFile — потолок памяти процесса и его файл (подставной — в тестах);
// fork — запуск процесса (подставной — в тестах, по умолчанию настоящий child_process.fork).
export function runCheckChild(bytes, expected, {
  signal, deadlineAt, hold, timeoutMs = ESTIMAT_BOOK_CHECK_TIMEOUT_MS, heapMb = ESTIMAT_BOOK_CHECK_HEAP_MB, childFile = CHILD, fork = nodeFork,
} = {}) {
  if (typeof hold !== 'function') throw new TypeError('runCheckChild: нужен hold(closed) — освобождение ресурсов только после close процесса')
  if (typeof fork !== 'function') throw new TypeError('runCheckChild: fork должен быть функцией')
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS) throw new TypeError('runCheckChild: timeoutMs — положительное число до 2^31−1 мс')
  if (!Number.isInteger(heapMb) || heapMb <= 0) throw new TypeError('runCheckChild: heapMb должен быть положительным целым')
  if (deadlineAt !== undefined && !Number.isFinite(deadlineAt)) throw new TypeError('runCheckChild: deadlineAt — момент performance.now()')
  if (signal?.aborted) return Promise.resolve(aborted())
  const budget = Math.min(timeoutMs, deadlineAt === undefined ? Infinity : deadlineAt - performance.now())
  if (!(budget > 0)) return Promise.resolve(failure('timeout'))

  return new Promise((resolve) => {
    let child
    try {
      child = fork(childFile, [], {
        execArgv: [`--max-old-space-size=${heapMb}`],
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      })
    } catch {
      resolve(failure('crash'))
      return
    }
    // fork вернул не процесс (подставной fork или сбой запуска): снимать и ждать нечего.
    if (!child || typeof child.once !== 'function' || typeof child.on !== 'function') {
      resolve(failure('crash'))
      return
    }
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

    // Слушатель ошибки — первым и без once: ошибка запуска или kill без слушателя роняют службу (необработанное событие error).
    child.on('error', () => { if (settle(failure('crash'))) kill() })
    // EMFILE / ENFILE: процесс не запущен (pid нет), канал и stderr не созданы — ждать close незачем.
    if (child.pid === undefined || child.pid === null) {
      settle(failure('crash'))
      return
    }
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

    // Процесс есть, но без stderr или канала IPC (нечем читать и не с кем говорить) — снимаем; close уже под hold.
    try {
      if (!child.stderr || typeof child.send !== 'function') throw new Error('нет stdio')
      child.stderr.on('data', (d) => { if (stderr.length < STDERR_LIMIT) stderr += d })
      child.once('message', (out) => {
        const answer = normalizeEstimatBookCheck(out)
        if (settle(answer ?? failure('no_answer'))) kill()
      })
      timer = setTimeout(() => { if (settle(failure('timeout'))) kill() }, budget)
      signal?.addEventListener('abort', onAbort, { once: true })
      child.send({ bytes, expected }, (e) => { if (e && settle(failure('crash'))) kill() })
    } catch {
      if (settle(failure('crash'))) kill()
    }
  })
}
