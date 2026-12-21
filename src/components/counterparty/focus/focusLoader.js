// Чтение отчёта «Контур.Фокус» одной карточки без React: состояние, сверка по отметке версии, отмена и защита от запоздалых
// ответов. Один загрузчик — одна область (учётка + карточка + реквизиты): при смене любого из них хук отпускает прежний
// загрузчик (dispose) и заводит новый, поэтому ответ прежней области до экрана не доходит. Внутри области действует
// только последний запрос: ответ принимается, если загрузчик не отпущен, номер запроса текущий и транспорт не отменён.
//
// Состояния: loading → ready | empty | no-inn (ответ сервера), forbidden (403), unavailable (404 OSP_NOT_FOUND), error (сбой
// первого чтения). Сбой при сверке уже показанного отчёта состояние не меняет: сервер недостижим, но отзыв права или
// удаление карточки ему не подтверждены. Синтетический 401 простоя (error.idle) — пауза: ничего не меняется.
import { NOT_FOUND_CODE } from '../../../api/counterpartyFocusClient.js'

// Состояния, в которых у клиента есть версия: по ней серверу достаточно ответить «не изменилось».
const DATA_STATES = new Set(['ready', 'empty', 'no-inn'])
// Состояния, где регулярная сверка по интервалу не нужна (повторяется только при возврате из фона и по явному действию).
const CLOSED_STATES = new Set(['forbidden', 'unavailable'])
const LOADING = Object.freeze({ status: 'loading', report: null })

const isReport = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {object} options
 * @param {(id: string, options: {version?: string, signal: AbortSignal}) => Promise<object>} options.getCard
 * @param {string} options.cardId
 * @param {(view: {status: string, report: object | null}) => void} options.onChange
 */
export function createFocusLoader({ getCard, cardId, onChange }) {
  let disposed = false
  let seq = 0
  let controller = null
  let pending = null
  let status = 'loading'
  let report = null
  let version = null

  const knownVersion = () => (DATA_STATES.has(status) ? version : null)

  function set(next) {
    const same = next.status === status && next.report === report
    status = next.status
    report = next.report
    version = DATA_STATES.has(status) ? next.version ?? null : null
    if (!same && !disposed) onChange({ status, report })
  }

  function onData(data, sentVersion) {
    if (data.unchanged === true) {
      // Только метаданные сверки: показанное остаётся. Короткий ответ без отправленной версии — ответ не по запросу.
      if (sentVersion !== null && DATA_STATES.has(status)) return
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
    set({ status: 'error', report: null })
  }

  /** replace: отменить начатый запрос и запустить новый; иначе одинаковый ожидающий запрос не дублируется. */
  function run({ replace }) {
    if (disposed) return null
    const sent = knownVersion()
    if (!replace && pending && pending.version === sent) return pending.promise
    controller?.abort()
    const mine = ++seq
    const mineController = new AbortController()
    controller = mineController
    const accepted = () => !disposed && mine === seq && !mineController.signal.aborted
    let request
    try {
      request = Promise.resolve(getCard(cardId, { ...(sent === null ? {} : { version: sent }), signal: mineController.signal }))
    } catch (error) {
      request = Promise.reject(error)
    }
    const entry = { version: sent }
    entry.promise = request
      .then(
        (data) => { if (accepted()) onData(data, sent) },
        (error) => { if (accepted() && error?.name !== 'AbortError') onFailure(error) },
      )
      .finally(() => { if (pending === entry) pending = null })
    pending = entry
    return entry.promise
  }

  return {
    /** Первое чтение при открытии вкладки. */
    load: () => run({ replace: true }),
    /** Сверка: по интервалу (interval) или при возврате из фона. Одинаковый ожидающий запрос не дублируется. */
    poll: ({ interval = false } = {}) => (interval && CLOSED_STATES.has(status) ? null : run({ replace: false })),
    /** Отчёт мог измениться (импорт применён): начатый запрос отменяется, запускается один новый. */
    refresh: () => run({ replace: true }),
    /** «Повторить» после сбоя: показывается загрузка, версия забыта. */
    retry() {
      if (disposed) return null
      set(LOADING)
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
