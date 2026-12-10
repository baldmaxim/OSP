// Расценка работ ВОР (экран тендера, «Анализ расценок и ПЗ» → «Работы»): модель без браузера — позиции из строк ВОР, ключ работы,
// «Собранные» и «По ВОРам», цена и сумма (точная цена одна, сумма по ВОР сходится до копейки), «разные», итоги, «Нет в ВОР», листы Excel
// и «нерасценённые», сопоставление загруженного Excel с позициями; разбор Excel (лист, столбцы, числа «1 250,50», пустые строки, «Итого»).
// Совпадение ключа со SQL (supply_norm_name, kp_norm_unit) — tests/supply/norm-name.test.mjs (нужен PostgreSQL).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { PostgrestClient } from '@supabase/postgrest-js'
import {
  DEFAULT_ESTIMATE, applyNotePatch, buildRows, buildWorkPositions, composeRow, countRows, exactPrice, exportSheets, filterRows, grandTotal, indexNotes,
  indexRates, keyOfRow, matchImport, mergeFreshNotes, mergeFreshRates, noteIsEmpty, orphanRates, planCommit, posKey, postgrestList, samePrice, splitTotal, targetView, vorSummaries, workKey,
} from '../../src/utils/workPricingModel.js'
import {
  cleanNumericValue, detectStartRow, isTotalsRowName, loadPriceColumnMap, parsePriceRows, priceColumnDefaults, readPriceWorkbook, sheetRows,
} from '../../src/utils/priceExcelImport.js'

const work = (doc, name, unit, volume, extra = {}) => ({ estimate_name: doc, code: 'Р', cost_name: name, unit, work_volume: volume, ...extra })
const ITEMS = [
  { estimate_name: 'ОВ', code: null, cost_name: 'Раздел 1', is_section: true },
  work('ОВ', 'Монтаж  откосов', 'м2', 10),
  work('ОВ', 'Герметизация швов', 'м', 3),
  work('ОВ', 'Монтаж откосов', 'пог. м', 8),
  work('ОВ', 'Пусконаладочные работы', 'компл', null),
  { estimate_name: 'ОВ', code: 'мат.', cost_name: 'Утеплитель', unit: 'м3', work_volume: null, material_consumption: 12 },
  work('ВК', 'монтаж откосов', 'м²', 5),
  work('ВК', 'Герметизация швов', 'м', 4),
  work('ВК', 'Монтаж откосов', 'м2', 2.5), // та же работа в том же ВОР: объём складывается
  work(null, 'Без подписи ВОР', 'шт', 1),
  { estimate_name: 'ВК', code: 'Р', cost_name: '   ', unit: 'м', work_volume: 5 }, // без наименования
  { estimate_name: 'ВК', code: 'Р', cost_name: '—', unit: 'м', work_volume: 5 }, // наименование из одной пунктуации — ключа нет
  { _isDocDivider: true, estimate_name: 'ВК', code: 'Р', cost_name: 'Разделитель' },
]
const model = buildWorkPositions(ITEMS)
const target = (doc, name, unit, volume) => ({ key: workKey(name, unit), estimateName: doc, name, unit, volume })

describe('Позиции работ из строк ВОР', () => {
  it('только работы (код «Р»): разделы, материалы, разделители и строки без наименования не участвуют', () => {
    const names = model.docs.flatMap((d) => d.positions.map((p) => p.name))
    assert.ok(!names.includes('Раздел 1') && !names.includes('Утеплитель') && !names.includes('Разделитель'))
    assert.ok(!names.includes('—'), 'наименование без букв и цифр ключа не даёт')
    assert.equal(model.docs.flatMap((d) => d.positions).length, 7)
  })

  it('ВОР без подписи — «Основная смета»; ВОРы — по алфавиту', () => {
    assert.equal(DEFAULT_ESTIMATE, 'Основная смета')
    assert.deepEqual(model.docs.map((d) => d.name), ['ВК', 'ОВ', 'Основная смета'])
  })

  it('внутри ВОР строки с одним ключом складываются: объём — суммой, написание — первое', () => {
    const vk = model.docs.find((d) => d.name === 'ВК').positions
    const slope = vk.find((p) => p.key === workKey('Монтаж откосов', 'м2'))
    assert.equal(slope.name, 'монтаж откосов', 'написание первой строки')
    assert.equal(slope.unit, 'м²')
    assert.equal(slope.volume, 7.5)
    assert.equal(slope.rowCount, 2)
  })

  it('«Монтаж  откосов» м2 и «монтаж откосов» м² — одна работа, «пог. м» — другая; работа без объёма остаётся с volume null', () => {
    assert.equal(model.groups.length, 5)
    const slope = model.groups.find((g) => g.key === workKey('Монтаж откосов', 'м2'))
    assert.equal(slope.name, 'монтаж откосов', 'написание — первое, по порядку ВОР («ВК» раньше «ОВ»)')
    assert.deepEqual(slope.targets.map((t) => [t.estimateName, t.volume]), [['ВК', 7.5], ['ОВ', 10]])
    assert.equal(slope.volume, 17.5, 'объём собранной работы сложен по ВОРам')
    assert.equal(model.groups.find((g) => g.unit === 'пог. м').targets.length, 1)
    assert.equal(model.groups.find((g) => g.name === 'Пусконаладочные работы').volume, null)
    assert.equal(model.count, 5, 'счётчик подвкладки — собранные работы')
  })

  it('нет работ — пустая модель', () => {
    assert.deepEqual(buildWorkPositions([]).docs, [])
    assert.equal(buildWorkPositions(null).count, 0)
  })

  it('«Собранные» и «По ВОРам»: строки и их ключи', () => {
    const merged = buildRows(model, 'merged')
    assert.equal(merged.length, 5)
    assert.equal(merged.find((r) => r.targets.length === 2 && r.key === workKey('Монтаж откосов', 'м2')).id, workKey('Монтаж откосов', 'м2'))
    const by = buildRows(model, 'byVor')
    assert.equal(by.length, 7, 'позиции каждого ВОР — своей строкой')
    assert.ok(by.every((r) => r.targets.length === 1 && r.vorTag === r.targets[0].estimateName))
    assert.equal(new Set(by.map((r) => r.id)).size, 7, 'id строки — ВОР и ключ')
    assert.equal(buildRows(buildWorkPositions([work('ОВ', 'Одна', 'шт', 1)]), 'byVor')[0].vorTag, '', 'у одного ВОР «по ВОРам» = «собранные»')
  })
})

