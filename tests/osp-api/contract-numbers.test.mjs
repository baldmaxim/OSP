// Номера договоров подряда на сервере (решение владельца 30.12.2026): server/osp-api/src/lib/contractNumbers.js, маршрут
// GET /api/contract-numbers/next и проверка в шлюзе /api/db. База и PostgREST здесь — подделки в памяти; те же запросы на настоящей
// базе — tests/tender/contract-number-server-db.test.mjs.
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECRET, userToken, projectKey } from './lib/tokens.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'jose')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const SUPABASE_URL = 'https://testproject.supabase.co'

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ZIL = id(901), PRIME = id(902), NO_CODE = id(903)
const STAFF = id(1), ADMIN = id(2), SCOPED = id(3), SUBMITTER = id(4), VIEWER = id(5)
const NOW = () => new Date('2026-12-30T09:00:00Z')

const can = (...rights) => (section, kind) => rights.includes(`${section}:${kind}`)
const RIGHTS = {
  [STAFF]: { admin: false, employee: true, can: can('contracts:view', 'contracts:edit', 'doc_check_requests:edit', 'doc_check_requests:view') },
  [ADMIN]: { admin: true, employee: true, can: () => true },
  [SCOPED]: { admin: false, employee: true, can: can('contracts:view', 'contracts:edit') },
  [SUBMITTER]: { admin: false, employee: true, can: can('doc_check_requests_create:edit') },
  [VIEWER]: { admin: false, employee: true, can: can('contracts:view') },
}

// База в памяти: договоры, заявки, объекты, счётчики. Запросы модуля узнаются по таблице.
function fakeDb() {
  const state = {
    objects: [{ id: ZIL, name: 'ЗИЛ', contract_code: 'ЗИЛ' }, { id: PRIME, name: 'Прайм', contract_code: 'ПР' }, { id: NO_CODE, name: 'Без кода', contract_code: null }],
    counters: [{ code_key: 'ЗИЛ', year: 2026, last_number: 11 }],
    contracts: [], requests: [], scope: { [SCOPED]: [PRIME] }, fail: false, reads: 0,
  }
  const run = (who) => async (sql, params = []) => {
    if (state.fail) throw Object.assign(new Error('нет связи'), { code: 'OSP_UNAVAILABLE' })
    if (sql.includes('osp_object_scope')) return { rows: [{ ids: state.scope[who?.userId] ?? null }] }
    if (sql.includes('from public.objects')) return { rows: state.objects.filter((o) => o.id === params[0]) }
    if (sql.includes('contract_number_counters')) return { rows: state.counters.filter((c) => c.code_key === params[0] && c.year === params[1]) }
    if (sql.includes('union all')) {
      return { rows: [
        ...state.contracts.filter((c) => (c.record_type ?? 'dp') === 'dp' && c.contract_number)
          .map((c) => ({ id: c.id, request_id: null, shown: String(c.display_id), object_id: c.object_id, number: c.contract_number, deleted: Boolean(c.deleted_at) })),
        ...state.requests.filter((r) => r.doc_type === 'conclude_dp' && !r.deleted_at && r.doc_number && !state.contracts.some((c) => c.doc_check_request_id === r.id))
          .map((r) => ({ id: null, request_id: r.id, shown: String(r.request_number), object_id: r.object_id, number: r.doc_number, deleted: false })),
      ] }
    }
    if (/from public\.contracts where id/.test(sql)) {
      return { rows: state.contracts.filter((c) => c.id === params[0])
        .map((c) => ({ id: c.id, object_id: c.object_id, number: c.contract_number, type: c.record_type ?? 'dp', deleted: Boolean(c.deleted_at), contract_id: null })) }
    }
    if (sql.includes('from public.doc_check_requests r left join')) {
      return { rows: state.requests.filter((r) => r.id === params[0]).map((r) => {
        const c = state.contracts.find((x) => x.doc_check_request_id === r.id)
        return { id: r.id, object_id: r.object_id, number: r.doc_number, type: r.doc_type, deleted: Boolean(r.deleted_at), contract_id: c?.id ?? null,
          contract_number: c?.contract_number ?? null, contract_type: c ? c.record_type ?? 'dp' : null, contract_status: c ? c.status ?? 'new_request' : null,
          contract_back: Boolean(c && (c.record_type ?? 'dp') === 'dp' && c.deleted_at && c.goneWithRequest) }
      }) }
    }
    throw new Error(`неизвестный запрос: ${sql.slice(0, 80)}`)
  }
  const read = async (who, fn) => { state.reads += 1; return fn({ query: run(who), mark: async () => {} }) }
  return { state, read, write: () => { throw new Error('модуль номеров в базу не пишет') } }
}

