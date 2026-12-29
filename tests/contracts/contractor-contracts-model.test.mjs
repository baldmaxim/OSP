// Раздел «Договоры» кабинета подрядчика: правила и расчёт (pages/contractor-contracts/model). Без базы и браузера.
// Ожидаемые стоимости строк считаются независимой арифметикой tests/psdc/lib/decimal.mjs, как это делает функция базы.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { dec, mul, add, round, fixed } from '../psdc/lib/decimal.mjs'
import {
  actBlock, actTitle, buildContracts, checkAct, checkRequest, derive, dmTotalsOf, formName, gapText, periodsFor, requestBlock,
  requestMissing, requestTitle, sumTotals, totalsOf,
} from '../../src/pages/contractor-contracts/model/contracts.js'
import { buildPart } from '../../src/pages/contractor-contracts/model/pdc.js'
import { mulDiv, toKopecks, toQtyUnits, vatIn, vatOnTop } from '../../src/pages/contractor-contracts/model/money.js'
import {
  money, nextPeriod, parseQty, pct, periodLabel, periodRange, qty, ruDate, todayIso,
} from '../../src/pages/contractor-contracts/model/format.js'

// ── Придуманные документы и строки ──────────────────────────────────────────

let seq = 0
const doc = (id, over = {}) => ({
  id, display_id: ++seq, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', deleted_at: null,
  contract_number: id, contract_date: '2026-03-02', contract_amount: null, psdc_total: null, psdc_applied_id: null, currency: 'RUB',
  vat_rate: '22.00', amount_includes_vat: true, changed_fields: [], work_name: 'Отделка', work_start_date: '2026-04-01',
  work_end_date: '2026-12-31', tender_id: null, object_id: 'obj', objects: { id: 'obj', name: 'Объект А', address: 'ул. Первая, 1' },
  ...over,
})
const change = (id, parent, over = {}) => doc(id, { record_type: 'ds_vor', parent_contract_id: parent, root_contract_id: 'c', ...over })
const extra = (id, over = {}) => doc(id, { record_type: 'ds_extra', parent_contract_id: 'c', root_contract_id: 'c', ...over })
const applied = (psdc, total) => ({ psdc_applied_id: psdc, psdc_total: total })
const contractOf = (docs, engineers = new Map()) => buildContracts({ docs, engineers })[0]

// Строка процесса так, как её отдаёт psdc_get_rows: стоимости — строками, посчитанными по формулам ПСДЦ.
function work(id, { volume = '1', materialPrice = '0', workPrice = '0', dm = false, norm = null, parent = 's1', ...over } = {}) {
  const I = round(dec(volume), 5)
  const J = round(dec(materialPrice), 2)
  const L = round(dec(workPrice), 2)
  const K = round(mul(I, J), 2)
  const M = round(mul(I, L), 2)
  return {
    id, logical_line_id: `line-${id}`, row_kind: 'process', number: `1.${id}`, name: `Работа ${id}`, unit: 'м2', consumption_norm: norm,
    volume: fixed(I, 5), material_price: fixed(J), material_cost: fixed(K), work_price: fixed(L), work_cost: fixed(M),
    unit_price: fixed(add(J, L)), total_cost: fixed(dm ? M : add(K, M)), is_customer_material: dm, materials: null, manufacturer: null,
    parent_section_id: parent, legacy_deleted: false, ...over,
  }
}
const section = (id, number, parent = null) => ({ id, logical_line_id: `line-${id}`, row_kind: 'section', number, name: `Раздел ${number}`, parent_section_id: parent, legacy_deleted: false })
const totalOfRows = (rows) => fixed(rows.filter((r) => r.row_kind === 'process' && !r.legacy_deleted).reduce((s, r) => add(s, dec(r.total_cost)), dec('0')))
const pdcOf = (rows, { rate = '22', included = true, changes = null } = {}) => ({ total: totalOfRows(rows), vatRate: rate, vatIncluded: included, rows, changes })

// Договор с одной частью и прочитанной ПДЦ.
function single(rows, { rate = '22.00', included = true, over = {}, pdc = {} } = {}) {
  const data = pdcOf([section('s1', '1'), ...rows], { rate, included, ...pdc })
  const contract = contractOf([doc('c', { vat_rate: rate, amount_includes_vat: included, ...applied('p', data.total), ...over })])
  const part = buildPart(contract.refs[0], data)
  return { contract, part, parts: [part] }
}

const act = (number, input, over = {}) => ({ number, state: 'draft', periodFrom: '2026-05-01', periodTo: '2026-05-31', input, ...over })
// Предъявление делает снимок строк, как хранилище: дальше акт читается из lines.
function present(contract, parts, acts, draft) {
  const lines = derive(contract, parts, { acts: [...acts, draft], requests: [] }).actLines(draft)
  return [...acts, { ...draft, state: 'presented', input: undefined, lines }]
}
function presentAll(contract, parts, inputs, over = {}) {
  return inputs.reduce((acts, input, i) => present(contract, parts, acts, act(i + 1, input, over)), [])
}
const amounts = (acts) => acts.map((a) => a.lines.reduce((s, l) => s + l.amount, 0))
const sumOf = (list) => list.reduce((s, v) => s + v, 0)

// ── Числа ───────────────────────────────────────────────────────────────────

