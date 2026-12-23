// Чтение отчёта «Контур.Фокус» одной карточки без React: состояние, сверка по отметке версии, отмена и защита от запоздалых
// ответов. Один загрузчик — одна область (учётка + карточка + реквизиты): при смене любого из них хук отпускает прежний
// загрузчик (dispose) и заводит новый, поэтому ответ прежней области до экрана не доходит. Внутри области действует
// только последний запрос: ответ принимается, если загрузчик не отпущен, номер запроса текущий и транспорт не отменён.
//
// Состояния: loading → ready | empty | no-inn (ответ сервера), forbidden (403), unavailable (404 OSP_NOT_FOUND), error (сбой
// первого чтения). Сбой при сверке уже показанного отчёта состояние не меняет: сервер недостижим, но отзыв права или
// удаление карточки ему не подтверждены. Синтетический 401 простоя (error.idle) — пауза: ничего не меняется.
//
// Частота сверки по интервалу (poll({ interval: true })): у оставленной без действий вкладки — каждый IDLE_EVERY-й такт, как у
// опроса таблиц (tablePolling.js); в «error» при недоступном сервере (сеть, 502–504, 404 без кода) или 401 без кода — каждый
// BACKOFF_EVERY-й такт, пока не вернулись из фона (poll() без interval) или не нажали «Повторить»; закрытые состояния (403, 404)
// по интервалу не опрашиваются вовсе.
//
// Тексты судов (инстанции и аннотации) у тяжёлого отчёта сервер не отдаёт (report.details.caseTextsOmitted). loadTexts() просит их один раз:
// дальше все запросы этой области идут с texts, и изменившийся отчёт приходит сразу с текстами. Их состояние — отдельно (onTexts):
// 'idle' | 'loading' | 'error'; сбой сам не повторяется, только по loadTexts().
import { NOT_FOUND_CODE } from '../../../api/counterpartyFocusClient.js'
import { IDLE_EVERY } from '../../../api/tablePolling.js'

// Состояния, в которых у клиента есть версия: по ней серверу достаточно ответить «не изменилось».
export const DATA_STATES = new Set(['ready', 'empty', 'no-inn'])
// Состояния, где регулярная сверка по интервалу не нужна (повторяется только при возврате из фона и по явному действию).
const CLOSED_STATES = new Set(['forbidden', 'unavailable'])
export const BACKOFF_EVERY = 5
const LOADING = Object.freeze({ status: 'loading', report: null })

const isReport = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {object} options
 * @param {(id: string, options: {version?: string, signal: AbortSignal}) => Promise<object>} options.getCard
 * @param {string} options.cardId
 * @param {(view: {status: string, report: object | null}) => void} options.onChange Что показывать (меняется статус или отчёт).
 * @param {(state: {status: string, report: object | null, version: string | null}) => void} [options.onState] Полное состояние,
 *   включая version: по нему хук сохраняет отчёт открытой карточки (focusStore.js).
 * @param {{status: string, report: object | null, version: string | null}} [options.initial] Отчёт из памяти открытой карточки:
 *   показан сразу, первое чтение (load) идёт сверкой по его version.
 */
