// Нумерация договоров подряда по объектам: правила номера КОД-ДП-ГГ-NNN (src/utils/contractNumbering.js), запись с подставленным номером
// (contractNumberSave.js), клиент следующего номера (src/api/contractNumbersClient.js) и повторы в импорте. Совпадение ключей с базой —
// tests/tender/contract-numbering-db.test.mjs, сервер — tests/osp-api/contract-numbers.test.mjs, форма и окно «Нумерация договоров» —
// tests/tender/contract-numbering.test.mjs.
import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createContractNumbersClient } from '../../src/api/contractNumbersClient.js'
import {
  codeKey, codeProblem, cleanCode, formatContractNumber, fullNumberKey, holdsNumber, isNumberStale, isNumberTaken, isSchemeNumberTaken,
  lastIssued, manualNumberWarnings, moscowYear, nextContractNumber, nextFreeNumber, numberKey, numberSeries, parseContractNumber,
} from '../../src/utils/contractNumbering.js'
import { renumberedText, saveWithNextNumber } from '../../src/utils/contractNumberSave.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const ALIA = { id: 'o1', name: 'ЖК Алия', contract_code: 'АЛИЯ' }
const COUNTERS = [
  { code_key: 'АЛИЯ', year: 2026, last_number: 4 },
  { code_key: 'АЛИЯ', year: 2025, last_number: 31 },
  { code_key: 'СБ2', year: 2026, last_number: 1 },
]

describe('Нумерация договоров: формат', () => {
  it('формат файла: КОД-ДП-ГГ-NNN, три цифры, больше — как есть', () => {
    assert.equal(formatContractNumber('АЛИЯ', 2026, 1), 'АЛИЯ-ДП-26-001')
    assert.equal(formatContractNumber('ЗИЛ18-19-27', 2027, 12), 'ЗИЛ18-19-27-ДП-27-012')
    assert.equal(formatContractNumber('СОБ6.1', 2026, 1000), 'СОБ6.1-ДП-26-1000')
    assert.equal(formatContractNumber('', 2026, 1), null)
    assert.equal(formatContractNumber('АЛИЯ', 2026, 0), null)
  })

  it('разбор: регистр, латиница-двойник, ведущие нули и пробелы по краям не важны; код с дефисами и точкой', () => {
    assert.deepEqual(parseContractNumber('АЛИЯ-ДП-26-001'), { codeKey: 'АЛИЯ', year: 2026, seq: 1 })
    assert.deepEqual(parseContractNumber(' алия-дп-26-1 '), { codeKey: 'АЛИЯ', year: 2026, seq: 1 })
    assert.deepEqual(parseContractNumber('CБ2-ДП-26-007'), { codeKey: 'СБ2', year: 2026, seq: 7 }) // C — латинская
    assert.deepEqual(parseContractNumber('ЗИЛ18-19-27-ДП-26-012'), { codeKey: 'ЗИЛ18-19-27', year: 2026, seq: 12 })
    assert.deepEqual(parseContractNumber('ДОМ56Рен-ДП-26-003'), { codeKey: 'ДОМ56РЕН', year: 2026, seq: 3 })
    assert.equal(numberKey('АЛИЯ-ДП-26-001'), numberKey('алия-дп-26-0001'))
    assert.notEqual(numberKey('ДОМ56-ДП-26-001'), numberKey('ДОМ56Рен-ДП-26-001'))
  })

  it('не по схеме: старый вид, ДС, номер 000, год четырьмя цифрами, пробелы и знак номера внутри', () => {
    for (const s of ['СУ10-ВЭЙВ-СП-Э1-25', '5', '', null, 'АЛИЯ-ДП-26-000', 'АЛИЯ-ДП-2026-001', 'АЛИЯ ДП 26 001',
      '№ АЛИЯ-ДП-26-001', 'АЛИЯ-DP-26-001', '-АЛИЯ-ДП-26-001', 'ДС № 1 к договору № АЛИЯ-ДП-26-001']) {
      assert.equal(parseContractNumber(s), null, String(s))
    }
  })

  it('код объекта: буквы, цифры, точка, дефис, до 20 знаков; пустой — «кода нет»', () => {
    assert.equal(codeProblem('ЗИЛ18-19-27'), null)
    assert.equal(codeProblem('СОБ6.1'), null)
    assert.equal(codeProblem(''), null)
    assert.equal(cleanCode('  '), null)
    assert.equal(cleanCode(' АЛИЯ '), 'АЛИЯ')
    assert.match(codeProblem('ЗИЛ 33'), /без пробелов/)
    assert.match(codeProblem('-АЛИЯ'), /начинается и заканчивается/)
    assert.match(codeProblem('А'.repeat(21)), /длиннее 20/)
    assert.equal(codeKey('сб2'), codeKey('CБ2'))
  })

  it('год регистрации — по Москве', () => {
    assert.equal(moscowYear(new Date('2026-12-31T20:59:00Z')), 2026)
    assert.equal(moscowYear(new Date('2026-12-31T21:00:00Z')), 2027)
  })
})