describe('деньги и количества', () => {
  it('значения базы читаются без потери копеек, строками и числами', () => {
    assert.equal(toKopecks('1234567890123.45'), 123456789012345)
    assert.equal(toKopecks(0.29), 29)
    assert.equal(toKopecks(-1.005e3), -100500)
    assert.equal(toKopecks('-0.01'), -1)
    assert.equal(toKopecks('2.675'), 268)
    assert.equal(toKopecks(''), null)
    assert.equal(toKopecks(null), null)
    assert.equal(toQtyUnits('1.23456'), 123456)
  })

  it('округление половины от нуля в обе стороны и без потери точности на больших объёмах', () => {
    assert.equal(mulDiv(5, 1, 10), 1)
    assert.equal(mulDiv(-5, 1, 10), -1)
    assert.equal(mulDiv(4, 1, 10), 0)
    // 1234567,89012 × 98765,43 — через double разошлось бы в копейках.
    assert.equal(mulDiv(123456789012, 9876543, 100000), Number((123456789012n * 9876543n + 50000n) / 100000n))
    assert.equal(vatIn(12200, 22), 2200)
    assert.equal(vatIn(3, 22), 1)
    assert.equal(vatOnTop(25, 22), 6)
  })

  it('введённое количество: пробелы, запятая и точка, до 5 знаков; остальное — не число', () => {
    for (const [raw, value] of [['', 0], ['  ', 0], ['1 234,5', 1234.5], ['0.30000', 0.3], [',5', 0.5], ['5,', 5], ['1,00001', 1.00001]]) assert.equal(parseQty(raw), value, raw)
    for (const raw of ['-1', '1,000001', '1e3', 'abc', '1.2.3', ',', '1234567890123456']) assert.ok(Number.isNaN(parseQty(raw)), raw)
  })

  it('подписи: неизвестная сумма, 5 знаков количества, пустые даты, периоды', () => {
    assert.equal(money(null), '—')
    assert.match(money(123456), /^1\s234,56$/)
    assert.equal(money(-5), '−0,05')
    assert.equal(qty('1.23456'), '1,23456')
    assert.equal(qty(-0), '0')
    assert.equal(qty(null), '—')
    assert.equal(pct(null, 5), '—')
    assert.equal(pct(1, 0), '0\u00a0%')
    assert.equal(ruDate(''), '')
    assert.equal(ruDate('2026-03-02'), '02.03.2026')
    assert.equal(todayIso(new Date(2026, 0, 5)), '2026-01-05')
    assert.equal(nextPeriod('2026-12'), '2027-01')
    assert.equal(periodLabel('2026-02'), 'февраль 2026')
    assert.equal(periodRange('2028-02'), '01.02.2028 – 29.02.2028')
  })
})

// ── Состав ПДЦ ──────────────────────────────────────────────────────────────

