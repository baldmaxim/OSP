import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FOCUS_STATE_TEXT,
  financeHeading,
  formatCalendarDate,
  formatCaseCount,
  formatCompactMoney,
  formatExactMoney,
  formatImportedAt,
  formatNumber,
  formatStaffCount,
  getFocusState,
  getVisibleChecks,
  isNegativeMoney,
  normalizeDetails,
  sourceKind,
  sourceLabel,
} from '../../src/components/counterparty/focus/focusModel.js'

describe('Денежные показатели отчёта', () => {
  it('Сохраняет все цифры и знак в точных суммах', () => {
    assert.equal(formatExactMoney('327500000'), '327\u00a0500\u00a0000\u00a0₽')
    assert.equal(formatExactMoney('1250.40'), '1\u00a0250,40\u00a0₽')
    assert.equal(formatExactMoney('0'), '0\u00a0₽')
    assert.equal(formatExactMoney('9007199254740993.01'), '9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993,01\u00a0₽')
    assert.equal(formatExactMoney('-15800000'), '−15\u00a0800\u00a0000\u00a0₽')
    assert.equal(formatExactMoney('-0.0070'), '−0,0070\u00a0₽')
  })

  it('Показывает миллиарды, миллионы и тысячи в кратком формате', () => {
    assert.equal(formatCompactMoney('2500000000'), '2,5\u00a0млрд\u00a0₽')
    assert.equal(formatCompactMoney('327500000'), '327,5\u00a0млн\u00a0₽')
    assert.equal(formatCompactMoney('-15800000'), '−15,8\u00a0млн\u00a0₽')
    assert.equal(formatCompactMoney('1250.40'), '1,25\u00a0тыс.\u00a0₽')
    assert.equal(formatCompactMoney('0.01'), '0,00001\u00a0тыс.\u00a0₽')
    assert.equal(formatCompactMoney('0'), '0\u00a0₽')
    assert.equal(formatCompactMoney('-0.00'), '0\u00a0₽')
  })

  it('Переходит к следующей единице при округлении до тысячи', () => {
    assert.equal(formatCompactMoney('999994999'), '999,99\u00a0млн\u00a0₽')
    assert.equal(formatCompactMoney('999995000'), '1\u00a0млрд\u00a0₽')
    assert.equal(formatCompactMoney('999999999'), '1\u00a0млрд\u00a0₽')
    assert.equal(formatCompactMoney('-999999999'), '−1\u00a0млрд\u00a0₽')
    assert.equal(formatCompactMoney('999994'), '999,99\u00a0тыс.\u00a0₽')
    assert.equal(formatCompactMoney('999995'), '1\u00a0млн\u00a0₽')
    assert.equal(formatCompactMoney('999999'), '1\u00a0млн\u00a0₽')
  })

  it('Для отсутствующих и неверных сумм показывает «Нет данных»', () => {
    for (const amount of [null, undefined, '', ' \t', ' 1', '1\n', '1 000', '12,40', '+1', '1e3', '1.', '₽', 0]) {
      assert.equal(formatExactMoney(amount), 'Нет данных')
      assert.equal(formatCompactMoney(amount), 'Нет данных')
    }
  })

  it('Распознаёт чистый убыток по знаку ненулевой суммы', () => {
    assert.equal(isNegativeMoney('-15800000'), true)
    assert.equal(isNegativeMoney('-0.01'), true)
    for (const amount of [null, ' ', '-нет', '15800000', '0', '-0.00']) {
      assert.equal(isNegativeMoney(amount), false)
    }
  })
})

describe('Календарные даты и год финансовых показателей', () => {
  it('Сохраняет календарный день независимо от пояса', () => {
    assert.equal(formatCalendarDate('2026-12-17'), '17.12.2026')
    assert.equal(formatCalendarDate('2024-02-29'), '29.02.2024')
    assert.equal(formatCalendarDate('2027-01-01'), '01.01.2027')
    assert.equal(formatCalendarDate('2026-12-17T00:00:00Z'), 'Нет данных')
    assert.equal(formatCalendarDate(null), 'Нет данных')
  })

  it('Показывает дату и время импорта в местном поясе, включая полночь', () => {
    const midnight = new Date(2026, 11, 17, 0, 5)
    assert.equal(formatImportedAt(midnight.toISOString()), '17.12.2026, 00:05')
    assert.equal(formatImportedAt(''), 'Нет данных')
    assert.equal(formatImportedAt('неверная дата'), 'Нет данных')
  })

  it('Берёт год финансовых показателей из модели', () => {
    assert.equal(financeHeading(2025), 'Финансы за 2025 год')
    assert.equal(financeHeading(null), 'Финансы · год не указан')
  })
})

