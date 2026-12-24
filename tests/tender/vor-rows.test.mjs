// Строки таблиц ВОР без браузера: отбор с путём к совпадению (components/vor-table/vorRows), свёртывание обычной ВОР
// (utils/tenderEstimateView) и порядок, номера и изменения живой ВОР (utils/liveVorView).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { filterVorRows, nameMatches, searchWords } from '../../src/components/vor-table/vorRows.js'
import { buildVorRows, getHeaderKeys } from '../../src/utils/tenderEstimateView.js'
import { buildLiveVorRows, foldLiveVorRows, isLiveChange, EXCLUDED_SECTION } from '../../src/utils/liveVorView.js'

const row = (id, name, level, code = null) => ({ id, cost_name: name, outline_level: level, code, is_section: false })
const names = (rows) => rows.map((r) => r.item?.cost_name ?? r.name ?? r.row.description)
const collapse = (items, ...keys) => names(buildVorRows(items, new Set(keys)))

describe('обычная ВОР: свёртывание и поиск', () => {
  const nested = [row('s', 'Раздел', 1), row('w', 'Работа', 2, 'Р'), row('m', 'Материал', 3, 'мат.'), row('x', 'Прочее', 2), row('w2', 'Вторая', 2, 'Р')]
  const flat = [row('a', 'Кладка', 1, 'Р'), row('b', 'Кирпич', 1, 'мат.'), row('c', 'Раствор', 1, 'мат.'), row('d', 'Стяжка', 1, 'Р')]

  it('свёрнутая работа скрывает только свои материалы: строка уровнем не глубже работы остаётся', () => {
    assert.deepEqual(collapse(nested, 'id:w'), ['Раздел', 'Работа', 'Прочее', 'Вторая'])
    assert.deepEqual(collapse(flat, 'id:a'), ['Кладка', 'Стяжка'])
  })

  it('«Свернуть всё» берёт и разделы, и работы с материалами одного с ними уровня', () => {
    assert.deepEqual(getHeaderKeys(nested), ['id:s', 'id:w'])
    assert.deepEqual(getHeaderKeys(flat), ['id:a'])
  })

  it('поиск: путь к совпадению, номера прежние, без кнопок свёртывания; ё и регистр не важны', () => {
    const words = searchWords(' РАСТВОР ')
    const found = filterVorRows(buildVorRows(flat, new Set()), (r) => nameMatches(r.item.cost_name, words))
    assert.deepEqual(found.map((r) => [r.item.cost_name, r.number, r.foldKey]), [['Кладка', '1', null], ['Раствор', '1.2', null]])
    assert.ok(nameMatches('Шпаклёвка стен', searchWords('шпаклевка')))
    assert.deepEqual(filterVorRows(buildVorRows(nested, new Set()), () => false), [])
  })
})

const work = (itemId, description, category, type, place, materials = []) => ({
  itemId, description, unit: 'м2', quantity: 1, costCategoryId: category, costTypeId: type, materials,
  printed: { costCategoryName: `Категория ${category}`, costTypeName: `Вид ${type}`, locationLabel: place },
})
const material = (id, description) => ({ id, description, unit: 'шт', quantity: 2, qtyRatio: 1 })

describe('живая ВОР: порядок, номера, отбор', () => {
  const content = { rows: [
    work('1', 'Штукатурка', 'a', 't', 'Корпус 1', [material('m1', 'Смесь'), material('m2', 'Сетка')]),
    work('2', 'Окраска', 'b', 't', 'Корпус 1'),
    work('3', 'Откосы', 'a', 't', 'Корпус 1'),
    work('4', 'Шпаклёвка', 'a', 'u', ''),
  ] }
  const diff = {
    rows: [{ itemId: '1', state: 'changed', materials: [{ id: 'm2', state: 'changed' }, { id: 'old', state: 'excluded', row: material('old', 'Грунт') }] }],
    excludedRows: [{ reason: 'deleted', row: work('9', 'Демонтаж', 'z', 't', '', [material('m9', 'Мешки')]) }],
  }

  it('категория → вид → место по первому появлению; номера после группировки; исключённые без номеров', () => {
    const rows = buildLiveVorRows(content, diff)
    assert.deepEqual(rows.map((r) => (r.kind === 'section' ? `${r.depth}:${r.name}` : `${r.number ?? '—'} ${r.row.description}`)), [
      '0:Категория a', '1:Вид t', '2:Корпус 1', '1 Штукатурка', '1.1 Смесь', '1.2 Сетка', '— Грунт', '2 Откосы',
      '1:Вид u', '2:Без местоположения', '3 Шпаклёвка',
      '0:Категория b', '1:Вид t', '2:Корпус 1', '4 Окраска',
      `0:${EXCLUDED_SECTION}`, '— Демонтаж', '— Мешки',
    ])
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'ключи строк не повторяются')
  })

  it('«только изменения»: изменённые и исключённые с путём, номера прежние', () => {
    const rows = filterVorRows(buildLiveVorRows(content, diff), isLiveChange)
    assert.deepEqual(rows.filter((r) => r.kind !== 'section').map((r) => `${r.number ?? '—'} ${r.row.description}`),
      ['1 Штукатурка', '1.2 Сетка', '— Грунт', '— Демонтаж', '— Мешки'])
    assert.ok(!rows.some((r) => r.name === 'Категория b'))
  })

  it('свёртывание: раздел скрывает вложенное, работа — материалы', () => {
    const rows = buildLiveVorRows(content, diff)
    const category = rows[0].foldKey
    assert.deepEqual(foldLiveVorRows(rows, new Set([category])).slice(0, 2).map((r) => r.name), ['Категория a', 'Категория b'])
    const folded = foldLiveVorRows(rows, new Set(['work:1']))
    assert.ok(!folded.some((r) => r.row?.description === 'Смесь' || r.row?.description === 'Грунт'))
    assert.ok(folded.some((r) => r.row?.description === 'Откосы'))
  })
})
