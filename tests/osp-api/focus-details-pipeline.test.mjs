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

// Ключи верхнего уровня части карточки компании в focus_details (контракт потоков v2 §2), в том числе reportDate, который ставит применение.
const V1_KEYS = [
  'version', 'reportDate', 'lists', 'names', 'registration', 'contacts', 'heads', 'founders', 'owners', 'okvedExtra', 'codes', 'bankAccounts', 'staff',
  'statistics', 'fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg', 'warnings', 'truncated',
]
const CONTRACT_KEYS = [...V1_KEYS, 'recordDates', 'kpp'].sort()

// Добавленное разбором по правкам судейства (раунд 1), чего белый список выдачи ещё не знает (поток В). После сведения потоков убрать и это,
// и пометки todo ниже.
const TODO_ROUND1 = 'ждёт поток В: details.kpp, finance.notes и увеличенные пределы выдачи'
function withoutPending(src) {
  const copy = structuredClone(src)
  delete copy.kpp
  if (copy.finance) delete copy.finance.notes
  return copy
}

// Поля, появившиеся в версии 2 (на любой глубине). Их выдачу добавляет белый список v2 (focusDetailsReport.js).
const V2_FIELDS = new Set([
  'recordDates', 'firstRecordAt', 'addressFirstRecordAt', 'group', 'startValues', 'notes', 'plaintiffs', 'defendants', 'thirdParties',
  'interestedParties', 'instances', 'annotation', 'lessee', 'sublease', 'territory', 'addresses', 'other', 'basis', 'rightCapital', 'rightHazardous',
  'rightNuclear', 'obligations', 'damageFund', 'contractFund', 'sourceUrl',
])
// Записанное разбором без полей версии 2; у конечных владельцев «since» тоже появился в версии 2. Строки финансов форм 3, 4 и 6 новые.
function v1Part(value, key = '') {
  if (Array.isArray(value)) return value.map((v) => v1Part(v, key))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([k]) => !V2_FIELDS.has(k) && !(key === 'owners' && k === 'since'))
    .map(([k, v]) => [k, v1Part(v, k)]))
}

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
// Поля версии 1: всё записанное выдаётся (выдача вправе добавить ключи, но не потерять и не исказить).
const assertNothingLost = (src, out) => assert.deepEqual(lost(v1Part(withoutPending(src)), out), [], 'выдача потеряла или исказила записанное разбором')

// Число листьев с непустым значением: книга образца обязана действительно наполнять сведения, иначе проверка «ничего не потеряно» пуста.
function leaves(value) {
  if (value === null || value === undefined) return 0
  if (Array.isArray(value)) return value.reduce((n, v) => n + leaves(v), 0)
  if (isObject(value)) return Object.values(value).reduce((n, v) => n + leaves(v), 0)
  return 1
}

