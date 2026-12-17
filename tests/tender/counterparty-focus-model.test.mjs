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
  const inn = '0123456789'

  it('Выбирает состояние по ИНН и наличию отчёта', () => {
    for (const missing of [undefined, null, '', ' \t\n']) {
      assert.equal(getFocusState({ inn: missing }), 'no-inn')
      assert.equal(getFocusState({ inn: missing, report }), 'no-inn')
    }
    assert.equal(getFocusState({ inn }), 'empty')
    assert.equal(getFocusState({ inn, report }), 'ready')
  })

  it('Учитывает переданное состояние и наличие отчёта для заполненного вида', () => {
    for (const status of ['no-inn', 'empty', 'loading', 'not-found', 'ambiguous', 'error']) {
      assert.equal(getFocusState({ inn, status, report }), status)
    }
    assert.equal(getFocusState({ status: 'loading' }), 'loading')
    assert.equal(getFocusState({ status: 'ready', report }), 'ready')
    assert.equal(getFocusState({ inn, status: 'ready' }), 'empty')
  })

  it('Определяет состояние по ИНН и отчёту при неизвестном статусе', () => {
    for (const status of ['неизвестно', '', 'constructor']) {
      assert.equal(getFocusState({ status, report }), 'no-inn')
      assert.equal(getFocusState({ inn, status }), 'empty')
      assert.equal(getFocusState({ inn, status, report }), 'ready')
    }
  })

  it('Возвращает утверждённые сообщения состояний', () => {
    assert.deepEqual(FOCUS_STATE_TEXT, {
      'no-inn': 'В карточке не указан ИНН. Он нужен для сопоставления с отчётом.',
      empty: 'В общем реестре пока нет отчёта Контур.Фокуса.',
      loading: 'Загружаем отчёт…',
      'not-found': 'В выгрузке нет записи с ИНН этого контрагента.',
      ambiguous: 'По этому ИНН найдено несколько совпадений. Требуется сверка реквизитов.',
      error: 'Не удалось прочитать отчёт Контур.Фокуса.',
    })
  })
})
