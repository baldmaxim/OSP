// Ход импорта выгрузки «Контур.Фокус» (focusImportFlow.js) без браузера: настоящий клиент внутреннего API поверх протокольного «сервера»
// (fetch), ручные часы и хранилище в памяти. Проверяется привязка к учётке и сессии (смена во время вычисления отпечатка, перед
// отправкой и во время ожидания 202), попытки и поиск по ключу при потере ответа и паузе приёма, восстановление, истёкший результат,
// остановка опроса при закрытии, страницы причин и применение итога. Все данные вымышленные.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createCounterpartyFocusClient } from '../../src/api/counterpartyFocusClient.js'
import { createImportFlow, NOT_FOUND_TEXT, STOP_TEXT } from '../../src/components/counterparty/focus/focusImportFlow.js'
import { createAttemptStore } from '../../src/components/counterparty/focus/focusImportModel.js'

const NAME = 'Мои_контрагенты-2026-12-18.xlsx'
const tick = async (times = 12) => { for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve)) }
const until = async (check, attempts = 200) => { for (let i = 0; i < attempts && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 2)); assert.ok(check(), 'условие не наступило') }
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const xlsx = (name = NAME, size = 64) => new File([new Uint8Array(size).fill(7)], name)

// «Сервер» внутреннего API по HTTP-контракту: ключ повтора, ход задания по шагам, пауза приёма, потеря ответа, удержание ответа на POST.
function makeServer() {
  const server = {
    jobs: {}, keys: {}, calls: { upload: [], get: [], find: [] }, paused: false, loseNext: false, dropNext: false, pauseOnLoss: false, findError: null, reauth: null, gate: null, getGate: null, aborted: 0, expectedUser: 'user-1', readError: null, getHold: null,
    seq: 0,
    newJob(plan = {}) { // задание, созданное в обход POST (для восстановления)
      const jobId = `job-${++server.seq}`
      server.jobs[jobId] = { jobId, status: 'queued', steps: ['queued', 'running', 'succeeded'], step: 0, result: null, skips: [], errorCode: null, reportDate: '2026-12-18', fileName: NAME, ...plan }
      return server.jobs[jobId]
    },
    advance(jobId) { const job = server.jobs[jobId]; job.step = Math.min(job.step + 1, job.steps.length - 1); job.status = job.steps[job.step] },
  }
  server.fetch = async (url, init = {}) => {
    const path = new URL(url, 'http://x').pathname.replace('/api/counterparty-focus', '')
    const search = new URL(url, 'http://x').searchParams
    const method = init.method || 'GET'
    if (init.signal?.aborted) throw new DOMException('abort', 'AbortError')
    if (method === 'POST' && path === '/imports') {
      const headers = new Headers(init.headers)
      server.calls.upload.push({ key: headers.get('idempotency-key'), user: headers.get('x-osp-expected-user'), date: headers.get('x-focus-report-date'), name: decodeURIComponent(headers.get('x-focus-file-name')), size: init.body.size })
      if (server.gate) await server.gate
      if (server.reauth) return json({ error: 'отказ', code: server.reauth }, 403)
      if (server.dropNext) { server.dropNext = false; throw new TypeError('Failed to fetch') } // обрыв до коммита: задания нет
      if (headers.get('x-osp-expected-user') !== server.expectedUser) return json({ error: 'сессия', code: 'OSP_SESSION_MISMATCH' }, 409)
      if (server.paused) return json({ error: 'выключен', code: 'OSP_IMPORT_DISABLED' }, 503, { 'retry-after': '30' })
      const key = headers.get('idempotency-key')
      if (server.keys[key]) return json({ jobId: server.keys[key], status: server.jobs[server.keys[key]].status, repeated: true })
      const job = server.newJob({ reportDate: headers.get('x-focus-report-date'), fileName: decodeURIComponent(headers.get('x-focus-file-name')) })
      server.keys[key] = job.jobId
      if (server.loseNext) { server.loseNext = false; if (server.pauseOnLoss) server.paused = true; throw new TypeError('Failed to fetch') }
      return json({ jobId: job.jobId, status: 'queued' }, 202)
    }
    const match = /^\/imports\/([^/]+)$/.exec(path)
    if (method === 'GET' && match) {
      server.calls.get.push({ id: match[1], after: search.get('skipsAfter'), limit: search.get('skipsLimit') })
      if (server.getGate) {
        await new Promise((resolve, reject) => {
          init.signal?.addEventListener('abort', () => { server.aborted += 1; reject(new DOMException('abort', 'AbortError')) })
          server.getGate.then(resolve)
        })
      }
      if (server.readError) return server.readError()
      const job = server.jobs[match[1]]
      if (!job) return json({ error: 'нет', code: 'OSP_NOT_FOUND' }, 404)
      const after = Number(search.get('skipsAfter') || 0)
      const limit = Number(search.get('skipsLimit') || 100)
      const done = job.status === 'succeeded'
      return json({
        jobId: job.jobId, status: job.status, reportDate: job.reportDate, fileName: job.fileName, errorCode: job.status === 'failed' ? job.errorCode : null,
        result: done ? job.result : null,
        skips: { total: done ? job.skips.length : 0, items: done ? job.skips.slice(after, after + limit) : [], nextAfter: done && after + limit < job.skips.length ? after + limit : null },
      })
    }
    if (method === 'GET' && path === '/imports') {
      const key = search.get('idempotencyKey')
      server.calls.find.push({ key })
      if (server.findError) return server.findError()
      if (server.readError) return server.readError()
      return server.keys[key] ? json({ jobId: server.keys[key] }) : json({ error: 'нет', code: 'OSP_NOT_FOUND' }, 404)
    }
    return json({ error: 'нет' }, 404)
  }
  return server
}

