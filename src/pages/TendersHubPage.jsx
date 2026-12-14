import { useState, useEffect } from 'react'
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
import './TendersHome.css'

// task 254: страница-хаб «Тендеры». 10.12.2026 (владелец): без описаний; плитка «Тендеры» — реестр
// (гарантийный отдел, совместные и прочие — переключателем в его шапке, utils/tenderDeptSelection.js).
// 14.12.2026 (владелец): цвет — только у значков (tone — тона плиток меню, IconTile), плитки и «Тендеры» нейтральные,
// без полосы сверху и без розовой заливки; цвета счётчиков-предупреждений прежние. Разделы «ВОРы и РД» … «Проверка КП» —
// маленькие, столбцом слева; «Тендеры» — справа карточкой ограниченной ширины, а не полосой во всю страницу.
// Стили — TendersHome.css (TendersHubPage.css общий с хабом «Договоры и ДС», его не трогаем).
const SUBSECTIONS = [
  { to: '/vors', Icon: IconDocument, title: 'ВОРы и РД', tone: 'amber' },
  { to: '/tenders/materials', Icon: IconPackage, title: 'Тендеры на материалы', tone: 'teal' },
  { to: '/cost-plans', Icon: IconCalculator, title: 'Планы затрат', tone: 'violet' },
  // task 431: очередь проверки КП аналитиком-экономистом.
  { to: '/kp-review', Icon: IconShieldCheck, title: 'Проверка КП', tone: 'green' },
]

// Тендеры «в работе» по направлениям — подсказка счётчика: сама плитка считает только основное строительство.
const IN_PROGRESS_BY_DEPT = [
  ['ОС', 'constructionInProgress'],
  ['ГО', 'warrantyInProgress'],
  ['Совместные', 'jointInProgress'],
  ['Прочее', 'otherInProgress'],
]

// Счётчики раздела. warn — требует внимания. Нули не прячем (одинаковый набор у плитки), а приглушаем.
function subsectionCounters(to, counts) {
  if (!counts) return []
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
  const { scopedObjectIds } = useRole()
  // Счётчики. null — ещё не загружены: пока их нет, чисел не рисуем, место под них занято.
  const [counts, setCounts] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchTenderHubCounters(scopedObjectIds)
      .then((data) => { if (!cancelled) setCounts(data) })
      // Счётчики вспомогательные: молча остаёмся без них, страница работает.
      .catch((err) => console.error('Не удалось загрузить счётчики тендеров:', err?.message || err))
    return () => { cancelled = true }
  }, [scopedObjectIds])

  const inWork = counts?.constructionInProgress
  return (
    <div className="tenders-home">
      <Link
        to="/tenders/construction"
        className="thm-main"
        title="Реестр тендеров. Гарантийный отдел, совместные и прочие — переключателем в шапке реестра"
      >
        <span className="thm-main-head">
          <span className="thm-main-icon thm-tone--rose" aria-hidden><IconHardHat size={26} /></span>
          <h2 className="thm-main-title">Тендеры</h2>
        </span>
        {inWork > 0 && (
          <span
            className="thm-main-count"
            title={`В статусе «Идет тендерная процедура». По направлениям: ${
              IN_PROGRESS_BY_DEPT.map(([label, key]) => `${label} — ${counts[key] ?? 0}`).join(', ')}`}
          >
            <strong>{inWork}</strong> в работе
          </span>
        )}
        <span className="thm-main-go">
          Перейти <IconArrowRight size={18} />
        </span>
      </Link>

      <nav className="thm-grid" aria-label="Разделы тендеров">
        {SUBSECTIONS.map(({ to, Icon, title, tone }) => (
          <Link key={to} to={to} className="thm-tile">
            <span className={`thm-tile-icon thm-tone--${tone}`} aria-hidden><Icon size={18} /></span>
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
