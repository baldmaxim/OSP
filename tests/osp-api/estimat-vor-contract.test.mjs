// Ред. 4: проверяем точные копии образцов настоящего EstiMat, а не сгенерированные нами ответы.
// Токены и ETag проверяем по форме и равенству, не по формуле EstiMat.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import {
  validateVorContent, isEstimatContentToken, ESTIMAT_VOR_CONTENT_REFUSALS,
  TENDER_LIST_REFUSALS, TENDER_VOR_LINK_REFUSALS,
} from '../../server/osp-api/src/lib/estimatVorContract.js'
import { EstimatError } from '../../server/osp-api/src/lib/estimatClient.js'
import {
  ESTIMAT_OPERATIONS, ESTIMAT_VOR_DETAIL_OPERATIONS, ESTIMAT_VOR_CONTENT_OPERATIONS, ESTIMAT_VOR_BOOK_OPERATIONS, specOperations,
} from '../../server/osp-api/src/lib/estimatApi.js'
import { ESTIMAT_XLSX_TYPE } from '../../server/osp-api/src/lib/estimatClient.js'
import { buildDigest } from '../../scripts/estimat-openapi-digest.mjs'
import { checkSchema } from './lib/openapi-check.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const dir = path.resolve(HERE, '../..', 'integration/osp-tender')
const samplesDir = path.join(dir, 'samples')
const sampleFiles = fs.readdirSync(samplesDir).filter((f) => f.endsWith('.json')).sort()
const sample = (filename) => JSON.parse(fs.readFileSync(path.join(samplesDir, filename), 'utf8'))
const regular = sample('content-200-regular.json')
const response200 = regular.response.body
const digestBytes = fs.readFileSync(path.join(HERE, 'fixtures/estimat-openapi-1.32.0.json'))
const digest = JSON.parse(digestBytes)
const old = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/estimat-openapi-1.18.0.json'), 'utf8'))
const contentPath = 'GET /vors/{}/content'
const op = digest.operations[contentPath]
const contractText = fs.readFileSync(path.join(dir, 'contract-v1.md'), 'utf8')
const bookDigestBytes = fs.readFileSync(path.join(HERE, 'fixtures/estimat-openapi-1.38.0.json'))
const bookDigest = JSON.parse(bookDigestBytes)
const bookPath = 'GET /vors/{}/book'
const bookOp = bookDigest.operations[bookPath]
const snapshotFile = () => process.env.ESTIMAT_OPENAPI_SNAPSHOT || path.resolve(HERE, '../../..', 'EstiMat/server/openapi.snapshot.json')

describe('Контракт EstiMat v1, ред. 4: происхождение и выжимка', () => {
  it('точные SHA-256 договора и всех файлов образцов (не хэши содержимого ВОР)', () => {
    // Отдельный снимок EstiMat может отсутствовать; сама выжимка проверяется автономно.
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
    const recorded = /SHA-256 выжимки — `([0-9a-f]{64})`/.exec(readme)
    assert.ok(recorded, 'в README зафиксирована контрольная сумма выжимки')
    assert.equal(createHash('sha256').update(digestBytes).digest('hex'), recorded[1], 'выжимка 1.32.0')
    const manifest = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n').map((s) => s.split('  '))
    const files = ['contract-v1.md', 'samples/README.md', ...sampleFiles.map((f) => `samples/${f}`)]
    assert.equal(sampleFiles.length, 16)
    assert.deepEqual(manifest.map(([, name]) => name).sort(), files.sort())
    for (const [hash, name] of manifest) {
      assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex'), hash, name)
    }
  })
  it('getVorContent в 1.32.0, не требуется старому адаптеру и CLI', () => {
    assert.equal(digest.apiVersion, '1.32.0')
    assert.equal(old.apiVersion, '1.18.0')
    assert.deepEqual(ESTIMAT_VOR_CONTENT_OPERATIONS, [contentPath])
    assert.ok(!ESTIMAT_OPERATIONS.includes(contentPath))
    assert.ok(!ESTIMAT_VOR_DETAIL_OPERATIONS.includes(contentPath))
    assert.ok(!old.operations[contentPath])
    assert.equal(op.operationId, 'getVorContent')
    assert.deepEqual(op.requiredScopes, ['vor:read', 'estimates:read'])
    assert.deepEqual(op.parameters, [
      { in: 'query', name: 'expectedToken', required: false, schema: { type: 'string', pattern: '^sha256:[0-9a-f]{64}$' } },
      { in: 'path', name: 'vorId', required: true, schema: { type: 'string', format: 'uuid' } },
    ])
    assert.deepEqual(Object.keys(op.responses).sort(), ['200', '304', '400', '401', '403', '404', '409', '429', '500', '503'])
  })
  it('выжимка 1.32.0 воспроизводится из снимка EstiMat (при наличии снимка)', (t) => {
    const snapshot = snapshotFile()
    if (!fs.existsSync(snapshot)) { t.skip('нет снимка OpenAPI EstiMat'); return }
    const spec = JSON.parse(fs.readFileSync(snapshot, 'utf8'))
    if (spec.info?.version !== digest.apiVersion) { t.skip(`снимок EstiMat версии ${spec.info?.version}`); return }
    assert.deepEqual(buildDigest(spec), digest)
  })
})

