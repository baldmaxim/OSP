// Разбор и размер части карточки компании «Контур.Фокуса», правки по судейству (раунд 2, поток разбора): что считается «есть в файле»,
// нечитаемые значения и даты, укладывание в предел, враждебный вход и выбор столбцов. Все данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { jsonbTextBytes } from '../../server/osp-api/src/lib/focus/companyCells.js'
import { reconcileRows } from '../../server/osp-api/src/lib/focus/reconcile.js'
import { DETAILS_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import {
  COMPANY_FOUNDER_INN, COMPANY_INN, COMPANY_KPP, INN_A, arbitrationSheetRows, companyFields, companySummaryRows, financeSheetRows, focusBook,
  empty, focusCompanyBook, formula, num, text,
} from './lib/focus-xlsx-builder.mjs'
import { fileRow } from './lib/focus-rows.mjs'

const REPORT_DATE = '2026-12-22'
const OLDER = '2026-12-10'
const DB_CHECK_BYTES = 4_194_304
const FINANCE_PATHS = ['finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance']

const companyRow = async (options = {}) => {
  const res = await parseFocusWorkbook(focusCompanyBook(options), { reportDate: REPORT_DATE })
  assert.equal(res.ok, true, JSON.stringify(res).slice(0, 500))
  return res.rows[0]
}
const registryRow = async (cells) => {
  const res = await parseFocusWorkbook(focusBook([{ B: text(INN_A), F: text('Действует'), ...cells }]))
  assert.equal(res.ok, true, JSON.stringify(res).slice(0, 500))
  return res.rows[0]
}
const sheet = (head, ...rows) => [head.map(text), ...rows.map((r) => r.map((v) => (v === null ? null : typeof v === 'number' ? num(v) : text(v))))]

// Сверка одной строки с одной карточкой: → { res, card } с применённой записью.
const emptyCard = (inn) => ({ id: 'c0000000-0000-4000-8000-000000000001', inn, kpp: null, ogrn: null, fullName: null, focusReportDate: null, focusData: null })
function apply(card, row, kind, reportDate) {
  const res = reconcileRows({
    rows: [row], reportDate, cards: [card], jobId: '11111111-1111-4111-8111-111111111111', fileName: 'Фокус.xlsx', sheet: 'Лист', kind,
  })
  const next = { ...card }
  for (const u of res.updates) {
    Object.assign(next, { focusData: u.focusData, focusReportDate: reportDate, ogrn: u.ogrn, fullName: u.fullName })
    if (u.focusDetails) next.focusDetails = u.focusDetails
  }
  for (const u of res.detailsOnly) next.focusDetails = u.focusDetails
  return { res, card: next }
}

describe('что есть в файле', () => {
  it('лист «Финансы» только со строками ФНС: finance.* в файле нет, прежние финансы и таблица остаются', async () => {
    const full = await companyRow()
    const fnsOnly = await companyRow({ sheets: { finance: financeSheetRows({ forms: [], fns: { year: 2026, income: 500, expenses: 400 } }) } })
    for (const path of FINANCE_PATHS) {
      assert.ok(full.present.includes(path), path)
      assert.ok(!fnsOnly.present.includes(path), path)
    }
    assert.deepEqual(fnsOnly.details.fns, { year: 2026, incomeThousandRub: 500, expensesThousandRub: 400 })
    assert.ok(!('finance' in fnsOnly.details), 'таблицы на листе нет — прежнюю заменять нечем')
    const first = apply(emptyCard(COMPANY_INN), full, 'company', OLDER)
    const second = apply(first.card, fnsOnly, 'company', REPORT_DATE)
    assert.deepEqual(second.card.focusData.finance, first.card.focusData.finance)
    assert.deepEqual(second.card.focusDetails.finance, full.details.finance)
    assert.deepEqual(second.card.focusDetails.fns, fnsOnly.details.fns)
  })

  it('нечитаемая ячейка реестра убирает из present своё поле и всю его группу, остальные пути остаются', async () => {
    const good = {
      Y: num(2025), Z: num(10), AA: num(20), AB: num(3), AC: num(100), AD: num(1), AE: num(5), AF: num(2), AG: num(6), AH: num(3),
      I: text('Строительство'), J: text('41.20'), L: num(7),
    }
    const cases = [
      [{ Z: text('много') }, FINANCE_PATHS],
      [{ Y: text('позапрошлый') }, FINANCE_PATHS],
      [{ AF: text('пара') }, ['arbitration.defendant.count', 'arbitration.defendant.amount']],
      [{ AG: formula('1+1') }, ['arbitration.plaintiff.count', 'arbitration.plaintiff.amount']],
      [{ AC: text('сто') }, ['enforcement.count', 'enforcement.amount']],
      [{ J: num(43.2) }, ['company.okvedCode', 'company.okvedName']],
      [{ L: text('несколько') }, ['company.staff']],
    ]
    const all = await registryRow(good)
    for (const [bad, gone] of cases) {
      const row = await registryRow({ ...good, ...bad })
      assert.equal(row.warnings.length, 1, JSON.stringify(bad))
      assert.deepEqual(all.present.filter((path) => !row.present.includes(path)).sort(), [...gone].sort(), JSON.stringify(bad))
      // Производства вкладка берёт из части реестра: при нечитаемой ячейке ключа в части нет — прежний останется при слиянии.
      assert.equal(Object.hasOwn(row.details, 'enforcement'), !gone.includes('enforcement.count') && Object.hasOwn(all.details, 'enforcement'), JSON.stringify(bad))
    }
    const first = apply(emptyCard(INN_A), all, 'registry', OLDER)
    const second = apply(first.card, await registryRow({ ...good, Z: text('много'), AA: num(99) }), 'registry', REPORT_DATE)
    assert.deepEqual(second.card.focusData.finance, first.card.focusData.finance, 'группа финансов прежняя целиком')
  })
})

describe('нечитаемые даты и суммы не теряются', () => {
  const summaryWith = (patches) => {
    const rows = companySummaryRows(companyFields())
    for (const [label, column, cell] of patches) rows.find((r) => r[0]?.v === label)[column] = cell
    return rows
  }

  it('«Дата внесения» у учредителя и адреса и прочих строк: замечание и исходный текст — в note стороны или в recordDates', async () => {
    const { details } = await companyRow({
      summaryRows: summaryWith([
        ['Учредители и участники', 2, text('с основания')], ['Юр. адрес', 2, text('не указана')], ['КПП', 3, text('давно')],
        ['Уставный капитал', 2, text('-')],
      ]),
    })
    const founder = details.founders.find((f) => f.inn === COMPANY_FOUNDER_INN)
    assert.equal(founder.since, null)
    assert.equal(founder.note, 'Дата внесения сведений: с основания')
    assert.equal(details.contacts.addressSince, null)
    const of = (label) => details.recordDates.filter((r) => r.label === label)
    assert.deepEqual(of('Юр. адрес').map((r) => r.value), ['Дата внесения сведений: не указана'])
    assert.deepEqual(of('КПП'), [{ label: 'КПП', value: 'Дата первой записи: давно', since: '2019-06-15', firstRecordAt: null }])
    for (const label of ['Учредители и участники', 'Юр. адрес', 'КПП']) {
      assert.ok(details.warnings.some((w) => w.startsWith(`Поле «${label}»`)), `${label}: ${details.warnings.join(' | ')}`)
    }
    assert.ok(!details.warnings.some((w) => w.includes('Уставный капитал')), 'прочерк — не значение')
    assert.ok(details.warnings.every((w) => !/основания|не указана|давно/.test(w)), 'значений в замечаниях нет')
  })

  it('дело с нечитаемыми датой и суммой и без номера остаётся с note; пустая строка и сноска пропускаются', async () => {
    const rows = arbitrationSheetRows([{ date: null, number: '', amount: { t: 's', v: '100 000 долл.' } }])
    rows[1][0] = text('в марте 2025')
    rows.push([null, text('  ')], [text('*Все суммы указаны в рублях.')])
    const { details, values } = await companyRow({ sheets: { defendant: rows, plaintiff: null } })
    assert.equal(details.arbitration.defendant.length, 1)
    const [item] = details.arbitration.defendant
    assert.deepEqual([item.date, item.number, item.amountRub], [null, null, null])
    assert.equal(item.note, 'Дата: в марте 2025\nНачальная сумма иска: 100 000 долл.')
    assert.ok(details.warnings.some((w) => w.includes('значение в столбце «Дата» не распознано')), details.warnings.join(' | '))
    assert.ok(details.warnings.every((w) => !/марте|долл/.test(w)))
    assert.deepEqual(values.arbitration.defendant, { count: 0, amount: '0' })
  })
})

describe('часть карточки компании всегда помещается в предел', () => {
  const size = (details) => jsonbTextBytes({ ...details, reportDate: REPORT_DATE })
  const long = (prefix, n) => `${prefix} ${'ж'.repeat(n)}`
  const licenses = (n, fields) => Array.from({ length: n }, (_, i) => ({ number: `Х-${i}`, ...fields(i) }))
  const companyFileRow = (details) => fileRow({ inn: INN_A, innRaw: INN_A, details, present: [] })
  const part = (lists) => ({ version: 2, warnings: [], truncated: {}, ...lists })

  it('разбор: 60 лицензий с длинными адресами — не company_too_large, самые длинные тексты укорочены (truncated.strings)', async () => {
    const rows = [['№', 'Адреса', 'Другие данные']]
    for (let i = 0; i < 60; i++) rows.push([`Х-${i}`, long(`Адрес ${i}`, 18_000), long(`Прочее ${i}`, 15_000)])
    const { details } = await companyRow({ sheets: { licenses: sheet(...rows) } })
    assert.ok(size(details) <= DETAILS_LIMITS.totalBytes, String(size(details)))
    assert.ok(size(details) > DETAILS_LIMITS.totalBytes - 100_000, 'укорочено не больше, чем нужно')
    assert.equal(details.licenses.length, 60)
    assert.ok(details.licenses[59].addresses.startsWith('Адрес 59 '))
    assert.ok(details.truncated.strings >= 60, String(details.truncated.strings))
    assert.ok(details.arbitration.defendant.length > 0, 'дела не убраны')
  })

  // Прежняя часть (лицензии ≈2,8 МБ) и новый файл с большим лизингом: каждая по отдельности в пределе, вместе — нет.
  const check = (prevLists, nextLists) => {
    const prev = part(prevLists)
    const next = part(nextLists)
    const copies = structuredClone({ prev, next })
    const first = apply(emptyCard(INN_A), companyFileRow(prev), 'company', OLDER)
    const second = apply(first.card, companyFileRow(next), 'company', REPORT_DATE)
    const merged = second.card.focusDetails
    assert.ok(jsonbTextBytes(merged) <= DETAILS_LIMITS.totalBytes, String(jsonbTextBytes(merged)))
    assert.ok(jsonbTextBytes(merged) <= DB_CHECK_BYTES)
    assert.deepEqual({ prev, next }, copies, 'строки разбора и прежняя часть не меняются')
    const again = apply(second.card, companyFileRow(next), 'company', REPORT_DATE)
    assert.deepEqual([again.res.unchanged, again.res.detailsOnly.length], [1, 0], 'повтор того же файла — без изменений')
    return merged
  }

  it('слияние без арбитража: длинные тексты перенесённых и новых листов укорачиваются', () => {
    const merged = check(
      { licenses: licenses(50, (i) => ({ activity: long(`Вид ${i}`, 28_000) })) },
      { leasing: licenses(60, (i) => ({ subject: long(`Предмет ${i}`, 25_000) })) },
    )
    assert.deepEqual([merged.licenses.length, merged.leasing.length], [50, 60])
    assert.ok(merged.truncated.strings > 0)
  })

  it('слияние: тексты короткие, а вместе не помещаются — укорачиваются самые объёмные списки (truncated.<ключ>)', () => {
    const fields = (count) => (i) => Object.fromEntries(Array.from({ length: count }, (_, k) => [`f${k}`, long(`${i}-${k}`, 990)]))
    const merged = check({ licenses: licenses(100, fields(14)) }, { leasing: licenses(200, fields(5)) })
    assert.ok(merged.licenses.length < 100 || merged.leasing.length < 200)
    const cut = ['licenses', 'leasing'].filter((key) => merged.truncated[key] !== undefined)
    assert.ok(cut.length > 0, JSON.stringify(merged.truncated))
    for (const key of cut) assert.equal(merged.truncated[key], key === 'licenses' ? 100 : 200)
  })
})

describe('враждебный вход разбирается за секунды', () => {
  it('длинные серии двоеточий в подписях и десятки тысяч нечитаемых строк одной ячейки', async () => {
    const colons = `${':'.repeat(60_000)}х`
    const fields = companyFields({ set: { 'Среднесписочная числ.': ['х\n'.repeat(40_000)] }, extra: [[colons, ['значение']]] })
    const cases = arbitrationSheetRows([{ date: '2026-05-01' }])
    cases[0].push(text(colons))
    const started = Date.now()
    const { details } = await companyRow({ fields, sheets: { defendant: cases } })
    assert.ok(Date.now() - started < 8000, `разбор занял ${Date.now() - started} мс`)
    assert.equal(details.recordDates.length, DETAILS_LIMITS.recordDates)
    assert.ok(details.truncated.recordDates >= 40_000, String(details.truncated.recordDates))
  })
})

describe('КПП и заголовки столбцов', () => {
  it('нечитаемый КПП не пишет ключ kpp (и формула тоже), исходный текст — в recordDates; пустая ячейка — kpp: null', async () => {
    const bad = await companyRow({ fields: companyFields({ set: { КПП: ['не присвоен'] } }) })
    assert.equal(bad.kpp, null)
    assert.ok(!('kpp' in bad.details))
    assert.deepEqual(bad.details.recordDates.filter((r) => r.label === 'КПП').map((r) => r.value), ['не присвоен'])
    const calc = await companyRow({ fields: companyFields({ set: { КПП: [{ cell: formula('1+1') }] } }) })
    assert.ok(!('kpp' in calc.details))
    const blank = await companyRow({ fields: companyFields({ set: { КПП: [{ cell: empty() }] } }) })
    assert.equal(blank.details.kpp, null)
    assert.equal((await companyRow()).details.kpp, COMPANY_KPP)
  })

  it('точный заголовок важнее начала: «Дата обновления» слева не становится датой дела', async () => {
    const { details } = await companyRow({
      sheets: {
        defendant: sheet(['Дата обновления', 'Дата', 'Номер'], ['01.01.2020', '01.05.2026', 'А99-1']),
        plaintiff: sheet(['Дата изменения', 'Дата дела', 'Номер'], ['01.01.2020', '02.05.2026', 'А99-2']),
      },
    })
    assert.equal(details.arbitration.defendant[0].date, '2026-05-01')
    assert.equal(details.arbitration.plaintiff[0].date, '2026-05-02')
  })
})
