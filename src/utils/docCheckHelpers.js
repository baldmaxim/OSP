// Общие константы раздела «Заявки на проверку ДП/ДС».
// Держим здесь всё, что нужно и доске, и реестру, и карточке — чтобы статусы,
// подписи и цвета не разъезжались между тремя видами (как в taskHelpers.js).
import { ROLES } from '../contexts/roleConstants.js'
import { daysUntilDate } from './taskHelpers.js'
import { NO_CARD_COUNTS } from './discussion.js'

// Правила переписки — общие с «Заявками на ДС» (utils/discussion.js); прежние имена остаются и здесь.
export {
  MAX_CHAT_FILES, MAX_COMMENT_LENGTH, NO_CARD_COUNTS, cardCountsById, isGenericPasteName, postedChatFileIds, sameCardCounts, screenshotFileName,
} from './discussion.js'

// Порядок в массиве = порядок колонок канбана (как на доске, где отдел вёл
// проверку до сайта). «Ожидаем скан» стоит ПОСЛЕ «Завершено» намеренно: по
// системе документ готов, но подписанный бумажный оригинал ещё не вернулся.
// «Нет визы ИВ» — перед «Новыми заявками» (решение пользователя 22.12.2026, миграция 20270407): заявка ждёт визы ИВ.
// «Отмена заявки» — левее неё (решение пользователя 28.12.2026, миграция 20270421). Только эти две колонки каждый может свернуть
// в узкую полосу (29.12.2026, DocCheckBoard) — это вид доски: реестр показывает все заявки.
// board: true — статуса нет в базе до миграции 20261113 (колонки не показываем); сейчас таких нет.
export const CANCELLED = 'cancelled'
export const NO_IV_VISA = 'no_iv_visa'
export const DOC_CHECK_STATUSES = [
  { value: CANCELLED, label: 'Отмена заявки', className: 'dcs-cancelled' },
  { value: NO_IV_VISA, label: 'Нет визы ИВ', className: 'dcs-no-visa' },
  { value: 'new', label: 'Новые заявки', className: 'dcs-new' },
  { value: 'in_progress', label: 'В работе', className: 'dcs-progress' },
  { value: 'edo', label: 'Выгрузка по ЭДО', className: 'dcs-edo' },
  { value: 'signal', label: 'Загрузка в Signal и Larix', className: 'dcs-signal' },
  { value: 'accounting', label: 'Загрузка в 1С', className: 'dcs-accounting' },
  { value: 'done', label: 'Завершено', className: 'dcs-done' },
  { value: 'awaiting_scan', label: 'Ожидаем скан ДП/ДС, подписанного в бумажном виде', className: 'dcs-scan' },
]

// «Сводки по ДП» и «Проверки документов (исключение налоговой оговорки)» нет (решение пользователя 10.11.2026, повторено
// 12.11: «полностью удали»). Статуса tax_clause нет и в базе: миграция 20270202 убрала 106 заявок в нём — все были копиями
// заявок из «Завершено» (дубли — в «Удалённых») — и исключила его из списка статусов. «Ожидаем скан» остаётся колонкой
// (11.11.2026, решение пользователя).
export const DOC_CHECK_STATUS_LABEL = Object.fromEntries(DOC_CHECK_STATUSES.map(s => [s.value, s.label]))
export const DOC_CHECK_STATUS_CLASS = Object.fromEntries(DOC_CHECK_STATUSES.map(s => [s.value, s.className]))

// Статусы, доступные в базе: без колонок 20261113 — прежние семь (сейчас список один и тот же).
export function availableStatuses(hasBoardFields) {
  return DOC_CHECK_STATUSES.filter(s => hasBoardFields || !s.board)
}

// Статусы, в которых заявка считается отработанной. «Ожидаем скан» сюда НЕ
// входит: пока бумага не пришла, заявку рано убирать из работы.
export const CLOSED_DOC_CHECK_STATUSES = new Set(['done'])

export function boardColumns(hasBoardFields) {
  return availableStatuses(hasBoardFields).map(s => ({ ...s, kind: 'status' }))
}

