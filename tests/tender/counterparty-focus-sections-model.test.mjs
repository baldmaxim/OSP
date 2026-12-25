// Разделы «Другой информации» (focusSectionsModel.js), без браузера: разбор строк «Раздел [число]», дата числа, выбор числа и пояснение под
// таблицей, какие вкладки появляются, ссылка в Фокус. Все данные вымышленные.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FOCUS_COMPANY_URL, SECTIONS, chooseCount, contactHref, countOrigin, focusCompanyUrl, isForever, licenseEndValue, licenseStatus, portalQueries, readOtherInfo,
  rowKeys, sectionTabs, withoutSites,
} from '../../src/components/counterparty/focus/focusSectionsModel.js'
import { FOCUS_TABS, otherTruncationNotes, tabSources } from '../../src/components/counterparty/focus/focusDetailsModel.js'
import { normalizeDetails } from '../../src/components/counterparty/focus/focusModel.js'

const REPORT = { reportDate: '2026-12-10', source: { kind: 'company' }, company: {} }
const withText = (otherInfo, patch = {}) => ({ ...REPORT, company: { otherInfo }, ...patch })

describe('Разделы «Другой информации»: разбор строк', () => {
  it('Разделы с вкладками забираются, остальные строки остаются по порядку; регистр, «ё» и лишние пробелы не важны', () => {
    const text = 'Член ТПП РФ\n  проверки  [3]\nТОВАРНЫЕ   ЗНАКИ[1]\nСертификаты и декларации [12]\nСмена региона [ 2 ]\nЗалогодатель [4]\nВторая свободная строка'
    assert.deepEqual(readOtherInfo(text), { counts: { checks: 3, marks: 1, certs: 12, region: 2, pledges: 4 }, rest: 'Член ТПП РФ\nВторая свободная строка' })
    assert.deepEqual(readOtherInfo('Проверки [3]\r\n\r\nЗалогодатель [1]'), { counts: { checks: 3, pledges: 1 }, rest: null })
    assert.deepEqual(readOtherInfo('\nПроверки [3]\n\nТекст\n\n').rest, 'Текст')
  })

  it('Без числа, с нулём, с незнакомым названием, повтор раздела — строка остаётся в «Сводке»', () => {
    const lines = ['Проверки', 'Проверки [0]', 'Проверки []', 'Проверки [три]', 'Проверки [1] и ещё', 'Неизвестный раздел [5]', `Проверки [${'9'.repeat(20)}]`]
    assert.deepEqual(readOtherInfo(lines.join('\n')), { counts: {}, rest: lines.join('\n') })
    assert.deepEqual(readOtherInfo('Проверки [2]\nПроверки [7]'), { counts: { checks: 2 }, rest: 'Проверки [7]' })
  })

  it('Забирать нечего — текст прежний, без правок; текста нет — null', () => {
    const text = '  Свободный текст \n\nвторая строка\n'
    assert.equal(readOtherInfo(text).rest, text)
    for (const value of [null, undefined, '', '  \n ', 5]) assert.deepEqual(readOtherInfo(value), { counts: {}, rest: null })
  })

  it('id разделов не пересекаются с прежними подвкладками, порядок — как у вкладок', () => {
    const ORDER = ['checks', 'leasing', 'permits', 'marks', 'certs', 'sites', 'region', 'founded', 'pledges']
    const ids = SECTIONS.map((s) => s.id)
    assert.deepEqual(ids, ORDER)
    for (const tab of FOCUS_TABS) assert.ok(!ids.includes(tab.id), tab.id)
  })
})

describe('Разделы «Другой информации»: дата числа', () => {
  const kept = { 'company.otherInfo': { date: '2026-12-01', kind: 'registry' } }

  it('Из реестра расширенных сведений — дата части реестра или своя дата поля; перенесённое значение отчёта уступает', () => {
    const details = normalizeDetails({ registryDate: '2026-12-20', sources: { otherInfo: 'registry' } })
    assert.deepEqual(countOrigin({ ...REPORT, keptFields: kept }, details), { kind: 'registry', date: '2026-12-20' })
    const own = normalizeDetails({ registryDate: '2026-12-20', registryDates: { otherInfo: '2026-11-05' }, sources: { otherInfo: 'registry' } })
    assert.deepEqual(countOrigin(REPORT, own), { kind: 'registry', date: '2026-11-05' })
  })

  it('Иначе перенесённое поле отчёта, иначе реестр с датой самого отчёта (в карточке компании «Другой информации» нет) — и без details', () => {
    for (const details of [null, normalizeDetails({ registryDate: '2026-12-20', sources: { heads: 'registry' } })]) {
      assert.deepEqual(countOrigin({ ...REPORT, keptFields: kept }, details), { date: '2026-12-01', kind: 'registry' })
      assert.deepEqual(countOrigin(REPORT, details), { kind: 'registry', date: '2026-12-10' })
      assert.deepEqual(countOrigin({ reportDate: '2026-12-18', source: {} }, details), { kind: 'registry', date: '2026-12-18' })
    }
  })
})

