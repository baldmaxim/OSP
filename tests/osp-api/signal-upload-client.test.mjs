// Клиент записи SIGNAL для загрузки файла заявки (server/osp-api/src/lib/signalWriteApi.js, signalClient.js с allow) против
// поддельного SIGNAL (tests/osp-api/lib/fake-signal.mjs). Живого SIGNAL и сети не нужно. Проверяем:
//   • Р-8: клиент записи знает ровно пять операций создания; запрещённые (в том числе доступные ключу записи по его scopes) и
//     чтения отвергаются до обращения к сети;
//   • клиент чтения не изменился: без allow — прежний набор (GET и POST токена и поиска), операции записи до сети не доходят;
//   • retries: 0 у создающих вызовов (5xx и обрыв не повторяются), повтор после 401 и ожидание 429 остаются;
//   • PUT по signedUrl: хост из списка, https, без Authorization, точный Content-Length, перенаправление и простой — отказ;
//     адрес и токен не попадают в тексты ошибок;
//   • настройки SIGNAL_UPLOAD*: неверная выключает загрузку, сверку не трогает.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { Buffer } from 'node:buffer'
import { createSignalClient, SignalError } from '../../server/osp-api/src/lib/signalClient.js'
import { createSignalApi, SIGNAL_OPERATIONS } from '../../server/osp-api/src/lib/signalApi.js'
import {
  createSignalWriteApi, putSignedObject, signedUploadUrl, SIGNAL_WRITE_ALLOW, SIGNAL_WRITE_SCOPES, SIGNAL_WRITE_OPERATIONS,
} from '../../server/osp-api/src/lib/signalWriteApi.js'
import { parseSignal, parseSignalUpload, loadConfig } from '../../server/osp-api/src/config.js'
import { startFakeSignal, CLIENT_ID, CLIENT_SECRET, WRITE_CLIENT_ID, WRITE_CLIENT_SECRET, fakeId } from './lib/fake-signal.mjs'

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'osp-api', 'src', 'lib')
const UUID = fakeId('misc', 77)

// Р-8 (план, раздел «Тесты», ред. 2.2): 11 операций; ⚠ — доступны ключу записи по его 4 scopes.
const FORBIDDEN = [
  ['PUT', '/public/v1/items/versions', { itemId: UUID, versionId: UUID }], // ⚠
  ['PATCH', '/public/v1/items/update', { id: UUID, name: 'x' }],
  ['PATCH', '/public/v1/items/move', { id: UUID, newFolderId: UUID }],
  ['PATCH', '/public/v1/items/versions/update', { id: UUID, comment: 'x' }],
  ['PATCH', '/public/v1/folders', { id: UUID, name: 'x' }],
  ['DELETE', `/public/v1/folders/${UUID}`, undefined],
  ['DELETE', `/public/v1/items/${UUID}`, undefined],
  ['PUT', '/public/v1/items/link', { name: 'x', folderId: UUID, link: 'https://example.invalid' }], // ⚠
  ['POST', '/public/v1/folders/copy-structure', { sourceFolderIds: [UUID], destinationFolderId: UUID }], // ⚠
  ['POST', '/public/v1/folders/copy-structure-with-files', { sourceFolderIds: [UUID], destinationFolderId: UUID, copyAllVersions: true }], // ⚠
  ['GET', '/public/v1/naming-patterns/folder-items/find', undefined], // ⚠
]
// Пять разрешённых операций — тем же клиентом, но с методом не тем или с путём рядом.
const NEAR_MISS = [
  ['POST', '/public/v1/folders'], ['GET', '/public/v1/folders'], ['PUT', '/public/v1/folders/extra'], ['PUT', '/public/v1/folders/tree'],
  ['POST', '/public/v1/objects'], ['PUT', `/public/v1/objects/${UUID}/uploading/commit`], ['POST', `/public/v1/objects/${UUID}/uploading`],
  ['POST', '/public/v1/objects/not-a-uuid/uploading/commit'], ['PUT', '/public/v1/versions'], ['POST', '/public/v1/items/file'],
  ['PUT', '/public/v1/items'], ['GET', '/public/v1/projects'], ['POST', '/public/v1/items/search'], ['GET', '/public/v1/items'],
]

