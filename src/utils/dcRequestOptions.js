// Справочники «Заявок на ДС»: этапы, исход проверки по договору, тип ДС, тип материала.
// Общие для реестра (pages/DcRequestsPage.jsx) и отчёта «Отчёты → Заявки на ДС».

// Этапы заявки: сверка с договором → итог проверки → работа → готово
// (миграции 20260823, 20260907).
export const STATUS_OPTIONS = [
  { value: 'contract_check', label: 'Проверка по договору', className: 'status-contract-check' },
  { value: 'check_result', label: 'Итог проверки', className: 'status-check-result' },
  { value: 'in_work', label: 'В работе', className: 'status-in-work' },
  { value: 'completed', label: 'Завершено', className: 'status-completed' },
]
export const STATUS_LABEL = Object.fromEntries(STATUS_OPTIONS.map(o => [o.value, o.label]))

// Исход сверки заявки с договором (миграции 20260824 + 20260912). Фиксируется
// в окне «Результат проверки» вместе с заключением юриста и файлами отчёта;
// без него заявку нельзя увести со стадии «Проверка по договору».
export const CHECK_STATUS_OPTIONS = [
  { value: 'matches', label: 'Соответствует', short: 'Соответствует', className: 'dcr-verdict-ok' },
  { value: 'matches_with_remarks', label: 'Соответствует с замечаниями', short: 'С замечаниями', className: 'dcr-verdict-warn' },
  { value: 'not_matches', label: 'Не соответствует', short: 'Не соответствует', className: 'dcr-verdict-bad' },
]
// 'not_checked' остаётся только меткой: в истории правок такие записи уже есть.
export const CHECK_STATUS_LABEL = {
  not_checked: 'Не проверено',
  ...Object.fromEntries(CHECK_STATUS_OPTIONS.map(o => [o.value, o.label])),
}
export const CHECK_STATUS_SHORT = Object.fromEntries(CHECK_STATUS_OPTIONS.map(o => [o.value, o.short]))
export const CHECK_STATUS_CLASS = Object.fromEntries(CHECK_STATUS_OPTIONS.map(o => [o.value, o.className]))
export const hasVerdict = (req) => !!req?.check_status && req.check_status !== 'not_checked'

// Тип дополнительного соглашения (миграции 20260824, 20260923).
export const DS_TYPE_OPTIONS = [
  { value: 'psdc_change', label: 'Изменение ПСДЦ', className: 'dstype-rd' },
  { value: 'extra_in_contract', label: 'Доп. работы по текущему договору', className: 'dstype-in' },
  { value: 'extra_out_contract', label: 'Доп. работы вне договора', className: 'dstype-out' },
  { value: 'tender_ds', label: 'ДС по тендеру', className: 'dstype-tender' },
]
export const DS_TYPE_LABEL = {
  // До миграции 20260923 в базе может оставаться прежнее значение.
  rd_change: 'Изменение РД',
  ...Object.fromEntries(DS_TYPE_OPTIONS.map(o => [o.value, o.label])),
}
export const DS_TYPE_CLASS = Object.fromEntries(DS_TYPE_OPTIONS.map(o => [o.value, o.className]))

// «Статус ОКС» — подаётся ли ДС заказчику (миграция 20261108). У всех заявок по умолчанию «Не проверено»; кто и когда
// сменил — ставит база (submission_by_name / submission_at). hint — что написать в «Комментарии» к этому варианту.
export const SUBMISSION_DEFAULT = 'not_checked'
export const SUBMISSION_OPTIONS = [
  { value: 'submitted', label: 'Подано заказчику', hint: 'Номер письма', className: 'dcr-sub-submitted' },
  { value: 'accepted', label: 'Принято в работу (будет подаваться)', hint: 'Срок подачи', className: 'dcr-sub-accepted' },
  { value: 'not_submitted', label: 'Не будет подаваться', hint: 'Причина', className: 'dcr-sub-not-submitted' },
  { value: 'incomplete', label: 'Неполный комплект', hint: 'Чего не хватает', className: 'dcr-sub-incomplete' },
  { value: SUBMISSION_DEFAULT, label: 'Не проверено', hint: '', className: 'is-empty' },
]
export const SUBMISSION_LABEL = Object.fromEntries(SUBMISSION_OPTIONS.map(o => [o.value, o.label]))
export const SUBMISSION_HINT = Object.fromEntries(SUBMISSION_OPTIONS.map(o => [o.value, o.hint]))
export const SUBMISSION_CLASS = Object.fromEntries(SUBMISSION_OPTIONS.map(o => [o.value, o.className]))
// Колонок нет (миграция не применена) — столбцов «Статус ОКС» и «Комментарий» в реестре нет.
export const hasSubmissionColumns = (requests) => (requests || []).some(r => r.submission_check !== undefined)
export const submissionOf = (req) => req?.submission_check || SUBMISSION_DEFAULT
// Вариант требует пояснения, а комментария нет — поле подсвечивается.
export const submissionNeedsComment = (req) => !!SUBMISSION_HINT[submissionOf(req)] && !req?.submission_comment?.trim()

