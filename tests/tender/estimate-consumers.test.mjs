// Э2: потребители текущего ВОР, история КП и статический сторож — без БД.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import * as XLSX from 'xlsx'
import {
  comparisonEstimateItems, historicalEstimateVersions, estimateVersionLabel,
} from '../../src/utils/tenderEstimateVersions.js'
import { aggregateEstimate, positionsFromEstimate } from '../../src/utils/vorMaterials.js'
import { buildWorkPositions } from '../../src/utils/workPricingModel.js'
import { parseByPosition, parseByAggregate } from '../../src/utils/parseProposalExcel.js'
import { buildProposalWorkbook, matchProposalRows, TEMPLATE_HEADERS } from '../../src/utils/contractorProposal.js'
import { kpEstimateVersionLabel } from '../../src/utils/kpRegistrySources.js'
import { applyAnnotations, parseAllowAnnotations } from '../../scripts/build-db-allow.mjs'
import { scanEstimateMentions, readEstimateManifest, checkEstimateMentions } from '../../scripts/check-estimate-versions.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const date = '2026-12-01T12:00:00.000Z'
const archived = '2026-12-10T12:00:00.000Z'
const item = (id, code, cost_name, volume, version, superseded_at, estimate_name = 'ОВ') => ({
  id, code, cost_name, estimate_name, version_id: version, superseded_at, unit: 'м',
  row_number: code === 'Р' ? 1 : 2, is_section: false,
  work_volume: code === 'Р' ? volume : null, material_consumption: code === 'Р' ? null : volume,
})
const rows = [
  item('old-work', 'Р', 'Монтаж', 100, 'old', archived),
  item('new-work', 'Р', 'Монтаж', 7, 'new', null),
  item('old-mat', 'мат.', 'Труба', 200, 'old', archived),
  item('new-mat', 'мат.', 'Труба', 12, 'new', null),
  item('removed', 'Р', 'Демонтаж', 500, 'gone', archived, 'Удалённый ВОР'),
]
const versions = [
  { id: 'old', estimate_name: 'ОВ', seq: 1, created_at: date, superseded_at: archived },
  { id: 'new', estimate_name: 'ОВ', seq: 2, created_at: archived, superseded_at: null },
  { id: 'gone', estimate_name: 'Удалённый ВОР', seq: 3, created_at: date, superseded_at: archived },
]
const book = (aoa) => {
  const b = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet(aoa), 'Работы')
  return b
}
const ids = list => list.map(r => r.id)

