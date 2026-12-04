import { Suspense } from 'react'
import { useLocation } from 'react-router-dom'
import Sidebar from './Sidebar'
import ChunkErrorBoundary from './ChunkErrorBoundary'
import PageLoader from './PageLoader'

// Каркас кабинета подрядчика (/contractor): боковое меню в контрактном режиме + рабочая область — раскладка та же, что у
// сотрудника, но без EmployeeLayout (уведомлений, окна заявок ДП и проверок прав разделов сотрудника).
// Один и тот же каркас — в приложении (src/App.jsx) и на стенде кабинета (tests/tender/ui/cabinet-main.jsx).
export default function ContractorLayout({ children }) {
  const location = useLocation()
  return (
    <div className="layout layout--contractor">
      <Sidebar contractorMode />
      <main className="main-content">
        <ChunkErrorBoundary resetKey={location.pathname}>
          <Suspense fallback={<PageLoader />}>{children}</Suspense>
        </ChunkErrorBoundary>
      </main>
    </div>
  )
}