describe('Разделы «Другой информации»: какое число на вкладке и что под таблицей', () => {
  const list = (total, kind, date) => ({ total, kind, date })
  const pick = (number, numberDate, found) => chooseCount({ number, numberDate, list: found })

  it('Только число или только список; ни того ни другого — вкладки нет', () => {
    assert.deepEqual(pick(3, '2026-12-18', null), { count: 3, note: null })
    assert.deepEqual(pick(null, '2026-12-18', list(2, 'company', '2026-12-10')), { count: 2, note: null })
    assert.equal(pick(null, '2026-12-18', null), null)
  })

  it('Список из карточки компании той же даты или новее — длина списка; расхождение подписано', () => {
    for (const date of ['2026-12-18', '2026-12-22']) {
      assert.deepEqual(pick(5, '2026-12-18', list(2, 'company', date)), { count: 2, note: 'По реестру от 18.12.2026 — 5, в списке — 2.' })
      assert.deepEqual(pick(2, '2026-12-18', list(2, 'company', date)), { count: 2, note: null })
    }
  })

  it('Иначе — число реестра с той же подписью', () => {
    assert.deepEqual(pick(5, '2026-12-18', list(2, 'company', '2026-12-10')), { count: 5, note: 'По реестру от 18.12.2026 — 5, в списке — 2.' })
    assert.deepEqual(pick(5, '2026-12-18', list(2, 'registry', '2026-12-10')), { count: 5, note: 'По реестру от 18.12.2026 — 5, в списке — 2.' })
    assert.deepEqual(pick(2, '2026-12-18', list(2, 'company', '2026-12-10')), { count: 2, note: null })
    assert.deepEqual(pick(5, null, list(2, 'registry', null)), { count: 5, note: 'По реестру — 5, в списке — 2.' })
  })

  it('Список из реестра той же даты: «названы M из N», а при M > N — «Названо M, в счётчике — N»', () => {
    assert.deepEqual(pick(5, '2026-12-18', list(2, 'registry', '2026-12-18')), { count: 5, note: 'В выгрузке реестра названы 2 из 5.' })
    assert.deepEqual(pick(2, '2026-12-18', list(5, 'registry', '2026-12-18')), { count: 2, note: 'Названо 5, в счётчике — 2.' })
    assert.deepEqual(pick(2, '2026-12-18', list(2, 'registry', '2026-12-18')), { count: 2, note: null })
  })
})