describe('состав договора и ПДЦ', () => {
  const base = () => doc('c', applied('p0', '100.00'))

  it('только договор', () => {
    const c = contractOf([base()])
    assert.deepEqual(c.refs, [{
      key: 'c', label: 'Основной договор', documentId: 'c', psdcId: 'p0', total: 10000, vatRate: 22, vatIncluded: true, changeNumber: null,
    }])
    assert.deepEqual([c.gaps, c.pending, c.amount], [[], [], 10000])
    assert.deepEqual(c.docs, [{ id: 'c', number: 'c' }])
  })

  it('завершённое ДС на изменение заменяет ПДЦ, на подписании — только упоминается', () => {
    const done = contractOf([base(), change('1', 'c', applied('p1', '130.00'))])
    assert.equal(done.refs.length, 1)
    assert.deepEqual([done.refs[0].psdcId, done.refs[0].documentId, done.refs[0].total, done.refs[0].changeNumber], ['p1', '1', 13000, '1'])
    assert.equal(done.refs[0].label, 'Основной договор, ПДЦ в редакции ДС № 1')

    for (const [status, shown] of [['awaiting_paper_sign', 'signing'], ['paused', 'paused']]) {
      const waiting = contractOf([base(), change('1', 'c', { ...applied('p1', '130.00'), status })])
      assert.deepEqual([waiting.refs[0].psdcId, waiting.refs[0].total, waiting.amount], ['p0', 10000, 10000])
      assert.deepEqual(waiting.pending, [{ number: '1', status: shown }])
      assert.deepEqual(waiting.docs.map((d) => d.id), ['c', '1'])
      assert.deepEqual(waiting.gaps, [])
    }
    const hidden = contractOf([base(), change('1', 'c', { status: 'in_work' })])
    assert.deepEqual([hidden.pending, hidden.docs.length], [[], 1])
  })

  it('цепочка из двух ДС обрывается на незавершённом', () => {
    const first = change('1', 'c', applied('p1', '110.00'))
    assert.equal(contractOf([base(), first, change('2', '1', applied('p2', '120.00'))]).refs[0].psdcId, 'p2')
    assert.equal(contractOf([base(), first, change('2', '1', { ...applied('p2', '120.00'), status: 'in_work' })]).refs[0].psdcId, 'p1')
    // Незавершённое первое ДС закрывает и всё, что после него.
    const blocked = [base(), change('1', 'c', { status: 'paused' }), change('2', '1', applied('p2', '120.00'))]
    assert.equal(contractOf(blocked).refs[0].psdcId, 'p0')
  })

  it('каждая завершённая ветка доп. работ — отдельная часть, незавершённая не входит', () => {
    const c = contractOf([
      base(), extra('1', applied('e1', '40.00')), extra('2', { status: 'awaiting_paper_sign', ...applied('e2', '7.00') }),
      extra('3', applied('e3', '5.00')), change('4', '3', applied('e4', '6.00')),
    ])
    assert.deepEqual(c.refs.map((r) => [r.key, r.psdcId, r.label]), [
      ['c', 'p0', 'Основной договор'], ['1', 'e1', 'ДС № 1, дополнительные работы'],
      ['3', 'e4', 'ДС № 3, дополнительные работы, ПДЦ в редакции ДС № 4'],
    ])
    assert.equal(c.amount, 10000 + 4000 + 600)
    assert.deepEqual(c.pending, [{ number: '2', status: 'signing' }])
  })

  it('часть без ПСДЦ названа, в сумму ПДЦ не входит, договор — «ПДЦ неполная»', () => {
    const c = contractOf([base(), extra('1', { contract_amount: '50.00' })])
    assert.deepEqual(c.gaps, [{ number: '1', reason: 'no-pdc' }])
    assert.deepEqual(c.refs.map((r) => r.psdcId), ['p0', null])
    const d = derive(c, null, undefined)
    assert.equal(d.pdc.own, 10000)
    assert.equal(c.amount, 15000)
    assert.equal(d.incomplete, true)
    // Без ПДЦ остался сам договор, а у доп. работ она есть.
    const mainless = contractOf([doc('c', { contract_amount: '10.00' }), extra('1', applied('e1', '40.00'))])
    assert.deepEqual(mainless.gaps, [{ number: null, reason: 'no-pdc' }])
  })

  it('ДС изменило цену без своей ПСДЦ — пометка с номером', () => {
    const c = contractOf([base(), change('7', 'c', { contract_amount: '120.00', changed_fields: ['contract_amount'] })])
    assert.deepEqual(c.gaps, [{ number: '7', reason: 'price-changed' }])
    assert.deepEqual([c.refs[0].psdcId, c.amount], ['p0', 12000])
    // Изменило только срок — ПДЦ остаётся полной.
    assert.deepEqual(contractOf([base(), change('7', 'c', { changed_fields: ['work_end_date'] })]).gaps, [])
  })

  it('ДС изменило НДС или валюту без своей ПСДЦ — своя пометка; изменило и цену — одна, названо и то и другое', () => {
    for (const over of [{ vat_rate: '10.00', changed_fields: ['vat_rate'] }, { amount_includes_vat: false, changed_fields: ['amount_includes_vat'] },
      { currency: 'USD', changed_fields: ['currency'] }]) {
      const c = contractOf([base(), change('1', 'c', over)])
      assert.deepEqual(c.gaps, [{ number: '1', reason: 'terms-changed' }], over.changed_fields[0])
      // Суммы остаются по снимку ПДЦ: и валюта, и НДС — прежние.
      assert.deepEqual([c.currency, c.refs[0].vatRate, c.refs[0].vatIncluded], ['RUB', 22, true])
      assert.equal(gapText(c.gaps[0]), 'ДС № 1 изменило НДС или валюту, ПДЦ ещё не обновлена')
    }
    const both = contractOf([base(), change('1', 'c', { currency: 'USD', contract_amount: '5.00', changed_fields: ['currency', 'contract_amount'] })])
    assert.deepEqual(both.gaps, [{ number: '1', reason: 'price-terms-changed' }])
    assert.equal(gapText(both.gaps[0]), 'ДС № 1 изменило цену, НДС или валюту, ПДЦ ещё не обновлена')
  })

  it('часть с ПДЦ в другой валюте в суммы не входит и названа; единственная ПДЦ в своей валюте — входит', () => {
    const usd = extra('7', { currency: 'USD', ...applied('e7', '100.00') })
    const c = contractOf([base(), usd, extra('8', applied('e8', '5.00'))])
    assert.equal(c.currency, 'RUB')
    assert.deepEqual(c.refs.map((r) => [r.psdcId, r.total, r.otherCurrency]), [['p0', 10000, undefined], [null, null, 'USD'], ['e8', 500, undefined]])
    assert.deepEqual(c.gaps, [{ number: '7', reason: 'other-currency', currency: 'USD' }])
    assert.equal(gapText(c.gaps[0]), 'ДС № 7 — ПДЦ в другой валюте (USD), в суммы не входит')
    const d = derive(c, null, undefined)
    assert.deepEqual([d.pdc.own, d.pdc.currency, d.incomplete], [10500, 'RUB', true])
    // Основной договор без ПДЦ: валюту задаёт первая часть с ПДЦ, и складывать ей не с чем.
    const only = contractOf([doc('c', { contract_amount: '10' }), usd])
    assert.deepEqual([only.currency, only.refs[1].psdcId, only.gaps.map((g) => g.reason)], ['USD', 'e7', ['no-pdc']])
    // Основной договор в другой валюте, чем доп. работы: его суммы остаются, чужие — нет.
    const main = contractOf([doc('c', { currency: 'USD', ...applied('p0', '100.00') }), extra('7', applied('e7', '100.00'))])
    assert.deepEqual([main.currency, main.gaps], ['USD', [{ number: '7', reason: 'other-currency', currency: 'RUB' }]])
  })

  it('валюта договора — у документа, чья ПДЦ выбрана; без ПДЦ — действующая', () => {
    const usd = { currency: 'USD', changed_fields: ['currency'] }
    // ДС принесло и валюту, и ПДЦ.
    assert.equal(contractOf([base(), change('1', 'c', { ...usd, ...applied('p1', '5.00') })]).currency, 'USD')
    // ДС со своей ПДЦ валюту не меняло — она наследуется, даже если в строке документа записана другая.
    assert.equal(contractOf([base(), change('1', 'c', { currency: 'USD', ...applied('p1', '5.00') })]).currency, 'RUB')
    // Следующее ДС сменило валюту без ПДЦ: суммы прежней ведомости — в прежней.
    assert.equal(contractOf([base(), change('1', 'c', applied('p1', '5.00')), change('2', '1', usd)]).currency, 'RUB')
    assert.equal(contractOf([doc('c', { contract_amount: '10' }), change('1', 'c', usd)]).currency, 'USD')
  })

  it('ДС № 1 без ПДЦ, ДС № 2 с полной ПДЦ — пометки нет', () => {
    const c = contractOf([
      base(), change('1', 'c', { contract_amount: '120.00', changed_fields: ['contract_amount'] }),
      change('2', '1', applied('p2', '125.00')),
    ])
    assert.deepEqual([c.refs[0].psdcId, c.gaps], ['p2', []])
  })

  it('нет ни одной ПДЦ — сумма договора и без пометок; суммы нет — null', () => {
    const c = contractOf([doc('c', { contract_amount: '15.50' }), extra('1')])
    assert.deepEqual([c.amount, c.gaps, c.refs.map((r) => r.psdcId)], [1550, [], [null, null]])
    const d = derive(c, null, undefined)
    assert.deepEqual([d.pdc, d.done, d.loaded], [null, 0, true])
    assert.equal(actBlock(c, d), 'Нет ПДЦ договора')
    assert.equal(requestBlock(c, d), 'Нет ПДЦ договора')
    assert.equal(contractOf([doc('c')]).amount, null)
  })

  it('видны только «на подписании», «приостановлен», «завершено» и только договоры', () => {
    const docs = ['new_request', 'in_work', 'awaiting_paper_sign', 'paused', 'completed'].map((status) => doc(status, { status }))
    docs.push(doc('удалён', { deleted_at: '2026-01-01' }), change('1', 'in_work'), doc('без договора', { record_type: 'ds_vor' }))
    assert.deepEqual(buildContracts({ docs, engineers: new Map() }).map((c) => [c.id, c.status]), [
      ['awaiting_paper_sign', 'signing'], ['paused', 'paused'], ['completed', 'signed'],
    ])
  })

  it('пустые номер, дата, объект, тендер, предмет и сроки', () => {
    const c = contractOf([doc('c', {
      contract_number: null, contract_date: null, object_id: null, objects: null, work_name: null, work_start_date: null,
      work_end_date: null, currency: null,
    })])
    assert.deepEqual(
      [c.number, c.date, c.object, c.subject, c.start, c.end, c.engineer, c.currency],
      ['', '', { id: null, name: 'Объект не указан', address: '' }, '', '', '', null, 'RUB'],
    )
  })

  it('действующие условия берутся из завершённых ДС, инженер — из тендера договора', () => {
    const engineer = { name: 'Инженер Проверочный', phone: '+7 000 000-00-00' }
    const c = contractOf([
      doc('c', { tender_id: 't' }),
      change('1', 'c', { work_end_date: '2027-03-31', work_name: 'Отделка и фасад', changed_fields: ['work_end_date', 'work_name'] }),
    ], new Map([['t', engineer]]))
    assert.deepEqual([c.end, c.subject, c.engineer], ['2027-03-31', 'Отделка и фасад', engineer])
  })

  it('режим НДС непрочитанной части — по правилу psdc_document_vat', () => {
    const c = contractOf([
      doc('c', { vat_rate: '20.00', amount_includes_vat: false }),
      change('1', 'c', { ...applied('p1', '1.00'), vat_rate: '22.00', amount_includes_vat: true, changed_fields: ['vat_rate'] }),
      extra('2', { ...applied('e', '1.00'), vat_rate: null }),
    ])
    assert.deepEqual(c.refs.map((r) => [r.vatRate, r.vatIncluded]), [[22, false], [null, true]])
  })
})

