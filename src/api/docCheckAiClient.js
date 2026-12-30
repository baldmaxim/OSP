// «ИИ-анализ» заявки ДП/ДС: клиент своего сервера (server/osp-api/src/routes/docCheckAi.js, договор — docs/DOC_CHECK_AI.md,
// разд. 2). Права и охват проверяет сервер. Ответ — данные или исключение DocCheckAiError { status, code, message }:
// message — русский текст сервера. Три вида отказа различаются: unavailable — функции нет (503, 404, 403 или страница
// сайта вместо ответа на прежнем портале); code — отказ с причиной (у comment_conflict ещё comment и commentVersion —
// действующие); status 0 — нет сети. Модуль чистый: fetch и токен передаются извне (src/api/docCheckAi.js).
export class DocCheckAiError extends Error {
  constructor(status, body) {
    super(body?.error || (status === 200 ? 'Неожиданный ответ сервера' : status ? `Сервер ответил ${status}` : 'Сервер недоступен'))
    this.name = 'DocCheckAiError'
    this.status = status
    this.code = body?.code || null
    this.comment = body?.comment ?? null
    this.commentVersion = body?.commentVersion ?? null
  }

  // Имеет смысл для чтения состояния: при таком ответе кнопки в карточке нет.
  get unavailable() {
    return [200, 403, 404, 503].includes(this.status)
  }
}

const readJson = async (res) => { try { return await res.json() } catch { return null } }
const isState = (data) => typeof data?.requestId === 'string' && Number.isInteger(data.commentVersion)

export function createDocCheckAiClient({ fetchImpl, getToken = async () => null }) {
  const requestPath = (requestId) => `/api/doc-check-ai/requests/${encodeURIComponent(requestId)}`

  async function send(path, { method = 'GET', body } = {}) {
    let res
    try {
      let token = null
      try { token = (await getToken()) || null } catch { /* без токена — по cookie */ }
      const headers = body ? { 'content-type': 'application/json' } : {}
      if (token) headers.authorization = `Bearer ${token}`
      res = await fetchImpl(path, { method, credentials: 'same-origin', headers, body: body && JSON.stringify(body) })
    } catch {
      throw new DocCheckAiError(0)
    }
    if (!res.ok) throw new DocCheckAiError(res.status, await readJson(res))
    return readJson(res)
  }

  async function state(path, options) {
    const data = await send(path, options)
    if (!isState(data)) throw new DocCheckAiError(200)
    return data
  }

  return {
    get: (requestId) => state(requestPath(requestId)),

    // options — { comment, commentVersion }: несохранённый комментарий уходит тем же запросом; { contractId }: основной договор, выбранный
    // юристом, null — без договора; без поля договор находит портал.
    request: (requestId, options) => state(`${requestPath(requestId)}/job`, { method: 'POST', body: options || {} }),

    // Сервер ждёт у DELETE тело-объект (authenticate в app.js).
    cancel: (requestId) => state(`${requestPath(requestId)}/job`, { method: 'DELETE', body: {} }),

    saveComment: (requestId, { text, version }) => state(`${requestPath(requestId)}/comment`, { method: 'PUT', body: { text, version } }),

    // → { url, name, mimeType, size }. Ссылка живёт недолго: перед каждым открытием и скачиванием — новая.
    async link(fileId, { download = false } = {}) {
      const data = await send(`/api/doc-check-ai/files/${encodeURIComponent(fileId)}/link${download ? '?download=1' : ''}`)
      if (typeof data?.url !== 'string') throw new DocCheckAiError(200)
      return data
    },
  }
}
