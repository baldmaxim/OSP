// Одна компания или разные: одинаковые названия и ИНН контрагентов. Правила общие для карточки контрагента, импорта из
// Excel, победителя тендера, реестра договоров и «Заявок на ДС».
//
// Одноимённые компании с разными ИНН — разные. Поэтому рядом с повторяющимся названием всегда стоит ИНН, а завести вторую
// компанию с тем же названием можно, если указать её ИНН: иначе сотрудник выбирает чужую карточку, и договоры, заявки и
// проверки уходят не тому подрядчику.
import { nameCore, searchKey } from './counterpartySearch.js'

// ИНН без пробелов и невидимых знаков: из писем и Excel он приходит с ними, и одинаковые ИНН не совпадают.
export const cleanInn = (value) => String(value ?? '').replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, '')

// Название без пробелов по краям и повторов внутри.
export const cleanName = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

// Подпись контрагента: у повторяющегося названия — с ИНН. Повтор — без учёта регистра, кавычек и пробелов:
// «ООО Ромашка» и «ООО «РОМАШКА»» на глаз одно и то же. list — контрагенты, среди которых выбирают (повторы id не в счёт).
export function counterpartyLabeler(list) {
  const idsByName = new Map()
  for (const cp of list || []) {
    const key = cp && searchKey(cp.name)
    if (!key) continue
    if (!idsByName.has(key)) idsByName.set(key, new Set())
    idsByName.get(key).add(String(cp.id))
  }
  return (cp) => {
    const name = cp?.name || ''
    const ids = idsByName.get(searchKey(name))
    if (!ids || ids.size < 2) return name
    const inn = cleanInn(cp.inn)
    return `${name} · ${inn ? `ИНН ${inn}` : 'ИНН не указан'}`
  }
}

// Ключи карточки — один раз на объект: импорт сверяет каждую строку файла со всем реестром.
const keysOf = new WeakMap()
function cardKeys(cp) {
  let keys = keysOf.get(cp)
  if (!keys) {
    keys = { inn: cleanInn(cp.inn), name: searchKey(cp.name), core: nameCore(cp.name) }
    keysOf.set(cp, keys)
  }
  return keys
}

// Похожие карточки: inn — тот же ИНН; name — то же название; core — то же название с другой формой организации («ООО» / «АО»)
// или без неё. Карточка попадает только в первый подходящий список. exceptId — сама правимая карточка.
export function findCounterpartyTwins(list, { name, inn }, exceptId = null) {
  const twins = { inn: [], name: [], core: [] }
  const typedInn = cleanInn(inn)
  const key = searchKey(name)
  const core = nameCore(name)
  for (const cp of list || []) {
    if (exceptId != null && cp.id === exceptId) continue
    const keys = cardKeys(cp)
    if (typedInn && keys.inn === typedInn) twins.inn.push(cp)
    else if (key && keys.name === key) twins.name.push(cp)
    else if (core && keys.core === core) twins.core.push(cp)
  }
  return twins
}

const MAX_SHOWN = 5
const describeTwin = (cp) => `«${cleanName(cp.name)}», ${cleanInn(cp.inn) ? `ИНН ${cleanInn(cp.inn)}` : 'ИНН не указан'}`
  + (cp.deleted_at ? ' (в «Удалённых» — можно восстановить)' : '')
const describeList = (cps) => cps.slice(0, MAX_SHOWN).map((cp) => `• ${describeTwin(cp)}`).join('\n')
  + (cps.length > MAX_SHOWN ? `\n…и ещё ${cps.length - MAX_SHOWN}` : '')

// Можно ли сохранить карточку: null — похожих нет; { block, twin } — нельзя, такая уже есть; { ask } — спросить.
// before — прежние { id, name, inn } правимой карточки: правка не запрещается, а спрашивает, только если сменили название или ИНН.
export function twinProblem(list, typed, before = null) {
  const typedInn = cleanInn(typed.inn)
  if (before && searchKey(before.name) === searchKey(typed.name) && cleanInn(before.inn) === typedInn) return null
  const twins = findCounterpartyTwins(list, typed, before?.id ?? null)

  // Без ИНН отличить новую компанию от одноимённой нечем.
  if (!before && !typedInn && twins.name.length > 0) {
    const twin = twins.name.find((cp) => !cp.deleted_at) || twins.name[0]
    return {
      twin,
      block: `Контрагент ${describeTwin(twin)} уже есть в реестре. Если это другая компания с таким же названием, укажите её ИНН.`,
    }
  }

  const parts = []
  if (twins.inn.length > 0) parts.push(`ИНН ${typedInn} уже указан у другой карточки:\n${describeList(twins.inn)}`)
  const other = [...twins.name, ...twins.core]
  if (other.length > 0) {
    parts.push(`Похожее название уже есть в реестре:\n${describeList(other)}`)
    if (typedInn && twins.inn.length === 0 && other.some((cp) => !cleanInn(cp.inn))) {
      parts.push('Если это та же компания, нажмите «Отмена» и впишите ИНН в её карточку.')
    }
  }
  if (parts.length === 0) return null
  return { ask: `${parts.join('\n\n')}\n\n${before ? 'Всё равно сохранить?' : 'Это другая компания? Добавить новую запись?'}` }
}

// Импорт из Excel идёт без вопросов: уже заведённую компанию пропускаем с причиной. Та же — если совпал ИНН либо совпало
// название, а ИНН у одной из двух не указан.
export function importTwin(list, typed) {
  const twins = findCounterpartyTwins(list, typed)
  if (twins.inn.length > 0) return { twin: twins.inn[0], reason: `ИНН ${cleanInn(typed.inn)} уже есть у ${describeTwin(twins.inn[0])}` }
  const same = twins.name.find((cp) => !cleanInn(typed.inn) || !cleanInn(cp.inn))
  return same ? { twin: same, reason: `уже есть в реестре: ${describeTwin(same)}` } : null
}
