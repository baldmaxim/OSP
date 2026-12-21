// Помощники тестов проверки книги EstiMat (src/utils/estimatBookCheck.js): правка байтов образца и синтетическая книга той же формы.
//
// Подмена байтов — через библиотеку Excel: книга читается целиком, правится и записывается заново (флаги видимости листов — в
// wb.Workbook.Sheets[].Hidden — сохраняются). Каждый тест подмены держит контроль: неизменённый образец после того же пути записи
// проходит проверку (mutateBook(bytes, () => {})).
//
// Синтетическая книга — листы и шапки как у образца: «Главный лист», «КП» (шапка строки 8, данные с 11), «МАТЕРИАЛЫ» и «РАБОТЫ»
// (шапка строки 2, номера колонок строки 3, данные с 4), «ДАННЫЕ» (hidden) и `_ESTIMAT` (veryHidden). Объёмы списков — числа без
// формул (читатель берёт сохранённое значение). Значения — только то, что задал тест.
import * as XLSX from 'xlsx'
import { ESTIMAT_BOOK_ANCHOR_HEADER } from '../../../src/utils/estimatBookCheck.js'

export const ANCHOR = '_ESTIMAT'

// Книга (байты) → правка wb (XLSX) → новые байты.
export function mutateBook(bytes, edit) {
  const wb = XLSX.read(bytes, { type: 'buffer', cellFormula: true, cellStyles: true })
  edit(wb)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })
}

// Строки якоря как объекты: [{ row, kind, itemId, materialId }] (с 4-й строки листа).
export function anchorRows(ws) {
  const out = []
  for (let r = 4; ws[`A${r}`] || ws[`B${r}`]; r++) {
    out.push({ row: ws[`A${r}`]?.v, kind: ws[`B${r}`]?.v, itemId: ws[`C${r}`]?.v ?? '', materialId: ws[`D${r}`]?.v ?? '' })
  }
  return out
}

// Заменить строки якоря (с 4-й) списком объектов { row, kind, itemId, materialId }; прежние ячейки стираются.
export function setAnchorRows(ws, rows) {
  const range = XLSX.utils.decode_range(ws['!ref'])
  for (let r = 4; r <= range.e.r + 1; r++) for (const col of 'ABCD') delete ws[`${col}${r}`]
  rows.forEach((x, i) => {
    const r = 4 + i
    if (x.row !== undefined) ws[`A${r}`] = typeof x.row === 'number' ? { t: 'n', v: x.row } : { t: 's', v: x.row }
    ws[`B${r}`] = { t: 's', v: x.kind }
    ws[`C${r}`] = { t: 's', v: x.itemId }
    if (x.materialId !== '' && x.materialId !== undefined) ws[`D${r}`] = { t: 's', v: x.materialId }
  })
  ws['!ref'] = `A1:D${Math.max(3, 3 + rows.length)}`
}

// Правка только якоря: edit(rows) вернёт новый список строк (или изменит на месте и ничего не вернёт).
export function editAnchor(bytes, edit) {
  return mutateBook(bytes, (wb) => {
    const ws = wb.Sheets[ANCHOR]
    const rows = anchorRows(ws)
    setAnchorRows(ws, edit(rows) || rows)
  })
}

export const setCell = (ws, ref, value) => {
  ws[ref] = typeof value === 'number' ? { t: 'n', v: value } : { t: 's', v: String(value) }
}

// Убрать лист из книги (имена, листы, флаги видимости).
export function dropSheet(wb, name) {
  const i = wb.SheetNames.indexOf(name)
  wb.SheetNames.splice(i, 1)
  delete wb.Sheets[name]
  wb.Workbook.Sheets.splice(i, 1)
}

export const hiddenOf = (wb, name) => wb.Workbook.Sheets[wb.SheetNames.indexOf(name)].Hidden

// Стереть ячейки листа с строки from (1-based) и ниже.
export function clearFromRow(ws, from) {
  for (const ref of Object.keys(ws)) {
    if (ref[0] === '!') continue
    if (XLSX.utils.decode_cell(ref).r + 1 >= from) delete ws[ref]
  }
}

