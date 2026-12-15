// Хеш состояния пакетов API выгрузки заявок ДП/ДС (ТЗ, п. 4.7 и приложение А): модуль
// server/osp-api/src/lib/docReviewHash.js и общий набор векторов tests/fixtures/doc-review/hash-vectors.json.
// Проверяем обещанное:
//   • для каждого вектора jcs(вход без верхнего hash) и stateHash совпадают с записанными в наборе, а пара
//     «jcs → hash» подтверждается независимым createHash;
//   • эталонная функция из приложения А (вставлена текстом) даёт те же jcs и хеши, что модуль, на всех векторах;
//   • ручные эталоны (пример RFC 8785, управляющие символы, порядок ключей по кодовым единицам UTF-16, запись чисел)
//     лежат в самом тесте и не берутся у проверяемой функции;
//   • верхний hash в расчёт не входит, вложенный входит; null и отсутствующее поле — разные хеши; порядок ключей хеш не меняет;
//   • значения вне JSON функция не принимает молча: undefined, NaN, Date и т. п. дали бы клиенту другой JSON;
//   • ETag индекса — хеш тела в кавычках.
// Тот же набор векторов проходит программа выгрузки на ПК. Зависимости и база не нужны.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jcs, stateHash, etagOf } from '../../server/osp-api/src/lib/docReviewHash.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VECTORS_FILE = path.join(ROOT, 'tests', 'fixtures', 'doc-review', 'hash-vectors.json')
const VECTORS_TEXT = fs.readFileSync(VECTORS_FILE, 'utf8')
const VECTORS = JSON.parse(VECTORS_TEXT)

