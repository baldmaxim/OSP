// Направления в одном реестре «Тендеров» (решение владельца 08.12.2026). Отдельных реестров гарантийного отдела,
// совместных и прочих тендеров больше нет: /tenders/construction показывает выбранные направления. В шапке — «Все»
// и галочки ОС · ГО · Совместные · Прочее, любые сочетания, как в «Проверке КП». Выбор хранится в браузере и
// переживает обновление страницы. При первом входе выбрано только ОС.
//
// Направление строки решает то, что у разных направлений разное. Статусы: у ОС нет «Заявки на тендер». Только у ОС
// есть чек-лист запуска, «Перезапуск», примечания руководителю строительства, проверка РД, план затрат и тендер на
// материалы. «ВОРы и РД» есть у ОС и у совместных тендеров. Реестр отбирает строки по выбранным направлениям
// (`tenders.department`; пусто — старые записи ОС).
//
// Старые адреса /tenders/warranty|joint|other ведут на /tenders/construction?dept=<направление> с прежними
// параметрами (?edit=<id> из карточки). Реестр выбирает только это направление и убирает ?dept= из адреса.
//
// Права по направлениям (хотфикс 17.12.2026; «Права доступа», разделы tenders_dept_*): роль видит только те направления,
// которые ей отмечены (allowedTenderDepts). Выбор, ?dept=, галочки, запрос и счётчики — только по разрешённым; роль с одним
// разрешённым направлением видит прежнюю страницу этого направления (без переключателя). Везде `allowed` — массив ключей
// направлений; по умолчанию все четыре (администратор, прежнее поведение).

import { TENDER_DEPT_SECTIONS } from '../contexts/roleConstants.js'
import { DEPARTMENT_KEYS, departmentShort, tenderDepartmentKey } from './tenderMove.js'
import { departmentConfig } from './tenderDepartments.js'
import { mainTenderStatuses, shownMainTenderStatus } from './tenderStatuses.js'

export const DEPTS_STORAGE_KEY = 'tenders:depts'
export const DEFAULT_DEPTS = Object.freeze(['construction'])

// Сохранённые фильтры и компактный вид — один ключ на весь реестр. При первом входе выбор переносится из прежнего
// ключа ОС, чтобы настроенные фильтры не пропали после выкладки.
export const REGISTRY_FILTERS_KEY = 'tenders-filters:main:registry'
export const LEGACY_FILTERS_KEY = 'tenders-filters:main:construction'
export const REGISTRY_COMPACT_KEY = 'tenders-compact-view:main:registry'
export const LEGACY_COMPACT_KEY = 'tenders-compact-view:main:construction'

// Разрешённые роли направления: те, чью галочку «tenders_dept_<направление>» даёт canView (RoleContext). Администратор и
// «Просмотр от имени роли» — как у самого canView: предпросмотр показывает то же, что увидит роль. Порядок — как в справочнике.
export const allowedTenderDepts = (canView) => DEPARTMENT_KEYS.filter(k => canView(TENDER_DEPT_SECTIONS[k]))

// Выбор по умолчанию (первый вход, пустое или запрещённое сохранённое): ОС, если она разрешена; иначе все разрешённые
// (у роли без ОС нет «основного» направления). Нет разрешённых — пусто, страница показывает сообщение.
export const defaultDepts = (allowed = DEPARTMENT_KEYS) => (allowed.includes('construction')
  ? [...DEFAULT_DEPTS]
  : DEPARTMENT_KEYS.filter(k => allowed.includes(k)))

// Порядок — как в справочнике направлений; неизвестные, запрещённые ключи и повторы отбрасываются; пусто или битое —
// выбор по умолчанию (defaultDepts: без разрешённых направлений — пустой массив).
export function normalizeDepts(list, allowed = DEPARTMENT_KEYS) {
  const picked = new Set(Array.isArray(list) ? list : [])
  const out = DEPARTMENT_KEYS.filter(k => allowed.includes(k) && picked.has(k))
  return out.length ? out : defaultDepts(allowed)
}

const storageOf = (storage) => storage ?? (typeof localStorage === 'undefined' ? null : localStorage)