// Колонка для статуса вне справочника (база без ограничения статусов, ручная правка): не теряем заявку, но и не принимаем в неё.
export function extraColumn(value) {
  return { value, label: DOC_CHECK_STATUS_LABEL[value] || value, className: DOC_CHECK_STATUS_CLASS[value] || '', kind: 'extra' }
}

// Тип документа (решение владельца 29.12.2026, миграция 20270430): шесть типов в двух группах — «Проверка документов» и
// «Заключение договора». Прежние ДП, ДС и «Заключение ДП» — архивные: остаются у своих заявок, их можно заменить новым типом, а
// назначить нельзя (в форме их не выбрать, запрет держит триггер базы doc_check_type_archived).
//   name, hint — кнопка формы; label — карточка и заголовок («ДС № 1 от …»); title — шапка окна; option — фильтр, отчёт, история.
//   base — поведение словами прежних типов, как doc_check_type_base в базе: dp — договор на проверку, ds — ДС на проверку,
//   dp_conclusion — заключение (карточка светло-фиолетовая). Запись в «Реестр по договорам» база заводит по всем шести.
export const CONCLUDE_DP = 'conclude_dp'
export const DP_CONCLUSION = 'dp_conclusion'
export const DEFAULT_DOC_TYPE = 'check_ds'
export const DOC_TYPE_GROUPS = [
  {
    key: 'check',
    label: 'Проверка документов',
    types: [
      { value: 'check_contract', base: 'dp', name: 'Договоры', hint: 'подряда, услуг, аренды и т.д.', label: 'Договор', title: 'Проверка договора (подряда, услуг, аренды и т.д.)', option: 'Проверка: договоры' },
      { value: 'check_sale', base: 'dp', name: 'Договор реализации', label: 'Договор реализации', title: 'Проверка договора реализации', option: 'Проверка: договор реализации' },
      { value: 'check_ds', base: 'ds', name: 'Доп. соглашение', label: 'ДС', title: 'Проверка доп. соглашения', option: 'Проверка: доп. соглашение' },
    ],
  },
  {
    key: 'conclude',
    label: 'Заключение договора',
    types: [
      { value: CONCLUDE_DP, base: DP_CONCLUSION, name: 'Договор подряда', label: 'Заключение: договор подряда', title: 'Заключение договора подряда', option: 'Заключение: договор подряда' },
      { value: 'conclude_sale', base: DP_CONCLUSION, name: 'Договор реализации', label: 'Заключение: договор реализации', title: 'Заключение договора реализации', option: 'Заключение: договор реализации' },
      { value: 'conclude_other', base: DP_CONCLUSION, name: 'Прочие договоры', hint: 'аренда, услуги и т.д.', label: 'Заключение: прочий договор', title: 'Заключение прочего договора (аренда, услуги и т.д.)', option: 'Заключение: прочие договоры' },
    ],
  },
]
export const ARCHIVED_DOC_TYPES = [
  { value: 'dp', base: 'dp', label: 'ДП', title: 'Договор подряда — архивный тип', option: 'ДП (архивный тип)' },
  { value: 'ds', base: 'ds', label: 'ДС', title: 'Дополнительное соглашение — архивный тип', option: 'ДС (архивный тип)' },
  { value: DP_CONCLUSION, base: DP_CONCLUSION, label: 'Заключение ДП', title: 'Заявка на заключение договора подряда — архивный тип', option: 'Заключение ДП (архивный тип)' },
]
// Все типы для показа и отбора: новые, затем архивные.
export const DOC_TYPES = [...DOC_TYPE_GROUPS.flatMap(g => g.types), ...ARCHIVED_DOC_TYPES]
export const DOC_TYPE_LABEL = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.label]))
export const DOC_TYPE_TITLE = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.title]))
export const DOC_TYPE_OPTION = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.option]))
const DOC_TYPE_BASE = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.base]))
export const docTypeBase = (type) => DOC_TYPE_BASE[type] || null
export const isArchivedDocType = (type) => ARCHIVED_DOC_TYPES.some(t => t.value === type)
// Любая заявка на заключение договора — новые три типа и архивное «Заключение ДП».
export const isConclusion = (request) => docTypeBase(request?.doc_type) === DP_CONCLUSION
// Заключение именно договора подряда: только у него понятийное соглашение обязательно и бывает тендер (решение владельца 29.12.2026).
export const isDpConclusion = (request) => request?.doc_type === CONCLUDE_DP || request?.doc_type === DP_CONCLUSION

