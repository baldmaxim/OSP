// ID документа «Реестра по договорам» для человека (решение владельца 24.12.2026): договор — 131, ДС — ID договора и № ДС (131.1;
// «2/1» → 258.2.1; 143.СКУД), без номера — 134.б/н. Сквозной display_id в базе прежний; ввод понимает оба вида.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildDocIndex, planAmendment } from '../../src/utils/contractAmendments.js'
import { amendmentTargets, docIdLabel, docIdText, findAmendmentTargets, labelDocIds, resolveDocId } from '../../src/utils/contractDocId.js'
import { buildDocumentMatcher, matchFileName } from '../../src/utils/psdcMatching.js'

const dp = (display_id, over = {}) => ({ id: `d${display_id}`, display_id, record_type: 'dp', contract_number: `Н-${display_id}`, parent_contract_id: null, root_contract_id: `d${display_id}`, status: 'completed', deleted_at: null, ...over })
const ds = (display_id, root, contract_number, over = {}) => ({ ...dp(display_id), record_type: 'ds_extra', contract_number, parent_contract_id: `d${root}`, root_contract_id: `d${root}`, ...over })
const docs = [
  dp(131), ds(597, 131, '3'), ds(705, 131, ' 1 '), ds(707, 131, '2', { record_type: 'ds_vor' }),
  ds(800, 131, '4', { record_type: 'ds_vor', parent_contract_id: 'd707', status: 'in_work' }),
  dp(134), ds(714, 134, '1'), ds(2168, 134, null),
  dp(143), ds(1528, 143, 'СКУД'), ds(1530, 143, '8.1'), ds(1531, 143, '10'), ds(1532, 143, '1/1'),
  dp(258), ds(618, 258, '2'), ds(1566, 258, '02'), ds(627, 258, '2/1', { record_type: 'ds_vor' }), ds(628, 258, '3-1'),
  dp(1312),
  dp(321, { deleted_at: '2026-01-01' }), ds(322, 321, '1', { deleted_at: '2026-01-01' }), ds(325, 321, '1', { deleted_at: '2026-01-01' }),
]
const index = buildDocIndex(docs)
const by = (id) => index.byDisplayId.get(id)
const label = (id) => docIdLabel(by(id), index)

describe('ID документа: показ', () => {
  it('договор — свой ID; ДС — ID договора и № ДС, а не порядок внесения', () => {
    assert.deepEqual([131, 705, 707, 597].map(label), ['131', '131.1', '131.2', '131.3'])
    assert.equal(label(800), '131.4', 'ДС к другому ДС — тоже с ID договора')
  })
  it('составной номер — через точку (2/1 → 258.2.1), прочие — как записаны, без номера — б/н; «2» и «02» не сливаются', () => {
    assert.deepEqual([627, 628, 2168, 1528, 1530, 1532, 618, 1566].map(label), ['258.2.1', '258.3.1', '134.б/н', '143.СКУД', '143.8.1', '143.1.1', '258.2', '258.02'])
  })
  it('договор неизвестен — прежний сквозной ID', () => {
    assert.equal(docIdLabel(ds(900, 5, '1'), index), '900')
    assert.equal(docIdText(ds(900, 5, '1'), null), '900')
    assert.equal(docIdText(ds(900, 5, '1'), 5), '5.1')
  })
})