describe('Нумерация договоров: следующий номер и проверка ручного', () => {
  it('следующий — по счётчику кода и года; в новом году — с 001; без кода — нет номера', () => {
    assert.equal(lastIssued(COUNTERS, 'АЛИЯ', 2026), 4)
    assert.equal(nextContractNumber(ALIA, COUNTERS, 2026).number, 'АЛИЯ-ДП-26-005')
    assert.equal(nextContractNumber(ALIA, COUNTERS, 2027).number, 'АЛИЯ-ДП-27-001')
    assert.equal(nextContractNumber({ name: 'ЖК Инджой', contract_code: 'ИНДЖОЙ' }, COUNTERS, 2026).number, 'ИНДЖОЙ-ДП-26-001')
    // Код записан латиницей-двойником — счётчик тот же.
    assert.equal(nextContractNumber({ name: 'CITY BAY', contract_code: 'CБ2' }, COUNTERS, 2026).number, 'CБ2-ДП-26-002')
    assert.equal(nextContractNumber({ name: 'ГО', contract_code: null }, COUNTERS, 2026), null)
    assert.equal(nextContractNumber(null, COUNTERS, 2026), null)
  })

  it('ручной номер: свой вид — без вопросов; следующий — без вопросов; чужой код, пропуск и повтор — предупреждения', () => {
    const check = (number, extra = {}) => manualNumberWarnings({ number, object: ALIA, counters: COUNTERS, ...extra })
    assert.deepEqual(check('ДП-45/2026'), [])
    assert.deepEqual(check('АЛИЯ-ДП-26-005'), [])
    assert.match(check('СБ2-ДП-26-002').join(), /не совпадает с кодом объекта «ЖК Алия» — АЛИЯ/)
    const ahead = check('АЛИЯ-ДП-26-009').join()
    assert.match(ahead, /следующий по счётчику — 005/)
    assert.match(ahead, /005–008 останутся невыданными/)
    assert.match(ahead, /продолжится с 010/)
    assert.match(check('АЛИЯ-ДП-26-006').join(), /номер 005 останется невыданным/)
    assert.match(check('АЛИЯ-ДП-26-003').join(), /уже выдавался/)
    // Свой прежний номер при правке договора не переспрашиваем.
    assert.deepEqual(check('АЛИЯ-ДП-26-003', { ownNumber: 'алия-дп-26-3' }), [])
  })

  it('отказ «номер занят» отличается от прочих отказов уникальности договоров', () => {
    assert.ok(isSchemeNumberTaken({ code: '23505', message: 'duplicate key value violates unique constraint "contracts_scheme_number_uniq"' }))
    assert.ok(isSchemeNumberTaken({ code: '23505', message: 'duplicate key' }))
    assert.ok(!isSchemeNumberTaken({ code: '23505', message: 'duplicate key value violates unique constraint "uq_contracts_amendment_number"' }))
    assert.ok(!isSchemeNumberTaken({ code: '23505', message: 'duplicate key value violates unique constraint "contracts_display_id_key"' }))
    assert.ok(!isSchemeNumberTaken({ code: '23514', message: 'check' }))
  })
})

