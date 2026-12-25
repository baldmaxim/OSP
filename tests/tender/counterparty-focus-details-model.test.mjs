// Модель подвкладок отчёта «Контур.Фокус» (focusDetailsModel.js), без браузера: какие подвкладки показываются и их счётчики, откуда данные под
// подвкладкой, форматы чисел и дат таблиц, подписи о сокращённых списках, группировка финансов по формам. Все данные вымышленные.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FOCUS_TABS, KEPT_SECTIONS, TRUNCATION_KEYS, axisTruncationNote, caseTextsNote, cellText, financeForms, joinNotes, formTitle, formatAmount, formatDay, formatPercent,
  formatPeriod, formatRubles, hasCaseDetails, keptNote, listNote, otherTruncationNotes, procurementRows, registryDatesNote, tabSources, truncationNote, visibleTabs,
} from '../../src/components/counterparty/focus/focusDetailsModel.js'
import { normalizeDetails } from '../../src/components/counterparty/focus/focusModel.js'

const ids = (raw) => visibleTabs(normalizeDetails(raw)).map((t) => t.id)
const ALWAYS = ['summary', 'requisites']

describe('Подвкладки отчёта: что показывается', () => {
  it('Нет сведений или они пусты — только «Сводка» и «Реквизиты»; порядок и названия — как в плане', () => {
    assert.deepEqual(visibleTabs(null).map((t) => t.id), ALWAYS)
    assert.deepEqual(ids({}), ALWAYS)
    assert.deepEqual(ids({ version: 2, lists: ['Список'], finance: { years: [2025], rows: [] }, truncated: { heads: 5 }, notes: 'x' }), ALWAYS, 'год без строк, списки и заметки — не своя подвкладка')
    assert.deepEqual(FOCUS_TABS.map((t) => t.title), ['Сводка', 'Связи', 'Финансы', 'Налоги', 'Суды', 'Госзакупки', 'СРО', 'Реквизиты'])
  })

  it('Каждая подвкладка появляется по своим данным и не зависит от остальных', () => {
    const cases = [
      ...['heads', 'formerHeads', 'shareholders', 'founders', 'formerFounders', 'shares', 'owners', 'predecessors', 'successors']
        .map((key) => ['links', { [key]: [{ name: 'Имя' }] }]),
      ['finance', { fns: { year: 2025 } }], ['finance', { finance: { years: [2025], rows: [{ form: 1, name: 'Баланс' }] } }],
      ['finance', { finance: { notes: ['* сноска'] } }],
      ['taxes', { taxesPaid: { years: [2025], rows: [{ name: 'НДС' }] } }], ['taxes', { taxDebts: { notes: ['сноска'] } }],
      ['taxes', { taxBurden: { years: [2025], rows: [{ name: 'Нагрузка' }] } }],
      ['courts', { arbitration: { plaintiff: [{ number: 'А40-1' }] } }], ['courts', { arbitration: { defendant: [{ number: 'А40-2' }] } }],
      ['procurement', { procurement: { customerContracts: { count: 0 } } }],
      ['licenses', { sro: [{ regNumber: 'СРО-1' }] }], ['licenses', { ekg: { score: 61 } }],
    ]
    for (const [id, raw] of cases) assert.deepEqual(ids(raw), ['summary', id, 'requisites'], JSON.stringify(raw))
    assert.deepEqual(ids({ foundedCompanies: [{ name: 'Имя' }] }), ALWAYS, 'учреждённые юрлица — не в «Связях», а на своей вкладке')
    assert.deepEqual(ids({ ekg: { score: 61 }, heads: [{ name: 'А' }] }), ['summary', 'links', 'licenses', 'requisites'], 'порядок — не по порядку ключей')
  })

  it('Лизинг и лицензии — на своих вкладках (focusSectionsModel.js): пустых «Финансов» и «СРО» из-за них нет', () => {
    assert.deepEqual(ids({ leasing: [{ number: 'Л-1' }], licenses: [{ number: 'ЛО-1' }] }), ALWAYS)
    const details = normalizeDetails({ reportDate: '2026-12-10', sources: { leasing: 'company', licenses: 'company' }, leasing: [{ number: 'Л-1' }], licenses: [{ number: 'ЛО-1' }] })
    const report = { reportDate: '2026-12-10', source: { kind: 'company' } }
    for (const tab of ['finance', 'licenses']) assert.deepEqual(tabSources(tab, report, details), [], tab)
  })

  it('Счётчики: связи — все списки вместе; суды — оба списка; СРО — только СРО; у остальных — нет', () => {
    const tabs = visibleTabs(normalizeDetails({
      heads: [{ name: 'А' }], founders: [{ name: 'Б' }, { name: 'В' }], owners: [{ name: 'Г' }], shares: [{ name: 'Д' }],
      arbitration: { plaintiff: [{ number: '1' }, { number: '2' }], defendant: [{ number: '3' }] }, licenses: [{ number: '1' }, { number: '2' }], sro: [{ regNumber: '1' }],
      fns: { year: 2025 },
    }))
    assert.deepEqual(Object.fromEntries(tabs.map((t) => [t.id, t.count])), { summary: null, links: 5, finance: null, courts: 3, licenses: 1, requisites: null })
    assert.equal(visibleTabs(normalizeDetails({ ekg: { score: 1 } })).find((t) => t.id === 'licenses').count, null, 'один ЭКГ — без «0»')
  })

  it('Источник под подвкладкой: по полям, показанным в ней, с датой своей части; «Сводка» и «Реквизиты» — ещё и отчёт карточки', () => {
    const details = normalizeDetails({
      reportDate: '2026-12-10', registryDate: '2026-12-20',
      sources: { heads: 'registry', owners: 'company', finance: 'company', 'contacts.phones': 'registry', 'contacts.emails': 'company', 'procurement.supplierContracts': 'registry', enforcement: 'registry' },
    })
    const report = { reportDate: '2026-12-10', source: { kind: 'company' } }
    const of = (tab) => tabSources(tab, report, details)
    const company = { kind: 'company', date: '2026-12-10' }
    const registry = { kind: 'registry', date: '2026-12-20' }
    assert.deepEqual(of('links'), [company, registry])
    assert.deepEqual(of('finance'), [company])
    assert.deepEqual(of('procurement'), [registry])
    assert.deepEqual(of('summary'), [company, registry])
    assert.deepEqual(of('requisites'), [company, registry])
    assert.deepEqual(of('courts'), [], 'в судах нет отмеченных источников')
    assert.deepEqual(tabSources('summary', { reportDate: '2026-12-20', source: {} }, null), [registry], 'без сведений — отчёт карточки')
  })

  it('«Другая информация» без строк (разделы ушли на свои вкладки): её дата и перенесённое значение у «Сводки» не называются', () => {
    const details = normalizeDetails({ registryDate: '2026-12-20', sources: { otherInfo: 'registry' } })
    const report = (otherInfo) => ({ reportDate: '2026-12-10', source: { kind: 'company' }, company: { otherInfo }, keptFields: { 'company.otherInfo': { date: '2026-12-01', kind: 'registry' } } })
    const company = { kind: 'company', date: '2026-12-10' }
    assert.deepEqual(tabSources('summary', report('Свободная строка'), details), [company, { kind: 'registry', date: '2026-12-01' }, { kind: 'registry', date: '2026-12-20' }])
    assert.deepEqual(tabSources('summary', report(null), details), [company])
  })

  it('Поле реестра из прежней выгрузки — со своей датой: в источнике подвкладки и в подписи', () => {
    const details = normalizeDetails({
      registryDate: '2026-12-20',
      registryDates: { heads: '2026-12-01', 'contacts.phones': '2026-12-02', 'contacts.sites': '2026-12-02', taxOffice: 'не дата', 'codes.okpo': '2026-12-03' },
      sources: { heads: 'registry', founders: 'registry', 'contacts.phones': 'registry', 'contacts.sites': 'registry', taxOffice: 'registry', 'codes.okpo': 'registry' },
    })
    const report = { reportDate: '2026-12-10', source: { kind: 'company' } }
    assert.deepEqual(tabSources('links', report, details), [{ kind: 'registry', date: '2026-12-01' }, { kind: 'registry', date: '2026-12-20' }])
    assert.equal(registryDatesNote(details, [['heads']]), 'Реестр от 01.12.2026.')
    assert.equal(registryDatesNote(details, [['founders']]), null, 'дата части — подписывать нечего')
    assert.equal(
      registryDatesNote(details, [['contacts.phones', 'телефоны'], ['contacts.sites', 'сайты'], ['taxOffice', 'налоговый орган'], ['codes.okpo', 'ОКПО']]),
      'Реестр от 02.12.2026: телефоны, сайты. Реестр от 03.12.2026: ОКПО.',
    )
  })

  it('Поля стандартного блока из выгрузки с другой датой (keptFields): подпись раздела и даты под подвкладкой', () => {
    const registry = { date: '2026-12-10', kind: 'registry' }
    const report = {
      reportDate: '2026-12-18', source: { kind: 'company' }, checks: [],
      company: { status: 'Действует', staff: 5, registeredOn: '2016-01-01', okvedCode: '41.20' },
      finance: { year: 2025, revenue: '5', netProfit: null, balance: null },
      keptFields: { 'finance.year': registry, 'finance.revenue': registry, 'company.staff': registry, 'company.okvedCode': { date: '2026-12-01', kind: 'company' } },
    }
    assert.equal(keptNote(report, KEPT_SECTIONS.finance), 'Реестр от 10.12.2026', 'все показанные поля раздела из одной выгрузки')
    assert.equal(keptNote(report, KEPT_SECTIONS.status), 'Реестр от 10.12.2026: численность.')
    assert.equal(keptNote(report, KEPT_SECTIONS.requisites), 'Карточка компании от 01.12.2026: код ОКВЭД. Реестр от 10.12.2026: численность.', 'подписи — в порядке полей раздела')
    assert.equal(keptNote(report, KEPT_SECTIONS.arbitration), null)
    assert.equal(keptNote({ ...report, keptFields: undefined }, KEPT_SECTIONS.finance), null, 'ответ прежнего сервера')
    assert.equal(keptNote({ ...report, keptFields: { 'finance.year': { date: 'не дата', kind: 'registry' }, 'finance.revenue': { date: '2026-12-10' } } }, KEPT_SECTIONS.finance), null)
    const company = { kind: 'company', date: '2026-12-18' }
    assert.deepEqual(tabSources('summary', report, null), [company, { kind: 'registry', date: '2026-12-10' }])
    assert.deepEqual(tabSources('requisites', report, null), [{ kind: 'company', date: '2026-12-01' }, company, { kind: 'registry', date: '2026-12-10' }])
    assert.deepEqual(tabSources('finance', report, null), [])
  })

  it('Новые поля разбора: КПП, сноски финансов, примечания, значение у записи о датах, поля владельцев; нет — null и пустой список', () => {
    const empty = normalizeDetails({})
    assert.deepEqual([empty.kpp, empty.finance.notes, empty.registryDates, empty.ekg.note], [null, [], {}, null])
    const details = normalizeDetails({
      kpp: '770001001', finance: { notes: ['* сноска', ''] }, ekg: { note: 'нет оценки' }, licenses: [{ note: 'бессрочно' }], sro: [{ note: 'не указан' }],
      leasing: [{ note: 'бессрочно' }], recordDates: [{ label: 'Адрес', value: 'второй' }], owners: [{ ogrn: '1027739000009', amountRub: 700, note: 'хвост' }],
    })
    assert.deepEqual([details.kpp, details.finance.notes, details.ekg.note], ['770001001', ['* сноска'], 'нет оценки'])
    assert.deepEqual([details.licenses[0].note, details.sro[0].note, details.leasing[0].note, details.recordDates[0].value], ['бессрочно', 'не указан', 'бессрочно', 'второй'])
    assert.deepEqual([details.owners[0].ogrn, details.owners[0].amountRub, details.owners[0].note], ['1027739000009', 700, 'хвост'])
  })

  it('Госзакупки — только строки с данными; у дела без сторон и текстов раскрывать нечего', () => {
    assert.deepEqual(procurementRows(null), [])
    const rows = procurementRows(normalizeDetails({ procurement: { supplierPurchases: { amountRub: 0 }, customerPurchases: { count: 2 } } }))
    assert.deepEqual(rows.map((r) => [r.key, r.amountRub, r.count]), [['supplierPurchases', 0, null], ['customerPurchases', null, 2]])
    const [bare, rich] = normalizeDetails({ arbitration: { plaintiff: [{ number: '1' }, { number: '2', annotation: 'x' }] } }).arbitration.plaintiff
    assert.deepEqual([hasCaseDetails(bare), hasCaseDetails(rich)], [false, true])
    // Дело с нечитаемыми датой и суммой: примечание доходит до экрана и делает строку раскрываемой.
    const [noted] = normalizeDetails({ arbitration: { defendant: [{ number: '3', note: 'Дата: в марте 2025\nСумма: 100 000 долл.' }] } }).arbitration.defendant
    assert.equal(noted.note, 'Дата: в марте 2025\nСумма: 100 000 долл.')
    assert.equal(hasCaseDetails(noted), true)
  })

  it('Сокращения реестра и общих списков: ключ берётся той части, из которой список; без своей таблицы — в замечаниях', () => {
    const details = normalizeDetails({
      sources: { heads: 'registry', 'contacts.phones': 'company' },
      truncated: { heads: 30, 'registry.heads': 600, 'registry.phones': 40, 'contacts.phones': 5, 'registry.formerHeads': 9, strings: 2, 'registry.strings': 1, neizvestno: 7, caseTexts: 4 },
    })
    assert.equal(listNote(details, 'heads', 500), 'Показано 500 из 600 — остальное в выгрузке не сохранено.')
    assert.equal(listNote(details, 'contacts.phones', 3), 'Показано 3 из 5 — остальное в выгрузке не сохранено.')
    assert.equal(listNote(details, 'formerHeads', 1), 'Показано 1 из 9 — остальное в выгрузке не сохранено.')
    assert.equal(listNote(details, 'shares', 1), null)
    assert.deepEqual(otherTruncationNotes(details), ['Длинные значения сокращены при загрузке: 3.', 'Сокращено при загрузке («neizvestno»): всего было 7.'])
    assert.equal(caseTextsNote(details), 'Тексты инстанций и аннотаций самых старых дел не сохранены (дел: 4).')
    assert.equal(caseTextsNote(normalizeDetails({})), null)
    assert.deepEqual(otherTruncationNotes(normalizeDetails({ truncated: { 'finance.columns': 300, 'neizvestno.columns': 260 } })), [
      'Лист «Финансы»: прочитаны не все столбцы, заполненные доходят до 300-го.',
      'Лист «neizvestno»: прочитаны не все столбцы, заполненные доходят до 260-го.',
    ])
    assert.deepEqual(otherTruncationNotes(normalizeDetails({ truncated: { 'arbitration.parties': 250, 'registry.warnings': 60 } })), [
      'Список участников дела сокращён: всего было 250.',
      'Замечания разбора реестра сокращены: всего было 60.',
    ])
  })
})

