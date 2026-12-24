// Строки «Структуры КП» для общей таблицы ВОР: раздел без названия закрывает ветку для свёртывания и поиска.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildBidStructureRows, foldBidStructureRows } from '../../src/components/contractor/bidStructureRows.js'
import { filterVorRows } from '../../src/components/vor-table/vorRows.js'

const section = (name, level) => ({ type: 'section', num: '', name, level })
const work = (name) => ({ type: 'work', kind: 'work', num: '', name, unit: 'м3', price: null, total: null })
const material = (name, total) => ({ type: 'material', kind: 'material', num: '', name, unit: 'м3', price: total, total })
const names = (rows) => rows.map((row) => row.r.name)

describe('Строки «Структуры КП»', () => {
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
})
