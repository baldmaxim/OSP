// Фальшивый API выгрузки для тестов программы на ПК: `node:http`, состояние в памяти, контракт — ТЗ, п. 4.1–4.8.
// Хеши считает эталонный модуль сервера (server/osp-api/src/lib/docReviewHash.js), а не код клиента: клиент
// сверяется с эталоном, а не сам с собой. Данные вымышленные.
//
//   const api = await startFakeApi()
//   api.baseUrl                         http://127.0.0.1:<порт>/api/doc-review/v1
//   api.addRequest({ n, ... }) -> id    api.patchRequest(id, (pkg) => { ... })    api.removeRequest(id)
//   api.addContract({ n, ... }) -> id   api.patchContract(id, fn)                 api.removeContract(id)
//   api.setFile(id, { content, firstContent, etag, name, chunkSize, delayMs, stallAfter })  файл для GET и HEAD /files/<id> (ТЗ, п. 4.6):
//                                       ETag, Accept-Ranges, Range + If-Range → 206, диапазон вне файла → 416,
//                                       Content-Disposition; смена `content` и `etag` — «объект в хранилище изменили»;
//                                       firstContent — подмена байтов при первой отдаче целого файла
//   api.setFileStatus(id, 409 | 410 | 404 | null)  постоянный ответ на файл (OSP_FILE_CHANGED, OSP_FILE_MISSING, OSP_NOT_FOUND)
//   api.maxActiveFiles()                наибольшее число одновременных скачиваний (предел портала — 4)
//   api.fileCalls(id, method = 'GET')   запросы к файлу; api.downloads(id) — число GET с ответом 200 или 206
//   api.freezeIndex() / api.thawIndex() индекс отстаёт от пакетов (ТЗ, п. 4.2: до 60 с)
//   api.fault({ match, skip, times, ... })  внедрение сбоев (см. fault ниже); для файлов: dropAfterBytes — обрыв посреди тела,
//                                       status 429 без retryAfter — ответ nginx без Retry-After
//   api.calls                           журнал запросов: { method, url, status, ifNoneMatch, userAgent, keyOk }
//   api.enableCorpusHash(true)          сервер «после выкладки журнала обработки»: у пакета заявки верхнее поле `corpusHash` (хеш корпуса:
//                                       файлы заявки и записей реестра её цепочки, docReviewCorpus.js), оно входит в `hash`; элемент
//                                       индекса — { id, number, hash, corpusHash }. Хеш пересчитывается при каждой отдаче, как на сервере:
//                                       новый файл записи цепочки меняет `corpusHash` и `hash` заявки. По умолчанию выключено (сервер до выкладки)
//   api.revokeKey() / api.setWeakEtag(true) / api.close()
import http from 'node:http'
import { createHash } from 'node:crypto'
import { stateHash, etagOf } from '../../../server/osp-api/src/lib/docReviewHash.js'
import { corpusFromPackages, corpusHashOf } from '../../../server/osp-api/src/lib/docReviewCorpus.js'

export const TEST_KEY = 'osp_FakeKeyForTests_0123456789abcdef'
export const API_PREFIX = '/api/doc-review/v1'

export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const iso = (n) => new Date(Date.UTC(2026, 11, 10, 7, 0, 0) + n * 1000).toISOString()

export function makeFile({ n, id = uuid(0x3000 + n), name = `Файл ${n}.docx`, content = `содержимое ${n}`, category = 'general' }) {
  return {
    id, category, name, size: Buffer.byteLength(content), mime: 'application/octet-stream',
    sha256: sha256(content), uploadedAt: iso(n), uploadedBy: { id: uuid(0x10), name: 'Сотрудник ОСП' }, note: null,
  }
}

export function makeRequest({ n, id = uuid(0x1000 + n), type = 'ds', status = 'new', files = [], messages = [], contractId = null, deletedAt = null, archivedAt = null, notes = `Примечание ${n}` }) {
  return {
    schema: 1,
    request: {
      id, number: n, type, status, priority: null, labels: [], dueDate: null, docNumber: String(n), docDate: '2026-12-10', notes, emailLink: null,
      object: { id: uuid(0x20), name: 'ЖК Тестовый', code: 'TS' },
      counterparty: { id: uuid(0x21), name: 'ООО «Тест»', inn: '7700000000' },
      tenderId: null, author: { id: uuid(0x10), name: 'Сотрудник ОСП' },
      assignees: [{ id: uuid(0x11), name: 'Юрист ОСП' }], manualAssignees: [], psdcResponsible: null,
      steps: [{ id: uuid(0x4000 + n), title: 'Сверить реквизиты', done: false }],
      contractId, createdAt: iso(n), archivedAt, deletedAt,
    },
    files,
    messages,
    history: [{ id: uuid(0x5000 + n), at: iso(n), actor: { name: 'Сотрудник ОСП', role: 'lawyer' }, event: 'created', field: null, old: null, new: null, description: 'Заявка создана' }],
  }
}

