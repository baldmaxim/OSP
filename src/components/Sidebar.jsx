import { useState, useEffect } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useRole } from '../contexts/RoleContext'
import { useNotifications } from '../contexts/NotificationsContext'
import { useMediaQuery } from '../hooks/useMediaQuery'
import ThemeToggle from './ThemeToggle'
import BrandLogo from './BrandLogo'
import { contractsEntry, isContractsPath } from '../utils/contractsHub'
import { contractsVisible } from '../utils/contractorContractsAccess'
import {
  IconGeneral,
  IconTasks,
  IconTenders,
  IconVors,
  IconMaterials,
  IconContracts,
  IconRates,
  IconReports,
  IconAdmin,
  IconProfile,
  IconNotifications,
} from './icons/NavIcons'
import './Sidebar.css'

// Контейнер иконки: единый размер/скругление, цветовой тон задаётся классом tone-*.
function IconContainer({ tone, children }) {
  return <span className={`nav-ic tone-${tone}`}>{children}</span>
}

// Иконка «Моя компания» (кабинет подрядчика) — здание, тот же outline-стиль, что в NavIcons.
function IconCompany() {
  return (
    <svg
      width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >
      <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
      <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
      <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
      <path d="M10 6h4" />
      <path d="M10 10h4" />
      <path d="M10 14h4" />
      <path d="M10 18h4" />
    </svg>
  )
}

// Один пункт меню. Активность — из текущего маршрута (NavLink), либо принудительно
// через forceActive (раздел «Тендеры» подсвечивается на /cost-plans и /vors).
// badge — необязательный счётчик (например, непрочитанные уведомления).
// active — явное состояние (кабинет подрядчика): маршрут одинаковый, а пункты различаются
// параметром адреса (?tab=company), которого NavLink не учитывает; тогда пункт — обычный Link,
// без собственной проверки маршрута. footer — вид пункта нижнего блока.
function NavItem({ to, label, tone, Icon, forceActive, badge, active, footer }) {
  const content = (
    <>
      <IconContainer tone={tone}><Icon /></IconContainer>
      <span className="nav-label">{label}</span>
      {badge > 0 && (
        <span className="nav-badge" aria-label={`${badge} непрочитанных`}>
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </>
  )
  if (active !== undefined) {
    return (
      <Link
        to={to}
        title={label}
        className={`nav-item${footer ? ' nav-item--footer' : ''}${active ? ' active' : ''}`}
        aria-current={active ? 'page' : undefined}
      >
        {content}
      </Link>
    )
  }
  return (
    <NavLink
      to={to}
      title={label}
      className={({ isActive }) => `nav-item ${(isActive || forceActive) ? 'active' : ''}`}
      aria-current={forceActive ? 'page' : undefined}
    >
      {content}
    </NavLink>
  )
}

// Двойной шеврон «свернуть меню»; в свёрнутом меню повёрнут на 180° — «развернуть» (поворот анимирован в CSS).
function CollapseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M11 17l-5-5 5-5" />
      <path d="M18 17l-5-5 5-5" />
    </svg>
  )
}

// Иконка «Выйти» — видна только в свёрнутом меню, где нет места для подписи.
function LogoutIcon() {
  return (
    <svg className="logout-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  )
}

// Свёрнутое меню (только иконки) запоминается в браузере; хранилище закрыто — меню просто развёрнуто.
const COLLAPSED_KEY = 'sidebar:collapsed'
function readCollapsed() {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
}

// Иконка-бургер для мобильного топбара.
function MenuIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  )
}