describe('Нумерация договоров: полный номер без повторов', () => {
  it('одинаковы: регистр, пробелы, «№», кавычки, латиница-двойник, «Ё»; номер по схеме — и ведущие нули', () => {
    const same = (a, b) => assert.equal(fullNumberKey(a), fullNumberKey(b), `${a} = ${b}`)
    same('СУ10-12/26', 'су10 - 12 / 26')
    same('СУ10-12/26', '№ СУ10-12/26')
    same('СУ10-12/26', '«CУ10-12/26»') // C — латинская
    same('Объём-1', 'объем-1')
    same('СУ10\u00a012', 'СУ10\u200b12')
    same('АЛИЯ-ДП-26-001', '№ алия-дп-26-1')
    assert.equal(fullNumberKey('АЛИЯ-ДП-26-001'), 'АЛИЯ|2026|1')
    assert.equal(fullNumberKey('АЛИЯ-ДП-26-001'), numberKey('АЛИЯ-ДП-26-001'))
  })

  it('разные номера не склеиваются: дефис, дробь, точка и ведущие нули номера не по схеме значимы', () => {
    for (const [a, b] of [['12/26', '12-26'], ['1.2', '12'], ['007', '7'], ['АЛИЯ-ДП-26-001', 'АЛИЯ-ДП-27-001'],
      ['КИНГ-ДП-26-001', 'ИНДЖОЙ-ДП-26-001']]) {
      assert.notEqual(fullNumberKey(a), fullNumberKey(b), `${a} ≠ ${b}`)
    }
  })

  it('номера нет: пусто, «б/н», «без номера», прочерк', () => {
    for (const s of [null, undefined, '', '  ', '№', '-', '—', 'б/н', 'Б/Н', 'бн', 'б.н.', '№ б/н', 'без номера', 'Без Номера']) {
      assert.equal(fullNumberKey(s), null, String(s))
    }
    assert.notEqual(fullNumberKey('б/н-1'), null)
  })

  it('«б/н» и «без номера» с «от <дата>» — тоже без номера; с другим хвостом — номер', () => {
    for (const s of ['б/н от 01.02.2026', 'Б/Н от 5 мая 2026 г.', 'без номера от 05.05.26', 'б.н. от «05» мая 2026 года', 'б/н от 2026-02-01г.']) {
      assert.equal(fullNumberKey(s), null, s)
    }
    for (const s of ['б/н-1', 'б/н от Альфы', '12 от 01.02.2026', 'БН-5 от 01.02.2026']) assert.notEqual(fullNumberKey(s), null, s)
  })

  it('«Ё» в коде объекта остаётся «Ё» и с «№»; «|» в номере не по схеме не похож на служебный ключ', () => {
    for (const s of ['№ ЁЛКА-ДП-26-001', '«ёлка - ДП - 26 - 1»']) assert.equal(fullNumberKey(s), fullNumberKey('ЁЛКА-ДП-26-001'), s)
    assert.equal(fullNumberKey('№ ЁЛКА-ДП-26-001'), 'ЁЛКА|2026|1')
    assert.equal(fullNumberKey('X|2026|0'), 'Х¦2026¦0')
  })

  it('ДР, ДА и ДУ — не по схеме подряда: обычные номера, ведущие нули значимы', () => {
    for (const s of ['АЛИЯ-ДР-26-001', 'АЛИЯ-ДА-26-001', 'АЛИЯ-ДУ-26-001']) {
      assert.equal(parseContractNumber(s), null, s)
      assert.equal(fullNumberKey(s), s, s)
    }
    assert.notEqual(fullNumberKey('АЛИЯ-ДР-26-1'), fullNumberKey('АЛИЯ-ДР-26-001'))
  })

  it('номер занят: по схеме — навсегда, прочий — пока договор не удалён; серия — «КОД|ГГГГ»', () => {
    assert.deepEqual([holdsNumber('АЛИЯ|2026|1', true), holdsNumber('СУ-1', true), holdsNumber('СУ-1'), holdsNumber(null)], [true, false, true, false])
    assert.deepEqual([numberSeries('АЛИЯ|2026|12'), numberSeries('СУ-1'), numberSeries(null)], ['АЛИЯ|2026', 'СУ-1', null])
  })

  it('следующий свободный: занятые после счётчика пропускаются; нет кода — null; серия закончилась — exhausted', () => {
    const taken = new Set(['АЛИЯ|2026|5', 'АЛИЯ|2026|6'])
    assert.equal(nextFreeNumber(ALIA, COUNTERS, (k) => taken.has(k), 2026).number, 'АЛИЯ-ДП-26-007')
    assert.equal(nextFreeNumber({ name: 'Без кода' }, COUNTERS, () => false, 2026), null)
    const full = [{ code_key: 'АЛИЯ', year: 2026, last_number: 999_999 }]
    assert.deepEqual([nextFreeNumber(ALIA, full, () => false, 2026).number, nextFreeNumber(ALIA, full, () => false, 2026).exhausted], [null, true])
  })

  it('отказы сервера: «занят» и «уже не следующий» отличаются от прочих', () => {
    assert.equal(isNumberTaken({ code: '23505', details: 'contract_number_taken', message: 'Номер «СУ-1» уже есть у договора ID 12' }), true)
    assert.equal(isNumberTaken({ code: '23505', message: 'duplicate key value violates unique constraint "contracts_scheme_number_uniq"' }), false)
    assert.equal(isNumberStale({ code: 'OSP_NUMBER_STALE', details: 'АЛИЯ-ДП-26-006' }), true)
    for (const e of [null, undefined, { code: '42501' }]) assert.deepEqual([isNumberTaken(e), isNumberStale(e)], [false, false])
  })
})

