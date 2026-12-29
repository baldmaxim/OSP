// Раздел «Договоры» кабинета подрядчика против настоящих функций ПСДЦ: строки psdc_get / psdc_get_rows / psdc_compare и
// договоры из таблицы проходят buildContracts → buildPart → derive, суммы и НДС должны совпасть с базой до копейки.
//
//   node --test tests/psdc/contractor-pdc.test.mjs
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setupDatabase, pgAvailable } from './lib/pg.mjs'
import { createUser, createDocument, section, process as work, stage, rpc, q } from './lib/fixtures.mjs'
import { buildContracts, derive, totalsOf } from '../../src/pages/contractor-contracts/model/contracts.js'
import { buildPart } from '../../src/pages/contractor-contracts/model/pdc.js'
import { lineAmount, mulDiv, toKopecks, toScaled, vatIn, vatOnTop } from '../../src/pages/contractor-contracts/model/money.js'

const skip = !pgAvailable() && 'PostgreSQL (initdb/pg_ctl/psql) не найден — задайте PG_BIN'

// Повторяемая последовательность: тест должен падать и проходить одинаково.
let state = 20261229
const random = (n) => { state = (state * 48271) % 2147483647; return state % n }
const decimal = (units, scale) => {
  const text = String(units).padStart(scale + 1, '0')
  return `${text.slice(0, -scale)}.${text.slice(-scale)}`
}

// Ведомость: два раздела (один вложенный) и процессы с ДМ, нормами не равными 1 и дробными объёмами.
function sheet(count, { big = false } = {}) {
  const rows = [section(2, '1', 'Отделка'), section(3, '1.1', 'Стены')]
  for (let i = 1; i <= count; i += 1) {
    const volume = decimal(1 + random(big ? 90000000 : 500000), 5)
    rows.push(work(3 + i, `1.1.${i}`, `Позиция ${i}`, {
      volume, materialPrice: decimal(random(big ? 900000000 : 100000), 2), workPrice: decimal(1 + random(big ? 900000000 : 100000), 2),
      dm: i % 7 === 0, H: i % 5 === 0 ? '1.05' : i % 11 === 0 ? '0' : undefined, Q: i % 3 === 0 ? undefined : `Материал ${i % 9}`, P: 'Завод',
    }))
  }
  // Половины копейки: round() базы и расчёт в браузере обязаны разойтись одинаково.
  rows.push(work(4 + count, `1.1.${count + 1}`, 'Половина копейки', { volume: '0.5', materialPrice: '0.01', workPrice: '0.01' }))
  rows.push(work(5 + count, `1.1.${count + 2}`, 'Три на сто', { volume: '1', materialPrice: '100', H: '3' }))
  return rows
}

