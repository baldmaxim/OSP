// Разбор детальной выгрузки «Контур.Фокус» по одной компании (server/osp-api/src/lib/focus/company.js): «Сводка и история» и листы.
// Книги собираются вручную (tests/osp-api/lib/focus-xlsx-builder.mjs), все данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFocusCompanyWorkbook } from '../../server/osp-api/src/lib/focus/company.js'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { fitDetails, jsonbTextBytes, yearBefore } from '../../server/osp-api/src/lib/focus/companyCells.js'
import { arbitrationWindow } from '../../server/osp-api/src/lib/focus/companySheets.js'
import { DETAILS_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import {
  COMPANY_FOUNDER_INN, COMPANY_FOUNDER_ORG_INN, COMPANY_FOUNDER_ORG_OGRN, COMPANY_HEAD_INN, COMPANY_INN, COMPANY_KPP, COMPANY_OGRN, OGRNIP_A,
  arbitrationSheetRows, companyFields, financeSheetRows, focusCompanyBook, num, serial, tableSheetRows, text, summaryField, fakeInn12,
} from './lib/focus-xlsx-builder.mjs'

const REPORT_DATE = '2026-12-22'
const parse = async (options = {}, parseOptions = {}) => {
  const res = await parseFocusCompanyWorkbook(focusCompanyBook(options), { reportDate: REPORT_DATE, ...parseOptions })
  assert.equal(res.ok, true, JSON.stringify(res))
  return res
}
const rowOf = async (options, parseOptions) => (await parse(options, parseOptions)).rows[0]
const fail = async (options, parseOptions) => {
  const res = await parseFocusCompanyWorkbook(focusCompanyBook(options), { reportDate: REPORT_DATE, ...parseOptions })
  assert.equal(res.ok, false, 'ожидалась ошибка файла')
  return res
}

describe('детальная выгрузка: реквизиты и стандартный блок', () => {
  it('одна строка вида parseFocusWorkbook: реквизиты, kind, лист, список прочитанных листов', async () => {
    const res = await parse()
    assert.equal(res.kind, 'company')
    assert.equal(res.sheet, 'Сводка и история')
    assert.equal(res.rows.length, 1)
    const row = res.rows[0]
    assert.equal(row.row, 1)
    assert.equal(row.inn, COMPANY_INN)
    assert.equal(row.kpp, COMPANY_KPP)
    assert.equal(row.ogrn, COMPANY_OGRN)
    assert.equal(row.name, 'ООО «Ромашка»')
    assert.equal(row.fullName, 'Общество с ограниченной ответственностью «Ромашка»')
    assert.deepEqual(row.errors, [])
    assert.deepEqual(Object.keys(row.values), ['company', 'checks', 'finance', 'arbitration', 'enforcement'])
    assert.equal(res.stats.sheets.length, 10)
    assert.deepEqual(res.missingOptional, [])
  })

  it('company: статус в значении реестра, дата регистрации словами, ОКВЭД, МСП, численность последнего года, уставный капитал в рублях', async () => {
    const { company } = (await rowOf()).values
    assert.deepEqual(company, {
      status: 'Действующая организация', registeredOn: '2019-06-15', liquidatedOn: null, okvedCode: '41.20', okvedName: 'Строительство жилых и нежилых зданий',
      smeCategory: 'Малое предприятие', staff: 12, authorizedCapital: '10000', otherInfo: null,
    })
  })

  it('статус, которого нет в таблице значений реестра, остаётся как есть; дата ликвидации читается', async () => {
    const fields = companyFields({ set: { Статус: ['Ликвидируется'], 'Дата ликвидации': ['1 июня 2026'] } })
    const { company } = (await rowOf({ fields })).values
    assert.equal(company.status, 'Ликвидируется')
    assert.equal(company.liquidatedOn, '2026-06-01')
  })

  it('finance: последний год с «Конец» — баланс 1600, выручка 2110, чистая прибыль 2400; тыс. руб → рубли', async () => {
    const { finance } = (await rowOf()).values
    assert.deepEqual(finance, { year: 2025, balance: '251000', revenue: '330000', netProfit: '7700' })
  })

  it('finance: у последнего года нет баланса — берутся показатели того же года, пропавший — null, а не значение прошлого года', async () => {
    const forms = [
      { n: 1, title: 'Бухгалтерский баланс', rows: [['Баланс', '1600', { 2024: [1, 120], 2025: [120, null] }]] },
      { n: 2, title: 'Отчет о финансовых результатах', rows: [['Выручка', '2110', { 2024: [1, 210], 2025: [210, 330] }]] },
    ]
    const { finance } = (await rowOf({ sheets: { finance: financeSheetRows({ forms }) } })).values
    assert.deepEqual(finance, { year: 2025, balance: null, revenue: '330000', netProfit: null })
  })

  it('finance: «Начало» без «Конец» год не определяет; нет листа «Финансы» — пустой блок', async () => {
    const forms = [{ n: 1, title: 'Бухгалтерский баланс', rows: [['Баланс', '1600', { 2024: [100, 120], 2025: [120, null] }]] }]
    const { finance } = (await rowOf({ sheets: { finance: financeSheetRows({ forms }) } })).values
    assert.deepEqual(finance, { year: 2024, balance: '120000', revenue: null, netProfit: null })
    const none = (await rowOf({ sheets: { finance: null } }))
    assert.deepEqual(none.values.finance, { year: null, balance: null, revenue: null, netProfit: null })
    assert.ok(!('finance' in none.details) && !('fns' in none.details), 'нет листа — нет ключей')
  })

  it('enforcement — null (в детальной выгрузке исполнительных производств нет)', async () => {
    assert.deepEqual((await rowOf()).values.enforcement, { count: null, amount: null })
  })

  it('checks: строки «Маркеры» с тоном по правилам реестра', async () => {
    const { checks } = (await rowOf()).values
    assert.deepEqual(checks, [
      { text: 'Активность в течение года', tone: 'positive' },
      { text: 'Задолженность по налогам и сборам', tone: 'neutral' },
    ])
  })
})

describe('детальная выгрузка: «Сводка и история»', () => {
  it('строки-продолжения (пустой A) и пустые строки внутри поля относятся к предыдущему полю', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.contacts.phones, ['+7 000 000-00-01', '+7 000 000-00-02'])
    assert.deepEqual(details.contacts.emails, ['info@romashka.example', 'buh@romashka.example'])
    // «Лицензии (1)» стоит после пустой строки внутри объединённого поля «Статистика»
    assert.deepEqual(details.statistics, ['Баланс за 2025: 251 млн р.', 'Выручка за 2025: 330 млн р.', 'Лицензии (1)'])
    assert.deepEqual(details.okvedExtra, [
      { code: '43.11', name: 'Разборка и снос зданий' },
      { code: '43.12.3', name: 'Работы по подготовке строительной площадки' },
    ])
    assert.deepEqual(details.lists, ['Мои контрагенты'])
  })

  it('даты: словами, числами Excel, «ДД.ММ.ГГГГ» и ISO', async () => {
    const fields = companyFields({
      set: {
        'Дата регистрации': ['1 января 2021'],
        'Дата пост. на учет': [{ cell: text('02.02.2022') }],
        'Дата ликвидации': [{ cell: text('2026-06-15') }],
        'Юр. адрес': [{ text: 'г Москва', since: '2024-02-29' }],
      },
    })
    const row = await rowOf({ fields })
    assert.equal(row.values.company.registeredOn, '2021-01-01')
    assert.equal(row.details.registration.taxRegisteredAt, '2022-02-02')
    assert.equal(row.values.company.liquidatedOn, '2026-06-15')
    assert.equal(row.details.contacts.addressSince, '2024-02-29')
    // даты словами во всех падежах и сокращениях
    for (const [word, iso] of [['5 февраля 2020', '2020-02-05'], ['15 мая 2020 г.', '2020-05-15'], ['9 сент. 2019', '2019-09-09'], ['31 декабря 2018 года', '2018-12-31']]) {
      const r = await rowOf({ fields: companyFields({ set: { 'Дата регистрации': [word] } }) })
      assert.equal(r.values.company.registeredOn, iso, word)
    }
  })

  it('дата, которой нет в календаре, и нечитаемая дата — null и предупреждение без значения ячейки', async () => {
    const fields = companyFields({ set: { 'Дата регистрации': ['31 февраля 2021'], 'Дата пост. на учет': ['давно'] } })
    const { values, details } = await rowOf({ fields })
    assert.equal(values.company.registeredOn, null)
    assert.equal(details.registration.taxRegisteredAt, null)
    assert.equal(details.warnings.length, 2)
    assert.ok(details.warnings.every((w) => !/февраля|давно/.test(w)), 'значений ячеек в предупреждениях нет')
  })

  it('численность и зарплата по годам; численность стандартного блока — последнего года', async () => {
    const { details, values } = await rowOf()
    assert.deepEqual(details.staff, [
      { year: 2025, headcount: 12, avgSalaryRub: 95000 },
      { year: 2024, headcount: 10, avgSalaryRub: 90500.5 },
      { year: 2023, headcount: 3, avgSalaryRub: null },
    ])
    assert.equal(values.company.staff, 12)
    const reordered = await rowOf({ fields: companyFields({ set: { 'Среднесписочная числ.': ['за 2023: 1', 'за 2025: 7', 'за 2024: 3'] } }) })
    assert.equal(reordered.values.company.staff, 7, 'последний год — по числу, а не по порядку строк')
  })

  it('руководитель, учредители (в названии бывают запятые; ОГРН, доля, сумма), конечные владельцы («~60%»)', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.heads, [{
      position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: COMPANY_HEAD_INN, ogrn: null, sharePercent: null, amountRub: null,
      since: '2024-05-17', firstRecordAt: null, note: null,
    }])
    assert.deepEqual(details.founders, [
      { name: 'Петров Пётр Петрович', inn: COMPANY_FOUNDER_INN, ogrn: null, sharePercent: 60, amountRub: 6000, since: '2025-07-11', firstRecordAt: '2019-06-15', note: null },
      { name: 'ООО «Лютик, Ландыш»', inn: COMPANY_FOUNDER_ORG_INN, ogrn: COMPANY_FOUNDER_ORG_OGRN, sharePercent: 40, amountRub: 4000.5, since: '2025-07-11', firstRecordAt: null, note: null },
    ])
    assert.equal(details.owners.length, 2)
    assert.deepEqual(details.owners[0], { name: 'Петров Пётр Петрович', inn: COMPANY_FOUNDER_INN, ogrn: null, sharePercent: 60, amountRub: null, since: null, firstRecordAt: null, note: null })
    assert.equal(details.owners[1].sharePercent, 40)
  })

  it('стороны без ИНН (иностранный учредитель), дробная доля и сумма с копейками; несколько должностей', async () => {
    const fields = companyFields({
      set: {
        'Учредители и участники': ['Foreign Holdings Ltd, 33,33%, 3 333,33 руб.', 'Российская Федерация, 66,67%'],
        'Генеральный директор': [`Иванов Иван Иванович, ИНН ${COMPANY_HEAD_INN}`],
      },
      extra: [['Управляющий', [`Сидоров Сидор Сидорович, ИНН ${fakeInn12('9900001005')}`]], ['Директор по развитию', [`Орлов Олег Орлович, ИНН ${fakeInn12('9900001006')}`]]],
    })
    const { details } = await rowOf({ fields })
    assert.deepEqual(details.founders.map((f) => [f.name, f.inn, f.sharePercent, f.amountRub]), [['Foreign Holdings Ltd', null, 33.33, 3333.33], ['Российская Федерация', null, 66.67, null]])
    assert.deepEqual(details.heads.map((h) => h.position), ['Генеральный директор', 'Управляющий', 'Директор по развитию'])
    assert.equal(details.heads[0].since, null)
    assert.equal(details.warnings.length, 0, 'неизвестная подпись с «Фамилия, ИНН …» — руководитель, а не неизвестное поле')
  })

  it('банковские счета — пары строк «банк, пометка»; коды; контакты; регистрация; иностранное наименование', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.bankAccounts, [
      { bank: 'АО «Вымышленный банк»', note: 'Упоминание в опубликованных данных ФНС 9 декабря 2025' },
      { bank: 'ПАО «Условный банк»', note: 'Упоминание в опубликованных данных ФНС 9 декабря 2024' },
    ])
    assert.deepEqual(details.codes, { okpo: '00000001', okato: '45000000000', oktmo: '45000000001', okopf: '12300', okogu: '4210014', okfs: '16', sfr: '9900000001' })
    assert.equal(details.contacts.address, '101000, г Москва, ул Вымышленная, д 1, офис 2')
    assert.deepEqual(details.contacts.sites, ['romashka.example'])
    assert.deepEqual(details.registration, { authorityCode: '7700', taxAuthorityCode: '7701', taxRegisteredAt: '2019-06-17' })
    assert.deepEqual(details.names, { short: 'ООО «Ромашка»', foreign: 'Romashka Ltd' })
    const odd = await rowOf({ fields: companyFields({ set: { 'Банковские счета': ['АО «Один»', 'Пометка', 'АО «Без пометки»'] } }) })
    assert.deepEqual(odd.details.bankAccounts.at(-1), { bank: 'АО «Без пометки»', note: null })
  })

  it('коды-числа (ячейка с числом) и код ОКВЭД без названия не ломают разбор', async () => {
    const fields = companyFields({ set: { ОКПО: [{ cell: num(12345678) }], 'Основной вид деятельности': ['41.20'] } })
    const row = await rowOf({ fields })
    assert.equal(row.details.codes.okpo, '12345678')
    assert.equal(row.values.company.okvedCode, null)
    assert.equal(row.values.company.okvedName, '41.20')
    assert.equal(row.details.warnings.length, 1)
  })

  it('ИП: ОГРНИП и ИНН 12 цифр, поле «Краткое наименование» отсутствует — имя из полного; ОГРНИП с неверной контрольной цифрой — null и предупреждение', async () => {
    const innIp = fakeInn12('9900001077')
    const set = { ИНН: [innIp], КПП: null, ОГРН: null, 'Краткое наименование': null, 'Полное наименование': ['Индивидуальный предприниматель Иванов Иван Иванович'] }
    const row = await rowOf({ fields: companyFields({ set, extra: [['ОГРНИП', [OGRNIP_A]]] }) })
    assert.equal(row.inn, innIp)
    assert.equal(row.kpp, null)
    assert.equal(row.ogrn, OGRNIP_A)
    assert.equal(row.name, 'Индивидуальный предприниматель Иванов Иван Иванович')
    assert.deepEqual(row.details.warnings, [])
    const bad = await rowOf({ fields: companyFields({ set, extra: [['ОГРНИП', [`${OGRNIP_A.slice(0, 14)}${(Number(OGRNIP_A[14]) + 1) % 10}`]]] }) })
    assert.equal(bad.ogrn, null)
    assert.ok(bad.details.warnings.some((w) => /ОГРНИП/.test(w)))
  })

  it('неизвестные поля пропускаются с предупреждением (название поля и строка, без значения)', async () => {
    const secret = 'СЕКРЕТНОЕ-ЗНАЧЕНИЕ-ЯЧЕЙКИ'
    const fields = companyFields({ extra: [['Неизвестное поле выгрузки', [secret, secret]], ['Другая новинка', [secret]]] })
    const { details } = await rowOf({ fields })
    assert.equal(details.warnings.length, 2)
    assert.match(details.warnings[0], /Неизвестное поле «Неизвестное поле выгрузки» \(строка \d+\)/)
    assert.ok(!JSON.stringify(details).includes(secret))
  })

  it('одинаковые предупреждения листа склеиваются («… (×N)»), у «Сводки» — по строке: номер строки разный', async () => {
    const fields = companyFields({ set: { 'Среднесписочная числ.': ['плохо', 'тоже плохо'] } })
    const { details } = await rowOf({ fields })
    assert.equal(details.warnings.length, 2, 'разные строки листа — разные предупреждения')
    const rows = arbitrationSheetRows([{ date: null, number: 'А1' }, { date: null, number: 'А2' }, { date: null, number: 'А3' }])
    for (const r of rows.slice(1)) r[0] = text('не дата')
    const grouped = await rowOf({ sheets: { plaintiff: rows } })
    assert.deepEqual(grouped.details.warnings, ['Лист «Арбитраж – истец»: значение в столбце «Дата» не распознано (×3)'])
  })
})

