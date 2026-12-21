// Воркер импорта «Контур.Фокус» без базы: подставные хранилище и граница. Здесь — то, что не требует PostgreSQL: подписки паузы повтора на остановку
// службы, классификация сбоев применения (временная неготовность базы и прочее) и коды при исчерпании лимитов. Очередь и применение на настоящей
// базе — focus-import-db.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { getEventListeners } from 'node:events'
import { createFocusImportWorker, unavailable } from '../../server/osp-api/src/lib/focusImportWorker.js'
import { parsedBook } from './lib/focus-rows.mjs'

const err = (code, message = 'test: сбой') => Object.assign(new Error(message), { code })

// Хранилище, у которого apply отвечает по сценарию (очередь исходов), а запись состояния запоминается.
function fakeStore({ outcomes, job = {} }) {
  const calls = []
  let given = false
  const store = {
    calls,
    hasWork: async () => !given,
    claim: async () => {
      if (given) return null
      given = true
      return { id: 'job-1', owner: { type: 'apiKey', id: 'key' }, reportDate: '2026-12-10', fileName: 'a.xlsx', bytes: Buffer.from('x'), attempts: 1, maxAttempts: 3, leaseToken: 't', deferrals: 0, ...job }
    },
    apply: async () => {
      const next = outcomes.shift()
      if (next instanceof Error) throw next
      return next
    },
    extendLease: async () => { calls.push(['extendLease']); return true },
    requeue: async (j, opts) => { calls.push(['requeue', opts]); return true },
    fail: async (j, code) => { calls.push(['fail', code]); return true },
    outcome: async () => null,
    cleanup: async () => ({ failed: 0, removed: 0 }),
  }
  return store
}
const make = (store, options = {}) => createFocusImportWorker({
  store, gate: { enabled: true, resolve: () => ({ ok: true }) }, isReadOnly: () => false,
  parseChild: async () => parsedBook([]), options: { slotWaitMs: 200, retryDelaysMs: [0, 0], applyRetryDelaysMs: [1], cleanupEveryMs: 1e12, maxJobsPerTick: 1, ...options },
})
const SUCCESS = { outcome: 'succeeded', counts: { rows: 0, updated: 0, unchanged: 0, skippedRows: 0 } }

describe('воркер импорта «Контур.Фокус»: паузы повтора', () => {
  it('подписки на остановку службы не копятся: после многих пауз слушателей abort нет; остановка прерывает паузу сразу', async () => {
    // Таймер паузы не держит процесс (unref, как в службе, где процесс живёт и так): в тесте процесс держим сами.
    const keepAlive = setInterval(() => {}, 1000)
    try {
    const Original = globalThis.AbortController
    let captured
    globalThis.AbortController = class extends Original { constructor() { super(); captured = this } }
    let worker
    try {
      const busy = Array.from({ length: 40 }, () => err('busy'))
      worker = make(fakeStore({ outcomes: [...busy, SUCCESS] }), { applyRetryDelaysMs: Array(40).fill(1) })
    } finally { globalThis.AbortController = Original }
    assert.ok(captured, 'сигнал воркера перехвачен')
    const stats = await worker.tick()
    assert.deepEqual(stats.outcomes, ['succeeded'])
    assert.equal(getEventListeners(captured.signal, 'abort').length, 0, '40 пауз не оставили ни одной подписки')

    // Остановка во время длинной паузы: пауза и задание завершаются сразу, подписка снимается.
    let captured2
    globalThis.AbortController = class extends Original { constructor() { super(); captured2 = this } }
    let slow
    try { slow = make(fakeStore({ outcomes: [err('busy'), err('busy')] }), { applyRetryDelaysMs: [60_000, 60_000], stopWaitMs: 5000 }) } finally { globalThis.AbortController = Original }
    const ticking = slow.tick()
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(getEventListeners(captured2.signal, 'abort').length, 1, 'идёт одна пауза')
    const started = Date.now()
    await slow.stop()
    const stats2 = await ticking
    assert.ok(Date.now() - started < 3000, 'остановка не ждёт конца паузы')
    assert.deepEqual(stats2.outcomes, ['deferred'], 'прерванное повторами задание уходит в очередь с отложением')
    assert.equal(getEventListeners(captured2.signal, 'abort').length, 0)
    } finally { clearInterval(keepAlive) }
  })
})