describe('Форматы таблиц расширенных сведений', () => {
  it('Числа — с разделителями разрядов (неразрывный пробел), до двух знаков после запятой, минус — «−»; нет числа — «—»', () => {
    assert.equal(formatAmount(1234567), '1\u00a0234\u00a0567')
    assert.equal(formatAmount(95000.5), '95\u00a0000,5')
    assert.equal(formatAmount(0.125), '0,13')
    assert.equal(formatAmount(-15800), '\u221215\u00a0800')
    assert.equal(formatAmount(0), '0')
    assert.equal(formatAmount(-0.001), '0', 'округлилось до нуля — без минуса')
    for (const v of [null, undefined, Number.NaN, Infinity, '12', {}]) assert.equal(formatAmount(v), '—')
    assert.equal(formatRubles(5000), '5\u00a0000\u00a0₽')
    assert.equal(formatRubles(null), '—')
    assert.equal(formatPercent(33.33), '33,33\u00a0%')
    assert.equal(formatPercent(50), '50\u00a0%')
    assert.equal(formatPercent(null), '—')
  })

  it('Даты и периоды: ГГГГ-ММ-ДД → ДД.ММ.ГГГГ, ГГГГ-ММ → ММ.ГГГГ; нет значения — «—»; текст ячейки — как есть', () => {
    assert.equal(formatDay('2026-12-22'), '22.12.2026')
    assert.equal(formatDay(null), '—')
    assert.equal(formatDay('22.12.2026'), '—')
    assert.equal(formatPeriod('2026-11'), '11.2026')
    assert.equal(formatPeriod('x'), 'Нет данных')
    assert.equal(cellText('Текст'), 'Текст')
    assert.equal(cellText('  '), '—')
    assert.equal(cellText(null), '—')
  })

  it('Финансы делятся на формы по возрастанию номеров, порядок строк внутри формы сохранён; названия форм 1 и 2 известны', () => {
    const finance = normalizeDetails({
      finance: { years: [2025], rows: [{ form: 2, code: '2110', name: 'Выручка' }, { form: 1, code: '1600', name: 'Баланс' }, { form: 2, code: '2400', name: 'Чистая прибыль' }, { form: 6, name: 'Форма 6' }] },
    }).finance
    const forms = financeForms(finance)
    assert.deepEqual(forms.map((f) => [f.form, f.rows.map((r) => r.name)]), [[1, ['Баланс']], [2, ['Выручка', 'Чистая прибыль']], [6, ['Форма 6']]])
    assert.equal(formTitle(1), 'Форма 1 — бухгалтерский баланс')
    assert.equal(formTitle(2), 'Форма 2 — отчёт о финансовых результатах')
    assert.equal(formTitle(3), 'Форма 3 — отчёт об изменениях капитала')
    assert.equal(formTitle(4), 'Форма 4 — отчёт о движении денежных средств')
    assert.equal(formTitle(6), 'Форма 6 — отчёт о целевом использовании средств')
    assert.equal(formTitle(5), 'Форма 5')
    assert.deepEqual(financeForms({ years: [], rows: [] }), [])
  })

  it('Подпись о сокращённом списке — только если исходная длина больше показанной; ключи — те, что пишет разбор (имя списка, вложенные через точку)', () => {
    const details = normalizeDetails({ truncated: { 'arbitration.plaintiff': 340, heads: 20, leasing: 5, 'contacts.phones': 80, warnings: 120 } })
    assert.equal(truncationNote(details, TRUNCATION_KEYS.plaintiff, 300), 'Показано 300 из 340 — остальное в выгрузке не сохранено.')
    assert.equal(truncationNote(details, TRUNCATION_KEYS.heads, 20), null, 'показано всё')
    assert.equal(truncationNote(details, TRUNCATION_KEYS.leasing, 3), 'Показано 3 из 5 — остальное в выгрузке не сохранено.')
    assert.equal(truncationNote(details, TRUNCATION_KEYS.phones, 50), 'Показано 50 из 80 — остальное в выгрузке не сохранено.')
    assert.equal(truncationNote(details, TRUNCATION_KEYS.warnings, 50), 'Показано 50 из 120 — остальное в выгрузке не сохранено.')
    assert.equal(truncationNote(details, TRUNCATION_KEYS.defendant, 0), null, 'о списке ничего не сказано')
    assert.equal(truncationNote(normalizeDetails({ truncated: { 'arbitration.plaintiff': 1000 } }), TRUNCATION_KEYS.plaintiff, 300), 'Показано 300 из 1\u00a0000 — остальное в выгрузке не сохранено.')
    // Прежних «запасных» имён ключей нет: незнакомый ключ подписи не даёт.
    assert.equal(truncationNote(normalizeDetails({ truncated: { arbitrationPlaintiff: 1000, plaintiff: 1000 } }), TRUNCATION_KEYS.plaintiff, 300), null)
    // Все списки отчёта сокращаются под ключами разбора: имена без повторов и в пределах допустимых для выдачи.
    const names = Object.values(TRUNCATION_KEYS).flat()
    assert.equal(new Set(names).size, names.length)
    for (const name of names) assert.match(name, /^[A-Za-z][A-Za-z0-9_.]{0,39}$/, name)
    assert.deepEqual(Object.values(TRUNCATION_KEYS).filter((keys) => keys.length !== 1), [], 'у каждого списка ровно один ключ')
  })

  it('Ось таблицы (годы, периоды) сокращается с начала: «Показаны последние N из M»; подписи склеиваются, пустые отбрасываются', () => {
    const details = normalizeDetails({ truncated: { 'finance.years': 25, 'taxDebts.periods': 80, 'taxesPaid.years': 20, 'taxBurden.years': 21 } })
    assert.equal(axisTruncationNote(details, 'finance.years', 20), 'Показаны последние 20 из 25 лет — более ранние в выгрузке не сохранены.')
    assert.equal(axisTruncationNote(details, 'taxDebts.periods', 60, 'периодов'), 'Показаны последние 60 из 80 периодов — более ранние в выгрузке не сохранены.')
    assert.equal(axisTruncationNote(details, 'taxesPaid.years', 20), null, 'показаны все')
    assert.equal(axisTruncationNote(details, 'taxBurden.years', 20), 'Показаны последние 20 из 21 лет — более ранние в выгрузке не сохранены.')
    assert.equal(axisTruncationNote(details, 'finance.rows', 5), null)
    assert.equal(joinNotes('А.', null, 'Б.'), 'А. Б.')
    assert.equal(joinNotes(null, undefined, ''), null)
  })
})
