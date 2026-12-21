// Снабжение читает книгу EstiMat (getVorBook, генератор v12): лист «МАТЕРИАЛЫ» со своей шапкой (src/utils/vorMaterialsSheet.js,
// src/utils/vorMaterials.js). Образцы — настоящие ответы генератора, integration/osp-tender/book-samples; объём D листа — формула
// массива с сохранённым результатом (SUMPRODUCT по «КП»), так что считать формулы не требуется.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readMaterialsWorkbookBytes, readMaterialsFromWorkbook, parseVorFileBytes } from '../../src/utils/vorMaterialsSheet.js'
import { buildSupplyPositions } from '../../src/utils/vorMaterials.js'
import { bookSample, bookSamples } from '../tender/lib/estimat-book-samples.mjs'

const bytesOf = (name) => new Uint8Array(bookSample(name).bytes)
const read = (name) => readMaterialsFromWorkbook(readMaterialsWorkbookBytes(bytesOf(name)))
const rows = (r) => r.rows.map((x) => [x.name, x.unit, x.volume])

describe('Снабжение: лист «МАТЕРИАЛЫ» книги EstiMat', () => {
  it('лист и шапка находятся: наименование (B), ед. изм. (C), объём (D); строка номеров колонок и «ИТОГО» не материалы', () => {
    for (const s of bookSamples()) {
      const r = read(s.name)
      assert.equal(r.error, undefined, s.name)
      assert.equal(r.sheetName, 'МАТЕРИАЛЫ', s.name)
      assert.deepEqual(r.map.columns, { name: 1, unit: 2, volume: 3 }, s.name)
      assert.equal(r.map.headerRow, 2, s.name)
    }
  })

  it('материалы и объёмы — как в списке книги (сохранённый результат формулы D), без ошибки сборки позиций', () => {
    assert.deepEqual(rows(read('small-2')), [['Смесь для стяжки', 'кг', 150], ['Мастика битумная', 'кг', 150]])
    assert.deepEqual(rows(read('small-1')), [['Смесь для стяжки', 'кг', 150]])
    assert.deepEqual(rows(read('regular')), [
      ['Смесь штукатурная гипсовая', 'кг', 300], ['Сетка штукатурная', 'м2', 150], ['Грунтовка', 'л', 150],
      ['Краска водно-дисперсионная', 'л', 150], ['Воздуховод оцинкованный', 'м', 150], ['Хомут', 'шт', 150],
    ])
    for (const s of bookSamples().filter((x) => x.name !== 'no-materials')) {
      const r = read(s.name)
      const positions = buildSupplyPositions(r.rows)
      assert.ok(positions.length > 0, s.name)
      assert.ok(positions.every((p) => p.name && (p.unit || p.units) && (p.volume != null || p.units)), s.name)
    }
    // Объём = количество материала по снимку /content (все строки сметы с этим материалом).
    const s = bookSample('regular')
    const total = s.content.data.rows.flatMap((r) => r.materials).reduce((n, m) => n + Number(m.quantity), 0)
    assert.equal(read('regular').rows.reduce((n, x) => n + x.volume, 0), total)
  })

  it('names: «Шпаклёвка» и «Шпаклевка» — две строки списка, одна позиция расценки (ё = е); «Краска акриловая» — одна, объём сложен', () => {
    const r = read('names')
    assert.equal(r.rows.length, 4)
    assert.deepEqual(buildSupplyPositions(r.rows).map((p) => [p.name, p.unit, p.volume]), [
      ['Кронштейн стальной', 'шт', 300], ['Краска акриловая', 'л', 750], ['Шпаклёвка финишная', 'кг', 300],
    ])
  })

  it('empty-names: материал без наименования в списке нет; позиции — по остальным', () => {
    assert.deepEqual(buildSupplyPositions(read('empty-names').rows).map((p) => p.name), ['Смесь штукатурная', 'Грунтовка', 'Сетка штукатурная'])
  })

  it('no-materials: лист «МАТЕРИАЛЫ» найден, шапка распознана, строк нет — не ошибка листа; позиций ноль; автозагрузка отвечает error: empty', () => {
    const r = read('no-materials')
    assert.equal(r.error, undefined)
    assert.deepEqual(r.rows, [])
    assert.deepEqual(buildSupplyPositions(r.rows), [])
    assert.equal(parseVorFileBytes(bytesOf('no-materials')).error, 'empty')
  })

  it('автозагрузка (parseVorFileBytes) — те же позиции, что лист «МАТЕРИАЛЫ»', () => {
    const regular = parseVorFileBytes(bytesOf('regular'))
    assert.equal(regular.error, undefined)
    assert.equal(regular.sheetName, 'МАТЕРИАЛЫ')
    assert.deepEqual(regular.positions.map((p) => [p.name, p.unit, p.volume]), buildSupplyPositions(read('regular').rows).map((p) => [p.name, p.unit, p.volume]))
    assert.equal(regular.positions.length, 6)
    assert.equal(parseVorFileBytes(bytesOf('small-1')).positions.length, 1)
  })
})