describe('Разделы «Другой информации»: вкладки и ссылка', () => {
  it('Вкладка — на каждый раздел с числом, в порядке разделов; под ней — выгрузка числа; работает без details', () => {
    const text = 'Залогодатель [4]\nПроверки [2]\nЧлен ТПП РФ'
    const sources = [{ kind: 'registry', date: '2026-12-10' }]
    assert.deepEqual(sectionTabs(withText(text), null), [
      { id: 'checks', title: 'Проверки', heading: 'Проверки', count: 2, rows: null, note: null, sources },
      { id: 'pledges', title: 'Залоги', heading: 'Залоги', count: 4, rows: null, note: null, sources },
    ])
    const details = normalizeDetails({ registryDate: '2026-12-20', sources: { otherInfo: 'registry' } })
    assert.deepEqual(sectionTabs(withText('Сертификаты и декларации [7]'), details).map((t) => [t.id, t.title, t.heading, t.count, t.sources]),
      [['certs', 'Сертификаты', 'Сертификаты и декларации', 7, [{ kind: 'registry', date: '2026-12-20' }]]])
    assert.deepEqual(sectionTabs(withText('Свободный текст'), details), [])
    assert.deepEqual(sectionTabs(withText(null), null), [])
  })

  it('Лизинг и лицензии: список из карточки компании — вкладка и без числа; обе даты; сокращённый список считается по исходной длине', () => {
    const details = normalizeDetails({
      reportDate: '2026-12-22', registryDate: '2026-12-10', sources: { leasing: 'company', licenses: 'company', otherInfo: 'registry' },
      leasing: [{ number: 'Л-1' }, { number: 'Л-2' }], licenses: [{ number: 'ЛО-1' }], truncated: { leasing: 40 },
    })
    const tabs = sectionTabs(withText('Лизингополучатель [3]'), details)
    assert.deepEqual(tabs.map((t) => [t.id, t.title, t.count, t.rows.map((r) => r.number)]), [['leasing', 'Лизинг', 40, ['Л-1', 'Л-2']], ['permits', 'Лицензии', 1, ['ЛО-1']]])
    assert.equal(tabs[0].note, 'Показано 2 из 40 — остальное в выгрузке не сохранено. По реестру от 10.12.2026 — 3, в списке — 40.')
    assert.equal(tabs[1].note, null)
    assert.deepEqual(tabs[0].sources, [{ kind: 'company', date: '2026-12-22' }, { kind: 'registry', date: '2026-12-10' }])
    assert.deepEqual(tabs[1].sources, [{ kind: 'company', date: '2026-12-22' }], 'числа нет — только выгрузка списка')

    // Реестр новее карточки компании: на вкладке — число реестра.
    const newer = normalizeDetails({ reportDate: '2026-12-10', registryDate: '2026-12-22', sources: { licenses: 'company', otherInfo: 'registry' }, licenses: [{ number: 'ЛО-1' }] })
    const [permits] = sectionTabs(withText('Лицензии [5]'), newer)
    assert.deepEqual([permits.count, permits.note], [5, 'По реестру от 22.12.2026 — 5, в списке — 1.'])

    // Только число (реестр без карточки компании): записей нет.
    const [only] = sectionTabs(withText('Лицензии [5]'), normalizeDetails({ registryDate: '2026-12-22', sources: { otherInfo: 'registry' } }))
    assert.deepEqual([only.id, only.count, only.rows, only.note], ['permits', 5, null, null])
  })

  it('Ссылка в Фокус — одна константа; только по ИНН из 10 или 12 цифр', () => {
    assert.equal(FOCUS_COMPANY_URL, 'https://focus.kontur.ru/forward?query=')
    assert.equal(focusCompanyUrl('5001007321'), `${FOCUS_COMPANY_URL}5001007321`)
    assert.equal(focusCompanyUrl(' 500100732160 '), `${FOCUS_COMPANY_URL}500100732160`)
    for (const inn of [null, undefined, '', '12345', '50010073211', '5001007321a', '50010073216012']) assert.equal(focusCompanyUrl(inn), null, String(inn))
  })
})

