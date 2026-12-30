// Подмена маршрутов «ИИ-анализа» заявки ДП/ДС для стенда (server/osp-api/src/routes/docCheckAi.js, договор —
// docs/DOC_CHECK_AI.md, разд. 2). Без параметра window.fetch не трогается: маршрутов нет, как на прежнем портале.
//   docCheckAi=1         — маршруты есть; шесть состояний: dcr-1 — анализа нет, dcr-2 — готов (два файла анализа и два файла
//                          портала), dcr-3 — устарел, dcr-4 — в очереди, dcr-5 — в работе, dcr-6 — сбой; основного договора
//                          (contract) в них нет — его ставит тест: __docAi.contract(state, { selected, source, options });
//   docCheckAi=missing   — 503 (выключено или нет миграции); =notfound — 404; =forbidden — 403; =offline — нет сети.
// Управление — window.__docAi: calls ({ method, path, body }), states (Map), set(id, правка), offline, next — очередь
// ответов вне очереди ({ method, status, body }), hold(method) / release() — задержать ответы (тело собирается при
// получении запроса, как у сервера, а отдаётся после release), files (Map id → { name, mimeType, size, url }).
const MODE = new URLSearchParams(window.location.search).get('docCheckAi')
const AT = '2026-12-28T11:20:00.000Z'
const ME = 'Стендов С. С.'
const PDF = 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK'
const VERDICT = `Подписывать в текущей редакции не рекомендуется: найдено три существенных расхождения.

1. Аванс. В договоре 30 %, в понятийном соглашении 20 %.
2. Срок работ. В п. 3.1 окончание 30.06.2027, в графике 15.08.2027.
3. Гарантийное удержание. В договоре не указан порядок его возврата.`

