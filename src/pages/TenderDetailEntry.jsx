import { lazy, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { db } from '../api'
import { useRole } from '../contexts/RoleContext'
import AccessDenied from '../components/AccessDenied'
import { allowedTenderDepts, tenderOpenAllowed } from '../utils/tenderDeptSelection'
import { DEPARTMENT_KEYS } from '../utils/tenderMove'

const TenderDetailPage = lazy(() => import('./TenderDetailPage'))
const EstimatVorOnlyPage = lazy(() => import('./EstimatVorOnlyPage'))

// Право ВОР/РД не означает право читать полный тендер, участников или КП.
// Права по направлениям (17.12.2026): карточка тендера направления, не открытого роли, не открывается; тендер на материалы —
// как реестр материалов. Если открыты все четыре направления (администратор, прежние роли), проверки нет и страница грузится сразу.
export default function TenderDetailEntry() {
  const { isEmployee, canView } = useRole()
  if (!isEmployee) return <AccessDenied />
  if (canView('tenders')) {
    const allowed = allowedTenderDepts(canView)
    if (allowed.length === DEPARTMENT_KEYS.length) return <TenderDetailPage />
    return <TenderDeptGate allowed={allowed} materialsRight={canView('tenders_materials')} vorsRight={canView('vors')} />
  }
  if (canView('vors')) return <EstimatVorOnlyPage />
  return <AccessDenied />
}

// Перед карточкой — один лёгкий запрос направления и типа тендера: у запрещённого направления карточка (и её запросы
// участников, КП, документов и истории) не монтируется вовсе. Нет самого тендера — страница сама покажет «Тендер не найден».
// ВОРы и РД направлениями не режутся: роль с правом «ВОРы и РД» видит такой тендер в сокращённом виде, как без права «Тендеры».
function TenderDeptGate({ allowed, materialsRight, vorsRight }) {
  const { tenderId } = useParams()
  const allowedKey = allowed.join(',')
  const [result, setResult] = useState({ id: null, status: 'loading' })

  useEffect(() => {
    let alive = true
    const done = (status) => { if (alive) setResult({ id: tenderId, status }) }
    db.from('tenders').select('id, department, tender_type').eq('id', tenderId).maybeSingle()
      .then(({ data, error }) => {
        if (error) { console.error('Не удалось проверить доступ к тендеру:', error.message); done('error'); return }
        done(!data || tenderOpenAllowed(data, (section) => section === 'tenders_materials' && materialsRight, allowed) ? 'ok' : 'denied')
      })
      .catch((err) => { console.error('Не удалось проверить доступ к тендеру:', err?.message || err); done('error') })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenderId, allowedKey, materialsRight])

  const status = result.id === tenderId ? result.status : 'loading'
  if (status === 'loading') return <div className="loading">Загрузка...</div>
  if (status === 'ok') return <TenderDetailPage />
  if (status === 'denied' && vorsRight) return <EstimatVorOnlyPage />
  if (status === 'denied') {
    return (
      <AccessDenied
        title="Нет доступа к тендерам этого направления"
        message="Тендер относится к направлению, которое вашей роли не открыто. Обратитесь к администратору, если доступ нужен."
        backTo="/tenders"
      />
    )
  }
  return (
    <AccessDenied
      title="Не удалось проверить доступ к тендеру"
      message="Обновите страницу и повторите попытку. Если ошибка повторится, обратитесь к администратору."
      backTo="/tenders"
    />
  )
}
