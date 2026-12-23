// Сквозной прогон пары «PDF → .md»: настоящий osp-api и база с миграцией 20270411, загрузка «.md» ключом выгрузки и удаление
// сотрудником, настоящий цикл программы на ПК (runOnce) с очередью ИИ по всем причинам. Хранилище поддельное, данные вымышленные.
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startDocCheckMdDb, docCheckMdDbSkip, SERVER } from '../osp-api/lib/doc-check-md-db.mjs'
import { SECRET, projectKey, userToken } from '../osp-api/lib/tokens.mjs'
import { AI_REASONS } from '../../clients/doc-sync/lib/ai.js'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { EXIT, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { fakeS3 } from './lib/fake-s3.mjs'
import { baseConfig, fakeSleep, makeDirs, treeOf } from './lib/helpers.mjs'

const BASE = '/api/doc-review/v1'
const SUPABASE_URL = 'http://127.0.0.1:9'
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

describe('Пара «PDF → .md»: настоящий сервер и настоящая программа', { skip: docCheckMdDbSkip, timeout: 900000 }, () => {
  let db
  let app
  let dirs
  let config
  let paths
  let secret
  let key
  let editor
  let request
  let source
  const s3 = fakeS3()
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad09', name: 'Администратор Тест' }
  const uploads = 'ЖК/ООО «Тест»/ID 1051 — ДС/2. Загружаемые документы'
  const queue = () => {
    const file = path.join(dirs.root, '.sync', 'ai-queue.json')
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).items : []
  }
  const documents = () => treeOf(dirs.root).filter((p) => /\/(2\. |9\. )/.test(p))
  const read = (rel) => fs.readFileSync(path.join(dirs.root, ...rel.split('/')), 'utf8')
  const pkg = async () => { app.docReviewData.clearCache(); return app.docReviewData.requestPackage(request) }
  const sync = async () => {
    app.docReviewData.clearCache()
    const out = await runOnce({ config, paths, secret, sleep: fakeSleep(), apiOptions: { maxPerMinute: null } })
    assert.equal(out.exitCode, EXIT.OK, JSON.stringify(out.result?.errors))
    return out
  }
  const botPut = async (text) => {
    const res = await app.inject({ method: 'PUT', url: `${BASE}/files/${source}/md`, headers: { 'x-api-key': key.secret, 'content-type': 'text/markdown' }, payload: text })
    assert.ok(res.statusCode === 200 || res.statusCode === 201, res.body)
    return res.json().md
  }

  before(async () => {
    const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    db = await startDocCheckMdDb()
    dirs = makeDirs()
    const object = db.seed.object({ name: 'ЖК', code: 'ЖК' })
    const counterparty = db.seed.counterparty({ name: 'ООО «Тест»', inn: '7700000000' })
    editor = db.seed.employee({ docCheck: 'edit' })
    request = db.seed.request({ number: 1051, type: 'ds', status: 'in_progress', object, counterparty })
    const bytes = Buffer.from('%PDF-1.7 вымышленный документ')
    const s3Key = 'pair-e2e/source.pdf'
    source = db.seed.file({ owner: request, name: 'ДС № 3.pdf', mime: 'application/pdf', size: bytes.length, sha256: sha256(bytes), etag: s3.put(s3Key, bytes), key: s3Key })
    app = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'http://s3.test', bucket: 'osp-test', region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' },
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0,
        dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile: path.join(dirs.base, 'db-readonly') },
        docReview: { enabled: true },
      },
      deps: { ...defaultDeps, createS3: () => s3, docReview: {} },
      logger: { level: 'silent' },
    })
    await app.ready()
    await app.listen({ host: '127.0.0.1', port: 0 })
    key = await app.apiKeys.issue({ actor, name: 'ПК и бот', scopes: ['doc_review'] })
    secret = createMemorySecretStore(key.secret)
    paths = resolvePaths({ dataDir: dirs.dataDir })
    config = baseConfig({
      apiBase: `http://127.0.0.1:${app.server.address().port}${BASE}`, root: dirs.root,
      // Все причины и этап заявки включены: появись причина от «.md», она попала бы в очередь.
      ai: { command: null, args: [], statuses: ['in_progress'], triggers: [...AI_REASONS], timeoutMin: 30 },
    })
  })

  after(async () => {
    try { await app?.close() } catch { /* закрыто */ }
    await db?.stop()
    dirs?.cleanup()
  })

  it('загрузка ключом, замена и удаление: пара рядом с PDF, очередь ИИ пуста, corpusHash прежний', async () => {
    await sync()
    assert.deepEqual(documents(), [`${uploads}/ДС № 3.pdf`])
    const before = await pkg()
    assert.deepEqual(queue(), [])

    const first = await botPut('# Распознанный текст\n')
    await sync()
    assert.deepEqual(documents(), [`${uploads}/ДС № 3.pdf`, `${uploads}/ДС № 3.pdf.md`])
    assert.equal(read(`${uploads}/ДС № 3.pdf.md`), '# Распознанный текст\n')
    assert.equal((await pkg()).files[0].md.id, first.id)
    assert.equal((await pkg()).corpusHash, before.corpusHash)
    assert.deepEqual(queue(), [])

    await botPut('# Исправленный текст\n')
    await sync()
    assert.equal(read(`${uploads}/ДС № 3.pdf.md`), '# Исправленный текст\n')
    const revisions = documents().filter((p) => p.includes('/9. '))
    assert.equal(revisions.length, 1)
    assert.match(revisions[0], /ДС № 3 \(до \d{2}\.\d{2}\.\d{4}\)\.pdf\.md$/)
    assert.equal(read(revisions[0]), '# Распознанный текст\n')
    assert.deepEqual(queue(), [])

    // Сервер ждёт у DELETE тело-объект (как у клиента карточки заявки).
    const removed = await app.inject({ method: 'DELETE', url: `/api/doc-check-md/files/${source}`, payload: {}, headers: { authorization: `Bearer ${userToken(SUPABASE_URL, editor)}` } })
    assert.equal(removed.statusCode, 200, removed.body)
    await sync()
    assert.deepEqual(documents().filter((p) => !p.includes('/9. ')), [`${uploads}/ДС № 3.pdf`])
    assert.equal(documents().filter((p) => p.includes('/9. ')).length, 2)
    assert.equal((await pkg()).hash, before.hash, 'после удаления пакет тот же, что до загрузки')
    assert.deepEqual(queue(), [])
  })
})
