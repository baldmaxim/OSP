// Доска «Заявок на ДС»: наборы колонок, порядок карточек, место при переносе, права и условия записи. Без React — считается и в тестах.
//
// Колонки — один из трёх наборов (решение владельца 29.12.2026): этап заявки, статус СТО, статус ОКС. Одна и та же заявка стоит в каждом
// наборе в своей колонке, и свой порядок у каждого набора — отдельный.
import {
  STATUS_OPTIONS, STO_STATUS_OPTIONS, SUBMISSION_LABEL, stoStatusOf, submissionOf,
} from '../../../utils/dcRequestOptions.js'
import { dueState } from '../../../utils/docCheckHelpers.js'

const paint = (options, colors, closed) => options.map(o => ({
  value: o.value, label: o.label, short: o.short || o.label, color: colors[o.value], closed: closed.includes(o.value),
}))

const SUBMISSION_COLUMNS = ['not_checked', 'incomplete', 'accepted', 'submitted', 'not_submitted']
  .map(value => ({ value, label: SUBMISSION_LABEL[value], short: value === 'accepted' ? 'Принято в работу' : SUBMISSION_LABEL[value] }))

// field — колонка базы со статусом, order — колонка с местом карточки в этом наборе; closed — закрывающая колонка: в ней сотни карточек,
// показываются первые CLOSED_PAGE.
export const BOARD_SETS = {
  stage: {
    key: 'stage', label: 'Этап', track: 'Этап', field: 'status', order: 'board_order_stage',
    valueOf: r => r.status || 'in_work',
    columns: paint(STATUS_OPTIONS, { contract_check: '#d97706', check_result: '#7c3aed', in_work: '#2563eb', completed: '#16a34a' }, ['completed']),
  },
  sto: {
    key: 'sto', label: 'Статус СТО', track: 'СТО', field: 'sto_status', order: 'board_order_sto',
    valueOf: stoStatusOf,
    columns: paint(STO_STATUS_OPTIONS, { not_started: '#94a3b8', in_progress: '#2563eb', completed: '#16a34a', not_required: '#64748b' }, ['completed', 'not_required']),
  },
  oks: {
    key: 'oks', label: 'Статус ОКС', track: 'ОКС', field: 'submission_check', order: 'board_order_oks',
    valueOf: submissionOf,
    columns: paint(SUBMISSION_COLUMNS, { not_checked: '#94a3b8', incomplete: '#d97706', accepted: '#2563eb', submitted: '#16a34a', not_submitted: '#dc2626' }, ['submitted', 'not_submitted']),
  },
}
export const SET_KEYS = Object.keys(BOARD_SETS)
// Набора СТО или ОКС нет, пока в базе нет его колонок (миграции 20270311 и 20261108).
export const availableSetKeys = ({ sto, oks }) => SET_KEYS.filter(key => key === 'stage' || (key === 'sto' ? sto : oks))
export const CLOSED_PAGE = 20
export const columnOf = (set, req) => set.columns.find(c => c.value === set.valueOf(req)) || set.columns[0]

// ── Права и условия записи ─────────────────────────────────────────────────
// who: { canEdit, isSto, isCost, ordered } — право правки раздела, роль СТО, «Отдел по удорожанию», есть ли в базе колонки места.
export const canMoveIn = (key, who) => !!(key === 'stage' ? who.canEdit : key === 'sto' ? who.canEdit || who.isSto : who.isCost)
// Расставлять карточки внутри колонки — только с правом правки раздела: колонки места шлюз открывает только ему.
export const canPlaceIn = (key, who) => canMoveIn(key, who) && !!who.canEdit && !!who.ordered
export const hasOrderColumns = rows => rows.some(r => r.board_order_stage !== undefined)

// Условие «значение всё ещё прежнее». Пустое — через is: eq с пустым значением сервер отвергает (checked_at=eq.null).
export const wherePrevious = (query, previous) => Object.entries(previous)
  .reduce((q, [column, value]) => (value == null ? q.is(column, null) : q.eq(column, value)), query)

// ── Порядок ────────────────────────────────────────────────────────────────
// Место карточки — одно число, больше — выше. Пока карточку не двигали, это время создания: новые сверху, и заявка, созданная через API,
// встаёт на место сама. Наверх колонки при смене статуса ставит база; страница считает место только для броска между карточками.
const createdSec = r => new Date(r.created_at).getTime() / 1000
export const orderOf = (set, r) => (Number.isFinite(r[set.order]) ? r[set.order] : createdSec(r))