describe('раздел «Договоры» и функции ПСДЦ', { skip }, () => {
  let db
  let admin
  const made = {}

  const load = () => {
    const docs = JSON.parse(db.exec('SELECT jsonb_agg(to_jsonb(c) ORDER BY c.display_id) FROM contracts c;').trim())
    return buildContracts({ docs, engineers: new Map() })
  }
  const readPdc = (psdcId, compare) => {
    const head = rpc(db, admin, 'psdc_get', q(psdcId))
    return {
      head,
      pdc: {
        total: head.total, vatRate: head.vat_rate, vatIncluded: head.vat_included, rows: rpc(db, admin, 'psdc_get_rows', q(psdcId)),
        changes: compare ? rpc(db, admin, 'psdc_compare', q(psdcId)) : null,
      },
    }
  }
  const read = (contract) => contract.refs.map((ref) => {
    const { head, pdc } = readPdc(ref.psdcId, !!ref.changeNumber)
    return { ref, head, pdc, part: buildPart(ref, pdc) }
  })

  const upload = (documentId, rows) => {
    const staged = stage(db, admin, { documentId, rows })
    assert.equal(staged.result.state, 'validated', JSON.stringify(staged.result.issues))
    rpc(db, admin, 'psdc_apply', q(staged.id))
    return staged.id
  }
  const document = (fields) => createDocument(db, { status: 'completed', vat_rate: 22, ...fields })

  before(() => {
    db = setupDatabase()
    admin = createUser(db, { role: 'admin', name: 'Админ' })

    // Договор с НДС 22 %: ДС на изменение ВОР и ДС на доп. работы с ценами без НДС.
    const main = document({ contract_number: 'Т-1' })
    const firstSheet = sheet(60, { big: true })
    const first = upload(main.id, firstSheet)
    const change = createDocument(db, { record_type: 'ds_vor', parent_contract_id: main.id, status: 'in_work', contract_number: '1' })
    const lines = rpc(db, admin, 'psdc_get_rows', q(first))
    const lineId = new Map(lines.map((r) => [r.number, r.logical_line_id]))
    const revised = firstSheet.map((row) => {
      const number = row.c.A.v
      const next = { ...row, c: { ...row.c, T: { t: 's', v: lineId.get(number) } } }
      if (number === '1.1.2') next.c.I = { t: 's', v: '7.00001' }
      if (number === '1.1.3') next.c.L = { t: 's', v: '12.34' }
      return next
    })
    revised.push(work(200, '1.1.99', 'Новая позиция', { volume: '2', workPrice: '10' }))
    upload(change.id, revised)
    db.exec(`UPDATE contracts SET status = 'completed' WHERE id = '${change.id}';`)
    const added = document({ record_type: 'ds_extra', parent_contract_id: main.id, contract_number: '2', amount_includes_vat: false })
    upload(added.id, sheet(20))
    made.main = main.id

    for (const [name, fields] of [['net', { amount_includes_vat: false }], ['zero', { vat_rate: 0 }], ['none', { vat_rate: null }], ['reduced', { vat_rate: 20 }]]) {
      const doc = document({ contract_number: name, ...fields })
      upload(doc.id, sheet(15, { big: true }))
      made[name] = doc.id
    }
  })

  after(() => db?.stop())

  it('суммы строк и частей совпадают с базой до копейки', () => {
    for (const contract of load()) {
      for (const { ref, head, part } of read(contract)) {
        const sum = (rows, pick) => rows.reduce((s, r) => s + pick(r), 0)
        assert.equal(part.total, toKopecks(head.total), ref.label)
        assert.equal(sum(part.rows, (r) => r.total), toKopecks(head.total), ref.label)
        assert.equal(ref.total, toKopecks(head.total), ref.label)
        assert.equal(sum(part.rows, (r) => (r.dm ? 0 : r.matCost)), toKopecks(head.total_material), ref.label)
        assert.equal(sum(part.rows, (r) => r.workCost), toKopecks(head.total_work), ref.label)
        // Произведение в браузере округляется так же, как в базе.
        for (const r of part.rows) assert.deepEqual([lineAmount(r.volumeUnits, r.matPrice), lineAmount(r.volumeUnits, r.workPrice)], [r.matCost, r.workCost], r.code)
      }
    }
  })

  it('режим и сумма НДС — как в базе; цены без НДС начисляются сверху', () => {
    const byId = new Map(load().map((c) => [c.id, c]))
    for (const contract of byId.values()) {
      const parts = read(contract)
      const d = derive(contract, parts.map((p) => p.part), undefined)
      for (const { ref, head, part } of parts) {
        assert.deepEqual([ref.vatRate, ref.vatIncluded], [head.vat_rate == null ? null : Number(head.vat_rate), head.vat_included], ref.label)
        const own = totalsOf(d, part.rows)
        if (part.vat.included && part.vat.rate != null) assert.equal(own.vat, toKopecks(head.vat_amount), ref.label)
        else assert.equal(head.vat_amount, '0.00', ref.label)
      }
      // Без прочитанных строк итог по ссылкам тот же.
      const unread = derive(contract, null, undefined).pdc
      assert.deepEqual([unread.mode, unread.own, unread.net, unread.vat, unread.gross], [d.pdc.mode, d.pdc.own, d.pdc.net, d.pdc.vat, d.pdc.gross])
    }
    const pdc = (name) => derive(byId.get(made[name]), read(byId.get(made[name])).map((p) => p.part), undefined).pdc
    assert.deepEqual([pdc('net').mode, pdc('net').vat], ['without', vatOnTop(pdc('net').own, 22)])
    assert.deepEqual([pdc('zero').mode, pdc('zero').vat, pdc('zero').net], ['without', 0, pdc('zero').own])
    assert.deepEqual([pdc('none').net, pdc('none').unknown], [null, ['none']])
    assert.equal(pdc('reduced').vat, vatIn(pdc('reduced').own, 20))
  })

  it('договор с ДС: редакция заменяет ПДЦ, доп. работы добавляются, отметки «ДС № 1» на изменённом', () => {
    const contract = load().find((c) => c.id === made.main)
    assert.deepEqual(contract.refs.map((r) => r.label), ['Основной договор, ПДЦ в редакции ДС № 1', 'ДС № 2, дополнительные работы'])
    const [main, added] = read(contract)
    assert.equal(contract.amount, main.ref.total + added.ref.total)
    const d = derive(contract, [main.part, added.part], undefined)
    assert.deepEqual([d.pdc.mode, d.pdc.own], ['mixed', null])
    assert.equal(d.pdc.net, main.ref.total - toKopecks(main.head.vat_amount) + added.ref.total)
    assert.deepEqual(main.part.rows.filter((r) => r.changed).map((r) => [r.code, r.changed]), [['1.1.2', 'ДС № 1'], ['1.1.3', 'ДС № 1'], ['1.1.99', 'ДС № 1']])
    assert.deepEqual(main.part.sections.map((s) => [s.num, s.depth]), [['1', 0], ['1.1', 1]])
  })

  it('акты по всем позициям в сумме дают psdc_total, заявка на всё количество — стоимость материалов', () => {
    for (const contract of load()) {
      const parts = read(contract).map((p) => p.part)
      const rows = parts.flatMap((p) => p.rows)
      // Объём каждой позиции разбит на четыре акта; последний закрывает остаток.
      const left = new Map(rows.map((r) => [r.id, r.volumeUnits]))
      let acts = []
      for (let number = 1; number <= 4; number += 1) {
        const input = {}
        for (const row of rows) {
          const rest = left.get(row.id)
          const take = number === 4 ? rest : random(rest + 1)
          left.set(row.id, rest - take)
          if (take) input[row.id] = decimal(take, 5)
        }
        const draft = { number, state: 'draft', periodFrom: `2026-0${number}-01`, input }
        const lines = derive(contract, parts, { acts: [...acts, draft], requests: [] }).actLines(draft)
        acts = [...acts, { ...draft, state: 'presented', lines }]
      }
      const need = Object.fromEntries(rows.filter((r) => r.needUnits).map((r) => [r.id, decimal(r.needUnits, 5)]))
      const request = { number: 1, state: 'draft', input: need }
      const d = derive(contract, parts, { acts, requests: [request] })
      for (const row of rows) assert.equal(d.presentedAmount(row.id), row.total, row.code)
      assert.equal(acts.reduce((s, a) => s + a.lines.reduce((t, l) => t + l.amount, 0), 0), parts.reduce((s, p) => s + p.total, 0))
      assert.equal(d.finished, true)
      assert.equal(d.requestLines(request).reduce((s, l) => s + l.amount, 0), rows.reduce((s, r) => s + (r.needUnits ? r.matCost : 0), 0))
    }
  })

  it('НДС и количество по норме округляются как round() в PostgreSQL', () => {
    const cases = Array.from({ length: 2000 }, () => ({
      sum: (random(2) ? -1 : 1) * random(2000000000), rate: [5, 7, 10, 20, 22, 7.5][random(6)], volume: 1 + random(2000000000), norm: random(500),
    }))
    const values = cases.map((c, i) => `(${i}, ${decimal(Math.abs(c.sum), 2)} * ${Math.sign(c.sum) || 1}, ${c.rate}, ${decimal(c.volume, 5)}, ${decimal(c.norm, 2)})`)
    const out = db.exec(`SELECT jsonb_agg(jsonb_build_array(round(s * r / (100 + r), 2)::text, round(s * r / 100, 2)::text, round(v * n, 5)::text) ORDER BY i)
      FROM (VALUES ${values.join(',')}) x(i, s, r, v, n);`)
    JSON.parse(out.trim()).forEach(([inside, onTop, need], i) => {
      const c = cases[i]
      assert.deepEqual([vatIn(c.sum, c.rate), vatOnTop(c.sum, c.rate), mulDiv(c.volume, c.norm, 100)], [toKopecks(inside), toKopecks(onTop), toScaled(need, 5)], JSON.stringify(c))
    })
  })
})