describe('Э2: охват версий ВОР', () => {
  it('текущая потребность в материалах и работах, старые объёмы и удалённые ВОР не складываются', () => {
    assert.deepEqual(aggregateEstimate(rows, 'materials').map(r => [r.name, r.total]), [['Труба', 12]])
    assert.deepEqual(aggregateEstimate(rows, 'works').map(r => [r.name, r.total]), [['Монтаж', 7]])
    assert.deepEqual([...positionsFromEstimate(rows)].map(([name, p]) => [name, p.map(r => [r.name, r.volume])]),
      [['ОВ', [['Труба', 12]]]])
    assert.deepEqual(buildWorkPositions(rows).groups.map(r => [r.name, r.volume]), [['Монтаж', 7]])
    const legacy = [{ ...rows[1], version_id: undefined, superseded_at: undefined }]
    assert.equal(buildWorkPositions(legacy).groups[0].volume, 7)
  })
  it('КП по умолчанию текущие; историческая редакция отдельно, даже если ВОР удалён', () => {
    assert.deepEqual(ids(comparisonEstimateItems(rows)), ['new-work', 'new-mat'])
    assert.deepEqual(ids(comparisonEstimateItems(rows, 'ОВ', 'old')), ['old-work', 'old-mat'])
    assert.deepEqual(ids(comparisonEstimateItems(rows, 'all', 'gone')), ['removed'])
    assert.deepEqual(ids(comparisonEstimateItems(rows, 'Удалённый ВОР')), [])
    const h = historicalEstimateVersions(rows, versions)
    assert.deepEqual(h.map(v => [v.id, v.seq, ids(v.rows)]), [
      ['old', 1, ['old-work', 'old-mat']], ['gone', 3, ['removed']],
    ])
    assert.equal(estimateVersionLabel(h[0], { accusative: true }), 'версию 1 от 01.12.2026')
    assert.equal(estimateVersionLabel(historicalEstimateVersions(rows, [])[0]), 'прежняя версия')
  })
  it('новое КП: якорь прежней редакции не сопоставляется с тем же номером текущей', () => {
    const result = parseByPosition({
      workbook: book([
        ['№', 'КОД', 'Наименование', 'Цена', 'ID (не изменять)'],
        [1, 'Р', 'Монтаж', 10, 'old-work'],
        [1, 'Р', 'Монтаж', 20, 'new-work'],
      ]),
      sheetName: 'Работы', rowRange: { start: '2' },
      columnMap: { num: 0, code: 1, name: 2, priceWork: 3, anchor: 4 },
      estimateItems: rows, docName: 'ОВ',
    })
    assert.deepEqual(result.records, [], 'смешанный шаблон нельзя сохранить частично')
    assert.equal(result.invalidAnchors, 1)
    assert.match(result.unmatched[0].reason, /текущей версии/)
  })
  it('шаблон ОСП с прежним ID нельзя частично загрузить, даже если не сопоставили столбец якоря или выбрали агрегаты', () => {
    const workbook = book([
      ['№', 'Наименование', 'Ед.', 'Цена', 'ID (не изменять)'],
      [1, 'Монтаж', 'м', 20, 'new-work'],
      [2, 'Монтаж', 'м', 10, 'old-work'],
    ])
    const params = { workbook, sheetName: 'Работы', rowRange: { start: '2' }, estimateItems: rows, docName: 'ОВ' }
    const byPosition = parseByPosition({ ...params, rowRange: { start: '2', end: '2' }, columnMap: { num: 0, name: 1, priceWork: 3, anchor: 5 } })
    const byAggregate = parseByAggregate({ ...params, columnMap: { name: 1, unit: 2, price: 3 }, kindHint: 'works' })
    for (const result of [byPosition, byAggregate]) {
      assert.equal(result.invalidAnchors, 1)
      assert.deepEqual(result.records, [])
    }
  })
  it('объединённая книга A+B: текущий B допустим вне выбранного диапазона A, но не в импортируемых строках', () => {
    const b = item('b-current', 'Р', 'Монтаж', 30, 'b-version', null, 'ВК')
    const data = [
      ['№', 'Наименование', 'Ед.', 'Цена', 'ID (не изменять)'],
      ['=== ВОР: ОВ ==='],
      [1, 'Монтаж', 'м', 20, 'new-work'],
      ['=== ВОР: ВК ==='],
      [1, 'Монтаж', 'м', 99, b.id],
    ]
    const base = { sheetName: 'Работы', estimateItems: [...rows, b], docName: 'ОВ' }
    const parse = (workbook, rowRange) => [
      parseByPosition({ ...base, workbook, rowRange, columnMap: { num: 0, name: 1, priceWork: 3, anchor: 5 } }),
      parseByAggregate({ ...base, workbook, rowRange, columnMap: { name: 1, unit: 2, price: 3 }, kindHint: 'works' }),
    ]
    const selected = { start: '3', end: '3' }
    for (const got of parse(book(data), selected)) {
      assert.deepEqual(got.records.map(r => [r.estimate_item_id, r.total_works]), [['new-work', 140]])
      assert.equal(got.invalidAnchors || 0, 0)
    }
    for (const got of parse(book(data), { start: '3', end: '5' })) {
      assert.equal(got.invalidAnchors, 1)
      assert.deepEqual(got.records, [], 'B не переносится на совпадающее наименование/номер A')
    }
    for (const wrong of ['old-work', 'unknown-id']) {
      const invalidBook = book([...data, [2, 'Монтаж', 'м', 1, wrong]])
      for (const got of parse(invalidBook, selected)) {
        assert.equal(got.invalidAnchors, 1)
        assert.deepEqual(got.records, [], 'архивный/неизвестный ID вне диапазона тоже отклоняет книгу')
      }
    }
  })
  it('новое КП: цена агрегата применяется только к текущим строкам', () => {
    const result = parseByAggregate({
      workbook: book([['Наименование', 'Ед.', 'Цена'], ['Монтаж', 'м', 20]]),
      sheetName: 'Работы', rowRange: { start: '2' }, columnMap: { name: 0, unit: 1, price: 2 },
      estimateItems: rows, docName: 'ОВ', kindHint: 'works',
    })
    assert.deepEqual(result.records.map(r => [r.estimate_item_id, r.total_works]), [['new-work', 140]])
  })
  it('старый кабинет: шаблон и его разбор исключают исторические строки', () => {
    const { workbook } = buildProposalWorkbook(rows)
    const sheet = XLSX.utils.sheet_to_json(workbook.Sheets.КП, { header: 1 })
    assert.deepEqual(sheet.slice(1).map(r => r[16]), ['new-work', 'new-mat'])
    const excelRow = (anchor, cost) => {
      const row = Array(17).fill(null)
      row[0] = 1; row[9] = cost; row[16] = anchor
      return row
    }
    const got = matchProposalRows([TEMPLATE_HEADERS, excelRow('old-work', 2), excelRow('new-work', 5)], rows)
    assert.deepEqual(got.rows, [])
    assert.equal(got.invalidAnchors, 1)
    const unchangedVor = item('unchanged', 'Р', 'Другая работа', 5, 'second-current', null, 'ВК')
    const staleVor = matchProposalRows([TEMPLATE_HEADERS, excelRow('unchanged', 10), excelRow('old-work', 20)],
      [...rows, unchangedVor])
    assert.equal(staleVor.invalidAnchors, 1)
    assert.deepEqual(staleVor.rows, [], 'не стираем КП ни на неизменной, ни на заменённой смете')
  })
  it('старый полный шаблон A, затем новый ВОР B: неполный набор якорей не может заменить КП на оба ВОР', () => {
    const a = { ...rows[1], id: 'a', estimate_name: 'A' }
    const b = { ...rows[1], id: 'b', estimate_name: 'B', version_id: 'v-b' }
    const line = (anchor, price) => {
      const r = Array(17).fill(null); r[9] = price; r[16] = anchor; return r
    }
    const outdated = matchProposalRows([TEMPLATE_HEADERS, line('a', 25)], [a, b])
    assert.equal(outdated.invalidAnchors, 0, 'якорь A по-прежнему действующий')
    assert.equal(outdated.incompleteBasis, true)
    assert.deepEqual(outdated.rows, [])
    const complete = matchProposalRows([TEMPLATE_HEADERS, line('a', 25), line('b', '')], [a, b])
    assert.equal(complete.incompleteBasis, false, 'цена B может быть пустой, но якорь обязан быть')
    assert.deepEqual(complete.rows.map(r => r.estimate_item_id), ['a', 'b'])
  })
  it('реестр: источник реального КП подписан версией, сайт/ручной/легаси без метаданных не подписаны', () => {
    const kp = { source_kind: 'kp', estimate_version_seq: 1, estimate_version_created_at: date, estimate_version_superseded_at: archived }
    assert.equal(kpEstimateVersionLabel(kp), 'на версию 1 от 01.12.2026 (прежняя)')
    assert.match(kpEstimateVersionLabel({ ...kp, estimate_version_seq: 2, estimate_version_superseded_at: null }), /версию 2.*текущая/)
    for (const r of [{ ...kp, source_kind: 'site' }, { source_kind: 'manual' }, { source_kind: 'kp' }]) {
      assert.equal(kpEstimateVersionLabel(r), '')
    }
  })
})