describe('osp-api: номера договоров — модуль', { skip }, () => {
  let createContractNumbers, createNumberLocks
  let db, numbers
  before(async () => { ({ createContractNumbers, createNumberLocks } = await import(path.join(SERVER, 'src', 'lib', 'contractNumbers.js'))) })
  beforeEach(() => { db = fakeDb(); numbers = createContractNumbers({ db, now: NOW, waitMs: 60 }) })

  const who = (userId) => ({ userId, email: '' })
  const guard = (user, name, method, body, query = '') => numbers.guard({ who: who(user), rights: RIGHTS[user], name, method,
    params: new URLSearchParams(query), body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), contentType: 'application/json' })
  const add = (over) => { const n = db.state.contracts.length + 1; const c = { id: id(100 + n), display_id: 500 + n, object_id: ZIL, ...over }; db.state.contracts.push(c); return c }
  const refused = (r) => r?.refusal && [r.refusal.status, r.refusal.body.code]
  const passes = (r) => { assert.equal(refused(r), undefined, JSON.stringify(r?.refusal)); r?.release?.() }

  it('следующий номер: счётчик + 1, занятые пропускаются; нет счётчика — 001; нет кода, нет объекта, чужой объект — причина', async () => {
    const next = (user, objectId) => numbers.next({ who: who(user), objectId })
    assert.deepEqual(await next(STAFF, ZIL), { number: 'ЗИЛ-ДП-26-012', code: 'ЗИЛ', year: 2026 })
    add({ contract_number: 'ЗИЛ-ДП-26-012' })
    add({ contract_number: 'зил - дп - 26 - 13', deleted_at: '2026-12-01' })
    db.state.requests.push({ id: id(700), request_number: 41, doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-014' })
    assert.equal((await next(STAFF, ZIL)).number, 'ЗИЛ-ДП-26-015', 'договор, удалённый договор и заявка без договора номер держат')
    assert.equal((await next(STAFF, PRIME)).number, 'ПР-ДП-26-001')
    assert.deepEqual(await next(STAFF, NO_CODE), { number: null, reason: 'no_code' })
    assert.deepEqual(await next(STAFF, id(999)), { number: null, reason: 'no_object' })
    assert.deepEqual(await next(SCOPED, ZIL), { number: null, reason: 'no_object' }, 'объект вне охвата — как несуществующий')
    assert.equal((await next(SCOPED, PRIME)).number, 'ПР-ДП-26-001')
    db.state.counters[0].last_number = 999_999
    assert.deepEqual(await next(STAFF, ZIL), { number: null, reason: 'exhausted' })
  })

  it('год номера — московский: 31 декабря 21:30 UTC — уже следующий', async () => {
    const late = createContractNumbers({ db, now: () => new Date('2026-12-31T21:30:00Z') })
    assert.equal((await late.next({ who: who(STAFF), objectId: ZIL })).number, 'ЗИЛ-ДП-27-001')
  })

  it('новый договор: занятый номер не записывается, в отказе — ID договора; другое написание того же номера — тоже повтор', async () => {
    add({ contract_number: 'ЗИЛ-ДП-26-007' })
    for (const spelling of ['ЗИЛ-ДП-26-007', ' зил - дп - 26 - 7 ', '№ ЗИЛ-ДП-26-0007']) {
      const r = await guard(STAFF, 'contracts', 'POST', { contract_number: spelling, object_id: ZIL })
      assert.deepEqual(refused(r), [409, '23505'], spelling)
      assert.match(r.refusal.body.message, /уже есть у договора ID 501\. Номера договоров не повторяются/)
      assert.equal(r.refusal.body.details, 'contract_number_taken')
    }
    passes(await guard(STAFF, 'contracts', 'POST', { contract_number: 'ЗИЛ-ДП-26-008', object_id: ZIL }))
    passes(await guard(STAFF, 'contracts', 'POST', { contract_number: 'СВОЙ-15/2', object_id: ZIL })) // свой номер — всем, кто правит реестр
  })

  it('удалённый договор: номер по схеме занят навсегда, прочий — свободен', async () => {
    add({ contract_number: 'ЗИЛ-ДП-26-007', deleted_at: '2026-12-01' })
    add({ contract_number: '15/2-П', deleted_at: '2026-12-01' })
    const r = await guard(STAFF, 'contracts', 'POST', { contract_number: 'ЗИЛ-ДП-26-007', object_id: ZIL })
    assert.match(r.refusal.body.message, /ID 501 \(в «Удалённых»\)/)
    passes(await guard(STAFF, 'contracts', 'POST', { contract_number: '15/2-П', object_id: ZIL }))
  })

  it('загрузка пачкой: повтор с реестром и повтор внутри пачки — отказ; ДС и строки без номера не мешают', async () => {
    add({ contract_number: '15/2-П' })
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'POST', [{ contract_number: 'А-1', object_id: ZIL }, { contract_number: '15/2-п', object_id: ZIL }])), [409, '23505'])
    const twice = await guard(STAFF, 'contracts', 'POST', [{ contract_number: 'А-1', object_id: ZIL }, { contract_number: 'а-1', object_id: PRIME }])
    assert.match(twice.refusal.body.message, /повторяется в самой загрузке/)
    assert.equal(await guard(STAFF, 'contracts', 'POST', [{ record_type: 'ds', contract_number: '15/2-П' }, { contract_number: null }, { contract_number: 'б/н' }]), null)
  })

  it('правка: прежний повтор не мешает остальным полям; смена номера и восстановление проверяются; без id=eq — отказ', async () => {
    const a = add({ contract_number: '15/2-П' })
    const b = add({ contract_number: '15/2-П' })
    const gone = add({ contract_number: '15/2-П', deleted_at: '2026-12-01' })
    const free = add({ contract_number: null })
    assert.equal(await guard(STAFF, 'contracts', 'PATCH', { work_name: 'x' }, `id=eq.${b.id}`), null)
    assert.equal(await guard(STAFF, 'contracts', 'PATCH', { contract_number: '15/2-П', work_name: 'x' }, `id=eq.${b.id}`), null, 'номер прежний')
    assert.equal(await guard(STAFF, 'contracts', 'PATCH', { contract_number: null }, `id=eq.${b.id}`), null, 'номер убирают')
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'PATCH', { contract_number: '15/2-П' }, `id=eq.${free.id}`)), [409, '23505'])
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'PATCH', { deleted_at: null }, `id=eq.${gone.id}`)), [409, '23505'], 'пока договор был удалён, номер заняли')
    assert.equal(await guard(STAFF, 'contracts', 'PATCH', { deleted_at: null }, `id=eq.${free.id}`), null)
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'PATCH', { contract_number: 'Н-1' }, `id=in.(${a.id},${b.id})`)), [400, 'PGRST102'])
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'PATCH', { contract_number: 'Н-1' })), [400, 'PGRST102'])
    assert.equal(await guard(STAFF, 'contracts', 'PATCH', { contract_number: 'Н-1' }, `id=eq.${id(998)}`), null, 'строки нет — ответит база')
  })

  it('заявка на заключение: не администратор — только следующий номер, администратор — любой свободный; прочие типы не проверяются', async () => {
    add({ contract_number: 'ЗИЛ-ДП-26-007' })
    const make = (user, doc_number, over = {}) => guard(user, 'doc_check_requests', 'POST', { doc_type: 'conclude_dp', object_id: ZIL, doc_number, ...over })
    passes(await make(SUBMITTER, 'ЗИЛ-ДП-26-012'))
    const stale = await make(SUBMITTER, 'ЗИЛ-ДП-26-011')
    assert.deepEqual(refused(stale), [409, 'OSP_NUMBER_STALE'])
    assert.equal(stale.refusal.body.details, 'ЗИЛ-ДП-26-012')
    assert.deepEqual(refused(await make(STAFF, 'СВОЙ-1')), [409, 'OSP_NUMBER_STALE'])
    assert.deepEqual(refused(await make(SUBMITTER, 'СВОЙ-1', { object_id: NO_CODE })), [403, '42501'])
    passes(await make(ADMIN, 'СВОЙ-1'))
    assert.deepEqual(refused(await make(ADMIN, 'ЗИЛ-ДП-26-007')), [409, '23505'])
    assert.equal(await make(SUBMITTER, null), null)
    assert.equal(await make(SUBMITTER, 'ЗИЛ-ДП-26-007', { doc_type: 'dp' }), null, 'проверка договора: номер — из документа')
  })

  it('правка заявки: прежний номер не мешает, чужой — отказ; номер своего договора своим и остаётся', async () => {
    db.state.requests.push({ id: id(700), request_number: 41, doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-005' },
      { id: id(701), request_number: 42, doc_type: 'conclude_dp', object_id: ZIL, doc_number: null }, { id: id(702), request_number: 43, doc_type: 'dp', object_id: ZIL, doc_number: '77' })
    const patch = (user, n, body) => guard(user, 'doc_check_requests', 'PATCH', body, `id=eq.${id(n)}`)
    assert.equal(await patch(STAFF, 700, { doc_number: 'ЗИЛ-ДП-26-005', notes: 'x' }), null)
    assert.equal(await patch(STAFF, 700, { status: 'in_progress' }), null)
    const taken = await patch(ADMIN, 701, { doc_number: 'ЗИЛ-ДП-26-005' })
    assert.match(taken.refusal.body.message, /уже стоит в заявке на заключение ID 41/)
    passes(await patch(STAFF, 701, { doc_number: 'ЗИЛ-ДП-26-012' }))
    assert.equal(await patch(STAFF, 702, { doc_number: '78' }), null)
    assert.deepEqual(refused(await patch(STAFF, 702, { doc_type: 'conclude_dp' })), [409, 'OSP_NUMBER_STALE'], 'стала заявкой на заключение — номер по её правилам')
    add({ contract_number: 'ЗИЛ-ДП-26-020', doc_check_request_id: id(701) })
    // Договор по заявке уже есть: номер живёт в реестре, в заявке его правит только администратор; смена типа номера не присваивает.
    passes(await patch(ADMIN, 701, { doc_number: 'ЗИЛ-ДП-26-020' }))
    assert.deepEqual(refused(await patch(STAFF, 701, { doc_number: 'ЗИЛ-ДП-26-012' })), [403, '42501'])
    assert.equal((await numbers.next({ who: who(STAFF), objectId: ZIL, requestId: id(701) })).reason, 'has_contract')
    assert.equal((await numbers.next({ who: who(STAFF), objectId: ZIL, requestId: id(700) })).number, 'ЗИЛ-ДП-26-012')
    add({ contract_number: '77', doc_check_request_id: id(702) })
    assert.equal(await patch(STAFF, 702, { doc_type: 'conclude_dp', doc_number: '77' }), null)
  })

  it('проверка ДС стала заключением: ДС, с которым не работали, уйдёт — номер по правилам новой заявки; документ остаётся — номер в реестре', async () => {
    const taken = 'ЗИЛ-ДП-26-005'
    db.state.requests.push({ id: id(700), request_number: 41, doc_type: 'check_ds', object_id: ZIL, doc_number: taken })
    add({ contract_number: taken })
    const ds = add({ record_type: 'ds_extra', contract_number: '4', doc_check_request_id: id(700) })
    const patch = (user, body) => guard(user, 'doc_check_requests', 'PATCH', { doc_type: 'conclude_dp', ...body }, `id=eq.${id(700)}`)
    const next = async () => { const r = await numbers.next({ who: who(STAFF), objectId: ZIL, requestId: id(700) }); return r.number || r.reason }
    assert.equal(await next(), 'ЗИЛ-ДП-26-012')
    assert.deepEqual(refused(await patch(STAFF, {})), [409, 'OSP_NUMBER_STALE'], 'с прежним номером заявки база создала бы повтор')
    assert.deepEqual(refused(await patch(ADMIN, {})), [409, '23505'])
    passes(await patch(STAFF, { doc_number: 'ЗИЛ-ДП-26-012' }))
    assert.equal(await patch(STAFF, { doc_number: null }), null)
    // С ДС уже работают либо заявка и была заключением — база документ не заменяет.
    ds.status = 'in_work'
    assert.equal(await next(), 'has_contract')
    assert.equal(await patch(STAFF, {}), null)
    assert.deepEqual(refused(await patch(STAFF, { doc_number: 'ЗИЛ-ДП-26-012' })), [403, '42501'])
    ds.status = 'new_request'
    db.state.requests[0].doc_type = 'conclude_sale'
    assert.equal(await next(), 'has_contract')
    assert.equal(await patch(STAFF, {}), null)
  })

  it('вместо номера в заявке на заключение — «б/н» или прочерк: не администратору нельзя', async () => {
    for (const text of ['б/н', '—', 'без номера']) {
      const body = { doc_type: 'conclude_dp', object_id: ZIL, doc_number: text }
      assert.deepEqual(refused(await guard(SUBMITTER, 'doc_check_requests', 'POST', body)), [409, 'OSP_NUMBER_STALE'], text)
      passes(await guard(ADMIN, 'doc_check_requests', 'POST', body))
    }
    assert.equal(await guard(SUBMITTER, 'doc_check_requests', 'POST', { doc_type: 'conclude_dp', object_id: ZIL, doc_number: '  ' }), null)
  })

  it('восстановление заявки: номер её договора за это время заняли — отказ; номер, который был следующим при подаче, — не помеха', async () => {
    const gone = { deleted_at: '2026-12-01' }
    db.state.requests.push({ id: id(700), request_number: 41, doc_type: 'dp', object_id: ZIL, doc_number: '15/2-П', ...gone },
      { id: id(701), request_number: 42, doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-005', ...gone },
      { id: id(702), request_number: 43, doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-006', ...gone })
    add({ contract_number: '15/2-П', doc_check_request_id: id(700), goneWithRequest: true, ...gone })
    const restore = (n) => guard(STAFF, 'doc_check_requests', 'PATCH', { deleted_at: null }, `id=eq.${id(n)}`)
    passes(await restore(700))
    add({ contract_number: '15/2-П' })
    assert.deepEqual(refused(await restore(700)), [409, '23505'])
    db.state.contracts[0].goneWithRequest = false
    assert.equal(await restore(700), null, 'договор убрали отдельно — с заявкой он не вернётся')
    passes(await restore(701))
    add({ contract_number: 'ЗИЛ-ДП-26-006' })
    assert.deepEqual(refused(await restore(702)), [409, '23505'], 'договора по заявке нет, его номер ушёл другому')
    // Договор по заявке цел (номер ему потом сменили) или убран отдельно: номер в заявке ни на что не влияет.
    db.state.requests.push({ id: id(703), request_number: 44, doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-006', ...gone })
    const own = add({ contract_number: 'ЗИЛ-ДП-26-009', doc_check_request_id: id(703), status: 'in_work' })
    assert.equal(await restore(703), null)
    own.deleted_at = '2026-12-02'
    assert.equal(await restore(703), null)
  })

  it('ID чужого договора не раскрывается: нет права на реестр или договор вне охвата', async () => {
    add({ contract_number: '15/2-П' })
    const scoped = await guard(SCOPED, 'contracts', 'POST', { contract_number: '15/2-П', object_id: PRIME })
    assert.equal(scoped.refusal.body.message, 'Номер «15/2-П» уже занят. Номера договоров не повторяются')
    passes(await guard(SCOPED, 'contracts', 'POST', { contract_number: '15/2-П', object_id: ZIL })) // чужой объект: про номер молчим, запись не пропустит база
    db.state.counters[0].last_number = 6
    add({ contract_number: 'ЗИЛ-ДП-26-007' })
    const r = await numbers.guard({ who: who(SUBMITTER), rights: { admin: true, can: () => false }, name: 'doc_check_requests', method: 'POST',
      params: new URLSearchParams(), body: Buffer.from(JSON.stringify({ doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-007' })), contentType: 'application/json' })
    assert.doesNotMatch(r.refusal.body.message, /ID/)
    // Номер стоит в заявке без договора: её ID — тем, кому видна доска заявок.
    db.state.requests.push({ id: id(700), request_number: 41, doc_type: 'conclude_dp', object_id: PRIME, doc_number: 'ПР-9' })
    const ask = async (user) => (await guard(user, 'contracts', 'POST', { contract_number: 'ПР-9', object_id: PRIME })).refusal.body.message
    assert.equal(await ask(SCOPED), 'Номер «ПР-9» уже занят. Номера договоров не повторяются')
    assert.match(await ask(STAFF), /уже стоит в заявке на заключение ID 41/)
  })

  it('«вставить или заменить» с номером, видом или восстановлением — отказ; без них и обычная загрузка — как были', async () => {
    add({ contract_number: '15/2-П' })
    const send = (name, body, prefer) => numbers.guard({ who: who(ADMIN), rights: RIGHTS[ADMIN], name, method: 'POST', params: new URLSearchParams('on_conflict=id'),
      body: Buffer.from(JSON.stringify(body)), contentType: 'application/json', prefer })
    const MERGE = 'return=minimal, resolution=merge-duplicates'
    for (const body of [{ id: id(101), contract_number: 'Н-1' }, [{ id: id(101), work_name: 'x' }, { id: id(102), deleted_at: null }], { id: id(101), record_type: 'dp' }]) {
      assert.deepEqual(refused(await send('contracts', body, MERGE)), [400, 'PGRST102'], JSON.stringify(body))
    }
    assert.deepEqual(refused(await send('doc_check_requests', { id: id(700), doc_type: 'conclude_dp' }, MERGE)), [400, 'PGRST102'])
    assert.equal(await send('contracts', { id: id(101), work_name: 'x' }, MERGE), null)
    assert.deepEqual(refused(await send('contracts', { contract_number: '15/2-П', object_id: ZIL }, 'return=minimal')), [409, '23505'])
  })

  it('не JSON, сбой базы — запись не выполняется; другие таблицы и методы модуль не трогает', async () => {
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'POST', 'contract_number\nА-1')), [400, 'PGRST102'])
    const csv = await numbers.guard({ who: who(STAFF), rights: RIGHTS[STAFF], name: 'contracts', method: 'POST', params: new URLSearchParams(), body: Buffer.from('[]'), contentType: 'text/csv' })
    assert.deepEqual(refused(csv), [400, 'PGRST102'])
    db.state.fail = true
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'POST', { contract_number: 'А-1', object_id: ZIL })), [503, 'OSP_UNAVAILABLE'])
    const reads = db.state.reads
    assert.equal(await guard(STAFF, 'contracts', 'DELETE', '', `id=eq.${id(1)}`), null)
    assert.equal(await guard(STAFF, 'objects', 'POST', { name: 'x' }), null)
    assert.equal(await guard(STAFF, 'contracts', 'POST', { work_name: 'без номера', object_id: ZIL }), null)
    assert.equal(db.state.reads, reads, 'без номера база не читается')
  })

  it('два одновременных сохранения: второе ждёт первое и видит его запись; не дождалось — 503, очередь не ломается', async () => {
    const body = { contract_number: 'ЗИЛ-ДП-26-012', object_id: ZIL }
    const first = await guard(STAFF, 'contracts', 'POST', body)
    const second = guard(STAFF, 'contracts', 'POST', { ...body, contract_number: 'зил-дп-26-12' })
    add({ contract_number: body.contract_number })
    first.release()
    assert.deepEqual(refused(await second), [409, '23505'])

    const hold = await guard(STAFF, 'contracts', 'POST', { contract_number: 'ЗИЛ-ДП-26-013', object_id: ZIL })
    passes(await guard(STAFF, 'contracts', 'POST', { contract_number: 'ПР-ДП-26-001', object_id: PRIME })) // другая серия не ждёт
    assert.deepEqual(refused(await guard(STAFF, 'contracts', 'POST', { contract_number: 'ЗИЛ-ДП-26-014', object_id: ZIL })), [503, 'OSP_UNAVAILABLE'])
    hold.release()
    passes(await guard(STAFF, 'contracts', 'POST', { contract_number: 'ЗИЛ-ДП-26-014', object_id: ZIL }))
  })

  it('очереди: порядок, встречные наборы имён, опоздавший не пускает следующего раньше держащего', async () => {
    const locks = createNumberLocks({ waitMs: 40 })
    const a = await locks.acquire(['А', 'Б'])
    const late = await locks.acquire(['Б'])
    assert.equal(late, null)
    let got = false
    const c = locks.acquire(['Б', 'А']).then((r) => { got = Boolean(r); return r })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(got, false, 'пока «А» держит первый, третий ждёт')
    a()
    ;(await c)()
    assert.equal(got, true)
    // Третий ждёт только «Б» — ровно ту очередь, из которой ушёл опоздавший.
    const hold = await locks.acquire(['Б'])
    assert.equal(await locks.acquire(['Б']), null)
    got = false
    const third = locks.acquire(['Б']).then((r) => { got = Boolean(r); return r })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(got, false, 'опоздавший ушёл, а «Б» держат по-прежнему')
    hold()
    ;(await third)()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(locks.size(), 0, 'пустые очереди не копятся')
  })
})

describe('osp-api: номера договоров — шлюз и маршрут', { skip }, () => {
  let app, upstream, seen, reply, db
  const ALLOW = { tables: Object.fromEntries(['contracts', 'doc_check_requests', 'objects'].map((t) => [t, { authenticated: ['delete', 'insert', 'select', 'update'] }])), rpc: {} }
  const token = (userId) => userToken(SUPABASE_URL, userId)
  const call = (method, url, userId, body, headers = {}) => app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(userId ? { authorization: `Bearer ${token(userId)}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } })

  before(async () => {
    const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    seen = []
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', async () => {
        const r = { method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') }
        // Статус учётки для маршрутов сотрудника: все здесь — одобренные сотрудники.
        if (r.url.startsWith('/user_roles')) {
          const row = { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Сотрудник' }
          return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(/pgrst\.object/.test(req.headers.accept || '') ? row : [row]))
        }
        seen.push(r)
        const out = await reply(r)
        res.writeHead(out.status ?? 201, { 'content-type': 'application/json' }).end(out.body ?? '[]')
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    upstream = { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
    db = fakeDb()
    const { createContractNumbers } = await import(path.join(SERVER, 'src', 'lib', 'contractNumbers.js'))
    app = buildApp({
      config: { host: '127.0.0.1', port: 0, supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: projectKey('service_role'), supabaseJwtSecret: SECRET,
        anthropicApiKey: '', ratesApiKeys: [], required: ['supabase'], dbGateway: { upstream: upstream.url, secret: 'internal-gateway-secret-0123456789-abcdefghij', dbRole: 'portal_owner', readOnlyFile: '/nonexistent' } },
      logger: false,
      deps: { ...defaultDeps, allow: ALLOW, sectionRights: { get: async (userId) => RIGHTS[userId] ?? null },
        contractNumbers: createContractNumbers({ db, now: NOW, waitMs: 500 }), createLoadStatus: () => ({ current: async () => ({ status: 'final' }) }) },
    })
    await app.ready()
  })
  after(async () => { await app?.close(); await upstream?.close() })
  beforeEach(() => { seen.length = 0; reply = async () => ({}); db.state.contracts.length = 0; db.state.requests.length = 0; db.state.fail = false })

  it('занятый номер до PostgREST не доходит, свободный уходит телом как есть', async () => {
    db.state.contracts.push({ id: id(101), display_id: 501, object_id: ZIL, contract_number: '15/2-П' })
    const no = await call('POST', '/api/db/contracts?select=id', STAFF, [{ contract_number: '15/2-П', object_id: ZIL }])
    assert.equal(no.statusCode, 409)
    assert.deepEqual(no.json(), { code: '23505', details: 'contract_number_taken', hint: null, message: 'Номер «15/2-П» уже есть у договора ID 501. Номера договоров не повторяются' })
    assert.equal(seen.length, 0)
    const yes = await call('POST', '/api/db/contracts?select=id', STAFF, [{ contract_number: '16/2-П', object_id: ZIL }])
    assert.equal(yes.statusCode, 201)
    assert.equal(seen[0].body, JSON.stringify([{ contract_number: '16/2-П', object_id: ZIL }]))
  })

  it('«вставить или заменить» с номером до PostgREST не доходит — по заголовку Prefer', async () => {
    const body = { id: id(101), contract_number: 'НОВЫЙ-1', object_id: ZIL }
    const merge = await call('POST', '/api/db/contracts?on_conflict=id', STAFF, body, { prefer: 'return=minimal,resolution=merge-duplicates' })
    assert.equal(merge.statusCode, 400)
    assert.equal(merge.json().code, 'PGRST102')
    assert.equal(seen.length, 0)
    assert.equal((await call('POST', '/api/db/contracts', STAFF, body, { prefer: 'return=minimal' })).statusCode, 201)
  })

  it('одновременные заявки с одним номером: в базу уходит одна, вторая получает следующий номер в отказе', async () => {
    let done
    const wait = new Promise((r) => { done = r })
    reply = async (r) => {
      await wait
      const row = [].concat(JSON.parse(r.body))[0]
      db.state.requests.push({ id: id(700 + seen.length), request_number: 40 + seen.length, ...row })
      return {}
    }
    const send = () => call('POST', '/api/db/doc_check_requests', SUBMITTER, { doc_type: 'conclude_dp', object_id: ZIL, doc_number: 'ЗИЛ-ДП-26-012' })
    const both = [send(), send()]
    setTimeout(done, 50)
    const [a, b] = (await Promise.all(both)).sort((x, y) => x.statusCode - y.statusCode)
    assert.deepEqual([a.statusCode, b.statusCode], [201, 409])
    assert.deepEqual([b.json().code, b.json().details], ['OSP_NUMBER_STALE', 'ЗИЛ-ДП-26-013'])
    assert.equal(seen.length, 1)
  })

  it('отказ PostgREST и обрыв номер отпускают', async () => {
    reply = async () => ({ status: 400, body: '{"code":"22P02"}' })
    const body = { contract_number: 'ЗИЛ-ДП-26-012', object_id: ZIL }
    assert.equal((await call('POST', '/api/db/contracts', STAFF, body)).statusCode, 400)
    reply = async () => ({})
    assert.equal((await call('POST', '/api/db/contracts', STAFF, body)).statusCode, 201)
  })

  it('маршрут: номер — тем, кто вправе его записать; остальным 403, без входа 401; кривой объект — 400; сбой базы — 503', async () => {
    const get = (userId, query = `object_id=${ZIL}`) => call('GET', `/api/contract-numbers/next?${query}`, userId)
    const ok = await get(SUBMITTER)
    assert.equal(ok.statusCode, 200)
    assert.deepEqual(ok.json(), { number: 'ЗИЛ-ДП-26-012', code: 'ЗИЛ', year: 2026 })
    assert.equal(ok.headers['cache-control'], 'no-store')
    assert.equal((await get(VIEWER)).statusCode, 403)
    assert.equal((await get(null)).statusCode, 401)
    for (const bad of ['', `object_id=${ZIL}&request_id=1`, 'object_id=1', `object_id=${ZIL}&x=1`]) assert.equal((await get(STAFF, bad)).statusCode, 400, bad)
    db.state.fail = true
    const down = await get(STAFF)
    assert.deepEqual([down.statusCode, down.json().code], [503, 'OSP_UNAVAILABLE'])
  })
})
