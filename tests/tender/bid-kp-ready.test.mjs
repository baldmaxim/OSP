// Готовность КП к подтверждению (src/utils/bidKpReady.js): что осталось до 100 %, ключи расценки и вид состояния. Без браузера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { blankFields, fieldsText, kpGaps, kpKeys, kpMarkText, kpView } from '../../src/utils/bidKpReady.js'
import { buildBidView, vorTotals } from '../../src/utils/bidSitePricing.js'

const pos = (kind, name, volume = 1) => ({ kind, key: `${kind}|${name}|шт`, itemKey: name, unitKey: 'шт', name, unit: 'шт', volume })
const FILES = [
  { id: 'f1', title: 'ВОР 1', positions: [pos('material', 'труба'), pos('work', 'монтаж'), pos('material', 'кран')] },
  { id: 'f2', title: 'ВОР 2', positions: [pos('material', 'труба'), pos('work', 'пуск')] },
  { id: 'f3', title: 'ВОР 3 изм.1', positions: [pos('material', 'только в задержанной')] },
]
const VIEW = buildBidView(FILES, new Set(['f3']))
const FIELDS = [
  { id: 'a', kind: 'text' },
  { id: 'b', kind: 'select', options: ['20%', '22%'] },
]
const rates = (keys) => new Map(keys.map((k) => [k, { price: 10, note: '' }]))
const gaps = (priced, answers) => kpGaps({ totals: vorTotals(VIEW, rates(priced)).total, fields: FIELDS, answers })
const ALL = kpKeys(VIEW)
const FULL = { a: '30 дней', b: '20%' }

describe('Готовность КП', () => {
  it('ключи расценки — позиции вне задержанных ведомостей, каждая один раз; их же считают итоги', () => {
    assert.deepEqual(ALL.slice().sort(), ['material|кран|шт', 'material|труба|шт', 'work|монтаж|шт', 'work|пуск|шт'])
    const { material, work } = vorTotals(VIEW, rates(ALL)).total
    assert.equal(material.items + work.items, ALL.length)
    assert.equal(material.priced + work.priced, ALL.length)
  })

  it('100 % — все цены и вся анкета; подсказка называет только то, чего не хватает', () => {
    assert.deepEqual(gaps(ALL, FULL), { unpriced: 0, blank: 0, ready: true, leftText: '' })
    assert.deepEqual(gaps(ALL.slice(1), FULL), { unpriced: 1, blank: 0, ready: false, leftText: 'Осталось: без цены 1 поз.' })
    assert.deepEqual(gaps(ALL, {}), { unpriced: 0, blank: 2, ready: false, leftText: 'Осталось: анкета — не заполнено 2 поля' })
    assert.equal(gaps([], { a: 'да' }).leftText, 'Осталось: без цены 4 поз.; анкета — не заполнено 1 поле')
  })

  it('нет ни одной позиции — не готово, даже с полной анкетой', () => {
    const empty = buildBidView([])
    assert.equal(kpGaps({ totals: vorTotals(empty, new Map()).total, fields: [], answers: {} }).ready, false)
  })

  it('пустой ответ, пробелы и значение не из списка — поле не заполнено, как в базе', () => {
    assert.deepEqual(blankFields(FIELDS, { a: '   ', b: 'Без НДС' }).map((f) => f.id), ['a', 'b'])
    assert.deepEqual(blankFields(FIELDS, { a: ' да ', b: ' 22% ' }), [])
    assert.deepEqual(blankFields(null, {}), [])
  })

  it('формы слова «поле»', () => {
    assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25].map(fieldsText), [
      'не заполнено 1 поле', 'не заполнено 2 поля', 'не заполнено 5 полей', 'не заполнено 11 полей',
      'не заполнено 12 полей', 'не заполнено 21 поле', 'не заполнено 22 поля', 'не заполнено 25 полей'])
  })

  it('состояние: подтверждено, устарело или снято правкой, ещё не подтверждали, менять нельзя, прежний портал', () => {
    const ok = { confirmed_at: '2026-12-24T10:00:00Z', items: 4, reset_at: null, stale_vor: false, stale_form: false }
    const view = (state, editable = true, supported = true) => kpView({ state, editable, supported })
    assert.equal(view(null), 'confirm')
    assert.equal(view(ok), 'confirmed')
    assert.equal(view(ok, false), 'confirmed', 'после окончания приёма подтверждение остаётся')
    for (const state of [{ ...ok, reset_at: '2026-12-24T11:00:00Z' }, { ...ok, stale_vor: true }, { ...ok, stale_form: true }]) {
      assert.equal(view(state), 'stale')
      assert.equal(view(state, false), 'closed')
    }
    assert.equal(view(null, false), 'closed')
    assert.equal(view(null, true, false), 'legacy')
    assert.equal(view(ok, false, false), 'legacy')
  })

  it('подпись для отдела: дата, что устарело, снято правкой, не подтверждали', () => {
    const mark = { confirmed_at: '2026-12-24T10:40:00Z', items: 4, reset_at: null, stale_vor: false, stale_form: false }
    assert.match(kpMarkText(mark), /^подтверждено 24\.12, \d\d:\d\d$/)
    assert.match(kpMarkText({ ...mark, stale_vor: true }), / · устарело: ВОР$/)
    assert.match(kpMarkText({ ...mark, stale_vor: true, stale_form: true }), / · устарело: ВОР, анкета$/)
    assert.match(kpMarkText({ ...mark, reset_at: '2026-12-24T11:05:00Z', stale_vor: true }), /^снято правкой 24\.12, \d\d:\d\d$/)
    assert.equal(kpMarkText(null), '—')
    assert.equal(kpMarkText(undefined), '—')
  })
})
