// Проверка книги ВОР EstiMat (getVorBook) по якорю `_ESTIMAT` и читателям кабинета и снабжения: src/utils/estimatBookCheck.js (общий
// код сайта и службы) и запуск в дочернем процессе server/osp-api/src/lib/estimatBookCheckRun.js. Без БД и браузера.
// Образцы — настоящие ответы EstiMat (integration/osp-tender/book-samples); подмены правят байты образца и всякий раз держат
// контроль: образец после того же пути записи проходит проверку. Книги, которых в образцах нет (пустой состав, 20 000+ позиций,
// наименование длиннее 1000 знаков), — синтетические той же формы (tests/tender/lib/estimat-book-synth.mjs).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter, getEventListeners } from 'node:events'
import { setImmediate } from 'node:timers'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import * as XLSX from 'xlsx'
import { bookSample, bookSamples, BOOK_SAMPLE_NAMES, readBookAnchor, contentRows } from './lib/estimat-book-samples.mjs'
import {
  ANCHOR, mutateBook, editAnchor, setCell, dropSheet, hiddenOf, clearFromRow, syntheticBook,
} from './lib/estimat-book-synth.mjs'
import {
  estimatBookExpectation, checkEstimatBook, normalizeEstimatBookCheck, ESTIMAT_BOOK_MISMATCH_KINDS, ESTIMAT_BOOK_PROCESS_KINDS,
  ESTIMAT_BOOK_SKIP_REASONS, ESTIMAT_BOOK_CHECK_CODES, ESTIMAT_BOOK_PUBLICATION_ERRORS,
} from '../../src/utils/estimatBookCheck.js'
import { parseVorFileBytes } from '../../src/utils/vorMaterialsSheet.js'
import { estimatVorPublicationError } from '../../src/utils/estimatVorBook.js'
import { runCheckChild, ESTIMAT_BOOK_CHECK_HEAP_MB, ESTIMAT_BOOK_CHECK_RSS_MB } from '../../server/osp-api/src/lib/estimatBookCheckRun.js'
import { BID_POSITIONS_DEFAULTS } from '../../server/osp-api/src/lib/bidPositions.js'

// ── Помощники ─────────────────────────────────────────────────────────────────────────────────────────
const regular = bookSample('regular')
const regularExpected = () => estimatBookExpectation(regular.content.data)

// В сводке — только виды, номера строк и числа: ни наименований, ни id, ни русского текста.
function assertCompact(res) {
  assert.doesNotMatch(JSON.stringify(res), /[а-яё]|[0-9a-f]{8}-[0-9a-f]{4}-/i, 'в сводке значения ячеек')
}
function assertFails(res, kind, kpRow) {
  assert.equal(res.ok, false)
  assert.equal(res.code, 'verification_failed', JSON.stringify(res.mismatch))
  assert.equal(res.mismatch.kind, kind, JSON.stringify(res.mismatch))
  assert.ok(ESTIMAT_BOOK_MISMATCH_KINDS.includes(res.mismatch.kind))
  if (kpRow === undefined) assert.equal('kpRow' in res.mismatch, false)
  else assert.equal(res.mismatch.kpRow, kpRow)
  assert.equal(res.details, undefined)
  assertCompact(res)
}
function assertUnsupported(res, kpRow, reason) {
  assert.equal(res.ok, false)
  assert.equal(res.code, 'unsupported_content', JSON.stringify(res))
  assert.deepEqual(res.details, { kpRow, reason })
  assert.equal(res.mismatch, undefined)
  assert.ok(ESTIMAT_BOOK_SKIP_REASONS.includes(res.details.reason))
  assertCompact(res)
}
const rowsOfSheet = (bytes, sheet) => {
  const ws = XLSX.read(bytes, { type: 'buffer', sheets: [sheet] }).Sheets[sheet]
  let n = 0
  for (let r = 4; ws[`B${r}`]?.v; r++) n++
  return n
}
// Сводка процесса проверки: поля, которые не посчитаны, — null; пример полной сводки удачной проверки.
const NULL_SUMMARY = {
  generation: null, revisionMatches: null, orderDiffers: null, empty: null, workPositions: null, materialPositions: null,
  structureRows: null, supplyPositions: null, invalidBidPositions: null, publicationError: null,
}
const OK_SUMMARY = {
  generation: 12, revisionMatches: true, orderDiffers: false, empty: false, workPositions: 1, materialPositions: 1,
  structureRows: 3, supplyPositions: 1, invalidBidPositions: false, publicationError: null,
}
// Строки якоря образца в порядке книги.
const anchorOf = (sample) => readBookAnchor(sample.bytes).rows

// ── Ожидание из /content ──────────────────────────────────────────────────────────────────────────────
describe('estimatBookExpectation: ожидание якоря из тела /content', () => {
  it('работа, затем её материалы — в порядке rows[]; materialId — id строки материала, а не каталожный', () => {
    const data = regular.content.data
    const exp = estimatBookExpectation(data)
    assert.equal(exp.vorId, data.vorId)
    assert.equal(exp.revisionId, data.currentRevision.id)
    const want = contentRows(regular.content).flatMap((r) => [
      { kind: 'work', itemId: r.id, materialId: '' },
      ...r.materials.map((m) => ({ kind: 'material', itemId: r.id, materialId: m.id })),
    ])
    assert.deepEqual(exp.rows.map(({ kind, itemId, materialId }) => ({ kind, itemId, materialId })), want)
    // В образцах каталожный materialId — null: в ожидание он не идёт.
    assert.ok(data.rows.some((r) => r.materials.some((m) => m.materialId === null)))
    assert.ok(exp.rows.every((r) => typeof r.nameEmpty === 'boolean'))
    assert.deepEqual(Object.keys(exp).sort(), ['revisionId', 'rows', 'vorId'])
  })

  it('нет текущей версии — revisionId пустой; nameEmpty — после очистки пробелов, включая NBSP', () => {
    const exp = estimatBookExpectation({
      vorId: 'v', currentRevision: null,
      rows: [
        { id: 'w1', description: ' \u00a0\t ', materials: [{ id: 'm1', description: null }, { id: 'm2', description: ' x ' }] },
        { id: 'w2', description: 'Работа', materials: [] },
        { id: 'w3', description: undefined },
      ],
    })
    assert.equal(exp.revisionId, '')
    assert.deepEqual(exp.rows.map((r) => [r.kind, r.itemId, r.materialId, r.nameEmpty]), [
      ['work', 'w1', '', true], ['material', 'w1', 'm1', true], ['material', 'w1', 'm2', false],
      ['work', 'w2', '', false], ['work', 'w3', '', true],
    ])
  })

  it('неверная форма входа — исключение (ошибка вызывающего)', () => {
    const ok = { vorId: 'v', currentRevision: null, rows: [] }
    for (const bad of [null, [], 'x', {}, { ...ok, vorId: '' }, { ...ok, rows: {} }, { ...ok, rows: [{}] },
      { ...ok, rows: [{ id: 5 }] }, { ...ok, rows: [{ id: 'w', materials: {} }] }, { ...ok, rows: [{ id: 'w', materials: [{}] }] },
      { ...ok, currentRevision: 'v1' }, { ...ok, currentRevision: { id: 7 } }]) {
      assert.throws(() => estimatBookExpectation(bad), TypeError, JSON.stringify(bad))
    }
  })
})

