// focus_data по контракту этапа 2 и согласованность с моделью интерфейса FocusReport (src/components/counterparty/focus/focusModel.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { FOCUS_DATA_KEYS, UNNAMED_FILE, buildFocusData, canonicalMoney, comparableFocusData, safeFileName, sourceKind } from '../../server/osp-api/src/lib/focus/focusData.js'
import { CHECK_TONE_RULES, checkTone } from '../../server/osp-api/src/lib/focus/fields.js'
import {
  formatCalendarDate, formatCompactMoney, formatExactMoney, formatNumber, formatStaffCount, getVisibleChecks, NO_DATA,
} from '../../src/components/counterparty/focus/focusModel.js'
import { INN_A, OGRNIP_A, OGRN_A, focusBook, focusCompanyBook, num, text } from './lib/focus-xlsx-builder.mjs'

// Та же проверка денег, что и в модели интерфейса (MONEY_PATTERN не экспортируется).
const MONEY = /^(-?)(\d+)(?:\.(\d+))?$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

async function fullRow() {
  const book = focusBook([{
    A: text('ООО «Ромашка»'), B: text(INN_A), E: text('Общество с ограниченной ответственностью «Ромашка»'), F: text('Действует'),
    G: num('42005'), H: text('01.02.2030'), I: text('Строительство зданий'), J: text('41.20'), K: text('Малое предприятие'), L: num('120'),
    T: num('10000'), Y: num('2023'), Z: num('327500'), AA: num('1.5'), AB: num('-12'), AC: text('1250,40'), AD: num('2'),
    AE: num('100'), AF: num('3'), AG: num('0'), AH: num('0'),
    BD: text('Активность в течение года\nДругая отметка'), BE: text('Первая строка\nВторая строка'),
  }])
  const res = await parseFocusWorkbook(book)
  assert.equal(res.ok, true)
  assert.deepEqual(res.rows[0].errors, [])
  return res.rows[0]
}

