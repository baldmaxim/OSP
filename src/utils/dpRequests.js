// «Заявка на заключение ДП» (миграции 20261227, 20261231; решения пользователя 05.11.2026): правила без обращения к серверу. Те же границы держат
// правила по строкам и триггеры базы (dp_requests_guard, s3_documents_dp_request_guard): меняете здесь — меняйте и там.
// Подающий заполняет только понятийное соглашение, документы и примечание; объект, договор, сумму и ответственного — тот, кто работает с заявками.
import { parseAmount } from './money.js'
import { DP_CONCLUSION } from './docCheckHelpers.js'
import { CONCEPT_SIGNED_ACCEPT, signedFileProblem } from './tenderConceptAgreement.js'

export const DP_OWNER_TYPE = 'dp_request'
// Без файла понятийного соглашения заявка не подаётся (триггер базы), последний его файл поданной заявки не убрать.
export const DP_CONCEPT_CATEGORY = 'dp_concept_agreement'
// Документы заявки, необязательные. Категория прежняя (до 20261231 — обязательный «документ договора»): уже загруженные файлы остаются на месте.
export const DP_DOCS_CATEGORY = 'dp_contract_doc'

// Понятийное соглашение — PDF, Word или скан, до 50 МБ, как подписанное соглашение тендера. Документы — ещё и Excel: к заявке прикладывают и расчёты.
const DOC_EXTRA_EXTENSIONS = ['xls', 'xlsx']
const fileAccept = { [DP_CONCEPT_CATEGORY]: CONCEPT_SIGNED_ACCEPT, [DP_DOCS_CATEGORY]: `${CONCEPT_SIGNED_ACCEPT},${DOC_EXTRA_EXTENSIONS.map((e) => `.${e}`).join(',')}` }
export const dpFileAccept = (category) => fileAccept[category] || CONCEPT_SIGNED_ACCEPT

// Проверка типа и размера файла этой категории: null — подходит, иначе причина.
export const dpFileProblem = (file, category) => signedFileProblem(file, category === DP_DOCS_CATEGORY
  ? { extra: DOC_EXTRA_EXTENSIONS, typesText: 'PDF, Word, Excel или скан' }
  : {})

// Статус draft на странице не встречается: черновик живёт секунды, пока грузятся файлы, и виден только автору.
export const DP_STATUS_OPTIONS = [
  { value: 'new', label: 'Новая', className: 'status-new-request' },
  { value: 'in_work', label: 'В работе', className: 'status-in-work' },
  { value: 'completed', label: 'Завершена', className: 'status-completed' },
]
export const DP_STATUS_LABEL = Object.fromEntries(DP_STATUS_OPTIONS.map((o) => [o.value, o.label]))

export const DP_TABS = [
  { key: 'all', label: 'Все заявки' },
  { key: 'new', label: 'Новые' },
  { key: 'in_work', label: 'В работе' },
  { key: 'completed', label: 'Завершено' },
  { key: 'deleted', label: 'Удалённые' },
]

export const DP_ROLE_LABEL = {
  economist: 'Экономист объекта',
  construction_manager: 'Руководитель строительства',
}

// Роль учётки → кем человек может быть ответственным за заявку. Экономист ОСП (economist) — другой человек, не с объекта.
const ACCOUNT_ROLE = { economist_object: 'economist', construction_manager: 'construction_manager' }
export const accountResponsibleRole = (role) => ACCOUNT_ROLE[role] || null