describe('Книга ВОР getVorBook: выжимка OpenAPI 1.38.0', () => {
  it('точный SHA-256 выжимки 1.38.0; выжимка 1.32.0 не менялась', () => {
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
    const recorded = /SHA-256 выжимки 1\.38\.0 — `([0-9a-f]{64})`/.exec(readme)
    assert.ok(recorded, 'в README зафиксирована контрольная сумма выжимки 1.38.0')
    assert.equal(createHash('sha256').update(bookDigestBytes).digest('hex'), recorded[1])
    assert.equal(bookDigest.apiVersion, '1.38.0')
  })
  it('операция книги отдельна от прежних: ключ совпадает с specOperations, прежние операции 1.32.0 — без изменений', () => {
    assert.deepEqual(ESTIMAT_VOR_BOOK_OPERATIONS, [bookPath])
    for (const list of [ESTIMAT_OPERATIONS, ESTIMAT_VOR_DETAIL_OPERATIONS, ESTIMAT_VOR_CONTENT_OPERATIONS]) assert.ok(!list.includes(bookPath))
    assert.ok(!digest.operations[bookPath], 'в 1.32.0 книги нет')
    assert.deepEqual(specOperations({ paths: { [bookOp.path]: { get: {} } } }), [bookPath])
    for (const [key, value] of Object.entries(digest.operations)) assert.deepEqual(bookDigest.operations[key], value, key)
  })
  it('getVorBook: право vor:read, expectedToken, xlsx в 200 с X-Vor-Content-Token, отказы как у content', () => {
    assert.equal(bookOp.path, '/vors/{vorId}/book')
    assert.equal(bookOp.operationId, 'getVorBook')
    assert.deepEqual(bookOp.requiredScopes, ['vor:read'])
    assert.deepEqual(bookOp.parameters, op.parameters, 'те же expectedToken и vorId, что у getVorContent')
    assert.deepEqual(Object.keys(bookOp.responses).sort(), ['200', '400', '401', '403', '404', '409', '429', '500', '503'])
    const ok = bookOp.responses['200']
    assert.equal(ok.schema, undefined, '200 — не JSON')
    assert.deepEqual(ok.content, { [ESTIMAT_XLSX_TYPE]: { type: 'string', format: 'binary' } })
    assert.ok(ok.headers.includes('X-Vor-Content-Token'))
    assert.ok(!ok.headers.includes('X-Contract-Sha256'), 'отпечаток контракта у книги не приходит')
    for (const status of ['400', '401', '403', '404', '409', '429', '500', '503']) {
      assert.deepEqual(bookOp.responses[status].schema, { $ref: '#/components/schemas/ApiError' }, status)
    }
    for (const status of ['429', '503']) assert.ok(bookOp.responses[status].headers.includes('Retry-After'), status)
  })
  it('выжимка 1.38.0 воспроизводится из снимка EstiMat (при наличии снимка)', (t) => {
    const snapshot = snapshotFile()
    if (!fs.existsSync(snapshot)) { t.skip('нет снимка OpenAPI EstiMat'); return }
    const spec = JSON.parse(fs.readFileSync(snapshot, 'utf8'))
    if (spec.info?.version !== bookDigest.apiVersion) { t.skip(`снимок EstiMat версии ${spec.info?.version}`); return }
    assert.deepEqual(buildDigest(spec), bookDigest)
  })
})

