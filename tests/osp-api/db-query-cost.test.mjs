// Время проверок колонок на адресах с большим числом связей и параметров. Процесс API один, разбор синхронный: пока он идёт, стоят все
// запросы. Прежний разбор перебирал все параметры и все связи заново на каждую связь с ограничением колонок — на этих адресах 4 с (8 КБ)
// и 35 с (16 КБ) на один decideSections; теперь — миллисекунды. Порог взят с запасом на загруженную машину.
// Шлюз такие адреса отсекает ещё раньше (MAX_QUERY_PARAMS, MAX_SELECT_RELATIONS), поэтому проверки зовутся напрямую.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { describe, it } from 'node:test'

import { guardQuery, loadProtectedColumns } from '../../server/osp-api/src/lib/dbProtectedColumns.js'
import { decideSections, loadSectionMap } from '../../server/osp-api/src/lib/dbSections.js'

const LIMIT_MS = 2000
const map = loadSectionMap()
const columns = loadProtectedColumns()
// Сотрудник только с «Отчётами»: тендеры читает целиком, контрагентов — четырьмя колонками.
const EMPLOYEE = { admin: false, employee: true, role: 'engineer', roleLabel: '', can: (section) => section === 'reports' }
// Служебный ключ «Тендеры»: у object_staff — перечень колонок.
const KEY = { apiKey: true, can: (section) => section === 'tenders', referenceTables: new Set(['objects']) }

// «select=связь,связь,…,id&условие&условие&…&id=eq.1» длиной около bytes: половина — связи, половина — параметры.
function address(bytes, embed, param) {
  const links = Math.floor(bytes / 2 / (embed.length + 1))
  const select = `${`${embed},`.repeat(links)}id`
  const count = Math.floor((bytes - select.length - 20) / (param.length + 1))
  return { links, rawQuery: `select=${select}&${`${param}&`.repeat(count)}id=eq.1` }
}

function timed(label, fn) {
  const start = performance.now()
  const result = fn()
  const ms = performance.now() - start
  assert.ok(ms < LIMIT_MS, `${label}: ${Math.round(ms)} мс (предел ${LIMIT_MS})`)
  return result
}

const decide = (rights, table, rawQuery) => {
  const params = new URLSearchParams(rawQuery)
  return decideSections(map, rights, {
    kind: 'table', name: table, method: 'GET', actions: ['select'], select: params.get('select'), params,
    modes: { write: 'enforce', readReference: 'enforce' },
  })
}

describe('проверки колонок: время на большом числе связей и параметров', () => {
  for (const bytes of [8000, 16000]) {
    for (const [what, rights, table, embed, param] of [
      ['условия по связи', EMPLOYEE, 'tenders', 'a:counterparties(id)', 'a.id=eq.1'],
      ['order по связи', EMPLOYEE, 'tenders', 'a:counterparties(id)', 'order=a(id)'],
      ['ключ «Тендеры»', KEY, 'objects', 'a:object_staff(id)', 'a.id=eq.1'],
    ]) {
      it(`${what}, ${bytes} байт`, () => {
        const { rawQuery } = address(bytes, embed, param)
        // Адрес разрешённый: проверка обходит все связи, а не останавливается на первом отказе.
        assert.deepEqual(timed('разделы', () => decide(rights, table, rawQuery)).denied, [])
        const relations = new Set(['tenders', 'objects', 'counterparties', 'object_staff'])
        const guarded = timed('защищённые колонки', () => guardQuery(columns, { kind: 'table', name: table, method: 'GET', rawQuery, relations }))
        assert.equal(guarded.denied ?? guarded.error, undefined)
      })
    }

    it(`отказы те же: закрытая колонка в условии каждой связи, ${bytes} байт`, () => {
      const { links, rawQuery } = address(bytes, 'a:counterparties(id)', 'a.inn=eq.1')
      const { denied } = timed('разделы', () => decide(EMPLOYEE, 'tenders', rawQuery))
      assert.equal(denied.length, links)
      assert.match(denied[0].what, /условие по колонке inn/)
    })
  }
})
