// Хеш состояния в программе на ПК (clients/doc-sync/lib/hash.js): ТЗ, п. 4.7 и приложение А.
// Проверяем:
//   • все векторы tests/fixtures/doc-review/hash-vectors.json: jcs и хеш совпадают с записанными;
//   • клиент и эталонный модуль сервера дают одно и то же на каждом векторе (клиент сверяется с эталоном);
//   • функция из приложения А (вставлена текстом) даёт то же;
//   • значения вне JSON не принимаются молча; ETag индекса и его разбор.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jcs, stateHash, etagOf, etagHash } from '../../clients/doc-sync/lib/hash.js'
import * as server from '../../server/osp-api/src/lib/docReviewHash.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VECTORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'doc-review', 'hash-vectors.json'), 'utf8'))

// Эталон из приложения А ТЗ без изменений, кроме имён.
const refJcs = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(refJcs).join(',')}]`
  : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${refJcs(v[k])}`).join(',')}}`
const refStateHash = ({ hash, ...body }) => createHash('sha256').update(refJcs(body), 'utf8').digest('hex')

const withoutTopHash = (input) => {
  const rest = { ...input }
  delete rest.hash
  return rest
}

describe('Хеш состояния: общие векторы', () => {
  it('набор векторов не пуст', () => {
    assert.ok(VECTORS.length >= 15, `векторов: ${VECTORS.length}`)
  })

  for (const vector of VECTORS) {
    it(`вектор: ${vector.name}`, () => {
      assert.equal(jcs(withoutTopHash(vector.input)), vector.jcs)
      assert.equal(stateHash(vector.input), vector.hash)
      // Клиент и сервер считают одинаково.
      assert.equal(jcs(withoutTopHash(vector.input)), server.jcs(withoutTopHash(vector.input)))
      assert.equal(stateHash(vector.input), server.stateHash(vector.input))
      // Эталон из приложения А.
      assert.equal(refJcs(withoutTopHash(vector.input)), vector.jcs)
      assert.equal(refStateHash(vector.input), vector.hash)
    })
  }
})

describe('Хеш состояния: границы', () => {
  it('верхний hash не входит в расчёт, вложенный входит', () => {
    assert.equal(stateHash({ a: 1, hash: 'любой' }), stateHash({ a: 1 }))
    assert.notEqual(stateHash({ a: { hash: 'x' } }), stateHash({ a: {} }))
  })

  it('null и отсутствующее поле — разные хеши', () => {
    assert.notEqual(stateHash({ a: null }), stateHash({}))
  })

  it('значения вне JSON не принимаются молча', () => {
    for (const bad of [undefined, NaN, Infinity, 10n, () => 1, Symbol('x'), new Date(0), new Map()]) {
      assert.throws(() => jcs({ a: bad }), TypeError, String(typeof bad))
    }
    assert.throws(() => stateHash(null), TypeError)
    assert.throws(() => stateHash([]), TypeError)
  })

  it('ETag индекса — хеш тела в кавычках; etagHash разбирает и слабую форму', () => {
    const index = { schema: 1, requests: [], contracts: [] }
    const etag = etagOf(index)
    assert.equal(etag, `"${stateHash(index)}"`)
    assert.equal(etag, server.etagOf(index))
    assert.equal(etagHash(etag), stateHash(index))
    assert.equal(etagHash(`W/${etag}`), stateHash(index))
    assert.equal(etagHash('"abc"'), null)
    assert.equal(etagHash(null), null)
    assert.equal(etagHash(`${stateHash(index)}`), null)
  })
})