describe('Клиент записи SIGNAL (allow, retries: 0) против поддельного SIGNAL', () => {
  let fake
  let project
  let waits
  const sleep = async (ms) => { waits.push(ms) }
  const mkWrite = (over = {}) => createSignalClient({
    baseUrl: fake.url, clientId: WRITE_CLIENT_ID, clientSecret: WRITE_CLIENT_SECRET, scopes: SIGNAL_WRITE_SCOPES, allow: SIGNAL_WRITE_ALLOW,
    retries: 0, allowLoopback: true, sleep, ...over,
  })
  const mkRead = () => createSignalClient({ baseUrl: fake.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, allowLoopback: true, sleep })
  const noSecrets = (text) => {
    for (const s of [WRITE_CLIENT_SECRET, WRITE_CLIENT_ID, CLIENT_SECRET, fake.lastToken].filter(Boolean)) assert.ok(!String(text).includes(s), `секрет в тексте: ${s}`)
  }

  before(async () => {
    fake = await startFakeSignal()
    project = fake.addProject({ name: 'Проект записи' })
  })
  after(async () => { await fake.close() })
  beforeEach(() => {
    fake.clearFaults()
    fake.resetRequests()
    fake.resetWrites()
    fake.revokeTokens()
    fake.signedHost = '127.0.0.1'
    waits = []
  })

  it('Р-8: запрещённые операции и чтения отвергаются клиентом записи до обращения к сети', async () => {
    const client = mkWrite()
    assert.equal(FORBIDDEN.length, 11)
    for (const [method, p, body] of [...FORBIDDEN, ...NEAR_MISS.map(([m, x]) => [m, x, {}])]) {
      await assert.rejects(() => client.request({ method, path: p, body }), (e) => e instanceof SignalError && e.code === 'invalid', `${method} ${p}`)
    }
    assert.equal(fake.requests.length, 0, 'ни одного запроса, даже за токеном')
    assert.deepEqual(fake.violations, [])
  })

  it('клиент чтения не изменился: операции записи и запрещённые до сети не доходят; набор адаптера чтения прежний', async () => {
    const client = mkRead()
    for (const [method, p] of [
      ['PUT', '/public/v1/folders'], ['PUT', '/public/v1/objects'], ['POST', `/public/v1/objects/${UUID}/uploading/commit`],
      ['POST', '/public/v1/versions'], ['PUT', '/public/v1/items/file'], ...FORBIDDEN.map(([m, x]) => [m, x]),
    ]) {
      if (method === 'GET') continue // GET чтения клиент чтения пропускает к SIGNAL: путь шаблонов имён в адаптере чтения отсутствует
      await assert.rejects(() => client.request({ method, path: p, body: {} }), (e) => e.code === 'invalid', `${method} ${p}`)
    }
    assert.equal(fake.requests.length, 0)
    assert.deepEqual([...SIGNAL_OPERATIONS].sort(), ['getFolderTree', 'getToken', 'listItems', 'listProjects', 'searchItems'])
    // токен чтения на запись — 403 поддельного SIGNAL (второй рубеж — scopes ключа)
    const api = createSignalApi({ client })
    await api.getToken()
    assert.equal(fake.violations.length, 0)
  })

  it('список allow проверяется при создании клиента', () => {
    const base = { baseUrl: fake.url, clientId: 'a', clientSecret: 'b', allowLoopback: true }
    for (const allow of [[], [{ method: 'put', path: /^\/public\/v1\/x$/ }], [{ method: 'PUT', path: '/public/v1/x' }],
      [{ method: 'PUT', path: /\/public\/v1\/x$/ }], [{ method: 'PUT', path: /^\/public\/v1\/x/ }], [{ method: 'PUT', path: /^\/public\/v1\/x$/g }], 'PUT']) {
      assert.throws(() => createSignalClient({ ...base, allow }), /allow/, JSON.stringify(String(allow)))
    }
    assert.ok(createSignalClient({ ...base, allow: SIGNAL_WRITE_ALLOW }))
  })

  it('пять операций создания: тела по спецификации, токен с 4 scopes записи, ответы разобраны', async () => {
    const write = createSignalWriteApi({ client: mkWrite() })
    const root = fake.rootOf(project)
    const folderId = await write.createFolder({ parentId: root, name: 'Акты' })
    const bytes = Buffer.from('Синтетический файл заявки для теста записи')
    const obj = await write.createObject({ projectId: project, mimeType: 'application/pdf', size: bytes.length })
    assert.match(obj.objectId, /^[0-9a-f-]{36}$/)
    assert.equal(obj.ttlSec, 900)
    await putSignedObject({ url: obj.signedUrl, hosts: ['127.0.0.1'], body: Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]), size: bytes.length, contentType: 'application/pdf', allowLoopback: true })
    assert.equal(await write.commitObject(obj.objectId), true)
    const versionId = await write.createVersion({ objectId: obj.objectId, projectId: project, name: 'Акт 1.pdf' })
    const itemId = await write.createFileItem({ folderId, name: 'Акт 1.pdf', versionId })
    assert.deepEqual(fake.writes.map((w) => w.op), ['folder', 'object', 'commit', 'version', 'item'])
    assert.equal(fake.itemsIn(folderId)[0].id, itemId)
    assert.equal(fake.itemsIn(folderId)[0].topVersionId, versionId)
    assert.equal(fake.uploads[0].bytes, bytes.length)
    assert.deepEqual(fake.authLeaks, [], 'Authorization не уходит на signedUrl')
    const token = fake.requests.find((r) => r.path === '/public/v1/auth/token')
    assert.deepEqual(token.body.scopes, [...SIGNAL_WRITE_SCOPES])
    const bodies = Object.fromEntries(fake.requests.filter((r) => r.path.startsWith('/public/v1/') && r.path !== '/public/v1/auth/token').map((r) => [`${r.method} ${r.path.replace(/[0-9a-f-]{36}/, '{id}')}`, r.body]))
    assert.deepEqual(Object.keys(bodies['PUT /public/v1/folders']).sort(), ['name', 'parentId'])
    assert.deepEqual(Object.keys(bodies['PUT /public/v1/objects']).sort(), ['mimeType', 'projectId', 'size'])
    assert.equal(bodies['POST /public/v1/objects/{id}/uploading/commit'], null, 'фиксация без тела')
    assert.deepEqual(Object.keys(bodies['POST /public/v1/versions']).sort(), ['name', 'objectId', 'projectId'])
    assert.deepEqual(Object.keys(bodies['PUT /public/v1/items/file']).sort(), ['folderId', 'name', 'versionId'])
    assert.deepEqual(fake.violations, [])
  })

  it('retries: 0 — 5xx и обрыв не повторяются; 401 — один повтор с новым токеном; 429 — ожидание и повтор', async () => {
    const write = createSignalWriteApi({ client: mkWrite() })
    const root = fake.rootOf(project)
    fake.fail('/public/v1/folders', { status: 502 })
    await assert.rejects(() => write.createFolder({ parentId: root, name: 'Пять-ноль-два' }), (e) => e.code === 'http' && e.status === 502)
    assert.equal(fake.count('/public/v1/folders', 'PUT'), 1)
    // «таймаут после создания»: папка создана, ответ потерян — повтора нет, второй папки нет
    fake.resetRequests()
    fake.fail('/public/v1/folders', { after: true, hang: true, hangMs: 2_000 })
    await assert.rejects(() => createSignalWriteApi({ client: mkWrite({ timeoutMs: 300 }) }).createFolder({ parentId: root, name: 'Потерянный ответ' }), (e) => e.code === 'timeout')
    assert.equal(fake.count('/public/v1/folders', 'PUT'), 1)
    assert.equal(fake.foldersNamed(root, 'Потерянный ответ').length, 1)
    // 401: токен отозван — один повтор с новым токеном
    fake.resetRequests()
    await write.createFolder({ parentId: root, name: 'До отзыва' })
    fake.revokeTokens()
    await write.createFolder({ parentId: root, name: 'После отзыва' })
    assert.equal(fake.count('/public/v1/folders', 'PUT'), 3)
    // 429: запрос не выполнен — ожидание Retry-After и повтор
    fake.resetRequests()
    fake.fail('/public/v1/folders', { status: 429, headers: { 'retry-after': '2' } })
    await write.createFolder({ parentId: root, name: 'После лимита' })
    assert.equal(fake.count('/public/v1/folders', 'PUT'), 2)
    assert.ok(waits.includes(2000))
  })

  it('ответы проверяются по типам; пустой ответ разрешён только фиксации; занятое имя — 400 поддельного SIGNAL', async () => {
    const write = createSignalWriteApi({ client: mkWrite() })
    const root = fake.rootOf(project)
    fake.fail('/public/v1/folders', { status: 200, body: { data: 'не uuid' } })
    await assert.rejects(() => write.createFolder({ parentId: root, name: 'Битый ответ' }), (e) => e.code === 'invalid')
    fake.fail('/public/v1/objects', { status: 200, body: { objectId: UUID, signedUrl: '', ttlSec: 1 } })
    await assert.rejects(() => write.createObject({ projectId: project, mimeType: 'application/pdf', size: 10 }), (e) => e.code === 'invalid')
    fake.fail('/public/v1/versions', { status: 200, body: '' })
    await assert.rejects(() => write.createVersion({ objectId: UUID, projectId: project, name: 'x' }), (e) => e.code === 'invalid')
    await write.createFolder({ parentId: root, name: 'Одно имя' })
    await assert.rejects(() => write.createFolder({ parentId: root, name: ' одно ИМЯ ' }), (e) => e.code === 'http' && e.status === 400)
    // аргументы проверяются до сети
    fake.resetRequests()
    await assert.rejects(() => write.createFolder({ parentId: 'x', name: 'a' }), (e) => e.code === 'invalid')
    await assert.rejects(() => write.createFolder({ parentId: root, name: '' }), (e) => e.code === 'invalid')
    await assert.rejects(() => write.createFolder({ parentId: root, name: 'я'.repeat(256) }), (e) => e.code === 'invalid')
    await assert.rejects(() => write.createObject({ projectId: project, mimeType: 'a/b', size: 9 }), (e) => e.code === 'invalid')
    await assert.rejects(() => write.createObject({ projectId: project, mimeType: '', size: 100 }), (e) => e.code === 'invalid')
    assert.equal(fake.requests.length, 0)
  })

  it('токен записи не годится для чтения (403), токен чтения — для записи (403); секреты не в текстах ошибок', async () => {
    const reader = createSignalApi({ client: mkWrite({ allow: [...SIGNAL_WRITE_ALLOW, { method: 'GET', path: /^\/public\/v1\/projects$/ }] }) })
    await assert.rejects(() => reader.listProjects(), (e) => { noSecrets(e.message); return e.code === 'scope' })
    const readClient = createSignalClient({
      baseUrl: fake.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, allowLoopback: true, sleep, allow: SIGNAL_WRITE_ALLOW,
    })
    await assert.rejects(() => createSignalWriteApi({ client: readClient }).createFolder({ parentId: fake.rootOf(project), name: 'Чужим ключом' }), (e) => {
      noSecrets(e.message)
      return e.code === 'scope'
    })
  })
})