describe('Разделы «Другой информации»: «Сайты»', () => {
  const contacts = { sites: ['one.invalid', 'two.invalid'], emails: ['a@example.invalid'], phones: ['+7 (000) 000-00-01'] }
  const raw = {
    reportDate: '2026-12-22', registryDate: '2026-12-10', registryDates: { 'contacts.phones': '2026-11-03' }, contacts,
    sources: { 'contacts.sites': 'registry', 'contacts.emails': 'company', 'contacts.phones': 'registry', otherInfo: 'registry', 'contacts.address': 'registry' },
    truncated: { 'registry.sites': 40, 'registry.phones': 80, 'contacts.emails': 3, 'contacts.phones': 500, neizvestno: 7 },
  }

  it('Три списка одной таблицей; число — только по сайтам; у каждого списка своя выгрузка, дата и подпись о сокращении с названием', () => {
    const [tab] = sectionTabs(withText('Сайты [2]'), normalizeDetails(raw))
    assert.deepEqual(tab.rows, [
      { kind: 'site', value: 'one.invalid' }, { kind: 'site', value: 'two.invalid' },
      { kind: 'email', value: 'a@example.invalid' }, { kind: 'phone', value: '+7 (000) 000-00-01' },
    ])
    assert.deepEqual([tab.id, tab.title, tab.count], ['sites', 'Сайты', 2])
    assert.equal(tab.note, [
      'Реестр от 03.11.2026: телефоны.',
      'Сайты: показано 2 из 40 — остальное в выгрузке не сохранено.',
      'Электронная почта: показано 1 из 3 — остальное в выгрузке не сохранено.',
      'Телефоны: показано 1 из 80 — остальное в выгрузке не сохранено.',
      'Названо 40, в счётчике — 2.',
    ].join(' '))
    assert.deepEqual(tab.sources, [
      { kind: 'company', date: '2026-12-22' }, { kind: 'registry', date: '2026-11-03' }, { kind: 'registry', date: '2026-12-10' },
    ])
  })

  it('Без числа — длина списка сайтов; реестр той же даты с меньшим списком — «названы M из N»', () => {
    const details = normalizeDetails({ registryDate: '2026-12-10', contacts: { sites: ['one.invalid'], phones: ['1', '2', '3'] }, sources: { 'contacts.sites': 'registry', 'contacts.phones': 'registry', otherInfo: 'registry' } })
    assert.deepEqual(sectionTabs(withText(null), details).map((t) => [t.id, t.count, t.note]), [['sites', 1, null]])
    const [tab] = sectionTabs(withText('Сайты [4]'), details)
    assert.deepEqual([tab.count, tab.note], [4, 'В выгрузке реестра названы 1 из 4.'])
  })

  it('Сайтов нет — контакты никуда не переезжают: с числом вкладка без записей, без числа вкладки нет, сведения те же', () => {
    const details = normalizeDetails({ ...raw, contacts: { ...contacts, sites: [] } })
    const [tab] = sectionTabs(withText('Сайты [2]'), details)
    assert.deepEqual([tab.count, tab.rows, tab.note], [2, null, null])
    assert.deepEqual(sectionTabs(withText(null), details), [])
    assert.equal(withoutSites(details), details)
    assert.equal(withoutSites(null), null)
  })

  it('Переехавшее убрано из сведений прежних подвкладок вместе с источниками, датами и пометками; замечания разбора те же', () => {
    const details = normalizeDetails(raw)
    const former = withoutSites(details)
    assert.deepEqual([former.contacts.sites, former.contacts.emails, former.contacts.phones], [[], [], []])
    assert.deepEqual(former.sources, { otherInfo: 'registry', 'contacts.address': 'registry' })
    assert.deepEqual(former.registryDates, {})
    assert.deepEqual(former.truncated, { neizvestno: 7 })
    assert.deepEqual(otherTruncationNotes(former), otherTruncationNotes(details))
    assert.deepEqual(details.contacts.phones, contacts.phones, 'разобранные сведения не меняются')
    const report = { reportDate: '2026-12-22', source: { kind: 'company' } }
    assert.deepEqual(tabSources('requisites', report, former), [{ kind: 'company', date: '2026-12-22' }, { kind: 'registry', date: '2026-12-10' }])
  })

  it('Переезд контактов выключается одной правкой: без list у раздела «Сайты» — только число, а сведения прежних подвкладок те же', () => {
    const section = SECTIONS.find((s) => s.id === 'sites')
    const { list } = section
    delete section.list
    try {
      const details = normalizeDetails(raw)
      assert.equal(withoutSites(details), details)
      assert.deepEqual(sectionTabs(withText('Сайты [2]'), details).map((t) => [t.id, t.count, t.rows]), [['sites', 2, null]])
    } finally {
      section.list = list
    }
    assert.notEqual(withoutSites(normalizeDetails(raw)).contacts.sites.length, raw.contacts.sites.length, 'переключатель возвращён')
  })

  it('Ссылки: сайт — только http и https (домен без схемы — как https), почта — mailto:, телефон — tel:; остальное — текст', () => {
    const site = (value) => contactHref('site', value)
    assert.equal(site('example.invalid'), 'https://example.invalid/')
    assert.equal(site('www.example.invalid/about?x=1'), 'https://www.example.invalid/about?x=1')
    assert.equal(site('example.invalid:8080'), 'https://example.invalid:8080/')
    assert.equal(site('http://example.invalid/'), 'http://example.invalid/')
    assert.equal(site('HTTPS://Example.Invalid'), 'https://example.invalid/')
    assert.match(site('пример.рф'), /^https:\/\/xn--/)
    for (const value of [
      'javascript:alert(1)', 'JavaScript:alert(1)', 'javascript:1', 'data:text/html,x', 'ftp://example.invalid', 'mailto:a@example.invalid', 'file:///etc/passwd',
      'сайта нет', 'нет', '-', 'info@example.invalid', 'https://user:pass@example.invalid', 'one.invalid,two.invalid', 'http://', '',
    ]) assert.equal(site(value), null, value)

    assert.equal(contactHref('email', ' info@example.invalid '), 'mailto:info@example.invalid')
    for (const value of ['info@example', 'a@b.invalid?body=x', 'a@b.invalid, c@d.invalid', 'example.invalid', 'нет']) assert.equal(contactHref('email', value), null, value)

    assert.equal(contactHref('phone', '+7 (000) 000-00-01'), 'tel:+70000000001')
    assert.equal(contactHref('phone', '8 000 000 00 01'), 'tel:80000000001')
    assert.equal(contactHref('phone', '+7 (000) 000-00-01 доб. 5'), 'tel:+70000000001,5', 'добавочный — после паузы')
    assert.equal(contactHref('phone', '+375 29 000-00-00'), 'tel:+375290000000')
    assert.equal(contactHref('phone', '(000) 000-00-01'), 'tel:0000000001')
    assert.equal(contactHref('phone', '00-00-01'), 'tel:000001')
    for (const [value, href] of [
      ['812 000-00-01', 'tel:8120000001'], ['(812) 000-00-01', 'tel:8120000001'], ['8 (812) 000-00-01', 'tel:88120000001'], ['8-00-00', 'tel:80000'],
      ['+7 (495) 000-00-01 доб. 12', 'tel:+74950000001,12'], ['+ 7 (495) 000-00-01', 'tel:+74950000001'],
    ]) assert.equal(contactHref('phone', value), href, value)
    for (const value of [
      '+7 (000) 000-00-01 (12)', '8 (000) 000-00-01 12', '+7 (000) 000-00', '1234567890123456', '000-00-01, 000-00-02', '12', 'доб. 5', 'нет', 'javascript:1',
      // Добавочный без «доб.» — в тексте: набирать такую запись нельзя.
      '(495) 000-00-01 (12)', '495-000-00-01 (123)', '(495) 000-00-01 12', '000-00-01 (12)', '000-00-01 12', '+ 7 (495) 000-00-01 (12)', '+375 29 000-00-00 (12)',
    ]) assert.equal(contactHref('phone', value), null, value)
  })
})