const normName = (s) => String(s || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')

const byRoleThenOrder = (a, b) => (
  (a.staff_role === 'economist' ? 0 : 1) - (b.staff_role === 'economist' ? 0 : 1)
  || (a.sort_order ?? 0) - (b.sort_order ?? 0)
  || normName(a.contacts?.full_name).localeCompare(normName(b.contacts?.full_name), 'ru')
)

// Кого можно назначить ответственным по объекту → { options: [{ key, contactId, name, role }], fallback }.
//  • люди объекта (object_staff: экономисты, затем руководители строительства);
//  • у объекта никто не указан — все такие люди с других объектов (fallback: окно об этом пишет);
//  • сам вошедший, если он экономист объекта или руководитель строительства, а в списке его нет: у части учёток нет карточки
//    в «Контактах» (на копии 02.11 — у 3 из 8 руководителей строительства), тогда contactId пуст, а в заявку идёт только ФИО.
export function responsibleOptions({ staff, objectId, me }) {
  const rows = (staff || []).filter((s) => s.contacts?.full_name && DP_ROLE_LABEL[s.staff_role])
  const own = rows.filter((s) => s.object_id === objectId)
  const fallback = !!objectId && own.length === 0
  const seen = new Set()
  const options = []
  for (const s of [...(fallback ? rows : own)].sort(byRoleThenOrder)) {
    const key = `${s.contact_id}:${s.staff_role}`
    if (seen.has(key)) continue
    seen.add(key)
    options.push({ key, contactId: s.contact_id, name: s.contacts.full_name, role: s.staff_role })
  }
  const myRole = accountResponsibleRole(me?.role)
  if (objectId && myRole && me?.name && !options.some((o) => normName(o.name) === normName(me.name))) {
    options.unshift({ key: 'me', contactId: null, name: me.name, role: myRole })
  }
  return { options, fallback }
}

// Кто выбран в форме: прежний выбор, пока он есть в списке (и у заявки, чей ответственный уже не на объекте — окно сохранит его);
// иначе сам вошедший, если он в списке; иначе единственный человек объекта. Угадывать среди нескольких не будем.
export function pickResponsibleKey({ options, current, myName }) {
  if (current && options.some((o) => o.key === current)) return current
  const mine = options.find((o) => normName(o.name) === normName(myName))
  if (mine) return mine.key
  return options.length === 1 ? options[0].key : ''
}

export const EMPTY_DP_FORM = { object_id: '', contract_title: '', amount: '', responsibleKey: '', reason: '' }

// Объект подающего (06.11.2026, решение пользователя): рукстрой и экономист объекта, привязанные к объектам в «Ролях», сами указывают,
// по какому объекту заявка — правило общее с «Заявками на проверку ДП/ДС» (ownObjectChoice.js). Без привязки — как раньше: объект
// ставит работающий с заявками (объектов в привязке нет в базе — тоже). Менять объект поданной заявки автору нельзя (запрет базы
// dp_work_fields), поэтому выбор — только при создании.
export { ownObjectChoice } from './ownObjectChoice.js'

// Что мешает создать заявку или сохранить правку: пусто — можно. conceptCount null — файлы правятся не в этом окне.
// Обязательно понятийное соглашение и — у подающего с несколькими объектами — объект (objectProblem из ownObjectChoice): работающий с
// заявками заполняет остальное по мере готовности, проверяется лишь введённая сумма.
export function dpFormProblems(form, { canWork = false, conceptCount = null, objectProblem = null } = {}) {
  const out = []
  if (objectProblem) out.push(objectProblem)
  if (conceptCount === 0) out.push('загрузите понятийное соглашение')
  if (canWork && String(form.amount || '').trim()) {
    const amount = parseAmount(form.amount)
    if (amount == null || amount < 0) out.push('проверьте сумму')
  }
  return out
}

// Поля строки заявки из формы. Подающему — примечание и при создании свой объект (ownObjectId; правило вставки пропускает только объекты
// из привязки): остальное заполняет работающий с заявками, запись поверх его данных отклонит база.
// ФИО у контакта база всё равно поставит триггером: страница шлёт его ради ответственного без контакта.
export function dpFormFields(form, option, { canWork = false, ownObjectId = '' } = {}) {
  const reason = String(form.reason || '').trim() || null
  if (!canWork) return ownObjectId ? { object_id: ownObjectId, reason } : { reason }
  return {
    object_id: form.object_id || null,
    contract_title: String(form.contract_title || '').trim() || null,
    amount: parseAmount(form.amount),
    responsible_contact_id: option?.contactId || null,
    responsible_name: option?.name || null,
    responsible_role: option?.role || null,
    reason,
  }
}

// Может ли человек править заявку и её файлы: работает с заявками (не удалёнными и удалёнными) или автор, пока заявку не взяли в работу.
export function canChangeDpRequest(req, { canWork, canCreate, userId }) {
  if (canWork) return true
  return !!canCreate && !!userId && req?.created_by === userId && (req?.status === 'new' || req?.status === 'draft')
}

// Последний файл понятийного соглашения поданной заявки нельзя убрать, только заменить. Документы необязательны.
// sameCategory — файлы заявки этой же категории.
export const isLastRequiredFile = (doc, sameCategory) => doc?.doc_category === DP_CONCEPT_CATEGORY && (sameCategory || []).length <= 1

// Поиск: «12» и «№ 12» — номер заявки, иначе подстрока всех слов в любом поле.
export function matchesDpSearch(req, query) {
  const q = normName(query)
  if (!q) return true
  const num = /^№?\s*(\d+)$/.exec(q)
  if (num && Number(num[1]) === req.request_number) return true
  const text = normName([
    req.objects?.name, req.contract_title, req.responsible_name, req.reason, req.created_by_name, req.request_number,
  ].filter((v) => v != null).join(' '))
  return q.split(' ').every((word) => text.includes(word))
}

const inTab = (req, tab) => {
  if (tab === 'deleted') return !!req.deleted_at
  if (req.deleted_at) return false
  return tab === 'all' || req.status === tab
}

export function filterDpRequests(requests, { tab = 'all', query = '', objectIds = [] } = {}) {
  return (requests || []).filter((r) => (
    inTab(r, tab) && (objectIds.length === 0 || objectIds.includes(r.object_id)) && matchesDpSearch(r, query)
  ))
}

// Счётчики вкладок — при тех же поиске и объектах: число на вкладке равно числу строк, которые откроются.
export function countDpTabs(requests, { query = '', objectIds = [] } = {}) {
  return Object.fromEntries(DP_TABS.map(({ key }) => [key, filterDpRequests(requests, { tab: key, query, objectIds }).length]))
}

// Причина отказа базы — словами страницы; остальное — как есть.
const HINT_TEXT = {
  dp_concept_agreement_required: 'Заявку нельзя создать без понятийного соглашения: загрузите его файл.',
  dp_work_fields: 'Объект, договор, сумму и ответственного заполняет сотрудник, работающий с заявками. Обновите страницу: автор меняет только примечание и файлы.',
}
// 23502 — база ещё требует поля, которые заполняет отдел: страницу выложили раньше миграции.
export const dpErrorText = (err) => HINT_TEXT[err?.hint]
  || (err?.code === '23502' ? 'Заявка не создана: не применена миграция 20261231_dp_requests_short_form.' : '')
  || err?.message || String(err)

// База ещё без миграции: таблицы или функции нет.
export function isDpMigrationMissing(err) {
  const msg = String(err?.message || '')
  return err?.code === '42P01' || err?.code === 'PGRST205' || err?.code === 'PGRST202' || err?.code === '42883'
    || (/dp_request/.test(msg) && (/does not exist/.test(msg) || /schema cache/.test(msg)))
}
export const DP_MIGRATION_HINT = 'Раздел заработает после применения миграции 20261227_dp_requests.'

// Подпись количества: «1 новая заявка», «2 новые заявки», «5 новых заявок».
export function newRequestsLabel(n) {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return `${n} новая заявка`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} новые заявки`
  return `${n} новых заявок`
}

// Подпись количества заявок в окне назначений: «1 заявка», «2 заявки», «5 заявок».
export function requestsLabel(n) {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return `${n} заявка`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} заявки`
  return `${n} заявок`
}

