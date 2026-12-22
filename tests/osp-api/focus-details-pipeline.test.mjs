// Стык разбора детальной выгрузки (поток A, lib/focus/company.js) и выдачи расширенных сведений (поток C, lib/focusDetailsReport.js):
// синтетическая книга focusCompanyBook → parseFocusWorkbook → details → {...details, reportDate} (так пишет применение, reconcile.js) →
// JSON (как отдаёт jsonb базы) → focusDetails(). Белый список обязан выдать всё, что записал разбор, под теми же именами и с теми же значениями;
// поле, которое разбор пишет, а выдача молча отбрасывает (или наоборот), ломает вкладку «Контур.Фокус» и внешний API без единой ошибки.
// Все данные вымышленные (tests/osp-api/lib/focus-xlsx-builder.mjs).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { DETAILS_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import { OUTPUT_LIMITS, focusDetails } from '../../server/osp-api/src/lib/focusDetailsReport.js'
import {
  arbitrationSheetRows, companyFields, financeSheetRows, focusCompanyBook, tableSheetRows, text, num, serial,
} from './lib/focus-xlsx-builder.mjs'

const REPORT_DATE = '2026-12-22'

// Ключи верхнего уровня focus_details по контракту потоков (§3), в том числе reportDate, который ставит применение.
const CONTRACT_KEYS = [
  'version', 'reportDate', 'lists', 'names', 'registration', 'contacts', 'heads', 'founders', 'owners', 'okvedExtra', 'codes', 'bankAccounts', 'staff',
  'statistics', 'fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg', 'warnings', 'truncated',
].sort()

// Что записывает в базу применение: details разбора плюс дата отчёта задания; из базы значение приходит как разобранный JSON.
async function stored(options = {}, parseOptions = {}) {
  const res = await parseFocusWorkbook(focusCompanyBook(options), { reportDate: REPORT_DATE, ...parseOptions })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.kind, 'company')
  return JSON.parse(JSON.stringify({ ...res.rows[0].details, reportDate: REPORT_DATE }))
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// Всё непустое из src должно найтись в out по тому же пути с тем же значением и типом; null в src (поля нет) ничего не требует.
function lost(src, out, path = '$') {
  if (src === null || src === undefined) return []
  if (Array.isArray(src)) {
    if (!Array.isArray(out)) return [`${path}: ожидался список, получено ${JSON.stringify(out)}`]
    const found = out.length === src.length ? [] : [`${path}: длина списка ${src.length} → ${out.length}`]
    src.forEach((item, i) => found.push(...lost(item, out[i], `${path}[${i}]`)))
    return found
  }
  if (isObject(src)) {
    if (!isObject(out)) return [`${path}: ожидался объект, получено ${JSON.stringify(out)}`]
    return Object.entries(src).flatMap(([key, value]) => lost(value, out[key], `${path}.${key}`))
  }
  return src === out ? [] : [`${path}: ${JSON.stringify(src)} → ${JSON.stringify(out)}`]
}
const assertNothingLost = (src, out) => assert.deepEqual(lost(src, out), [], 'выдача потеряла или исказила записанное разбором')

// Число листьев с непустым значением: книга образца обязана действительно наполнять сведения, иначе проверка «ничего не потеряно» пуста.
function leaves(value) {
  if (value === null || value === undefined) return 0
  if (Array.isArray(value)) return value.reduce((n, v) => n + leaves(v), 0)
  if (isObject(value)) return Object.values(value).reduce((n, v) => n + leaves(v), 0)
  return 1
}

