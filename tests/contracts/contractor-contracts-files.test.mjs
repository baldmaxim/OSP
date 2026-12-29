// Раздел «Договоры» кабинета подрядчика: выгрузки в Excel и загрузка КС-2 (pages/contractor-contracts/model/xlsx.js,
// ks2File.js). Без базы и браузера; все названия и числа придуманные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSXNs from 'xlsx'
import { buildContracts, derive, totalsOf } from '../../src/pages/contractor-contracts/model/contracts.js'
import { buildPart } from '../../src/pages/contractor-contracts/model/pdc.js'
import { KS2_FILE_MB, matchRows, readKs2File, unitsDiffer } from '../../src/pages/contractor-contracts/model/ks2File.js'
import {
  buildEstimate, buildKs2, buildKs2Template, buildKs3, buildMaterials, buildPdc, buildRequest,
} from '../../src/pages/contractor-contracts/model/xlsx.js'

const XLSX = XLSXNs.read ? XLSXNs : XLSXNs.default

// ── Придуманные договоры ────────────────────────────────────────────────────

let seq = 0
const doc = (id, over = {}) => ({
  id, display_id: ++seq, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', deleted_at: null,
  contract_number: '15-ПД', contract_date: '2026-03-02', contract_amount: null, psdc_total: '0.00', psdc_applied_id: `p-${id}`,
  currency: 'RUB', vat_rate: '22.00', amount_includes_vat: true, changed_fields: [], work_name: 'Отделочные работы',
  work_start_date: '2026-04-01', work_end_date: '2026-12-31', tender_id: null, object_id: 'obj',
  objects: { id: 'obj', name: 'Дом на Тестовой', address: 'ул. Тестовая, 1' }, ...over,
})
const extra = (id, over = {}) => doc(id, { record_type: 'ds_extra', parent_contract_id: 'c', root_contract_id: 'c', contract_number: '1', ...over })

const fixed = (value, digits) => Number(value).toFixed(digits)
function work(id, { code = id, name = `Работа ${id}`, unit = 'м2', volume = 1, materialPrice = 0, workPrice = 0, dm = false, norm = null, parent = 's1', ...over } = {}) {
  const materialCost = fixed(volume * materialPrice, 2)
  const workCost = fixed(volume * workPrice, 2)
  return {
    id, logical_line_id: `line-${id}`, row_kind: 'process', number: code, name, unit, consumption_norm: norm, volume: fixed(volume, 5),
    material_price: fixed(materialPrice, 2), material_cost: materialCost, work_price: fixed(workPrice, 2), work_cost: workCost,
    unit_price: fixed(materialPrice + workPrice, 2), total_cost: dm ? workCost : fixed(Number(materialCost) + Number(workCost), 2),
    is_customer_material: dm, materials: null, manufacturer: null, parent_section_id: parent, legacy_deleted: false, ...over,
  }
}
const section = (id, number, name = `Раздел ${number}`, parent = null) => ({
  id, logical_line_id: `line-${id}`, row_kind: 'section', number, name, parent_section_id: parent, legacy_deleted: false,
})
const sumRows = (rows) => fixed(rows.reduce((sum, r) => sum + Number(r.total_cost || 0), 0), 2)

// Договор из частей: [{ rows, rate, included }]; первая — основной договор, остальные — доп. работы.
function setup(specs, { over = {}, acts = [], requests = [], docs = [] } = {}) {
  const list = specs.map((spec, i) => {
    const vat = { vat_rate: spec.rate === undefined ? '22.00' : spec.rate, amount_includes_vat: spec.included ?? true, currency: spec.currency || 'RUB' }
    const common = { ...vat, psdc_total: sumRows(spec.rows) }
    return i ? extra(`e${i}`, { ...common, contract_number: String(i) }) : doc('c', { ...common, ...over })
  })
  const contract = buildContracts({ docs: [...list, ...docs], engineers: new Map() })[0]
  const parts = contract.refs.filter((ref) => ref.psdcId).map((ref, i) => {
    const { rows, rate, included } = specs[i]
    return buildPart(ref, { total: sumRows(rows), vatRate: rate === undefined ? '22.00' : rate, vatIncluded: included ?? true, rows, changes: null })
  })
  const derived = () => derive(contract, parts, { acts, requests })
  return { contract, parts, derived, acts, requests }
}

const act = (number, input, over = {}) => ({ number, state: 'draft', periodFrom: '2026-05-01', periodTo: '2026-05-31', input, ...over })
function present(state, number, input, over) {
  const draft = act(number, input, over)
  state.acts.push({ ...draft, state: 'presented', input: undefined, lines: state.derived().actLines(draft) })
  return state.acts.at(-1)
}

// Две части с одинаковыми номерами разделов и позиций.
const mainRows = () => [
  section('s1', '1', 'Полы'),
  work('a', { code: '1.1', name: 'Устройство стяжки пола', volume: 100, materialPrice: 300, workPrice: 200, materials: 'Смесь цементная', manufacturer: 'Завод' }),
  work('b', { code: '1.2', name: 'Укладка керамогранита', volume: 2.00001, materialPrice: 1000, workPrice: 500, norm: '1.05', materials: 'Керамогранит' }),
  section('s11', '1.1', 'Плинтусы', 's1'),
  work('m', { code: '1.1.1', name: 'Монтаж плинтуса', unit: 'м', volume: 40, materialPrice: 90, workPrice: 50, dm: true, parent: 's11' }),
]
const extraRows = () => [
  section('t1', '1', 'Дополнительные полы'),
  work('x', { code: '1.1', name: 'Устройство стяжки пола', volume: 10, workPrice: 250, parent: 't1' }),
]
const two = (options) => setup([{ rows: mainRows() }, { rows: extraRows() }], options)

// ── Чтение книг ─────────────────────────────────────────────────────────────

function open({ bytes }) {
  const book = XLSX.read(new Uint8Array(bytes), { type: 'array', cellNF: true, cellStyles: true })
  const sheet = book.Sheets[book.SheetNames[0]]
  return { book, sheet, table: XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true }) }
}
const find = (table, label) => table.find((line) => line.includes(label))
const cellsOf = (sheet) => Object.entries(sheet).filter(([key]) => key[0] !== '!').map(([, cell]) => cell)
const headerRow = (table, first) => table.find((line) => line[0] === first)
const fileOf = (bytes, name = 'кс-2.xlsx') => new File([bytes], name)
const readLines = async (file, rows) => (await readKs2File(file, rows)).lines
// Книга из листов [название, строки, объединения?].
function bookOf(...sheets) {
  const book = XLSX.utils.book_new()
  for (const [name, aoa, merges] of sheets) {
    const sheet = Array.isArray(aoa) ? XLSX.utils.aoa_to_sheet(aoa) : aoa
    if (merges) sheet['!merges'] = merges.map((range) => XLSX.utils.decode_range(range))
    XLSX.utils.book_append_sheet(book, sheet, name)
  }
  return fileOf(XLSX.write(book, { type: 'array', bookType: 'xlsx', sheetStubs: true }))
}
function fileFrom(aoa, name, bookType = 'xlsx') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), 'Лист1')
  return fileOf(XLSX.write(book, { type: 'array', bookType }), name || `форма.${bookType === 'xlsx' ? 'xlsx' : 'xls'}`)
}
const pickOf = (lines) => lines.map((l) => [l.name, l.how, l.pick, l.value])

// Проставляет объёмы в шаблоне так, как это делает человек: в столбец «Объём за период» по строке позиции.
function fill(built, volumes) {
  const { book, sheet, table } = open(built)
  const header = table.findIndex((line) => line[0] === '№ позиции ПДЦ')
  const column = table[header].indexOf('Объём за период')
  const id = table[header].indexOf('ID строки')
  table.forEach((line, r) => {
    if (r <= header || !(line[id] in volumes)) return
    sheet[XLSX.utils.encode_cell({ r, c: column })] = { t: typeof volumes[line[id]] === 'number' ? 'n' : 's', v: volumes[line[id]] }
  })
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' })
}

// ── Шаблон и загрузка ───────────────────────────────────────────────────────

