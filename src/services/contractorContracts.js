// Раздел «Договоры» кабинета подрядчика: чтение договоров, ПСДЦ и списка файлов. Только чтение — ни записей, ни db.rpc:
// из services/psdc берутся функции, помеченные в шлюзе как read (exportPsdc пишет журнал и здесь не нужен).
// Память, «Повторить» и очередь запросов — в pages/contractor-contracts/model/data.js.
import { db } from '../api'
import { chunkList } from '../utils/inChunks'
import { fetchAllRows } from '../utils/fetchAllRows'
import { counterpartyContractRoots } from './counterpartyContracts'
import { comparePsdc, getPsdc, getPsdcRows } from './psdc'

const DOC_FIELDS = 'id, display_id, record_type, parent_contract_id, root_contract_id, status, deleted_at, contract_number, '
  + 'contract_date, contract_amount, psdc_total, currency, work_name, object_id, vat_rate, amount_includes_vat, changed_fields, '
  + 'work_start_date, work_end_date, tender_id, psdc_applied_id, objects(id, name, address)'

// В адрес уходят два списка id (id.in и root_contract_id.in) — порция меньше обычной.
const ROOT_CHUNK = 50

// Инженер тендера каждого корневого договора. Сбой раздел не роняет: в шапке будет «—».
async function loadEngineers(tenderIds) {
  const engineers = new Map()
  try {
    const parts = await Promise.all(chunkList(tenderIds).map(async (ids) => {
      const { data, error } = await db.from('tenders').select('id, responsible:contacts!responsible_contact_id(full_name, phone)').in('id', ids)
      if (error) throw error
      return data || []
    }))
    for (const t of parts.flat()) {
      if (t.responsible?.full_name) engineers.set(t.id, { name: t.responsible.full_name, phone: t.responsible.phone || '' })
    }
  } catch (error) {
    console.warn('Договоры: ответственные не прочитаны', error)
  }
  return engineers
}

// → { docs: строки contracts (договоры организации и все их ДС), engineers: Map(tender_id → { name, phone }) }
export async function loadContracts(cpId) {
  const roots = await counterpartyContractRoots(cpId)
  const parts = await Promise.all(chunkList(roots, ROOT_CHUNK).map((ids) => {
    const list = ids.join(',')
    return fetchAllRows((from, to) => db
      .from('contracts')
      .select(DOC_FIELDS)
      .or(`id.in.(${list}),root_contract_id.in.(${list})`)
      .is('deleted_at', null)
      .order('id', { ascending: true })
      .range(from, to))
  }))
  const docs = [...new Map(parts.flat().map((row) => [row.id, row])).values()]
  const rootIds = new Set(roots)
  const tenderIds = [...new Set(docs.filter((d) => rootIds.has(d.id) && d.tender_id).map((d) => d.tender_id))]
  return { docs, engineers: await loadEngineers(tenderIds) }
}

// → { total, vatRate, vatIncluded, rows: ответ psdc_get_rows, changes: ответ psdc_compare | null }.
// compare — читать ли отметки изменений; без их ответа отметок нет, ошибкой это не считается.
export async function loadPdc(psdcId, compare) {
  const [psdc, rows, changes] = await Promise.all([
    getPsdc(psdcId),
    getPsdcRows(psdcId),
    compare ? comparePsdc(psdcId).catch((error) => { console.warn('Договоры: изменения ПСДЦ не прочитаны', error); return null }) : null,
  ])
  return { total: psdc.total, vatRate: psdc.vat_rate, vatIncluded: psdc.vat_included, rows, changes }
}

// Файлы договора и его ДС — те же, что «Документы договора» в карточке: без шаблона согласования, новые сверху.
// → [{ id, ownerId, fileName, s3Key, createdAt }]
export async function loadContractFiles(docIds) {
  const parts = await Promise.all(chunkList(docIds).map((ids) => fetchAllRows((from, to) => db
    .from('s3_documents')
    .select('id, owner_id, file_name, s3_key, doc_category, created_at')
    .eq('owner_type', 'contract')
    .in('owner_id', ids)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .range(from, to))))
  return parts.flat()
    .filter((f) => f.doc_category !== 'negotiation_template')
    .map((f) => ({ id: f.id, ownerId: f.owner_id, fileName: f.file_name, s3Key: f.s3_key, createdAt: f.created_at }))
}
