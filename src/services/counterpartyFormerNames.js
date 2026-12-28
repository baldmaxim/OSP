import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { FORMER_NAME_MARK, formerNamesIndex } from '../utils/counterpartyFormerNames'

// Прежние названия — отдельным запросом: примечания нужны только у переименованных карточек, а не у всего списка.
export async function fetchFormerNames() {
  return formerNamesIndex(await fetchAllRows((from, to) => db
    .from('counterparties')
    .select('id, notes')
    .ilike('notes', `%${FORMER_NAME_MARK}%`)
    .is('deleted_at', null)
    .order('id', { ascending: true })
    .range(from, to)))
}
