// Строгий разбор адреса шлюзом (server/osp-api/src/lib/postgrestSyntax.js, addressProblem). PostgREST 16.7 разбирает параметр без требования конца
// строки: «select=,id» он читает пустым списком и делает «SELECT *», у or / and и ключа фильтра отбрасывает остаток. Шлюз принимает только то, что
// разбирается целиком. Второе требование — настоящие запросы портала и примеры из описаний API этот разбор проходят.
// Сверка с настоящим PostgREST — tests/db/protected-columns-postgrest.test.mjs.
import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { asSent, collectPortalQueries, docSelects } from './lib/portal-selects.mjs'
import { columnNames, logicFields, selectSyntax } from '../../server/osp-api/src/lib/postgrestSyntax.js'
import { GOOD } from './lib/protected-columns-cases.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const skip = fs.existsSync(path.join(ROOT, 'server', 'osp-api', 'node_modules', 'jose')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const noEspree = fs.existsSync(path.join(ROOT, 'node_modules', 'espree')) ? false : 'нет зависимостей: npm install'

describe('select: разбирается целиком или отказ', () => {
  it('пустой элемент, непонятное начало, остаток после разбора, незакрытые кавычки и скобки — отказ', () => {
    for (const text of [
      // Пустой элемент: в начале, середине, конце, после «(» и перед «)».
      ',id', ',', 'id,,name', 'id,', 'w:counterparties(,id)', 'counterparties(id,)', 'counterparties(id,,name)', 'a(b(,c))',
      // Первый элемент, который PostgREST не разбирает: список пуст — «SELECT *».
      '$,id', '(,id', ':x,id', '.,id', '-id', '!id', '%,id', '...x', '...(id)', '"', '"id', '"id",name', '\n', '\nid', '\u00a0id', '\u200bid', '\ufeffid',
      '*::text', '* ,id', '\u{31350}',
      // Остаток после разобранного и то, что PostgREST отклоняет сам.
      'id)', 'id)x', 'rel(id)x', 'rel(id) ', 'rel(id', 'rel(', 'rel( )', 'rel( ,id)', 'id(', 'id\n', 'id\nname', 'x:*', 'id:', 'id::', 'count(id)',
      'col->', 'a.sum', 'a.foo()', 'my col', 'rel!a!b!c(id)', 'col-', ' ', 'id,name%', 'a:b:c', 'rel->x(id)',
    ]) assert.throws(() => selectSyntax(text), undefined, JSON.stringify(text))
  })

  it('обычные записи проходят: перечень, «*», связи с псевдонимом, подсказкой и разворотом, приведение, json-путь, агрегат', () => {
    for (const text of [
      '', '*', 'id', 'id,name', ' id , name ', '*, objects(name)', 'id, num:contract_number', 'winner:counterparties!winner_counterparty_id!inner(id, name)',
      '...counterparties(*)', '...counterparties!inner(name)', 'tender_winners(counterparties(id,name))', 'rel()', 'a(b()),c', 'count()', 'c:count()',
      'amount::text', 'amount::double precision', 'data->a->>b', 'col->0', 'x:col->>k::int', 'data->>Ключ', 'amount.sum()', 'amount.max()::int',
      'alias: name', 'Название:name', 'rel!hint(*)', 'rel !hint (id)',
    ]) assert.doesNotThrow(() => selectSyntax(text), JSON.stringify(text))
  })

  it('columns, on_conflict и or / and — тоже целиком', () => {
    for (const text of ['name,inn', '"name","inn"', 'tender_id, material_key', 'id']) assert.doesNotThrow(() => columnNames(text), text)
    for (const text of ['', ',name', 'name,', 'name)x', 'id)x,name', 'a.b', '"name']) assert.throws(() => columnNames(text), undefined, text)
    for (const text of ['or(a.eq.1,b.is.null)', 'and(a.in.(1,2),or(b.eq.x,c.not.is.null))', 'not.or(a.eq.1) ']) assert.doesNotThrow(() => logicFields(text), text)
    for (const text of ['or(a.eq.1),b.eq.2', 'and(a.eq.x(y),b.eq.5)', 'or(a.eq.1)x', 'and()', 'or(a.eq.1,)']) assert.throws(() => logicFields(text), undefined, text)
  })
})

describe('строгий разбор не отказывает порталу и примерам из описаний', () => {
  let addressProblem
  let portal
  before(async () => {
    if (!skip) ({ addressProblem } = await import('../../server/osp-api/src/routes/dbGateway.js'))
    if (!noEspree) portal = collectPortalQueries(ROOT)
  })

  it('все select, перечни колонок и onConflict из src/ — так, как их отправляет postgrest-js', { skip: noEspree }, (t) => {
    const failed = []
    for (const [text, at] of [...portal.select, ...portal.lists]) {
      try { selectSyntax(asSent(text)) } catch { failed.push(`${at}: ${asSent(text)}`) }
    }
    for (const [text, at] of portal.onConflict) {
      try { columnNames(text) } catch { failed.push(`${at}: on_conflict ${text}`) }
    }
    t.diagnostic(`select ${portal.select.size}, перечней ${portal.lists.size}, onConflict ${portal.onConflict.size}; вызовов select() с вычисляемым на ходу доводом ${portal.unresolved.length}`)
    assert.deepEqual(failed, [])
    // Разбор исходников не должен молча перестать что-либо находить.
    assert.ok(portal.select.size >= 200 && portal.lists.size >= 200 && portal.onConflict.size >= 5, `${portal.select.size} ${portal.lists.size} ${portal.onConflict.size}`)
    assert.ok([...portal.select.keys()].some((s) => s.includes('\n')), 'многострочные шаблоны среди них есть')
  })

  it('до предела числа связей запросам интерфейса далеко', { skip: skip || noEspree }, async () => {
    const { MAX_SELECT_RELATIONS } = await import('../../server/osp-api/src/routes/dbGateway.js')
    const most = Math.max(...[...portal.select.keys()].map((text) => asSent(text).split('(').length - 1))
    assert.ok(most >= 5 && most * 5 <= MAX_SELECT_RELATIONS, `связей в самом большом select — ${most}`)
  })

  it('примеры docs/TENDERS_API*.md, docs/DC_REQUESTS_API.md и запросы интерфейса из проверки колонок проходят разбор адреса', { skip }, () => {
    for (const file of ['TENDERS_API.md', 'TENDERS_API_AGENT.md', 'DC_REQUESTS_API.md']) {
      const text = fs.readFileSync(path.join(ROOT, 'docs', file), 'utf8')
      const selects = docSelects(text)
      assert.ok(selects.length >= 3, `${file}: ${selects.length}`)
      for (const select of selects) assert.equal(addressProblem(`select=${encodeURIComponent(select)}`), null, `${file}: ${select}`)
      for (const [, address] of text.matchAll(/\/api\/db\/[a-z_]+\?([^\s`|"]+)/g)) {
        if (address.includes('<') || address.includes('…')) continue
        assert.equal(addressProblem(address), null, `${file}: ${address}`)
      }
    }
    for (const { query } of GOOD) assert.equal(addressProblem(query), null, query)
  })
})
