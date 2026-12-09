// Кого можно назначать ответственным — настройка /admin → «Ответственные» (миграция 20270313, решение владельца 08.12.2026).
// Строка каталога — выбор на сайте; ключи те же, что в таблице responsible_pickers. В настройке выбора — роли целиком и люди:
// добавлен лично (allow) или исключён (сильнее роли). Список для страницы считает база — responsible_candidates(ключ); здесь —
// каталог для вкладки и тот же расчёт для показа «кто сейчас в списке» (effectiveCandidates).
// before — прежнее правило выбора: по нему страница берёт список, пока миграции нет (и после аварийного отката).
export const RESPONSIBLE_PICKERS = [
  {
    key: 'dc_request_responsible',
    label: 'Ответственный заявки',
    section: 'Заявки на ДС',
    page: '/dc-requests',
    before: '«Инженер ОСП» в справочнике «Сотрудники» (по ФИО среди пользователей)',
  },
  {
    key: 'dc_request_submission_resp',
    label: 'Ответственный за статус ОКС',
    section: 'Заявки на ДС',
    page: '/dc-requests',
    before: 'роль «Отдел по удорожанию»',
  },
  {
    key: 'dc_request_sto',
    label: 'Ответственный СТО',
    section: 'Заявки на ДС',
    page: '/dc-requests',
    before: 'роли сметно-технического отдела',
  },
]

export const RESPONSIBLE_PICKER = Object.fromEntries(RESPONSIBLE_PICKERS.map(p => [p.key, p]))

// Сотрудник, которого вообще можно выбирать: подтверждён, не подрядчик — как в responsible_candidates.
export const isAssignableUser = (u) => !!u?.user_id && u.is_approved === true && !u.counterparty_id && u.role !== 'contractor'

// Настройка одного выбора из строк responsible_eligibility: { roles: [ключи], added: [user_id], excluded: [user_id] }.
export function pickerSetting(rows, pickerKey) {
  const own = (rows || []).filter(r => r.picker_key === pickerKey)
  return {
    roles: own.filter(r => r.role).map(r => r.role),
    added: own.filter(r => r.user_id && r.allow).map(r => r.user_id),
    excluded: own.filter(r => r.user_id && !r.allow).map(r => r.user_id),
  }
}

// Кто сейчас в списке выбора — то же правило, что responsible_candidates: роль из настройки или добавлен лично, кроме
// исключённых; только подтверждённые сотрудники. users — строки user_roles (user_id, role, is_approved, counterparty_id, …).
export function effectiveCandidates(setting, users) {
  const roles = new Set(setting?.roles || [])
  const added = new Set(setting?.added || [])
  const excluded = new Set(setting?.excluded || [])
  return (users || [])
    .filter(u => isAssignableUser(u) && !excluded.has(u.user_id) && (roles.has(u.role) || added.has(u.user_id)))
    .sort((a, b) => personLabel(a).localeCompare(personLabel(b), 'ru'))
}

export const personLabel = (u) => String(u?.full_name || '').replace(/\s+/g, ' ').trim() || u?.email || 'Без имени'

// Ошибка «нет таблицы / функции» — миграция 20270313 не применена (или откачена): страница берёт прежнее правило.
export function isMissingResponsibleSchema(err) {
  const code = err?.code || err?.cause?.code
  const msg = String(err?.message || err?.cause?.message || '')
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01') return true
  return /responsible_(candidates|eligibility|pickers)/.test(msg) && /(not exist|не существует|Could not find|schema cache|не найден|не разрешен)/i.test(msg)
}
