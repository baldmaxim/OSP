// Сквозной прогон «настоящий сервер — настоящая программа на ПК» (ТЗ «API выгрузки заявок ДП/ДС», раздел 6; план, п. 4, этап 9).
// Всё настоящее, кроме хранилища файлов:
//   • приложение osp-api (buildApp, config.docReview.enabled = true), слушает 127.0.0.1:<случайный порт>;
//   • тестовая база выгрузки (tests/osp-api/lib/doc-review-db.mjs: Docker PostgreSQL 17, настоящие миграции заявок и реестра) и таблицы
//     ключей и журнала обработки ИИ из настоящих миграций 20261111, 20270320, 20270327 и 20270406; ключ выпускает настоящее хранилище
//     ключей (раздел doc_review);
//   • поддельное хранилище S3 (tests/doc-sync/lib/fake-s3.mjs) со счётчиком вызовов и внедрением обрыва посреди тела;
//   • настоящий цикл программы clients/doc-sync (runOnce/runLoop: клиент API, буфер, раскладка, шаг 0, очередь ИИ) во временную папку;
//     ключ — внедряемое хранилище секрета, адрес — http://127.0.0.1:<порт>.
// Сценарии идут подряд на одних данных (каждый опирается на состояние предыдущего):
//   1. первая выгрузка: раскладка по ТЗ 5.5, число файлов = числу на портале без черновиков обсуждения, хеши равны на трёх сторонах,
//      очередь ИИ пуста (ctx.initial);   2. повтор без изменений: 304 на индекс, ни одного скачивания;
//   3. новое сообщение с вложением (настоящие триггеры базы): переписка, вложение, очередь ИИ;
//   4. замена файла (удаление строки и объекта + новая загрузка): прежний — в «9. Редакции», новый — в разделе, история;
//   5. обрыв посреди тела: следующий цикл докачивает (Range, If-Range, 206), байты равны SHA-256 из пакета, нет дублей и .part;
//   6. изменение связи с реестром: хеши меняются, карточки и раздел 5 обновляются без повторных скачиваний;
//   7. отзыв ключа: 401 OSP_API_KEY_REVOKED, опрос остановлен (status.json), данные не тронуты.
// Поле corpusHash (журнал обработки ИИ): программа 1.0.0 его не использует, но принимает вместе с пакетом заявки. Каждая проверка хешей
// (assertHashes) сверяет у каждой заявки corpusHash индекса, пакета с сервера и принятого в буфер пакета, а также пересчёт «как на ПК»
// из пакета заявки и пакетов записей реестра в буфере (docReviewCorpus.js, corpusFromPackages).
// Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from '../osp-api/lib/doc-review-db.mjs'
import { SECRET, projectKey } from '../osp-api/lib/tokens.mjs'
import { stateHash as serverStateHash, etagOf as serverEtagOf } from '../../server/osp-api/src/lib/docReviewHash.js'
import { corpusFromPackages, corpusHashOf } from '../../server/osp-api/src/lib/docReviewCorpus.js'
import { stateHash as clientStateHash, etagOf as clientEtagOf } from '../../clients/doc-sync/lib/hash.js'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { EXIT, runLoop, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { fakeS3 } from './lib/fake-s3.mjs'
import { baseConfig, fakeSleep, makeDirs, treeOf } from './lib/helpers.mjs'

const BASE = '/api/doc-review/v1'
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
// Детерминированные «случайные» байты нужной длины: у каждого файла своё содержимое.
const bytesOf = (label, length) => {
  const out = Buffer.alloc(length)
  let block = crypto.createHash('sha256').update(label).digest()
  for (let i = 0; i < length; i += block.length) {
    block.copy(out, i, 0, Math.min(block.length, length - i))
    block = crypto.createHash('sha256').update(block).digest()
  }
  return out
}
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

describe('Сквозной прогон: настоящий osp-api, настоящая база, поддельный S3, настоящий цикл программы на ПК', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let sdb
  let app
  let port
  let dirs
  let s3
  let secret
  let config
  let paths
  const S = {}
  const F = {}
  const K = {}
  const http = []
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad09', name: 'Администратор Тест' }
  const OBJECT_FOLDER = '1. Кинг'
  const CP_NAME = 'ООО «Тест-НордФасад»'

  // ── Помощники ──────────────────────────────────────────────────────────────────────────────────
  const asEmployee = (fn) => db.withRealTriggers(() => sdb.write({ userId: S.lawyer, email: 'lawyer1@example.invalid' }, fn))
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
  const syncDir = () => path.join(dirs.root, '.sync')
  const entityOf = (kind, id) => readJson(path.join(syncDir(), 'entities', `${kind}-${id}.json`))
  const requestDir = (number, label) => path.join(dirs.root, OBJECT_FOLDER, CP_NAME, `ID ${number} — ${label}`)
  const read = (...parts) => fs.readFileSync(path.join(...parts))
  const text = (...parts) => read(...parts).toString('utf8')
  const status = () => readJson(paths.statusFile)
  const aiQueue = () => {
    const file = path.join(syncDir(), 'ai-queue.json')
    return fs.existsSync(file) ? readJson(file).items : []
  }
  const partsLeft = () => (fs.existsSync(path.join(syncDir(), 'parts')) ? fs.readdirSync(path.join(syncDir(), 'parts')) : [])

  // Файл портала: объект в поддельном S3 и строка s3_documents с настоящими размером, SHA-256 и отпечатком объекта.
  function portalFile({ owner, name, bytes, category = 'general', ownerType = 'doc_check_request', mime = DOCX, uploadedBy = null, at = '2026-12-10T07:15:02.004Z' }) {
    const id = db.id('fil')
    const key = `e2e/${id}`
    const etag = s3.put(key, bytes)
    db.seed.file({ owner, ownerType, id, name, category, size: bytes.length, mime, sha256: sha256(bytes), etag, key, at, uploadedBy })
    return { id, key, etag, bytes, name, sha: sha256(bytes) }
  }

  // Число файлов заявки на портале без черновиков обсуждения (вложение обсуждения — только если оно есть в сообщении).
  const portalFileCount = (requestId) => Number(db.sql(`SELECT count(*) FROM public.s3_documents d
    WHERE d.owner_type = 'doc_check_request' AND d.owner_id = '${requestId}'
      AND (d.doc_category <> 'doc_check_chat' OR EXISTS (SELECT 1 FROM public.doc_check_request_comments c
        WHERE c.request_id = d.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id))))`))

  // Журнал вызовов ключа из базы (запись идёт после ответа): ждём, пока отпустит хранилище ключей.
  async function journal(key = K.ok) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    await app.apiKeys.idle()
    return db.sql(`SELECT resource, status, coalesce(reason, '') FROM osp_private.api_key_calls WHERE key_id = '${key.key.id}' ORDER BY id`)
      .split('\n').filter(Boolean).map((line) => { const [resource, code, reason] = line.split('|'); return { resource, status: Number(code), reason } })
  }

  // Один цикл программы: кеш индекса сброшен (не ждём 60 с), счётчики сервера и хранилища обнулены, чтобы видеть только этот цикл.
  async function sync({ clear = true } = {}) {
    if (clear) app.docReviewData.clearCache()
    http.length = 0
    s3.reset()
    const before = (await journal()).length
    const out = await runOnce({ config, paths, secret, sleep: fakeSleep(), apiOptions: { maxPerMinute: null } })
    const rows = (await journal()).slice(before)
    return { out, http: [...http], s3: [...s3.calls], journal: rows }
  }
  const downloads = (run) => run.http.filter((r) => /\/files\//.test(r.url) && r.method === 'GET')
  const fileCalls = (run) => run.journal.filter((r) => r.resource === 'doc_review:file')

  // Хеши трёх сторон для всех элементов индекса: индекс сервера (и тот, что принят в буфер), поле hash пакета с сервера и хеш,
  // пересчитанный программой (и независимо — этим тестом обоими модулями: серверным и клиентским).
  async function assertHashes() {
    const server = await app.docReviewData.index()
    const stored = readJson(path.join(syncDir(), 'index.json'))
    assert.deepEqual(stored.index, server.body, 'индекс в буфере программы равен индексу сервера')
    assert.equal(stored.etag, serverEtagOf(server.body))
    assert.equal(stored.etag, clientEtagOf(server.body), 'ETag индекса: серверная и клиентская функции дают одно значение')
    for (const [kind, list] of [['request', server.body.requests], ['contract', server.body.contracts]]) {
      for (const item of list) {
        const entity = entityOf(kind, item.id)
        const pkg = kind === 'request' ? await app.docReviewData.requestPackage(item.id) : await app.docReviewData.contractPackage(item.id)
        assert.equal(pkg.hash, item.hash, `${kind} ${item.id}: hash пакета = хеш индекса`)
        assert.equal(entity.package.hash, item.hash, `${kind} ${item.id}: принятый программой пакет`)
        assert.equal(entity.hash, item.hash, `${kind} ${item.id}: хеш, пересчитанный программой при приёме`)
        assert.equal(clientStateHash(entity.package), item.hash, `${kind} ${item.id}: клиентская функция хеша от принятого пакета`)
        assert.equal(serverStateHash(entity.package), item.hash, `${kind} ${item.id}: серверная функция хеша от принятого пакета`)
      }
    }
    // corpusHash заявок: индекс, пакет с сервера и принятый в буфер пакет — одно значение, оно же получается пересчётом «как на ПК».
    // У записей реестра поля нет ни в индексе, ни в пакете.
    const contractOnPc = (id) => (fs.existsSync(path.join(syncDir(), 'entities', `contract-${id}.json`)) ? entityOf('contract', id).package : null)
    for (const item of server.body.requests) {
      const entity = entityOf('request', item.id)
      const pkg = await app.docReviewData.requestPackage(item.id)
      assert.match(item.corpusHash, /^[0-9a-f]{64}$/, `заявка ${item.id}: corpusHash индекса — 64 знака в нижнем регистре`)
      assert.equal(pkg.corpusHash, item.corpusHash, `заявка ${item.id}: corpusHash пакета = corpusHash индекса`)
      assert.equal(entity.package.corpusHash, item.corpusHash, `заявка ${item.id}: corpusHash принятого в буфер пакета = corpusHash элемента GET /index`)
      assert.equal(corpusHashOf(corpusFromPackages(entity.package, contractOnPc)), item.corpusHash, `заявка ${item.id}: пересчёт «как на ПК» из буфера`)
      assert.ok(!('corpusHash' in entity.package.request), `заявка ${item.id}: поле лежит вне request (иначе сработал бы триггер card)`)
    }
    for (const item of server.body.contracts) {
      assert.ok(!('corpusHash' in item) && !('corpusHash' in entityOf('contract', item.id).package), `запись ${item.id}: corpusHash у записей реестра не отдаётся`)
    }
    return server.body
  }

  // Слепок содержимого корня архива (вместе с буфером): имя → SHA-256.
  function snapshotRoot() {
    const out = {}
    const walk = (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`)
        else out[`${prefix}${entry.name}`] = sha256(fs.readFileSync(full))
      }
    }
    walk(dirs.root, '')
    return out
  }

  before(async () => {
    const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    const { DEFAULT_LIMITS } = await import(path.join(SERVER, 'src', 'lib', 'limits.js'))
    db = await startDocReviewDb()
    sdb = await db.serverDb()
    // 20270406 — журнал обработки ИИ по хешу корпуса: программа 1.0.0 его не читает и не пишет, а corpusHash считается без этой таблицы;
    // миграция входит в стенд, чтобы база была такой же, как после выкладки (методы журнала работают на ней, на прежних сценариях — без записей).
    for (const file of ['20261111_api_keys.sql', '20270320_estimat_api_key_scope.sql', '20270327_api_keys_doc_review.sql', '20270406_doc_check_request_processing.sql']) {
      db.sql(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', file), 'utf8'))
    }
    assert.equal(db.sql(`SELECT to_regclass('osp_private.doc_check_request_processing')`).trim(), 'osp_private.doc_check_request_processing', 'миграция 20270406 применена в стенде')
    // Заготовка схемы даёт s3_documents только служебное правило по строкам; в проде файлы заявки видит и пишет вошедший сотрудник
    // (права проверяют триггеры s3_documents_doc_check_guard и сообщения). Здесь — то же правило для вошедшего: иначе триггер
    // сообщения не увидит вложение, а сотрудник не сможет заменить файл через настоящие триггеры истории.
    db.sql(`CREATE POLICY e2e_authenticated ON public.s3_documents FOR ALL TO PUBLIC
      USING ((SELECT osp_private.role_in('authenticated'))) WITH CHECK ((SELECT osp_private.role_in('authenticated')))`)
    s3 = fakeS3()
    dirs = makeDirs()
    const seed = db.seed

    // ── Данные портала (синтетика) ─────────────────────────────────────────────────────────────
    S.obj = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = seed.counterparty({ name: CP_NAME, inn: '7700000000' })
    S.lawyer = seed.employee({ role: 'lawyer', fullName: 'Юрист Первый', email: 'lawyer1@example.invalid', docCheck: 'edit' })
    // R1 — ДС в работе: документ, понятийное соглашение, сообщение со скриншотом и черновик вложения (в пакет не попадает), история.
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', priority: 'high', object: S.obj,
      counterparty: S.cp, assignees: [S.lawyer], docNumber: '3', docDate: '2026-12-10', notes: 'Примечание к заявке' })
    F.ds = portalFile({ owner: S.R1, name: 'ДС № 3.docx', bytes: bytesOf('ds3', 3300), uploadedBy: S.lawyer })
    F.concept = portalFile({ owner: S.R1, name: 'Понятийное соглашение.pdf', bytes: bytesOf('concept', 2100), category: 'doc_check_concept_agreement', mime: 'application/pdf' })
    F.shot = portalFile({ owner: S.R1, name: 'Скриншот.png', bytes: bytesOf('shot', 1500), category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T07:59:00.000Z' })
    F.draft = portalFile({ owner: S.R1, name: 'черновик.png', bytes: bytesOf('draft', 900), category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T08:30:00.000Z' })
    seed.message({ request: S.R1, at: '2026-12-11T08:00:00.000Z', authorId: S.lawyer, authorName: 'Юрист Первый', body: 'Замечания во вложении', files: [F.shot.id] })
    seed.history({ request: S.R1, at: '2026-12-10T07:12:31.512Z', event: 'created', field: null, old: null, next: null, description: 'Заявка создана' })
    seed.history({ request: S.R1, at: '2026-12-11T07:40:10.250Z' })
    // R2 — ДП: два одноимённых файла с разным содержимым (оба должны лечь в папку, ни один не перезаписан).
    S.R2 = seed.request({ id: 'a2a2a2a2-0000-4000-8000-0000000010a2', number: 1052, type: 'dp', status: 'new', object: S.obj, counterparty: S.cp, createdAt: '2026-12-09T06:00:00Z' })
    F.sheetA = portalFile({ owner: S.R2, name: 'Ведомость.docx', bytes: bytesOf('sheet-a', 1800), at: '2026-12-10T08:00:00.000Z' })
    F.sheetB = portalFile({ owner: S.R2, name: 'Ведомость.docx', bytes: bytesOf('sheet-b', 1900), at: '2026-12-10T08:05:00.000Z' })
    // R3 — «Заключение ДП»: архивная и удалённая, без объекта и контрагента, без файлов — тоже в индексе.
    S.R3 = seed.request({ id: 'b3b3b3b3-0000-4000-8000-0000000010b3', number: 1050, type: 'dp_conclusion', status: 'done', createdAt: '2026-10-01T00:00:00Z',
      archivedAt: '2026-12-11T00:00:00Z', deletedAt: '2026-12-12T00:00:00Z' })
    // Реестр: основной договор P1 и ДС D1, созданный из заявки R1. Q1 без связи с заявками — вне выгрузки.
    S.P1 = seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', date: '2026-06-01', subject: 'Основной договор', object: S.obj, counterparties: [S.cp] })
    S.D1 = seed.contract({ id: '00000001-0000-4000-8000-0000000000d1', type: 'ds_extra', number: '3', date: '2026-12-10', subject: 'Устройство навесного фасада',
      object: S.obj, counterparties: [S.cp], parent: S.P1, request: S.R1 })
    S.Q1 = seed.contract({ id: '33333333-0000-4000-8000-0000000000c1', type: 'dp', number: '99-26', object: S.obj })
    F.p1 = portalFile({ owner: S.P1, ownerType: 'contract', name: 'Договор 15-26.pdf', bytes: bytesOf('p1', 2600), mime: 'application/pdf' })
    F.d1 = portalFile({ owner: S.D1, ownerType: 'contract', name: 'ДС 3.pdf', bytes: bytesOf('d1', 2400), mime: 'application/pdf' })
    F.q1 = portalFile({ owner: S.Q1, ownerType: 'contract', name: 'Чужой договор.pdf', bytes: bytesOf('q1', 700), mime: 'application/pdf' })
    seed.appendix({ contract: S.D1, sortOrder: 1, name: 'ПСДЦ' })

    // ── Настоящее приложение osp-api на случайном порту ────────────────────────────────────────
    app = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'http://s3.test', bucket: 'osp-test', region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' },
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0, docReview: { enabled: true },
      },
      deps: { ...defaultDeps, createS3: () => s3, docReview: {} },
      limits: { ...DEFAULT_LIMITS, docReviewPerKey: { max: 100000, windowMs: 60_000 } },
      logger: { level: 'silent' },
    })
    // Журнал запросов программы к порталу: что и с какими заголовками она спрашивала, что получила.
    app.addHook('onRequest', async (request) => {
      http.push({ method: request.method, url: request.url, ifNoneMatch: request.headers['if-none-match'] ?? null, range: request.headers.range ?? null,
        ifRange: request.headers['if-range'] ?? null, status: null, contentRange: null })
    })
    app.addHook('onResponse', async (request, reply) => {
      const entry = [...http].reverse().find((r) => r.method === request.method && r.url === request.url && r.status === null)
      if (entry) { entry.status = reply.statusCode; entry.contentRange = reply.getHeader('content-range') ?? null }
    })
    await app.ready()
    await app.listen({ host: '127.0.0.1', port: 0 })
    port = app.server.address().port
    K.ok = await app.apiKeys.issue({ actor, name: 'ПК юриста ОСП, к. 305', scopes: ['doc_review'] })

    // ── Программа на ПК: настоящие настройки и внедряемое хранилище секрета ────────────────────
    secret = createMemorySecretStore(K.ok.secret)
    paths = resolvePaths({ dataDir: dirs.dataDir })
    config = baseConfig({ apiBase: `http://127.0.0.1:${port}${BASE}`, root: dirs.root, objectFolders: { [S.obj]: OBJECT_FOLDER }, downloads: 4 })
  })

  after(async () => {
    try { await app?.close() } catch { /* закрыто */ }
    await db?.stop()
    dirs?.cleanup()
  })

  it('1. Первая выгрузка: раскладка по ТЗ 5.5, число файлов, хеши на трёх сторонах, очередь ИИ пуста', async () => {
    const run = await sync()
    assert.equal(run.out.exitCode, EXIT.OK, JSON.stringify(run.out.result?.errors))
    assert.equal(run.out.outcome, 'complete')
    assert.equal(run.out.result.firstSync, true)
    const index = await assertHashes()

    // Индекс: столько же заявок, сколько на доске (все этапы, архивные и удалённые), и записи реестра в охвате.
    assert.equal(index.requests.length, Number(db.sql('SELECT count(*) FROM public.doc_check_requests')))
    assert.deepEqual(index.requests.map((r) => r.number).sort(), [1050, 1051, 1052])
    assert.deepEqual(index.contracts.map((c) => c.id).sort(), [S.D1, S.P1].sort(), 'запись Q1 без связи с заявками в выгрузку не входит')
    assert.equal(run.out.result.counts.accepted, 5)
    assert.equal(run.out.result.errors.length, 0)

    // Раскладка заявки R1.
    const r1 = requestDir(1051, 'ДС')
    const p1 = await app.docReviewData.contractPackage(S.P1)
    const d1 = await app.docReviewData.contractPackage(S.D1)
    const p1Folder = `ДП № 15-26 от 01.06.2026 (ID ${p1.contract.displayId})`
    const d1Folder = `ДС № 3 от 10.12.2026 (ID ${d1.contract.displayId})`
    assert.deepEqual(treeOf(r1), [
      '0. Карточка заявки.md',
      '1. Понятийное соглашение/Понятийное соглашение.pdf',
      '2. Загружаемые документы/ДС № 3.docx',
      '3. Обсуждение/Вложения/Скриншот.png',
      '3. Обсуждение/Переписка.md',
      '4. История изменений/История изменений.md',
      `5. Основания и согласования/${d1Folder}/0. Запись реестра.md`,
      `5. Основания и согласования/${d1Folder}/ДС 3.pdf`,
      `5. Основания и согласования/${p1Folder}/0. Запись реестра.md`,
      `5. Основания и согласования/${p1Folder}/Договор 15-26.pdf`,
    ].sort())
    for (const dir of ['6. Проверка ИИ', '9. Редакции']) assert.ok(fs.statSync(path.join(r1, dir)).isDirectory(), dir)
    // Байты — те, что лежали в хранилище: SHA-256 из пакета совпал, подмены нет.
    assert.equal(sha256(read(r1, '2. Загружаемые документы', 'ДС № 3.docx')), F.ds.sha)
    assert.equal(sha256(read(r1, '1. Понятийное соглашение', 'Понятийное соглашение.pdf')), F.concept.sha)
    assert.equal(sha256(read(r1, '3. Обсуждение', 'Вложения', 'Скриншот.png')), F.shot.sha)
    assert.equal(sha256(read(r1, '5. Основания и согласования', d1Folder, 'ДС 3.pdf')), F.d1.sha)
    assert.equal(sha256(read(r1, '5. Основания и согласования', p1Folder, 'Договор 15-26.pdf')), F.p1.sha)
    assert.ok(!treeOf(r1).some((f) => f.includes('черновик')), 'черновик вложения обсуждения не выгружается')
    assert.match(text(r1, '3. Обсуждение', 'Переписка.md'), /Замечания во вложении/)
    assert.match(text(r1, '0. Карточка заявки.md'), /Примечание к заявке/)

    // Число файлов у заявки = числу файлов на портале без черновиков обсуждения.
    const filesOnDisk = (dir) => treeOf(dir).filter((f) => /^(1\.|2\.|3\. Обсуждение\/Вложения)/.test(f)).length
    for (const [id, number, label] of [[S.R1, 1051, 'ДС'], [S.R2, 1052, 'ДП']]) {
      const pkg = await app.docReviewData.requestPackage(id)
      assert.equal(pkg.files.length, portalFileCount(id), `заявка ${number}: файлов в пакете`)
      assert.equal(filesOnDisk(requestDir(number, label)), portalFileCount(id), `заявка ${number}: файлов на диске`)
    }
    assert.equal(portalFileCount(S.R1), 3, 'в базе у R1 четыре файла, но черновик обсуждения не считается')
    // Два одноимённых файла: оба на месте, второй с припиской ID, содержимое каждого — своё.
    const r2 = treeOf(requestDir(1052, 'ДП')).filter((f) => f.startsWith('2. Загружаемые документы/'))
    assert.equal(r2.length, 2)
    const bySha = r2.map((f) => sha256(read(requestDir(1052, 'ДП'), ...f.split('/')))).sort()
    assert.deepEqual(bySha, [F.sheetA.sha, F.sheetB.sha].sort())
    assert.ok(r2.some((f) => f === '2. Загружаемые документы/Ведомость.docx'))
    assert.ok(r2.some((f) => /^2\. Загружаемые документы\/Ведомость \(ID [0-9a-f]{8}\)\.docx$/.test(f)))
    // Заявка без объекта и контрагента — в служебной папке.
    assert.ok(fs.existsSync(path.join(dirs.root, 'Без объекта', 'Без контрагента', 'ID 1050 — Заключение ДП', '0. Карточка заявки.md')))

    // Скачивалось ровно то, чего ещё не было: каждый файл один раз (общая копия реестра — не вторая загрузка).
    const gets = run.s3.filter((c) => c.name === 'GetObjectCommand').map((c) => c.input.Key)
    assert.equal(new Set(gets).size, gets.length, 'ни один объект не скачан дважды')
    assert.equal(gets.length, 7, 'файлы заявок (R1: документ, понятийное соглашение, скриншот; R2: два) и записей реестра (P1, D1), без черновика')
    assert.ok(!gets.includes(F.draft.key) && !gets.includes(F.q1.key))
    // ctx.initial: первая выгрузка очередь ИИ не пополняет.
    assert.deepEqual(aiQueue(), [])
    assert.equal(status().ai?.queue ?? 0, 0)
    F.first = { index, r1Hash: index.requests.find((r) => r.id === S.R1).hash }
  })

  it('2. Повтор без изменений: 304 на индекс, ни одного скачивания', async () => {
    const before = snapshotRoot()
    const run = await sync()
    assert.equal(run.out.exitCode, EXIT.OK)
    assert.equal(run.out.outcome, 'not_modified')
    // Сервер пересобрал индекс (кеш сброшен) и получил тот же ETag: программа послала If-None-Match и получила 304.
    const indexCalls = run.http.filter((r) => r.url === `${BASE}/index`)
    assert.equal(indexCalls.length, 1)
    assert.equal(indexCalls[0].status, 304)
    assert.equal(indexCalls[0].ifNoneMatch, readJson(path.join(syncDir(), 'index.json')).etag)
    assert.equal(run.http.length, 1, 'кроме индекса к порталу ничего не запрашивалось')
    assert.equal(downloads(run).length, 0)
    assert.equal(run.s3.length, 0, 'ни HeadObject, ни GetObject')
    assert.deepEqual(run.journal.map((r) => [r.resource, r.status]), [['doc_review:index', 304]])
    assert.equal(fileCalls(run).length, 0)
    assert.deepEqual(snapshotRoot(), before, 'архив и буфер не тронуты')
    // Без сброса кеша — то же самое.
    const again = await sync({ clear: false })
    assert.equal(again.out.outcome, 'not_modified')
    assert.equal(again.s3.length, 0)
  })

  it('3. Новое сообщение с вложением (настоящие триггеры базы): переписка обновлена, вложение скачано, заявка в очереди ИИ', async () => {
    const before = await app.docReviewData.index()
    // Вложение загружено для обсуждения самим сотрудником; сообщение пишет сотрудник — автора, время и снимок вложений ставит база.
    F.note = portalFile({ owner: S.R1, name: 'Замечания.png', bytes: bytesOf('note', 1700), category: 'doc_check_chat', mime: 'image/png', uploadedBy: S.lawyer, at: '2026-12-14T09:00:00.000Z' })
    await asEmployee((tx) => tx.query(
      `INSERT INTO public.doc_check_request_comments (request_id, body, attachments) VALUES ($1, $2, $3::jsonb)`,
      [S.R1, 'Проверьте исправленное вложение', JSON.stringify([F.note.id])]))
    assert.equal(db.sql(`SELECT author_name FROM public.doc_check_request_comments WHERE body = 'Проверьте исправленное вложение'`), 'Юрист Первый', 'условие теста: сообщение подписала база')

    const run = await sync()
    assert.equal(run.out.exitCode, EXIT.OK, JSON.stringify(run.out.result?.errors))
    assert.equal(run.out.outcome, 'complete')
    const r1 = requestDir(1051, 'ДС')
    assert.match(text(r1, '3. Обсуждение', 'Переписка.md'), /Проверьте исправленное вложение/)
    assert.match(text(r1, '3. Обсуждение', 'Переписка.md'), /Замечания во вложении/, 'прежнее сообщение на месте')
    assert.equal(sha256(read(r1, '3. Обсуждение', 'Вложения', 'Замечания.png')), F.note.sha)
    // Скачано одно вложение — новое; остальные файлы не запрашивались.
    assert.deepEqual(run.s3.filter((c) => c.name === 'GetObjectCommand').map((c) => c.input.Key), [F.note.key])
    assert.equal(downloads(run).length, 1)
    // Изменилась только заявка R1: хеш новый, прочие элементы прежние; хеши по-прежнему равны на трёх сторонах.
    const index = await assertHashes()
    const changed = [...index.requests, ...index.contracts].filter((item) => ![...before.body.requests, ...before.body.contracts].some((b) => b.id === item.id && b.hash === item.hash))
    assert.deepEqual(changed.map((item) => item.id), [S.R1])
    assert.equal(run.out.result.counts.accepted, 1)
    // Очередь ИИ: заявка на этапе «В работе», появились новые файл и сообщение.
    const queue = aiQueue()
    assert.equal(queue.length, 1)
    assert.equal(queue[0].requestId, S.R1)
    assert.equal(queue[0].number, 1051)
    assert.deepEqual(queue[0].reasons, ['files', 'messages'])
    assert.equal(status().ai.queue, 1)
  })

  it('4. Замена файла (удаление строки и объекта + новая загрузка): прежний — в «9. Редакции», новый — в разделе, в истории — оба события', async () => {
    const oldBytes = F.ds.bytes
    // Сотрудник удаляет файл на портале (строка и объект) и загружает новый с тем же именем: настоящие триггеры пишут историю.
    await asEmployee((tx) => tx.query('DELETE FROM public.s3_documents WHERE id = $1', [F.ds.id]))
    s3.remove(F.ds.key)
    const fresh = { id: db.id('fil'), bytes: bytesOf('ds3-v2', 3600) }
    fresh.key = `e2e/${fresh.id}`
    fresh.etag = s3.put(fresh.key, fresh.bytes)
    await asEmployee((tx) => tx.query(
      `INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, uploaded_by, uploaded_by_name, doc_category, sha256, content_etag)
       VALUES ($1, 'doc_check_request', $2, $3, 'ДС № 3.docx', $4, $5, $6, 'Юрист Первый', 'general', $7, $8)`,
      [fresh.id, S.R1, fresh.key, DOCX, fresh.bytes.length, S.lawyer, sha256(fresh.bytes), fresh.etag]))
    const portalHistory = (await app.docReviewData.requestPackage(S.R1)).history
    const removed = portalHistory.filter((e) => e.event === 'file_removed')
    const attached = portalHistory.filter((e) => e.event === 'file_attached')
    assert.equal(removed.length, 1, 'условие теста: удаление записано в историю базой')
    assert.ok(attached.some((e) => /ДС № 3\.docx/.test(e.description ?? '')), 'условие теста: загрузка записана в историю базой')

    const run = await sync()
    assert.equal(run.out.exitCode, EXIT.OK, JSON.stringify(run.out.result?.errors))
    assert.equal(run.out.outcome, 'complete')
    const r1 = requestDir(1051, 'ДС')
    // Новый файл — на прежнем месте под прежним именем, прежний — в «9. Редакции» под именем «<имя> (до <дата>)».
    assert.equal(sha256(read(r1, '2. Загружаемые документы', 'ДС № 3.docx')), sha256(fresh.bytes))
    const revisions = treeOf(path.join(r1, '9. Редакции'))
    assert.equal(revisions.length, 1)
    assert.match(revisions[0], /^ДС № 3 \(до \d\d\.\d\d\.\d{4}\)\.docx$/)
    assert.equal(sha256(read(r1, '9. Редакции', revisions[0])), sha256(oldBytes), 'в редакциях лежат байты прежнего файла')
    // Карточка: отметка «удалён на портале» у прежнего файла; история на ПК — удаление и загрузка.
    const card = text(r1, '0. Карточка заявки.md')
    assert.match(card, /удалён на портале/)
    assert.ok(card.includes(F.ds.id) && card.includes(fresh.id), 'в карточке оба файла: прежний и новый')
    const history = text(r1, '4. История изменений', 'История изменений.md')
    // У удаления и загрузки база пишет одно и то же описание «часть: имя»; на ПК они различимы подписью события.
    assert.equal(removed[0].description, 'Загружаемые документы: ДС № 3.docx')
    const lines = history.split('\n')
    const removedLines = lines.filter((l) => l.endsWith(': Файл откреплён: Загружаемые документы: ДС № 3.docx'))
    const attachedLines = lines.filter((l) => l.endsWith(': Файл прикреплён: Загружаемые документы: ДС № 3.docx'))
    assert.equal(removedLines.length, 1, 'в истории на ПК — строка удаления файла')
    assert.equal(attachedLines.length, 1, 'в истории на ПК — строка загрузки нового файла')
    assert.notEqual(removedLines[0], attachedLines[0])
    // Смена статуса пишется базой без описания — на ПК она читается словами, а не кодами события и поля.
    assert.match(history, /: Смена статуса: Новые заявки → В работе$/m)
    assert.doesNotMatch(history, /status_changed/)
    // Скачан только новый файл; хеши по-прежнему равны.
    assert.deepEqual(run.s3.filter((c) => c.name === 'GetObjectCommand').map((c) => c.input.Key), [fresh.key])
    await assertHashes()
    F.dsNew = fresh
  })

  it('5. Обрыв посреди тела: следующий цикл докачивает (Range, If-Range, 206); байты равны SHA-256 из пакета; нет дублей и .part', async () => {
    const big = portalFile({ owner: S.R2, name: 'Большая ведомость.bin', bytes: bytesOf('big', 150_000), mime: 'application/octet-stream', at: '2026-12-14T10:00:00.000Z' })
    // Первые четыре обращения к объекту рвутся после 30 000 байт: первая загрузка и три докачки внутри одного цикла не доводят
    // файл до конца, цикл заканчивается ошибкой, а .part с отпечатком объекта остаётся для следующего цикла.
    s3.cutBodies(big.key, { times: 4, after: 30_000 })
    const r2 = requestDir(1052, 'ДП')
    const stored = readJson(path.join(syncDir(), 'index.json')).etag

    const broken = await sync()
    assert.equal(broken.out.exitCode, EXIT.ERROR)
    assert.ok(['partial', 'failed'].includes(broken.out.outcome), broken.out.outcome)
    assert.ok(broken.out.result.errors.length >= 1)
    assert.equal(s3.cutsDone(big.key), 4)
    assert.ok(!fs.existsSync(path.join(r2, '2. Загружаемые документы', 'Большая ведомость.bin')), 'неполный файл готовым не считается')
    assert.equal(readJson(path.join(syncDir(), 'index.json')).etag, stored, 'ETag индекса не сохранён: следующий цикл не получит 304')
    const part = path.join(syncDir(), 'parts', `${big.id}.part`)
    assert.ok(fs.existsSync(part), '.part остался для докачки')
    const partSize = fs.statSync(part).size
    assert.ok(partSize > 0 && partSize < big.bytes.length, `в .part ${partSize} байт из ${big.bytes.length}`)
    const attempts = broken.s3.filter((c) => c.name === 'GetObjectCommand' && c.input.Key === big.key)
    assert.equal(attempts.length, 4)
    assert.equal(attempts[0].input.Range, undefined, 'первая загрузка — целиком')
    assert.ok(attempts.slice(1).every((c) => /^bytes=\d+-\d+$/.test(c.input.Range) && c.input.IfMatch === big.etag), 'докачки с места обрыва и со сверкой объекта')
    const offsets = attempts.slice(1).map((c) => Number(/^bytes=(\d+)-/.exec(c.input.Range)[1]))
    assert.ok(offsets.every((v, i) => v > 0 && (i === 0 || v > offsets[i - 1])), `смещения растут: ${offsets}`)

    // Следующий цикл: обрывов больше нет — докачка с места обрыва, 206.
    s3.reset()
    const resumed = await sync()
    assert.equal(resumed.out.exitCode, EXIT.OK, JSON.stringify(resumed.out.result?.errors))
    assert.equal(resumed.out.outcome, 'complete')
    const gets = resumed.s3.filter((c) => c.name === 'GetObjectCommand' && c.input.Key === big.key)
    assert.equal(gets.length, 1, 'одна докачка')
    assert.equal(gets[0].input.Range, `bytes=${partSize}-${big.bytes.length - 1}`, 'докачка начинается там, где кончился .part')
    assert.equal(gets[0].input.IfMatch, big.etag)
    const portalDownload = downloads(resumed).find((r) => r.url.endsWith(`/files/${big.id}`))
    assert.equal(portalDownload.range, `bytes=${partSize}-`)
    assert.equal(portalDownload.ifRange, big.etag, 'If-Range — отпечаток объекта, полученный при первой загрузке')
    assert.equal(portalDownload.status, 206)
    assert.equal(portalDownload.contentRange, `bytes ${partSize}-${big.bytes.length - 1}/${big.bytes.length}`)
    // Итог: байты равны SHA-256 из пакета; дублей и неполных файлов нет.
    const final = path.join(r2, '2. Загружаемые документы', 'Большая ведомость.bin')
    assert.equal(sha256(fs.readFileSync(final)), big.sha)
    const pkg = await app.docReviewData.requestPackage(S.R2)
    assert.equal(pkg.files.find((f) => f.id === big.id).sha256, big.sha)
    const uploads = treeOf(path.join(r2, '2. Загружаемые документы'))
    assert.equal(uploads.filter((f) => f.startsWith('Большая ведомость')).length, 1, 'файл один, без приписок и копий')
    assert.equal(uploads.length, 3, 'два одноимённых из первой выгрузки и новый')
    assert.deepEqual(partsLeft(), [], 'в .sync/parts ничего не осталось')
    const everything = []
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else everything.push(f) } }
    walk(dirs.root)
    assert.deepEqual(everything.filter((f) => /\.part(\.json)?$/.test(f)), [], 'ни .part, ни .part.json нигде в архиве')
    await assertHashes()
  })

  it('6. Изменение связи с реестром: хеши заявок и записи изменились, карточка и раздел 5 обновлены без повторных скачиваний', async () => {
    const before = await app.docReviewData.index()
    const hashOf = (body, kind, id) => body[kind].find((item) => item.id === id).hash
    const r1 = requestDir(1051, 'ДС')
    const r2 = requestDir(1052, 'ДП')
    const d1 = await app.docReviewData.contractPackage(S.D1)
    const p1 = await app.docReviewData.contractPackage(S.P1)
    const d1Folder = `ДС № 3 от 10.12.2026 (ID ${d1.contract.displayId})`
    const p1Folder = `ДП № 15-26 от 01.06.2026 (ID ${p1.contract.displayId})`
    assert.ok(fs.existsSync(path.join(r1, '5. Основания и согласования', d1Folder)), 'условие теста: запись D1 лежит в разделе 5 заявки R1')
    assert.ok(!fs.existsSync(path.join(r2, '5. Основания и согласования', d1Folder)))

    // Запись D1 теперь создана из заявки R2, а не R1.
    db.seed.setContract(S.D1, { request: S.R2 })
    const run = await sync()
    assert.equal(run.out.exitCode, EXIT.OK, JSON.stringify(run.out.result?.errors))
    assert.equal(run.out.outcome, 'complete')
    const after = await assertHashes()
    for (const [kind, id] of [['requests', S.R1], ['requests', S.R2], ['contracts', S.D1]]) {
      assert.notEqual(hashOf(after, kind, id), hashOf(before.body, kind, id), `${kind} ${id}: хеш изменился`)
    }
    for (const [kind, id] of [['requests', S.R3], ['contracts', S.P1]]) assert.equal(hashOf(after, kind, id), hashOf(before.body, kind, id), `${kind} ${id}: хеш прежний`)
    assert.equal(run.out.result.counts.accepted, 3)
    // Ни одного скачивания: файлы записей уже лежат на диске и копируются по SHA-256.
    assert.equal(run.s3.filter((c) => c.name === 'GetObjectCommand').length, 0, 'GetObject не вызывался')
    assert.equal(downloads(run).length, 0)
    assert.equal(fileCalls(run).length, 0)
    // Раздел 5 заявки R2 — запись D1 и цепочка до основного договора; у R1 собственной записи больше нет.
    for (const folder of [d1Folder, p1Folder]) {
      assert.ok(fs.existsSync(path.join(r2, '5. Основания и согласования', folder, '0. Запись реестра.md')), `R2: ${folder}`)
    }
    assert.equal(sha256(read(r2, '5. Основания и согласования', d1Folder, 'ДС 3.pdf')), F.d1.sha)
    assert.equal(sha256(read(r2, '5. Основания и согласования', p1Folder, 'Договор 15-26.pdf')), F.p1.sha)
    assert.ok(!fs.existsSync(path.join(r1, '5. Основания и согласования', d1Folder)), 'у R1 папка записи D1 убрана из раздела 5')
    assert.ok(treeOf(path.join(r1, '9. Редакции', 'Прежние связи с реестром')).some((f) => f.endsWith('ДС 3.pdf')), 'файлы прежней связи перенесены, а не удалены')
    // Карточки: у R2 запись реестра, у R1 — нет.
    const registryMarker = new RegExp(`contracts/registry\\?id=${d1.contract.displayId}\\b`)
    assert.match(text(r2, '0. Карточка заявки.md'), registryMarker)
    assert.doesNotMatch(text(r1, '0. Карточка заявки.md'), registryMarker)
    assert.match(text(r2, '5. Основания и согласования', d1Folder, '0. Запись реестра.md'), new RegExp(`ID ${d1.contract.displayId}`))
  })

  it('7. Отзыв ключа: 401 OSP_API_KEY_REVOKED, опрос остановлен (status.json), данные не тронуты', async () => {
    // На портале есть что выгружать: без отзыва цикл принял бы изменение.
    db.seed.updateRequest(S.R3, { notes: 'Новое примечание после отзыва ключа' })
    await app.apiKeys.revoke(K.ok.key.id, actor, 'тест сквозного прогона')
    app.docReviewData.clearCache()
    const snapshot = snapshotRoot()

    const run = await sync({ clear: false })
    assert.equal(run.out.exitCode, EXIT.STOPPED)
    assert.equal(run.out.outcome, 'stopped')
    assert.equal(run.out.stopped.reason, 'auth')
    assert.deepEqual(run.http.map((r) => [r.url, r.status]), [[`${BASE}/index`, 401]], 'единственный запрос — индекс, и он отклонён')
    assert.deepEqual(run.journal.map((r) => [r.resource, r.status]), [['doc_review:index', 401]], 'в журнале ключа — отказ по индексу')
    const s = status()
    assert.equal(s.state, 'stopped')
    assert.equal(s.stopped.code, 'OSP_API_KEY_REVOKED')
    assert.equal(s.stopped.http, 401)
    assert.match(s.stopped.message, /^опрос остановлен: /)
    // Данные не тронуты: ни одного нового или изменённого файла, ETag и пакеты прежние, хранилище не вызывалось.
    assert.deepEqual(snapshotRoot(), snapshot)
    assert.equal(s3.calls.length, 0)
    assert.ok(!text(dirs.root, 'Без объекта', 'Без контрагента', 'ID 1050 — Заключение ДП', '0. Карточка заявки.md').includes('Новое примечание'))

    // В режиме run опрос остаётся остановленным: тот же ключ остановку не снимает, портал больше не спрашивают.
    http.length = 0
    const controller = new AbortController()
    let sleeps = 0
    const sleep = async (ms, signal) => {
      sleeps += 1
      if (sleeps >= 3) controller.abort()
      if (signal.aborted) throw new AbortedError()
    }
    const loop = await runLoop({ config, paths, secret, sleep, signal: controller.signal, apiOptions: { maxPerMinute: null } })
    assert.equal(loop.exitCode, EXIT.OK)
    assert.equal(http.length, 1, 'за три пробуждения к порталу обратились один раз: на втором и третьем опрос стоит')
    assert.equal(http[0].status, 401)
    assert.equal(status().state, 'stopped')
    assert.deepEqual(snapshotRoot(), snapshot)

    // Ключ в архиве, журнале и состоянии не появился.
    const secretText = K.ok.secret
    const scan = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) scan(full)
        else assert.ok(!fs.readFileSync(full).includes(secretText), `ключ найден в ${full}`)
      }
    }
    scan(dirs.base)
  })
})