// Сохранённый выбор, суженный до разрешённых: запрещённое направление из прежнего выбора (роль потеряла право, другой вход
// в том же браузере) не возвращается.
export function loadDepts(storage, allowed = DEPARTMENT_KEYS) {
  try {
    return normalizeDepts(JSON.parse(storageOf(storage)?.getItem(DEPTS_STORAGE_KEY) || 'null'), allowed)
  } catch {
    return defaultDepts(allowed)
  }
}

// Запрещённые направления не сохраняются; без разрешённых направлений ничего не пишется (выбор остаётся прежним).
export function saveDepts(depts, storage, allowed = DEPARTMENT_KEYS) {
  const keys = normalizeDepts(depts, allowed)
  if (!keys.length) return
  try { storageOf(storage)?.setItem(DEPTS_STORAGE_KEY, JSON.stringify(keys)) } catch { /* приватный режим */ }
}

// Значение ключа реестра; его ещё нет — значение прежнего ключа ОС (null — нет ни того, ни другого).
export function readWithLegacy(key, legacyKey, storage) {
  try {
    const s = storageOf(storage)
    const own = s?.getItem(key)
    return own ?? s?.getItem(legacyKey) ?? null
  } catch {
    return null
  }
}

// Выбраны все разрешённые (при `allowed` по умолчанию — все четыре направления).
export const allDeptsSelected = (depts, allowed = DEPARTMENT_KEYS) => allowed.length > 0 && allowed.every(k => depts.includes(k))

// Галочка направления. Повторное нажатие на единственное выбранное — выбрать все разрешённые (решение владельца 10.12.2026);
// выбор не бывает пустым: снять всё можно только повторным «Все» (TendersPage, без сохранения в браузере). Запрещённое
// направление не выбирается.
export function toggleDept(depts, key, allowed = DEPARTMENT_KEYS) {
  if (!allowed.includes(key)) return depts
  if (depts.includes(key)) return depts.length > 1 ? depts.filter(k => k !== key) : DEPARTMENT_KEYS.filter(k => allowed.includes(k))
  return normalizeDepts([...depts, key], allowed)
}

// ?dept=<направление> из старого адреса или ссылки → выбор только этого направления; запрещённое или неизвестное — null
// (реестр тогда берёт сохранённый выбор, суженный до разрешённых).
export const deptFromParam = (value, allowed = DEPARTMENT_KEYS) => (allowed.includes(value) ? [value] : null)

// Старый адрес раздела → реестр с выбором направления; остальные параметры (?edit=<id>) сохраняются.
export function legacyDeptTarget(deptKey, search = '') {
  const params = new URLSearchParams(search)
  params.set('dept', DEPARTMENT_KEYS.includes(deptKey) ? deptKey : 'construction')
  return `/tenders/construction?${params}`
}

// Заголовок шапки: одно направление — как прежний раздел, все — «все направления», иначе — коротко перечнем.
export function deptsTitle(depts) {
  if (depts.length === 1) return departmentConfig(depts[0]).title
  if (allDeptsSelected(depts)) return 'Тендеры — все направления'
  return `Тендеры — ${depts.map(departmentShort).join(', ')}`
}

// Отбор направлений в запросе. Пустое направление — старые записи ОС, поэтому с ОС нужен .or() с is.null.
// Внутри .or() — только eq/is, как в прежнем запросе ОС.
// Без разрешённых направлений отбор — `{ in: [] }` (ничего): страница при этом тендеры не запрашивает вовсе.
export function deptsQueryFilter(depts, allowed = DEPARTMENT_KEYS) {
  const keys = normalizeDepts(depts, allowed)
  if (keys.includes('construction')) {
    return { or: ['department.is.null', ...keys.map(k => `department.eq.${k}`)].join(',') }
  }
  return { in: keys }
}

export const tenderInDepts = (tender, depts) => depts.includes(tenderDepartmentKey(tender))

// Отбор по направлениям роли в запросе к `tenders` (смежные экраны и уведомления). Открыты все четыре — запрос не меняется;
// иначе — только разрешённые (пустое направление — ОС, как в реестре). Нет разрешённых — вызывающий запрос не делает вовсе.
export function withDeptsFilter(query, allowed) {
  if (allowed.length >= DEPARTMENT_KEYS.length) return query
  const f = deptsQueryFilter(allowed, allowed)
  return f.or ? query.or(f.or) : query.in('department', f.in)
}

