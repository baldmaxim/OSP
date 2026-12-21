// Срок приёма «до дд.мм.гггг» (src/utils/dateRange.js: formatUntilDate) — столбец «Приём КП» в реестре кабинета подрядчика и на
// /public/tenders (решение 18.12.2026: везде одинаково, с годом). Без браузера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatUntilDate, formatDateRange } from '../../src/utils/dateRange.js'

describe('Срок «до дд.мм.гггг»', () => {
  it('дата из базы — «до дд.мм.гггг» с годом, ведущие нули сохраняются', () => {
    assert.equal(formatUntilDate('2026-11-30'), 'до 30.11.2026')
    assert.equal(formatUntilDate('2026-06-05'), 'до 05.06.2026')
    assert.equal(formatUntilDate('2027-01-01'), 'до 01.01.2027')
  })

  it('метка времени — по первым десяти знакам, без сдвига часового пояса', () => {
    assert.equal(formatUntilDate('2026-12-31T23:30:00Z'), 'до 31.12.2026')
    assert.equal(formatUntilDate('2026-12-31 23:30:00+00'), 'до 31.12.2026')
  })

  it('нет даты или она не разобрана — пустая строка (знак «—» подставляет ячейка)', () => {
    for (const bad of [null, undefined, '', '   ', 'завтра', '30.11.2026', '2026-11', 0]) {
      assert.equal(formatUntilDate(bad), '', String(bad))
    }
  })

  it('совпадает с «до …» диапазона без начала; прежний вид диапазона не менялся', () => {
    assert.equal(formatUntilDate('2026-11-30'), formatDateRange(null, '2026-11-30'))
    assert.equal(formatDateRange('2026-10-20', '2026-11-30'), '20.10 — 30.11.2026')
    assert.equal(formatDateRange('2025-12-20', '2026-01-15'), '20.12.2025 — 15.01.2026')
  })
})