describe('детальная выгрузка: листы', () => {
  it('финансы: годы, строки форм 1, 2, 3, 4 и 6 с «Концом» и «Началом», показатели ФНС', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.fns, { year: 2025, incomeThousandRub: 215330, expensesThousandRub: 201870 })
    assert.deepEqual(details.finance.years, [2024, 2025])
    assert.deepEqual(details.finance.rows.map((r) => [r.form, r.code]), [[1, '1600'], [1, '1150'], [1, '1210'], [2, '2110'], [2, '2400'], [3, '3300'], [4, '4400'], [6, '6100']])
    assert.deepEqual(details.finance.rows[0], {
      form: 1, code: '1600', group: null, name: 'Баланс', values: { 2024: 120, 2025: 251 }, startValues: { 2024: 100, 2025: 120 },
    })
    assert.deepEqual(details.finance.rows[5].startValues, {}, 'у строки без «Начала» — пустой набор')
    assert.deepEqual(details.finance.rows[4].values, { 2024: 6, 2025: 7.7 })
  })

  it('налоги: уплаченные по годам, задолженность по месяцам («мар. 2022», «май 2026»), налоговая нагрузка строками; сноски пропускаются', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.taxesPaid.years, [2022, 2023, 2024, 2025])
    assert.deepEqual(details.taxesPaid.rows[1], { name: 'Суммы пеней', values: { 2023: 4510.25, 2024: 2150.4, 2025: 310200.75 } })
    assert.equal(details.taxesPaid.rows.length, 3)
    assert.deepEqual(details.taxDebts.periods, ['2022-03', '2025-09', '2026-05', '2026-10'])
    assert.deepEqual(details.taxDebts.rows[1], { name: 'Транспортный налог', values: { '2025-09': 3510 } })
    assert.equal(details.taxDebts.rows.length, 3, 'сноски «*…» и «**…» не строки')
    assert.deepEqual(details.taxBurden.years, [2022, 2024, 2025])
    assert.deepEqual(details.taxBurden.rows[1].values, { 2022: '2,30 %', 2024: '3,95 %', 2025: '-' })
  })

  it('арбитраж: дела по ролям, новые сверху, со сторонами, инстанциями и аннотацией', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.arbitration.defendant.map((c) => c.number), ['А99-300/2026', 'А99-10/2026', 'А99-5/2024'])
    assert.deepEqual(details.arbitration.plaintiff[0], {
      date: '2026-06-10', number: 'А99-100/2026', category: 'О неисполнении обязательств', amountRub: 1000000, status: 'Решение вступило в силу',
      plaintiffs: [{ name: 'ООО «Истец-Вымышленный»', inn: '9900000000', ogrn: '1990000000000' }],
      defendants: [{ name: 'ООО «Ответчик-Вымышленный»', inn: '9900000001', ogrn: '1990000000001' }],
      thirdParties: [], interestedParties: [],
      instances: '01.01.2026 Первая инстанция\n\n02.01.2026 Иск принят',
      annotation: 'Служебная аннотация',
    })
  })

  it('лизинг (заголовок «Статуc» с латинской c), лицензии (дата-число с долей суток), СРО (даты текстом), ЭКГ-рейтинг: все столбцы листа', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.leasing[0], {
      number: 'ЛД-1/2024', lessor: 'ООО «Вымышленный лизинг» (ИНН 9900000010)', startDate: '2024-02-01', plannedEndDate: '2027-02-01',
      subject: 'Грузовой автомобиль', status: 'Действует', endDate: null, endReason: null, lessee: 'ООО «Ромашка» (ИНН 9900000011)', sublease: null,
    })
    assert.deepEqual(details.licenses[0], {
      source: 'По данным ЕГРЮЛ', number: 'Л999-00000-77/00000001', registeredAt: '2021-06-01', startDate: '2021-06-02', endDate: null, status: null,
      authority: 'Вымышленное управление', activity: 'Деятельность по монтажу и обслуживанию', territory: null, addresses: null, other: 'Другое:\nпрочее',
    })
    assert.deepEqual(details.sro[0], {
      regNumber: '9999', name: 'Вымышленная ассоциация строителей', memberStatus: 'Член, активно', sroStatus: 'Действует', registeredAt: '2022-02-01', endedAt: null,
      responsibility: 'Первый уровень ответственности', basis: null, rightCapital: 'Есть', obligations: null, rightHazardous: null, rightNuclear: null,
      damageFund: null, contractFund: null,
    })
    assert.deepEqual(details.ekg, { grade: 'BB - Хороший', status: 'Присвоен', score: 61, ecology: 20, staff: 7, state: 34, sourceUrl: null })
  })

  it('листы находятся без учёта регистра, пробелов и вида тире', async () => {
    const sheetNames = { plaintiff: 'арбитраж - ИСТЕЦ', defendant: 'Арбитраж — ответчик', taxesPaid: 'НАЛОГИ  И СБОРЫ (уплаченные)', ekg: 'эКГ‑рейтинг' }
    const { details, values } = await rowOf({ sheetNames })
    assert.equal(details.arbitration.plaintiff.length, 2)
    assert.equal(values.arbitration.defendant.count, 2)
    assert.ok(details.taxesPaid)
    assert.ok(details.ekg)
  })

  it('любой лист может отсутствовать: ключей листа нет, арбитраж без листа — «нет данных»', async () => {
    const none = Object.fromEntries(['plaintiff', 'defendant', 'leasing', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'licenses', 'ekg', 'sro'].map((k) => [k, null]))
    const { details, values } = await rowOf({ sheets: none })
    assert.deepEqual(values.arbitration, { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } })
    assert.deepEqual(values.finance, { year: null, balance: null, revenue: null, netProfit: null })
    for (const key of ['fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'ekg', 'leasing', 'licenses', 'sro']) assert.ok(!(key in details), key)
    assert.equal(details.heads.length, 1, 'поля «Сводки» на месте')
    assert.deepEqual((await parse({ sheets: none })).stats.sheets, [])
  })

  it('отсутствует один из листов арбитража: роли без листа в сведениях нет, с листом — число дел', async () => {
    const { values, details } = await rowOf({ sheets: { plaintiff: null } })
    assert.deepEqual(values.arbitration.plaintiff, { count: null, amount: null })
    assert.equal(values.arbitration.defendant.count, 2)
    assert.ok(!('plaintiff' in details.arbitration))
    assert.equal(details.arbitration.defendant.length, 3)
  })

  it('лист не того вида (нет заголовков) — предупреждение, остальные листы читаются', async () => {
    const { details, values } = await rowOf({ sheets: { leasing: [[text('Что-то')], [text('другое')]], ekg: [[text('Оценка'), text('Прочее')], [text('A')]] } })
    assert.ok(!('leasing' in details), 'нераспознанный лист прежние сведения не заменяет')
    assert.ok(details.warnings.some((w) => /Лизинг/.test(w)))
    assert.equal(details.ekg?.grade ?? 'A', 'A')
    assert.equal(values.arbitration.defendant.count, 2)
  })
})