// ── Образцы ──────────────────────────────────────────────────────────────────────────────────────────
describe('Проверка книги EstiMat: образцы проходят', () => {
  for (const sample of bookSamples()) {
    const { name } = sample
    it(`${name}: ok, публикация возможна, сводка сходится с листами книги`, () => {
      const res = checkEstimatBook(sample.bytes, estimatBookExpectation(sample.content.data))
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.equal(res.code, null)
      assert.equal(res.publicationError, null)
      assert.equal(res.generation, 12)
      assert.equal(res.empty, false)
      assert.equal(res.revisionMatches, true)
      assert.equal(typeof res.orderDiffers, 'boolean')
      assert.equal(res.invalidBidPositions, false)
      assertCompact(res)
      // Числа — по листам самой книги: списки «РАБОТЫ» / «МАТЕРИАЛЫ» — строка на позицию. Кабинет и снабжение ключуют иначе, чем
      // EstiMat: «Шпаклёвка» и «Шпаклевка» (names) для них одна позиция, для списка EstiMat — две (план §9, нормализация имён).
      const folded = name === 'names' ? 1 : 0
      assert.equal(res.workPositions, rowsOfSheet(sample.bytes, 'РАБОТЫ') - folded)
      assert.equal(res.materialPositions, rowsOfSheet(sample.bytes, 'МАТЕРИАЛЫ') - folded)
      assert.equal(res.supplyPositions, res.materialPositions)
      const named = anchorOf(sample).length
      assert.ok(res.structureRows >= named - 3, 'структура «КП» — строки позиций и разделы')
      const rows = contentRows(sample.content)
      assert.ok(res.workPositions >= 1 && res.workPositions <= rows.length)
      assert.ok(res.materialPositions <= rows.reduce((n, r) => n + r.materials.length, 0))
    })
  }

  it('регрессия чисел: regular — 8 позиций работ, 6 материалов, 6 позиций снабжения; empty-names — работа без наименования не считается', () => {
    const r = checkEstimatBook(regular.bytes, regularExpected())
    assert.deepEqual([r.workPositions, r.materialPositions, r.supplyPositions], [8, 6, 6])
    const e = bookSample('empty-names')
    const res = checkEstimatBook(e.bytes, estimatBookExpectation(e.content.data))
    assert.deepEqual([res.ok, res.workPositions, res.materialPositions, res.supplyPositions], [true, 1, 3, 3])
  })

  it('no-materials: читатель снабжения отвечает ошибкой empty — это не сбой проверки', () => {
    const s = bookSample('no-materials')
    assert.equal(parseVorFileBytes(s.bytes, null).error, 'empty')
    const res = checkEstimatBook(s.bytes, estimatBookExpectation(s.content.data))
    assert.deepEqual([res.ok, res.materialPositions, res.supplyPositions], [true, 0, 0])
    // Даже сломанный список материалов без материалов в составе проверку не останавливает.
    const bytes = mutateBook(s.bytes, (wb) => setCell(wb.Sheets['МАТЕРИАЛЫ'], 'B2', 'Название'))
    assert.equal(checkEstimatBook(bytes, estimatBookExpectation(s.content.data)).ok, true)
  })

  it('все образцы, кроме regular, — без расхождения порядка работ: якорь повторяет /content', () => {
    // regular держит перестановку (двойник категории), остальные — нет; тест образцов следит за regular отдельно.
    assert.equal(checkEstimatBook(regular.bytes, regularExpected()).orderDiffers, true)
    for (const name of BOOK_SAMPLE_NAMES.filter((n) => n !== 'regular')) {
      const s = bookSample(name)
      assert.equal(checkEstimatBook(s.bytes, estimatBookExpectation(s.content.data)).orderDiffers, false, name)
    }
  })

  it('порядок работ и материалов не сверяется: перестановки ожидания и якоря проходят', () => {
    const data = regular.content.data
    const reversedWorks = estimatBookExpectation({ ...data, rows: [...data.rows].reverse() })
    const a = checkEstimatBook(regular.bytes, reversedWorks)
    assert.equal(a.ok, true, JSON.stringify(a))
    const reversedMaterials = estimatBookExpectation({ ...data, rows: data.rows.map((r) => ({ ...r, materials: [...r.materials].reverse() })) })
    assert.equal(checkEstimatBook(regular.bytes, reversedMaterials).ok, true)
    // Якорь: материалы первой работы с несколькими материалами меняются местами (идентификаторы, номера строк «КП» остаются).
    const bytes = editAnchor(regular.bytes, (rows) => {
      const first = rows.findIndex((x) => x.kind === 'work' && rows.filter((y) => y.itemId === x.itemId).length > 2)
      assert.ok(first >= 0)
      const [m1, m2] = [rows[first + 1], rows[first + 2]]
      ;[m1.materialId, m2.materialId] = [m2.materialId, m1.materialId]
    })
    assert.equal(checkEstimatBook(bytes, regularExpected()).ok, true)
  })

  it('B2 ≠ ожиданию — выпуск не останавливает, расхождение уходит в сводку; нет версии — пустой B2 при пустом ожидании', () => {
    const exp = { ...regularExpected(), revisionId: 'другая-версия' }
    const res = checkEstimatBook(regular.bytes, exp)
    assert.equal(res.ok, true)
    assert.equal(res.revisionMatches, false)
    const nr = bookSample('no-revision')
    assert.equal(nr.content.data.currentRevision, null)
    assert.equal(checkEstimatBook(nr.bytes, estimatBookExpectation(nr.content.data)).revisionMatches, true)
    assert.equal(checkEstimatBook(nr.bytes, { ...estimatBookExpectation(nr.content.data), revisionId: 'v1' }).revisionMatches, false)
  })

  it('контроль подмен: образец после записи библиотекой Excel проходит; B1 как строка «1» тоже', () => {
    for (const s of bookSamples()) {
      const res = checkEstimatBook(mutateBook(s.bytes, () => {}), estimatBookExpectation(s.content.data))
      assert.equal(res.ok, true, `${s.name}: ${JSON.stringify(res)}`)
    }
    const bytes = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets[ANCHOR], 'B1', '1'))
    assert.equal(checkEstimatBook(bytes, regularExpected()).ok, true)
  })

  it('результат не зависит от вида байтов: Buffer, Uint8Array, ArrayBuffer', () => {
    const u8 = new Uint8Array(regular.bytes)
    const want = checkEstimatBook(regular.bytes, regularExpected())
    assert.deepEqual(checkEstimatBook(u8, regularExpected()), want)
    assert.deepEqual(checkEstimatBook(u8.buffer, regularExpected()), want)
  })
})

