// Поддельный SIGNAL на 127.0.0.1 для тестов клиента, адаптера и синхронизации (живого SIGNAL тесты не трогают).
//
//   const fake = await startFakeSignal()
//   const project = fake.addProject({ name: 'Проект А' })
//   const { ids } = fake.build(project, { name: 'Объект 1', items: 3, children: [{ name: 'Договоры', items: 2 }] })
//   fake.fail('/items', { status: 429, headers: { 'retry-after': '2' }, times: 2 })
//   …
//   await fake.close()
//
// Только синтетика: названия вымышленные, uuid вида …-4000-8000-…, идентификатор и секрет клиента — тестовые.
// Что умеет:
//   • токен: POST /public/v1/auth/token { clientId, clientSecret, scopes } → { token, expiresIn }; неверный секрет —
//     422 "CredentialError", неизвестное право — 422 "ScopeError"; revokeTokens() — следующий запрос получит 401;
//   • проекты (Skip/Take), дерево проекта одним ответом (объект или массив корней), элементы папки постранично,
//     поиск элементов (POST — чтение);
//   • управляемое дерево между прогонами: addFolder, removeFolder (с поддеревом), moveFolder, renameFolder, setItems,
//     addItems, denyProject (403 на дерево), removeProject;
//   • сбои: fail(совпадение, { status, headers, body, times, delayMs, hang }) — 429 с Retry-After, 401/403/5xx/550/450,
//     перенаправление (status 307 + location), большое тело (bigBody — потоком, bigDeclared — объявленный размер);
//   • поведение списков элементов (С-30):
//       pageCap = n                 — страница короче Take, хотя элементы ещё есть («короткая нефинальная страница»);
//       denyItems(папка, статус)    — 403 / 404 на элементах одной подпапки (дерево при этом отдаётся);
//       scramble(папка)             — порядок меняется от запроса к запросу (нестабильные Skip/Take);
//       onItems(папка, (n, fake))   — перед ответом на n-й запрос элементов папки (правка списка между страницами);
//       rateLimit({ times, retryAfter }) — 429 на элементах с заданным Retry-After (в том числе «0»);
//       softDelete(папка, id) / restoreItem — признак deleted у элемента; deletedMode = 'only' | 'all' — что отдаёт deleted=true
//       (только удалённые или все элементы папки: в выжимке не сказано, G1);
//   • requests — журнал всех запросов; violations — запросы с методом или путём вне разрешённого набора
//     (чтение, токен, пять операций создания и приём файла): тест ждёт, что список пуст; leakNext — в ответах «следующий» адрес
//     на чужой хост.
// Запись (загрузка файла заявки, раздел «Запись» выжимки OpenAPI; что не описано в спецификации — «Допущения подделки» плана):
//   • ключ записи WRITE_CLIENT_ID / WRITE_CLIENT_SECRET со scopes WRITE_SCOPES; токен чтения на запись и токен записи на чтение — 403;
//   • PUT /folders {parentId, name, color?}, PUT /objects {projectId, mimeType, size} → { objectId, signedUrl, ttlSec },
//     PUT по signedUrl (/upload/<objectId>?X-Amz-Signature=… на signedHost, без Authorization, Content-Length = size),
//     POST /objects/<id>/uploading/commit, POST /versions {objectId, projectId, name}, PUT /items/file {name, folderId, versionId};
//     лишние поля тела — 400 (additionalProperties: false), ответы — { data: uuid };
//   • занятое имя (сравнение — nameKey: NFC, trim, без регистра): dupNames = 'reject' (по умолчанию) — 400, 'allow' — дубль;
//   • fail(совпадение, { after: true, status | hang }) — операция ПРИМЕНЕНА, ответ потерян или 5xx («таймаут после создания»);
//     beforeWrite((req, fake) => …) — правка дерева перед применением записи (параллельное создание папки);
//   • writes — применённые операции записи; abandoned() — объекты без версии и версии без элемента (портал их не удаляет);
//     authLeaks — передачи файла с заголовком Authorization; uploads — принятые байты (размер, sha256); writeNow — часы записи.
import http from 'node:http'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'

