// Номера договоров подряда на стенде: подменяет src/api/contractNumbers.js (tests/tender/lib/stand.mjs). Клиент — настоящий, «сервер» —
// fetch ниже: маршрут /api/contract-numbers/next и проверка при записи, сокращённо по server/osp-api/src/lib/contractNumbers.js.
//   ?contractNumbering=server — своя база: номера ведёт сервер (коды и счётчик — seed.js, как при contractNumbering=1);
//   иначе — прежний портал: serverNumbering() = false, номер считает страница.
// Состояние и журнал — window.__contractNumbers: calls (запросы номера), next — очередь ответов вне очереди ({ status, body, wait }).
import { createContractNumbersClient } from '../../../src/api/contractNumbersClient'
import { fullNumberKey, holdsNumber, nextFreeNumber, parseContractNumber } from '../../../src/utils/contractNumbering.js'

const params = new URLSearchParams(window.location.search)
const ON = params.get('contractNumbering') === 'server'
const api = window.__contractNumbers = { calls: [], next: [] }
const fdb = window.__fakeDb
const admin = (params.get('asRole') || 'admin') === 'admin'
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

// Документ реестра, который останется у заявки, ставшей заключением: ДС, с которым не работали, база уносит в «Удалённые».
const staysLinked = (id) => (fdb.contracts || []).some((c) => c.doc_check_request_id === id
  && (c.record_type === 'dp' || c.status !== 'new_request' || /^(conclude_|dp_conclusion)/.test(fdb.doc_check_requests.find((r) => r.id === id)?.doc_type)))
const holder = (key, self) => (fdb.contracts || []).find((c) => c.id !== self && c.record_type === 'dp'
  && fullNumberKey(c.contract_number) === key && holdsNumber(key, !!c.deleted_at))
function nextOf(objectId) {
  const object = fdb.objects.find((o) => o.id === objectId)
  if (!object) return { number: null, reason: 'no_object' }
  const next = nextFreeNumber(object, fdb.contract_number_counters, (key) => !!holder(key))
  if (!next) return { number: null, reason: 'no_code' }
  return next.number ? { number: next.number, code: next.code, year: next.year } : { number: null, reason: 'exhausted' }
}

const contractNumbersClient = createContractNumbersClient({
  fetchImpl: async (url) => {
    const query = new URL(url, window.location.origin).searchParams
    api.calls.push(Object.fromEntries(query))
    const queued = api.next.shift()
    if (queued?.wait) await queued.wait
    if (queued?.status) return json(queued.status, queued.body)
    const request = query.get('request_id')
    if (request && staysLinked(request)) return json(200, { number: null, reason: 'has_contract' })
    return json(200, nextOf(query.get('object_id')))
  },
})

// Проверка перед записью: занятый номер — отказ с ID договора; в заявке на заключение не администратору — только следующий.
function guard(q) {
  const contracts = q.table === 'contracts'
  const field = contracts ? 'contract_number' : 'doc_number'
  const id = q.op === 'update' ? q.filters.find((f) => f.col === 'id')?.val : null
  const old = id ? fdb[q.table].find((r) => r.id === id) : null
  for (const r of q.op === 'insert' ? q.payload : [q.patch]) {
    const row = { ...old, ...r }
    if (contracts ? (row.record_type || 'dp') !== 'dp' : row.doc_type !== 'conclude_dp') continue
    const key = fullNumberKey(row[field])
    const same = old && key === fullNumberKey(old[field]) && (contracts || old.doc_type === 'conclude_dp')
    // Договор по заявке уже есть — смена типа номера ей не присваивает.
    const inRegistry = old && !contracts && !(field in r) && staysLinked(id)
    if (!key || same || inRegistry) continue
    if (!contracts && !admin) {
      const fresh = nextOf(row.object_id).number
      if (fresh !== row[field]) return { code: 'OSP_NUMBER_STALE', message: `Номер «${row[field]}» уже не следующий: теперь это ${fresh}`, details: fresh }
    }
    const taken = holder(key, contracts ? id : null)
    if (taken) {
      return { code: '23505', details: 'contract_number_taken',
        message: `Номер «${String(row[field]).trim()}» уже есть у договора ID ${taken.display_id}${taken.deleted_at ? ' (в «Удалённых»)' : ''}. Номера договоров не повторяются` }
    }
  }
  return null
}

if (ON) {
  const prevHold = window.__fakeHold
  window.__fakeHold = (q) => {
    if ((q.table === 'contracts' || q.table === 'doc_check_requests') && (q.op === 'insert' || q.op === 'update')) {
      const error = guard(q)
      if (error) return { error }
    }
    return prevHold?.(q) || {}
  }
  // Заявка на заключение подана — база создаёт договор реестра с её номером, счётчик поднимается.
  const prevAfter = window.__fakeAfter?.doc_check_requests
  window.__fakeAfter = { ...(window.__fakeAfter || {}), doc_check_requests: (op, row, old) => {
    prevAfter?.(op, row, old)
    if (op !== 'insert' || row.doc_type !== 'conclude_dp') return
    const contract = { id: `ctr-of-${row.id}`, display_id: 9000 + fdb.contracts.length, record_type: 'dp', status: 'new_request', deleted_at: null,
      object_id: row.object_id, counterparty_id: row.counterparty_id, contract_number: row.doc_number, doc_check_request_id: row.id }
    fdb.contracts.push(contract)
    window.__fakeTouch?.('contracts')
    const p = parseContractNumber(row.doc_number)
    const counter = p && fdb.contract_number_counters.find((c) => c.code_key === p.codeKey && c.year === p.year)
    if (counter) counter.last_number = Math.max(counter.last_number, p.seq)
  } }
}

export const contractNumbers = contractNumbersClient
export const serverNumbering = () => ON