// contractorMode — кабинет подрядчика (маршрут /contractor, ContractorLayout): свой короткий набор пунктов вместо меню
// сотрудника; под логотипом — только название организации, подписи («Кабинет подрядчика») нет ни в панели, ни в мобильной
// полосе (у сотрудника под логотипом остаётся «Тендеры»). Включается явным признаком, роль для этого не угадывается.
// Решения пользователя: счётчика у «Тендеров» нет (04.12.2026); учётная запись и смена пароля — в «Моей компании» (отдельного
// «Профиля» в меню нет; общий ProfilePage подрядчику не открывается: маршрут /profile — только для сотрудника, EmployeeLayout).
function Sidebar({ contractorMode = false }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { logout, canView, isAdmin, isSuperAdmin, isEmployee, role, roleLabels, scopedObjectIds, contractorInfo, previewActive = false, previewSelfRegistered = false } = useRole()
  const { unreadCount, notifications } = useNotifications()

  // task 433: бейдж «Задачи» — мои задачи, которые горят (просрочены или на сегодня),
  // плюс задачи, ждущие моей приёмки. Берём из уже загруженных уведомлений, без
  // дополнительного запроса к БД.
  const urgentTasksCount = notifications.filter(n => n.kind === 'task' && n.days <= 0).length

  // Мобильное меню: скрытый off-canvas drawer вместо горизонтальной ленты.
  const isMobileNav = useMediaQuery('(max-width: 768px)')
  const [open, setOpen] = useState(false)

  // На компьютере меню сворачивается до колонки иконок — рабочей области больше. На телефоне меню — выезжающая
  // панель, там не сворачивается.
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const isCollapsed = collapsed && !isMobileNav
  // Край меню едет только после нажатия на шеврон, не при загрузке страницы (Sidebar.css, «Свёрнутое меню»).
  const [animate, setAnimate] = useState(false)
  const toggleCollapsed = () => {
    setAnimate(true)
    setCollapsed(prev => {
      const next = !prev
      try { localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0') } catch { /* приватный режим */ }
      return next
    })
  }

  // Закрываем drawer при переходе (клик по пункту → навигация) и по Escape.
  // Подрядчик: нажатие на уже открытый раздел («Моя компания» — тот же адрес) меняет только location.key (ссылка на тот же
  // адрес — замена записи истории), меню закрывается и тогда. У сотрудника — как было.
  const contractorNavKey = contractorMode ? location.key : ''
  useEffect(() => { setOpen(false) }, [location.pathname, location.search, contractorNavKey])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // Блокируем прокрутку фона, пока меню открыто.
  useEffect(() => {
    if (!(isMobileNav && open)) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [isMobileNav, open])

  // Свайп: от левого края вправо — открыть; влево по открытому — закрыть.
  useEffect(() => {
    if (!isMobileNav) return
    let sx = 0, sy = 0, track = false
    const onStart = (e) => {
      const t = e.touches[0]
      sx = t.clientX; sy = t.clientY
      track = open || sx <= 24 // тянем либо при открытом (для закрытия), либо от левого края
    }
    const onEnd = (e) => {
      if (!track) return
      const t = e.changedTouches[0]
      const dx = t.clientX - sx
      const dy = t.clientY - sy
      if (Math.abs(dx) < 60 || Math.abs(dx) <= Math.abs(dy)) return // не горизонтальный жест
      if (!open && sx <= 24 && dx > 0) setOpen(true)
      else if (open && dx < 0) setOpen(false)
    }
    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchend', onEnd)
    }
  }, [isMobileNav, open])

  // task 254: «Тендеры» — единый пункт-ссылка на страницу-хаб /tenders.
  // Подсвечиваем его активным на любой странице раздела тендеров.
  const isInTendersSection =
    location.pathname.startsWith('/tenders')
    || location.pathname.startsWith('/cost-plans')
    || location.pathname.startsWith('/vors')
    || location.pathname.startsWith('/kp-review')

  // Кабинет подрядчика: «Тендеры», «Договоры» и «Моя компания» — один маршрут, различаются параметром ?tab=
  // (та же проверка, что в самой странице кабинета: неизвестное значение и ?tab=contracts без раздела — вкладка тендеров).
  const cabinetTab = new URLSearchParams(location.search).get('tab')
  const companyTab = cabinetTab === 'company'
  const contractsShown = contractsVisible({ previewActive, selfRegistered: previewSelfRegistered })
  const contractsTab = contractsShown && cabinetTab === 'contracts'
  const onCabinet = location.pathname === '/contractor' || location.pathname.startsWith('/contractor/')
  // Организация кабинета; в просмотре от имени подрядчика RoleContext подставляет организацию просмотра.
  const contractorOrgName = contractorMode ? String(contractorInfo?.name || '').trim() : ''
  const contractorItems = [
    {
      key: 'tenders',
      to: '/contractor',
      label: 'Тендеры',
      tone: 'rose',
      Icon: IconTenders,
      active: onCabinet && !companyTab && !contractsTab,
    },
    contractsShown && {
      key: 'contracts',
      to: '/contractor?tab=contracts',
      label: 'Договоры',
      tone: 'sand',
      Icon: IconContracts,
      active: onCabinet && contractsTab,
    },
  ].filter(Boolean)

  // Конфиг пунктов навигации. Порядок, маршруты и права доступа — как были;
  // visible повторяет прежние гейты один-в-один.
  const navItems = [
    {
      key: 'general',
      to: '/general',
      label: 'Общая информация',
      tone: 'amber',
      Icon: IconGeneral,
      visible: canView('objects') || canView('contacts') || canView('counterparties') || canView('general_documents'),
    },
    {
      key: 'tasks',
      to: '/tasks',
      label: 'Задачи',
      tone: 'teal',
      Icon: IconTasks,
      // task 433: распределение задач по сотрудникам (канбан-доска + реестр).
      visible: canView('tasks'),
      badge: urgentTasksCount,
    },
    {
      key: 'tenders',
      // Руководитель строительства (привязан к объекту) попадает сразу в «Основное
      // строительство», минуя хаб-страницу /tenders.
      to: scopedObjectIds.length > 0 ? '/tenders/construction' : '/tenders',
      label: 'Тендеры',
      tone: 'rose',
      Icon: IconTenders,
      visible: canView('tenders'),
      forceActive: isInTendersSection,
    },
    {
      // Роль без доступа к тендерам, но с тендерами на материалы (снабжение):
      // вместо «Тендеров» — сразу их список.
      key: 'tenders-materials',
      to: '/tenders/materials',
      label: 'Тендеры на материалы',
      tone: 'sand',
      Icon: IconMaterials,
      visible: !canView('tenders') && canView('tenders_materials'),
    },
    {
      // Роль без доступа к тендерам, но с «ВОРами и РД» (сметно-технический
      // отдел): вместо «Тендеров» — сразу рабочий раздел.
      key: 'vors',
      to: '/vors',
      label: 'ВОРы и РД',
      tone: 'amber',
      Icon: IconVors,
      visible: !canView('tenders') && canView('vors'),
    },
    {
      // Реестр и три вида заявок — один пункт; виден, если открыт хотя бы один блок (право у каждого своё).
      key: 'contracts',
      to: contractsEntry(canView) || '/contracts',
      label: 'Договоры и ДС',
      tone: 'sand',
      Icon: IconContracts,
      visible: isEmployee && contractsEntry(canView) !== null,
      forceActive: isContractsPath(location.pathname),
    },
    {
      key: 'rates',
      to: '/rates-registry',
      label: 'Реестр расценок',
      tone: 'green',
      Icon: IconRates,
      // task 356: Реестр расценок — общий список расценок из всех источников.
      visible: canView('rates_registry'),
    },
    {
      key: 'reports',
      to: '/reports',
      label: 'Отчёты',
      tone: 'violet',
      Icon: IconReports,
      visible: canView('reports'),
    },
    {
      key: 'admin',
      to: '/admin',
      label: 'Администрирование',
      tone: 'slate',
      Icon: IconAdmin,
      // Всегда видно суперадминам, даже если они переключились на другую роль.
      visible: isAdmin || isSuperAdmin,
    },
  ]

  return (
    <>
      {isMobileNav && (
        <header className="mobile-topbar">
          <button
            type="button"
            className="mobile-menu-btn"
            onClick={() => setOpen(true)}
            aria-label="Открыть меню"
            aria-expanded={open}
          >
            <MenuIcon />
          </button>
          <div className="mobile-topbar-brand">
            <BrandLogo />
            {/* У подрядчика под логотипом подписи нет — только логотип (условный рендер: у класса свой display). */}
            {!contractorMode && <span className="mobile-topbar-sub">Тендеры</span>}
          </div>
          {isEmployee && (
            <NavLink to="/notifications" className="mobile-topbar-bell" title="Уведомления" aria-label="Уведомления">
              <IconNotifications />
              {unreadCount > 0 && (
                <span className="mobile-topbar-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
              )}
            </NavLink>
          )}
        </header>
      )}
      {isMobileNav && (
        <div
          className={`mobile-nav-backdrop ${open ? 'is-open' : ''}`}
          onClick={() => setOpen(false)}
          aria-hidden
        />
      )}
      {/* Место меню в раскладке и «тень» для сворачивания. Ширина распорки меняется сразу, а не анимацией: рабочая
          область меняет ширину один раз, а не на каждом кадре (06.11.2026: «долго закрывается» в «Заявках на ДС» —
          каждая смена ширины перерисовывала всю таблицу). Едет только край меню — сдвигом слоёв (Sidebar.css). */}
      {!isMobileNav && <div className={`sidebar-spacer${isCollapsed ? ' is-collapsed' : ''}`} aria-hidden />}
      {!isMobileNav && <div className={`sidebar-ghost${isCollapsed ? ' is-collapsed' : ''}${animate ? ' is-anim' : ''}`} aria-hidden />}
      <aside className={`sidebar ${open ? 'is-open' : ''} ${isCollapsed ? 'is-collapsed' : ''}${animate ? ' is-anim' : ''}${contractorMode ? ' sidebar--contractor' : ''}`}>
      <div className="sidebar-header">
        <div className="sidebar-brand">
          <div className="sidebar-brand-inner">
            <h1 className="sidebar-title"><BrandLogo /></h1>
            {!contractorMode && <p className="sidebar-subtitle">Тендеры</p>}
            {contractorOrgName && (
              // Длинное название обрезается (Sidebar.css, .sidebar--contractor .sidebar-org) — целиком в подсказке.
              <p className="sidebar-org" title={contractorOrgName}>{contractorOrgName}</p>
            )}
            {role && role !== 'contractor' && (
              <span className="sidebar-role">{roleLabels?.[role] || role}</span>
            )}
          </div>
        </div>
        {!isMobileNav && (
          <button
            type="button"
            className="sidebar-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={isCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
          >
            <CollapseIcon />
          </button>
        )}
      </div>

      <nav className="sidebar-nav" aria-label="Основная навигация">
        {contractorMode
          ? contractorItems.map((item) => (
            <NavItem
              key={item.key}
              to={item.to}
              label={item.label}
              tone={item.tone}
              Icon={item.Icon}
              active={item.active}
            />
          ))
          : navItems.filter((item) => item.visible).map((item) => (
            <NavItem
              key={item.key}
              to={item.to}
              label={item.label}
              tone={item.tone}
              Icon={item.Icon}
              forceActive={item.forceActive}
              badge={item.badge}
            />
          ))}
      </nav>

      <div className="sidebar-footer">
        {contractorMode && (
          <NavItem
            footer
            to="/contractor?tab=company"
            label="Моя компания"
            tone="green"
            Icon={IconCompany}
            active={onCabinet && companyTab}
          />
        )}
        {isEmployee && !contractorMode && (
          <NavLink
            to="/notifications"
            className={({ isActive }) => `nav-item nav-item--footer ${isActive ? 'active' : ''}`}
            title="Уведомления"
          >
            <IconContainer tone="rose"><IconNotifications /></IconContainer>
            <span className="nav-label">Уведомления</span>
            {unreadCount > 0 && (
              <span className="nav-badge" aria-label={`${unreadCount} непрочитанных`}>
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </NavLink>
        )}
        {/* Подрядчику «Профиля» нет: учётная запись и смена пароля — в «Моей компании» (пункт выше). */}
        {!contractorMode && (
          <NavLink to="/profile" className={({ isActive }) => `nav-item nav-item--footer ${isActive ? 'active' : ''}`} title="Профиль">
            <IconContainer tone="slate"><IconProfile /></IconContainer>
            <span className="nav-label">Профиль</span>
          </NavLink>
        )}
        {!contractorMode && <ThemeToggle />}
        <button
          className="logout-btn"
          title="Выйти"
          onClick={async () => {
            try {
              await logout()
              // Подрядчик возвращается на страницу входа подрядчика, как раньше в кабинете.
              navigate(contractorMode ? '/partner' : '/login')
            } catch (err) {
              alert(err.message)
            }
          }}
        >
          <LogoutIcon />
          <span className="logout-label">Выйти</span>
        </button>
      </div>
    </aside>
    </>
  )
}

export default Sidebar