export const CLIENT_ID = 'sig-client-test-0001'
export const CLIENT_SECRET = 'sig-Secret-Value-For-Tests-0001'
export const SCOPES = ['project:list', 'docs:folder:read', 'docs:item:list']
export const WRITE_CLIENT_ID = 'sig-writer-test-0001'
export const WRITE_CLIENT_SECRET = 'sig-Writer-Secret-For-Tests-0001'
export const WRITE_SCOPES = ['docs:folder:create', 'docs:object:create', 'docs:version:create', 'docs:item:create']
export const EVIL_URL = 'https://evil.example.invalid/next'
// Учётка ключа записи в SIGNAL (addedBy созданного): токен её не возвращает — допущение 5 выжимки.
export const WRITE_ACCOUNT = '00000005-0000-4000-8000-00000000a001'
// Имя занято, если совпало после NFC, trim и без учёта регистра (допущение 2: правило SIGNAL не описано, этап 5).
export const nameKey = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase()

const hex = (n, w) => Number(n).toString(16).padStart(w, '0')
const KIND = { project: 1, folder: 2, item: 3, misc: 4 }
// Синтетические идентификаторы: стабильные для одних и тех же (вид, номер).
export const fakeId = (kind, n) => `${hex(KIND[kind] || KIND.misc, 8)}-0000-4000-8000-${hex(n, 12)}`

const ALLOWED = [
  ['POST', /^\/public\/v1\/auth\/token$/],
  ['GET', /^\/public\/v1\/projects$/],
  ['GET', /^\/public\/v1\/projects\/[0-9a-f-]{36}\/folders\/tree$/],
  ['GET', /^\/public\/v1\/items$/],
  ['POST', /^\/public\/v1\/items\/search$/],
  ['PUT', /^\/public\/v1\/folders$/],
  ['PUT', /^\/public\/v1\/objects$/],
  ['POST', /^\/public\/v1\/objects\/[0-9a-f-]{36}\/uploading\/commit$/],
  ['POST', /^\/public\/v1\/versions$/],
  ['PUT', /^\/public\/v1\/items\/file$/],
  ['PUT', /^\/upload\/[0-9a-f-]{36}$/],
]
// Операция записи → нужный scope ключа записи.
const WRITE_OPS = [
  ['PUT', /^\/public\/v1\/folders$/, 'docs:folder:create', 'folder'],
  ['PUT', /^\/public\/v1\/objects$/, 'docs:object:create', 'object'],
  ['POST', /^\/public\/v1\/objects\/([0-9a-f-]{36})\/uploading\/commit$/, 'docs:object:create', 'commit'],
  ['POST', /^\/public\/v1\/versions$/, 'docs:version:create', 'version'],
  ['PUT', /^\/public\/v1\/items\/file$/, 'docs:item:create', 'item'],
]
const UPLOAD_RE = /^\/upload\/([0-9a-f-]{36})$/

const readBody = (req) => new Promise((resolve) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => resolve(Buffer.concat(chunks)))
})

const problem = (detail, errors = {}) => ({ type: 'https://tools.ietf.org/html/rfc9110#section-15.5.1', title: 'One or more validation errors occurred.', status: 400, detail, instance: null, errors })
const keysOnly = (body, allowed) => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every((k) => allowed.includes(k))
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const nameOk = (v) => typeof v === 'string' && [...v].length >= 1 && [...v].length <= 255