describe('Э2: чтение текущего ВОР сервисом и сверка перед записью КП', () => {
  it('пагинация с фильтром; до миграции повтор только по отсутствующему полю; ошибки доступа не скрываются', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-e2-client-'))
    const fake = { calls: [], missing: false, denied: false, rows: [], switchTo: null, writes: [], rpcCalls: [], rpcError: null }
    const db = {
      async rpc(name, args) {
        fake.rpcCalls.push({ name, args })
        return { data: fake.rpcError ? null : 'group', error: fake.rpcError }
      },
      from(table) {
      if (table === 'tender_counterparty_proposals') {
        const q = {
          delete() { fake.writes.push('delete'); return q },
          eq() { return q },
          in() { return Promise.resolve({ error: null }) },
          insert() { fake.writes.push('insert'); return Promise.resolve({ error: null }) },
        }
        return q
      }
      const f = { table, current: false, order: [], count: false, from: 0, to: 999 }
      const q = {
        select(cols, opts) { f.cols = cols; f.count = opts?.count === 'exact'; return q },
        eq() { return q },
        is(col, value) { assert.equal(col, 'superseded_at'); assert.equal(value, null); f.current = true; return q },
        order(col) { f.order.push(col); return q },
        range(from, to) { f.from = from; f.to = to; return q },
        then(resolve, reject) {
          fake.calls.push(f)
          if (fake.switchTo && f.from >= 1000) {
            fake.rows = fake.switchTo; fake.switchTo = null
          }
          const error = fake.denied ? { code: '42501', message: 'нет права' }
            : fake.missing && f.current ? { code: '42703', message: 'column superseded_at does not exist' } : null
          const list = f.current ? fake.rows.filter(r => r.superseded_at == null) : fake.rows
          return Promise.resolve({ error, data: error ? null : list.slice(f.from, f.to + 1), count: list.length }).then(resolve, reject)
        },
      }
      return q
    } }
    globalThis.__e2FakeDb = db
    try {
      const outfile = path.join(dir, 'svc.mjs')
      await build({
        entryPoints: [path.join(ROOT, 'src/services/tenderEstimate.js')], outfile, bundle: true, platform: 'node', format: 'esm',
        plugins: [{ name: 'mock-api', setup(b) {
          b.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'api', namespace: 'mock' }))
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const db = globalThis.__e2FakeDb;' }))
        } }],
      })
      const svc = await import(pathToFileURL(outfile))
      fake.rows = Array.from({ length: 1503 }, (_, i) => ({ id: i, estimate_name: 'ОВ', is_section: false, superseded_at: null }))
      fake.rows.push(rows[0])
      const out = await svc.loadCurrentEstimateItems('t', 'id, estimate_name, is_section')
      assert.equal(out.length, 1503)
      assert.ok(fake.calls.length >= 2)
      assert.ok(fake.calls.every(c => c.current && c.order.at(-1) === 'id'))
      await svc.assertCurrentEstimateItems('t', out, 'ОВ')
      fake.rows[0] = { ...fake.rows[0], id: 'changed' }
      await assert.rejects(svc.assertCurrentEstimateItems('t', out, 'ОВ'), /ВОР уже изменили/)
      const makeRows = (v) => Array.from({ length: 1503 }, (_, i) => ({
        id: v + '-' + i, version_id: v, estimate_name: 'ОВ', row_number: i, superseded_at: null,
      }))
      fake.rows = makeRows('r1'); fake.switchTo = makeRows('r2')
      assert.deepEqual(ids(await svc.loadCurrentEstimateItems('t')), ids(makeRows('r2')))
      fake.rows = makeRows('r3'); fake.switchTo = [
        ...makeRows('r4'), ...makeRows('r3').map(r => ({ ...r, superseded_at: archived })),
      ]
      const all = await svc.loadAllEstimateItems('t')
      assert.equal(all.length, 3006)
      assert.equal(new Set(ids(all)).size, 3006)
      assert.equal(all.filter(r => r.superseded_at == null).every(r => r.version_id === 'r4'), true)
      fake.missing = true; fake.rows = [{ id: 'legacy' }]; fake.calls.length = 0
      assert.deepEqual(await svc.loadCurrentEstimateItems('t'), [{ id: 'legacy' }])
      assert.deepEqual(fake.calls.map(c => c.current), [true, false, false])
      // Кэш схемы мог отстать от базы: fallback с SELECT * всё равно видит отметку.
      fake.rows = rows; fake.calls.length = 0
      assert.deepEqual(ids(await svc.loadCurrentEstimateItems('t', 'id')), ['new-work', 'new-mat'])
      assert.equal(fake.calls.at(-1).cols, '*')
      fake.denied = true; fake.calls.length = 0
      await assert.rejects(svc.loadCurrentEstimateItems('t'), e => e.code === '42501')
      assert.equal(fake.calls.length, 1, 'ошибка прав не ведёт к обходной выборке')
      const legacy = [{ id: 'legacy', estimate_name: 'ОВ' }]
      const versioned = [{ ...legacy[0], version_id: 'v1', superseded_at: null }]
      const args = { tenderId: 't', counterpartyId: 'cp', docName: 'ОВ', estimateItems: versioned,
        records: [{ estimate_item_id: 'legacy', unit_price_materials: 10, unit_price_works: 20, total_cost: 123 }], proposalDate: '2026-12-11' }
      assert.deepEqual(await svc.replaceTenderProposal(args), { proposalGroupId: 'group' })
      assert.deepEqual(fake.rpcCalls.at(-1).args.p_rows, [{ i: 'legacy', m: 10, w: 20 }])
      assert.deepEqual(fake.rpcCalls.at(-1).args.p_expected_versions, ['v1'])
      assert.deepEqual(fake.writes, [])
      for (const err of [{ code: '40001', message: 'ВОР уже изменили' }, { code: '42501', message: 'Нет права' }, { message: 'Сбой сети' }]) {
        fake.rpcError = err
        await assert.rejects(svc.replaceTenderProposal({ ...args, estimateItems: legacy }), e => e === err)
      }
      assert.deepEqual(fake.writes, [], 'никакого fallback по штатному отказу')
      fake.rpcError = { code: 'PGRST202', message: 'Function tender_proposal_replace not found' }
      await assert.rejects(svc.replaceTenderProposal(args), /ещё не установлена/)
      fake.denied = false
      fake.rows = versioned
      await assert.rejects(svc.replaceTenderProposal({ ...args, estimateItems: legacy }), /ещё не установлена/)
      assert.deepEqual(fake.writes, [], 'устаревшие метаданные не включают HTTP DELETE+INSERT')
      fake.rows = legacy
      assert.deepEqual(await svc.replaceTenderProposal({ ...args, estimateItems: legacy }), { legacy: true, proposalGroupId: null })
      assert.deepEqual(fake.writes, ['delete', 'insert'])
      fake.rpcError = null
      const largeBasis = Array.from({ length: 40000 }, (_, i) => ({
        id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), estimate_name: 'ОВ', version_id: 'v1', superseded_at: null,
      }))
      const largeRecords = largeBasis.map(r => ({ estimate_item_id: r.id, unit_price_materials: 10, unit_price_works: 20 }))
      const callsBefore = fake.rpcCalls.length
      assert.deepEqual(await svc.replaceTenderProposal({ ...args, estimateItems: largeBasis, records: largeRecords }), { proposalGroupId: 'group' })
      assert.equal(fake.rpcCalls.length, callsBefore + 1, '40 000 строк уходят одной транзакцией')
      assert.ok(new TextEncoder().encode(JSON.stringify(fake.rpcCalls.at(-1).args)).length > 2 * 1024 * 1024)
      const tooMany = Array.from({ length: 50001 }, (_, i) => ({ id: 'big-' + i, estimate_name: 'ОВ', version_id: 'v1' }))
      await assert.rejects(svc.replaceTenderProposal({ ...args, estimateItems: tooMany,
        records: tooMany.map(r => ({ ...args.records[0], estimate_item_id: r.id })) }), /превышает допустимый размер/)
      assert.equal(fake.rpcCalls.length, callsBefore + 1, 'лимит проверен до отправки')
      assert.deepEqual(await svc.replaceTenderProposal({ ...args, records: [], proposalDate: null, clear: true }), { proposalGroupId: 'group' })
      assert.equal(fake.rpcCalls.at(-1).args.p_clear, true)
      assert.deepEqual(fake.rpcCalls.at(-1).args.p_rows, [])
      // Сверх серверного лимита прежняя схема всё ещё работает пакетами:
      // RPC probe заведомо не записывает ничего на новой базе.
      const largeLegacy = tooMany.map(({ id, estimate_name }) => ({ id, estimate_name }))
      fake.rpcError = { code: 'PGRST202', message: 'Function tender_proposal_replace not found' }
      fake.rows = largeLegacy
      fake.writes.length = 0
      assert.deepEqual(await svc.replaceTenderProposal({ ...args, estimateItems: largeLegacy,
        records: largeLegacy.map(r => ({ ...args.records[0], estimate_item_id: r.id })) }), { legacy: true, proposalGroupId: null })
      assert.deepEqual(fake.rpcCalls.at(-1).args.p_rows, [])
      assert.equal(fake.writes.filter(x => x === 'delete').length, 501)
      assert.equal(fake.writes.filter(x => x === 'insert').length, 101)



    } finally {
      delete globalThis.__e2FakeDb
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Э2: статический сторож выбора версии', () => {
  it('исходники, обе линии SQL и метаданные шлюза полностью разобраны', () => {
    const declared = readEstimateManifest(fs.readFileSync(path.join(ROOT, 'scripts/estimate-version-consumers.tsv'), 'utf8'))
    assert.deepEqual(checkEstimateMentions(scanEstimateMentions(ROOT), declared), [])
    assert.ok(declared.some(r => r.mode === 'by-version' && r.file === 'src/services/tenderEstimate.js'))
    assert.ok(declared.some(r => r.mode === 'current' && /supplyImport/.test(r.file)))
    assert.ok(declared.some(r => r.mode === 'all' && /20270318.*consumers.sql/.test(r.file) && /JOIN public.tender_estimate_items/.test(r.text)))
  })
  it('дельта списка шлюза воспроизводится аннотациями Э2, запись подрядчика не расширена', () => {
    const json = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    const allow = json('server/osp-api/src/data/allow.json')
    const rpc = { ...allow.rpc }
    delete rpc.tender_proposal_replace
    const annotations = parseAllowAnnotations(fs.readFileSync(path.join(ROOT, 'migration/yandex/20270318_tender_estimate_consumers.sql'), 'utf8'))
    assert.deepEqual(applyAnnotations({ ...allow, rpc }, annotations), allow)
    assert.equal(json('server/osp-api/src/data/allow-contractor.json').rpc.tender_proposal_replace, undefined)
  })

  it('новый SQL/JS, скопированное чтение и изменённая строка — ошибка', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-e2-guard-'))
    try {
      fs.mkdirSync(path.join(dir, 'src/data'), { recursive: true })
      fs.mkdirSync(path.join(dir, 'server/lib'), { recursive: true })
      fs.mkdirSync(path.join(dir, 'migration/yandex'), { recursive: true })
      const f = path.join(dir, 'src/data/read.js')
      const line = "db.from('tender_estimate_items').is('superseded_at', null)"
      fs.writeFileSync(f, line)
      const baseline = readEstimateManifest('current\tsrc/data/read.js\t' + line)
      assert.deepEqual(checkEstimateMentions(scanEstimateMentions(dir), baseline), [])
      fs.appendFileSync(f, '\n' + line)
      assert.equal(checkEstimateMentions(scanEstimateMentions(dir), baseline).length, 1)
      fs.writeFileSync(path.join(dir, 'server/lib/query.js'), "const sql = 'select * from public.tender_estimate_items'")
      fs.writeFileSync(path.join(dir, 'migration/yandex/new.sql'), 'select * from public.TENDER_ESTIMATE_ITEMS;')
      assert.equal(checkEstimateMentions(scanEstimateMentions(dir), baseline).length, 3)
      fs.writeFileSync(f, "db.from('tender_estimate_items')")
      assert.ok(checkEstimateMentions(scanEstimateMentions(dir), baseline).some(p => p.includes('устарела запись')))
      assert.throws(() => readEstimateManifest('wrong\tsrc/data/read.js\t' + line), /Некорректная запись/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
