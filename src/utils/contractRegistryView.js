// Вид «Реестра по договорам» (/contracts/registry) на время вкладки браузера (sessionStorage): поиск, фильтры, статус, отдел, страница,
// размер страницы, сортировка, раскрытые договоры и отбор одного документа («Открыть в реестре»). Нужен для возврата из карточки договора
// («←», «Назад» браузера) и обновления страницы (F5): реестр монтируется заново, и без этого вид сбрасывался бы.
//
// Вид принадлежит ЗАПИСИ ИСТОРИИ (location.key), как положение прокрутки у браузера: возврат «Назад» и F5 берут вид своей записи, а вход
// по меню, хабу или ссылке (PUSH/REPLACE) — новая запись без вида, то есть чистый реестр (прежние решения 24.11 и 11.11: отдел «ОС и ГО»
// и все статусы при каждом новом входе). Запись вида новой записью не затирает вид старой, поэтому «Назад» к прежнему реестру его
// возвращает. Хранится не больше MAX_ENTRIES записей. Ключ хранилища — с id пользователя и режимом «как роль» (registryViewKey): после
// выхода и входа другого человека в той же вкладке чужой вид не читается. Новая вкладка — пустой sessionStorage, чистый реестр;
// «Компактный вид» живёт в localStorage (ключ contracts-compact) и сюда не входит. Переход «Открыть в реестре» (?id=) важнее
// сохранённого вида — решает страница реестра.
//
// Сохранённое читается недоверчиво: битый JSON, неизвестные ключи, неверные типы и значения вне допустимых — молча заменяются
// значениями по умолчанию по каждому полю отдельно, страница от этого не ломается. Устаревшие объекты, контрагентов, юриста и отбор
// документа страница отсеивает сама, когда загрузит справочники (pruneRegistryView).
import { TAB_KEYS, DEPT_KEYS } from './contractRegistryTabs.js'
import { VOR_DIVISIONS, NO_VOR_DIVISION } from './vorDivisions.js'
import { CONTRACTS_REGISTRY_PATH } from './contractsHub.js'

// Прежний ключ единого вида на вкладку (до 21.12.2026, до привязки к записи истории): при открытии реестра убирается.
export const LEGACY_REGISTRY_VIEW_KEY = 'contracts-registry-view'
const KEY_PREFIX = 'contracts-registry-view'
const VERSION = 1
const STORE_VERSION = 2
const MAX_ENTRIES = 30
const MAX_LABEL = 60
// Ключ начальной записи истории вкладки у react-router (адрес, с которого загрузили документ, ещё без своей записи в history.state).
export const LANDING_ENTRY_KEY = 'default'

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
  // Отбор одного документа («Открыть в реестре», ?id=): { id — строка реестра, dsId — ДС в её списке или null, label — «ДС ID N» }.
  focusDoc: null,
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
  const f = data.focusDoc
  if (f && typeof f === 'object' && !Array.isArray(f) && typeof f.id === 'string' && f.id && f.id.length <= MAX_ID_LENGTH) {
    view.focusDoc = {
      id: f.id,
      dsId: typeof f.dsId === 'string' && f.dsId && f.dsId.length <= MAX_ID_LENGTH ? f.dsId : null,
      label: typeof f.label === 'string' ? f.label.slice(0, MAX_LABEL) : '',
    }
  }
  return view
}

export function serializeRegistryView(view) {
  return JSON.stringify({ v: VERSION, ...view })
}

// sessionStorage недоступен (приватный режим, запрет) — вид просто не сохраняется.
const storageOf = () => { try { return window.sessionStorage } catch { return null } }

// Ключ хранилища: пользователь и режим «посмотреть глазами роли» — вид не переходит от одного человека или режима к другому в той же вкладке.
export const registryViewKey = ({ userId, previewRole } = {}) => `${KEY_PREFIX}:${userId || 'anon'}:${previewRole || 'own'}`

// Всё хранилище ключа: { v, order, entries }. Битое — пустое.
function readStore(storage, key) {
  try {
    const data = JSON.parse(storage?.getItem(key) ?? 'null')
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.v !== STORE_VERSION) return { order: [], entries: {} }
    const entries = data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) ? data.entries : {}
    const order = (Array.isArray(data.order) ? data.order : []).filter((k) => typeof k === 'string' && k in entries)
    return { order, entries }
  } catch { return { order: [], entries: {} } }
}

// Вид записи истории entryKey; записи нет — null (чистый реестр).
export function readRegistryView(key, entryKey, storage = storageOf()) {
  try {
    const { entries } = readStore(storage, key)
    return Object.prototype.hasOwnProperty.call(entries, entryKey) ? parseRegistryView(entries[entryKey]) : null
  } catch { return null }
}

