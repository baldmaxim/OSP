// Стенд кабинета подрядчика (данные в памяти, cabinet-seed.js): ?page=cabinet — кабинет «ООО Альфа» в каркасе подрядчика
// (боковая панель в контрактном режиме + рабочая область, как ContractorLayout в src/App.jsx);
// ?route=/contractor?tab=company — открыть кабинет сразу по этому адресу (прямая ссылка, F5);
// ?page=admin — реестр расценок администратора на вкладке «Расценки подрядчиков (актуальные тендеры)»;
// ?page=signup&view=register|confirm|claim|forgot|reset — регистрация подрядчика (&closed=1 — закрыта);
// ?page=signups — «Регистрации подрядчиков» у администратора.
import './cabinet-seed.js'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import ContractorCabinetPage from '../../../src/pages/ContractorCabinetPage'
import RatesRegistryPage from '../../../src/pages/RatesRegistryPage'
import ContractorSignupPage from '../../../src/pages/ContractorSignupPage'
import ContractorSignupsTab from '../../../src/components/admin/ContractorSignupsTab'
import Sidebar from '../../../src/components/Sidebar'
import { ThemeProvider } from '../../../src/contexts/ThemeContext'
import { setAuthMode } from '../../../src/api/authMode'

const params = new URLSearchParams(window.location.search)
const page = params.get('page') || 'cabinet'
if (page === 'signup') setAuthMode({ mode: 'own', ownLogin: true, signup: params.get('closed') !== '1', signupMode: params.get('signupMode') }, () => false)
const START = { admin: '/rates-registry?tab=bids', signup: '/signup', signups: '/signups' }

// Каркас кабинета — как ContractorLayout в src/App.jsx: меню подрядчика (contractorMode) и рабочая область. Число тендеров для бейджа
// «Тендеры» сообщает страница (onTenderCount). Если каркас изменится в App.jsx, менять и здесь.
function ContractorShell({ tenderCount = 0, children }) {
  return (
    <ThemeProvider>
      <div className="layout layout--contractor">
        <Sidebar contractorMode contractorNav={{ tenderCount }} />
        <main className="main-content">{children}</main>
      </div>
    </ThemeProvider>
  )
}

function CabinetRoute() {
  const [tenderCount, setTenderCount] = useState(0)
  return (
    <ContractorShell tenderCount={tenderCount}>
      <ContractorCabinetPage onTenderCount={setTenderCount} />
    </ContractorShell>
  )
}

// Профиль подрядчика (в приложении — ProfilePage в том же каркасе): на стенде — только отметка, что переход состоялся.
function ProfileStub() {
  const { pathname } = useLocation()
  return <ContractorShell><div className="cab-state" data-testid="stand-location">{pathname}</div></ContractorShell>
}

createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={[params.get('route') || START[page] || '/contractor']}>
    <Routes>
      <Route path="/signup" element={<ContractorSignupPage view={params.get('view') || 'register'} />} />
      <Route path="/signups" element={<ContractorSignupsTab />} />
      <Route path="/contractor" element={<CabinetRoute />} />
      <Route path="/profile" element={<ProfileStub />} />
      <Route path="/rates-registry" element={<RatesRegistryPage />} />
      <Route path="/partner" element={<div data-testid="stand-location">Вход подрядчика</div>} />
      <Route path="/login" element={<div data-testid="stand-location">Вход</div>} />
    </Routes>
  </MemoryRouter>,
)