// Выбор в браузере при сохранении: в «Проверке КП» хранится набор ключей направлений; направления, скрытые от роли (visible — видимые
// ей), в сохранённом наборе остаются как были, а не затираются суженным выбором роли.
export function mergeSavedDepts(saved, selected, visible) {
  const hidden = (Array.isArray(saved) ? saved : []).filter(k => DEPARTMENT_KEYS.includes(k) && !visible.includes(k))
  return [...hidden, ...selected]
}

// Живые уведомления EstiMat (ВОР тендеров): право «ВОРы и РД» направлениями не режется, поэтому отбор нужен только роли без него.
// Пункты, чей тендер не из разрешённых направлений, отбрасываются; loadDepartments(ids) возвращает строки { id, department }.
// Ошибка загрузки направлений или тендер, которого нет в ответе, — пункта нет (fail-closed): лучше пропустить уведомление, чем
// показать чужое направление.
export async function keepTenderDeptItems(items, allowed, loadDepartments) {
  const list = items || []
  const ids = [...new Set(list.map(i => i?.tenderId).filter(Boolean))]
  if (!ids.length || !allowed.length) return []
  try {
    const rows = await loadDepartments(ids)
    const byId = new Map((rows || []).map(r => [String(r.id), r]))
    return list.filter(i => {
      const tender = byId.get(String(i?.tenderId))
      return !!tender && tenderInDepts(tender, allowed)
    })
  } catch {
    return []
  }
}

// «Тендеры на материалы» ведутся по основному строительству: реестр и карточка — при праве «Тендеры на материалы» (снабжение),
// иначе только если роли разрешена ОС.
export const materialsTendersAllowed = (canView, allowed) => canView('tenders_materials') || allowed.includes('construction')

// Можно ли открыть тендер (карточка, форма правки из карточки): основной — по его направлению, на материалы — как реестр материалов.
export const tenderOpenAllowed = (tender, canView, allowed) => (tender?.tender_type === 'materials'
  ? materialsTendersAllowed(canView, allowed)
  : tenderInDepts(tender, allowed))

// Статусы вкладок и фильтра — объединение по выбранным, в общем порядке («Заявка на тендер» — если выбрано не только ОС).
export function deptsStatuses(depts) {
  const union = new Set(normalizeDepts(depts).flatMap(k => mainTenderStatuses(k)))
  return mainTenderStatuses('warranty').filter(s => union.has(s))
}

// Сохранённый статус (вкладка, фильтр) для выбранных направлений: только ОС — прежняя «Заявка на тендер» становится
// «Подготовкой ВОР», как в строках ОС; статуса нет ни у одного выбранного — null.
function statusForDepts(status, depts) {
  const keys = normalizeDepts(depts)
  const shown = keys.length === 1 ? shownMainTenderStatus(status, keys[0]) : status
  return deptsStatuses(keys).includes(shown) ? shown : null
}

// Вкладка реестра: статус, которого нет у выбранных направлений, — «Все тендеры»; «Все», «Удалённые», «Шаблон письма» —
// как есть.
export function tabForDepts(tab, depts) {
  if (!mainTenderStatuses('warranty').includes(tab)) return tab
  return statusForDepts(tab, depts) || 'all'
}

// Фильтр статусов: без статусов, которых нет у выбранных направлений, без повторов. Не изменился — тот же массив.
export function statusesForDepts(list, depts) {
  const next = [...new Set((list || []).map(s => statusForDepts(s, depts)).filter(Boolean))]
  return Array.isArray(list) && next.length === list.length && next.every((s, i) => s === list[i]) ? list : next
}

// Этапы строки: «ВОРы и РД» — у ОС и совместных; проверка РД, план затрат, тендер на материалы — только у ОС.
export const rowHasVorPhase = (tender) => ['construction', 'joint'].includes(tenderDepartmentKey(tender))
export const rowIsConstruction = (tender) => tenderDepartmentKey(tender) === 'construction'

// Столбцы реестра по выбранным направлениям.
export function deptsColumns(depts) {
  return {
    vor: depts.includes('construction') || depts.includes('joint'),
    construction: depts.includes('construction'),
  }
}