// Ответственный за статус ОКС (миграция 20261117) — только сотрудник с ролью «Отдел по удорожанию» (ключ роли в базе —
// udorojanie, роли заводит администратор: ищем и по ключу, и по названию). В заявке — submission_resp_user_id и
// ФИО на момент назначения (submission_resp_name). Колонок нет — выбора и фильтра нет.
export const NO_SUBMISSION_RESP = '__none__'
export const hasSubmissionRespColumns = (requests) => (requests || []).some(r => r.submission_resp_user_id !== undefined)
// «Статус СТО» (миграция 20270311, решение пользователя 03.12.2026): статус работы сметно-технического отдела по заявке —
// те же варианты, что у статуса ВОР в «ВОРах и РД», — и ответственный СТО (sto_user_id / sto_name), как «Ответственный
// СТО» там же. Колонок ещё нет в базе — столбца нет.
export const STO_DEFAULT = 'not_started'
export const STO_STATUS_OPTIONS = [
  { value: 'not_started', label: 'Не начат', className: 'is-empty' },
  { value: 'in_progress', label: 'В работе', className: 'dcr-sto-in-progress' },
  { value: 'completed', label: 'Завершено', className: 'dcr-sto-completed' },
  { value: 'not_required', label: 'Не требуется', className: 'dcr-sto-not-required' },
]
export const STO_STATUS_LABEL = Object.fromEntries(STO_STATUS_OPTIONS.map(o => [o.value, o.label]))
export const STO_STATUS_CLASS = Object.fromEntries(STO_STATUS_OPTIONS.map(o => [o.value, o.className]))
export const hasStoColumns = (requests) => (requests || []).some(r => r.sto_status !== undefined)
export const stoStatusOf = (req) => req?.sto_status || STO_DEFAULT
// Роль СТО — как её узнаёт база (list_sto_employees, правило шлюза): ключ sto… или «сметн» в названии.
export const isStoRole = (key, label) => /^sto/i.test(key || '') || /сметн/i.test(label || '')
// Ответственный заявки — как в тендерах: инженеры ОСП (должность «Инженер ОСП» в справочнике «Сотрудники»).
export const OSP_ENGINEER_POSITION = 'Инженер ОСП'
// Ключ ФИО для сравнения строк справочника — как responsibleContacts (cleanPersonName, без учёта регистра).
export const personKey = (name) => cleanPersonName(name).toLowerCase()
export const isOspEngineer = (c) => String(c?.position || '').trim().toLowerCase() === OSP_ENGINEER_POSITION.toLowerCase()
export const isCostIncreaseRole = (key, label) => /^udoroj/i.test(key || '') || /удорож/i.test(label || '')
// Сотрудники «Отдела по удорожанию» из справочника employee_directory (role — ключ роли) по алфавиту.
export function costIncreaseEmployees(employees, roleLabels = {}) {
  return (employees || [])
    .filter(e => e?.user_id && isCostIncreaseRole(e.role, roleLabels?.[e.role]))
    .sort((a, b) => String(a.display_name || '').localeCompare(String(b.display_name || ''), 'ru'))
}
// Ключ заявки для фильтра «Ответственный ОКС»: id сотрудника или «не назначен».
export const submissionRespKey = (req) => req?.submission_resp_user_id || NO_SUBMISSION_RESP

// Ответственный заявки (миграция 20270313, решение владельца 08.12.2026) — пользователь портала: responsible_user_id и ФИО
// на момент назначения (responsible_name). Пока заявку не переназначили — прежний контакт «Сотрудников» (responsible).
// key — для фильтра, отчёта и выбора: id пользователя; «name:<ФИО>» — прежний контакт (человек с несколькими строками
// справочника — один ключ); NO_RESPONSIBLE — не назначен. → { key, name, userId, legacy }
export const NO_RESPONSIBLE = '_unassigned'
export const LEGACY_RESPONSIBLE_PREFIX = 'name:'
export const hasResponsibleUserColumns = (requests) => (requests || []).some(r => r.responsible_user_id !== undefined)
export function dcResponsibleOf(req) {
  if (req?.responsible_user_id) {
    return { key: req.responsible_user_id, name: cleanPersonName(req.responsible_name) || 'Сотрудник', userId: req.responsible_user_id, legacy: false }
  }
  const legacyName = cleanPersonName(req?.responsible?.full_name)
  if (req?.responsible_contact_id) {
    return { key: `${LEGACY_RESPONSIBLE_PREFIX}${legacyName.toLowerCase() || req.responsible_contact_id}`, name: legacyName || 'Сотрудник', userId: null, legacy: true }
  }
  return { key: NO_RESPONSIBLE, name: '', userId: null, legacy: false }
}

// Ключ человека без учёта порядка слов, регистра и «ё»: «Иван Петрович Сидоров» = «Сидоров Иван Петрович».
const personWordsKey = (name) => cleanPersonName(name).toLowerCase().replace(/ё/g, 'е').split(' ').sort().join(' ')