describe('Ключ работы и строки базы', () => {
  it('ключ строки базы — work_key|unit_key; без столбцов — по написанию', () => {
    assert.equal(keyOfRow({ work_key: 'abc', unit_key: 'м2' }), 'abc|м2')
    assert.equal(keyOfRow({ work_name: 'Монтаж  откосов', unit: 'м²' }), workKey('Монтаж откосов', 'м2'))
    assert.equal(workKey('Работа', null), workKey('Работа', ''), 'нет единицы — пустой ключ единицы, как kp_norm_unit(NULL)')
  })

  it('указатель цен — «ВОР∣ключ»; указатель заметок — ключ позиции', () => {
    const k = workKey('Монтаж откосов', 'м2')
    const rates = [
      { id: 'a', estimate_name: 'ОВ', work_name: 'Монтаж откосов', unit: 'м2', work_key: k.split('|')[0], unit_key: 'м2', updated_at: '2026-12-01T10:00:00Z' },
      { id: 'b', estimate_name: 'ОВ', work_name: 'монтаж откосов', unit: 'м²', work_key: k.split('|')[0], unit_key: 'м2', updated_at: '2026-12-02T10:00:00Z' },
    ]
    assert.equal(indexRates(rates).get(posKey('ОВ', k)).id, 'b', 'повтор ключа — в пользу более свежей правки')
    assert.equal(indexNotes([{ id: 'n', work_name: 'Монтаж откосов', unit: 'м2' }]).get(k).id, 'n')
  })

  it('пустая строка комментария и документа — та, что убирает клиент', () => {
    assert.equal(noteIsEmpty({ comment: '  ', url: null, s3_document_id: null }), true)
    assert.equal(noteIsEmpty({ comment: 'x' }), false)
    assert.equal(noteIsEmpty({ url: 'https://a.b/c' }), false)
    assert.equal(noteIsEmpty({ s3_document_id: 'doc' }), false)
  })
})

describe('Цена и сумма позиции', () => {
  const pos = target('ОВ', 'Устройство утепления стен', 'м2', 7)

  it('ввод цены: сумма — как посчитала база; ввод суммы: точная цена, сумма равна введённой', () => {
    const unit = targetView(pos, { price_input: 'unit', input_value: 142.86, volume_at_input: 7, work_price: 142.86, work_price_exact: 142.86, work_total: 1000.02 })
    assert.deepEqual([unit.unitPrice, unit.total, unit.primary, unit.priced], [142.86, 1000.02, 'unit', true])
    const total = targetView(pos, { price_input: 'total', input_value: 1000, volume_at_input: 7, work_price: 142.86, work_price_exact: 1000 / 7, work_total: 1000 })
    assert.equal(total.total, 1000, 'сумма равна введённой, а не 142,86 × 7 = 1000,02')
    assert.equal(total.primary, 'total')
    assert.equal(exactPrice({ work_price: 142.86, work_price_exact: 1000 / 7 }), 1000 / 7)
    assert.equal(exactPrice({ work_price: 12.35 }), 12.35)
  })

  it('импорт считается как цена; без объёма суммы нет', () => {
    const imp = targetView(pos, { price_input: 'import', input_value: 12.345, volume_at_input: 7, work_price: 12.35, work_price_exact: 12.345, work_total: 86.42 })
    assert.deepEqual([imp.primary, imp.total], ['unit', 86.42])
    const none = targetView(target('ОВ', 'Без объёма', 'шт', null), { price_input: 'unit', input_value: 100, work_price: 100, work_price_exact: 100, work_total: null })
    assert.deepEqual([none.unitPrice, none.total, none.hasVolume], [100, null, false])
  })

  it('объём в ВОР изменился: цена за единицу та же, сумма пересчитана, есть признак «принять»', () => {
    const rate = { price_input: 'unit', input_value: 100, volume_at_input: 5, work_price: 100, work_price_exact: 100, work_total: 500 }
    const v = targetView(pos, rate)
    assert.deepEqual([v.unitPrice, v.total, v.volumeChanged], [100, 700, true])
    assert.equal(targetView(pos, rate, { mode: 'unit', value: 100 }).volumeChanged, false, 'пока идёт запись — не спрашиваем')
  })

  it('черновик важнее сохранённого: цена, сумма и очистка', () => {
    const rate = { price_input: 'unit', input_value: 100, volume_at_input: 7, work_price: 100, work_price_exact: 100, work_total: 700 }
    const draftUnit = targetView(pos, rate, { mode: 'unit', value: 120 })
    assert.deepEqual([draftUnit.unitPrice, draftUnit.total], [120, 840])
    const draftTotal = targetView(pos, rate, { mode: 'total', value: 1000 })
    assert.deepEqual([draftTotal.total, draftTotal.primary], [1000, 'total'])
    assert.ok(Math.abs(draftTotal.unitPrice - 1000 / 7) < 1e-9)
    assert.equal(targetView(pos, rate, { mode: 'clear' }).priced, false)
    assert.equal(targetView(pos, null).priced, false)
  })
})

