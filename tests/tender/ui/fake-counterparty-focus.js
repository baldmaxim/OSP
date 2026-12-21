// Синтетический сервер «Контур.Фокус» (внутренний API /api/counterparty-focus, контракт этапа 3) для настоящих экранов в
// Vite-стенде. Подменяет src/api/counterpartyFocus.js (tests/tender/lib/stand.mjs): клиент — настоящий
// (src/api/counterpartyFocusClient.js), «сервер» — fetch ниже. Данные вымышленные.
//
// Состояние карточки определяет «сервер» по строке window.__fakeDb.counterparties: нет ИНН — 'no-inn'; есть отчёт — 'ready';
// иначе 'empty'. version — непрозрачная строка с микросекундами; совпала с запрошенной — короткий ответ { unchanged: true }.
//
// Параметры адреса стенда:
//   focusReady=cp-1,cp-2 — у этих карточек отчёт уже есть (у остальных — «нет отчёта»);
//   focusLatency=N       — задержка ответов, мс (по умолчанию 0; при page.clock — не использовать, ответы удерживает hold);
//   focusOldPortal=1     — «старый портал» (вход Supabase): counterpartyFocusAvailable() — false, вкладка отчёт не запрашивает.
// Управление из теста — window.__focusFake:
//   setReport(id, report | null) — положить/убрать отчёт карточки (version меняется); report(id, patch) — вымышленный отчёт;
//   bump(id)                     — только новая version (карточка «изменилась» без правки отчёта);
//   fail(id, { status, code } | { network: true } | { idle: true } | null) — ответ-сбой на запросы карточки (null — снять);
//   hold(id, { ignoreAbort }) / release(id) — удержать ответы по карточке / отдать все удержанные; held(id) — сколько удержано.
//                                   По умолчанию отмена запроса снимает его с удержания (как fetch); ignoreAbort — транспорт отмену
//                                   не заметил: запрос остаётся и после release получает ответ (запоздалый ответ прежней области);
//   importApplied()              — событие среза «импорт применён» (вкладка перечитывает отчёт);
//   jobs, setJob(jobId, patch), user() — ход заданий импорта (для шага C2) и UUID вошедшего.
// Учёт запросов — window.__focusStats: requests[{ kind: 'card'|'import'|'job'|'find', id, version (запрошенная), answerVersion, status, bytes, unchanged, held, at }],
// card(id?) — запросы отчёта (по карточке), reset(). bytes — длина тела ответа в байтах (UTF-8): число синтетическое, без сжатия.
import { createCounterpartyFocusClient } from '../../../src/api/counterpartyFocusClient'
// Тот же экземпляр модуля событий, что у вкладки: «импорт применён» отправляется отсюда (диалог импорта — шаг C2).
import { emitFocusImportApplied } from '../../../src/components/counterparty/focus/focusEvents'

const params = new URLSearchParams(location.search)
const LATENCY = Number(params.get('focusLatency') || 0)
const READY = new Set((params.get('focusReady') || '').split(',').filter(Boolean))
const JSON_TYPE = { 'content-type': 'application/json' }

// ── Вымышленные реквизиты: ОГРН — с верной контрольной цифрой (первые 12 цифр по модулю 11, затем по модулю 10) ──
const ogrn13 = (base12) => base12 + String(Number(BigInt(base12) % 11n) % 10)

let versionSeq = 100000
const nextVersion = () => `2026-12-21T09:00:00.${String(++versionSeq).padStart(6, '0')}+00:00`

const cards = {}
const cardOf = (id) => (cards[id] ||= { report: null, version: nextVersion(), error: null, held: [] })
const dbRow = (id) => (window.__fakeDb?.counterparties || []).find((c) => c.id === id) || null

