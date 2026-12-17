import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  IconHardHat,
  IconShieldCheck,
  IconDocument,
  IconPackage,
  IconCalculator,
  IconArrowRight,
} from '../components/icons/TenderHubIcons'
import { useRole } from '../contexts/RoleContext'
import { fetchTenderHubCounters } from '../services/tenderCounters'
import { allowedTenderDepts } from '../utils/tenderDeptSelection'
import './TendersHome.css'

// task 254: страница-хаб «Тендеры». 10.12.2026 (владелец): без описаний; плитка «Тендеры» — реестр
// (гарантийный отдел, совместные и прочие — переключателем в его шапке, utils/tenderDeptSelection.js).
// 14.12.2026 (владелец): без цветов — плитки, значки и «Тендеры» нейтральные (серые), без полосы сверху и розовой заливки;
// цвета счётчиков-предупреждений прежние. Один столбец слева: сверху «Тендеры», под ним разделы «ВОРы и РД» … «Проверка КП» —
// маленькие плитки одного размера.
// Стили — TendersHome.css (TendersHubPage.css общий с хабом «Договоры и ДС», его не трогаем).
// Права по направлениям (17.12.2026): плитка есть у роли, которой открыт её раздел. show(allowed, can) — allowed: направления
// роли, can: canView. «Планы затрат» — ОС; «Тендеры на материалы» — ОС или право «Тендеры на материалы»; «ВОРы и РД» — ОС, совместные
// или право «ВОРы и РД»; «Проверка КП» — любое направление.
const SUBSECTIONS = [
  { to: '/vors', Icon: IconDocument, title: 'ВОРы и РД', show: (a, can) => a.includes('construction') || a.includes('joint') || can('vors') },
  { to: '/tenders/materials', Icon: IconPackage, title: 'Тендеры на материалы', show: (a, can) => a.includes('construction') || can('tenders_materials') },
  { to: '/cost-plans', Icon: IconCalculator, title: 'Планы затрат', show: (a) => a.includes('construction') },
  // task 431: очередь проверки КП аналитиком-экономистом.
  { to: '/kp-review', Icon: IconShieldCheck, title: 'Проверка КП', show: (a) => a.length > 0 },
]

// Тендеры «в работе» по направлениям — подсказка счётчика: сама плитка считает только основное строительство.
// Только разрешённые роли направления: чужие не называются и не запрашиваются.
const IN_PROGRESS_BY_DEPT = [
  ['ОС', 'constructionInProgress', 'construction'],
  ['ГО', 'warrantyInProgress', 'warranty'],
  ['Совместные', 'jointInProgress', 'joint'],
  ['Прочее', 'otherInProgress', 'other'],
]

// Счётчики раздела. warn — требует внимания. Нули не прячем (одинаковый набор у плитки), а приглушаем.
function subsectionCounters(to, counts) {
  if (!counts) return []
  return rawSubsectionCounters(to, counts).filter((c) => c.value !== null)
}

function rawSubsectionCounters(to, counts) {
  switch (to) {
    case '/vors':
      return [
        { label: 'в работе', value: counts.vorInProgress },
        { label: 'не начат', value: counts.vorNotStarted },
      ]
    case '/tenders/materials':
      return [
        { label: 'в работе', value: counts.materialsInProgress },
        { label: 'не начат', value: counts.materialsNotStarted },
      ]
    case '/cost-plans':
      return [
        { label: 'в работе', value: counts.costPlanInProgress },
        { label: 'не начат', value: counts.costPlanNotStarted },
        { label: 'ожидание КП', value: counts.costPlanAwaitingKp, warn: true },
      ]
    case '/kp-review':
      return [{ label: 'на проверке', value: counts.kpPending, warn: true }]
    default:
      return []
  }
}