describe('PUT по signedUrl (putSignedObject)', () => {
  let srv
  let seen
  let mode
  before(async () => {
    srv = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        seen.push({ method: req.method, headers: req.headers, bytes: Buffer.concat(chunks).length, url: req.url })
        if (mode === 'redirect') { res.writeHead(307, { location: 'https://evil.example.invalid/x' }); return res.end() }
        if (mode === 'error') { res.writeHead(403); return res.end('<Error>SignatureDoesNotMatch</Error>') }
        if (mode === 'hang') return
        res.writeHead(200)
        res.end()
      })
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  })
  after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)) })
  beforeEach(() => { seen = []; mode = 'ok' })
  const url = () => `http://127.0.0.1:${srv.address().port}/bucket/key?X-Amz-Signature=secret-signature-value`
  const put = (over = {}) => putSignedObject({ url: url(), hosts: ['127.0.0.1'], body: Buffer.from('0123456789abcdef'), size: 16, allowLoopback: true, ...over })

  it('Content-Length — точный размер, без Authorization, тело потоком; ответ 2xx', async () => {
    const r = await put({ body: Readable.from([Buffer.from('01234567'), Buffer.from('89abcdef')]), contentType: 'application/pdf' })
    assert.deepEqual(r, { status: 200, bytes: 16 })
    assert.equal(seen[0].method, 'PUT')
    assert.equal(seen[0].headers['content-length'], '16')
    assert.equal(seen[0].headers['content-type'], 'application/pdf')
    assert.equal(seen[0].headers.authorization, undefined)
    assert.equal(seen[0].headers['transfer-encoding'], undefined)
    assert.equal(seen[0].bytes, 16)
  })

  it('адрес: хост из списка, https (http — только к этой машине в тестах), без учётки и порта — до сети; текст без адреса', async () => {
    const bad = [
      ['https://evil.example.invalid/x?sig=secret-signature-value', ['s3.example.ru'], /SIGNAL_UPLOAD_HOSTS/],
      ['http://s3.example.ru/x', ['s3.example.ru'], /https/],
      ['https://user:pw@s3.example.ru/x', ['s3.example.ru'], /учётка/],
      ['https://s3.example.ru:8443/x', ['s3.example.ru'], /порт/],
      ['https://s3.example.ru.evil.example/x', ['s3.example.ru'], /SIGNAL_UPLOAD_HOSTS/],
      ['не адрес', ['s3.example.ru'], /не разобран/],
      ['https://s3.example.ru/x', [], /SIGNAL_UPLOAD_HOSTS/],
    ]
    for (const [u, hosts, re] of bad) {
      assert.throws(() => signedUploadUrl(u, hosts), (e) => e.code === 'invalid' && re.test(e.message) && !e.message.includes('secret-signature'), u)
    }
    assert.throws(() => signedUploadUrl(url(), ['127.0.0.1']), /https/, 'без allowLoopback http не годится')
    assert.equal(signedUploadUrl('https://S3.Example.RU/b/k?X-Amz-Signature=1', ['s3.example.ru']), 'https://s3.example.ru/b/k?X-Amz-Signature=1')
    await assert.rejects(() => put({ hosts: ['s3.example.ru'] }), (e) => e.code === 'invalid')
    assert.equal(seen.length, 0)
  })

  it('перенаправление, отказ хранилища, простой, размер не тот — ошибки без адреса и подписи', async () => {
    const check = (code, re) => (e) => {
      assert.equal(e.code, code, e.message)
      if (re) assert.match(e.message, re)
      assert.ok(!e.message.includes('secret-signature'))
      assert.ok(!e.message.includes(String(srv.address().port)))
      return true
    }
    mode = 'redirect'
    await assert.rejects(() => put(), check('http', /перенаправление/))
    mode = 'error'
    await assert.rejects(() => put(), check('http', /HTTP 403/))
    mode = 'hang'
    await assert.rejects(() => put({ idleMs: 200 }), check('timeout'))
    mode = 'ok'
    await assert.rejects(() => put({ size: 20 }), check('invalid', /короче/))
    await assert.rejects(() => put({ size: 10 }), check('invalid', /длиннее/))
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(() => put({ signal: controller.signal }), check('aborted'))
  })
})

