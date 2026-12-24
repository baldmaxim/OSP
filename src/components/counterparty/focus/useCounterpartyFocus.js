// Доменный хук вкладки «Контур.Фокус»: читает отчёт карточки с сервера и держит его актуальным. Вызовы и состояние —
// здесь, представление (CounterpartyFocusView) получает только { status, report }.
//
//   • запрос — по внутреннему id карточки при монтировании вкладки (до открытия вкладки запросов нет); «нет ИНН» определяет
//     сервер по актуальным реквизитам. На старом портале (вход Supabase) отчёт не запрашивается: состояние «unsupported»;
//   • область ответа — учётка (UUID из RoleContext), карточка и реквизиты (ИНН, КПП): смена любого — отмена прежнего запроса,
//     очистка результата и новое чтение; закрытие вкладки или карточки отпускает загрузчик (focusLoader.js);
//   • память открытой карточки (focusStore.js): отчёт и его version живут, пока карточка открыта. Вернулись на вкладку с
//     «Документов» — отчёт виден сразу, а запрос идёт сверкой по version;
//   • сверка — повторный запрос несёт version, сервер отвечает «не изменилось» (только метаданные). Интервал — штатный интервал
//     портала (POLL_INTERVAL_MS), пока вкладка смонтирована и документ виден; у оставленной без действий вкладки — реже (тот же
//     признак простоя, что у опроса таблиц); возврат из фона (visibilitychange, focus) — сразу; одинаковый ожидающий запрос не
//     дублируется;
//   • событие «импорт применён» (focusEvents.js) — начатая сверка отменяется, запускается одна новая;
//   • тексты судов тяжёлого отчёта — по запросу вкладки (texts.load), состояние — texts.state.
import { useCallback, useEffect, useRef, useState } from 'react'
import { counterpartyFocus, counterpartyFocusAvailable } from '../../../api/counterpartyFocus'
import { isUserIdle, markUserActive, watchUserActivity } from '../../../api/realtime'
import { POLL_INTERVAL_MS } from '../../../api/tablePolling'
import { useRole } from '../../../contexts/RoleContext'
import { subscribeFocusImportApplied } from './focusEvents.js'
import { DATA_STATES, createFocusLoader } from './focusLoader.js'
import { clearFocusStore, readFocusStore, writeFocusStore } from './focusStore.js'

// Возврат из фона присылает visibilitychange и focus почти одновременно: второй сигнал в течение этого срока не нужен.
const WAKE_DEBOUNCE_MS = 250
const LOADING = Object.freeze({ status: 'loading', report: null })
const NO_CARD = Object.freeze({ status: 'unavailable', report: null })
const UNSUPPORTED = Object.freeze({ status: 'unsupported', report: null })

const fromStore = (scope) => {
  const stored = scope ? readFocusStore(scope) : null
  return stored ? { scope, status: stored.status, report: stored.report } : null
}

/**
 * @param {{counterpartyId?: string | null, requisitesKey?: string}} options requisitesKey — признак текущих ИНН и КПП
 *   карточки: при его смене отчёт сбрасывается и читается заново.
 * @returns {{status: import('./focusModel.js').FocusState, report: import('./focusModel.js').FocusReport | null, retry: () => void,
 *   texts: {state: 'idle' | 'loading' | 'error', load: () => void}}}
 */
export function useCounterpartyFocus({ counterpartyId, requisitesKey = '' }) {
  const { user } = useRole()
  const userId = user?.id ?? null
  const available = counterpartyFocusAvailable()
  const scope = available && counterpartyId ? JSON.stringify([userId, counterpartyId, requisitesKey]) : null
  const [snapshot, setSnapshot] = useState(() => fromStore(scope))
  const [textsView, setTextsView] = useState({ scope: null, state: 'idle' })
  const loaderRef = useRef(null)

  useEffect(() => {
    if (!scope) return undefined
    const stored = readFocusStore(scope)
    if (!stored) clearFocusStore() // в памяти — отчёт другой области (учётки, карточки, реквизитов): ему здесь не место
    const loader = createFocusLoader({
      getCard: (id, options) => counterpartyFocus.getCard(id, options),
      cardId: counterpartyId,
      initial: stored,
      onChange: (view) => setSnapshot({ scope, ...view }),
      onTexts: (state) => setTextsView({ scope, state }),
      onState: (state) => (DATA_STATES.has(state.status) ? writeFocusStore(scope, state) : clearFocusStore()),
    })
    loaderRef.current = loader
    setTextsView({ scope, state: 'idle' }) // состояние текстов прежнего загрузчика этой же области новому не принадлежит
    watchUserActivity()
    loader.load()

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loader.poll({ interval: true, idle: isUserIdle() })
    }, POLL_INTERVAL_MS)
    let lastWake = -Infinity
    const wake = () => {
      if (document.visibilityState !== 'visible') return
      const at = performance.now()
      if (at - lastWake < WAKE_DEBOUNCE_MS) return
      lastWake = at
      markUserActive()
      loader.poll()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    const unsubscribe = subscribeFocusImportApplied(() => loader.refresh())

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
      unsubscribe()
      loader.dispose()
      if (loaderRef.current === loader) loaderRef.current = null
    }
  }, [scope, counterpartyId])

  const retry = useCallback(() => loaderRef.current?.retry(), [])
  const loadTexts = useCallback(() => { loaderRef.current?.loadTexts() }, [])
  // Снимок другой области (прежняя карточка, учётка или реквизиты) на экран не попадает ни на один кадр.
  const view = !available ? UNSUPPORTED : !scope ? NO_CARD : snapshot?.scope === scope ? snapshot : LOADING
  const texts = { state: textsView.scope === scope ? textsView.state : 'idle', load: loadTexts }
  return { status: view.status, report: view.report, retry, texts }
}
