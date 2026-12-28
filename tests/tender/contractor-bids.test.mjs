// Расценка ВОР подрядчиком в кабинете (миграция 20261102) — правила без базы и браузера: разбор файла ВОР
// (листы «Материалы», «Работы», «КП»; ВОР прежнего вида — один лист с колонкой «КОД»), одна позиция на тендер
// из нескольких файлов, суммы листа «КП» по разделам, цены из файла подрядчика (свой прайс или заполненный ВОР)
// и сопоставление строк с позициями — точно, затем по похожести, с учётом вида (материал / работа).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  readBidWorkbook, readBidFileBytes, findBidSheets, parseKpSheet, detectKpColumns, kpRowKind, kpSkipReason, consumptionIsFactor,
  mergeBidFiles, priceStructure, sectionLevel, bidKey, bidItemKey, bidUnitKey, rateKey, lineTotal,
} from '../../src/utils/bidVor.js'
import { itemsFromBidWorkbook, bidGroups, matchBidItems, searchBidGroups } from '../../src/utils/bidImport.js'
import {
  VAT_OPTIONS, VAT_FIELD_CODE, parseVatAnswer, vatIncluded, vatLabel, vatFromAnswers, parseOptions, answerAllowed,
} from '../../src/utils/bidForm.js'
import { readMainConditions } from '../../src/utils/bidVor.js'
import { ANCHOR_HEADER, TEMPLATE_HEADERS, matchProposalRows } from '../../src/utils/contractorProposal.js'
import { bookSamples, readBookAnchor, contentRows } from './lib/estimat-book-samples.mjs'