describe('Стык разбора и выдачи: расширенные сведения детальной выгрузки', () => {
  it('книга образца: всё записанное разбором версии 2 доходит до выдачи под теми же именами', async () => {
    const src = await stored()
    assert.deepEqual(lost(withoutPending(src), focusDetails(src)), [])
  })

  it('КПП по выгрузке и сноски листа «Финансы» доходят до выдачи', { todo: TODO_ROUND1 }, async () => {
    const src = await stored()
    const out = focusDetails(src)
    assert.equal(out.kpp, src.kpp)
    assert.deepEqual(out.finance.notes, src.finance.notes)
  })

  it('пределы выдачи по делам, периодам и строкам финансов не меньше пределов разбора', { todo: TODO_ROUND1 }, () => {
    for (const [parse, output] of [['periods', 'periods'], ['arbitrationCases', 'cases'], ['financeRows', 'financeRows']]) {
      assert.ok(OUTPUT_LIMITS[output] >= DETAILS_LIMITS[parse], `OUTPUT_LIMITS.${output} (${OUTPUT_LIMITS[output]}) ≥ DETAILS_LIMITS.${parse} (${DETAILS_LIMITS[parse]})`)
    }
  })

  it('пределы и длина строк выдачи не меньше пределов разбора версии 2', async () => {
    const long = `Очень длинное название ${'я'.repeat(1800)}`
    const src = await stored({ fields: companyFields({ set: { 'Иностранное наименование': [long] } }) })
    assert.equal(src.names.foreign.length, DETAILS_LIMITS.stringChars)
    assert.equal(focusDetails(src).names.foreign, src.names.foreign)
    assert.ok(OUTPUT_LIMITS.recordDates >= DETAILS_LIMITS.recordDates, 'OUTPUT_LIMITS.recordDates')
    assert.ok(OUTPUT_LIMITS.parties >= DETAILS_LIMITS.parties, 'OUTPUT_LIMITS.parties')
  })

  it('книга образца: разбор пишет ровно ключи контракта, выдача — не меньше; поля версии 1 не потеряны', async () => {
    const src = await stored()
    assert.deepEqual(Object.keys(src).sort(), CONTRACT_KEYS, 'разбор + дата отчёта дают ключи §3 контракта, без лишних и без пропавших')
    const out = focusDetails(src)
    for (const key of V1_KEYS) assert.ok(key in out, `белый список выдаёт ${key}`)
    assert.ok(leaves(src) > 150, `образец наполняет сведения (листьев с значением: ${leaves(src)})`)
    assertNothingLost(src, out)
    // Выборочно — самые смысловые поля глазами: имена, типы (даты — строки ISO, суммы и доли — числа, годы значений — ключи-строки).
    assert.equal(out.version, 2)
    assert.equal(out.reportDate, REPORT_DATE)
    assert.deepEqual(out.heads.map((h) => [h.position, h.name, h.since]), [['Генеральный директор', 'Иванов Иван Иванович', '2024-05-17']])
    assert.deepEqual(out.founders.map((f) => [f.sharePercent, f.amountRub, f.since]), [[60, 6000, '2025-07-11'], [40, 4000.5, '2025-07-11']])
    assert.deepEqual(out.owners.map((o) => o.sharePercent), [60, 40], '«~60%» → 60')
    assert.deepEqual(out.staff.map((s) => [s.year, s.headcount, s.avgSalaryRub]), [[2025, 12, 95000], [2024, 10, 90500.5], [2023, 3, null]])
    assert.deepEqual(out.fns, { year: 2025, incomeThousandRub: 215330, expensesThousandRub: 201870 })
    assert.deepEqual(out.finance.years, [2024, 2025])
    assert.deepEqual(lost({ form: 1, code: '1600', name: 'Баланс', values: { 2024: 120, 2025: 251 } }, out.finance.rows.find((r) => r.code === '1600')), [])
    assert.deepEqual(out.taxDebts.periods, ['2022-03', '2025-09', '2026-05', '2026-10'])
    assert.equal(out.taxBurden.rows[0].values['2022'], '12,40 %', 'налоговая нагрузка — строки как есть')
    assert.equal(out.arbitration.plaintiff[0].amountRub, 1000000)
    assert.equal(out.arbitration.defendant.length, 3)
    assert.deepEqual(lost({ grade: 'BB - Хороший', status: 'Присвоен', score: 61, ecology: 20, staff: 7, state: 34 }, out.ekg), [])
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

  it('урезанная книга: нет листов — разбор не пишет их ключей, выдача — постоянную форму (пустые списки и таблицы, поля null)', async () => {
    const src = await stored({
      sheets: { plaintiff: null, defendant: null, leasing: null, finance: null, taxesPaid: null, taxDebts: null, taxBurden: null, licenses: null, ekg: null, sro: null },
    })
    for (const key of ['fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg']) assert.ok(!(key in src), key)
    const out = focusDetails(src)
    for (const key of V1_KEYS) assert.ok(key in out, key)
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
    assert.equal(out.version, 2)
    assert.equal(out.reportDate, REPORT_DATE)
    assertNothingLost(src, out)
  })

  it('усечение строк: значения, обрезанные разбором (1000 знаков), выдаются без изменений', async () => {
    const long = `Очень длинное название ${'я'.repeat(1800)}`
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
    assert.deepEqual(src.finance.rows.map((r) => r.startValues), [{ 2024: 1, 2025: 120 }, { 2024: 5, 2025: 6 }])
    assert.equal(out.arbitration.defendant[0].date, '2024-02-29')
    assert.equal(out.arbitration.defendant[0].amountRub, 0.01)
    assert.deepEqual(lost({
      number: 'ЛД-2', lessor: 'ООО «Лизинг-2»', startDate: '2023-01-31', plannedEndDate: '2025-12-31', subject: 'Станок', status: 'Завершён', endDate: '2025-12-30',
      endReason: 'Срок истёк',
    }, out.leasing[0]), [])
    assertNothingLost(src, out)
  })

  it('пределы выдачи не меньше пределов разбора: то, что разбор оставил, выдача не отрежет', () => {
    const pairs = [
      ['heads', 'heads'], ['founders', 'founders'], ['owners', 'owners'], ['okvedExtra', 'okvedExtra'], ['bankAccounts', 'bankAccounts'], ['staff', 'staff'],
      ['statistics', 'statistics'], ['years', 'years'], ['taxRows', 'taxRows'],
      ['leasing', 'leasing'], ['licenses', 'licenses'], ['sro', 'sro'], ['list', 'lists'], ['list', 'phones'], ['list', 'emails'], ['list', 'sites'], ['warnings', 'warnings'],
    ]
    for (const [parse, output] of pairs) {
      assert.ok(OUTPUT_LIMITS[output] >= DETAILS_LIMITS[parse], `OUTPUT_LIMITS.${output} (${OUTPUT_LIMITS[output]}) ≥ DETAILS_LIMITS.${parse} (${DETAILS_LIMITS[parse]})`)
    }
  })
})
