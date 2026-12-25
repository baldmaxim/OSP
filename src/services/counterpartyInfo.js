// Данные окна контрагента (components/counterparty/CounterpartyInfoModal.jsx): одна запись и её аффилированные.
//
// Окно читает только то, что ему разрешено ролью (utils/counterpartyInfoAccess.js): контакты — встраиванием в тот же запрос
// только при праве на counterparty_contacts, аффилированные — отдельным запросом только при праве на counterparty_relations.
// Запись — не из общего списка контрагентов (он на тысячу строк), а по id.
import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import { buildRelationGroups, groupMatesOf } from '../utils/counterpartyGroups'

const CONTACTS_EMBED = 'counterparty_contacts (id, full_name, position, phone, email)'
// В адрес уходят два списка id (counterparty_id.in и related_counterparty_id.in) — порция меньше обычной.
const FRONTIER_CHUNK = 40
// Группа аффилированных — единицы компаний; глубину обхода ограничиваем на случай цикла или ошибки в данных.
const MAX_DEPTH = 8

// Контрагент по id со всеми колонками (признак «колонки НДС есть» читается по записи) → запись или null (нет такой или не видна).
// contacts: false — контакты не запрашиваются и в записи пусты, даже если встраивание вернулось бы само.
export async function loadCounterpartyInfo(id, { contacts = false } = {}) {
  const { data, error } = await db
    .from('counterparties')
    .select(contacts ? `*, ${CONTACTS_EMBED}` : '*')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return { ...data, counterparty_contacts: contacts ? (data.counterparty_contacts || []) : [] }
}

// Названия и ИНН всех неудалённых контрагентов — есть ли в портале учреждённое юрлицо («Контур.Фокус»). Постранично:
// на первой тысяче строк ответ «нет» был бы ложным. Сбой — исключение.
export function loadCounterpartyNames() {
  return fetchAllRows((from, to) => db
    .from('counterparties')
    .select('id, name, inn')
    .is('deleted_at', null)
    .order('id', { ascending: true })
    .range(from, to))
}

// Аффилированные компании — вся группа (counterparty_relations читается группами, utils/counterpartyGroups.js), без самого
// контрагента, по названию. Группу собираем обходом: пары контрагента, затем пары найденных, пока появляются новые.
export async function loadCounterpartyAffiliates(id) {
  const pairs = []
  const seen = new Set([id])
  let frontier = [id]
  for (let depth = 0; frontier.length > 0 && depth < MAX_DEPTH; depth += 1) {
    const next = new Set()
    for (const part of chunkList(frontier, FRONTIER_CHUNK)) {
      const list = part.join(',')
      const rows = await fetchAllRows((from, to) => db
        .from('counterparty_relations')
        .select('id, counterparty_id, related_counterparty_id')
        .or(`counterparty_id.in.(${list}),related_counterparty_id.in.(${list})`)
        .order('id', { ascending: true })
        .range(from, to))
      for (const row of rows) {
        pairs.push(row)
        for (const other of [row.counterparty_id, row.related_counterparty_id]) {
          if (other && !seen.has(other)) { seen.add(other); next.add(other) }
        }
      }
    }
    frontier = [...next]
  }
  const mateIds = groupMatesOf(buildRelationGroups(pairs), id)
  if (mateIds.length === 0) return []
  const mates = []
  for (const part of chunkList(mateIds)) {
    const { data, error } = await db.from('counterparties').select('id, name, inn, status, deleted_at').in('id', part)
    if (error) throw error
    mates.push(...(data || []))
  }
  return mates.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru') || String(a.id).localeCompare(String(b.id)))
}
