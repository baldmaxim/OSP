// Доменный хук вкладки «Контур.Фокус»: читает отчёт карточки с сервера и держит его актуальным. Вызовы и состояние —
// здесь, представление (CounterpartyFocusView) получает только { status, report }.
//
//   • запрос — по внутреннему id карточки при монтировании вкладки (до открытия вкладки запросов нет); «нет ИНН» определяет
//     сервер по актуальным реквизитам;
//   • область ответа — учётка (UUID из RoleContext), карточка и реквизиты (ИНН, КПП): смена любого — отмена прежнего запроса,
//     очистка результата и новое чтение; закрытие вкладки или карточки отпускает загрузчик (focusLoader.js);
//   • сверка — отчёт и его version держатся в памяти; повторный запрос несёт version, сервер отвечает «не изменилось»
//     (только метаданные). Интервал — штатный интервал портала (POLL_INTERVAL_MS), пока вкладка смонтирована и документ
//     виден; возврат из фона (visibilitychange, focus) — сразу; одинаковый ожидающий запрос не дублируется;
//   • событие «импорт применён» (focusEvents.js) — начатая сверка отменяется, запускается одна новая.
import { useCallback, useEffect, useRef, useState } from 'react'
import { counterpartyFocus } from '../../../api/counterpartyFocus'
import { POLL_INTERVAL_MS } from '../../../api/tablePolling'
import { useRole } from '../../../contexts/RoleContext'
import { subscribeFocusImportApplied } from './focusEvents.js'
import { createFocusLoader } from './focusLoader.js'

// Возврат из фона присылает visibilitychange и focus почти одновременно: второй сигнал в течение этого срока не нужен.
const WAKE_DEBOUNCE_MS = 250
const LOADING = Object.freeze({ status: 'loading', report: null })
const NO_CARD = Object.freeze({ status: 'unavailable', report: null })

/**
 * @param {{counterpartyId?: string | null, requisitesKey?: string}} options requisitesKey — признак текущих ИНН и КПП
 *   карточки: при его смене отчёт сбрасывается и читается заново.
 * @returns {{status: import('./focusModel.js').FocusState, report: import('./focusModel.js').FocusReport | null, retry: () => void}}
 */
export function useCounterpartyFocus({ counterpartyId, requisitesKey = '' }) {
  const { user } = useRole()
  const userId = user?.id ?? null
  const scope = counterpartyId ? JSON.stringify([userId, counterpartyId, requisitesKey]) : null
  const [snapshot, setSnapshot] = useState(null)
  const loaderRef = useRef(null)

  useEffect(() => {
    if (!scope) return undefined
    const loader = createFocusLoader({
      getCard: (id, options) => counterpartyFocus.getCard(id, options),
      cardId: counterpartyId,
      onChange: (view) => setSnapshot({ scope, ...view }),
    })
    loaderRef.current = loader
    loader.load()

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loader.poll({ interval: true })
    }, POLL_INTERVAL_MS)
    let lastWake = -Infinity
    const wake = () => {
      if (document.visibilityState !== 'visible') return
      const at = performance.now()
      if (at - lastWake < WAKE_DEBOUNCE_MS) return
      lastWake = at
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
  // Снимок другой области (прежняя карточка, учётка или реквизиты) на экран не попадает ни на один кадр.
  const view = !scope ? NO_CARD : snapshot?.scope === scope ? snapshot : LOADING
  return { status: view.status, report: view.report, retry }
}
