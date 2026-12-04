// Чек-лист запуска тендерной процедуры (просьба пользователя 04.12.2026): тендер основного строительства переходит в
// «Идет тендерная процедура» только после окна, где инженер по тендерам отмечает, что документы согласованы — ВОР, РД,
// ТЗ с вендор-листом, ГПР и (необязательно) БСМ. Окно нельзя пропустить: без закрытого чек-листа статус не меняется.
// Закрытый чек-лист — запись истории тендера (tender_audit_log, event_type launch_checklist), её видно во вкладке
// «История» карточки. Запрет держит интерфейс (решение владельца 04.12.2026: без миграции); прямой запрос к базе или
// вкладка, открытая до выкладки, статус сменят без окна.
//
// Окно — components/TenderLaunchChecklist.jsx, вызов — TendersPage (реестр, форма правки, форма из карточки).

import { TENDER_PROCEDURE_STATUS } from './tenderStatuses.js'

export const LAUNCH_CHECKLIST_EVENT = 'launch_checklist'

// Пункты — в порядке, как их назвал пользователь. Вендор-лист — подпункт ТЗ; необязателен только БСМ.
export const LAUNCH_CHECKLIST_ITEMS = [
  { key: 'vor', label: 'ВОР' },
  { key: 'rd', label: 'РД' },
  { key: 'tz', label: 'ТЗ' },
  { key: 'vendor_list', label: 'Вендор-лист', parent: 'tz' },
  { key: 'gpr', label: 'ГПР' },
  { key: 'bsm', label: 'БСМ', optional: true },
]

const REQUIRED = LAUNCH_CHECKLIST_ITEMS.filter(i => !i.optional)

// Основной тендер ОС. Пустое направление — старые записи до tenders.department, это основное строительство.
export const launchChecklistApplies = (tender) => (
  !!tender && tender.tender_type !== 'materials' && (tender.department || 'construction') === 'construction'
)

// Нужен ли чек-лист при смене статуса: вход в «Идет тендерная процедура» из любого другого статуса — каждый раз,
// в том числе после «Приостановки».
export const launchChecklistRequired = (tender, nextStatus) => (
  launchChecklistApplies(tender) && nextStatus === TENDER_PROCEDURE_STATUS && tender.status !== TENDER_PROCEDURE_STATUS
)

// checked — { [key]: true }. Названия обязательных пунктов без отметки, по порядку.
export function launchChecklistMissing(checked) {
  return REQUIRED.filter(i => !checked?.[i.key]).map(i => i.label)
}

export const allLaunchChecked = (checked) => LAUNCH_CHECKLIST_ITEMS.every(i => !!checked?.[i.key])

// «Отметить все» — все пункты, включая БСМ; повторное нажатие при всех отмеченных снимает все.
export function toggleAllLaunch(checked) {
  if (allLaunchChecked(checked)) return {}
  return Object.fromEntries(LAUNCH_CHECKLIST_ITEMS.map(i => [i.key, true]))
}

// Запись истории «чек-лист закрыт». Обязательные пункты к этому моменту отмечены (окно не даёт закрыть иначе).
export function launchChecklistLogEntry(checked, { fromStatus = null } = {}) {
  const items = Object.fromEntries(LAUNCH_CHECKLIST_ITEMS.map(i => [i.key, !!checked?.[i.key]]))
  const agreed = REQUIRED.map(i => i.label).join(', ')
  const bsm = items.bsm ? 'БСМ — согласовано' : 'БСМ — не отмечен (необязательно)'
  return {
    fieldName: LAUNCH_CHECKLIST_EVENT,
    oldValue: null,
    newValue: { status: TENDER_PROCEDURE_STATUS, from_status: fromStatus || null, items },
    description: `Чек-лист запуска тендерной процедуры закрыт: ${agreed} — согласовано; ${bsm}`,
  }
}
