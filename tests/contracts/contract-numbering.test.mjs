// Нумерация договоров по объектам: правила номера КОД-ДП-ГГ-NNN (src/utils/contractNumbering.js). Совпадение ключей с базой —
// tests/tender/contract-numbering-db.test.mjs, форма и окно «Нумерация договоров» — tests/tender/contract-numbering.test.mjs.
import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import {
  codeKey, codeProblem, cleanCode, formatContractNumber, fullNumberKey, isNumberLocked, isNumberRepeat, isSchemeNumberTaken, lastIssued,
  manualNumberWarnings, moscowYear, nextContractNumber, numberAutoEnabled, numberKey, parseContractNumber,
} from '../../src/utils/contractNumbering.js'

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

// Миграция 20270429: номер присваивает база, полный номер не повторяется. Ключ базы сверяет tests/tender/contract-number-auto-db.test.mjs.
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

  it('номер присваивает база — по колонке в выборке; закрыт у присвоенных, вписанных администратором и пришедших из заявки', () => {
    assert.equal(numberAutoEnabled([{ id: 1 }, { id: 2, number_source: null }]), true)
    assert.equal(numberAutoEnabled([{ id: 1 }]), false)
    assert.equal(numberAutoEnabled(null), false)
    for (const s of ['scheme', 'manual', 'request']) assert.equal(isNumberLocked({ number_source: s }), true, s)
    for (const s of ['import', null, undefined]) assert.equal(isNumberLocked({ number_source: s }), false, String(s))
    assert.equal(isNumberLocked(null), false)
  })

  it('отказ «номер уже есть» отличается от имени индекса', () => {
    assert.equal(isNumberRepeat({ code: '23505', message: 'Номер «СУ-1» уже есть у договора ID 12. Номера договоров не повторяются' }), true)
    assert.equal(isNumberRepeat({ code: '23505', message: 'duplicate key value violates unique constraint "contracts_scheme_number_uniq"' }), false)
    assert.equal(isNumberRepeat({ code: '42501', message: 'Номер этого договора меняет администратор' }), false)
    assert.equal(isNumberRepeat(null), false)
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

  it('повтор — ошибка строки с ID договора, в том числе в другом написании; свободный и пустой проходят, источник — импорт', () => {
    const auto = () => ctx({ numberOwners: imp.contractNumberOwners(docs) })
    const repeat = imp.validateRow(row('№ су10-12/26'), auto())
    assert.deepEqual(repeat.errors, [{ key: 'contract_number', message: 'Номер «№ су10-12/26» уже есть у договора ID 11' }])
    assert.match(imp.validateRow(row('АЛИЯ-ДП-26-3'), auto()).errors[0].message, /ID 12 \(в «Удалённых»\)/)
    for (const [number, saved] of [['УД-7', 'УД-7'], ['НОВЫЙ-1', 'НОВЫЙ-1'], ['', null]]) {
      const res = imp.validateRow(row(number), auto())
      assert.deepEqual(res.errors, [], number)
      assert.equal(res.payload.contract_number, saved)
      assert.equal(res.payload.number_source, 'import')
    }
  })

  it('миграции нет: повтор — прежнее предупреждение, колонки number_source в записи нет', () => {
    const res = imp.validateRow(row('СУ10-12/26'), ctx())
    assert.deepEqual(res.errors, [])
    assert.deepEqual(res.warnings.map((w) => w.type), ['dup_number'])
    assert.equal('number_source' in res.payload, false)
  })
})
