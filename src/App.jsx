import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { ThemeProvider } from './contexts/ThemeContext'
import { RoleProvider, useRole } from './contexts/RoleContext'
import { NotificationsProvider } from './contexts/NotificationsContext'
import { lazy, Suspense, useState } from 'react'
import Sidebar from './components/Sidebar'
import AccessError from './components/AccessError'
import AccessDenied from './components/AccessDenied'
import UpdatePrompt from './components/UpdatePrompt'
import DpRequestAlert from './components/dpRequests/DpRequestAlert'
import ChunkErrorBoundary from './components/ChunkErrorBoundary'
import RolePreviewBar from './components/RolePreviewBar'
import ReloginModal from './components/ReloginModal'
import { NoAccessPage, AccessRequestedPage, AuthDonePage } from './pages/SsoScreens'
import { CONTRACTS_REGISTRY_PATH, CONTRACT_SECTION_KEYS, contractsEntry } from './utils/contractsHub'
import './App.css'
// Глобальный мобильный слой — импортируется последним, чтобы перебивать базовые
// правила при равной специфичности (модалки/формы/таблицы/шапки на всех страницах).
import './mobile.css'

// security fix: route-level гейт по конкретному праву раздела (canView). Самодостаточен
// (проверяет загрузку/ошибку/тип пользователя), поэтому при отсутствии права запрещённая
// страница вообще НЕ монтируется и не делает Supabase-запросов. Секции — те же ключи, что
// в Sidebar (canView('tenders') и т.д.) и в role_permissions.section: единый словарь прав.
// Страница входа с адресом возврата: после входа через СУ-10 человек попадает туда, откуда пришёл.
const loginWithReturn = (location) => {
  const back = `${location.pathname}${location.search}`
  return back && back !== '/' ? `/login?returnUrl=${encodeURIComponent(back)}` : '/login'
}

function PermissionRoute({ section, anyOf, children }) {
  const { authLoading, roleError, isLoggedIn, isEmployee, canView } = useRole()
  const location = useLocation()
  if (authLoading) {
    return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-tertiary)' }}>Загрузка...</div>
  }
  if (roleError) return <AccessError message={roleError} />
  if (!isLoggedIn) return <Navigate to={loginWithReturn(location)} replace />
  if (!isEmployee) return <Navigate to="/contractor" replace />
  if (anyOf && anyOf.length > 0 && !anyOf.some((s) => canView(s))) return <AccessDenied />
  if (section && !canView(section)) return <AccessDenied />
  return children
}

// Стартовая страница — первый раздел, который роли доступен. Раньше всегда
// «Общая информация»: у роли без неё (например, сметно-технический отдел, у
// которого открыты только ВОРы и РД) вход заканчивался экраном «нет прав».
// Если тендеры закрыты, а ВОРы и РД открыты — это рабочий раздел, ведём туда.
function HomeRedirect() {
  const { canView } = useRole()
  const general = ['objects', 'contacts', 'counterparties', 'general_documents'].some((s) => canView(s))
  let to = '/general'
  if (!canView('tenders') && canView('vors')) to = '/vors'
  else if (!canView('tenders') && canView('tenders_materials')) to = '/tenders/materials'
  else if (general) to = '/general'
  else if (canView('tenders')) to = '/tenders'
  else if (canView('tasks')) to = '/tasks'
  else if (contractsEntry(canView)) to = contractsEntry(canView)
  else if (canView('reports')) to = '/reports'
  return <Navigate to={to} replace />
}

// Раздела «Заявка на заключение ДП» (/dp-requests) нет с 19.11.2026: заявки — карточки «Заключение ДП» на доске «Заявки на
// проверку ДП/ДС» (перенесены миграцией 20270219 с тем же id). Прежние ссылки (письма, закладки, ?request=<id>) ведут туда же.
function DpRequestsRedirect() {
  const { search, hash } = useLocation()
  return <Navigate to={`/doc-check-requests${search}${hash}`} replace />
}

