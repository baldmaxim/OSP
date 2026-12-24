// Сообщение в обсуждение карточки заявки ДП/ДС от имени ключа выгрузки: PUT /requests/:id/messages/:messageId на настоящем приложении
// (buildApp) и настоящем PostgreSQL. Стенд — tests/osp-api/lib/doc-review-db.mjs (настоящие миграции заявок и реестра) плюс настоящие
// миграции ключей 20261111, 20270320 и 20270327. Ключи выпускаются настоящим хранилищем (app.apiKeys.issue), данные вымышленные.
// Стенд выключает триггер doc_check_request_comments_stamp (сидеру нужны свои автор и время); здесь после заполнения он включён
// обратно: сообщение пишется так, как на проде, — триггер ставит автором вошедшего (у ключа его нет) и время базы. Проверяем:
//   • создание: 201, поля ответа, автор — название ключа, author_user_id в базе пуст, created_at от базы (не от часов сервера);
//     без нашего UPDATE имя автора было бы пустым; повтор — 200 created:false и то же сообщение; ID занят другим текстом или
//     другой заявкой — 409 OSP_MESSAGE_CONFLICT; удалённая заявка — 409 OSP_REQUEST_DELETED, архивная — можно; нет заявки — 404;
//   • вход: ID не UUID (раньше тела), ключ раньше тела, пустой и длинный текст, лишнее поле, не JSON (415), тело больше 20 КиБ (413);
//   • пакет заявки: сообщение в messages[], fileIds пуст, hash пакета и ETag индекса меняются, corpusHash — нет; название ключа
//     со знаком «@» — author.name null;
//   • гонки и отказы: 10 одновременных PUT — одна строка и один 201; ключ отозван после проверки маршрутом — 401; барьер записи —
//     503 OSP_READONLY; отказ базы — 503; таблицы нет — 503; выгрузка выключена — 503; общий предел ключа — 429;
//   • журнал вызовов ключа: doc_review:message_put и doc_review:file_put с кодом ответа, rows и причинами;
//   • вложения (PUT /requests/:id/files/:fileId и fileIds сообщения) на поддельном хранилище в памяти: черновик (201, повтор 200,
//     конфликты, имя и размер — до тела, не больше 2 загрузок на ключ и 4 всего, отказы хранилища и базы без осиротевших объектов),
//     отправка только своего черновика этой заявки; отправленный файл — в пакете, corpusHash и GET /files/:id, черновик — нет.
// Нужны зависимости сервера и PostgreSQL 17 (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'

const BASE = '/api/doc-review/v1'
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const RETRY = '60'
const TABLE = 'public.doc_check_request_comments'
const RESOURCE = 'doc_review:message_put'
const FILE_RESOURCE = 'doc_review:file_put'
const BUCKET = 'osp-test'
const MAX_BYTES = 25 * 1024 * 1024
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
      if (name === 'GetObjectCommand') return { Body: Readable.from([object.buf], { objectMode: false }), ETag: object.etag, ContentLength: object.buf.length }
      throw new Error(`неожиданная команда ${name}`)
    },
  }
}