const newest = (a, b) => createdSec(b) - createdSec(a)
const dueOf = r => r.expected_approval_date || '9999'
export const COLUMN_SORTS = {
  manual: { label: 'Свой порядок', short: '', compare: set => (a, b) => (orderOf(set, b) - orderOf(set, a)) || newest(a, b) },
  newest: { label: 'Новые сверху', short: 'Новые', compare: () => newest },
  oldest: { label: 'Старые сверху', short: 'Старые', compare: () => (a, b) => newest(b, a) },
  due: { label: 'Ближайший срок сверху', short: 'Срок', compare: () => (a, b) => dueOf(a).localeCompare(dueOf(b)) || newest(a, b) },
}
const CYCLE = Object.keys(COLUMN_SORTS)
export const sortKey = (set, column) => `${set.key}:${column}`
export const sortOf = (sorts, key) => (CYCLE.includes(sorts?.[key]) ? sorts[key] : 'manual')
export const nextSort = mode => CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length]

const manualList = (set, rows) => [...rows].sort(COLUMN_SORTS.manual.compare(set))

// Место в базе — строго между этими числами (ограничение dc_requests_board_order_check).
export const ORDER_LIMIT = 1e12
// Места не посылать: перенос пишет только статус, наверх колонки карточку поставит база.
export const NO_PLACE = Object.freeze({ value: null, shifts: Object.freeze([]) })

// Место карточки own перед beforeId (null — бросили в конец). rows — вся колонка (вместе со скрытыми фильтром и непоказанными) без самой
// карточки. → { value, shifts }. value = null — места не посылать: колонка пуста (поставит база) или соседки в ней уже нет. shifts —
// соседи выше, которых надо раздвинуть (середина двух чисел double конечна), в порядке записи — сверху вниз.
export function placeFor(set, rows, beforeId, own) {
  const list = manualList(set, rows)
  const at = beforeId === null ? list.length : list.findIndex(r => r.id === beforeId)
  if (!list.length || at < 0) return NO_PLACE
  const high = at > 0 ? orderOf(set, list[at - 1]) : ORDER_LIMIT
  const low = at < list.length ? orderOf(set, list[at]) : -ORDER_LIMIT
  // Прежнее место карточки не годится: база не отличит его от «места нет» и поставит карточку наверх.
  const previous = own?.[set.order]
  const gap = high - low
  const points = at === 0 ? [low + 1, low + 2, low + gap / 2, low + gap / 4]
    : at === list.length ? [high - 1, high - 2, high - gap / 2, high - gap / 4]
      : [low + gap / 2, low + gap / 4, high - gap / 4]
  const free = points.find(v => v > low && v < high && v !== previous)
  if (free !== undefined) return { value: free, shifts: [] }

  // Раздвижка: карточка встаёт над нижним соседом, соседи выше — по очереди над ней, пока не найдётся тот, кто уже выше.
  const floor = at < list.length ? low : high - 2
  const step = Math.min(1, (ORDER_LIMIT - floor) / (at + 3))
  const value = floor + step === previous ? floor + 2 * step : floor + step
  const shifts = []
  let last = value
  for (let i = at - 1; i >= 0 && orderOf(set, list[i]) <= last; i -= 1) {
    last += step
    shifts.push({ id: list[i].id, value: last })
  }
  return { value, shifts: shifts.reverse() }
}

// Число для показа карточки, пока перенос не записан: где её бросили, а без места (beforeId = undefined) — наверху колонки. В расчёт
// места и в запрос оно не попадает.
export function shownPlace(set, rows, beforeId) {
  const list = manualList(set, rows)
  const at = beforeId === null ? list.length : list.findIndex(r => r.id === beforeId)
  if (!list.length || at < 0) return 10 * ORDER_LIMIT
  if (at === 0) return orderOf(set, list[0]) + 1
  if (at === list.length) return orderOf(set, list[at - 1]) - 1
  return (orderOf(set, list[at - 1]) + orderOf(set, list[at])) / 2
}

// Первая непоказанная карточка колонки («первые limit»): бросок под последнюю показанную встаёт перед ней. list — колонка по порядку
// вместе с несомой; несомая из числа показанных места в нём не занимает.
export function firstHidden(list, draggedId, limit) {
  const at = list.findIndex(r => r.id === draggedId)
  const rest = list.filter(r => r.id !== draggedId)
  return rest[at >= 0 && at < limit ? limit - 1 : limit]?.id ?? null
}

// Срок согласования — теми же правилами, что срок заявки ДП/ДС (просрочен, сегодня, скоро); у завершённой не подсвечивается.
export const asDue = r => ({ due_date: r.expected_approval_date, status: r.status === 'completed' ? 'done' : 'in_progress' })
export const dueStateOf = r => dueState(asDue(r))

// Выбор в браузере: вид, набор колонок, порядок колонок, «Скрыть «Завершено»».
export const KEYS = { view: 'dcRequests:view', set: 'dcRequests:boardSet', sorts: 'dcRequests:boardSorts', hide: 'dcRequests:boardHideDone', scroll: 'dcRequests:boardScroll' }
export function readStored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
}
export function writeStored(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* приватный режим */ }
}