export function writeRegistryView(key, entryKey, view, storage = storageOf()) {
  try {
    if (!storage) return
    const { order, entries } = readStore(storage, key)
    entries[entryKey] = { v: VERSION, ...view }
    const next = [...order.filter((k) => k !== entryKey), entryKey]
    while (next.length > MAX_ENTRIES) delete entries[next.shift()]
    storage.setItem(key, JSON.stringify({ v: STORE_VERSION, order: next, entries }))
  } catch { /* нет места или запрет — вид не сохранится */ }
}

// Прежний единый ключ (до привязки к записи истории) больше не читается — убираем.
export function removeLegacyRegistryView(storage = storageOf()) {
  try { storage?.removeItem(LEGACY_REGISTRY_VIEW_KEY) } catch { /* noop */ }
}

// Как загружен документ: тип перехода (navigate, reload, back_forward, prerender) и путь адреса при загрузке. Нет данных — null.
export function documentLoad() {
  try {
    const entry = performance.getEntriesByType('navigation')[0]
    return entry ? { type: entry.type, path: new URL(entry.name).pathname } : null
  } catch { return null }
}

// Восстанавливать ли вид при открытии реестра. Чистый реестр — всё, что не возврат и не обновление страницы:
//   • «Открыть в реестре» (?id=) — важнее сохранённого вида;
//   • запись истории со своим ключом (любой переход вперёд по меню, хабу, ссылке, «←» без fromRegistry — PUSH/REPLACE — даёт новый
//     ключ, вида у него нет): вид этой записи берётся, если он есть — «Назад», «Вперёд» и F5 возвращают на ту же запись;
//   • начальная запись вкладки (ключ default, у неё нет своего ключа): возврат к ней по истории (POP, не первое открытие реестра
//     в документе) — восстановить; первое открытие реестра в документе — только при обновлении страницы (reload) или возврате в
//     документ из истории (back_forward) по адресу самого реестра, а не при переходе из меню другой страницы и не при вводе адреса.
export function decideRestore({ hasId, navigationType, entryKey, firstMount, docLoad }) {
  if (hasId) return false
  if (entryKey !== LANDING_ENTRY_KEY) return true
  if (!firstMount) return navigationType === 'POP'
  return !!docLoad && docLoad.path === CONTRACTS_REGISTRY_PATH && (docLoad.type === 'reload' || docLoad.type === 'back_forward')
}

// Решение для страницы: «первое открытие реестра в документе» — флаг модуля (однократно за загрузку документа). Двойной вызов
// инициализатора состояния в StrictMode получает то же решение (releaseRestoreDecision вызывают после монтирования).
let registryMounted = false
const decisions = new Map()
export function shouldRestoreView({ hasId, navigationType, entryKey }) {
  const id = `${hasId}|${navigationType}|${entryKey}`
  if (decisions.has(id)) return decisions.get(id)
  const firstMount = !registryMounted
  registryMounted = true
  const result = decideRestore({ hasId, navigationType, entryKey, firstMount, docLoad: firstMount ? documentLoad() : null })
  decisions.set(id, result)
  return result
}
export function releaseRestoreDecision() { decisions.clear() }

// Столбцы сортировки, которые сейчас есть в таблице: «Статус» и «Принят в работу» — только без компактного вида (а «Принят в работу» —
// и не в узком месте). Сортировка по скрытому столбцу невидима и ничем не отключается, поэтому её заменяют сортировкой по умолчанию.
export function sortableKeys({ showStatus, showAcceptedDate }) {
  return SORT_KEYS.filter((k) => (k === 'status' ? showStatus : k === 'accepted' ? showAcceptedDate : true))
}

// Отсев устаревшего, когда справочники загружены: объекты, контрагенты и юристы, которых больше нет, из фильтров уходят (иначе реестр
// был бы пуст «по невидимому фильтру»). Передают только те справочники, что уже загружены (иначе поле не трогаем).
export function pruneRegistryView(view, { objectIds, counterpartyIds, lawyerIds, docIds } = {}) {
  const next = { ...view }
  if (objectIds) next.filterObjectIds = view.filterObjectIds.filter((id) => objectIds.has(id))
  if (counterpartyIds) next.filterCounterpartyIds = view.filterCounterpartyIds.filter((id) => counterpartyIds.has(id))
  if (lawyerIds && view.filterLawyerId && !lawyerIds.has(view.filterLawyerId)) next.filterLawyerId = ''
  // Отбор одного документа: договора (или ДС без договора), к которому он вёл, в реестре больше нет — отбор снимается.
  if (docIds && view.focusDoc && !docIds.has(view.focusDoc.id)) next.focusDoc = null
  return next
}