function setup(options = {}) {
  const server = options.server || makeServer()
  const storage = options.storage || (() => {
    const map = new Map()
    return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)) }, map }
  })()
  const session = { userId: 'user-1', csrf: 'csrf-1' }
  const timers = []
  let clock = 1_800_000_000_000
  const applied = []
  const digestGate = { promise: null }
  let n = 0
  const subtle = { digest: async (algorithm, data) => { if (digestGate.promise) await digestGate.promise; return globalThis.crypto.subtle.digest(algorithm, data) } }
  const flow = createImportFlow({
    client: createCounterpartyFocusClient({ fetchImpl: server.fetch }),
    storage,
    getSession: () => ({ ...session }),
    now: () => clock,
    uuid: () => `id${++n}`,
    subtle,
    schedule: (fn, ms) => { const timer = { at: clock + ms, fn }; timers.push(timer); return timer },
    cancel: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1) },
    onApplied: () => applied.push(clock),
  })
  const api = {
    server, storage, session, flow, timers, applied, digestGate,
    op: (index = 0) => flow.getState().ops[index],
    phases: () => flow.getState().ops.map((op) => op.phase),
    async advance(ms) {
      clock += ms
      for (;;) {
        const due = timers.filter((timer) => timer.at <= clock).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.splice(timers.indexOf(due), 1)
        due.fn()
        await tick()
      }
      await tick()
    },
    async pick(file = xlsx()) { await flow.select(file); await tick() },
    async pickAndSend(file = xlsx()) { await api.pick(file); await flow.send(api.op().id); await tick() },
  }
  if (options.start !== false) flow.start()
  return api
}