function makeReport(id, patch = {}) {
  const row = dbRow(id) || { name: `Карточка ${id}`, inn: null }
  const n = Number(String(id).replace(/\D+/g, '')) || 1
  const base = {
    reportDate: '2026-12-18',
    refreshWarning: null,
    source: { fileName: 'Мои_контрагенты-2026-12-18.xlsx', sheet: 'Мои контрагенты', row: 10 + n, importedAt: '2026-12-18T07:30:00.123Z' },
    company: {
      name: row.name, inn: row.inn ?? null, kpp: '770101001', ogrn: ogrn13(`10277390${String(n).padStart(4, '0')}`),
      status: `Действующая организация (вымышленный отчёт ${id})`, registeredOn: '2016-03-14', liquidatedOn: null,
      okvedCode: '41.20', okvedName: 'Строительство жилых и нежилых зданий', smeCategory: 'Малое предприятие', staff: 46,
      authorizedCapital: '10000.00', otherInfo: 'Вымышленные сведения для проверки вёрстки.\nВторая строка.',
    },
    checks: [
      { text: 'Есть неисполненные обязательства (вымышленная отметка)', tone: 'critical' },
      { text: 'Требуется внимание (вымышленная отметка)', tone: 'warning' },
      { text: 'Активность в течение года', tone: 'positive' },
      { text: 'Сведения о компании', tone: 'neutral' },
    ],
    finance: { year: 2025, revenue: '327500000.50', netProfit: '-15800000', balance: '2500000000' },
    arbitration: { defendant: { count: 3, amount: '1250400.40' }, plaintiff: { count: 0, amount: '0' } },
    enforcement: { count: 1, amount: '84000.00' },
  }
  return { ...base, ...patch, company: { ...base.company, ...(patch.company || {}) } }
}

for (const id of READY) cardOf(id).report = makeReport(id)

// ── Учёт запросов ──
const stats = window.__focusStats = {
  requests: [],
  card: (id) => stats.requests.filter((r) => r.kind === 'card' && (id === undefined || r.id === id)),
  reset: () => { stats.requests.length = 0 },
}
const bytesOf = (text) => new TextEncoder().encode(text).length

