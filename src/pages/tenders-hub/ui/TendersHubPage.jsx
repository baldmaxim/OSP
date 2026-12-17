import { useMemo } from 'react'
import { useRole } from '../../../contexts/RoleContext'
import { allowedTenderDepts } from '../../../utils/tenderDeptSelection'
import { isHubEmpty, visibleSections } from '../model/hubModel.js'
import useHubCounters from '../model/useHubCounters.js'
import TendersRegistryBanner from './TendersRegistryBanner.jsx'
import TendersSections from './TendersSections.jsx'
import './TendersHubPage.css'

// Главный экран «Тендеры» (/tenders) по макету su10 «Список»: заголовок, баннер «Реестр тендеров» (вход в реестр; число
// «в работе» и декор), подзаголовок «Разделы» и список разделов с чипами-счётчиками.
// История: 10.12.2026 (владелец) — без описаний, гарантийный отдел, совместные и прочие — переключателем в шапке реестра;
// 17.12.2026 — макет su10 «Список» вместо столбца плиток (решение 14.12 «без цветов» отменено), общие примитивы — src/shared/ui.
// Права по направлениям (17.12.2026): баннер и счётчики — только по разрешённым ролью направлениям, запрещённые не
// запрашиваются; видимость разделов — model/hubModel.js (HUB_SECTIONS[].show), правила прежние.
function TendersHubPage() {
  const { scopedObjectIds, canView } = useRole()
  const allowed = allowedTenderDepts(canView)
  const allowedKey = allowed.join(',')
  const vorsRight = canView('vors')
  const materialsRight = canView('tenders_materials')
  const { status, counts, failed } = useHubCounters({ objectIds: scopedObjectIds, allowed, vors: vorsRight, materials: materialsRight })
  const sections = useMemo(() => visibleSections(allowed, canView), [allowedKey, vorsRight, materialsRight]) // eslint-disable-line react-hooks/exhaustive-deps

  if (isHubEmpty(allowed, sections)) {
    return (
      <div className="thp">
        <h2 className="thp-title">Тендеры</h2>
        <p className="thp-empty" role="status">
          Вашей роли не открыто ни одно направление тендеров. Обратитесь к администратору: направления отмечаются в «Администрирование» → «Права доступа».
        </p>
      </div>
    )
  }

  return (
    <div className="thp">
      <h2 className="thp-title">Тендеры</h2>
      {allowed.length > 0 && <TendersRegistryBanner allowed={allowed} status={status} counts={counts} failed={failed} />}
      {sections.length > 0 && (
        <>
          <h3 className="thp-sections-title">Разделы</h3>
          {status === 'error' && (
            <p className="thp-note" role="status">Счётчики не загрузились — разделы открываются как обычно.</p>
          )}
          <TendersSections sections={sections} status={status} counts={counts} failed={failed} />
        </>
      )}
    </div>
  )
}

export default TendersHubPage
