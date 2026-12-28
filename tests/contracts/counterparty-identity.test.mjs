// Одна компания или разные (src/utils/counterpartyIdentity.js): подпись с ИНН у одноимённых, вопросы при сохранении карточки
// и пропуск уже заведённых при импорте. Названия и ИНН вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanInn, cleanName, counterpartyLabeler, findCounterpartyTwins, importTwin, twinProblem } from '../../src/utils/counterpartyIdentity.js'
import { counterpartyOptionMeta, counterpartyPickerOptions } from '../../src/utils/counterpartyPicker.js'

const cp = (id, name, inn = null, extra = {}) => ({ id, name, inn, ...extra })
const master1 = cp('m1', 'ООО «Ромашка»', '7700000001')
const master2 = cp('m2', 'ООО РОМАШКА', '7700000002')
const noInn = cp('m3', 'ООО "Лютик"')
const other = cp('o', 'АО «Василёк»', '7700000003')
const list = [master1, master2, noInn, other]

describe('ИНН и название без лишних знаков', () => {
  it('пробелы, неразрывные и невидимые знаки не делают ИНН другим', () => {
    assert.equal(cleanInn(' 7700\u00A0000001\u200B '), '7700000001')
    assert.equal(cleanInn(7700000001), '7700000001')
    assert.equal(cleanInn(null), '')
    assert.equal(cleanName('  ООО   «Ромашка» '), 'ООО «Ромашка»')
  })
})

describe('подпись одноимённых компаний', () => {
  it('повтор — без учёта регистра и кавычек; уникальное название — без ИНН', () => {
    const label = counterpartyLabeler(list)
    assert.equal(label(master1), 'ООО «Ромашка» · ИНН 7700000001')
    assert.equal(label(master2), 'ООО РОМАШКА · ИНН 7700000002')
    assert.equal(label(other), 'АО «Василёк»')
    assert.equal(label(null), '')
  })

  it('одна и та же карточка, встреченная дважды, — не повтор; у одноимённой без ИНН так и сказано', () => {
    assert.equal(counterpartyLabeler([master1, { ...master1 }])(master1), 'ООО «Ромашка»')
    assert.equal(counterpartyLabeler([noInn, cp('x', 'ООО Лютик', '1')])(noInn), 'ООО "Лютик" · ИНН не указан')
  })

  it('выбор контрагента: ИНН в названии одноимённых не повторяется под ним, сырое название — в name', () => {
    const [first, , , last] = counterpartyPickerOptions(list, new Map([['m1', 12], ['o', 7]]))
    assert.equal(first.label, 'ООО «Ромашка» · ИНН 7700000001')
    assert.equal(first.name, 'ООО «Ромашка»')
    assert.equal(counterpartyOptionMeta(first), '№ 12')
    assert.equal(counterpartyOptionMeta(last), '№ 7 · ИНН 7700000003')
  })
})

describe('сохранение карточки', () => {
  it('новая без ИНН с уже занятым названием — нельзя, в любом написании', () => {
    const problem = twinProblem(list, { name: 'ооо "ромашка"', inn: '' })
    assert.match(problem.block, /уже есть в реестре/)
    assert.match(problem.block, /укажите её ИНН/)
    assert.equal(problem.twin.id, 'm1')
  })

  it('одноимённая с другим ИНН — другая компания: завести можно, по вопросу', () => {
    const problem = twinProblem(list, { name: 'ООО «Ромашка»', inn: '7700000009' })
    assert.equal(problem.block, undefined)
    assert.match(problem.ask, /Это другая компания/)
    assert.match(problem.ask, /7700000001/)
    assert.match(problem.ask, /7700000002/)
  })

  it('у одноимённой ИНН не указан — подсказка вписать его в её карточку', () => {
    assert.match(twinProblem(list, { name: 'ООО Лютик', inn: '7700000009' }).ask, /впишите ИНН в её карточку/)
  })

  it('тот же ИНН — вопрос, даже если записан с пробелом и под другим названием', () => {
    assert.match(twinProblem([cp('a', 'ООО Пион', '7700000005 ')], { name: 'ООО Роза', inn: '7700000005' }).ask, /ИНН 7700000005 уже указан/)
  })

  it('та же компания с другой формой организации — вопрос; похожих нет — ничего', () => {
    assert.match(twinProblem(list, { name: 'ООО Василёк', inn: '7700000008' }).ask, /АО «Василёк»/)
    assert.equal(twinProblem(list, { name: 'ООО Тюльпан', inn: '' }), null)
  })

  it('удалённая карточка — тоже повтор, и сказано, что её можно восстановить', () => {
    const deleted = cp('d', 'ООО Астра', null, { deleted_at: '2026-01-01' })
    assert.match(twinProblem([deleted], { name: 'ООО Астра', inn: '' }).block, /можно восстановить/)
  })

  it('правка: себя повтором не считает, без смены названия и ИНН не спрашивает и никогда не запрещает', () => {
    assert.equal(twinProblem(list, { name: 'ООО «РОМАШКА»', inn: ' 7700000001' }, master1), null)
    const problem = twinProblem(list, { name: 'ООО "Лютик"', inn: '7700000001' }, noInn)
    assert.equal(problem.block, undefined)
    assert.match(problem.ask, /Всё равно сохранить/)
  })
})

describe('импорт из Excel', () => {
  it('пропускает тот же ИНН и то же название, если у одной из двух ИНН не указан', () => {
    assert.equal(importTwin(list, { name: 'ООО Другое имя', inn: '7700000003' }).twin.id, 'o')
    assert.equal(importTwin(list, { name: 'ООО Ромашка', inn: null }).twin.id, 'm1')
    assert.equal(importTwin(list, { name: 'ООО Лютик', inn: '7700000009' }).twin.id, 'm3')
  })

  it('одноимённую с другим ИНН и новую компанию вносит', () => {
    assert.equal(importTwin(list, { name: 'ООО Ромашка', inn: '7700000009' }), null)
    assert.equal(importTwin(list, { name: 'ООО Тюльпан', inn: null }), null)
  })
})

it('карточка попадает только в первый подходящий список', () => {
  const twins = findCounterpartyTwins(list, { name: 'ООО Ромашка', inn: '7700000001' })
  assert.deepEqual([twins.inn, twins.name, twins.core].map((l) => l.map((c) => c.id)), [['m1'], ['m2'], []])
})
