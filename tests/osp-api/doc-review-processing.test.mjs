// Журнал обработки ИИ корпуса документов заявки ДП/ДС (план .local/plan-doc-review-processing-2026-12-22.md, разд. 3.3 и T4):
// PUT /requests/:id/processing/:corpusHash, GET /requests/:id/processing и GET /processing на настоящем приложении (buildApp) и настоящем
// PostgreSQL. Стенд — tests/osp-api/lib/doc-review-db.mjs (настоящие миграции заявок и реестра) плюс настоящие миграции ключей 20261111,
// 20270320 и 20270327 и миграция журнала 20270406 из migration/yandex/. Ключи выпускаются настоящим хранилищем (app.apiKeys.issue),
// часы сервера управляются (deps.now), данные вымышленные. Проверяем обещанное:
//   • запись: все 20 клеток таблицы переходов (записи нет × 4 и 4 × 4 для существующей) с датами по событиям; повтор — 200 changed:false
//     без смены updatedAt и дат; at обязателен (без него, null и пустое — 400); at в будущем больше 5 минут, раньше создания заявки (с допуском
//     5 минут), без смещения и непохожее на время — 400; запоздавшее событие и недопустимый переход — 409 OSP_PROCESSING_CONFLICT;
//     ответ 201/200 и тело { schema, changed, record } ровно с полями плана;
//   • ошибки входа в формате { error, code }: ID не UUID, хеш из 63 знаков и в верхнем регистре, лишнее поле, неизвестный статус, не JSON
//     (415), битый JSON (400), тело больше 1 КиБ (413); ключ проверяется раньше тела (битый JSON без ключа — 401);
//   • заявки нет — 404 с тем же текстом, что у GET /requests/:id; удалённая и архивная заявка — запись создаётся; хеш, которого у заявки
//     сейчас нет, принимается;
//   • гонки и отказы: 10 одновременных PUT одной записи — одна строка и один 201; два ключа — две записи; ключ отозван, удалён или истёк
//     после проверки маршрутом — 401 и записи нет; барьер записи до транзакции и перед COMMIT — 503 OSP_READONLY с Retry-After и записи
//     нет; временный отказ базы перед COMMIT — 503, ошибка кода — 500, записи нет; таблицы журнала нет — 503 с Retry-After у трёх методов,
//     а индекс и пакет заявки работают; выгрузка выключена — 503;
//   • журнал заявки: записи всех ключей с названием ключа (со знаком «@» — null) и признаком mine, порядок «новые сверху», признак
//     current после нового файла заявки, truncated при малом и при обычном пределе, 400 и 404;
//   • сводка: status (один и несколько), since, курсор при равных updated_at (в том числе в одну миллисекунду), границы limit, неизвестный
//     и повторённый параметр, next: null на последней странице, номер заявки у элемента;
//   • журнал не меняет данные: ETag индекса, hash и corpusHash каждого пакета заявки и записи реестра, отпечатки таблиц заявок, истории,
//     документов и договоров до и после серии записей со сбросом кеша — прежние;
//   • журнал вызовов ключа: doc_review:processing_put | processing_get | processing_list с кодом ответа, rows и причинами bad_param,
//     not_found, read_only, schema_missing, key_changed, processing_conflict, processing_stale; общий предел docReviewPerKey — 429, а проверка
//     ключа идёт один раз на запрос: PUT расходует одну единицу предела.
// Нужны зависимости сервера и PostgreSQL 17 (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { REFUSALS } from '../../server/osp-api/src/lib/apiKeys.js'

const BASE = '/api/doc-review/v1'
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const RETRY = '60'
const TABLE = 'osp_private.doc_check_request_processing'
const STATUSES = ['exported', 'processing', 'done', 'failed']
const RECORD_FIELDS = ['requestId', 'corpusHash', 'key', 'status', 'exportedAt', 'startedAt', 'finishedAt', 'createdAt', 'updatedAt']
const MIGRATION = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270406_doc_check_request_processing.sql'), 'utf8')
const MIN = 60_000
// Хеш корпуса для теста: 64 знака, нижний регистр; у каждой записи свой.
const h = (n) => createHash('sha256').update(`тест-корпус-${n}`).digest('hex')