describe('Импорт Контур.Фокуса: ход операции', () => {
  it('Файл с датой в имени: отпечаток, отправка, очередь, обработка, итог; события «импорт применён» ровно одно', async () => {
    const t = setup()
    await t.pick()
    assert.equal(t.op().phase, 'ready')
    assert.equal(t.op().reportDate, '2026-12-18')
    assert.equal(t.op().nameDate, true)
    assert.equal(t.server.calls.upload.length, 0, 'до нажатия «Отправить» запросов нет')
    await t.flow.send(t.op().id)
    await tick()
    assert.equal(t.server.calls.upload.length, 1)
    assert.deepEqual({ ...t.server.calls.upload[0], key: t.server.calls.upload[0].key.startsWith('cpf-') }, { key: true, user: 'user-1', date: '2026-12-18', name: NAME, size: 64 })
    assert.equal(t.op().phase, 'queued')
    const jobId = t.op().jobId
    await t.advance(1500)
    assert.equal(t.op().phase, 'queued')
    t.server.advance(jobId)
    await t.advance(3000)
    assert.equal(t.op().phase, 'running')
    t.server.jobs[jobId].result = { rows: 3, updated: 2, unchanged: 0, skipped: 1, codes: { card_not_found: 1 }, skipsTruncated: false }
    t.server.jobs[jobId].skips = [{ row: 4, code: 'card_not_found', field: null }]
    t.server.advance(jobId)
    await t.advance(3000)
    assert.equal(t.op().phase, 'succeeded')
    assert.equal(t.op().job.result.updated, 2)
    assert.equal(t.op().skips.items.length, 1)
    assert.equal(t.applied.length, 1)
    const getsAfter = t.server.calls.get.length
    await t.advance(60_000)
    assert.equal(t.server.calls.get.length, getsAfter, 'терминальный ответ остановил опрос')
    assert.equal(t.timers.length, 0)
    assert.equal(createAttemptStore({ storage: t.storage, userId: 'user-1', now: () => 1_800_000_000_000 }).unfinished().length, 0, 'завершённая попытка не восстанавливается')
  })

  it('Файл без даты в имени: дата вводится до отправки; без неё отправка не идёт, будущая и несуществующая даты отвергаются', async () => {
    const t = setup()
    await t.pick(xlsx('выгрузка.xlsx'))
    assert.equal(t.op().phase, 'ready')
    assert.equal(t.op().nameDate, false)
    assert.match(t.op().dateProblem, /Укажите/)
    await t.flow.send(t.op().id)
    await tick()
    assert.equal(t.server.calls.upload.length, 0)
    t.flow.setDate(t.op().id, '2999-01-01')
    assert.match(t.op().dateProblem, /в будущем/)
    await t.flow.send(t.op().id)
    assert.equal(t.server.calls.upload.length, 0)
    t.flow.setDate(t.op().id, '2026-12-17')
    assert.equal(t.op().dateProblem, null)
    await t.flow.send(t.op().id)
    await tick()
    assert.equal(t.server.calls.upload[0].date, '2026-12-17')
    assert.equal(t.server.calls.upload[0].name, 'выгрузка.xlsx')
  })

  it('Неподходящие файлы: не xlsx, пустой, больше предела, несуществующая дата в имени — ничего не отправляется', async () => {
    const t = setup()
    await t.pick(new File([new Uint8Array(4)], 'данные.xls'))
    await t.pick(new File([], NAME))
    await t.pick(xlsx('Мои_контрагенты-2026-02-30.xlsx'))
    const big = { name: NAME, size: 26 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) }
    await t.flow.select(big)
    assert.deepEqual(t.phases(), ['invalid', 'invalid', 'invalid', 'invalid'])
    assert.match(t.op(0).message, /25 МиБ/)
    assert.match(t.op(1).message, /несуществующая дата/)
    assert.match(t.op(2).message, /пуст/)
    assert.match(t.op(3).message, /XLSX/)
    assert.equal(t.server.calls.upload.length, 0)
  })
})

