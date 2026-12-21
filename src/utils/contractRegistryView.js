// Вид «Реестра по договорам» (/contracts/registry) на время вкладки браузера (sessionStorage, ключ contracts-registry-view): поиск,
// фильтры, статус, отдел, страница, размер страницы, сортировка и раскрытые договоры. Нужен для возврата из карточки договора («←»,
// «Назад» браузера): реестр монтируется заново, и без этого вид сбрасывался бы. Новая вкладка — пустой sessionStorage, то есть чистый
// реестр; «Компактный вид» живёт в localStorage (ключ contracts-compact) и сюда не входит. Переход «Открыть в реестре» (?id=)
// важнее сохранённого вида — решает страница реестра.
//
// Сохранённое читается недоверчиво: битый JSON, неизвестные ключи, неверные типы и значения вне допустимых — молча заменяются
// значениями по умолчанию по каждому полю отдельно, страница от этого не ломается. Устаревшие объекты, контрагентов и юриста
// страница отсеивает сама, когда загрузит справочники (pruneRegistryView).
import { TAB_KEYS, DEPT_KEYS } from './contractRegistryTabs.js'
import { VOR_DIVISIONS, NO_VOR_DIVISION } from './vorDivisions.js'

export const REGISTRY_VIEW_KEY = 'contracts-registry-view'
const VERSION = 1

export const PAGE_SIZES = [10, 25, 50, 100]
// Столбцы, по которым сортируют (заголовки с сортировкой). «Статус» и «Принят в работу» бывают скрыты — см. sortableKeys.
export const SORT_KEYS = ['object', 'number', 'counterparty', 'amount', 'status', 'accepted']
export const DEFAULT_SORT = { sortKey: 'object', sortDir: 'asc' }

const MAX_TEXT = 200
const MAX_ID_LENGTH = 100
const MAX_IDS = 500
const MAX_PAGE = 100000

export const defaultRegistryView = () => ({
  searchText: '',
  filterObjectIds: [],
  filterCounterpartyIds: [],
  filterLawyerId: '',
  filterDivisions: [],
  activeTab: 'all',
  dept: 'all',
  page: 1,
  pageSize: 100,
  sortKey: DEFAULT_SORT.sortKey,
  sortDir: DEFAULT_SORT.sortDir,
  rowToggled: [],
})

const DIVISION_CODES = new Set([...VOR_DIVISIONS.map((d) => d.value), NO_VOR_DIVISION])

// Список идентификаторов: только непустые строки разумной длины, без повторов, не больше MAX_IDS; не массив — пусто.
function idList(value, allowed = null) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const x of value) {
    if (typeof x !== 'string' || !x || x.length > MAX_ID_LENGTH || (allowed && !allowed.has(x)) || out.includes(x)) continue
    out.push(x)
    if (out.length >= MAX_IDS) break
  }
  return out
}

// Сырое значение (строка JSON или уже объект) → вид. Любая неполадка в поле — значение по умолчанию для этого поля.
export function parseRegistryView(raw) {
  const view = defaultRegistryView()
  let data = raw
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw) } catch { return view }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.v !== VERSION) return view

  if (typeof data.searchText === 'string') view.searchText = data.searchText.slice(0, MAX_TEXT)
  view.filterObjectIds = idList(data.filterObjectIds)
  view.filterCounterpartyIds = idList(data.filterCounterpartyIds)
  if (typeof data.filterLawyerId === 'string' && data.filterLawyerId.length <= MAX_ID_LENGTH) view.filterLawyerId = data.filterLawyerId
  view.filterDivisions = idList(data.filterDivisions, DIVISION_CODES)
  if (TAB_KEYS.includes(data.activeTab)) view.activeTab = data.activeTab
  if (DEPT_KEYS.includes(data.dept)) view.dept = data.dept
  if (Number.isInteger(data.page) && data.page >= 1 && data.page <= MAX_PAGE) view.page = data.page
  if (PAGE_SIZES.includes(data.pageSize)) view.pageSize = data.pageSize
  if (SORT_KEYS.includes(data.sortKey)) view.sortKey = data.sortKey
  if (data.sortDir === 'asc' || data.sortDir === 'desc') view.sortDir = data.sortDir
  view.rowToggled = idList(data.rowToggled)
  return view
}

export function serializeRegistryView(view) {
  return JSON.stringify({ v: VERSION, ...view })
}

// sessionStorage недоступен (приватный режим, запрет) — вид просто не сохраняется.
const storageOf = () => { try { return window.sessionStorage } catch { return null } }

export function readRegistryView(storage = storageOf()) {
  try {
    const raw = storage?.getItem(REGISTRY_VIEW_KEY)
    return raw == null ? defaultRegistryView() : parseRegistryView(raw)
  } catch { return defaultRegistryView() }
}

export function writeRegistryView(view, storage = storageOf()) {
  try { storage?.setItem(REGISTRY_VIEW_KEY, serializeRegistryView(view)) } catch { /* нет места или запрет — вид не сохранится */ }
}

// Столбцы сортировки, которые сейчас есть в таблице: «Статус» и «Принят в работу» — только без компактного вида (а «Принят в работу» —
// и не в узком месте). Сортировка по скрытому столбцу невидима и ничем не отключается, поэтому её заменяют сортировкой по умолчанию.
export function sortableKeys({ showStatus, showAcceptedDate }) {
  return SORT_KEYS.filter((k) => (k === 'status' ? showStatus : k === 'accepted' ? showAcceptedDate : true))
}

// Отсев устаревшего, когда справочники загружены: объекты, контрагенты и юристы, которых больше нет, из фильтров уходят (иначе реестр
// был бы пуст «по невидимому фильтру»). Передают только те справочники, что уже загружены (иначе поле не трогаем).
export function pruneRegistryView(view, { objectIds, counterpartyIds, lawyerIds } = {}) {
  const next = { ...view }
  if (objectIds) next.filterObjectIds = view.filterObjectIds.filter((id) => objectIds.has(id))
  if (counterpartyIds) next.filterCounterpartyIds = view.filterCounterpartyIds.filter((id) => counterpartyIds.has(id))
  if (lawyerIds && view.filterLawyerId && !lawyerIds.has(view.filterLawyerId)) next.filterLawyerId = ''
  return next
}