describe('Числа и склонение единиц счёта', () => {
  it('Показывает ноль и группирует разряды', () => {
    assert.equal(formatNumber(0), '0')
    assert.equal(formatNumber(1250), '1\u00a0250')
    assert.equal(formatNumber(null), 'Нет данных')
  })

  it('Склоняет число дел и численность', () => {
    for (const [count, label] of [[0, '0 дел'], [1, '1 дело'], [2, '2 дела'], [5, '5 дел'], [11, '11 дел'], [12, '12 дел'], [21, '21 дело'], [24, '24 дела']]) {
      assert.equal(formatCaseCount(count), label)
    }
    assert.equal(formatCaseCount(null), 'Нет данных')
    assert.equal(formatStaffCount(0), '0 сотрудников')
    assert.equal(formatStaffCount(1), '1 сотрудник')
    assert.equal(formatStaffCount(22), '22 сотрудника')
    assert.equal(formatStaffCount(46), '46 сотрудников')
    assert.equal(formatStaffCount(null), 'Нет данных')
  })
})

describe('Отметки автоматической проверки', () => {
  it('До раскрытия показывает первые три тона по приоритету', () => {
    const neutral = { text: 'Сведения о компании', tone: 'neutral' }
    const critical = { text: 'Критическая отметка', tone: 'critical' }
    const positive = { text: 'Активность в течение года', tone: 'positive' }
    const warning = { text: 'Требуется внимание', tone: 'warning' }
    const checks = [neutral, warning, positive, critical]

    assert.deepEqual(getVisibleChecks(checks), { visible: [critical, warning, positive], extraCount: 1 })
    assert.deepEqual(getVisibleChecks(checks, true), { visible: [critical, warning, positive, neutral], extraCount: 1 })
    assert.deepEqual(getVisibleChecks([]), { visible: [], extraCount: 0 })
    assert.deepEqual(getVisibleChecks([neutral]), { visible: [neutral], extraCount: 0 })
  })

  it('Сохраняет порядок выгрузки внутри тона и исходный массив', () => {
    const firstWarning = { text: 'Первое предупреждение', tone: 'warning' }
    const secondWarning = { text: 'Второе предупреждение', tone: 'warning' }
    const critical = { text: 'Критическая отметка', tone: 'critical' }
    const checks = [firstWarning, critical, secondWarning]

    assert.deepEqual(getVisibleChecks(checks).visible, [critical, firstWarning, secondWarning])
    assert.deepEqual(checks, [firstWarning, critical, secondWarning])
  })

  it('Приводит неизвестные и пустые тона к нейтральному и сохраняет порядок выгрузки', () => {
    const warning = { text: 'Требуется внимание', tone: 'warning' }
    const neutral = { text: 'Нейтральная отметка', tone: 'neutral' }
    const checks = [
      { text: 'Неизвестный тон', tone: 'info' },
      warning,
      neutral,
      { text: 'Пустой тон', tone: '' },
      { text: 'Тон не передан' },
      { text: 'Имя свойства прототипа', tone: 'constructor' },
    ]

    assert.deepEqual(getVisibleChecks(checks, true), {
      visible: [
        warning,
        { text: 'Неизвестный тон', tone: 'neutral' },
        neutral,
        { text: 'Пустой тон', tone: 'neutral' },
        { text: 'Тон не передан', tone: 'neutral' },
        { text: 'Имя свойства прототипа', tone: 'neutral' },
      ],
      extraCount: 3,
    })
  })

  it('Возвращает пустой список для отсутствующих отметок и других значений вне массива', () => {
    for (const checks of [null, undefined, {}, 'отметка']) {
      assert.deepEqual(getVisibleChecks(checks), { visible: [], extraCount: 0 })
    }
  })
})