describe('Запись с подставленным номером', () => {
  const TAKEN = { code: '23505', details: 'contract_number_taken', message: 'занят' }
  // refused — номера, которые сервер не принимает: номер → отказ.
  const run = async ({ refused, fresh, ...rest }) => {
    const saved = []
    let asked = 0
    const res = await saveWithNextNumber({
      number: 'А-1',
      save: async (n) => { saved.push(n); return refused[n] ? { data: null, error: refused[n] } : { data: { id: 'x' }, error: null } },
      next: async () => { asked += 1; const v = fresh.shift(); if (v instanceof Error) throw v; return v },
      ...rest,
    })
    return { ...res, saved, asked }
  }

  it('номер свободен — одна запись, без замены', async () => {
    const r = await run({ refused: {}, fresh: [] })
    assert.deepEqual([r.saved, r.asked, r.number, r.renumbered, r.error, r.data], [['А-1'], 0, 'А-1', null, null, { id: 'x' }])
    assert.equal(renumberedText(r.renumbered), '')
  })

  it('номер ушёл — берётся следующий, и так до свободного; «уже не следующий» называет номер сам', async () => {
    const r = await run({ refused: { 'А-1': TAKEN, 'А-2': TAKEN }, fresh: ['А-2', 'А-3'] })
    assert.deepEqual([r.saved, r.renumbered], [['А-1', 'А-2', 'А-3'], { from: 'А-1', to: 'А-3' }])
    assert.equal(renumberedText(r.renumbered), 'Номер А-1 успел получить другой договор — этому договору присвоен А-3.')
    const stale = await run({ refused: { 'А-1': { code: 'OSP_NUMBER_STALE', details: 'А-5' } }, fresh: [] })
    assert.deepEqual([stale.saved, stale.asked], [['А-1', 'А-5'], 0])
  })

  it('следующего нет — запись без номера; то же, что было, или нет ответа — первый отказ', async () => {
    const none = await run({ refused: { 'А-1': TAKEN }, fresh: [null] })
    assert.deepEqual([none.saved, none.renumbered], [['А-1', null], { from: 'А-1', to: null }])
    assert.match(renumberedText(none.renumbered), /сохранено без номера/)
    for (const fresh of [['А-1'], [new Error('нет сети')]]) {
      const r = await run({ refused: { 'А-1': TAKEN }, fresh })
      assert.deepEqual([r.saved, r.error], [['А-1'], TAKEN])
    }
  })

  it('прочий отказ не повторяется; номер человека (tries: 1) не меняется; попыток не больше пяти', async () => {
    const other = { code: '23514', message: 'check' }
    assert.deepEqual((await run({ refused: { 'А-1': other }, fresh: ['А-2'] })).error, other)
    const own = await run({ refused: { 'А-1': TAKEN }, fresh: ['А-2'], tries: 1 })
    assert.deepEqual([own.saved, own.asked, own.error], [['А-1'], 0, TAKEN])
    const all = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`А-${i + 1}`, TAKEN]))
    const many = await run({ refused: all, fresh: ['А-2', 'А-3', 'А-4', 'А-5', 'А-6', 'А-7'] })
    assert.deepEqual([many.saved.length, many.error], [5, TAKEN])
  })
})

