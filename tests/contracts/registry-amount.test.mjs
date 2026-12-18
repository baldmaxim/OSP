// Одно число «Сумма» реестра договоров (registryAmount, 18.12.2026): действующая сумма документа. Её берут строка договора, строка ДС,
// карточка телефона и сортировка по столбцу «Сумма» — одна функция на все четыре места.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildDocIndex, contractActualAmount, effectiveDocumentAmount, registryAmount } from '../../src/utils/contractAmendments.js'

const doc = (id, display_id, extra) => ({
  id, display_id, status: 'completed', deleted_at: null, record_type: 'dp', parent_contract_id: null,
  contract_amount: null, psdc_total: null, changed_fields: [], ...extra,
})
const amountOf = (rows, id) => registryAmount(rows.find((r) => r.id === id), buildDocIndex(rows.filter((r) => !r.deleted_at)))

describe('registryAmount: действующая сумма документа', () => {
  it('без ДС — сумма самого документа: ручная; применённая ПСДЦ важнее ручной', () => {
    assert.equal(amountOf([doc('c', 1, { contract_amount: 5_000_000 })], 'c'), 5_000_000)
    assert.equal(amountOf([doc('c', 1, { contract_amount: 5_000_000, psdc_total: 6_000_000 })], 'c'), 6_000_000)
    assert.equal(amountOf([doc('c', 1, { contract_amount: '0' })], 'c'), 0, 'нулевая сумма — значение, а не «нет суммы»')
  })

  it('суммы нет совсем — null («—» в таблице), а не 0', () => {
    assert.equal(amountOf([doc('c', 1)], 'c'), null)
    assert.equal(amountOf([doc('c', 1, { contract_amount: '' })], 'c'), null)
    // Есть ДС, но и у договора, и у ДС суммы нет — тоже «нет суммы».
    const rows = [doc('c', 1), doc('d', 2, { record_type: 'ds_vor', parent_contract_id: 'c', changed_fields: ['end_date'] })]
    assert.equal(amountOf(rows, 'c'), null)
  })

  it('завершённое ДС на изменение ВОР заменяет сумму ветки: договор показывает новую сумму', () => {
    const rows = [
      doc('c', 1, { contract_amount: 10_000_000 }),
      doc('d', 2, { record_type: 'ds_vor', parent_contract_id: 'c', contract_amount: 12_000_000, changed_fields: ['contract_amount'] }),
    ]
    assert.equal(amountOf(rows, 'c'), 12_000_000)
    assert.equal(amountOf(rows, 'c'), contractActualAmount(rows[0], buildDocIndex(rows)))
  })

  it('незавершённое ДС суммы не меняет; завершённые доп. работы прибавляются, незавершённые — нет', () => {
    const rows = [
      doc('c', 1, { contract_amount: 5_000_000, psdc_total: 6_000_000 }),
      doc('d', 2, { record_type: 'ds_vor', parent_contract_id: 'c', status: 'in_work', contract_amount: 9_000_000, changed_fields: ['contract_amount'] }),
      doc('x', 3, { record_type: 'ds_extra', parent_contract_id: 'c', contract_amount: 1_000_000 }),
      doc('y', 4, { record_type: 'ds_extra', parent_contract_id: 'c', status: 'in_work', contract_amount: 7_000_000 }),
    ]
    assert.equal(amountOf(rows, 'c'), 7_000_000)
  })

  it('удалённое ДС в расчёт не входит: у договора остаётся его сумма', () => {
    const rows = [
      doc('c', 1, { contract_amount: 10_000_000 }),
      doc('d', 2, { record_type: 'ds_vor', parent_contract_id: 'c', contract_amount: 12_000_000, changed_fields: ['contract_amount'], deleted_at: '2026-10-01' }),
    ]
    assert.equal(amountOf(rows, 'c'), 10_000_000)
  })

  it('строка ДС — своя сумма документа; ДС без договора — тоже', () => {
    const rows = [
      doc('c', 1, { contract_amount: 10_000_000 }),
      doc('x', 3, { record_type: 'ds_extra', parent_contract_id: 'c', contract_amount: 1_000_000 }),
      doc('o', 4, { record_type: 'ds_vor', parent_contract_id: 'нет такого', contract_amount: 3_000_000 }),
    ]
    assert.equal(amountOf(rows, 'x'), 1_000_000)
    assert.equal(amountOf(rows, 'x'), effectiveDocumentAmount(rows[1]))
    assert.equal(amountOf(rows, 'o'), 3_000_000)
    assert.equal(amountOf(rows, 'c'), 11_000_000, 'завершённые доп. работы прибавляются к договору')
  })

  it('нет документа или индекса — сумма самого документа / null', () => {
    assert.equal(registryAmount(null, null), null)
    assert.equal(registryAmount(doc('c', 1, { contract_amount: 2 }), null), 2)
  })
})