describe('Состояния вкладки «Контур.Фокус»', () => {
  const report = { reportDate: '2026-12-17' }

  it('Принимает состояние от сервера как есть, отчёт нужен только для «ready»', () => {
    for (const status of ['no-inn', 'empty', 'loading', 'unavailable', 'forbidden', 'unsupported', 'error']) {
      assert.equal(getFocusState({ status }), status)
      assert.equal(getFocusState({ status, report }), status, 'отчёт не меняет состояние-сообщение')
    }
    assert.equal(getFocusState({ status: 'ready', report }), 'ready')
    assert.equal(getFocusState({ status: 'ready' }), 'empty')
    assert.equal(getFocusState({ status: 'ready', report: null }), 'empty')
  })

  it('Без переданного статуса и при неизвестном статусе определяет состояние по отчёту, ИНН не нужен', () => {
    for (const status of [undefined, null, 'неизвестно', '', 'constructor', 'not-found', 'ambiguous']) {
      assert.equal(getFocusState({ status }), 'empty')
      assert.equal(getFocusState({ status, report }), 'ready')
    }
    assert.equal(getFocusState({}), 'empty')
    assert.equal(getFocusState({ report }), 'ready')
    // Прежний вход со снимком ИНН больше не выбирает «no-inn»: это решает сервер.
    assert.equal(getFocusState({ inn: '' }), 'empty')
  })

  it('Возвращает утверждённые сообщения состояний; «not-found» и «ambiguous» этапа 1 убраны', () => {
    assert.deepEqual(FOCUS_STATE_TEXT, {
      'no-inn': 'В карточке не указан ИНН. Он нужен для сопоставления с отчётом.',
      empty: 'В общем реестре пока нет отчёта Контур.Фокуса.',
      loading: 'Загружаем отчёт…',
      unavailable: 'Карточка недоступна: возможно, её уже удалили.',
      forbidden: 'Нет прав на просмотр отчёта Контур.Фокуса.',
      unsupported: 'Отчёты Контур.Фокуса доступны в новом портале.',
      error: 'Не удалось прочитать отчёт Контур.Фокуса.',
    })
    assert.equal(Object.hasOwn(FOCUS_STATE_TEXT, 'not-found'), false)
    assert.equal(Object.hasOwn(FOCUS_STATE_TEXT, 'ambiguous'), false)
  })
})

describe('Источник отчёта: вид выгрузки', () => {
  it('«company» — карточка компании; нет ключа (отчёт старого сервера), другое значение и неверный тип — реестр', () => {
    assert.equal(sourceKind({ kind: 'company' }), 'company')
    assert.equal(sourceKind({ kind: 'registry' }), 'registry')
    for (const source of [{}, { kind: 'другое' }, { kind: 5 }, { kind: null }, { kind: ['company'] }, null, undefined, 'company', []]) assert.equal(sourceKind(source), 'registry', String(JSON.stringify(source)))
  })

  it('Подпись источника под подвкладкой: «Карточка компании от …» / «Реестр от …»; даты нет или она не ГГГГ-ММ-ДД — без неё', () => {
    assert.equal(sourceLabel('company', '2026-12-22'), 'Карточка компании от 22.12.2026')
    assert.equal(sourceLabel('registry', '2026-12-18'), 'Реестр от 18.12.2026')
    assert.equal(sourceLabel('другое', '2026-12-18'), 'Реестр от 18.12.2026')
    assert.equal(sourceLabel('company', null), 'Карточка компании')
    assert.equal(sourceLabel('company', '22.12.2026'), 'Карточка компании')
  })
})

