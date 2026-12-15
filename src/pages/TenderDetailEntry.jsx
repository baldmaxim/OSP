import { lazy } from 'react'
import { useRole } from '../contexts/RoleContext'
import AccessDenied from '../components/AccessDenied'

const TenderDetailPage = lazy(() => import('./TenderDetailPage'))
const EstimatVorOnlyPage = lazy(() => import('./EstimatVorOnlyPage'))

// Право ВОР/РД не означает право читать полный тендер, участников или КП.
export default function TenderDetailEntry() {
  const { isEmployee, canView } = useRole()
  if (!isEmployee) return <AccessDenied />
  if (canView('tenders')) return <TenderDetailPage />
  if (canView('vors')) return <EstimatVorOnlyPage />
  return <AccessDenied />
}
