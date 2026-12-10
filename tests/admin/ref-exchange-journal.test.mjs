// Обмен справочников: журнал загрузок — итоги и поиск недавней загрузки для проверки перед повтором записи (src/utils/refExchange/journal.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { JOURNAL_HIT_WINDOW_MS, findRecentImport, importSummary } from '../../src/utils/refExchange/journal.js'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const at = (minutes) => new Date(NOW - minutes * 60000).toISOString()
const row = (over) => ({ id: 'r', kind: 'kp_rates', file_name: 'книга.xlsx', status: 'applied', created_at: at(2), added: 1, updated: 2, unchanged: 3, excluded: 0, ...over })

describe('Журнал загрузок: подписи и поиск недавней загрузки', () => {
  it('итоги одной строкой; «исключено» — только если было', () => {
    assert.equal(importSummary(row()), 'добавлено 1 · изменено 2 · без изменений 3')
    assert.equal(importSummary(row({ excluded: 4 })), 'добавлено 1 · изменено 2 · без изменений 3 · исключено 4')
    assert.equal(importSummary({}), 'добавлено 0 · изменено 0 · без изменений 0')
  })

  it('нашлась загрузка того же вида и с тем же именем файла за последние 15 минут; другой вид, другое имя и старые — нет', () => {
    assert.equal(JOURNAL_HIT_WINDOW_MS, 15 * 60 * 1000)
    const mine = row({ id: 'mine' })
    const opts = { kind: 'kp_rates', fileName: 'книга.xlsx', now: NOW }
    assert.equal(findRecentImport([row({ id: 'other-kind', kind: 'objects' }), row({ id: 'other-name', file_name: 'иной.xlsx' }), mine], opts)?.id, 'mine')
    assert.equal(findRecentImport([row({ created_at: at(15) })], opts)?.id, 'r', 'ровно 15 минут — ещё внутри окна')
    assert.equal(findRecentImport([row({ created_at: at(16) })], opts), null)
    assert.equal(findRecentImport([row({ kind: 'objects' })], opts), null)
    assert.equal(findRecentImport([row({ file_name: 'иной.xlsx' })], opts), null)
    assert.equal(findRecentImport([], opts), null)
    assert.equal(findRecentImport(undefined, opts), null)
    assert.equal(findRecentImport([row({ created_at: 'не дата' })], opts), null)
  })

  it('отменённая загрузка тоже показывается (состояние видно в окне); берётся самая новая из подходящих', () => {
    const hit = findRecentImport([row({ id: 'new', created_at: at(1) }), row({ id: 'old', created_at: at(9), status: 'reverted' })], { kind: 'kp_rates', fileName: 'книга.xlsx', now: NOW })
    assert.equal(hit.id, 'new')
    assert.equal(findRecentImport([row({ id: 'rev', status: 'reverted' })], { kind: 'kp_rates', fileName: 'книга.xlsx', now: NOW }).status, 'reverted')
  })
})
