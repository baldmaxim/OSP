// Отпечаток версии документов заявки: копия правила в программе на ПК даёт то же значение, что эталон сервера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { corpusFromPackages, corpusHashOf } from '../../clients/doc-sync/lib/corpus.js'
import * as server from '../../server/osp-api/src/lib/docReviewCorpus.js'
import { makeContract, makeFile, makeRequest, uuid } from './lib/fake-api.mjs'

// Обе стороны на одних пакетах: сервер читает пакеты записей синхронно, программа — из буфера.
async function both(requestPackage, contracts) {
  const byId = new Map(contracts.map((c) => [c.contract.id, c]))
  const ours = await corpusFromPackages(requestPackage, async (id) => byId.get(id) ?? null)
  const theirs = server.corpusFromPackages(requestPackage, (id) => byId.get(id))
  assert.deepEqual(ours, theirs)
  assert.equal(corpusHashOf(ours), server.corpusHashOf(theirs))
  return ours
}

const files = (from, count, extra = {}) => Array.from({ length: count }, (_, i) => makeFile({ n: from + i, ...extra }))

describe('corpusHash: копия на ПК совпадает с сервером', () => {
  it('разделы, цепочка записей реестра, пустые sha256 и size, имена на кириллице', async () => {
    const main = makeContract({ n: 1, files: files(10, 2, { name: 'Договор №1 «Ёлка».docx' }), type: 'main' })
    const ds = makeContract({ n: 2, parentId: main.contract.id, files: [{ ...makeFile({ n: 20, name: 'ДС 1.pdf' }), sha256: null, size: null }] })
    const own = makeContract({ n: 3, parentId: ds.contract.id, files: files(30, 2) })
    const stranger = makeContract({ n: 4, parentId: main.contract.id, files: files(40, 1) })
    const request = makeRequest({
      n: 1, contractId: own.contract.id,
      files: [
        makeFile({ n: 5, id: uuid(0x3999), category: 'doc_check_chat', name: 'Вложение из обсуждения.txt' }),
        makeFile({ n: 6, category: 'doc_check_concept_agreement', name: 'Концепция.docx' }),
        makeFile({ n: 7, name: 'я.docx' }), makeFile({ n: 8, name: 'А.docx' }),
      ],
    })
    const corpus = await both(request, [own, ds, main, stranger])
    assert.deepEqual([...new Set(corpus.files.map((f) => f.section))], ['chat', 'concept', 'registry', 'uploads'])
    assert.equal(corpus.files.filter((f) => f.section === 'registry').length, 5, 'запись вне цепочки не входит')
  })

  it('петля parentId, отсутствующий родитель, длинная цепочка, заявка без записи реестра', async () => {
    const a = makeContract({ n: 1, parentId: uuid(0x2002), files: files(10, 1) })
    const b = makeContract({ n: 2, parentId: uuid(0x2001), files: files(20, 1) })
    assert.equal((await both(makeRequest({ n: 1, contractId: a.contract.id }), [a, b])).files.length, 2)

    const orphan = makeContract({ n: 3, parentId: uuid(0x2999), files: files(30, 1) })
    assert.equal((await both(makeRequest({ n: 2, contractId: orphan.contract.id }), [orphan])).files.length, 1)

    const long = Array.from({ length: 70 }, (_, i) => makeContract({ n: 100 + i, parentId: i < 69 ? uuid(0x2000 + 101 + i) : null, files: files(1000 + i, 1) }))
    assert.equal((await both(makeRequest({ n: 3, contractId: long[0].contract.id }), long)).files.length, server.MAX_CHAIN)

    assert.equal((await both(makeRequest({ n: 4, files: files(50, 2) }), [])).files.length, 2)
  })
})
