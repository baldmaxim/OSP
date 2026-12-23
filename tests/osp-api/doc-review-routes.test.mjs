// API выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», разделы 3 и 4): методы me, index, requests/:id, contracts/:id и проверка
// ключа (server/osp-api/src/lib/docReviewGuard.js, routes/docReview.js) на настоящем приложении (buildApp) и настоящем PostgreSQL:
// тестовая база выгрузки (tests/osp-api/lib/doc-review-db.mjs: настоящие миграции заявок и реестра) плюс таблицы ключей из
// настоящих миграций 20261111, 20270320 и 20270327. Проверяем обещанное:
//   • доступ (ТЗ, п. 4.8): нет ключа, ключ только в ?key=, неверный, отозван, удалён из списка, истёк, ключ расценок, ключ EstiMat,
//     ключ из настроек сервера → коды и тексты; предел неверных ключей по адресу и предел запросов на ключ → 429 с Retry-After;
//     выгрузка выключена, база недоступна, ошибка базы при сборке → 503 OSP_UNAVAILABLE с Retry-After;
//   • только чтение данных: POST, PUT, PATCH, DELETE, OPTIONS и HEAD на каждый путь пакетов — не 2xx и ничего не пишут в базу; у путей
//     журнала обработки (п. 4.10) обслуживаются только PUT …/processing/{corpusHash} и GET журнала и сводки, прочие методы — не 2xx
//     (сами методы журнала — tests/osp-api/doc-review-processing.test.mjs; здесь таблицы журнала нет — они отвечают 503); у путей
//     сообщения в обсуждение и черновика вложения — только PUT (сами методы — tests/osp-api/doc-review-messages.test.mjs);
//   • me — по ТЗ, п. 4.1; index — по ТЗ, п. 4.2: ETag равен хешу тела, два запроса дают один ETag, If-None-Match (точный, слабый,
//     список, «*») → 304 без тела, после изменения заявки (и сброса кеша хешей) — новый ETag, перестановка на доске его не меняет;
//   • хеш каждого элемента индекса равен hash пакета и stateHash, пересчитанному по тексту ответа; ID не UUID — 400; нет заявки,
//     записи или она вне охвата — 404 с одним и тем же ответом;
//   • журнал вызовов: строки doc_review:* с кодом, числом элементов, причиной и адресом; ни ключа, ни адреса с параметрами нет ни
//     в журнале ключа, ни в журнале службы;
//   • отметки о прочтении (doc_check_talk_*) и данные заявок не тронуты: код выгрузки не обращается к ним, таблицы после обхода
//     всех методов прежние.
// Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { stateHash, etagOf } from '../../server/osp-api/src/lib/docReviewHash.js'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { REFUSALS } from '../../server/osp-api/src/lib/apiKeys.js'

const BASE = '/api/doc-review/v1'
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const RETRY = '60'