describe('шаблон КС-2 и его загрузка', () => {
  it('заполненный шаблон читается без потерь, повторные номера различаются по ID', async () => {
    const state = two()
    const d = state.derived()
    const built = await buildKs2Template(state.contract, d, null)
    const volumes = { a: 12.5, b: 2.00001, m: 40, x: 0.00001 }
    const lines = await readLines(fileOf(fill(built, volumes)), d.rows)
    assert.deepEqual(lines.map((l) => [l.pick, l.how, l.value, l.rounded]), [
      ['a', 'id', '12,5', false], ['b', 'id', '2,00001', false], ['m', 'id', '40', false], ['x', 'id', '0,00001', false],
    ])
    assert.deepEqual(Object.keys(lines[0]), ['code', 'name', 'unit', 'value', 'rounded', 'sourceRow', 'pick', 'how', 'candidates'])
    assert.equal(lines[0].sourceRow, open(built).table.findIndex((line) => line[7] === 'a') + 1)
  })

  it('в шаблоне только позиции с остатком, ID скрыт, период — из черновика', async () => {
    const state = two()
    present(state, 1, { a: '100', b: '1' })
    const d = state.derived()
    const built = await buildKs2Template(state.contract, d, act(2, {}, { periodFrom: '2026-06-01' }))
    const { sheet, table } = open(built)
    assert.equal(sheet['!cols'][7].hidden, true)
    assert.equal(sheet['!cols'][6].hidden, undefined)
    assert.deepEqual(table.filter((line) => line[7] && line[7] !== 'ID строки').map((line) => [line[7], line[3], line[4], line[5]]), [
      ['b', 2.00001, 1, 1.00001], ['m', 40, 0, 40], ['x', 10, 0, 10],
    ])
    assert.equal(find(table, 'Период')[1], 'июнь 2026')
    assert.ok(find(table, 'ДС № 1, дополнительные работы'))
    assert.equal(built.fileName, 'Шаблон КС-2 — договор № 15-ПД.xlsx')
  })

  it('пустой шаблон и пустая книга дают понятный отказ', async () => {
    const state = two()
    const d = state.derived()
    const built = await buildKs2Template(state.contract, d, null)
    await assert.rejects(readKs2File(fileOf(built.bytes), d.rows), /нет объёмов за период/)
    await assert.rejects(readKs2File(fileFrom([]), d.rows), /не нашлась таблица КС-2/)
    await assert.rejects(readKs2File(fileFrom([['Что-то', 'другое'], ['1', 2]]), d.rows), /не нашлась таблица КС-2/)
  })

  it('слишком большой файл и повреждённый архив отклоняются до разбора', async () => {
    const big = fileOf(new Uint8Array(KS2_FILE_MB * 1024 * 1024 + 1))
    await assert.rejects(readKs2File(big, []), /Файл больше 20 МБ/)
    await assert.rejects(readKs2File(fileOf(new TextEncoder().encode('PK это не архив, а просто текст подлиннее')), []), /Архив XLSX повреждён/)
    await assert.rejects(readKs2File(fileOf(new TextEncoder().encode('это не книга и не архив, а просто текст')), []), /не является книгой XLSX/)
    // Заявленный архивом размер не тот, что на деле, — это ловит только проверка архива, разбор такое читает.
    const state = two()
    const d = state.derived()
    const bytes = new Uint8Array(fill(await buildKs2Template(state.contract, d, null), { a: 1 }))
    const view = new DataView(bytes.buffer)
    let at = 0
    while (view.getUint32(at, true) !== 0x02014b50) at += 1
    view.setUint32(at + 24, view.getUint32(at + 24, true) + 1, true)
    await assert.rejects(readKs2File(fileOf(bytes), d.rows), /повреждён/)
  })

  it('старый .xls читается', async () => {
    const d = two().derived()
    const file = fileFrom([['Наименование работ', 'Количество'], ['Укладка керамогранита', 1.5]], 'старая.xls', 'biff8')
    assert.deepEqual(pickOf(await readLines(file, d.rows)), [['Укладка керамогранита', 'exact', 'b', '1,5']])
  })
})

// ── Чужие формы ─────────────────────────────────────────────────────────────