describe('ID документа: ввод', () => {
  const found = (raw) => resolveDocId(raw, index).doc?.display_id ?? null
  it('договор, ДС и прежний сквозной ID; «131.2» — не документ 1312', () => {
    assert.deepEqual(['131', 131, ' ID 131.2', '131.2', '131,2', 131.2, '705', '№ 143.скуд', '134.б/н', '1 312', '258.2.1', '258.2/1'].map(found),
      [131, 131, 707, 707, 707, 707, 705, 1528, 2168, 1312, 627, 627])
  })
  it('нет такого ДС, пусто, повтор номера среди удалённых — не найден', () => {
    assert.deepEqual(['131.9', '', 'абв', '321.1'].map(found), [null, null, null, null])
    assert.match(resolveDocId('131.9', index).reason, /131\.9 не найден/)
  })
  it('«2/1» и «2.1» у одного договора — один ID на двоих: ввод никого не выбирает, сквозной находит', () => {
    const twins = buildDocIndex([dp(9), ds(10, 9, '2/1'), ds(11, 9, '2.1')])
    assert.equal(resolveDocId('9.2.1', twins).doc, null)
    assert.equal(resolveDocId('10', twins).doc?.display_id, 10)
  })
  it('число Excel 143.1 при ДС № 10 — отказ с объяснением, текст «143.10» — документ', () => {
    const r = resolveDocId(143.1, index)
    assert.equal(r.doc, null)
    assert.match(r.reason, /143\.1 или 143\.10/)
    assert.equal(found('143.10'), 1531)
  })
})

describe('ID документа: сообщения базы и «История»', () => {
  it('сквозной ID заменён на вид 131.1, списки — тоже, договор и незнакомое число — как были', () => {
    assert.equal(labelDocIds('ДС ID 597 ещё не завершено. Правьте ДС ID 705.', index), 'ДС ID 131.3 ещё не завершено. Правьте ДС ID 131.1.')
    assert.equal(labelDocIds('ДС к документу ID 131: ID 597, 705', index), 'ДС к документу ID 131: ID 131.3, 131.1')
    assert.equal(labelDocIds('ID 99999 и ID 131.3', index), 'ID 99999 и ID 131.3')
    assert.equal(labelDocIds('', index), '')
    assert.equal(labelDocIds(null, index), null)
  })
})

describe('Файлы ПСДЦ: ID вида 131.1 в имени', () => {
  const matcher = buildDocumentMatcher(docs)
  const match = (name) => matchFileName(name, matcher)
  it('ДС — по новому и по прежнему ID; договор — по своему', () => {
    assert.equal(match('ВОР_ID131.1_2026-12-24.xlsx').doc?.display_id, 705)
    assert.equal(match('id_143.8.1 ВОР.xlsx').doc?.display_id, 1530)
    assert.equal(match('ID 597.xlsx').doc?.display_id, 597)
    assert.equal(match('id_131 b.xlsx').doc?.display_id, 131)
    assert.equal(match('ID 131.ВОР.xlsx').doc?.display_id, 131)
  })
  it('такого ДС нет — файл не уходит к договору', () => {
    const r = match('ID 131.9.xlsx')
    assert.equal(r.status, 'none')
    assert.match(r.reason, /ID 131\.9 не найден/)
  })
})

describe('Выбор изменяемого документа', () => {
  const targets = (type, objectId = null) => amendmentTargets({
    docs, index, type, objectId, plan: (doc) => planAmendment(type, doc, index), partyNames: () => ['ООО «Ромашка»'],
  })
  it('доп. работы — только действующие договоры', () => {
    assert.deepEqual(targets('ds_extra').map((o) => o.docId), ['1312', '258', '143', '134', '131'])
  })
  it('изменение ВОР — договоры и ДС; ветка с незавершённым изменением видна, но не выбирается, причина — с новым ID', () => {
    const list = targets('ds_vor')
    assert.deepEqual(list.filter((o) => o.docId.startsWith('131') && o.docId !== '1312').map((o) => [o.docId, o.disabled]),
      [['131', true], ['131.3', false], ['131.1', false], ['131.2', true], ['131.4', true]])
    assert.match(list.find((o) => o.docId === '131').note, /ДС ID 131\.4 ещё не завершено/)
  })
  it('поиск: точный ID первым, прежний ID и контрагент — тоже находят', () => {
    const list = targets('ds_vor')
    assert.equal(findAmendmentTargets(list, '131')[0].docId, '131')
    assert.deepEqual(findAmendmentTargets(list, '2168').map((o) => o.docId), ['134.б/н'])
    assert.equal(findAmendmentTargets(list, 'ромашка 143.ск').length, 1)
  })
})
