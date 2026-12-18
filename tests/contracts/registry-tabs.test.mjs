// Реестр «Реестр по договорам» (/contracts/registry): строки статуса и числа на кнопках статуса.
// Строка — договор, его ДС раскрываются под ним; число на кнопке — договоры и ДС вместе (Р6, 18.12.2026), и оно совпадает со
// строками: договоры статуса (кроме показанных ради ДС) плюс ДС под ними и ДС без договора. Вида «Договоры» / «ДС»
// отдельными строками больше нет.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { TAB_KEYS, registryCounts, registryRows } from '../../src/utils/contractRegistryTabs.js'
import { docTender, tenderChoices, tenderOptionLabel, tenderTitle } from '../../src/utils/contractTender.js'

const doc = (id, over = {}) => ({
  id, display_id: Number(id.replace(/\D/g, '')) || 0, record_type: 'dp', status: 'in_work',
  parent_contract_id: null, root_contract_id: null, deleted_at: null, handled_by_us: true, ...over,
})
const ds = (id, root, over = {}) => doc(id, { record_type: 'ds_extra', parent_contract_id: root, root_contract_id: root, ...over })

const DOCS = [
  doc('k1', { status: 'completed' }),
  ds('d12', 'k1', { status: 'in_work' }),
  ds('d11', 'k1', { status: 'completed' }),
  ds('d13', 'k1', { status: 'new_request', deleted_at: '2026-10-01' }),
  doc('k2', { status: 'in_work', handled_by_us: false }),
  ds('d21', 'k2', { status: 'in_work', handled_by_us: false }),
  // ДС к ДС без root_contract_id — договор ищется по родителям.
  ds('d22', 'd21', { root_contract_id: null, status: 'paused' }),
  doc('k3', { status: 'new_request', deleted_at: '2026-10-02' }),
  ds('d31', 'k3', { status: 'in_work' }),
  // Договор не загружен.
  ds('d99', 'k-missing', { status: 'in_work' }),
]

const ids = (list) => list.map(d => d.id).sort()

describe('счётчики', () => {
  it('каждый документ — по своему статусу, договоры и ДС вместе', () => {
    const { tabs, scopes } = registryCounts(DOCS, { scope: 'all' })
    assert.equal(tabs.all, 8)
    assert.equal(tabs.in_work, 5) // k2, d12, d21, d31, d99
    assert.equal(tabs.completed, 2) // k1, d11
    assert.equal(tabs.paused, 1)
    assert.equal(tabs.deleted, 2) // k3, d13
    assert.deepEqual(scopes, { all: 8, ours: 6 })
  })
})

describe('числа на кнопках статуса совпадают со строками', () => {
  it('на каждой вкладке и в каждом охвате', () => {
    for (const scope of ['all', 'ours']) {
      for (const tab of TAB_KEYS) {
        const v = registryRows(DOCS, { scope, tab })
        const nested = [...v.nested.values()].reduce((n, l) => n + l.length, 0)
        assert.equal(v.rows.length - v.context.size + nested, registryCounts(DOCS, { scope }).tabs[tab], `${scope}/${tab}`)
      }
    }
  })
})

