// Разбор листа «Список организаций» (server/osp-api/src/lib/focus): столбцы по заголовкам, значения, ошибки строк.
// Книги собираются вручную (tests/osp-api/lib/focus-xlsx-builder.mjs) — типы ячеек, стили и лексемы <v> заданы тестом.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { jsonbTextBytes } from '../../server/osp-api/src/lib/focus/companyCells.js'
import { FOCUS_FIELDS } from '../../server/osp-api/src/lib/focus/fields.js'
import { DETAILS_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import {
  COMPANY_INN, HEADERS, focusCompanyBook, fullCompanyBook, fullRegistryBook, missingMarkers, serial,
  INN_A, INN_B, INN_IP, INN_LEADING_ZERO, KPP_A, OGRN_A, OGRNIP_A, STYLE, bool, buildXlsx, errCell, focusBook, formula, headerRow, inline, isoDate, num,
  rich, richInline, str, text,
} from './lib/focus-xlsx-builder.mjs'

const parseRows = async (rows, options) => {
  const res = await parseFocusWorkbook(focusBook(rows, options))
  assert.equal(res.ok, true, JSON.stringify(res))
  return res
}
const one = async (cells, options) => (await parseRows([{ B: text(INN_A), F: text('Действует'), ...cells }], options)).rows[0]
const codes = (row) => row.errors.map((e) => e.code)
// Замечания: значение прочего столбца не распознано — поле пусто, строка не пропускается (errors — только ИНН, КПП, ОГРН).
const warns = (row) => row.warnings.map((e) => e.code)

describe('столбцы по заголовкам', () => {
  it('столбцы переставлены, в заголовках пробелы, U+00A0, «ё» и регистр; буква расходится — предупреждение', async () => {
    const headers = {
      B: 'Прочее B', D: ' инн ', F: 'Прочее F', H: 'СТАТУС', K: 'Автоматическая\u00a0проверка', BD: 'Прочее BD', AA: 'Прочее AA',
      Y: 'Отчётный\u00a0год  по\nфинансам', Z: 'Баланс,\u202fтыс.\u00a0руб',
    }
    const res = await parseRows([{ D: text(INN_A), H: text('Действует'), K: text('Активность в течение года'), Y: num('2023'), Z: num('10') }], { headers })
    assert.equal(res.columns.inn, 'D')
    assert.equal(res.columns.status, 'H')
    assert.equal(res.columns.checks, 'K')
    assert.equal(res.columns.financeYear, 'Y')
    assert.deepEqual(res.warnings.map((w) => [w.code, w.field, w.expected, w.actual]), [
      ['column_letter_mismatch', 'inn', 'B', 'D'],
      ['column_letter_mismatch', 'status', 'F', 'H'],
      ['column_letter_mismatch', 'checks', 'BD', 'K'],
    ])
    const row = res.rows[0]
    assert.equal(row.inn, INN_A)
    assert.equal(row.values.company.status, 'Действует')
    assert.equal(row.values.finance.year, 2023)
    assert.equal(row.values.finance.balance, '10000')
    assert.deepEqual(row.errors, [])
  })
  it('образцовые буквы — без предупреждений; неизвестные заголовки пропускаются; missingOptional', async () => {
    const full = await parseRows([{ B: text(INN_A), F: text('Действует') }])
    assert.deepEqual(full.warnings, [])
    assert.deepEqual(full.missingOptional, [])
    const headers = { C: null, D: null, E: null, T: null, AH: null, BE: null }
    const res = await parseRows([{ B: text(INN_A), F: text('Действует'), C: text(KPP_A) }], { headers })
    assert.deepEqual(res.missingOptional, ['kpp', 'ogrn', 'fullName', 'authorizedCapital', 'plaintiffCount', 'otherInfo'])
    assert.equal(res.rows[0].kpp, null, 'столбца КПП нет — значения нет')
  })
  it('запасной заголовок полного наименования', async () => {
    const res = await parseRows([{ B: text(INN_A), F: text('Действует'), E: text('Общество «Ромашка»') }], { headers: { E: 'Полное наименование' } })
    assert.equal(res.rows[0].fullName, 'Общество «Ромашка»')
    assert.deepEqual(res.missingOptional, [])
  })
  it('строки без адреса ячейки (r) читаются по порядку', async () => {
    const res = await parseFocusWorkbook(buildXlsx({
      omitRefs: true,
      sheets: [{ name: 'Список организаций', rows: [[text('ИНН'), text('Статус'), text('Автоматическая проверка')], [text(INN_A), text('Да'), text('Отметка')]] }],
    }))
    assert.equal(res.ok, true)
    assert.deepEqual(res.columns, { inn: 'A', status: 'B', checks: 'C' })
    assert.equal(res.rows[0].values.checks[0].text, 'Отметка')
  })
})

describe('идентификаторы', () => {
  it('текст: ведущие нули сохраняются, пробелы и U+00A0 убираются; ИНН ИП, ОГРН и ОГРНИП', async () => {
    const r1 = await one({ B: text(INN_LEADING_ZERO), C: text('7701 01\u00a0001'), D: text(OGRN_A) })
    assert.equal(r1.inn, INN_LEADING_ZERO)
    assert.equal(r1.kpp, KPP_A)
    assert.equal(r1.ogrn, OGRN_A)
    const r2 = await one({ B: text(INN_IP), D: text(OGRNIP_A) })
    assert.equal(r2.inn, INN_IP)
    assert.equal(r2.ogrn, OGRNIP_A)
    assert.deepEqual([...r1.errors, ...r2.errors], [])
  })
  it('число с форматом «0000000000» — нули восстановлены; без формата — inn_digits_lost', async () => {
    const lost = String(Number(INN_LEADING_ZERO))
    const withFormat = await one({ B: num(lost, STYLE.zeros10) })
    assert.equal(withFormat.inn, INN_LEADING_ZERO)
    assert.deepEqual(withFormat.errors, [])
    const without = await one({ B: num(lost) })
    assert.equal(without.inn, null)
    assert.equal(without.innRaw, lost)
    assert.deepEqual(without.errors, [{ code: 'inn_digits_lost', field: 'inn', column: 'B' }])
    const kpp = await one({ C: num('77010100'), D: num('12345678901234') })
    assert.deepEqual(codes(kpp), ['kpp_digits_lost', 'ogrn_digits_lost'])
    const kppFormatted = await one({ C: num('77010100', STYLE.zeros9) })
    assert.equal(kppFormatted.kpp, '077010100')
    const plain = await one({ B: num(INN_A), D: num(OGRN_A) })
    assert.equal(plain.inn, INN_A)
    assert.equal(plain.ogrn, OGRN_A)
  })
  it('ошибки идентификаторов: пустой, неверная контрольная цифра, мусор', async () => {
    const missing = await one({ B: text('  ') })
    assert.deepEqual(missing.errors, [{ code: 'inn_missing', field: 'inn', column: 'B' }])
    assert.equal(missing.inn, null)
    const bad = await one({ B: text(INN_A.slice(0, 9) + '0'), C: text('77010'), D: text('1234567890123') })
    assert.deepEqual(codes(bad), ['inn_invalid', 'kpp_invalid', 'ogrn_invalid'])
    assert.equal(bad.innRaw, INN_A.slice(0, 9) + '0')
  })
  it('ИНН нормализуется и в строке с другими ошибками (дубли считаются по всему файлу)', async () => {
    const row = await one({ B: text(` ${INN_A.slice(0, 5)} ${INN_A.slice(5)} `), Z: text('abc'), D: text('1') })
    assert.equal(row.inn, INN_A)
    assert.deepEqual(codes(row), ['ogrn_invalid'])
    assert.deepEqual(warns(row), ['balance_invalid'])
  })
})

describe('даты', () => {
  it('серийные номера системы 1900', async () => {
    const row = await one({ G: num('44197', STYLE.date), H: num('44562.5') })
    assert.equal(row.values.company.registeredOn, '2021-01-01')
    assert.equal(row.values.company.liquidatedOn, '2022-01-01')
  })
  it('система 1904 книги учитывается', async () => {
    const row = await one({ G: num('42735'), H: num('0') }, { buildOptions: { date1904: true } })
    assert.equal(row.values.company.registeredOn, '2021-01-01')
    assert.equal(row.values.company.liquidatedOn, '1904-01-01')
    assert.deepEqual(row.errors, [])
  })
  it('строковые даты: ДД.ММ.ГГГГ, ГГГГ-ММ-ДД, с временем и ISO-ячейка t="d"', async () => {
    const row = await one({ G: text('05.03.2019'), H: text('2020-12-31T23:59:59') })
    assert.equal(row.values.company.registeredOn, '2019-03-05')
    assert.equal(row.values.company.liquidatedOn, '2020-12-31')
    const iso = await one({ G: isoDate('2018-07-09T00:00:00.000') })
    assert.equal(iso.values.company.registeredOn, '2018-07-09')
  })
  it('неверная дата и число-не-серийное — registeredOn_invalid / liquidatedOn_invalid; пусто — null', async () => {
    const row = await one({ G: text('31.02.2020'), H: num('0') })
    assert.deepEqual(warns(row), ['registeredOn_invalid', 'liquidatedOn_invalid'])
    assert.deepEqual(row.errors, [], 'даты строку не пропускают')
    assert.equal(row.values.company.registeredOn, null)
    const empty = await one({ G: text(' ') })
    assert.equal(empty.values.company.registeredOn, null)
    assert.deepEqual(empty.errors, [])
  })
})

describe('деньги и числа', () => {
  it('327500 тыс. → «327500000»; 1250,40 ₽ → «1250.40»', async () => {
    const row = await one({ Z: num('327500'), AC: text('1250,40'), AA: num('1.5'), AE: text('2 000,5') })
    assert.equal(row.values.finance.balance, '327500000')
    assert.equal(row.values.enforcement.amount, '1250.40')
    assert.equal(row.values.finance.revenue, '1500')
    assert.equal(row.values.arbitration.defendant.amount, '2000500')
  })
  it('лексема <v> за пределами точного Number записывается без потерь; экспонента', async () => {
    const row = await one({ AC: num('123456789012345678.91'), T: num('1.5E-2'), Z: num('1.5E-2'), AG: num('9007199254740993') })
    assert.equal(row.values.enforcement.amount, '123456789012345678.91')
    assert.equal(row.values.company.authorizedCapital, '0.015', 'T — рубли, масштаб не применяется')
    assert.equal(row.values.finance.balance, '15')
    assert.equal(row.values.arbitration.plaintiff.amount, '9007199254740993000')
  })
  it('убыток со знаком, копейки, ноль и пусто различаются', async () => {
    const row = await one({ AB: num('-12'), Z: num('0'), AA: text(''), AC: num('0.05'), AE: text('-1 234,5') })
    assert.equal(row.values.finance.netProfit, '-12000')
    assert.equal(row.values.finance.balance, '0')
    assert.equal(row.values.finance.revenue, null)
    assert.equal(row.values.enforcement.amount, '0.05')
    assert.equal(row.values.arbitration.defendant.amount, '-1234500')
  })
  it('целые: численность, год, количества; дробное и отрицательное — ошибка поля', async () => {
    const row = await one({ L: num('120'), Y: num('2023'), AD: num('0'), AF: text('3'), AH: num('7.0') })
    assert.equal(row.values.company.staff, 120)
    assert.equal(row.values.finance.year, 2023)
    assert.equal(row.values.enforcement.count, 0)
    assert.equal(row.values.arbitration.defendant.count, 3)
    assert.equal(row.values.arbitration.plaintiff.count, 7)
    const bad = await one({ L: num('1.5'), Y: num('1899'), AD: num('-1'), AF: text('много') })
    assert.deepEqual(warns(bad), ['staff_invalid', 'financeYear_invalid', 'enforcementCount_invalid', 'defendantCount_invalid'])
    assert.deepEqual(bad.errors, [])
    const empty = await one({})
    assert.equal(empty.values.company.staff, null)
    assert.equal(empty.values.enforcement.count, null)
  })
  it('денежное поле: логическое значение, текст не по формату, «1,234.56» — замечания', async () => {
    const row = await one({ Z: bool(true), AA: text('1,234.56'), AB: text('сто руб'), AC: text('1e3') })
    assert.deepEqual(warns(row), ['balance_invalid', 'revenue_invalid', 'netProfit_invalid', 'enforcementAmount_invalid'])
    assert.deepEqual(row.errors, [])
  })
  it('суффиксы «руб.», «руб», «₽» принимаются во всех денежных столбцах', async () => {
    const row = await one({
      T: text('150 000 руб.'), Z: text('2 000,5 руб'), AA: text('10\u00a0₽'), AB: text('-12руб.'), AC: text('1 250,40 ₽'), AE: text('3 РУБ.'), AI: text('7 руб.'),
    })
    assert.deepEqual(row.warnings, [])
    assert.equal(row.values.company.authorizedCapital, '150000')
    assert.equal(row.values.finance.balance, '2000500')
    assert.equal(row.values.finance.revenue, '10000')
    assert.equal(row.values.finance.netProfit, '-12000')
    assert.equal(row.values.enforcement.amount, '1250.40')
    assert.equal(row.values.arbitration.defendant.amount, '3000')
    assert.equal(row.details.supplierContracts.amountRub, 7000)
    assert.deepEqual(warns(await one({ AD: text('3 руб.') })), ['enforcementCount_invalid'], 'у количеств суффикса нет')
  })
})

describe('текст, отметки, формулы и ошибки ячеек', () => {
  it('текст: общие и встроенные строки, форматированный текст, переносы, _x000D_', async () => {
    const row = await one({
      A: rich('Ромашка ', { text: 'и К°' }), E: richInline('  Полное ', 'имя  '), I: inline('Строительство\r\nзданий'),
      K: str(' Малое '), BE: text('Строка 1\r\nСтрока 2_x000D_\n\nСтрока 4  '),
    })
    assert.equal(row.name, 'Ромашка и К°')
    assert.equal(row.fullName, 'Полное имя')
    assert.equal(row.values.company.okvedName, 'Строительство\nзданий')
    assert.equal(row.values.company.smeCategory, 'Малое')
    assert.equal(row.values.company.otherInfo, 'Строка 1\nСтрока 2\n\nСтрока 4')
  })
  it('код ОКВЭД: текст сохраняется, число — ошибка (нули теряются)', async () => {
    const ok = await one({ J: text('43.20') })
    assert.equal(ok.values.company.okvedCode, '43.20')
    const bad = await one({ J: num('43.2') })
    assert.deepEqual(bad.warnings, [{ code: 'okvedCode_invalid', field: 'okvedCode', column: 'J' }])
    assert.deepEqual(bad.errors, [])
    const name = await one({ K: num('1') })
    assert.equal(name.values.company.smeCategory, '1', 'число в обычном текстовом поле — его лексема')
  })
  it('пустое «Автоматическая проверка» → []; отметки по строкам; тон — только точное совпадение', async () => {
    const empty = await one({ BD: text('') })
    assert.deepEqual(empty.values.checks, [])
    const none = await one({})
    assert.deepEqual(none.values.checks, [])
    const row = await one({ BD: text('Активность в течение года\r\n\r\n  активность  в течение  ГОДА \nАктивность в течение года (2023)\nПрочая отметка') })
    assert.deepEqual(row.values.checks, [
      { text: 'Активность в течение года', tone: 'positive' },
      { text: 'активность  в течение  ГОДА', tone: 'positive' },
      { text: 'Активность в течение года (2023)', tone: 'neutral' },
      { text: 'Прочая отметка', tone: 'neutral' },
    ])
  })
  it('формула в импортируемом поле — formula_cell (кэш не используется); в неимпортируемом — не мешает', async () => {
    const row = await one({ Z: formula('SUM(A1:A2)', '555'), BD: formula('"x"', 'x', 'str') })
    assert.deepEqual(row.warnings, [
      { code: 'formula_cell', field: 'balance', column: 'Z' },
      { code: 'formula_cell', field: 'checks', column: 'BD' },
    ])
    assert.deepEqual(row.errors, [])
    assert.equal(row.values.finance.balance, null)
    assert.deepEqual(row.values.checks, [])
    const harmless = await one({ BH: formula('1+1', '2'), BI: errCell() })
    assert.deepEqual([harmless.errors, harmless.warnings], [[], []])
  })
  it('ошибка Excel (t="e") — cell_error', async () => {
    const row = await one({ AA: errCell('#DIV/0!'), L: errCell('#N/A') })
    assert.deepEqual(warns(row), ['cell_error', 'cell_error'])
    assert.deepEqual(row.warnings.map((e) => e.field), ['staff', 'revenue'])
  })
  it('фонетическая подпись (rPh) в общей строке не попадает в текст', async () => {
    const sst = '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<si><t>ИНН</t></si><si><t>Статус</t></si><si><t>Автоматическая проверка</t></si>'
      + `<si><t>${INN_A}</t></si><si><r><t>Дей</t></r><rPh sb="0" eb="1"><t>ПОДПИСЬ</t></rPh><r><t>ствует</t></r></si></sst>`
    const withPhonetic = buildXlsx({
      sheets: [{ name: 'Список организаций', rows: [[text('ИНН'), text('Статус'), text('Автоматическая проверка')], [text(INN_A), text('Действует')]] }],
      overrides: { 'xl/sharedStrings.xml': { data: sst } },
    })
    const res = await parseFocusWorkbook(withPhonetic)
    assert.equal(res.rows[0].values.company.status, 'Действует')
  })
  it('ссылка на несуществующую общую строку — xml_invalid', async () => {
    const book = buildXlsx({
      sheets: [{ name: 'Список организаций', rows: [[text('ИНН'), text('Статус'), text('Автоматическая проверка')], [text(INN_A)]] }],
      overrides: { 'xl/sharedStrings.xml': { data: '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>ИНН</t></si><si><t>Статус</t></si><si><t>Автоматическая проверка</t></si></sst>' } },
    })
    const res = await parseFocusWorkbook(book)
    assert.equal(res.code, 'xml_invalid')
  })
  it('очень длинное значение не раздувает память: ошибка поля, файл принимается', async () => {
    const res = await parseFocusWorkbook(focusBook([{ B: text(INN_A), F: text('x'.repeat(5000)), I: text('Нормально') }]), { limits: { cellChars: 1000 } })
    assert.equal(res.ok, true)
    assert.deepEqual(warns(res.rows[0]), ['status_invalid'])
    assert.equal(res.rows[0].values.company.okvedName, 'Нормально')
  })
})

describe('значения, которые нельзя читать (раунд исправлений по судейству)', () => {
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  // Лист вручную: заголовки в строке 1 (встроенные строки), данные — произвольные <c>.
  const sheetXml = (headers, cellsXml) => `<worksheet xmlns="${NS}"><sheetData><row r="1">${headers.map((h, i) => `<c r="${'ABCDEFGH'[i]}1" t="inlineStr"><is><t>${h}</t></is></c>`).join('')}</row><row r="2">${cellsXml}</row></sheetData></worksheet>`
  const manual = (headers, cellsXml, extra = {}) => buildXlsx({ sheets: [{ name: 'Список организаций', rows: [] }], overrides: { 'xl/worksheets/sheet1.xml': { data: sheetXml(headers, cellsXml) }, ...extra } })

  it('ИНН из одних невидимых знаков (\\u200b, \\u2060, пробелы) — inn_missing, а не строка без ошибок', async () => {
    for (const hidden of ['\u200b', '\u2060', '\u200b \u00a0', '\ufeff\u200d', '\u202e']) {
      const row = await one({ B: text(hidden), Z: num('10') })
      assert.equal(row.inn, null, JSON.stringify(hidden))
      assert.deepEqual(row.errors, [{ code: 'inn_missing', field: 'inn', column: 'B' }], JSON.stringify(hidden))
    }
    const empty = await one({ B: inline('\u200b'), A: text('\u2060') })
    assert.deepEqual(codes(empty), ['inn_missing'])
    assert.equal(empty.name, null, 'и обычные поля из невидимых знаков — пусто')
  })
  it('строка из одних невидимых знаков — пустая и пропускается; невидимые знаки внутри ИНН убираются', async () => {
    const res = await parseRows([{ B: text('\u200b'), A: text('\u2060'), BD: text('\u200b\n \u2060') }, { B: text(`${INN_A.slice(0, 4)}\u200b${INN_A.slice(4)}\u2060`) }])
    assert.deepEqual(res.rows.map((r) => r.row), [3])
    assert.equal(res.rows[0].inn, INN_A)
    assert.equal(res.stats.blankRows, 1)
    const checks = await one({ BD: text('Первая\n\u200b\n\u2060 \nВторая') })
    assert.deepEqual(checks.values.checks.map((c) => c.text), ['Первая', 'Вторая'])
  })
  it('одиночные суррогаты из _xHHHH_ — ошибка поля (иначе jsonb отклонил бы весь пакет), пара суррогатов допустима', async () => {
    const row = await one({ F: text('Действует_xD800_'), BE: inline('Текст _xDC00_ конец'), BD: text('Отметка_xD83D_\nХорошая'), I: text('_xD83D__xDE00_ пара') })
    assert.deepEqual(warns(row), ['status_invalid', 'checks_invalid', 'otherInfo_invalid'])
    assert.equal(row.values.company.status, null)
    assert.equal(row.values.company.okvedName, '😀 пара')
    assert.deepEqual(row.values.checks, [])
    for (const value of JSON.stringify(row).match(/\\ud[89a-f][0-9a-f]{2}/gi) ?? []) assert.fail(`одиночный суррогат в результате: ${value}`)
    assert.ok(JSON.stringify(row).isWellFormed())
    const withinInn = await one({ B: text('_xD800_') })
    assert.deepEqual(codes(withinInn), ['inn_invalid'])
    assert.equal(withinInn.innRaw, null)
  })
  it('NUL и другие управляющие знаки из _x0000_ в тексте убираются', async () => {
    const row = await one({ F: text('Дей_x0000_ствует'), B: text(`${INN_A}_x0000_`) })
    assert.equal(row.values.company.status, 'Действует')
    assert.equal(row.inn, INN_A)
    assert.doesNotMatch(row.innRaw, /\u0000/)
  })
  it('неизвестный тип ячейки (t) не читается как число', async () => {
    const headers = ['ИНН', 'Статус', 'Автоматическая проверка', 'Выручка, тыс. руб', 'Баланс, тыс. руб']
    const book = manual(headers, `<c r="A2" t="inlineStr"><is><t>${INN_A}</t></is></c><c r="B2" t="zzz"><v>Да</v></c><c r="D2" t="zzz"><v>12</v></c><c r="E2" t="n"><v>7</v></c>`)
    const res = await parseFocusWorkbook(book)
    assert.equal(res.ok, true)
    assert.deepEqual(res.rows[0].warnings, [
      { code: 'status_invalid', field: 'status', column: 'B' },
      { code: 'revenue_invalid', field: 'revenue', column: 'D' },
    ])
    assert.equal(res.rows[0].values.finance.balance, '7000')
  })
  it('в числовой ячейке не число (t="n" и без t) — ошибка поля; пустое значение неизвестного типа — пусто', async () => {
    const headers = ['ИНН', 'Статус', 'Автоматическая проверка', 'Выручка, тыс. руб', 'Баланс, тыс. руб', 'Код ОКВЭД']
    const book = manual(headers, `<c r="A2" t="inlineStr"><is><t>${INN_A}</t></is></c><c r="B2"><v>NaN</v></c><c r="D2" t="n"><v>12abc</v></c><c r="E2" t="zzz"/><c r="F2" t="zzz"><v> </v></c>`)
    const res = await parseFocusWorkbook(book)
    assert.deepEqual(warns(res.rows[0]), ['status_invalid', 'revenue_invalid'])
  })
  it('numFmt из <dxfs> не перекрывает формат ячейки: ведущие нули — только из <numFmts>', async () => {
    const lost = String(Number(INN_LEADING_ZERO))
    const stylesOf = (numFmts, dxfs) => `<?xml version="1.0"?><styleSheet xmlns="${NS}">${numFmts}<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>${dxfs}</styleSheet>`
    const dxf = (code) => `<dxfs count="1"><dxf><numFmt numFmtId="164" formatCode="${code}"/></dxf></dxfs>`
    const headers = ['ИНН', 'Статус', 'Автоматическая проверка', 'КПП']
    const cells = `<c r="A2" s="1"><v>${lost}</v></c><c r="D2" s="1"><v>77010100</v></c>`
    // В <numFmts> нули, в <dxfs> тот же id — «General»: формат ячейки не отменяется.
    const ok = await parseFocusWorkbook(manual(headers, cells, { 'xl/styles.xml': { data: stylesOf('<numFmts count="1"><numFmt numFmtId="164" formatCode="0000000000"/></numFmts>', dxf('General')) } }))
    assert.equal(ok.rows[0].inn, INN_LEADING_ZERO)
    // В <numFmts> формата с нулями нет, в <dxfs> есть — нули не выдумываются.
    const fake = await parseFocusWorkbook(manual(headers, cells, { 'xl/styles.xml': { data: stylesOf('<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>', dxf('0000000000')) } }))
    assert.deepEqual(codes(fake.rows[0]), ['inn_digits_lost', 'kpp_digits_lost'])
    // Повтор id в <numFmts> — первый.
    const dup = await parseFocusWorkbook(manual(headers, cells, { 'xl/styles.xml': { data: stylesOf('<numFmts count="2"><numFmt numFmtId="164" formatCode="General"/><numFmt numFmtId="164" formatCode="0000000000"/></numFmts>', '') } }))
    assert.deepEqual(codes(dup.rows[0]), ['inn_digits_lost', 'kpp_digits_lost'])
  })
  it('дробь денег ограничена: «1E-999» и очень длинные дроби — ошибка поля, а не строка из тысячи знаков', async () => {
    const row = await one({ AC: num('1E-999'), Z: num('0.' + '0'.repeat(5000) + '1'), AA: num('1234.56789000000001'), AB: num('0.300000000000000044') })
    assert.deepEqual(warns(row), ['balance_invalid', 'revenue_invalid', 'netProfit_invalid', 'enforcementAmount_invalid'])
    assert.equal(row.values.enforcement.amount, null)
    // В пределах — принимается: 6 знаков после перевода в рубли и копейки.
    const ok = await one({ AC: num('0.123456'), Z: num('0.001234567'), AA: text('1,2345678'), AB: num('1E-3'), AE: num('5E-9'), AG: num('5E-10') })
    assert.equal(ok.values.enforcement.amount, '0.123456')
    assert.equal(ok.values.finance.balance, '1.234567')
    assert.equal(ok.values.finance.revenue, '1234.5678')
    assert.equal(ok.values.finance.netProfit, '1')
    assert.equal(ok.values.arbitration.defendant.amount, '0.000005', 'ровно 6 знаков — предел включительно')
    assert.deepEqual(warns(ok), ['plaintiffAmount_invalid'], '7 знаков — за пределом')
  })
  it('шум двойной точности в числовых ячейках: округление до 15 значащих цифр; в текстовых — строго', async () => {
    const row = await one({ Z: num('1234.5678900000001'), AC: num('0.30000000000000004'), AA: num('1234.5600000000002'), AB: num('-0.30000000000000004') })
    assert.deepEqual([row.errors, row.warnings], [[], []])
    assert.equal(row.values.finance.balance, '1234567.89')
    assert.equal(row.values.enforcement.amount, '0.3')
    assert.equal(row.values.finance.revenue, '1234560')
    assert.equal(row.values.finance.netProfit, '-300')
    const strict = await one({ AC: text('0.30000000000000004'), Z: num('0.300000000000000044') })
    assert.deepEqual(warns(strict), ['balance_invalid', 'enforcementAmount_invalid'])
    const exact = await one({ AG: num('9007199254740993'), AC: num('123456789012345678.91') })
    assert.equal(exact.values.arbitration.plaintiff.amount, '9007199254740993000')
    assert.equal(exact.values.enforcement.amount, '123456789012345678.91')
  })
  it('innRaw режется по кодовым точкам и остаётся корректной строкой (суррогатная пара не рвётся)', async () => {
    const cases = ['7'.repeat(63) + '😀', '7'.repeat(63) + '😀😀', '😀'.repeat(100), '7'.repeat(70)]
    for (const value of cases) {
      const row = await one({ B: text(value) })
      assert.equal(row.inn, null)
      assert.ok(row.innRaw.isWellFormed(), JSON.stringify(row.innRaw.slice(-4)))
      assert.ok([...row.innRaw].length <= 64)
      assert.equal(row.innRaw, [...value].slice(0, 64).join(''))
      assert.ok(JSON.stringify(row).isWellFormed())
    }
    assert.deepEqual(codes(await one({ B: text('7'.repeat(63) + '😀') })), ['inn_invalid'])
  })
})

describe('строки', () => {
  it('пустые строки пропускаются и не считаются; номера строк — файловые', async () => {
    const res = await parseRows([
      {}, { B: text(INN_A), F: text('Да') }, { B: text('   '), A: text('') }, [], { row: 9, cells: { B: text(INN_B) } },
    ])
    assert.deepEqual(res.rows.map((r) => r.row), [3, 9])
    assert.equal(res.stats.blankRows, 3)
    assert.equal(res.stats.sheetRows, 6)
    assert.equal(res.rows[1].inn, INN_B)
  })
  it('строка со значением только в неимпортируемом столбце — пустая', async () => {
    const res = await parseRows([{ BH: text('приписка') }, { B: text(INN_A) }])
    assert.deepEqual(res.rows.map((r) => r.row), [3])
  })
  it('строки с ошибками остаются в результате с кодами; чистые — с пустым errors', async () => {
    const res = await parseRows([{ B: text(INN_A) }, { B: text('1') }, { B: text(INN_B), Z: text('?') }])
    assert.deepEqual(res.rows.map((r) => r.errors.length), [0, 1, 0])
    assert.deepEqual(res.rows.map((r) => r.warnings.length), [0, 0, 1])
  })
  it('повтор номера строки и столбцов — xml_invalid', async () => {
    const dupRow = buildXlsx({ sheets: [{ name: 'Список организаций', rows: [headerRow(), { row: 1, cells: { B: text(INN_A) } }] }] })
    assert.equal((await parseFocusWorkbook(dupRow)).code, 'xml_invalid')
    const sheet = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="B1" t="inlineStr"><is><t>ИНН</t></is></c><c r="A1" t="inlineStr"><is><t>Статус</t></is></c></row></sheetData></worksheet>'
    const unordered = buildXlsx({ sheets: [{ name: 'Список организаций', rows: [] }], overrides: { 'xl/worksheets/sheet1.xml': { data: sheet } } })
    assert.equal((await parseFocusWorkbook(unordered)).code, 'xml_invalid')
  })
  it('крупный лист читается потоком: 20 000 строк', async () => {
    const rows = []
    for (let i = 0; i < 20_000; i++) rows.push({ B: text(INN_A), A: text(`Организация ${i}`), Z: num(String(i)), BD: text('Активность в течение года\nОтметка') })
    const res = await parseRows(rows)
    assert.equal(res.rows.length, 20_000)
    assert.equal(res.rows[19_999].name, 'Организация 19999')
    assert.equal(res.rows[19_999].values.finance.balance, '19999000')
    assert.equal(res.stats.sheetRows, 20_001)
  })
})

describe('книга, записанная установленным xlsx (SheetJS)', () => {
  const write = (bookSST) => {
    const headerCells = Object.entries(headerRow({}, { filler: false })).map(([letter, cell]) => [letter, cell.v])
    const sheet = {}
    for (const [letter, title] of headerCells) sheet[`${letter}1`] = { t: 's', v: title }
    const put = (ref, cell) => { sheet[ref] = cell }
    put('B2', { t: 's', v: INN_LEADING_ZERO })
    put('A2', { t: 's', v: 'ООО «Ромашка»' })
    put('F2', { t: 's', v: 'Действует' })
    put('C2', { t: 'n', v: 77010100, z: '000000000' })
    put('G2', { t: 'n', v: 44197, z: 'dd.mm.yyyy' })
    put('Z2', { t: 'n', v: 327500 })
    put('AB2', { t: 'n', v: -12.5 })
    put('AC2', { t: 'n', v: 1250.4 })
    put('BD2', { t: 's', v: 'Активность в течение года\nЕщё отметка' })
    put('B3', { t: 'n', v: Number(INN_B), z: '0000000000' })
    put('F3', { t: 's', v: 'Ликвидирована' })
    sheet['!ref'] = 'A1:BE3'
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Список организаций')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', bookSST })
  }
  for (const bookSST of [true, false]) {
    it(`читается (общие строки: ${bookSST ? 'да' : 'нет'})`, async () => {
      const res = await parseFocusWorkbook(write(bookSST))
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.equal(res.rows.length, 2)
      const [a, b] = res.rows
      assert.equal(a.inn, INN_LEADING_ZERO)
      assert.equal(a.name, 'ООО «Ромашка»')
      assert.equal(a.kpp, '077010100', 'нули — из формата ячейки, записанного писателем')
      assert.equal(a.values.company.registeredOn, '2021-01-01')
      assert.equal(a.values.finance.balance, '327500000')
      assert.equal(a.values.finance.netProfit, '-12500')
      assert.equal(a.values.enforcement.amount, '1250.4')
      assert.deepEqual(a.values.checks.map((c) => c.tone), ['positive', 'neutral'])
      assert.deepEqual(a.errors, [])
      assert.equal(b.inn, INN_B)
      assert.equal(b.values.company.status, 'Ликвидирована')
    })
  }
})