// Ответственный для фильтров и отчёта: один человек — один пункт. Перенос 20270313 сверял ФИО с порядком слов, и если в
// учётной записи имя стоит перед фамилией, часть заявок осталась на прежнем контакте — человек стоял в фильтре дважды
// (25.12.2026). Прежний контакт получает ключ пользователя с тем же ФИО, если такой среди заявок один (тёзок не
// объединяем); имя — как в «Сотрудниках», с фамилии. staff — кого можно выбрать ({ user_id, display_name }): связывает и
// пользователя, на которого заявок ещё нет, иначе в выборе строки он стоял бы рядом со своим прежним контактом.
export function dcResponsibleResolver(requests, staff = []) {
  const usersByWords = new Map()
  const legacyNames = new Map()
  const addUser = (words, userId) => { if (words) usersByWords.set(words, (usersByWords.get(words) || new Set()).add(userId)) }
  for (const e of staff || []) addUser(personWordsKey(e.display_name), e.user_id)
  for (const r of requests || []) {
    const resp = dcResponsibleOf(r)
    if (resp.key === NO_RESPONSIBLE) continue
    // Само ФИО, а не подпись «Сотрудник» вместо пустого: безымянных не объединяем.
    const words = personWordsKey(resp.legacy ? r.responsible?.full_name : r.responsible_name)
    if (resp.legacy) {
      if (words && !legacyNames.has(words)) legacyNames.set(words, resp.name)
    } else addUser(words, resp.userId)
  }
  return (req) => {
    const resp = dcResponsibleOf(req)
    if (resp.key === NO_RESPONSIBLE) return resp
    const words = personWordsKey(resp.name)
    const users = usersByWords.get(words)
    if (users?.size !== 1 || !legacyNames.has(words)) return resp
    const userId = [...users][0]
    return { key: userId, name: legacyNames.get(words), userId, legacy: false }
  }
}

// Ответственный заявки — контакт справочника contacts. Один человек там бывает несколько раз (строка на объект), а ФИО —
// с лишними пробелами: на копии 02.11 имя с пробелом в начале стояло в списке выше «А». В выборе — по строке на ФИО,
// чистое имя, по алфавиту; одно ФИО представляет первая его строка справочника.
export const cleanPersonName = (name) => (name || '').replace(/\s+/g, ' ').trim()

export function responsibleContacts(contacts) {
  const byName = new Map()
  for (const c of contacts || []) {
    const name = cleanPersonName(c.full_name)
    const key = name.toLowerCase()
    if (key && !byName.has(key)) byName.set(key, { ...c, full_name: name })
  }
  return [...byName.values()].sort((a, b) => a.full_name.localeCompare(b.full_name, 'ru'))
}

// Любой id контакта → id строки, представляющей то же ФИО: иначе ответственный из второй строки того же человека не совпал
// бы ни с одним пунктом выбора и выглядел бы как «Не назначен».
export function contactRepresentatives(contacts) {
  const repByName = new Map()
  const reps = {}
  for (const c of contacts || []) {
    const key = cleanPersonName(c.full_name).toLowerCase()
    if (key && !repByName.has(key)) repByName.set(key, c.id)
    reps[c.id] = (key && repByName.get(key)) || c.id
  }
  return reps
}

// Поиск сотрудника в выборе: слова в любом порядке, «ё» = «е».
export function matchPersonOption(option, query) {
  const norm = (s) => String(s).toLowerCase().replace(/ё/g, 'е')
  const label = norm(option.label)
  return norm(query).split(/\s+/).every(word => label.includes(word))
}

// task 370: тип материала по ДС.
export const MATERIAL_OPTIONS = [
  { value: 'tolling', label: 'Давальческие (М-15)', className: 'material-tolling' },
  { value: 'realization', label: 'Реализация', className: 'material-realization' },
]
export const MATERIAL_LABEL = Object.fromEntries(MATERIAL_OPTIONS.map(o => [o.value, o.label]))
export const MATERIAL_CLASS = Object.fromEntries(MATERIAL_OPTIONS.map(o => [o.value, o.className]))

// Постоянный «№» заявки — request_number (миграция 20261106): присваивается при создании и не зависит от вкладки
// и фильтров. Пока колонки нет, номер считается здесь тем же порядком, что в миграции: сначала не удалённые, затем
// удалённые, внутри — по дате создания. Список возвращается по номеру: в любой вкладке номера идут по возрастанию.
const byCreation = (a, b) =>
  (a.deleted_at != null) - (b.deleted_at != null)
  || (a.created_at == null) - (b.created_at == null)
  || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)
  || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function withRequestNumbers(requests) {
  const list = requests || []
  const fallback = list.some(r => r.request_number == null)
    ? new Map([...list].sort(byCreation).map((r, i) => [r.id, i + 1]))
    : new Map()
  return list
    .map(r => ({ ...r, requestNo: r.request_number ?? fallback.get(r.id) }))
    .sort((a, b) => a.requestNo - b.requestNo)
}

// Поиск по номеру заявки: «12» или «№ 12» — ровно эта заявка (подстрокой — № ДС и тексты).
export const matchesRequestNo = (req, query) => {
  const m = /^№?\s*(\d+)$/.exec(String(query || '').trim())
  return !!m && Number(m[1]) === req?.requestNo
}
