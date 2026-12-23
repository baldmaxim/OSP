// Статус контрагента (counterparties.status, ENUM counterparty_status): активный, «Неактивна», чёрный список.
// «Неактивна» (inactive, миграции 20270317–20270318, решение владельца 10.12.2026) — чёрный: компании, с которыми работа
// не ведётся (упразднена и т. п.); своя вкладка «Неактивные» реестра. «Малые суммы» (limited, 20261114) убраны: их
// контрагенты переведены в «Активный» (20270318); значение в типе базы осталось (удалить его из ENUM нельзя), в интерфейсе
// его нет — встреченное читается как «Активный».

export const CP_STATUS_ACTIVE = 'active'
export const CP_STATUS_INACTIVE = 'inactive'
export const CP_STATUS_BLACKLIST = 'blacklist'

export const CP_INACTIVE_LABEL = 'Неактивна'
export const CP_INACTIVE_HINT = 'Работа с компанией не ведётся (например, компания упразднена)'

// Подписи в реестре и карточке. Неизвестное значение (и прежние «Малые суммы») — «Активный».
const STATUS_LABEL = { active: 'Активный', inactive: CP_INACTIVE_LABEL, blacklist: 'Чёрный список' }
export const cpStatusLabel = (status) => STATUS_LABEL[status] || STATUS_LABEL.active
// Значение для списка статуса: прежнее limited — «Активный».
export const cpStatusValue = (status) => (STATUS_LABEL[status] ? status : CP_STATUS_ACTIVE)

// Колонка «Статус» файла импорта: «Черный список» / «Чёрный список», «Неактивна» (и «неактивен», «неактивный», «неактивные»,
// сокращение «Неактив.»); остальное, в том числе прежние «Малые суммы», — действующий.
export function cpStatusFromText(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/ё/g, 'е')
  if (t === 'черный список') return CP_STATUS_BLACKLIST
  if (/^неактив(?:н|ен|\.?$)/.test(t)) return CP_STATUS_INACTIVE
  return CP_STATUS_ACTIVE
}

// База ещё без значения inactive (миграция 20270317 не применена): PostgreSQL отвечает 22P02
// «invalid input value for enum counterparty_status».
export const isStatusValueMissing = (error) =>
  error?.code === '22P02' && /counterparty_status/.test(String(error?.message || ''))

export const INACTIVE_MISSING_TEXT = `Статус «${CP_INACTIVE_LABEL}» появится после обновления базы (миграция 20270317).`
