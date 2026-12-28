// Поиск контрагента по прежнему названию в окнах выбора (25.12.2026: карточки переименованы в официальные названия).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { counterpartyFits, formerNameFor, formerNames, formerNamesIndex } from '../../src/utils/counterpartyFormerNames.js'
import { counterpartyOptionMeta, counterpartyPickerOptions, filterCounterpartyOptions } from '../../src/utils/counterpartyPicker.js'
import { counterpartyFilterOptions, matchCounterpartyOption } from '../../src/utils/contractCounterpartyFilter.js'

const CPS = [
  { id: 'a', name: 'ИП Примеров Пётр Петрович', inn: '500100732259', counterparty_number: 5, notes: 'Окна и фасады\r\nПрежнее наименование: ООО «Высотник-Тест»' },
  { id: 'b', name: 'ООО "СУ - 7"', inn: '7700000001', counterparty_number: 6, notes: 'Прежнее наименование: ООО «МС- 7»' },
  { id: 'c', name: 'ООО "Ромашка"', inn: '7700000002', counterparty_number: 7, notes: 'Просили писать на почту. Высотник рекомендовал' },
]
const index = formerNamesIndex(CPS)

test('Прежние названия берутся только из своих строк примечания', () => {
  assert.deepEqual(formerNames(CPS[0].notes), ['ООО «Высотник-Тест»'])
  assert.deepEqual(formerNames('Прежнее наименование: А\nтекст\nПрежнее наименование: Б'), ['А', 'Б'])
  assert.deepEqual(formerNames(null), [])
  assert.equal(index.has('c'), false, 'обычное примечание — не название')
})

test('Карточка находится по прежнему названию, новому и ИНН; без списка прежних — как раньше', () => {
  const found = (q, ix = index) => CPS.filter((cp) => counterpartyFits(cp, q, ix)).map((cp) => cp.id)
  assert.deepEqual(found('высотник'), ['a'])
  assert.deepEqual(found('тест высотник'), ['a'])
  assert.deepEqual(found('мс-7'), ['b'])
  assert.deepEqual(found('су-7'), ['b'], 'пробелы у дефиса не важны')
  assert.deepEqual(found('ООО «Ромашка»'), ['c'], 'кавычки не важны')
  assert.deepEqual(found('7700000002'), ['c'])
  assert.deepEqual(found('высотник', null), [])
  assert.deepEqual(found('«»'), [], 'одни знаки — не запрос')
  assert.equal(formerNameFor(index, 'a', 'высотник'), 'ООО «Высотник-Тест»')
  assert.equal(formerNameFor(index, 'a', 'примеров'), null, 'нашлось по новому названию — подпись не нужна')
})

test('Выбор в заявке на проверку: поиск по прежнему названию, оно же в подписи', () => {
  const options = counterpartyPickerOptions(CPS, null, index)
  const [hit, ...rest] = filterCounterpartyOptions(options, 'высотник')
  assert.equal(hit.value, 'a')
  assert.equal(rest.length, 0)
  assert.equal(counterpartyOptionMeta(hit), '№ 5 · ИНН 500100732259 · ранее ООО «Высотник-Тест»')
  assert.equal(filterCounterpartyOptions(counterpartyPickerOptions(CPS), 'высотник').length, 0)
})

test('Фильтр реестра договоров находит по прежнему названию', () => {
  const options = counterpartyFilterOptions(CPS.map((cp) => ({ counterparties: cp })), [], [], index)
  assert.deepEqual(options.filter((o) => matchCounterpartyOption(o, 'высотник')).map((o) => o.value), ['a'])
})