export function makeContract({ n, id = uuid(0x2000 + n), requestId = null, parentId = null, rootId = null, type = 'ds_extra', files = [], deletedAt = null }) {
  return {
    schema: 1,
    contract: {
      id, displayId: n, type, status: 'in_work', number: String(n), date: '2026-12-10', subject: `Предмет ${n}`, objectId: uuid(0x20),
      counterparties: [{ id: uuid(0x21), name: 'ООО «Тест»', inn: '7700000000' }],
      parentId, rootId, requestId, tenderId: null, acceptedDate: null, signedDate: null, createdAt: iso(n), deletedAt,
    },
    appendices: [],
    files,
  }
}

const matches = (match, req) => {
  if (!match) return true
  if (typeof match === 'function') return match(req)
  if (match instanceof RegExp) return match.test(req.path)
  return req.path.startsWith(match)
}

export async function startFakeApi({ keys = [TEST_KEY] } = {}) {
  const state = { activeFiles: 0, maxActiveFiles: 0, requests: new Map(), contracts: new Map(), files: new Map(), frozen: null, weakEtag: false, revoked: new Set(), faults: [], fileStatus: new Map(), corpusHash: false }
  const calls = []

  // Тело как его отдаёт сервер без `hash`: у заявки при включённом corpusHash — верхнее поле `corpusHash` (в хеш оно входит).
  const served = (body) => (state.corpusHash && body.request
    ? { ...body, corpusHash: corpusHashOf(corpusFromPackages(body, (id) => state.contracts.get(id))) }
    : body)
  const bodyWithHash = (body) => { const full = served(body); return { ...full, hash: stateHash(full) } }
  const buildIndex = () => {
    const requests = [...state.requests.values()].sort((a, b) => a.request.number - b.request.number)
      .map((b) => { const full = served(b); return { id: b.request.id, number: b.request.number, hash: stateHash(full), ...(full.corpusHash ? { corpusHash: full.corpusHash } : {}) } })
    const contracts = [...state.contracts.values()].sort((a, b) => a.contract.displayId - b.contract.displayId)
      .map((b) => ({ id: b.contract.id, displayId: b.contract.displayId, hash: stateHash(b) }))
    return { schema: 1, requests, contracts }
  }
  const currentIndex = () => state.frozen ?? buildIndex()
  const clone = (value) => JSON.parse(JSON.stringify(value))

  const sendJson = (res, status, body, headers = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), ...headers })
    res.end(text)
  }
  const sendError = (res, status, code, error, headers = {}) => sendJson(res, status, { error, code }, headers)

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fake')
    const entry = {
      method: req.method, url: req.url, path: url.pathname, status: 0, ifNoneMatch: req.headers['if-none-match'] ?? null,
      range: req.headers.range ?? null, ifRange: req.headers['if-range'] ?? null, userAgent: req.headers['user-agent'] ?? null, keyOk: false,
    }
    calls.push(entry)
    const writeHead = res.writeHead.bind(res)
    res.writeHead = (code, ...rest) => { entry.status = code; return writeHead(code, ...rest) }
    res.on('finish', () => { entry.status = res.statusCode })
    req.socket.on('close', () => { if (!res.writableFinished) entry.status = entry.status || 0 })

    // Ключ — только в заголовке; в адресе не принимается (ТЗ, п. 3).
    const key = req.headers['x-api-key']
    if (url.searchParams.has('key') || !key) return sendError(res, 401, 'OSP_API_KEY_MISSING', 'Ключ API не передан в заголовке X-API-Key')
    if (state.revoked.has(key)) return sendError(res, 401, 'OSP_API_KEY_REVOKED', 'Ключ API отозван')
    if (!keys.includes(key)) return sendError(res, 401, 'OSP_API_KEY_INVALID', 'Ключ API неверен')
    entry.keyOk = true
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'OSP_METHOD', 'Только чтение')
    if (!url.pathname.startsWith(`${API_PREFIX}/`)) return sendError(res, 404, 'OSP_NOT_FOUND', 'Не найдено')
    const route = url.pathname.slice(API_PREFIX.length)

    // Внедрение сбоев: первый подходящий и ещё не исчерпанный.
    const fault = state.faults.find((f) => matches(f.match, { path: route, method: req.method }) && f.used < f.times && (f.seen++ >= f.skip))
    if (fault) {
      fault.used++
      if (fault.drop) { req.socket.destroy(); return }
      if (fault.hang) return
      if (fault.truncate) {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': 100000 })
        res.write('{"schema":1,"hash":"')
        setTimeout(() => req.socket.destroy(), 10)
        return
      }
      if (fault.status) {
        const headers = fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {}
        if (fault.html) {
          const text = '<html><body>Too Many Requests</body></html>'
          res.writeHead(fault.status, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(text), ...headers })
          return res.end(text)
        }
        if (fault.noCode) return sendJson(res, fault.status, { error: fault.error ?? 'Ошибка' }, headers)
        if (fault.plainJson) return sendJson(res, fault.status, { message: fault.error ?? 'Ошибка' }, headers)
        return sendError(res, fault.status, fault.code ?? 'OSP_ERROR', fault.error ?? 'Ошибка', headers)
      }
      if (fault.redirect) {
        res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' })
        return res.end()
      }
      if (fault.invalidJson) {
        const text = '{"schema":1,"hash":'
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
        return res.end(text)
      }
      if (fault.corrupt) {
        // Тело другое, hash прежний: ответ повреждён в пути.
        const body = route.startsWith('/requests/') ? state.requests.get(route.split('/')[2]) : state.contracts.get(route.split('/')[2])
        if (body) {
          const broken = clone(bodyWithHash(body))
          if (broken.request) broken.request.notes = `${broken.request.notes}!`
          else broken.contract.subject = `${broken.contract.subject}!`
          return sendJson(res, 200, broken)
        }
      }
      if (fault.badIndexEtag) fault.applied = true
    }

    const file = /^\/files\/([^/]+)$/.exec(route)
    if (file) {
      const id = file[1]
      const forced = state.fileStatus.get(id)
      if (forced) {
        const text = { 409: ['OSP_FILE_CHANGED', 'Объект в хранилище изменён после загрузки'], 410: ['OSP_FILE_MISSING', 'Объекта нет в хранилище'], 404: ['OSP_NOT_FOUND', 'Не найдено'] }[forced]
        return sendError(res, forced, text[0], text[1])
      }
      const stored = state.files.get(id)
      if (!stored) return sendError(res, 404, 'OSP_NOT_FOUND', 'Не найдено')
      // firstContent: первая отдача целого файла — «подмена байтов» (дальше — настоящее содержимое).
      let content = stored.content
      if (stored.firstContent && req.method === 'GET' && !req.headers.range) {
        content = stored.firstContent
        stored.firstContent = null
      }
      const total = content.length
      const baseHeaders = {
        'content-type': 'application/octet-stream', 'accept-ranges': 'bytes', etag: stored.etag,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(stored.name ?? id)}`,
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...baseHeaders, 'content-length': total })
        return res.end()
      }
      // Докачка (ТЗ, п. 4.6): Range без If-Range или с совпавшим ETag → 206; изменённый объект → 200 с полным файлом.
      const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
      const ifRange = req.headers['if-range']
      let start = 0
      let status = 200
      if (range && (!ifRange || ifRange === stored.etag)) {
        start = Number(range[1])
        if (start >= total) {
          res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${total}`, 'content-length': 0 })
          return res.end()
        }
        status = 206
      }
      const body = content.subarray(start)
      res.writeHead(status, { ...baseHeaders, 'content-length': body.length, ...(status === 206 ? { 'content-range': `bytes ${start}-${total - 1}/${total}` } : {}) })
      let sent = 0
      let chunks = 0
      const timers = new Set()
      state.activeFiles += 1
      state.maxActiveFiles = Math.max(state.maxActiveFiles, state.activeFiles)
      let counted = true
      const done = () => { if (counted) { counted = false; state.activeFiles -= 1 } }
      res.on('finish', done)
      res.on('close', () => { done(); for (const t of timers) clearTimeout(t) })
      const next = () => {
        if (sent >= body.length) return res.end()
        if (chunks >= stored.stallAfter) return // зависание: ни данных, ни конца
        if (fault?.dropAfterBytes !== undefined && sent >= fault.dropAfterBytes) { req.socket.destroy(); return } // обрыв посреди тела
        res.write(body.subarray(sent, sent + stored.chunkSize))
        sent += stored.chunkSize
        chunks += 1
        if (sent >= body.length) return res.end() // последний кусок — сразу конец: клиент ждёт ровно столько, сколько занимает тело
        const t = setTimeout(() => { timers.delete(t); next() }, stored.delayMs)
        timers.add(t)
      }
      next()
      return
    }
    if (route === '/me') {
      return sendJson(res, 200, { schema: 1, key: { id: uuid(0x99), name: 'Тестовый ключ', prefix: 'osp_Fake', expiresOn: null }, resources: ['doc_review'], objects: 'all', serverTime: new Date().toISOString() })
    }
    if (route === '/index') {
      const index = currentIndex()
      let etag = etagOf(index)
      if (fault?.badIndexEtag) etag = `"${'0'.repeat(64)}"`
      if (state.weakEtag) etag = `W/${etag}`
      const wanted = String(req.headers['if-none-match'] ?? '').split(',').map((v) => v.trim().replace(/^W\//, ''))
      if (wanted.includes(etag.replace(/^W\//, ''))) {
        res.writeHead(304, { etag })
        return res.end()
      }
      return sendJson(res, 200, index, { etag })
    }
    const pkg = /^\/(requests|contracts)\/([^/]+)$/.exec(route)
    if (pkg) {
      const body = (pkg[1] === 'requests' ? state.requests : state.contracts).get(pkg[2])
      if (!body) return sendError(res, 404, 'OSP_NOT_FOUND', 'Не найдено')
      return sendJson(res, 200, bodyWithHash(body))
    }
    return sendError(res, 404, 'OSP_NOT_FOUND', 'Не найдено')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  return {
    baseUrl: `http://127.0.0.1:${port}${API_PREFIX}`,
    calls,
    state,
    addRequest(opts) {
      const body = makeRequest(opts)
      state.requests.set(body.request.id, body)
      return body.request.id
    },
    addContract(opts) {
      const body = makeContract(opts)
      state.contracts.set(body.contract.id, body)
      return body.contract.id
    },
    patchRequest(id, fn) { fn(state.requests.get(id)); return stateHash(served(state.requests.get(id))) },
    patchContract(id, fn) { fn(state.contracts.get(id)); return stateHash(state.contracts.get(id)) },
    enableCorpusHash(on = true) { state.corpusHash = on },
    // Файл для /files/<id>: куски по chunkSize байт с паузой delayMs; stallAfter — после скольких кусков зависнуть.
    setFile(id, { content, firstContent = null, etag, name, chunkSize = 4, delayMs = 0, stallAfter = Infinity }) {
      const bytes = Buffer.from(content)
      state.files.set(id, { content: bytes, firstContent: firstContent === null ? null : Buffer.from(firstContent), etag: etag ?? `"e-${sha256(bytes).slice(0, 16)}"`, name, chunkSize, delayMs, stallAfter })
    },
    setFileStatus(id, status) { if (status) state.fileStatus.set(id, status); else state.fileStatus.delete(id) },
    fileCalls(id, method = 'GET') { return calls.filter((c) => c.method === method && c.path === `${API_PREFIX}/files/${id}`) },
    maxActiveFiles() { return state.maxActiveFiles },
    downloads(id) { return calls.filter((c) => c.method === 'GET' && c.path === `${API_PREFIX}/files/${id}` && (c.status === 200 || c.status === 206)).length },
    removeRequest(id) { state.requests.delete(id) },
    removeContract(id) { state.contracts.delete(id) },
    packageOf(kind, id) { return bodyWithHash((kind === 'request' ? state.requests : state.contracts).get(id)) },
    index() { return currentIndex() },
    freezeIndex() { state.frozen = clone(buildIndex()) },
    thawIndex() { state.frozen = null },
    setWeakEtag(on) { state.weakEtag = on },
    revokeKey(key = TEST_KEY) { state.revoked.add(key) },
    // match — префикс пути, RegExp или функция({path, method}); skip — сколько подходящих запросов пропустить;
    // times — сколько раз сработать. Действие: status (+ retryAfter, html, code, error, noCode — JSON { error } без code, plainJson — JSON без
    // строки error), drop, truncate, redirect,
    // invalidJson, corrupt (hash не совпадёт), badIndexEtag, hang (не отвечать).
    fault(spec) {
      const fault = { match: null, skip: 0, times: 1, ...spec, seen: 0, used: 0 }
      state.faults.push(fault)
      return fault
    },
    clearFaults() { state.faults.length = 0 },
    count(prefix) { return calls.filter((c) => c.path.startsWith(`${API_PREFIX}${prefix}`)).length },
    resetCalls() { calls.length = 0 },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
