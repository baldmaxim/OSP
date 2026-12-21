// Образцы книги ВОР EstiMat (integration/osp-tender/book-samples): целостность каталога и согласованность каждого набора.
// Образцы — точные копии ответов настоящего EstiMat (getVorBook и getVorContent одного снимка), правим их только заменой набора
// целиком; здесь — что сумма сходится, состав каталога равен манифесту, заголовки и якорь `_ESTIMAT` согласованы с `/content`.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import {
  BOOK_SAMPLES_DIR, BOOK_SAMPLE_NAMES, BOOK_REFUSAL_NAMES, BOOK_XLSX_TYPE, MANIFEST_NAME, README_NAME,
  bookSample, bookSamples, bookRefusals, bookSampleManifest, bookSampleFiles, checkBookSamples, readBookAnchor, contentRows,
  bookSampleFileNames, bookRefusalFileNames,
} from './lib/estimat-book-samples.mjs'

describe('Образцы книги EstiMat: каталог и манифест', () => {
  it('SHA256SUMS: суммы сходятся, состав каталога равен манифесту (без large и журналов прогона)', () => {
    const res = checkBookSamples()
    assert.deepEqual(res, { ok: true, missing: [], extra: [], mismatched: [] })
    const expected = [README_NAME,
      ...BOOK_SAMPLE_NAMES.flatMap(bookSampleFileNames),
      ...BOOK_REFUSAL_NAMES.flatMap(bookRefusalFileNames)].sort()
    assert.deepEqual(bookSampleManifest().map(([, name]) => name).sort(), expected)
    assert.deepEqual(bookSampleFiles(), expected)
    for (const name of bookSampleFiles()) assert.ok(!/^large\.|^run.*\.log$/.test(name), `${name} в git не кладём`)
  })

  it('манифест — как у sha256sum: имена относительные, по возрастанию, без самого манифеста', () => {
    const names = bookSampleManifest().map(([, name]) => name)
    assert.deepEqual(names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'порядок по байтам имени (LC_ALL=C sort)')
    assert.ok(!names.includes(MANIFEST_NAME))
    assert.ok(names.every((n) => !n.includes('/') && !path.isAbsolute(n)))
  })

  it('каталог образцов контракта samples/ не затронут (ровно 16 json — их проверяет контрактный тест)', () => {
    const samples = path.join(BOOK_SAMPLES_DIR, '..', 'samples')
    assert.equal(fs.readdirSync(samples).filter((f) => f.endsWith('.json')).length, 16)
  })
})