describe('buildFocusData', () => {
  it('ключи ровно company, checks, finance, arbitration, enforcement, source; в source нет jobId', async () => {
    const data = buildFocusData(await fullRow(), { fileName: 'Мои_контрагенты-2026-12-17.xlsx', sheet: 'Список организаций' })
    assert.deepEqual(Object.keys(data), [...FOCUS_DATA_KEYS])
    assert.deepEqual(data.source, { fileName: 'Мои_контрагенты-2026-12-17.xlsx', sheet: 'Список организаций', row: 2, kind: 'registry' })
    assert.deepEqual(Object.keys(data.company), ['status', 'registeredOn', 'liquidatedOn', 'okvedCode', 'okvedName', 'smeCategory', 'staff', 'authorizedCapital', 'otherInfo'])
    assert.deepEqual(Object.keys(data.finance), ['year', 'revenue', 'netProfit', 'balance'])
    assert.deepEqual(Object.keys(data.arbitration), ['defendant', 'plaintiff'])
    assert.deepEqual(Object.keys(data.arbitration.defendant), ['count', 'amount'])
    assert.deepEqual(Object.keys(data.enforcement), ['count', 'amount'])
    for (const key of ['name', 'inn', 'kpp', 'ogrn']) assert.ok(!(key in data.company), `${key} — из колонок карточки`)
  })
  it('значения: деньги — строки в рублях, даты — YYYY-MM-DD, счётчики — целые, пусто — null', async () => {
    const data = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'Список организаций' })
    assert.deepEqual(data.company, {
      status: 'Действует', registeredOn: '2015-01-01', liquidatedOn: '2030-02-01', okvedCode: '41.20', okvedName: 'Строительство зданий',
      smeCategory: 'Малое предприятие', staff: 120, authorizedCapital: '10000', otherInfo: 'Первая строка\nВторая строка',
    })
    assert.deepEqual(data.finance, { year: 2023, revenue: '1500', netProfit: '-12000', balance: '327500000' })
    assert.deepEqual(data.arbitration, { defendant: { count: 3, amount: '100000' }, plaintiff: { count: 0, amount: '0' } })
    assert.deepEqual(data.enforcement, { count: 2, amount: '1250.40' })
    assert.deepEqual(data.checks, [{ text: 'Активность в течение года', tone: 'positive' }, { text: 'Другая отметка', tone: 'neutral' }])
  })
  it('пустая строка: все значения null, отметки — []', async () => {
    const res = await parseFocusWorkbook(focusBook([{ B: text(INN_A) }]))
    const data = buildFocusData(res.rows[0], { fileName: 'a.xlsx', sheet: res.sheet })
    assert.deepEqual(Object.values(data.company), Array(9).fill(null))
    assert.deepEqual(data.checks, [])
    assert.deepEqual(data.finance, { year: null, revenue: null, netProfit: null, balance: null })
    assert.deepEqual(JSON.parse(JSON.stringify(data)), data, 'значение целиком сериализуется в jsonb')
  })
  it('значения соответствуют модели интерфейса FocusReport', async () => {
    const data = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'Список организаций' })
    const moneys = [data.company.authorizedCapital, data.finance.revenue, data.finance.netProfit, data.finance.balance,
      data.arbitration.defendant.amount, data.arbitration.plaintiff.amount, data.enforcement.amount]
    for (const m of moneys) {
      assert.match(m, MONEY)
      assert.notEqual(formatExactMoney(m), NO_DATA)
      assert.notEqual(formatCompactMoney(m), NO_DATA)
    }
    for (const d of [data.company.registeredOn, data.company.liquidatedOn]) {
      assert.match(d, DATE)
      assert.notEqual(formatCalendarDate(d), NO_DATA)
    }
    assert.notEqual(formatStaffCount(data.company.staff), NO_DATA)
    assert.notEqual(formatNumber(data.arbitration.defendant.count), NO_DATA)
    const { visible } = getVisibleChecks(data.checks)
    assert.deepEqual(visible.map((c) => c.tone), ['positive', 'neutral'])
    for (const tone of data.checks.map((c) => c.tone)) assert.ok(['critical', 'warning', 'positive', 'neutral'].includes(tone))
    // Поля FocusCompany из typedef модели: четыре — из колонок карточки, остальные — в company.
    const modelCompanyKeys = ['name', 'inn', 'kpp', 'ogrn', 'status', 'registeredOn', 'liquidatedOn', 'okvedCode', 'okvedName', 'smeCategory', 'staff', 'authorizedCapital', 'otherInfo']
    assert.deepEqual(modelCompanyKeys.filter((k) => !['name', 'inn', 'kpp', 'ogrn'].includes(k)), Object.keys(data.company))
  })
  it('buildFocusData не делит объекты со строкой результата', async () => {
    const row = await fullRow()
    const data = buildFocusData(row, { fileName: 'a.xlsx', sheet: 'S' })
    data.company.status = 'изменено'
    data.checks[0].text = 'изменено'
    assert.equal(row.values.company.status, 'Действует')
    assert.equal(row.values.checks[0].text, 'Активность в течение года')
  })
  it('название листа: без управляющих знаков и не длиннее предела', async () => {
    const row = await fullRow()
    assert.equal(buildFocusData(row, { fileName: 'a.xlsx', sheet: ' Список\u0000 организаций\u202e ' }).source.sheet, 'Список организаций')
    assert.equal([...buildFocusData(row, { fileName: 'a.xlsx', sheet: 'л'.repeat(300) }).source.sheet].length, 100)
  })
  it('имя файла: без пути и скрытых знаков, укорочено, пустое — запасное', () => {
    assert.equal(safeFileName('C:\\Users\\x\\Мои контрагенты.xlsx'), 'Мои контрагенты.xlsx')
    assert.equal(safeFileName('../../etc/passwd'), 'passwd')
    assert.equal(safeFileName('a\u0000b\u202ec.xlsx'), 'abc.xlsx')
    assert.equal([...safeFileName('я'.repeat(500))].length, 200)
    assert.equal(safeFileName(''), UNNAMED_FILE)
    assert.equal(safeFileName(null), UNNAMED_FILE)
    assert.equal(safeFileName('dir/'), UNNAMED_FILE)
  })
})