// ── Строки, материалы, разделы ──────────────────────────────────────────────

describe('строки ПДЦ', () => {
  it('прочитанные части отдаются как есть, пока ничего не прочитано — пустой список', () => {
    const { contract, parts } = single([work('a')])
    assert.deepEqual(derive(contract, null, undefined).parts, [])
    assert.equal(derive(contract, parts, undefined).parts, parts)
  })

  it('норма 1, другая, пустая и 0; ДМ; цена без текста; отрицательная цена; отброшенные строки', () => {
    const { part } = single([
      work('a', { volume: '10', materialPrice: '100', workPrice: '50', norm: '1.00', materials: 'Плитка', manufacturer: 'Завод' }),
      work('b', { volume: '1.23456', materialPrice: '100', norm: '1.05', materials: 'Клей' }),
      work('e', { volume: '2', materialPrice: '10' }),
      work('z', { volume: '3', materialPrice: '10', norm: '0.00', materials: 'Крепёж' }),
      work('dm', { volume: '2', materialPrice: '500', workPrice: '30', dm: true }),
      work('neg', { volume: '2', materialPrice: '-5', workPrice: '-1' }),
      work('plain', { volume: '2', workPrice: '7' }),
      work('gone', { legacy_deleted: true }),
      work('blank', { row_kind: null }),
    ])
    const by = Object.fromEntries(part.rows.map((r) => [r.id, r]))
    assert.deepEqual(part.rows.map((r) => r.id), ['a', 'b', 'e', 'z', 'dm', 'neg', 'plain'])
    assert.deepEqual([by.a.norm, by.a.need, by.a.matUnitPrice, by.a.total, by.a.maker], [1, 10, 10000, 150000, 'Завод'])
    assert.deepEqual([by.b.norm, by.b.need, by.b.volumeText], [1.05, 1.29629, '1.23456'])
    assert.deepEqual([by.e.norm, by.e.need, by.e.material, by.e.hasMaterial], [1, 2, 'Материал не указан в ПДЦ', true])
    // Нулевая норма: количество 0, деления на него нет, цена единицы — цена позиции.
    assert.deepEqual([by.z.need, by.z.matUnitPrice, by.z.matCost], [0, 1000, 3000])
    assert.deepEqual([by.dm.dm, by.dm.unitPrice, by.dm.total, by.dm.matCost], [true, 3000, 6000, 100000])
    assert.deepEqual([by.neg.unitPrice, by.neg.total, by.neg.matCost], [-600, -1200, -1000])
    assert.deepEqual([by.plain.hasMaterial, by.plain.material], [false, ''])
    assert.deepEqual([by.a.documentId, by.a.partKey, by.a.logicalLineId, by.a.code], ['c', 'c', 'line-a', '1.a'])
  })

  it('разделы вложены, строка без раздела попадает в «Без раздела», номера частей повторяются', () => {
    const main = [section('s1', '1'), section('s11', '1.1', 's1'), work('a', { parent: 's11', workPrice: '1' }), work('b', { parent: null, workPrice: '2' })]
    const added = [section('t1', '1'), work('c2', { parent: 't1', workPrice: '4' })]
    const contract = contractOf([doc('c', applied('p', totalOfRows(main))), extra('1', applied('e', totalOfRows(added)))])
    const parts = [buildPart(contract.refs[0], pdcOf(main)), buildPart(contract.refs[1], pdcOf(added))]
    assert.deepEqual(parts[0].sections.map((s) => [s.num, s.name, s.depth, s.parentId]), [
      ['', 'Без раздела', 0, null], ['1', 'Раздел 1', 0, null], ['1.1', 'Раздел 1.1', 1, 's1'],
    ])
    const d = derive(contract, parts, undefined)
    assert.deepEqual(d.rowsBySection.get('s11').map((r) => r.id), ['a'])
    assert.equal(d.rowsBySection.get('s1'), undefined)
    assert.deepEqual(d.subtreeRows.get('s1').map((r) => r.id), ['a'])
    assert.deepEqual(d.rowsBySection.get('t1').map((r) => r.id), ['c2'])
    assert.deepEqual(d.rowsBySection.get(parts[0].sections[0].id).map((r) => r.id), ['b'])
    assert.equal(totalsOf(d, d.subtreeRows.get('s1')).own, 100)
    assert.equal(totalsOf(d, d.rows).own, 700)
  })

  it('отметка «ДС № N»: новая строка и изменённые поля; прочие изменения не отмечаются', () => {
    const rows = [section('s1', '1'), work('new'), work('price'), work('moved'), work('same')]
    const changes = { rows: {
      new: { status: 'new', fields: [] }, price: { status: 'changed', fields: ['work_price', 'work_cost'] },
      moved: { status: 'changed', fields: ['number', 'comment'] }, same: { status: 'same', fields: [] },
    } }
    const contract = contractOf([doc('c'), change('2', 'c', applied('p', totalOfRows(rows)))])
    const part = buildPart(contract.refs[0], pdcOf(rows, { changes }))
    assert.deepEqual(part.rows.map((r) => r.changed), ['ДС № 2', 'ДС № 2', '', ''])
    // psdc_compare не ответила — отметок нет.
    assert.deepEqual(buildPart(contract.refs[0], pdcOf(rows)).rows.map((r) => r.changed), ['', '', '', ''])
    // Документ без номера тоже отмечает, а ПДЦ самого договора — нет.
    const nameless = contractOf([doc('c'), change('2', 'c', { contract_number: null, ...applied('p', '0.00') })])
    assert.equal(nameless.refs[0].changeNumber, 'б/н')
    const own = contractOf([doc('c', applied('p', totalOfRows(rows)))])
    assert.deepEqual(buildPart(own.refs[0], pdcOf(rows, { changes })).rows.map((r) => r.changed), ['', '', '', ''])
  })
})