// Эталонная функция из приложения А ТЗ — текст без изменений, кроме имён (jcs → refJcs, stateHash → refStateHash).
const refJcs = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(refJcs).join(',')}]`
  : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${refJcs(v[k])}`).join(',')}}`

const refStateHash = ({ hash, ...body }) => createHash('sha256').update(refJcs(body), 'utf8').digest('hex')

const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
// Вход вектора без верхнего hash.
const withoutTopHash = (input) => {
  const rest = { ...input }
  delete rest.hash
  return rest
}
// В ручных эталонах знак § стоит вместо обратной косой: так записанное не зависит от разбора escape-последовательностей.
const BS = String.fromCharCode(92)
const b = (text) => text.split('§').join(BS)
const find = (prefix) => {
  const found = VECTORS.filter((v) => v.name.startsWith(prefix))
  assert.equal(found.length, 1, `вектор «${prefix}» должен быть ровно один, найдено: ${found.length}`)
  return found[0]
}
const HEX64 = /^[0-9a-f]{64}$/

describe('Набор векторов хеша', () => {
  it('в наборе не меньше 15 векторов, у каждого имя, вход-объект, jcs и 64 знака хеша; имена не повторяются', () => {
    assert.ok(Array.isArray(VECTORS))
    assert.ok(VECTORS.length >= 15, `векторов: ${VECTORS.length}`)
    for (const v of VECTORS) {
      assert.deepEqual(Object.keys(v).sort(), ['hash', 'input', 'jcs', 'name'], v.name)
      assert.equal(typeof v.name, 'string')
      assert.ok(v.name.length > 0)
      assert.equal(typeof v.jcs, 'string')
      assert.match(v.hash, HEX64, v.name)
      assert.ok(v.input !== null && typeof v.input === 'object' && !Array.isArray(v.input), `вход — объект: ${v.name}`)
    }
    assert.equal(new Set(VECTORS.map((v) => v.name)).size, VECTORS.length)
  })

  it('файл набора — UTF-8 без BOM, невидимые символы записаны escape-последовательностями', () => {
    assert.notEqual(VECTORS_TEXT.charCodeAt(0), 0xfeff)
    const hidden = [[0x7f, 0xa0], [0x2028, 0x2029], [0xfeff, 0xfeff]]
    for (const [from, to] of hidden) {
      for (let code = from; code <= to; code += 1) {
        assert.ok(!VECTORS_TEXT.includes(String.fromCharCode(code)), `в файле необработанный символ U+${code.toString(16)}`)
      }
    }
    for (let code = 0; code < 32; code += 1) {
      if (code === 10) continue
      assert.ok(!VECTORS_TEXT.includes(String.fromCharCode(code)), `в файле управляющий символ ${code}`)
    }
  })

  for (const v of VECTORS) {
    it(`вектор: ${v.name}`, () => {
      const body = withoutTopHash(v.input)
      assert.equal(jcs(body), v.jcs, 'jcs')
      assert.equal(stateHash(v.input), v.hash, 'stateHash')
      assert.equal(sha256Hex(v.jcs), v.hash, 'независимый SHA-256 от записанного jcs')
    })
  }

  it('эталонная функция приложения А даёт те же jcs и хеши, что модуль, на всех векторах', () => {
    for (const v of VECTORS) {
      assert.equal(refJcs(withoutTopHash(v.input)), jcs(withoutTopHash(v.input)), `jcs: ${v.name}`)
      assert.equal(refStateHash(v.input), stateHash(v.input), `hash: ${v.name}`)
      assert.equal(refStateHash(v.input), v.hash, `hash набора: ${v.name}`)
    }
  })

  it('одинаковый jcs — одинаковый хеш, разный jcs — разный хеш', () => {
    const byJcs = new Map()
    for (const v of VECTORS) {
      if (byJcs.has(v.jcs)) assert.equal(byJcs.get(v.jcs), v.hash, v.name)
      else byJcs.set(v.jcs, v.hash)
    }
    assert.equal(new Set(byJcs.values()).size, byJcs.size)
  })

  it('в пакетах заявки и записи реестра hash — собственный хеш пакета', () => {
    const sealed = VECTORS.filter((v) => v.name.startsWith('Пакет '))
    assert.equal(sealed.length, 3)
    for (const v of sealed) assert.equal(v.input.hash, v.hash, v.name)
  })

  it('индекс: hash элементов — хеши пакетов набора; верхнего hash у индекса нет; ETag — хеш тела в кавычках', () => {
    const index = find('Индекс (ТЗ, п. 4.2)')
    assert.ok(!('hash' in index.input))
    const requests = VECTORS.filter((v) => v.name.startsWith('Пакет заявки'))
    const contracts = VECTORS.filter((v) => v.name.startsWith('Пакет записи реестра'))
    assert.ok(requests.length > 0 && contracts.length > 0)
    for (const v of requests) {
      assert.equal(index.input.requests.find((r) => r.id === v.input.request.id)?.hash, v.hash, v.name)
    }
    for (const v of contracts) {
      assert.equal(index.input.contracts.find((c) => c.id === v.input.contract.id)?.hash, v.hash, v.name)
    }
    assert.equal(etagOf(index.input), `"${index.hash}"`)
  })
})

describe('Ручные эталоны, записанные по RFC 8785', () => {
  const cases = [
    ['Пример RFC 8785, раздел 3.2.2', b(`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$§u000f§nA'B§"§§§§§"/"}`)],
    ['Управляющие символы', b('{"c":"§u0000§u0001§u0002§u0003§u0004§u0005§u0006§u0007§b§t§n§u000b§f§r§u000e§u000f§u0010§u0011§u0012§u0013§u0014§u0015§u0016§u0017§u0018§u0019§u001a§u001b§u001c§u001d§u001e§u001f"}')],
    ['Порядок ключей: суррогатная пара', `{"${String.fromCodePoint(0x1f600)}":1,"${String.fromCharCode(0xff61)}":2}`],
    ['Порядок ключей, вариант А', '{"10":"k10","2":"k2","B":"kB","a":"ka","Я":"kЯ","б":"kб","я":"kя","ё":"kё"}'],
    ['Порядок ключей, вариант Б', '{"10":"k10","2":"k2","B":"kB","a":"ka","Я":"kЯ","б":"kб","я":"kя","ё":"kё"}'],
    ['Дробные числа', '{"a":0.1,"b":4.5,"c":333333333.3333333,"d":1,"e":150,"f":0.002,"g":0.30000000000000004}'],
    ['Порядки величины', '{"a":100000000000000000000,"b":1e+21,"c":0.000001,"d":1e-7,"e":1e+30,"f":1e-27}'],
    ['Минус ноль', '{"a":0,"b":0}'],
    ['Большие целые', '{"m":1000000000000,"max":9007199254740991,"min":-9007199254740991}'],
    ['Экранирование: кавычка', b('{"s":"a§"b§§c/d"}')],
    ['Экранирование в ключах', b('{"a§"b":1,"c§§d":2,"e§nf":3}')],
    ['Пустой объект', '{}'],
    ['Вложенность', '{"a":[{"a":{},"b":[{"c":1},{"c":[]}]}],"z":[[],[[]],{}]}'],
  ]
  for (const [prefix, expected] of cases) {
    it(`${prefix}: записанный в тесте jcs совпадает с набором и с функцией, хеш — SHA-256 от него`, () => {
      const v = find(prefix)
      assert.equal(v.jcs, expected, 'jcs в наборе')
      assert.equal(jcs(withoutTopHash(v.input)), expected, 'jcs модуля')
      assert.equal(v.hash, sha256Hex(expected), 'hash в наборе')
      assert.equal(stateHash(v.input), sha256Hex(expected), 'hash модуля')
    })
  }

  it('простые значения: jcs примитивов и массивов без обёртки', () => {
    assert.equal(jcs(null), 'null')
    assert.equal(jcs(true), 'true')
    assert.equal(jcs('a"b'), b('"a§"b"'))
    assert.equal(jcs([1, 'x', null, []]), '[1,"x",null,[]]')
    assert.equal(jcs(1e21), '1e+21')
    assert.equal(jcs(-0), '0')
    assert.equal(jcs(String.fromCharCode(0x2028)), `"${String.fromCharCode(0x2028)}"`)
    assert.equal(jcs(String.fromCharCode(0x1f)), b('"§u001f"'))
  })
})

