// Запуск разбора выгрузки «Контур.Фокус» в дочернем процессе с пределами времени, памяти и размера результата.
//
// Образец — parseInChild из supplyImport.js (fork, потолок памяти, SIGKILL по таймауту, ответ — по close).
// Отличия от него (по брифу этапа 2): явное минимальное окружение вместо унаследованного (в нём нет переменных
// родителя — строк подключения к БД, ключей, NODE_OPTIONS); байты книги — через stdin; результат приходит порциями,
// родитель сам считает размер каждой порции (JSON; заявленному дочерним процессом размеру не верит), ограничивает размер
// одного сообщения и снимает процесс при превышении предела, не накапливая весь ответ.
// Промис завершается ТОЛЬКО после close процесса: вызывающий держит слот withWorkbookResource до этого момента.
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FOCUS_FILE_ERRORS, fileError } from './errors.js'
import { resolveLimits } from './limits.js'

const CHILD = fileURLToPath(new URL('./parseChild.js', import.meta.url))
const STDERR_KEEP = 4000
const STDERR_REPORT = 300
// Одно сообщение дочернего процесса: честная порция — ≈256 КиБ и одна строка (до нескольких МБ при длинных ячейках).
// Ограничение: размер проверяется ПОСЛЕ приёма — Node к этому моменту уже разобрал JSON сообщения. Канал не переделывали:
// дочерний процесс — наш код, а не чужой, и сам режет порции; суммарный предел результата соблюдается всегда (родитель
// считает размер каждого сообщения и снимает процесс), одно сверхкрупное сообщение лишь однократно занимает память.
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024
// Предел кучи V8 (--max-old-space-size): процесс печатает «… JavaScript heap out of memory» в stderr и падает по abort(). Другое «не хватило
// памяти» (без этих слов) — не признак предела кучи.
const HEAP_EXHAUSTED = /JavaScript heap out of memory|Reached heap limit|near heap limit/i

// Хвост stderr для журнала: обрезан, одной строкой, без управляющих знаков. Данные ячеек в stderr не пишутся.
function stderrTail(text) {
  return text.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, STDERR_REPORT)
}