describe('воркер импорта «Контур.Фокус»: сбои применения', () => {
  it('unavailable(): обрывы и нехватка ресурсов сервера — временная неготовность; ошибки запроса и данных — нет', () => {
    const yes = ['08006', '08000', '57P01', '57P02', '57P03', '25006', 'ECONNRESET', 'ETIMEDOUT', 'OSP_UNAVAILABLE', 'OSP_DB_WATCHDOG',
      '53100', '53200', '53300', '53400', '58000', '58030', '57P04', '57P05', '25P03', 'OSP_DB_STALE']
    for (const code of yes) assert.equal(unavailable(err(code)), true, code)
    const no = ['57014', '40001', '40P01', '55P03', '23505', '23514', '22P02', '42P01', '42703', 'P0001', 'XX000', '', undefined]
    for (const code of no) assert.equal(unavailable(err(code)), false, String(code))
    assert.equal(unavailable(new Error('Connection terminated unexpectedly')), true, 'обрыв без SQLSTATE (текст драйвера)')
    assert.equal(unavailable(null), false)
  })

  it('каждый код временной неготовности возвращает задание в очередь с попыткой и отложением; по исчерпании лимита — apply_unavailable, а не apply_busy', async () => {
    for (const code of ['08006', '53300', '53200', '53100', '58030', '57P04', '57P05', '25P03', 'OSP_DB_STALE', 'OSP_UNAVAILABLE']) {
      const again = fakeStore({ outcomes: [err(code)] })
      assert.deepEqual((await make(again).tick()).outcomes, ['deferred'], code)
      assert.deepEqual(again.calls, [['requeue', { delayMs: 5000, refund: true, deferral: true }]], code)
      const exhausted = fakeStore({ outcomes: [err(code)], job: { deferrals: 20 } })
      assert.deepEqual((await make(exhausted).tick()).outcomes, ['failed'], code)
      assert.deepEqual(exhausted.calls, [['fail', 'apply_unavailable']], code)
    }
    // Занятые карточки по исчерпании лимита — по-прежнему apply_busy.
    const busy = fakeStore({ outcomes: [err('busy')], job: { deferrals: 20 } })
    assert.deepEqual((await make(busy, { applyRetryDelaysMs: [] }).tick()).outcomes, ['failed'])
    assert.deepEqual(busy.calls, [['fail', 'apply_busy']])
    // Лимит отложений общий: обрыв после занятых карточек считает то же число отложений (deferrals приходит из задания).
    const mixed = fakeStore({ outcomes: [err('08006')], job: { deferrals: 19 } })
    assert.deepEqual((await make(mixed).tick()).outcomes, ['deferred'])
  })

  it('прочие сбои (тайм-аут, взаимная блокировка, ошибка кода): повтор с задержкой БЕЗ возврата попытки, на последней попытке — apply_failed', async () => {
    for (const code of ['57014', '40001', '40P01', 'XX000']) {
      const first = fakeStore({ outcomes: [err(code)], job: { attempts: 1 } })
      assert.deepEqual((await make(first, { retryDelaysMs: [60000, 300000] }).tick()).outcomes, ['requeued'], code)
      assert.deepEqual(first.calls, [['requeue', { delayMs: 60000 }]], `${code}: попытка не возвращается (refund не передан)`)
      const second = fakeStore({ outcomes: [err(code)], job: { attempts: 2 } })
      await make(second, { retryDelaysMs: [60000, 300000] }).tick()
      assert.deepEqual(second.calls, [['requeue', { delayMs: 300000 }]], code)
      const last = fakeStore({ outcomes: [err(code)], job: { attempts: 3 } })
      assert.deepEqual((await make(last).tick()).outcomes, ['failed'], code)
      assert.deepEqual(last.calls, [['fail', 'apply_failed']], code)
    }
  })
})