describe('Сумма на строку из нескольких ВОР', () => {
  it('доли по объёму складываются в введённую сумму до копейки (наибольшие остатки)', () => {
    assert.deepEqual(splitTotal(1000, [3, 4]), [428.57, 571.43])
    assert.deepEqual(splitTotal(100, [1, 1, 1]), [33.34, 33.33, 33.33])
    const cases = [[1000, [33, 42, 7]], [12345.67, [10, 7.5, 2.5]], [0.05, [3, 3, 3]], [999999.99, [1.3333, 2.6667, 5, 0.0001]], [1, [1, 2, 4, 8, 16, 32, 64]]]
    for (const [total, volumes] of cases) {
      const shares = splitTotal(total, volumes)
      const cents = shares.reduce((s, c) => s + Math.round(c * 100), 0)
      assert.equal(cents, Math.round(total * 100), `${total} / ${volumes}: сумма долей`)
      const all = volumes.reduce((s, v) => s + v, 0)
      volumes.forEach((v, i) => assert.ok(Math.abs(shares[i] - (total * v) / all) < 0.01, `доля ${i} от точной не дальше копейки`))
    }
  })

  it('цели без объёма долей не получают; нет ни одного объёма — долей нет', () => {
    assert.deepEqual(splitTotal(100, [4, null, 6, 0]), [40, null, 60, null])
    assert.deepEqual(splitTotal(100, [null, 0]), [null, null])
  })

  it('ввод в строку: цена — каждому ВОР, сумма — долями, у ВОР без объёма — цена за единицу = сумма ÷ общий объём, пустое поле — очистка', () => {
    const row = { id: 'r', targets: [target('А', 'Работа', 'м2', 33), target('Б', 'Работа', 'м2', 42), target('В', 'Работа', 'м2', null)] }
    assert.deepEqual(planCommit(row, 'unit', 100).map((s) => [s.target.estimateName, s.mode, s.value]), [['А', 'unit', 100], ['Б', 'unit', 100], ['В', 'unit', 100]])
    const plan = planCommit(row, 'total', 1000)
    assert.deepEqual(plan.map((s) => [s.target.estimateName, s.mode]), [['А', 'total'], ['Б', 'total'], ['В', 'unit']])
    assert.equal(plan[0].value + plan[1].value, 1000, 'суммы ВОР — ровно введённая')
    assert.equal(plan[2].value, 13.33, 'цена за единицу — сумма ÷ общий объём, до копейки')
    assert.deepEqual(planCommit(row, 'total', null).map((s) => s.mode), ['clear', 'clear', 'clear'])
    const one = { id: 'o', targets: [target('А', 'Работа', 'м2', 7)] }
    assert.deepEqual(planCommit(one, 'total', 1000).map((s) => [s.mode, s.value]), [['total', 1000]], 'один ВОР — сумма как введена')
  })

  it('точная цена одна: цены долей и цена строки не различаются, строка не «разные»', () => {
    const targets = [target('А', 'Работа', 'м2', 33), target('Б', 'Работа', 'м2', 42), target('В', 'Работа', 'м2', 7)]
    const shares = splitTotal(1000, targets.map((t) => t.volume))
    const views = targets.map((t, i) => targetView(t, {
      price_input: 'total', input_value: shares[i], volume_at_input: t.volume, work_price: Math.round((shares[i] / t.volume) * 100) / 100,
      work_price_exact: shares[i] / t.volume, work_total: shares[i],
    }))
    const row = composeRow({ id: 'r', targets }, views)
    assert.equal(row.mixed, false)
    assert.equal(row.total, 1000, 'итог строки — введённая сумма до копейки')
    assert.ok(Math.abs(row.unitPrice - 1000 / 82) < 0.001)
    assert.equal(row.allPriced, true)
  })
})

describe('Строка: общая цена, «разные», итоги', () => {
  const targets = [target('А', 'Работа', 'м2', 10), target('Б', 'Работа', 'м2', 20)]
  const rate = (value, volume, mode = 'unit') => ({ price_input: mode, input_value: value, volume_at_input: volume, work_price: value, work_price_exact: value, work_total: Math.round(value * volume * 100) / 100 })
  const compose = (rates) => composeRow({ id: 'r', targets }, targets.map((t, i) => targetView(t, rates[i])))

  it('одна цена во всех ВОР — общая; итог и объём — по всем ВОР', () => {
    const row = compose([rate(100, 10), rate(100, 20)])
    assert.deepEqual([row.unitPrice, row.mixed, row.total, row.volume, row.allPriced, row.partial], [100, false, 3000, 30, true, false])
  })

  it('цены ВОР не совпадают — «разные»: цены нет, mixed, перечень цен для подсказки', () => {
    const row = compose([rate(100, 10), rate(100.01, 20)])
    assert.deepEqual([row.unitPrice, row.mixed, row.prices], [null, true, [100, 100.01]])
  })

  it('цена только в одном ВОР — «не во всех»: не расценена целиком, но цена видна', () => {
    const row = compose([rate(100, 10), null])
    assert.deepEqual([row.unitPrice, row.mixed, row.partial, row.allPriced, row.total], [100, false, true, false, 1000])
  })

  it('нет цен — всё пусто', () => {
    const row = compose([null, null])
    assert.deepEqual([row.unitPrice, row.total, row.mixed, row.pricedCount, row.allPriced], [null, null, false, 0, false])
  })

  it('одинаковость цен: введённые ценой — по копейке; посчитанные из суммы — с допуском на округление долей', () => {
    assert.equal(samePrice(100, 100.01, 10, 20), false, 'копейка разницы в введённых ценах видна')
    assert.equal(samePrice(100.004, 100.001, 10, 20), true, 'тот же рубль-копейка')
    assert.equal(samePrice(10.004, 10.011, 0, 0), false)
    assert.equal(samePrice(10.004, 10.001, 0, 0), true, 'без объёма — по копейкам цены')
    // 1000 ₽ на ВОРы 33 и 7 м2: доли 402,44 и 85,37 — цены 12,1952… и 12,1957…, это одна цена
    assert.equal(samePrice(402.44 / 33, 85.37 / 7, 33, 7, true), true)
    assert.equal(samePrice(12.2, 12.21, 33, 7, true), false, 'копейка за единицу при таких объёмах — разные цены')
    assert.equal(samePrice(null, null, 3, 3), true)
    assert.equal(samePrice(1, null, 3, 3), false)
  })

  it('черновик строки — самый тревожный: конфликт, ошибка, запись, очередь', () => {
    const drafts = [{ status: 'saving' }, { status: 'error' }]
    assert.equal(composeRow({ id: 'r', targets }, targets.map((t) => targetView(t, null)), drafts).draft.status, 'error')
  })
})