describe('Импорт Контур.Фокуса: привязка к учётке и сессии', () => {
  it('Смена учётки во время вычисления отпечатка: операция остановлена, запросов нет', async () => {
    const t = setup()
    let release
    t.digestGate.promise = new Promise((resolve) => { release = resolve })
    const selecting = t.flow.select(xlsx())
    await tick()
    assert.equal(t.op().phase, 'checking')
    t.session.userId = 'user-2'
    release()
    await selecting
    await tick()
    assert.equal(t.op().phase, 'stopped')
    assert.equal(t.op().message, STOP_TEXT)
    assert.equal(t.server.calls.upload.length, 0)
  })

  it('Смена отметки CSRF-сессии (тот же сотрудник) или учётки между выбором и отправкой — в сеть ничего не уходит', async () => {
    for (const change of [{ csrf: 'csrf-2' }, { userId: 'user-2' }, { userId: null }]) {
      const t = setup()
      await t.pick()
      Object.assign(t.session, change)
      await t.flow.send(t.op().id)
      await tick()
      assert.equal(t.op().phase, 'stopped', JSON.stringify(change))
      assert.equal(t.server.calls.upload.length, 0)
      assert.deepEqual(t.server.calls.find, [])
    }
  })

  it('Смена учётки во время ожидания 202: ответ не показывается, операция остановлена; принятое задание остаётся у прежнего владельца', async () => {
    const t = setup()
    let release
    t.server.gate = new Promise((resolve) => { release = resolve })
    await t.pick()
    const sending = t.flow.send(t.op().id)
    await until(() => t.server.calls.upload.length === 1) // запрос дошёл до сервера и удержан
    assert.equal(t.op().phase, 'sending')
    t.session.userId = 'user-2'
    t.server.expectedUser = 'user-1'
    release()
    await sending
    await tick()
    assert.equal(t.op().phase, 'stopped')
    assert.equal(t.op().jobId, null, 'ответ новой учётке не показан')
    assert.equal(t.timers.length, 0, 'опрос не начат')
    assert.equal(t.server.calls.get.length, 0)
    const owner = createAttemptStore({ storage: t.storage, userId: 'user-1', now: () => 1_800_000_000_000 })
    assert.equal(owner.unfinished()[0].jobId, 'job-1', 'ID принятого задания записан владельцу попытки')
    const other = createAttemptStore({ storage: t.storage, userId: 'user-2', now: () => 1_800_000_000_000 })
    assert.deepEqual(other.unfinished(), [])
  })

  it('403 отказы сессии (допуск СУ-10, CSRF, отключённая учётка, нет сессии): понятный текст, остановка, без повторов и поиска по ключу; тот же код при опросе — остановка', async () => {
    const cases = {
      OSP_SSO_REAUTH_REQUIRED: /Доступ через СУ-10 закрыт или истёк: войдите заново/,
      OSP_CSRF: /Защита запроса не пройдена/,
      OSP_PASSWORD_CHANGE_REQUIRED: /смените временный пароль/,
      OSP_ACCOUNT_DISABLED: /Учётная запись отключена/,
      OSP_SESSION_REQUIRED: /войдите заново/,
    }
    for (const [code, text] of Object.entries(cases)) {
      const t = setup()
      t.server.reauth = code
      await t.pickAndSend()
      assert.equal(t.op().phase, 'stopped', code)
      assert.match(t.op().message, text, code)
      assert.equal(t.server.calls.find.length, 0)
      await t.advance(120_000)
      assert.equal(t.server.calls.upload.length, 1, 'повторов нет')
    }

    const poll = setup()
    await poll.pickAndSend()
    poll.server.readError = () => json({ error: 'допуск закрыт', code: 'OSP_SSO_REAUTH_REQUIRED' }, 403)
    await poll.advance(2000)
    assert.equal(poll.op().phase, 'stopped')
    assert.match(poll.op().message, /войдите заново/)

    const forbidden = setup()
    forbidden.server.reauth = 'OSP_FORBIDDEN'
    await forbidden.pickAndSend()
    assert.equal(forbidden.op().phase, 'rejected', '403 без права — отказ запроса, не сессия')
    assert.equal(forbidden.op().message, 'Недостаточно прав')
  })

  it('409 OSP_SESSION_MISMATCH: операция остановлена с пояснением, повторов нет', async () => {
    const t = setup()
    t.server.expectedUser = 'user-2'
    await t.pickAndSend()
    assert.equal(t.op().phase, 'stopped')
    assert.match(t.op().message, /Сессия изменилась/)
    assert.equal(t.server.calls.upload.length, 1)
    await t.advance(120_000)
    assert.equal(t.server.calls.upload.length, 1)
    assert.equal(t.server.calls.find.length, 0, 'это не потеря ответа: поиска по ключу нет')
  })
})