export function createFocusLoader({ getCard, cardId, onChange, onState, onTexts, initial }) {
  let disposed = false
  let seq = 0
  let controller = null
  let pending = null
  let status = 'loading'
  let report = null
  let version = null
  let idleTicks = 0
  let backoff = false
  let backoffTicks = 0
  let wantTexts = false
  let texts = 'idle'
  if (initial && DATA_STATES.has(initial.status) && (initial.status !== 'ready' || isReport(initial.report))) {
    status = initial.status
    report = initial.status === 'ready' ? initial.report : null
    version = typeof initial.version === 'string' && initial.version ? initial.version : null
  }

  const knownVersion = () => (DATA_STATES.has(status) ? version : null)
  const textsOmitted = () => report?.details?.caseTextsOmitted === true

  function setTexts(next) {
    if (next === texts) return
    texts = next
    if (!disposed) onTexts?.(texts)
  }

  function set(next) {
    const nextVersion = DATA_STATES.has(next.status) ? next.version ?? null : null
    const same = next.status === status && next.report === report
    const sameVersion = nextVersion === version
    status = next.status
    report = next.report
    version = nextVersion
    if (DATA_STATES.has(status)) backoff = false
    if (disposed) return
    // Полный отчёт с текстами пришёл (или показывать нечего): прежние «загружаем» и «не удалось» сняты.
    if (!textsOmitted() && (texts !== 'loading' || next.status === 'ready')) setTexts('idle')
    if (!same) onChange({ status, report })
    if (!same || !sameVersion) onState?.({ status, report, version })
  }

  function onData(data, sentVersion) {
    if (data.unchanged === true) {
      // Только метаданные сверки: показанное остаётся. Короткий ответ без отправленной версии — ответ не по запросу.
      if (sentVersion !== null && DATA_STATES.has(status)) { backoff = false; return }
      return onFailure(new Error('Короткий ответ без известной версии'))
    }
    if (data.id !== undefined && String(data.id).toLowerCase() !== String(cardId).toLowerCase()) return onFailure(new Error('Ответ относится к другой карточке'))
    const nextVersion = typeof data.version === 'string' && data.version ? data.version : null
    if (data.state === 'ready' && isReport(data.report)) return set({ status: 'ready', report: data.report, version: nextVersion })
    if (data.state === 'empty' || data.state === 'no-inn') return set({ status: data.state, report: null, version: nextVersion })
    return onFailure(new Error('Неизвестное состояние отчёта'))
  }

  function onFailure(error) {
    if (error?.idle) return
    if (error?.status === 403) return set({ status: 'forbidden', report: null })
    if (error?.status === 404 && error.code === NOT_FOUND_CODE) return set({ status: 'unavailable', report: null })
    // Показанное (отчёт, «нет ИНН», «нет отчёта», закрытый доступ, карточка недоступна) временный сбой не стирает.
    if (status !== 'loading' && status !== 'error') return
    // Сервер недоступен или сессия не принята без кода: опрашивать каждые 20 секунд незачем.
    backoff = error?.unavailable === true || (error?.status === 401 && !error.code)
    set({ status: 'error', report: null })
  }

  /** replace: отменить начатый запрос и запустить новый; иначе одинаковый ожидающий запрос не дублируется. */
  function run({ replace }) {
    if (disposed) return null
    // Нужны тексты, а в показанном отчёте их нет: запрос без version, иначе сервер ответит «не изменилось».
    const needTexts = wantTexts && texts !== 'error' && textsOmitted()
    const sent = needTexts ? null : knownVersion()
    if (!replace && pending && pending.version === sent) return pending.promise
    controller?.abort()
    const mine = ++seq
    const mineController = new AbortController()
    controller = mineController
    const accepted = () => !disposed && mine === seq && !mineController.signal.aborted
    let request
    try {
      request = Promise.resolve(getCard(cardId, { ...(sent === null ? {} : { version: sent }), ...(wantTexts ? { texts: true } : {}), signal: mineController.signal }))
    } catch (error) {
      request = Promise.reject(error)
    }
    const entry = { version: sent }
    entry.promise = request
      .then(
        (data) => {
          if (!accepted()) return
          onData(data, sent)
          if (needTexts) setTexts(textsOmitted() ? 'error' : 'idle')
        },
        (error) => {
          if (!accepted() || error?.name === 'AbortError') return
          if (needTexts) setTexts('error')
          onFailure(error)
        },
      )
      .finally(() => { if (pending === entry) pending = null })
    pending = entry
    return entry.promise
  }

  function resetPace() {
    backoff = false
    backoffTicks = 0
    idleTicks = 0
  }

  return {
    /** Первое чтение при открытии вкладки (с отчётом из памяти карточки — сверка по его version). */
    load: () => run({ replace: true }),
    /**
     * Сверка. Без interval — возврат из фона: сразу, темп сбрасывается. С interval — такт таймера: закрытые состояния молчат,
     * оставленная без действий вкладка (idle) и «error» при недоступном сервере пропускают такты. Одинаковый ожидающий запрос
     * не дублируется.
     */
    poll({ interval = false, idle = false } = {}) {
      if (!interval) {
        resetPace()
        return run({ replace: false })
      }
      if (CLOSED_STATES.has(status)) return null
      if (idle && DATA_STATES.has(status)) {
        idleTicks += 1
        if (idleTicks % IDLE_EVERY !== 0) return null
      } else {
        idleTicks = 0
      }
      if (backoff && status === 'error') {
        backoffTicks += 1
        if (backoffTicks % BACKOFF_EVERY !== 0) return null
      }
      return run({ replace: false })
    },
    /** Отчёт мог измениться (импорт применён): начатый запрос отменяется, запускается один новый. */
    refresh: () => run({ replace: true }),
    /** «Повторить» после сбоя: показывается загрузка, версия забыта, темп сверки обычный. */
    retry() {
      if (disposed) return null
      resetPace()
      set(LOADING)
      return run({ replace: true })
    },
    /** Полный отчёт с инстанциями и аннотациями дел (первое раскрытие дела) или повтор после сбоя. */
    loadTexts() {
      if (disposed || status !== 'ready' || !textsOmitted() || texts === 'loading') return null
      wantTexts = true
      setTexts('loading')
      return run({ replace: true })
    },
    dispose() {
      disposed = true
      seq += 1
      controller?.abort()
      controller = null
      pending = null
    },
    snapshot: () => ({ status, report }),
  }
}