describe('Все 16 обменов content по выжимке и форме ОСП', () => {
  for (const filename of sampleFiles) {
    it(filename, () => {
      const { request, response } = sample(filename)
      const { status, body, headers } = response
      assert.equal(request.method, 'GET')
      assert.ok(request.url.startsWith('/api/external/v1/vors/'))
      assert.equal(Number(filename.slice(8, 11)), status)
      if (status === 304) {
        assert.equal(op.responses[status].notModified, true)
        assert.equal(Object.hasOwn(response, 'body'), false)
        assert.equal(headers.ETag, regular.response.headers.ETag)
        assert.equal(request.headers['If-None-Match'], headers.ETag)
        assert.equal(headers['Cache-Control'], 'private, max-age=60, must-revalidate')
      } else {
        assert.match(headers['Content-Type'], /^application\/json\b/)
        assert.deepEqual(checkSchema(op.responses[status].schema, body, digest.components), [])
        if (status === 200) {
          assert.deepEqual(validateVorContent(body), body.data, 'поля и токены должны сохраниться без изменений')
          assert.match(headers.ETag, /^W\/"[^"]+"$/)
          assert.equal(headers['Cache-Control'], 'private, max-age=60, must-revalidate')
          assert.equal(body.data.vorId, request.url.split('/')[5])
          assert.equal(body.data.archived, filename === 'content-200-archived.json')
          assert.equal(body.data.deletionMarked, filename === 'content-200-deletion-marked.json')
          if (filename === 'content-200-removed.json') {
            assert.deepEqual(body.data.removed.map((r) => r.mark), ['dropped', 'deleted'])
          }
        } else {
          assert.ok(Object.hasOwn(ESTIMAT_VOR_CONTENT_REFUSALS, body.error))
          const refusal = ESTIMAT_VOR_CONTENT_REFUSALS[body.error]
          assert.equal(refusal.status, status)
          assert.ok(Object.hasOwn(TENDER_VOR_LINK_REFUSALS, refusal.tenderError))
          if (body.error === 'state_conflict') {
            assert.equal(body.details.reason, refusal.reason)
            assert.ok(isEstimatContentToken(body.details.contentToken))
            assert.equal(body.details.contentToken, response200.data.contentToken)
            assert.notEqual(new URL(request.url, 'https://example.invalid').searchParams.get('expectedToken'), body.details.contentToken)
          }
          if (body.error === 'vor_selection_unknown') assert.equal(body.recovery.strategy, 'escalate_to_human')
          if (status === 429 || status === 503) {
            assert.equal(Number(headers['Retry-After']), body.recovery.retryAfterSec)
            if (status === 429) assert.equal(body.details.bucket, 'search')
          }
        }
      }
    })
  }
  it('по одному обмену на каждый известный отказ content §2.4', () => {
    const codes = sampleFiles.map((f) => sample(f).response)
      .filter(({ status }) => status >= 400).map(({ body }) => body.error)
    assert.deepEqual(codes.sort(), Object.keys(ESTIMAT_VOR_CONTENT_REFUSALS).sort())
  })
})

describe('Валидатор content: допустимые формы и неизменность', () => {
  it('пустой отбор строк, старая ВОР без версии и будущая схема хэша допустимы', () => {
    const body = structuredClone(response200)
    body.data.currentRevision = null
    body.data.rows = []
    body.data.hashSchemaVersion = 5
    assert.deepEqual(validateVorContent(body), body.data)
  })
  it('поля с null, пустые массивы, много мест и токены не пересчитываются и не изменяются', () => {
    const body = structuredClone(response200)
    assert.equal(body.data.rows[0].locations.length, 2)
    body.data.rows[0].locations.push({ zoneId: null, floors: [] })
    // Любые корректно оформленные значения токенов принимаются как непрозрачные строки.
    body.data.contentToken = 'sha256:' + 'a'.repeat(64)
    body.data.priceToken = 'sha256:' + 'b'.repeat(64)
    body.data.rows[0].rowHash = 'sha256:' + 'c'.repeat(64)
    body.data.rows[0].printed.notes = '  Примечание\nвторая строка  '
    body.data.rows[0].description = '  Название\nс пробелами  '
    const original = structuredClone(body)
    assert.strictEqual(validateVorContent(body), body.data, 'полный ответ не клонируется')
    assert.deepEqual(body, original, 'валидатор не меняет вход')
  })
  it('подпись места может содержать только пробелы (имя зоны как есть)', () => {
    const body = structuredClone(response200)
    body.data.rows[0].printed.locationLabel = ' '
    assert.equal(validateVorContent(body).rows[0].printed.locationLabel, ' ')
    body.data.rows[0].printed.locationLabel = ''
    assert.throws(() => validateVorContent(body), (e) => e instanceof EstimatError && e.code === 'invalid')
  })
  it('формат токена для expectedToken / sourceContentToken / priceToken / rowHash', () => {
    const valid = 'sha256:' + 'a0'.repeat(32)
    assert.equal(isEstimatContentToken(valid), true)
    for (const bad of [null, 1, {}, '', valid + '\n', valid + ' ', ' ' + valid, valid.toUpperCase(), valid.slice(0, -1), valid + '1', 'sha256:' + 'g'.repeat(64)]) {
      assert.equal(isEstimatContentToken(bad), false)
    }
  })
})