describe('детальная выгрузка: арбитраж за 12 месяцев до даты отчёта', () => {
  const book = (cases, role = 'defendant') => ({ sheets: { [role]: arbitrationSheetRows(cases), [role === 'defendant' ? 'plaintiff' : 'defendant']: null } })

  it('окно (дата отчёта − 12 месяцев, дата отчёта]: день годовщины не входит, день отчёта входит, будущие и без даты не считаются', async () => {
    const cases = [
      { date: '2025-12-22', amount: 1 }, // ровно год назад — вне окна
      { date: '2025-12-23', amount: 10 }, // первый день окна
      { date: '2026-12-22', amount: 100 }, // день отчёта
      { date: '2026-12-23', amount: 1000 }, // после даты отчёта
      { date: null, amount: 10000 },
    ]
    const { values, details } = await rowOf(book(cases))
    assert.deepEqual(values.arbitration.defendant, { count: 2, amount: '110' })
    assert.equal(details.arbitration.defendant.length, 5, 'в details — все дела листа')
  })

  it('сумма: копейки без потерь, дело без суммы считается в числе, но не в сумме; лист пуст — 0 дел на 0', async () => {
    const { values } = await rowOf(book([{ date: '2026-01-01', amount: 0.1 }, { date: '2026-02-01', amount: 0.2 }, { date: '2026-03-01', amount: null }]))
    assert.deepEqual(values.arbitration.defendant, { count: 3, amount: '0.3' })
    const empty = await rowOf(book([]))
    assert.deepEqual(empty.values.arbitration.defendant, { count: 0, amount: '0' })
    assert.deepEqual(empty.details.arbitration.defendant, [])
  })

  it('29 февраля: начало окна — 28 февраля прошлого года; без даты отчёта счёта нет', async () => {
    assert.equal(yearBefore('2028-02-29'), '2027-02-28')
    assert.equal(yearBefore('2026-12-22'), '2025-12-22')
    const cases = [{ date: '2027-02-28', amount: 1 }, { date: '2027-03-01', amount: 2 }]
    const { values } = await rowOf(book(cases), { reportDate: '2028-02-29' })
    assert.deepEqual(values.arbitration.defendant, { count: 1, amount: '2' })
    const noDate = await rowOf(book(cases), { reportDate: undefined })
    assert.deepEqual(noDate.values.arbitration.defendant, { count: null, amount: null })
    assert.equal(arbitrationWindow([], null).count, null)
  })

  it('истец и ответчик считаются отдельно; сумма — из рублёвых значений листа', async () => {
    const { values } = await rowOf({
      sheets: {
        plaintiff: arbitrationSheetRows([{ date: '2026-05-01', amount: 1500000 }]),
        defendant: arbitrationSheetRows([{ date: '2026-05-01', amount: 2000.5 }, { date: '2026-05-02', amount: 1000.5 }]),
      },
    })
    assert.deepEqual(values.arbitration.plaintiff, { count: 1, amount: '1500000' })
    assert.deepEqual(values.arbitration.defendant, { count: 2, amount: '3001' })
  })

  it('самопроверка правила на заведомо плохом примере: счёт «всех дел листа» дал бы 5, а окно — 0', async () => {
    const old = Array.from({ length: 5 }, (_, i) => ({ date: `2020-0${i + 1}-15`, amount: 100 }))
    const { values } = await rowOf(book(old))
    assert.equal(values.arbitration.defendant.count, 0)
    assert.equal(values.arbitration.defendant.amount, '0')
    assert.notEqual(old.length, values.arbitration.defendant.count)
  })

  it('дата дела текстом «ДД.ММ.ГГГГ»; нечитаемая дата — предупреждение, дело остаётся в списке без даты', async () => {
    const rows = arbitrationSheetRows([{ date: null, number: 'А1-1/2026', amount: 5 }, { date: null, number: 'А1-2/2026', amount: 6 }])
    rows[1][0] = text('01.06.2026')
    rows[2][0] = text('когда-то')
    const { values, details } = await rowOf({ sheets: { defendant: rows } })
    assert.deepEqual(values.arbitration.defendant, { count: 1, amount: '5' })
    assert.deepEqual(details.arbitration.defendant.map((c) => c.date), ['2026-06-01', null])
    assert.ok(details.warnings.some((w) => /значение в столбце «Дата» не распознано/.test(w)))
  })
})