// ── Подмены: форма книги и якорь ───────────────────────────────────────────────────────────────────────
describe('Проверка книги EstiMat: расхождения книги и ожидания → verification_failed', () => {
  it('не zip и обрезанный zip — broken', () => {
    assertFails(checkEstimatBook(Buffer.from('это не книга'), regularExpected()), 'broken')
    assertFails(checkEstimatBook(Buffer.alloc(0), regularExpected()), 'broken')
    assertFails(checkEstimatBook(regular.bytes.subarray(0, 2000), regularExpected()), 'broken')
  })

  it('нет одного из видимых листов или лист скрыт — sheets', () => {
    for (const sheet of ['Главный лист', 'КП', 'РАБОТЫ', 'МАТЕРИАЛЫ']) {
      assertFails(checkEstimatBook(mutateBook(regular.bytes, (wb) => dropSheet(wb, sheet)), regularExpected()), 'sheets')
      assertFails(checkEstimatBook(mutateBook(regular.bytes, (wb) => { wb.Workbook.Sheets[wb.SheetNames.indexOf(sheet)].Hidden = 1 }),
        regularExpected()), 'sheets')
    }
  })

  it('нет `_ESTIMAT` — anchor_missing; `_ESTIMAT` видимый — anchor_visible (hidden тоже годится, как «ДАННЫЕ»)', () => {
    assertFails(checkEstimatBook(mutateBook(regular.bytes, (wb) => dropSheet(wb, ANCHOR)), regularExpected()), 'anchor_missing')
    assertFails(checkEstimatBook(mutateBook(regular.bytes, (wb) => { wb.Workbook.Sheets[wb.SheetNames.indexOf(ANCHOR)].Hidden = 0 }),
      regularExpected()), 'anchor_visible')
    const hidden = mutateBook(regular.bytes, (wb) => { wb.Workbook.Sheets[wb.SheetNames.indexOf(ANCHOR)].Hidden = 1 })
    assert.equal(checkEstimatBook(hidden, regularExpected()).ok, true)
    // Книга записана с теми же флагами: «ДАННЫЕ» скрыт, `_ESTIMAT` — очень скрыт.
    const copy = XLSX.read(mutateBook(regular.bytes, () => {}), { type: 'buffer', bookSheets: false })
    assert.equal(hiddenOf(copy, ANCHOR), 2)
    assert.equal(hiddenOf(copy, 'ДАННЫЕ'), 1)
  })

  it('неверная шапка и метка якоря — anchor_form; B1 ≠ 1 — anchor_version; A2 ≠ id ВОР — vor_id', () => {
    for (const [ref, value] of [['A1', 'ESTIMAT_BOOK'], ['A3', 'line'], ['B3', 'type'], ['C3', 'itemID'], ['D3', 'materialID']]) {
      const bytes = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets[ANCHOR], ref, value))
      assertFails(checkEstimatBook(bytes, regularExpected()), 'anchor_form')
    }
    for (const v of [2, 0, '2', 'v1', '']) {
      const bytes = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets[ANCHOR], 'B1', v))
      assertFails(checkEstimatBook(bytes, regularExpected()), 'anchor_version')
    }
    const other = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets[ANCHOR], 'A2', 'иной-id-вор'))
    assertFails(checkEstimatBook(other, regularExpected()), 'vor_id')
    assertFails(checkEstimatBook(regular.bytes, { ...regularExpected(), vorId: 'иной-id-вор' }), 'vor_id')
  })

  it('негодная строка якоря — anchor_row с номером «КП» (или строкой якоря, если номер негоден)', () => {
    const rows = anchorOf(regular)
    const at = 4 + 2 // третья строка якоря (материал первой работы)
    const bad = (edit) => checkEstimatBook(editAnchor(regular.bytes, (r) => { edit(r[2]) }), regularExpected())
    assertFails(bad((x) => { x.kind = 'item' }), 'anchor_row', rows[2].row)
    assertFails(bad((x) => { x.itemId = '' }), 'anchor_row', rows[2].row)
    assertFails(bad((x) => { x.materialId = '' }), 'anchor_row', rows[2].row) // материал без materialId
    assertFails(bad((x) => { x.kind = 'work' }), 'anchor_row', rows[2].row) // у работы materialId должен быть пуст
    for (const row of ['abc', 0, -3, 1.5, '', 2_000_000]) assertFails(bad((x) => { x.row = row }), 'anchor_row', at)
    // Пустая строка посреди якоря — тоже негодная строка.
    const hole = editAnchor(regular.bytes, (r) => { r.splice(3, 0, { row: undefined, kind: '', itemId: '', materialId: '' }) })
    assertFails(checkEstimatBook(hole, regularExpected()), 'anchor_row', 4 + 3)
  })

  it('номера строк «КП» не возрастают — row_order', () => {
    const rows = anchorOf(regular)
    const same = checkEstimatBook(editAnchor(regular.bytes, (r) => { r[3].row = r[2].row }), regularExpected())
    assertFails(same, 'row_order', rows[2].row)
    const back = checkEstimatBook(editAnchor(regular.bytes, (r) => { r[5].row = r[1].row }), regularExpected())
    assertFails(back, 'row_order', rows[1].row)
  })

  it('лишняя строка якоря — unexpected_row; пропущенная в ожидании — тоже; пропущенная в якоре — missing_row', () => {
    const rows = anchorOf(regular)
    const last = rows.at(-1)
    const extra = editAnchor(regular.bytes, (r) => { r.push({ row: last.row + 5, kind: 'work', itemId: 'нет-такой-работы', materialId: '' }) })
    assertFails(checkEstimatBook(extra, regularExpected()), 'unexpected_row', last.row + 5)
    // Лишний материал у существующей работы.
    const extraMat = editAnchor(regular.bytes, (r) => { r.push({ row: last.row + 1, kind: 'material', itemId: last.itemId, materialId: 'нет-такого-материала' }) })
    assertFails(checkEstimatBook(extraMat, regularExpected()), 'unexpected_row', last.row + 1)

    // Работа без материалов — в середине якоря и в конце.
    const iw = rows.findIndex((x, i) => x.kind === 'work' && rows[i + 1]?.kind === 'work')
    assert.ok(iw >= 0 && iw < rows.length - 1)
    const dropAnchor = (i) => editAnchor(regular.bytes, (r) => { r.splice(i, 1) })
    assertFails(checkEstimatBook(dropAnchor(iw), regularExpected()), 'missing_row')
    assertFails(checkEstimatBook(dropAnchor(rows.length - 1), regularExpected()), 'missing_row')
    // Тот же состав, пропущенный в ожидании: книга сообщает больше, чем знает снимок.
    const exp = regularExpected()
    for (const i of [exp.rows.findIndex((x) => x.itemId === rows[iw].itemId), exp.rows.length - 1]) {
      const rest = { ...exp, rows: exp.rows.filter((_, j) => j !== i) }
      const res = checkEstimatBook(regular.bytes, rest)
      assert.equal(res.ok, false)
      assert.equal(res.mismatch.kind, 'unexpected_row')
      assert.ok(Number.isInteger(res.mismatch.kpRow))
      assertCompact(res)
    }
    // Пропущена и в якоре, и в ожидании: якорь согласован с ожиданием, но строка «КП» в книге осталась — её видит читатель кабинета.
    const both = checkEstimatBook(dropAnchor(iw), { ...exp, rows: exp.rows.filter((x) => x.itemId !== rows[iw].itemId) })
    assertFails(both, 'reader_count')
    // Пропущенная в якоре работа с материалами: материалы остаются без работы.
    const iwm = rows.findIndex((x, i) => x.kind === 'work' && rows[i + 1]?.kind === 'material')
    assertFails(checkEstimatBook(dropAnchor(iwm), regularExpected()), 'material_orphan', rows[iwm + 1].row)
  })

  it('вид работа ↔ материал: непротиворечивая подмена — unexpected_row, лишняя копия — duplicate', () => {
    const rows = anchorOf(regular)
    const iw = rows.findIndex((x, i) => x.kind === 'work' && rows[i + 1]?.kind === 'work' && i > 0)
    const asMaterial = editAnchor(regular.bytes, (r) => { r[iw].kind = 'material'; r[iw].materialId = 'm-подмена' })
    assertFails(checkEstimatBook(asMaterial, regularExpected()), 'unexpected_row', rows[iw].row)
    const im = rows.findIndex((x) => x.kind === 'material')
    const asWork = editAnchor(regular.bytes, (r) => { r[im].kind = 'work'; r[im].materialId = '' })
    assertFails(checkEstimatBook(asWork, regularExpected()), 'duplicate', rows[im].row)
  })

  it('материал не сразу за своей работой или разрыв в номерах строк — material_orphan', () => {
    const rows = anchorOf(regular)
    // Материал работы A стоит после другой работы B: меняются местами (вид, itemId, materialId), номера строк возрастают как были.
    const im = rows.findIndex((x, i) => x.kind === 'material' && rows[i + 1]?.kind === 'work')
    assert.ok(im > 0)
    const swapped = editAnchor(regular.bytes, (r) => {
      const tail = (x) => ({ kind: x.kind, itemId: x.itemId, materialId: x.materialId })
      const [a, b] = [tail(r[im]), tail(r[im + 1])]
      Object.assign(r[im], b)
      Object.assign(r[im + 1], a)
    })
    assertFails(checkEstimatBook(swapped, regularExpected()), 'material_orphan', rows[im + 1].row)
    // Материал впереди работы: якорь начинается с материала.
    const first = editAnchor(regular.bytes, (r) => {
      const [w, m] = [r[0], r[1]]
      ;[w.kind, m.kind] = [m.kind, w.kind]
      ;[w.materialId, m.materialId] = [m.materialId, w.materialId]
    })
    assertFails(checkEstimatBook(first, regularExpected()), 'material_orphan', rows[0].row)
    // Разрыв: у второго материала группы и ниже номера строк сдвинуты на 100.
    const gap = editAnchor(regular.bytes, (r) => { for (let i = 2; i < r.length; i++) r[i].row += 100 })
    assertFails(checkEstimatBook(gap, regularExpected()), 'material_orphan', rows[2].row + 100)
    // Материал, приписанный другой работе (itemId чужой), — такой пары (работа, материал) в снимке нет.
    const foreign = editAnchor(regular.bytes, (r) => {
      const other = r.find((x) => x.kind === 'work' && x.itemId !== r[1].itemId)
      r[1].itemId = other.itemId
    })
    assertFails(checkEstimatBook(foreign, regularExpected()), 'unexpected_row', rows[1].row)
  })

  it('дубль строки якоря — duplicate (работа и материал)', () => {
    const rows = anchorOf(regular)
    const dupWork = editAnchor(regular.bytes, (r) => { r.push({ ...r[0], row: rows.at(-1).row + 3 }) })
    assertFails(checkEstimatBook(dupWork, regularExpected()), 'duplicate', rows.at(-1).row + 3)
    const dupMat = editAnchor(regular.bytes, (r) => { r.splice(2, 0, { ...r[1], row: r[1].row + 1 }); for (let i = 3; i < r.length; i++) r[i].row += 1 })
    assertFails(checkEstimatBook(dupMat, regularExpected()), 'duplicate', rows[1].row + 1)
  })

  it('пустой якорь при непустом ожидании — missing_row; непустой при пустом — unexpected_row', () => {
    assertFails(checkEstimatBook(editAnchor(regular.bytes, () => []), regularExpected()), 'missing_row')
    const empty = { ...regularExpected(), rows: [] }
    const res = checkEstimatBook(regular.bytes, empty)
    assert.equal(res.mismatch.kind, 'unexpected_row')
  })

  it('неверное ожидание (не та форма) — verification_failed / exception, без текста исключения', () => {
    for (const bad of [null, {}, { vorId: 'v', revisionId: '', rows: [{ kind: 'x' }] }]) {
      const res = checkEstimatBook(regular.bytes, bad)
      assertFails(res, 'exception')
    }
  })
})

