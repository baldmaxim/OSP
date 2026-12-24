// Стенд экрана тендера подрядчика (src/pages/contractor-tender), данные в памяти (contractor-tender-stand.seed.js; параметры — в его шапке).
// Экран — в том же каркасе кабинета (ContractorLayout: боковая панель + рабочая область), что в приложении, но вне ContractorCabinetPage:
// в кабинет он включается отдельной задачей. Страница стенда держит тендер как страница кабинета: принимает onTenderChange / onSummary /
// onDeclined и пишет их в журналы (window.__tenderChanges, __summaries, __declined). Адрес — настоящий (BrowserRouter): F5 сохраняет ?view=.
// Анкета — в «Моей компании»: как страница кабинета, по ?tab=company&from=<тендер> вместо экрана тендера показывается её раздел
// (ContractorCompanyTab), а «Вернуться к тендеру» (/contractor?tender=…&view=offer) снова открывает экран; «назад» браузера работает.
// window.__standSetScenario('other') — перейти к другому тендеру без перезагрузки страницы (данные в памяти сохраняются).
import { SCENARIO, ROWS } from './contractor-tender-stand.seed.js'
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Link, useSearchParams } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import '../../../src/pages/ContractorCabinetPage.css'
import ContractorTenderScreen from '../../../src/pages/contractor-tender'
import { canEditOffer } from '../../../src/pages/contractor-tender/model/contractorTenderModel'
import ContractorCompanyTab from '../../../src/components/contractor/ContractorCompanyTab'
import ContractorLayout from '../../../src/components/ContractorLayout'
import { ThemeProvider } from '../../../src/contexts/ThemeContext'

const CONTRACTOR = window.__fakeRole.contractorInfo
window.__tenderChanges = []
window.__summaries = []
window.__declined = 0

// Данные тендеров живут выше маршрутов: переход в «Мою компанию» и обратно их не сбрасывает.
function Stand() {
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
  const host = <Host tender={tender} numbers={numbers} onTenderChange={onTenderChange} onSummary={onSummary} onDeclined={onDeclined} />
  const shell = <ThemeProvider><ContractorLayout>{host}</ContractorLayout></ThemeProvider>
  return (
    <Routes>
      <Route path="/contractor-tender-stand.html" element={shell} />
      <Route path="/contractor" element={<Cabinet shell={shell} />} />
    </Routes>
  )
}

// /contractor?tender=… — открытый тендер (туда ведёт «Вернуться к тендеру»), без параметра — реестр кабинета (заглушка).
function Cabinet({ shell }) {
  const [params] = useSearchParams()
  if (params.get('tender')) return shell
  return <div data-testid="stand-location">Реестр кабинета <Link to="/contractor-tender-stand.html">назад</Link></div>
}

function Host({ tender, numbers, onTenderChange, onSummary, onDeclined }) {
  const [params] = useSearchParams()
  // ?preview=1 — просмотр «от имени подрядчика» (его включает страница кабинета).
  const previewCounterpartyId = new URLSearchParams(window.location.search).get('preview') === '1' ? CONTRACTOR.id : null
  if (params.get('tab') === 'company') {
    // Как на странице кабинета: тендер, из которого пришли, — только со своим доступом.
    const fromTender = params.get('from') === tender.id && tender.access
      ? { id: tender.id, number: tender.public_tender_number, objectName: tender.objects?.name || '', canEdit: canEditOffer(tender) }
      : null
    return (
      <div className="cab-page">
        <ContractorCompanyTab card={null} companyAnswers={null} onCompanyAnswers={() => {}}
          fromTender={fromTender} previewCounterpartyId={previewCounterpartyId} />
      </div>
    )
  }
  return (
    <div className="cab-page">
      <ContractorTenderScreen
        tender={tender}
        contractor={CONTRACTOR}
        previewCounterpartyId={previewCounterpartyId}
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
    <Stand />
  </BrowserRouter>,
)
