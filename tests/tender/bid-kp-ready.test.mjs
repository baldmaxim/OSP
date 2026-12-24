// Готовность КП к подтверждению (src/utils/bidKpReady.js): что осталось до 100 %, ключи расценки и вид состояния. Без браузера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { blankFields, fieldsText, kpConfirmArgs, kpGaps, kpHashes, kpKeys, kpMarkText, kpSkippedText, KP_STALE_TEXT, kpStaleNotes, kpView } from '../../src/utils/bidKpReady.js'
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
    const none = { before: '', anketa: '' }
    assert.deepEqual(gaps(ALL, FULL), { unpriced: 0, blank: 0, ready: true, leftText: '', ...none })
    assert.deepEqual(gaps(ALL.slice(1), FULL), { unpriced: 1, blank: 0, ready: false, leftText: 'Осталось: без цены 1 поз.', ...none })
    assert.deepEqual(gaps(ALL, {}), { unpriced: 0, blank: 2, ready: false, leftText: 'Осталось: анкета — не заполнено 2 поля',
      before: 'Осталось: ', anketa: 'анкета — не заполнено 2 поля' })
    // Часть про анкету — отдельно: на экране она ссылкой в «Мою компанию».
    const both = gaps([], { a: 'да' })
    assert.equal(both.leftText, 'Осталось: без цены 4 поз.; анкета — не заполнено 1 поле')
    assert.deepEqual([both.before, both.anketa], ['Осталось: без цены 4 поз.; ', 'анкета — не заполнено 1 поле'])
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
      // Приём закрыт: отметка действует, но устарела — подрядчик видит то же, что отдел; снятая правкой — «не подтверждено».
      assert.equal(view(state, false), state.reset_at ? 'closed' : 'closed-stale')
    }
    // Идущий тендер: в расценке появились позиции без цены — «подтверждено» не показываем.
    assert.equal(kpView({ state: ok, editable: true, incomplete: true }), 'stale')
    assert.equal(kpView({ state: ok, editable: false, incomplete: true }), 'confirmed')
    assert.equal(kpView({ state: null, editable: true, incomplete: true }), 'confirm')
    // Отметку прочитать не удалось — не прежний портал.
    assert.equal(kpView({ state: null, editable: true, failed: true }), 'error')
    assert.equal(view(null, false), 'closed')
    assert.equal(view(null, true, false), 'legacy')
    assert.equal(view(ok, false, false), 'legacy')
  })

  it('почему «подтвердите снова»: своя правка — прежний текст; обновлённый ВОР или позиции без цены; новые поля анкеты', () => {
    const base = { reset_at: null, stale_vor: false, stale_form: false }
    const notes = (state, incomplete = false) => kpStaleNotes({ state: { ...base, ...state }, incomplete })
    assert.match(KP_STALE_TEXT.vor, /Отдел обновил ВОР — проверьте цены и подтвердите КП снова/)
    assert.match(KP_STALE_TEXT.form, /В анкете появились новые поля — заполните и подтвердите КП снова/)
    assert.deepEqual(notes({ reset_at: '2026-10-29T00:00:00Z', stale_vor: true }, true), [KP_STALE_TEXT.edit])
    assert.deepEqual(notes({ stale_vor: true }), [KP_STALE_TEXT.vor])
    assert.deepEqual(notes({}, true), [KP_STALE_TEXT.vor])
    assert.deepEqual(notes({ stale_form: true }), [KP_STALE_TEXT.form])
    assert.deepEqual(notes({ stale_vor: true, stale_form: true }), [KP_STALE_TEXT.vor, KP_STALE_TEXT.form])
  })

  it('подпись для отдела: дата, что устарело, снято правкой, не подтверждали', () => {
    const mark = { confirmed_at: '2026-12-24T10:40:00Z', items: 4, reset_at: null, stale_vor: false, stale_form: false }
    assert.match(kpMarkText(mark), /^подтверждено 24\.12, \d\d:\d\d$/)
    assert.match(kpMarkText({ ...mark, stale_vor: true }), / · устарело: ВОР$/)
    assert.match(kpMarkText({ ...mark, stale_vor: true, stale_form: true }), / · устарело: ВОР, анкета$/)
    assert.match(kpMarkText({ ...mark, reset_at: '2026-12-24T11:05:00Z', stale_vor: true }), /^снято правкой 24\.12, \d\d:\d\d$/)
    assert.equal(kpMarkText(null), '—')
    assert.equal(kpMarkText(undefined), '—')
    assert.deepEqual(kpSkippedText(['ВОР кровли', 'ВОР сети']), [
      'Ведомость «ВОР кровли» не разобрана и в КП не вошла.', 'Ведомость «ВОР сети» не разобрана и в КП не вошла.'])
    assert.deepEqual(kpSkippedText(null), [])
  })

  it('на сервер уходят отпечатки ключей (sha256, 16 знаков): 20 000 позиций с длинными наименованиями — заметно меньше 2 МБ', async () => {
    const keys = Array.from({ length: 20000 }, (_, i) => `material|${'кабель силовой с очень длинным наименованием и характеристиками '.repeat(4)}${i}|м`)
    assert.ok(JSON.stringify(keys).length > 2 * 1024 * 1024, 'сами ключи в предел тела не помещаются')
    const hashes = await kpHashes(keys.slice(0, 3))
    assert.deepEqual(hashes, keys.slice(0, 3).map((k) => createHash('sha256').update(k).digest('hex').slice(0, 16)))
    const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const docs = Array.from({ length: 100 }, (_, i) => id(i))
    const args = await kpConfirmArgs(id(999), { keys, docs, priced: docs, skipped: [] })
    assert.deepEqual(Object.keys(args), ['p_tender', 'p_docs', 'p_priced', 'p_skipped', 'p_hashes'])
    assert.equal(args.p_hashes.length, 20000)
    assert.equal(new Set(args.p_hashes).size, 20000)
    const bytes = Buffer.byteLength(JSON.stringify(args))
    assert.ok(bytes < 512 * 1024, `тело запроса ${bytes} байт`)
  })
})