// Lazy load всех страниц — загружаются только при переходе
const ObjectsPage = lazy(() => import('./pages/ObjectsPage'))
const ObjectDetailPage = lazy(() => import('./pages/ObjectDetailPage'))
const ContactsPage = lazy(() => import('./pages/ContactsPage'))
const CounterpartiesPage = lazy(() => import('./pages/CounterpartiesPage'))
const TendersHubPage = lazy(() => import('./pages/TendersHubPage'))
const TendersPage = lazy(() => import('./pages/TendersPage'))
const TenderDetailPage = lazy(() => import('./pages/TenderDetailPage'))
const SupplyPricingPage = lazy(() => import('./pages/SupplyPricingPage'))
const CostPlansPage = lazy(() => import('./pages/CostPlansPage'))
const VorsPage = lazy(() => import('./pages/VorsPage'))
const KpReviewPage = lazy(() => import('./pages/KpReviewPage'))
const SummaryPage = lazy(() => import('./pages/SummaryPage'))
const ContractsHubPage = lazy(() => import('./pages/ContractsHubPage'))
const ContractsPage = lazy(() => import('./pages/ContractsPage'))
const ReportsPage = lazy(() => import('./pages/ReportsPage'))
const LoginPage = lazy(() => import('./pages/LoginPage'))
// Кабинет подрядчика — одна страница с вкладками «Тендеры» и «Договоры».
// Прежние адреса (/contractor/proposals, /contractor/negotiations) остаются
// рабочими: по ним приходят ссылки из писем и закладки подрядчиков.
const ContractorCabinetPage = lazy(() => import('./pages/ContractorCabinetPage'))
const ContractorSignupPage = lazy(() => import('./pages/ContractorSignupPage'))
const GeneralInfoPage = lazy(() => import('./pages/GeneralInfoPage'))
const GeneralDocumentsPage = lazy(() => import('./pages/GeneralDocumentsPage'))
const DepartmentsPage = lazy(() => import('./pages/DepartmentsPage'))
const TasksPage = lazy(() => import('./pages/TasksPage'))
const RatesRegistryPage = lazy(() => import('./pages/RatesRegistryPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const ContractDetailPage = lazy(() => import('./pages/ContractDetailPage'))
const PsdcBatchPage = lazy(() => import('./pages/PsdcBatchPage'))
const DcRequestsPage = lazy(() => import('./pages/DcRequestsPage'))
const DocCheckRequestsPage = lazy(() => import('./pages/DocCheckRequestsPage'))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'))
const PublicTendersPage = lazy(() => import('./pages/PublicTendersPage'))

const PageLoader = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '50vh', color: 'var(--text-tertiary)' }}>
    Загрузка...
  </div>
)

