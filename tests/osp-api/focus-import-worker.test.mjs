// Воркер импорта «Контур.Фокус» без базы: подставные хранилище и граница. Здесь — то, что не требует PostgreSQL: подписки паузы повтора на остановку
// службы, классификация сбоев применения (временная неготовность базы и прочее) и коды при исчерпании лимитов. Очередь и применение на настоящей
// базе — focus-import-db.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { getEventListeners } from 'node:events'
import { createFocusImportWorker, unavailable } from '../../server/osp-api/src/lib/focusImportWorker.js'
import { updateCardsSql, updateDetailsSql } from '../../server/osp-api/src/lib/focusImportStore.js'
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
const make = (store, options = {}, parsed = parsedBook([])) => createFocusImportWorker({
  store, gate: { enabled: true, resolve: () => ({ ok: true }) }, isReadOnly: () => false,
  parseChild: async () => parsed, options: { slotWaitMs: 200, retryDelaysMs: [0, 0], applyRetryDelaysMs: [1], cleanupEveryMs: 1e12, maxJobsPerTick: 1, ...options },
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

describe('воркер импорта «Контур.Фокус»: детальная выгрузка одной компании', () => {
  const makeWith = (store, parseChild) => createFocusImportWorker({
    store, gate: { enabled: true, resolve: () => ({ ok: true }) }, isReadOnly: () => false, parseChild,
    options: { slotWaitMs: 200, retryDelaysMs: [0, 0], applyRetryDelaysMs: [1], cleanupEveryMs: 1e12, maxJobsPerTick: 1 },
  })

  it('дата отчёта задания уходит разбору (окно арбитража), результат с kind: company — в хранилище как есть', async () => {
    const store = fakeStore({ outcomes: [SUCCESS], job: { reportDate: '2026-12-08' } })
    const applied = []
    const baseApply = store.apply
    store.apply = async (job, parsed) => { applied.push(parsed); return baseApply(job, parsed) }
    const seen = []
    const parsed = parsedBook([{ row: 1, inn: '9900001010', details: { version: 1 }, values: {}, errors: [] }], { kind: 'company', sheet: 'Сводка и история' })
    const stats = await makeWith(store, async (bytes, options) => { seen.push(options); return parsed }).tick()
    assert.deepEqual(stats.outcomes, ['succeeded'])
    assert.equal(seen.length, 1)
    assert.equal(seen[0].reportDate, '2026-12-08')
    assert.equal(typeof seen[0].timeoutMs, 'number')
    assert.ok(seen[0].signal)
    assert.equal(applied[0], parsed, 'kind и details приходят применению без изменений')
  })

  it('постоянные ошибки детальной выгрузки (company_inn_missing, company_too_large) закрывают задание сразу, без повторов', async () => {
    for (const code of ['company_inn_missing', 'company_too_large']) {
      const store = fakeStore({ outcomes: [] })
      const stats = await makeWith(store, async () => ({ ok: false, code, detail: 'x' })).tick()
      assert.deepEqual(stats.outcomes, ['failed'], code)
      assert.deepEqual(store.calls, [['fail', code]], code)
    }
  })
})

describe('пакетный UPDATE карточек: без расширенных сведений — прежний текст; с ними — значение focus_details по виду выгрузки', () => {
  // Текст UPDATE реестровой выгрузки до появления детальной (origin/main 23e64253), дословно.
  const REGISTRY_BEFORE = `update public.counterparties c
                set ogrn = u.ogrn, full_name = u.full_name, focus_data = u.focus_data::jsonb, focus_report_date = $5::date, focus_imported_at = $6::timestamptz
               from unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) as u(id, ogrn, full_name, focus_data)
              where c.id = u.id and c.deleted_at is null
             returning c.id, (c.focus_imported_at is not null) as ok`
  const setOf = (sql) => sql.slice(sql.search(/\bset\b/i), sql.indexOf('from unnest'))

  it('без сведений текст совпадает с прежним дословно и не упоминает focus_details (образ раньше миграции продолжает принимать реестр)', () => {
    assert.equal(updateCardsSql(), REGISTRY_BEFORE)
    assert.equal(updateCardsSql(null), REGISTRY_BEFORE)
    assert.doesNotMatch(updateCardsSql(), /focus_details|\$7/)
    assert.throws(() => updateCardsSql('другое'), TypeError)
    assert.throws(() => updateDetailsSql(), TypeError)
  })

  it('карточка компании: значение заменяется, ключ registry сохраняется, null колонку не меняет; inn и kpp в SET нет', () => {
    const sql = updateCardsSql('company')
    assert.match(sql, /focus_details = coalesce\(u\.focus_details::jsonb \|\| case when c\.focus_details -> 'registry' is not null/)
    assert.match(sql, /unnest\(\$1::uuid\[\], \$2::text\[\], \$3::text\[\], \$4::text\[\], \$7::text\[\]\) as u\(id, ogrn, full_name, focus_data, focus_details\)/)
    assert.doesNotMatch(setOf(sql), /\b(inn|kpp)\b/)
    assert.match(updateDetailsSql('company'), /set focus_details = coalesce\(u\.focus_details::jsonb \|\|/)
  })

  it('реестр: пишется только ключ registry неглубоким слиянием; записи не было — версия 2 без даты карточки компании; inn и kpp в SET нет', () => {
    for (const sql of [updateCardsSql('registry'), updateDetailsSql('registry')]) {
      assert.match(sql, /coalesce\(c\.focus_details, '\{"version": 2, "reportDate": null\}'::jsonb\) \|\| jsonb_build_object\('registry', \(select \(p\.prev - 'keptDates'\) \|\| p\.next/)
      assert.match(sql, /coalesce\(c\.focus_details -> 'registry', '\{\}'::jsonb\) as prev, u\.focus_details::jsonb as next/)
      assert.match(sql, /array\['reportDate', 'keptDates', 'warnings', 'truncated'\]/)
      assert.match(sql, /case when u\.focus_details is null then c\.focus_details/)
      assert.doesNotMatch(setOf(sql), /\b(inn|kpp)\b|jsonb_strip_nulls/)
    }
    assert.doesNotMatch(setOf(updateDetailsSql('registry')), /focus_data|focus_report_date|focus_imported_at|ogrn|full_name/)
  })
})

describe('воркер импорта «Контур.Фокус»: база не принимает расширенные сведения (details_unavailable)', () => {
  it('реестр и карточка компании: задание закрывается сразу, без повторов и отложений, воркер не встаёт на паузу', async () => {
    for (const parsed of [parsedBook([]), parsedBook([], { kind: 'company', sheet: 'Сводка и история' })]) {
      const store = fakeStore({ outcomes: [err('details_unavailable')] })
      const stats = await make(store, {}, parsed).tick()
      assert.deepEqual(stats, { processed: 1, outcomes: ['failed'] })
      assert.deepEqual(store.calls, [['fail', 'details_unavailable']])
    }
  })

  it('запись отказа не прошла — такт прерывается, задание не считается закрытым', async () => {
    const store = fakeStore({ outcomes: [err('details_unavailable')] })
    store.fail = async () => { throw err('08006') }
    assert.deepEqual(await make(store).tick(), { processed: 0, outcomes: [] })
  })
})

describe('воркер импорта «Контур.Фокус»: схемы или колонки focus_details нет на сервере (образ выложен раньше migrate)', () => {
  const schemaMissing = () => Object.assign(new Error('Схема «Контур.Фокус» ещё не применена'), { name: 'FocusImportError', code: 'schema_missing' })

  it('применение упало на отсутствующей схеме: задание возвращается в очередь с попыткой (отложение), не закрывается и не висит running; воркер ждёт схему', async () => {
    const store = fakeStore({ outcomes: [schemaMissing()] })
    const worker = make(store)
    const stats = await worker.tick()
    assert.deepEqual(stats, { processed: 0, outcomes: [] }, 'такт прерван: воркер простаивает до повторной проверки схемы')
    assert.deepEqual(store.calls, [['requeue', { delayMs: 5000, refund: true, deferral: true }]])
    assert.deepEqual(await worker.tick(), { processed: 0, outcomes: [] }, 'пока ждём схему, новых захватов нет')
    assert.equal(store.calls.length, 1)
  })

  it('отложения общие с прочими: по исчерпании лимита — failed/apply_unavailable, а не бесконечное ожидание', async () => {
    const store = fakeStore({ outcomes: [schemaMissing()], job: { deferrals: 20 } })
    await make(store).tick()
    assert.deepEqual(store.calls, [['fail', 'apply_unavailable']])
  })

  const companyBook = () => parsedBook([], { kind: 'company', sheet: 'Сводка и история' })

  it('детальная выгрузка одной компании до миграции: задание закрывается сразу failed/details_unavailable, без отложения; воркер не встаёт на паузу', async () => {
    const store = fakeStore({ outcomes: [schemaMissing()] })
    const worker = make(store, {}, companyBook())
    const stats = await worker.tick()
    assert.deepEqual(stats, { processed: 1, outcomes: ['failed'] }, 'такт завершён штатно: задание закрыто, пауза не поставлена')
    assert.deepEqual(store.calls, [['fail', 'details_unavailable']], 'ни requeue, ни отложения: файл очищает закрытие')
  })

  it('после закрытого детального задания воркер сразу принимает следующее реестровое в том же такте (пауза схемы не поставлена)', async () => {
    // Одно хранилище отдаёт два задания подряд: детальное (schema_missing) и реестровое (успех).
    const calls = []
    const queue = [{ id: 'job-company', kind: 'company', outcome: schemaMissing() }, { id: 'job-registry', kind: 'registry', outcome: SUCCESS }]
    let current = null
    const store = {
      hasWork: async () => queue.length > 0,
      claim: async () => {
        const next = queue.shift()
        if (!next) return null
        current = next
        return { id: next.id, owner: { type: 'apiKey', id: 'key' }, reportDate: '2026-12-10', fileName: 'a.xlsx', bytes: Buffer.from('x'), attempts: 1, maxAttempts: 3, leaseToken: 't', deferrals: 0 }
      },
      apply: async () => { if (current.outcome instanceof Error) throw current.outcome; return current.outcome },
      extendLease: async () => true,
      requeue: async (j, opts) => { calls.push(['requeue', j.id, opts]); return true },
      fail: async (j, code) => { calls.push(['fail', j.id, code]); return true },
      outcome: async () => null,
      cleanup: async () => ({ failed: 0, removed: 0 }),
    }
    const worker = createFocusImportWorker({
      store, gate: { enabled: true, resolve: () => ({ ok: true }) }, isReadOnly: () => false,
      parseChild: async () => (current.kind === 'company' ? companyBook() : parsedBook([])),
      options: { slotWaitMs: 200, retryDelaysMs: [0, 0], applyRetryDelaysMs: [1], cleanupEveryMs: 1e12, maxJobsPerTick: 5 },
    })
    const stats = await worker.tick()
    assert.deepEqual(stats.outcomes, ['failed', 'succeeded'], 'в одном такте: детальное закрыто, реестровое принято')
    assert.deepEqual(calls, [['fail', 'job-company', 'details_unavailable']])
  })

  it('детальное задание: закрыть не удалось (запись не прошла) — ошибка схемы идёт наверх, воркер ждёт схему (срок захвата истечёт сам)', async () => {
    const store = fakeStore({ outcomes: [schemaMissing()] })
    store.fail = async () => { throw err('08006') }
    let polls = 0
    const hasWork = store.hasWork
    store.hasWork = async () => { polls += 1; return hasWork() }
    const worker = make(store, {}, companyBook())
    assert.deepEqual(await worker.tick(), { processed: 0, outcomes: [] })
    assert.equal(polls, 1)
    assert.deepEqual(await worker.tick(), { processed: 0, outcomes: [] })
    assert.equal(polls, 1, 'пауза схемы действует: очередь не опрашивалась')
  })

  it('детальное задание: закрытие не записано, потому что захват потерян, — исход «lost», пауза не ставится', async () => {
    const store = fakeStore({ outcomes: [schemaMissing()] })
    store.fail = async () => false
    const stats = await make(store, {}, companyBook()).tick()
    assert.deepEqual(stats, { processed: 1, outcomes: ['lost'] })
  })
})
