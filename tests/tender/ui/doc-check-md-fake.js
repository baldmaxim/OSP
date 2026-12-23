// Подмена маршрутов «.md» к PDF заявки для стенда (server/osp-api/src/routes/docCheckMd.js). Без параметра window.fetch не
// трогается: маршрутов нет, как на прежнем портале, — кнопок «.md» нет.
//   docCheckMd=1       — маршруты есть; у «Понятийное соглашение СУ2.pdf» заявки dcr-2 уже лежит .md, загруженный ключом;
//   docCheckMd=missing — ответ 503 (своя база без миграции 20270411).
// Состояние и журнал — window.__docMd: items (ID PDF → запись с text), calls ({ method, path, body }), next — очередь
// ответов вне очереди на PUT / DELETE ({ status, body }).
const MODE = new URLSearchParams(window.location.search).get('docCheckMd')

function install() {
  const api = window.__docMd = { items: new Map(), calls: [], next: [] }
  let seq = 0
  const record = (sourceId, text, by) => ({
    sourceId, id: `md-${++seq}`, size: new Blob([text]).size, text, uploadedAt: '2026-12-23T09:00:00Z', uploadedBy: by,
  })
  api.items.set('dcr-file-2', record('dcr-file-2', '# Понятийное соглашение\n', { name: 'Бот распознавания', kind: 'key' }))
  const view = (item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'text'))
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
  const notFound = () => json(404, { error: 'Файл не найден', code: 'not_found' })

  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    let url
    try { url = new URL(String(input?.url || input), window.location.origin) } catch { return realFetch(input, init) }
    if (!url.pathname.startsWith('/api/doc-check-md/')) return realFetch(input, init)
    const method = String(init.method || 'GET').toUpperCase()
    const body = init.body instanceof Blob ? await init.body.text() : init.body ?? null
    api.calls.push({ method, path: url.pathname, body, type: new Headers(init.headers || {}).get('content-type') })
    if (MODE === 'missing') return json(503, { error: 'База недоступна', code: 'OSP_UNAVAILABLE' })
    const [, , , kind, id] = url.pathname.split('/')
    if (kind === 'requests') {
      const files = new Set((window.__fakeDb?.s3_documents || []).filter((d) => d.owner_id === id).map((d) => d.id))
      return json(200, { items: [...api.items.values()].filter((m) => files.has(m.sourceId)).map(view) })
    }
    const item = api.items.get(id)
    if (method === 'GET') {
      return item ? new Response(item.text, { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8' } }) : notFound()
    }
    const queued = api.next.shift()
    if (queued) return json(queued.status, queued.body)
    if (method === 'DELETE') return json(200, { deleted: api.items.delete(id) })
    if (item?.text === body) return json(200, { changed: false, md: view(item) })
    const next = record(id, body, { name: 'Стендов Стенд Стендович', kind: 'user' })
    api.items.set(id, next)
    return json(item ? 200 : 201, { changed: true, md: view(next) })
  }
}

if (MODE) install()