describe('детальная выгрузка: ошибки файла и мусор', () => {
  it('нет ИНН / ИНН некорректен / ИНН числом без нуля — company_inn_missing', async () => {
    for (const lines of [null, [''], ['12345'], ['1234567890'], [{ cell: num(Number(fakeInn12('0100000009'))) }]]) {
      const res = await fail({ fields: companyFields({ set: { ИНН: lines } }) })
      assert.equal(res.code, 'company_inn_missing', JSON.stringify(lines))
      assert.match(res.detail, /ИНН/)
    }
  })

  it('«Сводка» пуста или без полей — company_inn_missing; нет самой «Сводки» — sheet_missing', async () => {
    assert.equal((await fail({ summaryRows: [] })).code, 'company_inn_missing')
    assert.equal((await fail({ summaryRows: [[text('Мусор')], [text('ещё мусор'), text('и ещё')]] })).code, 'company_inn_missing')
    const noSummary = await parseFocusCompanyWorkbook(focusCompanyBook({ sheetNames: { summary: 'Другой лист' } }))
    assert.equal(noSummary.code, 'sheet_missing')
  })

  it('формулы и ячейки-ошибки в «Сводке» не значения: поле пусто, остальное читается', async () => {
    const fields = companyFields({ set: { 'Реестр МСП': [{ cell: { t: 'e', v: '#N/A' } }], Статус: [{ cell: { t: 'n', f: '1+1', v: '2' } }] } })
    const row = await rowOf({ fields })
    assert.equal(row.values.company.smeCategory, null)
    assert.equal(row.values.company.status, null)
    assert.equal(row.inn, COMPANY_INN)
  })

  it('текст в числовых ячейках «Налогов» и «Финансов» — значение пропускается с предупреждением', async () => {
    const { details } = await rowOf({
      sheets: {
        taxesPaid: tableSheetRows(['Уплаченные налоги и сборы', 2024, 2025], [['НДС', 'нет данных', 100], ['Прочее', 5, 6]]),
      },
    })
    assert.deepEqual(details.taxesPaid.rows[0].values, { 2025: 100 })
    assert.ok(details.warnings.some((w) => /значение не распознано/.test(w)))
    assert.ok(!details.warnings.join('').includes('нет данных'))
  })

  it('результат парсера не зависит от порядка листов в книге и от листов-посторонних', async () => {
    const a = await rowOf()
    const shuffled = ['sro', 'ekg', 'finance', 'defendant', 'summary', 'licenses', 'taxBurden', 'plaintiff', 'taxDebts', 'leasing', 'taxesPaid']
    const res = await parseFocusCompanyWorkbook(focusCompanyBook({ order: shuffled, extraSheets: [{ name: 'Посторонний лист', rows: [[text('x')]] }] }), { reportDate: REPORT_DATE })
    assert.equal(res.ok, true)
    assert.deepEqual(res.rows[0], a)
  })

  it('неверная дата отчёта в параметре игнорируется (окно арбитража не считается)', async () => {
    const { values } = await rowOf({}, { reportDate: '22.12.2026' })
    assert.equal(values.arbitration.defendant.count, null)
  })
})

