import { useNavigate } from 'react-router-dom'
import { useRole } from '../contexts/RoleContext'
import './GeneralInfoPage.css'

// Lucide-style SVG-иконки для карточек «Общей информации» (task 303 + 308).
// Все иконки единого стиля — currentColor + stroke 1.75, размер 40×40.
const sectionIconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  width: 40,
  height: 40,
  'aria-hidden': true,
}

const BuildingIcon = () => (
  <svg {...sectionIconProps}>
    <rect width="16" height="20" x="4" y="2" rx="2" />
    <path d="M9 22v-4h6v4" />
    <path d="M8 6h.01" />
    <path d="M16 6h.01" />
    <path d="M12 6h.01" />
    <path d="M12 10h.01" />
    <path d="M12 14h.01" />
    <path d="M16 10h.01" />
    <path d="M16 14h.01" />
    <path d="M8 10h.01" />
    <path d="M8 14h.01" />
  </svg>
)

const UsersIcon = () => (
  <svg {...sectionIconProps}>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
)

const BriefcaseIcon = () => (
  <svg {...sectionIconProps}>
    <rect width="20" height="14" x="2" y="7" rx="2" ry="2" />
    <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
    <path d="M2 13h20" />
  </svg>
)

const FileTextIcon = () => (
  <svg {...sectionIconProps}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
    <path d="M8 13h8" />
    <path d="M8 17h8" />
    <path d="M8 9h2" />
  </svg>
)

// Отделы компании: блоки «руководитель → подчинённые» — значок оргструктуры (Lucide network).
const NetworkIcon = () => (
  <svg {...sectionIconProps}>
    <rect x="16" y="16" width="6" height="6" rx="1" />
    <rect x="2" y="16" width="6" height="6" rx="1" />
    <rect x="9" y="2" width="6" height="6" rx="1" />
    <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
    <path d="M12 12V8" />
  </svg>
)

// Порталы компании по назначению: вся карточка — ссылка в новой вкладке, адрес на странице не показываем.
const PORTAL_GROUPS = [
  {
    title: 'Сотрудникам и документообороту',
    portals: [
      { name: 'FOT', url: 'https://fot.su10.ru', description: 'Внутренняя система организации рабочих процессов сотрудника (учёт времени, заявления, контактная информация)' },
      { name: 'Signal', url: 'https://docs.sgnl.pro', description: 'Централизованное хранение документов' },
      { name: 'Payhub', url: 'https://payhub.su10.ru', description: 'Письма, приказы, доверенности, центр печати' },
      { name: 'АВТО', url: 'https://auto.su10.ru', description: 'Заявки на транспорт, вывоз мусора' },
    ],
  },
  {
    title: 'Договоры и финансы',
    portals: [
      { name: 'Larix', url: 'https://cpm.su10.larix.ru', description: 'Договоры с подрядчиками, контроль АВР и документации' },
      { name: 'BillHub', url: 'https://rp.su10.ru', description: 'Заявки на оплату материалов' },
      { name: 'Финансовый портал', url: 'https://fin.su10.ru', description: 'КС-6; в планах — КС-2 / КС-3, оплата СМР, авансы, чек-листы' },
    ],
  },
  {
    title: 'Сметы, документация и гарантия',
    portals: [
      { name: 'Estimat', url: 'https://estimat.su10.ru', description: 'Сметный портал' },
      { name: 'Обработка РД (web)', url: 'https://vibe.cloud-ip.cc', description: 'ИИ-ассистент для визуальной обработки рабочей документации' },
      { name: 'Garanthub', url: 'https://garant.su10.ru', description: 'Гарантийные объекты: документы, акты осмотра и ремонта, сдача квартир' },
    ],
  },
]

function GeneralInfoPage() {
  const navigate = useNavigate()
  const { canView, isAdmin } = useRole()

  const sections = [
    { path: '/general/objects', section: 'objects', label: 'Объекты', icon: <BuildingIcon />, description: 'Строительные объекты' },
    { path: '/general/contacts', section: 'contacts', label: 'Сотрудники СУ-10', icon: <UsersIcon />, description: 'Контактные данные сотрудников' },
    { path: '/general/counterparties', section: 'counterparties', label: 'Контрагенты', icon: <BriefcaseIcon />, description: 'Организации-подрядчики' },
    // task 416: общие документы компании и полезные ссылки
    { path: '/general/documents', section: 'general_documents', label: 'Документы', icon: <FileTextIcon />, description: 'Общие документы, инструкции и полезные ссылки' },
    // Отделы — пока только администраторам (скрыто от остальных ролей).
    { path: '/general/departments', adminOnly: true, label: 'Отделы', icon: <NetworkIcon />, description: 'За что отвечают отделы компании и к кому обращаться' },
  ].filter((s) => (s.adminOnly ? isAdmin : (!s.section || canView(s.section))))

  return (
    <div className="general-info-page">
      <div className="page-header">
        <h2>Общая информация</h2>
      </div>

      <div className="section-selection">
        <p className="selection-label">Выберите раздел:</p>
        <div className="section-cards">
          {sections.map((section) => (
            <button
              key={section.path}
              className="section-card"
              onClick={() => navigate(section.path)}
            >
              <span className="section-icon">{section.icon}</span>
              <span className="section-name">{section.label}</span>
              <span className="section-description">{section.description}</span>
            </button>
          ))}
        </div>
      </div>

      <nav className="portals" aria-labelledby="portals-title">
        <h3 id="portals-title" className="portals-title">Наши порталы</h3>
        <p className="portals-hint">Открываются в новой вкладке</p>
        {PORTAL_GROUPS.map((group) => (
          <section key={group.title} className="portal-group" aria-label={group.title}>
            <h4 className="portal-group-title">{group.title}</h4>
            <ul className="portals-list">
              {group.portals.map((portal) => (
                <li key={portal.url} className="portal-item">
                  <a className="portal-card" href={portal.url} target="_blank" rel="noopener noreferrer">
                    <span className="portal-mark" aria-hidden="true">{portal.name.charAt(0)}</span>
                    <span className="portal-text">
                      <span className="portal-name">{portal.name}</span>
                      <span className="portal-description">{portal.description}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
    </div>
  )
}

export default GeneralInfoPage

