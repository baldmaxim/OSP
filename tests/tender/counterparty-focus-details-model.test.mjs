// Модель разделов расширенных сведений вкладки «Контур.Фокус» (focusDetailsModel.js), без браузера: какие разделы показываются, заголовки и счётчики, пустые
// разделы скрыты, форматы чисел и дат таблиц, подпись о сокращённом списке, группировка финансов по формам. Все данные вымышленные.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SECTIONS, TRUNCATION_KEYS, axisTruncationNote, cellText, detailSections, financeForms, joinNotes, formTitle, formatAmount, formatDay, formatPercent, formatPeriod, formatRubles, truncationNote,
} from '../../src/components/counterparty/focus/focusDetailsModel.js'
import { normalizeDetails } from '../../src/components/counterparty/focus/focusModel.js'

const ids = (raw) => detailSections(normalizeDetails(raw)).map((s) => s.id)

describe('Разделы расширенных сведений: что показывается', () => {
  it('Нет сведений или они пусты — разделов нет; порядок разделов — как в задании', () => {
    assert.deepEqual(detailSections(null), [])
    assert.deepEqual(ids({}), [])
    assert.deepEqual(ids({ version: 1, reportDate: '2026-12-22', lists: [], contacts: { phones: [] }, finance: { years: [2025], rows: [] }, truncated: { heads: 5 } }), [], 'год без строк и метка сокращения — не раздел')
    assert.deepEqual(SECTIONS.map((s) => s.title), [
      'Контакты и регистрация', 'Руководство и владельцы', 'Коды и виды деятельности', 'Банковские счета', 'Численность и статистика', 'Финансы по годам', 'Налоги',
      'Арбитраж — списки дел', 'Лизинг', 'Лицензии', 'СРО', 'ЭКГ-рейтинг', 'Замечания разбора файла',
    ])
  })

  it('Каждый раздел появляется по своим данным и не зависит от остальных', () => {
    const cases = [
      ['contacts', { contacts: { address: 'г. Тестоград' } }], ['contacts', { contacts: { phones: ['+7 000'] } }], ['contacts', { names: { foreign: 'Test LLC' } }],
      ['contacts', { registration: { authorityCode: '7700' } }], ['contacts', { lists: ['Список'] }],
      ['people', { heads: [{ name: 'Иванов' }] }], ['people', { founders: [{ name: 'Петров' }] }], ['people', { owners: [{ sharePercent: 50 }] }],
      ['codes', { codes: { okpo: '1' } }], ['codes', { okvedExtra: [{ code: '42.11' }] }],
      ['bank', { bankAccounts: [{ bank: 'Банк' }] }],
      ['staff', { staff: [{ year: 2025, headcount: 3 }] }], ['staff', { statistics: ['строка'] }],
      ['finance', { fns: { year: 2025, incomeThousandRub: 1 } }], ['finance', { finance: { years: [2025], rows: [{ form: 1, name: 'Баланс', values: { 2025: 1 } }] } }],
      ['taxes', { taxesPaid: { years: [2025], rows: [{ name: 'НДС', values: {} }] } }], ['taxes', { taxDebts: { periods: ['2026-11'], rows: [{ name: 'Пени' }] } }],
      ['taxes', { taxBurden: { years: [2025], rows: [{ name: 'Нагрузка' }] } }],
      ['arbitration', { arbitration: { plaintiff: [{ number: 'А40-1' }] } }], ['arbitration', { arbitration: { defendant: [{ number: 'А40-2' }] } }],
      ['leasing', { leasing: [{ number: 'Л-1' }] }], ['licenses', { licenses: [{ number: 'ЛО-1' }] }], ['sro', { sro: [{ regNumber: 'СРО-1' }] }],
      ['ekg', { ekg: { score: 61 } }], ['warnings', { warnings: ['замечание'] }],
    ]
    for (const [id, raw] of cases) assert.deepEqual(ids(raw), [id], JSON.stringify(raw))
    assert.deepEqual(ids({ ekg: { score: 61 }, heads: [{ name: 'Иванов' }], warnings: ['x'], contacts: { address: 'А' } }), ['contacts', 'people', 'ekg', 'warnings'], 'порядок — не по порядку ключей')
  })

  it('Счётчики записей: люди — руководители, учредители и владельцы вместе; арбитраж — оба списка; доп. ОКВЭД — у «Кодов»; без списка — null', () => {
    const raw = {
      heads: [{ name: 'А' }], founders: [{ name: 'Б' }, { name: 'В' }], owners: [{ name: 'Г' }], okvedExtra: [{ code: '1' }, { code: '2' }], codes: { okpo: '1' },
      bankAccounts: [{ bank: 'Б' }], arbitration: { plaintiff: [{ number: '1' }, { number: '2' }], defendant: [{ number: '3' }] },
      leasing: [{ number: 'Л' }], licenses: [{ number: '1' }, { number: '2' }], sro: [{ regNumber: '1' }], ekg: { score: 1 }, contacts: { address: 'А' }, warnings: ['а', 'б'],
    }
    const count = Object.fromEntries(detailSections(normalizeDetails(raw)).map((s) => [s.id, s.count]))
    assert.deepEqual(count, { contacts: null, people: 4, codes: 2, bank: 1, arbitration: 3, leasing: 1, licenses: 2, sro: 1, ekg: null, warnings: 2 })
    assert.equal(detailSections(normalizeDetails({ codes: { okpo: '1' } }))[0].count, null, 'коды без доп. ОКВЭД — счётчика нет')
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
    assert.equal(formTitle(6), 'Форма 6')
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
