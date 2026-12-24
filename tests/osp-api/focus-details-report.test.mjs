// Расширенные сведения отчёта «Контур.Фокус» в выдаче (server/osp-api/src/lib/focusDetailsReport.js и focusReport в lib/counterpartiesData.js),
// без базы и сети. Проверяем обещанное в контракте потоков (.local/focus-full-orch/contract-v2.md §1–§3, §6):
//   • details — белый список ключ за ключом: лишние ключи из базы не выходят, у значений проверен тип, строки обрезаны, числа конечные, даты существуют;
//   • две части (карточка компании и реестр registry) собираются в одну картину: при пересечении — более поздняя, при равной — карточка компании;
//   • тяжёлый отчёт вкладки — без инстанций и аннотаций дел до запроса с texts, внешнему API — всегда целиком;
//   • форма постоянная: нет значения — null, нет списка — []; нет колонки и нет значения — details: null;
//   • source.kind — «company» или «registry» (по умолчанию и при неизвестном значении — «registry»);
//   • таблицы по годам читают значения только по перечисленным годам, периоды — «ГГГГ-ММ»;
//   • выборки читают сведения как to_jsonb(c) -> 'focus_details', а не колонку c.focus_details: образ службы выкатывают РАНЬШЕ миграции 20270405, и без колонки
//     запрос не должен падать (42703 → 503); значения нет — details: null (настоящая база без колонки — в counterparties-api и counterparty-focus-routes).
// Данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { focusDetails, OUTPUT_LIMITS } from '../../server/osp-api/src/lib/focusDetailsReport.js'
import { createCounterpartiesData, focusReport, TAB_REPORT_BYTES_MAX } from '../../server/osp-api/src/lib/counterpartiesData.js'

const ID = '5a5a5a5a-0000-4000-8000-000000000001'

const link = (patch) => ({ name: null, inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null, group: null, note: null, ...patch })
const courtCase = (patch) => ({
  date: null, number: null, category: null, amountRub: null, status: null,
  plaintiffs: [], defendants: [], thirdParties: [], interestedParties: [], instances: null, annotation: null, note: null, ...patch,
})