describe('Разделы «Другой информации»: «Юрлица»', () => {
  const details = (patch = {}) => normalizeDetails({
    registryDate: '2026-12-10', sources: { foundedCompanies: 'registry', otherInfo: 'registry' }, foundedCompanies: [{ name: 'ООО «Альфа»' }, { name: 'ООО «Бета»' }], ...patch,
  })

  it('Список реестра: той же даты — «названы M из N», другой — «По реестру — N, в списке — M.»; своя дата списка и сокращение подписаны', () => {
    const [tab] = sectionTabs(withText('Учрежденные юрлица [5]'), details())
    assert.deepEqual([tab.id, tab.title, tab.heading, tab.count, tab.rows.length, tab.note], ['founded', 'Юрлица', 'Учреждённые юрлица', 5, 2, 'В выгрузке реестра названы 2 из 5.'])
    assert.deepEqual(tab.sources, [{ kind: 'registry', date: '2026-12-10' }])
    const [own] = sectionTabs(withText('Учрежденные юрлица [5]'), details({ registryDates: { foundedCompanies: '2026-11-01' }, truncated: { 'registry.foundedCompanies': 30 } }))
    assert.equal(own.note, 'Реестр от 01.11.2026. Показано 2 из 30 — остальное в выгрузке не сохранено. По реестру от 10.12.2026 — 5, в списке — 30.')
    assert.deepEqual(own.sources, [{ kind: 'registry', date: '2026-11-01' }, { kind: 'registry', date: '2026-12-10' }])
    assert.deepEqual(sectionTabs(withText(null), details()).map((t) => [t.id, t.count]), [['founded', 2]])
    assert.deepEqual(sectionTabs(withText(null), details({ foundedCompanies: [] })), [])
  })

  it('«В портале»: ИНН, найденный точно, иначе название; нет ни того ни другого — null; пока список не прочитан — искать у всех', () => {
    const portal = [
      { id: '1', name: 'ООО «Альфа»', inn: '5001007321' },
      { id: '2', name: 'Бета Строй', inn: null },
      { id: '3', name: 'Гамма', inn: '7700000001' },
    ]
    const rows = [
      { name: 'Другое название', inn: '5001007321' }, // по ИНН
      { name: 'ООО «Бета-Строй»', inn: '1234567890' }, // ИНН не найден — по названию
      { name: 'ГАММА', inn: null },
      { name: 'Дельта', inn: '7700000002' },
      { name: 'Альфо', inn: null }, // опечатка совпадением не считается
      { name: null, inn: null },
    ]
    assert.deepEqual(portalQueries(rows, portal), ['5001007321', 'ООО «Бета-Строй»', 'ГАММА', null, null, null])
    assert.deepEqual(portalQueries(rows, []), [null, null, null, null, null, null])
    assert.deepEqual(portalQueries(rows, null), ['Другое название', 'ООО «Бета-Строй»', 'ГАММА', 'Дельта', 'Альфо', null])
    assert.deepEqual(portalQueries([{ name: null, inn: '5001007321' }], null), ['5001007321'])
  })
})

