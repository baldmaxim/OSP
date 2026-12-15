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

// Порядок — как в справочнике направлений; неизвестные ключи и повторы отбрасываются; пусто или битое — только ОС.
export function normalizeDepts(list) {
  const picked = new Set(Array.isArray(list) ? list : [])
  const out = DEPARTMENT_KEYS.filter(k => picked.has(k))
  return out.length ? out : [...DEFAULT_DEPTS]
}

const storageOf = (storage) => storage ?? (typeof localStorage === 'undefined' ? null : localStorage)

export function loadDepts(storage) {
  try {
    return normalizeDepts(JSON.parse(storageOf(storage)?.getItem(DEPTS_STORAGE_KEY) || 'null'))
  } catch {
    return [...DEFAULT_DEPTS]
  }
}

export function saveDepts(depts, storage) {
  try { storageOf(storage)?.setItem(DEPTS_STORAGE_KEY, JSON.stringify(normalizeDepts(depts))) } catch { /* приватный режим */ }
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

export const allDeptsSelected = (depts) => DEPARTMENT_KEYS.every(k => depts.includes(k))

// Галочка направления. Повторное нажатие на единственное выбранное — выбрать все (решение владельца 10.12.2026);
// выбор не бывает пустым: снять всё можно только повторным «Все» (TendersPage, без сохранения в браузере).
export function toggleDept(depts, key) {
  if (!DEPARTMENT_KEYS.includes(key)) return depts
  if (depts.includes(key)) return depts.length > 1 ? depts.filter(k => k !== key) : [...DEPARTMENT_KEYS]
  return normalizeDepts([...depts, key])
}

// ?dept=<направление> из старого адреса или ссылки → выбор только этого направления; иначе null.
export const deptFromParam = (value) => (DEPARTMENT_KEYS.includes(value) ? [value] : null)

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
export function deptsQueryFilter(depts) {
  const keys = normalizeDepts(depts)
  if (keys.includes('construction')) {
    return { or: ['department.is.null', ...keys.map(k => `department.eq.${k}`)].join(',') }
  }
  return { in: keys }
}

export const tenderInDepts = (tender, depts) => depts.includes(tenderDepartmentKey(tender))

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