function bytesOf(sheets) {
  const wb = XLSX.utils.book_new()
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
const book = (sheets) => XLSX.read(bytesOf(sheets), { type: 'array' })

// ВОР нынешнего вида: главный лист, списки «Материалы» и «Работы», полный «КП».
const CURRENT = {
  'Главный лист': [
    ['', 'РАБОТЫ'],
    [],
    ['', 'Особые условия, которые необходимо учесть в стоимости', ''],
    ['', 'ГУ в размере 5 % (Пять процентов)'],
    ['', 'Гарантия на материалы/оборудование 60 мес.'],
    ['', 'Шаблон договора подряда в тендерном пакете'],
    ['', 'График производства работ в соответствии с документом в тендерном пакете'],
    [],
    [],
    ['Квалификационная и контактная информация (обязательно к заполнению)'],
    [1, 'Наименование контрагента', '', ''],
    [4, 'Указать % НДС из выпадающего списка', '', 22],
  ],
  'Материалы': [
    ['Базовая стоимость материалов'],
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с доставкой и НДС', 'Итого', 'Примечание контрагента'],
    [1, 2, 3, 4, 5, 6, 7],
    [1, 'Бетон В25 W8', 'м3', 120.5, '', '', ''],
    [2, 'Арматура А500С d12', 'т', '3,25', '', '', ''],
    [3, 'Бетон В25 W8', 'м3', 10, '', '', ''],
    ['', 'Итого', '', '', '', 0, ''],
  ],
  'Работы': [
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС', 'Итого'],
    [1, 'Устройство монолитной плиты', 'м3', 130.5, '', ''],
    [2, 'Армирование плиты', 'т', 3.25, '', ''],
  ],
  'КП': [
    ['Заполняются только ячейки, выделенные синим цветом.'],
    ['№ п/п', 'КОД', 'Наименование затрат', 'Примечание контрагента', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу', 'Цена материалы', 'Цена СМР'],
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    ['', '', 'Монолитные работы', '', '', '', '', '', ''],
    ['1', '', 'Плита паркинга', '', '', '', '', '', ''],
    ['1.1', 'Р', 'Устройство монолитной плиты', '', 'м3', 120.5, '', '', ''],
    ['', 'мат.', 'Бетон В25 W8', '', 'м3', 120.5, 122.9, '', ''],
    ['1.2', 'Работа', 'Армирование плиты', '', 'т', 3.25, '', '', ''],
    ['', 'Мат', 'Арматура А500С d12', '', 'т', 3.25, 3.25, '', ''],
    ['2', '', 'Приямки', '', '', '', '', '', ''],
    ['2.1', 'Р', 'Устройство монолитной плиты', '', 'м3', 10, '', '', ''],
    ['', 'мат.', 'Бетон В25 W8', '', 'м3', 10, 10.2, '', ''],
    ['', '', 'ИТОГО с НДС 22%', '', '', '', '', '', ''],
    ['1', '', 'Наличие авансирования', '', 'да (%) / нет', '', '', '', ''],
  ],
}

describe('Файл ВОР для расценки подрядчиком', () => {
  it('листы находятся по началу имени; КП — «КП» или «ВОР»', () => {
    assert.deepEqual(findBidSheets(['Главный лист', ' материалы ', 'РАБОТЫ', 'КП']),
      { materials: ' материалы ', works: 'РАБОТЫ', kp: 'КП', main: 'Главный лист' })
    assert.equal(findBidSheets(['ВОР', 'БСМ']).kp, 'ВОР')
    assert.equal(findBidSheets(['КПП']).kp, null, '«КПП» — не лист КП')
  })

  it('нынешний вид: позиции — из листов «Материалы» и «Работы», повторы складываются, «Итого» и номера колонок — мимо', () => {
    const r = readBidFileBytes(bytesOf(CURRENT))
    assert.equal(r.error, undefined)
    assert.deepEqual(r.sources, { material: 'sheet', work: 'sheet' })
    assert.equal(r.materials.length, 2)
    const concrete = r.materials.find((p) => p.name === 'Бетон В25 W8')
    assert.equal(concrete.volume, 130.5)
    assert.equal(concrete.rows, 2)
    assert.equal(concrete.key, bidKey('material', 'Бетон В25 W8', 'м3'))
    assert.equal(concrete.itemKey, bidItemKey('бетон  в25 w8'))
    assert.equal(r.materials.find((p) => p.name.startsWith('Арматура')).volume, 3.25, '«3,25» — число')
    assert.deepEqual(r.works.map((p) => [p.name, p.volume]), [['Устройство монолитной плиты', 130.5], ['Армирование плиты', 3.25]])
  })

  it('лист «КП»: разделы по уровням, работы и материалы; объём материала — «Общий расход»; анкета после «Итого» — не ВОР', () => {
    const r = readBidWorkbook(book(CURRENT))
    assert.deepEqual(r.structure.map((x) => [x.type, x.num, x.name, x.volume]), [
      ['section', '', 'Монолитные работы', null],
      ['section', '1', 'Плита паркинга', null],
      ['work', '1.1', 'Устройство монолитной плиты', 120.5],
      ['material', '', 'Бетон В25 W8', 122.9],
      ['work', '1.2', 'Армирование плиты', 3.25],
      ['material', '', 'Арматура А500С d12', 3.25],
      ['section', '2', 'Приямки', null],
      ['work', '2.1', 'Устройство монолитной плиты', 10],
      ['material', '', 'Бетон В25 W8', 10.2],
    ])
  })

  it('ВОР прежнего вида (один лист «ВОР», «Общий расход» — коэффициент): позиции из него, объём материала — «Объём»', () => {
    const r = readBidFileBytes(bytesOf({
      'ВОР': [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Примечание', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу'],
        ['1', '', 'Вентиляция', '', '', '', ''],
        ['1.1', 'Работа', 'Прокладка воздуховодов', '', 'м2', 1081.2, ''],
        ['', 'Мат', 'Воздуховод 0,5', '', 'м2', 1081.2, 1],
        ['1.2', 'Работа', 'Прокладка гибких', '', 'м', 53, ''],
        ['', 'Мат', 'Воздуховод гибкий D100', '', 'м', 34.68, 1.02],
        ['', 'Мат', 'Воздуховод гибкий D160', '', 'м', 19.38, 1.02],
      ],
      'БСМ': [['Наименование материала', 'Ед. изм.', 'ЦЕНА']],
    }))
    assert.deepEqual(r.sources, { material: 'kp', work: 'kp' })
    assert.deepEqual(r.materials.map((p) => p.volume), [1081.2, 34.68, 19.38])
    assert.deepEqual(r.works.map((p) => p.volume), [1081.2, 53])
    assert.equal(consumptionIsFactor([{ volume: 10, consumption: 1.02 }, { volume: 5, consumption: 1 }, { volume: 3, consumption: 1.2 }]), true)
    assert.equal(consumptionIsFactor([{ volume: 10, consumption: 10.2 }, { volume: 5, consumption: 5.1 }, { volume: 3, consumption: 3.06 }]), false)
  })

  it('код строки: «Р», «Работа», «раб.» — работа; «мат.», «Мат», «Обор.» — материал; прочее — не позиция', () => {
    assert.deepEqual(['Р', 'р-1', 'Работа', 'раб.', 'мат.', 'Мат', 'Обор.', 'КОД', ''].map(kpRowKind),
      ['work', 'work', 'work', 'work', 'material', 'material', 'material', 'other', null])
    assert.equal(sectionLevel(''), 0)
    assert.equal(sectionLevel('2'), 1)
    assert.equal(sectionLevel('2.1.'), 2)
  })

  it('нет ни списков, ни таблицы с «КОД» — no_positions; не книга — ошибка, а не падение', () => {
    assert.equal(readBidFileBytes(bytesOf({ 'Лист1': [['просто текст']] })).error, 'no_positions')
    assert.ok(readBidFileBytes(new Uint8Array([1, 2, 3, 4])).error)
    assert.equal(detectKpColumns(book({ x: [['Наименование', 'Объём']] }).Sheets.x), null, 'без «КОД» — не КП')
    assert.equal(parseKpSheet(book({ x: [['a']] }).Sheets.x).rows.length, 0)
  })

  it('несколько файлов ВОР тендера: одна позиция — одна цена, объёмы складываются, видно, в каких ВОР', () => {
    const a = readBidFileBytes(bytesOf(CURRENT))
    const b = readBidFileBytes(bytesOf({
      'Материалы': [['Наименование', 'Ед. изм.', 'Кол-во'], ['БЕТОН  В25 W8', 'м³', 5], ['Песок', 'м3', 2]],
      'Работы': [['Наименование', 'Ед. изм.', 'Объём'], ['Устройство монолитной плиты', 'м3', 5]],
    }))
    const m = mergeBidFiles([{ id: 1, name: 'ВОР КЖ', parsed: a }, { id: 2, name: 'ВОР КЖ изм.1', parsed: b }])
    const concrete = m.materials.find((p) => p.itemKey === bidItemKey('Бетон В25 W8'))
    assert.equal(concrete.volume, 135.5, '«м³» = «м3», регистр и пробелы не важны')
    assert.deepEqual(concrete.docs, ['ВОР КЖ', 'ВОР КЖ изм.1'])
    assert.equal(m.materials.length, 3)
    assert.equal(m.works.find((p) => p.name === 'Устройство монолитной плиты').volume, 135.5)
    assert.equal(bidUnitKey('м³'), bidUnitKey('м3'))
    assert.equal(rateKey({ kind: 'material', item_key: concrete.itemKey, unit_key: concrete.unitKey }), concrete.key)
  })

  it('суммы листа «КП»: цена × объём, по разделам с вложенностью и по всему ВОР; строки без цены — «нет цены»', () => {
    const r = readBidWorkbook(book(CURRENT))
    const prices = new Map([
      [bidKey('material', 'Бетон В25 W8', 'м3'), 7800],
      [bidKey('work', 'Устройство монолитной плиты', 'м3'), 2500],
    ])
    const s = priceStructure(r.structure, prices)
    const byName = Object.fromEntries(s.rows.filter((x) => x.type === 'section').map((x) => [x.name, x]))
    assert.equal(byName['Плита паркинга'].materials, lineTotal(7800, 122.9))
    assert.equal(byName['Плита паркинга'].works, lineTotal(2500, 120.5))
    assert.equal(byName['Приямки'].materials, lineTotal(7800, 10.2))
    assert.equal(byName['Монолитные работы'].works, lineTotal(2500, 120.5) + lineTotal(2500, 10), 'верхний раздел — сумма вложенных')
    assert.equal(s.totals.items, 6)
    assert.equal(s.totals.priced, 4)
    assert.equal(s.rows.find((x) => x.name.startsWith('Арматура')).price, null)
    assert.equal(lineTotal(7800.456, 2), 15600.91)
    assert.equal(lineTotal(null, 2), null)
  })
})

describe('Главный лист и анкета', () => {
  it('«Особые условия» — строки под заголовком до пустой строки; анкета и «РАБОТЫ» — мимо', () => {
    assert.deepEqual(readBidWorkbook(book(CURRENT)).conditions, [
      'ГУ в размере 5 % (Пять процентов)',
      'Гарантия на материалы/оборудование 60 мес.',
      'Шаблон договора подряда в тендерном пакете',
      'График производства работ в соответствии с документом в тендерном пакете',
    ])
    assert.deepEqual(readBidFileBytes(bytesOf(CURRENT)).conditions.length, 4, 'главный лист читается и из байтов')
    // Условия вплотную к анкете — останавливаемся на её заголовке.
    const tight = book({ x: [['Особые условия'], ['ГУ 5 %'], ['Квалификационная и контактная информация'], ['ИНН']] })
    assert.deepEqual(readMainConditions(tight.Sheets.x), ['ГУ 5 %'])
    assert.deepEqual(readMainConditions(book({ x: [['Анкета'], ['ИНН']] }).Sheets.x), [])
    const noMain = readBidFileBytes(bytesOf({ 'Материалы': CURRENT['Материалы'] }))
    assert.deepEqual(noMain.conditions, [])
  })

  it('ставка НДС: варианты как у контрагентов (без 20 %, 10 % и «Без НДС»); прежний «Без НДС» — не 0 %; в т. ч. НДС — сумма × ставка / (100 + ставка)', () => {
    assert.deepEqual(VAT_OPTIONS, ['22 %', '7 %', '5 %', '0 %'])
    assert.deepEqual(parseVatAnswer('22 %'), { rate: 22, exempt: false })
    assert.deepEqual(parseVatAnswer('22'), { rate: 22, exempt: false }, 'как в ячейке Excel')
    assert.deepEqual(parseVatAnswer('без НДС'), { rate: 0, exempt: true })
    assert.deepEqual(parseVatAnswer('0 %'), { rate: 0, exempt: false })
    assert.equal(parseVatAnswer(''), null)
    assert.equal(parseVatAnswer('да'), null)
    assert.equal(vatIncluded(1220, { rate: 22, exempt: false }), 220)
    assert.equal(vatIncluded(1000, { rate: 0, exempt: true }), 0)
    assert.equal(vatIncluded(1000, null), 0)
    assert.equal(vatLabel({ rate: 5, exempt: false }), '5 %')
    assert.equal(vatLabel(null), 'не указан')
    const fields = [{ id: 'a', code: null }, { id: 'v', code: VAT_FIELD_CODE, kind: 'select', options: VAT_OPTIONS }]
    assert.deepEqual(vatFromAnswers(fields, { v: '10 %' }), { rate: 10, exempt: false })
    assert.equal(vatFromAnswers([{ id: 'a' }], { a: '10 %' }), null, 'без поля НДС — ставки нет')
    assert.equal(answerAllowed(fields[1], '18 %'), false)
    assert.equal(answerAllowed(fields[1], '5 %'), true)
    for (const gone of ['20 %', '10 %', 'Без НДС']) assert.equal(answerAllowed(fields[1], gone), false, `${gone} — не из списка`)
    assert.equal(answerAllowed(fields[1], ''), true, 'пусто — убрать ответ')
    assert.equal(answerAllowed({ kind: 'text' }, 'что угодно'), true)
    assert.deepEqual(parseOptions(' да \nнет; да\n\n  частично  '), ['да', 'нет', 'частично'])
  })
})

describe('Цены из файла подрядчика', () => {
  const positions = (() => {
    const r = readBidFileBytes(bytesOf(CURRENT))
    return mergeBidFiles([{ id: 1, name: 'ВОР', parsed: r }])
  })()
  const all = [...positions.materials, ...positions.works]
  const groups = bidGroups(all)

  it('заполненный ВОР отдела: строки листов «Материалы» и «Работы» — со своим видом', () => {
    const wb = book({
      'Материалы': [['Наименование', 'Ед. изм.', 'Кол-во', 'Цена за ед. с НДС'], ['Бетон В25 W8', 'м3', 120.5, 7800], ['Арматура А500С d12', 'т', 3.25, '85 000,50']],
      'Работы': [['Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС'], ['Устройство монолитной плиты', 'м3', 130.5, 2500]],
    })
    const doc = itemsFromBidWorkbook(XLSX, wb)
    assert.equal(doc.items.length, 3)
    assert.deepEqual(doc.items.map((i) => i.kindHint), ['material', 'material', 'work'])
    const matched = matchBidItems(doc.items, groups)
    assert.deepEqual(matched.map((m) => m.match?.group.position.kind), ['material', 'material', 'work'])
    assert.ok(matched.every((m) => m.match.exact))
    assert.equal(doc.items[1].price, 85000.5)
    assert.equal(itemsFromBidWorkbook(XLSX, book({ Прайс: [['Наименование', 'Цена'], ['x', 1]] })), null, 'не ВОР — общий разбор')
  })

  it('свой прайс: точное совпадение наименования (регистр, пробелы, ё), иначе похожее — со степенью похожести', () => {
    const items = [
      { name: 'бетон в25  w8', unit: 'м3', price: 7700 },
      { name: 'Арматура А500С диаметр 12', unit: 'т', price: 80000 },
      { name: 'Кирпич облицовочный', unit: 'шт', price: 30 },
    ]
    const matched = matchBidItems(items, groups)
    assert.equal(matched[0].match.exact, true)
    assert.equal(matched[0].match.group.position.name, 'Бетон В25 W8')
    assert.equal(matched[1].match?.group.position.name, 'Арматура А500С d12')
    assert.equal(matched[1].match.exact, false)
    assert.equal(matched[2].match, null, 'непохожее — не сопоставляется')
    assert.deepEqual(searchBidGroups('плиты', groups, 'work').map((g) => g.name).sort(), ['Армирование плиты', 'Устройство монолитной плиты'])
    assert.deepEqual(searchBidGroups('плиты', groups, 'material'), [], 'поиск — среди позиций своего вида')
  })

  it('одна позиция — одной строке файла: дубль строки остаётся без пары', () => {
    const matched = matchBidItems([
      { name: 'Бетон В25 W8', unit: 'м3', price: 7700 },
      { name: 'Бетон В25 W8', unit: 'м3', price: 7900 },
    ], groups)
    assert.ok(matched[0].match)
    assert.equal(matched[1].match, null)
  })
})

describe('Шаблон КП: чужой файл не читается', () => {
  const items = [{ id: 'i1', row_number: 1, cost_name: 'Монтаж', work_volume: 2, estimate_name: 'Основная смета' }]

  it('файл другого вида (например, сам ВОР): строки не читаются, а цены из чужих колонок не появляются', () => {
    const vor = [['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена', 'Итого', '', '', 100, 200], [1, 'Монтаж', 'м2', 2, 100, 200, '', '', 100, 200]]
    const res = matchProposalRows(vor, items)
    assert.equal(res.notTemplate, true)
    assert.deepEqual(res.rows, [])
  })

  it('шаблон без служебного столбца и с ним читается как раньше', () => {
    const headers = TEMPLATE_HEADERS.filter((h) => h !== ANCHOR_HEADER)
    const noAnchor = matchProposalRows([headers, [1, '', '', 'Монтаж', '', 'м2', 2, '', 100, 50]], items)
    assert.equal(noAnchor.notTemplate, undefined)
    assert.equal(noAnchor.matchedBy, 'number')
    assert.equal(noAnchor.rows[0].total_unit_price, 150)
    const row = Array(TEMPLATE_HEADERS.length).fill('')
    row[8] = 100
    row[TEMPLATE_HEADERS.indexOf(ANCHOR_HEADER)] = 'i1'
    const anchored = matchProposalRows([TEMPLATE_HEADERS, row], items)
    assert.equal(anchored.matchedBy, 'anchor')
    assert.equal(anchored.rows[0].unit_price_materials, 100)
  })

  it('суммы — как у КП, загруженного сотрудником: материалы на общий расход, работы на объём по виду работ', () => {
    // У строки материала объём работ пуст, количество — в общем расходе: раньше сумма материалов выходила 0.
    const vorItems = [
      { id: 'w1', row_number: 1, cost_name: 'Прокладка кабеля', work_volume: 4000, material_consumption: null, estimate_name: 'Основная смета' },
      { id: 'm1', row_number: 2, cost_name: 'Кабель ВВГнг 3x2,5', work_volume: null, material_consumption: 4000, estimate_name: 'Основная смета' },
    ]
    const anchorCol = TEMPLATE_HEADERS.indexOf(ANCHOR_HEADER)
    const line = (id, mat, work) => {
      const r = Array(TEMPLATE_HEADERS.length).fill('')
      r[8] = mat
      r[9] = work
      r[anchorCol] = id
      return r
    }
    const res = matchProposalRows([TEMPLATE_HEADERS, line('w1', '', 150), line('m1', 95, '')], vorItems)
    const byId = Object.fromEntries(res.rows.map((r) => [r.estimate_item_id, r]))
    assert.equal(byId.w1.total_works, 600000)
    assert.equal(byId.w1.total_cost, 600000)
    assert.equal(byId.m1.total_materials, 380000)
    assert.equal(byId.m1.total_cost, 380000)
  })
})

// Свой ВОР подрядчика с расценками (миграция 20270113, решение пользователя 11.11.2026): цены читает тот же разбор, что «Цены из
// файла», сумма ведомости — цена файла × объём ВОР отдела; сводка по ведомостям — как «ВОР × подрядчик» в «Сравнении КП».
describe('Свой ВОР с расценками: сводка по ведомости и по тендеру', async () => {
  const { summarizeBidFile, bidFileVat } = await import('../../src/utils/bidFileSummary.js')
  const { bidFilesTable, summaryCounted, summaryIncomplete, coverageText } = await import('../../src/utils/bidFiles.js')
  const { readBidPriceDoc } = await import('../../src/utils/bidImport.js')
  const vor = readBidFileBytes(bytesOf(CURRENT))
  const positions = [...vor.materials, ...vor.works]

  // Подрядчик заполнил цены в том же файле ВОР: бетон и арматура, из работ — только плита; объём у себя поправил — не в счёт.
  const filled = () => {
    const copy = JSON.parse(JSON.stringify(CURRENT))
    copy['Материалы'][3][4] = 7800
    copy['Материалы'][4][4] = '85 000'
    copy['Материалы'][5][4] = 7800
    copy['Материалы'][3][3] = 999
    copy['Работы'][1][4] = 2500
    return bytesOf(copy)
  }

  it('заполненный ВОР отдела: цена × объём ведомости, отдельно материалы и работы; сколько позиций с ценой', async () => {
    const s = summarizeBidFile(await readBidPriceDoc(filled(), 'ВОР к1 — Альфа.xlsx'), positions)
    assert.equal(s.error, undefined)
    assert.equal(s.materials, 7800 * 130.5 + 85000 * 3.25)
    assert.equal(s.works, 2500 * 130.5)
    assert.equal(s.total, s.materials + s.works)
    assert.deepEqual(s.items, { material: 2, work: 2 })
    assert.deepEqual(s.priced, { material: 2, work: 1 })
    assert.equal(s.vat, 'gross')
    assert.ok(summaryCounted(s))
    assert.equal(summaryIncomplete(s, 'material'), false)
    assert.equal(summaryIncomplete(s, 'work'), true, 'армирование без цены — итог неполный')
    assert.equal(coverageText(s, 'work'), 'Цены у 1 из 2 позиций работ')
  })

  it('НДС: «без НДС» в документе — НДС сверху; подрядчик без НДС — как есть', () => {
    const doc = { items: [{ name: 'Бетон В25 W8', unit: 'м3', price: 1000, priceVat: 'net' }], vat: { mode: 'net', rate: 22 } }
    assert.equal(summarizeBidFile(doc, positions).materials, 1220 * 130.5)
    assert.equal(summarizeBidFile(doc, positions).vat, 'net')
    const exempt = summarizeBidFile(doc, positions, { exempt: true })
    assert.equal(exempt.materials, 1000 * 130.5)
    assert.equal(exempt.vat, 'exempt')
    assert.equal(bidFileVat({ vat: null }, { rate: 7 }).rate, 7, 'ставка документа не указана — из анкеты')
  })

  it('не прочитался, ВОР отдела не разобран, цен по позициям нет — сумма не считается, причина записана', () => {
    assert.deepEqual(summarizeBidFile({ error: 'no_table' }, positions), { v: 1, error: 'no_table' })
    assert.equal(summarizeBidFile({ items: [{ name: 'Бетон В25 W8', unit: 'м3', price: 1 }] }, null).error, 'no_vor')
    const none = summarizeBidFile({ items: [{ name: 'Кирпич облицовочный', unit: 'шт', price: 30 }] }, positions)
    assert.equal(none.error, 'no_prices')
    assert.equal(summaryCounted(none), false)
  })

  it('сводка тендера: файл — к своей ведомости; ВОР заменили — файл прежней версии по имени, в итог не входит; ведомости нет — тоже', () => {
    const vors = [{ id: 'v1', file_name: 'ВОР к1.xlsx' }, { id: 'v2-new', file_name: 'ВОР к2.xlsx' }, { id: 'v3', file_name: 'ВОР к3.xlsx' }]
    const sum = (total, over = {}) => ({ v: 1, materials: total / 2, works: total / 2, total, items: { material: 1, work: 1 }, priced: { material: 1, work: 1 }, ...over })
    const mine = [
      { id: 'f1', vor_file_id: 'v1', vor_name: 'ВОР к1', summary: sum(100) },
      { id: 'f2', vor_file_id: 'v2-old', vor_name: 'ВОР к2', summary: sum(50, { priced: { material: 0, work: 1 } }) },
      { id: 'f4', vor_file_id: 'gone', vor_name: 'ВОР паркинга', summary: sum(1000) },
    ]
    const t = bidFilesTable(vors, mine)
    assert.deepEqual(t.rows.map((r) => [r.vor.id, r.file?.id || null, r.stale]), [['v1', 'f1', false], ['v2-new', 'f2', true], ['v3', null, false]])
    assert.deepEqual(t.orphans.map((f) => f.id), ['f4'])
    // Расценка к прежней версии посчитана по старым объёмам — видна у новой версии, но в ИТОГО не входит, пока её не загрузят заново.
    assert.deepEqual([t.totals.materials, t.totals.works, t.totals.total], [50, 50, 100])
    assert.deepEqual([t.totals.uploaded, t.totals.counted, t.totals.stale, t.totals.incomplete], [1, 1, 1, false])
    // Файл без суммы — загружен, но в итог не входит.
    const t2 = bidFilesTable(vors, [{ id: 'f1', vor_file_id: 'v1', vor_name: 'ВОР к1', summary: { v: 1, error: 'no_prices' } }])
    assert.deepEqual([t2.totals.uploaded, t2.totals.counted, t2.totals.total], [1, 0, 0])
  })
})

// Просьба пользователя 11.11.2026: «нигде нет багов с расценками». Случаи с настоящих заполненных ВОР подрядчиков (Примавера 14, вентиляция,
// ЦентрИнжиниринг): цены вписаны на листах корпусов, а «Материалы» / «Работы» остались с нулями — сводка была «0 ₽, цены у всех позиций».
describe('Свой ВОР с расценками: нули, повторы, две цены в строке', async () => {
  const { summarizeBidFile, priceBidPositions } = await import('../../src/utils/bidFileSummary.js')
  const { readBidPriceDoc, itemHasPrice } = await import('../../src/utils/bidImport.js')
  const vor = readBidFileBytes(bytesOf(CURRENT))
  const positions = [...vor.materials, ...vor.works]
  const zeroLists = () => {
    const copy = JSON.parse(JSON.stringify(CURRENT))
    for (const r of [3, 4, 5]) copy['Материалы'][r][4] = 0
    for (const r of [1, 2]) copy['Работы'][r][4] = 0
    return copy
  }

  it('ноль — не цена: листы «Материалы» / «Работы» с нулями, цены на листе корпуса — цены берутся с листа корпуса', async () => {
    const book = zeroLists()
    book['Корпус 1'] = [
      ['Наименование', 'Ед. изм.', 'Кол-во', 'Цена материалы', 'Цена СМР'],
      ['Устройство монолитной плиты', 'м3', 120.5, '', 2500],
      ['Бетон В25 W8', 'м3', 120.5, 7800, ''],
      ['Армирование плиты', 'т', 3.25, '', 30000],
      ['Арматура А500С d12', 'т', 3.25, 85000, ''],
    ]
    const doc = await readBidPriceDoc(bytesOf(book), 'ВОР — цены по корпусам.xlsx')
    assert.ok(doc.items.every(itemHasPrice), 'строк с нулём среди строк документа нет')
    const s = summarizeBidFile(doc, positions)
    assert.deepEqual(s.priced, { material: 2, work: 2 }, JSON.stringify(s))
    assert.equal(s.materials, 7800 * 130.5 + 85000 * 3.25)
    assert.equal(s.works, 2500 * 130.5 + 30000 * 3.25, 'у работы — цена СМР, а не пустая цена материалов')
  })

  it('одни нули во всём файле — «цен нет», а не «0 ₽ и цены у всех позиций»', async () => {
    const s = summarizeBidFile(await readBidPriceDoc(bytesOf(zeroLists()), 'Пустой ВОР.xlsx'), positions)
    assert.equal(s.error, 'no_prices', 'сумма не считается — кабинет пишет «цены не распознаны»')
    assert.deepEqual(s.priced, { material: 0, work: 0 })
  })

  it('незаполненный ВОР для проверки по договорным расценкам (keepBlank): нули — пустая цена, строки на месте', async () => {
    const doc = await readBidPriceDoc(bytesOf(zeroLists()), 'Пустой ВОР.xlsx', { keepBlank: true })
    assert.ok(doc.items.length >= 4)
    assert.ok(doc.items.every((it) => it.price == null && it.sum == null), JSON.stringify(doc.items[0]))
  })

  it('повтор позиции (листы корпусов) не забирает соседнюю позицию «по похожести»: у нерасценённой цены нет', () => {
    const near = [
      { kind: 'material', key: 'm|возд05', itemKey: 'воздуховод толщ 0 5', unitKey: 'м2', name: 'Воздуховод (толщ. 0,5)', unit: 'м2', volume: 100 },
      { kind: 'material', key: 'm|возд06', itemKey: 'воздуховод толщ 0 6', unitKey: 'м2', name: 'Воздуховод (толщ. 0,6)', unit: 'м2', volume: 50 },
    ]
    const items = [
      { name: 'Воздуховод (толщ. 0,5)', unit: 'м2', price: 1000, priceVat: 'gross', kindHint: 'material' },
      { name: 'Воздуховод (толщ. 0,5)', unit: 'м2', price: 1100, priceVat: 'gross', kindHint: 'material' },
      { name: 'Воздуховод (толщ. 0,6)', unit: 'м2', price: 0, priceVat: 'gross', kindHint: 'material' },
    ]
    const { prices } = priceBidPositions(items, near, { mode: 'gross' })
    assert.equal(prices.get('m|возд05'), 1000, 'первая строка с ценой')
    assert.equal(prices.has('m|возд06'), false, 'ноль у 0,6 — не расценено; повтор 0,5 цену ей не даёт')
    const s = summarizeBidFile({ items, vat: { mode: 'gross' } }, near)
    assert.deepEqual(s.priced, { material: 1, work: 0 })
    assert.equal(s.materials, 100000)
  })

  it('своё наименование подрядчика — по похожести, только к позиции без своей строки в файле', () => {
    const { prices, unmatched } = priceBidPositions(
      [{ name: 'Бетон B25 W8 (с доставкой)', unit: 'м3', price: 8000, priceVat: 'gross' }, { name: 'Кирпич', unit: 'шт', price: 30, priceVat: 'gross' }],
      positions, { mode: 'gross' })
    assert.equal(prices.get(positions.find((p) => p.name === 'Бетон В25 W8').key), 8000)
    assert.equal(unmatched, 1)
  })
})

// Тендер № 847: «ЗИЛ лот 33 ВОР ЭН» и «… от 03.11.2026 версия 2» — подрядчику только актуальная версия (миграция 20270114).
describe('Ведомости: только актуальная версия', async () => {
  const { currentVorFiles, bidFilesTable } = await import('../../src/utils/bidFiles.js')
  const vors = [{ id: 'old', file_name: 'ЗИЛ лот 33 ВОР ЭН.xlsx' }, { id: 'new', file_name: 'ЗИЛ лот 33 ВОР ЭН от 03.11.2026 версия 2.xlsx' }, { id: 'k2', file_name: 'ВОР к2.xlsx' }]

  it('заменённая ведомость не показывается; функции нет — все файлы', () => {
    const { current, priorOf } = currentVorFiles(vors, [{ file_id: 'old', current_file_id: 'new' }])
    assert.deepEqual(current.map((v) => v.id), ['new', 'k2'])
    assert.equal(priorOf.get('old'), 'new')
    assert.deepEqual(currentVorFiles(vors, null).current.map((v) => v.id), ['old', 'new', 'k2'])
  })

  it('заменившего файла среди ведомостей нет (отдел его удалил) — прежний остаётся: без ведомости подрядчик не останется', () => {
    assert.deepEqual(currentVorFiles(vors, [{ file_id: 'k2', current_file_id: 'gone' }]).current.map((v) => v.id), ['old', 'new', 'k2'])
  })

  it('замены цепочкой: «замена» заменила прежнюю и сама получила новую версию — прежняя скрыта, хоть самой «замены» в списке уже нет', () => {
    // A → B (отметка снабжения), B → C (новая версия): loadTenderFiles убрал B как прежнюю версию C.
    const list = [{ id: 'a', file_name: 'Прежняя.xlsx' }, { id: 'c', file_name: 'Замена.xlsx' }]
    const chain = [{ file_id: 'a', current_file_id: 'b' }, { file_id: 'b', current_file_id: 'c' }]
    const { current, priorOf } = currentVorFiles(list, chain)
    assert.deepEqual(current.map((v) => v.id), ['c'])
    assert.deepEqual([priorOf.get('a'), priorOf.get('b')], ['c', 'c'], 'расценка к A и к B — у C')
    // Конца цепочки в списке нет, а середина есть — прежняя всё равно скрыта, середина остаётся.
    assert.deepEqual(currentVorFiles([{ id: 'a' }, { id: 'b' }], chain).current.map((v) => v.id), ['b'])
    // Ни одного заменившего в списке нет — ведомость остаётся.
    assert.deepEqual(currentVorFiles([{ id: 'a' }], chain).current.map((v) => v.id), ['a'])
    // Отметки кругом не зацикливают.
    const loop = [{ file_id: 'b', current_file_id: 'c' }, { file_id: 'c', current_file_id: 'b' }]
    assert.deepEqual(currentVorFiles([{ id: 'c' }], loop).current.map((v) => v.id), ['c'])
  })

  it('расценка к прежней версии — у новой (по отметке версий, хоть имя другое), в итог не входит; есть своя к новой — прежняя в сиротах', () => {
    const { current, priorOf } = currentVorFiles(vors, [{ file_id: 'old', current_file_id: 'new' }])
    const sum = { v: 1, materials: 10, works: 0, total: 10, items: { material: 1, work: 0 }, priced: { material: 1, work: 0 } }
    const old = { id: 'f-old', vor_file_id: 'old', vor_name: 'ЗИЛ лот 33 ВОР ЭН', summary: sum, updated_at: '2026-10-20T00:00:00Z' }
    const t = bidFilesTable(current, [old], priorOf)
    const row = t.rows.find((r) => r.vor.id === 'new')
    assert.equal(row.file?.id, 'f-old')
    assert.equal(row.stale, true)
    assert.deepEqual([t.totals.counted, t.totals.total, t.totals.stale], [0, 0, 1])
    const fresh = { id: 'f-new', vor_file_id: 'new', vor_name: 'ЗИЛ лот 33 ВОР ЭН от 03.11.2026 версия 2', summary: sum, updated_at: '2026-11-10T00:00:00Z' }
    const t2 = bidFilesTable(current, [old, fresh], priorOf)
    assert.equal(t2.rows.find((r) => r.vor.id === 'new').file.id, 'f-new')
    assert.deepEqual(t2.orphans.map((f) => f.id), ['f-old'])
    assert.equal(t2.totals.total, 10)
  })
})

// Анкета и «Моя компания» — одни сведения (миграция 20270115).
describe('Анкета участника и «Моя компания»', async () => {
  const { companyFieldState, effectiveAnswers, fieldGroups, COMPANY_SOURCES, isCompanyField } = await import('../../src/utils/bidFormLinks.js')
  const fields = [
    { id: 'name', label: 'Наименование контрагента', kind: 'text', scope: 'company', source: 'name' },
    { id: 'vat', label: 'Ставка НДС', kind: 'select', options: ['22 %', '7 %', '5 %', '0 %'], code: 'vat', scope: 'company', source: 'vat' },
    { id: 'dir', label: 'Генеральный директор: ФИО, тел., e-mail', kind: 'text', scope: 'company', source: 'director' },
    { id: 'sro', label: 'Наличие СРО', kind: 'text', scope: 'company', source: null },
    { id: 'visit', label: 'Посещение объекта', kind: 'text', scope: 'tender', source: null },
  ]
  const card = {
    name: 'ООО Альфа', inn: '7707083893', legal_address: 'Москва, ул. Строителей, 1', actual_address: 'Москва, ул. Строителей, 1', vat_rate: 22,
    contacts: [{ full_name: 'Сметчикова С. С.', position: null, email: 'smeta@alpha.ru' }, { full_name: 'Директоров Д. Д.', position: 'Генеральный директор', phone: '+7 916 000-00-10', email: 'dir@alpha.ru' }],
  }

  it('связанное поле — из карточки и не меняется; адрес один, если юр. и факт. совпадают; руководитель — по должности', () => {
    assert.deepEqual(companyFieldState(fields[0], card, {}), { value: 'ООО Альфа', from: 'card', locked: true, cardRaw: null })
    assert.equal(companyFieldState(fields[1], card, {}).value, '22 %')
    assert.equal(companyFieldState(fields[2], card, {}).value, 'Директоров Д. Д., +7 916 000-00-10, dir@alpha.ru')
    assert.equal(COMPANY_SOURCES.find((s) => s.key === 'address').value(card), 'Москва, ул. Строителей, 1')
    assert.equal(COMPANY_SOURCES.find((s) => s.key === 'address').value({ ...card, actual_address: 'Химки' }), 'юр.: Москва, ул. Строителей, 1; факт.: Химки')
  })

  it('в карточке пусто или вариант не из списка анкеты — отвечает подрядчик, ответ — один на компанию', () => {
    const exempt = companyFieldState(fields[1], { vat_exempt: true }, { vat: { value: '0 %' } })
    assert.deepEqual([exempt.value, exempt.from, exempt.locked, exempt.cardRaw], ['0 %', 'company', false, 'Без НДС'])
    assert.equal(companyFieldState(fields[0], {}, { name: { value: 'ООО Альфа-2' } }).value, 'ООО Альфа-2')
    assert.equal(companyFieldState(fields[1], {}, { vat: { value: '20 %' } }).value, '', 'вариант, которого в списке больше нет, — как нет ответа')
  })

  it('анкета тендера: поля о компании — из «Моей компании», расхождение поправляется; по тендеру — как есть', () => {
    const { answers, patch } = effectiveAnswers(fields, { name: 'ООО Альфа', vat: '7 %', sro: 'нет', visit: 'были' }, card, { sro: { value: 'да' } })
    assert.deepEqual(patch, { vat: '22 %', dir: 'Директоров Д. Д., +7 916 000-00-10, dir@alpha.ru', sro: 'да' })
    assert.equal(answers.visit, 'были')
    // Таблицы ответов о компании нет (база раньше миграции): карточка работает, СРО — ответ тендера.
    assert.deepEqual(effectiveAnswers(fields, { sro: 'нет' }, card, null).answers.sro, 'нет')
    assert.deepEqual(fieldGroups(fields).tender.map((f) => f.id), ['visit'])
    assert.equal(isCompanyField({ scope: 'tender', source: 'gone' }), true, 'сведения нет в перечне — поле всё равно о компании, ответы не теряются')
  })

  it('«личные» поля (контактное лицо, почта, телефон вошедшего) дописываются только в пустой ответ тендера', () => {
    const personal = [
      { id: 'who', label: 'Контактное лицо', kind: 'text', scope: 'company', source: 'contact' },
      { id: 'mail', label: 'E-mail', kind: 'text', scope: 'company', source: 'email' },
      { id: 'tel', label: 'Телефон', kind: 'text', scope: 'company', source: 'phone' },
    ]
    // Вторая учётка той же организации: в анкете — сведения первой, они не переписываются.
    const second = { contact_name: 'Второй В. В.', contact_email: 'second@alpha.ru', contact_phone: '+7 916 000-00-22' }
    const { answers, patch } = effectiveAnswers(personal, { who: 'Первый П. П.', mail: 'first@alpha.ru' }, second, {})
    assert.deepEqual(patch, { tel: '+7 916 000-00-22' })
    assert.deepEqual(answers, { who: 'Первый П. П.', mail: 'first@alpha.ru', tel: '+7 916 000-00-22' })
  })
})

// ── Книга EstiMat (getVorBook): образцы настоящего генератора v12, integration/osp-tender/book-samples ────────────────────────
// Листы по порядку: «Главный лист», «КП», «МАТЕРИАЛЫ», «РАБОТЫ» — видимые; «ДАННЫЕ» — hidden; «_ESTIMAT» (якорь строк «КП» к id
// строк снимка /content) — veryHidden. Читатель кабинета ничего об EstiMat не знает: книга читается как книга отдела.
describe('Книга EstiMat: кабинет подрядчика читает образцы генератора', () => {
  const samples = bookSamples()
  const bytesOfSample = (s) => new Uint8Array(s.bytes)
  const kpSheet = (s) => XLSX.read(bytesOfSample(s), { type: 'array', sheets: ['КП'] }).Sheets['КП']
  const round4 = (v) => Math.round(v * 10000) / 10000
  const named = (v) => String(v ?? '').replace(/\s+/g, ' ').trim() !== ''
  // Строки снимка по id: работа и её материалы, количество — как в смете.
  const byId = (s) => {
    const works = new Map()
    const mats = new Map()
    for (const r of contentRows(s.content)) {
      works.set(r.id, r)
      for (const m of r.materials) mats.set(m.id, { ...m, itemId: r.id })
    }
    return { works, mats }
  }

  it('листы «Главный лист», «КП», «МАТЕРИАЛЫ», «РАБОТЫ» найдены; скрытые «ДАННЫЕ» и «_ESTIMAT» — не среди прочитанных; позиции — из «КП», если совпадают со списками', () => {
    for (const s of samples) {
      const r = readBidFileBytes(bytesOfSample(s))
      assert.equal(r.error, undefined, s.name)
      assert.deepEqual(r.sheets, { materials: 'МАТЕРИАЛЫ', works: 'РАБОТЫ', kp: 'КП', main: 'Главный лист' }, s.name)
      const full = XLSX.read(bytesOfSample(s), { type: 'array' })
      assert.deepEqual(full.Workbook.Sheets.map((x) => [x.name, x.Hidden]), [['Главный лист', 0], ['КП', 0], ['МАТЕРИАЛЫ', 0], ['РАБОТЫ', 0], ['ДАННЫЕ', 1], ['_ESTIMAT', 2]], s.name)
      for (const hidden of ['ДАННЫЕ', '_ESTIMAT']) assert.ok(!Object.values(r.sheets).includes(hidden), `${s.name}: ${hidden} не читается`)
      // Позиции вида — из строк «КП» по полному ключу, когда они совпадают со списком; в names «КП» делит наименование по единицам,
      // а список — нет, поэтому позиции остаются списочными. Нет материалов в составе (no-materials) — их нет ни там, ни там.
      const from = s.name === 'names' ? 'sheet' : 'kp'
      assert.deepEqual(r.sources, { material: s.name === 'no-materials' ? null : from, work: from }, s.name)
      assert.deepEqual(r.listSources || r.sources, { material: s.name === 'no-materials' ? null : 'sheet', work: 'sheet' }, s.name)
      assert.deepEqual([r.v12, r.collision], [true, s.name === 'names'], s.name)
    }
  })

  it('позиции сходятся со списками: объём — сохранённое значение D (формула массива с результатом); сумма объёмов равна количествам снимка', () => {
    for (const s of samples) {
      const r = readBidFileBytes(bytesOfSample(s))
      // Строки листа глазами: наименование (B), ед. изм. (C), объём — сохранённый результат формулы (D), данные с 4-й строки.
      const list = (name, kind) => {
        const ws = XLSX.read(bytesOfSample(s), { type: 'array', sheets: [name] }).Sheets[name]
        const want = new Map()
        for (let row = 4; ws[`B${row}`]; row++) {
          const key = bidKey(kind, String(ws[`B${row}`].v), String(ws[`C${row}`]?.v ?? ''))
          want.set(key, round4((want.get(key) ?? 0) + Number(ws[`D${row}`].v)))
        }
        return want
      }
      for (const [kind, sheet, found] of [['work', 'РАБОТЫ', r.works], ['material', 'МАТЕРИАЛЫ', r.materials]]) {
        assert.deepEqual(new Map(found.map((p) => [p.key, p.volume])), list(sheet, kind), `${s.name}: ${sheet}`)
      }
      // Справочник EstiMat суммирует по наименованию объём всех строк и единиц — итог тот же, что у снимка (строки без наименования отброшены).
      const rows = contentRows(s.content)
      const total = (xs) => round4(xs.reduce((n, v) => n + Number(v), 0))
      assert.equal(total(r.works.map((p) => p.volume)), total(rows.filter((x) => named(x.name)).map((x) => x.quantity)), `${s.name}: объём работ`)
      assert.equal(total(r.materials.map((p) => p.volume)), total(rows.flatMap((x) => x.materials).filter((m) => named(m.name)).map((m) => m.quantity)), `${s.name}: объём материалов`)
    }
  })

  it('структура «КП»: объём материала — колонка G и равен количеству из /content по якорю; «Коэф. расхода» (H) его не подменяет', () => {
    for (const s of samples) {
      const ws = kpSheet(s)
      const det = detectKpColumns(ws)
      // A № п/п, B КОД, D наименование, F ед. изм., G объём; H «Коэф. расхода» — не «расход»: поля consumption нет, колонка — factor.
      assert.deepEqual(det.columns, { num: 0, code: 1, name: 3, unit: 5, volume: 6, consumption: null, factor: 7 }, s.name)
      assert.equal(det.headerRow, 8, s.name)
      assert.equal(parseKpSheet(ws, det).consumptionFactor, false, s.name)

      const { structure } = readBidFileBytes(bytesOfSample(s))
      const at = new Map(structure.map((x) => [x.row, x]))
      const { works, mats } = byId(s)
      const anchor = readBookAnchor(s.bytes)
      let checked = 0
      for (const a of anchor.rows) {
        const src = a.kind === 'work' ? works.get(a.itemId) : mats.get(a.materialId)
        assert.ok(src, `${s.name}: строка ${a.row} якоря есть в снимке`)
        if (!named(src.name)) { assert.ok(!at.has(a.row), `${s.name}: строка ${a.row} без наименования читателем пропущена`); continue }
        const row = at.get(a.row)
        assert.equal(row?.type, a.kind, `${s.name}: строка ${a.row}`)
        assert.equal(row.volume, Number(src.quantity), `${s.name}: объём строки ${a.row} — количество из /content`)
        checked += 1
        // Коэффициент — рядом, в H (у работы пусто); как объём он не читается.
        if (a.kind === 'material') assert.equal(ws[`H${a.row}`].v, src.qtyRatio, `${s.name}: H${a.row} — коэффициент`)
      }
      assert.ok(checked > 0 || s.name === 'no-materials', s.name)
      // Разделы на строки якоря не попали; строк работ и материалов — столько же, сколько в якоре с непустым наименованием.
      const anchored = new Set(anchor.rows.map((a) => a.row))
      assert.ok(structure.filter((x) => x.type === 'section').every((x) => !anchored.has(x.row)), s.name)
      assert.equal(structure.filter((x) => x.type !== 'section').length, checked, s.name)
    }
  })

  it('малые книги: 1–2 материала с коэффициентом 1,05 и 2 — объём материала 150 (колонка G), а не коэффициент', () => {
    const mats = (name) => readBidFileBytes(bytesOfSample(samples.find((s) => s.name === name))).structure.filter((x) => x.type === 'material')
    assert.deepEqual(mats('small-1').map((x) => [x.name, x.volume]), [['Смесь для стяжки', 150]])
    assert.deepEqual(mats('small-2').map((x) => [x.name, x.volume]), [['Смесь для стяжки', 150], ['Мастика битумная', 150]])
    const small2 = samples.find((s) => s.name === 'small-2')
    assert.deepEqual(contentRows(small2.content).flatMap((r) => r.materials.map((m) => m.qtyRatio)), [1.05, 2], 'коэффициенты снимка')
  })

  it('пустые наименования: работа без наименования пропущена читателем, её материалы остаются в структуре (известное ограничение показа)', () => {
    const s = samples.find((x) => x.name === 'empty-names')
    const r = readBidFileBytes(bytesOfSample(s))
    assert.deepEqual(r.structure.filter((x) => x.type === 'work').map((x) => x.name), ['Штукатурка стен'])
    assert.deepEqual(r.structure.filter((x) => x.type === 'material').map((x) => x.name), ['Смесь штукатурная', 'Грунтовка', 'Сетка штукатурная'])
    assert.deepEqual(r.works.map((p) => p.name), ['Штукатурка стен'], 'позиции — из списков, пустое наименование в них отброшено генератором')
  })

  it('names: книга печатает одно написание на группу, единицы работ и материалов — первая; в «КП» остаются все единицы', () => {
    const s = samples.find((x) => x.name === 'names')
    const r = readBidFileBytes(bytesOfSample(s))
    assert.deepEqual(r.works.map((p) => [p.name, p.unit, p.volume]), [['Монтаж кронштейнов', 'шт', 25], ['Окраска стен', 'м2', 62.5], ['Шпаклёвка стен', 'м2', 25]])
    assert.equal(r.works.find((p) => p.name === 'Шпаклёвка стен').rows, 2, '«Шпаклёвка» и «Шпаклевка» — две строки списка, ОСП их склеивает (ё = е)')
    assert.deepEqual(r.structure.filter((x) => x.type === 'work').slice(0, 2).map((x) => [x.name, x.unit]), [['Монтаж кронштейнов', 'шт'], ['Монтаж кронштейнов', 'компл']])
    assert.equal(r.structure.filter((x) => x.type === 'work' && x.name === 'Окраска стен').length, 5, 'все написания группы — под одним')
  })

  it('«Главный лист»: условия — блок «Особые условия…» (B13); анкета после них не попадает в условия', () => {
    const want = ['ГУ в размере 5 % (Пять процентов)', 'Гарантия на материалы/оборудование 60 мес.', 'Шаблон договора подряда в тендерном пакете',
      'График производства работ в соответствии с документом в тендерном пакете']
    for (const s of samples) {
      const ws = XLSX.read(bytesOfSample(s), { type: 'array', sheets: ['Главный лист'] }).Sheets['Главный лист']
      assert.equal(ws.B13.v, 'Особые условия, которые необходимо учесть:', s.name)
      assert.equal(ws.A22.v.startsWith('Квалификационная и контактная информация'), true, s.name)
      assert.deepEqual(readBidFileBytes(bytesOfSample(s)).conditions, want, s.name)
    }
  })
})

describe('Разбор «КП»: причины пропуска наименования (kpSkipReason) и «Коэф. расхода»', () => {
  it('kpSkipReason: «Итого/Всего», из одних цифр, слово «наименование» — причина; обычное наименование — null', () => {
    assert.equal(kpSkipReason('Итого по разделу'), 'total_word')
    assert.equal(kpSkipReason('ВСЕГО'), 'total_word')
    assert.equal(kpSkipReason('Итого'), 'total_word')
    assert.equal(kpSkipReason('12'), 'digits_only')
    assert.equal(kpSkipReason('3'), 'digits_only')
    assert.equal(kpSkipReason('Наименование затрат'), 'header_word')
    assert.equal(kpSkipReason('Наименование материала'), 'header_word')
    for (const ok of ['Бетон В25 W8', 'Итоговая отделка', 'Всегда готов', '12 м3', '№ п/п', '']) assert.equal(kpSkipReason(ok), null, ok)
    // Порядок правил: «Итого 5» — слово, а не цифры.
    assert.equal(kpSkipReason('Итого 5'), 'total_word')
  })

  it('parseKpSheet пропускает по тем же правилам: «Итого» до позиций, номера колонок и повтор шапки — skipped; «Итого» после позиций — конец таблицы', () => {
    const ws = book({
      x: [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ'],
        ['', '', 'Итого', '', ''],
        [1, 2, 3, 4, 5],
        ['', '', '7', '', ''],
        ['', '', 'Наименование затрат', '', ''],
        ['1', 'Р', 'Кладка', 'м3', 5],
        ['', 'Мат', 'Кирпич', 'шт', 100],
        ['', '', 'Итого с НДС', '', ''],
        ['2', 'Р', 'Не читается: после «Итого»', 'м3', 1],
      ],
    }).Sheets.x
    const r = parseKpSheet(ws)
    assert.deepEqual(r.rows.map((x) => [x.type, x.name]), [['work', 'Кладка'], ['material', 'Кирпич']])
    assert.equal(r.skipped, 4, 'Итого до позиций, строка номеров колонок (в наименовании «3»), «7», повтор шапки')
  })

  it('книга отдела: «Коэф. расхода» левее «Общий расход» — объём материала берётся из «Общий расход» (раньше — из первого столбца с «расход», то есть коэффициент)', () => {
    const header = ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ', 'Коэф. расхода', 'Общий расход по материалу']
    const ws = book({
      'КП': [
        header,
        ['1', 'Р', 'Прокладка кабеля', 'м', 100, '', ''],
        ['', 'Мат', 'Кабель ВВГ', 'м', 100, 1.2, 120],
        ['2', 'Р', 'Монтаж лотков', 'м', 50, '', ''],
        ['', 'Мат', 'Лоток', 'м', 50, 1.05, 52.5],
      ],
    }).Sheets['КП']
    const det = detectKpColumns(ws)
    assert.deepEqual(det.columns, { num: 0, code: 1, name: 2, unit: 3, volume: 4, consumption: 6, factor: 5 }, '«Коэф.» — factor, не consumption')
    assert.deepEqual(parseKpSheet(ws, det).rows.filter((x) => x.type === 'material').map((x) => x.volume), [120, 52.5])
  })

  it('«Общий расход (с коэффициентом потерь)» — по-прежнему расход: «Коэф.» — только заголовок, который с этого слова начинается', () => {
    const ws = book({
      'КП': [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ', 'Общий расход (с коэффициентом потерь)'],
        ['1', 'Р', 'Прокладка кабеля', 'м', 100, ''],
        ['', 'Мат', 'Кабель ВВГ', 'м', 100, 105],
      ],
    }).Sheets['КП']
    const det = detectKpColumns(ws)
    assert.deepEqual(det.columns, { num: 0, code: 1, name: 2, unit: 3, volume: 4, consumption: 5, factor: null })
    assert.deepEqual(parseKpSheet(ws, det).rows.filter((x) => x.type === 'material').map((x) => x.volume), [105])
    // «Коэффициент расхода» и «Коэф. расхода» (с пробелами и регистром) — коэффициент.
    for (const head of ['Коэффициент расхода', '  КОЭФ. расхода', 'коэф']) {
      const w = book({ x: [['№ п/п', 'КОД', 'Наименование затрат', 'Объем по виду работ', head]] }).Sheets.x
      assert.deepEqual([detectKpColumns(w).columns.consumption, detectKpColumns(w).columns.factor], [null, 4], head)
    }
  })

  it('«К-т расхода» — тоже коэффициент; «Общий расход с учётом коэф.» — расход, «Объём с коэф. запаса» — объём (заголовок не с «коэф» / «к-т»)', () => {
    const columns = (head, volumeHead = 'Объем по виду работ') => detectKpColumns(book({
      x: [['№ п/п', 'КОД', 'Наименование затрат', volumeHead, head]],
    }).Sheets.x).columns
    for (const head of ['К-т расхода', 'к-т расхода по материалу', ' К-Т. расхода']) {
      assert.deepEqual([columns(head).consumption, columns(head).factor], [null, 4], head)
    }
    assert.deepEqual([columns('Общий расход с учётом коэф.').consumption, columns('Общий расход с учётом коэф.').factor], [4, null])
    // Единственная колонка с количеством: «Объём с коэф. запаса» — объём, не коэффициент.
    const w = book({ x: [['№ п/п', 'КОД', 'Наименование затрат', 'Объём с коэф. запаса'], ['1', 'Р', 'Кладка', 55]] }).Sheets.x
    const det = detectKpColumns(w)
    assert.deepEqual([det.columns.volume, det.columns.factor, det.columns.consumption], [3, null, null])
    assert.deepEqual(parseKpSheet(w, det).rows.map((x) => [x.name, x.volume]), [['Кладка', 55]])
  })

  it('«Коэф. расхода» без «Общий расход»: объём материала — «Объём по виду работ» (G книги EstiMat), коэффициент объёмом не становится даже в малой книге', () => {
    const ws = book({
      'КП': [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ/ материалов', 'Коэф. расхода по материалу'],
        ['1', 'Работа', 'Прокладка кабеля', 'м', 100, ''],
        ['', 'Мат', 'Кабель ВВГ', 'м', 120, 1.2],
      ],
    }).Sheets['КП']
    const r = parseKpSheet(ws)
    assert.deepEqual(r.rows.map((x) => [x.type, x.volume]), [['work', 100], ['material', 120]])
    assert.equal(r.consumptionFactor, false)
  })
})

describe('Строки «КП»: то, что только показывается («Тип», «Коэф. расхода», «Примечание»)', () => {
  const header = ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание (комментарии) от контрагента', 'Ед. изм.', 'Объем по виду работ',
    'Коэф. расхода', 'Примечание EstiMat', 'Состав', 'Примечание подрядчика']
  const ws = book({
    'КП': [
      header,
      ['1', '', 'лишнее', 'Стены', 'чужое', '', '', 5, 'к разделу', '', ''],
      ['1.1', 'Р', ' Основные ', 'Кладка', 'цена завышена', 'м3', 10, 7, 'Первая строка\r\n  вторая   строка \n\n', 'раствор М100', 'не читать'],
      ['', 'Мат', 'Давальческий', 'Кирпич', 'нет в наличии', 'шт', 4000, '1,05', '', '', 'не читать'],
      ['', 'Мат', '', 'Раствор', '', 'м3', 2, '', '', '', ''],
    ],
  }).Sheets['КП']

  it('factor — только у материалов, workType и note — только непустые; у раздела их нет; «Состав» — следующей строкой примечания', () => {
    const rows = parseKpSheet(ws).rows
    const shown = rows.map((r) => Object.fromEntries(['factor', 'workType', 'note'].filter((k) => k in r).map((k) => [k, r[k]])))
    assert.deepEqual(shown, [
      {},
      { workType: 'Основные', note: 'Первая строка\nвторая строка\nраствор М100' },
      { factor: 1.05, workType: 'Давальческий' },
      {},
    ])
    assert.deepEqual(rows.map((r) => r.volume), [null, 10, 4000, 2], 'объёмы от этих колонок не зависят')
  })

  it('примечание контрагента (подрядчика) не читается', () => {
    const det = detectKpColumns(ws)
    assert.deepEqual(det.extra, { workType: 2, note: 8, composition: 9 })
    assert.ok(!/чужое|завышена|нет в наличии|не читать/.test(JSON.stringify(parseKpSheet(ws, det).rows)))
  })

  it('ВОР прежнего вида: коэффициент — из «Общий расход»', () => {
    const old = book({
      'КП': [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу'],
        ['', 'Мат', 'Воздуховод', 'м2', 100, 1],
        ['', 'Мат', 'Гибкий D100', 'м', 34, 1.02],
        ['', 'Мат', 'Гибкий D160', 'м', 19, 1.02],
      ],
    }).Sheets['КП']
    assert.deepEqual(parseKpSheet(old).rows.map((r) => [r.volume, r.factor]), [[100, 1], [34, 1.02], [19, 1.02]])
  })

  it('«Примечание (объём по РД)» остаётся столбцом объёма, а не примечанием', () => {
    const w = book({
      'КП': [
        ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Примечание (объём по РД)', 'Примечание'],
        ['1', 'Р', 'Кладка', 'м3', 55, 'по проекту'],
      ],
    }).Sheets['КП']
    const det = detectKpColumns(w)
    assert.ok(det, 'шапка найдена: объём на месте')
    assert.deepEqual([det.columns.volume, det.extra.note], [4, 5])
    assert.deepEqual(parseKpSheet(w, det).rows.map((r) => [r.volume, r.note]), [[55, 'по проекту']])
  })
})