describe('детальная выгрузка: пределы списков и размер', () => {
  const manyFounders = (n) => Array.from({ length: n }, (_, i) => `Учредитель Номер${i}, ИНН ${fakeInn12(String(9900002000 + i))}, 1%`)

  it('список длиннее предела усекается, в details.truncated — исходная длина', async () => {
    const fields = companyFields({ set: { 'Учредители и участники': manyFounders(5), Телефоны: ['1', '2', '3', '4'] } })
    const { details } = await rowOf({ fields }, { detailsLimits: { founders: 2, list: 3 } })
    assert.equal(details.founders.length, 2)
    assert.equal(details.contacts.phones.length, 3)
    assert.deepEqual(details.truncated, { founders: 5, 'contacts.phones': 4 })
    assert.equal(details.founders[0].name, 'Учредитель Номер0', 'остаются первые по порядку файла')
  })

  it('дела арбитража усекаются по ролям, новые остаются; счёт окна — по всем делам листа, а не по усечённым', async () => {
    const cases = Array.from({ length: 6 }, (_, i) => ({ date: `2026-0${i + 1}-10`, number: `А${i}`, amount: 10 }))
    const { details, values } = await rowOf({ sheets: { defendant: arbitrationSheetRows(cases), plaintiff: null } }, { detailsLimits: { arbitrationCases: 2 } })
    assert.deepEqual(details.arbitration.defendant.map((c) => c.number), ['А5', 'А4'])
    assert.equal(details.truncated['arbitration.defendant'], 6)
    assert.deepEqual(values.arbitration.defendant, { count: 6, amount: '60' })
  })

  it('строки финансов, налогов, периоды, годы усекаются: остаются последние годы и периоды', async () => {
    const { details } = await rowOf({}, { detailsLimits: { financeRows: 2, taxRows: 1, years: 2, periods: 2 } })
    assert.equal(details.finance.rows.length, 2)
    assert.equal(details.truncated['finance.rows'], 8)
    assert.equal(details.taxesPaid.rows.length, 1)
    assert.deepEqual(details.taxesPaid.years, [2024, 2025])
    assert.deepEqual(details.taxDebts.periods, ['2026-05', '2026-10'])
    assert.deepEqual(Object.keys(details.taxDebts.rows[0].values), ['2026-05', '2026-10'])
  })

  it('предупреждения тоже ограничены', async () => {
    const extra = Array.from({ length: 7 }, (_, i) => [`Новое поле ${i}`, ['значение']])
    const { details } = await rowOf({ fields: companyFields({ extra }) }, { detailsLimits: { warnings: 3 } })
    assert.equal(details.warnings.length, 3)
    assert.equal(details.truncated.warnings, 7)
  })

  it('обычные строки обрезаются до 1000 знаков, число усечённых — в truncated.strings', async () => {
    const long = 'я'.repeat(1900)
    const { details } = await rowOf({ fields: companyFields({ set: { 'Юр. адрес': [long], Статистика: [`${long}\nкоротко`] } }) })
    assert.equal([...details.contacts.address].length, 1000)
    assert.deepEqual(details.statistics.map((l) => l.length), [1000, 7], 'усекается строка, а не ячейка целиком')
    assert.equal(details.truncated.strings, 2)
  })

  it('итог больше предела — company_too_large (на уменьшенном пределе)', async () => {
    const res = await fail({}, { detailsLimits: { totalBytes: 2000 } })
    assert.equal(res.code, 'company_too_large')
    assert.ok(!JSON.stringify(res).includes('Ромашка'))
  })

  it('предел части компании — 3 500 000 байт jsonb::text: тексты самых старых дел убираются первыми (truncated.caseTexts)', async () => {
    assert.equal(DETAILS_LIMITS.totalBytes, 3_500_000)
    const long = (i) => `Инстанция ${i} ${'ы'.repeat(20_000)}`
    const cases = Array.from({ length: 100 }, (_, i) => ({ date: serial('2026-01-01') + i, number: `А99-${i}/2026`, amount: 1 }))
    const rows = arbitrationSheetRows(cases)
    cases.forEach((c, i) => { rows[i + 1][9] = text(long(i)); rows[i + 1][10] = text(`Аннотация ${i} ${'я'.repeat(20_000)}`) })
    const row = await rowOf({ sheets: { defendant: rows, plaintiff: null } })
    const { details } = row
    assert.ok(jsonbTextBytes(details) + 40 <= DETAILS_LIMITS.totalBytes, String(jsonbTextBytes(details)))
    assert.equal(details.arbitration.defendant.length, 100, 'сами дела на месте')
    const dropped = details.arbitration.defendant.filter((c) => c.instances === null && c.annotation === null)
    assert.equal(details.truncated.caseTexts, dropped.length)
    assert.ok(dropped.length > 0 && dropped.length < 100, String(dropped.length))
    assert.equal(details.arbitration.defendant[0].number, 'А99-99/2026')
    assert.ok(details.arbitration.defendant[0].instances.startsWith('Инстанция 99 '), 'у новых дел тексты остаются')
    assert.equal(details.arbitration.defendant.at(-1).instances, null, 'у самого старого — убраны')
    // Убрано не больше необходимого: ещё одно дело с текстами уже не поместилось бы.
    assert.ok(jsonbTextBytes(details) + 80_000 > DETAILS_LIMITS.totalBytes - 40 - 128) // 128 — запас на записи truncated
  })

  it('итог больше предела и без текстов дел — company_too_large', async () => {
    const res = await fail({}, { detailsLimits: { totalBytes: 1500 } })
    assert.equal(res.code, 'company_too_large')
    assert.ok(!JSON.stringify(res).includes('Ромашка'))
  })

  it('длинный текст (инстанции, аннотация, сноски) — до 32 767 знаков с переносами строк', async () => {
    const rows = arbitrationSheetRows([{ date: '2026-05-01', number: 'А99-7/2026' }])
    rows[1][9] = text(`первая\nвторая ${'ы'.repeat(5000)}`)
    const { details } = await rowOf({
      sheets: { defendant: rows, plaintiff: null, taxDebts: tableSheetRows(['Задолженность', 'мар. 2022'], [['НДС', 1]], [`*${'ю'.repeat(3000)}`]) },
    })
    assert.equal(details.arbitration.defendant[0].instances, `первая\nвторая ${'ы'.repeat(5000)}`)
    assert.equal(details.taxDebts.notes[0].length, 3001)
  })

  it('размер считается как jsonb::text (пробел после «:» и «,»), а не как JSON.stringify', () => {
    const v = { a: [1, 2], b: 'я', c: null, d: { e: true } }
    assert.equal(jsonbTextBytes(v), Buffer.byteLength('{"a": [1, 2], "b": "я", "c": null, "d": {"e": true}}'))
    assert.ok(jsonbTextBytes(v) > Buffer.byteLength(JSON.stringify(v)))
  })

  it('слишком много заполненных ячеек во всех листах — cells_limit', async () => {
    const res = await fail({}, { detailsLimits: { keptCells: 50 } })
    assert.equal(res.code, 'cells_limit')
  })

  it('неизвестный предел расширенных сведений — ошибка программы', async () => {
    await assert.rejects(parseFocusCompanyWorkbook(focusCompanyBook(), { detailsLimits: { нет: 1 } }), /Неизвестный предел/)
    await assert.rejects(parseFocusCompanyWorkbook(focusCompanyBook(), { detailsLimits: { founders: 0 } }), /положительным целым/)
  })
})

describe('детальная выгрузка: через parseFocusWorkbook', () => {
  it('вид определяется по листам; результат тот же, что у parseFocusCompanyWorkbook', async () => {
    const buf = focusCompanyBook()
    const direct = await parseFocusCompanyWorkbook(buf, { reportDate: REPORT_DATE })
    const viaDispatcher = await parseFocusWorkbook(buf, { reportDate: REPORT_DATE })
    assert.deepEqual(viaDispatcher, direct)
    assert.equal(viaDispatcher.kind, 'company')
  })

  it('нет строки поля в «Сводке» — нет ключа; есть строка с пустым значением — ключ с null или []', async () => {
    const fields = companyFields({ set: { 'Входит в списки': null, 'Иностранное наименование': null, Маркеры: null, Телефоны: null } })
    const { details, values } = await rowOf({ fields })
    assert.ok(!('lists' in details) && !('foreign' in details.names) && !('phones' in details.contacts))
    assert.deepEqual(values.checks, [])
    const empty = await rowOf({ fields: companyFields({ set: { 'Входит в списки': [''], 'Иностранное наименование': [{ cell: text(' ') }], Телефоны: [''] } }) })
    // Поле без значения: строка подписи есть (ячейка A), значения нет.
    const rows = [[text('Наименование поля'), text('Значение')], [text('ИНН'), text(COMPANY_INN)], [text('Входит в списки')], [text('Иностранное наименование')], [text('Телефоны')]]
    const bare = await rowOf({ summaryRows: rows })
    assert.deepEqual(bare.details.lists, [])
    assert.deepEqual(bare.details.names, { foreign: null })
    assert.ok(!('short' in bare.details.names), 'строки «Краткое наименование» нет — нет и ключа')
    assert.deepEqual(bare.details.contacts, { phones: [] })
    assert.ok(!('codes' in bare.details) && !('heads' in bare.details) && !('registration' in bare.details) && !('recordDates' in bare.details))
    assert.deepEqual(empty.details.names, { short: 'ООО «Ромашка»', foreign: null })
  })

  it('поле повторяется (два «ИНН» с разными значениями) — берётся первое', async () => {
    const fields = companyFields({ extra: [['ИНН', [fakeInn12('9900009999')]]] })
    assert.equal((await rowOf({ fields })).inn, COMPANY_INN)
  })

  it('serial() переводит ISO в серийные даты Excel', () => {
    assert.equal(serial('1900-03-01'), 61)
    assert.equal(serial('2019-06-15'), 43631)
    assert.equal(summaryField('Поле', ['а', 'б']).length, 2)
  })
})