describe('Тест-сторож: модуль записи знает ровно пять операций', () => {
  const text = fs.readFileSync(path.join(LIB, 'signalWriteApi.js'), 'utf8')
  it('пути и методы — ровно из раздела «Запись» выжимки; запрещённых нет', () => {
    assert.deepEqual([...SIGNAL_WRITE_OPERATIONS].sort(), ['commitObject', 'createFileItem', 'createFolder', 'createObject', 'createVersion'])
    assert.deepEqual(SIGNAL_WRITE_ALLOW.map((r) => `${r.method} ${r.path.source}`), [
      'PUT ^\\/public\\/v1\\/folders$',
      'PUT ^\\/public\\/v1\\/objects$',
      'POST ^\\/public\\/v1\\/objects\\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\/uploading\\/commit$',
      'POST ^\\/public\\/v1\\/versions$',
      'PUT ^\\/public\\/v1\\/items\\/file$',
    ])
    const calls = [...text.matchAll(/send\('([A-Z]+)', `\$\{V1\}([^`]+)`/g)].map((m) => `${m[1]} ${m[2].replace(/\$\{[^}]+\}/g, '{id}')}`)
    assert.deepEqual(calls.sort(), ['POST /objects/{id}/uploading/commit', 'POST /versions', 'PUT /folders', 'PUT /items/file', 'PUT /objects'])
    assert.ok(!/\b(PATCH|DELETE)\b/.test(text))
    assert.ok(!/items\/versions|items\/link|copy-structure|naming-patterns|items\/update|items\/move/.test(text.replace(/^\/\/.*$/gm, '')))
    assert.deepEqual([...SIGNAL_WRITE_SCOPES], ['docs:folder:create', 'docs:object:create', 'docs:version:create', 'docs:item:create'])
  })
  it('клиент чтения: в signalClient.js по-прежнему нет методов и путей записи', () => {
    const client = fs.readFileSync(path.join(LIB, 'signalClient.js'), 'utf8')
    assert.ok(!/\b(PUT|PATCH|DELETE)\b/.test(client))
    assert.ok(!/\/(objects|versions|folders\/(?!tree))/i.test(client))
  })
})

describe('Настройки загрузки SIGNAL_UPLOAD*', () => {
  const good = { SIGNAL_SYNC: '1', SIGNAL_UPLOAD: '1', SIGNAL_WRITE_CLIENT_ID: 'writer', SIGNAL_WRITE_CLIENT_SECRET: 'w-secret-value', SIGNAL_UPLOAD_HOSTS: 's3.example.ru' }
  it('выключено по умолчанию; включено — ключ записи, хосты, предел не больше портала', () => {
    assert.equal(parseSignal({}).upload.enabled, false)
    const u = parseSignal(good, { portalMaxBytes: 50 * 1024 * 1024 }).upload
    assert.deepEqual({ ...u, clientSecret: '***' }, { enabled: true, clientId: 'writer', clientSecret: '***', hosts: ['s3.example.ru'], maxBytes: 50 * 1024 * 1024, issues: [] })
    assert.equal(parseSignalUpload({ ...good, SIGNAL_UPLOAD_MAX_BYTES: '1000' }, { sync: true }).maxBytes, 1000)
    assert.equal(loadConfig({ ...good, OSP_UPLOAD_MAX_BYTES: String(2 * 1024 * 1024) }).signal.upload.maxBytes, 2 * 1024 * 1024)
  })
  it('неверная настройка выключает только загрузку: сверка без ошибок, strict не бросает, значений в текстах нет', () => {
    const cases = [
      [{ ...good, SIGNAL_SYNC: '' }, 'SIGNAL_UPLOAD'],
      [{ ...good, SIGNAL_WRITE_CLIENT_SECRET: '' }, 'SIGNAL_WRITE_CLIENT_ID'],
      [{ ...good, SIGNAL_WRITE_CLIENT_ID: 'с пробелом' }, 'SIGNAL_WRITE_CLIENT_ID'],
      [{ ...good, SIGNAL_UPLOAD_HOSTS: '' }, 'SIGNAL_UPLOAD_HOSTS'],
      [{ ...good, SIGNAL_UPLOAD_HOSTS: 'https://s3.example.ru' }, 'SIGNAL_UPLOAD_HOSTS'],
      [{ ...good, SIGNAL_UPLOAD_MAX_BYTES: '9' }, 'SIGNAL_UPLOAD_MAX_BYTES'],
      [{ ...good, SIGNAL_UPLOAD_MAX_BYTES: String(200 * 1024 * 1024) }, 'SIGNAL_UPLOAD_MAX_BYTES'],
    ]
    for (const [env, name] of cases) {
      const s = parseSignal(env, { strict: true })
      assert.ok(s.upload.issues.some((i) => i.name === name), name)
      assert.deepEqual(s.configErrors, [], 'сверка не выключается')
      for (const i of s.upload.issues) assert.ok(!i.text.includes('w-secret-value') && !i.text.includes('writer'))
    }
  })
})