describe('Фильтры, счётчики, итоги по ВОРам', () => {
  const k = (name, unit) => workKey(name, unit)
  const rates = [
    { id: '1', estimate_name: 'ОВ', work_name: 'Герметизация швов', unit: 'м', work_key: k('Герметизация швов', 'м').split('|')[0], unit_key: 'м', price_input: 'unit', input_value: 100, volume_at_input: 3, work_price: 100, work_price_exact: 100, work_total: 300 },
    { id: '2', estimate_name: 'ВК', work_name: 'Герметизация швов', unit: 'м', work_key: k('Герметизация швов', 'м').split('|')[0], unit_key: 'м', price_input: 'unit', input_value: 100, volume_at_input: 4, work_price: 100, work_price_exact: 100, work_total: 400 },
    { id: 'x', estimate_name: 'ОВ', work_name: 'Демонтаж старых откосов', unit: 'м2', work_key: 'демонтаж', unit_key: 'м2', price_input: 'unit', input_value: 5, volume_at_input: null, work_price: 5, work_price_exact: 5, work_total: null },
  ]
  const index = indexRates(rates)
  const rows = buildRows(model, 'merged').map((r) => {
    const views = r.targets.map((t) => targetView(t, index.get(posKey(t.estimateName, t.key)) || null))
    return { ...r, view: composeRow(r, views) }
  })

  it('«Все / Не расценены / Расценены» и поиск без регистра; счётчики от поиска не зависят', () => {
    assert.deepEqual(countRows(rows.map((r) => r.view)), { all: 5, priced: 1, unpriced: 4 })
    assert.equal(filterRows(rows, { filter: 'priced' }).length, 1)
    assert.equal(filterRows(rows, { filter: 'unpriced' }).length, 4)
    assert.deepEqual(filterRows(rows, { query: 'ГЕРМЕТИЗ' }).map((r) => r.name), ['Герметизация швов'])
    assert.equal(filterRows(rows, { query: 'откос', filter: 'unpriced' }).length, 2, 'поиск и фильтр вместе: «м2» и «пог. м»')
    assert.equal(filterRows(rows, { query: 'откос', filter: 'priced' }).length, 0)
    assert.equal(filterRows(rows, { query: '  ' }).length, 5)
  })

  it('сводка по ВОРам: расценено и сумма; итог — по всем позициям', () => {
    const summaries = vorSummaries(model, index)
    assert.deepEqual(summaries.map((s) => [s.name, s.count, s.priced, s.total]), [['ВК', 2, 1, 400], ['ОВ', 4, 1, 300], ['Основная смета', 1, 0, 0]])
    assert.equal(grandTotal(summaries), 700)
    const withDraft = vorSummaries(model, index, { [posKey('Основная смета', workKey('Без подписи ВОР', 'шт'))]: { mode: 'unit', value: 50 } })
    assert.equal(withDraft[2].total, 50, 'введённое и ещё не сохранённое — в сумме')
  })

  it('«Нет в ВОР»: цены, чей ключ (ВОР, наименование, единица) не совпал ни с одной позицией', () => {
    assert.deepEqual(orphanRates(model, rates).map((r) => r.id), ['x'])
    const moved = [{ ...rates[0], estimate_name: 'Паркинг' }]
    assert.deepEqual(orphanRates(model, moved).map((r) => r.id), ['1'], 'цена другого ВОР — без позиции')
    assert.deepEqual(orphanRates(model, [{ ...rates[0], unit: 'пог. м', unit_key: 'мп' }]).map((r) => r.id), ['1'], 'другая единица — другая работа')
  })
})