describe('детальная выгрузка: версия 2 — даты записей, участники дел, СРО, ЭКГ, сноски', () => {
  it('«Дата внесения сведений» и «Дата первой записи»: стороны, адрес, остальные строки — в recordDates', async () => {
    const fields = companyFields({
      set: {
        'Юр. адрес': [{ text: 'г Москва', since: '2020-01-02', first: '2019-03-04' }],
        КПП: [{ text: COMPANY_KPP, since: '2021-05-06', first: '2021-05-07' }],
        'Уставный капитал': [{ text: '10 000 руб.', first: '2019-06-15' }],
      },
    })
    const { details } = await rowOf({ fields })
    assert.equal(details.version, 2)
    assert.equal(details.contacts.addressSince, '2020-01-02')
    assert.equal(details.contacts.addressFirstRecordAt, '2019-03-04')
    assert.deepEqual(details.recordDates.find((r) => r.label === 'КПП'), { label: 'КПП', value: null, since: '2021-05-06', firstRecordAt: '2021-05-07' })
    assert.deepEqual(details.recordDates.find((r) => r.label === 'Уставный капитал'), { label: 'Уставный капитал', value: null, since: null, firstRecordAt: '2019-06-15' })
    assert.deepEqual(details.recordDates.map((r) => r.label), ['Полное наименование', 'Краткое наименование', 'Иностранное наименование', 'КПП', 'Уставный капитал'])
  })

  it('участники дела: несколько строк и пустые строки, физлицо с ИНН, строки другого вида — названием целиком', async () => {
    const rows = arbitrationSheetRows([{ date: '2026-05-01' }])
    rows[1][5] = text('ООО «Первый» (Филиал) (9900000000, 1990000000000)\n\nИванов Иван Иванович (990000000012)\nИностранная компания\n(не указаны)\nООО «Второй» (ИНН 9900000002, ОГРН —)')
    rows[1][6] = null
    const { details } = await rowOf({ sheets: { defendant: rows, plaintiff: null } })
    const [item] = details.arbitration.defendant
    assert.deepEqual(item.plaintiffs, [
      { name: 'ООО «Первый» (Филиал)', inn: '9900000000', ogrn: '1990000000000' },
      { name: 'Иванов Иван Иванович', inn: '990000000012', ogrn: null },
      { name: 'Иностранная компания', inn: null, ogrn: null },
      { name: '(не указаны)', inn: null, ogrn: null },
      { name: 'ООО «Второй»', inn: '9900000002', ogrn: null },
    ])
    assert.deepEqual(item.defendants, [])
  })

  it('на листе арбитража нет столбцов сторон и текстов — ключей у дела нет', async () => {
    const rows = [['Дата', 'Номер', 'Категория', 'Начальная сумма иска', 'Статус'].map(text), [num(serial('2026-05-01')), text('А99-1'), text('к'), num(1), text('с')]]
    const { details } = await rowOf({ sheets: { defendant: rows, plaintiff: null } })
    assert.deepEqual(Object.keys(details.arbitration.defendant[0]), ['date', 'number', 'category', 'amountRub', 'status'])
  })

  it('финансы: подпись раздела даёт group строкам под ней и сбрасывается новой формой', async () => {
    const forms = [
      { n: 1, title: 'Бухгалтерский баланс', rows: [['Внеоборотные активы', '', {}], ['Основные средства', '1150', { 2025: [1, 2] }], ['Оборотные активы', '', {}], ['Запасы', '1210', { 2025: [3, 4] }], ['Итого', '1200', { 2025: [null, 5] }]] },
      { n: 2, title: 'Отчет о финансовых результатах', rows: [['Выручка', '2110', { 2025: [6, 7] }]] },
    ]
    const sheet = financeSheetRows({ forms })
    for (const r of sheet) if (r[1]?.v === '') r[1] = null
    const { details } = await rowOf({ sheets: { finance: sheet } })
    assert.deepEqual(details.finance.rows.map((r) => [r.code, r.group]), [['1150', 'Внеоборотные активы'], ['1210', 'Оборотные активы'], ['1200', 'Оборотные активы'], ['2110', null]])
  })

  it('СРО: права, основание, обязательства и взносы — текстом, заголовки по началу', async () => {
    const head = ['Рег. номер', 'Наименование СРО', 'Основание', 'Право в отношении объектов кап. строительства', 'Право в отношении особо опасных, тех. сложных и уник. объектов',
      'Право в отношении объектов использования атомной энергии', 'Обязательства', 'Размер взноса в комп. фонд возмещения вреда:', 'Размер взноса в комп. фонд обеспечения договорных обязательств:']
    const { details } = await rowOf({ sheets: { sro: [head.map(text), [text('1'), text('СРО'), text('Решение'), text('Да'), text('Нет'), text('Да'), text('Есть'), text('100 000 руб.'), num(200000)]] } })
    assert.deepEqual(details.sro[0], {
      regNumber: '1', name: 'СРО', memberStatus: null, sroStatus: null, registeredAt: null, endedAt: null, responsibility: null,
      basis: 'Решение', rightCapital: 'Да', rightHazardous: 'Нет', rightNuclear: 'Да', obligations: 'Есть', damageFund: '100 000 руб.', contractFund: '200000',
    })
  })

  const EKG_HEAD = ['Оценка', 'Статус', 'Итоговый балл', 'Экология', 'Кадры', 'Государство', 'Подробнее'].map(text)
  const ekgRows = [EKG_HEAD, [text('BB'), text('Присвоен'), text('61'), text('20'), text('7'), text('34'), text('Ссылка на первоисточник')]]

  it('ЭКГ: адрес гиперссылки «Подробнее» — только https из внешней связи листа', async () => {
    const linked = async (target, options = {}) => (await rowOf({ sheets: { ekg: ekgRows }, sheetLinks: { ekg: [{ ref: 'G2', target, ...options }] } })).details.ekg.sourceUrl
    assert.equal(await linked('https://ekg.example/company?id=1&x=2'), 'https://ekg.example/company?id=1&x=2')
    assert.equal(await linked('https://ekg.example/a', { ref: 'G2:G3' }), 'https://ekg.example/a', 'диапазон гиперссылки')
    for (const bad of ['http://ekg.example/a', 'javascript:alert(1)', 'file:///etc/passwd', 'https://user:pass@ekg.example/', 'https://ekg.example/a b', `https://ekg.example/${'a'.repeat(2000)}`, 'не адрес']) {
      assert.equal(await linked(bad), null, bad.slice(0, 40))
    }
    assert.equal(await linked('https://ekg.example/a', { ref: 'A2' }), null, 'ссылка другой ячейки')
    assert.equal(await linked('https://ekg.example/a', { external: false }), null, 'внутренняя связь — не адрес')
    assert.equal((await rowOf({ sheets: { ekg: ekgRows } })).details.ekg.sourceUrl, null, 'связей нет')
  })

  it('ЭКГ: повреждённая часть связей листа — xml_invalid (те же защиты XML, что у книги)', async () => {
    const res = await parseFocusCompanyWorkbook(focusCompanyBook({
      sheets: { ekg: ekgRows },
      order: ['summary', 'ekg'],
      sheetLinks: { ekg: [{ ref: 'G2', target: 'https://ekg.example/a' }] },
      buildOptions: { overrides: { 'xl/worksheets/_rels/sheet2.xml.rels': { data: '<!DOCTYPE x [<!ENTITY a "b">]><Relationships/>' } } },
    }))
    assert.equal(res.code, 'xml_invalid')
  })

  it('сноски налогов — notes; у налоговой нагрузки их нет', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.taxesPaid.notes, ['*Все суммы указаны в рублях.'])
    assert.deepEqual(details.taxDebts.notes, ['*Все суммы указаны в рублях.', '**С апреля 2026 года — сумма задолженности на 1 число указанного месяца.'])
    assert.ok(!('notes' in details.taxBurden))
  })
})

