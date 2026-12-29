// Стенд кабинета подрядчика (данные в памяти, cabinet-seed.js): ?page=cabinet — кабинет «ООО Альфа» в том же каркасе, что в
// приложении (src/components/ContractorLayout.jsx: боковая панель в контрактном режиме + рабочая область);
// ?route=/contractor?tab=company — открыть кабинет сразу по этому адресу (прямая ссылка, F5);
// ?page=admin — реестр расценок администратора: вкладка КП → «Актуальные тендеры» (&employee=1 — сотрудник, не администратор);
// ?page=signup&view=register|confirm|claim|forgot|reset — регистрация подрядчика (&closed=1 — закрыта);
// ?page=signups — «Регистрации подрядчиков» у администратора;
// ?page=contracts-data — чтение и черновик раздела «Договоры» без экранов (model/data.js, model/store.js): всё, что они отдают, —
// в window.__contracts (там же setCp — другая организация просмотра); ?cp= — организация, пустая — вне просмотра;
// ?page=role-context — настоящий RoleContext с вошедшим администратором (в window.__roleContext): что он стирает из черновика
// кабинета, когда просмотр кончается.
import './cabinet-seed.js'
import { lazy, Suspense, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, Navigate } from 'react-router-dom'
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
const START = { admin: '/rates-registry?tab=bids', signup: '/signup', signups: '/signups', 'contracts-data': '/contracts-data', 'role-context': '/role-context' }

// Модули раздела — только по требованию: в сборку страницы кабинета они не входят, иначе не проверить, что подрядчик их не грузит.
const ContractsData = lazy(async () => {
  const [data, store, { setCabinetPreview }] = await Promise.all([
    import('../../../src/pages/contractor-contracts/model/data.js'),
    import('../../../src/pages/contractor-contracts/model/store.js'),
    import('../../../src/services/cabinetPreview.js'),
  ])
  // Два читателя одного и того же: запрос на всех должен быть один.
  function Files({ contract, at }) {
    const files = data.useFiles(contract)
    ;(window.__contracts.files[at] ||= {})[contract.id] = files
    return null
  }
  function Reader({ cpId, at }) {
    const list = data.useContracts(cpId)
    const parts = data.useParts(list.contracts)
    // Новый массив на каждой отрисовке — как [contract] у экрана договора: чтение от этого не повторяется.
    const single = data.useParts(list.contracts.filter((contract) => contract.id === 'c-facade'))
    const drafts = data.useDrafts()
    Object.assign(window.__contracts.readers[at] ||= {}, { list, parts, single, drafts })
    return list.contracts.map((contract) => <Files key={contract.id} contract={contract} at={at} />)
  }
  function Probe() {
    const [cpId, setCp] = useState(params.get('cp') ?? 'cp-alpha')
    setCabinetPreview(cpId || null)
    window.__contracts = Object.assign(window.__contracts || {}, { setCp, cpId, store, readers: [], files: [] })
    return [0, 1].map((at) => <Reader key={`${cpId}-${at}`} cpId={cpId} at={at} />)
  }
  return { default: Probe }
})

// Стенды подменяют RoleContext целиком; хвост «?real» обходит подмену.
const RealRoleContext = lazy(async () => {
  const [{ RoleProvider, useRole }, { supabase }] = await Promise.all([
    import('../../../src/contexts/RoleContext.jsx?real'),
    import('./fake-supabase.js'),
  ])
  supabase.auth.getSession = async () => ({ data: { session: { user: { id: 'admin-1', email: 'admin@example.invalid' } } } })
  window.__fakeDb.user_roles = [{ user_id: 'admin-1', role: 'admin', is_approved: true }]
  function Probe() {
    window.__roleContext = useRole()
    return null
  }
  return { default: () => <RoleProvider><Probe /></RoleProvider> }
})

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
      <Route path="/contractor/negotiations" element={<Navigate to="/contractor?tab=contracts" replace />} />
      <Route path="/contracts-data" element={<Suspense fallback={null}><ContractsData /></Suspense>} />
      <Route path="/role-context" element={<Suspense fallback={null}><RealRoleContext /></Suspense>} />
      <Route path="/rates-registry" element={<RatesRegistryPage />} />
      <Route path="/partner" element={<div data-testid="stand-location">Вход подрядчика</div>} />
      <Route path="/login" element={<div data-testid="stand-location">Вход</div>} />
    </Routes>
  </MemoryRouter>,
)
