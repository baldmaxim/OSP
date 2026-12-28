// Договоры и ДС контрагента для вкладки «Общая информация» его карточки.
//
// Контрагент — сторона договора: основной контрагент (contracts.counterparty_id) или одна из сторон
// (contract_counterparties). Кроме того, договор можно прикрепить к контрагенту вручную
// (counterparty_contract_links, миграция 20261031): стороны договора это не меняет, реестр договоров и
// кабинет подрядчика привязку не видят. ДС берутся всем деревом договора: сторону ДС не переназначает.
//
// Права — в базе: читает сотрудник, прикрепляет и открепляет право правки «Контрагентов».
import { db } from '../api'
import { chunkList } from '../utils/inChunks'
import { fetchAllRows, fetchAllRowsParallel } from '../utils/fetchAllRows'
import { DOC_TYPE } from '../utils/contractAmendments'
import { concludedContractsByCounterparty } from '../utils/counterpartyDocs'
import { contractDivisionsByCounterparty } from '../utils/workTypeDivisions'

export const CONTRACT_LINKS_TABLE = 'counterparty_contract_links'

const DOC_FIELDS = 'id, display_id, record_type, parent_contract_id, root_contract_id, status, deleted_at, '
  + 'contract_number, contract_date, contract_amount, psdc_total, currency, work_name, object_id, objects(name)'

// В адрес уходят два списка id (id.in и root_contract_id.in) — порция меньше обычной.
const ROOT_CHUNK = 50

export function isMissingLinksTable(err) {
  const msg = String(err?.message || '')
  return err?.code === '42P01' || err?.code === 'PGRST205'
    || (msg.includes(CONTRACT_LINKS_TABLE) && (msg.includes('does not exist') || msg.includes('schema cache')))
}

// Привязки контрагента; таблицы ещё нет — null (раздел работает как до миграции, без «Прикрепить»).
async function loadLinks(counterpartyId) {
  const { data, error } = await db
    .from(CONTRACT_LINKS_TABLE)
    .select('contract_id, created_by, created_at')
    .eq('counterparty_id', counterpartyId)
  if (error) {
    if (isMissingLinksTable(error)) return null
    throw error
  }
  return data || []
}

// Договоры, где контрагент — сторона (основная или одна из нескольких), → id корней их деревьев. Ручные привязки сюда не входят.
export async function counterpartyContractRoots(counterpartyId) {
  const [direct, parties] = await Promise.all([
    db.from('contracts').select('id, root_contract_id').eq('counterparty_id', counterpartyId).is('deleted_at', null),
    db.from('contract_counterparties').select('contracts(id, root_contract_id, deleted_at)').eq('counterparty_id', counterpartyId),
  ])
  if (direct.error) throw direct.error
  if (parties.error) throw parties.error
  const roots = new Set()
  for (const d of direct.data || []) roots.add(d.root_contract_id || d.id)
  for (const p of parties.data || []) {
    const c = p.contracts
    if (c && !c.deleted_at) roots.add(c.root_contract_id || c.id)
  }
  return [...roots]
}

// → { docs, manual, linksSupported }: docs — договоры и ДС плоским списком; manual — Map(id договора →
// привязка { created_by, created_at }) для договоров, которые в разделе только благодаря ручной привязке
// (договор, где контрагент и так сторона, пометки не получает и открепить его нельзя).
// links: false — привязки не читаются вовсе (окно контрагента у роли без «Контрагентов»: таблицу привязок шлюз ей не отдаёт):
// договоры только по сторонам, linksSupported — false.
export async function loadCounterpartyDocs(counterpartyId, { links: readLinks = true } = {}) {
  const [sideRoots, links] = await Promise.all([
    counterpartyContractRoots(counterpartyId),
    readLinks ? loadLinks(counterpartyId) : Promise.resolve(null),
  ])
  const sides = new Set(sideRoots)
  // Прикрепляется договор (выбор предлагает только договоры, не ДС) — его id и есть корень дерева.
  const manual = new Map()
  for (const l of links || []) if (!sides.has(l.contract_id)) manual.set(l.contract_id, l)

  const roots = [...sides, ...manual.keys()]
  if (roots.length === 0) return { docs: [], manual, linksSupported: links !== null }
  const parts = await Promise.all(chunkList(roots, ROOT_CHUNK).map(async (ids) => {
    const list = ids.join(',')
    const { data, error } = await db
      .from('contracts')
      .select(DOC_FIELDS)
      .or(`id.in.(${list}),root_contract_id.in.(${list})`)
      .is('deleted_at', null)
    if (error) throw error
    return data || []
  }))
  const byId = new Map()
  for (const row of parts.flat()) byId.set(row.id, row)
  return { docs: [...byId.values()], manual, linksSupported: links !== null }
}

// Договоры реестра для выбора «Прикрепить договор» — только договоры (ДС придут деревом), без удалённых.
// Список общий для всех карточек: договоров сотни, а искать по номеру, предмету, объекту и контрагенту
// удобнее в памяти, чем собирать or(ilike…) в адресе. Через 2 минуты перечитывается — договор, заведённый
// в соседней вкладке, найдётся без перезагрузки страницы.
const CHOICE_FIELDS = 'id, display_id, contract_number, contract_date, work_name, objects(name), counterparties(name)'
const CHOICES_TTL_MS = 2 * 60 * 1000
let choices = null // { at, promise }

