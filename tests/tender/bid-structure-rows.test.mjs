// Строки «КП» для общей таблицы ВОР: раздел без названия закрывает ветку для свёртывания и поиска; несколько ведомостей — подряд, каждая
// под своей строкой, и свёртываются целиком.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { bidDocRow, buildBidStructureRows, foldBidStructureRows } from '../../src/components/contractor/bidStructureRows.js'
import { filterVorRows } from '../../src/components/vor-table/vorRows.js'
import { splitNoteNumber } from '../../src/components/contractor/splitNoteNumber.js'

const section = (name, level) => ({ type: 'section', num: '', name, level })
const work = (name) => ({ type: 'work', kind: 'work', num: '', name, unit: 'м3', price: null, total: null })
const material = (name, total) => ({ type: 'material', kind: 'material', num: '', name, unit: 'м3', price: total, total })
const names = (rows) => rows.map((row) => row.r.name)

describe('Строки «КП»', () => {
  const rows = buildBidStructureRows([section('Раздел А', 1), work('Работа А'), section('', 1), work('Работа Б')], 'f')

  it('свёрнутый раздел не прячет строки после безымянной границы', () => {
    assert.deepEqual(names(foldBidStructureRows(rows, new Set())), ['Раздел А', 'Работа А', 'Работа Б'])
    assert.deepEqual(names(foldBidStructureRows(rows, new Set([rows[0].id]))), ['Раздел А', 'Работа Б'])
  })

  it('поиск не показывает предыдущий раздел родителем строки после границы', () => {
    const found = filterVorRows(rows, (row) => row.r.name === 'Работа Б').filter((row) => !row.boundary)
    assert.deepEqual(names(found), ['Работа Б'])
  })

  it('номера без номеров в книге — порядковые; подытог материалов неполный, пока не все вошли в сумму', () => {
    const [w, m1] = buildBidStructureRows([work('Работа'), material('Мат 1', 10), material('Мат 2', null)], 'f')
    assert.deepEqual([w.number, m1.number], ['1', '2'])
    assert.deepEqual([w.materials, w.materialsSummed, w.missing], [2, 1, 2])
  })

  it('несколько ведомостей: у каждой своя строка; свёрнутая ведомость прячет свои разделы и строки, соседняя остаётся', () => {
    const vedomost = (id, name, structure) => [bidDocRow({ id, name }, { missing: 1 }), ...buildBidStructureRows(structure, id)]
    const all = [
      ...vedomost('f1', 'ВОР паркинга', [section('Раздел А', 1), work('Работа А'), material('Мат А', 10)]),
      ...vedomost('f2', 'ВОР кровли', [section('Раздел Б', 1), work('Работа Б')]),
    ]
    assert.deepEqual([all[0].kind, all[0].r.name, all[0].r.missing, all[0].foldLabel], ['doc', 'ВОР паркинга', 1, 'ВОР паркинга'])
    assert.deepEqual(names(foldBidStructureRows(all, new Set())), ['ВОР паркинга', 'Раздел А', 'Работа А', 'Мат А', 'ВОР кровли', 'Раздел Б', 'Работа Б'])
    assert.deepEqual(names(foldBidStructureRows(all, new Set([all[0].id]))), ['ВОР паркинга', 'ВОР кровли', 'Раздел Б', 'Работа Б'])
    // Свёрнутый раздел внутри ведомости не прячет следующую ведомость.
    assert.deepEqual(names(foldBidStructureRows(all, new Set([all[1].id]))), ['ВОР паркинга', 'Раздел А', 'ВОР кровли', 'Раздел Б', 'Работа Б'])
    // «Свернуть всё» — остаются одни ведомости.
    assert.deepEqual(names(foldBidStructureRows(all, new Set(all.filter((row) => row.foldKey != null).map((row) => row.id)))), ['ВОР паркинга', 'ВОР кровли'])
  })
})

describe('Примечания из ВОР', () => {
  it('номер пункта — только с закрывающим знаком и пробелом; многоуровневый — целиком', () => {
    for (const [row, num, text] of [
      ['1. Доставка', '1.', 'Доставка'],
      ['2) Вывоз', '2)', 'Вывоз'],
      ['1.1. Вывоз', '1.1.', 'Вывоз'],
      ['10.2.3) Уборка', '10.2.3)', 'Уборка'],
      ['2.5 мм — толщина', '', '2.5 мм — толщина'],
      ['1.Доставка', '', '1.Доставка'],
      ['Без номера', '', 'Без номера'],
    ]) assert.deepEqual(splitNoteNumber(row), [num, text], row)
  })
})