// Полная вымышленная часть карточки компании по контракту §2.
const FULL = Object.freeze({
  version: 2,
  reportDate: '2026-12-22',
  lists: ['Реестр малого бизнеса', 'Реестр субъектов МСП'],
  names: { short: 'ООО «Тестовая компания»', foreign: 'Test Company LLC' },
  registration: { authorityCode: '7700', taxAuthorityCode: '7701', taxRegisteredAt: '2021-03-29' },
  contacts: {
    address: 'г. Тестоград, ул. Вымышленная, д. 1', addressSince: '2022-05-10', addressFirstRecordAt: '2021-03-29',
    phones: ['+7 (000) 000-00-01'], emails: ['info@example.invalid'], sites: ['example.invalid'],
  },
  heads: [{ position: 'Генеральный директор', ...link({ name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29' }) }],
  founders: [link({ name: 'Петров Пётр Петрович', inn: '500100732161', sharePercent: 50, amountRub: 5000, since: '2021-03-29' })],
  owners: [{
    name: 'Петров Пётр Петрович', inn: '500100732161', ogrn: '1027739000003', sharePercent: 50, amountRub: 700, since: '2021-03-29', firstRecordAt: '2021-03-30',
    note: 'Хвост строки владельца',
  }],
  okvedExtra: [{ code: '42.11', name: 'Электромонтажные работы' }],
  codes: { okpo: '12345678', okato: '45286590000', oktmo: '45390000', okopf: '12400', okogu: '4210013', okfs: '16', sfr: '087-000-000000' },
  bankAccounts: [{ bank: 'Вымышленный банк', note: 'упоминание от 2023' }],
  staff: [{ year: 2025, headcount: 12, avgSalaryRub: 95000 }],
  statistics: ['Строка статистики'],
  fns: { year: 2025, incomeThousandRub: 120500, expensesThousandRub: 118200 },
  finance: {
    years: [2024, 2025], rows: [{ form: 1, code: '1600', name: 'Баланс', group: 'Актив', values: { 2024: 100, 2025: -123 }, startValues: { 2025: 100 } }],
    notes: ['* Вымышленная сноска об отчётности'],
  },
  taxesPaid: { years: [2025], rows: [{ name: 'НДС', values: { 2025: 1234.5 } }], notes: ['Вымышленная сноска об уплате'] },
  taxDebts: { periods: ['2026-10', '2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 77 } }], notes: ['Сведения на 01.11.2026\nвторая строка'] },
  taxBurden: { years: [2025], rows: [{ name: 'Налоговая нагрузка', values: { 2025: '3,50 %' } }] },
  arbitration: {
    plaintiff: [courtCase({
      date: '2026-01-15', number: 'А40-1/2026', category: 'Взыскание', amountRub: 1000, status: 'Рассмотрено',
      plaintiffs: [{ name: 'ООО «Истец»', inn: '5001007321', ogrn: '1027739000001' }], defendants: [{ name: 'ООО «Ответчик»', inn: null, ogrn: null }],
      thirdParties: [{ name: 'Третье лицо', inn: null, ogrn: null }], interestedParties: [{ name: 'Заинтересованное лицо', inn: null, ogrn: null }],
      instances: 'Первая инстанция\nАпелляция', annotation: 'Аннотация\nв две строки', note: 'Дата: в марте 2025\nСумма: 100 000 долл.',
    })],
    defendant: [courtCase({ date: '2025-06-01', number: 'А40-2/2025', category: 'Иные дела', status: 'Не завершено' })],
  },
  leasing: [{
    number: 'Л-1', lessor: 'Вымышленный лизинг', startDate: '2024-01-01', plannedEndDate: '2027-01-01', subject: 'Экскаватор', status: 'Действует',
    endDate: null, endReason: null, lessee: 'Лизингополучатель', sublease: 'Нет', note: 'Плановое окончание: бессрочно',
  }],
  licenses: [{
    source: 'Росреестр', number: 'ЛО-1', registeredAt: '2023-02-02', startDate: '2023-02-02', endDate: null, status: 'Действует',
    authority: 'Вымышленный орган', activity: 'Деятельность', territory: 'Территория', addresses: 'Адрес', other: 'Прочее', note: 'Окончание: бессрочно',
  }],
  sro: [{
    regNumber: 'СРО-С-001', name: 'Вымышленное СРО', memberStatus: 'Член', sroStatus: 'Действует', registeredAt: '2022-02-02', endedAt: null,
    responsibility: 'Первый уровень', basis: 'Протокол', rightCapital: 'Да', rightHazardous: 'Нет', rightNuclear: 'Нет', obligations: 'Обязательства',
    damageFund: '100 000', contractFund: '200 000', note: 'Выход: не указан',
  }],
  ekg: { grade: 'BB - Пример', status: 'Присвоен', score: 61, ecology: 20, staff: 11, state: 30, sourceUrl: 'https://ekg.example.invalid/1', note: 'Экология: нет оценки' },
  recordDates: [
    { label: 'Полное наименование', value: null, since: '2021-03-29', firstRecordAt: '2021-03-29' },
    { label: 'Адрес', value: 'г. Тестоград, второе значение', since: null, firstRecordAt: null },
  ],
  kpp: '770001001',
  warnings: ['Неизвестное поле «Прочее» пропущено'],
  truncated: { 'arbitration.plaintiff': 340 },
})

// Полная вымышленная часть реестра по контракту §3.
const REGISTRY = Object.freeze({
  reportDate: '2026-12-25',
  kpp: '780001001',
  address: { address: 'г. Реестровск, ул. Вымышленная, д. 2', since: '2023-01-01', firstRecordAt: '2020-01-01' },
  formerAddresses: [{ address: 'г. Прежний, д. 3', since: '2019-01-01', firstRecordAt: '2019-01-02' }],
  phones: ['+7 (000) 000-00-09'],
  sites: ['registry.example.invalid'],
  lists: ['Список реестра'],
  heads: [link({ name: 'Реестров Руководитель', inn: '500100732162', note: 'Примечание\nреестра' })],
  founders: [link({ name: 'Реестров Учредитель', amountRub: '2500.50', group: 'Группа' })],
  formerHeads: [link({ name: 'Бывший руководитель' })],
  shareholders: [link({ name: 'Акционер', sharePercent: 10 })],
  formerFounders: [link({ name: 'Бывший учредитель' })],
  shares: [link({ name: 'Организация с долей', ogrn: '1027739000002' })],
  foundedCompanies: [link({ name: 'Учреждённое юрлицо' })],
  predecessors: [link({ name: 'Предшественник' })],
  successors: [link({ name: 'Преемник' })],
  okpo: '87654321', sfr: '111-000-000000', pfr: '222-000', fss: '333-000', foms: '444-000', okato: '1', oktmo: '2', okopf: '3', okogu: '4', okfs: '5',
  supplierContracts: { amountRub: 1000, count: 1 },
  supplierPurchases: { amountRub: '2000', count: 2 },
  customerContracts: { amountRub: null, count: 3 },
  customerPurchases: { amountRub: 4000, count: null },
  taxOffice: 'ИФНС России № 00 (вымышленная)',
  notes: 'Заметка\nв две строки',
  enforcement: { count: 7, amount: '700.00' },
  otherInfo: 'Другая информация реестра',
  warnings: ['Замечание реестра'],
  truncated: { heads: 600 },
})

const KEYS = [
  'version', 'reportDate', 'lists', 'names', 'registration', 'contacts', 'heads', 'founders', 'owners', 'okvedExtra', 'codes', 'bankAccounts', 'staff',
  'statistics', 'fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg', 'warnings', 'truncated',
  'registryDate', 'sources', 'recordDates', 'formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'formerAddresses',
  'procurement', 'taxOffice', 'notes', 'predecessors', 'successors', 'kpp', 'registryDates',
]
const NOTHING = { amountRub: null, count: null }
const NO_PROCUREMENT = { supplierContracts: NOTHING, supplierPurchases: NOTHING, customerContracts: NOTHING, customerPurchases: NOTHING }
const NO_CODES = { okpo: null, okato: null, oktmo: null, okopf: null, okogu: null, okfs: null, sfr: null, pfr: null, fss: null, foms: null }

describe('Расширенные сведения отчёта Контур.Фокуса: белый список выдачи', () => {
  it('полный объект карточки компании проходит без потерь: те же значения, ключи — ровно по контракту, источники — «company»', () => {
    const out = focusDetails(FULL)
    assert.deepEqual(Object.keys(out), KEYS)
    assert.equal(out.version, 2)
    assert.equal(out.reportDate, '2026-12-22')
    assert.equal(out.registryDate, null)
    for (const key of [
      'lists', 'names', 'registration', 'contacts', 'heads', 'founders', 'owners', 'okvedExtra', 'bankAccounts', 'staff', 'statistics', 'fns', 'finance',
      'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg', 'warnings', 'truncated', 'recordDates', 'kpp',
    ]) assert.deepEqual(out[key], FULL[key], key)
    assert.deepEqual(out.registryDates, {})
    assert.deepEqual(out.codes, { ...NO_CODES, ...FULL.codes })
    assert.deepEqual(out.procurement, NO_PROCUREMENT)
    for (const key of ['formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'formerAddresses', 'predecessors', 'successors']) assert.deepEqual(out[key], [], key)
    assert.deepEqual([out.taxOffice, out.notes], [null, null])
    assert.ok(Object.values(out.sources).every((v) => v === 'company'))
    for (const key of ['contacts.address', 'contacts.phones', 'contacts.emails', 'heads', 'codes.okpo', 'finance', 'arbitration.plaintiff', 'ekg', 'recordDates', 'kpp']) {
      assert.equal(out.sources[key], 'company', key)
    }
    assert.ok(!('codes.pfr' in out.sources) && !('procurement.supplierContracts' in out.sources), 'без данных источника нет')
    // Идемпотентность: выданное по одной карточке компании — снова допустимый вход.
    assert.deepEqual(focusDetails(out), out)
  })

  it('нет значения — null; не объект — null; пустой объект — полная форма с пустыми значениями', () => {
    for (const raw of [null, undefined, 'строка', 7, true, [], [FULL]]) assert.equal(focusDetails(raw), null, String(raw))
    const out = focusDetails({})
    assert.deepEqual(Object.keys(out), KEYS)
    assert.equal(out.version, null)
    assert.equal(out.reportDate, null)
    assert.deepEqual(out.contacts, { address: null, addressSince: null, addressFirstRecordAt: null, phones: [], emails: [], sites: [] })
    assert.deepEqual(out.finance, { years: [], rows: [], notes: [] })
    assert.deepEqual(out.taxDebts, { periods: [], rows: [], notes: [] })
    assert.deepEqual(out.arbitration, { plaintiff: [], defendant: [] })
    assert.deepEqual(out.ekg, { grade: null, status: null, score: null, ecology: null, staff: null, state: null, sourceUrl: null, note: null })
    assert.deepEqual([out.kpp, out.registryDates], [null, {}])
    assert.deepEqual(out.procurement, NO_PROCUREMENT)
    assert.deepEqual(out.sources, {})
    assert.deepEqual(out.truncated, {})
  })

  it('лишние ключи из базы не выходят — ни на верхнем уровне, ни внутри разделов, списков и таблиц, ни в части реестра', () => {
    const SECRET = 'не-должно-выйти-наружу'
    const spoil = (value) => ({ ...value, [SECRET]: SECRET, passport: SECRET })
    const dirty = {
      ...FULL,
      jobId: SECRET,
      names: spoil({ foreign: 'X' }),
      registration: spoil(FULL.registration),
      contacts: spoil(FULL.contacts),
      heads: [spoil(FULL.heads[0])],
      founders: [spoil(FULL.founders[0])],
      owners: [spoil(FULL.owners[0])],
      finance: { years: [2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2025: 1, 2020: 2, [SECRET]: 3 }, secret: SECRET }], extra: SECRET },
      taxDebts: { periods: ['2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 1, '2026-10': 2 } }], extra: SECRET },
      arbitration: { plaintiff: [{ ...FULL.arbitration.plaintiff[0], parties: [SECRET], plaintiffs: [spoil({ name: 'Истец' })] }], defendant: [], third: [SECRET] },
      licenses: [spoil(FULL.licenses[0])],
      sro: [spoil(FULL.sro[0])],
      ekg: spoil(FULL.ekg),
      recordDates: [spoil(FULL.recordDates[0])],
      truncated: { 'arbitration.plaintiff': 340, 'плохой ключ': 5, ok: 'не число', neg: -1 },
      registry: {
        ...REGISTRY,
        jobId: SECRET,
        address: spoil(REGISTRY.address),
        formerAddresses: [spoil(REGISTRY.formerAddresses[0])],
        heads: [spoil(REGISTRY.heads[0])],
        shares: [spoil(REGISTRY.shares[0])],
        supplierContracts: spoil(REGISTRY.supplierContracts),
        truncated: { heads: 600, 'плохой ключ': 1 },
      },
    }
    const out = focusDetails(dirty)
    const json = JSON.stringify(out)
    assert.ok(!json.includes(SECRET), 'ничего лишнего в ответе нет')
    assert.ok(!json.includes('passport'))
    assert.deepEqual(Object.keys(out), KEYS)
    assert.deepEqual(Object.keys(out.heads[0]), ['position', 'name', 'inn', 'ogrn', 'sharePercent', 'amountRub', 'since', 'firstRecordAt', 'group', 'note'])
    assert.deepEqual(out.finance.rows[0].values, { 2025: 1 }, 'значения — только по перечисленным годам')
    assert.deepEqual(out.taxDebts.rows[0].values, { '2026-11': 1 }, 'периоды — только перечисленные')
    assert.deepEqual(Object.keys(out.arbitration.plaintiff[0]), [
      'date', 'number', 'category', 'amountRub', 'status', 'plaintiffs', 'defendants', 'thirdParties', 'interestedParties', 'instances', 'annotation', 'note',
    ])
    assert.deepEqual(Object.keys(out.arbitration.plaintiff[0].plaintiffs[0]), ['name', 'inn', 'ogrn'])
    assert.deepEqual(Object.keys(out.procurement.supplierContracts), ['amountRub', 'count'])
    assert.deepEqual(out.truncated, { 'arbitration.plaintiff': 340, 'registry.heads': 600 })
  })

  it('значения неверного типа — null: строка вместо числа, число вместо строки, нечисловые и бесконечные числа, невозможные даты и доли', () => {
    const out = focusDetails({
      version: '1',
      reportDate: '2026-02-30',
      names: { short: 5, foreign: 5 },
      registration: { authorityCode: ['7700'], taxAuthorityCode: null, taxRegisteredAt: '29.03.2021' },
      contacts: { address: { a: 1 }, addressSince: '2022-13-01', phones: ['ок', 5, null, '', '  '], emails: 'один', sites: [{}] },
      heads: [{ name: 'Иванов', since: 'вчера' }, 'строка', null, 7, {}],
      founders: [{ name: 'Учредитель', sharePercent: 150, amountRub: Infinity }, { name: 'Другой', sharePercent: -1, amountRub: '5000' }, { name: 'Третий', sharePercent: 0, amountRub: NaN }],
      staff: [{ year: 1850, headcount: '12', avgSalaryRub: 1 }, { year: 2025, headcount: Number.NaN }],
      fns: { year: 2025.5, incomeThousandRub: '1', expensesThousandRub: -5 },
      finance: { years: [2025, '2024', 2025, 1700, null], rows: [{ form: 1, name: 'Строка', values: { 2025: 'много', 2024: 5 } }, { form: 12, name: 'Не та форма' }, { form: 2 }] },
      taxDebts: { periods: ['2026-13', '2026-1', '2026-02', 202602], rows: [{ name: 'Долг', values: { '2026-02': 10, '2026-13': 99 } }] },
      ekg: { grade: 7, score: '61', ecology: 20 },
      warnings: [1, 'предупреждение', null],
      truncated: null,
    })
    assert.equal(out.version, null)
    assert.equal(out.reportDate, null, '30 февраля — не дата')
    assert.deepEqual(out.names, { short: null, foreign: null })
    assert.deepEqual(out.registration, { authorityCode: null, taxAuthorityCode: null, taxRegisteredAt: null })
    assert.deepEqual(out.contacts, { address: null, addressSince: null, addressFirstRecordAt: null, phones: ['ок'], emails: [], sites: [] })
    assert.deepEqual(out.heads, [{ position: null, ...link({ name: 'Иванов' }) }])
    assert.deepEqual(out.founders, [
      link({ name: 'Учредитель' }),
      // Сумма строкой-числом принимается (так записаны суммы выгрузки), прочие строки — нет.
      link({ name: 'Другой', amountRub: 5000 }),
      link({ name: 'Третий', sharePercent: 0 }),
    ])
    assert.deepEqual(out.staff, [{ year: null, headcount: null, avgSalaryRub: 1 }, { year: 2025, headcount: null, avgSalaryRub: null }])
    assert.deepEqual(out.fns, { year: null, incomeThousandRub: null, expensesThousandRub: -5 })
    assert.deepEqual(out.finance, { years: [2025], rows: [{ form: 1, code: null, name: 'Строка', group: null, values: {}, startValues: {} }], notes: [] }, 'годы — целые числа 1900–2200 без повторов; строка без формы и наименования отброшена')
    assert.deepEqual(out.taxDebts, { periods: ['2026-02'], rows: [{ name: 'Долг', values: { '2026-02': 10 } }], notes: [] })
    assert.deepEqual(out.ekg, { grade: null, status: null, score: null, ecology: 20, staff: null, state: null, sourceUrl: null, note: null })
    assert.deepEqual(out.warnings, ['предупреждение'])
    assert.deepEqual(out.truncated, {})
  })

  it('строки обрезаются по пробелам и до 1000 знаков, длинные тексты — до 32767 с переносами (по знакам кода); пустая строка — null', () => {
    const long = `  ${'Ы'.repeat(1200)}  `
    const emoji = '😀'.repeat(1200)
    const text = `строка\n${'я'.repeat(40000)}`
    const out = focusDetails({
      contacts: { address: long }, heads: [{ name: text, note: text }], lists: ['  ', '\n', '  текст  ', emoji],
      arbitration: { plaintiff: [{ annotation: text, instances: 'а\nб' }] }, taxDebts: { notes: [text, '  '] },
      registry: { reportDate: '2026-12-25', notes: text },
    })
    assert.equal(out.contacts.address.length, 1000)
    assert.ok(/^Ы{1000}$/.test(out.contacts.address))
    assert.equal(Array.from(out.lists[1]).length, 1000)
    assert.ok(!/[\ud800-\udbff]$/.test(out.lists[1]), 'пара суррогатов не разорвана')
    assert.equal(out.lists[0], 'текст')
    assert.equal(out.lists.length, 2)
    for (const value of [out.heads[0].name, out.heads[0].note, out.arbitration.plaintiff[0].annotation, out.taxDebts.notes[0], out.notes]) {
      assert.equal(value.length, 32767)
      assert.ok(value.startsWith('строка\n'), 'переносы сохранены')
    }
    assert.equal(out.arbitration.plaintiff[0].instances, 'а\nб')
    assert.equal(out.taxDebts.notes.length, 1)
  })

  it('многострочные поля связей, сторон, лицензий, СРО и лизинга и примечания — длинный текст с переносами', () => {
    const value = `первая строка\n${'ю'.repeat(5000)}`
    const out = focusDetails({
      owners: [{ name: value, note: value }], arbitration: { plaintiff: [{ plaintiffs: [{ name: value }] }] },
      leasing: [{ subject: value, note: value }], licenses: [{ addresses: value, other: value, territory: value, activity: value, note: value }],
      sro: [{ basis: value, obligations: value, note: value }], ekg: { note: value }, recordDates: [{ label: 'Поле', value }], finance: { notes: [value] },
      registry: { reportDate: '2026-12-25', shares: [{ name: value, note: value }] },
    })
    const [owner, share, party, lease, license, sro] = [out.owners[0], out.shares[0], out.arbitration.plaintiff[0].plaintiffs[0], out.leasing[0], out.licenses[0], out.sro[0]]
    for (const got of [
      owner.name, owner.note, share.name, share.note, party.name, lease.subject, lease.note, license.addresses, license.other, license.territory,
      license.activity, license.note, sro.basis, sro.obligations, sro.note, out.ekg.note, out.recordDates[0].value, out.finance.notes[0],
    ]) assert.equal(got, value)
  })

  it('адрес первоисточника ЭКГ — только https', () => {
    const url = (sourceUrl) => focusDetails({ ekg: { sourceUrl } }).ekg.sourceUrl
    assert.equal(url(' https://ekg.example.invalid/a?b=1 '), 'https://ekg.example.invalid/a?b=1')
    for (const bad of ['http://example.invalid', 'javascript:alert(1)', 'data:text/html,1', '//example.invalid', 'https://exa mple.invalid', `https://${'a'.repeat(3000)}`, 5, null]) {
      assert.equal(url(bad), null, String(bad).slice(0, 40))
    }
  })

  it('списки обрезаются до своих пределов; элемент без значений не выдаётся; таблицы — до пределов строк и годов', () => {
    const many = (n, make) => Array.from({ length: n }, (_, i) => make(i))
    const out = focusDetails({
      heads: many(OUTPUT_LIMITS.heads + 10, (i) => ({ name: `Руководитель ${i}` })),
      founders: many(OUTPUT_LIMITS.founders + 50, (i) => ({ name: `Учредитель ${i}` })),
      arbitration: { plaintiff: many(OUTPUT_LIMITS.cases + 10, (i) => ({ number: `А40-${i}` })), defendant: [{}, { unknown: 1 }, { number: 'А40-1' }] },
      finance: { years: many(40, (i) => 1990 + i), rows: many(OUTPUT_LIMITS.financeRows + 10, (i) => ({ form: 1, name: `Строка ${i}` })) },
      taxDebts: { periods: many(300, (i) => `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`), rows: [] },
      registry: { reportDate: '2026-12-25', shares: many(OUTPUT_LIMITS.links + 5, (i) => ({ name: `Доля ${i}` })) },
    })
    assert.equal(out.heads.length, OUTPUT_LIMITS.heads)
    assert.equal(out.founders.length, OUTPUT_LIMITS.founders)
    assert.equal(out.shares.length, OUTPUT_LIMITS.links)
    assert.equal(out.arbitration.plaintiff.length, OUTPUT_LIMITS.cases)
    assert.deepEqual(out.arbitration.defendant, [courtCase({ number: 'А40-1' })])
    assert.equal(out.finance.years.length, OUTPUT_LIMITS.years)
    assert.equal(out.finance.rows.length, OUTPUT_LIMITS.financeRows)
    assert.equal(out.taxDebts.periods.length, OUTPUT_LIMITS.periods)
    // Не меньше пределов разбора: дел по 1000 на роль, строк финансов 500, периодов 240.
    assert.deepEqual([OUTPUT_LIMITS.cases >= 1000, OUTPUT_LIMITS.financeRows >= 500, OUTPUT_LIMITS.periods >= 240], [true, true, true])
  })
})

describe('Сборка одной картины из карточки компании и реестра', () => {
  const both = (companyDate, registryDate, patch = {}) => focusDetails({ ...FULL, reportDate: companyDate, registry: { ...REGISTRY, reportDate: registryDate }, ...patch })
  const overlap = (out) => ({
    address: out.contacts.address, phones: out.contacts.phones, sites: out.contacts.sites, head: out.heads[0].name, founder: out.founders[0].name,
    lists: out.lists, okpo: out.codes.okpo, sfr: out.codes.sfr, okfs: out.codes.okfs,
  })
  const fromCompany = {
    address: FULL.contacts.address, phones: FULL.contacts.phones, sites: FULL.contacts.sites, head: 'Иванов Иван Иванович',
    founder: 'Петров Пётр Петрович', lists: FULL.lists, okpo: '12345678', sfr: '087-000-000000', okfs: '16',
  }
  const fromRegistry = {
    address: REGISTRY.address.address, phones: REGISTRY.phones, sites: REGISTRY.sites, head: 'Реестров Руководитель',
    founder: 'Реестров Учредитель', lists: REGISTRY.lists, okpo: '87654321', sfr: '111-000-000000', okfs: '5',
  }

  it('реестр позже карточки — пересечения из реестра; раньше или той же даты — из карточки компании; свои поля обеих частей есть всегда', () => {
    for (const [companyDate, registryDate, expected, source] of [
      ['2026-12-22', '2026-12-25', fromRegistry, 'registry'],
      ['2026-12-25', '2026-12-22', fromCompany, 'company'],
      ['2026-12-22', '2026-12-22', fromCompany, 'company'],
      [null, '2026-12-22', fromRegistry, 'registry'],
      ['2026-12-22', null, fromCompany, 'company'],
    ]) {
      const out = both(companyDate, registryDate)
      const note = `${companyDate} / ${registryDate}`
      assert.deepEqual(overlap(out), expected, note)
      assert.equal(out.reportDate, companyDate)
      assert.equal(out.registryDate, registryDate)
      for (const key of ['contacts.address', 'contacts.phones', 'contacts.sites', 'heads', 'founders', 'lists', 'codes.okpo', 'codes.okfs']) {
        assert.equal(out.sources[key], source, `${note}: ${key}`)
      }
      // Только реестр и только карточка компании.
      assert.equal(out.sources['codes.pfr'], 'registry')
      assert.equal(out.sources.formerHeads, 'registry')
      assert.equal(out.sources['procurement.supplierContracts'], 'registry')
      assert.equal(out.sources.owners, 'company')
      assert.equal(out.sources['contacts.emails'], 'company')
      assert.deepEqual(out.owners, FULL.owners)
      assert.deepEqual(out.contacts.emails, FULL.contacts.emails)
      assert.equal(out.codes.foms, '444-000')
      assert.equal(out.shares[0].name, 'Организация с долей')
      assert.equal(out.founders.length, 1, 'списки частей не смешиваются')
      assert.deepEqual(out.warnings, [...FULL.warnings, ...REGISTRY.warnings])
    }
  })

  it('только реестр: все реестровые поля, источники «registry», у руководителя нет должности, суммы строкой — числом', () => {
    const out = focusDetails({ version: 2, registry: REGISTRY })
    assert.deepEqual(Object.keys(out), KEYS)
    assert.deepEqual([out.reportDate, out.registryDate], [null, '2026-12-25'])
    assert.ok(Object.keys(out.sources).length > 20)
    assert.ok(Object.values(out.sources).every((v) => v === 'registry'))
    assert.deepEqual(out.contacts, {
      address: REGISTRY.address.address, addressSince: '2023-01-01', addressFirstRecordAt: '2020-01-01',
      phones: REGISTRY.phones, emails: [], sites: REGISTRY.sites,
    })
    assert.deepEqual(out.heads, [{ position: null, ...REGISTRY.heads[0] }])
    assert.equal(out.founders[0].amountRub, 2500.5)
    for (const key of ['formerAddresses', 'formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'predecessors', 'successors']) {
      assert.deepEqual(out[key], REGISTRY[key], key)
    }
    assert.deepEqual(out.procurement, {
      supplierContracts: { amountRub: 1000, count: 1 }, supplierPurchases: { amountRub: 2000, count: 2 },
      customerContracts: { amountRub: null, count: 3 }, customerPurchases: { amountRub: 4000, count: null },
    })
    assert.equal(out.taxOffice, REGISTRY.taxOffice)
    assert.equal(out.notes, REGISTRY.notes)
    assert.deepEqual(out.truncated, { 'registry.heads': 600 })
    assert.ok(!('enforcement' in out) && !('otherInfo' in out), 'производства и «Другая информация» — в отчёте, не в details')
  })

  it('«есть в части» — значит ключ присутствует: пустой список более поздней части вытесняет прежний; нет ключа — берётся другая часть', () => {
    const emptied = focusDetails({ ...FULL, registry: { reportDate: '2026-12-25', phones: [], heads: [] } })
    assert.deepEqual(emptied.contacts.phones, [])
    assert.deepEqual(emptied.heads, [])
    assert.ok(!('contacts.phones' in emptied.sources) && !('heads' in emptied.sources))
    assert.deepEqual(emptied.contacts.sites, FULL.contacts.sites, 'у реестра ключа нет — из карточки')
    assert.equal(emptied.sources['contacts.sites'], 'company')
    // Ключа нет у карточки компании — реестр берётся и при более ранней дате.
    const older = focusDetails({ version: 2, reportDate: '2026-12-22', contacts: { emails: [] }, registry: { reportDate: '2026-01-01', phones: REGISTRY.phones } })
    assert.deepEqual(older.contacts.phones, REGISTRY.phones)
    assert.equal(older.sources['contacts.phones'], 'registry')
  })

  it('краткое наименование — общее поле обеих частей (столбец A реестра и строка «Сводки»): по дате части; у версии 1 его нет — из реестра', () => {
    const registry = (reportDate) => ({ reportDate, shortName: 'ООО «Из реестра»' })
    const newer = focusDetails({ ...FULL, registry: registry('2026-12-25') })
    assert.deepEqual([newer.names.short, newer.sources['names.short'], newer.names.foreign], ['ООО «Из реестра»', 'registry', FULL.names.foreign])
    const same = focusDetails({ ...FULL, registry: registry(FULL.reportDate) })
    assert.deepEqual([same.names.short, same.sources['names.short']], [FULL.names.short, 'company'])
    const v1 = focusDetails({ version: 1, reportDate: '2026-12-22', names: { foreign: 'X' }, registry: registry('2026-01-01') })
    assert.deepEqual([v1.names.short, v1.sources['names.short']], ['ООО «Из реестра»', 'registry'])
    assert.deepEqual(focusDetails({ version: 2, reportDate: null, registry: registry('2026-01-01') }).names, { short: 'ООО «Из реестра»', foreign: null })
  })

  it('запись первой версии: пустое значение части компании считается отсутствующим', () => {
    const v1 = {
      version: 1, reportDate: '2026-12-22', heads: [], lists: [], contacts: { address: null, phones: [], sites: ['old.example.invalid'] }, codes: { okpo: null, okfs: '16' },
      registry: { ...REGISTRY, reportDate: '2026-01-01' },
    }
    const out = focusDetails(v1)
    assert.equal(out.version, 1)
    assert.equal(out.heads[0].name, 'Реестров Руководитель')
    assert.deepEqual(out.lists, REGISTRY.lists)
    assert.equal(out.contacts.address, REGISTRY.address.address)
    assert.deepEqual(out.contacts.phones, REGISTRY.phones)
    assert.deepEqual(out.contacts.sites, ['old.example.invalid'], 'непустое значение карточки новее реестра')
    assert.deepEqual([out.codes.okpo, out.codes.okfs], ['87654321', '16'])
    // Та же запись второй версии: пустое значение — тоже ответ.
    const v2 = focusDetails({ ...v1, version: 2 })
    assert.deepEqual([v2.heads, v2.lists, v2.contacts.phones, v2.contacts.address, v2.codes.okpo], [[], [], [], null, null])
  })

  it('КПП из файла — общее поле обеих частей: по дате; есть в одной части — из неё', () => {
    const at = (registryDate) => focusDetails({ ...FULL, registry: { reportDate: registryDate, kpp: '780001001' } })
    assert.deepEqual([at('2026-12-25').kpp, at('2026-12-25').sources.kpp], ['780001001', 'registry'])
    assert.deepEqual([at(FULL.reportDate).kpp, at(FULL.reportDate).sources.kpp], ['770001001', 'company'])
    const onlyRegistry = focusDetails({ version: 2, reportDate: '2026-12-22', registry: { reportDate: '2026-01-01', kpp: '780001001' } })
    assert.deepEqual([onlyRegistry.kpp, onlyRegistry.sources.kpp], ['780001001', 'registry'])
    assert.equal(focusDetails({ ...FULL, registry: { reportDate: '2026-12-25' } }).kpp, '770001001')
  })

  it('перенесённый из прежней выгрузки ключ реестра сравнивается по своей дате (keptDates); registryDates — только отличающиеся даты', () => {
    const out = focusDetails({
      ...FULL,
      registry: {
        ...REGISTRY, reportDate: '2026-12-25',
        keptDates: { phones: '2026-12-10', heads: '2026-12-22', formerHeads: '2026-12-01', okpo: '2026-12-23', pfr: '2026-11-30', supplierContracts: '2026-12-02', shortName: '2026-12-03', kpp: 'не дата', sites: '2026-12-25' },
      },
    })
    // Старше карточки (22.12) или той же даты — из карточки; позже — из реестра.
    assert.deepEqual(out.contacts.phones, FULL.contacts.phones)
    assert.equal(out.heads[0].name, 'Иванов Иван Иванович')
    assert.equal(out.names.short, FULL.names.short)
    assert.equal(out.codes.okpo, '87654321')
    assert.deepEqual(out.contacts.sites, REGISTRY.sites)
    assert.equal(out.kpp, '780001001', 'негодная дата ключа — дата части')
    assert.equal(out.registryDate, '2026-12-25')
    // Только те поля из реестра, чья дата отличается от даты части; у взятых из карточки дат реестра нет.
    assert.deepEqual(out.registryDates, {
      formerHeads: '2026-12-01', 'codes.okpo': '2026-12-23', 'codes.pfr': '2026-11-30', 'procurement.supplierContracts': '2026-12-02',
    })
    assert.ok(!JSON.stringify(out).includes('keptDates'))
    // Ключа нет в карточке — берётся и самый старый.
    const only = focusDetails({ version: 2, reportDate: '2026-12-22', registry: { reportDate: '2026-12-25', phones: REGISTRY.phones, keptDates: { phones: '2020-01-01' } } })
    assert.deepEqual([only.contacts.phones, only.registryDates], [REGISTRY.phones, { 'contacts.phones': '2020-01-01' }])
  })

  it('реестровая часть не того вида — как отсутствующая', () => {
    for (const registry of [null, 'x', [REGISTRY], 7]) {
      const out = focusDetails({ ...FULL, registry })
      assert.equal(out.registryDate, null)
      assert.deepEqual(out.contacts.phones, FULL.contacts.phones)
    }
  })
})

describe('focusReport: source.kind и details', () => {
  const base = (patch = {}) => ({
    id: ID, name: 'ООО «Тест»', inn: '5001007321', kpp: null, ogrn: null,
    focus_data: { company: {}, source: { fileName: 'a.xlsx', sheet: 'Список организаций', row: 3 } },
    report_date: '2026-12-20', imported_at: '2026-12-20T07:00:00.000Z', ...patch,
  })

  it('kind: «company» сохраняется; нет ключа, неизвестное значение и неверный тип — «registry»', () => {
    const kindOf = (kind) => focusReport(base({ focus_data: { source: { kind } } })).source.kind
    assert.equal(kindOf('company'), 'company')
    assert.equal(kindOf('registry'), 'registry')
    for (const kind of [undefined, 'other', '', 5, null, ['company'], { kind: 'company' }]) assert.equal(kindOf(kind), 'registry', String(kind))
    assert.equal(focusReport(base()).source.kind, 'registry')
    assert.deepEqual(Object.keys(focusReport(base()).source), ['fileName', 'sheet', 'row', 'kind', 'importedAt'])
  })

  it('company.fullName — из карточки реестра; пустое — null', () => {
    assert.equal(focusReport(base({ full_name: 'Общество «Тест» (вымышленное)' })).company.fullName, 'Общество «Тест» (вымышленное)')
    for (const full of [undefined, null, '', '  ']) assert.equal(focusReport(base({ full_name: full })).company.fullName, null)
  })

  it('исполнительные производства и «Другая информация»: из реестра при отчёте по карточке компании или не более старом реестре, иначе из отчёта', () => {
    const view = (kind, registryDate, registry = {}) => focusReport(base({
      focus_data: { source: { kind }, company: { otherInfo: 'Из отчёта' }, enforcement: { count: 1, amount: '10.00' } },
      focus_details: { version: 2, registry: { reportDate: registryDate, enforcement: { count: 7, amount: '700.00' }, otherInfo: 'Из реестра\nвторая строка', ...registry } },
    }))
    const taken = (report) => [report.enforcement, report.company.otherInfo, report.details.sources.enforcement ?? null, report.details.sources.otherInfo ?? null]
    const registryValues = [{ count: 7, amount: '700.00' }, 'Из реестра\nвторая строка', 'registry', 'registry']
    const reportValues = [{ count: 1, amount: '10.00' }, 'Из отчёта', null, null]
    assert.deepEqual(taken(view('company', '2026-01-01')), registryValues, 'в карточке компании этих столбцов нет')
    assert.deepEqual(taken(view('registry', '2026-12-20')), registryValues, 'реестр той же даты')
    assert.deepEqual(taken(view('registry', '2026-12-19')), reportValues, 'реестр старше отчёта')
    const absent = focusReport(base({
      focus_data: { source: { kind: 'company' }, company: { otherInfo: 'Из отчёта' }, enforcement: { count: 1, amount: '10.00' } },
      focus_details: { version: 2, registry: { reportDate: '2026-12-25' } },
    }))
    assert.deepEqual(taken(absent), reportValues, 'ключей в реестре нет')
  })

  it('производства и «Другая информация» — по дате ключа реестра: не раньше даты значения в стандартном блоке (у перенесённого — source.kept)', () => {
    const view = ({ kind, keptDates, keptFrom, reportDate = '2026-12-25' }) => focusReport(base({
      report_date: '2026-12-20',
      focus_data: {
        source: {
          kind,
          ...(keptFrom ? { kept: Object.fromEntries(['enforcement.count', 'enforcement.amount', 'company.otherInfo'].map((path) => [path, { date: keptFrom, kind: 'registry' }])), absent: [] } : {}),
        },
        company: { otherInfo: 'Из отчёта' }, enforcement: { count: 1, amount: '10.00' },
      },
      focus_details: { version: 2, reportDate: '2026-12-20', registry: { reportDate, keptDates, enforcement: { count: 7, amount: '700.00' }, otherInfo: 'Из реестра' } },
    }))
    const taken = (report) => [report.enforcement.count, report.company.otherInfo]
    const fromRegistry = [7, 'Из реестра']
    const fromReport = [1, 'Из отчёта']
    // Реестровый отчёт: ключ перенесён из выгрузки раньше отчёта — не берётся.
    assert.deepEqual(taken(view({ kind: 'registry' })), fromRegistry)
    assert.deepEqual(taken(view({ kind: 'registry', keptDates: { enforcement: '2026-12-19', otherInfo: '2026-12-20' } })), [1, 'Из реестра'])
    // Карточка компании без перенесённого значения — любые; с перенесённым — не раньше его даты.
    assert.deepEqual(taken(view({ kind: 'company', reportDate: '2020-01-01' })), fromRegistry)
    assert.deepEqual(taken(view({ kind: 'company', keptFrom: '2026-12-10', reportDate: '2026-12-10' })), fromRegistry)
    assert.deepEqual(taken(view({ kind: 'company', keptFrom: '2026-12-10', reportDate: '2026-12-09' })), fromReport)
    assert.deepEqual(taken(view({ kind: 'company', keptFrom: '2026-12-10', keptDates: { enforcement: '2026-12-09', otherInfo: '2026-12-10' } })), [1, 'Из реестра'])
    // Дата ключа, отличная от даты части, называется; служебные пометки блока наружу не выходят.
    const dated = view({ kind: 'company', keptDates: { enforcement: '2026-12-21' } })
    assert.deepEqual(dated.details.registryDates, { enforcement: '2026-12-21' })
    // Перенесённое значение в реестровом отчёте старее самого отчёта: реестр той же даты, что это значение, уже не старее него.
    assert.deepEqual(taken(view({ kind: 'registry', keptFrom: '2026-12-10', keptDates: { enforcement: '2026-12-10', otherInfo: '2026-12-09' } })), [7, 'Из отчёта'])
    const json = JSON.stringify(view({ kind: 'company', keptFrom: '2026-12-10' }))
    assert.ok(!json.includes('"kept"') && !json.includes('"absent"') && !json.includes('enforcement.count'), 'source.kept и source.absent не выдаются')
  })

  it('keptFields: поля стандартного блока с датой, отличной от даты отчёта, — белым списком путей с датой и видом выгрузки', () => {
    const at = (date, kind = 'registry') => ({ date, kind })
    const report = (source, extra = {}) => focusReport(base({
      report_date: '2026-12-18',
      focus_data: { source, finance: { year: 2025, revenue: '5' }, company: { staff: 3, otherInfo: 'Из отчёта' }, enforcement: { count: 1, amount: '10.00' } },
      ...extra,
    }))
    const source = {
      kind: 'company', absent: ['company.smeCategory'],
      kept: {
        'finance.revenue': at('2026-12-10'), 'finance.year': { ...at('2026-12-10'), lishnee: 1 }, checks: at('2026-12-01', 'company'),
        'company.staff': at('2026-12-18'), 'enforcement.count': at('2026-12-05'), 'company.otherInfo': at('2026-12-05'),
        'company.status': at('не дата'), 'company.okvedCode': at('2026-12-10', 'other'), 'company.inn': at('2026-12-10'), lishnee: at('2026-12-10'),
      },
    }
    const out = report(source)
    assert.deepEqual(out.keptFields, {
      'company.otherInfo': at('2026-12-05'), checks: at('2026-12-01', 'company'), 'finance.year': at('2026-12-10'), 'finance.revenue': at('2026-12-10'),
      'enforcement.count': at('2026-12-05'),
    })
    assert.ok(!JSON.stringify(out).includes('lishnee') && !JSON.stringify(out).includes('company.smeCategory'))
    // Значение взято из более свежей части реестра — его дата в details, а не в keptFields.
    const newer = report(source, { focus_details: { version: 2, reportDate: null, registry: { reportDate: '2026-12-20', enforcement: { count: 7, amount: '700.00' } } } })
    assert.equal(newer.enforcement.count, 7)
    assert.equal('enforcement.count' in newer.keptFields, false)
    assert.ok('company.otherInfo' in newer.keptFields, 'столбца «Другая информация» в реестре нет')
    // Отчёт без перенесённых полей и запись прежнего выпуска — пустой объект.
    for (const plain of [{ kind: 'registry' }, { kind: 'company', absent: [] }, { kind: 'company', kept: ['finance.year'] }]) {
      assert.deepEqual(report(plain).keptFields, {})
    }
  })

  it('details: нет колонки или значения — null; значение — белым списком; ключи отчёта прежние плюс details и keptFields', () => {
    assert.equal(focusReport(base()).details, null, 'строка без колонки')
    assert.equal(focusReport(base({ focus_details: null })).details, null)
    const report = focusReport(base({ focus_details: { ...FULL, lishnee: 1 } }))
    assert.deepEqual(Object.keys(report), ['reportDate', 'refreshWarning', 'source', 'company', 'checks', 'finance', 'arbitration', 'enforcement', 'details', 'keptFields'])
    assert.deepEqual(report.details, focusDetails(FULL))
    assert.ok(!('lishnee' in report.details))
  })
})

describe('createCounterpartiesData: чтение focus_details и база без колонки', () => {
  // Подменная база: db.read(null, fn) выполняет fn с tx.query; ответы задаёт сценарий.
  function fakeDb(answer) {
    const calls = []
    return {
      calls,
      db: { async read(_who, fn) { return fn({ async query(sql, args) { calls.push({ sql, args }); return answer(sql, args, calls.length) } }) } },
    }
  }
  const row = (patch = {}) => ({
    id: ID, name: 'ООО «Тест»', inn: '5001007321', kpp: null, ogrn: null, focus_data: { company: {}, source: { kind: 'company' } },
    report_date: '2026-12-22', imported_at: '2026-12-22T07:00:00.000Z', version: '2026-12-22T07:00:00.000001Z', same: false, ...patch,
  })

  it('focus() и focusCard() читают focus_details рядом с focus_data и отдают details белым списком; вкладка и внешний API получают один и тот же отчёт', async () => {
    const { db, calls } = fakeDb(() => ({ rows: [row({ focus_details: { ...FULL, secret: 'x' } })] }))
    const data = createCounterpartiesData(db)
    const viaApi = await data.focus(ID)
    const viaTab = await data.focusCard(ID, { version: null })
    assert.equal(viaApi.state, 'ready')
    assert.equal(viaApi.report.source.kind, 'company')
    assert.deepEqual(viaApi.report.details, focusDetails(FULL))
    assert.deepEqual(viaTab.report, viaApi.report, 'вкладка и внешний API получают один и тот же отчёт')
    assert.equal(calls.length, 2, 'по одному запросу на выборку')
  })

  it('SQL: сведения — to_jsonb(c) -> \'focus_details\', прямой ссылки на колонку нет (иначе без миграции 42703); при совпавшей версии не читаются (CASE ленивый)', async () => {
    const { db, calls } = fakeDb(() => ({ rows: [row()] }))
    const data = createCounterpartiesData(db)
    await data.focus(ID)
    await data.focusCard(ID, { version: '2026-12-22T07:00:00.000001Z' })
    for (const { sql } of calls) {
      assert.match(sql, /to_jsonb\(c\) -> 'focus_details'( end)? as focus_details/)
      const rest = sql.replaceAll("to_jsonb(c) -> 'focus_details'", '').replaceAll(' as focus_details', '')
      assert.ok(!rest.includes('focus_details'), 'колонка по имени не упоминается')
    }
    assert.match(calls[1].sql, /case when u\.v = \$2::timestamptz then null else to_jsonb\(c\) -> 'focus_details' end as focus_details/)
    assert.deepEqual(calls[1].args, [ID, '2026-12-22T07:00:00.000001Z'])
  })

  it('базы без колонки (образ раньше migrate): строка приходит без значения focus_details (SQL NULL) — отчёт отдаётся, details: null, источник и остальное прежние', async () => {
    for (const focusDetailsValue of [null, undefined]) {
      const { db } = fakeDb(() => ({ rows: [row({ focus_details: focusDetailsValue })] }))
      const data = createCounterpartiesData(db)
      const viaApi = await data.focus(ID)
      const viaTab = await data.focusCard(ID)
      for (const view of [viaApi, viaTab]) {
        assert.equal(view.state, 'ready')
        assert.equal(view.report.details, null)
        assert.equal(view.report.source.kind, 'company')
        assert.equal(view.report.reportDate, '2026-12-22')
      }
    }
    // JSON null из to_jsonb (ключ есть, значение null) — тоже «нет сведений».
    const { db } = fakeDb(() => ({ rows: [row({ focus_details: null })] }))
    assert.equal((await createCounterpartiesData(db).focus(ID)).report.details, null)
  })

  it('ошибки базы не глотаются: схема, сеть — наверх как прежде (маршрут отвечает 503)', async () => {
    for (const err of [Object.assign(new Error('column c.ogrn does not exist'), { code: '42703' }), Object.assign(new Error('relation "public.counterparties" does not exist'), { code: '42P01' }), new Error('сбой сети')]) {
      const { db, calls } = fakeDb(() => { throw err })
      await assert.rejects(() => createCounterpartiesData(db).focusCard(ID), (thrown) => thrown === err)
      assert.equal(calls.length, 1, `повтора нет: ${err.message}`)
    }
  })

  it('состояния no-inn, empty и «версия не менялась» не зависят от колонки', async () => {
    const answers = [[{ inn: null }, { state: 'no-inn', report: null }], [{ focus_data: null }, { state: 'empty', report: null }]]
    for (const [patch, expected] of answers) {
      const { db } = fakeDb(() => ({ rows: [row(patch)] }))
      assert.deepEqual(await createCounterpartiesData(db).focus(ID), { id: ID, ...expected })
    }
    const { db } = fakeDb(() => ({ rows: [row({ same: true, focus_data: null, focus_details: null })] }))
    assert.deepEqual(await createCounterpartiesData(db).focusCard(ID, { version: '2026-12-22T07:00:00.000001Z' }), { id: ID, version: '2026-12-22T07:00:00.000001Z', unchanged: true })
    const none = fakeDb(() => ({ rows: [] }))
    assert.equal(await createCounterpartiesData(none.db).focusCard(ID), null)
  })
})

describe('Тексты судов тяжёлого отчёта: вкладке — по запросу, внешнему API — всегда', () => {
  const heavyCases = (length) => Array.from({ length: 40 }, (_, i) => courtCase({ number: `А40-${i}/2026`, instances: 'Инстанция', annotation: 'я'.repeat(length) }))
  const dbRow = (details) => ({
    id: ID, name: 'ООО «Тест»', inn: '5001007321', kpp: null, ogrn: null, focus_data: { company: {}, source: { kind: 'company' } },
    report_date: '2026-12-22', imported_at: '2026-12-22T07:00:00.000Z', version: '2026-12-22T07:00:00.000001Z', same: false, focus_details: details,
  })
  const dataOf = (details) => createCounterpartiesData({ async read(_who, fn) { return fn({ async query() { return { rows: [dbRow(details)] } } }) } })
  const heavy = { version: 2, reportDate: '2026-12-22', arbitration: { plaintiff: heavyCases(20000), defendant: heavyCases(10) } }

  it('отчёт больше порога: вкладка без instances и annotation и с caseTextsOmitted; с texts — всё; внешний API — всё', async () => {
    const data = dataOf(heavy)
    const viaApi = await data.focus(ID)
    assert.ok(Buffer.byteLength(JSON.stringify(viaApi.report)) > TAB_REPORT_BYTES_MAX)
    assert.equal(viaApi.report.details.arbitration.plaintiff[0].annotation.length, 20000)
    assert.ok(!('caseTextsOmitted' in viaApi.report.details))

    const tab = await data.focusCard(ID)
    assert.equal(tab.report.details.caseTextsOmitted, true)
    for (const item of [...tab.report.details.arbitration.plaintiff, ...tab.report.details.arbitration.defendant]) {
      assert.ok(!('instances' in item) && !('annotation' in item))
    }
    assert.equal(tab.report.details.arbitration.plaintiff[0].number, 'А40-0/2026', 'остальное дело — на месте')
    assert.ok(Buffer.byteLength(JSON.stringify(tab.report)) < TAB_REPORT_BYTES_MAX)

    const full = await data.focusCard(ID, { texts: true })
    assert.deepEqual(full.report, viaApi.report)
  })

  it('лёгкий отчёт вкладке отдаётся целиком, без отметки; тяжёлый без текстов дел — тоже без отметки', async () => {
    const light = { version: 2, arbitration: { plaintiff: heavyCases(10) } }
    const tab = await dataOf(light).focusCard(ID)
    assert.ok(!('caseTextsOmitted' in tab.report.details))
    assert.equal(tab.report.details.arbitration.plaintiff[0].instances, 'Инстанция')
    const noTexts = { version: 2, registry: { reportDate: '2026-12-25', notes: 'я'.repeat(30000), heads: Array.from({ length: 500 }, (_, i) => ({ name: `Л${i}`, note: 'я'.repeat(3000) })) } }
    const big = await dataOf(noTexts).focusCard(ID)
    assert.ok(Buffer.byteLength(JSON.stringify(big.report)) > TAB_REPORT_BYTES_MAX)
    assert.ok(!('caseTextsOmitted' in big.report.details))
  })
})