describe('Иерархия КП и видимость листов', () => {
  it('regular: разделы без номеров, включая явный уровень 0, повтор названия и пустое место', () => {
    const bytes = bookSamples().find((b) => b.name === 'regular').bytes
    const parsed = readBidFileBytes(bytes)
    const prices = new Map([...parsed.materials, ...parsed.works].map((p) => [p.key, 10]))
    const priced = priceStructure(parsed.structure, prices)
    const group = (row) => priced.rows.find((r) => r.row === row)
    for (const [row, amount] of [[11, 8125], [12, 6500], [26, 125]]) {
      assert.equal(group(row).works + group(row).materials, amount)
    }
    assert.equal(group(11).level, 0)
    assert.equal(group(13), undefined)
    assert.equal(priced.totals.materials + priced.totals.works, 11570)
    const sheet = XLSX.read(bytes, { cellStyles: true }).Sheets.КП
    sheet['!outline'] = { above: true }
    sheet.D13 = { t: 's', v: 'Корпус 2' }
    const place = parseKpSheet(sheet).rows.find((r) => r.row === 13)
    assert.equal(place.sectionLevel, 2)
    assert.equal(place.name, 'Корпус 2')
  })
  it('пустое место закрывает предыдущее, outline только у материалов не отменяет номера', () => {
    const ws = XLSX.utils.aoa_to_sheet([['№', 'Код', 'Наименование', 'Объём'], ['1', '', 'Раздел'], ['1.1', '', 'Вид'],
      ['', '', 'Место'], ['1', 'Работа', 'Х', 1], ['', '', ''], ['2', 'Работа', 'Х', 3]])
    ws['!outline'] = { above: true }
    ws['!rows'] = [0, 0, 0, 2, 3, 2, 3].map((level) => ({ level }))
    const { rows } = priceStructure(parseKpSheet(ws).rows, new Map([[bidKey('work', 'Х', ''), 10]]))
    assert.equal(rows[0].level, 1)
    assert.equal(rows.find((r) => r.name === 'Место').works, 10)
  })
  it('старые номера и граница файла не зависят от порядка документов', () => {
    const data = priceStructure([{ type: 'section', num: '1.1', fileId: 'a' },
      { type: 'work', name: 'X', volume: 2, fileId: 'b' }], new Map([[bidKey('work', 'X', ''), 10]]))
    assert.equal(data.rows[0].level, 2)
    assert.equal(data.rows[0].works, 0)
    assert.equal(data.totals.works, 20)
  })
  for (const bookType of ['xlsx', 'xlsm', 'xls']) {
    it(bookType + ' — скрытые списки и резервная структура не попадают в разбор', () => {
      const wb = XLSX.utils.book_new()
      const table = [['Код', 'Наименование', 'Ед.', 'Объём'], ['Работа', 'Скрытая', 'шт', 1]]
      for (const [name, data, hidden] of [['Работы', [['Наименование', 'Ед.', 'Объём'], ['Открытая', 'шт', 1]], 0],
        ['КП', table, 1], ['Прочее', table, 2]]) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), name)
        XLSX.utils.book_set_sheet_visibility(wb, name, hidden)
      }
      const result = readBidFileBytes(XLSX.write(wb, { type: 'array', bookType }))
      assert.deepEqual(result.works?.map((r) => r.name), ['Открытая'])
      assert.deepEqual(result.structure, [])
    })
  }
})