// buffer — байты XLSX. options: limits (см. FOCUS_PARSE_LIMITS), timeoutMs (по умолчанию limits.timeMs), signal (отмена),
// reportDate (дата отчёта задания «ГГГГ-ММ-ДД»: детальной выгрузке нужна для окна арбитража — дочернему процессу уходит последним аргументом
// «--report-date=…»), childFile и childArgs (только для тестов: подмена исполняемого файла дочернего процесса и его дополнительные аргументы).
// Результат — как у parseFocusWorkbook; ошибки процесса: parse_timeout, parse_memory (предел кучи), parse_crashed (падение, SIGKILL
// извне, неверный ответ), parse_aborted, result_too_large.
export function runFocusParseChild(buffer, options = {}) {
  const limits = resolveLimits(options.limits)
  const timeoutMs = options.timeoutMs ?? limits.timeMs
  const { signal, childFile = CHILD, childArgs = [], reportDate = null } = options
  if (reportDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(reportDate))) throw new TypeError('Дата отчёта — «ГГГГ-ММ-ДД»')
  if (!Buffer.isBuffer(buffer)) throw new TypeError('Ожидается Buffer')
  if (buffer.length > limits.fileBytes) return Promise.resolve(fileError('zip_limit', 'размер файла больше предела'))
  if (signal?.aborted) return Promise.resolve(fileError('parse_aborted', 'разбор отменён'))

  return new Promise((resolve) => {
    let child
    try {
      child = fork(childFile, [JSON.stringify(limits), ...childArgs, ...(reportDate === null ? [] : [`--report-date=${reportDate}`])], {
        execPath: process.execPath,
        execArgv: [`--max-old-space-size=${limits.heapMb}`],
        env: {},
        serialization: 'json',
        stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
      })
    } catch {
      resolve(fileError('parse_crashed', 'не удалось запустить процесс разбора'))
      return
    }
    let result = null
    let head = null
    const rows = []
    // Размер результата считает родитель по самим сообщениям (JSON), а не по тому, что сообщает дочерний процесс.
    let bytes = 0
    let stderr = ''
    let exitInfo = null
    let timer = null
    let done = false

    const finish = (out) => {
      if (result) return
      result = out
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      // Ответ, таймаут или отмена не означают, что процесс уже отдал память: промис завершится по close.
      child.kill('SIGKILL')
    }
    const onAbort = () => finish(fileError('parse_aborted', 'разбор отменён'))
    timer = setTimeout(() => finish(fileError('parse_timeout', `разбор дольше ${Math.round(timeoutMs / 1000)} с`)), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdin.on('error', () => { /* процесс завершился, не дочитав вход: итог — по exit/close */ })
    child.stdin.end(buffer)
    child.stderr.on('data', (d) => { if (stderr.length < STDERR_KEEP) stderr += d.toString('utf8') })

    child.on('message', (msg) => {
      if (result) return
      const protocolError = () => finish(fileError('parse_crashed', 'процесс разбора вернул неверный ответ', { stderr: stderrTail(stderr) }))
      if (!msg || typeof msg !== 'object') { protocolError(); return }
      if (msg.k === 'head' || msg.k === 'rows') {
        const size = Buffer.byteLength(JSON.stringify(msg))
        if (size > MAX_MESSAGE_BYTES) { finish(fileError('result_too_large', 'результат разбора больше предела')); return }
        bytes += size
      }
      if (msg.k === 'head' && head === null && msg.head && typeof msg.head === 'object') {
        head = msg.head
      } else if (msg.k === 'rows' && head !== null && Array.isArray(msg.rows)) {
        for (const row of msg.rows) rows.push(row)
      } else if (msg.k === 'end' && head !== null) {
        finish({ ...head, rows })
        return
      } else if (msg.k === 'fail' && msg.result && msg.result.ok === false && FOCUS_FILE_ERRORS.includes(msg.result.code)) {
        finish(fileError(msg.result.code, String(msg.result.detail ?? ''), Array.isArray(msg.result.fields) ? { fields: msg.result.fields } : Array.isArray(msg.result.missing) ? { missing: msg.result.missing } : null))
        return
      } else {
        protocolError()
        return
      }
      if (bytes > limits.resultBytes || rows.length > limits.rows) finish(fileError('result_too_large', 'результат разбора больше предела'))
    })
    child.once('error', (err) => {
      finish(fileError('parse_crashed', `процесс разбора не запущен или недоступен (${String(err?.code ?? 'ошибка')})`))
      // Процесса нет — close не придёт.
      if (!child.pid) settle()
    })
    child.once('exit', (code, sig) => { exitInfo = { code, sig } })
    function settle() {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (result) { resolve(result); return }
      // Ответа нет. Предел кучи V8 — свойство файла (повтор даст то же): parse_memory, воркер его не повторяет. SIGKILL без признаков
      // исчерпания кучи не от нас (OOM-killer контрольной группы контейнера, оператор) — свойство момента, а не файла: parse_crashed,
      // временный сбой с повтором. Прочее падение — тоже parse_crashed.
      if (HEAP_EXHAUSTED.test(stderr)) {
        resolve(fileError('parse_memory', 'не хватило памяти на разбор (предел кучи)', { stderr: stderrTail(stderr) }))
        return
      }
      const detail = exitInfo?.sig === 'SIGKILL'
        ? 'процесс разбора снят внешним сигналом (SIGKILL)'
        : `процесс разбора завершился без ответа (${exitInfo?.code ?? exitInfo?.sig ?? 'нет кода'})`
      resolve(fileError('parse_crashed', detail, { stderr: stderrTail(stderr) }))
    }
    // close — после exit и закрытия stdio и канала IPC: все сообщения дочернего процесса уже обработаны.
    child.once('close', settle)
  })
}