describe('Листы Excel и «нерасценённые»', () => {
  const k = (name, unit) => workKey(name, unit)
  const seal = k('Герметизация швов', 'м')
  const rates = [{ id: '1', estimate_name: 'ОВ', work_name: 'Герметизация швов', unit: 'м', work_key: seal.split('|')[0], unit_key: 'м', price_input: 'unit', input_value: 100,
    volume_at_input: 3, work_price: 100, work_price_exact: 100, work_total: 300, updated_at: '2026-12-01T10:00:00Z' }]
  const index = indexRates(rates)

  it('лист на ВОР: № — место работы в ВОР, цена собранной работы проставлена и в другом ВОР, ИТОГО', () => {
    const sheets = exportSheets(model, index)
    assert.deepEqual(sheets.map((s) => s.name), ['ВК', 'ОВ', 'Основная смета'])
    const vk = sheets[0].rows
    assert.deepEqual(vk[0], ['№', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС, ₽', 'Итого с НДС, ₽'])
    const seam = vk.find((r) => r[1] === 'Герметизация швов')
    assert.deepEqual(seam, [2, 'Герметизация швов', 'м', 4, 100, 400], 'у ВК своей цены нет — цена ОВ, сумма по объёму ВК')
    assert.deepEqual(vk.at(-1), ['', 'ИТОГО', '', '', '', 400])
    const ov = sheets[1].rows.find((r) => r[1] === 'Герметизация швов')
    assert.deepEqual(ov, [2, 'Герметизация швов', 'м', 3, 100, 300])
  })

  it('«нерасценённые»: только работы без цены (даже после проставления цены собранной работы), без ИТОГО, № — место в ВОР', () => {
    const sheets = exportSheets(model, index, { onlyUnpriced: true })
    const all = sheets.flatMap((s) => s.rows.slice(1))
    assert.ok(!all.some((r) => r[1] === 'Герметизация швов'), 'цена стоит в обоих ВОР этой работы')
    assert.ok(!all.some((r) => r[1] === 'ИТОГО'))
    assert.equal(all.length, 7 - 2)
    const ov = sheets.find((s) => s.name === 'ОВ').rows
    assert.equal(ov.find((r) => r[1] === 'Пусконаладочные работы')[0], 4, 'место работы в ВОР')
    assert.deepEqual(exportSheets(model, indexRates([]), { onlyUnpriced: true }).length, 3)
  })

  it('все расценены — «нерасценённых» листов нет; имя листа без запрещённых знаков, до 31 знака, без повторов', () => {
    const everything = buildWorkPositions([work('ОВ', 'Раб', 'шт', 1)])
    const full = indexRates([{ id: 'a', estimate_name: 'ОВ', work_name: 'Раб', unit: 'шт', work_key: workKey('Раб', 'шт').split('|')[0], unit_key: 'шт', price_input: 'unit', input_value: 1,
      volume_at_input: 1, work_price: 1, work_price_exact: 1, work_total: 1 }])
    assert.deepEqual(exportSheets(everything, full, { onlyUnpriced: true }), [])
    const long = buildWorkPositions([
      work('Корпус [1]: секция/2*Очень длинное имя ВОР для листа', 'Раб', 'шт', 1),
      work('Корпус [1]: секция/2*Очень длинное имя ВОР для листа 2', 'Раб', 'шт', 1),
    ])
    const names = exportSheets(long, indexRates([])).map((s) => s.name)
    assert.ok(names.every((n) => n.length <= 31 && !/[\\/:*?[\]]/.test(n)))
    assert.equal(new Set(names).size, 2)
  })
})

describe('Загрузка цен из Excel по ВОР: разбор', () => {
  const book = () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Прайс']]), 'Титул')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Смета на работы'],
      ['Наименование работ', 'Ед.', 'Цена'],
      ['Монтаж откосов', 'м2', '1 250,50'],
      ['Герметизация швов', 'м', 100],
      [],
      ['Монтаж  откосов', 'м²', 999],
      ['Без цены', 'шт', ''],
      ['Нулевая', 'шт', 0],
      ['Пусконаладочные работы', 'компл', '₽ 15 000'],
      ['Итого', '', 16350.5],
      ['Итого по разделу 1', 'м', 5],
    ]), 'Работы')
    return XLSX.read(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), { type: 'array' })
  }

  it('книга → лист → строки; строка заголовка ищется среди первых десяти (по «наименование» / «работ»)', () => {
    const wb = readPriceWorkbook(XLSX.write(book(), { type: 'array', bookType: 'xlsx' }))
    assert.deepEqual(wb.SheetNames, ['Титул', 'Работы'])
    const rows = sheetRows(wb, 'Работы')
    assert.equal(rows[1][0], 'Наименование работ')
    assert.equal(detectStartRow(rows, ['наименование', 'вид работ', 'работа']), '3', 'со строки за шапкой (1-based); заголовок «Смета на работы» шапкой не считается')
    assert.equal(detectStartRow([['x'], ['y']]), '1', 'шапки нет — с первой')
    assert.deepEqual(sheetRows(wb, 'Нет такого'), [])
  })

  it('числа: «1 250,50», рубли, числа Excel; ноль и пусто — не цена', () => {
    assert.equal(cleanNumericValue('1 250,50'), 1250.5)
    assert.equal(cleanNumericValue('1 250,5'), 1250.5)
    assert.equal(cleanNumericValue('₽ 15 000'), 15000)
    assert.equal(cleanNumericValue(12.345), 12.35)
    assert.equal(cleanNumericValue(''), null)
    assert.equal(cleanNumericValue('нет'), null)
  })

  it('разбор: диапазон строк, столбцы, пустые строки, повтор в файле — первое вхождение, «Итого» пропускается (и считается)', () => {
    const rows = sheetRows(book(), 'Работы')
    const columnMap = { name: 0, unit: 1, price: 2 }
    const keyOf = (it) => workKey(it.name, it.unit)
    const { items, totalsSkipped } = parsePriceRows(rows, { startRow: '3', endRow: '', columnMap, skipTotals: true, keyOf })
    assert.deepEqual(items.map((i) => [i.name, i.unit, i.price]), [
      ['Монтаж откосов', 'м2', 1250.5], ['Герметизация швов', 'м', 100], ['Пусконаладочные работы', 'компл', 15000],
    ], '«Монтаж  откосов» м² — повтор того же ключа; пустая цена и ноль — не цены')
    assert.equal(totalsSkipped, 2)
    const withTotals = parsePriceRows(rows, { startRow: '3', endRow: '', columnMap, keyOf })
    assert.ok(withTotals.items.some((i) => i.name === 'Итого'), 'без skipTotals — общий разбор (как у цен материалов)')
    const range = parsePriceRows(rows, { startRow: '4', endRow: '4', columnMap, skipTotals: true, keyOf })
    assert.deepEqual(range.items.map((i) => i.name), ['Герметизация швов'], 'строки 4–4')
    const noUnit = parsePriceRows(rows, { startRow: '3', endRow: '4', columnMap: { name: 0, unit: null, price: 2 }, skipTotals: true, keyOf })
    assert.deepEqual(noUnit.items.map((i) => i.unit), ['', ''])
    assert.equal(parsePriceRows(rows, { startRow: '', endRow: '', columnMap, keyOf }).items.length > 0, true, 'пустое «Со строки» — с первой')
  })

  it('«Итого»: слова-итоги и не слова', () => {
    for (const name of ['Итого', 'ИТОГО:', 'итого по разделу', 'Всего', 'В том числе НДС']) assert.equal(isTotalsRowName(name), true, name)
    for (const name of ['Итоговая отделка', 'Всегда работа', 'Монтаж']) assert.equal(isTotalsRowName(name), false, name)
  })

  it('сохранённый выбор столбцов: без localStorage — умолчания', () => {
    assert.deepEqual(loadPriceColumnMap('work-rates-cols'), priceColumnDefaults())
    assert.deepEqual(priceColumnDefaults(), { name: 0, unit: 1, price: 2 })
  })
})