// Приоритет и цвет карточки — только чтобы прежние записи истории («Приоритет: Высокий → —») читались словами: на доске,
// в форме и фильтрах их нет с 18.11.2026.
export const DOC_CHECK_PRIORITIES = [
  { value: 'high', label: 'Высокий' },
  { value: 'normal', label: 'Обычный' },
  { value: 'low', label: 'Низкий' },
]
export const DOC_CHECK_PRIORITY_LABEL = Object.fromEntries(DOC_CHECK_PRIORITIES.map(p => [p.value, p.label]))

// Цвет карточки (doc_check_requests.color) — подписи для прежних записей истории.
export const DOC_CHECK_COLORS = [
  { value: 'red', label: 'Красный' },
  { value: 'orange', label: 'Оранжевый' },
  { value: 'yellow', label: 'Жёлтый' },
  { value: 'green', label: 'Зелёный' },
  { value: 'teal', label: 'Бирюзовый' },
  { value: 'blue', label: 'Синий' },
  { value: 'violet', label: 'Фиолетовый' },
  { value: 'pink', label: 'Розовый' },
]
export const DOC_CHECK_COLOR_LABEL = Object.fromEntries(DOC_CHECK_COLORS.map(c => [c.value, c.label]))

// Срок: фильтр панели и «светофор» на карточке.
export const DEADLINE_FILTERS = [
  { value: 'overdue', label: 'Просрочено' },
  { value: 'today', label: 'Сегодня' },
  { value: 'week', label: 'В ближайшие 7 дней' },
  { value: 'none', label: 'Без срока' },
]

export function dueState(request) {
  if (!request?.due_date) return 'none'
  if (CLOSED_DOC_CHECK_STATUSES.has(request.status)) return 'closed'
  const days = daysUntilDate(request.due_date)
  if (days == null) return 'none'
  if (days < 0) return 'overdue'
  if (days === 0) return 'today'
  if (days <= 3) return 'soon'
  return 'upcoming'
}

export function matchesDeadline(request, filter) {
  if (!filter) return true
  if (filter === 'none') return !request.due_date
  if (!request.due_date || CLOSED_DOC_CHECK_STATUSES.has(request.status)) return false
  const days = daysUntilDate(request.due_date)
  if (filter === 'overdue') return days < 0
  if (filter === 'today') return days === 0
  if (filter === 'week') return days >= 0 && days <= 7
  return true
}

// «12.11» — срок на карточке; другой год — с годом.
export function dueShort(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr || '')
  if (!m) return ''
  return m[1] === String(new Date().getFullYear()) ? `${m[3]}.${m[2]}` : `${m[3]}.${m[2]}.${m[1].slice(2)}`
}