describe('Расширенные сведения: нормализация', () => {
  it('Нет сведений или не объект — null; пустой объект — полная форма: поля null, списки []', () => {
    for (const raw of [null, undefined, 'строка', 5, true, [], [{}]]) assert.equal(normalizeDetails(raw), null)
    const empty = normalizeDetails({})
    assert.equal(empty.version, null)
    assert.equal(empty.reportDate, null)
    assert.equal(empty.registryDate, null)
    assert.deepEqual(empty.sources, {})
    assert.deepEqual(empty.contacts, { address: null, addressSince: null, addressFirstRecordAt: null, phones: [], emails: [], sites: [] })
    assert.deepEqual(empty.finance, { years: [], rows: [], notes: [] })
    assert.deepEqual(empty.taxDebts, { periods: [], rows: [], notes: [] })
    assert.deepEqual(empty.arbitration, { plaintiff: [], defendant: [] })
    assert.deepEqual(empty.ekg, { grade: null, status: null, score: null, ecology: null, staff: null, state: null, sourceUrl: null, note: null })
    assert.deepEqual(empty.procurement.supplierContracts, { amountRub: null, count: null })
    for (const key of [
      'lists', 'heads', 'founders', 'owners', 'okvedExtra', 'bankAccounts', 'staff', 'statistics', 'leasing', 'licenses', 'sro', 'warnings', 'recordDates',
      'formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'predecessors', 'successors', 'formerAddresses',
    ]) assert.deepEqual(empty[key], [], key)
    assert.deepEqual([empty.taxOffice, empty.notes, empty.caseTextsOmitted], [null, null, false])
    assert.deepEqual(empty.truncated, {})
  })

  it('Нормальные сведения проходят без потерь; значения неверного типа становятся null, неполные записи отбрасываются', () => {
    const good = normalizeDetails({
      version: 1, reportDate: '2026-12-22', lists: ['Список'], heads: [{ position: 'Директор', name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29' }],
      founders: [{ name: 'Петров Пётр Петрович', sharePercent: 33.33, amountRub: 5000 }], finance: { years: [2024, 2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2024: 1, 2025: -2 } }] },
      taxDebts: { periods: ['2026-10', '2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 77 } }] }, taxBurden: { years: [2025], rows: [{ name: 'Нагрузка', values: { 2025: '3,50 %' } }] },
      arbitration: { plaintiff: [{ date: '2026-01-15', number: 'А40-1/2026', amountRub: 1000 }], defendant: [] }, ekg: { grade: 'BB', score: 61 }, truncated: { 'arbitration.plaintiff': 340 },
    })
    const link = (patch) => ({ name: null, inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null, group: null, note: null, ...patch })
    assert.equal(good.version, 1)
    assert.deepEqual(good.heads, [{ position: 'Директор', ...link({ name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29' }) }])
    assert.deepEqual(good.founders[0], link({ name: 'Петров Пётр Петрович', sharePercent: 33.33, amountRub: 5000 }))
    assert.deepEqual(good.finance, { years: [2024, 2025], rows: [{ form: 1, code: '1600', name: 'Баланс', group: null, values: { 2024: 1, 2025: -2 }, startValues: {} }], notes: [] })
    assert.deepEqual(good.taxDebts.rows[0].values, { '2026-11': 77 })
    assert.deepEqual(good.taxBurden.rows[0].values, { 2025: '3,50 %' })
    assert.deepEqual(good.arbitration.plaintiff, [{
      date: '2026-01-15', number: 'А40-1/2026', category: null, amountRub: 1000, status: null,
      plaintiffs: [], defendants: [], thirdParties: [], interestedParties: [], instances: null, annotation: null, note: null,
    }])
    assert.equal(good.ekg.grade, 'BB')
    assert.deepEqual(good.truncated, { 'arbitration.plaintiff': 340 })

    const bad = normalizeDetails({
      reportDate: '22.12.2026', contacts: { address: 5, phones: 'один', emails: [null, 'ok@example.invalid', 7, ''] }, heads: [null, 'строка', {}, { name: 5 }, { name: ' Иванов ' }],
      founders: [{ name: 'А', sharePercent: '50', amountRub: Number.NaN }], staff: [{ year: 'вчера', headcount: Infinity }],
      finance: { years: [2025, '2025', 1700, null], rows: [{ form: 1, name: 'Баланс', values: { 2025: 'много', 1700: 5, 2020: 4 } }, { form: 12, name: 'Не та форма' }, { name: 'Без формы' }, null] },
      taxDebts: { periods: ['2026-13', '2026-02'], rows: [{ name: 'Долг', values: { '2026-02': 10, '2026-13': 99 } }] }, ekg: { grade: 7, score: '49' }, truncated: { a: -1, b: 'x', c: 4 },
    })
    assert.equal(bad.reportDate, null)
    assert.deepEqual(bad.contacts, { address: null, addressSince: null, addressFirstRecordAt: null, phones: [], emails: ['ok@example.invalid'], sites: [] })
    assert.deepEqual(bad.heads, [{ position: null, ...link({ name: 'Иванов' }) }])
    assert.deepEqual(bad.founders, [link({ name: 'А' })])
    assert.deepEqual(bad.staff, [])
    assert.deepEqual(bad.finance, { years: [2025], rows: [{ form: 1, code: null, name: 'Баланс', group: null, values: {}, startValues: {} }], notes: [] })
    assert.deepEqual(bad.taxDebts, { periods: ['2026-02'], rows: [{ name: 'Долг', values: { '2026-02': 10 } }], notes: [] })
    assert.equal(bad.ekg.grade, null)
    assert.equal(bad.ekg.score, null)
    assert.deepEqual(bad.truncated, { c: 4 })
  })

  it('Адрес первоисточника ЭКГ — только https; источники — только «registry» и «company»; дела несут стороны и тексты с переносами', () => {
    for (const bad of ['http://example.invalid', 'javascript:alert(1)', '//x', 5]) assert.equal(normalizeDetails({ ekg: { sourceUrl: bad } }).ekg.sourceUrl, null, String(bad))
    assert.equal(normalizeDetails({ ekg: { sourceUrl: 'https://example.invalid/a' } }).ekg.sourceUrl, 'https://example.invalid/a')
    assert.deepEqual(normalizeDetails({ sources: { heads: 'registry', lists: 'x', fns: 'company' } }).sources, { heads: 'registry', fns: 'company' })
    const item = normalizeDetails({ arbitration: { defendant: [{ number: '1', plaintiffs: [{ name: 'А', inn: '1' }, {}, null], annotation: 'раз\nдва' }] } }).arbitration.defendant[0]
    assert.deepEqual(item.plaintiffs, [{ name: 'А', inn: '1', ogrn: null }])
    assert.equal(item.annotation, 'раз\nдва')
  })
})
