import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Notice } from '../../../shared/ui/notice'
import { IconFile, IconLink } from '../../icons/ActionIcons'
import FocusCountOnly from './FocusCountOnly'
import FocusCourtsTab from './FocusCourtsTab'
import FocusFinanceTab from './FocusFinanceTab'
import FocusFoundedTab from './FocusFoundedTab'
import FocusLeasingTab from './FocusLeasingTab'
import FocusLicensesTab from './FocusLicensesTab'
import FocusLinksTab from './FocusLinksTab'
import FocusPermitsTab from './FocusPermitsTab'
import FocusProcurementTab from './FocusProcurementTab'
import FocusRequisitesTab from './FocusRequisitesTab'
import FocusSitesTab from './FocusSitesTab'
import FocusSummaryTab from './FocusSummaryTab'
import FocusTabBar from './FocusTabBar'
import FocusTaxesTab from './FocusTaxesTab'
import { tabSources, visibleTabs } from './focusDetailsModel.js'
import { FOCUS_STATE_TEXT, getFocusState, normalizeDetails, sourceLabel } from './focusModel.js'
import { readOtherInfo, sectionTabs, withoutSites } from './focusSectionsModel.js'
import './CounterpartyFocusTab.css'

const STATE_TONE = { unavailable: 'warning', forbidden: 'warning', error: 'danger' }
const PANEL = {
  summary: FocusSummaryTab, links: FocusLinksTab, finance: FocusFinanceTab, taxes: FocusTaxesTab, courts: FocusCourtsTab,
  procurement: FocusProcurementTab, licenses: FocusLicensesTab, requisites: FocusRequisitesTab,
}
// Вкладки разделов «Другой информации» с записями; остальные и разделы без записей — только число.
const SECTION_PANEL = { leasing: FocusLeasingTab, permits: FocusPermitsTab, sites: FocusSitesTab, founded: FocusFoundedTab }

function SectionPanel({ section, inn }) {
  if (!section.rows) return <FocusCountOnly title={section.heading} count={section.count} inn={inn} />
  const Records = SECTION_PANEL[section.id]
  return <Records rows={section.rows} note={section.note} />
}

// Отчёт с подвкладками по темам; под подвкладкой — из какой выгрузки и на какую дату её данные.
function Report({ report, texts }) {
  const id = useId()
  const [tab, setTab] = useState('summary')
  const details = useMemo(() => normalizeDetails(report.details), [report.details])
  const sections = useMemo(() => sectionTabs(report, details), [report, details])
  // Контакты, ушедшие на вкладку «Сайты», прежние подвкладки не повторяют.
  const former = useMemo(() => withoutSites(details), [details])
  const tabs = useMemo(() => [...visibleTabs(details), ...sections.map(({ id: tabId, title, count }) => ({ id: tabId, title, count }))], [details, sections])
  // Строки разделов со своей вкладкой в «Другой информации» «Сводки» не повторяются.
  const shown = useMemo(() => {
    const { rest } = readOtherInfo(report.company.otherInfo)
    return { ...report, company: { ...report.company, otherInfo: rest } }
  }, [report])
  // Отчёт мог измениться и лишиться выбранной подвкладки: тогда показывается «Сводка».
  const active = tabs.some((t) => t.id === tab) ? tab : 'summary'
  const section = sections.find((s) => s.id === active)
  const Body = PANEL[active]
  const sources = section ? section.sources : tabSources(active, shown, former)
  return (
    <>
      <FocusTabBar tabs={tabs} active={active} onSelect={setTab} idBase={id} />
      <div className="cpf-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${active}`} data-tab={active}>
        {section ? <SectionPanel section={section} inn={report.company.inn} /> : <Body report={shown} details={former} parsed={details} texts={texts} />}
        <footer className="cpf-source" data-source-kind={[...new Set(sources.map((s) => s.kind))].join(' ')}>
          {sources.map((s) => <span key={`${s.kind} ${s.date}`} className="cpf-inline cpf-source-date"><IconFile /> {sourceLabel(s.kind, s.date)}</span>)}
          <span className="cpf-inline"><IconLink /> Совпадение по ИНН</span>
        </footer>
      </div>
    </>
  )
}

/**
 * Представление отчёта: чистый компонент, данные приходят пропами (читает их CounterpartyFocusTab через useCounterpartyFocus).
 * @param {{status?: import('./focusModel.js').FocusState, report?: import('./focusModel.js').FocusReport | null, onRetry?: () => void,
 *   actions?: import('react').ReactNode, texts?: {state: 'idle' | 'loading' | 'error', load: () => void}}} props actions — кнопки вкладки
 *   (обновление из файла); показываются при готовом отчёте и пустой вкладке «отчёта ещё нет». texts — тексты судов тяжёлого отчёта.
 */
export default function CounterpartyFocusView({ status, report, onRetry, actions = null, texts }) {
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
        <Report report={report} texts={texts} />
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