describe('source.kind (вид выгрузки)', () => {
  it('реестровая — registry по умолчанию; детальная — company; неизвестный вид — ошибка программы', async () => {
    const row = await fullRow()
    assert.equal(buildFocusData(row, { fileName: 'a.xlsx', sheet: 'S' }).source.kind, 'registry')
    assert.equal(buildFocusData(row, { fileName: 'a.xlsx', sheet: 'S', kind: 'company' }).source.kind, 'company')
    assert.throws(() => buildFocusData(row, { fileName: 'a.xlsx', sheet: 'S', kind: 'другое' }), /Неизвестный вид выгрузки/)
  })
  it('sourceKind: отчёт без ключа (прежнего выпуска), с чужим значением или пустой — registry', () => {
    assert.equal(sourceKind({ source: { fileName: 'a' } }), 'registry')
    assert.equal(sourceKind({ source: { kind: 'company' } }), 'company')
    assert.equal(sourceKind({ source: { kind: 'registry' } }), 'registry')
    assert.equal(sourceKind({ source: { kind: 'что-то' } }), 'registry')
    assert.equal(sourceKind({}), 'registry')
    assert.equal(sourceKind(null), 'registry')
  })
  it('focus_data детальной выгрузки — те же ключи и вид значений, что у реестровой; вид в сравнение не входит', async () => {
    const res = await parseFocusWorkbook(focusCompanyBook(), { reportDate: '2026-12-22' })
    assert.equal(res.ok, true)
    const data = buildFocusData(res.rows[0], { fileName: 'Ромашка-1990000001011-2026-12-22.xlsx', sheet: res.sheet, kind: res.kind })
    assert.deepEqual(Object.keys(data), [...FOCUS_DATA_KEYS])
    assert.deepEqual(Object.keys(data.company), ['status', 'registeredOn', 'liquidatedOn', 'okvedCode', 'okvedName', 'smeCategory', 'staff', 'authorizedCapital', 'otherInfo'])
    assert.equal(data.source.kind, 'company')
    assert.equal(data.source.row, 1)
    assert.equal(data.source.sheet, 'Сводка и история')
    for (const amount of [data.finance.balance, data.finance.revenue, data.finance.netProfit, data.company.authorizedCapital, data.arbitration.defendant.amount]) assert.match(amount, MONEY)
    assert.ok(!('details' in data), 'расширенные сведения — не в focus_data (колонка focus_details)')
    const asRegistry = buildFocusData(res.rows[0], { fileName: 'a.xlsx', sheet: 'S', kind: 'registry' })
    assert.equal(comparableFocusData(data), comparableFocusData(asRegistry), 'source.kind — часть source, в сравнение блока не входит')
  })
})

describe('comparableFocusData', () => {
  it('не зависит от source, порядка ключей и null/отсутствия ключа', async () => {
    const row = await fullRow()
    const a = buildFocusData(row, { fileName: 'a.xlsx', sheet: 'S' })
    const b = buildFocusData({ ...row, row: 77 }, { fileName: 'b.xlsx', sheet: 'Другой лист' })
    assert.equal(comparableFocusData(a), comparableFocusData(b))
    // Как вернёт jsonb: другой порядок ключей, нулевое поле может отсутствовать.
    const reordered = JSON.parse(JSON.stringify({ source: { fileName: 'z', jobId: 'x' }, ...Object.fromEntries(Object.entries(a).reverse()) }))
    reordered.company = Object.fromEntries(Object.entries(reordered.company).reverse())
    assert.equal(comparableFocusData(reordered), comparableFocusData(a))
    const withoutNull = structuredClone(a)
    delete withoutNull.company.liquidatedOn
    assert.equal(comparableFocusData(withoutNull), comparableFocusData({ ...a, company: { ...a.company, liquidatedOn: null } }))
  })
  it('любое различие значений, текста и порядка отметок, null против 0 — различие; тон отметок в сравнение не входит', async () => {
    const a = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'S' })
    const change = (fn) => { const c = structuredClone(a); fn(c); return comparableFocusData(c) }
    const base = comparableFocusData(a)
    assert.notEqual(change((c) => { c.finance.balance = '327500001' }), base)
    assert.notEqual(change((c) => { c.finance.balance = null }), base)
    assert.notEqual(change((c) => { c.arbitration.plaintiff.count = null }), base, '0 и пусто различаются')
    assert.notEqual(change((c) => { c.checks.reverse() }), base)
    assert.notEqual(change((c) => { c.checks[1].text += '!' }), base, 'другой текст отметки — различие')
    assert.notEqual(change((c) => { c.checks.pop() }), base, 'меньше отметок — различие')
    // Тон вычисляется по правилам CHECK_TONE_RULES, которые расширяют: повторная выгрузка той же даты после обновления правил — то же содержание.
    const tones = a.checks.map((c) => c.tone)
    assert.equal(change((c) => { c.checks[1].tone = tones[1] === 'warning' ? 'neutral' : 'warning' }), base, 'другой тон одной отметки — то же значение')
    assert.equal(change((c) => { for (const check of c.checks) check.tone = 'warning' }), base, 'другой тон всех отметок — то же значение')
    assert.equal(change((c) => { for (const check of c.checks) delete check.tone }), base, 'сохранённая отметка без тона — то же значение')
    assert.notEqual(change((c) => { c.company.otherInfo += ' ' }), base)
    assert.equal(typeof base, 'string')
    assert.ok(!base.includes('fileName'))
  })
})

