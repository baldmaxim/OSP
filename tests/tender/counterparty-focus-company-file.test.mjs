// Проверка файла «карточка компании» в браузере до отправки (focusCompanyFile.js), без браузера и сети: синтетические книги XLSX собираются пакетом
// xlsx (тем же, что подгружает окно). Все реквизиты вымышленные. Проверяется: читается только лист «Сводка и история»; ИНН файла сверяется с ИНН
// карточки по цифрам; не карточка компании (нет листа, реестр «Мои контрагенты»), нет ИНН, не книга XLSX — отказ с понятным текстом.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as XLSX from 'xlsx'
import { COMPANY_FILE_TEXT, companyFileProblem, digitsOf, inspectCompanyFile, innFromSummaryRows } from '../../src/components/counterparty/focus/focusCompanyFile.js'
import { fakeInn10, fakeInn12 } from '../osp-api/lib/focus-xlsx-builder.mjs'

const INN = fakeInn10('990000011')
const OTHER = fakeInn10('990000022')
const IP = fakeInn12('9900000044')

// Книга: имя листа → строки (массивы ячеек).
function book(sheets) {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
}
const summary = (inn, extra = []) => [
  ['Наименование поля', 'Значение', 'Актуально с'],
  ['Полное наименование', 'Общество с ограниченной ответственностью «Вымышленная компания»'],
  ['ИНН', inn],
  ['КПП', '770101001'],
  ['ОГРН', '1990000000012'],
  ...extra,
]
const COMPANY = (inn = INN) => book({ 'Сводка и история': summary(inn), 'Арбитраж – истец': [['Дата', 'Номер'], [44000, 'А40-1/2026']], Финансы: [['Код', 'Показатель']] })