// ── Обязательное окно по заявкам доски (20270225, 20270426) ──────────────────────────────────────────────
// Порядок — порядок поводов на карточке, если их у человека по заявке несколько.
export const ASSIGN_REASON_TEXT = {
  assignee: 'Вас назначили исполнителем',
  psdc: 'Вас назначили ответственным за согласование ПСДЦ',
  tender_engineer: 'Заявка на заключение договора подряда по вашему тендеру',
}
const ASSIGN_REASONS = Object.keys(ASSIGN_REASON_TEXT)

// База раньше 20270426 повода и вида не отдаёт: там окно есть только у исполнителя «Заключения ДП».
export const normalizeAssignAlert = (row) => ({ ...row, reason: row.reason || 'assignee', doc_type: row.doc_type || DP_CONCLUSION })

// Закрытое на этой вкладке помнится по заявке, поводу и времени: назначили снова — время новое, и окно снова.
export const assignAlertKey = (row) => `${row.request_id}|${row.reason}|${row.alerted_at}`

// Одна заявка — одна карточка окна, сколько бы поводов ни было. «Назначил(а)» — только у назначений: инженера тендера никто не
// назначает.
export function groupAssignAlerts(rows) {
  const cards = new Map()
  for (const row of rows) {
    const card = cards.get(row.request_id) || { ...row, reasons: [], assigners: [] }
    cards.set(row.request_id, card)
    if (!card.reasons.includes(row.reason)) card.reasons.push(row.reason)
    if (row.reason !== 'tender_engineer' && row.assigned_by_name && !card.assigners.includes(row.assigned_by_name)) {
      card.assigners.push(row.assigned_by_name)
    }
  }
  for (const card of cards.values()) card.reasons.sort((a, b) => ASSIGN_REASONS.indexOf(a) - ASSIGN_REASONS.indexOf(b))
  return [...cards.values()]
}

// Повод, общий для всех карточек окна; разные поводы — null (заголовок тогда нейтральный, повод — на карточках).
export function commonAssignReason(cards) {
  const reasons = new Set(cards.flatMap((c) => c.reasons))
  return reasons.size === 1 ? [...reasons][0] : null
}

export function assignTitle(cards) {
  const reason = commonAssignReason(cards)
  const n = cards.length
  if (!reason) return n === 1 ? 'Заявка для вас' : `Для вас ${requestsLabel(n)}`
  if (n === 1) return ASSIGN_REASON_TEXT[reason]
  const many = reason === 'tender_engineer' ? 'Заявки на заключение договора подряда по вашим тендерам' : ASSIGN_REASON_TEXT[reason]
  return `${many}: ${requestsLabel(n)}`
}

// Функций окна исполнителю ещё нет (база раньше 20270225): окно назначений молчит до перезагрузки страницы.
export function isAssignAlertsMissing(err) {
  const msg = String(err?.message || '')
  return err?.code === 'PGRST202' || err?.code === '42883' || err?.status === 404
    || (/doc_check_assign/.test(msg) && (/does not exist/.test(msg) || /schema cache/.test(msg) || /not allowed|не разрешен/i.test(msg)))
}

// Страница создала заявку → окно получателя проверяет сразу (создавший сам может быть в списке получателей).
export const DP_CREATED_EVENT = 'osp:dp-request-created'
// Окно получило новые уведомления → реестр перечитывается.
export const DP_ALERTS_EVENT = 'osp:dp-request-alerts'
export const DP_REQUEST_PARAM = 'request'
