// «.md» к PDF заявки ДП/ДС на настоящем приложении (buildApp) и настоящем PostgreSQL: маршрут ключа выгрузки
// PUT /api/doc-review/v1/files/:id/md, поле files[].md пакета, маршруты портала /api/doc-check-md/* и уборка объектов.
// Стенд — tests/osp-api/lib/doc-check-md-db.mjs; хранилище — поддельное, в памяти; данные вымышленные. Проверяем:
//   • corpusHash не меняется, а hash пакета и ETag индекса меняются при появлении, замене и удалении «.md»; записей file_md в
//     пакете нет; после удаления пакет тот же, что до загрузки;
//   • выдача GET, HEAD и Range по ID «.md»; подмена объекта — 409; прежний ID после замены — 404;
//   • повтор тех же байтов не трогает хранилище; входные отказы (тип, размер, UTF-8, ID, ключ) — без строки и без объекта;
//   • вне выгрузки (черновик обсуждения, файл тендера, чужой файл реестра) — 404; не PDF и файл реестра — 409;
//   • ключ отозван во время запроса, барьер записи, отказ хранилища, пропавшая запись загрузки, сбой после PutObject (объект
//     убирает такт, а на репетиционной копии базы — нет, и остальное он убирает);
//   • портал: список, чтение, замена, удаление сотрудником; права и охват; журнал вызовов ключа;
//   • без миграции 20270411 выгрузка работает (md: null), запись отвечает 503.
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { startDocCheckMdDb, docCheckMdDbSkip, SERVER } from './lib/doc-check-md-db.mjs'
import { SECRET, projectKey, userToken } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { cleanupUploadIntents, SERVICE_USER_ID } from '../../server/osp-api/src/lib/uploadIntents.js'
import { createDocCheckMdClient } from '../../src/api/docCheckMdClient.js'
import { canHaveMd } from '../../src/utils/fileMd.js'

const BASE = '/api/doc-review/v1'
const PORTAL = '/api/doc-check-md'
const SUPABASE_URL = 'http://127.0.0.1:9'
const BUCKET = 'osp-test'
const MAX = 5 * 1024 * 1024
const TABLE = 'osp_private.doc_check_file_md'
const md5 = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// Хранилище в памяти: Put/Delete/Head/GetObject. hooks.put — действие до записи объекта (задержка, отказ).
function memoryS3() {
  const objects = new Map()
  const calls = []
  const hooks = { put: null }
  return {
    objects,
    calls,
    hooks,
    named(name) { return calls.filter((c) => c.name === name) },
    async send(command) {
      const name = command.constructor.name
      const input = command.input
      calls.push({ name, input })
      if (name === 'PutObjectCommand') {
        await hooks.put?.(input)
        const buf = Buffer.from(input.Body)
        objects.set(input.Key, { buf, etag: md5(buf), type: input.ContentType })
        return { ETag: md5(buf) }
      }
      if (name === 'DeleteObjectCommand') { objects.delete(input.Key); return {} }
      const object = objects.get(input.Key)
      if (!object) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })
      if (name === 'HeadObjectCommand') return { ETag: object.etag, ContentLength: object.buf.length }
      if (name === 'GetObjectCommand') {
        const range = /^bytes=(\d+)-(\d+)$/.exec(input.Range || '')
        const buf = range ? object.buf.subarray(Number(range[1]), Number(range[2]) + 1) : object.buf
        const contentRange = range ? { ContentRange: `bytes ${range[1]}-${range[2]}/${object.buf.length}` } : {}
        return { Body: Readable.from([buf], { objectMode: false }), ETag: object.etag, ContentLength: buf.length, ...contentRange }
      }
      throw new Error(`неожиданная команда ${name}`)
    },
  }
}