describe('Импорт Контур.Фокуса: попытки, потеря ответа, пауза приёма', () => {
  it('Потеря 202 после коммита: исход неизвестен → задание найдено по ключу, дубликата нет', async () => {
    const t = setup()
    t.server.loseNext = true
    await t.pickAndSend()
    assert.equal(t.server.calls.upload.length, 1)
    assert.equal(t.server.calls.find.length, 1, 'поиск по ключу сразу после потери ответа')
    assert.equal(t.server.calls.find[0].key, t.server.calls.upload[0].key)
    assert.equal(t.op().jobId, 'job-1')
    assert.equal(t.op().phase, 'queued')
    assert.equal(Object.keys(t.server.jobs).length, 1)
  })

  it('Потеря ответа при паузе приёма: поиск по ключу работает, находит принятое задание; POST при паузе не повторяется', async () => {
    const t = setup()
    t.server.loseNext = true
    t.server.pauseOnLoss = true // коммит произошёл, ответ потерян, и приём встал на паузу
    await t.pickAndSend()
    assert.equal(t.server.paused, true)
    assert.equal(t.server.calls.upload.length, 1, 'при паузе POST не повторялся')
    assert.equal(t.server.calls.find.length, 1)
    assert.equal(t.op().jobId, 'job-1')
    assert.equal(t.op().phase, 'queued')
    await t.advance(2000)
    assert.ok(t.server.calls.get.length >= 1, 'ход задания читается при паузе приёма')
  })

  it('Задание по ключу не найдено: «исход неизвестен» с пояснением; «Отправить снова» — тот же ключ, тот же файл', async () => {
    const t = setup()
    t.server.dropNext = true
    await t.pickAndSend()
    assert.equal(t.op().phase, 'unknown')
    assert.equal(t.op().message, NOT_FOUND_TEXT)
    assert.equal(t.op().hasFile, true)
    const firstKey = t.server.calls.upload[0].key
    assert.equal(t.server.calls.find[0].key, firstKey)
    await t.flow.retry(t.op().id)
    await tick()
    assert.equal(t.server.calls.upload.length, 2)
    assert.equal(t.server.calls.upload[1].key, firstKey, 'повтор — прежним ключом')
    assert.equal(t.op().phase, 'queued')
    assert.equal(Object.keys(t.server.jobs).length, 1)
  })

  it('Сбой самого поиска: исход остаётся неизвестным, «Проверить ещё раз» находит задание', async () => {
    const t = setup()
    t.server.loseNext = true
    t.server.findError = () => { throw new TypeError('Failed to fetch') }
    await t.pickAndSend()
    assert.equal(t.op().phase, 'unknown')
    assert.match(t.op().message, /Не удалось проверить/)
    t.server.findError = null
    t.flow.check(t.op().id)
    await tick()
    assert.equal(t.op().jobId, 'job-1')
    assert.equal(t.op().phase, 'queued')
  })

  it('Приём выключен (503 OSP_IMPORT_DISABLED): задание не создано, ключ сохранён, «Повторить» после включения идёт тем же ключом', async () => {
    const t = setup()
    t.server.paused = true
    await t.pickAndSend()
    assert.equal(t.op().phase, 'refused')
    assert.match(t.op().message, /выключен/)
    assert.match(t.op().message, /30 с/, 'Retry-After показан')
    assert.equal(t.server.calls.find.length, 0)
    const key = t.server.calls.upload[0].key
    t.server.paused = false
    await t.flow.retry(t.op().id)
    await tick()
    assert.equal(t.server.calls.upload[1].key, key)
    assert.equal(t.op().phase, 'queued')
  })

  it('Тот же файл и дата: повторный выбор не создаёт вторую операцию; конфликт ключа и отказ запроса забывают попытку', async () => {
    const t = setup()
    await t.pickAndSend()
    await t.pick()
    await t.flow.send(t.op(0).id)
    await tick()
    assert.equal(t.flow.getState().ops.length, 1)
    assert.match(t.flow.getState().notice, /уже отправлен/)
    assert.equal(t.server.calls.upload.length, 1)

    const bad = setup()
    const baseFetch = bad.server.fetch
    bad.server.fetch = async (url, init) => (init?.method === 'POST'
      ? json({ error: 'x', code: 'OSP_BAD_REQUEST' }, 400)
      : baseFetch(url, init))
    const flow2 = setup({ server: bad.server })
    await flow2.pickAndSend()
    assert.equal(flow2.op().phase, 'rejected')
    assert.equal(createAttemptStore({ storage: flow2.storage, userId: 'user-1', now: () => 1_800_000_000_000 }).unfinished().length, 0)
  })

  it('Восстановление: незавершённая попытка с jobId продолжает опрос, без jobId — ищется по ключу; чужая учётка их не видит', async () => {
    const first = setup()
    first.server.loseNext = true
    await first.pickAndSend()
    first.flow.stop()
    // Новое окно (то же хранилище, тот же сервер).
    const again = setup({ server: first.server, storage: first.storage })
    await tick()
    assert.equal(again.op().jobId, 'job-1')
    assert.equal(again.op().restored, true)
    again.server.advance('job-1')
    again.server.advance('job-1')
    again.server.jobs['job-1'].result = { rows: 1, updated: 1, unchanged: 0, skipped: 0, codes: {}, skipsTruncated: false }
    await again.advance(2000)
    assert.equal(again.op().phase, 'succeeded')
    assert.equal(again.applied.length, 1, 'итог, пришедший после восстановления, тоже обновляет открытую вкладку')

    // Попытка без jobId (ответ потерян, поиск не удался, окно закрыли): после открытия — поиск по ключу.
    const lost = setup()
    lost.server.loseNext = true
    lost.server.findError = () => { throw new TypeError('Failed to fetch') }
    await lost.pickAndSend()
    assert.equal(lost.op().phase, 'unknown')
    lost.flow.stop()
    lost.server.findError = null
    const reopened = setup({ server: lost.server, storage: lost.storage })
    await tick()
    assert.equal(reopened.op().jobId, 'job-1')
    assert.equal(reopened.op().restored, true)

    const stranger = setup({ server: first.server, storage: first.storage, start: false })
    stranger.session.userId = 'user-2'
    stranger.flow.start()
    assert.deepEqual(stranger.flow.getState().ops, [])
  })

  it('Истёкший результат: 404 по известному ID — «результат больше не хранится», опрос остановлен, повторно не восстанавливается', async () => {
    const t = setup()
    await t.pickAndSend()
    delete t.server.jobs['job-1']
    await t.advance(2000)
    assert.equal(t.op().phase, 'gone')
    assert.match(t.op().message, /больше не хранится/)
    assert.equal(t.timers.length, 0)
    const store = createAttemptStore({ storage: t.storage, userId: 'user-1', now: () => 1_800_000_000_000 })
    assert.equal(store.unfinished().length, 0)
  })

  it('Закрытие окна гасит опрос; открытие продолжает с того же места', async () => {
    const t = setup()
    await t.pickAndSend()
    await t.advance(2000)
    const gets = t.server.calls.get.length
    assert.ok(gets >= 1)
    t.flow.stop()
    await t.advance(120_000)
    assert.equal(t.server.calls.get.length, gets, 'после закрытия запросов хода нет')
    assert.equal(t.timers.length, 0)
    const reopened = setup({ server: t.server, storage: t.storage })
    await reopened.advance(0)
    assert.equal(reopened.op().jobId, 'job-1')
    assert.ok(t.server.calls.get.length > gets)
  })

  it('Закрытие во время запроса хода отменяет его (AbortSignal): ответ уже не нужен', async () => {
    const t = setup()
    await t.pickAndSend()
    let release
    t.server.getGate = new Promise((resolve) => { release = resolve })
    await t.advance(2000)
    await until(() => t.server.calls.get.length === 1)
    t.flow.stop()
    await tick()
    assert.equal(t.server.aborted, 1)
    release()
    await tick()
    assert.deepEqual(t.flow.getState().ops, [])
  })

  it('Сбой опроса: нет связи — повтор с нарастающей паузой и пояснением, без остановки; 401/403 — остановка', async () => {
    const t = setup()
    await t.pickAndSend()
    t.server.readError = () => { throw new TypeError('Failed to fetch') }
    await t.advance(2000)
    assert.equal(t.op().phase, 'queued')
    assert.match(t.op().notice, /Нет связи/)
    const gets = t.server.calls.get.length
    await t.advance(2000)
    assert.equal(t.server.calls.get.length, gets, 'пауза после сбоя дольше обычной')
    t.server.readError = null
    await t.advance(10_000)
    assert.equal(t.op().notice, '')

    const denied = setup()
    await denied.pickAndSend()
    denied.server.readError = () => json({ error: 'нет прав', code: null }, 403)
    await denied.advance(2000)
    assert.equal(denied.op().phase, 'stopped')
    assert.match(denied.op().message, /прав/)
  })
})