describe('Клиент следующего номера', () => {
  const client = (status, body, seen = []) => createContractNumbersClient({
    fetchImpl: async (url, init) => { seen.push([url, init.headers.authorization]); return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }) },
    getToken: async () => 'токен',
  })

  it('номер или причина; заявка, которую правят, — в запросе', async () => {
    const seen = []
    assert.deepEqual(await client(200, { number: 'АЛИЯ-ДП-26-005', code: 'АЛИЯ', year: 2026 }, seen).next('o 1', { requestId: 'r1' }),
      { number: 'АЛИЯ-ДП-26-005', code: 'АЛИЯ', year: 2026 })
    assert.deepEqual(seen, [['/api/contract-numbers/next?object_id=o+1&request_id=r1', 'Bearer токен']])
    for (const reason of ['no_object', 'no_code', 'exhausted', 'has_contract']) {
      assert.deepEqual(await client(200, { number: null, reason }).next('o1'), { number: null, reason })
    }
  })

  it('отказ сервера — его текстом; страница вместо ответа и нет сети — тоже отказ, а не «номера нет»', async () => {
    await assert.rejects(client(403, { error: 'Нет права', code: 'forbidden' }).next('o1'), { status: 403, code: 'forbidden', message: 'Нет права' })
    await assert.rejects(client(404, 'нет').next('o1'), { status: 404 })
    for (const body of ['<!doctype html>', {}, { number: null, reason: 'иное' }]) await assert.rejects(client(200, body).next('o1'), { status: 0 })
    const broken = createContractNumbersClient({ fetchImpl: async () => { throw new TypeError('fetch failed') } })
    await assert.rejects(broken.next('o1'), { status: 0, message: 'Сервер недоступен' })
  })
})

