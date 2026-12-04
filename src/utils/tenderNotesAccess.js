// Кто видит и правит примечания тендера и участников (реестр TendersPage и карточка TenderDetailPage).
//
// Сотрудник, привязанный к объектам (scoped), внутренних примечаний не видит. Исключение (просьба пользователя
// 04.12.2026): руководитель строительства в основном строительстве видит оба примечания — тендера и участников —
// только для чтения, даже с правом правки «Тендеров» (оно у роли по умолчанию: заявки на тендер). Запрет правки держит
// интерфейс (решение владельца 04.12.2026: без миграции) — прямым запросом роль с правом правки примечание запишет.

import { ROLES } from '../contexts/roleConstants.js'

// Основной тендер основного строительства (карточка). Пустое направление — старые записи до tenders.department.
export const isMainConstructionTender = (tender) => (
  !!tender && tender.tender_type !== 'materials' && (tender.department || 'construction') === 'construction'
)

// role — эффективная роль (с «Просмотром от имени роли»); construction — основной тендер / реестр основного строительства.
export function tenderNotesAccess({ role, scoped, canEditTenders, construction }) {
  const siteManagerReadOnly = role === ROLES.CONSTRUCTION_MANAGER && !!construction
  return {
    visible: !scoped || siteManagerReadOnly,
    editable: !!canEditTenders && !siteManagerReadOnly,
  }
}
