// Опрос по узкому контракту store/runtime; тесты не ходят к чужим системам и не создают связей.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createEstimatLiveJobs } from '../../server/osp-api/src/lib/estimatLiveJobs.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const target = (n, extra = {}) => ({ sourceVorId: id(n), projectId: id(20), estimateId: id(21), hasPayload: true,
  etag: 'W/"tag"', intervalMultiplier: 1, ...extra })
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const fault = (code, extra = {}) => Object.assign(new Error('Содержимое ошибки не журналировать'), { code, ...extra })

function fixtures(due = [target(1), target(2)]) {
  let now = Date.parse('2026-12-11T10:00:00Z')
  const controller = new AbortController()
  const state = { due, calls: [], writes: [], active: true, readOnly: false, listCount: 0, log: [], failSchema: 0, result: new Map() }
  const runtime = {
    abortSignal: controller.signal,
    config: { liveIntervalSec: 300 },
    capability: { active: () => state.active, liveSchemaFailed: () => { state.failSchema++; state.active = false } },
    async readContent(vorId, args, consume) {
      assert.equal(typeof args.canStart, 'function')
      if (!args.canStart()) throw fault('integration_disabled')
      state.calls.push({ vorId, etag: args.etag })
      const checkedAt = new Date(now)
      const result = state.result.get(vorId)
      if (result instanceof Error) {
        if (!result.beforeRequest) result.checkedAt = checkedAt
        throw result
      }
      return consume(result ?? { notModified: false, etag: '"new"', data: { vorId } }, { checkedAt, signal: args.signal })
    },
  }
  let applied = true
  const store = {
    async listDue({ limit }) {
      assert.equal(limit, 20)
      state.listCount++
      return state.due
    },
    async saveContent(t, data, opts) { state.writes.push({ kind: 'save', t, data, opts }); return applied },
    async markNotModified(t, opts) { state.writes.push({ kind: '304', t, opts }); return applied },
    async markFailure(t, opts) { state.writes.push({ kind: 'failure', t, opts }); return applied },
  }
  const jobs = createEstimatLiveJobs({ runtime, store, isReadOnly: () => state.readOnly, now: () => now,
    log: { warn: (...args) => state.log.push(args) }, tickMs: 10 })
  return { state, runtime, store, jobs, advance: ms => { now += ms }, time: () => now,
    setApplied: yes => { applied = yes }, stopRuntime: () => controller.abort() }
}