// ── Задания импорта (для шага C2) ──
const jobs = {}
const jobKeys = {}
const uuid = (n) => `9a000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = () => String(window.__testRole?.user?.id ?? '')
function jobView(job) {
  return {
    jobId: job.jobId, status: job.status, reportDate: job.reportDate, fileName: job.fileName, fileSize: job.fileSize,
    attempts: job.attempts, maxAttempts: 3, createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    errorCode: job.errorCode, result: job.result, skips: job.skips,
  }
}

function answer(body, status = 200, extra = {}) {
  const text = JSON.stringify(body)
  return { status, text, bytes: bytesOf(text), headers: { ...JSON_TYPE, ...extra }, body }
}
const failWith = (status, code, text = 'Сбой синтетического сервера') => answer({ error: text, code }, status)
const notFound = () => failWith(404, 'OSP_NOT_FOUND', 'Не найдено')

function cardAnswer(id, version) {
  const card = cardOf(id)
  const row = dbRow(id)
  if (!row) return notFound()
  const current = card.version
  if (version && version === current) return answer({ id, version: current, unchanged: true })
  const innText = String(row.inn ?? '').trim()
  if (!innText) return answer({ id, version: current, state: 'no-inn', report: null })
  if (!card.report) return answer({ id, version: current, state: 'empty', report: null })
  return answer({ id, version: current, state: 'ready', report: { ...card.report, company: { ...card.report.company, name: row.name, inn: row.inn } } })
}

function route(request, url) {
  const path = url.pathname.replace(/^\/api\/counterparty-focus/, '')
  const method = String(request.method || 'GET').toUpperCase()
  const cardMatch = /^\/cards\/([^/]+)$/.exec(path)
  if (method === 'GET' && cardMatch) {
    const id = decodeURIComponent(cardMatch[1])
    const version = url.searchParams.get('version')
    return { kind: 'card', id, version, respond: () => {
      const error = cardOf(id).error
      if (error?.network) throw new TypeError('Failed to fetch')
      if (error?.idle) return failWith(401, 'OSP_IDLE', 'Вкладка простаивает — продолжите работу')
      if (error) return failWith(error.status, error.code ?? null)
      return cardAnswer(id, version)
    } }
  }
  if (method === 'POST' && path === '/imports') {
    return { kind: 'import', id: null, version: null, respond: () => {
      const headers = new Headers(request.headers)
      if (headers.get('x-osp-expected-user') !== user()) return failWith(409, 'OSP_SESSION_MISMATCH')
      const key = headers.get('idempotency-key')
      if (key && jobKeys[key]) return answer({ jobId: jobKeys[key], status: jobs[jobKeys[key]].status, repeated: true })
      const jobId = uuid(Object.keys(jobs).length + 1)
      const now = new Date().toISOString()
      jobs[jobId] = {
        jobId, status: 'queued', reportDate: headers.get('x-focus-report-date'), fileName: decodeURIComponent(headers.get('x-focus-file-name') || ''),
        fileSize: request.body?.size ?? null, attempts: 0, createdAt: now, startedAt: null, finishedAt: null, errorCode: null, result: null,
        skips: { total: 0, items: [], nextAfter: null },
      }
      if (key) jobKeys[key] = jobId
      return answer({ jobId, status: 'queued' }, 202, { location: `/api/counterparty-focus/imports/${jobId}` })
    } }
  }
  const jobMatch = /^\/imports\/([^/]+)$/.exec(path)
  if (method === 'GET' && jobMatch) {
    return { kind: 'job', id: decodeURIComponent(jobMatch[1]), version: null, respond: () => {
      const job = jobs[decodeURIComponent(jobMatch[1])]
      return job ? answer(jobView(job)) : notFound()
    } }
  }
  if (method === 'GET' && path === '/imports') {
    const key = url.searchParams.get('idempotencyKey')
    return { kind: 'find', id: key, version: null, respond: () => (key && jobKeys[key] ? answer({ jobId: jobKeys[key] }) : notFound()) }
  }
  return { kind: 'other', id: null, version: null, respond: () => failWith(404, null) }
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Запрос отменён', 'AbortError')) })
})

async function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url, location.origin)
  const signal = init.signal
  const entry = route({ method: init.method, headers: init.headers, body: init.body }, url)
  const record = { kind: entry.kind, id: entry.id, version: entry.version, answerVersion: null, status: null, bytes: null, unchanged: null, held: false, at: Date.now() }
  stats.requests.push(record)
  if (signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError')
  // Ответ сервер составляет в момент приёма запроса; удержание и задержка — путь ответа до браузера (запоздалый ответ несёт прежние данные).
  let result = null
  let thrown = null
  try { result = entry.respond() } catch (error) { thrown = error }
  const card = entry.kind === 'card' ? cardOf(entry.id) : null
  if (card?.hold) {
    record.held = true
    const ignoreAbort = card.hold.ignoreAbort === true
    let lateAbort = false
    await new Promise((resolve, reject) => {
      const item = { resolve }
      card.held.push(item)
      signal?.addEventListener('abort', () => {
        if (ignoreAbort) { lateAbort = true; return }
        card.held = card.held.filter((h) => h !== item)
        reject(new DOMException('Запрос отменён', 'AbortError'))
      })
    })
    // Транспорт, не заметивший отмену, всё равно доставляет ответ: клиент отвечает за него сам.
    if (lateAbort) return deliver(record, result, thrown)
  }
  if (LATENCY) await wait(LATENCY, signal)
  else await Promise.resolve()
  if (signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError')
  return deliver(record, result, thrown)
}

function deliver(record, result, thrown) {
  if (thrown) throw thrown
  record.status = result.status
  record.bytes = result.bytes
  record.answerVersion = result.body?.version ?? null
  record.unchanged = result.body?.unchanged === true
  return new Response(result.text, { status: result.status, headers: result.headers })
}

window.__focusFake = {
  setReport(id, report) { const card = cardOf(id); card.report = report; card.version = nextVersion() },
  report: makeReport,
  bump(id) { cardOf(id).version = nextVersion() },
  fail(id, error) { cardOf(id).error = error },
  hold(id, options = {}) { cardOf(id).hold = { ignoreAbort: options.ignoreAbort === true } },
  release(id) {
    const card = cardOf(id)
    card.hold = null
    const items = card.held
    card.held = []
    for (const item of items) item.resolve()
  },
  held: (id) => cardOf(id).held.length,
  importApplied: emitFocusImportApplied,
  jobs,
  setJob(jobId, patch) { Object.assign(jobs[jobId], patch) },
  user,
}

export const counterpartyFocus = createCounterpartyFocusClient({ fetchImpl: fakeFetch })
// Как в src/api/counterpartyFocus.js: отчёты есть только на новом портале; ?focusOldPortal=1 — «старый портал».
export const counterpartyFocusAvailable = () => !params.has('focusOldPortal')
