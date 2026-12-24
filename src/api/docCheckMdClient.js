// «.md» (распознанный текст) к PDF заявки ДП/ДС: клиент своего сервера (server/osp-api/src/routes/docCheckMd.js).
// Права и охват проверяет сервер. sourceId — ID PDF в s3_documents. Байты идут через API, ссылки на хранилище нет.
// Ответ — данные или исключение DocCheckMdError { status, code, message }: message — русский текст сервера, status 0 —
// сети нет. Нет своей базы, миграции или маршрута (прежний портал) — list() бросает, и значков в карточке нет.
// Модуль чистый: fetch и токен передаются извне (src/api/docCheckMd.js), как у signalClient.js.
export class DocCheckMdError extends Error {
  constructor(status, body) {
    super(body?.error || (status ? `Сервер ответил ${status}` : 'Сервер недоступен'))
    this.name = 'DocCheckMdError'
    this.status = status
    this.code = body?.code || null
  }
}

const readJson = async (res) => { try { return await res.json() } catch { return null } }

export function createDocCheckMdClient({ fetchImpl, getToken = async () => null }) {
  const filePath = (sourceId) => `/api/doc-check-md/files/${encodeURIComponent(sourceId)}`

  // Удачный ответ — Response как есть (тело читает вызывающий). Отмена (signal) — исключением fetch, без подмены.
  async function send(path, { method = 'GET', body, type, signal } = {}) {
    let res
    try {
      let token = null
      try { token = (await getToken()) || null } catch { /* без токена — по cookie */ }
      const headers = type ? { 'content-type': type } : {}
      if (token) headers.authorization = `Bearer ${token}`
      res = await fetchImpl(path, { method, credentials: 'same-origin', headers, body, signal })
    } catch (err) {
      if (signal?.aborted) throw err
      throw new DocCheckMdError(0)
    }
    if (!res.ok) throw new DocCheckMdError(res.status, await readJson(res))
    return res
  }

  return {
    // [{ sourceId, id, size, uploadedAt, uploadedBy: { name, kind: 'user' | 'key' } }]. Не список (страница сайта вместо
    // ответа на прежнем портале) — тоже отказ.
    async list(requestId) {
      const data = await readJson(await send(`/api/doc-check-md/requests/${encodeURIComponent(requestId)}`))
      if (!Array.isArray(data?.items)) throw new DocCheckMdError(0)
      return data.items
    },

    open: (sourceId, { signal } = {}) => send(filePath(sourceId), { signal }),

    // Загрузить или заменить → { changed, md }. changed: false — те же байты, что уже лежат.
    async put(sourceId, blob) {
      const data = await readJson(await send(filePath(sourceId), { method: 'PUT', body: blob, type: 'text/markdown' }))
      if (!data?.md) throw new DocCheckMdError(0)
      return data
    },

    // Сервер ждёт у DELETE тело-объект (authenticate в app.js).
    async remove(sourceId) {
      return readJson(await send(filePath(sourceId), { method: 'DELETE', body: '{}', type: 'application/json' }))
    },
  }
}