// ── Подмены: читатель кабинета и снабжения ────────────────────────────────────────────────────────────────
describe('Проверка книги EstiMat: читатели кабинета и снабжения', () => {
  const rows = anchorOf(regular)
  // Работа с номером строки «КП» в середине таблицы (после неё остаются позиции, которые обрежет «Итого»).
  const middleWork = rows.filter((x) => x.kind === 'work')[3]
  const middleMaterial = rows.filter((x) => x.kind === 'material')[2]
  const editKp = (edit) => mutateBook(regular.bytes, (wb) => edit(wb.Sheets['КП']))

  it('наименование «Итого работ» / «12345» / «Наименование работ» в строке якоря — unsupported_content с номером строки «КП»', () => {
    for (const [name, reason] of [['Итого работ', 'total_word'], ['Всего', 'total_word'], ['12345', 'digits_only'], ['Наименование работ', 'header_word']]) {
      const bytes = editKp((ws) => setCell(ws, `D${middleWork.row}`, name))
      assertUnsupported(checkEstimatBook(bytes, regularExpected()), middleWork.row, reason)
    }
    // Материал: тот же отказ, строка названа по номеру «КП» материала.
    const bytes = editKp((ws) => setCell(ws, `D${middleMaterial.row}`, 'Итого материалов'))
    assertUnsupported(checkEstimatBook(bytes, regularExpected()), middleMaterial.row, 'total_word')
  })

  it('«Итого…» обрывает таблицу — итог называет именно эту строку, а не первую пропущенную после неё', () => {
    const bytes = editKp((ws) => setCell(ws, `D${middleWork.row}`, 'Итого работ'))
    const res = checkEstimatBook(bytes, regularExpected())
    assert.equal(res.details.kpRow, middleWork.row)
    // Позиции после «Итого» читатель не видит — но названа первая по номеру строка.
    assert.ok(rows.filter((x) => x.row > middleWork.row).length > 2)
  })

  it('строка без наименования по снимку: «Итого…» в её ячейке до первой позиции читатель пропускает без обрыва — книга проходит', () => {
    const s = bookSample('empty-names')
    const exp = estimatBookExpectation(s.content.data)
    assert.equal(exp.rows[0].nameEmpty, true)
    assert.equal(checkEstimatBook(s.bytes, exp).ok, true, 'контроль: образец')
    const first = readBookAnchor(s.bytes).rows[0]
    const bytes = mutateBook(s.bytes, (wb) => setCell(wb.Sheets['КП'], `D${first.row}`, 'Итого прочее'))
    const res = checkEstimatBook(bytes, exp)
    assert.equal(res.ok, true, JSON.stringify(res))
  })

  it('строка без наименования по снимку, но с «Итого…» в книге посреди таблицы — обрыв: итог называет эту строку (unsupported_content)', () => {
    const s = bookSample('empty-names')
    const exp = estimatBookExpectation(s.content.data)
    const anchor = readBookAnchor(s.bytes).rows
    const i = exp.rows.findIndex((r, j) => r.nameEmpty && j > 0)
    assert.ok(i > 0, 'в образце есть материал без наименования после позиций')
    const bytes = mutateBook(s.bytes, (wb) => setCell(wb.Sheets['КП'], `D${anchor[i].row}`, 'Итого прочее'))
    assertUnsupported(checkEstimatBook(bytes, exp), anchor[i].row, 'total_word')
  })

  describe('подпись раздела «Итого…» / «Всего…» обрывает таблицу — итог называет строку обрыва, а не пропущенную после неё', () => {
    // Строки «КП» между позициями, у которых нет кода: подписи разделов и пустые строки. Берём по порядку в таблице.
    const ws0 = XLSX.read(regular.bytes, { type: 'buffer', sheets: ['КП'] }).Sheets['КП']
    const onAnchor = new Set(rows.map((x) => x.row))
    const between = []
    for (let r = rows[0].row; r <= rows.at(-1).row; r++) {
      if (!onAnchor.has(r) && !ws0[`B${r}`]?.v) between.push({ row: r, titled: Boolean(ws0[`D${r}`]?.v) })
    }
    const sections = between.filter((x) => x.titled)
    const blanks = between.filter((x) => !x.titled)
    // Прочитанных позиций до строки обрыва должно быть больше одной: иначе «Итого» лишь пропускается (items = 0).
    const afterPositions = (x) => rows.some((a) => a.row < x.row) && rows.some((a) => a.row > x.row)
    const cases = [
      ['подпись раздела «Всего прочее»', sections.find(afterPositions), 'Всего прочее'],
      ['подпись раздела «Итого-инженерка»', sections.filter(afterPositions).at(-1), 'Итого-инженерка'],
      ['пустая строка с «Итого 2 корпус»', blanks.find(afterPositions), 'Итого 2 корпус'],
    ]
    for (const [title, cell, name] of cases) {
      it(`${title}: kpRow — строка обрыва, reason total_word`, () => {
        assert.ok(cell, 'в образце есть такая строка между позициями')
        const bytes = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets['КП'], `D${cell.row}`, name))
        const res = checkEstimatBook(bytes, regularExpected())
        assertUnsupported(res, cell.row, 'total_word')
        // Строка якоря, названная читателем первой пропущенной, лежит ниже обрыва.
        assert.ok(rows.find((a) => a.row > cell.row), 'ниже обрыва есть строки якоря')
      })
    }

    it('различает обрыв и пропуск строки по другой причине: код «Прочее» ниже читаемых позиций — по-прежнему reader_missed', () => {
      const cell = sections.find(afterPositions)
      const lowerWork = rows.find((a) => a.row > cell.row && a.kind === 'work')
      // Название раздела безобидное (контроль): обрыва нет, строка пропущена из-за кода — не из-за «Итого».
      const bytes = mutateBook(regular.bytes, (wb) => {
        setCell(wb.Sheets['КП'], `D${cell.row}`, 'Итоговая отделка')
        setCell(wb.Sheets['КП'], `B${lowerWork.row}`, 'Прочее')
      })
      assertFails(checkEstimatBook(bytes, regularExpected()), 'reader_missed', lowerWork.row)
    })

    it('«Итого…» выше первой позиции не обрывает таблицу: строка якоря не страдает', () => {
      const header = XLSX.read(regular.bytes, { type: 'buffer', sheets: ['КП'] }).Sheets['КП']
      const above = [...Array(rows[0].row - 11).keys()].map((i) => 11 + i).find((r) => header[`D${r}`]?.v)
      assert.ok(above, 'над первой позицией есть подпись раздела')
      const bytes = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets['КП'], `D${above}`, 'Итого по разделу'))
      assert.equal(checkEstimatBook(bytes, regularExpected()).ok, true)
    })
  })

  it('причины пропуска не путаются с обычными строками: «Итого» внутри слова и текст с цифрами проходят', () => {
    for (const name of ['Итоговая штукатурка', 'Штукатурка 2 слоя', '12345 слоёв']) {
      const bytes = editKp((ws) => setCell(ws, `D${middleWork.row}`, name))
      assert.equal(checkEstimatBook(bytes, regularExpected()).ok, true, name)
    }
  })

  it('читатель пропустил строку без причины в наименовании — reader_missed; увидел другим видом — reader_kind; разделом — section_on_anchor', () => {
    const missed = editKp((ws) => setCell(ws, `B${middleWork.row}`, 'Прочее'))
    assertFails(checkEstimatBook(missed, regularExpected()), 'reader_missed', middleWork.row)
    const kind = editKp((ws) => setCell(ws, `B${middleWork.row}`, 'Мат'))
    assertFails(checkEstimatBook(kind, regularExpected()), 'reader_kind', middleWork.row)
    const section = editKp((ws) => { for (const c of 'BFG') delete ws[`${c}${middleWork.row}`] })
    assertFails(checkEstimatBook(section, regularExpected()), 'section_on_anchor', middleWork.row)
  })

  it('в «КП» есть работа, которой нет в якоре — reader_count', () => {
    const first = rows[0].row
    const last = rows.at(-1).row
    let blank = null
    const ws0 = XLSX.read(regular.bytes, { type: 'buffer', sheets: ['КП'] }).Sheets['КП']
    for (let r = first; r <= last && !blank; r++) if (!ws0[`B${r}`]?.v && !ws0[`D${r}`]?.v && !rows.some((x) => x.row === r)) blank = r
    assert.ok(blank, 'в таблице «КП» есть пустая строка')
    const bytes = editKp((ws) => {
      setCell(ws, `B${blank}`, 'Работа'); setCell(ws, `D${blank}`, 'Лишняя работа'); setCell(ws, `F${blank}`, 'м2'); setCell(ws, `G${blank}`, 5)
    })
    assertFails(checkEstimatBook(bytes, regularExpected()), 'reader_count')
  })

  it('читатель кабинета не нашёл позиций — reader_error', () => {
    const bytes = mutateBook(regular.bytes, (wb) => {
      clearFromRow(wb.Sheets['КП'], 11)
      clearFromRow(wb.Sheets['РАБОТЫ'], 4)
      clearFromRow(wb.Sheets['МАТЕРИАЛЫ'], 4)
    })
    assertFails(checkEstimatBook(bytes, regularExpected()), 'reader_error')
  })

  it('шапка «МАТЕРИАЛЫ» не читается снабжением — supply_error; шапка «РАБОТЫ» — list_missing (позиции цен берутся из списков)', () => {
    const noMaterials = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets['МАТЕРИАЛЫ'], 'B2', 'Название'))
    assertFails(checkEstimatBook(noMaterials, regularExpected()), 'supply_error')
    const noWorks = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets['РАБОТЫ'], 'B2', 'Название'))
    assertFails(checkEstimatBook(noWorks, regularExpected()), 'list_missing')
  })

  it('списки без позиций при материалах в составе — отказ; в сводке нет значений ячеек', () => {
    const bytes = mutateBook(regular.bytes, (wb) => clearFromRow(wb.Sheets['РАБОТЫ'], 4))
    const res = checkEstimatBook(bytes, regularExpected())
    assertFails(res, 'list_missing')
  })
})

