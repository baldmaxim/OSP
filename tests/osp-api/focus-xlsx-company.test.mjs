// Разбор детальной выгрузки «Контур.Фокус» по одной компании (server/osp-api/src/lib/focus/company.js): «Сводка и история» и листы.
// Книги собираются вручную (tests/osp-api/lib/focus-xlsx-builder.mjs), все данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFocusCompanyWorkbook } from '../../server/osp-api/src/lib/focus/company.js'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { jsonbTextBytes, yearBefore } from '../../server/osp-api/src/lib/focus/companyCells.js'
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
    assert.equal(none.details.finance, null)
    assert.equal(none.details.fns, null)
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
    assert.deepEqual(details.heads, [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: COMPANY_HEAD_INN, since: '2024-05-17' }])
    assert.deepEqual(details.founders, [
      { name: 'Петров Пётр Петрович', inn: COMPANY_FOUNDER_INN, ogrn: null, sharePercent: 60, amountRub: 6000, since: '2025-07-11' },
      { name: 'ООО «Лютик, Ландыш»', inn: COMPANY_FOUNDER_ORG_INN, ogrn: COMPANY_FOUNDER_ORG_OGRN, sharePercent: 40, amountRub: 4000.5, since: '2025-07-11' },
    ])
    assert.equal(details.owners.length, 2)
    assert.deepEqual(details.owners[0], { name: 'Петров Пётр Петрович', inn: COMPANY_FOUNDER_INN, sharePercent: 60 })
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
    assert.deepEqual(details.names, { foreign: 'Romashka Ltd' })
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
    assert.deepEqual(grouped.details.warnings, ['Арбитраж (истец): не распознана дата дела (×3)'])
  })
})