describe('Импорт Контур.Фокуса: итог', () => {
  const finished = async (t, plan) => {
    await t.pickAndSend()
    Object.assign(t.server.jobs['job-1'], plan)
    t.server.jobs['job-1'].step = t.server.jobs['job-1'].steps.length - 1
    t.server.jobs['job-1'].status = t.server.jobs['job-1'].steps.at(-1)
    await t.advance(2000)
  }

  it('Страницы причин по nextAfter дополняют список; запрос — со skipsAfter и skipsLimit', async () => {
    const t = setup()
    const skips = Array.from({ length: 250 }, (_, i) => ({ row: i + 2, code: 'card_not_found', field: null }))
    await finished(t, { result: { rows: 250, updated: 0, unchanged: 0, skipped: 250, codes: { card_not_found: 250 }, skipsTruncated: false }, skips })
    assert.equal(t.op().phase, 'succeeded')
    assert.equal(t.op().skips.items.length, 100)
    assert.equal(t.op().skips.nextAfter, 100)
    assert.equal(t.applied.length, 0, 'нуль обновлений вкладку не трогает')
    await t.flow.loadMoreSkips(t.op().id)
    await t.flow.loadMoreSkips(t.op().id)
    assert.equal(t.op().skips.items.length, 250)
    assert.equal(t.op().skips.nextAfter, null)
    assert.deepEqual(t.server.calls.get.slice(-2).map((call) => [call.after, call.limit]), [['100', '100'], ['200', '100']])
  })

  it('Ошибка файла (failed): итог без результата, код — пояснение; «успех с нулём» и «ошибка» — разные фазы', async () => {
    const t = setup()
    await finished(t, { steps: ['queued', 'failed'], errorCode: 'header_missing' })
    assert.equal(t.op().phase, 'failed')
    assert.equal(t.op().errorCode, 'header_missing')
    assert.equal(t.applied.length, 0)
    assert.equal(t.timers.length, 0)
  })
})