// ── НДС и итоги ─────────────────────────────────────────────────────────────

describe('НДС и итоги', () => {
  const rows = () => [work('a', { volume: '3', materialPrice: '100', workPrice: '22' }), work('dm', { volume: '1', materialPrice: '900', workPrice: '0.01', dm: true })]
  const totals = (options) => {
    const { contract, parts } = single(rows(), options)
    const d = derive(contract, parts, undefined)
    return { d, t: d.pdc }
  }
  const pick = (t) => [t.mode, t.rate, t.own, t.net, t.vat, t.gross, t.unknown]

  it('цены с НДС: НДС внутри суммы', () => {
    const { d, t } = totals()
    assert.deepEqual(pick(t), ['with', 22, 36601, 30001, 6600, 36601, []])
    assert.deepEqual([t.materials, t.works, t.done], [30000, 6601, 0])
    assert.deepEqual(totalsOf(d, d.rows), t)
  })

  it('цены без НДС: НДС сверху', () => {
    assert.deepEqual(pick(totals({ included: false }).t), ['without', 22, 36601, 36601, 8052, 44653, []])
  })

  it('ставка 0 — «без НДС» независимо от признака', () => {
    for (const included of [true, false]) assert.deepEqual(pick(totals({ rate: '0.00', included }).t), ['without', 0, 36601, 36601, 0, 36601, []])
  })

  it('без ставки: у цен с НДС неизвестно «без НДС», у цен без НДС — «всего»', () => {
    assert.deepEqual(pick(totals({ rate: null }).t), ['with', null, 36601, null, null, 36601, ['c']])
    assert.deepEqual(pick(totals({ rate: null, included: false }).t), ['without', null, 36601, 36601, null, null, ['c']])
  })

  it('у прочитанной части режим берётся из снимка ПСДЦ, а не из документа', () => {
    const data = pdcOf([section('s1', '1'), work('a', { workPrice: '120' })], { rate: '20', included: false })
    const contract = contractOf([doc('c', applied('p', data.total))])
    assert.deepEqual(pick(derive(contract, null, undefined).pdc).slice(0, 2), ['with', 22])
    assert.deepEqual(pick(derive(contract, [buildPart(contract.refs[0], data)], undefined).pdc).slice(0, 2), ['without', 20])
  })

  it('смешанные части: общий итог «без НДС», материалы и работы приведены к нему', () => {
    const main = [section('s1', '1'), work('a', { materialPrice: '100', workPrice: '22' })]
    const added = [section('t1', '1'), work('b', { parent: 't1', materialPrice: '30', workPrice: '20' })]
    const contract = contractOf([
      doc('c', applied('p', '122.00')), extra('1', { ...applied('e', '50.00'), amount_includes_vat: false }),
    ])
    const parts = [buildPart(contract.refs[0], pdcOf(main)), buildPart(contract.refs[1], pdcOf(added, { included: false }))]
    const t = derive(contract, parts, undefined).pdc
    assert.deepEqual(pick(t), ['mixed', 22, null, 15000, 3300, 18300, []])
    assert.deepEqual([t.materials, t.works], [8197 + 3000, 1803 + 2000])
    assert.equal(t.materials + t.works, t.net)
    // Непрочитанные части складываются так же.
    assert.equal(derive(contract, null, undefined).pdc.net, 15000)
  })

  it('смешанный режим без ставки: вместо общего итога прочерк с номером договора', () => {
    const one = totals({ rate: null }).t
    const two = totals({ included: false }).t
    const all = sumTotals([one, { ...two, unknown: [] }])
    assert.deepEqual([all.mode, all.own, all.net, all.vat, all.unknown], ['mixed', null, null, null, ['c']])
    assert.equal(all.materials, null)
  })

  it('разные ставки в одном режиме складываются в нём, вложенная сумма — тоже', () => {
    const a = totals().t
    const b = totals({ rate: '20.00' }).t
    const same = sumTotals([a, b])
    assert.deepEqual([same.mode, same.rate, same.own, same.vat], ['with', null, 73202, 6600 + 6100])
    const mixed = sumTotals([same, totals({ included: false }).t])
    assert.deepEqual([mixed.mode, mixed.net], ['mixed', same.net + 36601])
    assert.equal(mixed.materials, same.netMaterials + 30000)
  })

  it('разные валюты не складываются; пустой список — null', () => {
    const t = totals().t
    const other = sumTotals([t, { ...t, currency: 'USD' }])
    assert.deepEqual([other.currency, other.own, other.net, other.vat, other.gross, other.done, other.materials], [null, null, null, null, null, null, null])
    assert.equal(sumTotals([other, t]).own, null)
    assert.equal(sumTotals([]), null)
    assert.equal(sumTotals([null, t]).own, 36601)
  })

  it('копейки на больших объёмах', () => {
    const { contract, parts } = single([work('a', { volume: '123456.78901', workPrice: '98765.43' })])
    const d = derive(contract, parts, undefined)
    assert.equal(d.pdc.own, toKopecks(fixed(round(mul(dec('123456.78901'), dec('98765.43')), 2))))
    assert.equal(d.rows[0].total, d.pdc.own)
  })

  it('материалы СУ-10 складываются по тем же правилам НДС', () => {
    const rows = () => [work('a', { volume: '1', materialPrice: '1220', dm: true }), work('b', { volume: '1', materialPrice: '5' })]
    const dmOf = (options) => {
      const { contract, parts } = single(rows(), options)
      const derived = derive(contract, parts, { acts: [], requests: [] })
      return dmTotalsOf(derived, derived.rows)
    }
    const withVat = dmOf()
    const without = dmOf({ rate: '22.00', included: false })
    assert.deepEqual([withVat.mode, withVat.own, without.mode, without.own], ['with', 122000, 'without', 122000])
    // Разные режимы — «без НДС»: 1 000,00 из суммы с НДС и 1 220,00 как есть.
    const both = sumTotals([withVat, without])
    assert.deepEqual([both.mode, both.own, both.net, both.materials], ['mixed', null, 222000, 222000])
    assert.equal(sumTotals([dmOf({ rate: null }), without]).net, null)
  })

  it('пустой отбор строк даёт нули в режиме договора', () => {
    const { contract, parts } = single(rows(), { included: false })
    assert.deepEqual(pick(totalsOf(derive(contract, parts, undefined), [])), ['without', 22, 0, 0, 0, 0, []])
  })
})