function TendersHubPage() {
  const { scopedObjectIds, canView } = useRole()
  // Направления, открытые роли («Права доступа» → «Тендеры: ОС / ГО / совместные / прочее»): плитка «Тендеры» и счётчики —
  // только по ним; запрещённые направления не запрашиваются.
  const allowed = allowedTenderDepts(canView)
  const allowedKey = allowed.join(',')
  const vorsRight = canView('vors')
  const materialsRight = canView('tenders_materials')
  // Счётчики. null — ещё не загружены: пока их нет, чисел не рисуем, место под них занято.
  const [counts, setCounts] = useState(null)

  useEffect(() => {
    let cancelled = false
    setCounts(null)
    fetchTenderHubCounters(scopedObjectIds, { allowed: allowedKey ? allowedKey.split(',') : [], vors: vorsRight, materials: materialsRight })
      .then((data) => { if (!cancelled) setCounts(data) })
      // Счётчики вспомогательные: молча остаёмся без них, страница работает.
      .catch((err) => console.error('Не удалось загрузить счётчики тендеров:', err?.message || err))
    return () => { cancelled = true }
  }, [scopedObjectIds, allowedKey, vorsRight, materialsRight])

  const subsections = useMemo(() => SUBSECTIONS.filter((s) => s.show(allowed, canView)), [allowedKey, vorsRight, materialsRight]) // eslint-disable-line react-hooks/exhaustive-deps
  const inProgressByDept = IN_PROGRESS_BY_DEPT.filter(([, , key]) => allowed.includes(key))
  // Число на плитке — тендеры ОС «в работе»; роли без ОС (например, только гарантийный отдел) — сумма её направлений.
  const inWork = !counts ? undefined
    : allowed.includes('construction') ? counts.constructionInProgress
      : inProgressByDept.reduce((sum, [, key]) => sum + (counts[key] ?? 0), 0)
  if (allowed.length === 0 && subsections.length === 0) {
    return (
      <div className="tenders-home">
        <p className="thm-empty" role="status">
          Вашей роли не открыто ни одно направление тендеров. Обратитесь к администратору: направления отмечаются в «Администрирование» → «Права доступа».
        </p>
      </div>
    )
  }
  return (
    <div className="tenders-home">
      {allowed.length > 0 && (
      <Link
        to="/tenders/construction"
        className="thm-main"
        title={allowed.length > 1
          ? 'Реестр тендеров. Гарантийный отдел, совместные и прочие — переключателем в шапке реестра'
          : 'Реестр тендеров'}
      >
        <span className="thm-main-head">
          <span className="thm-main-icon" aria-hidden><IconHardHat size={24} /></span>
          <h2 className="thm-main-title">Тендеры</h2>
        </span>
        {inWork > 0 && (
          <span
            className="thm-main-count"
            title={`В статусе «Идет тендерная процедура». По направлениям: ${
              inProgressByDept.map(([label, key]) => `${label} — ${counts[key] ?? 0}`).join(', ')}`}
          >
            <strong>{inWork}</strong> в работе
          </span>
        )}
        <span className="thm-main-go">
          Перейти <IconArrowRight size={18} />
        </span>
      </Link>
      )}

      <nav className="thm-grid" aria-label="Разделы тендеров">
        {subsections.map(({ to, Icon, title }) => (
          <Link key={to} to={to} className="thm-tile">
            <span className="thm-tile-icon" aria-hidden><Icon size={18} /></span>
            <strong className="thm-tile-title">{title}</strong>
            <span className="thm-tile-arrow" aria-hidden><IconArrowRight size={16} /></span>
            <span className="thm-counts">
              {subsectionCounters(to, counts).map((c) => (
                <span key={c.label} className={`thm-count${c.warn ? ' is-warn' : ''}${c.value ? '' : ' is-zero'}`}>
                  <strong>{c.value ?? 0}</strong> {c.label}
                </span>
              ))}
            </span>
          </Link>
        ))}
      </nav>
    </div>
  )
}

export default TendersHubPage