describe('Таблицы разделов: ключи строк', () => {
  it('Без пробелов, одинаковые записи — с номером по порядку файла; перестановка и новые строки ключей прежних не меняют', () => {
    const a = { number: 'Л 1', subject: 'Кран башенный' }
    const b = { number: 'Л 2', subject: 'Кран башенный' }
    const keys = rowKeys([a, b, { ...a }])
    assert.equal(new Set(keys).size, 3)
    for (const key of keys) assert.match(key, /^[0-9a-z]+-\d+$/)
    assert.equal(keys[0].split('-')[0], keys[2].split('-')[0])
    assert.deepEqual([keys[0], keys[2]].map((k) => k.split('-')[1]), ['0', '1'])
    assert.deepEqual(rowKeys([{ number: 'Новая' }, b, a]).slice(1), [keys[1], keys[0]])
  })
})

describe('Лицензии: окончание и статус (Д5, Д6)', () => {
  const TODAY = '2026-12-25'
  const license = (patch = {}) => ({ status: null, endDate: null, note: null, ...patch })
  const status = (patch) => licenseStatus(license(patch), TODAY)

  it('«Бессрочно» — только если так написано в файле про дату окончания', () => {
    assert.equal(isForever(license({ note: 'Дата окончания действия: Бессрочно' })), true)
    assert.equal(isForever(license({ note: 'Дата регистрации: 2020\nДата окончания действия: бессрочная' })), true)
    for (const note of [null, 'Дата начала действия: бессрочно', 'Дата окончания действия: не указана', 'Бессрочно']) assert.equal(isForever(license({ note })), false, note)
    assert.equal(isForever(license({ endDate: '2027-01-01', note: 'Дата окончания действия: бессрочно' })), false)
  })

  it('Сортировка по окончанию: дата, «Бессрочно» позже всех дат, без сведений — пусто', () => {
    assert.equal(licenseEndValue(license({ endDate: '2027-01-01' })), '2027-01-01')
    assert.equal(licenseEndValue(license({ note: 'Дата окончания действия: бессрочно' })), '9999-12-31')
    assert.equal(licenseEndValue(license()), null)
  })

  it('Слово из файла главнее; без слова и при «Действует» — по дате: прошла, до 90 дней, позже', () => {
    assert.deepEqual(status({ status: 'Прекращена', endDate: '2030-01-01' }), { title: 'Прекращена', tone: 'neutral' })
    assert.deepEqual(status({ status: 'Приостановлена' }), { title: 'Приостановлена', tone: 'neutral' })
    for (const word of [null, 'Действует', 'действует']) {
      assert.deepEqual(status({ status: word, endDate: '2026-12-24' }), { title: 'Срок истёк', tone: 'neutral' }, String(word))
      assert.deepEqual(status({ status: word, endDate: TODAY }), { title: 'Истекает', tone: 'warn' })
      assert.deepEqual(status({ status: word, endDate: '2027-03-25' }), { title: 'Истекает', tone: 'warn' }, '90 дней')
      assert.deepEqual(status({ status: word, endDate: '2027-03-26' }), { title: 'Действует', tone: 'good' })
      assert.deepEqual(status({ status: word, note: 'Дата окончания действия: бессрочно' }), { title: 'Действует', tone: 'good' })
    }
    assert.deepEqual(status({ status: 'Действует' }), { title: 'Действует', tone: 'good' })
    assert.equal(status({}), null, 'ни слова, ни срока — «—»')
  })
})