// ── Акты ────────────────────────────────────────────────────────────────────

describe('акты КС', () => {
  it('договор без строк и без предъявленных актов — не «Работы выполнены»', () => {
    const empty = single([])
    const d = derive(empty.contract, empty.parts, undefined)
    assert.deepEqual([d.rows.length, d.loaded, d.finished], [0, true, false])
    const bare = derive(contractOf([doc('c', { contract_amount: '10.00' })]), null, undefined)
    assert.deepEqual([bare.loaded, bare.finished], [true, false])
  })

  const split = (row, volumes) => {
    const { contract, parts } = single([row])
    const acts = presentAll(contract, parts, volumes.map((v) => ({ [row.id]: v })))
    return { contract, parts, acts, sums: amounts(acts), d: derive(contract, parts, { acts, requests: [] }) }
  }

  it('материал 0,01 и работа 0,01 при объёме 0,5: весь объём и половинами', () => {
    const row = () => work('a', { volume: '0.5', materialPrice: '0.01', workPrice: '0.01' })
    assert.deepEqual(split(row(), ['0,5']).sums, [2])
    const halves = split(row(), ['0,25', '0,25'])
    assert.equal(sumOf(halves.sums), halves.d.rows[0].total)
    assert.equal(halves.d.finished, true)
  })

  it('10,01 двумя актами по 0,5', () => {
    const { sums, d } = split(work('a', { volume: '1', workPrice: '10.01' }), ['0,5', '0,5'])
    assert.deepEqual(sums, [501, 500])
    assert.equal(d.done, 1001)
  })

  it('10,01 и объём 2,001: четыре акта по 0,5 и закрывающий 0,001', () => {
    const { sums, d } = split(work('a', { volume: '2.001', workPrice: '10.01' }), ['0,5', '0,5', '0,5', '0,5', '0,001'])
    assert.deepEqual(sums, [501, 500, 501, 500, 1])
    assert.equal(sumOf(sums), d.rows[0].total)
    assert.deepEqual([d.presented('a'), d.presented('a', 3), d.presentedAmount('a', 3), d.finished], [2.001, 1, 1001, true])
  })

  it('отрицательная цена: сумма актов равна строке, «выполнено» считается по объёмам', () => {
    const { sums, d } = split(work('a', { volume: '1', workPrice: '-10.01' }), ['0,5', '0,5'])
    assert.deepEqual(sums, [-501, -500])
    const half = split(work('a', { volume: '1', workPrice: '-10.01' }), ['0,5'])
    assert.equal(half.d.finished, false)
    assert.equal(d.finished, true)
  })

  it('случайные разбиения: сумма актов всегда равна строке ПДЦ', () => {
    let state = 20261229
    const random = (n) => { state = (state * 48271) % 2147483647; return state % n }
    const price = () => fixed({ n: BigInt(random(3) === 0 ? -random(100000) : random(2000000000)), s: 2 })
    let cases = 0
    for (; cases < 1500; cases += 1) {
      const units = 1 + random(random(3) === 0 ? 2000000000 : random(2) === 0 ? 400 : 300000)
      const dm = random(4) === 0
      const row = work('a', { volume: fixed({ n: BigInt(units), s: 5 }, 5), materialPrice: price(), workPrice: price(), dm })
      const volumes = []
      let left = units
      for (let parts = random(7); parts > 0 && left > 1; parts -= 1) {
        const take = 1 + random(left - 1)
        volumes.push(take)
        left -= take
      }
      volumes.push(left)
      const { sums, d } = split(row, volumes.map((v) => fixed({ n: BigInt(v), s: 5 }, 5)))
      assert.equal(sumOf(sums), toKopecks(row.total_cost), `${row.volume} × ${row.unit_price}, ДМ ${dm}: ${volumes}`)
      assert.equal(d.done, toKopecks(row.total_cost))
      assert.equal(d.finished, true)
    }
    assert.equal(cases, 1500)
  })

  it('строка акта — снимок позиции с режимом НДС части; предъявленный акт не пересчитывается', () => {
    const { contract, parts } = single([work('a', { volume: '4', materialPrice: '100', workPrice: '22' }), work('b', { workPrice: '1' })])
    const draft = act(1, { a: '1,5', b: '0', чужая: '3' }, { sources: { a: 'xlsx' } })
    const d = derive(contract, parts, { acts: [draft], requests: [] })
    assert.deepEqual(d.actLines(draft), [{
      documentId: 'c', psdcRowId: 'a', logicalLineId: 'line-a', number: '1.a', name: 'Работа a', unit: 'м2', isCustomerMaterial: false,
      vatRate: 22, vatIncluded: true, volume: 1.5, volumePdc: 4, unitPrice: 12200, amount: 18300, source: 'xlsx',
    }])
    assert.equal(d.draftAct, draft)
    assert.deepEqual([d.done, d.presented('a')], [0, 0])
    const lines = [{ ...d.actLines(draft)[0], amount: 1, source: 'manual' }]
    const sent = { ...draft, state: 'presented', input: undefined, lines }
    const after = derive(contract, parts, { acts: [sent], requests: [] })
    assert.equal(after.actLines(sent), lines)
    assert.equal(after.actTotals(sent).own, 1)
    assert.deepEqual([after.done, after.pdc.done, totalsOf(after, after.rows).done, after.draftAct], [1, 1, 1, null])
  })

  it('превышение остатка и не число; нулевой объём предъявить нельзя', () => {
    const { contract, parts } = single([
      work('a', { volume: '1', workPrice: '10' }), work('b', { volume: '0', workPrice: '10' }), work('c2', { volume: '1', workPrice: '10' }),
    ])
    const acts = presentAll(contract, parts, [{ a: '0,6' }])
    const draft = act(2, { a: '0,40001', b: '0,00001', c2: 'x' })
    const d = derive(contract, parts, { acts: [...acts, draft], requests: [] })
    const check = checkAct(d, draft)
    assert.deepEqual([check.count, check.over, check.bad], [2, ['a', 'b'], ['c2']])
    assert.equal(check.total.own, d.actTotals(draft).own)
    assert.deepEqual(checkAct(d, act(2, { a: '0,4', c2: '1' })).over, [])
    // «Выполнено» — по всем позициям с объёмом, нулевая не мешает.
    const all = present(contract, parts, acts, act(2, { a: '0,4', c2: '1' }))
    assert.equal(derive(contract, parts, { acts: all, requests: [] }).finished, true)
    assert.equal(derive(contract, parts, { acts, requests: [] }).finished, false)
  })

  it('КС-3: за период, с начала года и с начала работ — суммы актов, НДС складывается по актам', () => {
    const { contract, parts } = single([work('a', { volume: '10', workPrice: '0.03' })])
    let acts = present(contract, parts, [], act(1, { a: '1' }, { periodFrom: '2025-12-01' }))
    acts = present(contract, parts, acts, act(2, { a: '1' }, { periodFrom: '2026-01-01' }))
    const draft = act(3, { a: '1' }, { periodFrom: '2026-02-01' })
    const d = derive(contract, parts, { acts: [...acts, draft], requests: [] })
    const v = d.ks3(draft)
    assert.deepEqual([v.period.own, v.year.own, v.start.own], [3, 6, 9])
    // НДС трёх актов по 3 копейки — 1 + 1 + 1, а от суммы 9 копеек было бы 2.
    assert.deepEqual([v.period.vat, v.year.vat, v.start.vat], [1, 2, 3])
    const second = d.ks3(acts[1])
    assert.deepEqual([second.period.own, second.year.own, second.start.own], [3, 3, 6])
  })

  it('НДС акта считается по частям с одним режимом и ставкой; смешанный договор — без НДС', () => {
    const main = [section('s1', '1'), work('a', { workPrice: '0.03' }), work('b', { workPrice: '0.03' })]
    const added = [section('t1', '1'), work('x', { parent: 't1', workPrice: '100' })]
    const contract = contractOf([doc('c', applied('p', '0.06')), extra('1', { ...applied('e', '100.00'), amount_includes_vat: false })])
    const parts = [buildPart(contract.refs[0], pdcOf(main)), buildPart(contract.refs[1], pdcOf(added, { included: false }))]
    const d = derive(contract, parts, undefined)
    // 6 копеек одной группой: НДС 1, а построчно было бы 2.
    assert.equal(d.actTotals(act(1, { a: '1', b: '1' })).vat, 1)
    const mixed = d.actTotals(act(1, { a: '1', b: '1', x: '1' }))
    assert.deepEqual([mixed.mode, mixed.own, mixed.net, mixed.vat, mixed.gross], ['mixed', null, 10005, 2201, 12206])
    const empty = d.actTotals(act(1, {}))
    assert.deepEqual([empty.mode, empty.own, empty.vat], ['with', 0, 0])
  })

  it('предъявленное в договоре без ставки НДС и в смешанной смете приводится к «без НДС»', () => {
    const { contract, parts } = single([work('a', { volume: '2', workPrice: '122' })])
    const acts = presentAll(contract, parts, [{ a: '1' }])
    const own = derive(contract, parts, { acts, requests: [] }).pdc
    const outside = single([work('a', { workPrice: '100' })], { included: false })
    const all = sumTotals([own, derive(outside.contract, outside.parts, undefined).pdc])
    assert.deepEqual([own.done, all.done, all.net], [12200, 10000, 30000])
  })

  it('почему нельзя начать акт или заявку', () => {
    const { contract, parts } = single([work('a', { workPrice: '1' })])
    const free = derive(contract, parts, undefined)
    assert.deepEqual([actBlock(contract, free), requestBlock(contract, free)], ['', ''])
    // Прочитаны не все части — это тоже «не прочитана».
    for (const some of [null, []]) {
      const unread = derive(contract, some, undefined)
      assert.deepEqual([unread.loaded, actBlock(contract, unread)], [false, 'ПДЦ ещё не прочитана'])
    }
    const draft = derive(contract, parts, { acts: [act(1, {})], requests: [] })
    assert.equal(actBlock(contract, draft), 'Сначала предъявите или удалите черновик акта № 1')
    const done = derive(contract, parts, { acts: presentAll(contract, parts, [{ a: '1' }]), requests: [] })
    assert.equal(actBlock(contract, done), 'Работы по ПДЦ предъявлены полностью')
    assert.equal(requestBlock(contract, done), '')
    const signing = { ...contract, status: 'signing' }
    assert.equal(actBlock(signing, free), 'Акты — после подписания договора')
    assert.equal(requestBlock(signing, free), 'Заявки — после подписания договора')
  })

  it('периоды: от следующего после последнего акта или от начала работ, не больше 24, не позже текущего', () => {
    const { contract, parts } = single([work('a', { volume: '9', workPrice: '1' })])
    const none = derive(contract, parts, undefined)
    const at = (start, d = none, own = undefined) => periodsFor({ ...contract, start }, d, own, '2026-06-15')
    assert.deepEqual(at('2026-04-10'), ['2026-04', '2026-05', '2026-06'])
    assert.deepEqual([at('2020-01-01').length, at('2020-01-01')[0], at('2020-01-01').at(-1)], [24, '2024-07', '2026-06'])
    assert.deepEqual([at('').length, at('')[0], at('').at(-1)], [12, '2025-07', '2026-06'])
    assert.deepEqual(at('2026-09-01'), ['2026-06'])
    const acts = presentAll(contract, parts, [{ a: '1' }], { periodFrom: '2026-04-01' })
    const after = derive(contract, parts, { acts, requests: [] })
    assert.deepEqual(at('2026-01-01', after), ['2026-05', '2026-06'])
    const last = derive(contract, parts, { acts: presentAll(contract, parts, [{ a: '1' }], { periodFrom: '2026-06-01' }), requests: [] })
    assert.deepEqual(at('2026-01-01', last), ['2026-06'])
    assert.deepEqual(at('2026-01-01', last, act(2, {}, { periodFrom: '2026-03-01' })), ['2026-03', '2026-06'])
  })

  it('названия документов', () => {
    assert.deepEqual(
      [actTitle({ number: 2 }), requestTitle({ number: 3 }), formName('КС-2', { number: 2 })],
      ['Акт № 2', 'Заявка № 3', 'КС-2 № 2.xlsx'],
    )
  })
})

