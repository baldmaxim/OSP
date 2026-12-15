// «Администрирование» → «Права доступа» без сервера: роли и права — в таблицах стенда. Контрагенты и объекты — как их
// передаёт AdminPage. window.__rolePreview — с чем включили просмотр от имени роли (fake-role.jsx).
import '../../../src/pages/AdminPage.css'
import { useState } from 'react'
import AccessRightsTab from '../../../src/components/admin/AccessRightsTab'
import { SECTIONS, RETIRED_SECTIONS } from '../../../src/contexts/roleConstants'

const db = window.__fakeDb
db.roles = [
  { key: 'admin', label: 'Администратор', is_system: true },
  { key: 'engineer', label: 'Инженер ОСП', is_system: true },
  { key: 'contractor', label: 'Подрядчик', is_system: true },
  { key: 'smetno', label: 'Сметно-технический отдел', is_system: false },
]
db.role_permissions = [{ id: 'rp-1', role: 'engineer', section: 'tenders', can_view: true, can_edit: false }]
// Синтетический реестр >1000 прав разных ролей и неизвестный раздел той же
// роли: на матрицу инженера должны приходить только его известные разделы.
if (new URLSearchParams(location.search).has('rightsWide')) {
  const sections = Object.keys(SECTIONS).filter(s => !RETIRED_SECTIONS.has(s) && s !== 'estimat_prices')
  for (let i = 0; i < 1100; i++) {
    const role = `wide_${Math.floor(i / sections.length)}`
    if (i % sections.length === 0) db.roles.push({ key: role, label: `Синтетическая роль ${role}`, is_system: false })
    db.role_permissions.push({ id: `rp-wide-${i}`, role, section: sections[i % sections.length], can_view: true, can_edit: false })
  }
  db.role_permissions.push(
    { id: 'rp-unknown', role: 'engineer', section: 'synthetic_unknown', can_view: true, can_edit: false },
    { id: 'zz-price', role: 'engineer', section: 'estimat_prices', can_view: true, can_edit: false },
  )
}
db.user_roles = db.user_roles || []
window.__fakeUnique = { ...(window.__fakeUnique || {}), roles: ['key'], role_permissions: ['role', 'section'] }

const OBJECTS = [{ id: 'obj-1', name: 'ЖК «Северный квартал»' }, { id: 'obj-2', name: 'Бизнес-центр «Нурлы»' }]
const COUNTERPARTIES = [{ id: 'cp-1', name: 'ООО Подрядчик Один' }, { id: 'cp-2', name: 'ООО Подрядчик Два' }]

export default function AccessRightsStand() {
  const [counterparties, setCounterparties] = useState([])
  return (
    <div className="admin-page">
      <div className="admin-panel">
        <div className="admin-tabpane">
          <AccessRightsTab
            objects={OBJECTS}
            counterparties={counterparties}
            onNeedCounterparties={() => {
              window.__counterpartiesRequested = (window.__counterpartiesRequested || 0) + 1
              setCounterparties(COUNTERPARTIES)
            }}
          />
        </div>
      </div>
    </div>
  )
}