// Список текстов: без лишних пробелов, без повторов (без учёта регистра), с пределом длины и числа.
function uniqueTexts(list, limit, maxLength) {
  const out = []
  const seen = new Set()
  for (const raw of list || []) {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

// Метки: не длиннее 60 знаков, не больше 12 — как ограничение в базе.
export const MAX_LABELS = 12
export function normalizeLabels(list) {
  return uniqueTexts(list, MAX_LABELS, 60)
}

// Подсказки меток — то, чем уже пользуются: частые первыми.
export function labelSuggestions(requests) {
  const counts = new Map()
  for (const request of requests || []) {
    for (const text of request.labels || []) {
      const key = text.toLowerCase()
      const cur = counts.get(key)
      counts.set(key, { text: cur?.text || text, n: (cur?.n || 0) + 1 })
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n || a.text.localeCompare(b.text, 'ru'))
    .map(x => x.text)
}

// Исполнитель заявки — только действующий юрист ОСП (решение пользователя 05.11.2026). Заблокированных в справочнике
// сотрудников нет: там только подтверждённые учётки, а блокировка снимает подтверждение (ограничение в user_roles).
// Поэтому всё считается по справочнику: уволили юриста или сменили ему роль — со всех карточек он пропадает сам.
// Кто стоял исполнителем раньше (другие сотрудники, колонка manual_assignees с прежней доски), остаётся в базе, но не
// показывается и не считается исполнителем.
const isAssigneeStaff = (employee) => employee?.role === ROLES.LAWYER

export function shownAssigneeIds(request, employees) {
  return (request?.assignee_ids || []).filter(id => isAssigneeStaff(employees?.get(id)))
}

// Кого можно выбрать: варианты для выпадающего списка, по алфавиту.
export function assigneeStaffOptions(employees) {
  return [...(employees?.values() || [])]
    .filter(isAssigneeStaff)
    .map(e => ({ value: e.user_id, label: e.display_name || e.full_name || e.email || 'Без имени' }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru'))
}

// Что записать после формы: выбранные плюс те, кого форма не показывала. Правка заявки не должна менять то, чего человек
// не видел: и прежних исполнителей, и всех сразу, если справочник не загрузился. Порядок прежний: иначе в истории заявки
// появлялась бы смена исполнителей, которой не было.
export function assigneeIdsToSave(prevIds, selected, employees) {
  const chosen = new Set(selected)
  const kept = (prevIds || []).filter(id => chosen.has(id) || !isAssigneeStaff(employees?.get(id)))
  return [...kept, ...selected.filter(id => !kept.includes(id))]
}

// Фильтр «Исполнитель»: «Без исполнителя» — когда на карточке нет ни одного.
export const NO_ASSIGNEE = '__none'
export function matchesAssignees(request, selected, employees) {
  if (!selected?.length) return true
  const ids = shownAssigneeIds(request, employees)
  return selected.some(a => (a === NO_ASSIGNEE ? ids.length === 0 : ids.includes(a)))
}

// Обсуждение заявки (миграция 20261124). Предел — как ограничение в базе. Шагов в заявке нет с 11.11.2026 (решение пользователя:
// «убрать шаги полностью»): таблица doc_check_request_steps в базе осталась со строками, страница её не читает.

// Файлы заявки делятся на две части (11.11.2026, решение пользователя): понятийное соглашение — своя категория, остальное —
// «Загружаемые документы» (без категории, как все файлы, загруженные раньше). Категорию база не проверяет: s3_documents.doc_category
// — свободный текст, права на файлы заявки — те же (s3_documents_doc_check_guard, WRITE_RULES.doc_check_requests).
export const DOC_CHECK_CONCEPT_CATEGORY = 'doc_check_concept_agreement'

// Файл сообщения в обсуждении (миграция 20270216, решение пользователя 12.11.2026): своя категория. Сообщение хранит снимок
// файла (attachments: id, имя, тип, размер, отпечаток, ключ) — его собирает база по id; отправленный файл не меняется и не
// удаляется никем (триггер s3_documents_doc_check_guard), свой черновик (сообщение не ушло) автор убрать может. В «Документах»
// отправленные файлы — отдельной частью «Из обсуждения». Не больше 20 файлов в сообщении — как в базе.
export const DOC_CHECK_CHAT_CATEGORY = 'doc_check_chat'
// Файл раздела, перенесённый в «Из обсуждения» (20270428): в переписке его нет, удалить можно. Отправленный файл в разделе — обычной
// категории раздела; что он отправлен, видно по сообщениям.
export const DOC_CHECK_CHAT_MOVED_CATEGORY = 'doc_check_chat_moved'

// Согласование ПСДЦ (20270216, решение пользователя 12.11.2026): ответственный необязателен и это один из действующих
// экономистов ОСП (роль economist — не «Экономист объекта»). Назначает право правки раздела — по умолчанию юрист ОСП; база
// принимает только экономиста ОСП (doc_check_requests_psdc_guard). Сменили человеку роль или заблокировали — в окне его нет,
// значение в базе остаётся (как у исполнителей).
const isPsdcStaff = (employee) => employee?.role === ROLES.ECONOMIST

export function shownPsdcResponsible(request, employees) {
  const id = request?.psdc_responsible_id || null
  return id && isPsdcStaff(employees?.get(id)) ? id : null
}

export function psdcStaffOptions(employees) {
  return [...(employees?.values() || [])]
    .filter(isPsdcStaff)
    .map(e => ({ value: e.user_id, label: e.display_name || e.full_name || e.email || 'Без имени' }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru'))
}

// Инициалы для кружка исполнителя: «Иванова Роза Петровна» → «ИР», почта → две буквы.
export function initials(name) {
  const words = String(name || '').replace(/@.*$/, '').split(/[\s._-]+/).filter(w => /\p{L}/u.test(w))
  if (!words.length) return '?'
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]
  return letters.toUpperCase()
}

// Цвет кружка — постоянный у человека: от его id, а не от места в списке.
export const AVATAR_TONES = 9
export function avatarTone(id) {
  let h = 0
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h % AVATAR_TONES
}

// Форматтеры дат — один раз на страницу: toLocale…String с параметрами строит форматтер заново на каждый вызов, а даты
// считаются у сотен карточек доски и у каждого сообщения переписки (13.11.2026). Строки — те же, что у toLocale…String.
const FMT_DATE = new Intl.DateTimeFormat('ru-RU')
const FMT_DAY_MONTH = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' })
const FMT_DATE_TIME = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

// Дата в формате дд.мм.гггг; пустое значение отдаём как пустую строку, чтобы
// вызывающий сам решал, ставить ли прочерк.
export function fmtDocDate(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return FMT_DATE.format(d)
}

// «23.10» — когда заявку добавили, на карточке доски: без года (полная дата — в подсказке).
export function createdShort(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return FMT_DAY_MONTH.format(d)
}

export const fmtDocDateTime = (value) => {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : FMT_DATE_TIME.format(d)
}

// Значение поля datetime-local: время браузера, как и на экране.
export function toDateTimeInput(value) {
  const d = value ? new Date(value) : null
  if (!d || Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

// Дата создания и автор заявки — правка администратора (решение пользователя 05.11.2026; в базе —
// триггер doc_check_requests_created_guard). В запись идёт только изменённое: поле показывает время до минуты, и
// неизменённая дата не должна терять секунды и появляться в истории заявки.
export const MAX_CREATOR_NAME = 200
export function createdFieldsPatch(request, createdAtInput, creatorInput, now = Date.now()) {
  const patch = {}
  if (createdAtInput !== toDateTimeInput(request?.created_at)) {
    const at = new Date(createdAtInput)
    if (!createdAtInput || Number.isNaN(at.getTime())) return { error: 'Укажите дату создания заявки' }
    if (at.getTime() > now) return { error: 'Дата создания не может быть позже текущего времени' }
    patch.created_at = at.toISOString()
  }
  const name = String(creatorInput ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CREATOR_NAME) || null
  if (name !== (request?.created_by_name || null)) patch.created_by_name = name
  return { patch }
}

// «ДП № 12 от 01.03.2026» — одна строка-подпись документа для карточки и списка.
export function docTitle(req) {
  const parts = [DOC_TYPE_LABEL[req?.doc_type] || 'Документ']
  if (req?.doc_number) parts.push(`№ ${req.doc_number}`)
  const date = fmtDocDate(req?.doc_date)
  if (date) parts.push(`от ${date}`)
  return parts.join(' ')
}

// «ООО "Ромашка" / ДС № 1» — заголовок карточки, как на прежней доске.
export function cardTitle(req) {
  const cp = req?.counterparties?.name
  return cp ? `${cp} / ${docTitle(req)}` : docTitle(req)
}

// Порядок карточек внутри колонки доски — новые сверху (решение пользователя 05.11.2026): больший sort_order выше, при
// равенстве — та, что добавлена позже. Сверху вниз номера убывают: новая карточка берёт следующий номер (nextSortOrder) и
// сама встаёт наверх, а прежние данные менять не нужно.
export function compareForBoard(a, b) {
  if (a.sort_order !== b.sort_order) return b.sort_order - a.sort_order
  return new Date(b.created_at) - new Date(a.created_at)
}

// По дате добавления — порядок колонки «Новые» / «Старые» (кнопка в шапке колонки).
export function compareNewestFirst(a, b) {
  return (new Date(b.created_at) - new Date(a.created_at)) || (b.sort_order - a.sort_order)
}
export function compareOldestFirst(a, b) {
  return (new Date(a.created_at) - new Date(b.created_at)) || (a.sort_order - b.sort_order)
}

// Порядок карточек колонки — кнопка в шапке колонки, нажатие переключает по кругу (06.11.2026, просьба пользователя):
// свой порядок → новые сверху → старые сверху → свой порядок. «Свой» — как расставили мышью (sort_order в базе), поэтому
// переживает обновление страницы и не теряется, пока колонка показана по дате: по дате только сортируется показ, в базу
// ничего не пишется. Дата — добавления заявки (created_at), та, что на карточке. Выбор — у каждой колонки свой, в браузере.
export const COLUMN_SORTS = {
  manual: { label: 'Свой порядок', short: '', compare: compareForBoard },
  newest: { label: 'Новые сверху', short: 'Новые', compare: compareNewestFirst },
  oldest: { label: 'Старые сверху', short: 'Старые', compare: compareOldestFirst },
}
const sortCycle = () => ['manual', 'newest', 'oldest']

// Порядок колонки по сохранённому выбору: нет выбора или он колонке не подходит — по умолчанию.
export function columnSortOf(sorts, column) {
  const cycle = sortCycle(column)
  return cycle.includes(sorts?.[column]) ? sorts[column] : cycle[0]
}
export function nextColumnSort(sorts, column) {
  const cycle = sortCycle(column)
  return cycle[(cycle.indexOf(columnSortOf(sorts, column)) + 1) % cycle.length]
}
// Сохранённый выбор из браузера: только известные значения; порядок по умолчанию не хранится.
export function normalizeColumnSorts(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [column, mode] of Object.entries(raw)) {
    if (sortCycle(column).includes(mode) && mode !== sortCycle(column)[0]) out[column] = mode
  }
  return out
}
export function withColumnSort(sorts, column, mode) {
  const next = { ...sorts }
  if (mode === sortCycle(column)[0]) delete next[column]
  else next[column] = mode
  return next
}

// Куда встанет карточка в колонке, показанной по дате: перед первой, что должна идти после неё (null — в конец). list — колонка
// в порядке показа; сама карточка в ней может быть — её пропускаем.
export function datePlaceBefore(list, request, compare) {
  return list.find(r => r.id !== request.id && compare(request, r) < 0)?.id ?? null
}

// Место карточки в колонке: её номер и какие соседи сдвигаются. rows — вся колонка в порядке доски, без самой карточки,
// вместе с теми, кого сейчас скрывает фильтр (иначе новые номера совпали бы с номерами скрытых, и порядок рассыпался бы);
// beforeId — перед какой встать, null — в конец. Соседей трогаем, только если между ними нет места, и с той стороны, где
// сдвигать меньше: бросок к верху «Завершено» (сотни карточек) — несколько записей, а не сотни. Сверху вниз номера убывают;
// могут быть отрицательными и повторяться (при равных порядок задаёт дата создания).
export function placeInColumn(rows, beforeId) {
  const found = beforeId ? rows.findIndex(r => r.id === beforeId) : -1
  const at = found >= 0 ? found : rows.length
  const above = rows[at - 1]
  const below = rows[at]
  if (!above && !below) return { sortOrder: 1, shifted: [] }
  if (!below) return { sortOrder: above.sort_order - 1, shifted: [] }
  if (!above) return { sortOrder: below.sort_order + 1, shifted: [] }
  if (above.sort_order - below.sort_order > 1) return { sortOrder: above.sort_order - 1, shifted: [] }

  const down = []
  let cur = above.sort_order - 1
  for (let i = at; i < rows.length && rows[i].sort_order >= cur; i++) {
    cur -= 1
    down.push({ id: rows[i].id, sort_order: cur })
  }
  const up = []
  cur = below.sort_order + 1
  for (let i = at - 1; i >= 0 && rows[i].sort_order <= cur; i--) {
    cur += 1
    up.push({ id: rows[i].id, sort_order: cur })
  }
  return down.length <= up.length
    ? { sortOrder: above.sort_order - 1, shifted: down }
    : { sortOrder: below.sort_order + 1, shifted: up }
}

// Верх колонки: номер для новой карточки и для той, что перешла сюда из другой колонки не перетаскиванием.
export function nextSortOrder(rows, status) {
  return (rows || [])
    .filter(r => r.status === status && !r.deleted_at && !r.archived_at)
    .reduce((m, r) => Math.max(m, r.sort_order || 0), 0) + 1
}

// Поля доски (миграция 20261113). Без них страница читает прежний набор и
// работает как раньше: без исполнителей, сроков, меток и архива. Приоритет и цвет карточки (те же колонки 20261113) с
// 18.11.2026 не читаются и не пишутся (решение пользователя; у всех заявок их сбросила миграция 20270218).
export const BOARD_FIELDS = ['assignee_ids', 'due_date', 'labels', 'archived_at']
const BASE_SELECT = `
  id, object_id, counterparty_id, doc_type, doc_number, doc_date, status, notes,
  sort_order, deleted_at, created_at, updated_at, created_by_name`
const EMBED = `,
  objects(id, name, status),
  counterparties(id, name)`
// Поля карточки (миграция 20261124): та же миграция заводит обсуждение, поэтому её колонки — признак всего набора.
export const CARD_FIELDS = ['email_link']
// Колонка миграции 20270216 — признак всего, что она делает: файлы в обсуждении, история заявки от базы (страница её больше
// не пишет), согласование ПСДЦ, «прочитано» в базе. Нет колонки — всё как раньше.
export const CHAT_FIELDS = ['psdc_responsible_id']
// Постоянный номер заявки — «ID» (миграция 20270123): колонка позже остальных, поэтому у каждого набора полей — вариант с ней
// и без неё. Без колонки номер не показываем вовсе: номер, посчитанный страницей, у сотрудника объекта (видит только свои
// заявки) разошёлся бы с номером базы.
export const NUMBER_FIELD = 'request_number'
// Тендер «Заключения ДП» (миграция 20270221, после 20270216): нет колонки — поля «Тендер» нет, остальное как было.
export const TENDER_FIELD = 'tender_id'
const CHAT_LEVEL = `${BASE_SELECT}, ${BOARD_FIELDS.join(', ')}, ${CARD_FIELDS.join(', ')}, ${CHAT_FIELDS.join(', ')}`
const LEVELS = [
  { board: true, card: true, chat: true, tender: true, fields: `${CHAT_LEVEL}, ${TENDER_FIELD}` },
  { board: true, card: true, chat: true, tender: false, fields: CHAT_LEVEL },
  { board: true, card: true, chat: false, tender: false, fields: `${BASE_SELECT}, ${BOARD_FIELDS.join(', ')}, ${CARD_FIELDS.join(', ')}` },
  { board: true, card: false, chat: false, tender: false, fields: `${BASE_SELECT}, ${BOARD_FIELDS.join(', ')}` },
  { board: false, card: false, chat: false, tender: false, fields: BASE_SELECT },
]
// Что читать — от полного набора к прежнему: первая выборка, на которую база ответила без 42703.
export const DOC_CHECK_SELECTS = LEVELS.flatMap(({ board, card, chat, tender, fields }) => [
  { board, card, chat, tender, number: true, select: `${fields}, ${NUMBER_FIELD}${EMBED}` },
  { board, card, chat, tender, number: false, select: `${fields}${EMBED}` },
])

// Тендер заявки словами: «№ 704 · описание». Тендера нет в списке (нет права читать тендеры, тендер удалён) — без номера.
export function requestTenderLabel(tenderId, tendersById) {
  if (!tenderId) return ''
  const t = tendersById?.get(tenderId)
  if (!t) return 'тендер указан'
  const text = (t.work_description || '').trim()
  return `№ ${t.public_tender_number ?? '—'}${text ? ` · ${text.length > 120 ? `${text.slice(0, 119)}…` : text}` : ''}`
}

// «ID 123» — номер заявки на доске, в реестре и в окне. Нет номера — пусто.
export function requestIdLabel(request) {
  return request?.request_number != null ? `ID ${request.request_number}` : ''
}

// Поиск по номеру: «ID 12», «№ 12», «#12» — только эта заявка; просто «12» — эта заявка и всё, где «12» есть в тексте
// (номер ДС, примечание). null — запрос не о номере.
export function requestNumberQuery(query) {
  const m = /^(id|№|#)?\s*(\d{1,9})$/i.exec(String(query || '').trim())
  return m ? { number: Number(m[2]), only: !!m[1] } : null
}

// Колонок ещё нет: PostgREST отвечает 42703 (или PGRST204 на записи).
export function isMissingBoardColumn(err) {
  return ['42703', 'PGRST204'].includes(String(err?.code || ''))
}

// Строка из базы — к виду доски: массивы вместо NULL (прежняя база их не отдаёт).
export function normalizeRequest(r) {
  return { ...r, assignee_ids: r.assignee_ids || [], labels: r.labels || [] }
}

// Заявки с числом файлов, сообщений и непрочитанных сообщений (unreadOf(id, counts) — число; нет — 0). Заявка, у которой числа
// прежние, остаётся тем же объектом (cache — WeakMap на время жизни страницы): карточка доски сравнивает его и не
// перерисовывается. На доске сотни карточек, а меняется одна.
export function mergeRequestCounts(requests, docCounts, cardCounts, cache, unreadOf = null) {
  return requests.map((r) => {
    const docsCount = docCounts.get(r.id) || 0
    const counts = cardCounts.get(r.id) || NO_CARD_COUNTS
    const unreadCount = unreadOf ? unreadOf(r.id, counts) : 0
    const hit = cache.get(r)
    if (hit && hit.docsCount === docsCount && hit.commentsCount === counts.commentsCount && hit.unreadCount === unreadCount) {
      return hit
    }
    const row = { ...r, docsCount, commentsCount: counts.commentsCount, unreadCount }
    cache.set(r, row)
    return row
  })
}

// События истории для правки из формы: только изменившиеся поля.
export function fieldEvents(prev, patch) {
  return Object.entries(patch)
    .filter(([field, value]) => FIELD_LABEL[field] && field !== 'archived_at' && !sameValue(prev[field], value))
    .map(([field, value]) => ({
      event_type: 'field_updated',
      field_name: field,
      old_value: prev[field] ?? null,
      new_value: value ?? null,
    }))
}

// Подписи полей в истории заявки.
export const FIELD_LABEL = {
  object_id: 'Объект',
  counterparty_id: 'Контрагент',
  doc_type: 'Тип документа',
  doc_number: 'Номер',
  doc_date: 'Дата документа',
  notes: 'Примечание',
  assignee_ids: 'Исполнители',
  manual_assignees: 'Исполнители без учётной записи',
  email_link: 'Ссылка на письмо',
  due_date: 'Срок',
  priority: 'Приоритет',
  color: 'Цвет',
  labels: 'Метки',
  archived_at: 'Архив',
  created_at: 'Дата создания',
  created_by_name: 'Кто создал',
  psdc_responsible_id: 'Согласование ПСДЦ: ответственный',
  tender_id: 'Тендер',
}

// Часть заявки, к которой относится файл, — в истории и в окне.
export function fileCategoryLabel(category) {
  if (category === DOC_CHECK_CONCEPT_CATEGORY) return 'Понятийное соглашение'
  if (category === DOC_CHECK_CHAT_CATEGORY) return 'Обсуждение'
  if (category === DOC_CHECK_CHAT_MOVED_CATEGORY) return 'Из обсуждения'
  return 'Загружаемые документы'
}

// Размер файла: «1,2 МБ».
export function formatBytes(bytes) {
  if (bytes == null || bytes === '') return ''
  const units = ['Б', 'КБ', 'МБ', 'ГБ']
  let v = Number(bytes)
  if (!Number.isFinite(v)) return ''
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(i === 0 ? 0 : 1).replace('.', ',')} ${units[i]}`
}

// Поле изменилось? Массивы (исполнители, метки) — по составу и порядку.
export function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a || []) === JSON.stringify(b || [])
  return (a ?? null) === (b ?? null)
}