describe('Живые ВОР: одиночный последовательный опрос', () => {
  it('один GET на источник, лимит 20, безопасный ETag, 304 и 200 с checkedAt и signal', async () => {
    const f = fixtures([target(1), target(1), target(2, { hasPayload: false }),
      target(3, { etag: '*' }), ...Array.from({ length: 30 }, (_, i) => target(i + 4))])
    f.state.result.set(id(1), { notModified: true, etag: 'W/"tag"', data: null })
    const stats = await f.jobs.tick()
    assert.equal(stats.attempted, 19)
    assert.equal(stats.applied, 19)
    assert.deepEqual(f.state.calls.slice(0, 3), [
      { vorId: id(1), etag: 'W/"tag"' }, { vorId: id(2), etag: null }, { vorId: id(3), etag: null },
    ])
    assert.equal(f.state.writes[0].kind, '304')
    assert.equal(f.state.writes[1].kind, 'save')
    for (const w of f.state.writes) {
      assert.equal(w.opts.checkedAt.getTime(), f.time())
      assert.equal(w.opts.intervalSec, 300)
      assert.equal(w.opts.signal.aborted, false)
    }
    await f.jobs.stop()
  })
  it('false от SQL не превращается в ошибку/повтор/успешную запись', async () => {
    const f = fixtures()
    f.setApplied(false)
    assert.deepEqual(await f.jobs.tick(), { attempted: 2, applied: 0, failed: 0 })
    assert.deepEqual(f.state.writes.map(x => x.kind), ['save','save'])
    await f.jobs.stop()
  })
  it('отказы имеют статус и безопасный код, прежний снимок не переписывается', async () => {
    const f = fixtures(Array.from({ length: 5 }, (_, i) => target(i + 1)))
    const cases = [
      [fault('not_found', { status: 404, apiError: 'not_found', tenderError: 'source_not_found' }), 'not_found', 'not_found'],
      [fault('rejected', { status: 409, apiError: 'vor_selection_unknown', tenderError: 'source_selection_unknown' }), 'selection_unknown', 'vor_selection_unknown'],
      [fault('scope', { status: 403, apiError: 'insufficient_scope' }), 'forbidden', 'insufficient_scope'],
      [fault('too_large', { tenderError: 'source_too_large' }), 'error', 'source_too_large'],
      [fault('untrusted-code!'), 'error', 'error'],
    ]
    for (let i = 0; i < cases.length; i++) f.state.result.set(id(i + 1), cases[i][0])
    assert.deepEqual(await f.jobs.tick(), { attempted: 5, applied: 0, failed: 5 })
    assert.deepEqual(f.state.writes.map(w => [w.kind, w.opts.status, w.opts.errorCode]),
      cases.map(x => ['failure', ...x.slice(1)]))
    assert.equal(f.state.log.length, 0)
    await f.jobs.stop()
  })
  it('cache_corrupt от проверки предыдущего снимка: только markFailure, затем store предлагает полный GET', async () => {
    const f = fixtures([target(1)])
    f.state.result.set(id(1), { notModified: true, etag: 'W/"tag"', data: null })
    f.store.markNotModified = async () => { throw fault('cache_corrupt') }
    assert.deepEqual(await f.jobs.tick(), { attempted: 1, applied: 0, failed: 1 })
    assert.equal(f.state.writes[0].opts.errorCode, 'cache_corrupt')
    f.state.due = [target(1, { etag: null })]
    f.state.result.delete(id(1))
    f.advance(60_000)
    await f.jobs.tick()
    assert.equal(f.state.calls.at(-1).etag, null)
    assert.equal(f.state.writes.at(-1).kind, 'save')
    await f.jobs.stop()
  })
  it('тайм-аут тела 503 сохраняет Retry-After, прекращает обход; другой vorId не заменяет снимок', async () => {
    const f = fixtures()
    f.state.result.set(id(1), fault('timeout', { status: 503, retryAfterMs: 3_600_000 }))
    await f.jobs.tick()
    assert.equal(f.state.writes[0].opts.retryAfterMs, 3_600_000)
    assert.equal(f.state.writes[0].opts.errorCode, 'timeout')
    assert.equal(f.state.calls.length, 1)
    f.advance(3_599_999)
    await f.jobs.tick()
    assert.equal(f.state.calls.length, 1)
    f.advance(1)
    f.state.result.set(id(1), fault('source_mismatch', { tenderError: 'project_mismatch' }))
    await f.jobs.tick()
    assert.equal(f.state.writes[1].kind, 'failure')
    assert.equal(f.state.writes[1].opts.errorCode, 'source_mismatch')
    assert.equal(f.state.writes[1].opts.status, 'error')
    await f.jobs.stop()
  })
  for (const [status, code, apiError] of [[429, 'rate_limited', 'rate_limited'], [503, 'http', 'database_busy']]) {
    it(`${status}: Retry-After не режется backoff, весь следующий тик отложен, остаток списка не читается`, async () => {
      const f = fixtures()
      f.state.result.set(id(1), fault(code, { status, apiError, retryAfterMs: 3_600_000 }))
      assert.deepEqual(await f.jobs.tick(), { attempted: 1, applied: 0, failed: 1 })
      assert.equal(f.state.writes[0].opts.retryAfterMs, 3_600_000)
      f.advance(3_599_999)
      await f.jobs.tick()
      assert.equal(f.state.listCount, 1)
      f.advance(1)
      f.state.result.delete(id(1))
      await f.jobs.tick()
      assert.equal(f.state.listCount, 2)
      assert.equal(f.state.calls.length, 3)
      await f.jobs.stop()
    })
  }
  it('без actual checkedAt (ожидание семафора/лимитера) не записывает фиктивный результат', async () => {
    const f = fixtures()
    f.state.result.set(id(1), fault('timeout', { beforeRequest: true }))
    assert.deepEqual(await f.jobs.tick(), { attempted: 0, applied: 0, failed: 0 })
    assert.equal(f.state.writes.length, 0)
    await f.jobs.stop()
  })
  it('выключено, read-only, остановлено — нет listDue, HTTP и записи', async () => {
    const f = fixtures()
    f.state.active = false
    await f.jobs.tick()
    f.state.active = true
    f.state.readOnly = true
    await f.jobs.tick()
    f.state.readOnly = false
    await f.jobs.stop()
    await f.jobs.tick()
    assert.deepEqual([f.state.listCount, f.state.calls.length, f.state.writes.length], [0, 0, 0])
  })
  it('read-only включён во время HTTP, ни сохранения, ни записи ошибок', async () => {
    const f = fixtures()
    const original = f.runtime.readContent
    f.runtime.readContent = async (...args) => {
      const [vorId, opts, consume] = args
      return original(vorId, opts, (...result) => {
        f.state.readOnly = true
        return consume(...result)
      })
    }
    await f.jobs.tick()
    assert.equal(f.state.calls.length, 1)
    assert.equal(f.state.writes.length, 0)
    await f.jobs.stop()
  })
  it('read-only включён в очереди до попытки: guard отменяет HTTP, ни checkedAt, ни записи', async () => {
    const f = fixtures()
    const original = f.runtime.readContent
    f.runtime.readContent = async (...args) => {
      f.state.readOnly = true
      return original(...args)
    }
    assert.deepEqual(await f.jobs.tick(), { attempted: 0, applied: 0, failed: 0 })
    assert.equal(f.state.calls.length, 0)
    assert.equal(f.state.writes.length, 0)
    await f.jobs.stop()
  })
  it('один тик в работе; shutdown отменяет HTTP, ждёт потребителя, не запускает остальные', async () => {
    const f = fixtures()
    const entered = deferred(), finish = deferred()
    f.runtime.readContent = async (vorId, { signal }, consume) => {
      entered.resolve()
      await finish.promise
      assert.equal(signal.aborted, true)
      await consume({ notModified: false, data: { vorId } }, { checkedAt: new Date(f.time()), signal })
    }
    const first = f.jobs.tick()
    await entered.promise
    assert.equal(first, f.jobs.tick())
    const stopping = f.jobs.stop()
    finish.resolve()
    await stopping
    await first
    assert.equal(f.state.listCount, 1)
    assert.equal(f.state.writes.length, 0)
  })
  it('после начала сохранения stop дожидается его, передаёт отмену store и не читает следующий источник', async () => {
    const f = fixtures()
    const entered = deferred(), finish = deferred()
    f.store.saveContent = async (_target, _data, { signal }) => {
      entered.resolve()
      await finish.promise
      assert.equal(signal.aborted, true)
      return false
    }
    const first = f.jobs.tick()
    await entered.promise
    let stopped = false
    const stopping = f.jobs.stop().then(() => { stopped = true })
    assert.equal(stopped, false)
    finish.resolve()
    await stopping
    assert.deepEqual(await first, { attempted: 1, applied: 0, failed: 0 })
    assert.equal(f.state.calls.length, 1)
  })
  it('исчезновение SQL-схемы безопасно выключает capability, без сообщения драйвера', async () => {
    const f = fixtures()
    f.store.listDue = async () => { throw fault('42P01') }
    await f.jobs.tick()
    assert.equal(f.state.failSchema, 1)
    assert.doesNotMatch(JSON.stringify(f.state.log), /Содержимое ошибки/)
    await f.jobs.stop()
  })
})