describe('Импорт договоров: повтор номера', () => {
  let imp
  before(async () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-contracts-number-')), 'contractsImport.mjs')
    await esbuild.build({
      entryPoints: [path.join(REPO, 'src', 'utils', 'contractsImport.js')],
      bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', external: ['xlsx'], absWorkingDir: REPO,
    })
    fs.writeFileSync(out, fs.readFileSync(out, 'utf8')
      .replaceAll('from "xlsx"', `from ${JSON.stringify(pathToFileURL(path.join(REPO, 'node_modules', 'xlsx', 'xlsx.mjs')).href)}`))
    imp = await import(pathToFileURL(out).href)
  })
  const docs = [
    { id: 'c1', display_id: 11, record_type: 'dp', contract_number: 'СУ10-12/26', deleted_at: null },
    { id: 'c2', display_id: 12, record_type: 'dp', contract_number: 'АЛИЯ-ДП-26-003', deleted_at: '2026-12-01' },
    { id: 'c3', display_id: 13, record_type: 'dp', contract_number: 'УД-7', deleted_at: '2026-12-01' },
    { id: 'c4', display_id: 14, record_type: 'dp', contract_number: 'б/н', deleted_at: null },
    { id: 'c5', display_id: 15, record_type: 'ds', contract_number: '5', deleted_at: null },
  ]
  const ctx = (extra = {}) => ({
    docIndex: { byId: new Map(), byDisplayId: new Map(), childrenOf: new Map() },
    cpByInn: new Map([['123456789012', ['cp-1']]]), cpByName: new Map(), cpDeletedByInn: new Map(), cpDeletedByName: new Map(),
    objByName: new Map([['жк алия', ['obj-1']]]), lawyers: [], existingNumbers: new Set(['СУ10-12/26']), amendmentNumbers: new Set(), ...extra,
  })
  const row = (number) => ({
    record_type: 'Договор', contract_number: number, contract_date: '15.02.2026', status: 'В работе', counterparty_inn: '123456789012', object_name: 'ЖК Алия',
  })

  it('занятые номера: живые договоры и номера по схеме из «Удалённых»; «б/н», ДС и прочие удалённые — нет', () => {
    const owners = imp.contractNumberOwners(docs)
    assert.deepEqual([...owners.values()], ['у договора ID 11', 'у договора ID 12 (в «Удалённых»)'])
  })

  it('повтор — ошибка строки с ID договора, в том числе в другом написании; свободный и пустой проходят', () => {
    const auto = () => ctx({ numberOwners: imp.contractNumberOwners(docs) })
    const repeat = imp.validateRow(row('№ су10-12/26'), auto())
    assert.deepEqual(repeat.errors, [{ key: 'contract_number', message: 'Номер «№ су10-12/26» уже есть у договора ID 11' }])
    assert.match(imp.validateRow(row('АЛИЯ-ДП-26-3'), auto()).errors[0].message, /ID 12 \(в «Удалённых»\)/)
    for (const [number, saved] of [['УД-7', 'УД-7'], ['НОВЫЙ-1', 'НОВЫЙ-1'], ['', null]]) {
      const res = imp.validateRow(row(number), auto())
      assert.deepEqual(res.errors, [], number)
      assert.equal(res.payload.contract_number, saved)
      for (const gone of ['number_source', 'contract_kind']) assert.equal(gone in res.payload, false, gone)
    }
  })

  it('прежний портал (номера проверяет база): повтор — предупреждение, как раньше', () => {
    const res = imp.validateRow(row('СУ10-12/26'), ctx())
    assert.deepEqual(res.errors, [])
    assert.deepEqual(res.warnings.map((w) => w.type), ['dup_number'])
  })

  it('номер далеко впереди счётчика — предупреждение; подряд идущие номера файла и номера не по схеме — нет', () => {
    const c = ctx({ numberCounters: COUNTERS, numberSeen: new Map() })
    const types = (number) => imp.validateRow(row(number), c).warnings.map((w) => w.type)
    assert.deepEqual(types('АЛИЯ-ДП-26-104'), []) // счётчик 4
    assert.deepEqual(types('АЛИЯ-ДП-26-204'), [], 'ряд продолжает номер из предыдущей строки')
    assert.deepEqual(types('АЛИЯ-ДП-26-999'), ['far_number'])
    assert.deepEqual(types('АЛИЯ-ДП-26-998'), ['far_number'], 'опечатка ряд не продолжает')
    assert.deepEqual(types('СУ10-5000'), [])
    assert.deepEqual(imp.validateRow(row('АЛИЯ-ДП-26-999'), ctx()).warnings, [], 'счётчики не прочитались — предупреждения нет')
  })

  it('«Вид договора» в старом файле не мешает: колонка не читается', () => {
    assert.equal(imp.TEMPLATE_HEADERS.includes('Вид договора'), false)
    const { colIndexByKey, positional } = imp.mapHeaderRow([...imp.TEMPLATE_HEADERS, 'Вид договора'])
    assert.equal(positional, false)
    assert.deepEqual(Object.values(colIndexByKey), imp.TEMPLATE_HEADERS.map((_, i) => i))
  })
})