describe('Загрузка цен из Excel по ВОР: сопоставление с позициями', () => {
  const positions = model.docs.find((d) => d.name === 'ОВ').positions
  const seamKey = workKey('Герметизация швов', 'м')
  const index = indexRates([
    { id: 'r1', estimate_name: 'ОВ', work_name: 'Герметизация швов', unit: 'м', work_key: seamKey.split('|')[0], unit_key: 'м', price_input: 'total', input_value: 300,
      volume_at_input: 3, work_price: 100, work_price_exact: 100, work_total: 300 },
    { id: 'r2', estimate_name: 'ОВ', work_name: 'Монтаж откосов', unit: 'м2', work_key: workKey('Монтаж откосов', 'м2').split('|')[0], unit_key: 'м2', price_input: 'unit', input_value: 500,
      volume_at_input: 10, work_price: 500, work_price_exact: 500, work_total: 5000 },
  ])
  const item = (name, unit, price) => ({ name, unit, price, key: workKey(name, unit) })

  it('новая, без изменений (до копейки), конфликт с разницей и процентом; не найденные — с причиной', () => {
    const res = matchImport([
      item('Пусконаладочные работы', 'компл', 15000), // новая
      item('герметизация  швов', 'м', 100.004), // та же цена до копейки
      item('Монтаж откосов', 'м²', 550), // другая цена
      item('Монтаж откосов', 'пог. м', 700), // другая работа (ед.) — новая позиция
      item('Устройство кровли', 'м2', 10), // нет в ВОР
    ], positions, index, 'ОВ')
    assert.deepEqual(res.newItems.map((x) => [x.position.name, x.price]), [['Пусконаладочные работы', 15000], ['Монтаж откосов', 700]])
    assert.equal(res.sameItems.length, 1)
    assert.equal(res.conflictItems.length, 1)
    const c = res.conflictItems[0]
    assert.deepEqual([c.existingPrice, c.price, c.difference, Math.round(c.percentDiff * 10) / 10], [500, 550, 50, 10])
    assert.deepEqual(res.unmatched.map((u) => [u.name, u.reason]), [['Устройство кровли', 'absent']])
  })

  it('в файле нет единицы: по наименованию, если оно в ВОР одно; несколько — неоднозначно; другая единица — не берётся', () => {
    const res = matchImport([item('Герметизация швов', '', 90), item('Монтаж откосов', '', 90), item('Монтаж откосов', 'шт', 90)], positions, index, 'ОВ')
    assert.deepEqual(res.conflictItems.map((x) => x.position.name), ['Герметизация швов'])
    assert.deepEqual(res.unmatched.map((u) => u.reason), ['ambiguous', 'unit'])
  })

  it('одна позиция берётся из файла один раз', () => {
    const res = matchImport([item('Пусконаладочные работы', 'компл', 1), item('пусконаладочные  работы', 'компл', 2)], positions, index, 'ОВ')
    assert.deepEqual(res.newItems.map((x) => x.price), [1])
  })
})