describe('Файл карточки компании: проверка перед отправкой', () => {
  it('Свой файл: ИНН совпал — отказа нет; ИНН сравнивается по цифрам (пробелы и разделители в карточке не мешают)', async () => {
    assert.equal(await companyFileProblem(COMPANY(), INN), null)
    assert.equal(await companyFileProblem(COMPANY(), `${INN.slice(0, 4)} ${INN.slice(4)}`), null)
    assert.equal(await companyFileProblem(COMPANY(IP), IP), null, 'ИНН индивидуального предпринимателя — 12 цифр')
    assert.equal(await companyFileProblem(COMPANY(` ${INN.slice(0, 5)}\u00a0${INN.slice(5)} `), INN), null, 'пробелы в ячейке файла')
  })

  it('Чужой файл: отказ с обоими ИНН до отправки', async () => {
    const problem = await companyFileProblem(COMPANY(OTHER), INN)
    assert.equal(problem, `Файл о другой компании: ИНН ${OTHER}, а в карточке — ИНН ${INN}. Выберите файл этой компании.`)
    assert.match(await companyFileProblem(COMPANY(IP), INN), /^Файл о другой компании: ИНН \d{12}/)
  })

  it('Нет листа «Сводка и история» — «Это не карточка компании Контур.Фокуса…»; листа реестра «Список организаций» — отдельный отказ', async () => {
    const other = await companyFileProblem(book({ 'Лист1': [['ИНН', INN]] }), INN)
    assert.match(other, /^Это не карточка компании Контур\.Фокуса: в файле нет листа «Сводка и история»/)
    assert.equal(other, COMPANY_FILE_TEXT.not_company)
    const registry = await companyFileProblem(book({ 'Список организаций': [['ИНН', INN]] }), INN)
    assert.equal(registry, COMPANY_FILE_TEXT.registry)
    assert.match(registry, /^Это не карточка компании Контур\.Фокуса, а выгрузка «Мои контрагенты»/)
    // Оба листа — реестр (так же решает сервер: есть «Список организаций» — это реестровая выгрузка).
    assert.equal(await companyFileProblem(book({ 'Список организаций': [['ИНН', INN]], 'Сводка и история': summary(INN) }), INN), COMPANY_FILE_TEXT.registry)
  })

  it('В «Сводке» нет ИНН или он не ИНН (не 10 и не 12 цифр) — отказ «не найден ИНН»; ИНН-число с потерянным нулём дополняется', async () => {
    assert.equal(await companyFileProblem(book({ 'Сводка и история': [['Наименование поля', 'Значение'], ['КПП', '770101001']] }), INN), COMPANY_FILE_TEXT.inn_missing)
    assert.equal(await companyFileProblem(book({ 'Сводка и история': summary('12345') }), INN), COMPANY_FILE_TEXT.inn_missing)
    assert.equal(await companyFileProblem(book({ 'Сводка и история': summary('') }), INN), COMPANY_FILE_TEXT.inn_missing)
    const zero = fakeInn10('020000033')
    assert.equal(zero.startsWith('0'), true)
    assert.equal(await companyFileProblem(book({ 'Сводка и история': summary(Number(zero)) }), zero), null, 'число 20000033x → «0200000337…»')
  })

  it('Не книга XLSX (мусор, пустые байты) — отказ «не удалось прочитать»; карточка без ИНН — отказ без чтения файла', async () => {
    assert.equal(await companyFileProblem(new Uint8Array([1, 2, 3, 4, 5]).buffer, INN), COMPANY_FILE_TEXT.unreadable)
    assert.equal(await companyFileProblem(new ArrayBuffer(0), INN), COMPANY_FILE_TEXT.unreadable)
    let loaded = 0
    const deps = { loadXlsx: async () => { loaded += 1; return XLSX } }
    assert.equal(await companyFileProblem(COMPANY(), '  ', deps), COMPANY_FILE_TEXT.card_without_inn)
    assert.equal(await companyFileProblem(COMPANY(), null, deps), COMPANY_FILE_TEXT.card_without_inn)
    assert.equal(loaded, 0, 'у карточки без ИНН файл не читается')
  })

  it('Читается только лист «Сводка и история»: остальные листы не разбираются (в книге остаётся лишь он), пакет подгружается по требованию', async () => {
    const reads = []
    const spy = { ...XLSX, read: (data, options) => { const out = XLSX.read(data, options); reads.push({ options, sheets: Object.keys(out.Sheets || {}), names: out.SheetNames }); return out } }
    const found = await inspectCompanyFile(COMPANY(), { loadXlsx: async () => spy })
    assert.deepEqual(found, { kind: 'company', inn: INN })
    assert.equal(reads.length, 2, 'два прохода: имена листов, затем один лист')
    assert.equal(reads[0].options.bookSheets, true, 'первый проход — только имена')
    assert.deepEqual(reads[0].sheets, [], 'содержимое листов на первом проходе не читалось')
    assert.deepEqual(reads[1].options.sheets, ['Сводка и история'])
    assert.deepEqual(reads[1].sheets, ['Сводка и история'], 'разобран единственный лист')
    assert.ok(reads[1].names.includes('Арбитраж – истец'), 'имена остальных листов известны, содержимое не читалось')
    // Загрузчик по умолчанию — динамический import пакета xlsx.
    assert.deepEqual(await inspectCompanyFile(COMPANY()), { kind: 'company', inn: INN })
  })

  it('Лист называется иначе по регистру, двойному или неразрывному пробелу («Сводка и  История») — настоящее имя находится по списку листов, ИНН читается', async () => {
    for (const name of ['Сводка и  История', 'СВОДКА И ИСТОРИЯ', 'сводка и история', 'Сводка\u00a0и история', ' Сводка и история ']) {
      const file = book({ [name]: summary(INN), 'Арбитраж – истец': [['Дата', 'Номер'], [44000, 'А40-1/2026']] })
      assert.deepEqual(await inspectCompanyFile(file), { kind: 'company', inn: INN }, JSON.stringify(name))
      assert.equal(await companyFileProblem(file, INN), null, JSON.stringify(name))
      assert.equal(await companyFileProblem(file, OTHER), `Файл о другой компании: ИНН ${INN}, а в карточке — ИНН ${OTHER}. Выберите файл этой компании.`, JSON.stringify(name))
    }
    // Реестровый лист тоже узнаётся независимо от регистра и пробелов.
    assert.deepEqual(await inspectCompanyFile(book({ 'СПИСОК  ОРГАНИЗАЦИЙ': [['ИНН', INN]] })), { kind: 'registry' })
    // Чужое имя листа — по-прежнему «не карточка компании».
    assert.deepEqual(await inspectCompanyFile(book({ 'Сводка': summary(INN) })), { kind: 'other' })
  })

  it('Название листа сравнивается без учёта регистра, лишних и неразрывных пробелов; ИНН-строка — по подписи «ИНН» в первом столбце', async () => {
    assert.equal(innFromSummaryRows([['  инн ', INN]]), INN)
    assert.equal(innFromSummaryRows([['ИНН', INN], ['ИНН', OTHER]]), INN, 'первая строка с подписью')
    assert.equal(innFromSummaryRows([['КПП', INN]]), '')
    assert.equal(innFromSummaryRows(null), '')
    assert.equal(innFromSummaryRows([['ИНН', null]]), '')
    assert.equal(digitsOf(' 77 01-23\u00a04567 '), '7701234567')
    const spaced = book({ ' сводка  и\u00a0история ': summary(INN) })
    // SheetJS нормализует имя листа при записи; проверяем сам разбор имени на подменной книге.
    const fake = { read: () => ({ SheetNames: ['Сводка  и\u00a0история'], Sheets: { 'Сводка  и\u00a0история': {} } }), utils: { sheet_to_json: () => [['ИНН', INN]] } }
    assert.deepEqual(await inspectCompanyFile(spaced, { loadXlsx: async () => fake }), { kind: 'company', inn: INN })
  })
})