export function loadContractChoices() {
  if (choices && Date.now() - choices.at < CHOICES_TTL_MS) return choices.promise
  const promise = fetchAllRowsParallel((from, to, withCount) => db
    .from('contracts')
    .select(CHOICE_FIELDS, withCount ? { count: 'exact' } : undefined)
    .eq('record_type', DOC_TYPE.CONTRACT)
    .is('deleted_at', null)
    .order('display_id', { ascending: false })
    .order('id', { ascending: true })
    .range(from, to))
  choices = { at: Date.now(), promise }
  promise.catch(() => { if (choices?.promise === promise) choices = null })
  return promise
}

export async function attachContract(counterpartyId, contractId) {
  const { error } = await db.from(CONTRACT_LINKS_TABLE).insert([{ counterparty_id: counterpartyId, contract_id: contractId }])
  // Уже прикреплён (вторая вкладка, двойной клик) — цель достигнута.
  if (error && error.code !== '23505') throw error
}

export async function detachContract(counterpartyId, contractId) {
  const { error } = await db.from(CONTRACT_LINKS_TABLE).delete()
    .eq('counterparty_id', counterpartyId)
    .eq('contract_id', contractId)
  if (error) throw error
}

// Договоры всех контрагентов для их реестра → { counts, divisions }. counts — Map(id контрагента → число заключённых):
// галочка «Договор» и фильтр «С договором». divisions — Map(id контрагента → подразделения его договоров): дополняют
// подразделения видов работ. Договоров тысячи, поэтому только нужные колонки; без таблицы привязок — без них; без колонки
// contracts.division (миграция 20261112) — без подразделений.
export async function loadCounterpartyContractSummary() {
  const all = (table, cols, filter = (q) => q) => fetchAllRowsParallel((from, to, withCount) => filter(db
    .from(table)
    .select(cols, withCount ? { count: 'exact' } : undefined))
    .order('id', { ascending: true })
    .range(from, to))
  const CONTRACT_COLS = 'id, counterparty_id, record_type, status, signed_date, deleted_at'
  const onlyContracts = (q) => q.eq('record_type', DOC_TYPE.CONTRACT).is('deleted_at', null)
  const [contracts, parties, links] = await Promise.all([
    all('contracts', `${CONTRACT_COLS}, division`, onlyContracts).catch((err) => {
      if (isMissingColumn(err)) return all('contracts', CONTRACT_COLS, onlyContracts)
      throw err
    }),
    all('contract_counterparties', 'id, contract_id, counterparty_id'),
    all(CONTRACT_LINKS_TABLE, 'id, contract_id, counterparty_id').catch((err) => {
      if (isMissingLinksTable(err)) return []
      throw err
    }),
  ])
  return {
    counts: concludedContractsByCounterparty(contracts, parties, links),
    divisions: contractDivisionsByCounterparty(contracts, parties, links),
  }
}

// У каких организаций есть действующая учётка кабинета подрядчика (миграция 20261225) → Map(id контрагента → число учёток):
// отметка «Регистрация» и фильтр «С регистрацией». Сотруднику строки user_roles закрыты, поэтому функция: ни почты, ни ФИО.
export async function loadCounterpartySiteAccounts() {
  const rows = await fetchAllRows((from, to) => db
    .rpc('counterparty_site_accounts')
    .order('counterparty_id', { ascending: true })
    .range(from, to))
  return new Map(rows.map((r) => [r.counterparty_id, r.accounts]))
}

// Заявки на ДС контрагента для «Общей информации» карточки (миграция 20261109): по его договорам — какие
// отработаны, какие занесены в ДС. → { requests, docs: Map(id → договор / ДС), linked }; linked=false — колонок
// договора в базе ещё нет (заявки без группировки по договору). Без постоянного «№» (20261106) — без номера.
// Суммы ВОР (20270104) — в сумме заявки (requestTotals); колонок нет — следующий вариант.
const DC_REQUEST_FIELDS = [
  'id, request_number, ds_number, works_description, status, amount_before, amount_after, vor_amount_before, vor_amount_after, created_at, object_id, objects(name), contract_id, amendment_id',
  'id, request_number, ds_number, works_description, status, amount_before, amount_after, created_at, object_id, objects(name), contract_id, amendment_id',
  'id, request_number, ds_number, works_description, status, amount_before, amount_after, created_at, object_id, objects(name)',
  'id, ds_number, works_description, status, amount_before, amount_after, created_at, object_id, objects(name)',
]
const isMissingColumn = (err) => err?.code === '42703' || err?.code === 'PGRST204'
  || /column .* does not exist|could not find .* column/i.test(String(err?.message || ''))

export async function loadCounterpartyDcRequests(counterpartyId) {
  let rows = null
  let linked = false
  for (const [i, fields] of DC_REQUEST_FIELDS.entries()) {
    const { data, error } = await db
      .from('dc_requests')
      .select(fields)
      .eq('counterparty_id', counterpartyId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
    if (!error) { rows = data || []; linked = i <= 1; break }
    if (!isMissingColumn(error) || i === DC_REQUEST_FIELDS.length - 1) throw error
  }
  const ids = [...new Set(rows.flatMap(r => [r.contract_id, r.amendment_id]).filter(Boolean))]
  const docs = new Map()
  for (const part of chunkList(ids, 100)) {
    const { data, error } = await db
      .from('contracts')
      .select(DOC_FIELDS)
      .in('id', part)
    if (error) throw error
    for (const d of data || []) docs.set(d.id, d)
  }
  return { requests: rows, docs, linked }
}