describe('Перечитывание цен и заметок при возврате на подвкладку', () => {
  const rate = (id, doc, name, price, extra = {}) => ({ id, estimate_name: doc, work_name: name, unit: 'м', work_key: workKey(name, 'м').split('|')[0], unit_key: 'м', price_input: 'unit', input_value: price, work_price: price, row_version: 1, ...extra })
  const note = (id, name, comment, extra = {}) => ({ id, work_name: name, unit: 'м', work_key: workKey(name, 'м').split('|')[0], unit_key: 'м', comment, url: null, s3_document_id: null, row_version: 1, ...extra })
  const k = (doc, name) => posKey(doc, workKey(name, 'м'))

  it('свежие строки поверх своих: чужая правка видна, новая появляется, удалённая коллегой (не моя) пропадает', () => {
    const mine = [rate('1', 'ОВ', 'Работа А', 100), rate('2', 'ОВ', 'Работа Б', 200), rate('3', 'ВК', 'Работа А', 300)]
    const fresh = [rate('1', 'ОВ', 'Работа А', 150, { row_version: 2 }), rate('3', 'ВК', 'Работа А', 300), rate('4', 'ОВ', 'Работа В', 50)]
    const out = mergeFreshRates(mine, fresh)
    assert.deepEqual(out.map((r) => [r.id, r.input_value]), [['1', 150], ['3', 300], ['4', 50]])
  })

  it('гонка: снимок старше моей записи — побеждает запись (ключ писали после начала чтения), по версии и по ключу записи', () => {
    const mine = [rate('1', 'ОВ', 'Работа А', 120, { row_version: 2 })]
    const fresh = [rate('1', 'ОВ', 'Работа А', 100, { row_version: 1 })]
    assert.equal(mergeFreshRates(mine, fresh)[0].input_value, 120, 'версия своей больше — своя, даже без отметки записи')
    // Версия в снимке такая же (запись пришла ответом того же состояния): по отметке записи остаётся своя.
    assert.equal(mergeFreshRates([rate('1', 'ОВ', 'Работа А', 120, { row_version: 1 })], fresh, { written: new Set([k('ОВ', 'Работа А')]) })[0].input_value, 120)
    assert.equal(mergeFreshRates([rate('1', 'ОВ', 'Работа А', 120, { row_version: 1 })], fresh)[0].input_value, 100, 'без отметки и без большей версии — снимок')
  })

  it('гонка: строка, созданная после начала чтения и которой нет в снимке, остаётся; строка, удалённая мной после начала, не возвращается', () => {
    const created = rate('9', 'ВК', 'Работа Г', 10)
    const mine = [created]
    const fresh = [rate('5', 'ОВ', 'Работа Д', 5)]
    const out = mergeFreshRates(mine, fresh, { written: new Set([k('ВК', 'Работа Г')]) })
    assert.deepEqual(out.map((r) => r.id).sort(), ['5', '9'])
    // Я удалил цену после начала чтения, а в снимке она ещё есть.
    const stale = [rate('7', 'ОВ', 'Работа Е', 70)]
    assert.deepEqual(mergeFreshRates([], stale, { written: new Set([k('ОВ', 'Работа Е')]) }), [], 'удалённая мной не возвращается')
    assert.deepEqual(mergeFreshRates([], stale).map((r) => r.id), ['7'], 'чужая — появляется')
  })

  it('строку удалил коллега до старта и она не моя — уходит; записываемая сейчас остаётся своей', () => {
    const mine = [rate('1', 'ОВ', 'Работа А', 100), rate('2', 'ВК', 'Работа Б', 20, { row_version: 3 })]
    assert.deepEqual(mergeFreshRates(mine, []).map((r) => r.id), [], 'на сервере ничего нет — и здесь ничего')
    const out = mergeFreshRates(mine, [rate('2', 'ВК', 'Работа Б', 99, { row_version: 1 })], { keep: new Set([k('ВК', 'Работа Б')]) })
    assert.deepEqual(out.map((r) => [r.id, r.input_value]), [['2', 20]], 'в записи — своя; не записываемая (1) пропала')
    assert.deepEqual(mergeFreshRates(null, null), [])
  })

  it('заметки: по ключу позиции с тем же правилом — запись новее снимка остаётся, созданная после старта не пропадает, чужая правка видна', () => {
    const mine = [note('a', 'Работа А', 'мой текст', { row_version: 2 }), note('b', 'Работа Б', 'новая', {}), note('c', 'Работа В', 'старая')]
    const fresh = [note('a', 'Работа А', 'старый снимок', { row_version: 1 }), note('c', 'Работа В', 'правка коллеги', { row_version: 2 }), note('d', 'Работа Г', 'чужая')]
    const wroteB = new Set([workKey('Работа Б', 'м')])
    const out = mergeFreshNotes(mine, fresh, { written: wroteB })
    assert.deepEqual(out.map((n) => [n.id, n.comment]).sort(), [['a', 'мой текст'], ['b', 'новая'], ['c', 'правка коллеги'], ['d', 'чужая']])
    // Заметку удалил я после начала чтения (в снимке она есть) — не возвращается; удалил коллега — уходит.
    assert.deepEqual(mergeFreshNotes([], [note('x', 'Работа Х', 'т')], { written: new Set([workKey('Работа Х', 'м')]) }), [])
    assert.deepEqual(mergeFreshNotes([note('y', 'Работа Я', 'т')], []), [])
    assert.deepEqual(mergeFreshNotes(null, null), [])
  })

  it('удаление файла во время перечитывания: снимок до удаления не возвращает пустые заметки и не откатывает обнулённое поле', () => {
    const withFile = (id, name, comment) => note(id, name, comment, { s3_document_id: 'doc-1', row_version: 1 })
    // Снимок (старше удаления): три заметки с файлом. После удаления у меня: пустая (b) убрана, с комментарием (a) — файла нет, версия 2.
    const snapshot = [withFile('a', 'Работа А', 'коммент'), withFile('b', 'Работа Б', null), withFile('c', 'Работа В', null)]
    const mine = [note('a', 'Работа А', 'коммент', { s3_document_id: null, row_version: 2 }), note('c', 'Работа В', 'дописали', { s3_document_id: null, row_version: 2 })]
    // Ключи заметок, у которых был файл, получили номер записи при удалении (a, b, c) — снимок ничего из них не возвращает.
    const stamped = new Set(['Работа А', 'Работа Б', 'Работа В'].map((n) => workKey(n, 'м')))
    const out = mergeFreshNotes(mine, snapshot, { written: stamped })
    assert.deepEqual(out.map((n) => [n.id, n.s3_document_id, n.comment]).sort(), [['a', null, 'коммент'], ['c', null, 'дописали']], 'b не вернулась, у a и c файла нет')
    // Без номера записи пустая b вернулась бы (чужая запись из снимка).
    assert.ok(mergeFreshNotes(mine, snapshot).some((n) => n.id === 'b'))
  })
})