describe('вид выгрузки: реестр или детальная выгрузка одной компании', () => {
  const registry = () => focusBook([{ B: text(INN_A), F: text('Действует') }])
  const summaryOnly = (rows) => buildXlsx({ sheets: [{ name: 'Сводка и история', rows }] })
  const summaryRows = [[text('Наименование поля'), text('Значение')], [text('ИНН'), text(COMPANY_INN)]]

  it('результат реестра — kind: registry', async () => {
    const res = await parseFocusWorkbook(registry())
    assert.equal(res.ok, true)
    assert.equal(res.kind, 'registry')
  })
  it('есть «Список организаций» — реестр, даже если рядом лист «Сводка и история»', async () => {
    const both = buildXlsx({ sheets: [
      { name: 'Сводка и история', rows: summaryRows },
      { name: 'Список организаций', rows: [headerRow(), { B: text(INN_A), F: text('Действует') }] },
    ] })
    const res = await parseFocusWorkbook(both)
    assert.equal(res.ok, true)
    assert.equal(res.kind, 'registry')
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].inn, INN_A)
  })
  it('нет «Списка организаций», есть «Сводка и история» — детальная выгрузка с одной строкой', async () => {
    const res = await parseFocusWorkbook(summaryOnly(summaryRows))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.kind, 'company')
    assert.equal(res.sheet, 'Сводка и история')
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].inn, COMPANY_INN)
    assert.equal(res.rows[0].details.version, 2)
  })
  it('название листа «Сводка и история» — без учёта регистра и лишних пробелов', async () => {
    const res = await parseFocusWorkbook(buildXlsx({ sheets: [{ name: '  СВОДКА  и  история ', rows: summaryRows }] }))
    assert.equal(res.ok, true)
    assert.equal(res.kind, 'company')
  })
  it('ни одного из двух листов — sheet_missing, текст называет оба вида выгрузки', async () => {
    const res = await parseFocusWorkbook(buildXlsx({ sheets: [{ name: 'Лист1', rows: [['x']] }] }))
    assert.equal(res.code, 'sheet_missing')
    assert.match(res.detail, /«Список организаций»/)
    assert.match(res.detail, /«Сводка и история»/)
    assert.match(res.detail, /Мои контрагенты/)
    assert.match(res.detail, /карточка компании/)
  })
  it('несколько листов «Сводка и история» — sheet_ambiguous; сводка без ИНН — company_inn_missing', async () => {
    const two = buildXlsx({ sheets: [{ name: 'Сводка и история', rows: summaryRows }, { name: 'сводка и история', rows: summaryRows }] })
    assert.equal((await parseFocusWorkbook(two)).code, 'sheet_ambiguous')
    assert.equal((await parseFocusWorkbook(summaryOnly([[text('Наименование поля')]]))).code, 'company_inn_missing')
  })
  it('дата отчёта передаётся разбору детальной выгрузки (окно арбитража); реестру она не нужна', async () => {
    const buf = focusCompanyBook()
    const a = await parseFocusWorkbook(buf, { reportDate: '2026-12-22' })
    const b = await parseFocusWorkbook(buf, { reportDate: '2024-12-01' })
    assert.deepEqual(a.rows[0].values.arbitration.defendant, { count: 2, amount: '2800000.5' })
    assert.deepEqual(b.rows[0].values.arbitration.defendant, { count: 1, amount: '70000' })
    assert.deepEqual(await parseFocusWorkbook(registry(), { reportDate: '2026-12-22' }), await parseFocusWorkbook(registry()))
  })

  // Книга, записанная установленным xlsx: названия листов с «–», даты — числа Excel, объединённые ячейки, без общих строк.
  for (const bookSST of [true, false]) {
    it(`детальная выгрузка, записанная SheetJS (общие строки: ${bookSST ? 'да' : 'нет'})`, async () => {
      const aoa = [
        ['Наименование поля', 'Значение', 'Дата внесения сведений'],
        [],
        ['Краткое наименование', 'ООО «Ромашка»', serial('2019-06-15')],
        ['ИНН', COMPANY_INN],
        ['Дата регистрации', '15 июня 2019'],
        ['Генеральный директор', 'Иванов Иван Иванович, ИНН 990000100102', serial('2019-06-15')],
        [],
        ['Телефоны', '+7 000 000-00-01'],
        [null, '+7 000 000-00-02'],
      ]
      const summary = XLSX.utils.aoa_to_sheet(aoa)
      summary['!merges'] = [{ s: { r: 7, c: 0 }, e: { r: 8, c: 0 } }]
      const arb = XLSX.utils.aoa_to_sheet([['Дата', 'Номер', 'Категория', 'Начальная сумма иска', 'Статус'], [serial('2026-06-10'), 'А99-1/2026', 'Категория', 123456.78, 'Статус']])
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, summary, 'Сводка и история')
      XLSX.utils.book_append_sheet(wb, arb, 'Арбитраж – ответчик')
      const res = await parseFocusWorkbook(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', bookSST }), { reportDate: '2026-12-22' })
      assert.equal(res.ok, true, JSON.stringify(res))
      const row = res.rows[0]
      assert.equal(row.inn, COMPANY_INN)
      assert.equal(row.name, 'ООО «Ромашка»')
      assert.equal(row.values.company.registeredOn, '2019-06-15')
      assert.deepEqual(row.details.heads, [{
        position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: '990000100102', ogrn: null, sharePercent: null, amountRub: null,
        since: '2019-06-15', firstRecordAt: null, note: null,
      }])
      assert.deepEqual(row.details.contacts.phones, ['+7 000 000-00-01', '+7 000 000-00-02'])
      assert.equal(row.details.arbitration.defendant[0].date, '2026-06-10')
      assert.deepEqual(row.values.arbitration.defendant, { count: 1, amount: '123456.78' })
      assert.deepEqual(row.values.arbitration.plaintiff, { count: null, amount: null })
    })
  }
})

