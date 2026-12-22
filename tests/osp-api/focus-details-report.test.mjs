// Расширенные сведения отчёта «Контур.Фокус» в выдаче (server/osp-api/src/lib/focusDetailsReport.js и focusReport в lib/counterpartiesData.js),
// без базы и сети. Проверяем обещанное в контракте (.local/focus-details-contract-2026-12-22.md §3–§4):
//   • details — белый список ключ за ключом: лишние ключи из базы не выходят, у значений проверен тип, строки обрезаны, числа конечные, даты существуют;
//   • форма постоянная: нет значения — null, нет списка — []; нет колонки и нет значения — details: null;
//   • source.kind — «company» или «registry» (по умолчанию и при неизвестном значении — «registry»);
//   • таблицы по годам читают значения только по перечисленным годам, периоды — «ГГГГ-ММ»;
//   • выборки читают сведения как to_jsonb(c) -> 'focus_details', а не колонку c.focus_details: образ службы выкатывают РАНЬШЕ миграции 20270405, и без колонки
//     запрос не должен падать (42703 → 503); значения нет — details: null (настоящая база без колонки — в counterparties-api и counterparty-focus-routes).
// Данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { focusDetails, OUTPUT_LIMITS } from '../../server/osp-api/src/lib/focusDetailsReport.js'
import { createCounterpartiesData, focusReport } from '../../server/osp-api/src/lib/counterpartiesData.js'

const ID = '5a5a5a5a-0000-4000-8000-000000000001'