describe('журнал обработки ИИ заявок ДП/ДС: PUT, чтение журнала и сводка на настоящем приложении и базе', { skip: docReviewDbSkip, timeout: 1800000 }, () => {
  let db
  let buildApp
  let defaultDeps
  let app
  let tmp
  const apps = []
  const logs = []
  const T0 = Date.parse('2026-12-14T06:00:00Z')
  const clock = { t: T0 }
  const hooks = { afterKeyCheck: null, beforeCommit: null }
  const S = {}
  const K = {}
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  const fid = (n) => db.uuid('fil', n)
  let ipSeq = 0
  const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`
  const iso = (ms) => new Date(ms).toISOString()
  // Время события в минутах от часов сервера теста (T0).
  const at = (minutes) => iso(T0 + minutes * MIN)

  // Приложение на общей базе. barrier — со шлюзом данных и файлом-переключателем барьера записи (config.dbGateway.readOnlyFile).
  async function makeApp({ docReview = { enabled: true }, limits = {}, dbUrl = db.url, processing = {}, barrier = false } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: dbUrl, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        ...(barrier ? { dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile } } : {}),
        ...(docReview === null ? {} : { docReview }),
      },
      deps: {
        ...defaultDeps,
        now: () => clock.t,
        docReview: {
          now: () => clock.t,
          processing: { beforeCommit: (tx) => hooks.beforeCommit?.(tx), afterKeyCheck: (tx) => hooks.afterKeyCheck?.(tx), ...processing },
        },
      },
      limits: { ...DEFAULT_LIMITS, authFailPerIp: { max: 1e6, windowMs: 60_000 }, docReviewPerKey: { max: 1e6, windowMs: 60_000 }, ...limits },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    instance.barrierFile = readOnlyFile
    apps.push(instance)
    return instance
  }

  const withKey = (key) => ({ 'x-api-key': key.secret })
  const get = (url, key = K.ok, { target = app, headers = {} } = {}) =>
    target.inject({ method: 'GET', url: `${BASE}${url}`, headers: { ...(key ? withKey(key) : {}), ...headers }, remoteAddress: nextIp() })
  const fresh = () => app.docReviewData.clearCache()
  // PUT события. body — объект (уходит как JSON) или undefined; payload — своя строка тела (тогда body игнорируется).
  const put = (id, hash, body, { key = K.ok, target = app, contentType = 'application/json', payload, headers = {} } = {}) =>
    target.inject({
      method: 'PUT', url: `${BASE}/requests/${id}/processing/${hash}`, remoteAddress: nextIp(),
      headers: { ...(key ? withKey(key) : {}), ...(contentType ? { 'content-type': contentType } : {}), ...headers },
      payload: payload !== undefined ? payload : body === undefined ? undefined : JSON.stringify(body),
    })
  const event = (id, hash, status, minutes, opts) => put(id, hash, { status, at: at(minutes) }, opts)
  const requestLog = (id, key = K.ok, opts) => get(`/requests/${id}/processing`, key, opts)
  const summary = (query = '', key = K.ok, opts) => get(`/processing${query}`, key, opts)

  // Тело ошибки по ТЗ, п. 4.8: { error, code }, текст по-русски.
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

  // Строки журнала из базы (служебной операцией): даты — как в ответе, микросекунды — для сравнения «прежний updated_at».
  const ts = (column) => `coalesce(to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '')`
  const us = (column) => `(extract(epoch from ${column}) * 1000000)::bigint`
  function dbRows(where = 'true') {
    return db.sql(`SELECT request_id, corpus_hash, api_key_id, status, ${ts('exported_at')}, ${ts('started_at')}, ${ts('finished_at')}, ${ts('created_at')},
        ${ts('updated_at')}, ${us('created_at')}, ${us('updated_at')}, id
      FROM ${TABLE} WHERE ${where} ORDER BY updated_at, id`).split('\n').filter(Boolean).map((line) => {
      const [requestId, corpusHash, keyId, status, exportedAt, startedAt, finishedAt, createdAt, updatedAt, createdUs, updatedUs, id] = line.split('|')
      return { id, requestId, corpusHash, keyId, status, exportedAt: exportedAt || null, startedAt: startedAt || null, finishedAt: finishedAt || null,
        createdAt, updatedAt, createdUs, updatedUs }
    })
  }
  const rowOf = (requestId, hash, key = K.ok) => dbRows(`request_id = '${requestId}' AND corpus_hash = '${hash}' AND api_key_id = '${key.key.id}'`)[0] ?? null
  const totalRows = () => Number(db.sql(`SELECT count(*) FROM ${TABLE}`))
  const resetJournal = () => db.sql(`DELETE FROM ${TABLE}`)
  const dates = (row) => [row.exportedAt, row.startedAt, row.finishedAt]

  // Журнал вызовов ключа из базы: ждём нужное число строк.
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    await Promise.all(apps.map((instance) => instance.apiKeys.idle()))
  }
  async function calls(key, n = null) {
    for (let i = 0; i < 150; i++) {
      await settle()
      const rows = db.sql(`SELECT resource, status, coalesce(row_count::text, ''), coalesce(reason, '') FROM osp_private.api_key_calls
        WHERE key_id = '${key.key.id}' ORDER BY id`).split('\n').filter(Boolean)
        .map((line) => { const [resource, status, count, reason] = line.split('|'); return { resource, status: Number(status), rows: count === '' ? null : Number(count), reason } })
      if (n === null || rows.length >= n) return rows
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('в журнале вызовов не появились ожидаемые строки')
  }
  const issue = (name, scopes = ['doc_review'], extra = {}) => app.apiKeys.issue({ actor, name, scopes, ...extra })
  // Строки журнала пишутся после ответов отдельными транзакциями и могут лечь в базу не в порядке запросов: сравниваем как набор.
  const asSet = (rows) => rows.map((r) => JSON.stringify([r.resource, r.status, r.rows ?? null, r.reason || ''])).sort()

  // Отпечаток содержимого таблиц портала (образец — doc-review-routes.test.mjs): журнал обработки их менять не должен.
  const TABLES = ['doc_check_requests', 'doc_check_request_steps', 'doc_check_request_comments', 'doc_check_request_audit_log', 'doc_check_talk_reads',
    'contracts', 'contract_counterparties', 'contract_appendices', 's3_documents', 'objects', 'counterparties', 'user_roles']
  const digest = () => db.sql(TABLES.map((t) => `SELECT '${t}', count(*), md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.${t} x`).join('\nUNION ALL\n'))

  before(async () => {
    const app_ = await import(path.join(SERVER, 'src', 'app.js'))
    buildApp = app_.buildApp
    defaultDeps = app_.defaultDeps
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-processing-'))
    db = await startDocReviewDb()
    // Таблицы ключей и журнала — настоящие миграции в порядке номеров.
    for (const file of ['20261111_api_keys.sql', '20270320_estimat_api_key_scope.sql', '20270327_api_keys_doc_review.sql', '20270406_doc_check_request_processing.sql']) {
      db.sql(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', file), 'utf8'))
    }
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    // R1 — ДС в работе с записью реестра в цепочке (D1 → основной договор P1); R2 — ДП удалённая и в архиве; R3 — старая заявка;
    // R4 и R5 — заявки для чтения журнала («current» и порядок записей).
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', object: S.obj, counterparty: S.cp, docNumber: '3', docDate: '2026-12-10' })
    seed.file({ owner: S.R1, id: fid(0x101), name: 'ДС № 3.docx', category: 'general', sha256: 'a'.repeat(64) })
    seed.file({ owner: S.R1, id: fid(0x103), name: 'Скриншот.png', category: 'doc_check_chat', mime: 'image/png' })
    S.R2 = seed.request({ id: 'a2a2a2a2-0000-4000-8000-0000000010a2', number: 1052, type: 'dp', status: 'done', createdAt: '2026-11-01T00:00:00Z',
      archivedAt: '2026-12-11T00:00:00Z', deletedAt: '2026-12-12T00:00:00Z' })
    S.R3 = seed.request({ id: 'b3b3b3b3-0000-4000-8000-0000000010b3', number: 1050, type: 'dp_conclusion', status: 'new', createdAt: '2026-10-01T00:00:00Z' })
    S.R4 = seed.request({ id: 'c4c4c4c4-0000-4000-8000-0000000010c4', number: 1053, type: 'ds', status: 'new', object: S.obj, counterparty: S.cp, createdAt: '2026-12-09T08:00:00Z' })
    seed.file({ owner: S.R4, id: fid(0x401), name: 'Договор.docx', category: 'general', sha256: 'b'.repeat(64) })
    S.R5 = seed.request({ id: 'd5d5d5d5-0000-4000-8000-0000000010d5', number: 1054, type: 'dp', status: 'new', createdAt: '2026-12-09T09:00:00Z' })
    S.P1 = seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', date: '2026-06-01', subject: 'Основной договор', object: S.obj, counterparties: [S.cp] })
    S.D1 = seed.contract({ id: '00000001-0000-4000-8000-0000000000d1', type: 'ds_extra', number: '3', date: '2026-12-10', subject: 'Устройство навесного фасада',
      object: S.obj, counterparties: [S.cp], parent: S.P1, request: S.R1 })
    seed.file({ owner: S.D1, ownerType: 'contract', id: fid(0x404), name: 'ДС 3.docx', category: 'general' })
    db.sql(`INSERT INTO public.doc_check_talk_reads (user_id, since, seen) VALUES ('${seed.employee({ role: 'lawyer', fullName: 'Юрист Первый' })}', '2026-12-01T00:00:00Z', '{}'::jsonb)`)

    app = await makeApp()
    K.ok = await issue('ПК юриста ОСП, к. 305')
    K.other = await issue('Другой ПК')
    K.atname = await issue('ПК Иванов user@example.invalid')
    K.third = await issue('Третий ПК')
    K.rates = await issue('Ключ расценок', ['kp'])
    K.estimat = await issue('Ключ EstiMat', ['estimat'])
  })

  beforeEach(() => { clock.t = T0; hooks.afterKeyCheck = null; hooks.beforeCommit = null })

  after(async () => {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  describe('запись: таблица переходов и даты событий', () => {
    // Исходное состояние строится настоящими событиями: пути из таблицы переходов (времена — минуты от часов сервера).
    const E = -30
    const S_ = -20
    const F = -15
    const N = -10
    const SETUP = {
      exported: [['exported', E]],
      processing: [['exported', E], ['processing', S_]],
      done: [['exported', E], ['processing', S_], ['done', F]],
      failed: [['exported', E], ['processing', S_], ['failed', F]],
    }
    const CURRENT_DATES = { exported: [E, null, null], processing: [E, S_, null], done: [E, S_, F], failed: [E, S_, F] }
    // Результат события N: даты [exportedAt, startedAt, finishedAt] в минутах, 'same' — повтор, null — 409.
    const AFTER = {
      exported: { exported: 'same', processing: [E, N, null], done: [E, null, N], failed: [E, null, N] },
      processing: { exported: null, processing: 'same', done: [E, S_, N], failed: [E, S_, N] },
      done: { exported: null, processing: [E, N, null], done: 'same', failed: null },
      failed: { exported: null, processing: [E, N, null], done: null, failed: 'same' },
    }
    const iso3 = (list) => list.map((m) => (m === null ? null : at(m)))

    function assertRecord(record, row, key = K.ok) {
      assert.deepEqual(Object.keys(record), RECORD_FIELDS)
      assert.equal(record.requestId, row.requestId)
      assert.equal(record.corpusHash, row.corpusHash)
      assert.deepEqual(record.key, { id: key.key.id, name: key.key.name, mine: true })
      assert.equal(record.status, row.status)
      assert.deepEqual([record.exportedAt, record.startedAt, record.finishedAt], dates(row))
      assert.equal(record.createdAt, row.createdAt)
      assert.equal(record.updatedAt, row.updatedAt)
      for (const field of ['createdAt', 'updatedAt']) assert.match(record[field], TIME)
      for (const field of ['exportedAt', 'startedAt', 'finishedAt']) if (record[field] !== null) assert.match(record[field], TIME)
    }

    it('записи нет: любое из четырёх событий создаёт запись — 201, changed: true, нужная дата и только она', async () => {
      const expected = { exported: [N, null, null], processing: [null, N, null], done: [null, null, N], failed: [null, null, N] }
      let n = 100
      for (const status of STATUSES) {
        const hash = h(++n)
        const res = await event(S.R1, hash, status, N)
        assert.equal(res.statusCode, 201, res.body)
        assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
        assert.equal(res.headers['cache-control'], 'no-store')
        const body = res.json()
        assert.deepEqual(Object.keys(body), ['schema', 'changed', 'record'])
        assert.equal(body.schema, 1)
        assert.equal(body.changed, true)
        const row = rowOf(S.R1, hash)
        assert.ok(row, 'запись создана')
        assert.equal(row.status, status)
        assert.deepEqual(dates(row), iso3(expected[status]), `создание «${status}»`)
        assertRecord(body.record, row)
        assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 1, 'одна строка на запись')
      }
    })

    it('запись есть: все 16 клеток «текущее × новое» — переход, повтор или 409, даты по событиям, повтор не меняет updatedAt', async () => {
      let n = 0
      for (const current of STATUSES) {
        for (const next of STATUSES) {
          const hash = h(++n)
          const label = `${current} → ${next}`
          for (const [i, [status, minutes]] of SETUP[current].entries()) {
            const res = await event(S.R1, hash, status, minutes)
            assert.equal(res.statusCode, i === 0 ? 201 : 200, `${label}: подготовка «${status}»: ${res.body}`)
            assert.equal(res.json().changed, true)
          }
          const before = rowOf(S.R1, hash)
          assert.equal(before.status, current)
          assert.deepEqual(dates(before), iso3(CURRENT_DATES[current]), `${label}: исходное состояние`)
          const res = await event(S.R1, hash, next, N)
          const expected = AFTER[current][next]
          const after = rowOf(S.R1, hash)
          if (expected === null) {
            const body = assertError(res, 409, 'OSP_PROCESSING_CONFLICT')
            assert.ok(body.error.includes(current), `${label}: текст называет текущий статус`)
            assert.deepEqual(after, before, `${label}: запись не изменилась`)
          } else if (expected === 'same') {
            assert.equal(res.statusCode, 200, `${label}: ${res.body}`)
            const body = res.json()
            assert.equal(body.changed, false)
            assert.deepEqual(after, before, `${label}: повтор ничего не меняет, at игнорируется`)
            assertRecord(body.record, after)
          } else {
            assert.equal(res.statusCode, 200, `${label}: ${res.body}`)
            const body = res.json()
            assert.equal(body.changed, true)
            assert.equal(after.status, next)
            assert.deepEqual(dates(after), iso3(expected), `${label}: даты по событиям`)
            assert.equal(after.createdUs, before.createdUs, `${label}: createdAt прежний`)
            assert.ok(BigInt(after.updatedUs) > BigInt(before.updatedUs), `${label}: updatedAt сменился`)
            assertRecord(body.record, after)
          }
        }
      }
      assert.equal(n, 16)
    })

    it('повтор события — 200 changed:false: запись и updatedAt прежние, at другой и даже запоздавший игнорируется; запись и чтение дают одну и ту же запись', async () => {
      const hash = h(300)
      const first = await event(S.R1, hash, 'processing', -20)
      assert.equal(first.statusCode, 201)
      const before = rowOf(S.R1, hash)
      for (const minutes of [-20, -5, -200]) {
        const res = await event(S.R1, hash, 'processing', minutes)
        assert.equal(res.statusCode, 200, res.body)
        assert.equal(res.json().changed, false)
        assert.deepEqual(res.json().record, first.json().record)
      }
      // Без at повтор не принимается вовсе (at обязателен): 400, запись прежняя.
      assertError(await put(S.R1, hash, { status: 'processing' }), 400, 'OSP_BAD_REQUEST')
      assert.deepEqual(rowOf(S.R1, hash), before)
      const item = (await requestLog(S.R1)).json().items.find((x) => x.corpusHash === hash)
      const { current, ...record } = item
      assert.equal(typeof current, 'boolean')
      assert.deepEqual(record, first.json().record)
    })

    it('at обязателен (решение владельца 23.12.2026): без at, at: null и пустое at — 400, записи нет; запоздавший повтор с исходным at — 409', async () => {
      const hash = h(310)
      const before = totalRows()
      for (const status of ['exported', 'processing', 'done', 'failed']) {
        for (const body of [{ status }, { status, at: null }, { status, at: '' }]) {
          const res = assertError(await put(S.R1, hash, body), 400, 'OSP_BAD_REQUEST')
          assert.match(res.error, /обязательн|RFC 3339/, JSON.stringify(body))
        }
      }
      assert.equal(totalRows(), before)
      assert.equal(rowOf(S.R1, hash), null)
      // Сценарий ревью: ответ на «в работе» потерян, обработка закончилась, клиент досылает «в работе» с тем же at — 409, «обработано» остаётся.
      assert.equal((await event(S.R1, hash, 'processing', -10)).statusCode, 201)
      assert.equal((await event(S.R1, hash, 'done', -2)).statusCode, 200)
      const done = rowOf(S.R1, hash)
      const late = assertError(await event(S.R1, hash, 'processing', -10), 409, 'OSP_PROCESSING_CONFLICT')
      assert.match(late.error, /запоздало/)
      assert.deepEqual(rowOf(S.R1, hash), done)
      assert.equal(done.status, 'done')
    })

    it('at: смещение пересчитывается в UTC, доли секунды усекаются до миллисекунд; ответ — UTC с миллисекундами', async () => {
      const cases = [
        ['2026-12-14T09:00:00+03:00', '2026-12-14T06:00:00.000Z'],
        ['2026-12-14T06:00:00Z', '2026-12-14T06:00:00.000Z'],
        ['2026-12-14T06:00:00.123456Z', '2026-12-14T06:00:00.123Z'],
        ['2026-12-14T00:30:00.9999-05:30', '2026-12-14T06:00:00.999Z'],
        ['2026-12-14T05:59:59.5Z', '2026-12-14T05:59:59.500Z'],
      ]
      for (const [value, expected] of cases) {
        const res = await put(S.R1, h(320), { status: 'exported', at: value })
        assert.ok([200, 201].includes(res.statusCode), `${value}: ${res.body}`)
        assert.equal(rowOf(S.R1, h(320)).exportedAt, expected, value)
        db.sql(`DELETE FROM ${TABLE} WHERE corpus_hash = '${h(320)}'`)
      }
    })

    it('at: без смещения, не время, 30 февраля, 24 часа, смещение больше суток, не строка — 400; запись не создаётся', async () => {
      const before = totalRows()
      const bad = ['2026-12-14T06:00:00', '2026-12-14 06:00:00Z', '2026-12-14', 'вчера', '', '2026-02-30T00:00:00Z', '2026-12-14T24:00:00Z',
        '2026-12-14T06:00:00+24:00', '2026-12-14T06:00:00+03:60', '2026-12-14T06:00Z', 1765692000000, true, {}, ['2026-12-14T06:00:00Z'], 'x'.repeat(65)]
      for (const value of bad) {
        const body = assertError(await put(S.R1, h(330), { status: 'exported', at: value }), 400, 'OSP_BAD_REQUEST')
        assert.ok(body.error.length > 0)
      }
      assert.equal(totalRows(), before)
    })

    it('at позже времени сервера больше чем на 5 минут — 400 (ровно +5 минут допустимо); в будущем относительно часов, а не базы', async () => {
      const before = totalRows()
      for (const offset of [5 * MIN + 1, 5 * MIN + 1000, 60 * MIN, 24 * 60 * MIN]) {
        const body = assertError(await put(S.R1, h(340), { status: 'exported', at: iso(T0 + offset) }), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /позже времени сервера/)
      }
      assert.equal(totalRows(), before)
      const edge = await put(S.R1, h(340), { status: 'exported', at: iso(T0 + 5 * MIN) })
      assert.equal(edge.statusCode, 201, edge.body)
      // Часы сервера ушли вперёд — то же время теперь не в будущем.
      clock.t = T0 + 20 * MIN
      assert.equal((await put(S.R1, h(341), { status: 'exported', at: iso(T0 + 15 * MIN) })).statusCode, 201)
    })

    it('at раньше создания заявки больше чем на 5 минут — 400, ровно на 5 минут допустимо; то же — часы сервера, отставшие от заявки', async () => {
      // R1 создана 2026-12-10T07:12:31.512345Z: граница — 07:07:31.512.
      const before = totalRows()
      const body = assertError(await put(S.R1, h(350), { status: 'exported', at: '2026-12-10T07:07:31.511Z' }), 400, 'OSP_BAD_REQUEST')
      assert.match(body.error, /раньше создания заявки/)
      assertError(await put(S.R1, h(350), { status: 'exported', at: '2026-12-01T00:00:00Z' }), 400, 'OSP_BAD_REQUEST')
      assert.equal(totalRows(), before)
      const edge = await put(S.R1, h(350), { status: 'exported', at: '2026-12-10T07:07:31.512Z' })
      assert.equal(edge.statusCode, 201, edge.body)
      assert.equal(rowOf(S.R1, h(350)).exportedAt, '2026-12-10T07:07:31.512Z')
      // Без at — 400 (at обязателен), записи нет.
      clock.t = Date.parse('2026-12-10T07:00:00Z')
      assertError(await put(S.R1, h(351), { status: 'exported' }), 400, 'OSP_BAD_REQUEST')
      assert.equal(rowOf(S.R1, h(351)), null)
    })

    it('запоздавшее событие — 409 processing_stale: at раньше последней даты записи; запись не меняется; равное время допустимо', async () => {
      const hash = h(360)
      await event(S.R1, hash, 'processing', -10)
      const before = rowOf(S.R1, hash)
      const body = assertError(await event(S.R1, hash, 'done', -11), 409, 'OSP_PROCESSING_CONFLICT')
      assert.match(body.error, /запоздало/)
      assert.deepEqual(rowOf(S.R1, hash), before)
      const equal = await event(S.R1, hash, 'done', -10)
      assert.equal(equal.statusCode, 200, equal.body)
      assert.equal(rowOf(S.R1, hash).status, 'done')

      // Запоздавший повтор «в работе» не откатывает «обработано».
      const other = h(361)
      await event(S.R1, other, 'processing', -20)
      await event(S.R1, other, 'done', -15)
      const done = rowOf(S.R1, other)
      assertError(await event(S.R1, other, 'processing', -17), 409, 'OSP_PROCESSING_CONFLICT')
      assert.deepEqual(rowOf(S.R1, other), done)
      assert.equal((await event(S.R1, other, 'processing', -14)).statusCode, 200, 'позже конца — повторная обработка допустима')
      assert.deepEqual(dates(rowOf(S.R1, other)), [null, at(-14), null])
    })

    it('недопустимый переход — 409 OSP_PROCESSING_CONFLICT с названием текущего статуса; даже запоздавшее событие в запрещённый статус — переход, а не «запоздало»', async () => {
      const hash = h(370)
      await event(S.R1, hash, 'done', -10)
      const body = assertError(await event(S.R1, hash, 'failed', -50), 409, 'OSP_PROCESSING_CONFLICT')
      assert.match(body.error, /done/)
      assert.doesNotMatch(body.error, /запоздало/)
      assertError(await event(S.R1, hash, 'exported', -5), 409, 'OSP_PROCESSING_CONFLICT')
      assert.equal(rowOf(S.R1, hash).status, 'done')
    })

    it('заявки нет — 404 OSP_NOT_FOUND с тем же текстом, что у GET /requests/:id; запись не создаётся; ID записи реестра и чужие ID — тоже 404', async () => {
      const missing = '99999999-0000-4000-8000-000000000999'
      const reference = assertError(await get(`/requests/${missing}`), 404, 'OSP_NOT_FOUND')
      const before = totalRows()
      for (const id of [missing, S.D1, S.P1, fid(0x101), S.obj]) {
        const body = assertError(await event(id, h(380), 'exported', -10), 404, 'OSP_NOT_FOUND')
        assert.equal(body.error, reference.error, `PUT ${id}: тот же текст`)
      }
      assert.equal(totalRows(), before)
      // Заявки нет — раньше, чем «раньше создания заявки», но позже ошибок входа.
      assertError(await put(missing, h(380), { status: 'exported', at: '2000-01-01T00:00:00Z' }), 404, 'OSP_NOT_FOUND')
      assertError(await put(missing, h(380), { status: 'exported', at: iso(T0 + 10 * MIN) }), 400, 'OSP_BAD_REQUEST')
    })

    it('удалённая и архивная заявка в охвате выгрузки: запись создаётся; ID в верхнем регистре — запись на тот же ID в нижнем', async () => {
      const res = await event(S.R2, h(390), 'exported', -10)
      assert.equal(res.statusCode, 201, res.body)
      assert.equal(res.json().record.requestId, S.R2)
      assert.ok(rowOf(S.R2, h(390)))
      const upper = await event(S.R3.toUpperCase(), h(391), 'exported', -10)
      assert.equal(upper.statusCode, 201, upper.body)
      assert.equal(upper.json().record.requestId, S.R3)
      assert.ok(rowOf(S.R3, h(391)))
    })

    it('хеш, которого у заявки сейчас нет, принимается; в журнале заявки он не «текущий»', async () => {
      const current = (await app.docReviewData.requestPackage(S.R4)).corpusHash
      assert.match(current, /^[0-9a-f]{64}$/)
      const unknown = h(395)
      assert.notEqual(unknown, current)
      assert.equal((await event(S.R4, unknown, 'processing', -10)).statusCode, 201)
      assert.equal((await event(S.R4, current, 'processing', -10)).statusCode, 201)
      const items = (await requestLog(S.R4)).json().items
      assert.equal(items.find((i) => i.corpusHash === unknown).current, false)
      assert.equal(items.find((i) => i.corpusHash === current).current, true)
    })
  })

  describe('ошибки входа: формат { error, code }; ключ проверяется раньше тела', () => {
    const OK = { status: 'exported', at: at(-10) }
    const hash = h(400)

    it('ID не UUID — 400 OSP_BAD_REQUEST; хеш из 63 и 65 знаков, в верхнем регистре, не из hex — 400', async () => {
      const before = totalRows()
      for (const id of ['abc', '123', 'f1f1f1f1-0000-4000-8000-0000000010f', 'f1f1f1f1-0000-4000-8000-0000000010f1x', '%20', 'null']) {
        const body = assertError(await put(id, hash, OK), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /UUID/)
      }
      const upper = hash.toUpperCase()
      const mixed = `${hash.slice(0, 63)}F`
      for (const value of [hash.slice(0, 63), `${hash}0`, upper, mixed, 'g'.repeat(64), '0'.repeat(32), `${hash.slice(0, 63)}%20`, '%2e'.repeat(21)]) {
        const body = assertError(await put(S.R1, value, OK), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /Хеш корпуса/)
      }
      assert.equal(totalRows(), before)
      assert.equal(rowOf(S.R1, hash), null)
      // Хеш в нижнем регистре не приводится, а отвергается — запись под верхним регистром не появилась.
      assert.equal(Number(db.sql(`SELECT count(*) FROM ${TABLE} WHERE upper(corpus_hash) = '${upper}'`)), 0)
    })

    it('тело: лишнее поле, неизвестный статус, нет статуса, не тот тип, массив, null, пустой объект — 400 с текстом про формат тела', async () => {
      const before = totalRows()
      const bodies = [
        { status: 'exported', extra: 1 }, { status: 'exported', at: at(-10), note: 'x' }, { status: 'started' }, { status: 'DONE' }, { status: '' },
        { status: null }, { status: 1 }, { status: ['done'] }, {}, { at: at(-10) }, [], [{ status: 'done' }], null, 'done', 5, true,
      ]
      for (const body of bodies) {
        const res = await put(S.R1, hash, undefined, { payload: JSON.stringify(body) })
        const answer = assertError(res, 400, 'OSP_BAD_REQUEST')
        assert.match(answer.error, /status/, JSON.stringify(body))
      }
      // Тело пустое при заголовке JSON.
      assertError(await put(S.R1, hash, undefined), 400, 'OSP_BAD_REQUEST')
      assertError(await put(S.R1, hash, undefined, { payload: '' }), 400, 'OSP_BAD_REQUEST')
      assert.equal(totalRows(), before)
    })

    it('не JSON: text/plain с JSON внутри и другие типы — 415 OSP_UNSUPPORTED_MEDIA_TYPE; нет типа — 415; тип JSON с параметром принимается', async () => {
      const before = totalRows()
      for (const contentType of ['text/plain', 'text/plain; charset=utf-8', 'application/xml', 'application/x-www-form-urlencoded', 'application/octet-stream', 'multipart/form-data; boundary=x']) {
        const body = assertError(await put(S.R1, hash, OK, { contentType }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
        assert.match(body.error, /application\/json/)
      }
      assertError(await put(S.R1, hash, undefined, { contentType: null, payload: JSON.stringify(OK) }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
      assert.equal(totalRows(), before)
      for (const [i, contentType] of ['application/json; charset=utf-8', 'Application/JSON'].entries()) {
        const res = await put(S.R1, h(401 + i), OK, { contentType })
        assert.equal(res.statusCode, 201, `${contentType}: ${res.body}`)
      }
    })

    it('битый JSON — 400 OSP_BAD_REQUEST «Тело — не JSON»; обрезанный, с лишней запятой, одиночные кавычки', async () => {
      const before = totalRows()
      for (const payload of ['{', '{"status": "done"', '{"status": "done",}', "{'status': 'done'}", 'status=done', '{"status":', 'NaN', '{"status":"done"}{']) {
        const body = assertError(await put(S.R1, hash, undefined, { payload }), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /не JSON/, payload)
      }
      assert.equal(totalRows(), before)
    })

    it('тело больше 1 КиБ — 413 OSP_PAYLOAD_TOO_LARGE; ровно 1024 байта ещё читается (и отвергается как тело по схеме)', async () => {
      const before = totalRows()
      const pad = (size) => {
        const head = '{"status":"done","at":"'
        const tail = '"}'
        return head + 'x'.repeat(size - head.length - tail.length) + tail
      }
      assert.equal(Buffer.byteLength(pad(1025)), 1025)
      const body = assertError(await put(S.R1, hash, undefined, { payload: pad(1025) }), 413, 'OSP_PAYLOAD_TOO_LARGE')
      assert.match(body.error, /1024/)
      assertError(await put(S.R1, hash, undefined, { payload: 'x'.repeat(100_000) }), 413, 'OSP_PAYLOAD_TOO_LARGE')
      assertError(await put(S.R1, hash, undefined, { payload: pad(1024) }), 400, 'OSP_BAD_REQUEST')
      assert.equal(totalRows(), before)
    })

    // План, разд. 3.3, «Порядок проверок»: ключ → ID заявки → хеш → тело (тип, размер, JSON, схема) → at. Неверный адрес отвечает про адрес,
    // даже если и тело негодное: клиент исправляет по одной ошибке за раз, в порядке плана.
    it('ID и хеш проверяются раньше тела: неверный адрес с битым JSON, чужим типом, большим телом и лишним полем — 400 про адрес, а не 415, 413 или про тело', async () => {
      const bodies = [
        { payload: '{', contentType: 'application/json' },
        { payload: JSON.stringify(OK), contentType: 'application/xml' },
        { payload: JSON.stringify(OK), contentType: 'text/plain' },
        { payload: 'x'.repeat(5000), contentType: 'application/json' },
        { payload: JSON.stringify({ ...OK, extra: 1 }), contentType: 'application/json' },
        { payload: JSON.stringify(OK), contentType: null },
      ]
      for (const { payload, contentType } of bodies) {
        const id = assertError(await put('abc', hash, undefined, { payload, contentType }), 400, 'OSP_BAD_REQUEST')
        assert.match(id.error, /UUID/, `${contentType}: ${payload.slice(0, 20)}`)
        const bad = assertError(await put(S.R1, hash.slice(1), undefined, { payload, contentType }), 400, 'OSP_BAD_REQUEST')
        assert.match(bad.error, /Хеш корпуса/, `${contentType}: ${payload.slice(0, 20)}`)
      }
      assert.equal(rowOf(S.R1, hash), null)
    })

    it('ключ проверяется раньше тела: без ключа, с чужим и с ключом другого вида битый JSON, чужой тип и большое тело — 401 и 403, а не 400, 415 и 413', async () => {
      const wrong = { 'x-api-key': 'osp_wrong-key-for-the-test' }
      const cases = [
        { payload: '{', contentType: 'application/json' },
        { payload: JSON.stringify(OK), contentType: 'text/plain' },
        { payload: 'x'.repeat(5000), contentType: 'application/json' },
        { payload: JSON.stringify({ ...OK, extra: 1 }), contentType: 'application/json' },
      ]
      for (const { payload, contentType } of cases) {
        assertError(await put(S.R1, hash, undefined, { key: null, payload, contentType }), 401, 'OSP_API_KEY_MISSING')
        assertError(await put(S.R1, hash, undefined, { key: null, payload, contentType, headers: wrong }), 401, 'OSP_API_KEY_INVALID')
        assertError(await put(S.R1, hash, undefined, { key: K.rates, payload, contentType }), 403, 'OSP_API_KEY_SCOPE')
        assertError(await put(S.R1, hash, undefined, { key: K.estimat, payload, contentType }), 403, 'OSP_API_KEY_SCOPE')
      }
      // С верным ключом те же тела — ошибки входа.
      assert.equal((await put(S.R1, hash, undefined, { payload: '{' })).statusCode, 400)
      assert.equal((await put(S.R1, hash, undefined, { payload: 'x'.repeat(5000) })).statusCode, 413)
      assert.equal(rowOf(S.R1, hash), null)
    })

    it('доступ: нет ключа, ключ только в ?key=, неверный, отозванный, ключ другого вида — 401 и 403 у всех трёх методов; ничего не пишется', async () => {
      const revoked = await issue('ПК отозванный')
      await app.apiKeys.revoke(revoked.key.id, actor, 'тест')
      const before = totalRows()
      const calls3 = [
        (opts) => put(S.R1, hash, OK, opts),
        (opts) => requestLog(S.R1, opts.key, opts),
        (opts) => summary('', opts.key, opts),
      ]
      for (const call of calls3) {
        assertError(await call({ key: null }), 401, 'OSP_API_KEY_MISSING')
        assertError(await call({ key: null, headers: { 'x-api-key': 'osp_wrong' } }), 401, 'OSP_API_KEY_INVALID')
        const rev = assertError(await call({ key: revoked }), 401, 'OSP_API_KEY_REVOKED')
        assert.equal(rev.error, REFUSALS.revoked)
        assertError(await call({ key: K.rates }), 403, 'OSP_API_KEY_SCOPE')
        assertError(await call({ key: K.estimat }), 403, 'OSP_API_KEY_SCOPE')
      }
      const query = await app.inject({ method: 'PUT', url: `${BASE}/requests/${S.R1}/processing/${hash}?key=${K.ok.secret}`, remoteAddress: nextIp(),
        headers: { 'content-type': 'application/json' }, payload: JSON.stringify(OK) })
      assertError(query, 401, 'OSP_API_KEY_MISSING')
      assert.equal(totalRows(), before)
    })

    it('методы, которых у журнала нет: POST, PATCH, DELETE, PUT на список и на журнал заявки — не 2xx, записей не появляется', async () => {
      const before = totalRows()
      const targets = [
        ['POST', `/requests/${S.R1}/processing/${hash}`], ['PATCH', `/requests/${S.R1}/processing/${hash}`], ['DELETE', `/requests/${S.R1}/processing/${hash}`],
        ['GET', `/requests/${S.R1}/processing/${hash}`], ['HEAD', `/requests/${S.R1}/processing/${hash}`],
        ['PUT', `/requests/${S.R1}/processing`], ['POST', `/requests/${S.R1}/processing`], ['DELETE', `/requests/${S.R1}/processing`],
        ['PUT', '/processing'], ['POST', '/processing'], ['DELETE', '/processing'], ['PATCH', '/processing'],
      ]
      for (const [method, url] of targets) {
        const res = await app.inject({ method, url: `${BASE}${url}`, headers: { ...withKey(K.ok), 'content-type': 'application/json' }, remoteAddress: nextIp(), payload: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(OK) })
        assert.ok(res.statusCode >= 400, `${method} ${url}: ${res.statusCode}`)
        assert.equal(res.headers['access-control-allow-origin'], undefined)
      }
      assert.equal(totalRows(), before)
    })
  })

  describe('гонки и отказы', () => {
    it('10 одновременных PUT одной записи: одна строка, ровно один ответ 201, остальные 200 changed:false', async () => {
      const hash = h(500)
      const results = await Promise.all(Array.from({ length: 10 }, () => event(S.R1, hash, 'exported', -10)))
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 200, 200, 201])
      assert.equal(results.filter((r) => r.json().changed === true).length, 1)
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 1)
      const records = results.map((r) => JSON.stringify(r.json().record))
      assert.equal(new Set(records).size, 1, 'во всех ответах одна и та же запись')
    })

    it('10 одновременных PUT одной записи с разными событиями: одна строка, итог допустим по таблице переходов, лишние — 409', async () => {
      const hash = h(501)
      await event(S.R1, hash, 'exported', -20)
      const statuses = ['processing', 'processing', 'done', 'failed', 'processing', 'done', 'failed', 'exported', 'processing', 'done']
      const results = await Promise.all(statuses.map((status) => event(S.R1, hash, status, -10)))
      for (const res of results) assert.ok([200, 409].includes(res.statusCode), res.body)
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 1)
      const row = rowOf(S.R1, hash)
      assert.ok(['processing', 'done', 'failed'].includes(row.status), row.status)
      // Состояние в базе согласовано со своими датами (ограничения таблицы не нарушены — запись не упала).
      assert.ok(results.every((r) => r.statusCode !== 500))
    })

    it('два ключа — две записи: одна заявка и один хеш, у каждого ключа своя строка и свой статус', async () => {
      const hash = h(510)
      const [a, b] = await Promise.all([event(S.R1, hash, 'exported', -10, { key: K.ok }), event(S.R1, hash, 'processing', -9, { key: K.other })])
      assert.equal(a.statusCode, 201, a.body)
      assert.equal(b.statusCode, 201, b.body)
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 2)
      assert.equal(rowOf(S.R1, hash, K.ok).status, 'exported')
      assert.equal(rowOf(S.R1, hash, K.other).status, 'processing')
      assert.equal(a.json().record.key.id, K.ok.key.id)
      assert.equal(b.json().record.key.id, K.other.key.id)
    })

    it('ключ отозван после проверки маршрутом (другим соединением): 401 OSP_API_KEY_INVALID «Ключ больше не действует», записи нет; журнал вызовов — key_changed', async () => {
      const key = await issue('ПК на отзыв')
      const hash = h(520)
      let ran = 0
      hooks.afterKeyCheck = () => { ran += 1; db.sql(`UPDATE osp_private.api_keys SET revoked_at = now(), revoked_by_name = 'тест' WHERE id = '${key.key.id}'`) }
      const res = await event(S.R1, hash, 'exported', -10, { key })
      const body = assertError(res, 401, 'OSP_API_KEY_INVALID')
      assert.match(body.error, /больше не действует/)
      assert.equal(ran, 1)
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 0, 'записи нет')
      const rows = await calls(key, 1)
      assert.deepEqual(rows, [{ resource: 'doc_review:processing_put', status: 401, rows: null, reason: 'key_changed' }])
      // После отзыва ключ не действует и на следующем запросе — уже по проверке маршрута.
      hooks.afterKeyCheck = null
      assertError(await event(S.R1, hash, 'exported', -10, { key }), 401, 'OSP_API_KEY_REVOKED')
    })

    it('ключ удалён из списка или срок истёк после проверки маршрутом — 401 key_changed, записи нет', async () => {
      // Смена раздела ключа (scopes) невозможна: триггер базы запрещает менять тип ключа, — поэтому только отзыв, удаление и срок.
      const cases = [
        ['удалён', (id) => `UPDATE osp_private.api_keys SET revoked_at = now(), deleted_at = now() WHERE id = '${id}'`],
        ['срок истёк', (id) => `UPDATE osp_private.api_keys SET expires_on = '2020-01-01' WHERE id = '${id}'`],
      ]
      for (const [name, sql] of cases) {
        const key = await issue(`ПК: ${name}`)
        const hash = h(530)
        hooks.afterKeyCheck = () => { db.sql(sql(key.key.id)) }
        const body = assertError(await event(S.R1, hash, 'exported', -10, { key }), 401, 'OSP_API_KEY_INVALID')
        assert.match(body.error, /больше не действует/, name)
        assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 0, `${name}: записи нет`)
      }
    })

    // Журнал вызовов при барьере записи не пишется (lib/apiKeys.js: logCall молчит при isReadOnly) — поэтому строку журнала с причиной
    // read_only в базе не увидеть: проверяем то, что маршрут передаёт хранилищу ключей (logCall), а строки базы — когда барьер снят.
    function spyOnLog(instance) {
      const seen = []
      const original = instance.apiKeys.logCall
      instance.apiKeys.logCall = (entry) => { seen.push({ resource: entry.resource, status: entry.status, rows: entry.rows, reason: entry.reason }); return original(entry) }
      return { seen, restore: () => { instance.apiKeys.logCall = original } }
    }

    it('барьер записи: файл-переключатель есть до запроса — 503 OSP_READONLY с Retry-After, транзакция не начинается; пропал — запись идёт', async () => {
      const guarded = await makeApp({ barrier: true })
      const key = await issue('ПК под барьером')
      const spy = spyOnLog(guarded)
      let transactions = 0
      hooks.afterKeyCheck = () => { transactions += 1 }
      fs.writeFileSync(guarded.barrierFile, '')
      try {
        const res = await event(S.R1, h(540), 'exported', -10, { key, target: guarded })
        const body = assertError(res, 503, 'OSP_READONLY')
        assert.match(body.error, /перенос данных/)
        assert.equal(res.headers['retry-after'], RETRY)
        assert.equal(transactions, 0, 'до транзакции: крючок внутри неё не вызван')
        assert.equal(dbRows(`corpus_hash = '${h(540)}'`).length, 0)
        // Чтение при барьере работает.
        assert.equal((await requestLog(S.R1, key, { target: guarded })).statusCode, 200)
        assert.equal((await summary('?limit=1', key, { target: guarded })).statusCode, 200)
      } finally { fs.rmSync(guarded.barrierFile, { force: true }) }
      const ok = await event(S.R1, h(540), 'exported', -10, { key, target: guarded })
      assert.equal(ok.statusCode, 201, ok.body)
      assert.equal(transactions, 1)
      spy.restore()
      assert.deepEqual(spy.seen.map((r) => [r.resource, r.status, r.reason ?? '']), [
        ['doc_review:processing_put', 503, 'read_only'], ['doc_review:processing_get', 200, ''], ['doc_review:processing_list', 200, ''],
        ['doc_review:processing_put', 201, ''],
      ])
      assert.deepEqual([spy.seen[0].rows, spy.seen[2].rows, spy.seen[3].rows], [null, 1, 1])
      // Барьер снят — строка журнала ключа пишется.
      assert.deepEqual((await calls(key, 1)).at(-1), { resource: 'doc_review:processing_put', status: 201, rows: 1, reason: '' })
    })

    it('барьер записи появился во время транзакции — перед COMMIT (крючок beforeCommit или afterKeyCheck): 503 OSP_READONLY, запись откатена', async () => {
      const guarded = await makeApp({ barrier: true })
      const key = await issue('ПК, барьер перед COMMIT')
      const spy = spyOnLog(guarded)
      try {
        for (const [name, hash, hook] of [['beforeCommit', h(550), 'beforeCommit'], ['afterKeyCheck', h(551), 'afterKeyCheck']]) {
          hooks[hook] = () => fs.writeFileSync(guarded.barrierFile, '')
          const res = await event(S.R1, hash, 'exported', -10, { key, target: guarded })
          assertError(res, 503, 'OSP_READONLY')
          assert.equal(res.headers['retry-after'], RETRY, name)
          assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 0, `${name}: запись откатена`)
          hooks[hook] = null
          fs.rmSync(guarded.barrierFile, { force: true })
        }
        // Барьер после изменения существующей записи: прежнее состояние сохраняется.
        const hash = h(552)
        assert.equal((await event(S.R1, hash, 'exported', -20, { key, target: guarded })).statusCode, 201)
        const before = rowOf(S.R1, hash, key)
        hooks.beforeCommit = () => fs.writeFileSync(guarded.barrierFile, '')
        assertError(await event(S.R1, hash, 'processing', -10, { key, target: guarded }), 503, 'OSP_READONLY')
        assert.deepEqual(rowOf(S.R1, hash, key), before)
      } finally { fs.rmSync(guarded.barrierFile, { force: true }); spy.restore() }
      assert.deepEqual(spy.seen.map((r) => [r.resource, r.status, r.reason ?? '']), [
        ['doc_review:processing_put', 503, 'read_only'], ['doc_review:processing_put', 503, 'read_only'],
        ['doc_review:processing_put', 201, ''], ['doc_review:processing_put', 503, 'read_only'],
      ])
    })

    it('временный отказ базы перед COMMIT — 503 OSP_UNAVAILABLE с Retry-After, записи нет, повтор того же PUT безопасен; ошибка кода — 500, записи нет', async () => {
      const hash = h(560)
      for (const code of ['57P01', '40001', '40P01', '57014']) {
        hooks.beforeCommit = () => { throw Object.assign(new Error('отказ базы'), { code }) }
        const res = await event(S.R1, hash, 'exported', -10)
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], RETRY, code)
        assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 0, `${code}: записи нет`)
      }
      hooks.beforeCommit = () => { throw new TypeError('ошибка кода') }
      assert.equal((await event(S.R1, hash, 'exported', -10)).statusCode, 500)
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 0)
      hooks.beforeCommit = null
      assert.equal((await event(S.R1, hash, 'exported', -10)).statusCode, 201, 'повтор после отказа')
      assert.equal(dbRows(`corpus_hash = '${hash}'`).length, 1)
    })

    // План, 3.3 п. 8: запись берёт заявку под FOR KEY SHARE и ключ под FOR SHARE и держит до COMMIT. Другое соединение в это время (крючок
    // beforeCommit, транзакция записи открыта) пробует то, что должно и не должно мешать; каждая проба откатывается, данные не меняются.
    it('запись держит заявку (FOR KEY SHARE) и ключ (FOR SHARE) до COMMIT: правка карточки не мешает, удаление заявки и отзыв ключа ждут (lock timeout)', async () => {
      const key = await issue('ПК для блокировок')
      const hash = h(580)
      const probe = (statement) => {
        try {
          db.sql(`\\set VERBOSITY sqlstate\nBEGIN;\nSET LOCAL lock_timeout = '400ms';\n${statement};\nROLLBACK`)
          return 'ok'
        } catch (err) {
          return String(err.message).includes('55P03') ? 'locked' : `ошибка: ${err.message}`
        }
      }
      const seen = {}
      hooks.beforeCommit = () => {
        seen.update = probe(`UPDATE public.doc_check_requests SET notes = 'правка во время записи журнала' WHERE id = '${S.R5}'`)
        seen.delete = probe(`DELETE FROM public.doc_check_requests WHERE id = '${S.R5}'`)
        seen.revoke = probe(`UPDATE osp_private.api_keys SET revoked_at = now() WHERE id = '${key.key.id}'`)
        seen.rename = probe(`UPDATE osp_private.api_keys SET name = 'другое имя' WHERE id = '${key.key.id}'`)
      }
      const res = await event(S.R5, hash, 'exported', -10, { key })
      assert.equal(res.statusCode, 201, res.body)
      assert.deepEqual(seen, { update: 'ok', delete: 'locked', revoke: 'locked', rename: 'locked' })
      assert.ok(rowOf(S.R5, hash, key), 'запись зафиксирована')
      // Заявка и ключ на месте, данные не менялись.
      assert.equal(Number(db.sql(`SELECT count(*) FROM public.doc_check_requests WHERE id = '${S.R5}' AND notes IS NULL`)), 1)
      assert.equal((await get('/me', key)).statusCode, 200)
      // Повтор без изменений (строка не пишется) держит заявку так же: проверка «заявка есть» не отстаёт от записи.
      for (const name of Object.keys(seen)) delete seen[name]
      const again = await event(S.R5, hash, 'exported', -10, { key })
      assert.equal(again.statusCode, 200, again.body)
      assert.equal(again.json().changed, false)
      assert.deepEqual(seen, { update: 'ok', delete: 'locked', revoke: 'locked', rename: 'locked' })
    })

    it('выгрузка выключена (OSP_DOC_REVIEW не включён или нет настройки): 503 с Retry-After у трёх методов, с ключом и без; запись не создаётся', async () => {
      const before = totalRows()
      for (const docReview of [{ enabled: false }, null]) {
        const off = await makeApp({ docReview })
        for (const headers of [{ key: K.ok }, { key: null }, { key: null, headers: { 'x-api-key': 'osp_wrong' } }]) {
          const opts = { target: off, ...headers }
          for (const res of [await put(S.R1, h(570), { status: 'exported', at: at(-10) }, opts), await requestLog(S.R1, headers.key, opts), await summary('', headers.key, opts)]) {
            const body = assertError(res, 503, 'OSP_UNAVAILABLE')
            assert.equal(body.error, 'Выгрузка заявок выключена на сервере')
            assert.equal(res.headers['retry-after'], RETRY)
          }
        }
      }
      assert.equal(totalRows(), before)
    })
  })

  describe('журнал заявки: GET /requests/:id/processing', () => {
    beforeEach(() => resetJournal())

    it('записи обоих ключей с названием ключа и mine; название со знаком «@» — null; ровно поля плана; ключа и почты в ответе нет', async () => {
      const hash = h(600)
      await event(S.R5, hash, 'exported', -30, { key: K.ok })
      await event(S.R5, hash, 'processing', -29, { key: K.other })
      await event(S.R5, h(601), 'done', -28, { key: K.atname })
      const res = await requestLog(S.R5, K.ok)
      assert.equal(res.statusCode, 200, res.body)
      assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['schema', 'requestId', 'corpusHash', 'items', 'truncated'])
      assert.equal(body.schema, 1)
      assert.equal(body.requestId, S.R5)
      assert.equal(body.truncated, false)
      assert.equal(body.items.length, 3)
      for (const item of body.items) assert.deepEqual(Object.keys(item), [...RECORD_FIELDS, 'current'])
      const by = (key) => body.items.find((i) => i.key.id === key.key.id)
      assert.deepEqual(by(K.ok).key, { id: K.ok.key.id, name: 'ПК юриста ОСП, к. 305', mine: true })
      assert.deepEqual(by(K.other).key, { id: K.other.key.id, name: 'Другой ПК', mine: false })
      assert.deepEqual(by(K.atname).key, { id: K.atname.key.id, name: null, mine: false }, 'название с «@» не отдаётся')
      assert.deepEqual([by(K.ok).status, by(K.other).status, by(K.atname).status], ['exported', 'processing', 'done'])
      assert.ok(!res.body.includes('user@example.invalid') && !res.body.includes(K.ok.secret))
      // То же с другим ключом: mine переходит к его записи.
      const other = (await requestLog(S.R5, K.other)).json()
      assert.deepEqual(other.items.map((i) => i.key.mine).sort(), [false, false, true])
      assert.equal(other.items.find((i) => i.key.mine).key.id, K.other.key.id)
      // Каждая запись ответа равна строке базы.
      for (const item of body.items) {
        const row = rowOf(S.R5, item.corpusHash, { key: { id: item.key.id } })
        assert.equal(item.status, row.status)
        assert.deepEqual([item.exportedAt, item.startedAt, item.finishedAt, item.createdAt, item.updatedAt], [...dates(row), row.createdAt, row.updatedAt])
      }
    })

    it('порядок — новые сверху (updatedAt, затем id); у записей с равным updated_at — по возрастанию id', async () => {
      const hashes = [h(610), h(611), h(612), h(613)]
      for (const hash of hashes) await event(S.R5, hash, 'exported', -20)
      db.sql(`UPDATE ${TABLE} SET updated_at = CASE corpus_hash
        WHEN '${hashes[0]}' THEN '2026-12-20T10:00:00.500Z'::timestamptz WHEN '${hashes[1]}' THEN '2026-12-21T10:00:00Z'::timestamptz
        WHEN '${hashes[2]}' THEN '2026-12-21T10:00:00Z'::timestamptz ELSE '2026-12-19T10:00:00Z'::timestamptz END`)
      const rows = dbRows()
      const expected = [...rows].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1))
      const items = (await requestLog(S.R5)).json().items
      assert.deepEqual(items.map((i) => i.corpusHash), expected.map((r) => r.corpusHash))
      assert.deepEqual(items.map((i) => i.updatedAt), ['2026-12-21T10:00:00.000Z', '2026-12-21T10:00:00.000Z', '2026-12-20T10:00:00.500Z', '2026-12-19T10:00:00.000Z'])
      // Свежая запись — наверху.
      assert.equal((await event(S.R5, hashes[3], 'processing', -10)).statusCode, 200)
      assert.equal((await requestLog(S.R5)).json().items[0].corpusHash, hashes[3])
    })

    it('current: после нового файла заявки верхний corpusHash новый, у прежней записи current:false, у записи на новый хеш — true; хеш равен хешу пакета и индекса', async () => {
      const before = (await app.docReviewData.requestPackage(S.R4)).corpusHash
      await event(S.R4, before, 'done', -30)
      let log = (await requestLog(S.R4)).json()
      assert.equal(log.corpusHash, before)
      assert.deepEqual(log.items.map((i) => [i.corpusHash, i.current]), [[before, true]])
      // Новый файл заявки — новая версия корпуса.
      db.seed.file({ owner: S.R4, id: fid(0x402), name: 'Допсоглашение.docx', category: 'general', sha256: 'c'.repeat(64) })
      fresh()
      const pack = (await get(`/requests/${S.R4}`)).json()
      const index = (await get('/index')).json()
      const after = pack.corpusHash
      assert.match(after, /^[0-9a-f]{64}$/)
      assert.notEqual(after, before)
      assert.equal(index.requests.find((r) => r.id === S.R4).corpusHash, after, 'индекс и пакет называют один хеш')
      log = (await requestLog(S.R4)).json()
      assert.equal(log.corpusHash, after, 'верхний corpusHash — новый')
      assert.deepEqual(log.items.map((i) => [i.corpusHash, i.current]), [[before, false]], 'прежняя запись больше не текущая')
      assert.equal((await event(S.R4, after, 'exported', -20)).statusCode, 201)
      log = (await requestLog(S.R4)).json()
      assert.deepEqual(log.items.map((i) => [i.corpusHash, i.current]), [[after, true], [before, false]])
      // Файл убрали — вернулся прежний хеш, прежняя запись снова текущая.
      db.sql(`DELETE FROM public.s3_documents WHERE id = '${fid(0x402)}'`)
      fresh()
      log = (await requestLog(S.R4)).json()
      assert.equal(log.corpusHash, before)
      assert.deepEqual(log.items.map((i) => [i.corpusHash, i.current]), [[after, false], [before, true]])
    })

    it('truncated: при малом пределе (requestLogLimit) — первые записи и признак; ровно на пределе — false; предел по умолчанию — 1000', async () => {
      const small = await makeApp({ processing: { requestLogLimit: 2 } })
      for (const n of [620, 621, 622]) await event(S.R5, h(n), 'exported', -20)
      let res = (await requestLog(S.R5, K.ok, { target: small })).json()
      assert.equal(res.items.length, 2)
      assert.equal(res.truncated, true)
      const all = (await requestLog(S.R5)).json().items.map((i) => i.corpusHash)
      assert.deepEqual(res.items.map((i) => i.corpusHash), all.slice(0, 2), 'остались самые новые')
      db.sql(`DELETE FROM ${TABLE} WHERE corpus_hash = '${h(622)}'`)
      res = (await requestLog(S.R5, K.ok, { target: small })).json()
      assert.deepEqual([res.items.length, res.truncated], [2, false])
      // По умолчанию — 1000 записей на заявку.
      db.sql(`INSERT INTO ${TABLE} (request_id, corpus_hash, api_key_id, status, exported_at, created_at, updated_at)
        SELECT '${S.R5}', encode(sha256(convert_to('много-' || g, 'UTF8')), 'hex'), '${K.ok.key.id}', 'exported', '2026-12-01T00:00:00Z', now(),
          '2026-12-01T00:00:00Z'::timestamptz + g * interval '1 second' FROM generate_series(1, 1001) g`)
      res = (await requestLog(S.R5)).json()
      assert.deepEqual([res.items.length, res.truncated], [1000, true])
      // Ровно на пределе (1000 записей) — признака нет.
      db.sql(`DELETE FROM ${TABLE} WHERE id IN (SELECT id FROM ${TABLE} WHERE request_id = '${S.R5}' ORDER BY updated_at LIMIT 3)`)
      assert.equal(dbRows(`request_id = '${S.R5}'`).length, 1000)
      res = (await requestLog(S.R5)).json()
      assert.deepEqual([res.items.length, res.truncated], [1000, false])
    })

    it('ключ убран из списка (мягко) — записи остаются, название прежнее; ключ удалён из базы или заявка удалена — записи уходят каскадом', async () => {
      const soft = await issue('ПК убран из списка')
      await event(S.R5, h(640), 'done', -10, { key: soft })
      await app.apiKeys.remove(soft.key.id, actor)
      const item = (await requestLog(S.R5)).json().items.find((i) => i.corpusHash === h(640))
      assert.deepEqual(item.key, { id: soft.key.id, name: 'ПК убран из списка', mine: false }, 'название ключа прежнее, запись на месте')
      assert.equal((await summary()).json().items.filter((i) => i.key.id === soft.key.id).length, 1)
      assertError(await event(S.R5, h(641), 'done', -10, { key: soft }), 401, 'OSP_API_KEY_REVOKED')
      // Физическое удаление ключа и заявки.
      const hard = await issue('ПК на физическое удаление')
      await event(S.R5, h(642), 'done', -10, { key: hard })
      db.sql(`DELETE FROM osp_private.api_keys WHERE id = '${hard.key.id}'`)
      assert.equal(rowOf(S.R5, h(642), hard), null, 'каскад от ключа')
      const lone = db.seed.request({ id: 'e6e6e6e6-0000-4000-8000-0000000010e6', number: 1060, type: 'dp', status: 'new', createdAt: '2026-12-09T10:00:00Z' })
      await event(lone, h(643), 'done', -10)
      assert.equal(dbRows(`request_id = '${lone}'`).length, 1)
      db.sql(`DELETE FROM public.doc_check_requests WHERE id = '${lone}'`)
      assert.equal(dbRows(`request_id = '${lone}'`).length, 0, 'каскад от заявки')
      assertError(await requestLog(lone), 404, 'OSP_NOT_FOUND')
    })

    it('ID не UUID — 400 OSP_BAD_REQUEST, заявки нет — 404 OSP_NOT_FOUND с тем же текстом, что у GET /requests/:id; удалённая заявка читается; пустой журнал — items: []', async () => {
      const missing = '99999999-0000-4000-8000-000000000999'
      for (const id of ['abc', '123', 'null', 'f1f1f1f1-0000-4000-8000-0000000010f1x']) assertError(await requestLog(id), 400, 'OSP_BAD_REQUEST')
      const reference = assertError(await get(`/requests/${missing}`), 404, 'OSP_NOT_FOUND')
      for (const id of [missing, S.D1, S.P1]) assert.equal(assertError(await requestLog(id), 404, 'OSP_NOT_FOUND').error, reference.error)
      await event(S.R2, h(630), 'failed', -20)
      const deleted = await requestLog(S.R2)
      assert.equal(deleted.statusCode, 200, deleted.body)
      assert.equal(deleted.json().items.length, 1)
      const empty = (await requestLog(S.R3.toUpperCase())).json()
      assert.deepEqual([empty.requestId, empty.items, empty.truncated], [S.R3, [], false])
      assert.match(empty.corpusHash, /^[0-9a-f]{64}$/)
    })
  })

  describe('сводка: GET /processing', () => {
    // Восемь записей разных статусов у трёх заявок и двух ключей.
    const SEED = [
      [() => S.R1, 1, 'exported', 'ok'], [() => S.R1, 2, 'processing', 'ok'], [() => S.R1, 3, 'done', 'ok'], [() => S.R2, 1, 'failed', 'ok'],
      [() => S.R3, 1, 'exported', 'ok'], [() => S.R1, 1, 'processing', 'other'], [() => S.R2, 2, 'done', 'other'], [() => S.R3, 2, 'done', 'ok'],
    ]
    const NUMBERS = () => ({ [S.R1]: 1051, [S.R2]: 1052, [S.R3]: 1050 })
    const identity = (item) => `${item.requestId}/${item.corpusHash}/${item.key.id}`
    const dbOrder = () => dbRows().map((r) => `${r.requestId}/${r.corpusHash}/${r.keyId}`)

    async function fill() {
      resetJournal()
      for (const [request, n, status, who] of SEED) {
        const res = await event(request(), h(700 + n), status, -10, { key: who === 'ok' ? K.ok : K.other })
        assert.equal(res.statusCode, 201, res.body)
      }
      assert.equal(totalRows(), SEED.length)
    }
    // Все страницы подряд.
    async function pages(query, key = K.ok) {
      const items = []
      const sizes = []
      let cursor = null
      for (let i = 0; i < 60; i++) {
        const res = await summary(`?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, key)
        assert.equal(res.statusCode, 200, res.body)
        const body = res.json()
        assert.deepEqual(Object.keys(body), ['schema', 'items', 'next'])
        items.push(...body.items)
        sizes.push(body.items.length)
        cursor = body.next
        if (cursor === null) return { items, sizes }
      }
      throw new Error('страницы не кончились')
    }

    it('без параметров: все записи всех ключей по возрастанию updatedAt; поля записи плюс number заявки; ключ с «@» — null; next: null', async () => {
      await fill()
      const res = await summary()
      assert.equal(res.statusCode, 200, res.body)
      assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
      assert.equal(res.headers['cache-control'], 'no-store')
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['schema', 'items', 'next'])
      assert.equal(body.schema, 1)
      assert.equal(body.next, null)
      assert.deepEqual(body.items.map(identity), dbOrder())
      for (const item of body.items) {
        assert.deepEqual(Object.keys(item), [...RECORD_FIELDS, 'number'])
        assert.equal(item.number, NUMBERS()[item.requestId], 'номер заявки')
        assert.equal(item.key.mine, item.key.id === K.ok.key.id)
        assert.ok(!('current' in item), 'признака current у сводки нет')
      }
      const names = new Set(body.items.map((i) => i.key.name))
      assert.deepEqual([...names].sort(), ['Другой ПК', 'ПК юриста ОСП, к. 305'])
      // Другой ключ видит те же записи, mine — его.
      const other = (await summary('', K.other)).json()
      assert.deepEqual(other.items.map(identity), body.items.map(identity))
      assert.deepEqual(other.items.filter((i) => i.key.mine).map((i) => i.key.id), [K.other.key.id, K.other.key.id])
      const atname = await issue('ПК Петров p@example.invalid')
      await event(S.R3, h(799), 'exported', -10, { key: atname })
      assert.equal((await summary()).json().items.find((i) => i.key.id === atname.key.id).key.name, null)
    })

    it('status: один, несколько через запятую, все четыре, повтор значения; неизвестный, пустой и составной — 400', async () => {
      await fill()
      const statusOf = async (query) => (await pages(query)).items.map((i) => i.status).sort()
      assert.deepEqual(await statusOf('status=done'), ['done', 'done', 'done'])
      assert.deepEqual(await statusOf('status=exported'), ['exported', 'exported'])
      assert.deepEqual(await statusOf('status=failed'), ['failed'])
      assert.deepEqual(await statusOf('status=done,failed'), ['done', 'done', 'done', 'failed'])
      assert.deepEqual(await statusOf('status=failed,processing,exported'), ['exported', 'exported', 'failed', 'processing', 'processing'])
      assert.deepEqual(await statusOf('status=exported,processing,done,failed'), SEED.map((s) => s[2]).sort())
      assert.deepEqual(await statusOf('status=done,done'), ['done', 'done', 'done'])
      assert.deepEqual(await statusOf(`status=${encodeURIComponent('done, failed')}`), ['done', 'done', 'done', 'failed'])
      for (const value of ['finished', 'DONE', 'done,finished', 'done,', ',done', '', ',', 'done;failed', 'done%20failed', '%27']) {
        const body = assertError(await summary(`?status=${value}`), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /status/, value)
      }
      assertError(await summary('?status=done&status=failed'), 400, 'OSP_BAD_REQUEST')
    })

    it('since: updatedAt не меньше since (граница входит); со смещением, без смещения и не время — 400; сочетается со status и страницами', async () => {
      await fill()
      const rows = dbRows()
      const stamps = ['2026-12-20T10:00:00.000Z', '2026-12-20T10:00:00.000Z', '2026-12-20T10:00:00.000Z', '2026-12-20T10:00:01.000Z', '2026-12-20T10:00:01.000Z',
        '2026-12-20T10:00:01.500Z', '2026-12-20T10:00:02.000Z', '2026-12-20T10:00:03.000Z']
      rows.forEach((row, i) => db.sql(`UPDATE ${TABLE} SET updated_at = '${stamps[i]}' WHERE id = '${row.id}'`))
      const count = async (query) => (await pages(query)).items.length
      const enc = encodeURIComponent
      assert.equal(await count(`since=${enc('2026-12-20T10:00:00.000Z')}`), 8)
      assert.equal(await count(`since=${enc('2026-12-20T10:00:01.000Z')}`), 5, 'граница входит')
      assert.equal(await count(`since=${enc('2026-12-20T13:00:01+03:00')}`), 5, 'смещение пересчитывается')
      assert.equal(await count(`since=${enc('2026-12-20T10:00:01.001Z')}`), 3)
      assert.equal(await count(`since=${enc('2026-12-20T10:00:03.000Z')}`), 1)
      assert.equal(await count(`since=${enc('2026-12-20T10:00:03.001Z')}`), 0)
      assert.equal(await count(`since=${enc('2026-12-20T10:00:01Z')}&limit=1`), 5, 'страницы по одной записи')
      const done = await pages(`since=${enc('2026-12-20T10:00:01.000Z')}&status=done`)
      assert.deepEqual(done.items.map((i) => i.status), done.items.map(() => 'done'))
      assert.deepEqual(done.items.map(identity), dbRows(`status = 'done' AND updated_at >= '2026-12-20T10:00:01Z'`).map((r) => `${r.requestId}/${r.corpusHash}/${r.keyId}`))
      const empty = (await summary(`?since=${enc('2027-01-01T00:00:00Z')}`)).json()
      assert.deepEqual([empty.items, empty.next], [[], null])
      for (const value of ['2026-12-20T10:00:00', '2026-12-20', 'вчера', '', '1765692000', '2026-02-30T00:00:00Z', '2026-12-20T10:00:00+25:00']) {
        const body = assertError(await summary(`?since=${enc(value)}`), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /since/, value)
      }
    })

    it('курсор при равных updated_at: все записи ровно по одному разу при любом размере страницы; микросекунды различают записи в одну миллисекунду', async () => {
      await fill()
      const rows = dbRows()
      // Пять записей с одним и тем же updated_at, две — в ту же миллисекунду, но разные микросекунды, одна — позже.
      const stamps = ['2026-12-20T10:00:00.123456Z', '2026-12-20T10:00:00.123456Z', '2026-12-20T10:00:00.123456Z', '2026-12-20T10:00:00.123456Z',
        '2026-12-20T10:00:00.123456Z', '2026-12-20T10:00:00.123789Z', '2026-12-20T10:00:00.123001Z', '2026-12-21T10:00:00Z']
      rows.forEach((row, i) => db.sql(`UPDATE ${TABLE} SET updated_at = '${stamps[i]}' WHERE id = '${row.id}'`))
      const expected = dbOrder()
      assert.equal(new Set(expected).size, 8)
      for (const limit of [1, 2, 3, 4, 5, 7, 8, 9]) {
        const { items, sizes } = await pages(`limit=${limit}`)
        assert.deepEqual(items.map(identity), expected, `limit=${limit}: порядок и полнота`)
        assert.equal(new Set(items.map(identity)).size, 8, `limit=${limit}: без повторов`)
        assert.ok(sizes.every((n, i) => (i < sizes.length - 1 ? n === limit : n >= 1 && n <= limit)), `limit=${limit}: ${sizes}`)
      }
      // Курсор — строка; последняя страница — next: null, в том числе когда записи кончились ровно на границе страницы.
      const first = (await summary('?limit=4')).json()
      assert.equal(typeof first.next, 'string')
      assert.match(first.next, /^[A-Za-z0-9_-]+$/)
      const second = (await summary(`?limit=4&cursor=${encodeURIComponent(first.next)}`)).json()
      assert.equal(second.items.length, 4)
      assert.equal(second.next, null, 'записи кончились ровно на границе страницы')
      // Курсор у второго ключа тот же: он не привязан к ключу.
      assert.deepEqual((await summary(`?limit=4&cursor=${encodeURIComponent(first.next)}`, K.other)).json().items.map(identity), second.items.map(identity))
      // Запись, изменённая между страницами, переезжает в конец и читается снова ровно один раз (опрос «что изменилось»).
      const next = (await summary('?limit=3')).json()
      const touched = next.items[0]
      const NEXT = { exported: 'processing', processing: 'done', done: 'processing', failed: 'processing' }
      const moved = await event(touched.requestId, touched.corpusHash, NEXT[touched.status], -5, { key: touched.key.id === K.ok.key.id ? K.ok : K.other })
      assert.equal(moved.statusCode, 200, moved.body)
      const rest = (await summary(`?limit=100&cursor=${encodeURIComponent(next.next)}`)).json().items.map(identity)
      assert.equal(rest.filter((x) => x === identity(touched)).length, 1, 'изменённая запись пришла в хвосте один раз')
    })

    it('курсор: не от нашей сводки, обрезанный, с лишними знаками — 400; пустой — 400', async () => {
      await fill()
      const good = (await summary('?limit=2')).json().next
      assert.ok(good)
      const forged = [
        '', 'abc', good.slice(0, -2), `${good}A`, `${good}=`, `${good}!`, Buffer.from('12345.not-a-uuid').toString('base64url'),
        Buffer.from(`abc.${S.R1}`).toString('base64url'), Buffer.from(`1.${S.R1}.1`).toString('base64url'), Buffer.from(`-5.${S.R1}`).toString('base64url'),
        'A'.repeat(200), Buffer.from(`1765692000000000.${S.R1.toUpperCase()}`).toString('base64url'),
      ]
      for (const cursor of forged) {
        const body = assertError(await summary(`?cursor=${encodeURIComponent(cursor)}`), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /cursor/, cursor)
      }
      // Настоящая форма курсора с другим числом работает как позиция: всё после неё.
      const manual = Buffer.from(`1766000000000000.${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`).toString('base64url')
      assert.equal((await summary(`?cursor=${encodeURIComponent(manual)}`)).statusCode, 200)
    })

    it('limit: 1…1000 — число записей; 0, 1001, abc, -1, 1.5, пусто, пять знаков — 400; по умолчанию — 500 и далее по курсору', async () => {
      await fill()
      const enc = encodeURIComponent
      const one = (await summary('?limit=1')).json()
      assert.equal(one.items.length, 1)
      assert.equal(typeof one.next, 'string')
      assert.equal((await summary('?limit=1000')).json().items.length, 8)
      assert.equal((await summary('?limit=8')).json().next, null)
      assert.equal((await summary('?limit=7')).json().items.length, 7)
      for (const value of ['0', '1001', '10000', '99999', 'abc', '-1', '1.5', '', ' ', '1e3', '0x10', '+5', '5%20']) {
        const body = assertError(await summary(`?limit=${enc(value)}`), 400, 'OSP_BAD_REQUEST')
        assert.match(body.error, /limit/, value)
      }
      // Много записей: предел по умолчанию.
      db.sql(`INSERT INTO ${TABLE} (request_id, corpus_hash, api_key_id, status, exported_at, created_at, updated_at)
        SELECT '${S.R1}', encode(sha256(convert_to('сводка-' || g, 'UTF8')), 'hex'), '${K.third.key.id}', 'exported', '2026-12-01T00:00:00Z', now(),
          '2026-12-01T00:00:00Z'::timestamptz + g * interval '1 second' FROM generate_series(1, 1001) g`)
      const total = totalRows()
      assert.equal(total, 1009)
      const def = (await summary()).json()
      assert.equal(def.items.length, 500, 'по умолчанию — 500')
      assert.equal(typeof def.next, 'string')
      assert.equal((await summary('?limit=1000')).json().items.length, 1000)
      const all = await pages('limit=1000')
      assert.equal(all.items.length, total)
      assert.equal(new Set(all.items.map(identity)).size, total)
      assert.deepEqual(all.sizes, [1000, 9])
      resetJournal()
    })

    it('неизвестный параметр и повтор параметра — 400; пустая сводка — items: [] и next: null', async () => {
      await fill()
      for (const query of ['?foo=1', '?status=done&foo=1', '?Status=done', '?limit=1&limit=2', '?since=2026-12-20T10:00:00Z&since=2026-12-21T10:00:00Z', '?cursor=a&cursor=b',
        '?status=done&status=done', '?limit[]=1', '?status[0]=done', '?key=abc', '?offset=1', '?page=2']) {
        assertError(await summary(query), 400, 'OSP_BAD_REQUEST')
      }
      resetJournal()
      assert.deepEqual((await summary()).json(), { schema: 1, items: [], next: null })
      assert.deepEqual((await summary('?status=done&limit=3')).json(), { schema: 1, items: [], next: null })
    })
  })

  describe('журнал не меняет данные (критерий передачи)', () => {
    // Всё, что видит программа на ПК: ETag и тело индекса, hash и corpusHash каждого пакета заявки, hash пакетов записей реестра.
    async function snapshot() {
      fresh()
      const indexRes = await get('/index')
      assert.equal(indexRes.statusCode, 200, indexRes.body)
      const index = indexRes.json()
      const requests = {}
      for (const item of index.requests) {
        const pack = (await get(`/requests/${item.id}`)).json()
        requests[item.id] = { hash: pack.hash, corpusHash: pack.corpusHash, indexHash: item.hash, indexCorpusHash: item.corpusHash }
        assert.match(pack.corpusHash, /^[0-9a-f]{64}$/)
        assert.equal(pack.corpusHash, item.corpusHash, 'индекс и пакет: один corpusHash')
        assert.equal(pack.hash, item.hash)
      }
      const contracts = {}
      for (const item of index.contracts) contracts[item.id] = (await get(`/contracts/${item.id}`)).json().hash
      return { etag: indexRes.headers.etag, index: indexRes.body, requests, contracts, tables: digest() }
    }

    it('до и после серии записей и чтений со сбросом кеша равны ETag индекса, hash и corpusHash пакетов заявок, hash записей и отпечатки таблиц', async () => {
      resetJournal()
      const before = await snapshot()
      assert.ok(Object.keys(before.requests).length >= 5 && Object.keys(before.contracts).length >= 2)
      const ids = Object.keys(before.requests)
      // Серия: создание, переходы, повторы, 409, запоздавшие, чужой ключ, удалённая заявка, хеш, которого у заявки нет.
      let n = 0
      for (const id of ids) {
        const hash = before.requests[id].corpusHash
        for (const [status, minutes] of [['exported', -30], ['processing', -20], ['processing', -20], ['done', -10], ['exported', -5], ['failed', -5], ['processing', -1]]) {
          const res = await event(id, hash, status, minutes)
          assert.ok([200, 201, 409].includes(res.statusCode), res.body)
        }
        assert.equal((await event(id, h(800 + ++n), 'failed', -3, { key: K.other })).statusCode, 201)
        await requestLog(id)
      }
      await summary('?limit=3')
      await summary(`?status=done&since=${encodeURIComponent('2026-12-01T00:00:00Z')}`)
      clock.t += 61_000
      assert.ok(totalRows() >= ids.length * 2, 'записи журнала появились')
      const after = await snapshot()
      assert.equal(after.etag, before.etag, 'ETag индекса')
      assert.equal(after.index, before.index, 'тело индекса')
      assert.deepEqual(after.requests, before.requests, 'hash и corpusHash пакетов заявок')
      assert.deepEqual(after.contracts, before.contracts, 'hash пакетов записей реестра')
      assert.equal(after.tables, before.tables, 'заявки (включая updated_at), история, документы, договоры, обсуждение, отметки о прочтении')
      // Отпечатки включают сами заявки целиком, но убедимся отдельно в самых чувствительных: updated_at заявок, история и документы.
      for (const table of ['doc_check_requests', 'doc_check_request_audit_log', 's3_documents', 'contracts']) {
        assert.ok(after.tables.split('\n').some((line) => line.startsWith(`${table}|`)), table)
      }
    })

    it('удаление записей журнала и каскад (заявка, ключ) тоже не трогают данные других заявок: индекс прежний', async () => {
      const before = await snapshot()
      await event(S.R3, h(850), 'done', -10)
      const key = await issue('ПК на удаление')
      await event(S.R3, h(851), 'done', -10, { key })
      db.sql(`DELETE FROM osp_private.api_keys WHERE id = '${key.key.id}'`)
      assert.equal(rowOf(S.R3, h(851), key), null, 'каскад от ключа')
      resetJournal()
      const after = await snapshot()
      assert.equal(after.etag, before.etag)
      assert.equal(after.tables, before.tables)
    })
  })

  describe('журнал вызовов ключа и предел запросов', () => {
    it('строки doc_review:processing_put | processing_get | processing_list: код ответа, rows, причины bad_param, not_found, processing_conflict, processing_stale', async () => {
      resetJournal()
      const key = await issue('ПК для журнала вызовов')
      const missing = '99999999-0000-4000-8000-000000000999'
      const hashA = h(900)
      const hashB = h(901)
      const o = { key }
      await event(S.R1, hashA, 'exported', -20, o) //                                         put 201 rows 1
      await event(S.R1, hashA, 'exported', -20, o) //                                         put 200 rows 1 (повтор)
      await event(S.R1, hashA, 'processing', -10, o) //                                       put 200 rows 1
      await event(S.R1, hashB, 'done', -10, o) //                                             put 201
      await event(S.R1, hashB, 'exported', -5, o) //                                          put 409 processing_conflict
      await event(S.R1, hashA, 'done', -11, o) //                                             put 409 processing_stale
      await event(missing, hashA, 'exported', -10, o) //                                      put 404 not_found rows 0
      await put(S.R1, hashA.slice(1), { status: 'done' }, o) //                               put 400 bad_param
      await put(S.R1, hashA, { status: 'done', extra: 1 }, o) //                              put 400 bad_param
      await put(S.R1, hashA, undefined, { ...o, payload: '{' }) //                            put 400 bad_param (битый JSON)
      await put(S.R1, hashA, { status: 'done' }, { ...o, contentType: 'text/plain' }) //      put 415 bad_param
      await put(S.R1, hashA, undefined, { ...o, payload: ` ${'x'.repeat(2000)}` }) //        put 413 bad_param
      await put(S.R1, hashA, { status: 'done', at: iso(T0 + 10 * MIN) }, o) //                put 400 bad_param (будущее)
      await requestLog(S.R1, key) //                                                          get 200 rows = число записей заявки
      await requestLog('abc', key) //                                                         get 400 bad_param
      await requestLog(missing, key) //                                                       get 404 not_found rows 0
      await summary('', key) //                                                               list 200 rows = все записи
      await summary('?limit=1', key) //                                                       list 200 rows 1
      await summary('?limit=0', key) //                                                       list 400 bad_param
      const rowsOfR1 = dbRows(`request_id = '${S.R1}'`).length
      const rows = await calls(key, 19)
      assert.deepEqual(asSet(rows), asSet([
        { resource: 'doc_review:processing_put', status: 201, rows: 1, reason: '' },
        { resource: 'doc_review:processing_put', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:processing_put', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:processing_put', status: 201, rows: 1, reason: '' },
        { resource: 'doc_review:processing_put', status: 409, rows: null, reason: 'processing_conflict' },
        { resource: 'doc_review:processing_put', status: 409, rows: null, reason: 'processing_stale' },
        { resource: 'doc_review:processing_put', status: 404, rows: 0, reason: 'not_found' },
        { resource: 'doc_review:processing_put', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_put', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_put', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_put', status: 415, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_put', status: 413, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_put', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_get', status: 200, rows: rowsOfR1, reason: '' },
        { resource: 'doc_review:processing_get', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:processing_get', status: 404, rows: 0, reason: 'not_found' },
        { resource: 'doc_review:processing_list', status: 200, rows: totalRows(), reason: '' },
        { resource: 'doc_review:processing_list', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:processing_list', status: 400, rows: null, reason: 'bad_param' },
      ]))
      assert.equal(rowsOfR1, 2)
      assert.ok(!db.sql(`SELECT concat_ws('|', resource, status, row_count, ip, reason) FROM osp_private.api_key_calls WHERE key_id = '${key.key.id}'`).includes(key.secret), 'ключа в журнале нет')
    })

    it('общий предел docReviewPerKey — 429 с Retry-After и причиной rate_limit у трёх методов, записи нет; PUT расходует одну единицу предела, а не две', async () => {
      const limited = await makeApp({ limits: { docReviewPerKey: { max: 3, windowMs: 60_000 } } })
      const key = await issue('ПК с малым пределом')
      const hash = h(910)
      const o = { key, target: limited }
      // Проверка ключа — один раз на запрос: PUT расходует одну единицу предела (при двух расходах третий запрос уже получил бы 429).
      const first = await event(S.R3, hash, 'exported', -20, o)
      const second = await event(S.R3, hash, 'processing', -10, o)
      const third = await event(S.R3, hash, 'done', -5, o)
      assert.deepEqual([first.statusCode, second.statusCode, third.statusCode], [201, 200, 200], [first.body, second.body, third.body].join('\n'))
      const blocked = await event(S.R3, hash, 'processing', -1, o)
      assertError(blocked, 429, 'OSP_RATE_LIMIT')
      assert.equal(blocked.headers['retry-after'], RETRY)
      assert.equal(rowOf(S.R3, hash, key).status, 'done', 'отказанное событие не записано')
      assertError(await requestLog(S.R3, key, { target: limited }), 429, 'OSP_RATE_LIMIT')
      assertError(await summary('', key, { target: limited }), 429, 'OSP_RATE_LIMIT')
      assertError(await put(S.R3, hash, undefined, { ...o, payload: '{' }), 429, 'OSP_RATE_LIMIT')
      // Предел — на ключ: другой ключ работает.
      assert.equal((await event(S.R3, hash, 'exported', -20, { key: K.other, target: limited })).statusCode, 201)
      const rows = await calls(key, 7)
      assert.deepEqual(asSet(rows), asSet([
        { resource: 'doc_review:processing_put', status: 201, rows: 1, reason: '' }, { resource: 'doc_review:processing_put', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:processing_put', status: 200, rows: 1, reason: '' }, { resource: 'doc_review:processing_put', status: 429, rows: null, reason: 'rate_limit' },
        { resource: 'doc_review:processing_get', status: 429, rows: null, reason: 'rate_limit' }, { resource: 'doc_review:processing_list', status: 429, rows: null, reason: 'rate_limit' },
        { resource: 'doc_review:processing_put', status: 429, rows: null, reason: 'rate_limit' },
      ]))
      // Каждый метод тратит ровно одну единицу: GET тоже.
      const fresh3 = await issue('ПК, единица на запрос')
      const lim = { key: fresh3, target: limited }
      assert.equal((await requestLog(S.R3, fresh3, lim)).statusCode, 200)
      assert.equal((await summary('', fresh3, lim)).statusCode, 200)
      assert.equal((await event(S.R3, h(911), 'exported', -10, lim)).statusCode, 201)
      assert.equal((await requestLog(S.R3, fresh3, lim)).statusCode, 429)
    })
  })

  // Последним: таблица журнала удаляется и возвращается настоящей миграцией (записи при этом теряются).
  describe('таблицы журнала нет (миграция 20270406 не применена)', () => {
    it('PUT, журнал заявки и сводка — 503 OSP_UNAVAILABLE с Retry-After, причина schema_missing; индекс, пакет заявки и me работают; после миграции методы оживают', async () => {
      const key = await issue('ПК без таблицы')
      db.sql(`DROP TABLE ${TABLE}`)
      try {
        const results = [
          await event(S.R1, h(950), 'exported', -10, { key }),
          await requestLog(S.R1, key),
          await summary('', key),
          await summary('?status=done&limit=5', key),
        ]
        for (const res of results) {
          const body = assertError(res, 503, 'OSP_UNAVAILABLE')
          assert.equal(body.error, 'Сервис временно недоступен, повторите через минуту')
          assert.equal(res.headers['retry-after'], RETRY)
        }
        // Остальные методы выгрузки не затронуты.
        assert.equal((await get('/me', key)).statusCode, 200)
        assert.equal((await get('/index', key)).statusCode, 200)
        assert.equal((await get(`/requests/${S.R1}`, key)).statusCode, 200)
        assert.equal((await get(`/contracts/${S.D1}`, key)).statusCode, 200)
        // Ошибки входа отвечают как прежде: таблицу они не читают.
        assertError(await put('abc', h(950), { status: 'exported' }, { key }), 400, 'OSP_BAD_REQUEST')
        assertError(await requestLog('abc', key), 400, 'OSP_BAD_REQUEST')
        const rows = (await calls(key, 10)).filter((r) => r.resource.startsWith('doc_review:processing_'))
        assert.deepEqual(asSet(rows), asSet([
          { resource: 'doc_review:processing_put', status: 503, rows: null, reason: 'schema_missing' }, { resource: 'doc_review:processing_get', status: 503, rows: null, reason: 'schema_missing' },
          { resource: 'doc_review:processing_list', status: 503, rows: null, reason: 'schema_missing' }, { resource: 'doc_review:processing_list', status: 503, rows: null, reason: 'schema_missing' },
          { resource: 'doc_review:processing_put', status: 400, rows: null, reason: 'bad_param' }, { resource: 'doc_review:processing_get', status: 400, rows: null, reason: 'bad_param' },
        ]))
        // В журнале службы — только код ошибки схемы, без текста запроса и ключа.
        const text = logs.join('\n')
        assert.ok(text.includes('no journal table'))
        assert.ok(!text.includes(key.secret))
      } finally {
        db.sql(MIGRATION)
      }
      assert.equal(totalRows(), 0)
      assert.equal((await event(S.R1, h(950), 'exported', -10, { key })).statusCode, 201)
      assert.equal((await requestLog(S.R1, key)).json().items.length, 1)
      assert.equal((await summary('', key)).json().items.length, 1)
    })
  })
})