describe('API выгрузки заявок ДП/ДС: ключ, me, index, requests, contracts на настоящей базе', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let buildApp
  let defaultDeps
  let app
  const apps = []
  const logs = []
  const clock = { t: Date.parse('2026-12-14T06:00:00Z') }
  const S = {}
  const K = {}
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  const fid = (n) => db.uuid('fil', n)
  const mid = (n) => db.uuid('msg', n)
  const hid = (n) => db.uuid('his', n)

  // Приложение на общей базе: ключи и данные общие, пределы и настройки — свои.
  async function makeApp({ docReview = { enabled: true }, limits = {}, dbUrl = db.url, ratesApiKeys = [], docReviewData = { now: () => clock.t } } = {}) {
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys,
        db: { url: dbUrl, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0,
        ...(docReview === null ? {} : { docReview }),
      },
      deps: { ...defaultDeps, docReview: docReviewData },
      limits: { ...DEFAULT_LIMITS, ...limits },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    apps.push(instance)
    return instance
  }

  const get = (url, headers = {}, { target = app, remoteAddress } = {}) =>
    target.inject({ method: 'GET', url: `${BASE}${url}`, headers, ...(remoteAddress ? { remoteAddress } : {}) })
  const withKey = (key) => ({ 'x-api-key': key.secret })
  const fresh = () => app.docReviewData.clearCache()

  // Журнал вызовов ключа из базы (после ответа запись идёт отдельно): ждём нужное число строк.
  async function calls(key, n = null) {
    for (let i = 0; i < 100; i++) {
      await app.apiKeys.idle()
      const rows = db.sql(`SELECT resource, status, coalesce(row_count::text, ''), coalesce(reason, ''), coalesce(ip, '')
        FROM osp_private.api_key_calls WHERE key_id = '${key.key.id}' ORDER BY id`).split('\n').filter(Boolean)
        .map((line) => { const [resource, status, count, reason, ip] = line.split('|'); return { resource, status: Number(status), rows: count === '' ? null : Number(count), reason, ip } })
      if (n === null || rows.length >= n) return rows
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('в журнале вызовов не появились ожидаемые строки')
  }
  // Записи журнала идут после ответа: ждём все приложения теста, затем считаем строки.
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    await Promise.all(apps.map((instance) => instance.apiKeys.idle()))
  }
  const journalTotal = async () => { await settle(); return Number(db.sql('SELECT count(*) FROM osp_private.api_key_calls')) }

  // Отпечаток содержимого таблиц портала: после обхода всех методов он не должен измениться.
  const TABLES = ['doc_check_requests', 'doc_check_request_steps', 'doc_check_request_comments', 'doc_check_request_audit_log', 'doc_check_talk_reads',
    'contracts', 'contract_counterparties', 'contract_appendices', 's3_documents', 'objects', 'counterparties', 'user_roles']
  const digest = () => db.sql(TABLES.map((t) => `SELECT '${t}', count(*), md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.${t} x`).join('\nUNION ALL\n'))

  // Тело ошибки по ТЗ, п. 4.8: текст по-русски и код.
  function assertError(res, status, code) {
    assert.equal(res.statusCode, status, res.body)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/, 'текст ошибки по-русски')
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    return body
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    db = await startDocReviewDb()
    // Таблицы ключей — настоящие миграции в порядке номеров: ключи расценок, ключ EstiMat, ключ выгрузки.
    for (const file of ['20261111_api_keys.sql', '20270320_estimat_api_key_scope.sql', '20270327_api_keys_doc_review.sql']) {
      db.sql(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', file), 'utf8'))
    }
    const seed = db.seed

    S.obj = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    S.tender = seed.tender()
    S.lawyer = seed.employee({ role: 'lawyer', fullName: 'Юрист Первый', email: 'lawyer1@example.invalid' })
    // R1 — ДС в работе: файлы (в том числе вложение сообщения и черновик обсуждения), сообщение, история.
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', priority: 'high', object: S.obj,
      counterparty: S.cp, assignees: [S.lawyer], docNumber: '3', docDate: '2026-12-10', color: 'blue', sortOrder: 7, notes: 'Примечание' })
    seed.file({ owner: S.R1, id: fid(0x101), name: 'ДС № 3.docx', category: 'general', sha256: 'a'.repeat(64) })
    seed.file({ owner: S.R1, id: fid(0x103), name: 'Скриншот.png', category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T07:59:00Z' })
    seed.file({ owner: S.R1, id: fid(0x104), name: 'черновик.png', category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T08:30:00Z' })
    seed.message({ request: S.R1, id: mid(0x201), at: '2026-12-11T08:00:00.000Z', authorId: S.lawyer, authorName: 'Юрист Первый', body: 'Замечания во вложении', files: [fid(0x103)] })
    seed.history({ request: S.R1, id: hid(0x300), at: '2026-12-11T07:40:10.250Z' })
    // R2 — ДП, удалённая и в архиве: входит в охват и в индекс; R3 — старая заявка без связей.
    S.R2 = seed.request({ id: 'a2a2a2a2-0000-4000-8000-0000000010a2', number: 1052, type: 'dp', status: 'done', createdAt: '2026-11-01T00:00:00Z',
      archivedAt: '2026-12-11T00:00:00Z', deletedAt: '2026-12-12T00:00:00Z' })
    S.R3 = seed.request({ id: 'b3b3b3b3-0000-4000-8000-0000000010b3', number: 1050, type: 'dp_conclusion', status: 'new', createdAt: '2026-10-01T00:00:00Z' })
    // Записи реестра: семья основного договора P1 (ДС D1 создан из заявки R1) — в охвате; Q1 без связи с заявками — вне.
    S.P1 = seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', date: '2026-06-01', subject: 'Основной договор', object: S.obj, counterparties: [S.cp] })
    S.D1 = seed.contract({ id: '00000001-0000-4000-8000-0000000000d1', type: 'ds_extra', number: '3', date: '2026-12-10', subject: 'Устройство навесного фасада',
      object: S.obj, counterparties: [S.cp], parent: S.P1, request: S.R1 })
    S.Q1 = seed.contract({ id: '33333333-0000-4000-8000-0000000000c1', type: 'dp', number: '99-26', object: S.obj })
    seed.appendix({ contract: S.D1, id: db.uuid('app', 0x10), sortOrder: 1, name: 'ПСДЦ' })
    seed.file({ owner: S.D1, ownerType: 'contract', id: fid(0x404), name: 'ДС 3.docx', category: 'general' })
    seed.file({ owner: S.Q1, ownerType: 'contract', id: fid(0x4f1), name: 'Чужой договор.docx', category: 'general' })
    S.tenderFile = fid(0x4f2)
    seed.file({ owner: S.tender, ownerType: 'tender', id: S.tenderFile, name: 'Файл тендера.xlsx', category: 'general' })
    // Отметка о прочтении сотрудника: выгрузка её не читает и не меняет.
    db.sql(`INSERT INTO public.doc_check_talk_reads (user_id, since, seen) VALUES ('${S.lawyer}', '2026-12-01T00:00:00Z', '{"${S.R1}": 1765440000000}'::jsonb)`)

    // Основное приложение: выгрузка включена, кеш индекса — по управляемым часам. Ключи — настоящие, через хранилище ключей.
    app = await makeApp({ ratesApiKeys: ['rk-env-synthetic-key'] })
    await app.apiKeys.syncEnv()
    const issue = (name, scopes, extra = {}) => app.apiKeys.issue({ actor, name, scopes, ...extra })
    K.ok = await issue('ПК юриста ОСП, к. 305', ['doc_review'])
    K.dated = await issue('ПК со сроком', ['doc_review'], { expiresOn: '2099-12-31' })
    K.revoked = await issue('ПК отозванный', ['doc_review'])
    await app.apiKeys.revoke(K.revoked.key.id, actor, 'тест')
    K.deleted = await issue('ПК удалённый', ['doc_review'])
    await app.apiKeys.remove(K.deleted.key.id, actor)
    K.expired = await issue('ПК просроченный', ['doc_review'], { expiresOn: '2020-01-01' })
    K.rates = await issue('Ключ расценок', ['kp'])
    K.estimat = await issue('Ключ EstiMat', ['estimat'])
    K.stub = await issue('ПК для подмены хранилища', ['doc_review'])
    K.limited = await issue('ПК с малым пределом', ['doc_review'])
    K.other = await issue('Другой ПК', ['doc_review'])
  })

  after(async () => {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db?.stop()
  })

  describe('доступ: проверка ключа (ТЗ, п. 3 и 4.8)', () => {
    const ALL = ['/me', '/index', `/requests/${'f1f1f1f1-0000-4000-8000-0000000010f1'}`, `/contracts/${'00000001-0000-4000-8000-0000000000d1'}`]

    it('ключа нет — 401 OSP_API_KEY_MISSING на каждом методе; данных нет', async () => {
      for (const url of ALL) {
        const res = await get(url, {}, { remoteAddress: '203.0.113.10' })
        const body = assertError(res, 401, 'OSP_API_KEY_MISSING')
        assert.match(body.error, /X-API-Key/)
        assert.equal(res.headers['cache-control'], 'no-store')
        assert.equal(res.headers['retry-after'], undefined)
      }
    })

    it('ключ только в параметре адреса (?key=) не принимается: 401 OSP_API_KEY_MISSING, в журнал ключ не попадает', async () => {
      const before = await journalTotal()
      for (const url of ALL) {
        for (const query of [`?key=${K.ok.secret}`, `?API_KEY=${K.ok.secret}&x-api-key=${K.ok.secret}`]) {
          assertError(await get(`${url}${query}`, {}, { remoteAddress: '203.0.113.11' }), 401, 'OSP_API_KEY_MISSING')
        }
      }
      assert.equal(await journalTotal(), before, 'отказ без ключа в заголовке ничего не пишет в журнал')
    })

    it('ключ в заголовке и посторонний ?key= в адресе: решает заголовок, параметр не читается', async () => {
      const res = await get('/me?key=osp_garbage', withKey(K.ok), { remoteAddress: '203.0.113.12' })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().key.id, K.ok.key.id)
    })

    it('неверный ключ — 401 OSP_API_KEY_INVALID; каждый такой запрос расходует предел неверных ключей адреса', async () => {
      const res = await get('/me', { 'x-api-key': 'osp_wrong-key-for-the-test' }, { remoteAddress: '203.0.113.13' })
      assertError(res, 401, 'OSP_API_KEY_INVALID')
      for (const url of ALL.slice(1)) assertError(await get(url, { 'x-api-key': 'osp_wrong' }, { remoteAddress: '203.0.113.13' }), 401, 'OSP_API_KEY_INVALID')
    })

    it('ключ отозван, удалён из списка или истёк — 401 с кодом и текстом хранилища ключей, обращение пишется в журнал причиной', async () => {
      const cases = [
        [K.revoked, 'OSP_API_KEY_REVOKED', REFUSALS.revoked, 'revoked'],
        [K.deleted, 'OSP_API_KEY_REVOKED', REFUSALS.revoked, 'revoked'],
        [K.expired, 'OSP_API_KEY_EXPIRED', REFUSALS.expired, 'expired'],
      ]
      for (const [key, code, text, reason] of cases) {
        for (const url of ALL) {
          const body = assertError(await get(url, withKey(key), { remoteAddress: '203.0.113.14' }), 401, code)
          assert.equal(body.error, text)
        }
        const rows = await calls(key, ALL.length)
        assert.equal(rows.length, ALL.length)
        for (const row of rows) assert.equal(row.reason, reason)
        assert.deepEqual(rows.map((r) => r.status), ALL.map(() => 401))
      }
    })

    it('ключ другого вида — расценок, EstiMat, из настроек сервера — 403 OSP_API_KEY_SCOPE; данных нет', async () => {
      const env = { secret: 'rk-env-synthetic-key' }
      for (const [name, key] of [['расценок', K.rates], ['EstiMat', K.estimat], ['из настроек сервера', env]]) {
        for (const url of ALL) {
          const body = assertError(await get(url, withKey(key), { remoteAddress: '203.0.113.15' }), 403, 'OSP_API_KEY_SCOPE')
          assert.match(body.error, /doc_review/, `ключ ${name}: текст называет нужный раздел`)
          assert.ok(!('schema' in body) && !('requests' in body) && !('hash' in body))
        }
      }
      const rows = await calls(K.rates, ALL.length)
      for (const row of rows) { assert.equal(row.status, 403); assert.equal(row.reason, 'forbidden_resource') }
      // Наоборот: ключ выгрузки не открывает API расценок и EstiMat.
      const rates = await app.inject({ method: 'GET', url: '/api/rates/health', headers: withKey(K.ok), remoteAddress: '203.0.113.16' })
      assert.equal(rates.statusCode, 403)
    })

    it('ключ из настроек сервера, убранный из них, тоже не ключ выгрузки: 403 (разделов у него нет), а не доступ', async () => {
      const second = await makeApp({ ratesApiKeys: [] })
      await second.apiKeys.syncEnv()
      const res = await get('/me', { 'x-api-key': 'rk-env-synthetic-key' }, { target: second, remoteAddress: '203.0.113.17' })
      assertError(res, 403, 'OSP_API_KEY_SCOPE')
    })

    it('причина «ключ отключён на сервере» хранилища сопоставляется с 401 OSP_API_KEY_REMOVED', async () => {
      const original = app.apiKeys.resolveDocReview
      app.apiKeys.resolveDocReview = async () => ({ ok: false, key: { id: K.stub.key.id, limitKey: K.stub.key.id, name: 'x' }, reason: 'removed' })
      try {
        const body = assertError(await get('/me', { 'x-api-key': 'osp_stub' }, { remoteAddress: '203.0.113.18' }), 401, 'OSP_API_KEY_REMOVED')
        assert.equal(body.error, REFUSALS.removed)
      } finally { app.apiKeys.resolveDocReview = original }
      assert.equal((await calls(K.stub, 1))[0].reason, 'removed')
    })

    it('отзыв действует сразу: ключ, выданный и отозванный на лету, перестаёт работать со следующего запроса', async () => {
      const key = await app.apiKeys.issue({ actor, name: 'ПК на замену', scopes: ['doc_review'] })
      assert.equal((await get('/me', withKey(key), { remoteAddress: '203.0.113.19' })).statusCode, 200)
      await app.apiKeys.revoke(key.key.id, actor, 'замена')
      assertError(await get('/index', withKey(key), { remoteAddress: '203.0.113.19' }), 401, 'OSP_API_KEY_REVOKED')
    })

    it('предел неверных ключей по адресу: исчерпан — даже верный ключ с этого адреса получает 429 с Retry-After, другой адрес работает', async () => {
      const limited = await makeApp({ limits: { authFailPerIp: { max: 3, windowMs: 60_000 } } })
      const wrong = { 'x-api-key': 'osp_wrong_key' }
      for (let i = 0; i < 3; i++) assertError(await get('/me', wrong, { target: limited, remoteAddress: '198.51.100.7' }), 401, 'OSP_API_KEY_INVALID')
      const blocked = await get('/me', withKey(K.ok), { target: limited, remoteAddress: '198.51.100.7' })
      assertError(blocked, 429, 'OSP_RATE_LIMIT')
      assert.equal(blocked.headers['retry-after'], RETRY)
      assert.equal((await get('/me', withKey(K.ok), { target: limited, remoteAddress: '198.51.100.8' })).statusCode, 200)
      // Запрос без ключа и успешные запросы предел неверных ключей не тратят.
      for (let i = 0; i < 6; i++) assert.equal((await get('/me', withKey(K.ok), { target: limited, remoteAddress: '198.51.100.9' })).statusCode, 200)
      assertError(await get('/me', {}, { target: limited, remoteAddress: '198.51.100.9' }), 401, 'OSP_API_KEY_MISSING')
    })

    it('предел запросов на ключ: после исчерпания — 429 OSP_RATE_LIMIT с Retry-After, журнал помечает причину, другой ключ не затронут', async () => {
      const limited = await makeApp({ limits: { docReviewPerKey: { max: 3, windowMs: 60_000 } } })
      for (let i = 0; i < 3; i++) assert.equal((await get('/me', withKey(K.limited), { target: limited, remoteAddress: '198.51.100.20' })).statusCode, 200)
      const res = await get('/index', withKey(K.limited), { target: limited, remoteAddress: '198.51.100.20' })
      assertError(res, 429, 'OSP_RATE_LIMIT')
      assert.equal(res.headers['retry-after'], RETRY)
      assert.equal((await get('/me', withKey(K.other), { target: limited, remoteAddress: '198.51.100.20' })).statusCode, 200, 'предел — на ключ, а не на адрес')
      const rows = await calls(K.limited, 4)
      assert.deepEqual(rows.map((r) => [r.resource, r.status, r.reason]), [
        ['doc_review:me', 200, ''], ['doc_review:me', 200, ''], ['doc_review:me', 200, ''], ['doc_review:index', 429, 'rate_limit'],
      ])
    })

    it('предел запросов по умолчанию — 300 в минуту на ключ, скачиваний — 4 одновременно (ТЗ, п. 4.8)', () => {
      assert.deepEqual(DEFAULT_LIMITS.docReviewPerKey, { max: 300, windowMs: 60_000 })
      assert.equal(DEFAULT_LIMITS.docReviewDownloadsPerKey, 4)
    })
  })

  describe('выгрузка выключена и база недоступна: 503 OSP_UNAVAILABLE с Retry-After', () => {
    it('OSP_DOC_REVIEW не включён: все методы — 503 с текстом, ключ не читается и в журнал не пишется', async () => {
      const before = await journalTotal()
      for (const docReview of [{ enabled: false }, null]) {
        const off = await makeApp({ docReview })
        for (const url of ['/me', '/index', `/requests/${S.R1}`, `/contracts/${S.D1}`]) {
          for (const headers of [{}, withKey(K.ok), { 'x-api-key': 'osp_wrong' }]) {
            const res = await get(url, headers, { target: off, remoteAddress: '203.0.113.30' })
            const body = assertError(res, 503, 'OSP_UNAVAILABLE')
            assert.equal(body.error, 'Выгрузка заявок выключена на сервере')
            assert.equal(res.headers['retry-after'], RETRY)
          }
        }
      }
      assert.equal(await journalTotal(), before)
    })

    it('база недоступна (ключ проверить нельзя): 503 OSP_UNAVAILABLE с Retry-After, а не «неверный ключ»', async () => {
      const down = await makeApp({ dbUrl: `postgres://osp_owner@127.0.0.1:1/psdc_test` })
      for (const url of ['/me', '/index']) {
        const res = await get(url, withKey(K.ok), { target: down, remoteAddress: '203.0.113.31' })
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], RETRY)
      }
    })

    it('ошибка базы при сборке индекса или пакета: 503 OSP_UNAVAILABLE с Retry-After; не связанная с базой ошибка — не 2xx', async () => {
      const data = app.docReviewData
      const original = { index: data.index, requestPackage: data.requestPackage, contractPackage: data.contractPackage }
      try {
        const down = () => Promise.reject(Object.assign(new Error('connection terminated'), { code: '57P01' }))
        const noTable = () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' }))
        data.index = down
        data.requestPackage = noTable
        data.contractPackage = () => Promise.reject(Object.assign(new Error('timeout'), { code: 'OSP_DB_DEADLINE' }))
        for (const url of ['/index', `/requests/${S.R1}`, `/contracts/${S.D1}`]) {
          const res = await get(url, withKey(K.ok), { remoteAddress: '203.0.113.32' })
          assertError(res, 503, 'OSP_UNAVAILABLE')
          assert.equal(res.headers['retry-after'], RETRY)
        }
        data.index = () => Promise.reject(new TypeError('ошибка кода'))
        assert.equal((await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.32' })).statusCode, 500)
      } finally { Object.assign(data, original) }
    })

    // ТЗ, п. 4.2: больше 20 000 элементов — способ выдачи пересматривается; индекс собирается в памяти службы целиком, поэтому сверх
    // предела (OSP_DOC_REVIEW_MAX_ITEMS) он не собирается: клиент получает 503 с Retry-After, администратор — строку в журнале службы.
    it('индекс больше предела (маленький предел): 503 OSP_UNAVAILABLE с Retry-After, в журнале службы — число элементов и предел; пакеты и me работают', async () => {
      const count = (await app.docReviewData.index()).body
      const items = count.requests.length + count.contracts.length
      const small = await makeApp({ docReviewData: { now: () => clock.t, maxItems: 3 } })
      const from = logs.length
      const res = await get('/index', withKey(K.ok), { target: small, remoteAddress: '203.0.113.35' })
      assertError(res, 503, 'OSP_UNAVAILABLE')
      assert.equal(res.headers['retry-after'], RETRY)
      assert.equal(res.headers.etag, undefined, 'тела и ETag нет')
      assert.equal((await get('/me', withKey(K.ok), { target: small, remoteAddress: '203.0.113.35' })).statusCode, 200)
      assert.equal((await get(`/requests/${S.R1}`, withKey(K.ok), { target: small, remoteAddress: '203.0.113.35' })).statusCode, 200)
      await settle()
      const lines = logs.slice(from).flatMap((chunk) => String(chunk).split('\n')).filter(Boolean).map((line) => JSON.parse(line))
      const error = lines.find((l) => l.msg === 'doc-review data')
      assert.ok(error, 'ошибка сборки записана в журнал службы')
      assert.equal(error.level, 50)
      assert.deepEqual([error.code, error.count, error.limit], ['OSP_DOC_REVIEW_TOO_LARGE', items, 3])
      assert.ok(items > 3)
      // Предел задаётся настройкой службы: OSP_DOC_REVIEW_MAX_ITEMS → config.docReview.maxIndexItems.
      const byConfig = await makeApp({ docReview: { enabled: true, maxIndexItems: 3 }, docReviewData: { now: () => clock.t } })
      assertError(await get('/index', withKey(K.ok), { target: byConfig, remoteAddress: '203.0.113.35' }), 503, 'OSP_UNAVAILABLE')
      const roomy = await makeApp({ docReview: { enabled: true, maxIndexItems: items }, docReviewData: { now: () => clock.t } })
      assert.equal((await get('/index', withKey(K.ok), { target: roomy, remoteAddress: '203.0.113.35' })).statusCode, 200)
    })

    // Временные отказы базы — повторяемые: 57014 (statement_timeout), 55P03 (lock_timeout: бывает во время migrate), 40001 и 40P01
    // (откат из-за гонки), 25P03 (простой в транзакции). Клиент должен подождать и повторить (ТЗ, п. 4.8), а не считать это сбоем кода.
    it('временные отказы базы при сборке (57014, 55P03, 40001, 40P01, 25P03; в том числе в cause) — 503 OSP_UNAVAILABLE с Retry-After, а не 500', async () => {
      const data = app.docReviewData
      const original = { index: data.index, requestPackage: data.requestPackage, contractPackage: data.contractPackage }
      const messages = {
        57014: 'canceling statement due to statement timeout', '55P03': 'canceling statement due to lock timeout',
        40001: 'could not serialize access', '40P01': 'deadlock detected', '25P03': 'terminating connection due to idle-in-transaction timeout',
      }
      try {
        for (const [code, message] of Object.entries(messages)) {
          for (const wrap of [(e) => e, (e) => Object.assign(new Error('сборка пакета не удалась'), { cause: e })]) {
            const fail = () => Promise.reject(wrap(Object.assign(new Error(message), { code })))
            data.index = fail
            data.requestPackage = fail
            data.contractPackage = fail
            for (const url of ['/index', `/requests/${S.R1}`, `/contracts/${S.D1}`]) {
              const res = await get(url, withKey(K.ok), { remoteAddress: '203.0.113.33' })
              assertError(res, 503, 'OSP_UNAVAILABLE')
              assert.equal(res.headers['retry-after'], RETRY, `${code} ${url}`)
              assert.equal(res.json().error, 'Сервис временно недоступен, повторите через минуту')
            }
          }
        }
        // Ошибки данных (нарушение ограничения), не временные, остаются ошибкой службы: повтор ничего не изменит.
        data.index = () => Promise.reject(Object.assign(new Error('duplicate key'), { code: '23505' }))
        assert.equal((await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.33' })).statusCode, 500)
      } finally { Object.assign(data, original) }
    })
  })

  describe('только чтение данных: GET; остальные методы и HEAD не обслуживаются и ничего не пишут', () => {
    it('у путей журнала обработки — только PUT …/processing/{corpusHash} и GET журнала и сводки, у сообщения и вложения — только PUT; прочие методы не 2xx и в журнал ключа не пишутся', async () => {
      const hash = 'c'.repeat(64)
      const messageUrl = `/requests/${S.R1}/messages/e0e0e0e0-0000-4000-8000-000000000001`
      const fileUrl = `/requests/${S.R1}/files/d0d0d0d0-0000-4000-8000-000000000001`
      const cases = [
        [`/requests/${S.R1}/processing/${hash}`, ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']],
        [`/requests/${S.R1}/processing`, ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']],
        ['/processing', ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']],
        [messageUrl, ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']],
        [fileUrl, ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']],
      ]
      const before = { tables: digest(), journal: await journalTotal() }
      for (const [url, methods] of cases) {
        for (const method of methods) {
          for (const headers of [withKey(K.ok), {}]) {
            const res = await app.inject({ method, url: `${BASE}${url}`, headers, remoteAddress: '203.0.113.41', ...(['POST', 'PUT', 'PATCH'].includes(method) ? { payload: { status: 'done' } } : {}) })
            assert.equal(res.statusCode, 404, `${method} ${url}: ${res.statusCode}`)
            assert.equal(res.headers['access-control-allow-origin'], undefined, 'CORS не заведён')
          }
        }
      }
      assert.equal(digest(), before.tables)
      assert.equal(await journalTotal(), before.journal, 'не обслуженные методы в журнал ключа не пишутся')
      // Обслуживаемые методы журнала есть: без ключа — 401, как у всех методов выгрузки (до тела и до базы).
      const put = await app.inject({ method: 'PUT', url: `${BASE}/requests/${S.R1}/processing/${hash}`, payload: { status: 'done' }, remoteAddress: '203.0.113.41' })
      assertError(put, 401, 'OSP_API_KEY_MISSING')
      assertError(await get(`/requests/${S.R1}/processing`, {}, { remoteAddress: '203.0.113.41' }), 401, 'OSP_API_KEY_MISSING')
      assertError(await get('/processing', {}, { remoteAddress: '203.0.113.41' }), 401, 'OSP_API_KEY_MISSING')
      const message = await app.inject({ method: 'PUT', url: `${BASE}${messageUrl}`, payload: { text: 'x' }, remoteAddress: '203.0.113.41' })
      assertError(message, 401, 'OSP_API_KEY_MISSING')
      const file = await app.inject({ method: 'PUT', url: `${BASE}${fileUrl}`, payload: 'x', headers: { 'x-file-name': 'a.txt' }, remoteAddress: '203.0.113.41' })
      assertError(file, 401, 'OSP_API_KEY_MISSING')
    })

    it('POST, PUT, PATCH, DELETE, OPTIONS и HEAD на каждый путь пакетов — не 2xx; таблицы портала и журнал ключей без изменений', async () => {
      const paths = ['/me', '/index', `/requests/${S.R1}`, `/contracts/${S.D1}`]
      const before = { tables: digest(), journal: await journalTotal() }
      for (const url of paths) {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
          for (const headers of [withKey(K.ok), {}]) {
            const res = await app.inject({ method, url: `${BASE}${url}`, headers, remoteAddress: '203.0.113.40', ...(['POST', 'PUT', 'PATCH'].includes(method) ? { payload: { status: 'done' } } : {}) })
            assert.ok(res.statusCode >= 400, `${method} ${url}: ${res.statusCode}`)
            assert.equal(res.headers['access-control-allow-origin'], undefined, 'CORS не заведён')
          }
        }
      }
      // Адреса под префиксом, которых нет, и метод, которого нет: нет и данных. Файлы — отдельный набор: tests/osp-api/doc-review-files.test.mjs.
      for (const url of ['/requests', '/contracts', '/files', '/events', '/changes']) {
        assert.ok((await get(url, withKey(K.ok), { remoteAddress: '203.0.113.40' })).statusCode >= 400, url)
      }
      assert.equal(digest(), before.tables)
      assert.equal(await journalTotal(), before.journal, 'не обслуженные методы в журнал ключа не пишутся')
    })
  })

  describe('GET /me (ТЗ, п. 4.1)', () => {
    it('название, раздел, срок: ровно поля ТЗ; ключа в ответе нет; время сервера с миллисекундами', async () => {
      const t0 = Date.now()
      const res = await get('/me', withKey(K.ok), { remoteAddress: '203.0.113.50' })
      const t1 = Date.now()
      assert.equal(res.statusCode, 200, res.body)
      assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['schema', 'key', 'resources', 'objects', 'serverTime'])
      assert.equal(body.schema, 1)
      assert.deepEqual(body.key, { id: K.ok.key.id, name: 'ПК юриста ОСП, к. 305', prefix: K.ok.secret.slice(0, 12), expiresOn: null })
      assert.deepEqual(body.resources, ['doc_review'])
      assert.equal(body.objects, 'all')
      assert.match(body.serverTime, TIME)
      const at = Date.parse(body.serverTime)
      assert.ok(at >= t0 - 1 && at <= t1 + 1, 'время сервера — текущее')
      assert.ok(!res.body.includes(K.ok.secret), 'сам ключ в ответе не возвращается')
      assert.ok(!res.body.includes(K.ok.secret.slice(0, 20)))
    })

    it('срок действия — «ГГГГ-ММ-ДД» по московскому календарю (последний день действия)', async () => {
      const res = await get('/me', withKey(K.dated), { remoteAddress: '203.0.113.51' })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().key.expiresOn, '2099-12-31')
    })
  })

  describe('GET /index (ТЗ, п. 4.2)', () => {
    let first
    it('тело: все заявки (в том числе удалённая и архивная) по number и записи реестра семей по displayId; ровно поля ТЗ', async () => {
      fresh()
      const res = await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.60' })
      assert.equal(res.statusCode, 200, res.body)
      assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
      assert.equal(res.headers['cache-control'], 'no-store')
      first = { res, body: res.json() }
      assert.deepEqual(Object.keys(first.body), ['schema', 'requests', 'contracts'])
      assert.equal(first.body.schema, 1)
      assert.deepEqual(first.body.requests.map((r) => r.number), [1050, 1051, 1052])
      assert.deepEqual(first.body.requests.map((r) => r.id), [S.R3, S.R1, S.R2])
      for (const r of first.body.requests) assert.deepEqual(Object.keys(r), ['id', 'number', 'hash', 'corpusHash'])
      const ids = first.body.contracts.map((c) => c.id)
      assert.deepEqual([...ids].sort(), [S.P1, S.D1].sort(), 'запись Q1 вне семей заявок в индекс не входит')
      assert.deepEqual(first.body.contracts.map((c) => c.displayId), [...first.body.contracts.map((c) => c.displayId)].sort((a, b) => a - b))
      for (const c of first.body.contracts) assert.deepEqual(Object.keys(c), ['id', 'displayId', 'hash'])
    })

    it('ETag — хеш тела индекса в кавычках; два запроса подряд дают один ETag и одно тело', async () => {
      const etag = first.res.headers.etag
      assert.match(etag, /^"[0-9a-f]{64}"$/)
      assert.equal(etag, etagOf(first.body), 'ETag пересчитывается по тексту ответа правилом п. 4.7')
      fresh()
      const again = await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.60' })
      assert.equal(again.headers.etag, etag)
      assert.equal(again.body, first.res.body)
      const cached = await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.60' })
      assert.equal(cached.headers.etag, etag, 'из кеша — тот же')
    })

    it('If-None-Match: точный, слабый W/"…", список через запятую и «*» — 304 без тела, с ETag; чужой ETag — 200', async () => {
      const etag = first.res.headers.etag
      const other = `"${'0'.repeat(64)}"`
      for (const header of [etag, `W/${etag}`, `${other}, ${etag}`, `${other},W/${etag} , ${other}`, '*', ` ${etag} `]) {
        const res = await get('/index', { ...withKey(K.ok), 'if-none-match': header }, { remoteAddress: '203.0.113.61' })
        assert.equal(res.statusCode, 304, header)
        assert.equal(res.body, '', header)
        assert.equal(res.headers.etag, etag, '304 с ETag')
        assert.equal(res.headers['cache-control'], 'no-store')
      }
      for (const header of [other, `W/${other}`, `${other}, W/${other}`, '']) {
        const res = await get('/index', { ...withKey(K.ok), 'if-none-match': header }, { remoteAddress: '203.0.113.61' })
        assert.equal(res.statusCode, 200, `«${header}»`)
        assert.equal(res.headers.etag, etag)
      }
    })

    it('неверный заголовок If-None-Match (не «*» и не список тегов в кавычках) — 400 OSP_BAD_REQUEST', async () => {
      for (const header of [first.res.headers.etag.slice(1, -1), 'W/abc', `${first.res.headers.etag} ${first.res.headers.etag}`, '"a" "b"', '*, "x"']) {
        assertError(await get('/index', { ...withKey(K.ok), 'if-none-match': header }, { remoteAddress: '203.0.113.62' }), 400, 'OSP_BAD_REQUEST')
      }
    })

    // RFC 9110, п. 5.6.1.2: пустые элементы списка получатель обязан разобрать и проигнорировать; ошибка — только в непустом элементе.
    it('If-None-Match с пустыми элементами списка: пустые пропускаются (304 при совпадении, 200 без него); 400 — только при непустом неверном элементе', async () => {
      const etag = first.res.headers.etag
      const other = `"${'0'.repeat(64)}"`
      const status = async (header) => (await get('/index', { ...withKey(K.ok), 'if-none-match': header }, { remoteAddress: '203.0.113.64' })).statusCode
      for (const header of [`${etag},`, `, ${etag}`, `,${etag}`, `${other}, , ${etag}`, `${etag}, , ${other}`, ` , ${etag} , `, `W/${etag},`, `${etag},,${other}`]) {
        assert.equal(await status(header), 304, `«${header}»`)
      }
      for (const header of [',', ', ,', `${other},`, `, ${other}`, `${other}, , ${other}`]) assert.equal(await status(header), 200, `«${header}»`)
      for (const header of [`${etag}, abc`, `, abc`, `${etag},, "a" "b"`, `*,`, `, *`, `${etag}, W/`]) {
        assertError(await get('/index', { ...withKey(K.ok), 'if-none-match': header }, { remoteAddress: '203.0.113.64' }), 400, 'OSP_BAD_REQUEST')
      }
    })

    it('перестановка и цвет карточки на доске ETag не меняют, а изменение статуса — меняет; кеш хешей отстаёт не более чем на 60 с', async () => {
      const etag = first.res.headers.etag
      db.seed.updateRequest(S.R1, { sortOrder: 99, color: 'red' })
      fresh()
      assert.equal((await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.63' })).headers.etag, etag, 'перетаскивание карточки хеш не меняет')
      db.seed.updateRequest(S.R1, { status: 'edo' })
      const cached = await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.63' })
      assert.equal(cached.headers.etag, etag, 'пока кеш хешей действует, индекс прежний (ТЗ, п. 4.2: до 60 секунд)')
      assert.equal((await get('/index', { ...withKey(K.ok), 'if-none-match': etag }, { remoteAddress: '203.0.113.63' })).statusCode, 304)
      fresh()
      const changed = await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.63' })
      assert.notEqual(changed.headers.etag, etag, 'после сброса кеша изменение статуса даёт новый ETag')
      assert.equal(changed.headers.etag, etagOf(changed.json()))
      assert.equal((await get('/index', { ...withKey(K.ok), 'if-none-match': etag }, { remoteAddress: '203.0.113.63' })).statusCode, 200, 'прежний ETag больше не подходит')
      // Срок кеша: часы идут дальше 60 с — индекс пересобирается без сброса.
      db.seed.updateRequest(S.R1, { status: 'in_progress' })
      clock.t += 61_000
      assert.equal((await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.63' })).headers.etag, etag, 'вернули статус — тот же ETag, что вначале')
    })
  })

  describe('GET /requests/:id и GET /contracts/:id (ТЗ, п. 4.3 и 4.4); связь с индексом (п. 4.7)', () => {
    it('hash каждого элемента индекса = hash пакета = stateHash, пересчитанный по тексту ответа; пакеты совпадают со сборкой модуля', async () => {
      fresh()
      const index = (await get('/index', withKey(K.ok), { remoteAddress: '203.0.113.70' })).json()
      assert.ok(index.requests.length >= 3 && index.contracts.length >= 2)
      for (const [kind, list] of [['requests', index.requests], ['contracts', index.contracts]]) {
        for (const item of list) {
          const res = await get(`/${kind}/${item.id}`, withKey(K.ok), { remoteAddress: '203.0.113.70' })
          assert.equal(res.statusCode, 200, res.body)
          assert.equal(res.headers['cache-control'], 'no-store')
          assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
          const pack = JSON.parse(res.body)
          assert.equal(pack.schema, 1)
          assert.equal(pack.hash, item.hash, `${kind}/${item.id}: hash индекса и пакета`)
          assert.equal(stateHash(pack), pack.hash, `${kind}/${item.id}: хеш по тексту ответа`)
          const direct = await (kind === 'requests' ? app.docReviewData.requestPackage(item.id) : app.docReviewData.contractPackage(item.id))
          assert.deepEqual(pack, JSON.parse(JSON.stringify(direct)))
        }
      }
    })

    it('пакет заявки: заявка, файлы без черновика обсуждения, сообщение с вложением, история; идентификатор в любом регистре', async () => {
      const res = await get(`/requests/${S.R1.toUpperCase()}`, withKey(K.ok), { remoteAddress: '203.0.113.71' })
      assert.equal(res.statusCode, 200, res.body)
      const pack = res.json()
      assert.equal(pack.request.id, S.R1)
      assert.equal(pack.request.number, 1051)
      assert.equal(pack.request.contractId, S.D1)
      assert.deepEqual(pack.files.map((f) => f.id).sort(), [fid(0x101), fid(0x103)].sort(), 'черновик обсуждения (0x104) не выгружается')
      assert.deepEqual(pack.messages.map((m) => m.fileIds), [[fid(0x103)]])
      assert.equal(pack.history.length, 1)
      assert.ok(!res.body.includes('lawyer1@example.invalid'), 'почты сотрудников нет')
    })

    it('удалённая заявка входит в охват: пакет с deletedAt; пакет записи реестра — реквизиты, связи, приложения, файлы', async () => {
      const del = await get(`/requests/${S.R2}`, withKey(K.ok), { remoteAddress: '203.0.113.72' })
      assert.equal(del.statusCode, 200)
      assert.match(del.json().request.deletedAt, TIME)
      const res = await get(`/contracts/${S.D1}`, withKey(K.ok), { remoteAddress: '203.0.113.72' })
      assert.equal(res.statusCode, 200, res.body)
      const pack = res.json()
      assert.ok(Number.isInteger(pack.contract.displayId))
      assert.equal(pack.contract.type, 'ds_extra')
      assert.equal(pack.contract.parentId, S.P1)
      assert.equal(pack.contract.rootId, S.P1)
      assert.equal(pack.contract.requestId, S.R1)
      assert.equal(pack.appendices.length, 1)
      assert.deepEqual(pack.files.map((f) => f.id), [fid(0x404)])
      assert.ok(!/contract_amount|1234567|phone|email|gen_director/.test(res.body), 'сумм и контактов в пакете нет')
    })

    it('ID не UUID — 400 OSP_BAD_REQUEST (после проверки ключа)', async () => {
      for (const kind of ['requests', 'contracts']) {
        for (const id of ['abc', '123', 'f1f1f1f1-0000-4000-8000-0000000010f', 'f1f1f1f1-0000-4000-8000-0000000010f1x', '%20', 'null']) {
          assertError(await get(`/${kind}/${id}`, withKey(K.ok), { remoteAddress: '203.0.113.73' }), 400, 'OSP_BAD_REQUEST')
        }
        assertError(await get(`/${kind}/abc`, {}, { remoteAddress: '203.0.113.73' }), 401, 'OSP_API_KEY_MISSING')
      }
    })

    it('нет, вне охвата, чужой владелец и не тот вид — 404 OSP_NOT_FOUND с одним и тем же ответом', async () => {
      const missing = '99999999-0000-4000-8000-000000000999'
      const outside = [
        ['requests', missing], ['requests', S.Q1], ['requests', S.tenderFile], ['requests', S.D1], ['requests', S.tender], ['requests', fid(0x101)],
        ['contracts', missing], ['contracts', S.Q1], ['contracts', S.tenderFile], ['contracts', S.R1], ['contracts', S.tender], ['contracts', fid(0x404)],
      ]
      const bodies = { requests: new Set(), contracts: new Set() }
      for (const [kind, id] of outside) {
        const res = await get(`/${kind}/${id}`, withKey(K.ok), { remoteAddress: '203.0.113.74' })
        assertError(res, 404, 'OSP_NOT_FOUND')
        bodies[kind].add(res.body)
      }
      assert.equal(bodies.requests.size, 1, 'заявка: причины «нет» и «чужое» не различаются')
      assert.equal(bodies.contracts.size, 1, 'запись реестра: причины не различаются')
    })
  })

  describe('журнал вызовов и журнал службы', () => {
    it('строки doc_review:* с кодом ответа, числом элементов, причиной и адресом; ключа и адреса с параметрами нет', async () => {
      const key = await app.apiKeys.issue({ actor, name: 'ПК для журнала', scopes: ['doc_review'] })
      const ip = '203.0.113.80'
      const etag = (await get('/index', withKey(key), { remoteAddress: ip })).headers.etag
      await get('/me', withKey(key), { remoteAddress: ip })
      await get('/index', { ...withKey(key), 'if-none-match': etag }, { remoteAddress: ip })
      await get(`/requests/${S.R1}`, withKey(key), { remoteAddress: ip })
      await get(`/contracts/${S.D1}`, withKey(key), { remoteAddress: ip })
      await get(`/requests/99999999-0000-4000-8000-000000000999`, withKey(key), { remoteAddress: ip })
      await get(`/contracts/abc`, withKey(key), { remoteAddress: ip })
      await get('/index', { ...withKey(key), 'if-none-match': 'abc' }, { remoteAddress: ip })
      const rows = await calls(key, 8)
      const index = (await app.docReviewData.index()).body
      assert.deepEqual(rows, [
        { resource: 'doc_review:index', status: 200, rows: index.requests.length + index.contracts.length, reason: '', ip },
        { resource: 'doc_review:me', status: 200, rows: null, reason: '', ip },
        { resource: 'doc_review:index', status: 304, rows: 0, reason: '', ip },
        { resource: 'doc_review:request', status: 200, rows: 1, reason: '', ip },
        { resource: 'doc_review:contract', status: 200, rows: 1, reason: '', ip },
        { resource: 'doc_review:request', status: 404, rows: 0, reason: 'not_found', ip },
        { resource: 'doc_review:contract', status: 400, rows: null, reason: 'bad_param', ip },
        { resource: 'doc_review:index', status: 400, rows: null, reason: 'bad_param', ip },
      ])
      const text = db.sql(`SELECT concat_ws('|', resource, status, row_count, ms, ip, reason) FROM osp_private.api_key_calls WHERE key_id = '${key.key.id}'`)
      assert.ok(!text.includes(key.secret) && !/key=|\?/.test(text), 'в журнале ключа нет ни ключа, ни параметров адреса')
    })

    it('журнал службы не содержит ключей и адресов с параметрами', async () => {
      await settle()
      const from = logs.length
      await get(`/me?key=${K.ok.secret}`, {}, { remoteAddress: '203.0.113.81' })
      await get(`/requests/${S.R1}?key=${K.ok.secret}`, withKey(K.ok), { remoteAddress: '203.0.113.81' })
      await get('/me', { 'x-api-key': 'osp_wrong_for_log' }, { remoteAddress: '203.0.113.81' })
      await get('/me', withKey(K.ok), { remoteAddress: '203.0.113.81' })
      await app.apiKeys.idle()
      // Сначала — что строки службы перехвачены вообще: иначе отсутствие ключа ничего не доказывает (пустой журнал «чист»).
      const lines = logs.slice(from).flatMap((chunk) => String(chunk).split('\n')).filter(Boolean).map((line) => JSON.parse(line))
      const answered = lines.filter((l) => l.msg === 'request')
      assert.deepEqual(answered.map((l) => [l.method, l.route, l.status]), [
        ['GET', '/api/doc-review/v1/me', 401], ['GET', '/api/doc-review/v1/requests/:id', 200],
        ['GET', '/api/doc-review/v1/me', 401], ['GET', '/api/doc-review/v1/me', 200],
      ], 'строка ответа службы на каждый из четырёх запросов')
      const text = logs.slice(from).join('\n')
      for (const key of Object.values(K)) assert.ok(!text.includes(key.secret), 'ключ в журнале службы')
      for (const secret of ['osp_wrong_for_log', 'rk-env-synthetic-key']) assert.ok(!text.includes(secret))
      assert.ok(!/key=/i.test(text), 'адрес с ?key= в журнале службы')
    })

    // Заголовки запроса в строке журнала (request.log.info({ headers })) — страховка на случай ошибки в коде: ключ маскируется на
    // любом уровне вложенности, как и authorization, cookie и токены (LOG_REDACT в src/app.js).
    it('request.log.info({ headers }) с ключом: X-API-Key в журнале службы маскируется', async () => {
      const { LOG_REDACT } = await import(path.join(SERVER, 'src', 'app.js'))
      assert.ok(LOG_REDACT.includes('req.headers["x-api-key"]') && LOG_REDACT.includes('*["x-api-key"]'))
      const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
      const out = []
      // Сериализатор req оставляет заголовки в строке (в приложении он их отбрасывает): перечень LOG_REDACT решает, что скрыть.
      const probe = Fastify({ logger: { level: 'info', stream: { write: (line) => out.push(line) }, redact: { paths: LOG_REDACT, censor: '[скрыто]' },
        serializers: { req: (req) => ({ method: req.method, url: req.url, headers: req.headers }) } } })
      probe.get('/probe', async (request) => {
        request.log.info({ headers: request.headers }, 'заголовки')
        request.log.info({ req: { headers: request.headers } }, 'запрос')
        request.log.info({ headers: { 'x-api-key': 'вложенный-ключ', 'X-Api-Key': 'как-есть' } }, 'вложенный')
        return { ok: true }
      })
      await probe.ready()
      const secret = 'osp_probe_key_must_not_leak'
      await probe.inject({ method: 'GET', url: '/probe', headers: { 'x-api-key': secret, authorization: 'Bearer abc-token', 'user-agent': 'osp-doc-sync/1' } })
      await probe.close()
      const text = out.join('\n')
      const probed = out.map((l) => JSON.parse(l)).filter((l) => ['заголовки', 'запрос', 'вложенный'].includes(l.msg))
      assert.equal(probed.length, 3, 'строки проверки перехвачены')
      assert.ok(!text.includes(secret) && !text.includes('вложенный-ключ'), `ключ в журнале: ${out.filter((l) => l.includes(secret)).join('')}`)
      assert.ok(!text.includes('abc-token'), 'authorization в журнале')
      assert.equal(probed[0].headers['x-api-key'], '[скрыто]')
      assert.equal(probed[1].req.headers['x-api-key'], '[скрыто]')
      assert.equal(probed[2].headers['x-api-key'], '[скрыто]')
      assert.equal(probed[0].headers['user-agent'], 'osp-doc-sync/1', 'остальные заголовки не скрываются')
      // Настоящее приложение: тот же перечень подключён к его журналу.
      const before = logs.length
      app.log.info({ headers: { 'x-api-key': K.ok.secret } }, 'проба ключа')
      app.log.info({ req: { headers: { 'x-api-key': K.ok.secret } } }, 'проба запроса')
      const own = logs.slice(before).join('\n')
      assert.ok(own.includes('проба ключа') && own.includes('проба запроса'), 'строки пробы перехвачены')
      assert.ok(!own.includes(K.ok.secret), 'ключ в журнале приложения')
    })
  })

  describe('отметки о прочтении и данные портала не затрагиваются', () => {
    it('исходный код выгрузки не обращается к doc_check_talk_*, функциям базы и записи (кроме журнала ключа, журнала обработки и сообщения обсуждения)', () => {
      const code = (file) => fs.readFileSync(path.join(SERVER, 'src', ...file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/(^|\s)\/\/.*$/, '')).join('\n')
      for (const file of [['routes', 'docReview.js'], ['lib', 'docReviewGuard.js'], ['lib', 'docReviewData.js'], ['lib', 'docReviewHash.js'], ['lib', 'docReviewFiles.js'],
        ['lib', 'docReviewCorpus.js']]) {
        const text = code(file)
        assert.ok(!/doc_check_talk/.test(text), `${file.join('/')}: отметки о прочтении`)
        assert.ok(!/\.write\(/.test(text), `${file.join('/')}: запись в базу`)
        if (file[1] !== 'docReviewGuard.js') assert.ok(!/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM)\b/i.test(text), `${file.join('/')}: изменяющий запрос`)
        assert.ok(!/\brpc\b|select\s+public\.\w+\(/i.test(text), `${file.join('/')}: вызов функций базы`)
      }
      // Журнал обработки пишет только свою закрытую таблицу: каждый изменяющий запрос модуля — в osp_private.doc_check_request_processing,
      // и других модулей с записью у выгрузки нет.
      const store = code(['lib', 'docReviewProcessing.js'])
      assert.ok(!/doc_check_talk/.test(store))
      assert.ok(!/\brpc\b|select\s+public\.\w+\(/i.test(store))
      assert.match(store, /const TABLE = 'osp_private\.doc_check_request_processing'/)
      const writes = store.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+[\w.${}]+/gi) || []
      assert.equal(writes.length, 2, writes.join('; '))
      for (const w of writes) assert.match(w, /\$\{TABLE\}$/, w)
      assert.equal((store.match(/\bdb\.write\(/g) || []).length, 1, 'одна транзакция записи')

      // Сообщения и вложения: строка файла-черновика (только вставка), вставка сообщения и имя автора у вставленной строки.
      const messages = code(['lib', 'docReviewMessages.js'])
      assert.ok(!/doc_check_talk/.test(messages))
      assert.ok(!/\brpc\b|select\s+public\.\w+\(/i.test(messages))
      const messageWrites = messages.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?!OF\b)[\w.${}]+/gi) || []
      assert.deepEqual(messageWrites.map((w) => w.replace(/\s+/g, ' ').toLowerCase()),
        ['insert into public.s3_documents', 'insert into public.doc_check_request_comments', 'update public.doc_check_request_comments'])
      assert.equal((messages.match(/\bdb\.write\(/g) || []).length, 3, 'транзакции записи: проверка до загрузки, строка файла, сообщение')

      // «.md» к PDF: сам модуль таблиц не меняет — только три функции базы (право и источник они проверяют снова).
      const md = code(['lib', 'docCheckMd.js'])
      assert.ok(!/doc_check_talk/.test(md))
      assert.ok(!/\brpc\b|select\s+public\.\w+\(/i.test(md))
      assert.ok(!/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM)\b/i.test(md), 'прямых изменяющих запросов нет')
      assert.deepEqual([...new Set(md.match(/osp_private\.\w+/g))].sort(),
        ['osp_private.doc_check_md_begin', 'osp_private.doc_check_md_delete', 'osp_private.doc_check_md_rows', 'osp_private.doc_check_md_save'])

      const routes = code(['routes', 'docReview.js'])
      // Маршруты заводятся одним местом (route), по умолчанию GET; единственный HEAD — у файла (ТЗ, п. 4.6), с exposeHeadRoute: false;
      // PUT — четыре: запись журнала обработки (п. 4.10), сообщение в обсуждение (п. 4.11), черновик вложения и «.md» к PDF; у двух
      // последних общая область Fastify (свой разбор тела — байты), но заводятся они тем же route (target: scope).
      assert.equal((routes.match(/method = 'GET'/g) || []).length, 1, 'метод по умолчанию — GET')
      assert.deepEqual(routes.match(/\b\w+\.route\(/g), ['target.route('], 'маршруты заводятся одним местом')
      // Вызов route(…) — от строки «route(DOC_REVIEW_…_URL» до следующего такого вызова или конца регистрации; метод — его 5-й аргумент.
      const calls = routes.slice(0, routes.indexOf('return { guard')).split(/^(?=[ \t]*route\(DOC_REVIEW_)/m).slice(1)
      assert.deepEqual(calls.map((c) => `${/'(HEAD|PUT)'(, \{|\))/.exec(c)?.[1] ?? 'GET'} ${/route\((\w+)/.exec(c)[1]}`), [
        'GET DOC_REVIEW_ME_URL', 'GET DOC_REVIEW_INDEX_URL', 'GET DOC_REVIEW_REQUEST_URL', 'GET DOC_REVIEW_CONTRACT_URL',
        'GET DOC_REVIEW_FILE_URL', 'HEAD DOC_REVIEW_FILE_URL',
        'PUT DOC_REVIEW_PROCESSING_PUT_URL', 'GET DOC_REVIEW_PROCESSING_GET_URL', 'GET DOC_REVIEW_PROCESSING_LIST_URL',
        'PUT DOC_REVIEW_MESSAGE_PUT_URL', 'PUT DOC_REVIEW_MESSAGE_FILE_URL', 'PUT DOC_REVIEW_MD_URL'])
      assert.equal(calls.length, 12)
      assert.equal((routes.match(/'PUT'/g) || []).length, 4, 'PUT — только у записи журнала, сообщения, вложения и «.md»')
      assert.ok(/exposeHeadRoute: false/.test(routes))
      assert.ok(!/OPTIONS|method: '(POST|PUT|PATCH|DELETE|HEAD)'/.test(routes))
    })

    it('после обхода всех методов таблицы портала, в том числе отметки о прочтении, прежние; изменился только журнал ключей', async () => {
      const before = digest()
      const reads = db.sql('SELECT user_id, since, seen, updated_at FROM public.doc_check_talk_reads')
      assert.match(reads, new RegExp(S.lawyer))
      for (const key of [K.ok, K.dated, K.other]) {
        await get('/me', withKey(key), { remoteAddress: '203.0.113.90' })
        await get('/index', withKey(key), { remoteAddress: '203.0.113.90' })
        await get(`/requests/${S.R1}`, withKey(key), { remoteAddress: '203.0.113.90' })
        await get(`/contracts/${S.D1}`, withKey(key), { remoteAddress: '203.0.113.90' })
      }
      await app.apiKeys.idle()
      assert.equal(digest(), before)
      assert.equal(db.sql('SELECT user_id, since, seen, updated_at FROM public.doc_check_talk_reads'), reads)
    })
  })
})