describe('чужая форма', () => {
  const rows = () => setup([{ rows: [
    section('s1', '1'),
    work('floor', { code: '1.1', name: 'Устройство стяжки пола из цементного раствора', volume: 100 }),
    work('tile', { code: '1.2', name: 'Укладка керамогранита на пол', volume: 100 }),
    work('brick', { code: '1.3', name: 'Кладка перегородок из кирпича 65 мм', volume: 100 }),
    work('block', { code: '1.4', name: 'Кладка перегородок из кирпича 120 мм', volume: 100 }),
    work('paint2', { code: '1.5', name: 'Окраска стен', unit: 'м2', volume: 100 }),
    work('paintm', { code: '1.6', name: 'Окраска стен', unit: 'м', volume: 100 }),
    work('door', { code: '1.7', name: 'Монтаж дверных блоков', unit: 'шт', volume: 10 }),
    work('door2', { code: '2.7', name: 'Монтаж дверных блоков', unit: 'шт', volume: 10 }),
    work('clean', { code: '1.8', name: 'Очистка помещений от мусора', volume: 100 }),
  ] }]).derived().rows

  it('двухъярусная шапка: количество — из «Выполнено работ», номера колонок, итоги и подписи не строки', async () => {
    const file = fileFrom([
      ['Акт о приёмке выполненных работ'],
      ['Номер', '', 'Наименование работ', 'Номер единичной расценки', 'Единица измерения', 'Выполнено работ', '', ''],
      ['по порядку', 'позиции по смете', '', '', '', 'количество', 'цена за единицу, руб.', 'стоимость, руб.'],
      [1, 2, 3, 4, 5, 6, 7, 8],
      [1, '1.2', 'Укладка керамогранита на пол', '', 'м²', 10, 100, 1000],
      [2, '', 'Окраска стен', '', 'м', '2,5', 1, 2.5],
      ['', '', 'Итого по разделу', '', '', 12.5, '', 1002.5],
      ['', '', 'НДС 22 %', '', '', 1, '', 220],
      ['', '', 'Всего по акту', '', '', 12.5, '', 1222.5],
      ['Сдал', '', '______', '', '', '(подпись)', '', ''],
    ])
    assert.deepEqual(pickOf(await readLines(file, rows())), [
      ['Укладка керамогранита на пол', 'exact', 'tile', '10'], ['Окраска стен', 'exact', 'paintm', '2,5'],
    ])
  })

  it('порядок сопоставления: номер с наименованием, наименование с единицей, похожее, несколько, ничего', async () => {
    const file = fileFrom([
      ['№ позиции по смете', 'Наименование', 'Ед.', 'Количество по смете', 'Стоимость за период', 'Количество за период'],
      ['2.7', 'Монтаж дверных блоков', 'шт', 10, 5000, 1],
      ['', 'Монтаж дверных блоков', 'шт', 10, 5000, 2],
      ['', 'ОКРАСКА СТЕН', 'м2', 100, 1, 3],
      ['', 'Стяжка пола из цементного раствора, устройство', 'м2', 100, 1, 4],
      // По одному наименованию это мало похоже — выручает совпавший номер.
      ['1.8', 'Очистка помещений после отделки стен', 'м2', 100, 1, 5],
      ['', 'Кладка перегородок из кирпича', 'м2', 100, 1, 6],
      ['', 'Монтаж лифтового оборудования', 'шт', 1, 1, 7],
      // Два соседа порога: чуть выше него — позиция найдена, чуть ниже — нет.
      ['', 'Укладка керамогранита с затиркой швов', 'м2', 100, 1, 8],
      ['', 'Окраска потолков', 'м2', 100, 1, 9],
    ])
    const lines = await readLines(file, rows())
    assert.deepEqual(lines.map((l) => [l.how, l.pick, l.candidates, l.value]), [
      ['exact', 'door2', [], '1'], ['many', '', ['door', 'door2'], '2'], ['exact', 'paint2', [], '3'], ['similar', 'floor', [], '4'],
      ['similar', 'clean', [], '5'], ['many', '', ['brick', 'block'], '6'], ['none', '', [], '7'],
      ['similar', 'tile', [], '8'], ['none', '', [], '9'],
    ])
  })

  it('чужой ID не принимается на веру', async () => {
    const file = fileFrom([['ID', 'Наименование', 'Количество'], ['клей', 'Укладка керамогранита на пол', 1], ['floor', 'Как угодно', 2]])
    assert.deepEqual(pickOf(await readLines(file, rows())), [
      ['Укладка керамогранита на пол', 'exact', 'tile', '1'], ['Как угодно', 'id', 'floor', '2'],
    ])
  })

  it('отрицательное и текст остаются видны, пустое, ноль и прочерк пропускаются, 5 знаков', async () => {
    const volumes = [-2, '12 м2', 'по факту', 0, '-', '', 0.30000000000000004, 1.234567, '1 234,5', 0.000004, 1e-12]
    const file = fileFrom([
      ['Наименование', 'Ед. изм.', 'Объём за период'],
      ...volumes.map((v) => ['Укладка керамогранита на пол', 'м2', v]),
      ['Окраска стен', '', 'двенадцать 12'],
    ])
    const lines = await readLines(file, rows())
    assert.deepEqual(lines.map((l) => [l.value, l.rounded]), [
      ['-2', false], ['12 м2', false], ['по факту', false], ['0,3', false], ['1,23457', true], ['1234,5', false], ['0', true], ['двенадцать 12', false],
    ])
    // Строки на одну позицию не складываются.
    assert.equal(lines.filter((l) => l.pick === 'tile').length, 7)
  })

  it('ошибка формулы в количестве видна', async () => {
    const book = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([['Наименование', 'Количество'], ['Окраска стен', 1]])
    sheet.B2 = { t: 'e', v: 0x17 }
    XLSX.utils.book_append_sheet(book, sheet, 'a')
    const lines = await readLines(fileOf(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), rows())
    assert.deepEqual(lines.map((l) => l.value), ['#REF!'])
  })

  it('таблица берётся с того листа, где есть объёмы', async () => {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Наименование', 'Количество'], ['Окраска стен', '']]), 'пустой')
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Наименование', 'Количество'], ['Окраска стен', 4]]), 'заполненный')
    const lines = await readLines(fileOf(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), rows())
    assert.deepEqual(lines.map((l) => l.value), ['4'])
  })

  // Что прочитано из шапки в несколько ярусов: столбец и объём первой строки.
  const read = async (...sheets) => {
    const { column, lines } = await readKs2File(bookOf(...sheets), rows())
    return [column, lines[0].value]
  }

  it('шапка в два яруса: берётся «за период», а не «по смете», «ранее» и накопленное — с объединениями и без', async () => {
    const estimate = [
      ['Наименование работ', 'Ед. изм.', 'Количество', '', ''],
      ['', '', 'по смете', 'ранее', 'за отчётный период'],
      ['Окраска стен', 'м2', 100, 40, 7],
    ]
    const growing = [
      ['Наименование работ', 'Ед. изм.', 'Выполнено работ', ''],
      ['', '', 'с начала строительства', 'за отчётный период'],
      ['Окраска стен', 'м2', 47, 7],
    ]
    for (const merges of [['A1:A2', 'B1:B2', 'C1:E1'], undefined]) {
      assert.deepEqual(await read(['КС-2', estimate, merges]), ['Количество / за отчётный период', '7'])
    }
    for (const merges of [['A1:A2', 'B1:B2', 'C1:D1'], undefined]) {
      assert.deepEqual(await read(['КС-2', growing, merges]), ['Выполнено работ / за отчётный период', '7'])
    }
    // Три яруса; «в т. ч. за период» под накопленным — объём за период.
    assert.deepEqual(await read(['КС-2', [
      ['Наименование работ', 'Выполнено работ', '', ''],
      ['', 'с начала строительства', '', ''],
      ['', 'всего', 'в т.ч. за отчётный\nпериод', ''],
      ['Окраска стен', 47, 7, ''],
    ]]), ['Выполнено работ / с начала строительства / в т.ч. за отчётный период', '7'])
  })

  it('шапка в два яруса: деньги не объём; обычная форма читается как прежде', async () => {
    const usual = [
      ['Наименование работ', 'Ед. изм.', 'Выполнено работ', '', ''],
      ['', '', 'количество', 'цена за единицу, руб.', 'стоимость, руб.'],
      [1, 2, 3, 4, 5],
      ['Окраска стен', 'м2', 7, 100, 700],
    ]
    for (const merges of [['A1:A2', 'B1:B2', 'C1:E1'], undefined]) {
      assert.deepEqual(await read(['КС-2', usual, merges]), ['Выполнено работ / количество', '7'])
    }
    // «за отчётный период» под «Стоимостью» — деньги: количество берётся из своей колонки.
    assert.deepEqual(await read(['КС-2', [
      ['Наименование работ', 'Стоимость, руб.', '', 'Количество'],
      ['', 'с начала работ', 'за отчётный период', ''],
      ['Окраска стен', 4700, 700, 7],
    ]]), ['Количество', '7'])
  })

  it('«за месяц» главнее просто количества; «кол-во» и «кол.» — количество; объединённая подпись — один столбец', async () => {
    assert.deepEqual(await read(['КС-2', [['Наименование работ', 'Количество', 'Выполнено с начала', 'Выполнено за месяц'], ['Окраска стен', 100, 47, 7]]]),
      ['Выполнено за месяц', '7'])
    for (const caption of ['Кол-во', 'Кол.']) assert.deepEqual(await read(['КС-2', [['Наименование работ', caption], ['Окраска стен', 7]]]), [caption, '7'])
    for (const caption of ['Объём за период', 'Количество']) {
      assert.deepEqual(await read(['КС-2', [['Наименование работ', caption, ''], ['Окраска стен', 7, '']], ['B1:C1']]), [caption, '7'])
    }
    // Деньги — только целое слово: «оценка» не «цена».
    assert.deepEqual(await read(['КС-2', [['Наименование работ', 'Объём (оценка)'], ['Окраска стен', 7]]]), ['Объём (оценка)', '7'])
  })

  it('подпись раздела под шапкой — не ярус: объединённая и нет, в один и два яруса', async () => {
    const one = [['№', 'Наименование работ', 'Ед. изм.', 'Количество']]
    const two = [['№', 'Наименование работ', 'Ед. изм.', 'Выполнено работ'], ['', '', '', 'за отчётный период']]
    for (const caption of ['Раздел 1. Трубопроводы отопления', 'Кровля из рубероида', 'Работы по договору № 5', 'Раздел 1. Стены']) {
      for (const [head, column] of [[one, 'Количество'], [two, 'Выполнено работ / за отчётный период']]) {
        const aoa = [...head, [caption], [1, 'Окраска стен', 'м2', 7]]
        for (const merges of [[`A${head.length + 1}:D${head.length + 1}`], undefined]) {
          assert.deepEqual(await read(['КС-2', aoa, merges]), [column, '7'], `${caption}, ярусов ${head.length}, ${merges ? 'объединена' : 'нет'}`)
        }
      }
    }
    // Объединённая подпись начинается в столбце наименования; правее неё — пометка.
    assert.deepEqual(await read(['КС-2', [...one, ['', 'Раздел 1. Стены', '', ''], [1, 'Окраска стен', 'м2', 7]], ['B2:D2']]), ['Количество', '7'])
    assert.deepEqual(await read(['КС-2', [...one, ['Раздел 1. Стены', '', '', '', 'прим.'], [1, 'Окраска стен', 'м2', 7]], ['A2:D2']]), ['Количество', '7'])
    // Слова количества в подписи слева от наименования не делают её столбец количеством.
    assert.deepEqual(await read(['КС-2', [...one, ['Объёмы за май'], [1, 'Окраска стен', 'м2', 7]]]), ['Количество', '7'])
  })

  it('деньги — только целые слова: «труб» и «суммарное» — количество, «тыс. руб.» и «рублей» — деньги', async () => {
    for (const caption of ['Объём труб', 'Количество рубероида', 'Суммарное количество']) {
      assert.deepEqual(await read(['КС-2', [['Наименование работ', caption], ['Окраска стен', 7]]]), [caption, '7'])
    }
    for (const money of ['Выполнено за период, тыс. руб.', 'Выполнено за период, рублей', 'Выполнено за период, ₽', 'Сумма за период']) {
      assert.deepEqual(await read(['КС-2', [['Наименование работ', money, 'Количество'], ['Окраска стен', 700, 7]]]), ['Количество', '7'])
    }
  })

  it('скрытый лист берётся, только когда на видимых объёмов нет', async () => {
    const pick = async (...sheets) => {
      const book = XLSX.utils.book_new()
      for (const [name, header, value] of sheets) {
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Наименование работ', header], ['Окраска стен', value]]), name)
      }
      book.Workbook = { Sheets: sheets.map(([, , , hidden]) => ({ Hidden: hidden ? 1 : 0 })) }
      const { sheet, skipped } = await readKs2File(fileOf(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), rows())
      return [sheet, skipped]
    }
    assert.deepEqual(await pick(['черновик', 'Объём за период', 5, true], ['акт', 'Количество', 7]), ['акт', ['черновик']])
    assert.deepEqual(await pick(['черновик', 'Количество', 5, true], ['акт', 'Количество', 7]), ['акт', ['черновик']])
    assert.deepEqual(await pick(['черновик', 'Количество', 5, true], ['лист', 'Количество', '']), ['черновик', []])
    // Пустой видимый «КС-2» скрытой сметой не подменяется.
    await assert.rejects(pick(['черновик', 'Количество', 5, true], ['КС-2', 'Объём за период', '']), /На листе «КС-2» нет объёмов за период/)
    await assert.rejects(pick(['черновик', 'Количество', 5, true], ['акт', 'Количество', '']), /На листе «акт» нет объёмов за период/)
  })

  it('читается один лист: первый с «за период», иначе первый с объёмами; остальные названы', async () => {
    const plain = (name, value) => [name, [['Наименование работ', 'Количество'], ['Окраска стен', value]]]
    const period = ['акт', [['Наименование работ', 'Объём за период'], ['Окраска стен', 3]]]
    const pick = async (...sheets) => {
      const { sheet, column, skipped, lines } = await readKs2File(bookOf(...sheets), rows())
      return [sheet, column, skipped, lines.map((l) => l.value)]
    }
    assert.deepEqual(await pick(plain('Раздел 1', 5), plain('пустой', ''), plain('Раздел 2', 9)), ['Раздел 1', 'Количество', ['Раздел 2'], ['5']])
    assert.deepEqual(await pick(plain('смета', 5), period), ['акт', 'Объём за период', ['смета'], ['3']])
    // Лист, где столбец не выбрать, не мешает тому, что читается, но назван; отказ называет свой лист.
    const unclear = ['сводка', [['Наименование работ', 'Количество', ''], ['', 'факт', 'план'], ['Окраска стен', 7, 9]]]
    assert.deepEqual(await pick(unclear, period), ['акт', 'Объём за период', ['сводка'], ['3']])
    assert.deepEqual(await pick(unclear, plain('Раздел 2', 9)), ['Раздел 2', 'Количество', ['сводка'], ['9']])
    const offered = await readKs2File(bookOf(unclear, plain('пустой', '')), rows())
    assert.deepEqual([offered.sheet, offered.choose.map((o) => o.name)], ['сводка', ['Количество / факт', 'Количество / план']])
  })

  // Шапка из строк head (первая ячейка первой строки — наименование) и одна позиция с объёмами values.
  const form = (head, values, merges) => bookOf(['КС-2', [
    ...head.map((line, i) => [i ? '' : 'Наименование работ', ...line]), ['Окраска стен', ...values],
  ], merges])
  const under = (caption, subs, values) => [[[caption, ...subs.slice(1).map(() => '')], subs], values]

  it('объём за период — 7: деньги, доли, договорное и соседки количества не мешают', async () => {
    const cases = [
      ...['Всего за месяц', 'Итого за месяц', 'За период, с НДС', 'Оплата за период', 'Процент за период', 'За период, %']
        .map((money) => [[['Количество', 'Цена', money]], [7, 10, 70]]),
      under('За отчётный период', ['Количество', 'Единичная расценка', 'Сумма, руб.'], [7, 10, 70]),
      under('За отчётный период', ['Кол-во', 'Материалы', 'Работы', 'Всего'], [7, 40, 30, 70]),
      under('За отчётный период', ['Кол-во', '% выполнения', 'Стоимость'], [7, 7, 70]),
      under('За отчётный период', ['Кол-во', 'Факт'], [7, 9]),
      under('Выполнено работ', ['количество', 'расценка', 'сумма'], [7, 10, 70]),
      under('Выполнено работ', ['количество', 'цена', 'Всего за месяц'], [7, 10, 70]),
      under('Выполнено', ['ранее', 'за период', 'всего'], [40, 7, 47]),
      [[['Кол-во за период', 'Исполнитель за период']], [7, 'бригада Проба']],
      [[['Количество всего', 'за отчётный период']], [100, 7]],
      [[['Ед.', 'Количество']], ['м2', 7]],
      [[['Ед. изм.', 'Шифр', 'Примечание', 'Количество']], ['м2', 15, 'см. лист 5', 7]],
      [[['Количество', 'Коэффициент']], [7, 1.2]],
      [[['Количество', 'Трудозатраты']], [7, '']],
    ]
    for (const [head, values] of cases) {
      const [line] = await readLines(form(head, values), rows())
      assert.equal(line?.value, '7', JSON.stringify(head))
    }
  })

  it('по договору, с начала и за период с суммами; форма «1С» из узких объединённых столбцов', async () => {
    const periods = [
      ['Наименование работ', 'По договору', '', 'С начала строительства', '', 'За отчётный период', ''],
      ['', 'количество', 'сумма', 'количество', 'сумма', 'количество', 'сумма'],
      ['Окраска стен', 100, 1000, 47, 470, 7, 70],
    ]
    for (const merges of [['A1:A2', 'B1:C1', 'D1:E1', 'F1:G1'], undefined]) {
      assert.deepEqual(await read(['КС-2', periods, merges]), ['За отчётный период / количество', '7'])
    }
    // «№», наименование B:F, единица G:H, количество I:K, цена L:N, сумма O:Q; в объединённых данных заполнена первая ячейка.
    const wide = (cells) => Array.from({ length: 17 }, (_, i) => cells[i] ?? '')
    const spans = (row) => ['B:F', 'G:H', 'I:K', 'L:N', 'O:Q'].map((span) => span.split(':').map((c) => c + row).join(':'))
    const file = bookOf(['КС-2', [
      wide({ 0: '№', 1: 'Наименование работ', 6: 'Ед. изм.', 8: 'Количество', 11: 'Цена', 14: 'Сумма' }),
      wide({ 0: 'Раздел 1. Стены' }),
      wide({ 0: 1, 1: 'Окраска стен', 6: 'м2', 8: 7, 11: 10, 14: 70 }),
    ], [...spans(1), 'A2:Q2', ...spans(3)]])
    const { column, lines } = await readKs2File(file, rows())
    assert.deepEqual([column, lines.map((l) => [l.pick, l.value])], ['Количество', [['paint2', '7']]])
    // Объём стоит не в первой ячейке объединения — читается он, а не пустая.
    assert.deepEqual(await read(['КС-2', [['Наименование работ', 'Количество', ''], ['Окраска стен', '', 7]], ['B1:C1']]), ['Количество', '7'])
  })

  // Выполнение и остаток: рядом с просто «Количеством» оно, скорее всего, по договору.
  const progress = ['Выполнено, %', '% выполнения', 'Готовность, %', 'Выполнено всего', 'С начала строительства', 'Ранее', 'Остаток']

  it('разбивка цены, «р.», выполнение при «за период» или договорном столбце, даты в «за период» — читается 7', async () => {
    const cases = [
      ...['Материал', 'Материалы', 'Работа', 'Работы', 'СМР', 'За ед.', 'За единицу', 'Ст-ть', 'Общая ст-ть', 'Ед. расценка']
        .map((price) => [[['Кол-во', price]], [7, 70]]),
      ...['Выполнено за период, р.', 'За месяц, тыс. р.', 'За период, т. р.', 'Выполнено за период, млн р.',
        'Стоимость работ за период', 'Всего за период']
        .map((money) => [[['Кол-во', money]], [7, 70]]),
      ...progress.map((label) => [[['Объём за период', label]], [7, 40]]),
      ...progress.map((label) => [[['Кол-во по договору', 'Количество', label]], [100, 7, 40]]),
      ...['Объём за период, м3', 'Выполнено за отчётный период', 'Принято за период', 'Предъявлено за месяц', 'Факт за месяц',
        'Выполнено за период (декабрь 2026 г.)', 'Кол-во за период', 'Выполнено работ за период',
        'Выполнено работ за отчётный период', 'Выполнено всего за период'].map((own) => [[['Количество', own]], [100, 7]]),
      under('За отчётный период', ['Кол-во', 'Декабрь'], [7, 9]),
      under('Материалы', ['за ед.', 'всего'], [1, 2]).map((part, i) => (i ? [7, ...part] : [['Кол-во', ...part[0]], ['', ...part[1]]])),
      // Не число с единицей — это пометка, а не объём.
      [[['Количество', 'Примечание']], [7, '2 этаж']],
    ]
    for (const [head, values] of cases) {
      const got = await readLines(form(head, values), rows()).then((lines) => lines[0]?.value, (e) => e.message)
      assert.equal(got, '7', JSON.stringify(head))
    }
  })

  const noVolumes = (name) => ({ message: `На листе «${name}» нет объёмов за период: заполните колонку с количеством и загрузите файл снова.` })

  it('какой лист: «за период», затем «КС-2» или «Акт», затем заполненный и читаемый, затем первый', async () => {
    const sheet = (name, head, values) => [name, [['Наименование работ', ...head], ['Окраска стен', ...values]]]
    const estimate = sheet('Смета', ['Количество'], [100])
    const unclearOne = sheet('Смета', ['Объём', 'Выполнено'], [100, 50])
    const cases = [
      [[sheet('КС-2', ['Кол-во', 'Материалы', 'Работы'], [7, 40, 30]), estimate], 'КС-2'],
      [[estimate, sheet('КС-2', ['Количество'], [7])], 'КС-2'],
      [[estimate, sheet('Акт № 3', ['Количество'], [7])], 'Акт № 3'],
      [[unclearOne, sheet('КС-2', ['Количество'], [7])], 'КС-2'],
      [[sheet('КС-2', ['Количество'], [100]), sheet('Приложение', ['Объём за период'], [7])], 'Приложение'],
      // Пустой лист того же вида уступает заполненному, пустой простой — ничего не меняет.
      [[sheet('КС-2 №1', ['Объём за период'], [7]), sheet('КС-2 №2', ['Объём за период'], [''])], 'КС-2 №1'],
      [[sheet('КС-2 №2', ['Объём за период'], ['']), sheet('КС-2 №1', ['Объём за период'], [7])], 'КС-2 №1'],
      [[sheet('Лист', ['Количество'], ['']), sheet('Смета', ['Количество'], [7])], 'Смета'],
      [[sheet('КС-2', ['Количество'], [7]), sheet('Лист', ['Количество'], [''])], 'КС-2'],
    ]
    for (const [sheets, chosen] of cases) {
      const { sheet: read, lines } = await readKs2File(bookOf(...sheets), rows())
      assert.deepEqual([read, lines[0].value], [chosen, '7'], sheets.map(([name]) => name).join(', '))
    }
    // Лист вида выше без объёмов сметой не подменяется: отказ называет его.
    const refused = [
      [[sheet('КС-2', ['Объём за период'], ['']), estimate], 'КС-2'],
      [[estimate, sheet('Акт № 3', ['Количество'], [''])], 'Акт № 3'],
      [[sheet('КС-2', ['Количество'], [100]), sheet('Приложение', ['Объём за период'], [''])], 'Приложение'],
    ]
    for (const [sheets, name] of refused) await assert.rejects(readKs2File(bookOf(...sheets), rows()), noVolumes(name), name)
    // Заполненный, но непонятный лист важнее пустого того же вида: выбирать дают на нём.
    assert.equal((await readKs2File(bookOf(sheet('КС-2 №2', ['Объём за период'], ['']),
      sheet('КС-2 №1', ['Объём за период', 'Выполнено за период'], [7, 8])), rows())).sheet, 'КС-2 №1')
  })

  // Все случаи, где по подписям не понять, в каком столбце объём: шапка, объёмы, какие столбцы предлагаются на выбор
  // (название → номер столбца объёма) и в каком из них объём за период (keep).
  const refusal = ([head, values], named, keep, merges = undefined, extra = []) => ({ head, values, named, keep, merges, extra })
  const pair = (head, values, keep, merges) => refusal([[head], values], { [head[0]]: 0, [head[1]]: 1 }, keep, merges)
  const captioned = (caption, subs, values, keep, merges) => refusal(under(caption, subs, values),
    Object.fromEntries(subs.map((sub, i) => [`${caption} / ${sub}`, i])), keep, merges)
  const lettered = (caption, count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${caption} (${'BCD'[i]})`, i]))
  const months = under('Выполнено за период', ['', '', ''], [100, 7, 8])
  months[0][1] = [46023, 46054, 46082].map((day) => ({ t: 'n', v: day, z: 'mm.yyyy' }))
  const estimateSheet = ['Смета', [['Наименование работ', 'Количество'], ['Окраска стен', 100]]]

  const doubts = [
    captioned('Количество', ['факт', 'план'], [7, 9], 0),
    captioned('Объём за период', ['план', 'факт'], [100, 7], 1, ['A1:A2', 'B1:C1']),
    refusal(under('Выполнено за период', ['январь', 'февраль', 'март'], [7, 2, 3]), {
      'Выполнено за период / январь': 0, 'Выполнено за период / февраль': 1, 'Выполнено за период / март': 2,
    }, 0, ['A1:A2', 'B1:D1']),
    pair(['Объём', 'Выполнено'], [100, 7], 1),
    pair(['Количество', 'Кол-во вып.'], [100, 7], 1),
    pair(['Объём за период', 'Выполнено за месяц'], [3, 7], 1),
    ...['За отч. период', 'В отчётном периоде', 'За декабрь 2026', 'Факт'].map((label) => pair(['Количество', label], [100, 7], 1)),
    pair(['Объём по ВОР', 'Факт'], [100, 7], 1),
    pair(['Объём за период', 'Трудозатраты'], [7, 3], 0),
    // Числа в столбце без подписи.
    refusal([[['Количество', '']], [7, 9]], { Количество: 0, 'без названия (C)': 1 }, 0),
    refusal([[['Количество']], [7, 9]], { Количество: 0, 'без названия (C)': 1 }, 0),
    // Объединённая подпись без подписанных столбцов.
    refusal(months, lettered('Выполнено за период', 3), 1, ['B1:D1']),
    refusal([[['Количество', ''], [2025, 2026]], [100, 7]], lettered('Количество', 2), 1, ['B1:C1']),
    refusal([[['Количество', '', '']], [100, 7, 8]], lettered('Количество', 3), 1, ['B1:D1']),
    refusal([[['Количество', '', ''], ['', '', '']], [100, 7, 8]], lettered('Количество', 3), 1, ['B1:D1']),
    ...progress.map((label) => pair(['Количество', label], [100, 7], 1)),
    refusal([[['Количество', 'Цена', 'Сумма', 'Выполнено, %']], [7, 10, 70, 100]], { Количество: 0, 'Выполнено, %': 3 }, 0),
    ...['Освоено за период', 'Работы за период', 'Трудозатраты за период, чел.-ч', 'Численность за месяц']
      .map((label) => pair(['Кол-во', label], [7, 70], 0)),
    captioned('Объём работ', ['Кол-во', 'Факт'], [100, 7], 1),
    captioned('Количество', ['Кол-во план', 'Факт'], [100, 7], 1),
    captioned('Объём работ', ['Количество', 'Декабрь'], [100, 7], 1),
    captioned('Выполнено работ', ['Кол-во', 'в т.ч. декабрь'], [100, 7], 1, ['A1:A2', 'B1:C1']),
    // Объём, записанный с единицей, тоже соперник.
    pair(['Количество', 'Выполнено'], [100, '7 м2'], 1),
    pair(['Количество', 'Факт'], [100, '7 м2'], 1),
    // Несколько помех разом: названы все.
    refusal([[['Количество', 'Факт', 'Этаж', 'Остаток']], [100, 7, 3, 93]], { Количество: 0, Факт: 1, Этаж: 2, Остаток: 3 }, 1),
    // Заголовок нашёлся, а объёмом не может быть ни один столбец.
    captioned('Количество', ['на единицу', 'всего'], [7, 100], 0),
    refusal([[['Освоено за период']], [7]], { 'Освоено за период': 0 }, 0),
    // Лист с «за период» и лист «КС-2» сметой не подменяются.
    refusal([[['Объём за период', 'Выполнено за период']], [7, 8]], { 'Объём за период': 0, 'Выполнено за период': 1 }, 0, undefined,
      [estimateSheet]),
    refusal([[['Количество', 'За отч. период']], [100, 7]], { Количество: 0, 'За отч. период': 1 }, 1, undefined, [estimateSheet]),
  ]
  const sheetsOf = ({ head, values, merges, extra }) => [['КС-2', [
    ...head.map((line, i) => [i ? '' : 'Наименование работ', ...line]), ['Окраска стен', ...values],
  ], merges], ...extra]

  it('непонятный или второй столбец с числами — на выбор те же столбцы, выбранный читается с объёмом 7', async () => {
    for (const item of doubts) {
      const label = JSON.stringify([item.head, item.keep])
      const file = bookOf(...sheetsOf(item))
      const offered = await readKs2File(file, rows())
      assert.deepEqual(Object.keys(offered), ['sheet', 'choose', 'read'], label)
      // Столбец A — наименование, объёмы начинаются с B; в окне столбцы идут как в файле.
      assert.deepEqual([offered.sheet, offered.choose.map((o) => [o.name, o.column - 1])],
        ['КС-2', Object.entries(item.named).sort((a, b) => a[1] - b[1])], label)
      const { column } = offered.choose.find((o) => o.column === item.keep + 1)
      const { lines, sheet, column: name } = offered.read(column)
      assert.deepEqual([lines[0].value.split(' ')[0], sheet, name], ['7', 'КС-2', offered.choose.find((o) => o.column === column).name], label)
    }
  })

  it('выбор столбца: первые значения из строк позиций, чтобы узнать его в своём файле', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Наименование работ', 'Количество', 'Выполнено, %', 'Факт', 'Объём за период'],
      ['Раздел 1'],
      ['Окраска стен', 100.5, 0.07, 'бригада', ''],
      ['Очистка помещений от мусора', 0, 0.5, '7 м2', ''],
      ['Монтаж дверных блоков', 2, '', 3, ''],
      ['Устройство стяжки пола из цементного раствора', 3, 1, 4, ''],
      ['Кладка перегородок из кирпича 65 мм', 4, 1, 5, ''],
      ['Итого', 999, 9, 9, ''],
    ])
    sheet.C3.z = '0%'
    sheet.C4.z = '0%'
    sheet.B5 = { t: 'z', f: '1+1' }
    const file = bookOf(['КС-2', sheet])
    const { choose, read } = await readKs2File(file, rows())
    // Пустой «Объём за период» — тоже на выбор: он назван, но значений в нём нет.
    assert.deepEqual(choose, [{ column: 4, name: 'Объём за период', values: [] }, { column: 3, name: 'Факт', values: ['бригада', '7 м2', '3'] }]
      .sort((a, b) => a.column - b.column))
    assert.throws(() => read(4),
      { message: 'В столбце «Объём за период» на листе «КС-2» нет объёмов за период: выберите другой столбец.' })

    delete sheet.E1
    sheet.F1 = { t: 's', v: 'Дата' }
    sheet.F3 = { t: 'n', v: 46054, z: 'dd\\.mm\\.yyyy' }
    sheet['!ref'] = 'A1:F8'
    const plain = await readKs2File(bookOf(['КС-2', sheet]), rows())
    assert.deepEqual(plain.choose.map((o) => [o.name, o.values]), [
      ['Количество', ['100,5', 'формула без значения', '3']], ['Выполнено, %', ['7%', '50%', '1']], ['Факт', ['бригада', '7 м2', '3']],
      ['Дата', ['01.02.2026']],
    ])
  })

  it('выбор столбца: длинное значение обрезано до 40 знаков с многоточием', async () => {
    const [exact, long] = ['я'.repeat(40), 'смена бригады по наряду за декабрь, подпись мастера участка']
    const file = bookOf(['КС-2', [['Наименование', 'Количество', 'Факт'], ['Окраска стен', 2, 5], ['Очистка помещений от мусора', 3, exact],
      ['Монтаж дверных блоков', 4, long]]])
    const { choose } = await readKs2File(file, rows())
    assert.deepEqual(choose[1].values, ['5', exact, `${long.slice(0, 40)}…`])
  })

  it('выбор столбца: после него названы остальные листы с объёмами', async () => {
    const file = bookOf(['КС-2', [['Наименование', 'Количество', 'Факт'], ['Окраска стен', 2, 3]]],
      ['ещё объёмы', [['Наименование', 'Количество'], ['Окраска стен', 4]]], ['пустой', [['Наименование', 'Количество'], ['Окраска стен', '']]])
    const offered = await readKs2File(file, rows())
    const { sheet, skipped } = offered.read(offered.choose[1].column)
    assert.deepEqual([sheet, skipped], ['КС-2', ['ещё объёмы']])
  })

  it('выбранный столбец читается из уже загруженного: файл второй раз не читают', async () => {
    const file = bookOf(['КС-2', [['Наименование', 'Количество', 'Факт'], ['Окраска стен', 2, 3]]])
    const changed = await bookOf(['КС-2', [['Наименование', 'Количество', 'Факт'], ['Окраска стен', 8, 9]]]).arrayBuffer()
    const offered = await readKs2File(file, rows())
    file.arrayBuffer = async () => changed
    assert.deepEqual(offered.read(2).lines.map((line) => line.value), ['3'])
  })

  it('таблица не нашлась — названо, что нужно', async () => {
    await assert.rejects(readKs2File(form([['Количество по смете']], [100]), rows()),
      { message: 'В файле не нашлась таблица КС-2: нужны колонка с наименованием работ и колонка «Объём за период».' })
  })

  it('формула без сохранённого значения видна, пустые оформленные ячейки — не строки', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Наименование работ', 'Количество', 'Ед. изм.'], ['Окраска стен', 5, 'м2'], ['Очистка помещений от мусора', 0, '']])
    sheet.B3 = { t: 'z', f: '2*3' }
    for (const ref of ['A4', 'B4', 'C4', 'A5']) sheet[ref] = { t: 'z' }
    sheet['!ref'] = 'A1:C5'
    const lines = await readLines(bookOf(['КС-2', sheet]), rows())
    assert.deepEqual(lines.map((l) => [l.pick, l.value, l.unit]), [['paint2', '5', 'м2'], ['clean', 'формула без значения', '']])
  })

  it('другая единица отличается от другого написания той же', () => {
    for (const [a, b] of [['100 м2', 'м2'], ['м', 'м2'], ['т', 'кг'], ['компл', 'шт']]) assert.equal(unitsDiffer(a, b), true, `${a} и ${b}`)
    for (const [a, b] of [['м²', 'м2'], ['кв. м', 'м2'], ['кв.м.', 'м2'], ['куб. м', 'м3'], ['шт.', 'шт'], ['пог. м', 'м.п.'], ['м.п.', 'м'],
      ['', 'м2'], ['м2', ' ']]) assert.equal(unitsDiffer(a, b), false, `${a} и ${b}`)
  })

  it('выгруженную КС-3 нельзя принять за объёмы', async () => {
    const state = two()
    const sent = present(state, 1, { a: '1' })
    const built = await buildKs3(state.contract, state.derived(), sent, 'ООО «Проба»')
    await assert.rejects(readKs2File(fileOf(built.bytes), state.derived().rows), /не нашлась таблица КС-2/)
  })

  it('5000 строк файла на 5000 позиций — за разумное время', () => {
    const verbs = ['Устройство', 'Монтаж', 'Демонтаж', 'Окраска', 'Кладка', 'Облицовка', 'Утепление', 'Прокладка']
    const things = ['перегородок', 'стен', 'потолков', 'стяжки пола', 'воздуховодов', 'кабельных лотков', 'оконных блоков']
    const list = Array.from({ length: 5000 }, (_, i) => ({
      id: `r${i}`, code: `${1 + Math.floor(i / 100)}.${i % 100}`, unit: 'м2',
      name: `${verbs[i % verbs.length]} ${things[i % things.length]} из материала типа ${i} на участке секции ${i % 50}`,
    }))
    // Все строки без ID, номера и точного названия: каждая идёт поиском похожего по всем позициям.
    const lines = list.map((row) => ({ id: '', code: '', unit: 'м2', name: `${row.name} дополнительно` }))
    const started = performance.now()
    const found = matchRows(lines, list)
    const spent = performance.now() - started
    assert.equal(found.filter((f, i) => f.how === 'similar' && f.pick === `r${i}`).length, 5000)
    // Замер: поиск по словам — около 0,6 с, полный перебор пар — около 8 с.
    assert.ok(spent < 4000, `сопоставление заняло ${Math.round(spent)} мс`)
  })
})

// ── Выгрузки ────────────────────────────────────────────────────────────────

const amounts = (table, label, column) => find(table, label)?.[column]
const noGarbage = (sheet) => {
  for (const cell of cellsOf(sheet)) {
    assert.doesNotMatch(String(cell.v), /null|undefined|NaN|Invalid/)
    assert.equal(cell.f, undefined)
  }
}

describe('КС-2 и КС-3', () => {
  it('КС-2: стороны, суммы из модели — закрывающая строка отличается от «объём × цена», НДС внутри', async () => {
    const state = setup([{ rows: [section('s1', '1'), work('a', { code: '1.1', volume: 1, workPrice: 10.01 })] }])
    present(state, 1, { a: '0,5' })
    const sent = present(state, 2, { a: '0,5' })
    const built = await buildKs2(state.contract, state.derived(), sent, 'ООО «Проба»')
    const { sheet, table } = open(built)
    assert.deepEqual([find(table, 'Генподрядчик')[1], find(table, 'Подрядчик')[1], find(table, 'Объект')[1], find(table, 'Договор')[1]],
      ['ООО «СУ-10»', 'ООО «Проба»', 'Дом на Тестовой, ул. Тестовая, 1', '№ 15-ПД от 02.03.2026'])
    assert.equal(find(table, 'Период')[1], '01.05.2026 – 31.05.2026')
    const header = headerRow(table, '№ п/п')
    assert.deepEqual([header[5], header[6]], ['Цена за единицу с НДС, ₽', 'Стоимость с НДС, ₽'])
    // 0,5 × 10,01 = 5,01, но позицию закрывает остаток 5,00.
    assert.deepEqual(table.find((line) => line[7] === 'a').slice(0, 7), [1, '1.1', 'Работа a', 'м2', 0.5, 10.01, 5])
    assert.deepEqual([amounts(table, 'ИТОГО без НДС', 6), amounts(table, 'НДС 22 %', 6), amounts(table, 'Всего с НДС', 6)], [4.1, 0.9, 5])
    const money = cellsOf(sheet).find((cell) => cell.v === 10.01)
    assert.equal(money.z, '#,##0.00')
    assert.equal(built.fileName, 'КС-2 № 2.xlsx')
    assert.equal(find(table, 'Сдал')[2], '____________________')
    noGarbage(sheet)
  })

  it('выгруженная КС-2 читается обратно, и без скрытого столбца повторный номер — «несколько»', async () => {
    const state = two()
    const sent = present(state, 1, { a: '1', b: '2,00001', x: '3' })
    const built = await buildKs2(state.contract, state.derived(), sent, 'ООО «Проба»')
    const rows = state.derived().rows
    assert.deepEqual((await readLines(fileOf(built.bytes), rows)).map((l) => [l.pick, l.how, l.value]),
      [['a', 'id', '1'], ['b', 'id', '2,00001'], ['x', 'id', '3']])
    const table = open(built).table.map((line) => line.slice(0, 7))
    assert.deepEqual((await readLines(fileFrom(table), rows)).map((l) => [l.how, l.pick, l.candidates]),
      [['many', '', ['a', 'x']], ['exact', 'b', []], ['many', '', ['a', 'x']]])
  })

  it('цены без НДС: НДС сверху; ставка 0 — без строки НДС; без ставки — прочерк', async () => {
    const cases = [
      [{ included: false }, 'без НДС', ['ИТОГО без НДС', 100], ['НДС 22 %', 22], ['Всего с НДС', 122]],
      [{ rate: '0.00' }, 'без НДС', ['ИТОГО без НДС', 100], null, ['Всего', 100]],
      [{ rate: null }, 'с НДС', ['ИТОГО без НДС', '—'], ['НДС: ставка не указана', '—'], ['Всего с НДС', 100]],
      [{ rate: null, included: false }, 'без НДС', ['ИТОГО без НДС', 100], ['НДС: ставка не указана', '—'], ['Всего с НДС', '—']],
    ]
    for (const [vat, word, net, tax, gross] of cases) {
      const state = setup([{ rows: [section('s1', '1'), work('a', { workPrice: 100 })], ...vat }])
      const sent = present(state, 1, { a: '1' })
      const { sheet, table } = open(await buildKs2(state.contract, state.derived(), sent, 'ООО «Проба»'))
      assert.equal(headerRow(table, '№ п/п')[6], `Стоимость ${word}, ₽`)
      for (const [label, value] of [net, tax, gross].filter(Boolean)) assert.equal(amounts(table, label, 6), value, `${JSON.stringify(vat)} ${label}`)
      assert.equal(table.some((line) => String(line[2]).startsWith('НДС')), !!tax)
      noGarbage(sheet)

      const ks3 = open(await buildKs3(state.contract, state.derived(), sent, 'ООО «Проба»')).table
      const values = (label) => ks3.find((line) => line[0] === label)?.slice(1)
      for (const [label, value] of [net, tax, gross].filter(Boolean)) {
        const name = label.replace('ИТОГО', 'Стоимость выполненных работ')
        assert.deepEqual(values(name), [value, value, value], `КС-3 ${name}`)
      }
      assert.equal(ks3.some((line) => String(line[0]).startsWith('НДС')), !!tax)
    }
  })

  it('КС-3: за период, с начала года и с начала работ — суммы актов', async () => {
    const state = setup([{ rows: [section('s1', '1'), work('a', { volume: 10, workPrice: 122 })] }])
    present(state, 1, { a: '1' }, { periodFrom: '2025-12-01' })
    present(state, 2, { a: '2' }, { periodFrom: '2026-01-01' })
    const sent = present(state, 3, { a: '3' }, { periodFrom: '2026-02-01' })
    const built = await buildKs3(state.contract, state.derived(), sent, 'ООО «Проба»')
    const { sheet, table } = open(built)
    assert.deepEqual(table.find((line) => line[0] === 'Наименование').slice(1),
      ['С начала работ, ₽', 'С начала года, ₽', 'За отчётный период, ₽'])
    assert.deepEqual(table.find((line) => line[0] === 'Всего с НДС').slice(1), [732, 610, 366])
    assert.deepEqual(table.find((line) => line[0] === 'НДС 22 %').slice(1), [132, 110, 66])
    assert.equal(built.fileName, 'КС-3 № 3.xlsx')
    noGarbage(sheet)
  })

  it('черновик выгружается из введённого; части с разными режимами НДС не складываются под одной подписью', async () => {
    const state = setup([{ rows: mainRows() }, { rows: extraRows(), included: false }])
    const draft = act(1, { a: '1', x: '2' })
    const { table } = open(await buildKs2(state.contract, state.derived(), draft, 'ООО «Проба»'))
    assert.equal(headerRow(table, '№ п/п')[6], 'Стоимость, ₽')
    assert.ok(find(table, 'Основной договор · цены с НДС'))
    assert.ok(find(table, 'ДС № 1, дополнительные работы · цены без НДС'))
    // 500 с НДС = 409,84 без НДС; 500 без НДС сверх них.
    assert.deepEqual([amounts(table, 'ИТОГО без НДС', 6), amounts(table, 'НДС 22 %', 6), amounts(table, 'Всего с НДС', 6)], [909.84, 200.16, 1110])
  })
})

// ПДЦ неполная: ДС № 7 изменил сумму без своей ПСДЦ.
const gapDoc = (over = {}) => doc('g', {
  record_type: 'ds_vor', parent_contract_id: 'c', root_contract_id: 'c', contract_number: '7', contract_amount: '1.00',
  changed_fields: ['contract_amount'], psdc_applied_id: null, ...over,
})
const WARNING = 'ПДЦ неполная: ДС № 7 изменило цену, ПДЦ ещё не обновлена'

describe('ПДЦ, смета, материалы', () => {
  it('ПДЦ: разделы с подитогами, позиция и материал, итоги и предупреждение', async () => {
    const state = two({ docs: [gapDoc()] })
    present(state, 1, { a: '3' })
    const d = state.derived()
    const built = await buildPdc(state.contract, d, d.parts.map((p) => p.ref.key))
    const { sheet, table } = open(built)
    assert.ok(find(table, WARNING))
    const header = headerRow(table, '№ п/п')
    assert.deepEqual([header[6], header[11]], ['Цена материала с НДС, ₽', 'Общая стоимость с НДС, ₽'])
    // Подитог раздела — вместе с вложенным «Плинтусы».
    assert.deepEqual(table.find((line) => line[2] === 'Полы').slice(9, 12), [32000.01, 23000, 55000.01])
    assert.deepEqual(table.find((line) => line[2] === 'Плинтусы').slice(9, 12), [0, 2000, 2000])
    const b = table.findIndex((line) => line[0] === '1.2')
    assert.deepEqual(table[b].slice(4, 6), [2.00001, ''])
    // Цена единицы материала = стоимость материала ÷ количество по норме.
    assert.deepEqual(table[b + 1].slice(2, 7), ['Керамогранит', 'м2', 2.10001, 1.05, 952.38])
    const a = table.find((line) => line[0] === '1.1' && line[12] === 3)
    assert.deepEqual([a[6], a[7], a[8], a[11]], [300, 200, 500, 50000])
    assert.equal(amounts(table, 'Всего с НДС', 11), totalsOf(d, d.rows).gross / 100)
    assert.equal(cellsOf(sheet).find((cell) => cell.v === 2.00001).z, '#,##0.#####')
    noGarbage(sheet)

    const only = open(await buildPdc(state.contract, d, ['e1'])).table
    assert.equal(amounts(only, 'Всего с НДС', 11), 2500)
    assert.equal(only.some((line) => line[2] === 'Полы'), false)
  })

  it('ПДЦ со смешанными частями: режим подписан у части, общий итог без НДС', async () => {
    const state = setup([{ rows: mainRows() }, { rows: extraRows(), included: false }])
    const d = state.derived()
    const { table } = open(await buildPdc(state.contract, d, ['c', 'e1']))
    assert.equal(headerRow(table, '№ п/п')[11], 'Общая стоимость, ₽')
    assert.ok(find(table, 'ДС № 1, дополнительные работы · цены без НДС'))
    assert.equal(amounts(table, 'ИТОГО без НДС', 11), totalsOf(d, d.rows).net / 100)
  })

  it('смета: итоги договоров и объекта из модели, договор без ПДЦ назван', async () => {
    const one = two({ docs: [gapDoc()] })
    present(one, 1, { a: '3' })
    const bare = setup([{ rows: [] }], { over: { psdc_applied_id: null, contract_number: null, contract_date: null, objects: null, object_id: null } })
    const items = [one, bare].map((s) => ({ contract: s.contract, derived: s.derived() }))
    const built = await buildEstimate({ name: 'Дом на Тестовой', address: '' }, items, 'ООО «Проба»')
    const { sheet, table } = open(built)
    const header = headerRow(table, 'Договор')
    assert.deepEqual(header.slice(5), ['Материалы с НДС, ₽', 'Работы с НДС, ₽', 'Общая стоимость с НДС, ₽', 'Предъявлено по КС с НДС, ₽'])
    assert.ok(find(table, WARNING))
    assert.ok(find(table, 'ПДЦ не загружена'))
    assert.ok(table.find((line) => line[0] === 'без номера'))
    const totals = totalsOf(items[0].derived, items[0].derived.rows)
    const gross = find(table, 'Всего с НДС')
    assert.deepEqual(gross.slice(5), [totals.materials / 100, totals.works / 100, totals.gross / 100, 1500])
    assert.deepEqual(find(table, 'ИТОГО без НДС').slice(5), ['', '', totals.net / 100, ''])
    assert.equal(built.fileName, 'Смета по объекту — Дом на Тестовой.xlsx')
    noGarbage(sheet)
  })

  it('предупреждение называет ДС, изменившее НДС или валюту', async () => {
    const state = two({ docs: [gapDoc({ contract_amount: null, vat_rate: '10.00', changed_fields: ['vat_rate'] })] })
    const d = state.derived()
    const { table } = open(await buildPdc(state.contract, d, ['c']))
    assert.ok(find(table, 'ПДЦ неполная: ДС № 7 изменило НДС или валюту, ПДЦ ещё не обновлена'))
  })

  it('смета: отбор назван в шапке файла', async () => {
    const state = two()
    const items = [{ contract: state.contract, derived: state.derived() }]
    const object = { name: 'Дом', address: '' }
    const all = open(await buildEstimate(object, items, 'ООО «Проба»')).table
    assert.equal(all.some((line) => String(line[0]).startsWith('Отбор')), false)
    const picked = open(await buildEstimate(object, items, 'ООО «Проба»', 'договор № 15-ПД, действующие договоры')).table
    assert.equal(picked.findIndex((line) => line[0] === 'Отбор: договор № 15-ПД, действующие договоры'), 3)
  })

  it('смета: смешанный НДС подписан у договоров; разные валюты общим итогом не складываются', async () => {
    const withVat = setup([{ rows: [section('s1', '1'), work('a', { workPrice: 122 })] }])
    const without = setup([{ rows: [section('s1', '1'), work('a', { workPrice: 100 })], included: false }])
    const object = { name: 'Дом', address: '' }
    const itemsOf = (...states) => states.map((s) => ({ contract: s.contract, derived: s.derived() }))
    const mixed = open(await buildEstimate(object, itemsOf(withVat, without), 'ООО «Проба»')).table
    assert.equal(headerRow(mixed, 'Договор')[7], 'Общая стоимость')
    assert.ok(find(mixed, 'Отделочные работы · цены с НДС, ₽'))
    assert.ok(find(mixed, 'Отделочные работы · цены без НДС, ₽'))
    assert.deepEqual(find(mixed, 'ИТОГО без НДС').slice(5), [0, 200, 200, 0])
    assert.equal(amounts(mixed, 'Всего с НДС', 7), 244)

    const usd = setup([{ rows: [section('s1', '1'), work('a', { workPrice: 5 })] }], { over: { currency: 'USD' } })
    const other = open(await buildEstimate(object, itemsOf(withVat, usd), 'ООО «Проба»')).table
    assert.ok(find(other, 'Договоры в разных валютах — общий итог не считается'))
    assert.ok(find(other, 'Отделочные работы · цены с НДС, $'))
    assert.equal(find(other, 'ИТОГО без НДС'), undefined)
  })

  it('материалы: только материальные позиции, валюта и режим — в заголовке или у строки', async () => {
    const state = two()
    state.requests.push({ number: 1, state: 'draft', way: null, input: { a: '2' } })
    const d = state.derived()
    const built = await buildMaterials([{ contract: state.contract, derived: d }], 'договор № 15-ПД')
    const { sheet, table } = open(built)
    const header = headerRow(table, 'Договор')
    assert.deepEqual(header.slice(10), ['Цена с НДС, ₽', 'Стоимость с НДС, ₽'])
    const list = table.slice(table.indexOf(header) + 1)
    assert.deepEqual(list.map((line) => [line[1], line[2], line[5], line[9], line[11]]), [
      ['1.1', 'Смесь цементная', 'Подрядчик', 2, 30000], ['1.2', 'Керамогранит', 'Подрядчик', 0, 2000.01],
      ['1.1.1', 'Материал не указан в ПДЦ', 'СУ-10 (ДМ)', 0, 'не в цене'],
    ])
    assert.equal(built.fileName, 'Материалы — договор № 15-ПД.xlsx')
    noGarbage(sheet)

    const usd = setup([{ rows: mainRows(), included: false }], { over: { currency: 'USD' } })
    const both = open(await buildMaterials([state, usd].map((s) => ({ contract: s.contract, derived: s.derived() })), 'Дом')).table
    const head = headerRow(both, 'Договор')
    assert.deepEqual(head.slice(10), ['Цена', 'Стоимость', 'Цены указаны'])
    assert.deepEqual([...new Set(both.slice(both.indexOf(head) + 1).map((line) => line[12]))], ['с НДС, ₽', 'без НДС, $'])
  })
})

describe('часть в другой валюте и материалы СУ-10', () => {
  const object = { name: 'Дом', address: '' }
  const estimate = async (...states) => open(await buildEstimate(object, states.map((s) => ({ contract: s.contract, derived: s.derived() })), 'ООО «Проба»')).table

  it('часть в другой валюте: нет в смете, шаблоне, КС-2, ПДЦ, материалах и заявке — и названа в них', async () => {
    const usd = [section('t1', '1'), work('x', { name: 'Импортный подъёмник', materialPrice: 40, workPrice: 60 })]
    const state = setup([{ rows: [section('s1', '1'), work('a', { materialPrice: 400, workPrice: 600 })] }, { rows: usd, currency: 'USD' }])
    const d = state.derived()
    const sent = present(state, 1, { a: '1' })
    const q = { number: 1, state: 'draft', way: 'su10', fields: {}, files: [], input: { a: '1' } }
    const built = {
      смета: await buildEstimate(object, [{ contract: state.contract, derived: d }], 'ООО «Проба»'),
      шаблон: await buildKs2Template(state.contract, d, null),
      ПДЦ: await buildPdc(state.contract, d, d.parts.map((p) => p.ref.key)),
      материалы: await buildMaterials([{ contract: state.contract, derived: d }], 'Дом'),
      заявка: await buildRequest(state.contract, state.derived(), q, 'ООО «Проба»'),
      'КС-2': await buildKs2(state.contract, state.derived(), sent, 'ООО «Проба»'),
    }
    for (const [name, file] of Object.entries(built)) {
      const text = open(file).table.map((line) => line.join(' | ')).join('\n')
      assert.doesNotMatch(text, /Импортный подъёмник|\$/, name)
      if (['смета', 'ПДЦ'].includes(name)) assert.match(text, /ДС № 1 — ПДЦ в другой валюте \(USD\), в суммы не входит/, name)
    }
    assert.deepEqual([totalsOf(d, d.rows).own, d.rows.map((r) => r.id)], [100000, ['a']])
  })

  it('ДМ: в ПДЦ «не в цене», в смете — «ДМ» и материалы СУ-10 под итогами', async () => {
    const state = two()
    const pdc = open(await buildPdc(state.contract, state.derived(), ['c', 'e1'])).table
    const header = headerRow(pdc, '№ п/п')
    const at = pdc.findIndex((line) => line[0] === '1.1.1' && line[1] === 'ДМ')
    assert.deepEqual([pdc[at][9], pdc[at + 1][9], header[9]], ['', 'не в цене', 'Стоимость материалов с НДС, ₽'])

    const table = await estimate(state)
    assert.equal(find(table, 'Монтаж плинтуса')[5], 'ДМ')
    const line = find(table, 'Материалы СУ-10, в цену не входят (с НДС, ₽)')
    assert.equal(line[5], 3600)
    assert.ok(table.indexOf(line) > table.indexOf(find(table, 'Всего с НДС')))

    const rowsDm = () => [section('s1', '1'), work('m', { materialPrice: 100, workPrice: 1, dm: true })]
    const without = await estimate(setup([{ rows: rowsDm(), included: false }]))
    assert.equal(find(without, 'Материалы СУ-10, в цену не входят (без НДС, ₽)')[5], 100)
    const mixed = await estimate(state, setup([{ rows: rowsDm(), included: false }]))
    assert.equal(find(mixed, 'Материалы СУ-10, в цену не входят (без НДС, ₽)')[5], 3050.82)
    const none = await estimate(setup([{ rows: [section('s1', '1'), work('a', { materialPrice: 1 })] }]))
    assert.equal(none.some((l) => String(l[2]).startsWith('Материалы СУ-10')), false)
  })
})

describe('заявка', () => {
  const request = (way, fields, over = {}) => ({ number: 2, state: 'draft', way, fields, files: [], input: { a: '2', m: '4' }, ...over })

  it('по РП: материалы, итоги и счёт; формулы из полей остаются текстом', async () => {
    const state = two({ over: { contract_number: '7/2-АБ' } })
    const q = request('rp', {
      supplier: '=HYPERLINK("http://example.invalid")', inn: '+7700000000', invoice: '-5', invoiceDate: '2026-05-04',
      invoiceSum: '12 000,50', payTo: '', shipping: '@самовывоз', place: undefined,
    }, { state: 'sent', sentAt: '2026-05-06' })
    q.lines = state.derived().requestLines({ ...q, state: 'draft' })
    const built = await buildRequest(state.contract, state.derived(), q, 'ООО «Проба»')
    const { sheet, table } = open(built)
    assert.equal(table[0][0], 'Заявка № 2 от 06.05.2026 · Оплата по РП или средствами подрядчика')
    assert.deepEqual(headerRow(table, '№ позиции ПДЦ').slice(5), ['Количество', 'Цена по ПДЦ с НДС, ₽', 'Сумма с НДС, ₽'])
    assert.deepEqual(table.find((line) => line[1] === 'Смесь цементная').slice(3), ['Подрядчик', 'м2', 2, 300, 600])
    assert.deepEqual(find(table, 'Всего с НДС')[7], 960)
    const value = (label) => find(table, label)[1]
    assert.deepEqual([value('Поставщик'), value('ИНН'), value('Счёт'), value('Сумма счёта с НДС'), value('Условия отгрузки')],
      ['=HYPERLINK("http://example.invalid")', '+7700000000', '№ -5 от 04.05.2026', 12000.5, '@самовывоз'])
    for (const text of ['=HYPERLINK("http://example.invalid")', '+7700000000', '@самовывоз']) {
      const cell = cellsOf(sheet).find((c) => c.v === text)
      assert.deepEqual([cell.t, cell.f], ['s', undefined])
    }
    assert.equal(built.fileName, 'Заявка № 2 — договор № 7 2-АБ.xlsx')
    noGarbage(sheet)
  })

  it('силами СУ-10: черновик без даты, пустые номер, дата, адрес, предмет, единица и ставка', async () => {
    const rows = [section('s1', '', ''), work('a', { code: '', name: '-Уборка', unit: '', workPrice: 1, materialPrice: 2, materials: '=1+1' })]
    const state = setup([{ rows, rate: null }], { over: { contract_number: null, contract_date: null, work_name: null, objects: null, object_id: null } })
    const d = state.derived()
    const items = [{ contract: state.contract, derived: d }]
    const built = [
      await buildRequest(state.contract, d, request('su10', { due: '2026-06-01' }), ''),
      await buildPdc(state.contract, d, ['c']),
      await buildKs2(state.contract, d, act(1, { a: '1' }), undefined),
      await buildKs3(state.contract, d, act(1, { a: '1' }), undefined),
      await buildKs2Template(state.contract, d, null),
      await buildEstimate(state.contract.object, items, undefined),
      await buildMaterials(items, 'договор без номера'),
    ]
    for (const file of built) noGarbage(open(file).sheet)
    const table = open(built[0]).table
    assert.equal(table[0][0], 'Заявка № 2 · Силами ООО «СУ-10»')
    assert.deepEqual([find(table, 'Договор')[1], find(table, 'Объект')[1], find(table, 'Поставка к')[1]], ['без номера', 'Объект не указан', '01.06.2026'])
    assert.equal(built[1].fileName, 'ПДЦ — договор без номера.xlsx')
    const cell = cellsOf(open(built[1]).sheet).find((c) => c.v === '=1+1')
    assert.deepEqual([cell.t, cell.f], ['s', undefined])
  })
})