describe('детальная выгрузка: листы', () => {
  it('финансы: годы, строки форм 1–2 со значением «Конец», показатели ФНС; формы 3, 4 и 6 не входят', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.fns, { year: 2025, incomeThousandRub: 215330, expensesThousandRub: 201870 })
    assert.deepEqual(details.finance.years, [2024, 2025])
    assert.deepEqual(details.finance.rows.map((r) => [r.form, r.code]), [[1, '1600'], [1, '1150'], [1, '1210'], [2, '2110'], [2, '2400']])
    assert.deepEqual(details.finance.rows[0], { form: 1, code: '1600', name: 'Баланс', values: { 2024: 120, 2025: 251 } })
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

  it('арбитраж: дела по ролям, новые сверху, без сторон и аннотаций', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.arbitration.defendant.map((c) => c.number), ['А99-300/2026', 'А99-10/2026', 'А99-5/2024'])
    assert.deepEqual(details.arbitration.plaintiff[0], {
      date: '2026-06-10', number: 'А99-100/2026', category: 'О неисполнении обязательств', amountRub: 1000000, status: 'Решение вступило в силу',
    })
    assert.deepEqual(Object.keys(details.arbitration.plaintiff[0]), ['date', 'number', 'category', 'amountRub', 'status'])
    assert.ok(!JSON.stringify(details.arbitration).includes('Служебная аннотация'))
    assert.ok(!JSON.stringify(details.arbitration).includes('Истец-Вымышленный'))
  })

  it('лизинг (заголовок «Статуc» с латинской c), лицензии (дата-число с долей суток), СРО (даты текстом), ЭКГ-рейтинг', async () => {
    const { details } = await rowOf()
    assert.deepEqual(details.leasing[0], {
      number: 'ЛД-1/2024', lessor: 'ООО «Вымышленный лизинг» (ИНН 9900000010)', startDate: '2024-02-01', plannedEndDate: '2027-02-01',
      subject: 'Грузовой автомобиль', status: 'Действует', endDate: null, endReason: null,
    })
    assert.deepEqual(details.licenses[0], {
      source: 'По данным ЕГРЮЛ', number: 'Л999-00000-77/00000001', registeredAt: '2021-06-01', startDate: '2021-06-02', endDate: null, status: null,
      authority: 'Вымышленное управление', activity: 'Деятельность по монтажу и обслуживанию',
    })
    assert.deepEqual(details.sro[0], {
      regNumber: '9999', name: 'Вымышленная ассоциация строителей', memberStatus: 'Член, активно', sroStatus: 'Действует', registeredAt: '2022-02-01', endedAt: null,
      responsibility: 'Первый уровень ответственности',
    })
    assert.deepEqual(details.ekg, { grade: 'BB - Хороший', status: 'Присвоен', score: 61, ecology: 20, staff: 7, state: 34 })
  })

  it('листы находятся без учёта регистра, пробелов и вида тире', async () => {
    const sheetNames = { plaintiff: 'арбитраж - ИСТЕЦ', defendant: 'Арбитраж — ответчик', taxesPaid: 'НАЛОГИ  И СБОРЫ (уплаченные)', ekg: 'эКГ‑рейтинг' }
    const { details, values } = await rowOf({ sheetNames })
    assert.equal(details.arbitration.plaintiff.length, 2)
    assert.equal(values.arbitration.defendant.count, 2)
    assert.ok(details.taxesPaid)
    assert.ok(details.ekg)
  })

  it('любой лист может отсутствовать: поля — null / [], арбитраж без листа — «нет данных»', async () => {
    const none = Object.fromEntries(['plaintiff', 'defendant', 'leasing', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'licenses', 'ekg', 'sro'].map((k) => [k, null]))
    const { details, values } = await rowOf({ sheets: none })
    assert.deepEqual(values.arbitration, { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } })
    assert.deepEqual(values.finance, { year: null, balance: null, revenue: null, netProfit: null })
    for (const key of ['fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'ekg']) assert.equal(details[key], null, key)
    for (const key of ['leasing', 'licenses', 'sro']) assert.deepEqual(details[key], [], key)
    assert.equal(details.heads.length, 1, 'поля «Сводки» на месте')
    assert.deepEqual((await parse({ sheets: none })).stats.sheets, [])
  })

  it('отсутствует один из листов арбитража: роль без листа — null, с листом — число дел', async () => {
    const { values, details } = await rowOf({ sheets: { plaintiff: null } })
    assert.deepEqual(values.arbitration.plaintiff, { count: null, amount: null })
    assert.equal(values.arbitration.defendant.count, 2)
    assert.deepEqual(details.arbitration.plaintiff, [])
    assert.equal(details.arbitration.defendant.length, 3)
  })

  it('лист не того вида (нет заголовков) — предупреждение, остальные листы читаются', async () => {
    const { details, values } = await rowOf({ sheets: { leasing: [[text('Что-то')], [text('другое')]], ekg: [[text('Оценка'), text('Прочее')], [text('A')]] } })
    assert.deepEqual(details.leasing, [])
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
    assert.ok(details.warnings.some((w) => /дата дела/.test(w)))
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
    assert.equal(details.truncated['finance.rows'], 5)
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

  it('строки значений обрезаются до 500 знаков', async () => {
    const long = 'я'.repeat(900)
    const { details } = await rowOf({ fields: companyFields({ set: { 'Юр. адрес': [long] } }) })
    assert.equal([...details.contacts.address].length, 500)
  })

  it('итог больше предела — company_too_large (на уменьшенном пределе)', async () => {
    const res = await fail({}, { detailsLimits: { totalBytes: 2000 } })
    assert.equal(res.code, 'company_too_large')
    assert.ok(!JSON.stringify(res).includes('Ромашка'))
  })

  it('предел размера — 200 000 байт UTF-8 (кириллица по 2 байта) с запасом до 262144 у CHECK базы: больше — company_too_large; рядом — укладывается', async () => {
    assert.equal(DETAILS_LIMITS.totalBytes, 200_000)
    const line = (i) => `${(i % 90) + 10}.${(i % 89) + 10} ${'ы'.repeat(480)}${i}`
    const big = Array.from({ length: DETAILS_LIMITS.okvedExtra }, (_, i) => line(i)) // 300 строк ≈ 290 КБ в UTF-8
    const res = await fail({ fields: companyFields({ set: { 'Дополнительный вид деятельности (заявительный)': big } }) })
    assert.equal(res.code, 'company_too_large')
    const fits = await parse({ fields: companyFields({ set: { 'Дополнительный вид деятельности (заявительный)': big.slice(0, 150) } }) })
    const { details } = fits.rows[0]
    assert.ok(Buffer.byteLength(JSON.stringify(details)) <= 200_000, 'по JSON.stringify — не больше 200 000 байт')
    assert.ok(jsonbTextBytes(details) + 40 <= DETAILS_LIMITS.totalBytes, 'в записи jsonb::text (длиннее на пробелы) с запасом под reportDate — тоже')
    assert.ok(jsonbTextBytes(details) + 40 < 262144)
    // много мелких объектов: запись jsonb заметно длиннее JSON.stringify, но предел считается по ней
    const founders = Array.from({ length: 200 }, (_, i) => `Учредитель Номер${i}, ИНН ${fakeInn12(String(9900002000 + i))}, 1%`)
    const many = await parse({ fields: companyFields({ set: { 'Учредители и участники': founders } }) })
    assert.ok(jsonbTextBytes(many.rows[0].details) > Buffer.byteLength(JSON.stringify(many.rows[0].details)))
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

  it('поле «Входит в списки», «Иностранное наименование» и «Маркеры» пустые — пустые списки и null, а не ошибка', async () => {
    const fields = companyFields({ set: { 'Входит в списки': null, 'Иностранное наименование': null, Маркеры: null, Телефоны: null } })
    const { details, values } = await rowOf({ fields })
    assert.deepEqual(details.lists, [])
    assert.deepEqual(details.names, { foreign: null })
    assert.deepEqual(values.checks, [])
    assert.deepEqual(details.contacts.phones, [])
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
