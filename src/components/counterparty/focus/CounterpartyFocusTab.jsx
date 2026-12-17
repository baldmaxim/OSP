import { Notice } from '../../../shared/ui/notice'
import { IconFile, IconLink } from '../../icons/ActionIcons'
import FocusCheckList from './FocusCheckList'
import FocusFinances from './FocusFinances'
import FocusLegal from './FocusLegal'
import FocusReportDetails from './FocusReportDetails'
import FocusSummary from './FocusSummary'
import { FOCUS_STATE_TEXT, getFocusState } from './focusModel.js'
import './CounterpartyFocusTab.css'

const STATE_TONE = { ambiguous: 'warning', error: 'danger' }

/** @param {{inn?: string | null, status?: import('./focusModel.js').FocusState, report?: import('./focusModel.js').FocusReport}} props */
export default function CounterpartyFocusTab({ inn, status, report }) {
  const state = getFocusState({ inn, status, report })
  const loading = state === 'loading'

  return (
    <div className="cpf" data-focus-state={state}>
      {state === 'ready' ? (
        <>
          <FocusSummary company={report.company} reportDate={report.reportDate} refreshWarning={report.refreshWarning} />
          <FocusCheckList checks={report.checks} />
          <FocusFinances finance={report.finance} />
          <FocusLegal arbitration={report.arbitration} enforcement={report.enforcement} />
          <FocusReportDetails company={report.company} source={report.source} />
          <footer className="cpf-source">
            <span className="cpf-inline"><IconFile /> Данные из общего реестра</span>
            <span className="cpf-inline"><IconLink /> Совпадение по ИНН</span>
          </footer>
        </>
      ) : (
        <Notice tone={STATE_TONE[state]} role={loading ? 'status' : undefined} busy={loading}>
          {FOCUS_STATE_TEXT[state]}
        </Notice>
      )}
    </div>
  )
}