function install() {
  const api = window.__docAi = { calls: [], states: new Map(), files: new Map(), next: [], offline: MODE === 'offline' }
  let holding = null
  let held = []
  api.hold = (method) => { holding = method }
  api.release = () => { holding = null; const all = held; held = []; all.forEach((go) => go()) }
  api.waiting = () => held.length

  const own = (id, name, size = 184000) => {
    api.files.set(id, { name, mimeType: 'application/pdf', size, url: PDF })
    return { id, source: null, name, mimeType: 'application/pdf', size, createdAt: AT, s3Key: null }
  }
  const portal = (id, source, name, s3Key, size) => ({ id, source, name, mimeType: 'application/pdf', size, createdAt: '2026-12-25T09:10:00.000Z', s3Key })
  const result = () => ({
    verdict: VERDICT,
    at: AT,
    files: [
      own('ai-report', 'Отчёт о проверке договора.pdf'),
      own('ai-table', 'Протокол разногласий, черновик с очень длинным названием без сокращений.pdf', 96000),
      portal('dcr-file-2', 'request', 'Понятийное соглашение СУ2.pdf', 'doc-check-requests/dcr-2/concept.pdf', 512000),
      portal('k-file-1', 'contract', 'Приложение 2. График работ.pdf', 'contracts/k-1/graph.pdf', 240000),
    ],
  })
  window.__fakeFiles = { ...(window.__fakeFiles || {}), 'doc-check-requests/dcr-2/concept.pdf': PDF, 'contracts/k-1/graph.pdf': PDF }

  const job = (state, extra = {}) => ({ id: 'job-1', state, requestedBy: ME, requestedAt: '2026-12-28T12:30:00.000Z', startedAt: null, failedAt: null, failure: null, ...extra })
  const empty = (requestId) => ({ requestId, readOnly: false, job: null, result: null, outdated: false, contract: null, comment: null, commentVersion: 0 })
  const seed = (id, patch) => api.states.set(id, { ...empty(id), ...patch })
  seed('dcr-2', { result: result(), comment: { text: 'Аванс 20 % подтверждён, подрядчику отправлен запрос.', by: 'Юристова М. А.', at: '2026-12-28T12:05:00.000Z' }, commentVersion: 2 })
  seed('dcr-3', { result: result(), outdated: true })
  seed('dcr-4', { job: job('waiting'), comment: { text: 'Обратите внимание на порядок сдачи работ.', by: ME, at: '2026-12-28T12:29:00.000Z' }, commentVersion: 1 })
  seed('dcr-5', { job: job('processing', { startedAt: '2026-12-28T12:41:00.000Z' }), result: result(), outdated: true })
  seed('dcr-6', { job: job('failed', { failedAt: '2026-12-28T10:02:00.000Z', failure: { code: 'timeout', text: 'истекло время ожидания ответа' } }) })

  const stateOf = (id) => api.states.get(id) || empty(id)
  api.set = (id, patch) => api.states.set(id, { ...stateOf(id), ...patch })
  api.job = job
  api.contract = (state, { selected = null, source = null, options = [] } = {}) => ({ state, selected, source, options })

  const conflict = (s) => [409, { error: 'Комментарий уже изменён другим пользователем', code: 'comment_conflict', comment: s.comment, commentVersion: s.commentVersion }]
  const commented = (id, text) => ({ comment: text ? { text, by: ME, at: new Date().toISOString() } : null, commentVersion: stateOf(id).commentVersion + 1 })

  // → [статус, тело].
  function handle(method, parts, body) {
    if (MODE === 'missing') return [503, { error: 'Раздел временно недоступен', code: 'OSP_UNAVAILABLE' }]
    if (MODE === 'notfound') return [404, { error: 'Заявка не найдена', code: 'not_found' }]
    if (MODE === 'forbidden') return [403, { error: 'Нет прав' }]
    const [kind, id, part] = parts
    if (kind === 'files') {
      const file = api.files.get(id)
      if (!file) return [404, { error: 'Файл не найден', code: 'not_found' }]
      const url = api.remote ? `https://fake-s3.invalid/${encodeURIComponent(`ai/${id}`)}` : file.url
      if (api.remote) window.__fakeFiles = { ...window.__fakeFiles, [`ai/${id}`]: file.url }
      return [200, { url, name: file.name, mimeType: file.mimeType, size: file.size }]
    }
    const s = stateOf(id)
    const active = s.job?.state === 'waiting' || s.job?.state === 'processing'
    if (method === 'GET') return [200, s]
    if (part === 'comment' && method === 'PUT') {
      if (body.version !== s.commentVersion) return conflict(s)
      api.set(id, commented(id, body.text.trim()))
      return [200, stateOf(id)]
    }
    if (part === 'job' && method === 'POST') {
      if (active) return [409, { error: 'Заявка на анализ уже ждёт или в работе', code: 'job_active' }]
      const picked = s.contract?.options.find((c) => c.id === body.contractId)
      if (body.contractId && !picked) return [409, { error: 'Список договоров изменился — выберите договор ещё раз', code: 'contract_changed' }]
      if ('comment' in body) {
        if (body.commentVersion !== s.commentVersion) return conflict(s)
        api.set(id, commented(id, body.comment.trim()))
      }
      api.set(id, { job: job('waiting') })
      if ('contractId' in body) api.set(id, { contract: { ...s.contract, selected: picked || null, source: picked ? 'lawyer' : null } })
      return [201, stateOf(id)]
    }
    if (part === 'job' && method === 'DELETE') {
      if (s.job?.state === 'processing') return [409, { error: 'Анализ уже выполняется — отозвать нельзя', code: 'job_processing' }]
      api.set(id, { job: null })
      return [200, stateOf(id)]
    }
    return [404, { error: 'Нет такого метода' }]
  }

  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    let url
    try { url = new URL(String(input?.url || input), window.location.origin) } catch { return realFetch(input, init) }
    if (!url.pathname.startsWith('/api/doc-check-ai/')) return realFetch(input, init)
    const method = String(init.method || 'GET').toUpperCase()
    api.calls.push({ method, path: `${url.pathname.slice('/api/doc-check-ai/'.length)}${url.search}`, body: init.body ?? null })
    if (api.offline) throw new TypeError('Failed to fetch')
    const queued = api.next.findIndex((n) => n.method === method)
    const [status, data] = queued >= 0
      ? api.next.splice(queued, 1).map((n) => [n.status, n.body])[0]
      : handle(method, url.pathname.split('/').slice(3), init.body ? JSON.parse(init.body) : null)
    const answer = JSON.stringify(data)
    if (holding === method) await new Promise((go) => held.push(go))
    return new Response(answer, { status, headers: { 'content-type': 'application/json' } })
  }
}

if (MODE) install()