// ── Пустой состав и пределы публикации (синтетические книги формы EstiMat) ───────────────────────────────────────
describe('Проверка книги EstiMat: пустой состав и publicationError', () => {
  const check = ({ bytes, data }) => checkEstimatBook(bytes, estimatBookExpectation(data))

  it('контроль: небольшая синтетическая книга проходит, publicationError пуст', () => {
    const res = check(syntheticBook([
      { name: 'Штукатурка стен', materials: [{ name: 'Смесь штукатурная' }, { name: 'Сетка' }] },
      { name: 'Окраска', materials: [{ name: 'Краска', unit: 'л' }] },
    ]))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual([res.workPositions, res.materialPositions, res.supplyPositions, res.publicationError], [2, 3, 3, null])
  })

  it('пустой состав: ok, empty, publicationError = empty; читатель кабинета отвечает no_positions — это норма', () => {
    const book = syntheticBook([])
    const res = check(book)
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.empty, true)
    assert.equal(res.publicationError, 'empty')
    assert.deepEqual([res.workPositions, res.materialPositions, res.structureRows, res.supplyPositions], [0, 0, 0, 0])
    // Тот же пустой якорь, но ожидание не пусто — не empty, а расхождение.
    const exp = estimatBookExpectation({ ...book.data, rows: [{ id: 'w1', description: 'Работа', materials: [] }] })
    assertFails(checkEstimatBook(book.bytes, exp), 'missing_row')
  })

  it('состав только из строк без наименования — тоже пустой: empty, publicationError = empty, без отказа читателя кабинета', () => {
    for (const works of [
      [{ name: '' }],
      [{ name: ' \u00a0 ', materials: [{ name: '' }, { name: '\t' }] }, { name: '' }],
    ]) {
      const book = syntheticBook(works)
      assert.ok(book.data.rows.length > 0, 'в снимке и якоре строки есть')
      const res = check(book)
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.deepEqual([res.empty, res.publicationError, res.workPositions, res.materialPositions, res.supplyPositions], [true, 'empty', 0, 0, 0])
    }
    // Одна строка с наименованием — уже не пустой состав.
    const mixed = check(syntheticBook([{ name: '' }, { name: 'Работа' }]))
    assert.equal(mixed.ok, true, JSON.stringify(mixed))
    assert.deepEqual([mixed.empty, mixed.publicationError, mixed.workPositions], [false, null, 1])
    // empty-names (есть и пустые, и именованные) — не пустой.
    const e = bookSample('empty-names')
    assert.equal(checkEstimatBook(e.bytes, estimatBookExpectation(e.content.data)).empty, false)
  })

  it('пустой состав в книге, где «КП» всё же содержит позицию — reader_count', () => {
    const full = syntheticBook([{ name: 'Работа' }])
    const exp = estimatBookExpectation({ ...full.data, rows: [] })
    const bytes = mutateBook(full.bytes, (wb) => {
      const ws = wb.Sheets[ANCHOR]
      clearFromRow(ws, 4)
    })
    assertFails(checkEstimatBook(bytes, exp), 'reader_count')
  })

  it('больше 20 000 позиций кабинета — too_many (контроль: 20 000 проходят)', { timeout: 120_000 }, () => {
    const works = (n) => Array.from({ length: n }, (_, i) => ({ name: `Работа номер ${i + 1}` }))
    const edge = check(syntheticBook(works(20_000)))
    assert.equal(edge.ok, true, JSON.stringify(edge))
    assert.equal(edge.workPositions, 20_000)
    assert.equal(edge.publicationError, null)
    const over = check(syntheticBook(works(20_001)))
    assert.equal(over.ok, true, JSON.stringify(over))
    assert.equal(over.workPositions, 20_001)
    assert.equal(over.publicationError, 'too_many')
  })

  it('наименование длиннее 1000 знаков — bid_position_limits (контроль: ровно 1000 проходит)', () => {
    const edge = check(syntheticBook([{ name: 'ж'.repeat(1000), materials: [{ name: 'Смесь' }] }]))
    assert.equal(edge.ok, true, JSON.stringify(edge))
    assert.equal(edge.invalidBidPositions, false)
    assert.equal(edge.publicationError, null)
    const long = check(syntheticBook([{ name: 'ж'.repeat(1001), materials: [{ name: 'Смесь' }] }]))
    assert.equal(long.ok, true, JSON.stringify(long))
    assert.equal(long.invalidBidPositions, true)
    assert.equal(long.publicationError, 'bid_position_limits')
    assertCompact({ ...long, publicationError: null })
  })

  it('перечни видов расхождения и сбоев не пересекаются, коды итога — два', () => {
    assert.deepEqual([...ESTIMAT_BOOK_CHECK_CODES], ['unsupported_content', 'verification_failed'])
    assert.deepEqual(ESTIMAT_BOOK_MISMATCH_KINDS.filter((k) => ESTIMAT_BOOK_PROCESS_KINDS.includes(k)), [])
    assert.equal(new Set(ESTIMAT_BOOK_MISMATCH_KINDS).size, ESTIMAT_BOOK_MISMATCH_KINDS.length)
    assert.deepEqual([...ESTIMAT_BOOK_PROCESS_KINDS], ['timeout', 'memory', 'crash', 'no_answer'])
  })

  it('перечень publicationError совпадает с тем, что возвращает estimatVorPublicationError', () => {
    const base = { empty: false, byteLength: 1, workPositions: 1, materialPositions: 0, structureRows: 1, supplyPositions: 0, invalidBidPositions: false }
    const produced = [{ empty: true }, { byteLength: 26 * 1024 * 1024 }, { workPositions: 20_001 }, { invalidBidPositions: true }]
      .map((o) => estimatVorPublicationError({ ...base, ...o }))
    assert.deepEqual([...produced].sort(), [...ESTIMAT_BOOK_PUBLICATION_ERRORS].sort())
    assert.equal(estimatVorPublicationError(base), null)
  })

  it('normalizeEstimatBookCheck: результат настоящей проверки проходит без изменений; не объект — null', () => {
    for (const s of bookSamples()) {
      const res = checkEstimatBook(s.bytes, estimatBookExpectation(s.content.data))
      assert.deepEqual(normalizeEstimatBookCheck(res), res, s.name)
    }
    const mutated = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets[ANCHOR], 'A2', 'иной'))
    const failed = checkEstimatBook(mutated, regularExpected())
    assert.deepEqual(normalizeEstimatBookCheck(failed), failed)
    for (const bad of [null, undefined, 'ok', 5, [], {}, { ok: 'true' }]) assert.equal(normalizeEstimatBookCheck(bad), null)
  })
})

