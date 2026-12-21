// Вид реестра договоров на время вкладки (src/utils/contractRegistryView.js): разбор сохранённого — недоверчивый, по каждому полю.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  LEGACY_REGISTRY_VIEW_KEY, LANDING_ENTRY_KEY, defaultRegistryView, parseRegistryView, serializeRegistryView, readRegistryView, writeRegistryView,
  registryViewKey, removeLegacyRegistryView, decideRestore, sortableKeys, pruneRegistryView, SORT_KEYS,
} from '../../src/utils/contractRegistryView.js'

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial))
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, String(v)) }, removeItem: (k) => { data.delete(k) }, data }
}
const KEY = registryViewKey({ userId: 'user-1' })
const GOOD = {
  searchText: 'кровля', filterObjectIds: ['obj-1', 'obj-2'], filterCounterpartyIds: ['cp-3'], filterLawyerId: 'user-7', filterDivisions: ['monolith', '__none__'],
  activeTab: 'in_work', dept: 'warranty_service', page: 3, pageSize: 25, sortKey: 'amount', sortDir: 'desc', rowToggled: ['ctr-2', 'ctr-9'],
  focusDoc: { id: 'ctr-5', dsId: 'ctr-6', label: 'ДС ID 6' },
}

describe('вид реестра договоров: сохранение и разбор', () => {
  it('круг: записанное читается так же; записи нет — null (чистый реестр)', () => {
    const storage = memoryStorage()
    assert.equal(readRegistryView(KEY, 'k1', storage), null)
    writeRegistryView(KEY, 'k1', GOOD, storage)
    assert.deepEqual(readRegistryView(KEY, 'k1', storage), GOOD)
    assert.equal(readRegistryView(KEY, 'k2', storage), null, 'у другой записи истории вида нет')
    assert.equal(typeof storage.data.get(KEY), 'string')
    assert.deepEqual(defaultRegistryView(), {
      searchText: '', filterObjectIds: [], filterCounterpartyIds: [], filterLawyerId: '', filterDivisions: [], activeTab: 'all', dept: 'all',
      page: 1, pageSize: 100, sortKey: 'object', sortDir: 'asc', rowToggled: [], focusDoc: null,
    })
  })

  it('вид принадлежит записи истории: новая запись прежнюю не затирает; хранится не больше 30 записей, самые давние уходят', () => {
    const storage = memoryStorage()
    writeRegistryView(KEY, 'old', GOOD, storage)
    writeRegistryView(KEY, 'new', { ...defaultRegistryView(), searchText: 'чистый' }, storage)
    assert.deepEqual(readRegistryView(KEY, 'old', storage), GOOD, '«Назад» к прежней записи вернёт её вид')
    assert.equal(readRegistryView(KEY, 'new', storage).searchText, 'чистый')
    for (let i = 0; i < 40; i++) writeRegistryView(KEY, `e${i}`, { ...defaultRegistryView(), page: i + 1 }, storage)
    const store = JSON.parse(storage.data.get(KEY))
    assert.equal(store.order.length, 30)
    assert.equal(Object.keys(store.entries).length, 30)
    assert.equal(readRegistryView(KEY, 'old', storage), null, 'давняя запись вытеснена')
    assert.equal(readRegistryView(KEY, 'e39', storage).page, 40)
    assert.equal(readRegistryView(KEY, 'e9', storage), null)
    assert.equal(readRegistryView(KEY, 'e10', storage).page, 11)
    // Повторная запись той же записи поднимает её в конец и не плодит копий.
    writeRegistryView(KEY, 'e10', { ...defaultRegistryView(), page: 77 }, storage)
    assert.equal(JSON.parse(storage.data.get(KEY)).order.at(-1), 'e10')
    assert.equal(JSON.parse(storage.data.get(KEY)).order.filter((k) => k === 'e10').length, 1)
  })

  it('ключ хранилища — с пользователем и режимом «как роль»: чужой вид не читается; прежний общий ключ убирается', () => {
    const storage = memoryStorage()
    const mine = registryViewKey({ userId: 'user-1' })
    const other = registryViewKey({ userId: 'user-2' })
    const asRole = registryViewKey({ userId: 'user-1', previewRole: 'engineer' })
    assert.equal(mine, 'contracts-registry-view:user-1:own')
    assert.equal(registryViewKey({}), 'contracts-registry-view:anon:own')
    assert.equal(new Set([mine, other, asRole]).size, 3)
    writeRegistryView(mine, 'k1', GOOD, storage)
    assert.equal(readRegistryView(other, 'k1', storage), null, 'другой пользователь в той же вкладке — чистый реестр')
    assert.equal(readRegistryView(asRole, 'k1', storage), null, 'просмотр «как роль» — чистый реестр')
    assert.deepEqual(readRegistryView(mine, 'k1', storage), GOOD)
    // Прежний единый ключ (до записей истории) не читается и убирается.
    storage.setItem(LEGACY_REGISTRY_VIEW_KEY, JSON.stringify({ v: 1, ...GOOD }))
    assert.equal(readRegistryView(LEGACY_REGISTRY_VIEW_KEY, 'k1', storage), null)
    removeLegacyRegistryView(storage)
    assert.equal(storage.getItem(LEGACY_REGISTRY_VIEW_KEY), null)
  })

  it('decideRestore: возврат по истории и F5 — вид; вход по меню и ссылке, ?id=, ввод адреса — чистый', () => {
    const load = (type, path = '/contracts/registry') => ({ type, path })
    // ?id= важнее всего.
    assert.equal(decideRestore({ hasId: true, navigationType: 'POP', entryKey: 'k1', firstMount: false, docLoad: null }), false)
    assert.equal(decideRestore({ hasId: true, navigationType: 'POP', entryKey: LANDING_ENTRY_KEY, firstMount: true, docLoad: load('reload') }), false)
    // Запись со своим ключом: вид у неё либо есть (POP, F5), либо нет (новая запись PUSH/REPLACE — ключ новый).
    for (const navigationType of ['POP', 'PUSH', 'REPLACE']) {
      assert.equal(decideRestore({ hasId: false, navigationType, entryKey: 'k1', firstMount: false, docLoad: null }), true, navigationType)
    }
    // Начальная запись вкладки (ключ default): возврат к ней по истории — вид; PUSH/REPLACE на неё не бывает, но чистый.
    assert.equal(decideRestore({ hasId: false, navigationType: 'POP', entryKey: LANDING_ENTRY_KEY, firstMount: false, docLoad: null }), true)
    assert.equal(decideRestore({ hasId: false, navigationType: 'PUSH', entryKey: LANDING_ENTRY_KEY, firstMount: false, docLoad: null }), false)
    // Первое открытие реестра в документе: вид — только при обновлении страницы или возврате в документ, и только по адресу реестра.
    for (const [type, want] of [['reload', true], ['back_forward', true], ['navigate', false], ['prerender', false]]) {
      assert.equal(decideRestore({ hasId: false, navigationType: 'POP', entryKey: LANDING_ENTRY_KEY, firstMount: true, docLoad: load(type) }), want, type)
    }
    assert.equal(decideRestore({ hasId: false, navigationType: 'POP', entryKey: LANDING_ENTRY_KEY, firstMount: true, docLoad: load('reload', '/contracts') }), false,
      'F5 на другой странице, затем меню → реестр: чистый')
    assert.equal(decideRestore({ hasId: false, navigationType: 'POP', entryKey: LANDING_ENTRY_KEY, firstMount: true, docLoad: null }), false, 'нет данных о загрузке — чистый')
  })

  it('битый и чужой JSON — вид по умолчанию, ничего не бросается', () => {
    for (const raw of ['', '{', 'не json', 'null', '42', '"строка"', '[]', '[1,2]', '{}', '{"v":2}', '{"v":"1"}', 'true']) {
      assert.deepEqual(parseRegistryView(raw), defaultRegistryView(), JSON.stringify(raw))
    }
    assert.deepEqual(parseRegistryView(undefined), defaultRegistryView())
    assert.deepEqual(parseRegistryView({ v: 1, ...GOOD, rowToggled: 'ctr-1' }).rowToggled, [])
    // Хранилище целиком битое или чужой формы — записей нет, запись поверх него работает.
    for (const raw of ['{битый', 'null', '[]', '{"v":1}', '{"v":2,"entries":[]}', '{"v":2,"entries":{"k1":5},"order":"x"}']) {
      const storage = memoryStorage({ [KEY]: raw })
      assert.doesNotThrow(() => readRegistryView(KEY, 'k1', storage), raw)
      assert.doesNotThrow(() => writeRegistryView(KEY, 'k1', GOOD, storage), raw)
      assert.deepEqual(readRegistryView(KEY, 'k1', storage), GOOD, raw)
    }
    // Запись с битым содержимым читается как вид по умолчанию, а не падает.
    assert.deepEqual(readRegistryView(KEY, 'k1', memoryStorage({ [KEY]: JSON.stringify({ v: 2, order: ['k1'], entries: { k1: 'не вид' } }) })), defaultRegistryView())
    // Хранилище бросает (запрет, приватный режим) — записи нет, запись молча не удаётся.
    const angry = { getItem: () => { throw new Error('нет доступа') }, setItem: () => { throw new Error('нет доступа') }, removeItem: () => { throw new Error('нет доступа') } }
    assert.equal(readRegistryView(KEY, 'k1', angry), null)
    assert.doesNotThrow(() => writeRegistryView(KEY, 'k1', GOOD, angry))
    assert.doesNotThrow(() => removeLegacyRegistryView(angry))
    assert.equal(readRegistryView(KEY, 'k1', null), null)
  })

  it('поля с неверным типом или значением заменяются по одному, остальные сохраняются', () => {
    const mixed = parseRegistryView(JSON.stringify({
      v: 1, ...GOOD,
      searchText: 42, filterObjectIds: 'obj-1', filterCounterpartyIds: ['cp-3', 7, null, '', 'cp-3', { id: 1 }],
      filterLawyerId: ['user-7'], filterDivisions: ['monolith', 'нет-такого', '__none__'], activeTab: 'archive', dept: 'moon', page: 0, pageSize: 17,
      sortKey: 'lawyer', sortDir: 'sideways', focusDoc: 'ctr-5', unknown: { a: 1 },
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

  it('отбор одного документа (focusDoc): разбирается по полям; битый — снимается', () => {
    assert.deepEqual(parseRegistryView({ v: 1, focusDoc: { id: 'ctr-5', dsId: 'ctr-6', label: 'ДС ID 6' } }).focusDoc, { id: 'ctr-5', dsId: 'ctr-6', label: 'ДС ID 6' })
    assert.deepEqual(parseRegistryView({ v: 1, focusDoc: { id: 'ctr-5' } }).focusDoc, { id: 'ctr-5', dsId: null, label: '' })
    assert.deepEqual(parseRegistryView({ v: 1, focusDoc: { id: 'ctr-5', dsId: 7, label: 'я'.repeat(200) } }).focusDoc, { id: 'ctr-5', dsId: null, label: 'я'.repeat(60) })
    for (const bad of [null, 'ctr-5', 5, [], {}, { id: 5 }, { id: '' }, { id: 'x'.repeat(101) }]) assert.equal(parseRegistryView({ v: 1, focusDoc: bad }).focusDoc, null, JSON.stringify(bad))
    assert.equal(pruneRegistryView(GOOD, { docIds: new Set(['ctr-5']) }).focusDoc.id, 'ctr-5')
    assert.equal(pruneRegistryView(GOOD, { docIds: new Set(['ctr-1']) }).focusDoc, null, 'документа в реестре больше нет — отбор снят')
    assert.equal(pruneRegistryView(GOOD, {}).focusDoc.id, 'ctr-5', 'реестр ещё не загружен — отбор не трогаем')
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
