// Разделы «Другой информации» (focusSectionsModel.js), без браузера: разбор строк «Раздел [число]», дата числа, выбор числа и пояснение под
// таблицей, какие вкладки появляются, ссылка в Фокус. Все данные вымышленные.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FOCUS_COMPANY_URL, SECTIONS, chooseCount, countOrigin, focusCompanyUrl, readOtherInfo, sectionTabs,
} from '../../src/components/counterparty/focus/focusSectionsModel.js'
import { FOCUS_TABS } from '../../src/components/counterparty/focus/focusDetailsModel.js'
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
    assert.deepEqual(ids, ORDER.filter((id) => ids.includes(id)))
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

  it('Иначе перенесённое поле отчёта, иначе дата и вид самого отчёта — в том числе без details и с частью реестра без «Другой информации»', () => {
    for (const details of [null, normalizeDetails({ registryDate: '2026-12-20', sources: { heads: 'registry' } })]) {
      assert.deepEqual(countOrigin({ ...REPORT, keptFields: kept }, details), { date: '2026-12-01', kind: 'registry' })
      assert.deepEqual(countOrigin(REPORT, details), { kind: 'company', date: '2026-12-10' })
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
    const sources = [{ kind: 'company', date: '2026-12-10' }]
    assert.deepEqual(sectionTabs(withText(text), null), [
      { id: 'checks', title: 'Проверки', heading: 'Проверки', count: 2, note: null, sources },
      { id: 'pledges', title: 'Залоги', heading: 'Залоги', count: 4, note: null, sources },
    ])
    const details = normalizeDetails({ registryDate: '2026-12-20', sources: { otherInfo: 'registry' } })
    assert.deepEqual(sectionTabs(withText('Сертификаты и декларации [7]'), details).map((t) => [t.id, t.title, t.heading, t.count, t.sources]),
      [['certs', 'Сертификаты', 'Сертификаты и декларации', 7, [{ kind: 'registry', date: '2026-12-20' }]]])
    assert.deepEqual(sectionTabs(withText('Свободный текст'), details), [])
    assert.deepEqual(sectionTabs(withText(null), null), [])
  })

  it('Ссылка в Фокус — одна константа; только по ИНН из 10 или 12 цифр', () => {
    assert.equal(FOCUS_COMPANY_URL, 'https://focus.kontur.ru/forward?query=')
    assert.equal(focusCompanyUrl('5001007321'), `${FOCUS_COMPANY_URL}5001007321`)
    assert.equal(focusCompanyUrl(' 500100732160 '), `${FOCUS_COMPANY_URL}500100732160`)
    for (const inn of [null, undefined, '', '12345', '50010073211', '5001007321a', '50010073216012']) assert.equal(focusCompanyUrl(inn), null, String(inn))
  })
})
