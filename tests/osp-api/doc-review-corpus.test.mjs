// Хеш корпуса документов заявки ДП/ДС (corpusHash): server/osp-api/src/lib/docReviewCorpus.js без базы. Проверяем:
//   • векторы tests/fixtures/doc-review/corpus-vectors.json: вход (файлы пакета заявки и записи цепочки) → каноническая запись корпуса
//     и corpusHash; хеш подтверждается независимым createHash от канонической записи, а не функцией модуля;
//   • раздел файла заявки по категории (как sectionOf программы на ПК) и порядок элементов: раздел, запись, id — по кодовым единицам;
//   • цепочка записей реестра registryChain: обрыв на записи вне охвата, петля, ссылка на себя, предел 64 — как MAX_CHAIN программы;
//   • size и sha256 со значением null входят в корпус как null; появление sha256 меняет хеш (решение Р8 от 22.12.2026);
//   • расчёт «как на ПК» (corpusFromPackages) по пакетам заявки и записей даёт тот же корпус, что сборка сервера.
// Векторы вымышленные. Пересобрать файл векторов можно только вместе с версией правила (поле schema корпуса).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  CORPUS_SCHEMA, MAX_CHAIN, corpusFromPackages, corpusHashOf, corpusOf, registryChain, sectionOf,
} from '../../server/osp-api/src/lib/docReviewCorpus.js'
import { jcs } from '../../server/osp-api/src/lib/docReviewHash.js'
import { sectionOf as clientSectionOf } from '../../clients/doc-sync/lib/layout.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VECTORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'doc-review', 'corpus-vectors.json'), 'utf8'))
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const u = (p, n) => `${p}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const file = (n, extra = {}) => ({ id: u('0000f11e', n), category: 'general', name: `Документ ${n}.docx`, size: 100, sha256: null, ...extra })

describe('хеш корпуса документов заявки (corpusHash)', () => {
  it('векторы: каноническая запись и corpusHash; хеш — независимым createHash', () => {
    assert.ok(VECTORS.length >= 5)
    for (const v of VECTORS) {
      const corpus = corpusOf(v.input)
      assert.equal(jcs(corpus), v.jcs, v.name)
      assert.equal(sha(v.jcs), v.corpusHash, `${v.name}: хеш вектора`)
      assert.equal(corpusHashOf(corpus), v.corpusHash, `${v.name}: хеш модуля`)
      assert.match(v.corpusHash, /^[0-9a-f]{64}$/)
    }
    assert.equal(new Set(VECTORS.map((v) => v.corpusHash)).size, VECTORS.length, 'у разных векторов разные хеши')
    assert.equal(VECTORS[0].jcs, '{"files":[],"schema":1}')
  })

  it('раздел по категории — как у программы на ПК; порядок — раздел, запись (null — пустая строка), id', () => {
    for (const category of ['doc_check_concept_agreement', 'doc_check_chat', 'general', null, 'other', '', undefined]) {
      assert.equal(sectionOf({ category }), clientSectionOf({ category }), String(category))
    }
    assert.deepEqual(['doc_check_concept_agreement', 'doc_check_chat', 'general', null].map((category) => sectionOf({ category })),
      ['concept', 'chat', 'uploads', 'uploads'])
    const corpus = corpusOf({
      requestFiles: [file(3), file(2, { category: 'doc_check_chat' }), file(1, { category: 'doc_check_concept_agreement' }), file(0)],
      records: [{ id: u('0000c0de', 2), files: [file(9), file(8)] }, { id: u('0000c0de', 1), files: [file(7)] }],
    })
    assert.equal(corpus.schema, CORPUS_SCHEMA)
    assert.deepEqual(corpus.files.map((f) => [f.section, f.recordId, f.id.slice(-2)]), [
      ['chat', null, '02'], ['concept', null, '01'],
      ['registry', u('0000c0de', 1), '07'], ['registry', u('0000c0de', 2), '08'], ['registry', u('0000c0de', 2), '09'],
      ['uploads', null, '00'], ['uploads', null, '03'],
    ])
    // Поля элемента — ровно шесть; лишние поля файла пакета в корпус не входят.
    for (const f of corpus.files) assert.deepEqual(Object.keys(f).sort(), ['id', 'name', 'recordId', 'section', 'sha256', 'size'])
    // Порядок входа на хеш не влияет.
    const shuffled = corpusOf({
      requestFiles: [file(0), file(1, { category: 'doc_check_concept_agreement' }), file(3), file(2, { category: 'doc_check_chat' })],
      records: [{ id: u('0000c0de', 1), files: [file(7)] }, { id: u('0000c0de', 2), files: [file(8), file(9)] }],
    })
    assert.equal(corpusHashOf(shuffled), corpusHashOf(corpus))
  })

  it('null у size и sha256 входит как null; появление sha256, смена размера, имени и раздела меняют хеш, описание файла — нет', () => {
    const base = corpusOf({ requestFiles: [file(1, { size: null })] })
    assert.deepEqual(base.files[0], { section: 'uploads', recordId: null, id: file(1).id, name: 'Документ 1.docx', size: null, sha256: null })
    const h = corpusHashOf(base)
    const variant = (extra) => corpusHashOf(corpusOf({ requestFiles: [file(1, { size: null, ...extra })] }))
    assert.notEqual(variant({ sha256: 'a'.repeat(64) }), h, 'появился sha256 (Р8)')
    assert.notEqual(variant({ size: 0 }), h, 'размер 0 — не то же, что null')
    assert.notEqual(variant({ name: 'Документ 1 (2).docx' }), h, 'переименование')
    assert.notEqual(variant({ category: 'doc_check_concept_agreement' }), h, 'перенос в другой раздел')
    assert.equal(variant({ category: 'other' }), h, 'смена категории внутри «прочих»')
    assert.equal(variant({ note: 'описание', mime: 'text/plain', uploadedAt: '2026-01-01T00:00:00.000Z' }), h, 'описание, тип и время загрузки')
    // Тот же файл в записи реестра — другой элемент (раздел и запись), другой хеш.
    assert.notEqual(corpusHashOf(corpusOf({ records: [{ id: u('0000c0de', 1), files: [file(1, { size: null })] }] })), h)
  })

  it('registryChain: от записи до основного договора; обрыв вне охвата, на петле, на ссылке на себя и на 64-й записи', () => {
    const byId = (pairs) => new Map(pairs.map(([id, parentId]) => [id, { parentId }]))
    assert.deepEqual(registryChain('d', byId([['d', 'p'], ['p', null], ['x', 'p']])), ['d', 'p'], 'соседняя ДС x — вне цепочки')
    assert.deepEqual(registryChain('d', byId([['d', 'q']])), ['d'], 'родитель вне охвата обрывает цепочку')
    assert.deepEqual(registryChain('a', byId([['a', 'b'], ['b', 'a']])), ['a', 'b'], 'петля')
    assert.deepEqual(registryChain('a', byId([['a', 'a']])), ['a'], 'ссылка на себя')
    assert.deepEqual(registryChain(null, byId([['a', null]])), [], 'у заявки нет записи')
    assert.deepEqual(registryChain('z', byId([['a', null]])), [], 'запись заявки вне охвата')
    const long = Array.from({ length: 70 }, (_, i) => [`r${i}`, i === 69 ? null : `r${i + 1}`])
    const chain = registryChain('r0', byId(long))
    assert.equal(MAX_CHAIN, 64)
    assert.equal(chain.length, 64)
    assert.deepEqual(chain.slice(0, 2), ['r0', 'r1'])
  })

  it('расчёт «как на ПК» по пакетам: цепочка по contract.parentId, запись без пакета обрывает её', () => {
    const P = u('0000c0de', 0xa)
    const D = u('0000c0de', 0xb)
    const Q = u('0000c0de', 0xc)
    const packages = new Map([
      [D, { contract: { id: D, parentId: P }, files: [file(21)] }],
      [P, { contract: { id: P, parentId: Q }, files: [file(20)] }], // Q — вне охвата: пакета нет
    ])
    const request = { request: { contractId: D }, files: [file(10, { category: 'doc_check_chat' })] }
    const pc = corpusFromPackages(request, (id) => packages.get(id))
    assert.deepEqual(pc, corpusOf({ requestFiles: request.files, records: [{ id: D, files: [file(21)] }, { id: P, files: [file(20)] }] }))
    assert.equal(corpusHashOf(corpusFromPackages({ request: { contractId: null }, files: [] }, () => null)), VECTORS[0].corpusHash)
    // Петля в пакетах: каждая запись — один раз.
    packages.set(P, { contract: { id: P, parentId: D }, files: [file(20)] })
    assert.equal(corpusFromPackages(request, (id) => packages.get(id)).files.filter((f) => f.section === 'registry').length, 2)
  })
})