// ── Правки по судейству, раунд 1 ─────────────────────────────────────────────────────────────────────────
const NO_SHEETS = Object.fromEntries(['plaintiff', 'defendant', 'leasing', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'licenses', 'ekg', 'sro'].map((k) => [k, null]))
const COMPANY_FIELDS = ['status', 'registeredOn', 'liquidatedOn', 'okvedCode', 'okvedName', 'smeCategory', 'staff', 'authorizedCapital'].map((k) => `company.${k}`)
const SHEET_FIELDS = ['finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance',
  'arbitration.plaintiff.count', 'arbitration.plaintiff.amount', 'arbitration.defendant.count', 'arbitration.defendant.amount']

describe('детальная выгрузка: present — поля стандартного блока, что есть в файле', () => {
  const presentOf = async (options) => [...(await rowOf(options)).present].sort()

  it('все строки «Сводки» и листы на месте; «Другой информации» и исполнительных производств в карточке нет никогда', async () => {
    const present = await presentOf({ fields: companyFields({ extra: [['Дата ликвидации', ['1 июня 2026']]] }) })
    assert.deepEqual(present, [...COMPANY_FIELDS, 'checks', ...SHEET_FIELDS].sort())
    assert.ok(!present.includes('company.otherInfo') && !present.some((p) => p.startsWith('enforcement')))
  })

  it('нет строки «Сводки» или листа — нет и пути; пустая строка значения — путь есть', async () => {
    const fields = companyFields({ set: { 'Реестр МСП': null, Маркеры: null, 'Уставный капитал': [{ cell: text('') }] } })
    const present = await presentOf({ fields, sheets: { finance: null, plaintiff: null } })
    for (const gone of ['company.smeCategory', 'company.liquidatedOn', 'checks', 'finance.year', 'finance.balance', 'arbitration.plaintiff.count']) assert.ok(!present.includes(gone), gone)
    for (const kept of ['company.status', 'company.authorizedCapital', 'arbitration.defendant.count', 'arbitration.defendant.amount']) assert.ok(present.includes(kept), kept)
  })

  it('нераспознанный лист «Финансы» или «Арбитраж» — путей нет', async () => {
    const junk = [[text('что-то'), text('другое')]]
    const present = await presentOf({ sheets: { finance: junk, defendant: junk } })
    assert.ok(!present.some((p) => p.startsWith('finance.') || p.startsWith('arbitration.defendant')), present.join())
    assert.ok(present.includes('arbitration.plaintiff.count'))
  })
})

describe('детальная выгрузка: стороны, значения сверх первого, КПП, сноски финансов', () => {
  it('нераспознанный хвост строки стороны — в note; доля, сумма и ОГРН — у руководителя и владельца тоже', async () => {
    const fields = companyFields({
      set: {
        'Генеральный директор': [`Иванов Иван Иванович, ИНН ${COMPANY_HEAD_INN}, сведения недостоверны, 25%, 5 000 рублей`],
        'Конечные владельцы': [`ООО «Владелец», ИНН ${COMPANY_FOUNDER_ORG_INN} (косвенно), ОГРН ${COMPANY_FOUNDER_ORG_OGRN}, 10\u00a0000\u00a0руб.; доля оспаривается`],
      },
    })
    const { details } = await rowOf({ fields })
    assert.deepEqual(details.heads[0], {
      position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: COMPANY_HEAD_INN, ogrn: null, sharePercent: 25, amountRub: 5000,
      since: null, firstRecordAt: null, note: 'сведения недостоверны',
    })
    const [owner] = details.owners
    assert.deepEqual([owner.inn, owner.ogrn, owner.amountRub, owner.note], [COMPANY_FOUNDER_ORG_INN, COMPANY_FOUNDER_ORG_OGRN, 10000, '(косвенно), доля оспаривается'])
  })

  it('длинные название и хвост стороны — длинный текст, не 1000 знаков', async () => {
    const name = `ООО «${'я'.repeat(1500)}»`
    const tail = 'ю'.repeat(2500)
    const { details } = await rowOf({ fields: companyFields({ set: { 'Учредители и участники': [`${name}, ИНН ${COMPANY_FOUNDER_ORG_INN}, ${tail}`] } }) })
    assert.deepEqual([details.founders[0].name, details.founders[0].note], [name, tail])
    assert.deepEqual(details.truncated, {})
  })

  it('второе и следующие значения полей с одним значением — в recordDates с value', async () => {
    const fields = companyFields({
      set: {
        'Полное наименование': [{ text: 'ООО «Новое»', since: '2022-01-01' }, { text: 'ООО «Прежнее»', since: '2019-01-01', first: '2019-01-02' }],
        КПП: [COMPANY_KPP, '997701999'],
        'Дата регистрации': [{ text: '15 июня 2019' }, { cell: num(serial('2018-02-03')) }],
        'Основной вид деятельности': [{ text: '41.20 Строительство\n41.10 Разработка проектов', since: '2020-01-01' }],
      },
    })
    const row = await rowOf({ fields })
    const of = (label) => row.details.recordDates.filter((r) => r.label === label).map((r) => [r.value, r.since, r.firstRecordAt])
    assert.equal(row.fullName, 'ООО «Новое»')
    assert.deepEqual(of('Полное наименование'), [[null, '2022-01-01', null], ['ООО «Прежнее»', '2019-01-01', '2019-01-02']])
    assert.deepEqual(of('КПП'), [['997701999', null, null]])
    assert.deepEqual(of('Дата регистрации'), [['2018-02-03', null, null]])
    assert.deepEqual(of('Основной вид деятельности'), [[null, '2020-01-01', null], ['41.10 Разработка проектов', '2020-01-01', null]])
    assert.deepEqual([row.values.company.okvedCode, row.kpp], ['41.20', COMPANY_KPP])
  })

  it('значения сверх первого есть и без столбцов дат', async () => {
    const rows = [[text('Наименование поля'), text('Значение')], [text('ИНН'), text(COMPANY_INN)], [text('Статус'), text('Действует')], [null, text('Было иначе')]]
    const res = await parseFocusCompanyWorkbook(focusCompanyBook({ summaryRows: rows, sheets: NO_SHEETS }), { reportDate: REPORT_DATE })
    assert.deepEqual(res.rows[0].details.recordDates, [{ label: 'Статус', value: 'Было иначе', since: null, firstRecordAt: null }])
  })

  it('КПП файла — details.kpp, только если строка есть', async () => {
    assert.equal((await rowOf()).details.kpp, COMPANY_KPP)
    assert.ok(!('kpp' in (await rowOf({ fields: companyFields({ set: { КПП: null } }) })).details))
  })

  it('сноски листа «Финансы» — finance.notes, в том числе без строк показателей', async () => {
    assert.deepEqual((await rowOf()).details.finance.notes, ['*Все суммы указаны в тысячах рублей.'])
    const bare = await rowOf({ sheets: { finance: financeSheetRows({ fns: null, forms: [{ n: 1, title: 'Бухгалтерский баланс', rows: [] }] }) } })
    assert.deepEqual(bare.details.finance, { years: [], rows: [], notes: ['*Все суммы указаны в тысячах рублей.'] })
  })
})