// ── Заявки ──────────────────────────────────────────────────────────────────

describe('заявки на материалы', () => {
  const request = (number, input, over = {}) => ({ number, state: 'draft', way: 'su10', fields: {}, files: [], input, ...over })
  const sent = (contract, parts, q) => ({ ...q, state: 'sent', input: undefined, lines: derive(contract, parts, undefined).requestLines(q) })

  it('стоимость 100,00 на количество 3: всё одной заявкой — 100,00', () => {
    const { contract, parts } = single([work('a', { volume: '1', materialPrice: '100', norm: '3.00' })])
    const d = derive(contract, parts, undefined)
    assert.equal(d.rows[0].matUnitPrice, 3333)
    assert.equal(d.requestTotals(request(1, { a: '3' })).own, 10000)
    assert.equal(d.requestTotals(request(1, { a: '1' })).own, 3333)
  })

  it('объём 1,23456 и норма 1,05 заказываются полностью', () => {
    const { contract, parts } = single([work('a', { volume: '1.23456', materialPrice: '77.77', norm: '1.05' })])
    const d = derive(contract, parts, undefined)
    const all = request(1, { a: String(d.rows[0].need).replace('.', ',') })
    assert.deepEqual(checkRequest(d, all).over, [])
    assert.equal(d.requestTotals(all).own, d.rows[0].matCost)
    assert.deepEqual(checkRequest(d, request(1, { a: '1,2963' })).over, ['a'])
  })

  it('количество по норме 0 — без ошибки, сумма 0, любое заказанное — сверх ПДЦ', () => {
    const { contract, parts } = single([work('a', { volume: '0', materialPrice: '100' }), work('b', { volume: '1', materialPrice: '5', norm: '0.00' })])
    const d = derive(contract, parts, undefined)
    assert.equal(d.requestTotals(request(1, { a: '0', b: '0' })).own, 0)
    const check = checkRequest(d, request(1, { a: '1', b: '1' }))
    assert.deepEqual([check.over, check.total.own], [['a', 'b'], 0])
  })

  it('заказано раньше: черновик видит все отправленные, отправленная — только заявки до неё', () => {
    const { contract, parts } = single([work('a', { volume: '10', materialPrice: '10', materials: 'Клей' })])
    const first = sent(contract, parts, request(1, { a: '2' }))
    const third = sent(contract, parts, request(3, { a: '3' }))
    const draft = request(4, { a: '5,00001' })
    const d = derive(contract, parts, { acts: [], requests: [first, draft, third] })
    assert.deepEqual([d.ordered('a'), d.ordered('a', draft), d.ordered('a', third), d.ordered('a', first), d.drafted('a')], [5, 5, 2, 0, 5.00001])
    assert.deepEqual(checkRequest(d, draft).over, ['a'])
    assert.deepEqual(checkRequest(d, request(4, { a: '5' })).over, [])
    assert.equal(d.requestLines(first), first.lines)
    assert.deepEqual(first.lines, [{
      documentId: 'c', psdcRowId: 'a', logicalLineId: 'line-a', number: '1.a', name: 'Работа a', unit: 'м2', isCustomerMaterial: false,
      vatRate: 22, vatIncluded: true, volume: 2, volumePdc: 10, unitPrice: 1000, material: 'Клей', maker: '', amount: 2000,
    }])
    const t = d.requestTotals(third)
    assert.deepEqual([t.own, t.materials, t.works, t.vat], [3000, 3000, 0, vatIn(3000, 22)])
    assert.equal(d.done, 0)
  })

  it('чего не хватает в сведениях заявки', () => {
    assert.deepEqual(requestMissing(request(1, {}, { way: null })), [])
    assert.deepEqual(requestMissing(request(1, {}, { way: 'rp' })), ['поставщик', '№ счёта', 'сумма счёта', 'файл счёта'])
    assert.deepEqual(requestMissing(request(1, {}, { way: 'su10', fields: { place: ' ' } })), ['срок поставки', 'место поставки'])
    assert.deepEqual(requestMissing(request(1, {}, {
      way: 'rp', fields: { supplier: 'ООО «Поставка»', invoice: '1', invoiceSum: '12 000,50' }, files: [{}],
    })), [])
  })
})