describe('реестр: сведения строки (row.details), столбцы M–BG', () => {
  const relations = async (value) => (await one({ M: text(value) })).details.heads
  const item = (name, rest = {}) => ({ group: null, name, inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null, note: null, ...rest })

  it('связи: группы, несколько блоков, доля, сумма, дата и «первая запись»; неразрывные пробелы', async () => {
    const list = await relations([
      'Действующие:', '',
      `Иванов Иван Иванович, ИНН ${COMPANY_INN}`,
      '~99,9%, 10\u00a0000\u00a0руб., 01.02.2020 (первая запись 03.04.2018)', '',
      `ООО «Лютик, Ландыш», ИНН ${INN_A}, ОГРН ${OGRN_A}`,
      '05.06.2021', '',
      'Бывшие:', '',
      `Петров Пётр, ИНН: ${INN_IP}`,
      '12 500,50 руб.',
    ].join('\n'))
    assert.deepEqual(list, [
      item('Иванов Иван Иванович', { group: 'Действующие', inn: COMPANY_INN, sharePercent: 99.9, amountRub: 10000, since: '2020-02-01', firstRecordAt: '2018-04-03' }),
      item('ООО «Лютик, Ландыш»', { group: 'Действующие', inn: INN_A, ogrn: OGRN_A, since: '2021-06-05' }),
      item('Петров Пётр', { group: 'Бывшие', inn: INN_IP, amountRub: 12500.5 }),
    ])
  })

  it('связи: любая часть строки сведений может отсутствовать; нераспознанное — в note, ничего не теряется', async () => {
    assert.deepEqual(await relations(`А, ИНН ${INN_A}\n50%`), [item('А', { inn: INN_A, sharePercent: 50 })])
    assert.deepEqual(await relations(`А, ИНН ${INN_A}\n(первая запись 03.04.2018)`), [item('А', { inn: INN_A, firstRecordAt: '2018-04-03' })])
    assert.deepEqual(await relations(`А, ИНН ${INN_A}, ~5%, неизвестно что\nЕщё строка\n150%\n31.02.2020`), [
      item('А', { inn: INN_A, sharePercent: 5, note: 'неизвестно что\nЕщё строка\n150%\n31.02.2020' }),
    ])
    assert.deepEqual(await relations(`А, ИНН ${INN_A}\n50%, 60%`), [item('А', { inn: INN_A, sharePercent: 50, note: '60%' })], 'второе значение того же вида не затирает первое')
  })

  it('связи: блок без структуры и название без ИНН — по записи на строку, name целиком; два участника без пустой строки; заголовок без участников не теряется', async () => {
    assert.deepEqual(await relations('Еще 5 юрлиц'), [item('Еще 5 юрлиц')])
    assert.deepEqual(await relations('Иностранная компания\nрегистрация неизвестна'), [item('Иностранная компания'), item('регистрация неизвестна')])
    assert.deepEqual(await relations('Foreign Ltd\n25%'), [item('Foreign Ltd', { sharePercent: 25 })])
    assert.deepEqual(await relations(`А, ИНН ${INN_A}\n10%\nБ, ИНН ${INN_B}\n20%`), [item('А', { inn: INN_A, sharePercent: 10 }), item('Б', { inn: INN_B, sharePercent: 20 })])
    assert.deepEqual(await relations('Пустая группа:'), [item('Пустая группа:')])
    assert.deepEqual(await relations('Первая:\n\nВторая:\n\nНазвание'), [item('Первая:'), item('Название', { group: 'Вторая' })])
  })

  it('связи — до 500 элементов на список, исходная длина — в truncated', async () => {
    const res = await parseFocusWorkbook(focusBook([{ B: text(INN_A), S: text(Array.from({ length: 7 }, (_, i) => `Фирма ${i}`).join('\n\n')) }]), { detailsLimits: { relations: 3 } })
    assert.deepEqual(res.rows[0].details.foundedCompanies.map((c) => c.name), ['Фирма 0', 'Фирма 1', 'Фирма 2'])
    assert.deepEqual(res.rows[0].details.truncated, { foundedCompanies: 7 })
    assert.equal(DETAILS_LIMITS.relations, 500)
  })

  it('адрес и бывшие адреса: даты отделяются, адрес без дат — как есть', async () => {
    const { details } = await one({
      W: text('101000, г Москва, ул Вымышленная, д 1\n01.02.2020 (первая запись 03.04.2018)'),
      X: text('г Тверь, д 2, 05.06.2015\n\nг Тула, д 3, 07.08.2012 (первая запись 09.10.2011)\nг Орел, д 4'),
    })
    assert.deepEqual(details.address, { address: '101000, г Москва, ул Вымышленная, д 1', since: '2020-02-01', firstRecordAt: '2018-04-03' })
    assert.deepEqual(details.formerAddresses, [
      { address: 'г Тверь, д 2', since: '2015-06-05', firstRecordAt: null },
      { address: 'г Тула, д 3', since: '2012-08-07', firstRecordAt: '2011-10-09' },
      { address: 'г Орел, д 4', since: null, firstRecordAt: null },
    ])
  })

  it('пустая ячейка существующего столбца — null / []; нет столбца — нет ключа', async () => {
    const empty = await one({})
    assert.equal(empty.details.address, null)
    assert.equal(empty.details.notes, null)
    assert.equal(empty.details.okpo, null)
    for (const key of ['heads', 'sites', 'phones', 'formerAddresses', 'lists']) assert.deepEqual(empty.details[key], [], key)
    assert.deepEqual(empty.details.supplierContracts, { amountRub: null, count: null })
    assert.deepEqual(empty.details.enforcement, { count: null, amount: null })
    assert.deepEqual([empty.details.warnings, empty.details.truncated], [[], {}])
    assert.ok(!('version' in empty.details) && !('reportDate' in empty.details))

    const headers = { M: null, W: null, AC: null, AD: null, AI: null, AJ: null, AL: null, BE: null, BF: null }
    const res = await parseRows([{ B: text(INN_A) }], { headers })
    const { details } = res.rows[0]
    for (const key of ['heads', 'address', 'enforcement', 'supplierContracts', 'otherInfo', 'notes']) assert.ok(!(key in details), key)
    assert.deepEqual(details.supplierPurchases, { amountRub: null, count: null }, 'есть один столбец пары — ключ есть')
    const one1 = await parseRows([{ B: text(INN_A), AD: num('2') }], { headers: { AC: null } })
    assert.deepEqual(one1.rows[0].details.enforcement, { count: 2, amount: null })
  })

  it('госзакупки: тыс. руб → рубли числом; оба написания «госзакупок» и «госзакупкок»', async () => {
    const row = await one({ AI: num('1.5'), AJ: num('3'), AK: num('2'), AL: num('4'), AP: num('5') })
    assert.deepEqual(row.details.supplierContracts, { amountRub: 1500, count: 3 })
    assert.deepEqual(row.details.supplierPurchases, { amountRub: 2000, count: 4 })
    assert.deepEqual(row.details.customerPurchases, { amountRub: null, count: 5 })
    const correct = await parseRows([{ B: text(INN_A), AL: num('4'), AP: num('5') }], {
      headers: { AL: 'Участник госзакупок, за 12 мес, кол-во', AP: 'Заказчик госзакупок, за 12 мес, кол-во' },
    })
    assert.equal(correct.rows[0].details.supplierPurchases.count, 4)
    assert.equal(correct.rows[0].details.customerPurchases.count, 5)
  })

  it('коды: ведущие нули — из текста или из формата ячейки с нулями', async () => {
    const { details } = await one({ AQ: text('00012345'), AR: num('12345', STYLE.zeros10), AV: num('45000000000'), BA: text('ИФНС № 1') })
    assert.equal(details.okpo, '00012345')
    assert.equal(details.sfr, '0000012345')
    assert.equal(details.okato, '45000000000')
    assert.equal(details.taxOffice, 'ИФНС № 1')
  })

  it('ошибка прочего столбца — замечание без значения ячейки, строка не пропускается; ИНН, КПП, ОГРН — пропуск', async () => {
    const secret = 'СЕКРЕТ-ЯЧЕЙКИ'
    const row = await one({ Z: text(secret), AI: text(secret), M: formula('1+1', '2'), W: errCell(), T: text('150 000 руб.') })
    assert.deepEqual(row.errors, [])
    assert.deepEqual(row.warnings, [
      { code: 'formula_cell', field: 'heads', column: 'M' },
      { code: 'cell_error', field: 'address', column: 'W' },
      { code: 'balance_invalid', field: 'balance', column: 'Z' },
      { code: 'supplierContractsAmount_invalid', field: 'supplierContractsAmount', column: 'AI' },
    ])
    assert.deepEqual(row.details.heads, [])
    assert.equal(row.details.address, null)
    assert.equal(row.details.supplierContracts.amountRub, null)
    assert.equal(row.values.company.authorizedCapital, '150000')
    assert.deepEqual(row.details.warnings, [
      'Столбец «Руководители»: значение не распознано',
      'Столбец «Адрес»: значение не распознано',
      'Столбец «Баланс, тыс. руб»: значение не распознано',
      'Столбец «Участник госконтрактов, за 12 мес, тыс. руб»: значение не распознано',
    ])
    assert.ok(!JSON.stringify(row.details).includes(secret))
    for (const cells of [{ B: formula('1', INN_A) }, { C: errCell() }, { D: text('1') }]) {
      const bad = await one(cells)
      assert.equal(bad.errors.length, 1, JSON.stringify(cells))
      assert.deepEqual([bad.warnings, bad.details.warnings], [[], []])
    }
  })

  it('неизвестные заголовки — в unknownColumns (только названия): без повторов, не более 50, каждый до 100 знаков', async () => {
    assert.deepEqual((await parseRows([{ B: text(INN_A) }], { filler: false })).unknownColumns, [])
    const headers = { BH: 'Новый\nстолбец', BI: 'Новый столбец', BJ: 'я'.repeat(300), BK: '  ' }
    const res = await parseRows([{ B: text(INN_A), BH: text('значение') }], { headers, filler: false })
    assert.deepEqual(res.unknownColumns, ['Новый столбец', 'я'.repeat(100)])
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`C${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`, `Лишний ${i}`]))
    assert.equal((await parseRows([{ B: text(INN_A) }], { headers: many, filler: false })).unknownColumns.length, 50)
  })

  it('длинный текст (заметки, «Другая информация») — до 32 767 знаков, обычные строки — до 1000', async () => {
    const long = 'ы'.repeat(40_000)
    const { details, values } = await one({ BF: text(`первая\n${long}`), BE: text(long), BA: text(long), U: text(`${long}\nкоротко`) })
    assert.equal(details.notes.length, 32_767)
    assert.ok(details.notes.startsWith('первая\n'))
    assert.equal(details.otherInfo.length, 32_767)
    assert.equal(values.company.otherInfo.length, 40_000, 'стандартный блок не меняется')
    assert.equal(details.taxOffice.length, 1000)
    assert.deepEqual(details.sites.map((x) => x.length), [1000, 7])
    assert.equal(details.truncated.strings, 4)
  })

  it('часть реестра ≤ 500 000 байт: укорачивается самый объёмный список, строка остаётся', async () => {
    const many = (label, n) => text(Array.from({ length: n }, (_, i) => `${label} ${i} ${'ю'.repeat(400)}`).join('\n\n'))
    // Ячейка Excel — не больше 32 767 знаков: по 70 элементов по ~410 знаков в семи столбцах.
    const row = await one({
      M: many('Руководитель', 70), N: many('Бывший', 70), O: many('Акционер', 70), P: many('Участник', 70), Q: many('Прежний', 70),
      R: many('Доля', 60), S: many('Юрлицо', 50), BF: text('ы'.repeat(30_000)),
    })
    assert.ok(jsonbTextBytes(row.details) + 40 <= 500_000, String(jsonbTextBytes(row.details)))
    assert.ok(jsonbTextBytes(row.details) > 480_000, 'убрано не больше необходимого')
    assert.equal(row.details.notes.length, 30_000)
    for (const [key, total] of [['heads', 70], ['shares', 60], ['foundedCompanies', 50]]) {
      assert.equal(row.details.truncated[key] ?? row.details[key].length, total, key)
    }
    assert.equal(row.details.truncated.heads, 70, 'укорачиваются самые объёмные списки, и исходная длина записана')
    assert.ok(!('foundedCompanies' in row.details.truncated), 'короткий список не трогается')
  })

  it('полнота: каждая метка каждого из 59 столбцов есть в строке разбора', async () => {
    const { book, markers, row } = fullRegistryBook()
    assert.equal(Object.keys(row).length, 59)
    assert.deepEqual(Object.keys(row).sort(), Object.keys(HEADERS).sort())
    const res = await parseFocusWorkbook(book)
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(res.unknownColumns, [])
    assert.deepEqual(res.missingOptional, [])
    assert.deepEqual(res.warnings, [])
    const [parsed] = res.rows
    assert.deepEqual([parsed.errors, parsed.warnings, parsed.details.truncated], [[], [], {}])
    assert.ok(markers.length > 150, String(markers.length))
    const { name, fullName, inn, kpp, ogrn, values, details } = parsed
    assert.deepEqual(missingMarkers(markers, { name, fullName, inn, kpp, ogrn, values, details }), [])
    assert.equal(FOCUS_FIELDS.length, 59)
  })
})

