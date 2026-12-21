// Вид реестра договоров на время вкладки (src/utils/contractRegistryView.js): разбор сохранённого — недоверчивый, по каждому полю.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  REGISTRY_VIEW_KEY, defaultRegistryView, parseRegistryView, serializeRegistryView, readRegistryView, writeRegistryView,
  sortableKeys, pruneRegistryView, SORT_KEYS,
} from '../../src/utils/contractRegistryView.js'

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial))
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, String(v)) }, data }
}
const GOOD = {
  searchText: 'кровля', filterObjectIds: ['obj-1', 'obj-2'], filterCounterpartyIds: ['cp-3'], filterLawyerId: 'user-7', filterDivisions: ['monolith', '__none__'],
  activeTab: 'in_work', dept: 'warranty_service', page: 3, pageSize: 25, sortKey: 'amount', sortDir: 'desc', rowToggled: ['ctr-2', 'ctr-9'],
}

describe('вид реестра договоров: сохранение и разбор', () => {
  it('круг: записанное читается так же; пустое хранилище — вид по умолчанию', () => {
    const storage = memoryStorage()
    assert.deepEqual(readRegistryView(storage), defaultRegistryView())
    writeRegistryView(GOOD, storage)
    assert.deepEqual(readRegistryView(storage), GOOD)
    assert.equal(typeof storage.data.get(REGISTRY_VIEW_KEY), 'string')
    assert.deepEqual(defaultRegistryView(), {
      searchText: '', filterObjectIds: [], filterCounterpartyIds: [], filterLawyerId: '', filterDivisions: [], activeTab: 'all', dept: 'all',
      page: 1, pageSize: 100, sortKey: 'object', sortDir: 'asc', rowToggled: [],
    })
  })

  it('битый и чужой JSON — вид по умолчанию, ничего не бросается', () => {
    for (const raw of ['', '{', 'не json', 'null', '42', '"строка"', '[]', '[1,2]', '{}', '{"v":2}', '{"v":"1"}', 'true']) {
      assert.deepEqual(parseRegistryView(raw), defaultRegistryView(), JSON.stringify(raw))
    }
    assert.deepEqual(parseRegistryView(undefined), defaultRegistryView())
    assert.deepEqual(parseRegistryView({ v: 1, ...GOOD, rowToggled: 'ctr-1' }).rowToggled, [])
    assert.deepEqual(readRegistryView(memoryStorage({ [REGISTRY_VIEW_KEY]: '{битый' })), defaultRegistryView())
    // Хранилище бросает (запрет, приватный режим) — вид по умолчанию, запись молча не удаётся.
    const angry = { getItem: () => { throw new Error('нет доступа') }, setItem: () => { throw new Error('нет доступа') } }
    assert.deepEqual(readRegistryView(angry), defaultRegistryView())
    assert.doesNotThrow(() => writeRegistryView(GOOD, angry))
    assert.deepEqual(readRegistryView(null), defaultRegistryView())
  })

  it('поля с неверным типом или значением заменяются по одному, остальные сохраняются', () => {
    const mixed = parseRegistryView(JSON.stringify({
      v: 1, ...GOOD,
      searchText: 42, filterObjectIds: 'obj-1', filterCounterpartyIds: ['cp-3', 7, null, '', 'cp-3', { id: 1 }],
      filterLawyerId: ['user-7'], filterDivisions: ['monolith', 'нет-такого', '__none__'], activeTab: 'archive', dept: 'moon', page: 0, pageSize: 17,
      sortKey: 'lawyer', sortDir: 'sideways', unknown: { a: 1 },
    }))
    assert.deepEqual(mixed, {
      ...defaultRegistryView(),
      filterCounterpartyIds: ['cp-3'], filterDivisions: ['monolith', '__none__'], rowToggled: ['ctr-2', 'ctr-9'],
    })
    assert.equal('unknown' in mixed, false, 'неизвестные ключи не попадают в вид')
    for (const page of [1.5, -2, 'три', null, 1e9, NaN]) assert.equal(parseRegistryView({ v: 1, page }).page, 1, String(page))
    for (const pageSize of [0, 101, '25', null]) assert.equal(parseRegistryView({ v: 1, pageSize }).pageSize, 100, String(pageSize))
    for (const key of SORT_KEYS) assert.equal(parseRegistryView({ v: 1, sortKey: key }).sortKey, key)
  })

  it('размеры ограничены: длинный поиск обрезается, список id — не больше 500, строки длиннее 100 знаков отбрасываются', () => {
    assert.equal(parseRegistryView({ v: 1, searchText: 'я'.repeat(1000) }).searchText.length, 200)
    const many = Array.from({ length: 800 }, (_, i) => `ctr-${i}`)
    assert.equal(parseRegistryView({ v: 1, rowToggled: many }).rowToggled.length, 500)
    assert.deepEqual(parseRegistryView({ v: 1, filterObjectIds: ['x'.repeat(101), 'obj-1'] }).filterObjectIds, ['obj-1'])
  })

  it('sortableKeys: «Статус» и «Принят в работу» — только когда столбцы есть', () => {
    assert.deepEqual(sortableKeys({ showStatus: true, showAcceptedDate: true }), SORT_KEYS)
    assert.deepEqual(sortableKeys({ showStatus: false, showAcceptedDate: false }), ['object', 'number', 'counterparty', 'amount'])
    assert.deepEqual(sortableKeys({ showStatus: true, showAcceptedDate: false }), ['object', 'number', 'counterparty', 'amount', 'status'])
  })

  it('pruneRegistryView: объекты, контрагенты и юрист, которых больше нет, уходят из фильтров; не переданный справочник не трогает поле', () => {
    const pruned = pruneRegistryView(GOOD, { objectIds: new Set(['obj-2']), counterpartyIds: new Set(['cp-1']), lawyerIds: new Set(['user-1']) })
    assert.deepEqual([pruned.filterObjectIds, pruned.filterCounterpartyIds, pruned.filterLawyerId], [['obj-2'], [], ''])
    assert.equal(pruned.searchText, GOOD.searchText, 'остальное не меняется')
    assert.deepEqual(pruneRegistryView(GOOD, { objectIds: new Set(['obj-1', 'obj-2']) }), GOOD)
    assert.deepEqual(pruneRegistryView(GOOD, {}), GOOD)
    assert.equal(serializeRegistryView(GOOD), JSON.stringify({ v: 1, ...GOOD }))
  })
})
