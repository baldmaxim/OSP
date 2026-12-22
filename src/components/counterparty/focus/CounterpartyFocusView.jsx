import { useLayoutEffect, useRef } from 'react'
import { Notice } from '../../../shared/ui/notice'
import { IconFile, IconLink } from '../../icons/ActionIcons'
import FocusCheckList from './FocusCheckList'
import FocusDetails from './FocusDetails'
import FocusFinances from './FocusFinances'
import FocusLegal from './FocusLegal'
import FocusReportDetails from './FocusReportDetails'
import FocusSummary from './FocusSummary'
import { FOCUS_STATE_TEXT, getFocusState, sourceKind, sourceNote } from './focusModel.js'
import './CounterpartyFocusTab.css'

const STATE_TONE = { unavailable: 'warning', forbidden: 'warning', error: 'danger' }

/**
 * Представление отчёта: чистый компонент, данные приходят пропами (читает их CounterpartyFocusTab через useCounterpartyFocus).
 * @param {{status?: import('./focusModel.js').FocusState, report?: import('./focusModel.js').FocusReport | null, onRetry?: () => void,
 *   actions?: import('react').ReactNode}} props actions — кнопки вкладки (обновление из файла); показываются при готовом отчёте и пустой вкладке «отчёта ещё нет».
 */
export default function CounterpartyFocusView({ status, report, onRetry, actions = null }) {
  const state = getFocusState({ status, report })
  const loading = state === 'loading'
  const rootRef = useRef(null)
  const stateRef = useRef(null)
  const keepFocus = useRef(false)

  // «Повторить»: кнопка исчезает вместе со сбоем, и фокус остаётся на блоке состояния. Когда ответ пришёл и блок уступил место
  // отчёту, фокус переходит на корень вкладки: иначе он ушёл бы в начало страницы.
  useLayoutEffect(() => {
    if (!keepFocus.current || state === 'loading') return
    keepFocus.current = false
    if (!stateRef.current) rootRef.current?.focus({ preventScroll: true })
  }, [state])

  const retry = () => {
    keepFocus.current = true
    stateRef.current?.focus({ preventScroll: true })
    onRetry()
  }

  return (
    <div className="cpf" ref={rootRef} tabIndex={-1} role="region" aria-label="Отчёт Контур.Фокуса" data-focus-state={state}>
      {actions && (state === 'ready' || state === 'empty') && actions}
      {state === 'ready' ? (
        <>
          <FocusSummary company={report.company} reportDate={report.reportDate} refreshWarning={report.refreshWarning} />
          <FocusCheckList checks={report.checks} />
          <FocusFinances finance={report.finance} />
          <FocusLegal arbitration={report.arbitration} enforcement={report.enforcement} />
          <FocusReportDetails company={report.company} source={report.source} />
          <FocusDetails details={report.details} reportDate={report.reportDate} />
          <footer className="cpf-source" data-source-kind={sourceKind(report.source)}>
            <span className="cpf-inline"><IconFile /> {sourceNote(report)}</span>
            <span className="cpf-inline"><IconLink /> Совпадение по ИНН</span>
          </footer>
        </>
      ) : (
        <div className="cpf-state" ref={stateRef} tabIndex={-1}>
          <Notice tone={STATE_TONE[state]} role="status" busy={loading}>
            {FOCUS_STATE_TEXT[state]}
          </Notice>
          {state === 'error' && onRetry && (
            <button type="button" className="btn-secondary cpf-retry" onClick={retry}>Повторить</button>
          )}
        </div>
      )}
    </div>
  )
}