// Полный вымышленный объект расширенных сведений по контракту §3.
const FULL = Object.freeze({
  version: 1,
  reportDate: '2026-12-22',
  lists: ['Реестр малого бизнеса', 'Реестр субъектов МСП'],
  names: { foreign: 'Test Company LLC' },
  registration: { authorityCode: '7700', taxAuthorityCode: '7701', taxRegisteredAt: '2021-03-29' },
  contacts: { address: 'г. Тестоград, ул. Вымышленная, д. 1', addressSince: '2022-05-10', phones: ['+7 (000) 000-00-01'], emails: ['info@example.invalid'], sites: ['example.invalid'] },
  heads: [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29' }],
  founders: [{ name: 'Петров Пётр Петрович', inn: '500100732161', ogrn: null, sharePercent: 50, amountRub: 5000, since: '2021-03-29' }],
  owners: [{ name: 'Петров Пётр Петрович', inn: '500100732161', sharePercent: 50 }],
  okvedExtra: [{ code: '42.11', name: 'Электромонтажные работы' }],
  codes: { okpo: '12345678', okato: '45286590000', oktmo: '45390000', okopf: '12400', okogu: '4210013', okfs: '16', sfr: '087-000-000000' },
  bankAccounts: [{ bank: 'Вымышленный банк', note: 'упоминание от 2023' }],
  staff: [{ year: 2025, headcount: 12, avgSalaryRub: 95000 }],
  statistics: ['Строка статистики'],
  fns: { year: 2025, incomeThousandRub: 120500, expensesThousandRub: 118200 },
  finance: { years: [2024, 2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2024: 100, 2025: -123 } }] },
  taxesPaid: { years: [2025], rows: [{ name: 'НДС', values: { 2025: 1234.5 } }] },
  taxDebts: { periods: ['2026-10', '2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 77 } }] },
  taxBurden: { years: [2025], rows: [{ name: 'Налоговая нагрузка', values: { 2025: '3,50 %' } }] },
  arbitration: {
    plaintiff: [{ date: '2026-01-15', number: 'А40-1/2026', category: 'Взыскание', amountRub: 1000, status: 'Рассмотрено' }],
    defendant: [{ date: '2025-06-01', number: 'А40-2/2025', category: 'Иные дела', amountRub: null, status: 'Не завершено' }],
  },
  leasing: [{ number: 'Л-1', lessor: 'Вымышленный лизинг', startDate: '2024-01-01', plannedEndDate: '2027-01-01', subject: 'Экскаватор', status: 'Действует', endDate: null, endReason: null }],
  licenses: [{ source: 'Росреестр', number: 'ЛО-1', registeredAt: '2023-02-02', startDate: '2023-02-02', endDate: null, status: 'Действует', authority: 'Вымышленный орган', activity: 'Деятельность' }],
  sro: [{ regNumber: 'СРО-С-001', name: 'Вымышленное СРО', memberStatus: 'Член', sroStatus: 'Действует', registeredAt: '2022-02-02', endedAt: null, responsibility: 'Первый уровень' }],
  ekg: { grade: 'BB - Пример', status: 'Присвоен', score: 61, ecology: 20, staff: 11, state: 30 },
  warnings: ['Неизвестное поле «Прочее» пропущено'],
  truncated: { 'arbitration.plaintiff': 340 },
})

const KEYS = [
  'version', 'reportDate', 'lists', 'names', 'registration', 'contacts', 'heads', 'founders', 'owners', 'okvedExtra', 'codes', 'bankAccounts', 'staff',
  'statistics', 'fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'arbitration', 'leasing', 'licenses', 'sro', 'ekg', 'warnings', 'truncated',
]

describe('Расширенные сведения отчёта Контур.Фокуса: белый список выдачи', () => {
  it('полный объект проходит без потерь: те же значения, ключи — ровно по контракту §3', () => {
    const out = focusDetails(FULL)
    assert.deepEqual(Object.keys(out), KEYS)
    assert.equal(out.version, 1)
    assert.equal(out.reportDate, '2026-12-22')
    assert.deepEqual(out.names, { foreign: 'Test Company LLC' })
    assert.deepEqual(out.heads, FULL.heads)
    assert.deepEqual(out.founders[0], { name: 'Петров Пётр Петрович', inn: '500100732161', ogrn: null, sharePercent: 50, amountRub: 5000, since: '2021-03-29' })
    assert.deepEqual(out.finance, { years: [2024, 2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2024: 100, 2025: -123 } }] })
    assert.deepEqual(out.taxDebts, { periods: ['2026-10', '2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 77 } }] })
    assert.deepEqual(out.taxBurden.rows[0].values, { 2025: '3,50 %' })
    assert.deepEqual(out.arbitration.plaintiff, FULL.arbitration.plaintiff)
    assert.deepEqual(out.ekg, FULL.ekg)
    assert.deepEqual(out.truncated, { 'arbitration.plaintiff': 340 })
    // Идемпотентность: выданное — снова допустимый вход.
    assert.deepEqual(focusDetails(out), out)
  })

  it('нет значения — null; не объект — null; пустой объект — полная форма с пустыми значениями', () => {
    for (const raw of [null, undefined, 'строка', 7, true, [], [FULL]]) assert.equal(focusDetails(raw), null, String(raw))
    const out = focusDetails({})
    assert.deepEqual(Object.keys(out), KEYS)
    assert.equal(out.version, null)
    assert.equal(out.reportDate, null)
    assert.deepEqual(out.contacts, { address: null, addressSince: null, phones: [], emails: [], sites: [] })
    assert.deepEqual(out.finance, { years: [], rows: [] })
    assert.deepEqual(out.arbitration, { plaintiff: [], defendant: [] })
    assert.deepEqual(out.ekg, { grade: null, status: null, score: null, ecology: null, staff: null, state: null })
    assert.deepEqual(out.truncated, {})
  })

  it('лишние ключи из базы не выходят — ни на верхнем уровне, ни внутри разделов, списков и таблиц', () => {
    const SECRET = 'не-должно-выйти-наружу'
    const dirty = {
      ...FULL,
      jobId: SECRET,
      names: { foreign: 'X', [SECRET]: SECRET },
      registration: { ...FULL.registration, extra: SECRET },
      contacts: { ...FULL.contacts, phone: SECRET },
      heads: [{ ...FULL.heads[0], passport: SECRET }],
      founders: [{ ...FULL.founders[0], address: SECRET }],
      finance: { years: [2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2025: 1, 2020: 2, [SECRET]: 3 }, secret: SECRET }], extra: SECRET },
      taxDebts: { periods: ['2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 1, '2026-10': 2 } }] },
      arbitration: { plaintiff: [{ ...FULL.arbitration.plaintiff[0], parties: [SECRET], annotation: SECRET }], defendant: [], third: [SECRET] },
      ekg: { ...FULL.ekg, hidden: SECRET },
      truncated: { 'arbitration.plaintiff': 340, 'плохой ключ': 5, ok: 'не число', neg: -1 },
    }
    const out = focusDetails(dirty)
    const json = JSON.stringify(out)
    assert.ok(!json.includes(SECRET), 'ничего лишнего в ответе нет')
    assert.deepEqual(Object.keys(out), KEYS)
    assert.deepEqual(Object.keys(out.heads[0]), ['position', 'name', 'inn', 'since'])
    assert.deepEqual(out.finance.rows[0].values, { 2025: 1 }, 'значения — только по перечисленным годам')
    assert.deepEqual(out.taxDebts.rows[0].values, { '2026-11': 1 }, 'периоды — только перечисленные')
    assert.deepEqual(Object.keys(out.arbitration.plaintiff[0]), ['date', 'number', 'category', 'amountRub', 'status'])
    assert.deepEqual(out.truncated, { 'arbitration.plaintiff': 340 })
  })

  it('значения неверного типа — null: строка вместо числа, число вместо строки, нечисловые и бесконечные числа, невозможные даты и доли', () => {
    const out = focusDetails({
      version: '1',
      reportDate: '2026-02-30',
      names: { foreign: 5 },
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
    assert.equal(out.names.foreign, null)
    assert.deepEqual(out.registration, { authorityCode: null, taxAuthorityCode: null, taxRegisteredAt: null })
    assert.deepEqual(out.contacts, { address: null, addressSince: null, phones: ['ок'], emails: [], sites: [] })
    assert.deepEqual(out.heads, [{ position: null, name: 'Иванов', inn: null, since: null }])
    assert.deepEqual(out.founders, [
      { name: 'Учредитель', inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null },
      { name: 'Другой', inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null },
      { name: 'Третий', inn: null, ogrn: null, sharePercent: 0, amountRub: null, since: null },
    ])
    assert.deepEqual(out.staff, [{ year: null, headcount: null, avgSalaryRub: 1 }, { year: 2025, headcount: null, avgSalaryRub: null }])
    assert.deepEqual(out.fns, { year: null, incomeThousandRub: null, expensesThousandRub: -5 })
    assert.deepEqual(out.finance, { years: [2025], rows: [{ form: 1, code: null, name: 'Строка', values: {} }] }, 'годы — целые числа 1900–2200 без повторов; строка без формы и наименования отброшена')
    assert.deepEqual(out.taxDebts, { periods: ['2026-02'], rows: [{ name: 'Долг', values: { '2026-02': 10 } }] })
    assert.deepEqual(out.ekg, { grade: null, status: null, score: null, ecology: 20, staff: null, state: null })
    assert.deepEqual(out.warnings, ['предупреждение'])
    assert.deepEqual(out.truncated, {})
  })

  it('строки обрезаются по пробелам и до 500 знаков (по знакам кода, пара суррогатов не рвётся); пустая строка — null', () => {
    const long = `  ${'Ы'.repeat(600)}  `
    const emoji = '😀'.repeat(600)
    const out = focusDetails({ contacts: { address: long }, heads: [{ name: emoji }], lists: ['  ', '\n', '  текст  '] })
    assert.equal(out.contacts.address.length, 500)
    assert.ok(/^Ы{500}$/.test(out.contacts.address))
    assert.equal(Array.from(out.heads[0].name).length, 500)
    assert.ok(!/[\ud800-\udbff]$/.test(out.heads[0].name), 'пара суррогатов не разорвана')
    assert.deepEqual(out.lists, ['текст'])
  })

  it('списки обрезаются до своих пределов; элемент без значений не выдаётся; таблицы — до пределов строк и годов', () => {
    const many = (n, make) => Array.from({ length: n }, (_, i) => make(i))
    const out = focusDetails({
      heads: many(50, (i) => ({ name: `Руководитель ${i}` })),
      founders: many(OUTPUT_LIMITS.founders + 50, (i) => ({ name: `Учредитель ${i}` })),
      arbitration: { plaintiff: many(OUTPUT_LIMITS.cases + 10, (i) => ({ number: `А40-${i}` })), defendant: [{}, { unknown: 1 }, { number: 'А40-1' }] },
      finance: { years: many(40, (i) => 1990 + i), rows: many(OUTPUT_LIMITS.financeRows + 10, (i) => ({ form: 1, name: `Строка ${i}` })) },
      taxDebts: { periods: many(80, (i) => `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`), rows: [] },
    })
    assert.equal(out.heads.length, OUTPUT_LIMITS.heads)
    assert.equal(out.founders.length, OUTPUT_LIMITS.founders)
    assert.equal(out.arbitration.plaintiff.length, OUTPUT_LIMITS.cases)
    assert.deepEqual(out.arbitration.defendant, [{ date: null, number: 'А40-1', category: null, amountRub: null, status: null }])
    assert.equal(out.finance.years.length, OUTPUT_LIMITS.years)
    assert.equal(out.finance.rows.length, OUTPUT_LIMITS.financeRows)
    assert.equal(out.taxDebts.periods.length, OUTPUT_LIMITS.periods)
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

  it('details: нет колонки или значения — null; значение — белым списком; ключи отчёта прежние плюс details', () => {
    assert.equal(focusReport(base()).details, null, 'строка без колонки')
    assert.equal(focusReport(base({ focus_details: null })).details, null)
    const report = focusReport(base({ focus_details: { ...FULL, lishnee: 1 } }))
    assert.deepEqual(Object.keys(report), ['reportDate', 'refreshWarning', 'source', 'company', 'checks', 'finance', 'arbitration', 'enforcement', 'details'])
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