describe('строки вкладки', () => {
  it('ДС на вкладке — под своим договором, даже если договор в другом статусе', () => {
    const v = registryRows(DOCS, { scope: 'all', tab: 'in_work' })
    // k1 — «Завершено», k3 — удалён: строки ради своих ДС; d99 без договора — своей строкой.
    assert.deepEqual(ids(v.rows), ['d99', 'k1', 'k2', 'k3'])
    assert.deepEqual([...v.context].sort(), ['k1', 'k3'])
    assert.deepEqual(ids(v.nested.get('k1')), ['d12'])
    assert.deepEqual(ids(v.nested.get('k2')), ['d21'])
    // Строки и вложенные ДС вкладки — ровно её счётчик плюс договоры-«контекст».
    const shown = v.rows.length - v.context.size + [...v.nested.values()].reduce((n, l) => n + l.length, 0)
    assert.equal(shown, registryCounts(DOCS, { scope: 'all' }).tabs.in_work)
  })

  it('«Все» — живые ДС по порядку; удалённое ДС живого договора — в «Удаленных» под ним', () => {
    const all = registryRows(DOCS, { scope: 'all', tab: 'all' })
    assert.deepEqual(all.nested.get('k1').map(d => d.id), ['d11', 'd12'])
    assert.deepEqual(all.nested.get('k2').map(d => d.id), ['d21', 'd22'])
    assert.deepEqual([...all.context], ['k3'])
    const del = registryRows(DOCS, { scope: 'all', tab: 'deleted' })
    assert.deepEqual(ids(del.rows), ['k1', 'k3'])
    assert.deepEqual([...del.context], ['k1'])
    assert.deepEqual(ids(del.nested.get('k1')), ['d13'])
  })

  it('«Наши договоры» — по своей отметке у договора и у ДС', () => {
    const v = registryRows(DOCS, { scope: 'ours', tab: 'all' })
    // k2 не наш, но его ДС d22 наше — договор строкой ради него.
    assert.deepEqual(ids(v.nested.get('k2')), ['d22'])
    assert.ok(v.context.has('k2'))
    assert.ok(!v.context.has('k1'))
  })
})

// В базе у ДП root_contract_id = его id (триггер 20270122, С-14): ДП остаётся договором, ДС находят его по этой связи.
describe('договор и его ДС', () => {
  it('ДП с root_contract_id = id остаётся договором: ДС находит его, сам он не становится ДС', () => {
    const dp = (id, over = {}) => doc(id, { root_contract_id: id, ...over })
    const docs = [dp('k1'), ds('d11', 'k1'), ds('d12', 'k1'), dp('k3')]
    const v = registryRows(docs, { scope: 'all', tab: 'all' })
    assert.deepEqual(v.nested.get('k1').map((d) => d.id), ['d11', 'd12'])
    assert.ok(!v.nested.has('k3') && v.rows.some((r) => r.id === 'k3'))
  })
})

describe('«В работе» объединяет незавершённую работу (03.11)', () => {
  const statuses = ['new_request', 'in_work', 'awaiting_paper_sign', 'pending', null]
  it('новая заявка, в работе, ожидание подписания и статус вне справочника — на одной вкладке, ни один не теряется', () => {
    const docs = statuses.map((status, i) => doc(`s${i}`, { status }))
    assert.equal(registryCounts(docs, { scope: 'all' }).tabs.in_work, statuses.length)
    assert.deepEqual(ids(registryRows(docs, { scope: 'all', tab: 'in_work' }).rows), docs.map(d => d.id).sort())
  })
  it('приостановка и завершённые — на своих вкладках; вместе с «В работе» дают весь реестр', () => {
    const docs = [...statuses, 'paused', 'completed'].map((status, i) => doc(`s${i}`, { status }))
    const { tabs } = registryCounts(docs, { scope: 'all' })
    assert.deepEqual([tabs.in_work, tabs.paused, tabs.completed, tabs.all], [5, 1, 1, 7])
    assert.equal(tabs.in_work + tabs.paused + tabs.completed, tabs.all)
  })
})