describe('Стык разбора и выдачи: расширенные сведения детальной выгрузки', () => {
  it('книга образца: разбор пишет ровно ключи контракта, выдача — те же ключи; ничего из записанного не потеряно', async () => {
    const src = await stored()
    assert.deepEqual(Object.keys(src).sort(), CONTRACT_KEYS, 'разбор + дата отчёта дают ключи §3 контракта, без лишних и без пропавших')
    const out = focusDetails(src)
    assert.deepEqual(Object.keys(out).sort(), CONTRACT_KEYS, 'белый список выдаёт те же ключи верхнего уровня')
    assert.ok(leaves(src) > 150, `образец наполняет сведения (листьев с значением: ${leaves(src)})`)
    assertNothingLost(src, out)
    // Выборочно — самые смысловые поля глазами: имена, типы (даты — строки ISO, суммы и доли — числа, годы значений — ключи-строки).
    assert.equal(out.version, 1)
    assert.equal(out.reportDate, REPORT_DATE)
    assert.deepEqual(out.heads.map((h) => [h.position, h.name, h.since]), [['Генеральный директор', 'Иванов Иван Иванович', '2024-05-17']])
    assert.deepEqual(out.founders.map((f) => [f.sharePercent, f.amountRub, f.since]), [[60, 6000, '2025-07-11'], [40, 4000.5, '2025-07-11']])
    assert.deepEqual(out.owners.map((o) => o.sharePercent), [60, 40], '«~60%» → 60')
    assert.deepEqual(out.staff.map((s) => [s.year, s.headcount, s.avgSalaryRub]), [[2025, 12, 95000], [2024, 10, 90500.5], [2023, 3, null]])
    assert.deepEqual(out.fns, { year: 2025, incomeThousandRub: 215330, expensesThousandRub: 201870 })
    assert.deepEqual(out.finance.years, [2024, 2025])
    assert.deepEqual(out.finance.rows.find((r) => r.code === '1600'), { form: 1, code: '1600', name: 'Баланс', values: { 2024: 120, 2025: 251 } })
    assert.deepEqual(out.taxDebts.periods, ['2022-03', '2025-09', '2026-05', '2026-10'])
    assert.equal(out.taxBurden.rows[0].values['2022'], '12,40 %', 'налоговая нагрузка — строки как есть')
    assert.equal(out.arbitration.plaintiff[0].amountRub, 1000000)
    assert.equal(out.arbitration.defendant.length, 3)
    assert.deepEqual(out.ekg, { grade: 'BB - Хороший', status: 'Присвоен', score: 61, ecology: 20, staff: 7, state: 34 })
    assert.equal(out.leasing[0].plannedEndDate, '2027-02-01')
    assert.equal(out.licenses[0].registeredAt, '2021-06-01')
    assert.equal(out.sro[0].registeredAt, '2022-02-01')
  })

  it('предупреждения разбора (неизвестное поле, нераспознанная дата) и пометки усечения доходят до выдачи', async () => {
    const src = await stored({
      fields: companyFields({
        set: { 'Дата регистрации': ['когда-то давно'], 'Банковские счета': null },
        extra: [['Совсем неизвестное поле', ['значение']]],
      }),
    })
    assert.ok(src.warnings.length >= 2, `разбор записал предупреждения: ${JSON.stringify(src.warnings)}`)
    const out = focusDetails(src)
    assert.deepEqual(out.warnings, src.warnings)
    assertNothingLost(src, out)

    // Усечение: пределы разбора заужены, чтобы списки обрезались; ключи truncated (arbitration.plaintiff, finance.years, contacts.phones …) проходят белый список.
    const cut = await stored({}, {
      detailsLimits: { list: 1, founders: 1, owners: 1, financeRows: 2, years: 1, taxRows: 1, periods: 2, arbitrationCases: 1, staff: 2 },
    })
    const keys = Object.keys(cut.truncated)
    assert.ok(keys.length >= 6, `усечено несколько списков: ${keys.join(', ')}`)
    for (const key of ['contacts.phones', 'founders', 'owners', 'finance.rows', 'finance.years', 'arbitration.defendant', 'staff']) {
      assert.ok(keys.includes(key), `в truncated есть ${key}: ${keys.join(', ')}`)
    }
    const cutOut = focusDetails(cut)
    assert.deepEqual(cutOut.truncated, cut.truncated, 'все пометки усечения выданы с исходной длиной')
    assertNothingLost(cut, cutOut)
  })

  it('урезанная книга: нет листов — разбор пишет null, выдача — постоянную форму (пустые списки и таблицы, поля null), ничего не падает', async () => {
    const src = await stored({
      sheets: { plaintiff: null, defendant: null, leasing: null, finance: null, taxesPaid: null, taxDebts: null, taxBurden: null, licenses: null, ekg: null, sro: null },
    })
    assert.equal(src.finance, null)
    assert.equal(src.arbitration, null)
    assert.deepEqual(src.leasing, [])
    const out = focusDetails(src)
    assert.deepEqual(Object.keys(out).sort(), CONTRACT_KEYS)
    assert.deepEqual(out.finance, { years: [], rows: [] })
    assert.deepEqual(out.arbitration, { plaintiff: [], defendant: [] })
    assert.deepEqual(out.fns, { year: null, incomeThousandRub: null, expensesThousandRub: null })
    assert.equal(out.ekg.grade, null)
    assertNothingLost(src, out)
  })

  it('пустая «Сводка» с одним ИНН: сведения почти пусты, но форма и версия есть (CHECK базы: version и reportDate)', async () => {
    const src = await stored({
      fields: companyFields().filter(([label]) => label === 'ИНН'),
      sheets: { plaintiff: null, defendant: null, leasing: null, finance: null, taxesPaid: null, taxDebts: null, taxBurden: null, licenses: null, ekg: null, sro: null },
    })
    const out = focusDetails(src)
    assert.equal(out.version, 1)
    assert.equal(out.reportDate, REPORT_DATE)
    assertNothingLost(src, out)
  })

  it('усечение по размеру и строкам: длинные значения обрезаются одинаково (500 знаков) и в разборе, и в выдаче', async () => {
    const long = `Очень длинное название ${'я'.repeat(800)}`
    const src = await stored({
      fields: companyFields({ set: { 'Иностранное наименование': [long], Статистика: [long] } }),
      sheets: {
        plaintiff: arbitrationSheetRows([{ date: '2026-06-10', number: 'А99-1/2026', category: long, amount: 10, status: long }]),
        taxBurden: tableSheetRows(['Налоговая нагрузка', 2025], [[long, long]]),
      },
    })
    assert.equal(src.names.foreign.length, DETAILS_LIMITS.stringChars)
    const out = focusDetails(src)
    assert.equal(out.names.foreign, src.names.foreign)
    assert.equal(out.arbitration.plaintiff[0].category.length, DETAILS_LIMITS.stringChars)
    assertNothingLost(src, out)
  })

  it('числа и даты сохраняют тип: суммы с копейками, отрицательные значения форм, доли; даты — строки ISO существующих дней', async () => {
    const src = await stored({
      sheets: {
        finance: financeSheetRows({
          forms: [
            { n: 1, title: 'Бухгалтерский баланс', rows: [['Баланс', '1600', { 2024: [1, 120.5], 2025: [120, -251] }]] },
            { n: 2, title: 'Отчет о финансовых результатах', rows: [['Чистая прибыль (убыток)', '2400', { 2024: [5, -6.25], 2025: [6, 7] }]] },
          ],
        }),
        defendant: arbitrationSheetRows([{ date: '2024-02-29', number: 'А99-2/2024', amount: 0.01 }]),
        leasing: [
          ['Номер договора', 'Лизингодатель', 'Лизингополучатель', 'Дата начала действия договора лизинга', 'Планируемая дата окончания действия договора лизинга',
            'Предмет лизинга', 'Статуc', 'Дата завершения', 'Причина завершения'].map(text),
          [text('ЛД-2'), text('ООО «Лизинг-2»'), text('ООО «Ромашка»'), num(serial('2023-01-31')), num(serial('2025-12-31')), text('Станок'), text('Завершён'),
            num(serial('2025-12-30')), text('Срок истёк')],
        ],
      },
    })
    const out = focusDetails(src)
    assert.deepEqual(out.finance.rows.map((r) => r.values), [{ 2024: 120.5, 2025: -251 }, { 2024: -6.25, 2025: 7 }])
    assert.equal(out.arbitration.defendant[0].date, '2024-02-29')
    assert.equal(out.arbitration.defendant[0].amountRub, 0.01)
    assert.deepEqual(out.leasing[0], {
      number: 'ЛД-2', lessor: 'ООО «Лизинг-2»', startDate: '2023-01-31', plannedEndDate: '2025-12-31', subject: 'Станок', status: 'Завершён', endDate: '2025-12-30',
      endReason: 'Срок истёк',
    })
    assertNothingLost(src, out)
  })

  it('пределы выдачи не меньше пределов разбора: то, что разбор оставил, выдача не отрежет', () => {
    const pairs = [
      ['heads', 'heads'], ['founders', 'founders'], ['owners', 'owners'], ['okvedExtra', 'okvedExtra'], ['bankAccounts', 'bankAccounts'], ['staff', 'staff'],
      ['statistics', 'statistics'], ['financeRows', 'financeRows'], ['years', 'years'], ['taxRows', 'taxRows'], ['periods', 'periods'], ['arbitrationCases', 'cases'],
      ['leasing', 'leasing'], ['licenses', 'licenses'], ['sro', 'sro'], ['list', 'lists'], ['list', 'phones'], ['list', 'emails'], ['list', 'sites'], ['warnings', 'warnings'],
    ]
    for (const [parse, output] of pairs) {
      assert.ok(OUTPUT_LIMITS[output] >= DETAILS_LIMITS[parse], `OUTPUT_LIMITS.${output} (${OUTPUT_LIMITS[output]}) ≥ DETAILS_LIMITS.${parse} (${DETAILS_LIMITS[parse]})`)
    }
    assert.ok(DETAILS_LIMITS.stringChars <= 500, 'строка разбора не длиннее строки выдачи (500 знаков)')
  })
})