describe('Валидатор content: отказ на неверной форме, без утечки значений', () => {
  it('большой повреждённый массив: ни одного чтения элемента после первого отказа', () => {
    const body = structuredClone(response200)
    // У первого элемента неверный токен, а все прочие поля корректны. Такой отказ тоже
    // обязан оборвать проход: сбор даже только одной ошибки на строку опасен по памяти.
    const broken = { ...body.data.rows[0], rowHash: 'неверный токен' }
    const rows = Array(30_000).fill(broken)
    let tailReads = 0
    Object.defineProperty(rows, 1, { get: () => { tailReads++; return broken } })
    body.data.rows = rows
    assert.throws(() => validateVorContent(body), (e) => {
      assert.ok(e instanceof EstimatError)
      assert.equal(e.code, 'invalid')
      assert.ok(!e.message.includes('неверный токен'))
      return true
    })
    assert.equal(tailReads, 0)
  })
  const mutations = [
    ['нет data', (b) => { delete b.data }],
    ['лишнее поле конверта', (b) => { b.meta = {} }],
    ['не uuid проекта', (b) => { b.data.projectId = 'постороннее значение' }],
    ['не uuid сметы', (b) => { b.data.estimateId = null }],
    ['не uuid ВОР', (b) => { b.data.vorId = '' }],
    ['нет признака архива', (b) => { delete b.data.archived }],
    ['пометка удаления не boolean', (b) => { b.data.deletionMarked = 'false' }],
    ['нет nullable поля текущей версии', (b) => { delete b.data.currentRevision }],
    ['неизвестный mode версии', (b) => { b.data.currentRevision.mode = 'неизвестно' }],
    ['не дата версии', (b) => { b.data.currentRevision.createdAt = 'вчера' }],
    ['отбор null', (b) => { b.data.filters = null }],
    ['отбор пустой объект', (b) => { b.data.filters = {} }],
    ['floorsText null', (b) => { b.data.filters.floorsText = null }],
    ['нет floorsText', (b) => { delete b.data.filters.floorsText }],
    ['locationTags не массив', (b) => { b.data.filters.locationTags = {} }],
    ['дробная схема хэша', (b) => { b.data.hashSchemaVersion = 4.5 }],
    ['неверный contentToken', (b) => { b.data.contentToken = 'sha256:' + 'A'.repeat(64) }],
    ['неверный priceToken', (b) => { b.data.priceToken += '\n' }],
    ['лишний filtersKey', (b) => { b.data.filtersKey = 'не нужен' }],
    ['rows не массив', (b) => { b.data.rows = {} }],
    ['нет rowHash', (b) => { delete b.data.rows[0].rowHash }],
    ['неверный rowHash', (b) => { b.data.rows[0].rowHash = 'sha256:123' }],
    ['нет nullable unitId', (b) => { delete b.data.rows[0].unitId }],
    ['количество строкой', (b) => { b.data.rows[0].quantity = '1250.5' }],
    ['цена не конечна', (b) => { b.data.rows[0].unitPrice = Infinity }],
    ['сумма не конечна', (b) => { b.data.rows[0].total = NaN }],
    ['неверная версия строки', (b) => { b.data.rows[0].version = 1.1 }],
    ['лишние доли договора', (b) => { b.data.rows[0].shares = [] }],
    ['неверная форма мест', (b) => { b.data.rows[0].locations = {} }],
    ['этаж не целое число', (b) => { b.data.rows[0].locations[0].floors = [1.5] }],
    ['невалидная зона', (b) => { b.data.rows[0].locations[0].zoneId = 'корпус' }],
    ['нет printed', (b) => { delete b.data.rows[0].printed }],
    ['пустая категория печати', (b) => { b.data.rows[0].printed.costCategoryName = '' }],
    ['null вид работ печати', (b) => { b.data.rows[0].printed.costTypeName = null }],
    ['файл не строка', (b) => { b.data.rows[0].printed.files = [{}] }],
    ['нет rdCiphers', (b) => { delete b.data.rows[0].rdCiphers }],
    ['не дата шифра', (b) => { b.data.rows[0].rdCiphers[0].latestDate = '2026-02-31' }],
    ['материалы не массив', (b) => { b.data.rows[0].materials = null }],
    ['нет nullable materialId', (b) => { delete b.data.rows[0].materials[0].materialId }],
    ['материал чужой строки', (b) => { b.data.rows[0].materials[0].itemId = b.data.rows[1].id }],
    ['материал с повтором id', (b) => { b.data.rows[0].materials[1].id = b.data.rows[0].materials[0].id.toUpperCase() }],
    ['строка с повтором id', (b) => { b.data.rows[1].id = b.data.rows[0].id.toUpperCase() }],
    ['повтор в removed и rows', (b) => { b.data.removed = [{ itemId: b.data.rows[0].id, mark: 'deleted', description: 'Работа' }] }],
    ['повтор в removed', (b) => { const r = { itemId: b.data.vorId, mark: 'deleted', description: 'Работа' }; b.data.removed = [r, r] }],
    ['неверная метка removed', (b) => { b.data.removed = [{ itemId: b.data.vorId, mark: 'unknown', description: 'Работа' }] }],
    ['лишнее поле removed', (b) => { b.data.removed = [{ itemId: b.data.vorId, mark: 'dropped', description: 'Работа', quantity: 3 }] }],
  ]
  for (const [name, edit] of mutations) {
    it(name, () => {
      const body = structuredClone(response200)
      edit(body)
      assert.throws(() => validateVorContent(body), (e) => {
        assert.ok(e instanceof EstimatError)
        assert.equal(e.code, 'invalid')
        assert.ok(!e.message.includes('постороннее значение'))
        return true
      })
    })
  }
})