describe('Правила хеша состояния', () => {
  it('порядок ключей хеш не меняет', () => {
    const a = find('Порядок ключей, вариант А')
    const bb = find('Порядок ключей, вариант Б')
    assert.notDeepEqual(Object.keys(a.input), Object.keys(bb.input), 'в наборе порядок ключей действительно разный')
    assert.equal(a.hash, bb.hash)
    assert.equal(stateHash(a.input), stateHash(bb.input))
    assert.equal(stateHash({ b: { y: 1, x: 2 }, a: [{ q: 1, p: 2 }] }), stateHash({ a: [{ p: 2, q: 1 }], b: { x: 2, y: 1 } }))
  })

  it('порядок элементов массива хеш меняет', () => {
    assert.notEqual(stateHash({ a: [1, 2] }), stateHash({ a: [2, 1] }))
  })

  it('null и отсутствующее поле — разные хеши; пустой массив — третий', () => {
    const withNull = find('Поле со значением null')
    const missing = find('Поле отсутствует')
    const emptyList = find('Пустой массив вместо отсутствующего поля')
    assert.equal(new Set([withNull.hash, missing.hash, emptyList.hash]).size, 3)
    assert.notEqual(stateHash({ a: 1, b: null }), stateHash({ a: 1 }))
    assert.notEqual(stateHash({ a: 1, b: null }), stateHash({ a: 1, b: [] }))
    assert.notEqual(stateHash({ a: 1, b: '' }), stateHash({ a: 1, b: null }))
  })

  it('строка и число — разные значения', () => {
    assert.notEqual(stateHash({ a: '1' }), stateHash({ a: 1 }))
    assert.notEqual(stateHash({ a: 'true' }), stateHash({ a: true }))
  })

  it('верхний hash в расчёт не входит, каким бы он ни был', () => {
    const plain = stateHash({ a: 1 })
    for (const junk of ['мусор', '', null, 0, { x: 1 }, [1], plain]) {
      assert.equal(stateHash({ hash: junk, a: 1 }), plain, JSON.stringify(junk))
    }
    assert.equal(find('Верхний hash не входит').hash, find('Поле отсутствует').hash)
    assert.equal(find('Верхний hash любого вида').hash, find('Поле отсутствует').hash)
  })

  it('вложенный hash в расчёт входит', () => {
    assert.notEqual(stateHash({ a: { hash: 'x' } }), stateHash({ a: {} }))
    assert.notEqual(stateHash({ a: { hash: 'x' } }), stateHash({ a: { hash: 'y' } }))
    assert.notEqual(stateHash({ list: [{ id: 'a', hash: 'x' }] }), stateHash({ list: [{ id: 'a' }] }))
    assert.equal(find('Вложенный hash входит').jcs, '{"a":{"hash":"x"}}')
  })

  it('stateHash не меняет переданный объект', () => {
    const body = { hash: 'старый', a: [{ b: 1 }] }
    const copy = structuredClone(body)
    stateHash(body)
    assert.deepEqual(body, copy)
  })

  it('объект без прототипа допустим, как и разобранный из JSON', () => {
    const bare = Object.create(null)
    bare.b = 2
    bare.a = 1
    assert.equal(jcs(bare), '{"a":1,"b":2}')
    assert.equal(stateHash(bare), stateHash(JSON.parse('{"a":1,"b":2}')))
  })

  it('заново разобранный из JSON пакет даёт тот же хеш', () => {
    for (const v of VECTORS) {
      const again = JSON.parse(JSON.stringify(v.input))
      assert.equal(stateHash(again), v.hash, v.name)
    }
  })

  it('значения вне JSON функция не принимает: иначе клиент насчитал бы другой хеш', () => {
    const bad = [
      ['undefined', undefined],
      ['undefined в поле', { a: undefined }],
      ['undefined в массиве', [1, undefined]],
      ['пропуск в массиве', [1, , 2]], // eslint-disable-line no-sparse-arrays
      ['NaN', { a: Number.NaN }],
      ['бесконечность', { a: Number.POSITIVE_INFINITY }],
      ['минус бесконечность', [Number.NEGATIVE_INFINITY]],
      ['функция', { a: () => 1 }],
      ['символ', { a: Symbol('x') }],
      ['BigInt', { a: 10n }],
      ['Date', { a: new Date(0) }],
      ['Map', { a: new Map() }],
      ['экземпляр класса', { a: new (class Point { constructor() { this.x = 1 } })() }],
    ]
    for (const [label, value] of bad) {
      assert.throws(() => jcs(value), TypeError, label)
    }
  })

  it('хеш считается только от объекта пакета', () => {
    for (const value of [null, undefined, [], [{ hash: 'x' }], 'строка', 1, true, new Date(0)]) {
      assert.throws(() => stateHash(value), TypeError, String(value))
    }
  })
})

describe('ETag индекса', () => {
  const index = { schema: 1, requests: [{ id: 'a', number: 1, hash: 'h1' }], contracts: [] }

  it('хеш тела в кавычках', () => {
    const etag = etagOf(index)
    assert.match(etag, /^"[0-9a-f]{64}"$/)
    assert.equal(etag, `"${stateHash(index)}"`)
    assert.equal(etag, `"${refStateHash(index)}"`)
  })

  it('не зависит от порядка ключей и меняется вместе с телом', () => {
    const shuffled = { contracts: [], requests: [{ hash: 'h1', number: 1, id: 'a' }], schema: 1 }
    assert.equal(etagOf(shuffled), etagOf(index))
    assert.notEqual(etagOf({ ...index, requests: [{ id: 'a', number: 1, hash: 'h2' }] }), etagOf(index))
    assert.notEqual(etagOf({ ...index, requests: [] }), etagOf(index))
  })

  it('пустой индекс тоже получает ETag', () => {
    assert.equal(etagOf(find('Пустой индекс').input), `"${find('Пустой индекс').hash}"`)
  })
})