describe('отдел ОС / ГО — по объекту документа', () => {
  const OS = { status: 'main_construction' }
  const GO = { status: 'warranty_service' }
  const DEPT_DOCS = [
    doc('o1', { objects: OS, status: 'in_work' }),
    ds('o2', 'o1', { objects: OS, status: 'completed' }),
    doc('g1', { objects: GO, status: 'completed' }),
    doc('g2', { objects: GO, status: 'in_work', handled_by_us: false }),
    // Объект не указан или не загружен — только в «Все договоры»: прятать документ нельзя.
    doc('x1', { objects: null, status: 'in_work', handled_by_us: false }),
    doc('o3', { objects: OS, status: 'in_work', deleted_at: '2026-10-01' }),
  ]

  it('счётчики отделов и вкладок', () => {
    const all = registryCounts(DEPT_DOCS, { scope: 'all', dept: 'all' })
    assert.deepEqual(all.depts, { all: 5, main_construction: 2, warranty_service: 2 })
    const go = registryCounts(DEPT_DOCS, { scope: 'all', dept: 'warranty_service' })
    assert.deepEqual([go.tabs.all, go.tabs.in_work, go.tabs.completed, go.tabs.deleted], [2, 1, 1, 0])
    assert.deepEqual(go.scopes, { all: 2, ours: 1 })
    // Отделы — с учётом «Наших договоров».
    assert.deepEqual(registryCounts(DEPT_DOCS, { scope: 'ours', dept: 'all' }).depts, { all: 3, main_construction: 2, warranty_service: 1 })
  })

  it('строки и ДС — своего отдела', () => {
    const os = registryRows(DEPT_DOCS, { scope: 'all', tab: 'all', dept: 'main_construction' })
    assert.deepEqual(ids(os.rows), ['o1'])
    assert.deepEqual(os.nested.get('o1').map(d => d.id), ['o2'])
    const go = registryRows(DEPT_DOCS, { scope: 'all', tab: 'all', dept: 'warranty_service' })
    assert.deepEqual(ids(go.rows), ['g1', 'g2'])
    assert.equal(go.nested.size, 0)
    // Без отдела — как раньше, документ без объекта на месте.
    assert.ok(ids(registryRows(DEPT_DOCS, { scope: 'all', tab: 'all' }).rows).includes('x1'))
  })
})

describe('тендер договора и ДС', () => {
  const contract = doc('t1', { tender_id: 'T', tenders: { public_tender_number: 77, work_description: 'Кровля' } })
  const own = ds('t3', 't1', { tender_id: 'T2', tenders: { public_tender_number: 80, work_description: 'Фасад' } })
  const inheriting = ds('t2', 't1')
  const deep = ds('t4', 't2', { root_contract_id: null })
  const orphan = ds('t5', 'нет такого')
  const none = doc('t6')
  const byId = new Map([contract, own, inheriting, deep, orphan, none].map(d => [d.id, d]))

  it('ДС без своего тендера берёт тендер договора, в том числе через другое ДС', () => {
    assert.deepEqual(docTender(contract, byId), { id: 'T', number: 77, description: 'Кровля', inherited: false })
    assert.deepEqual(docTender(inheriting, byId), { id: 'T', number: 77, description: 'Кровля', inherited: true })
    assert.equal(docTender(deep, byId).id, 'T')
  })
  it('своё значение ДС важнее; нет ни у кого — null', () => {
    assert.equal(docTender(own, byId).id, 'T2')
    assert.equal(docTender(own, byId).inherited, false)
    assert.equal(docTender(none, byId), null)
    assert.equal(docTender(orphan, byId), null)
  })
  it('подписи', () => {
    assert.equal(tenderTitle({ number: 77 }), 'Тендер № 77')
    assert.equal(tenderTitle({ number: null }), 'Тендер')
    assert.equal(tenderOptionLabel({ public_tender_number: 5, work_description: ' Кровля ' }), '№ 5 · Кровля')
    assert.equal(tenderOptionLabel({ public_tender_number: null, work_description: '' }), 'без номера · описания нет')
    assert.ok(tenderOptionLabel({ public_tender_number: 5, work_description: 'я'.repeat(500) }).length < 160)
  })
  it('в выборе — основные живые тендеры объекта; выбранный остаётся любым', () => {
    const list = [
      { id: 'main', object_id: 'o1' },
      { id: 'other', object_id: 'o2' },
      { id: 'mat', object_id: 'o1', parent_tender_id: 'main' },
      { id: 'gone', object_id: 'o1', deleted_at: '2026-01-01' },
    ]
    const got = (o) => tenderChoices(list, o).map(t => t.id)
    assert.deepEqual(got({ objectId: 'o1' }), ['main'])
    assert.deepEqual(got({ objectId: '' }), ['main', 'other'])
    assert.deepEqual(got({ objectId: 'o1', selectedId: 'mat' }), ['main', 'mat'])
    assert.deepEqual(got({ objectId: 'o1', selectedId: 'gone' }), ['main', 'gone'])
  })
})
