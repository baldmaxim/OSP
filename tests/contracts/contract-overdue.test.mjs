// Правило «Просрочено» (src/utils/contractOverdue.js): плановая дата подписания в прошлом и статус не «Завершено».
// Одно правило на карточку договора (вкладка «Работа юриста») и реестр.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isContractOverdue, todayIso } from '../../src/utils/contractOverdue.js'

const TODAY = '2026-12-18'

describe('isContractOverdue: «Просрочено»', () => {
  it('дата в прошлом и документ не завершён — просрочено', () => {
    for (const status of ['new_request', 'in_work', 'awaiting_paper_sign', 'paused']) {
      assert.equal(isContractOverdue({ signed_date: '2026-12-17', status }, TODAY), true, status)
    }
  })

  it('«Завершено» не просрочено, как бы давно ни прошла дата', () => {
    assert.equal(isContractOverdue({ signed_date: '2020-01-01', status: 'completed' }, TODAY), false)
  })

  it('сегодня и будущее — не просрочено; граница — строго «раньше сегодняшнего»', () => {
    assert.equal(isContractOverdue({ signed_date: TODAY, status: 'in_work' }, TODAY), false, 'сегодня — ещё не просрочено')
    assert.equal(isContractOverdue({ signed_date: '2026-12-19', status: 'in_work' }, TODAY), false)
    assert.equal(isContractOverdue({ signed_date: '2999-01-01', status: 'in_work' }, TODAY), false)
  })

  it('нет плановой даты, пустая строка или нет документа — не просрочено', () => {
    assert.equal(isContractOverdue({ status: 'in_work' }, TODAY), false)
    assert.equal(isContractOverdue({ signed_date: null, status: 'in_work' }, TODAY), false)
    assert.equal(isContractOverdue({ signed_date: '', status: 'in_work' }, TODAY), false)
    assert.equal(isContractOverdue(null, TODAY), false)
    assert.equal(isContractOverdue(undefined, TODAY), false)
  })

  it('дата со временем сравнивается по дню; статус не задан — как не завершён', () => {
    assert.equal(isContractOverdue({ signed_date: '2026-12-17T23:59:00+00:00', status: 'in_work' }, TODAY), true)
    assert.equal(isContractOverdue({ signed_date: '2026-12-18T00:00:00+00:00', status: 'in_work' }, TODAY), false)
    assert.equal(isContractOverdue({ signed_date: '2026-01-01' }, TODAY), true)
  })

  it('без второго аргумента «сегодня» — дата по UTC, как считал реестр', () => {
    assert.match(todayIso(), /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(todayIso(), new Date().toISOString().slice(0, 10))
    assert.equal(isContractOverdue({ signed_date: '2000-01-01', status: 'in_work' }), true)
    assert.equal(isContractOverdue({ signed_date: '2999-01-01', status: 'in_work' }), false)
  })
})