describe('«.md» к PDF заявки: выгрузка, портал и уборка на настоящем приложении и базе', { skip: docCheckMdDbSkip, timeout: 900000 }, () => {
  let db
  let buildApp
  let defaultDeps
  let app
  let tmp
  const apps = []
  const hooks = { afterPut: null, beforeCommit: null }
  const S = {}
  const K = {}
  const U = {}
  const s3 = memoryS3()
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  let ipSeq = 0
  const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`

  async function makeApp({ base = db } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'http://s3.test', bucket: BUCKET, region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' },
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: base.url, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile },
        docReview: { enabled: true },
      },
      deps: { ...defaultDeps, createS3: () => s3, docCheckMd: { afterPut: (x) => hooks.afterPut?.(x), beforeCommit: (tx) => hooks.beforeCommit?.(tx) },
        docReview: { md: { afterPut: (x) => hooks.afterPut?.(x), beforeCommit: (tx) => hooks.beforeCommit?.(tx) } } },
      limits: { ...DEFAULT_LIMITS, authFailPerIp: { max: 1e6, windowMs: 60_000 }, docReviewPerKey: { max: 1e6, windowMs: 60_000 } },
      logger: { level: 'silent' },
    })
    await instance.ready()
    instance.barrierFile = readOnlyFile
    apps.push(instance)
    return instance
  }

  const withKey = (key) => (key ? { 'x-api-key': key.secret } : {})
  const keyGet = (url, { key = K.ok, target = app, method = 'GET', headers = {} } = {}) =>
    target.inject({ method, url: `${BASE}${url}`, headers: { ...withKey(key), ...headers }, remoteAddress: nextIp() })
  const keyPut = (source, body, { key = K.ok, target = app, type = 'text/markdown' } = {}) =>
    target.inject({ method: 'PUT', url: `${BASE}/files/${source}/md`, remoteAddress: nextIp(),
      headers: { ...withKey(key), ...(type ? { 'content-type': type } : {}) }, payload: body })
  const portal = (method, url, userId, { payload, headers = {}, target = app } = {}) =>
    target.inject({ method, url: `${PORTAL}${url}`, remoteAddress: nextIp(), payload,
      headers: { ...(userId ? { authorization: `Bearer ${userToken(SUPABASE_URL, userId)}` } : {}), ...headers } })
  const portalPut = (userId, source, body, options = {}) =>
    portal('PUT', `/files/${source}`, userId, { ...options, payload: Buffer.from(body), headers: { 'content-type': 'text/markdown' } })

  const pkg = async (id = S.R1) => { app.docReviewData.clearCache(); return (await keyGet(`/requests/${id}`)).json() }
  const indexTag = async () => { app.docReviewData.clearCache(); return (await keyGet('/index')).headers.etag }
  const rows = (source) => Number(db.sql(`SELECT count(*) FROM ${TABLE}${source ? ` WHERE source_document_id = '${source}'` : ''}`))
  const objectKey = (source) => db.sql(`SELECT s3_key FROM ${TABLE} WHERE source_document_id = '${source}'`)
  const intents = () => db.sql('SELECT s3_key FROM osp_private.s3_upload_intents ORDER BY created_at').split('\n').filter(Boolean)
  const pdf = (more = {}) => db.seed.file({ owner: S.R1, name: `Документ ${crypto.randomUUID().slice(0, 8)}.pdf`, mime: 'application/pdf', ...more })

  function assertError(res, status, code) {
    assert.equal(res.statusCode, status, res.body)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.equal(res.headers['cache-control'], 'no-store')
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-check-md-'))
    db = await startDocCheckMdDb()
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный' })
    S.other = seed.object({ name: 'Тест: чужой объект' })
    U.editor = seed.employee({ role: 'lawyer', docCheck: 'edit', fullName: 'Юрист Тестов' })
    U.viewer = seed.employee({ role: 'economist', docCheck: 'view', fullName: 'Экономист Тестова' })
    U.scoped = seed.employee({ role: 'lawyer', fullName: 'Юрист чужого объекта' })
    db.sql(`UPDATE public.user_roles SET object_ids = ARRAY['${S.other}']::uuid[] WHERE user_id = '${U.scoped}'`)
    U.contractor = seed.employee({ role: 'contractor', counterparty: seed.counterparty({ name: 'ООО «Подрядчик»' }), fullName: 'Подрядчик Тестов' })
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', object: S.obj })
    S.source = seed.file({ owner: S.R1, name: 'ДС № 3.pdf', mime: 'application/pdf', sha256: 'a'.repeat(64) })
    S.docx = seed.file({ owner: S.R1, name: 'Смета.docx' })
    S.draft = seed.file({ owner: S.R1, name: 'Черновик.pdf', mime: 'application/pdf', category: 'doc_check_chat' })
    S.contract = seed.contract({ type: 'dp', number: '15-26', object: S.obj, request: S.R1 })
    S.registry = seed.file({ owner: S.contract, ownerType: 'contract', name: 'Договор.pdf', mime: 'application/pdf' })
    S.foreignContract = seed.contract({ type: 'dp', number: '99-26', object: S.obj })
    S.foreignFile = seed.file({ owner: S.foreignContract, ownerType: 'contract', name: 'Чужой.pdf', mime: 'application/pdf' })
    S.tenderFile = seed.file({ owner: seed.tender(), ownerType: 'tender', name: 'Тендер.pdf', mime: 'application/pdf' })
    S.deleted = seed.request({ type: 'dp', status: 'done', deletedAt: '2026-12-12T00:00:00Z' })
    S.deletedFile = seed.file({ owner: S.deleted, name: 'Удалённая.pdf', mime: 'application/pdf' })

    app = await makeApp()
    K.ok = await app.apiKeys.issue({ actor, name: 'Бот распознавания', scopes: ['doc_review'] })
    K.rates = await app.apiKeys.issue({ actor, name: 'Ключ расценок', scopes: ['kp'] })
  })

  beforeEach(() => { hooks.afterPut = null; hooks.beforeCommit = null; s3.hooks.put = null; s3.calls.length = 0 })

  after(async () => {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('появление, замена и удаление «.md»: corpusHash тот же, hash и ETag новые; в history[] и в files[] лишнего нет', async () => {
    const before = await pkg()
    const tagBefore = await indexTag()
    assert.ok(before.files.every((f) => f.md === null))

    const first = await keyPut(S.source, '# первый текст\n')
    assert.equal(first.statusCode, 201, first.body)
    const body = first.json()
    assert.deepEqual(Object.keys(body), ['schema', 'changed', 'md'])
    assert.deepEqual(Object.keys(body.md), ['id', 'name', 'size', 'sha256', 'uploadedAt', 'uploadedBy'])
    assert.equal(body.changed, true)
    assert.equal(body.md.name, 'ДС № 3.pdf.md')
    assert.equal(body.md.size, Buffer.byteLength('# первый текст\n'))
    assert.equal(body.md.sha256, sha('# первый текст\n'))
    assert.deepEqual(body.md.uploadedBy, { id: null, name: 'Бот распознавания' })

    const added = await pkg()
    const tagAdded = await indexTag()
    assert.equal(added.corpusHash, before.corpusHash)
    assert.notEqual(added.hash, before.hash)
    assert.notEqual(tagAdded, tagBefore)
    assert.deepEqual(added.files.find((f) => f.id === S.source).md, body.md)
    assert.deepEqual(added.files.map((f) => f.id), before.files.map((f) => f.id), 'новых элементов в files[] нет')
    assert.deepEqual(added.history, before.history)
    assert.ok(Number(db.sql(`SELECT count(*) FROM public.doc_check_request_audit_log WHERE field_name = 'file_md'`)) >= 1, 'в базе запись есть')

    const second = await keyPut(S.source, '# второй текст\n', { type: 'text/plain; charset=utf-8' })
    assert.equal(second.statusCode, 200, second.body)
    assert.equal(second.json().changed, true)
    assert.notEqual(second.json().md.id, body.md.id)
    const replaced = await pkg()
    assert.equal(replaced.corpusHash, before.corpusHash)
    assert.notEqual(replaced.hash, added.hash)
    assert.notEqual(await indexTag(), tagAdded)
    assert.equal((await keyGet(`/files/${body.md.id}`)).statusCode, 404, 'прежний ID .md не выдаётся')

    const removed = await portal('DELETE', `/files/${S.source}`, U.editor, { payload: {} })
    assert.deepEqual(removed.json(), { deleted: true })
    const after_ = await pkg()
    assert.equal(after_.hash, before.hash, 'после удаления пакет тот же, что до загрузки')
    assert.equal(await indexTag(), tagBefore)
  })

  it('выдача по ID «.md»: GET, HEAD, Range, имя и тип; подмена объекта — 409 и у ключа, и на портале', async () => {
    const source = pdf({ name: 'Акт.pdf' })
    const text = 'строка распознанного текста'
    const { md } = (await keyPut(source, text)).json()
    const got = await keyGet(`/files/${md.id}`)
    assert.equal(got.statusCode, 200, got.body)
    assert.equal(got.body, text)
    assert.equal(got.headers['content-type'], 'text/markdown; charset=utf-8')
    assert.ok(got.headers['content-disposition'].endsWith(`filename*=UTF-8''${encodeURIComponent('Акт.pdf.md')}`), got.headers['content-disposition'])
    const head = await keyGet(`/files/${md.id}`, { method: 'HEAD' })
    assert.equal(head.statusCode, 200)
    assert.equal(head.headers['content-length'], String(Buffer.byteLength(text)))
    assert.equal(head.headers.etag, got.headers.etag)
    const part = await keyGet(`/files/${md.id}`, { headers: { range: 'bytes=0-11' } })
    assert.equal(part.statusCode, 206)
    assert.deepEqual(part.rawPayload, Buffer.from(text).subarray(0, 12))

    const stored = s3.objects.get(objectKey(source))
    s3.objects.set(objectKey(source), { ...stored, buf: Buffer.from('подменённый'), etag: md5(Buffer.from('подменённый')) })
    assertError(await keyGet(`/files/${md.id}`), 409, 'OSP_FILE_CHANGED')
    assertError(await portal('GET', `/files/${source}`, U.editor), 409, 'OSP_FILE_CHANGED')
    s3.objects.delete(objectKey(source))
    assertError(await portal('GET', `/files/${source}`, U.editor), 410, 'OSP_FILE_MISSING')
  })

  it('повтор тех же байтов — 200 changed:false, в хранилище ничего не пишется', async () => {
    const source = pdf()
    const first = (await keyPut(source, 'тот же текст')).json()
    s3.calls.length = 0
    const again = await keyPut(source, 'тот же текст')
    assert.equal(again.statusCode, 200, again.body)
    assert.deepEqual(again.json(), { schema: 1, changed: false, md: first.md })
    assert.deepEqual(s3.calls.map((c) => c.name), ['HeadObjectCommand'])
  })

  it('объект пропал или подменён — те же байты восстанавливают .md: ключом и с портала', async () => {
    const source = pdf()
    const text = 'тот же текст'
    const first = (await keyPut(source, text)).json()

    s3.objects.delete(objectKey(source))
    const restored = await keyPut(source, text)
    assert.equal(restored.statusCode, 200, restored.body)
    assert.equal(restored.json().changed, true)
    assert.notEqual(restored.json().md.id, first.md.id)
    assert.equal((await portal('GET', `/files/${source}`, U.editor)).body, text)

    const stored = s3.objects.get(objectKey(source))
    s3.objects.set(objectKey(source), { ...stored, buf: Buffer.from('подменённый'), etag: md5(Buffer.from('подменённый')) })
    const repaired = await portalPut(U.editor, source, text)
    assert.equal(repaired.statusCode, 200, repaired.body)
    assert.equal(repaired.json().changed, true)
    assert.equal((await portal('GET', `/files/${source}`, U.editor)).body, text)
  })

  it('входные отказы: ключ, ID, тип, размер, кодировка — без строки и без объекта', async () => {
    const source = pdf()
    const refuse = async (promise, status, code) => assertError(await promise, status, code)
    await refuse(keyPut(source, 't', { key: null }), 401, 'OSP_API_KEY_MISSING')
    await refuse(keyPut(source, 't', { key: K.rates }), 403, 'OSP_API_KEY_SCOPE')
    await refuse(keyPut('не-uuid', 't'), 400, 'OSP_BAD_REQUEST')
    await refuse(keyPut(source, 't', { type: 'application/pdf' }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
    await refuse(keyPut(source, ''), 400, 'OSP_BAD_REQUEST')
    await refuse(keyPut(source, '  \n\t '), 400, 'OSP_BAD_REQUEST')
    await refuse(keyPut(source, Buffer.from([0x23, 0xc3, 0x28])), 400, 'OSP_BAD_REQUEST')
    await refuse(keyPut(source, Buffer.from('a\u0000b')), 400, 'OSP_BAD_REQUEST')
    await refuse(keyPut(source, Buffer.alloc(MAX + 1, 'a')), 413, 'OSP_PAYLOAD_TOO_LARGE')
    assert.equal(rows(source), 0)
    assert.deepEqual(s3.calls, [])
    const full = await keyPut(source, Buffer.alloc(MAX, 'a'))
    assert.equal(full.statusCode, 201, full.body)
    assert.equal(full.json().md.size, MAX)
  })

  it('вне выгрузки — 404; не PDF и файл реестра — 409 OSP_MD_SOURCE; удалённая заявка — 409', async () => {
    for (const source of [S.draft, S.tenderFile, S.foreignFile, '0f0e0d0c-0b0a-4908-8706-050403020100']) {
      assertError(await keyPut(source, 't'), 404, 'OSP_NOT_FOUND')
    }
    assertError(await keyPut(S.docx, 't'), 409, 'OSP_MD_SOURCE')
    assertError(await keyPut(S.registry, 't'), 409, 'OSP_MD_SOURCE')
    assertError(await keyPut(S.deletedFile, 't'), 409, 'OSP_REQUEST_DELETED')
    assert.deepEqual(s3.calls, [])
    const contract = (await keyGet(`/contracts/${S.contract}`)).json()
    assert.deepEqual(contract.files.map((f) => f.md), [null], 'у файлов реестра md всегда null')
  })

  it('ключ отозван во время загрузки — 401 без строки', async () => {
    const source = pdf()
    const key = await app.apiKeys.issue({ actor, name: 'Отзываемый', scopes: ['doc_review'] })
    s3.hooks.put = () => db.sql(`UPDATE osp_private.api_keys SET revoked_at = now(), revoked_by_name = 'тест' WHERE id = '${key.key.id}'`)
    assertError(await keyPut(source, 't', { key }), 401, 'OSP_API_KEY_INVALID')
    assert.equal(rows(source), 0)
  })

  it('барьер записи — 503 OSP_READONLY, в том числе начавшийся во время загрузки; отказ хранилища — 503', async () => {
    const source = pdf()
    const target = await makeApp()
    fs.writeFileSync(target.barrierFile, '')
    assertError(await keyPut(source, 't', { target }), 503, 'OSP_READONLY')
    const portalRefused = await portalPut(U.editor, source, 't', { target })
    assertError(portalRefused, 503, 'OSP_READONLY')
    assert.deepEqual(s3.calls, [])
    fs.rmSync(target.barrierFile)

    s3.hooks.put = () => fs.writeFileSync(target.barrierFile, '')
    assertError(await keyPut(source, 't', { target }), 503, 'OSP_READONLY')
    fs.rmSync(target.barrierFile)
    assert.equal(rows(source), 0)

    s3.hooks.put = () => { throw Object.assign(new Error('сеть'), { name: 'TimeoutError' }) }
    assertError(await keyPut(source, 't', { target }), 503, 'OSP_UNAVAILABLE')
    assert.equal(rows(source), 0)
  })

  it('запись загрузки пропала до сохранения — отказ без строки', async () => {
    const source = pdf()
    hooks.afterPut = ({ s3Key }) => db.sql(`DELETE FROM osp_private.s3_upload_intents WHERE s3_key = '${s3Key}'`)
    assertError(await keyPut(source, 't'), 503, 'OSP_UNAVAILABLE')
    assert.equal(rows(source), 0)
  })

  it('сбой после PutObject: объект убирает такт; на репетиционной копии базы служебные записи не берутся и не мешают остальным', async () => {
    db.sql('DELETE FROM osp_private.s3_upload_intents')
    const source = pdf()
    let orphan
    hooks.afterPut = ({ s3Key }) => { orphan = s3Key }
    hooks.beforeCommit = () => { throw new Error('сбой перед фиксацией') }
    const res = await keyPut(source, 'осиротевший')
    assert.equal(res.statusCode, 500, res.body)
    assert.equal(rows(source), 0)
    assert.ok(s3.objects.has(orphan))
    assert.deepEqual(intents(), [orphan])

    // Обычная незавершённая загрузка сотрудника — новее служебной.
    s3.objects.set('tender/x/прочий', { buf: Buffer.from('x'), etag: '"x"' })
    db.sql(`INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes, created_at) VALUES ('tender/x/прочий', '${U.editor}', 1, now() + interval '1 second')`)
    const sdb = await db.serverDb()
    const later = () => Date.now() + 2 * 3600_000
    // batch 1: пропуск в цикле занял бы всю пачку служебной записью — отбор обязан быть в самом запросе.
    assert.deepEqual(await cleanupUploadIntents({ db: sdb, s3, bucket: BUCKET, now: later, batch: 1, finalLoad: false }), { checked: 1, removed: 1 })
    assert.ok(s3.objects.has(orphan), 'репетиция: .md не удалён')
    assert.deepEqual(intents(), [orphan])

    assert.deepEqual(await cleanupUploadIntents({ db: sdb, s3, bucket: BUCKET, now: later, finalLoad: true }), { checked: 1, removed: 1 })
    assert.ok(!s3.objects.has(orphan))
    assert.deepEqual(intents(), [])
  })

  it('действующий «.md» такт не удаляет, даже если запись загрузки осталась', async () => {
    db.sql('DELETE FROM osp_private.s3_upload_intents')
    const source = pdf()
    await keyPut(source, 'живой')
    const key = objectKey(source)
    db.sql(`INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes, created_at) VALUES ('${key}', '${SERVICE_USER_ID}', 1, now() - interval '2 hours')`)
    const sdb = await db.serverDb()
    assert.deepEqual(await cleanupUploadIntents({ db: sdb, s3, bucket: BUCKET, finalLoad: true }), { checked: 1, removed: 0 })
    assert.ok(s3.objects.has(key))
    assert.deepEqual(intents(), [])
  })

  it('загрузки «.md» делят места с вложениями: третья на ключ — 429', async () => {
    const sources = [pdf(), pdf(), pdf()]
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let started = 0
    s3.hooks.put = async () => { started += 1; await gate }
    const running = sources.slice(0, 2).map((source) => keyPut(source, 't').then((r) => r))
    for (let i = 0; i < 100 && started < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(started, 2)
    assertError(await keyPut(sources[2], 't'), 429, 'OSP_RATE_LIMIT')
    release()
    for (const res of await Promise.all(running)) assert.equal(res.statusCode, 201, res.body)
  })

  it('журнал вызовов ключа: doc_review:md_put с кодом ответа и причиной; текста и имени файла нет', async () => {
    const key = await app.apiKeys.issue({ actor, name: 'Журнал', scopes: ['doc_review'] })
    const source = pdf()
    await keyPut(source, 'секретный текст', { key })
    await keyPut(S.docx, 't', { key })
    let lines = []
    for (let i = 0; i < 150 && lines.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      await app.apiKeys.idle()
      lines = db.sql(`SELECT resource, status, coalesce(row_count::text, ''), coalesce(reason, '') FROM osp_private.api_key_calls
        WHERE key_id = '${key.key.id}' ORDER BY id`).split('\n').filter(Boolean)
    }
    assert.deepEqual(lines.sort(), ['doc_review:md_put|201|1|', 'doc_review:md_put|409||md_source'])
  })

  it('портал: список, чтение, замена и удаление сотрудником; автор — сотрудник или ключ', async () => {
    const request = db.seed.request({ type: 'ds', status: 'in_progress', object: S.obj })
    const source = db.seed.file({ owner: request, name: 'Портал.pdf', mime: 'application/pdf' })
    const created = await portalPut(U.editor, source, '# от сотрудника')
    assert.equal(created.statusCode, 201, created.body)
    assert.deepEqual(Object.keys(created.json()), ['changed', 'md'])
    assert.deepEqual(Object.keys(created.json().md), ['sourceId', 'id', 'size', 'uploadedAt', 'uploadedBy'])
    assert.deepEqual(created.json().md.uploadedBy, { name: 'Юрист Тестов', kind: 'user' })

    const list = await portal('GET', `/requests/${request}`, U.viewer)
    assert.equal(list.statusCode, 200, list.body)
    assert.deepEqual(list.json(), { items: [created.json().md] })
    assert.equal(list.headers['cache-control'], 'no-store')
    const read = await portal('GET', `/files/${source}`, U.viewer)
    assert.equal(read.statusCode, 200, read.body)
    assert.equal(read.body, '# от сотрудника')
    assert.equal(read.headers['content-type'], 'text/markdown; charset=utf-8')
    assert.equal(read.headers['x-content-type-options'], 'nosniff')
    assert.equal(read.headers['cache-control'], 'no-store')
    assert.match(read.headers['content-disposition'], /filename\*=UTF-8''/)

    // Ключ поверх загрузки сотрудника: действует последняя.
    await keyPut(source, '# от бота')
    const byKey = (await portal('GET', `/requests/${request}`, U.viewer)).json().items
    assert.deepEqual(byKey.map((m) => m.uploadedBy), [{ name: 'Бот распознавания', kind: 'key' }])
    const replaced = await portalPut(U.editor, source, '# снова сотрудник')
    assert.equal(replaced.statusCode, 200)
    assert.equal(replaced.json().changed, true)
    const same = await portalPut(U.editor, source, '# снова сотрудник')
    assert.equal(same.json().changed, false)

    assert.deepEqual((await portal('DELETE', `/files/${source}`, U.editor, { payload: {} })).json(), { deleted: true })
    assertError(await portal('GET', `/files/${source}`, U.editor), 404, 'not_found')
    assert.deepEqual((await portal('GET', `/requests/${request}`, U.viewer)).json(), { items: [] })
  })

  it('клиент карточки заявки (src/api/docCheckMdClient.js) ходит в эти маршруты: тело PUT и DELETE, отказ с текстом сервера', async () => {
    const request = db.seed.request({ type: 'ds', status: 'in_progress', object: S.obj })
    const source = db.seed.file({ owner: request, name: 'Клиент.pdf', mime: 'application/pdf' })
    const clientOf = (userId) => createDocCheckMdClient({
      getToken: async () => userToken(SUPABASE_URL, userId),
      fetchImpl: async (url, init) => {
        const { body } = init
        const res = await app.inject({ method: init.method, url, headers: init.headers, remoteAddress: nextIp(),
          payload: body === undefined || typeof body === 'string' ? body : Buffer.from(await body.arrayBuffer()) })
        return new Response(res.rawPayload, { status: res.statusCode, headers: { 'content-type': res.headers['content-type'] } })
      },
    })
    const editor = clientOf(U.editor)
    assert.deepEqual(await editor.list(request), [])
    const put = await editor.put(source, new Blob(['# из карточки'], { type: 'text/markdown' }))
    assert.equal(put.changed, true)
    assert.deepEqual(await editor.list(request), [put.md])
    assert.equal(await (await editor.open(source)).text(), '# из карточки')
    await assert.rejects(clientOf(U.viewer).remove(source), { name: 'DocCheckMdError', status: 403, code: 'forbidden', message: 'Нет права менять файлы этой заявки' })
    assert.deepEqual(await editor.remove(source), { deleted: true })
    await assert.rejects(editor.open(source), { status: 404, code: 'not_found' })
  })

  it('портал: права, охват и входные отказы', async () => {
    const source = pdf()
    assert.equal((await portalPut(U.editor, source, 'есть')).statusCode, 201)
    s3.calls.length = 0
    assert.equal((await portal('GET', `/requests/${S.R1}`, null)).statusCode, 401)
    assert.equal((await portalPut(U.contractor, source, 't')).statusCode, 403)
    assertError(await portalPut(U.viewer, source, 't'), 403, 'forbidden')
    assertError(await portal('DELETE', `/files/${source}`, U.viewer, { payload: {} }), 403, 'forbidden')
    assertError(await portalPut(U.scoped, source, 't'), 404, 'not_found')
    assertError(await portal('GET', `/files/${source}`, U.scoped), 404, 'not_found')
    assert.deepEqual((await portal('GET', `/requests/${S.R1}`, U.scoped)).json(), { items: [] })
    assertError(await portal('GET', '/files/не-uuid', U.editor), 400, 'invalid')
    assertError(await portalPut(U.editor, S.docx, 't'), 409, 'not_pdf')
    assertError(await portalPut(U.editor, S.registry, 't'), 409, 'not_request_file')
    assertError(await portalPut(U.editor, S.deletedFile, 't'), 409, 'request_deleted')
    assertError(await portalPut(U.editor, source, ''), 400, 'bad_file')
    assertError(await portalPut(U.editor, source, Buffer.from([0xff, 0xfe])), 400, 'bad_file')
    assertError(await portalPut(U.editor, source, Buffer.alloc(MAX + 1, 'a')), 413, 'OSP_PAYLOAD_TOO_LARGE')
    assert.deepEqual(s3.calls, [])
    assert.equal(rows(source), 1)
  })

  it('файлы — любые, кроме текстовых; ключ выгрузки — так же', async () => {
    for (const name of ['Расчёт.xlsx', 'Чертёж.dwg', 'Скан.jpg', 'Архив.zip', 'Письмо']) {
      const source = db.seed.file({ owner: S.R1, name, mime: 'application/octet-stream' })
      const put = await portalPut(U.editor, source, `# ${name}`)
      assert.equal(put.statusCode, 201, `${name}: ${put.body}`)
      assert.equal((await keyPut(source, `# ${name}, бот`)).statusCode, 200, name)
      assert.equal((await pkg()).files.find((f) => f.id === source).md.name, `${name}.md`)
    }
    for (const name of ['а.md', 'а.TXT', 'а.doc', 'а.docx', 'а.rtf', 'а.odt']) {
      const source = db.seed.file({ owner: S.R1, name, mime: 'application/octet-stream' })
      assertError(await portalPut(U.editor, source, 't'), 409, 'not_pdf')
      // Страница решает так же, как база.
      assert.equal(canHaveMd({ file_name: name, mime_type: 'application/octet-stream' }), false, name)
    }
  })

  it('заявки на ДС: загрузка, список, чтение, замена, удаление и история; права — правка раздела, ключу выгрузки не видны', async () => {
    db.sql(`INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES ('pto', 'dc_requests', true, true), ('estimator', 'dc_requests', true, false)`)
    const editor = db.seed.employee({ role: 'pto', fullName: 'Редактор ДС' })
    const viewer = db.seed.employee({ role: 'estimator', fullName: 'Зритель ДС' })
    const request = db.dcRequest()
    const source = db.seed.file({ owner: request, ownerType: 'dc_request', name: 'Смета.xlsx' })
    const put = await portalPut(editor, source, '# смета')
    assert.equal(put.statusCode, 201, put.body)
    assert.match(objectKey(source), new RegExp(`^dc-requests/${request}/md/${source}/[0-9a-f-]{36}\\.md$`))
    assert.deepEqual((await portal('GET', `/requests/${request}`, viewer)).json().items.map((x) => [x.sourceId, x.uploadedBy.name]), [[source, 'Редактор ДС']])
    assert.equal((await portal('GET', `/files/${source}`, viewer)).body, '# смета')
    assertError(await portalPut(viewer, source, 't'), 403, 'forbidden')
    assertError(await portal('DELETE', `/files/${source}`, viewer, { payload: {} }), 403, 'forbidden')
    assertError(await keyPut(source, 't'), 404, 'OSP_NOT_FOUND')
    assert.equal((await keyGet(`/files/${put.json().md.id}`)).statusCode, 404)
    assert.equal((await portalPut(editor, source, '# смета 2')).statusCode, 200)
    assert.deepEqual((await portal('DELETE', `/files/${source}`, editor, { payload: {} })).json(), { deleted: true })
    assert.deepEqual(db.sql(`SELECT event_type || ' | ' || changed_by_name || ' | ' || description FROM public.dc_request_audit_log
      WHERE dc_request_id = '${request}' AND field_name = 'file_md' ORDER BY changed_at`).split('\n'), [
      'file_attached | Редактор ДС | Текст .md: Смета.xlsx', 'file_replaced | Редактор ДС | Текст .md: Смета.xlsx',
      'file_removed | Редактор ДС | Текст .md: Смета.xlsx'])
    const deleted = db.seed.file({ owner: db.dcRequest({ deletedAt: '2026-12-12T00:00:00Z' }), ownerType: 'dc_request', name: 'Старая.xlsx' })
    assertError(await portalPut(editor, deleted, 't'), 409, 'request_deleted')
  })

  it('миграция 20270425: проверка, повтор, откат отказывает при .md у заявок на ДС и возвращает прежнее без них', async () => {
    const base = await startDocCheckMdDb({ md: false })
    try {
      assert.ok(base.checkRequestMd().every((l) => l.startsWith('FAIL ')))
      base.applyMd()
      base.applyRequestMd()
      base.applyRequestMd()
      for (const line of [...base.checkRequestMd(), ...base.checkMd()]) assert.match(line, /^OK /)
      const source = base.seed.file({ owner: base.dcRequest(), ownerType: 'dc_request', name: 'Смета.xlsx' })
      const id = crypto.randomUUID()
      base.sql(`SET application_name = 'osp:internal'; INSERT INTO ${TABLE} (id, source_document_id, s3_key, size_bytes, sha256, uploaded_by_name)
        VALUES ('${id}', '${source}', 'dc-requests/${S.R1}/md/${source}/${id}.md', 1, '${'a'.repeat(64)}', 'тест')`)
      assert.throws(() => base.rollbackRequestMd(), /Откат запрещён/)
      base.sql(`SET application_name = 'osp:internal'; DELETE FROM ${TABLE}`)
      base.rollbackRequestMd()
      assert.ok(base.checkRequestMd().every((l) => l.startsWith('FAIL ')))
      for (const line of base.checkMd()) assert.match(line, /^OK /)
    } finally {
      await base.stop()
    }
  })

  it('без миграции 20270411: выгрузка работает (md: null), запись отвечает 503', async () => {
    const old = await startDocCheckMdDb({ md: false })
    try {
      const request = old.seed.request({ type: 'ds', status: 'in_progress' })
      const source = old.seed.file({ owner: request, name: 'Старая.pdf', mime: 'application/pdf' })
      const editor = old.seed.employee({ docCheck: 'edit' })
      const target = await makeApp({ base: old })
      const key = await target.apiKeys.issue({ actor, name: 'Старая база', scopes: ['doc_review'] })
      const res = await keyGet(`/requests/${request}`, { key, target })
      assert.equal(res.statusCode, 200, res.body)
      assert.deepEqual(res.json().files.map((f) => f.md), [null])
      assert.equal((await keyGet('/index', { key, target })).statusCode, 200)
      assert.equal((await keyGet('/files/0f0e0d0c-0b0a-4908-8706-050403020100', { key, target })).statusCode, 404)
      assertError(await keyPut(source, 't', { key, target }), 503, 'OSP_UNAVAILABLE')
      assertError(await portalPut(editor, source, 't', { target }), 503, 'OSP_UNAVAILABLE')
      assertError(await portal('GET', `/requests/${request}`, editor, { target }), 503, 'OSP_UNAVAILABLE')
      await target.close()
    } finally {
      await old.stop()
    }
  })
})
