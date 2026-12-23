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
//   • журнал вызовов ключа: doc_review:message_put с кодом ответа, rows и причинами.
// Нужны зависимости сервера и PostgreSQL 17 (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'

const BASE = '/api/doc-review/v1'
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const RETRY = '60'
const TABLE = 'public.doc_check_request_comments'
const RESOURCE = 'doc_review:message_put'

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
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  const fid = (n) => db.uuid('fil', n)
  let ipSeq = 0
  const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`
  let msgSeq = 0
  const newId = () => `e0e0e0e0-0000-4000-8000-${String(++msgSeq).padStart(12, '0')}`

  // Приложение на общей базе. barrier — со шлюзом данных и файлом-переключателем барьера записи (config.dbGateway.readOnlyFile).
  async function makeApp({ docReview = { enabled: true }, limits = {}, barrier = false } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        ...(barrier ? { dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile } } : {}),
        ...(docReview === null ? {} : { docReview }),
      },
      deps: {
        ...defaultDeps,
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

  beforeEach(() => { hooks.afterKeyCheck = null; hooks.beforeCommit = null })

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
        { text: 'x', fileIds: [] }, ['x'], 'x']) {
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
})
