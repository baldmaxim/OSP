// Синтетические задания импорта «Контур.Фокус» для подменного сервера (fake-counterparty-focus.js): POST /imports, GET /imports/{jobId},
// GET /imports?idempotencyKey=. Контракт — docs/COUNTERPARTIES_API.md §7 и журнал этапа 3 («HTTP (S4)»). Данные вымышленные.
//
// Управление из теста — window.__focusImports:
//   plan(config)          — настроить СЛЕДУЮЩЕЕ создаваемое задание: { steps: ['queued','running','succeeded'], applies: ['cp-1', …] (карточки, у которых
//                           после успеха появится отчёт), skips: [{ row, code, field }] (все записи пропусков), skipsTruncated, result (свой итог целиком),
//                           errorCode (для steps, оканчивающихся на 'failed') };
//   advance(jobId?)       — задание на следующий шаг своего плана (последнее созданное, если ID не указан); на 'succeeded' карточки из applies получают отчёт;
//   reauth(code|null)     — POST → 403 с кодом отказа сессии (по умолчанию OSP_SSO_REAUTH_REQUIRED);
//   pause(on)             — приём выключен: POST → 503 OSP_IMPORT_DISABLED; чтение хода и поиск по ключу работают;
//   refuse(config|null)   — POST отклонён до создания задания: { status, code, retryAfter } (например 503 OSP_BUSY); null — снять;
//   loseNext({ pause })   — следующий POST «коммитится» (задание создано), а ответ теряется (сетевой сбой); pause — после этого приём на паузе;
//   holdPost() / releasePost() — удержать ответ на POST (запрос принят сервером) / отдать удержанные;
//   expire(jobId?)        — итог задания больше не хранится: GET → 404, поиск по ключу → 404;
//   failReads(error|null) — сбой чтения хода и поиска: { network: true } | { status, code } (null — снять);
//   lastJobId(), jobs, keys.
// Сервер «видит» учётку по window.__focusServerUser (если задан) или window.__testRole.user.id — для проверки 409 OSP_SESSION_MISMATCH.
const SKIPS_MAX_LIMIT = 1000
// Задания переживают перезагрузку страницы (проверка восстановления попыток): они лежат в sessionStorage вкладки.
const PERSIST_KEY = 'osp:focusImportsFake'