// Компонент для защищённых маршрутов сотрудника
function EmployeeLayout() {
  const { isEmployee, isLoggedIn, authLoading, roleError } = useRole()
  const location = useLocation()

  if (authLoading) {
    return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-tertiary)' }}>Загрузка...</div>
  }

  // security fix (fail-closed): ошибка загрузки роли/прав → экран ошибки, НЕ внутренние
  // страницы и НЕ admin. Раньше тут пользователь с непроверенной ролью мог получить доступ.
  if (roleError) return <AccessError message={roleError} />

  if (!isLoggedIn) return <Navigate to={loginWithReturn(location)} replace />
  if (!isEmployee) return <Navigate to="/contractor" replace />

  return (
    <NotificationsProvider>
    {/* Большое окно о новой заявке на ДП — на любой странице, только у получателей из списка. */}
    <DpRequestAlert />
    <div className="layout">
      <Sidebar />
      <main className="main-content">
        <ChunkErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            {/* /notifications — доступен любому сотруднику; содержимое зависит от canView
                разделов (тендеры/договоры) внутри провайдера уведомлений. */}
            <Route path="/notifications" element={<PermissionRoute><NotificationsPage /></PermissionRoute>} />
            {/* /general — навигационный хаб; внутри карточки гейтятся по canView.
                Доступен сотруднику, у которого есть право хотя бы на один из разделов хаба. */}
            <Route path="/general" element={<GeneralInfoPage />} />
            <Route path="/general/objects" element={<PermissionRoute section="objects"><ObjectsPage /></PermissionRoute>} />
            <Route path="/general/objects/:objectId" element={<PermissionRoute section="objects"><ObjectDetailPage /></PermissionRoute>} />
            <Route path="/general/contacts" element={<PermissionRoute section="contacts"><ContactsPage /></PermissionRoute>} />
            <Route path="/general/counterparties" element={<PermissionRoute section="counterparties"><CounterpartiesPage /></PermissionRoute>} />
            <Route path="/general/documents" element={<PermissionRoute section="general_documents"><GeneralDocumentsPage /></PermissionRoute>} />
            {/* Отделы компании — справочник для любого сотрудника; правит администратор (права — в базе). */}
            <Route path="/general/departments" element={<PermissionRoute><DepartmentsPage /></PermissionRoute>} />
            {/* task 433: карточка задачи открывается query-параметром ?task=<id>,
                отдельного маршрута для неё нет — ссылка из уведомления ведёт сюда. */}
            <Route path="/tasks" element={<PermissionRoute section="tasks"><TasksPage /></PermissionRoute>} />
            <Route path="/tenders" element={<PermissionRoute section="tenders"><TendersHubPage /></PermissionRoute>} />
            {/* key обязателен: все три маршрута рендерят ОДИН И ТОТ ЖЕ компонент, и без
                разных ключей React переиспользует его экземпляр при переходе между
                отделами — состояние (фильтры списка, фильтры окна выбора контрагентов,
                раскрытая строка) переезжало из основного строительства в гарантийное
                и обратно, из-за чего часть данных «пропадала» из списков. */}
            <Route path="/tenders/construction" element={<PermissionRoute section="tenders"><TendersPage key="tenders-construction" department="construction" tenderType="main" /></PermissionRoute>} />
            <Route path="/tenders/warranty" element={<PermissionRoute section="tenders"><TendersPage key="tenders-warranty" department="warranty" tenderType="main" /></PermissionRoute>} />
            <Route path="/tenders/joint" element={<PermissionRoute section="tenders"><TendersPage key="tenders-joint" department="joint" tenderType="main" /></PermissionRoute>} />
            <Route path="/tenders/other" element={<PermissionRoute section="tenders"><TendersPage key="tenders-other" department="other" tenderType="main" /></PermissionRoute>} />
            {/* Тендеры на материалы — свой раздел прав (снабжение); кому открыты
                тендеры, открыт и этот список. */}
            <Route path="/tenders/materials" element={<PermissionRoute anyOf={['tenders', 'tenders_materials']}><TendersPage key="tenders-materials" tenderType="materials" /></PermissionRoute>} />
            {/* Расценка материалов ВОР снабжением: позиции и цены, без участников и КП — карточка тендера
                снабжению по-прежнему закрыта. id — тендер на материалы (или основной из карточки). */}
            <Route path="/tenders/materials/:tenderId/pricing" element={<PermissionRoute anyOf={['tenders', 'tenders_materials']}><SupplyPricingPage /></PermissionRoute>} />
            <Route path="/tenders/:tenderId" element={<PermissionRoute section="tenders"><TenderDetailPage /></PermissionRoute>} />
            <Route path="/cost-plans" element={<PermissionRoute section="tenders"><CostPlansPage /></PermissionRoute>} />
            {/* ВОРы и РД — свой раздел прав; кому открыты тендеры, открыта и эта страница. */}
            <Route path="/vors" element={<PermissionRoute anyOf={['tenders', 'vors']}><VorsPage /></PermissionRoute>} />
            <Route path="/kp-review" element={<PermissionRoute section="tenders"><KpReviewPage /></PermissionRoute>} />
            <Route path="/summary" element={<PermissionRoute section="tenders"><SummaryPage /></PermissionRoute>} />
            {/* «Анализ ВОР/КП» — окно в «Проверке КП» (09.11.2026); прежний адрес — для закладок. */}
            <Route path="/analysis-kp" element={<Navigate to="/kp-review" replace />} />
            {/* «Договоры и ДС» — хаб из четырёх блоков: открыт, если доступен хотя бы один, а каждая страница
                блока гейтится своим правом, как раньше (utils/contractsHub.js). */}
            <Route path="/contracts" element={<PermissionRoute anyOf={CONTRACT_SECTION_KEYS}><ContractsHubPage /></PermissionRoute>} />
            <Route path={CONTRACTS_REGISTRY_PATH} element={<PermissionRoute section="contracts"><ContractsPage /></PermissionRoute>} />
            <Route path="/contracts/psdc-batch" element={<PermissionRoute section="contracts"><PsdcBatchPage /></PermissionRoute>} />
            <Route path="/contracts/:contractId" element={<PermissionRoute section="contracts"><ContractDetailPage /></PermissionRoute>} />
            <Route path="/dc-requests" element={<PermissionRoute section="dc_requests"><DcRequestsPage /></PermissionRoute>} />
            <Route path="/dp-requests" element={<DpRequestsRedirect />} />
            <Route path="/doc-check-requests" element={<PermissionRoute section="doc_check_requests"><DocCheckRequestsPage /></PermissionRoute>} />
            {/* /profile — без отдельной секции в role_permissions: доступен любому
                сотруднику. PermissionRoute без section всё равно гейтит загрузку/ошибку
                роли/тип пользователя. */}
            <Route path="/rates-registry" element={<PermissionRoute section="rates_registry"><RatesRegistryPage /></PermissionRoute>} />
            {/* Расценки подрядчиков из кабинета — вкладка реестра расценок (только администратору); прежний адрес
                отдельной страницы ведёт туда. */}
            <Route path="/contractor-bids" element={<Navigate to="/rates-registry?tab=bids" replace />} />
            <Route path="/reports" element={<PermissionRoute section="reports"><ReportsPage /></PermissionRoute>} />
            <Route path="/admin" element={<PermissionRoute section="admin"><AdminPage /></PermissionRoute>} />
            <Route path="/profile" element={<PermissionRoute><ProfilePage /></PermissionRoute>} />
            <Route path="*" element={<HomeRedirect />} />
          </Routes>
        </Suspense>
        </ChunkErrorBoundary>
      </main>
    </div>
    </NotificationsProvider>
  )
}

