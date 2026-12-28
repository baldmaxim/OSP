// Прежние названия контрагентов. 25.12.2026 карточки переименованы в официальные названия («Высотник» → «ИП …»), а прежнее
// осталось в примечании строкой «Прежнее наименование: …». Реестр контрагентов ищет и по примечаниям, а окна выбора
// (заявки ДП/ДС, договоры, участники тендера) — только по названию и ИНН: без этого поиска карточку сочли бы пропавшей и
// завели бы вторую.
import { searchKey } from './counterpartySearch.js'

export const FORMER_NAME_MARK = 'Прежнее наименование:'

// Прежние названия из примечания, по строкам.
export function formerNames(notes) {
  return String(notes ?? '').split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(FORMER_NAME_MARK))
    .map((line) => line.slice(FORMER_NAME_MARK.length).trim())
    .filter(Boolean)
}

// Строки { id, notes } → Map(id → [{ name, key }]).
export function formerNamesIndex(rows) {
  const index = new Map()
  for (const row of rows || []) {
    const names = formerNames(row.notes).map((name) => ({ name, key: searchKey(name) })).filter((n) => n.key)
    if (names.length) index.set(row.id, names)
  }
  return index
}

// Слова запроса ключами: кавычки, дефисы и пробелы не важны («су-90» находит и «СУ - 90»).
function queryKeys(query) {
  const words = String(query ?? '').trim().split(/\s+/).map(searchKey).filter(Boolean)
  return { whole: words.join(''), words }
}
const fits = (key, { whole, words }) => key.includes(whole) || words.every((w) => key.includes(w))

// Прежнее название карточки, подходящее под запрос, — чтобы показать, почему она нашлась; иначе null.
export function formerNameFor(index, id, query) {
  const names = index?.get(id)
  if (!names) return null
  const q = queryKeys(query)
  return q.whole ? names.find((n) => fits(n.key, q))?.name ?? null : null
}

// Подходит ли карточка под запрос: название, ИНН или прежнее название.
export function counterpartyFits(cp, query, index = null) {
  const q = queryKeys(query)
  if (!q.whole) return false
  return fits(searchKey(cp?.name), q) || String(cp?.inn ?? '').replace(/\s/g, '').includes(q.whole) || formerNameFor(index, cp?.id, query) != null
}