describe('сообщение в обсуждение заявки ДП/ДС от ключа выгрузки: PUT на настоящем приложении и базе', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let buildApp
  let defaultDeps
  let app
  let tmp
  const apps = []
  const hooks = { afterKeyCheck: null, beforeCommit: null }
  const S = {}
  const K = {}
  const s3 = memoryS3()
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  const fid = (n) => db.uuid('fil', n)
  let ipSeq = 0
  const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`
  let msgSeq = 0
  const newId = () => `e0e0e0e0-0000-4000-8000-${String(++msgSeq).padStart(12, '0')}`

  // Приложение на общей базе. barrier — со шлюзом данных и файлом-переключателем барьера записи (config.dbGateway.readOnlyFile).
  async function makeApp({ docReview = { enabled: true }, limits = {}, barrier = false, storage = true } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: storage ? { endpoint: 'http://s3.test', bucket: BUCKET, region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' } : {},
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        ...(barrier ? { dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile } } : {}),
        ...(docReview === null ? {} : { docReview }),
      },
      deps: {
        ...defaultDeps,
        createS3: () => s3,
        docReview: { messages: { beforeCommit: (tx) => hooks.beforeCommit?.(tx), afterKeyCheck: (tx) => hooks.afterKeyCheck?.(tx) } },
      },
      limits: { ...DEFAULT_LIMITS, authFailPerIp: { max: 1e6, windowMs: 60_000 }, docReviewPerKey: { max: 1e6, windowMs: 60_000 }, ...limits },
      logger: { level: 'silent' },
    })
    await instance.ready()
    instance.barrierFile = readOnlyFile
    apps.push(instance)
    return instance
  }

  const withKey = (key) => ({ 'x-api-key': key.secret })
  const get = (url, key = K.ok, { target = app } = {}) =>
    target.inject({ method: 'GET', url: `${BASE}${url}`, headers: key ? withKey(key) : {}, remoteAddress: nextIp() })
  const put = (requestId, messageId, body, { key = K.ok, target = app, contentType = 'application/json', payload } = {}) =>
    target.inject({
      method: 'PUT', url: `${BASE}/requests/${requestId}/messages/${messageId}`, remoteAddress: nextIp(),
      headers: { ...(key ? withKey(key) : {}), ...(contentType ? { 'content-type': contentType } : {}) },
      payload: payload !== undefined ? payload : body === undefined ? undefined : JSON.stringify(body),
    })
  const say = (requestId, messageId, text, opts) => put(requestId, messageId, { text }, opts)

  function assertError(res, status, code) {
    assert.equal(res.statusCode, status, res.body)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/, 'текст ошибки по-русски')
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    assert.equal(res.headers['cache-control'], 'no-store')
    return body
  }

  const total = () => Number(db.sql(`SELECT count(*) FROM ${TABLE}`))
  // Строка сообщения из базы (одной строкой JSON: в тексте могут быть переводы строк и «|»).
  const rowOf = (id) => {
    const out = db.sql(`SELECT row_to_json(x) FROM (SELECT request_id, author_user_id, author_name, body, attachments,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at FROM ${TABLE} WHERE id = '${id}') x`)
    return out ? JSON.parse(out) : null
  }
  const dbNow = () => Date.parse(db.sql(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`))

  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    await Promise.all(apps.map((instance) => instance.apiKeys.idle()))
  }
  async function calls(key, n) {
    for (let i = 0; i < 150; i++) {
      await settle()
      const rows = db.sql(`SELECT resource, status, coalesce(row_count::text, ''), coalesce(reason, '') FROM osp_private.api_key_calls
        WHERE key_id = '${key.key.id}' ORDER BY id`).split('\n').filter(Boolean)
        .map((line) => { const [resource, status, count, reason] = line.split('|'); return { resource, status: Number(status), rows: count === '' ? null : Number(count), reason } })
      if (rows.length >= n) return rows
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('в журнале вызовов не появились ожидаемые строки')
  }
  // Строки журнала пишутся после ответов отдельными транзакциями: сравниваем как набор.
  const asSet = (rows) => rows.map((r) => JSON.stringify([r.resource, r.status, r.rows ?? null, r.reason || ''])).sort()
  const issue = (name, scopes = ['doc_review']) => app.apiKeys.issue({ actor, name, scopes })

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-messages-'))
    db = await startDocReviewDb()
    for (const file of ['20261111_api_keys.sql', '20270320_estimat_api_key_scope.sql', '20270327_api_keys_doc_review.sql']) {
      db.sql(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', file), 'utf8'))
    }
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', object: S.obj, counterparty: S.cp })
    seed.file({ owner: S.R1, id: fid(0x101), name: 'ДС № 3.docx', category: 'general', sha256: 'a'.repeat(64) })
    S.deleted = seed.request({ id: 'a2a2a2a2-0000-4000-8000-0000000010a2', number: 1052, type: 'dp', status: 'done', deletedAt: '2026-12-12T00:00:00Z' })
    S.archived = seed.request({ id: 'b3b3b3b3-0000-4000-8000-0000000010b3', number: 1050, type: 'dp', status: 'done', archivedAt: '2026-12-11T00:00:00Z' })
    S.R2 = seed.request({ id: 'c4c4c4c4-0000-4000-8000-0000000010c4', number: 1053, type: 'ds', status: 'new' })
    // Настоящий триггер сообщения — на всё время файла.
    db.sql(`ALTER TABLE ${TABLE} ENABLE TRIGGER doc_check_request_comments_stamp`)

    app = await makeApp()
    K.ok = await issue('ПК юриста ОСП, к. 305')
    K.atname = await issue('ПК Иванов user@example.invalid')
    K.rates = await issue('Ключ расценок', ['kp'])
  })

  beforeEach(() => { hooks.afterKeyCheck = null; hooks.beforeCommit = null; s3.hooks.put = null; s3.calls.length = 0 })

  after(async () => {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  describe('создание, повтор и конфликты', () => {
    it('настоящий триггер у операции без вошедшего оставляет имя автора пустым (поэтому сервер ставит его сам)', () => {
      const id = newId()
      db.sql(`INSERT INTO ${TABLE} (id, request_id, author_name, body) VALUES ('${id}', '${S.R2}', 'Чужое имя', 'прямая вставка')`)
      assert.equal(rowOf(id).author_name, null)
      assert.equal(rowOf(id).author_user_id, null)
    })

    it('201: поля ответа, автор — название ключа, author_user_id пуст, время ставит база, текст без крайних пробелов', async () => {
      const id = newId()
      const before = dbNow()
      const res = await say(S.R1, id, '  Замечание: п. 2.1 | уточнить\nсумму  \n')
      const after_ = dbNow()
      assert.equal(res.statusCode, 201, res.body)
      assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['schema', 'created', 'message'])
      assert.equal(body.schema, 1)
      assert.equal(body.created, true)
      assert.deepEqual(Object.keys(body.message), ['id', 'at', 'author', 'text', 'fileIds'])
      assert.match(body.message.at, TIME)
      assert.deepEqual(body.message, { id, at: body.message.at, author: { id: null, name: 'ПК юриста ОСП, к. 305' }, text: 'Замечание: п. 2.1 | уточнить\nсумму', fileIds: [] })
      assert.deepEqual(rowOf(id), { request_id: S.R1, author_user_id: null, author_name: 'ПК юриста ОСП, к. 305', body: body.message.text, attachments: [], at: body.message.at })
      const at = Date.parse(body.message.at)
      assert.ok(at >= before - 1 && at <= after_ + 1, `created_at от базы: ${body.message.at}`)
    })

    it('повтор с тем же текстом (и с пробелами по краям, и с ID в верхнем регистре) — 200 created:false и то же сообщение, строка одна', async () => {
      const id = newId()
      const first = await say(S.R1, id, 'Повторяемое сообщение')
      assert.equal(first.statusCode, 201, first.body)
      const count = total()
      for (const res of [await say(S.R1, id, 'Повторяемое сообщение'), await say(S.R1, id, '  Повторяемое сообщение  '), await say(S.R1.toUpperCase(), id.toUpperCase(), 'Повторяемое сообщение')]) {
        assert.equal(res.statusCode, 200, res.body)
        assert.deepEqual(res.json(), { schema: 1, created: false, message: first.json().message })
      }
      assert.equal(total(), count)
    })

    it('тот же ID с другим текстом или в другой заявке — 409 OSP_MESSAGE_CONFLICT, прежнее сообщение не меняется', async () => {
      const id = newId()
      assert.equal((await say(S.R1, id, 'Исходный текст')).statusCode, 201)
      const row = rowOf(id)
      const count = total()
      assertError(await say(S.R1, id, 'Другой текст'), 409, 'OSP_MESSAGE_CONFLICT')
      assertError(await say(S.R2, id, 'Исходный текст'), 409, 'OSP_MESSAGE_CONFLICT')
      assertError(await say(S.deleted, id, 'Исходный текст'), 409, 'OSP_MESSAGE_CONFLICT')
      // Тот же ID, заявка и текст, но другой ключ — не повтор: сообщение чужое.
      assertError(await put(S.R1, id, { text: 'Исходный текст' }, { key: K.atname }), 409, 'OSP_MESSAGE_CONFLICT')
      assert.deepEqual(rowOf(id), row)
      assert.equal(total(), count)
    })

    it('удалённая заявка — 409 OSP_REQUEST_DELETED и строки нет; повтор принятого до удаления — 200; архивная — 201', async () => {
      const id = newId()
      const count = total()
      assertError(await say(S.deleted, id, 'В удалённую'), 409, 'OSP_REQUEST_DELETED')
      assert.equal(rowOf(id), null)
      assert.equal(total(), count)
      const later = newId()
      assert.equal((await say(S.R2, later, 'До удаления')).statusCode, 201)
      db.seed.updateRequest(S.R2, { deletedAt: '2026-12-22T00:00:00Z' })
      try {
        const again = await say(S.R2, later, 'До удаления')
        assert.equal(again.statusCode, 200, again.body)
        assert.equal(again.json().created, false)
      } finally { db.seed.updateRequest(S.R2, { deletedAt: null }) }
      const res = await say(S.archived, newId(), 'В архивную')
      assert.equal(res.statusCode, 201, res.body)
    })

    it('заявки нет — 404 с тем же ответом, что у GET /requests/:id', async () => {
      const none = '99999999-0000-4000-8000-000000000099'
      const id = newId()
      const body = assertError(await say(none, id, 'Никуда'), 404, 'OSP_NOT_FOUND')
      assert.deepEqual(body, (await get(`/requests/${none}`)).json())
      assert.equal(rowOf(id), null)
    })
  })

  describe('вход', () => {
    it('ID заявки и сообщения не UUID — 400 про ID, раньше разбора тела', async () => {
      for (const [requestId, messageId, what] of [['abc', newId(), /заявки/], [S.R1, 'abc', /сообщения/], [S.R1, '123', /сообщения/]]) {
        for (const opts of [{}, { payload: '{broken' }, { contentType: 'text/plain' }]) {
          const body = assertError(await put(requestId, messageId, { text: 'x' }, opts), 400, 'OSP_BAD_REQUEST')
          assert.match(body.error, /UUID/)
          assert.match(body.error, what)
        }
      }
    })

    it('ключ раньше тела: битое тело без ключа — 401, ключ другого вида — 403; строки нет', async () => {
      const id = newId()
      assertError(await put(S.R1, id, undefined, { key: null, payload: '{broken' }), 401, 'OSP_API_KEY_MISSING')
      assertError(await put(S.R1, 'abc', undefined, { key: null, payload: '{broken' }), 401, 'OSP_API_KEY_MISSING')
      assertError(await put(S.R1, id, undefined, { key: { secret: 'osp_wrong-key-for-the-test' }, payload: '{broken' }), 401, 'OSP_API_KEY_INVALID')
      assertError(await say(S.R1, id, 'x', { key: K.rates }), 403, 'OSP_API_KEY_SCOPE')
      assert.equal(rowOf(id), null)
    })

    it('пустой, из пробелов, 4001 знак, не строка, лишнее поле, не объект, битый JSON — 400; не JSON — 415; строк нет', async () => {
      const id = newId()
      const count = total()
      for (const body of [{ text: '' }, { text: '  \n\t ' }, { text: 'я'.repeat(4001) }, { text: 5 }, { text: null }, {}, { text: 'x', author: 'Кто-то' },
        { text: 'x', files: [] }, { text: 'x', fileIds: 'x' }, { text: 'x', fileIds: [5] }, { text: 'x', fileIds: ['abc'] }, { fileIds: [] },
        { text: '  ', fileIds: [] }, ['x'], 'x']) {
        assertError(await put(S.R1, id, body), 400, 'OSP_BAD_REQUEST')
      }
      for (const payload of ['{broken', '', 'null']) assertError(await put(S.R1, id, undefined, { payload }), 400, 'OSP_BAD_REQUEST')
      assertError(await put(S.R1, id, undefined, { payload: 'text=x', contentType: 'application/x-www-form-urlencoded' }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
      assertError(await put(S.R1, id, undefined, { payload: '{"text":"x"}', contentType: 'text/plain' }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
      assert.equal(total(), count)
    })

    it('знак U+0000 в тексте — 400, а не отказ сервера', async () => {
      const id = newId()
      assertError(await say(S.R1, id, 'до\u0000после'), 400, 'OSP_BAD_REQUEST')
      assert.equal(rowOf(id), null)
    })

    it('одиночный суррогат в тексте — 400 (иначе база сохранила бы другой текст и повтор стал бы конфликтом); пара — 201 и повтор 200', async () => {
      const id = newId()
      assertError(await put(S.R1, id, undefined, { payload: '{"text":"до\\ud800после"}' }), 400, 'OSP_BAD_REQUEST')
      assert.equal(rowOf(id), null)
      assert.equal((await say(S.R1, id, 'смайл 🙂')).statusCode, 201)
      assert.equal((await say(S.R1, id, 'смайл 🙂')).statusCode, 200)
    })

    it('4000 знаков кириллицей (и с пробелами по краям) — 201', async () => {
      const text = 'ю'.repeat(4000)
      const res = await say(S.R1, newId(), `   ${text}   `)
      assert.equal(res.statusCode, 201, res.body)
      assert.equal(res.json().message.text, text)
    })

    it('длина — в знаках, как в базе: 4000 эмодзи (8000 единиц UTF-16) — 201, 4001 — 400', async () => {
      const ok = await say(S.R1, newId(), '🙂'.repeat(4000))
      assert.equal(ok.statusCode, 201, ok.body)
      assert.equal([...ok.json().message.text].length, 4000)
      assertError(await say(S.R1, newId(), '🙂'.repeat(4001)), 400, 'OSP_BAD_REQUEST')
    })

    it('тело больше 20 КиБ — 413; ровно на пределе — разбирается', async () => {
      const id = newId()
      const sized = (bytes) => `{"text":"x"${' '.repeat(bytes - 12)}}`
      assert.equal(Buffer.byteLength(sized(20 * 1024)), 20 * 1024)
      assertError(await put(S.R1, id, undefined, { payload: sized(20 * 1024 + 1) }), 413, 'OSP_PAYLOAD_TOO_LARGE')
      assert.equal(rowOf(id), null)
      assert.equal((await put(S.R1, id, undefined, { payload: sized(20 * 1024) })).statusCode, 201)
    })

    it('GET, POST, PATCH, DELETE, HEAD и OPTIONS на адрес сообщения не обслуживаются', async () => {
      const id = newId()
      for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const res = await app.inject({ method, url: `${BASE}/requests/${S.R1}/messages/${id}`, headers: withKey(K.ok), remoteAddress: nextIp() })
        assert.equal(res.statusCode, 404, method)
      }
      assert.equal(rowOf(id), null)
    })
  })

  describe('пакет заявки и индекс', () => {
    it('сообщение в messages[] с пустым fileIds; hash пакета и ETag индекса меняются, corpusHash — нет', async () => {
      app.docReviewData.clearCache()
      const before = (await get(`/requests/${S.R1}`)).json()
      const indexBefore = await get('/index')
      const id = newId()
      const sent = (await say(S.R1, id, 'Видно в пакете')).json().message
      app.docReviewData.clearCache()
      const after_ = (await get(`/requests/${S.R1}`)).json()
      const indexAfter = await get('/index')
      assert.deepEqual(after_.messages.find((m) => m.id === id), sent)
      assert.equal(after_.messages.length, before.messages.length + 1)
      assert.notEqual(after_.hash, before.hash)
      assert.equal(after_.corpusHash, before.corpusHash)
      assert.notEqual(indexAfter.headers.etag, indexBefore.headers.etag)
      const item = indexAfter.json().requests.find((r) => r.id === S.R1)
      assert.deepEqual([item.hash, item.corpusHash], [after_.hash, before.corpusHash])
    })

    it('название ключа со знаком «@»: author.name — null в ответе, повторе и пакете; в базе — название', async () => {
      const id = newId()
      const res = await say(S.R1, id, 'От ключа с почтой в названии', { key: K.atname })
      assert.equal(res.statusCode, 201, res.body)
      assert.deepEqual(res.json().message.author, { id: null, name: null })
      assert.ok(!res.body.includes('user@example.invalid'))
      assert.deepEqual((await say(S.R1, id, 'От ключа с почтой в названии', { key: K.atname })).json().message.author, { id: null, name: null })
      const pkg = await get(`/requests/${S.R1}`)
      assert.deepEqual(pkg.json().messages.find((m) => m.id === id).author, { id: null, name: null })
      assert.ok(!pkg.body.includes('user@example.invalid'))
      assert.equal(rowOf(id).author_name, 'ПК Иванов user@example.invalid')
    })
  })

  describe('гонки и отказы', () => {
    it('10 одновременных PUT одного ID: одна строка, ровно один 201, остальные 200 с тем же сообщением', async () => {
      const id = newId()
      const count = total()
      const results = await Promise.all(Array.from({ length: 10 }, () => say(S.R1, id, 'Одновременно')))
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 200, 200, 201])
      assert.equal(new Set(results.map((r) => JSON.stringify(r.json().message))).size, 1)
      assert.equal(total(), count + 1)
    })

    it('одновременные PUT одного ID в разные заявки: один 201, другой 409', async () => {
      const id = newId()
      const results = await Promise.all([say(S.R1, id, 'Один ID'), say(S.R2, id, 'Один ID')])
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409])
    })

    it('ключ отозван после проверки маршрутом (другим соединением) — 401, строки нет; причина key_changed', async () => {
      const key = await issue('ПК на отзыв')
      const id = newId()
      let ran = 0
      hooks.afterKeyCheck = () => { ran += 1; db.sql(`UPDATE osp_private.api_keys SET revoked_at = now(), revoked_by_name = 'тест' WHERE id = '${key.key.id}'`) }
      const body = assertError(await say(S.R1, id, 'Не должно записаться', { key }), 401, 'OSP_API_KEY_INVALID')
      assert.match(body.error, /больше не действует/)
      assert.equal(ran, 1)
      assert.equal(rowOf(id), null)
      assert.deepEqual(await calls(key, 1), [{ resource: RESOURCE, status: 401, rows: null, reason: 'key_changed' }])
    })

    it('барьер записи до транзакции и появившийся перед COMMIT — 503 OSP_READONLY с Retry-After, строки нет; причина read_only', async () => {
      const guarded = await makeApp({ barrier: true })
      const key = await issue('ПК под барьером')
      // Журнал вызовов при барьере в базу не пишется: смотрим, что маршрут передаёт хранилищу ключей.
      const seen = []
      const original = guarded.apiKeys.logCall
      guarded.apiKeys.logCall = (entry) => { seen.push([entry.resource, entry.status, entry.reason ?? '']); return original(entry) }
      const id = newId()
      try {
        let ran = 0
        hooks.afterKeyCheck = () => { ran += 1 }
        fs.writeFileSync(guarded.barrierFile, '')
        const res = await say(S.R1, id, 'Барьер', { key, target: guarded })
        assertError(res, 503, 'OSP_READONLY')
        assert.equal(res.headers['retry-after'], RETRY)
        assert.equal(ran, 0, 'транзакция не начиналась')
        fs.rmSync(guarded.barrierFile, { force: true })
        hooks.beforeCommit = () => fs.writeFileSync(guarded.barrierFile, '')
        assertError(await say(S.R1, id, 'Барьер', { key, target: guarded }), 503, 'OSP_READONLY')
        assert.equal(rowOf(id), null, 'вставка откатена')
      } finally { fs.rmSync(guarded.barrierFile, { force: true }); guarded.apiKeys.logCall = original }
      assert.deepEqual(seen, [[RESOURCE, 503, 'read_only'], [RESOURCE, 503, 'read_only']])
    })

    it('временный отказ базы перед COMMIT — 503, ошибка кода — 500; строки нет, повтор того же PUT проходит', async () => {
      const id = newId()
      hooks.beforeCommit = () => { throw Object.assign(new Error('отказ базы'), { code: '57P01' }) }
      const res = await say(S.R1, id, 'Отказ')
      assertError(res, 503, 'OSP_UNAVAILABLE')
      assert.equal(res.headers['retry-after'], RETRY)
      assert.equal(rowOf(id), null)
      hooks.beforeCommit = () => { throw new TypeError('ошибка кода') }
      assert.equal((await say(S.R1, id, 'Отказ')).statusCode, 500)
      assert.equal(rowOf(id), null)
      hooks.beforeCommit = null
      assert.equal((await say(S.R1, id, 'Отказ')).statusCode, 201)
    })

    it('таблицы обсуждения нет — 503 OSP_UNAVAILABLE с Retry-After; причина schema_missing', async () => {
      const key = await issue('ПК без таблицы')
      db.sql(`ALTER TABLE ${TABLE} RENAME TO doc_check_request_comments_off`)
      try {
        const res = await say(S.R1, newId(), 'Некуда', { key })
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], RETRY)
      } finally { db.sql('ALTER TABLE public.doc_check_request_comments_off RENAME TO doc_check_request_comments') }
      assert.deepEqual(await calls(key, 1), [{ resource: RESOURCE, status: 503, rows: null, reason: 'schema_missing' }])
    })

    it('выгрузка выключена (OSP_DOC_REVIEW не включён или нет настройки) — 503 с Retry-After, с ключом и без; строки нет', async () => {
      const count = total()
      for (const docReview of [{ enabled: false }, null]) {
        const off = await makeApp({ docReview })
        for (const key of [K.ok, null]) {
          const res = await say(S.R1, newId(), 'Выключено', { key, target: off })
          const body = assertError(res, 503, 'OSP_UNAVAILABLE')
          assert.equal(body.error, 'Выгрузка заявок выключена на сервере')
          assert.equal(res.headers['retry-after'], RETRY)
        }
      }
      assert.equal(total(), count)
    })
  })

  describe('журнал вызовов и предел ключа', () => {
    it('doc_review:message_put: 201, 200, 400, 404, оба 409, 413, 415 — с rows и причинами', async () => {
      const key = await issue('ПК для журнала')
      const id = newId()
      const opts = { key }
      await say(S.R1, id, 'Журнал', opts)
      await say(S.R1, id, 'Журнал', opts)
      await say(S.R1, newId(), '', opts)
      await say(S.R1, 'abc', 'x', opts)
      await say('99999999-0000-4000-8000-000000000099', newId(), 'x', opts)
      await say(S.R1, id, 'Другое', opts)
      await say(S.deleted, newId(), 'x', opts)
      await put(S.R1, newId(), undefined, { key, payload: `{"text":"x"${' '.repeat(21 * 1024)}}` })
      await put(S.R1, newId(), undefined, { key, payload: 'x', contentType: 'text/plain' })
      const row = (status, rows, reason) => ({ resource: RESOURCE, status, rows, reason })
      assert.deepEqual(asSet(await calls(key, 9)), asSet([
        row(201, 1, ''), row(200, 1, ''), row(400, null, 'bad_param'), row(400, null, 'bad_param'), row(404, 0, 'not_found'),
        row(409, null, 'message_conflict'), row(409, null, 'request_deleted'), row(413, null, 'bad_param'), row(415, null, 'bad_param'),
      ]))
    })

    it('общий предел docReviewPerKey: PUT расходует одну единицу, дальше 429 с Retry-After; строки нет', async () => {
      const limited = await makeApp({ limits: { docReviewPerKey: { max: 2, windowMs: 60_000 } } })
      const key = await issue('ПК с малым пределом')
      const opts = { key, target: limited }
      assert.equal((await say(S.R1, newId(), 'первое', opts)).statusCode, 201)
      assert.equal((await say(S.R1, newId(), 'второе', opts)).statusCode, 201)
      const id = newId()
      const res = await say(S.R1, id, 'третье', opts)
      assertError(res, 429, 'OSP_RATE_LIMIT')
      assert.ok(Number(res.headers['retry-after']) > 0)
      assertError(await get('/me', key, { target: limited }), 429, 'OSP_RATE_LIMIT')
      assert.equal(rowOf(id), null)
      const logged = (await calls(key, 4)).filter((r) => r.resource === RESOURCE && r.status === 429)
      assert.equal(logged.length, 1)
    })
  })

  // ── Вложения ────────────────────────────────────────────────────────────────────────────────────────────
  let fileSeq = 0
  const newFileId = () => `d0d0d0d0-0000-4000-8000-${String(++fileSeq).padStart(12, '0')}`
  const fileUrl = (requestId, fileId) => `${BASE}/requests/${requestId}/files/${fileId}`
  const upload = (requestId, fileId, { bytes = Buffer.from('файл'), name = 'a.txt', rawName, type = 'text/plain', key = K.ok, target = app, headers = {} } = {}) => {
    const fileName = rawName !== undefined ? rawName : encodeURIComponent(name)
    return target.inject({
      method: 'PUT', url: fileUrl(requestId, fileId), remoteAddress: nextIp(), payload: bytes,
      headers: { ...(key ? withKey(key) : {}), ...(type ? { 'content-type': type } : {}), ...(fileName === null ? {} : { 'x-file-name': fileName }), ...headers },
    })
  }
  // Свой черновик: загрузить и вернуть ID.
  const draft = async (requestId = S.R1, opts = {}) => {
    const id = newFileId()
    const res = await upload(requestId, id, opts)
    assert.equal(res.statusCode, 201, res.body)
    return id
  }
  const DOCS = 'public.s3_documents'
  const docCount = () => Number(db.sql(`SELECT count(*) FROM ${DOCS}`))
  const docRow = (id) => {
    const out = db.sql(`SELECT row_to_json(x) FROM (SELECT owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, uploaded_by, uploaded_by_name,
      doc_category, sha256, content_etag FROM ${DOCS} WHERE id = '${id}') x`)
    return out ? JSON.parse(out) : null
  }
  const pack = async (requestId) => { app.docReviewData.clearCache(); return (await get(`/requests/${requestId}`)).json() }
  const gate = () => {
    let release
    const promise = new Promise((resolve) => { release = resolve })
    return { promise, release }
  }
  const until = async (check, what, ms = 10000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (await check()) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.fail(`не дождались: ${what}`)
  }
  // Настоящий сокет: заголовки без тела (или с его началом). Ответ, пришедший до конца тела, — доказательство проверки «до тела».
  async function listening() {
    const instance = await makeApp()
    await instance.listen({ host: '127.0.0.1', port: 0 })
    return instance
  }
  const openUpload = (instance, requestId, fileId, { headers = {}, key = K.ok } = {}) => {
    const req = http.request({
      host: '127.0.0.1', port: instance.server.address().port, path: fileUrl(requestId, fileId), method: 'PUT', agent: false,
      headers: { ...(key ? withKey(key) : {}), 'content-type': 'application/octet-stream', 'x-file-name': 'a.bin', 'content-length': '1000', ...headers },
    })
    const response = new Promise((resolve) => {
      req.on('error', () => resolve(null))
      req.on('response', (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }))
      })
    })
    req.flushHeaders()
    return { req, response }
  }

  describe('черновик вложения', () => {
    it('201: поля ответа, объект в хранилище, строка файла: автор-ключ, sha256 и content_etag; в пакет и выдачу черновик не входит', async () => {
      const id = newFileId()
      const bytes = Buffer.from([0, 1, 2, 250, 255, 10, 13])
      const before = await pack(S.R1)
      const dbBefore = dbNow()
      const res = await upload(S.R1.toUpperCase(), id.toUpperCase(), { bytes, name: 'Ведомость № 1 (итог).pdf', type: 'Application/PDF; x=1' })
      assert.equal(res.statusCode, 201, res.body)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['schema', 'created', 'file'])
      assert.match(body.file.uploadedAt, TIME)
      assert.ok(Date.parse(body.file.uploadedAt) >= dbBefore - 1)
      assert.deepEqual(body, {
        schema: 1, created: true,
        file: { id, category: 'doc_check_chat', name: 'Ведомость № 1 (итог).pdf', size: bytes.length, mime: 'application/pdf', sha256: sha(bytes),
          uploadedAt: body.file.uploadedAt, uploadedBy: { id: null, name: 'ПК юриста ОСП, к. 305' }, note: null, md: null },
      })
      const row = docRow(id)
      // Объект — в каталоге ключа (по нему файл узнаётся как свой), в имени — начало sha256 содержимого.
      assert.ok(row.s3_key.startsWith(`doc-check-requests/${S.R1}/api-key-${K.ok.key.id}/${id}-${row.sha256.slice(0, 16)}-`), row.s3_key)
      assert.match(row.s3_key.split('/')[2], /^[a-zA-Z0-9._-]+$/, 'имя в ключе объекта очищено')
      assert.deepEqual({ ...row, s3_key: null }, {
        owner_type: 'doc_check_request', owner_id: S.R1, s3_key: null, file_name: 'Ведомость № 1 (итог).pdf', mime_type: 'application/pdf',
        size_bytes: bytes.length, uploaded_by: null, uploaded_by_name: 'ПК юриста ОСП, к. 305', doc_category: 'doc_check_chat', sha256: sha(bytes), content_etag: md5(bytes),
      })
      const [putCall] = s3.named('PutObjectCommand')
      assert.deepEqual([putCall.input.Bucket, putCall.input.Key, putCall.input.ContentType, putCall.input.ContentLength], [BUCKET, row.s3_key, 'application/pdf', bytes.length])
      assert.ok(s3.objects.get(row.s3_key).buf.equals(bytes), 'байты без изменений')
      const after_ = await pack(S.R1)
      assert.deepEqual(after_.files, before.files)
      assert.deepEqual([after_.hash, after_.corpusHash], [before.hash, before.corpusHash])
      assertError(await get(`/files/${id}`), 404, 'OSP_NOT_FOUND')
    })

    it('любой Content-Type — байты как есть (в том числе «битый JSON»); без Content-Type — application/octet-stream', async () => {
      for (const [type, mime] of [['application/json', 'application/json'], ['text/plain', 'text/plain'], [null, 'application/octet-stream']]) {
        const id = newFileId()
        const res = await upload(S.R1, id, { bytes: Buffer.from('{broken'), type })
        assert.equal(res.statusCode, 201, `${type}: ${res.body}`)
        assert.equal(res.json().file.mime, mime)
        assert.equal(s3.objects.get(docRow(id).s3_key).buf.toString(), '{broken')
      }
    })

    it('повтор того же файла — 200 created:false без новой загрузки, и после отправки сообщением, и в удалённой с тех пор заявке', async () => {
      const id = newFileId()
      const first = await upload(S.R2, id, { name: 'повтор.txt' })
      assert.equal(first.statusCode, 201, first.body)
      s3.calls.length = 0
      const count = docCount()
      const same = async () => {
        const res = await upload(S.R2, id, { name: 'повтор.txt' })
        assert.equal(res.statusCode, 200, res.body)
        assert.deepEqual(res.json(), { schema: 1, created: false, file: first.json().file })
      }
      await same()
      assert.equal((await put(S.R2, newId(), { fileIds: [id] })).statusCode, 201)
      await same()
      db.seed.updateRequest(S.R2, { deletedAt: '2026-12-22T00:00:00Z' })
      try { await same() } finally { db.seed.updateRequest(S.R2, { deletedAt: null }) }
      assert.deepEqual(s3.calls, [], 'хранилище не тронуто')
      assert.equal(docCount(), count)
    })

    it('тот же ID с другим содержимым, размером, именем, заявкой или ключом — 409 OSP_FILE_CONFLICT без загрузки', async () => {
      const id = await draft(S.R1, { name: 'a.txt', bytes: Buffer.from('abc') })
      const row = docRow(id)
      s3.calls.length = 0
      for (const [requestId, opts] of [[S.R1, { bytes: Buffer.from('abd') }], [S.R1, { bytes: Buffer.from('abcd') }], [S.R1, { bytes: Buffer.from('abc'), name: 'b.txt' }],
        [S.R2, { bytes: Buffer.from('abc') }], [S.R1, { bytes: Buffer.from('abc'), key: K.atname }], [S.deleted, { bytes: Buffer.from('abc') }]]) {
        assertError(await upload(requestId, id, opts), 409, 'OSP_FILE_CONFLICT')
      }
      assert.deepEqual(s3.calls, [])
      assert.deepEqual(docRow(id), row)
      // Файл сотрудника с тем же ID — тоже конфликт.
      const foreign = newFileId()
      db.seed.file({ owner: S.R1, id: foreign, category: 'doc_check_chat', name: 'a.txt', size: 3, sha256: sha(Buffer.from('abc')), uploadedByName: 'Сотрудник ОСП' })
      assertError(await upload(S.R1, foreign, { bytes: Buffer.from('abc') }), 409, 'OSP_FILE_CONFLICT')
    })

    it('одновременные загрузки одного ID: тот же файл — 201 и 200; другое содержимое под тем же именем — 201 и 409, объект — того, кто записан', async () => {
      const same = newFileId()
      const results = await Promise.all([upload(S.R1, same), upload(S.R1, same)])
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 201], results.map((r) => r.body).join(' '))

      const id = newFileId()
      const first = gate()
      // Первая запись объекта ждёт: вторая загрузка приходит, пока строки ещё нет.
      let puts = 0
      s3.hooks.put = async () => { if (++puts === 1) await first.promise }
      const a = upload(S.R1, id, { bytes: Buffer.from('вариант А') }).then((r) => r)
      await until(() => puts === 1, 'первая запись объекта')
      const b = upload(S.R1, id, { bytes: Buffer.from('вариант Б!') }).then((r) => r)
      await new Promise((resolve) => setTimeout(resolve, 300))
      first.release()
      const [ra, rb] = await Promise.all([a, b])
      assert.deepEqual([ra.statusCode, rb.statusCode].sort(), [201, 409], `${ra.body} ${rb.body}`)
      const row = docRow(id)
      const object = s3.objects.get(row.s3_key)
      assert.ok(object, 'объект записанного файла на месте')
      assert.equal(sha(object.buf), row.sha256, 'в хранилище — те же байты, что в строке')
      assert.equal(object.etag, row.content_etag)
    })

    it('одновременные загрузки одного ID с разными именами: один 201, другой 409, лишний объект удалён', async () => {
      const id = newFileId()
      const results = await Promise.all([upload(S.R1, id, { name: 'first.txt' }), upload(S.R1, id, { name: 'second.txt' })])
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409])
      const mine = [...s3.objects.keys()].filter((k) => k.includes(id))
      assert.deepEqual(mine, [docRow(id).s3_key])
    })

    it('имя: нет заголовка, пустое, с / \\ и управляющими знаками, не UTF-8, точки, длиннее 255 — 400 без записи; 255 знаков — 201', async () => {
      const count = docCount()
      for (const rawName of [null, '', '%20%20', 'a%2Fb', 'a%5Cb', 'a%3Ab', 'a%2Ab', 'a%3Fb', 'a%22b', 'a%3Cb', 'a%3Eb', 'a%7Cb', 'a%00b', 'a%0Ab', 'a%09b', 'a%7Fb',
        '%FF', '%C3', '%ED%A0%80', '%', '%zz', '..', '.', encodeURIComponent('я'.repeat(256))]) {
        const body = assertError(await upload(S.R1, newFileId(), { rawName }), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /X-File-Name/, String(rawName))
      }
      assert.equal(docCount(), count)
      assert.deepEqual(s3.calls, [])
      assert.equal((await upload(S.R1, newFileId(), { name: 'я'.repeat(255) })).statusCode, 201)
    })

    it('ключ, ID и имя проверяются до тела: ответ приходит, пока тело не отправлено', async () => {
      const server = await listening()
      try {
        for (const [requestId, fileId, opts, status, code] of [
          [S.R1, newFileId(), { key: null }, 401, 'OSP_API_KEY_MISSING'],
          [S.R1, newFileId(), { key: K.rates }, 403, 'OSP_API_KEY_SCOPE'],
          ['abc', newFileId(), {}, 400, 'OSP_BAD_REQUEST'],
          [S.R1, 'abc', {}, 400, 'OSP_BAD_REQUEST'],
          [S.R1, newFileId(), { headers: { 'x-file-name': '%FF' } }, 400, 'OSP_BAD_REQUEST'],
          [S.R1, newFileId(), { headers: { 'x-file-name': 'a%2Fb' } }, 400, 'OSP_BAD_REQUEST'],
          [S.R1, newFileId(), { headers: { 'content-length': String(MAX_BYTES + 1) } }, 413, 'OSP_PAYLOAD_TOO_LARGE'],
        ]) {
          const { req, response } = openUpload(server, requestId, fileId, opts)
          const res = await response
          req.destroy()
          assert.equal(res.statusCode, status, res.body)
          assert.equal(JSON.parse(res.body).code, code)
        }
      } finally { await server.close() }
      assert.deepEqual(s3.calls, [])
    })

    it('размер: пустой файл — 400; ровно 25 МиБ — 201; больше — 413 и по Content-Length, и по телу без длины; записи нет', async () => {
      const count = docCount()
      assertError(await upload(S.R1, newFileId(), { bytes: Buffer.alloc(0) }), 400, 'OSP_BAD_REQUEST')
      assertError(await upload(S.R1, newFileId(), { headers: { 'content-length': String(MAX_BYTES + 1) } }), 413, 'OSP_PAYLOAD_TOO_LARGE')
      // Без Content-Length (chunked) предел держит разбор тела.
      const server = await listening()
      try {
        const res = await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port: server.server.address().port, path: fileUrl(S.R1, newFileId()), method: 'PUT', agent: false,
            headers: { ...withKey(K.ok), 'content-type': 'application/octet-stream', 'x-file-name': 'big.bin', 'transfer-encoding': 'chunked' } })
          req.on('response', (r) => { const parts = []; r.on('data', (c) => parts.push(c)); r.on('end', () => { req.destroy(); resolve({ statusCode: r.statusCode, body: Buffer.concat(parts).toString() }) }) })
          req.on('error', reject)
          req.write(Buffer.alloc(MAX_BYTES))
          req.write(Buffer.alloc(1024))
        })
        assert.equal(res.statusCode, 413, res.body)
        assert.equal(JSON.parse(res.body).code, 'OSP_PAYLOAD_TOO_LARGE')
      } finally { server.server.closeAllConnections(); await server.close() }
      assert.equal(docCount(), count)
      assert.deepEqual(s3.calls, [])
      const res = await upload(S.R1, newFileId(), { bytes: Buffer.alloc(MAX_BYTES, 7), name: 'ровно.bin' })
      assert.equal(res.statusCode, 201, res.body.slice(0, 300))
      assert.equal(res.json().file.size, MAX_BYTES)
      s3.objects.clear()
    })

    it('не больше 2 загрузок на ключ и 4 всего — 429 upload_limit с Retry-After; место освобождается; транзакция на время записи не держится', async () => {
      const server = await listening()
      const keys = [await issue('ПК загрузки 1'), await issue('ПК загрузки 2'), await issue('ПК загрузки 3')]
      const hold = gate()
      let puts = 0
      s3.hooks.put = async () => { puts += 1; await hold.promise }
      const running = []
      try {
        const start = (key) => running.push(upload(S.R1, newFileId(), { key, target: server }).then((r) => r))
        start(keys[0]); start(keys[0])
        await until(() => puts === 2, 'две записи объекта')
        const third = await upload(S.R1, newFileId(), { key: keys[0], target: server })
        assertError(third, 429, 'OSP_RATE_LIMIT')
        assert.ok(Number(third.headers['retry-after']) > 0)
        // Сообщения и чтение пока идут: загрузка не держит подключение базы и блокировку заявки.
        assert.equal((await say(S.R1, newId(), 'во время загрузки', { key: keys[0], target: server })).statusCode, 201)
        start(keys[1]); start(keys[1])
        await until(() => puts === 4, 'четыре записи объекта')
        assertError(await upload(S.R1, newFileId(), { key: keys[2], target: server }), 429, 'OSP_RATE_LIMIT')
        assert.equal(puts, 4)
        hold.release()
        assert.deepEqual((await Promise.all(running)).map((r) => r.statusCode), [201, 201, 201, 201])
        s3.hooks.put = null
        for (const key of [keys[0], keys[2], keys[0]]) assert.equal((await upload(S.R1, newFileId(), { key, target: server })).statusCode, 201)
        const logged = (await calls(keys[0], 6)).filter((r) => r.status === 429)
        assert.deepEqual(logged, [{ resource: FILE_RESOURCE, status: 429, rows: null, reason: 'upload_limit' }])
      } finally { hold.release(); await Promise.allSettled(running); await server.close() }
    })

    it('обрыв клиента посреди тела освобождает место', async () => {
      const server = await listening()
      const key = await issue('ПК с обрывом')
      const held = []
      try {
        let arrived = 0
        server.server.on('request', () => { arrived += 1 })
        held.push(openUpload(server, S.R1, newFileId(), { key }), openUpload(server, S.R1, newFileId(), { key }))
        for (const h of held) h.req.write('начало')
        await until(() => arrived === 2, 'два запроса дошли до сервера')
        // Проверка ключа в onRequest идёт в базу: пробовать можно, только когда обе загрузки заняли места (иначе проба отберёт место).
        await new Promise((resolve) => setTimeout(resolve, 500))
        assertError(await upload(S.R1, newFileId(), { key, target: server }), 429, 'OSP_RATE_LIMIT')
        for (const h of held) h.req.destroy()
        const ids = [newFileId(), newFileId()]
        await until(async () => (await upload(S.R1, ids[0], { key, target: server })).statusCode < 300, 'место освободилось')
        assert.equal((await upload(S.R1, ids[1], { key, target: server })).statusCode, 201)
      } finally { for (const h of held) h.req.destroy(); server.server.closeAllConnections(); await server.close() }
    })

    it('удалённая заявка — 409 OSP_REQUEST_DELETED, нет заявки — 404, архивная — 201; в хранилище ничего лишнего', async () => {
      const count = docCount()
      assertError(await upload(S.deleted, newFileId()), 409, 'OSP_REQUEST_DELETED')
      assertError(await upload('99999999-0000-4000-8000-000000000099', newFileId()), 404, 'OSP_NOT_FOUND')
      assert.equal(docCount(), count)
      assert.deepEqual(s3.calls, [])
      assert.equal((await upload(S.archived, newFileId())).statusCode, 201)
    })

    it('хранилище не приняло объект или не настроено — 503 с Retry-After, строки нет; повтор проходит', async () => {
      const key = await issue('ПК без хранилища')
      const id = newFileId()
      s3.hooks.put = () => { throw Object.assign(new Error('сеть'), { name: 'TimeoutError' }) }
      const res = await upload(S.R1, id, { key })
      assertError(res, 503, 'OSP_UNAVAILABLE')
      assert.equal(res.headers['retry-after'], RETRY)
      assert.equal(docRow(id), null)
      const bare = await makeApp({ storage: false })
      assertError(await upload(S.R1, id, { key, target: bare }), 503, 'OSP_UNAVAILABLE')
      assert.equal(docRow(id), null)
      s3.hooks.put = null
      assert.equal((await upload(S.R1, id, { key })).statusCode, 201)
      assert.deepEqual(asSet(await calls(key, 3)), asSet([
        { resource: FILE_RESOURCE, status: 503, reason: 'storage_unavailable' }, { resource: FILE_RESOURCE, status: 503, reason: 'storage_unavailable' },
        { resource: FILE_RESOURCE, status: 201, rows: 1, reason: '' }]))
    })

    it('отказ перед COMMIT, отзыв ключа или барьер после записи объекта — строки нет, объект удалён', async () => {
      const gone = async (res, status, code, id) => {
        assert.equal(res.statusCode, status, res.body)
        if (code) assert.equal(res.json().code, code)
        assert.equal(docRow(id), null)
        const [deleted] = s3.named('DeleteObjectCommand')
        assert.equal(deleted?.input.Key, s3.named('PutObjectCommand')[0].input.Key)
        assert.ok(!s3.objects.has(deleted.input.Key))
        s3.calls.length = 0
      }
      let id = newFileId()
      hooks.beforeCommit = () => { throw Object.assign(new Error('отказ базы'), { code: '57P01' }) }
      await gone(await upload(S.R1, id), 503, 'OSP_UNAVAILABLE', id)
      hooks.beforeCommit = () => { throw new TypeError('ошибка кода') }
      await gone(await upload(S.R1, id), 500, null, id)
      hooks.beforeCommit = null

      const key = await issue('ПК отзыв при загрузке')
      s3.hooks.put = () => db.sql(`UPDATE osp_private.api_keys SET revoked_at = now(), revoked_by_name = 'тест' WHERE id = '${key.key.id}'`)
      await gone(await upload(S.R1, id, { key }), 401, 'OSP_API_KEY_INVALID', id)

      const guarded = await makeApp({ barrier: true })
      s3.hooks.put = () => fs.writeFileSync(guarded.barrierFile, '')
      try { await gone(await upload(S.R1, id, { target: guarded }), 503, 'OSP_READONLY', id) } finally { fs.rmSync(guarded.barrierFile, { force: true }) }
      s3.hooks.put = null
      assert.equal((await upload(S.R1, id)).statusCode, 201)
    })

    it('GET, POST, PATCH, DELETE, HEAD и OPTIONS на адрес вложения не обслуживаются; выгрузка выключена — 503', async () => {
      const id = newFileId()
      for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const res = await app.inject({ method, url: fileUrl(S.R1, id), headers: withKey(K.ok), remoteAddress: nextIp() })
        assert.equal(res.statusCode, 404, method)
      }
      const off = await makeApp({ docReview: { enabled: false } })
      assertError(await upload(S.R1, id, { target: off }), 503, 'OSP_UNAVAILABLE')
      assert.equal(docRow(id), null)
    })
  })

  describe('сообщение с вложениями', () => {
    it('без текста и с текстом: fileIds в порядке клиента без повторов; повтор — 200; другой список — 409 OSP_MESSAGE_CONFLICT', async () => {
      const a = await draft()
      const b = await draft(S.R1, { name: 'b.txt' })
      const id = newId()
      const first = await put(S.R1, id, { fileIds: [b.toUpperCase(), a, b] })
      assert.equal(first.statusCode, 201, first.body)
      assert.equal(first.json().message.text, '')
      assert.deepEqual(first.json().message.fileIds, [b, a])
      assert.deepEqual(rowOf(id).attachments.map((x) => x.id), [b, a])
      for (const body of [{ fileIds: [b, a] }, { text: '  ', fileIds: [b, a, a] }]) {
        const res = await put(S.R1, id, body)
        assert.equal(res.statusCode, 200, res.body)
        assert.deepEqual(res.json(), { schema: 1, created: false, message: first.json().message })
      }
      const c = await draft()
      for (const body of [{ fileIds: [a, b] }, { fileIds: [b] }, { fileIds: [b, a, c] }, { text: 'x', fileIds: [b, a] }]) {
        assertError(await put(S.R1, id, body), 409, 'OSP_MESSAGE_CONFLICT')
      }
      assertError(await say(S.R1, id, 'x'), 409, 'OSP_MESSAGE_CONFLICT')
      const withText = await put(S.R1, newId(), { text: 'см. вложение', fileIds: [c] })
      assert.equal(withText.statusCode, 201, withText.body)
      assert.deepEqual([withText.json().message.text, withText.json().message.fileIds], ['см. вложение', [c]])
    })

    it('не свой черновик этой заявки — 409 OSP_FILE_UNAVAILABLE, сообщения нет и свой черновик остаётся свободным', async () => {
      const mine = await draft()
      const sent = await draft()
      assert.equal((await put(S.R1, newId(), { fileIds: [sent] })).statusCode, 201)
      const otherKey = await draft(S.R1, { key: K.atname })
      const otherRequest = await draft(S.R2)
      const employee = newFileId()
      db.seed.file({ owner: S.R1, id: employee, category: 'doc_check_chat', uploadedBy: db.seed.employee(), uploadedByName: 'ПК юриста ОСП, к. 305' })
      const staffName = newFileId()
      db.seed.file({ owner: S.R1, id: staffName, category: 'doc_check_chat', uploadedByName: 'Сотрудник ОСП' })
      const general = newFileId()
      db.seed.file({ owner: S.R1, id: general, category: 'general', uploadedByName: 'ПК юриста ОСП, к. 305' })
      const count = total()
      const id = newId()
      for (const bad of [newFileId(), sent, otherKey, otherRequest, employee, staffName, general]) {
        assertError(await put(S.R1, id, { fileIds: [bad] }), 409, 'OSP_FILE_UNAVAILABLE')
        assertError(await put(S.R1, id, { text: 'x', fileIds: [mine, bad] }), 409, 'OSP_FILE_UNAVAILABLE')
      }
      assert.equal(total(), count)
      assert.equal((await put(S.R1, id, { fileIds: [mine] })).statusCode, 201)
    })

    it('один черновик в двух одновременных сообщениях: один 201, другой 409 OSP_FILE_UNAVAILABLE', async () => {
      const file = await draft()
      const results = await Promise.all([put(S.R1, newId(), { fileIds: [file] }), put(S.R1, newId(), { fileIds: [file] })])
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409], results.map((r) => r.body).join(' '))
      assert.equal(results.find((r) => r.statusCode === 409).json().code, 'OSP_FILE_UNAVAILABLE')
    })

    it('20 вложений — 201; 21 — 400', async () => {
      const ids = Array.from({ length: 21 }, newFileId)
      for (const id of ids) assert.equal((await upload(S.R1, id)).statusCode, 201)
      assertError(await put(S.R1, newId(), { fileIds: ids }), 400, 'OSP_BAD_REQUEST')
      const res = await put(S.R1, newId(), { fileIds: ids.slice(0, 20) })
      assert.equal(res.statusCode, 201, res.body)
      assert.equal(res.json().message.fileIds.length, 20)
    })

    it('отправленный файл — в files[] и messages[].fileIds, меняет corpusHash и выдаётся GET /files/:id; подмена объекта — 409 OSP_FILE_CHANGED', async () => {
      const bytes = Buffer.from('%PDF-1.7 замечания')
      const fileId = newFileId()
      const uploaded = await upload(S.R1, fileId, { bytes, name: 'Замечания.pdf', type: 'application/pdf' })
      const before = await pack(S.R1)
      assert.ok(!before.files.some((f) => f.id === fileId))
      assertError(await get(`/files/${fileId}`), 404, 'OSP_NOT_FOUND')

      const id = newId()
      const sent = await put(S.R1, id, { fileIds: [fileId] })
      assert.equal(sent.statusCode, 201, sent.body)
      const after_ = await pack(S.R1)
      assert.deepEqual(after_.messages.find((m) => m.id === id), sent.json().message)
      assert.deepEqual(after_.files.find((f) => f.id === fileId), uploaded.json().file)
      assert.equal(after_.files.length, before.files.length + 1)
      assert.notEqual(after_.corpusHash, before.corpusHash)
      assert.notEqual(after_.hash, before.hash)

      const res = await get(`/files/${fileId}`)
      assert.equal(res.statusCode, 200, res.body)
      assert.ok(res.rawPayload.equals(bytes))
      assert.equal(res.headers['content-type'], 'application/pdf')
      assert.equal(res.headers.etag, docRow(fileId).content_etag)
      s3.objects.set(docRow(fileId).s3_key, { buf: Buffer.from('подмена'), etag: md5(Buffer.from('подмена')) })
      assertError(await get(`/files/${fileId}`), 409, 'OSP_FILE_CHANGED')
    })
  })

  describe('чей черновик: по ID ключа, а не по названию', () => {
    it('ключ с тем же названием чужой черновик не приложит и чужую загрузку не повторит — 409; переименованный ключ свои черновики прикладывает', async () => {
      const twin = await issue(K.ok.key.name)
      const mine = await draft(S.R1, { name: 'общий.txt', bytes: Buffer.from('один и тот же') })
      assertError(await put(S.R1, newId(), { fileIds: [mine] }, { key: twin }), 409, 'OSP_FILE_UNAVAILABLE')
      assertError(await upload(S.R1, mine, { name: 'общий.txt', bytes: Buffer.from('один и тот же'), key: twin }), 409, 'OSP_FILE_CONFLICT')
      const renamed = await issue('ПК до переименования')
      const kept = await draft(S.R1, { key: renamed, name: 'свой.txt' })
      await app.apiKeys.update(renamed.key.id, { name: 'ПК после переименования' }, actor)
      const res = await put(S.R1, newId(), { text: 'после переименования', fileIds: [kept] }, { key: renamed })
      assert.equal(res.statusCode, 201, res.body)
      assert.deepEqual(res.json().message.fileIds, [kept])
      assert.equal(res.json().message.author.name, 'ПК после переименования')
    })

    it('имя файла: незакодированная кириллица в X-File-Name — 400 (иначе сохранилась бы искажённой); тип тела не разобрать — 415 с текстом про тип файла', async () => {
      assertError(await upload(S.R1, newFileId(), { rawName: 'Отчёт.pdf' }), 400, 'OSP_BAD_REQUEST')
      const res = await upload(S.R1, newFileId(), { type: 'не тип' })
      const body = assertError(res, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
      assert.match(body.error, /тип файла/)
    })
  })

  describe('вложения: журнал вызовов', () => {
    it('doc_review:file_put: 201, 200, 400, 404, оба 409, 413; сообщение с чужим файлом — file_unavailable', async () => {
      const key = await issue('ПК журнал вложений')
      const id = newFileId()
      await upload(S.R1, id, { key })
      await upload(S.R1, id, { key })
      await upload(S.R1, newFileId(), { key, rawName: '' })
      await upload(S.R1, newFileId(), { key, bytes: Buffer.alloc(0) })
      await upload('99999999-0000-4000-8000-000000000099', newFileId(), { key })
      await upload(S.R1, id, { key, name: 'другое.txt' })
      await upload(S.deleted, newFileId(), { key })
      await upload(S.R1, newFileId(), { key, headers: { 'content-length': String(MAX_BYTES + 1) } })
      await put(S.R1, newId(), { fileIds: [newFileId()] }, { key })
      const row = (status, rows, reason, resource = FILE_RESOURCE) => ({ resource, status, rows, reason })
      assert.deepEqual(asSet(await calls(key, 9)), asSet([
        row(201, 1, ''), row(200, 1, ''), row(400, null, 'bad_param'), row(400, null, 'bad_param'), row(404, 0, 'not_found'),
        row(409, null, 'file_conflict'), row(409, null, 'request_deleted'), row(413, null, 'bad_param'), row(409, null, 'file_unavailable', RESOURCE),
      ]))
    })
  })
})