describe('Отказы Tender по ред. 4', () => {
  it('все 21 код POST со статусами совпадают с канонической таблицей §3.3', () => {
    const table = contractText.split('### 3.3.')[1].split('## 4.')[0]
    const rows = [...table.matchAll(/^\| (\d{3}) \| `([a-z_]+)` \|/gm)]
    assert.equal(rows.length, 21)
    assert.deepEqual(Object.fromEntries(rows.map(([, status, code]) => [code, Number(status)])), TENDER_VOR_LINK_REFUSALS)
  })
  it('ровно шесть кодов GET — подмножество таблицы POST, без отказа для disabled объекта', () => {
    const getSection = contractText.split('### 3.2.')[1].split('### 3.3.')[0]
    const refusalParagraph = getSection.split('Отказы `GET`')[1].split('(подтверждено ОСП)')[0]
    const codes = [...refusalParagraph.matchAll(/`([a-z_]+)`/g)].map(([, code]) => code)
    assert.equal(codes.length, 6)
    assert.deepEqual(Object.fromEntries(codes.map((code) => [code, TENDER_VOR_LINK_REFUSALS[code]])), TENDER_LIST_REFUSALS)
  })
  it('сопоставление отказов EstiMat при записи связи (У2, §2.4)', () => {
    assert.deepEqual(Object.fromEntries(Object.entries(ESTIMAT_VOR_CONTENT_REFUSALS).map(([code, refusal]) => [code, [refusal.status, TENDER_VOR_LINK_REFUSALS[refusal.tenderError]]])), {
      validation_failed: [400, 502],
      api_token_required: [401, 502],
      api_token_invalid: [401, 502],
      api_token_revoked: [401, 502],
      api_token_expired: [401, 502],
      insufficient_scope: [403, 502],
      not_found: [404, 422],
      vor_selection_unknown: [409, 422],
      state_conflict: [409, 409],
      rate_limited: [429, 502],
      database_busy: [503, 502],
    })
    assert.equal(ESTIMAT_VOR_CONTENT_REFUSALS.not_found.tenderError, 'source_not_found')
    assert.equal(ESTIMAT_VOR_CONTENT_REFUSALS.vor_selection_unknown.tenderError, 'source_selection_unknown')
    assert.equal(ESTIMAT_VOR_CONTENT_REFUSALS.state_conflict.tenderError, 'source_changed')
  })
})