describe('Заметка позиции: склейка комментария', () => {
  it('мой текст, начинающийся с того, что уже в базе, — мой как есть (ответ записи потерян, человек дописал): без двойного продолжения', () => {
    const base = { comment: 'A B', url: null, s3_document_id: null } // в базе уже «A B»
    assert.equal(applyNotePatch(base, { comment: 'A B C' }, { seen: 'A' }).comment, 'A B C')
    // Коллега дописал своё, а я — своё от прежнего текста: склейка, как была.
    assert.equal(applyNotePatch({ comment: 'A X', url: null }, { comment: 'A B' }, { seen: 'A' }).comment, 'A X\nB')
    // Совпало с seen — мой текст; seen неизвестен — мой текст.
    assert.equal(applyNotePatch({ comment: 'A', url: null }, { comment: 'A B' }, { seen: 'A' }).comment, 'A B')
    assert.equal(applyNotePatch({ comment: 'A X', url: null }, { comment: 'A B' }, {}).comment, 'A B')
  })

  it('коллега сократил комментарий: короткий путь не возвращает его хвост — результат по mergeNote', () => {
    const seen = 'Цена по КП от 01.12, уточнить' // видел
    const mine = `${seen} — согласовано` // дописал
    const out = applyNotePatch({ comment: 'Цена по КП', url: null }, { comment: mine }, { seen }) // коллега сократил до «Цена по КП»
    assert.equal(out.comment, 'Цена по КП\n— согласовано', 'в базе — сокращённый текст коллеги и только моя добавка')
    assert.ok(!out.comment.includes('уточнить'), 'хвост «, уточнить» не вернулся')
    // Короткий путь остаётся там, где в базе то, что видел человек, плюс продолжение (ответ записи потерян).
    assert.equal(applyNotePatch({ comment: `${seen} — согл.`, url: null }, { comment: `${seen} — согл. и подписано` }, { seen }).comment, `${seen} — согл. и подписано`)
  })

  it('очистка комментария, который изменил коллега, не применяется — остаётся его текст; адрес и файл — как в базе, если не менялись', () => {
    const base = { comment: 'Коллега: новое', url: 'https://x.example/a', s3_document_id: 'doc-1' }
    const out = applyNotePatch(base, { comment: '' }, { seen: 'Было' })
    assert.deepEqual([out.comment, out.url, out.s3_document_id], ['Коллега: новое', 'https://x.example/a', 'doc-1'])
    assert.equal(applyNotePatch({ comment: 'Было', url: null }, { comment: '' }, { seen: 'Было' }).comment, null, 'комментарий не менялся — очистка применяется')
    const doc = applyNotePatch(base, { url: null, s3_document_id: 'doc-2' })
    assert.deepEqual([doc.comment, doc.url, doc.s3_document_id], ['Коллега: новое', null, 'doc-2'], 'окно документа не трогает комментарий')
  })
})

describe('Список in для PostgREST: свободный текст', () => {
  // Разбор списка так, как его читает PostgREST: значение в кавычках — до закрывающей, внутри \ экранирует следующий знак.
  const parse = (text) => {
    const body = text.slice(1, -1)
    const out = []
    let i = 0
    while (i <= body.length) {
      let value = ''
      if (body[i] === '"') {
        i += 1
        while (body[i] !== '"') { if (body[i] === '\\') i += 1; value += body[i]; i += 1 }
        i += 1
        assert.ok(i >= body.length || body[i] === ',', `после кавычки — запятая или конец: ${text}`)
      } else {
        while (i < body.length && body[i] !== ',') { value += body[i]; i += 1 }
      }
      out.push(value)
      i += 1
    }
    return out
  }

  it('кавычки, запятая, скобки, обратная косая черта и кириллица: каждое значение в кавычках с экранированием, разбор возвращает то же', () => {
    const values = [
      'Устройство гидроизоляции "Техноэласт" (2 слоя)', 'Монтаж, демонтаж', 'узел (А)', 'путь \\сервер\\папка', 'a\\"b', 'ВК', 'Корпус "1", секция (2)\\', 'просто',
    ]
    const list = postgrestList(values)
    assert.equal(list, '("Устройство гидроизоляции \\"Техноэласт\\" (2 слоя)","Монтаж, демонтаж","узел (А)","путь \\\\сервер\\\\папка","a\\\\\\"b","ВК","Корпус \\"1\\", секция (2)\\\\","просто")')
    assert.deepEqual(parse(list), values, 'значения не изменились и не склеились')
  })

  it('повторы убираются; пустой список — «()»; значения не строки приводятся к строке', () => {
    assert.equal(postgrestList(['ВК', 'ВК', 'ОВ']), '("ВК","ОВ")')
    assert.equal(postgrestList([]), '()')
    assert.equal(postgrestList(null), '()')
    assert.equal(postgrestList([5]), '("5")')
  })

  it('построитель supabase-js передаёт список через .filter в адрес как есть (а .in() не экранирует кавычки и косую черту)', () => {
    const client = new PostgrestClient('http://localhost:3000')
    const name = 'Устройство гидроизоляции "Техноэласт" (2 слоя), \\ узел'
    const viaFilter = client.from('tender_work_rate_log').select('*').filter('work_name', 'in', postgrestList([name])).url.searchParams.get('work_name')
    assert.equal(viaFilter, `in.${postgrestList([name])}`)
    assert.deepEqual(parse(viaFilter.slice(3)), [name])
    // .in() кавычит значение целиком, но «"» и «\» внутри не экранирует: PostgREST прочтёт его неверно (400) — поэтому он здесь не используется.
    const viaIn = client.from('tender_work_rate_log').select('*').in('work_name', [name]).url.searchParams.get('work_name')
    assert.equal(viaIn, `in.("${name}")`)
    assert.notEqual(viaIn, viaFilter)
  })
})

