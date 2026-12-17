import { Navigate, useLocation } from 'react-router-dom'
import { legacyDeptTarget } from '../utils/tenderDeptSelection'

// Прежние реестры /tenders/warranty|joint|other (закладки, ссылки в письмах и уведомлениях) — теперь направления
// одного реестра /tenders/construction (utils/tenderDeptSelection.js). Переход сохраняет остальные параметры:
// ?edit=<id> из карточки тендера открывает форму правки. Направление, не открытое роли («Права доступа»), реестр отбрасывает сам:
// ?dept= нормализуется по разрешённым (deptFromParam), форма правки чужого тендера не открывается.
export default function TendersDeptRedirect({ department }) {
  const { search, hash } = useLocation()
  return <Navigate to={`${legacyDeptTarget(department, search)}${hash}`} replace />
}
