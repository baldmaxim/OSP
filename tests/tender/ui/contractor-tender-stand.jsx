// Стенд экрана тендера подрядчика (src/pages/contractor-tender), данные в памяти (contractor-tender-stand.seed.js; параметры — в его шапке).
// Экран — в том же каркасе кабинета (ContractorLayout: боковая панель + рабочая область), что в приложении, но вне ContractorCabinetPage:
// в кабинет он включается отдельной задачей. Страница стенда держит тендер как страница кабинета: принимает onTenderChange / onSummary /
// onDeclined и пишет их в журналы (window.__tenderChanges, __summaries, __declined). Адрес — настоящий (BrowserRouter): F5 сохраняет ?view=.
// window.__standSetScenario('other') — перейти к другому тендеру без перезагрузки страницы (данные в памяти сохраняются).
import { SCENARIO, ROWS } from './contractor-tender-stand.seed.js'
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import '../../../src/pages/ContractorCabinetPage.css'
import ContractorTenderScreen from '../../../src/pages/contractor-tender'
import ContractorLayout from '../../../src/components/ContractorLayout'
import { ThemeProvider } from '../../../src/contexts/ThemeContext'

const CONTRACTOR = window.__fakeRole.contractorInfo
window.__tenderChanges = []
window.__summaries = []
window.__declined = 0

function Host() {
  const [key, setKey] = useState(SCENARIO)
  const [rows, setRows] = useState(ROWS)
  window.__standSetScenario = setKey
  const tender = rows[key]
  const onTenderChange = useCallback((patch) => {
    window.__tenderChanges.push(patch)
    setRows((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }))
  }, [key])
  const onSummary = useCallback((s) => { window.__summaries.push(s) }, [])
  const onDeclined = useCallback(() => { window.__declined += 1 }, [])
  const numbers = new Map(Object.values(rows).map((r) => [r.id, r.public_tender_number]))
  return (
    <div className="cab-page">
      <ContractorTenderScreen
        tender={tender}
        contractor={CONTRACTOR}
        // ?preview=1 — просмотр «от имени подрядчика» (его включает страница кабинета).
        previewCounterpartyId={new URLSearchParams(window.location.search).get('preview') === '1' ? CONTRACTOR.id : null}
        tenderNumbers={numbers}
        companyCard={null}
        companyAnswers={null}
        onCompanyAnswers={() => {}}
        onTenderChange={onTenderChange}
        onSummary={onSummary}
        onDeclined={onDeclined}
      />
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <Routes>
      <Route path="/contractor-tender-stand.html" element={<ThemeProvider><ContractorLayout><Host /></ContractorLayout></ThemeProvider>} />
      <Route path="/contractor" element={<div data-testid="stand-location">Реестр кабинета <Link to="/contractor-tender-stand.html">назад</Link></div>} />
    </Routes>
  </BrowserRouter>,
)