describe('Образцы книги EstiMat: набор — один снимок', () => {
  for (const name of BOOK_SAMPLE_NAMES) {
    it(`${name}: заголовки, токен и якорь согласованы с /content`, () => {
      const { bytes, headers, content } = bookSample(name)
      assert.equal(headers.status, 200)
      assert.equal(headers['content-type'], BOOK_XLSX_TYPE)
      assert.equal(headers['cache-control'], 'no-store')
      assert.match(headers['content-disposition'], /^attachment; filename="[^"]+"; filename\*=UTF-8''/)
      assert.match(headers['x-vor-content-token'], /^sha256:[0-9a-f]{64}$/)
      assert.equal(headers['x-vor-content-token'], content.data.contentToken, 'токен книги = токен снимка')
      assert.equal(bytes.subarray(0, 2).toString('latin1'), 'PK', 'xlsx — zip')

      // Целиком: с bookSheets xlsx отдаёт только имена листов, без признака скрытия (Workbook.Sheets[].Hidden).
      const book = XLSX.read(bytes, { type: 'buffer' })
      assert.deepEqual(book.SheetNames, ['Главный лист', 'КП', 'МАТЕРИАЛЫ', 'РАБОТЫ', 'ДАННЫЕ', '_ESTIMAT'])
      assert.deepEqual(book.Workbook.Sheets.map((s) => s.Hidden), [0, 0, 0, 0, 1, 2], '«ДАННЫЕ» hidden, «_ESTIMAT» veryHidden')

      const anchor = readBookAnchor(bytes)
      assert.equal(anchor.marker, 'ESTIMAT_VOR')
      assert.equal(anchor.version, 1)
      assert.equal(anchor.generation, 12)
      assert.deepEqual(anchor.header, ['row', 'kind', 'itemId', 'materialId'])
      assert.equal(anchor.vorId, content.data.vorId)
      assert.equal(anchor.revisionId, content.data.currentRevision?.id ?? '')

      // Строки якоря — те же id, что в /content (множество; порядок книги и /content может расходиться).
      const rows = contentRows(content)
      const want = rows.flatMap((r) => [`work|${r.id}|`, ...r.materials.map((m) => `material|${r.id}|${m.id}`)]).sort()
      assert.deepEqual(anchor.rows.map((r) => `${r.kind}|${r.itemId}|${r.materialId}`).sort(), want)
      const numbers = anchor.rows.map((r) => r.row)
      assert.ok(numbers.every(Number.isInteger) && numbers.every((n, i) => i === 0 || n > numbers[i - 1]), 'номера строк «КП» возрастают')
    })
  }

  // regular существует ради двух расхождений порядка: пересобранный образец, потерявший их, молча лишил бы силы тесты биекции
  // проверки книги (порядок работ и материалов сверять нельзя — сверяются множества).
  it('regular держит расхождения порядка: работы в якоре ≠ порядку rows /content, материалы первой работы с ≥ 2 материалами ≠ порядку materials[]', () => {
    const { bytes, content } = bookSample('regular')
    const anchor = readBookAnchor(bytes)
    const rows = contentRows(content)
    const anchorWorks = anchor.rows.filter((r) => r.kind === 'work').map((r) => r.itemId)
    const contentWorks = rows.map((r) => r.id)
    assert.deepEqual([...anchorWorks].sort(), [...contentWorks].sort(), 'те же работы')
    assert.notDeepEqual(anchorWorks, contentWorks, 'порядок работ в книге иной, чем в /content')
    const first = rows.find((r) => r.materials.length >= 2)
    assert.ok(first, 'в regular есть работа с двумя и более материалами')
    const anchored = anchor.rows.filter((r) => r.kind === 'material' && r.itemId === first.id).map((r) => r.materialId)
    const listed = first.materials.map((m) => m.id)
    assert.deepEqual([...anchored].sort(), [...listed].sort(), 'те же материалы')
    assert.notDeepEqual(anchored, listed, 'порядок материалов в книге иной, чем в /content')
  })

  it('bookSamples() отдаёт все наборы, bookSample() на неизвестное имя — ошибка', () => {
    assert.deepEqual(bookSamples().map((s) => s.name), BOOK_SAMPLE_NAMES)
    assert.throws(() => bookSample('large'), /нет набора/)
  })
})

describe('Образцы книги EstiMat: отказы /book', () => {
  it('статус в имени файла = статус в headers.json; тело — ошибка с кодом; Retry-After у 429 и 503', () => {
    const refusals = bookRefusals()
    assert.equal(refusals.length, 6)
    for (const r of refusals) {
      assert.equal(r.status, Number(/^refusal-(\d{3})-/.exec(r.name)[1]), r.name)
      assert.match(r.headers['content-type'], /^application\/json/)
      assert.equal(typeof r.body.error, 'string', r.name)
      assert.equal(typeof r.body.message, 'string', r.name)
    }
    const by = Object.fromEntries(refusals.map((r) => [r.name, r]))
    assert.equal(by['refusal-409-content_changed'].body.error, 'state_conflict')
    assert.equal(by['refusal-409-content_changed'].body.details.reason, 'content_changed')
    assert.match(by['refusal-409-content_changed'].body.details.contentToken, /^sha256:[0-9a-f]{64}$/)
    assert.equal(by['refusal-503-database_busy'].headers['retry-after'], '5')
    assert.equal(by['refusal-429-rate_limited'].headers['retry-after'], '1')
  })
})