export function createImportsFake({ answer, failWith, notFound, user, jobs, jobKeys, uuid, applyReport }) {
  const cfg = { reauth: null, refuse: null, paused: false, loseNext: false, pauseOnLoss: false, holdPost: false, next: null, readError: null }
  const heldPosts = []
  let lastId = null
  const persist = () => { try { sessionStorage.setItem(PERSIST_KEY, JSON.stringify({ jobs, keys: jobKeys, lastId })) } catch { /* стенд без хранилища */ } }
  try {
    const saved = JSON.parse(sessionStorage.getItem(PERSIST_KEY) || 'null')
    if (saved) { Object.assign(jobs, saved.jobs); Object.assign(jobKeys, saved.keys); lastId = saved.lastId }
  } catch { /* пустое состояние */ }

  const tallyCodes = (skips) => {
    const codes = {}
    for (const skip of skips) codes[skip.code] = (codes[skip.code] || 0) + 1
    return codes
  }

  function createJob(headers, request) {
    const plan = cfg.next || {}
    cfg.next = null
    const jobId = uuid(Object.keys(jobs).length + 1)
    const skips = plan.skips || []
    const applies = plan.applies || []
    const skippedRows = new Set(skips.map((skip) => skip.row)).size
    const stored = plan.skipsTruncated ? skips.slice(0, plan.storedSkips ?? Math.max(1, Math.floor(skips.length / 2))) : skips
    const now = new Date().toISOString()
    jobs[jobId] = {
      jobId, status: 'queued', steps: plan.steps || ['queued', 'running', 'succeeded'], step: 0, applies, errorCode: plan.errorCode ?? null,
      reportDate: headers.get('x-focus-report-date'), fileName: decodeURIComponent(headers.get('x-focus-file-name') || ''), fileSize: request.body?.size ?? null,
      attempts: 1, createdAt: now, startedAt: null, finishedAt: null, expired: false, key: headers.get('idempotency-key'),
      allSkips: stored, skipsTotal: plan.skipsTruncated ? skips.length : stored.length,
      result: plan.result || {
        v: 1, sheet: 'Список организаций', rows: applies.length + skippedRows, updated: applies.length, unchanged: plan.unchanged ?? 0, skipped: skippedRows,
        codes: tallyCodes(skips), skipsTruncated: plan.skipsTruncated === true, missingOptional: [],
      },
    }
    lastId = jobId
    if (jobs[jobId].key) jobKeys[jobs[jobId].key] = jobId
    persist()
    return jobs[jobId]
  }

  function jobAnswer(job, params) {
    const limit = Math.min(SKIPS_MAX_LIMIT, Math.max(1, Number(params.get('skipsLimit')) || 100))
    const after = Math.max(0, Number(params.get('skipsAfter')) || 0)
    const done = job.status === 'succeeded'
    const items = done ? job.allSkips.slice(after, after + limit) : []
    const nextAfter = done && after + limit < job.allSkips.length ? after + limit : null
    return answer({
      jobId: job.jobId, status: job.status, reportDate: job.reportDate, fileName: job.fileName, fileSize: job.fileSize,
      attempts: job.attempts, maxAttempts: 3, createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
      errorCode: job.status === 'failed' ? job.errorCode : null, result: done ? job.result : null,
      skips: { total: done ? job.skipsTotal : 0, items, nextAfter },
    })
  }

  const readFailure = () => {
    const error = cfg.readError
    if (!error) return null
    if (error.network) throw new TypeError('Failed to fetch')
    return failWith(error.status, error.code ?? null)
  }

  // → запись маршрута для fakeFetch или null (маршрут не про импорт).
  function route(request, url, path, method) {
    if (method === 'POST' && path === '/imports') {
      const entry = { kind: 'import', id: new Headers(request.headers).get('idempotency-key'), version: null }
      entry.respond = () => {
        const headers = new Headers(request.headers)
        if (headers.get('x-osp-expected-user') !== user()) return failWith(409, 'OSP_SESSION_MISMATCH', 'Сессия изменилась')
        if (cfg.reauth) return failWith(403, cfg.reauth, 'Нужен повторный вход')
        if (cfg.paused) return answer({ error: 'Приём выгрузок сейчас выключен на сервере', code: 'OSP_IMPORT_DISABLED' }, 503, { 'retry-after': '30' })
        if (cfg.refuse) return answer({ error: 'Сервер занят', code: cfg.refuse.code }, cfg.refuse.status, cfg.refuse.retryAfter ? { 'retry-after': String(cfg.refuse.retryAfter) } : {})
        const name = decodeURIComponent(headers.get('x-focus-file-name') || '')
        // Дата в имени: реестровый вид «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» или карточка компании «<название>-<ОГРН 13/15>-ГГГГ-ММ-ДД.xlsx».
        const nameDate = /^Мои_контрагенты-(\d{4}-\d{2}-\d{2})\.xlsx$/.exec(name)?.[1] ?? /^.+-(?:\d{13}|\d{15})-(\d{4}-\d{2}-\d{2})\.xlsx$/.exec(name)?.[1] ?? null
        const headerDate = headers.get('x-focus-report-date')
        if (!headerDate && !nameDate) return answer({ error: 'Не указана дата отчёта', code: 'OSP_BAD_REQUEST' }, 400)
        if (headerDate && nameDate && headerDate !== nameDate) return answer({ error: 'Дата в заголовке не совпадает с датой в имени файла', code: 'OSP_BAD_REQUEST' }, 400)
        const key = headers.get('idempotency-key')
        if (key && jobKeys[key] && jobs[jobKeys[key]] && !jobs[jobKeys[key]].expired) {
          const old = jobs[jobKeys[key]]
          return answer({ jobId: old.jobId, status: old.status, repeated: true })
        }
        const job = createJob(headers, request)
        if (cfg.loseNext) { cfg.loseNext = false; if (cfg.pauseOnLoss) cfg.paused = true; throw new TypeError('Failed to fetch') }
        return answer({ jobId: job.jobId, status: 'queued' }, 202, { location: `/api/counterparty-focus/imports/${job.jobId}` })
      }
      entry.gate = (signal) => {
        if (!cfg.holdPost) return null
        return new Promise((resolve, reject) => {
          const item = { resolve }
          heldPosts.push(item)
          signal?.addEventListener('abort', () => {
            const at = heldPosts.indexOf(item)
            if (at >= 0) heldPosts.splice(at, 1)
            reject(new DOMException('Запрос отменён', 'AbortError'))
          })
        })
      }
      return entry
    }
    const match = /^\/imports\/([^/]+)$/.exec(path)
    if (method === 'GET' && match) {
      const id = decodeURIComponent(match[1])
      return { kind: 'job', id, version: null, respond: () => {
        const failure = readFailure()
        if (failure) return failure
        const job = jobs[id]
        return job && !job.expired ? jobAnswer(job, url.searchParams) : notFound()
      } }
    }
    if (method === 'GET' && path === '/imports') {
      const key = url.searchParams.get('idempotencyKey')
      return { kind: 'find', id: key, version: null, respond: () => {
        const failure = readFailure()
        if (failure) return failure
        const job = key ? jobs[jobKeys[key]] : null
        return job && !job.expired ? answer({ jobId: job.jobId }) : notFound()
      } }
    }
    return null
  }

  const api = {
    plan(config) { cfg.next = config },
    advance(jobId = lastId) {
      const job = jobs[jobId]
      if (!job || job.step >= job.steps.length - 1) return job?.status ?? null
      job.step += 1
      job.status = job.steps[job.step]
      if (job.status === 'running') job.startedAt = new Date().toISOString()
      if (job.status === 'succeeded' || job.status === 'failed') {
        job.finishedAt = new Date().toISOString()
        if (job.status === 'succeeded') for (const id of job.applies) applyReport(id, job.reportDate, job.fileName)
      }
      persist()
      return job.status
    },
    pause(on = true) { cfg.paused = on },
    refuse(config) { cfg.refuse = config },
    reauth(code = 'OSP_SSO_REAUTH_REQUIRED') { cfg.reauth = code }, // POST → 403 с этим кодом (допуск СУ-10 закрыт и т. п.); reauth(null) — снять
    loseNext({ pause = false } = {}) { cfg.loseNext = true; cfg.pauseOnLoss = pause },
    holdPost() { cfg.holdPost = true },
    releasePost() {
      cfg.holdPost = false
      for (const item of heldPosts.splice(0)) item.resolve()
    },
    expire(jobId = lastId) { if (jobs[jobId]) { jobs[jobId].expired = true; persist() } },
    failReads(error) { cfg.readError = error },
    lastJobId: () => lastId,
    jobs,
    keys: jobKeys,
  }
  return { route, api }
}