// ── Синтетическая книга ──────────────────────────────────────────────────────────────────────────────────
const uuid = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// works: [{ name, unit = 'м2', volume = 1, materials: [{ name, unit = 'кг', volume = 1 }] }].
// Возвращает { bytes, data } — data формы тела /content (vorId, currentRevision, rows[].id, rows[].materials[].id, description),
// по которой estimatBookExpectation строит ожидание.
export function syntheticBook(works, { vorId = uuid('a', 1), revisionId = uuid('b', 1), generation = 12 } = {}) {
  const rows = []
  const kp = [
    [], ['', 'Предмет тендера:'], ['', 'Объект:', 'Объект-образец'], [], [], [], [],
    ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание (комментарии) от контрагента', 'Ед. изм.',
      'Объем по виду работ/ материалов', 'Коэф. расхода по материалу', 'Цена за единицу, руб. с НДС'],
    [], [1, 2, 3, 4, 5, 6, 7, 8, 9],
  ]
  const anchor = [['ESTIMAT_VOR', 1, 'generatorVersion'], [vorId, revisionId, generation], [...ESTIMAT_BOOK_ANCHOR_HEADER]]
  const workList = new Map()
  const materialList = new Map()
  const add = (map, name, unit, volume) => {
    if (String(name).replace(/\s+/g, ' ').trim() === '') return // EstiMat отбрасывает позиции без наименования в списках
    const key = `${String(name).replace(/\s+/g, ' ').trim().toLowerCase()}`
    const cur = map.get(key)
    if (cur) cur.volume += volume
    else map.set(key, { name, unit, volume })
  }
  works.forEach((w, i) => {
    const itemId = uuid('c', i + 1)
    const unit = w.unit ?? 'м2'
    const volume = w.volume ?? 1
    kp.push([i + 1, 'Работа', '', w.name, '', unit, volume])
    anchor.push([kp.length, 'work', itemId, ''])
    add(workList, w.name, unit, volume)
    const mats = (w.materials || []).map((m, j) => ({ id: uuid('d', (i + 1) * 1000 + j + 1), ...m }))
    mats.forEach((m, j) => {
      const mu = m.unit ?? 'кг'
      const mv = m.volume ?? 1
      kp.push([`${i + 1}.${j + 1}`, 'Мат', '', m.name, '', mu, mv, 1])
      anchor.push([kp.length, 'material', itemId, m.id])
      add(materialList, m.name, mu, mv)
    })
    rows.push({ id: itemId, description: w.name, materials: mats.map((m) => ({ id: m.id, description: m.name })) })
  })
  kp.push(['', '', '', 'ИТОГО с НДС 22%'], ['', '', '', 'в т.ч. НДС 22%'])
  const list = (title, head, map) => [
    [title], ['№ п/п', head, 'Ед. изм.', 'Объем', 'ЦЕНА руб., с НДС 22%', 'ИТОГО, руб. с НДС 22%', 'Примечание от контрагента'],
    [1, 2, 3, 4, 5, 6, 7],
    ...[...map.values()].map((x, i) => [i + 1, x.name, x.unit, x.volume]),
  ]
  const main = [
    [], ['', 'Общая информация по тендеру'], ['', 'Объект:', 'Объект-образец'], [], [], [], [], [], [], [], [], [],
    ['', 'Особые условия, которые необходимо учесть:'], ['', 'ГУ в размере 5 %'],
  ]
  const wb = XLSX.utils.book_new()
  const sheets = [
    ['Главный лист', main, 0], ['КП', kp, 0], ['МАТЕРИАЛЫ', list('Стоимость материалов', 'Наименование материала', materialList), 0],
    ['РАБОТЫ', list('Стоимость работ', 'Наименование работ', workList), 0],
    ['ДАННЫЕ', [['Категория работ', 'Вид работ']], 1], [ANCHOR, anchor, 2],
  ]
  for (const [name, aoa] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  wb.Workbook = { Sheets: sheets.map(([name, , Hidden]) => ({ name, Hidden })) }
  const bytes = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })
  return { bytes, data: { vorId, currentRevision: revisionId ? { id: revisionId } : null, rows } }
}