// ── Дочерний процесс ─────────────────────────────────────────────────────────────────────────────────────
describe('runCheckChild: проверка в дочернем процессе', () => {
  let dir
  const stub = (name, source) => {
    const file = path.join(dir, `${name}.mjs`)
    fs.writeFileSync(file, source)
    return file
  }
  const files = {}
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'estimat-book-check-'))
    // Процесс сообщает свой pid файлом из ESTIMAT_CHECK_TEST_PIDFILE и не отвечает.
    const pid = "import fs from 'node:fs'\nif (process.env.ESTIMAT_CHECK_TEST_PIDFILE) fs.writeFileSync(process.env.ESTIMAT_CHECK_TEST_PIDFILE, String(process.pid))\n"
    files.hang = stub('hang', `${pid}process.once('message', () => {})\nsetInterval(() => {}, 1000)\n`)
    files.memory = stub('memory', `${pid}process.once('message', () => { const keep = []; for (;;) keep.push(new Array(200000).fill(Math.random())) })\n`)
    files.crash = stub('crash', "process.once('message', () => process.exit(3))\n")
    files.silent = stub('silent', "process.once('message', () => process.exit(0))\n")
    files.killed = stub('killed', "process.once('message', () => process.kill(process.pid, 'SIGKILL'))\n")
    files.garbage = stub('garbage', "process.once('message', () => process.send({ ok: true, code: 'x' }, () => process.exit(0)))\n")
    files.foreignKind = stub('foreign-kind', "process.once('message', () => process.send({ ok: false, code: 'verification_failed', mismatch: { kind: 'Значение ячейки' } }, () => process.exit(0)))\n")
    files.string = stub('string', "process.once('message', () => process.send('готово', () => process.exit(0)))\n")
    // Отвечает JSON из ESTIMAT_CHECK_TEST_ANSWER как есть.
    files.answer = stub('answer', "process.once('message', () => process.send(JSON.parse(process.env.ESTIMAT_CHECK_TEST_ANSWER), () => process.exit(0)))\n")
    files.echo = stub('echo', `${pid}process.once('message', (m) => process.send({ ok: false, code: 'unsupported_content', details: { kpRow: m.expected.rows.length, reason: 'total_word' } }, () => process.exit(0)))\n`)
  })
  after(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const runOne = async (opts, bytes = regular.bytes, expected = regularExpected(), answer) => {
    const holds = []
    if (answer !== undefined) process.env.ESTIMAT_CHECK_TEST_ANSWER = answer
    let out
    try {
      out = await runCheckChild(bytes, expected, { ...opts, hold: (p) => { holds.push(p) } })
    } finally {
      delete process.env.ESTIMAT_CHECK_TEST_ANSWER
    }
    return { out, holds }
  }
  const waitFor = async (check, what, ms = 8000) => {
    const end = Date.now() + ms
    for (;;) {
      const v = check()
      if (v) return v
      if (Date.now() > end) throw new Error(`не дождались: ${what}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  const pidFile = () => path.join(dir, `pid-${process.hrtime.bigint()}`)
  const withPidFile = (file, fn) => {
    process.env.ESTIMAT_CHECK_TEST_PIDFILE = file
    try { return fn() } finally { delete process.env.ESTIMAT_CHECK_TEST_PIDFILE }
  }
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { if (e.code === 'ESRCH') return false; throw e } }
  const readPid = (file) => waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8') && Number(fs.readFileSync(file, 'utf8')), 'pid процесса')

  it('успех на образце: итог совпадает с проверкой в процессе, hold вызван один раз, потолок памяти — как у разбора кабинета', async () => {
    assert.equal(ESTIMAT_BOOK_CHECK_HEAP_MB, BID_POSITIONS_DEFAULTS.parseHeapMb)
    // Оценка пика RSS для резерва памяти: выше замера на large (372 МБ при куче 192) и всегда выше самой кучи.
    assert.ok(Number.isInteger(ESTIMAT_BOOK_CHECK_RSS_MB) && ESTIMAT_BOOK_CHECK_RSS_MB >= 372 && ESTIMAT_BOOK_CHECK_RSS_MB > ESTIMAT_BOOK_CHECK_HEAP_MB)
    const { out, holds } = await runOne({})
    assert.deepEqual(out, checkEstimatBook(regular.bytes, regularExpected()))
    assert.equal(out.ok, true)
    assert.equal(holds.length, 1)
    await holds[0]
  })

  it('отказы проверки доходят из процесса как есть: unsupported_content с kpRow и причиной, verification_failed с kpRow', async () => {
    const rows = anchorOf(regular)
    const work = rows.filter((x) => x.kind === 'work')[3]
    const unsupported = mutateBook(regular.bytes, (wb) => setCell(wb.Sheets['КП'], `D${work.row}`, 'Итого работ'))
    const a = await runOne({}, unsupported)
    assertUnsupported(a.out, work.row, 'total_word')
    const orphan = editAnchor(regular.bytes, (r) => { for (let i = 2; i < r.length; i++) r[i].row += 100 })
    const b = await runOne({}, orphan)
    assertFails(b.out, 'material_orphan', rows[2].row + 100)
    // Ожидание не той формы: исключение внутри проверки — отказ без текста исключения.
    const c = await runOne({}, regular.bytes, { vorId: 'v' })
    assertFails(c.out, 'exception')
    await Promise.all([a, b, c].flatMap((x) => x.holds))
  })

  it('отмена во время работы: итог aborted (не memory), слушатель снят, hold выполняется после close, процесса больше нет', async () => {
    const file = pidFile()
    const ac = new AbortController()
    let closed = null
    let calls = 0
    const run = withPidFile(file, () => runCheckChild(regular.bytes, regularExpected(), {
      signal: ac.signal, childFile: files.hang, timeoutMs: 60_000, hold: (p) => { calls++; closed = p },
    }))
    assert.equal(calls, 1, 'hold вызван сразу после запуска процесса')
    assert.equal(getEventListeners(ac.signal, 'abort').length, 1)
    const pid = await readPid(file)
    assert.ok(alive(pid))
    ac.abort()
    assert.deepEqual(await run, { ok: false, code: 'aborted' })
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0, 'слушатель abort снят')
    await closed
    assert.equal(alive(pid), false, 'после close процесса нет')
    assert.equal(calls, 1)
  })

  it('отмена до запуска: aborted без процесса и без hold', async () => {
    const file = pidFile()
    const { out, holds } = await withPidFile(file, () => runOne({ signal: AbortSignal.abort(), childFile: files.hang }))
    assert.deepEqual(out, { ok: false, code: 'aborted' })
    assert.equal(holds.length, 0)
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(fs.existsSync(file), false, 'процесс не запускался')
  })

  it('срок: deadlineAt в прошлом — timeout без запуска; срок на долгой работе — timeout и SIGKILL, процесса после close нет', async () => {
    const file = pidFile()
    const past = await withPidFile(file, () => runOne({ deadlineAt: performance.now() - 1, childFile: files.hang }))
    assert.deepEqual(past.out, { ok: false, code: 'verification_failed', mismatch: { kind: 'timeout' } })
    assert.equal(past.holds.length, 0)
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(fs.existsSync(file), false, 'процесс не запускался')

    for (const opts of [{ deadlineAt: performance.now() + 400, timeoutMs: 60_000 }, { timeoutMs: 400 }]) {
      const f = pidFile()
      const started = performance.now()
      const res = await withPidFile(f, () => runOne({ ...opts, childFile: files.hang }))
      assert.deepEqual(res.out, { ok: false, code: 'verification_failed', mismatch: { kind: 'timeout' } })
      assert.ok(performance.now() - started < 5000, 'срок сработал вовремя')
      const pid = await readPid(f)
      assert.equal(res.holds.length, 1)
      await res.holds[0]
      assert.equal(alive(pid), false)
    }
  })

  it('срок процесса — меньшее из timeoutMs и остатка до deadlineAt', async () => {
    const started = performance.now()
    const res = await runOne({ deadlineAt: performance.now() + 60_000, timeoutMs: 300, childFile: files.hang })
    assert.equal(res.out.mismatch.kind, 'timeout')
    assert.ok(performance.now() - started < 5000)
    await res.holds[0]
  })

  it('нехватка памяти: процесс, выделяющий память сверх heapMb, — memory; текст stderr в итог не попадает', async () => {
    const f = pidFile()
    const res = await withPidFile(f, () => runOne({ childFile: files.memory, heapMb: 32, timeoutMs: 60_000 }))
    assert.deepEqual(res.out, { ok: false, code: 'verification_failed', mismatch: { kind: 'memory' } })
    const pid = await readPid(f)
    await res.holds[0]
    assert.equal(alive(pid), false)
  })

  it('SIGKILL процесса не нами — memory; выход без ответа — crash; пустой ответ после выхода 0 — crash', async () => {
    assert.deepEqual((await runOne({ childFile: files.killed })).out.mismatch, { kind: 'memory' })
    assert.deepEqual((await runOne({ childFile: files.crash })).out.mismatch, { kind: 'crash' })
    assert.deepEqual((await runOne({ childFile: files.silent })).out.mismatch, { kind: 'crash' })
    // Файла процесса нет: Node завершается с ошибкой загрузки модуля.
    assert.deepEqual((await runOne({ childFile: path.join(dir, 'нет-такого-файла.mjs') })).out.mismatch, { kind: 'crash' })
  })

  it('ответ не той формы или с видом не из перечня — no_answer; чужой текст в итог не попадает', async () => {
    for (const file of [files.garbage, files.foreignKind, files.string]) {
      const { out } = await runOne({ childFile: file })
      assert.deepEqual(out, { ok: false, code: 'verification_failed', mismatch: { kind: 'no_answer' } })
    }
  })

  it('итог собирается заново по белому списку: недостающие поля сводки при отказе — null', async () => {
    const res = await runOne({ childFile: files.echo })
    assert.deepEqual(res.out, {
      ok: false, code: 'unsupported_content', details: { kpRow: regularExpected().rows.length, reason: 'total_word' }, ...NULL_SUMMARY,
    })
    await res.holds[0]
  })

  it('ответ процесса: лишние поля и произвольные details отбрасываются; строковый kpRow, неполная сводка при ok, значения вне перечней — no_answer', async () => {
    const answer = (value) => runOne({ childFile: files.answer }, regular.bytes, regularExpected(), JSON.stringify(value))
    const noAnswer = { ok: false, code: 'verification_failed', mismatch: { kind: 'no_answer' } }
    // Полный ответ с лишним: лишнее не проходит, остальное — как есть.
    const full = await answer({ ...OK_SUMMARY, ok: true, code: null, secret: 'Штукатурка стен', nested: { a: 1 } })
    assert.deepEqual(full.out, { ok: true, code: null, ...OK_SUMMARY })
    const details = await answer({ ok: false, code: 'unsupported_content', details: { kpRow: 12, reason: 'total_word', name: 'Секрет' }, extra: 1 })
    assert.deepEqual(details.out, { ok: false, code: 'unsupported_content', details: { kpRow: 12, reason: 'total_word' }, ...NULL_SUMMARY })
    const mismatch = await answer({ ok: false, code: 'verification_failed', mismatch: { kind: 'reader_missed', kpRow: 7, text: 'Секрет' }, ...OK_SUMMARY })
    assert.deepEqual(mismatch.out, { ok: false, code: 'verification_failed', mismatch: { kind: 'reader_missed', kpRow: 7 }, ...OK_SUMMARY })
    for (const bad of [
      { ok: true, code: null }, // при ok сводка обязательна
      { ...OK_SUMMARY, ok: true, code: null, publicationError: undefined },
      { ...OK_SUMMARY, ok: true, code: null, workPositions: null },
      { ok: false, code: 'unsupported_content', details: { kpRow: '12', reason: 'total_word' } },
      { ok: false, code: 'unsupported_content', details: { kpRow: 0, reason: 'total_word' } },
      { ok: false, code: 'unsupported_content', details: { kpRow: 12, reason: 'Итого' } },
      { ok: false, code: 'unsupported_content' },
      { ok: false, code: 'verification_failed', mismatch: { kind: 'reader_missed', kpRow: '7' } },
      { ok: false, code: 'verification_failed', mismatch: { kind: 'timeout' } }, // сбои процесса ставит родитель, не процесс
      { ...OK_SUMMARY, ok: true, code: null, publicationError: 'можно публиковать' },
      { ...OK_SUMMARY, ok: true, code: null, structureRows: 3.5 },
      { ...OK_SUMMARY, ok: true, code: null, orderDiffers: 'нет' },
      { ...OK_SUMMARY, ok: true, code: 'verification_failed' },
      { ok: 1, code: null },
      [],
    ]) {
      assert.deepEqual((await answer(bad)).out, noAnswer, JSON.stringify(bad))
    }
  })

  it('hold обязателен — TypeError; hold, который бросает, снимает процесс и пробрасывает ошибку; неверные параметры — TypeError', async () => {
    assert.throws(() => runCheckChild(regular.bytes, regularExpected(), {}), TypeError)
    assert.throws(() => runCheckChild(regular.bytes, regularExpected(), { hold: 'нет' }), TypeError)
    assert.throws(() => runCheckChild(regular.bytes, regularExpected(), { hold: () => {}, heapMb: 0 }), TypeError)
    assert.throws(() => runCheckChild(regular.bytes, regularExpected(), { hold: () => {}, timeoutMs: -5 }), TypeError)
    assert.throws(() => runCheckChild(regular.bytes, regularExpected(), { hold: () => {}, deadlineAt: 'завтра' }), TypeError)
    // Процесс снимается сразу после запуска: до записи pid он не доходит, поэтому снятие видно по промису close, который успел получить hold.
    let closed = null
    await assert.rejects(runCheckChild(regular.bytes, regularExpected(), {
      childFile: files.hang, timeoutMs: 60_000, hold: (p) => { closed = p; throw new Error('семафор освобождён') },
    }), /семафор освобождён/)
    const stopped = await Promise.race([closed.then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))])
    assert.equal(stopped, true, 'процесс снят, close наступил')
  })

  describe('сбой запуска процесса — итог crash, а не исключение (подставной fork)', () => {
    // Подставной процесс: EventEmitter с теми полями ChildProcess, которые читает запуск.
    const fakeChild = ({ pid, stderr = true, send = true } = {}) => {
      const c = new EventEmitter()
      c.pid = pid
      c.killed = false
      c.kill = () => { c.killed = true; setImmediate(() => c.emit('close', null, 'SIGKILL')); return true }
      if (stderr) c.stderr = new EventEmitter()
      if (send) c.send = (_m, cb) => cb?.()
      return c
    }
    const CRASH = { ok: false, code: 'verification_failed', mismatch: { kind: 'crash' } }
    const run = async (fork, opts = {}) => {
      const holds = []
      const out = await runCheckChild(regular.bytes, regularExpected(), { fork, hold: (p) => { holds.push(p) }, ...opts })
      return { out, holds }
    }

    it('fork бросает (нехватка памяти и т. п.) — crash без hold', async () => {
      const { out, holds } = await run(() => { throw new Error('spawn ENOMEM') })
      assert.deepEqual(out, CRASH)
      assert.equal(holds.length, 0)
    })

    it('fork вернул не процесс — crash без hold', async () => {
      for (const value of [undefined, null, {}, 'процесс']) {
        const { out, holds } = await run(() => value)
        assert.deepEqual(out, CRASH, String(value))
        assert.equal(holds.length, 0)
      }
    })

    it('EMFILE / ENFILE: объект без pid и stdio, ошибка приходит событием — crash без hold, службу ошибка не роняет', async () => {
      const child = fakeChild({ pid: undefined, stderr: false, send: false })
      const { out, holds } = await run(() => { process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' }))); return child })
      assert.deepEqual(out, CRASH)
      assert.equal(holds.length, 0)
      await new Promise((r) => setImmediate(r))
      assert.doesNotThrow(() => child.emit('error', new Error('позднее событие')), 'слушатель ошибки остался')
    })

    it('процесс есть, но без stderr или канала IPC — SIGKILL, crash, hold получает живой close', async () => {
      for (const opts of [{ pid: 4242, stderr: false }, { pid: 4242, send: false }]) {
        const child = fakeChild(opts)
        const { out, holds } = await run(() => child)
        assert.deepEqual(out, CRASH)
        assert.equal(child.killed, true)
        assert.equal(holds.length, 1)
        await Promise.race([holds[0], new Promise((_, reject) => setTimeout(() => reject(new Error('close не наступил')), 2000))])
      }
    })

    it('запуск идёт с потолком кучи, расширенной сериализацией и каналом IPC; ответ подставного процесса принимается, hold — после close', async () => {
      const calls = []
      const child = fakeChild({ pid: 4243 })
      const answer = { ok: true, code: null, ...OK_SUMMARY }
      child.send = (_m, cb) => { cb?.(); setImmediate(() => child.emit('message', answer)) }
      const { out, holds } = await run((...args) => { calls.push(args); return child }, { heapMb: 77, childFile: '/нет/файла.mjs' })
      assert.deepEqual(out, answer)
      assert.equal(child.killed, true, 'после ответа процесс снимается')
      assert.deepEqual(calls[0][0], '/нет/файла.mjs')
      assert.deepEqual(calls[0][2], { execArgv: ['--max-old-space-size=77'], serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
      await holds[0]
    })

    it('fork — только функция', () => {
      assert.throws(() => runCheckChild(regular.bytes, regularExpected(), { hold: () => {}, fork: 'нет' }), TypeError)
    })
  })

  it('ожидание из /content доходит в процесс без потерь (структурное клонирование IPC)', async () => {
    const exp = regularExpected()
    const res = await runOne({ childFile: files.echo }, regular.bytes, exp)
    assert.equal(res.out.details.kpRow, exp.rows.length)
    await res.holds[0]
  })
})