export async function startFakeSignal({
  clientId = CLIENT_ID, clientSecret = CLIENT_SECRET, expiresIn = 3600, writeClientId = WRITE_CLIENT_ID, writeClientSecret = WRITE_CLIENT_SECRET,
} = {}) {
  const state = {
    clientId, clientSecret, expiresIn, writeClientId, writeClientSecret,
    tokenSeq: 0,
    tokens: new Map(), // токен → { kind: 'read' | 'write', scopes }
    lastToken: null,
    projects: [], // { id, name, code, rootId }
    folders: new Map(), // projectId → Map(folderId → { id, name, parentId, modified, type })
    items: new Map(), // folderId → [item]
    denied: new Set(),
    treeShape: 'object', // 'object' — один корень, 'array' — массив корней
    leakNext: false,
    delayMs: 0,
    itemsDelayMs: 0,
    faults: [],
    pageCap: 0,
    itemStatus: new Map(), // folderId → статус ответа на элементы
    itemHooks: new Map(), // folderId → (n, fake) => void, перед ответом
    itemCalls: new Map(), // folderId → число запросов элементов
    scrambled: new Set(),
    deletedMode: 'only',
    counters: { project: 0, folder: 0, item: 0, misc: 100 },
    clock: 0,
    // запись
    objects: new Map(), // id → { id, projectId, mimeType, size, sig, uploaded, bytes, sha256, committed }
    versions: new Map(), // id → { id, objectId, projectId, name, itemId }
    writes: [], // применённые операции записи: { op, id, … }
    uploads: [], // принятые передачи: { objectId, bytes, sha256 }
    authLeaks: [],
    dupNames: 'reject',
    signedHost: '127.0.0.1',
    ttlSec: 900,
    beforeWrite: null,
    writeNow: () => Date.now(),
  }
  const requests = []
  const violations = []
  const timers = new Set()
  const sockets = new Set()

  const stamp = () => new Date(Date.UTC(2026, 0, 1) + (state.clock++) * 60_000).toISOString()
  const nextId = (kind) => fakeId(kind, ++state.counters[kind])

  const wait = (ms) => new Promise((resolve) => { const t = setTimeout(() => { timers.delete(t); resolve() }, ms); timers.add(t) })
  const json = (res, status, obj, headers = {}) => {
    const text = JSON.stringify(obj)
    res.writeHead(status, { 'content-type': 'application/json', ...(state.leakNext ? { link: `<${EVIL_URL}>; rel="next"` } : {}), ...headers })
    res.end(text)
  }

  function renderFolder(projectId, folder) {
    const map = state.folders.get(projectId)
    const children = [...map.values()].filter((f) => f.parentId === folder.id).map((f) => renderFolder(projectId, f))
    return {
      id: folder.id, name: folder.name, modified: folder.modified, type: folder.type, color: null,
      permissions: { read: true }, children, ...(state.leakNext ? { next: EVIL_URL } : {}),
    }
  }

  function descendants(projectId, id) {
    const map = state.folders.get(projectId)
    const out = [id]
    for (let i = 0; i < out.length; i++) for (const f of map.values()) if (f.parentId === out[i]) out.push(f.id)
    return out
  }
  const folderProject = (folderId) => state.projects.find((p) => state.folders.get(p.id)?.has(folderId))?.id || null

  const itemJson = (it) => ({
    id: it.id, folderId: it.folderId, name: it.name, type: it.type, modified: it.modified, added: it.added, deleted: it.deleted,
    addedBy: it.addedBy ?? fakeId('misc', 3), modifiedBy: it.addedBy ?? fakeId('misc', 3),
    topVersionNumber: it.topVersionNumber, topVersionId: it.topVersionId ?? fakeId('misc', 1), topItemVersionId: fakeId('misc', 2),
    link: it.type === 'Link' ? EVIL_URL : null,
  })
  const writeStamp = () => new Date(state.writeNow()).toISOString()
  const folderOf = (folderId) => {
    const projectId = folderProject(folderId)
    return projectId ? state.folders.get(projectId).get(folderId) : null
  }

  // Операция записи (токен и scope уже проверены): { status, body }. Применённое — в state.writes.
  function applyWrite(op, req, match) {
    const b = req.body
    if (op === 'folder') {
      if (!keysOnly(b, ['parentId', 'name', 'color']) || !UUID_RE.test(String(b.parentId)) || !nameOk(b.name)) return { status: 400, body: problem('bad folder', { name: ['invalid'] }) }
      const projectId = folderProject(b.parentId)
      if (!projectId) return { status: 404, body: '' }
      const map = state.folders.get(projectId)
      const taken = [...map.values()].some((f) => f.parentId === b.parentId && nameKey(f.name) === nameKey(b.name))
      if (taken && state.dupNames === 'reject') return { status: 400, body: problem('Folder with the same name already exists', { name: ['duplicate'] }) }
      const id = nextId('folder')
      map.set(id, { id, name: b.name, parentId: b.parentId, modified: writeStamp(), type: 'Regular', addedBy: WRITE_ACCOUNT })
      state.writes.push({ op, id, parentId: b.parentId, name: b.name })
      return { status: 200, body: { data: id } }
    }
    if (op === 'object') {
      if (!keysOnly(b, ['projectId', 'mimeType', 'size']) || !state.projects.some((p) => p.id === b.projectId)
        || typeof b.mimeType !== 'string' || !b.mimeType || b.mimeType.length > 100
        || !Number.isSafeInteger(b.size) || b.size < 10 || b.size > 5 * 1024 ** 3) return { status: 400, body: problem('bad object') }
      const id = fakeId('misc', ++state.counters.misc)
      const sig = createHash('sha256').update(`${id}:${state.counters.misc}`).digest('hex')
      state.objects.set(id, { id, projectId: b.projectId, mimeType: b.mimeType, size: b.size, sig, uploaded: false, bytes: 0, sha256: null, committed: false, versionId: null })
      state.writes.push({ op, id, size: b.size })
      return { status: 200, body: { objectId: id, signedUrl: `http://${state.signedHost}:${port}/upload/${id}?X-Amz-Signature=${sig}`, ttlSec: state.ttlSec } }
    }
    if (op === 'commit') {
      const obj = state.objects.get(match[1])
      if (!obj) return { status: 404, body: '' }
      if (!obj.uploaded) return { status: 400, body: problem('object is not uploaded') }
      obj.committed = true
      state.writes.push({ op, id: obj.id })
      return { status: 200, body: '' }
    }
    if (op === 'version') {
      if (!keysOnly(b, ['objectId', 'projectId', 'name']) || !nameOk(b.name)) return { status: 400, body: problem('bad version') }
      const obj = state.objects.get(b.objectId)
      if (!obj || obj.projectId !== b.projectId) return { status: 404, body: '' }
      if (!obj.committed) return { status: 400, body: problem('object is not committed') }
      const id = fakeId('misc', ++state.counters.misc)
      state.versions.set(id, { id, objectId: obj.id, projectId: obj.projectId, name: b.name, itemId: null })
      obj.versionId = id
      state.writes.push({ op, id, objectId: obj.id })
      return { status: 200, body: { data: id } }
    }
    if (op === 'item') {
      if (!keysOnly(b, ['name', 'folderId', 'versionId', 'namingPatternId']) || !nameOk(b.name) || !UUID_RE.test(String(b.folderId))) return { status: 400, body: problem('bad item') }
      const ver = state.versions.get(b.versionId)
      if (!ver || ver.itemId) return { status: 400, body: problem('bad version') }
      if (!folderOf(b.folderId)) return { status: 404, body: '' }
      const list = state.items.get(b.folderId) || []
      if (list.some((it) => !it.deleted && nameKey(it.name) === nameKey(b.name)) && state.dupNames === 'reject') {
        return { status: 400, body: problem('Item with the same name already exists', { name: ['duplicate'] }) }
      }
      const id = nextId('item')
      const at = writeStamp()
      list.push({ id, folderId: b.folderId, name: b.name, type: 'File', modified: at, added: at, addedBy: WRITE_ACCOUNT, deleted: false, topVersionNumber: 1, topVersionId: ver.id })
      state.items.set(b.folderId, list)
      ver.itemId = id
      state.writes.push({ op, id, folderId: b.folderId, name: b.name, versionId: ver.id })
      return { status: 200, body: { data: id } }
    }
    return { status: 404, body: '' }
  }

  // PUT по подписанному адресу: подпись из адреса, Content-Length = size, без Authorization.
  function applyUpload(req, raw, objectId) {
    if (req.headers.authorization) state.authLeaks.push({ path: req.path })
    const obj = state.objects.get(objectId)
    if (!obj || req.query['X-Amz-Signature'] !== obj.sig) return { status: 403, body: '<Error><Code>SignatureDoesNotMatch</Code></Error>', xml: true }
    if (Number(req.headers['content-length']) !== obj.size || raw.length !== obj.size) return { status: 400, body: '<Error><Code>IncompleteBody</Code></Error>', xml: true }
    obj.uploaded = true
    obj.bytes = raw.length
    obj.sha256 = createHash('sha256').update(raw).digest('hex')
    state.uploads.push({ objectId, bytes: raw.length, sha256: obj.sha256, contentType: req.headers['content-type'] ?? null })
    return { status: 200, body: '', xml: true }
  }

  async function applyFault(req, res, f) {
    if (f.delayMs) await wait(f.delayMs)
    if (f.hang) { await wait(60_000); return true }
    if (f.bigDeclared) {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(f.bigDeclared) })
      res.write('[', () => { const t = setTimeout(() => { timers.delete(t); res.destroy() }, 200); timers.add(t) })
      return true
    }
    if (f.bigBody) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('[')
      const piece = `"${'x'.repeat(1000)}",`
      for (let sent = 1; sent < f.bigBody; sent += piece.length) {
        if (res.destroyed) return true
        if (!res.write(piece)) await new Promise((r) => res.once('drain', r))
      }
      res.end('"end"]')
      return true
    }
    if (f.status) {
      const headers = { 'content-type': 'application/json', ...(f.headers || {}) }
      const body = typeof f.body === 'function' ? f.body(req, fake) : f.body
      res.writeHead(f.status, headers)
      res.end(body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body)))
      return true
    }
    return false
  }

  const matches = (m, req) => (typeof m === 'string' ? `${req.path}?${req.rawQuery}`.includes(m)
    : m instanceof RegExp ? m.test(`${req.path}?${req.rawQuery}`) : typeof m === 'function' ? m(req) : true)

  // Сбой «после применения»: операция выполнена, ответ потерян (hang) или 5xx. true — ответ уже решён сбоем.
  async function afterFault(request, res, req) {
    const f = state.faults.find((x) => x.after && x.times > 0 && matches(x.match, req))
    if (!f) return false
    f.times -= 1
    if (f.hang) { await wait(f.hangMs ?? 60_000); try { res.destroy() } catch { /* закрыт */ } return true }
    return applyFault(request, res, { ...f, delayMs: 0 })
  }

  async function handle(request, res) {
    const url = new URL(request.url, 'http://fake')
    const rawBuf = await readBody(request)
    const upload = UPLOAD_RE.exec(url.pathname)
    const raw = upload ? '' : rawBuf.toString('utf8')
    let body = null
    try { body = raw ? JSON.parse(raw) : null } catch { body = raw }
    const req = {
      method: request.method, path: url.pathname, rawQuery: url.search.slice(1),
      query: Object.fromEntries(url.searchParams), headers: request.headers, body: upload ? { bytes: rawBuf.length } : body,
    }
    requests.push(req)

    if (!ALLOWED.some(([m, re]) => m === req.method && re.test(req.path))) {
      violations.push({ method: req.method, path: req.path })
      return json(res, ALLOWED.some(([, re]) => re.test(req.path)) ? 405 : 404, { message: 'not allowed' })
    }
    for (const f of state.faults) {
      if (!f.after && f.times > 0 && matches(f.match, req)) {
        f.times -= 1
        if (await applyFault(request, res, f)) return
      }
    }
    if (state.delayMs) await wait(state.delayMs)

    if (upload) {
      const out = applyUpload(req, rawBuf, upload[1])
      if (out.status === 200 && await afterFault(request, res, req)) return
      res.writeHead(out.status, { 'content-type': 'application/xml' })
      return res.end(out.body)
    }

    if (req.path === '/public/v1/auth/token') {
      if (!body || typeof body !== 'object' || Object.keys(body).sort().join() !== 'clientId,clientSecret,scopes' || !Array.isArray(body.scopes)) {
        return json(res, 400, { message: 'bad body' })
      }
      const writer = body.clientId === state.writeClientId && body.clientSecret === state.writeClientSecret
      if (!writer && (body.clientId !== state.clientId || body.clientSecret !== state.clientSecret)) return json(res, 422, 'CredentialError')
      if (body.scopes.some((s) => !(writer ? WRITE_SCOPES : SCOPES).includes(s))) return json(res, 422, 'ScopeError')
      const token = `eyJfake.${hex(++state.tokenSeq, 6)}.${'t'.repeat(24)}-signal-token`
      state.tokens.set(token, { kind: writer ? 'write' : 'read', scopes: [...body.scopes] })
      state.lastToken = token
      return json(res, 200, { token, expiresIn: state.expiresIn })
    }

    const auth = String(req.headers.authorization || '')
    const held = auth.startsWith('Bearer ') ? state.tokens.get(auth.slice(7)) : null
    if (!held) return json(res, 401, { message: 'unauthorized' })

    const writeOp = WRITE_OPS.find(([m, re]) => m === req.method && re.test(req.path))
    if (writeOp) {
      if (held.kind !== 'write' || !held.scopes.includes(writeOp[2])) return json(res, 403, '')
      state.beforeWrite?.(req, fake)
      const out = applyWrite(writeOp[3], req, writeOp[1].exec(req.path))
      if (out.status === 200 && await afterFault(request, res, req)) return
      if (out.body === '') { res.writeHead(out.status); return res.end() }
      return json(res, out.status, out.body)
    }
    if (held.kind !== 'read') return json(res, 403, '')

    const skip = Number(req.query.Skip ?? 0)
    const take = Number(req.query.Take ?? 100)
    if (!Number.isInteger(skip) || skip < 0 || !Number.isInteger(take) || take < 1 || take > 200) return json(res, 400, { message: 'bad page' })

    if (req.path === '/public/v1/projects') return json(res, 200, state.projects.slice(skip, skip + take).map(({ id, name, code }) => ({ id, name, code })))

    const tree = /^\/public\/v1\/projects\/([0-9a-f-]{36})\/folders\/tree$/.exec(req.path)
    if (tree) {
      const project = state.projects.find((p) => p.id === tree[1])
      if (!project) return json(res, 404, { message: 'no project' })
      if (state.denied.has(project.id)) return json(res, 403, { message: 'forbidden' })
      const root = state.folders.get(project.id).get(project.rootId)
      const rendered = renderFolder(project.id, root)
      return json(res, 200, state.treeShape === 'array' ? [rendered] : rendered)
    }

    if (req.path === '/public/v1/items') {
      if (state.itemsDelayMs) await wait(state.itemsDelayMs)
      const folderId = req.query.folderId
      const calls = (state.itemCalls.get(folderId) || 0) + 1
      state.itemCalls.set(folderId, calls)
      state.itemHooks.get(folderId)?.(calls, fake)
      if (state.itemStatus.has(folderId)) return json(res, state.itemStatus.get(folderId), { message: 'folder fault' })
      if (!folderProject(folderId)) return json(res, 404, { message: 'no folder' })
      const wantDeleted = req.query.deleted === 'true'
      let all = (state.items.get(folderId) || []).filter((it) => (wantDeleted ? (state.deletedMode === 'all' || it.deleted) : !it.deleted))
      if (state.scrambled.has(folderId) && all.length) { const k = calls % all.length; all = [...all.slice(k), ...all.slice(0, k)] }
      const size = state.pageCap > 0 ? Math.min(take, state.pageCap) : take
      return json(res, 200, all.slice(skip, skip + size).map(itemJson))
    }

    if (req.path === '/public/v1/items/search') {
      const folderId = body?.folderId
      const projectId = folderProject(folderId)
      if (!projectId) return json(res, 404, { message: 'no folder' })
      const from = body.modifiedFrom ? Date.parse(body.modifiedFrom) : -Infinity
      const all = descendants(projectId, folderId).flatMap((id) => state.items.get(id) || [])
        .filter((it) => !it.deleted && Date.parse(it.modified) >= from)
      return json(res, 200, all.slice(skip, skip + take).map(itemJson))
    }
    return json(res, 404, {})
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((err) => { try { json(res, 500, { message: String(err?.message || err) }) } catch { /* ответ уже закрыт */ } }) })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const fake = {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    requests,
    violations,
    clientId,
    clientSecret,
    get lastToken() { return state.lastToken },

    // Число запросов, у которых путь+запрос содержит строку (или подходит под регулярное выражение).
    count: (m, method) => requests.filter((r) => (!method || r.method === method) && matches(m, r)).length,
    // Запись: применённые операции, брошенные объекты и версии, передачи с токеном.
    get writes() { return state.writes },
    get uploads() { return state.uploads },
    get authLeaks() { return state.authLeaks },
    writeCount: (op) => state.writes.filter((w) => !op || w.op === op).length,
    abandoned: () => ({
      objects: [...state.objects.values()].filter((o) => !o.versionId).length,
      versions: [...state.versions.values()].filter((v) => !v.itemId).length,
    }),
    set dupNames(v) { state.dupNames = v === 'allow' ? 'allow' : 'reject' },
    set signedHost(v) { state.signedHost = String(v) },
    set writeNow(fn) { state.writeNow = typeof fn === 'function' ? fn : () => Date.now() },
    beforeWrite(fn) { state.beforeWrite = typeof fn === 'function' ? fn : null },
    foldersNamed: (parentId, name) => {
      const projectId = folderProject(parentId)
      return projectId ? [...state.folders.get(projectId).values()].filter((f) => f.parentId === parentId && nameKey(f.name) === nameKey(name)).map((f) => f.id) : []
    },
    childFolders: (parentId) => {
      const projectId = folderProject(parentId)
      return projectId ? [...state.folders.get(projectId).values()].filter((f) => f.parentId === parentId) : []
    },
    itemsIn: (folderId) => (state.items.get(folderId) || []).filter((it) => !it.deleted),
    // Сброс журнала записи; созданные папки и элементы остаются в дереве, объекты и версии забываются (брошенные — заново с нуля).
    resetWrites() {
      state.writes.length = 0
      state.uploads.length = 0
      state.authLeaks.length = 0
      state.objects.clear()
      state.versions.clear()
    },
    paths: () => requests.map((r) => `${r.method} ${r.path}`),
    resetRequests: () => { requests.length = 0 },

    fail(match, spec) { state.faults.push({ match, times: 1, ...spec }); return spec },
    clearFaults: () => { state.faults.length = 0 },
    revokeTokens: () => state.tokens.clear(),
    set treeShape(v) { state.treeShape = v },
    set leakNext(v) { state.leakNext = Boolean(v) },
    set delayMs(v) { state.delayMs = Number(v) || 0 },
    set itemsDelayMs(v) { state.itemsDelayMs = Number(v) || 0 },
    set expiresIn(v) { state.expiresIn = Number(v) },
    set pageCap(v) { state.pageCap = Number(v) || 0 },
    set deletedMode(v) { state.deletedMode = v === 'all' ? 'all' : 'only' },
    denyItems(folderId, status = 403) { state.itemStatus.set(folderId, status) },
    allowItems(folderId) { state.itemStatus.delete(folderId) },
    scramble(folderId) { state.scrambled.add(folderId) },
    unscramble(folderId) { state.scrambled.delete(folderId) },
    onItems(folderId, fn) { if (fn) state.itemHooks.set(folderId, fn); else state.itemHooks.delete(folderId) },
    itemCalls: (folderId) => state.itemCalls.get(folderId) || 0,
    rateLimit({ times = 1, retryAfter = '0', match = '/items' } = {}) { return this.fail(match, { status: 429, headers: { 'retry-after': String(retryAfter) }, times }) },
    softDelete(folderId, itemId) { const it = (state.items.get(folderId) || []).find((x) => x.id === itemId); if (it) { it.deleted = true; it.modified = stamp() } return Boolean(it) },
    restoreItem(folderId, itemId) { const it = (state.items.get(folderId) || []).find((x) => x.id === itemId); if (it) it.deleted = false; return Boolean(it) },

    addProject({ id = nextId('project'), name = 'Проект', code = null } = {}) {
      const rootId = nextId('folder')
      state.projects.push({ id, name, code, rootId })
      state.folders.set(id, new Map([[rootId, { id: rootId, name: 'Документы', parentId: null, modified: stamp(), type: 'System' }]]))
      return id
    },
    removeProject(id) {
      state.projects = state.projects.filter((p) => p.id !== id)
      state.folders.delete(id)
    },
    denyProject: (id) => state.denied.add(id),
    allowProject: (id) => state.denied.delete(id),
    rootOf: (projectId) => state.projects.find((p) => p.id === projectId)?.rootId,

    addFolder(projectId, { id = nextId('folder'), name, parentId, type = 'Regular' } = {}) {
      const map = state.folders.get(projectId)
      const parent = parentId || state.projects.find((p) => p.id === projectId).rootId
      if (!map.has(parent)) throw new Error('fake-signal: нет родителя')
      map.set(id, { id, name, parentId: parent, modified: stamp(), type })
      return id
    },
    removeFolder(projectId, id) {
      for (const f of descendants(projectId, id)) { state.folders.get(projectId).delete(f); state.items.delete(f) }
    },
    moveFolder(projectId, id, newParentId) {
      const f = state.folders.get(projectId).get(id)
      f.parentId = newParentId
      f.modified = stamp()
    },
    renameFolder(projectId, id, name) {
      const f = state.folders.get(projectId).get(id)
      f.name = name
      f.modified = stamp()
    },
    setItems(folderId, items) { state.items.set(folderId, items.map((it) => ({ ...it, folderId }))) },
    addItems(folderId, n, { prefix = 'Файл', type = 'File', deleted = false } = {}) {
      const list = state.items.get(folderId) || []
      for (let i = 0; i < n; i++) {
        const id = nextId('item')
        list.push({ id, folderId, name: `${prefix} ${list.length + 1}.pdf`, type, modified: stamp(), added: stamp(), deleted, topVersionNumber: 1 })
      }
      state.items.set(folderId, list)
      return list.slice(-n).map((it) => it.id)
    },
    // spec: { name, items?: число, children?: [spec] } под корнем проекта; ключ ids — путь из названий через « / ».
    build(projectId, spec) {
      const ids = {}
      const walk = (node, parentId, prefix) => {
        const path = prefix ? `${prefix} / ${node.name}` : node.name
        const id = this.addFolder(projectId, { name: node.name, parentId })
        ids[path] = id
        if (node.items) this.addItems(id, node.items)
        for (const child of node.children || []) walk(child, id, path)
      }
      for (const top of Array.isArray(spec) ? spec : [spec]) walk(top, undefined, '')
      return { ids }
    },
    folderIds: (projectId) => [...state.folders.get(projectId).keys()],

    async close() {
      for (const t of timers) clearTimeout(t)
      for (const s of sockets) s.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
  return fake
}