// Каркас кабинета подрядчика: боковое меню в контрактном режиме + рабочая область — раскладка та же, что у
// сотрудника, но без EmployeeLayout (уведомлений, окна заявок ДП и проверок прав разделов сотрудника).
// tenderCount — число приглашений в тендеры для бейджа пункта «Тендеры»; страница сообщает его сама.
function ContractorLayout({ tenderCount = 0, children }) {
  const location = useLocation()
  return (
    <div className="layout layout--contractor">
      <Sidebar contractorMode contractorNav={{ tenderCount }} />
      <main className="main-content">
        <ChunkErrorBoundary resetKey={location.pathname}>
          <Suspense fallback={<PageLoader />}>{children}</Suspense>
        </ChunkErrorBoundary>
      </main>
    </div>
  )
}

function ContractorCabinetRoute() {
  const [tenderCount, setTenderCount] = useState(0)
  return (
    <ContractorLayout tenderCount={tenderCount}>
      <ContractorCabinetPage onTenderCount={setTenderCount} />
    </ContractorLayout>
  )
}

function AuthRoutes() {
  const { isLoggedIn, isEmployee, isContractor, authLoading } = useRole()
  const location = useLocation()

  if (authLoading) {
    return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-tertiary)' }}>Загрузка...</div>
  }

  return (
    <ChunkErrorBoundary resetKey={location.pathname}>
    <Suspense fallback={<PageLoader />}>
      <Routes>
        {/* Публичная страница тендеров — доступна без авторизации */}
        <Route path="/public/tenders" element={<PublicTendersPage />} />
        {/* Вход для сотрудников */}
        <Route
          path="/login"
          element={
            isLoggedIn
              ? <Navigate to={isEmployee ? "/general" : "/contractor"} replace />
              : <LoginPage variant="employee" />
          }
        />
        {/* Вход для подрядчиков (отдельная ссылка) */}
        <Route
          path="/partner"
          element={
            isLoggedIn
              ? <Navigate to={isEmployee ? "/general" : "/contractor"} replace />
              : <LoginPage variant="contractor" />
          }
        />
        {/* Регистрация подрядчика на сайте: страницы без входа, сервер решает, открыта ли она */}
        <Route
          path="/partner/register"
          element={isLoggedIn ? <Navigate to={isEmployee ? "/general" : "/contractor"} replace /> : <ContractorSignupPage view="register" />}
        />
        <Route path="/partner/confirm" element={<ContractorSignupPage view="confirm" />} />
        <Route path="/partner/claim" element={<ContractorSignupPage view="claim" />} />
        <Route path="/partner/forgot" element={<ContractorSignupPage view="forgot" />} />
        <Route path="/partner/reset" element={<ContractorSignupPage view="reset" />} />
        <Route
          path="/contractor"
          element={isContractor ? <ContractorCabinetRoute /> : <Navigate to="/partner" replace />}
        />
        {/* Вход через СУ-10: итог входа без сессии портала и окно повторного входа (SsoScreens.jsx). */}
        <Route path="/no-access" element={<NoAccessPage />} />
        <Route path="/access-requested" element={<AccessRequestedPage />} />
        <Route path="/auth/done" element={<AuthDonePage />} />
        <Route path="/contractor/proposals" element={<Navigate to="/contractor" replace />} />
        <Route path="/contractor/negotiations" element={<Navigate to="/contractor?tab=contracts" replace />} />
        <Route path="/*" element={<EmployeeLayout />} />
      </Routes>
    </Suspense>
    </ChunkErrorBoundary>
  )
}

function App() {
  return (
    <ThemeProvider>
      <RoleProvider>
        <BrowserRouter>
          <AuthRoutes />
        </BrowserRouter>
        {/* Полоса режима «просмотр от имени роли» — внутри RoleProvider (читает
            контекст), но вне роутера и layout'а сотрудника: из предпросмотра
            подрядчика надо иметь возможность выйти. */}
        <RolePreviewBar />
        {/* Свой вход: сессия закончилась — окно входа поверх страницы, набранное не теряется. */}
        <ReloginModal />
      </RoleProvider>
      {/* Попап «доступна новая версия» — на всех маршрутах, вне роутера (fixed). */}
      <UpdatePrompt />
    </ThemeProvider>
  )
}

export default App