describe('карточка компании: полнота', () => {
  it('каждая метка каждого столбца всех 11 листов есть в строке разбора', async () => {
    const { book, markers } = fullCompanyBook()
    const res = await parseFocusWorkbook(book, { reportDate: '2026-12-22' })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.stats.sheets.length, 10)
    const [row] = res.rows
    assert.deepEqual([row.details.warnings, row.details.truncated], [[], {}])
    assert.ok(markers.length > 200, String(markers.length))
    const { name, fullName, inn, kpp, ogrn, values, details } = row
    assert.deepEqual(missingMarkers(markers, { name, fullName, inn, kpp, ogrn, values, details }), [])
  })
  it('самопроверка: пропавшее поле проверка полноты замечает', async () => {
    const { book, markers } = fullCompanyBook()
    const { details, values } = (await parseFocusWorkbook(book, { reportDate: '2026-12-22' })).rows[0]
    delete details.sro
    assert.ok(missingMarkers(markers, { details, values }).some((m) => m.where === 'СРО'))
  })
})

describe('реестр: правки по судейству, раунд 1', () => {
  const PATHS = ['company.status', 'company.registeredOn', 'company.liquidatedOn', 'company.okvedCode', 'company.okvedName', 'company.smeCategory', 'company.staff',
    'company.authorizedCapital', 'company.otherInfo', 'checks', 'finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance',
    'arbitration.defendant.count', 'arbitration.defendant.amount', 'arbitration.plaintiff.count', 'arbitration.plaintiff.amount', 'enforcement.count', 'enforcement.amount']

  it('present: столбец есть — путь есть (и при пустой ячейке), нет столбца — нет пути', async () => {
    const all = await one({})
    assert.deepEqual([...all.present].sort(), [...PATHS].sort())
    const less = (await parseRows([{ B: text(INN_A), F: text('Действует') }], { headers: { AC: null, AD: null, BE: null, L: null, Z: null } })).rows[0]
    for (const gone of ['enforcement.amount', 'enforcement.count', 'company.otherInfo', 'company.staff', 'finance.balance']) assert.ok(!less.present.includes(gone), gone)
    assert.ok(less.present.includes('finance.revenue'))
  })

  it('КПП файла — в сведениях строки, только если есть столбец', async () => {
    assert.equal((await one({ C: text(KPP_A) })).details.kpp, KPP_A)
    assert.equal((await one({})).details.kpp, null)
    assert.ok(!('kpp' in (await parseRows([{ B: text(INN_A), F: text('Действует') }], { headers: { C: null } })).rows[0].details))
  })

  const names = async (value) => (await one({ M: text(value) })).details.heads.map((h) => [h.name, h.inn])

  it('блок без пустых строк и без сведений — по записи на строку; названия перед строкой с ИНН не поглощают её реквизит', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `ООО «Организация с длинным названием номер ${i}»`)
    const { details } = await one({ S: text(lines.join('\n')) })
    assert.deepEqual(details.foundedCompanies.map((c) => c.name), lines)
    assert.deepEqual(details.truncated, {})
    assert.deepEqual(await names(`Первая\nВторая\nТретья, ИНН ${INN_A}`), [['Первая', null], ['Вторая', null], ['Третья', INN_A]])
  })

  it('название и примечание связи — длинный текст', async () => {
    const name = 'я'.repeat(1500)
    const note = 'ю'.repeat(3000)
    const { details } = await one({ M: text(`${name}, ИНН ${INN_A}\n${note}`), W: text('д'.repeat(2000)) })
    assert.deepEqual([details.heads[0].name, details.heads[0].note, details.address.address.length], [name, note, 2000])
    assert.deepEqual(details.truncated, {})
  })

  it('«руб.» после числа; длинная серия пробелов разбирается без квадратичного перебора', async () => {
    const row = await one({ AC: text('1\u00a0250,40\u00a0руб.'), T: text('10 000 ₽') })
    assert.deepEqual([row.values.enforcement.amount, row.values.company.authorizedCapital], ['1250.40', '10000'])
    const started = Date.now()
    const bad = await one({ AC: text(`1${' '.repeat(32000)}x`) })
    assert.deepEqual(warns(bad), ['enforcementAmount_invalid'])
    assert.ok(Date.now() - started < 2000, `разбор занял ${Date.now() - started} мс`)
  })
})
