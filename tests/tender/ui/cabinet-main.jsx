// Стенд кабинета подрядчика (данные в памяти, cabinet-seed.js): ?page=cabinet — кабинет «ООО Альфа» в том же каркасе, что в
// приложении (src/components/ContractorLayout.jsx: боковая панель в контрактном режиме + рабочая область);
// ?route=/contractor?tab=company — открыть кабинет сразу по этому адресу (прямая ссылка, F5);
// ?page=admin — реестр расценок администратора: вкладка КП → «Актуальные тендеры» (&employee=1 — сотрудник, не администратор);
// ?page=signup&view=register|confirm|claim|forgot|reset — регистрация подрядчика (&closed=1 — закрыта);
// ?page=signups — «Регистрации подрядчиков» у администратора.
import './cabinet-seed.js'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import ContractorCabinetPage from '../../../src/pages/ContractorCabinetPage'
import RatesRegistryPage from '../../../src/pages/RatesRegistryPage'
import ContractorSignupPage from '../../../src/pages/ContractorSignupPage'
import ContractorSignupsTab from '../../../src/components/admin/ContractorSignupsTab'
import ContractorLayout from '../../../src/components/ContractorLayout'
import { ThemeProvider } from '../../../src/contexts/ThemeContext'
import { setAuthMode } from '../../../src/api/authMode'

const params = new URLSearchParams(window.location.search)
const page = params.get('page') || 'cabinet'
if (page === 'signup') setAuthMode({ mode: 'own', ownLogin: true, signup: params.get('closed') !== '1', signupMode: params.get('signupMode') }, () => false)
const START = { admin: '/rates-registry?tab=bids', signup: '/signup', signups: '/signups' }

// Кабинет — в каркасе приложения (App.jsx: /contractor → ContractorLayout). ThemeProvider в приложении — выше маршрутов.
const cabinet = (
  <ThemeProvider>
    <ContractorLayout><ContractorCabinetPage /></ContractorLayout>
  </ThemeProvider>
)

createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={[params.get('route') || START[page] || '/contractor']}>
    <Routes>
      <Route path="/signup" element={<ContractorSignupPage view={params.get('view') || 'register'} />} />
      <Route path="/signups" element={<ContractorSignupsTab />} />
      <Route path="/contractor" element={cabinet} />
      <Route path="/rates-registry" element={<RatesRegistryPage />} />
      <Route path="/partner" element={<div data-testid="stand-location">Вход подрядчика</div>} />
      <Route path="/login" element={<div data-testid="stand-location">Вход</div>} />
    </Routes>
  </MemoryRouter>,
)
