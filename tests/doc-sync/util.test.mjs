// Прерываемая пауза (util.js, sleep): нарезка длинных пауз под предел таймера Node и остановка по сигналу.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AbortedError, MAX_TIMER_MS, sleep } from '../../clients/doc-sync/lib/util.js'

// Подменные таймеры: запоминают запрошенные задержки и срабатывают сразу, без ожидания.
function fakeTimers() {
  const delays = []
  const cleared = []
  let nextId = 1
  return {
    delays,
    cleared,
    setTimer: (fn, ms) => {
      delays.push(ms)
      const id = nextId++
      queueMicrotask(() => { if (!cleared.includes(id)) fn() })
      return id
    },
    clearTimer: (id) => { cleared.push(id) },
  }
}

describe('sleep: длинные паузы', () => {
  it('пауза свыше предела таймера (2^31−1 мс) ждётся кусками, каждый не больше предела; сумма равна запрошенной', async () => {
    const timers = fakeTimers()
    const total = MAX_TIMER_MS * 2 + 12_345
    await sleep(total, undefined, timers)
    assert.deepEqual(timers.delays, [MAX_TIMER_MS, MAX_TIMER_MS, 12_345])
    assert.equal(timers.delays.reduce((a, b) => a + b, 0), total)
    assert.ok(timers.delays.every((ms) => ms <= MAX_TIMER_MS && ms >= 1))
  })

  it('обычная, нулевая, отрицательная и нечисловая пауза — один таймер без искажения', async () => {
    for (const [ms, expected] of [[5000, 5000], [0, 0], [-10, 0], [NaN, 0]]) {
      const timers = fakeTimers()
      await sleep(ms, undefined, timers)
      assert.deepEqual(timers.delays, [expected], String(ms))
    }
    assert.equal(MAX_TIMER_MS, 2 ** 31 - 1)
  })

  it('без подмены таймеров пауза в сутки не вырождается в 1 мс (настоящий setTimeout вызывается с допустимым значением)', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const waiting = sleep(24 * 3600 * 1000, controller.signal)
    setTimeout(() => controller.abort(), 60)
    await assert.rejects(waiting, AbortedError)
    assert.ok(Date.now() - started < 2000)
  })

  it('сигнал прерывает паузу на любом куске и снимает таймер; уже поданный сигнал — сразу отказ', async () => {
    const timers = fakeTimers()
    const controller = new AbortController()
    const setTimer = (fn, ms) => {
      const id = timers.setTimer(() => {}, ms)
      if (timers.delays.length === 2) controller.abort()
      queueMicrotask(() => { if (!timers.cleared.includes(id)) fn() })
      return id
    }
    await assert.rejects(sleep(MAX_TIMER_MS * 3, controller.signal, { setTimer, clearTimer: timers.clearTimer }), AbortedError)
    assert.equal(timers.cleared.length, 1)
    const aborted = new AbortController()
    aborted.abort()
    await assert.rejects(sleep(10, aborted.signal), AbortedError)
  })
})