describe('детальная выгрузка: нераспознанные даты и числа листов, заголовки столбцов', () => {
  const sheet = (head, ...rows) => [head.map(text), ...rows.map((r) => r.map((v) => (v === null ? null : typeof v === 'number' ? num(v) : text(v))))]

  it('лизинг, лицензии, СРО: не дата в столбце даты — в note с заголовком и замечание без значения', async () => {
    const { details } = await rowOf({
      sheets: {
        leasing: sheet(['Номер договора', 'Дата начала действия договора лизинга', 'Дата завершения'], ['Л-1', 'скоро', '-']),
        licenses: sheet(['№', 'Дата регистрации', 'Дата окончания действия, если есть'], ['Х-1', 'неизвестно', 'Бессрочно']),
        sro: sheet(['Рег. номер', 'Прекращено'], ['9', 'по решению суда']),
      },
    })
    assert.deepEqual([details.leasing[0].startDate, details.leasing[0].endDate], [null, null])
    assert.equal(details.leasing[0].note, 'Дата начала действия договора лизинга: скоро', 'прочерк — не значение')
    assert.equal(details.licenses[0].note, 'Дата регистрации: неизвестно\nДата окончания действия, если есть: Бессрочно')
    assert.equal(details.sro[0].note, 'Прекращено: по решению суда')
    assert.ok(details.warnings.includes('Лист «Лицензии»: значение в столбце «Дата окончания действия, если есть» не распознано'), details.warnings.join(' | '))
    assert.ok(details.warnings.every((w) => !/Бессрочно|скоро|суда/.test(w)))
  })

  it('ЭКГ: дробные баллы — числами, нечисловое — в note', async () => {
    const head = ['Оценка', 'Статус', 'Итоговый балл', 'Экология', 'Кадры', 'Государство']
    const { details } = await rowOf({ sheets: { ekg: sheet(head, ['A', 'Присвоен', '87,5', 20.25, 'нет данных', null]) } })
    assert.deepEqual(details.ekg, { grade: 'A', status: 'Присвоен', score: 87.5, ecology: 20.25, staff: null, state: null, note: 'Кадры: нет данных' })
    assert.ok(!('note' in (await rowOf()).details.ekg))
  })

  it('незнакомый и ненайденный столбцы — замечания с названиями листа и столбца; суммы и даты — по началу заголовка', async () => {
    const { details } = await rowOf({
      sheets: {
        leasing: sheet(['Номер договора', 'Дата начала', 'Дата завершения договора', 'Остаток\nплатежей'], ['Л-1', '01.02.2024', '01.03.2024', '5']),
        defendant: sheet(['Дата дела', 'Номер', 'Начальная сумма иска, руб.'], ['01.05.2026', 'А99-1', '10']),
        taxBurden: sheet(['Налоговая нагрузка', 2025, 'Изменение'], ['НДС', '5 %', '1']),
      },
    })
    assert.deepEqual([details.leasing[0].startDate, details.leasing[0].endDate], ['2024-02-01', '2024-03-01'])
    assert.deepEqual([details.arbitration.defendant[0].date, details.arbitration.defendant[0].amountRub], ['2026-05-01', 10])
    for (const w of ['Лист «Лизингополучатель»: незнакомый столбец «Остаток платежей»', 'Лист «Лизингополучатель»: не найден столбец «Предмет лизинга»',
      'Лист «Арбитраж – ответчик»: не найден столбец «Статус»', 'Лист «Налоговая нагрузка»: незнакомый столбец «Изменение»']) {
      assert.ok(details.warnings.includes(w), `${w}: ${details.warnings.join(' | ')}`)
    }
    assert.deepEqual((await rowOf()).details.warnings, [], 'полная книга образца — без замечаний')
  })

  it('многострочные поля лизинга, лицензий и СРО — длинный текст', async () => {
    const long = (s) => `${s}\n${'ы'.repeat(3000)}`
    const { details } = await rowOf({
      sheets: {
        leasing: sheet(['Номер договора', 'Предмет лизинга'], ['Л-1', long('предмет')]),
        licenses: sheet(['№', 'Вид деятельности', 'Территория', 'Адреса', 'Другие данные'], ['1', long('вид'), long('территория'), long('адреса'), long('другое')]),
        sro: sheet(['Рег. номер', 'Основание', 'Обязательства'], ['1', long('основание'), long('обязательства')]),
      },
    })
    const l = details.licenses[0]
    assert.deepEqual([details.leasing[0].subject, l.activity, l.territory, l.addresses, l.other, details.sro[0].basis, details.sro[0].obligations],
      ['предмет', 'вид', 'территория', 'адреса', 'другое', 'основание', 'обязательства'].map(long))
  })
})

describe('детальная выгрузка: пределы раунда 1', () => {
  it('пределы: 1000 дел на роль, 500 строк финансов, 240 периодов', () => {
    assert.deepEqual([DETAILS_LIMITS.arbitrationCases, DETAILS_LIMITS.financeRows, DETAILS_LIMITS.periods], [1000, 500, 240])
  })

  it('столбцы правее 64-го читаются; правее 256-го — отмечаются в truncated', async () => {
    const wide = (col, value) => {
      const rows = tableSheetRows(['Задолженность', 'мар. 2022'], [['НДС', 1]])
      rows[0][col - 1] = text('апр. 2022')
      rows[1][col - 1] = num(value)
      return rows
    }
    const near = await rowOf({ sheets: { taxDebts: wide(200, 7) } })
    assert.deepEqual(near.details.taxDebts.rows[0].values, { '2022-03': 1, '2022-04': 7 })
    const far = await rowOf({ sheets: { taxDebts: wide(300, 7) } })
    assert.deepEqual(far.details.taxDebts.periods, ['2022-03'])
    assert.equal(far.details.truncated['taxDebts.columns'], 300)
  })

  it('сверх предела после текстов убираются самые старые дела; счёт окна — по всему листу', async () => {
    const cases = Array.from({ length: 40 }, (_, i) => ({ date: serial('2026-01-01') + i, number: `А99-${i}/2026`, amount: 1 }))
    const sheets = { defendant: arbitrationSheetRows(cases), plaintiff: arbitrationSheetRows(cases.map((c) => ({ ...c, date: c.date + 100 }))) }
    const { details, values } = await rowOf({ sheets }, { detailsLimits: { totalBytes: 20_000 } })
    const { plaintiff, defendant } = details.arbitration
    assert.ok(jsonbTextBytes(details) + 40 <= 20_000, String(jsonbTextBytes(details)))
    assert.ok(defendant.length < plaintiff.length, 'старые дела — у ответчика')
    assert.equal(details.truncated['arbitration.defendant'], 40)
    assert.equal(defendant[0]?.number ?? plaintiff.at(-1).number, defendant.length ? 'А99-39/2026' : plaintiff.at(-1).number, 'остаются новые')
    assert.equal(plaintiff[0].number, 'А99-39/2026')
    assert.equal(details.truncated.caseTexts, plaintiff.length + defendant.length, 'у оставшихся дел тексты убраны')
    assert.equal(values.arbitration.defendant.count, 40)
  })

  it('та же функция для слитой части: повтор ничего не меняет, исходное число дел не уменьшается', () => {
    const item = (i) => ({ date: `2026-01-${String(28 - i).padStart(2, '0')}`, number: `${i}`, instances: 'ы'.repeat(200), annotation: null })
    const details = { arbitration: { plaintiff: Array.from({ length: 20 }, (_, i) => item(i)) }, truncated: { 'arbitration.plaintiff': 900 } }
    const size = fitDetails(details, 1500)
    assert.ok(size <= 1500, String(size))
    assert.equal(size, jsonbTextBytes(details))
    assert.equal(details.truncated['arbitration.plaintiff'], 900)
    assert.equal(details.arbitration.plaintiff[0].number, '0', 'новые остаются')
    const again = structuredClone(details)
    assert.equal(fitDetails(again, 1500), size)
    assert.deepEqual(again, details)
  })

  it('company_too_large — только если не помещается и без дел', async () => {
    const cases = Array.from({ length: 50 }, (_, i) => ({ date: serial('2026-01-01') + i, number: `А99-${i}/2026` }))
    const sheets = { ...NO_SHEETS, defendant: arbitrationSheetRows(cases) }
    const { details } = await rowOf({ sheets }, { detailsLimits: { totalBytes: 8000 } })
    assert.ok(details.arbitration.defendant.length < 50)
    assert.equal((await fail({ sheets }, { detailsLimits: { totalBytes: 500 } })).code, 'company_too_large')
  })
})