describe('comparableFocusData: реквизиты и деньги', () => {
  it('ogrn и полное наименование входят в сравнимое значение; пусто, null и отсутствие — одно и то же', async () => {
    const fd = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'S' })
    const base = comparableFocusData(fd)
    assert.equal(comparableFocusData(fd, {}), base)
    assert.equal(comparableFocusData(fd, null), base)
    assert.equal(comparableFocusData(fd, { ogrn: null, fullName: '' }), base)
    assert.equal(comparableFocusData(fd, { ogrn: '  ', fullName: undefined }), base)
    const withOgrn = comparableFocusData(fd, { ogrn: OGRN_A })
    assert.notEqual(withOgrn, base)
    assert.notEqual(comparableFocusData(fd, { ogrn: OGRN_A, fullName: 'Общество «Ромашка»' }), withOgrn)
    assert.notEqual(comparableFocusData(fd, { ogrn: OGRNIP_A }), withOgrn)
    assert.equal(comparableFocusData(fd, { ogrn: OGRN_A }), withOgrn)
    // Новое значение из строки против сохранённого из колонок: те же значения — то же сравнимое значение.
    const stored = JSON.parse(JSON.stringify({ ...fd, source: { fileName: 'z', sheet: 'Z', row: 9, jobId: 'x' } }))
    assert.equal(comparableFocusData(stored, { ogrn: OGRN_A, fullName: 'Общество' }), comparableFocusData(fd, { ogrn: OGRN_A, fullName: 'Общество' }))
  })
  it('деньги сравниваются по значению: «1250.40» и «1250.4» — одно и то же, различие в значении — различие', async () => {
    const fd = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'S' })
    const withMoney = (m) => ({ ...fd, enforcement: { ...fd.enforcement, amount: m }, finance: { ...fd.finance, balance: m }, arbitration: { ...fd.arbitration, plaintiff: { count: 1, amount: m } } })
    assert.equal(comparableFocusData(withMoney('1250.40')), comparableFocusData(withMoney('1250.4')))
    assert.equal(comparableFocusData(withMoney('1250.00')), comparableFocusData(withMoney('1250')))
    assert.equal(comparableFocusData(withMoney('-0.0')), comparableFocusData(withMoney('0')))
    assert.notEqual(comparableFocusData(withMoney('1250.4')), comparableFocusData(withMoney('1250.41')))
    assert.notEqual(comparableFocusData(withMoney('0')), comparableFocusData(withMoney(null)), '0 и пусто различаются')
    assert.notEqual(comparableFocusData(withMoney('-5')), comparableFocusData(withMoney('5')))
  })
  it('текстовые поля, похожие на сумму, не нормализуются', async () => {
    const fd = buildFocusData(await fullRow(), { fileName: 'a.xlsx', sheet: 'S' })
    const a = { ...fd, company: { ...fd.company, otherInfo: '12.50' } }
    const b = { ...fd, company: { ...fd.company, otherInfo: '12.5' } }
    assert.notEqual(comparableFocusData(a), comparableFocusData(b))
    assert.equal(canonicalMoney('007.500'), '7.5')
    assert.equal(canonicalMoney('abc'), 'abc')
    assert.equal(canonicalMoney(null), null)
  })
})

describe('тон отметок', () => {
  it('единственное подтверждённое правило; подстроки не ищутся', () => {
    assert.deepEqual(CHECK_TONE_RULES.map((r) => [r.text, r.tone]), [['Активность в течение года', 'positive']])
    assert.equal(checkTone('Активность в течение года'), 'positive')
    assert.equal(checkTone('  АКТИВНОСТЬ\u00a0в течение  года '), 'positive')
    for (const other of ['Активность в течение года!', 'Нет активности в течение года', 'Активность', 'Банкротство', '']) assert.equal(checkTone(other), 'neutral', other)
  })
})
