// Выдача оригиналов файлов выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», п. 4.6, 4.8 и раздел 6): GET и HEAD /api/doc-review/v1/files/:id
// на настоящем приложении (buildApp), настоящем PostgreSQL (tests/osp-api/lib/doc-review-db.mjs: настоящие миграции заявок и реестра, таблицы
// ключей из настоящих миграций) и поддельном хранилище S3 со счётчиком вызовов (HeadObject, GetObject: IfMatch, Range, поток кусками).
// Проверяем обещанное:
//   • 200: содержимое без изменений, заголовки ТЗ (Content-Type, Content-Length, Accept-Ranges, ETag объекта, Content-Disposition
//     filename*=UTF-8''… без сырого имени, Cache-Control: no-store, X-Content-Type-Options: nosniff), без перенаправления; GetObject —
//     с IfMatch: ETag из HeadObject;
//   • HEAD: те же заголовки без тела, GetObject не вызывается (счётчик), слота скачивания не занимает;
//   • Range: bytes=N-, bytes=N-M, bytes=-K → 206 с Content-Range; вне файла → 416 с Content-Range: bytes */<размер>; несколько
//     диапазонов и иные записи → 200 целиком; If-Range совпал → 206, не совпал, слабый или дата → 200 целиком;
//   • 409 OSP_FILE_CHANGED (отпечаток записи ≠ ETag объекта) для файла заявки и файла записи реестра, байты не отдаются; подмена
//     между HeadObject и GetObject (IfMatch) → 409; 410 OSP_FILE_MISSING для GET и HEAD; 404 — черновик обсуждения, файл тендера,
//     файл вне охвата, нет ID; 400 — не UUID; 403 — ключ без раздела;
//   • не больше 4 одновременных скачиваний на ключ → 429 с Retry-After; слот освобождается при завершении, обрыве клиента и ошибке
//     потока; поток хранилища при обрыве закрывается; передача — потоком (хранилище не вычитывается заранее);
//   • хранилище не настроено или не отвечает → 503 OSP_UNAVAILABLE с Retry-After; журнал вызовов doc_review:file с кодами и причинами;
//     ключа нет в журнале службы.
// Вспомогательные функции Range, If-Range, Content-Type и Content-Disposition (server/osp-api/src/lib/docReviewFiles.js) проверяются
// отдельно и без базы. Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них вторая часть пропускается.
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'

const BASE = '/api/doc-review/v1'
const noDeps = !fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) && 'нет зависимостей: npm ci --prefix server/osp-api'

// ── Помощники без базы ───────────────────────────────────────────────────────────────────────────────────
describe('выдача файлов: Range, If-Range, Content-Type, Content-Disposition (без базы)', { skip: noDeps }, () => {
  let files
  before(async () => { files = await import(path.join(SERVER, 'src', 'lib', 'docReviewFiles.js')) })

  it('parseRange: bytes=N-, bytes=N-M, bytes=-K; конец за файлом обрезается; регистр единицы не важен', () => {
    const { parseRange } = files
    assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 })
    assert.deepEqual(parseRange('bytes=10-', 100), { start: 10, end: 99 })
    assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 })
    assert.deepEqual(parseRange('bytes=10-10', 100), { start: 10, end: 10 })
    assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 }, 'конец за файлом — по концу файла')
    assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 })
    assert.deepEqual(parseRange('bytes=-1', 100), { start: 99, end: 99 })
    assert.deepEqual(parseRange('bytes=-500', 100), { start: 0, end: 99 }, 'последних байт больше, чем файл, — весь файл')
    assert.deepEqual(parseRange('BYTES=5-6', 100), { start: 5, end: 6 })
    assert.deepEqual(parseRange(' bytes=5-6 ', 100), { start: 5, end: 6 })
  })

  it('parseRange: начало за файлом, «bytes=-0» и любой диапазон пустого файла — вне файла (416)', () => {
    const { parseRange } = files
    for (const header of ['bytes=100-', 'bytes=101-', 'bytes=100-200', 'bytes=999999999999999999999-', 'bytes=-0']) {
      assert.deepEqual(parseRange(header, 100), { unsatisfiable: true }, header)
    }
    for (const header of ['bytes=0-', 'bytes=0-0', 'bytes=-5']) assert.deepEqual(parseRange(header, 0), { unsatisfiable: true }, `пустой файл: ${header}`)
    assert.deepEqual(parseRange('bytes=99-', 100), { start: 99, end: 99 })
  })

  it('parseRange: несколько диапазонов, другая единица и негодная запись игнорируются (null)', () => {
    const { parseRange } = files
    for (const header of ['bytes=0-1,3-4', 'bytes=0-1, 3-4', 'bytes=5-3', 'items=0-1', 'bytes', 'bytes=', 'bytes=-', 'bytes=a-b', 'bytes=0-1-2', 'bytes=0--1',
      'bytes =0-1', '0-1', '', ' ', 'bytes=1.5-3', 'bytes=-5-', 'bytes=0-1;x', 'bytes=+1-2']) {
      assert.equal(parseRange(header, 100), null, `«${header}»`)
    }
    assert.equal(parseRange(undefined, 100), null)
    assert.equal(parseRange(['bytes=0-1', 'bytes=3-4'], 100), null, 'повтор заголовка склеивается в список — несколько диапазонов')
  })

  it('ifRangeAllows: только тот же сильный ETag; слабый, чужой, дата и пустое — нет; заголовка нет — да', () => {
    const { ifRangeAllows } = files
    const etag = '"0123abcd"'
    assert.equal(ifRangeAllows(undefined, etag), true)
    assert.equal(ifRangeAllows(null, etag), true)
    assert.equal(ifRangeAllows(etag, etag), true)
    assert.equal(ifRangeAllows(` ${etag} `, etag), true)
    for (const value of [`W/${etag}`, '"other"', '0123abcd', 'Wed, 21 Oct 2026 07:28:00 GMT', '', ' ', `${etag}, "x"`]) assert.equal(ifRangeAllows(value, etag), false, `«${value}»`)
  })

  it('planFile: 200 целиком, 206, 416; If-Range без Range ничего не меняет', () => {
    const { planFile } = files
    const etag = '"e"'
    assert.deepEqual(planFile({ size: 100, etag }), { status: 200, start: 0, end: 99, length: 100 })
    assert.deepEqual(planFile({ size: 0, etag }), { status: 200, start: 0, end: -1, length: 0 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=10-19' }), { status: 206, start: 10, end: 19, length: 10 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=10-19', ifRange: etag }), { status: 206, start: 10, end: 19, length: 10 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=10-19', ifRange: '"x"' }), { status: 200, start: 0, end: 99, length: 100 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=10-19', ifRange: `W/${etag}` }), { status: 200, start: 0, end: 99, length: 100 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=200-' }), { status: 416 })
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=200-', ifRange: '"x"' }), { status: 200, start: 0, end: 99, length: 100 }, 'If-Range не совпал — Range игнорируется, даже вне файла')
    assert.deepEqual(planFile({ size: 100, etag, range: 'bytes=0-1,3-4' }), { status: 200, start: 0, end: 99, length: 100 })
    assert.deepEqual(planFile({ size: 100, etag, ifRange: '"x"' }), { status: 200, start: 0, end: 99, length: 100 })
  })

  it('contentType: сохранённый MIME, иначе application/octet-stream; негодное значение в заголовок не попадает', () => {
    const { contentType, OCTET_STREAM } = files
    assert.equal(OCTET_STREAM, 'application/octet-stream')
    assert.equal(contentType('application/pdf'), 'application/pdf')
    assert.equal(contentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    assert.equal(contentType('text/plain; charset=utf-8'), 'text/plain; charset=utf-8')
    for (const bad of [null, undefined, '', 'pdf', 'text/', '/plain', 'a b/c', 'text/html\r\nX-Evil: 1', 'text/plain; x=\n', 'x'.repeat(300), 5, 'text/html;', 'application/pdf, text/html']) {
      assert.equal(contentType(bad), OCTET_STREAM, `«${String(bad).slice(0, 30)}»`)
    }
  })

  it('contentDisposition: filename*=UTF-8\'\' по RFC 5987, без сырого имени; кавычки, скобки, апостроф, звёздочка, переводы строки и суррогаты кодируются', () => {
    const { contentDisposition } = files
    assert.equal(contentDisposition('ДС № 3.docx'), "attachment; filename*=UTF-8''%D0%94%D0%A1%20%E2%84%96%203.docx")
    assert.equal(contentDisposition('report.pdf'), "attachment; filename*=UTF-8''report.pdf")
    assert.equal(contentDisposition('a"b\'c(d)*e.txt'), "attachment; filename*=UTF-8''a%22b%27c%28d%29%2Ae.txt")
    assert.equal(contentDisposition('x\r\nSet-Cookie: a=b.txt'), "attachment; filename*=UTF-8''x%0D%0ASet-Cookie%3A%20a%3Db.txt")
    assert.equal(contentDisposition('сумма 100%.xlsx'), "attachment; filename*=UTF-8''%D1%81%D1%83%D0%BC%D0%BC%D0%B0%20100%25.xlsx")
    assert.equal(contentDisposition('😀.png'), "attachment; filename*=UTF-8''%F0%9F%98%80.png")
    assert.equal(contentDisposition('\ud800.bin'), "attachment; filename*=UTF-8''%EF%BF%BD.bin", 'одиночный суррогат — знак замены, а не ошибка')
    assert.equal(contentDisposition(''), "attachment; filename*=UTF-8''file")
    assert.equal(contentDisposition(null), "attachment; filename*=UTF-8''file")
    for (const name of ['ДС "а" № 3 (финал).docx', 'a;b=c', '..\\..\\x', 'x\u0000y']) {
      const header = contentDisposition(name)
      assert.match(header, /^attachment; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]*$/, header)
      assert.ok(!/filename=/.test(header), 'сырого filename= нет')
      assert.equal(decodeURIComponent(header.split("''")[1]), name, 'имя восстанавливается без потерь')
    }
  })

  it('fileHeaders: заголовки 200 и 206', () => {
    const { fileHeaders } = files
    const base = { size: 100, etag: '"e"', mime: 'application/pdf', name: 'ДС.pdf' }
    const whole = fileHeaders({ ...base, plan: { status: 200, start: 0, end: 99, length: 100 } })
    assert.deepEqual(whole, {
      'content-type': 'application/pdf', 'content-length': '100', 'accept-ranges': 'bytes', etag: '"e"',
      'content-disposition': "attachment; filename*=UTF-8''%D0%94%D0%A1.pdf", 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    })
    const part = fileHeaders({ ...base, mime: null, plan: { status: 206, start: 10, end: 19, length: 10 } })
    assert.equal(part['content-range'], 'bytes 10-19/100')
    assert.equal(part['content-length'], '10')
    assert.equal(part['content-type'], 'application/octet-stream')
  })

  it('исходный код выдачи файлов не перенаправляет на хранилище и не выдаёт временных ссылок', () => {
    const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/(^|\s)\/\/.*$/, '')).join('\n')
    for (const file of [['routes', 'docReview.js'], ['lib', 'docReviewFiles.js']]) {
      const code = strip(fs.readFileSync(path.join(SERVER, 'src', ...file), 'utf8'))
      assert.ok(!/getSignedUrl|presign|\.redirect\(|\blocation\b|createPresignedPost/i.test(code), `${file.join('/')}: перенаправление или временная ссылка`)
      assert.ok(!/ResponseContentDisposition|PutObjectCommand|DeleteObjectCommand|CopyObjectCommand/.test(code), `${file.join('/')}: запись в хранилище`)
    }
    const routes = fs.readFileSync(path.join(SERVER, 'src', 'routes', 'docReview.js'), 'utf8')
    assert.deepEqual([...new Set([...routes.matchAll(/new (\w+Command)\(/g)].map((m) => m[1]))].sort(), ['GetObjectCommand', 'HeadObjectCommand'], 'из хранилища — только HeadObject и GetObject (и проба HeadObject несуществующего ключа)')
  })
})

// ── Хранилище S3: подделка со счётчиком вызовов ──────────────────────────────────────────────────────────
const notFound = () => Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })
// Хранилище без права ListBucket у ключа службы: на отсутствующий объект отвечает 403 (HeadObject — Forbidden, GetObject — AccessDenied).
const forbiddenHead = () => Object.assign(new Error('Forbidden'), { name: 'Forbidden', $metadata: { httpStatusCode: 403 } })
const forbiddenGet = () => Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })
const PROBE = 'osp-api/doc-review-missing-probe/'
const preconditionFailed = () => Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } })
const md5 = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`

// Объекты: put(key, bytes) — в памяти; putLazy(key, { size, chunk, gate, failAfterFirst }) — большой, порождается по мере чтения
// (кусок i целиком из байт i & 0xff). send(command) повторяет то, что нужно от S3: HeadObject → { ETag, ContentLength }; GetObject с IfMatch
// (412 при несовпадении) и Range ('bytes=a-b') → { Body: Readable }. Все вызовы пишутся в calls, выданные потоки — в state.bodies (по
// ним видно, закрыт ли поток службой), порождённое число байт — в state.produced.
function fakeS3() {
  const objects = new Map()
  const calls = []
  const state = { produced: 0, bodies: [] }
  // afterHead — действие после HeadObject (подмена, удаление); failWith — любой вызов падает этой ошибкой; absentAs403 — отсутствующий
  // объект даёт 403, а не 404; denyKeys — на HeadObject и GetObject этих ключей 403, хотя объект есть (сбой прав); probeFails — проба
  // несуществующего ключа не отвечает; ignoreRange — GetObject игнорирует Range и отдаёт объект целиком; lengthDelta — длина в ответе
  // GetObject неверна на эту величину; wrongContentRange — Content-Range ответа GetObject другой.
  const hooks = { afterHead: null, failWith: null, absentAs403: false, denyKeys: new Set(), probeFails: null, ignoreRange: false, lengthDelta: 0, wrongContentRange: null }
  const gen = (obj) => async function* generate(from = 0, to = obj.size - 1) {
    try {
      for (let i = Math.floor(from / obj.chunk); i * obj.chunk <= to; i++) {
        const start = Math.max(i * obj.chunk, from)
        const end = Math.min((i + 1) * obj.chunk - 1, to)
        state.produced += end - start + 1
        yield Buffer.alloc(end - start + 1, i & 0xff)
        if (i === 0 && obj.gate) await obj.gate.promise
        if (i === 0 && obj.failAfterFirst) throw new Error('поток хранилища оборвался')
      }
    } finally { /* генератор закрыт */ }
  }
  const api = {
    calls,
    state,
    hooks,
    objects,
    put(key, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes))
      const etag = md5(buf)
      objects.set(key, { buf, etag, size: buf.length })
      return etag
    },
    putLazy(key, { size, chunk = 64 * 1024, gate = null, failAfterFirst = false, etag = `"lazy-${key}"` }) {
      objects.set(key, { lazy: true, size, chunk, gate, failAfterFirst, etag })
      return etag
    },
    remove(key) { objects.delete(key) },
    count(name) { return calls.filter((c) => c.name === name).length },
    reset() { calls.length = 0 },
    // Задержка, которую можно отпустить вручную: gate.release().
    gate() {
      let release
      const promise = new Promise((resolve) => { release = resolve })
      return { promise, release }
    },
    async send(command, options = {}) {
      const name = command.constructor.name
      const input = { ...command.input }
      calls.push({ name, input, signal: options.abortSignal })
      if (hooks.failWith) throw hooks.failWith
      const object = objects.get(input.Key)
      if (hooks.probeFails && input.Key.startsWith(PROBE)) throw hooks.probeFails
      if (hooks.denyKeys.has(input.Key)) throw name === 'HeadObjectCommand' ? forbiddenHead() : forbiddenGet()
      if (!object && hooks.absentAs403) throw name === 'HeadObjectCommand' ? forbiddenHead() : forbiddenGet()
      if (name === 'HeadObjectCommand') {
        if (!object) throw notFound()
        const result = { ETag: object.etag, ContentLength: object.size, $metadata: { httpStatusCode: 200 } }
        await hooks.afterHead?.(input)
        return result
      }
      if (name === 'GetObjectCommand') {
        if (!object) throw notFound()
        if (input.IfMatch && input.IfMatch !== object.etag) throw preconditionFailed()
        let from = 0
        let to = object.size - 1
        let ranged = false
        if (input.Range && !hooks.ignoreRange) {
          const m = /^bytes=(\d+)-(\d+)$/.exec(input.Range)
          if (!m) throw new Error(`хранилище не понимает Range ${input.Range}`)
          from = Number(m[1])
          to = Math.min(Number(m[2]), object.size - 1)
          ranged = true
        }
        let body
        if (object.lazy) body = Readable.from(gen(object)(from, to), { objectMode: false, highWaterMark: 64 * 1024 })
        else {
          const slice = object.buf.subarray(from, to + 1)
          // Поток кусками по 7 байт: передача идёт потоком, а не одним буфером.
          const pieces = []
          for (let i = 0; i < slice.length; i += 7) pieces.push(slice.subarray(i, i + 7))
          body = Readable.from(pieces, { objectMode: false })
        }
        state.bodies.push(body)
        return {
          Body: body, ETag: object.etag, ContentLength: to - from + 1 + hooks.lengthDelta, $metadata: { httpStatusCode: ranged ? 206 : 200 },
          ...(ranged ? { ContentRange: hooks.wrongContentRange ?? `bytes ${from}-${to}/${object.size}` } : {}),
        }
      }
      throw new Error(`неожиданная команда ${name}`)
    },
  }
  return api
}

// Запрос по настоящему сокету: нужен для обрывов и одновременных скачиваний (inject не умеет рвать соединение).
const rawRequest = (port, url, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: url, method, headers, agent: false }, (res) => resolve({ req, res }))
  req.on('error', reject)
  req.end()
})
// Тело ответа до конца или до обрыва (оборванный ответ — то, что получено).
const readAll = (res) => new Promise((resolve) => {
  const parts = []
  const done = () => resolve(Buffer.concat(parts))
  res.on('data', (c) => parts.push(c))
  res.on('end', done)
  res.on('error', done)
  res.on('close', done)
})
const firstChunk = (res) => new Promise((resolve, reject) => { res.once('data', resolve); res.once('error', reject); res.once('close', () => resolve(null)) })
const until = async (check, what, ms = 5000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail(`не дождались: ${what}`)
}

describe('GET и HEAD /api/doc-review/v1/files/:id на настоящей базе и поддельном хранилище', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let buildApp
  let defaultDeps
  let DEFAULT_LIMITS
  let app
  let s3
  const apps = []
  const logs = []
  const S = {}
  const K = {}
  const F = {}
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad02', name: 'Администратор Тест' }
  const fid = (n) => db.uuid('fil', n)
  const mid = (n) => db.uuid('msg', n)
  const NAME = 'Ведомость «ДС» № 3 (финал).docx'
  const DOC_BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7 + 3) & 0xff))
  const RETRY = '60'

  async function makeApp({ s3Config = true, limits = {}, fake = s3, now = undefined } = {}) {
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: s3Config ? { endpoint: 'http://s3.test', bucket: 'osp-test', region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' } : {},
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0, docReview: { enabled: true },
      },
      deps: { ...defaultDeps, createS3: () => fake, docReview: { cacheMs: 0 }, ...(now ? { now } : {}) },
      limits: { ...DEFAULT_LIMITS, docReviewPerKey: { max: 100000, windowMs: 60_000 }, ...limits },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    apps.push(instance)
    return instance
  }
  // Приложения, созданные тестом, закрываются после него: у каждого свой пул подключений к базе, а у тестовой базы их число ограничено.
  let temporary = []
  const tmpApp = async (options) => { const instance = await makeApp(options); temporary.push(instance); return instance }
  afterEach(async () => {
    for (const instance of temporary) { try { await instance.close() } catch { /* закрыто */ } apps.splice(apps.indexOf(instance), 1) }
    temporary = []
  })
  const listen = async (instance) => {
    await instance.listen({ host: '127.0.0.1', port: 0 })
    return instance.server.address().port
  }
  const withKey = (key = K.ok) => ({ 'x-api-key': key.secret })
  const get = (id, headers = {}, { target = app, method = 'GET', key = K.ok } = {}) =>
    target.inject({ method, url: `${BASE}/files/${id}`, headers: { ...(key ? withKey(key) : {}), ...headers }, remoteAddress: '203.0.113.60' })
  const head = (id, headers = {}, opts = {}) => get(id, headers, { ...opts, method: 'HEAD' })
  const settle = async (instance = app) => { await new Promise((resolve) => setTimeout(resolve, 30)); await instance.apiKeys.idle() }

  async function calls(key, n) {
    for (let i = 0; i < 100; i++) {
      await app.apiKeys.idle()
      const rows = db.sql(`SELECT resource, status, coalesce(row_count::text, ''), coalesce(reason, '') FROM osp_private.api_key_calls
        WHERE key_id = '${key.key.id}' ORDER BY id`).split('\n').filter(Boolean)
        .map((line) => { const [resource, status, count, reason] = line.split('|'); return { resource, status: Number(status), rows: count === '' ? null : Number(count), reason } })
      if (rows.length >= n) return rows
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('в журнале вызовов не появились ожидаемые строки')
  }
  function assertError(res, status, code) {
    assert.equal(res.statusCode, status, res.body.slice(0, 300))
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/)
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    return body
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    ;({ DEFAULT_LIMITS } = await import(path.join(SERVER, 'src', 'lib', 'limits.js')))
    db = await startDocReviewDb()
    for (const file of ['20261111_api_keys.sql', '20270320_estimat_api_key_scope.sql', '20270327_api_keys_doc_review.sql']) {
      db.sql(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', file), 'utf8'))
    }
    s3 = fakeS3()
    const seed = db.seed

    S.obj = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    S.tender = seed.tender()
    S.R1 = seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', object: S.obj, counterparty: S.cp })
    S.P1 = seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', object: S.obj, counterparties: [S.cp] })
    S.D1 = seed.contract({ id: '00000001-0000-4000-8000-0000000000d1', type: 'ds_extra', number: '3', object: S.obj, counterparties: [S.cp], parent: S.P1, request: S.R1 })
    S.Q1 = seed.contract({ id: '33333333-0000-4000-8000-0000000000c1', type: 'dp', number: '99-26', object: S.obj })

    // Файл заявки: отпечаток записи равен ETag объекта.
    const put = (key, bytes) => s3.put(key, bytes)
    F.doc = fid(0x101)
    seed.file({ owner: S.R1, id: F.doc, name: NAME, category: 'general', size: DOC_BYTES.length, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      key: 'k/doc', etag: put('k/doc', DOC_BYTES) })
    // Вложение отправленного сообщения обсуждения — выдаётся; черновик (не указан ни в одном сообщении) — 404.
    F.chat = fid(0x103)
    seed.file({ owner: S.R1, id: F.chat, name: 'Скриншот.png', category: 'doc_check_chat', size: 5, mime: 'image/png', key: 'k/chat', etag: put('k/chat', 'PNG-1') })
    seed.message({ request: S.R1, id: mid(0x201), authorName: 'Юрист ОСП', body: 'Замечания во вложении', files: [F.chat] })
    F.draft = fid(0x104)
    seed.file({ owner: S.R1, id: F.draft, name: 'черновик.png', category: 'doc_check_chat', size: 5, key: 'k/draft', etag: put('k/draft', 'DRAFT') })
    // Без отпечатка записи (прежний файл) и без MIME и размера; пустой файл; большой, порождаемый потоком; с отсутствующим объектом.
    F.legacy = fid(0x105)
    seed.file({ owner: S.R1, id: F.legacy, name: 'Прежний файл', category: 'general', size: null, mime: null, key: 'k/legacy', etag: null })
    put('k/legacy', 'старый файл без отпечатка')
    F.empty = fid(0x106)
    seed.file({ owner: S.R1, id: F.empty, name: 'Пустой.txt', category: 'general', size: 0, mime: 'text/plain', key: 'k/empty', etag: put('k/empty', '') })
    F.big = fid(0x107)
    seed.file({ owner: S.R1, id: F.big, name: 'Большой.bin', category: 'general', size: 40 * 1024 * 1024, mime: 'application/octet-stream', key: 'k/big',
      etag: s3.putLazy('k/big', { size: 40 * 1024 * 1024 }) })
    F.gone = fid(0x108)
    seed.file({ owner: S.R1, id: F.gone, name: 'Документ прежнего портала.pdf', category: 'general', key: 'k/gone', etag: '"gone"' })
    F.changed = fid(0x109)
    seed.file({ owner: S.R1, id: F.changed, name: 'Подменённый.docx', category: 'general', key: 'k/changed', etag: '"was-uploaded"' })
    put('k/changed', 'подменённое содержимое')
    // Файл записи реестра (тоже со сверкой отпечатка) и файлы вне выгрузки.
    F.contract = fid(0x404)
    seed.file({ owner: S.D1, ownerType: 'contract', id: F.contract, name: 'ДС 3.pdf', category: 'general', size: 10, mime: 'application/pdf', key: 'k/contract', etag: put('k/contract', 'ДОГОВОР-ДС3') })
    F.contractChanged = fid(0x405)
    seed.file({ owner: S.D1, ownerType: 'contract', id: F.contractChanged, name: 'Приложение.pdf', category: 'general', key: 'k/contract-changed', etag: '"was-uploaded"' })
    put('k/contract-changed', 'другое содержимое')
    F.foreign = fid(0x4f1)
    seed.file({ owner: S.Q1, ownerType: 'contract', id: F.foreign, name: 'Чужой договор.docx', category: 'general', key: 'k/foreign', etag: put('k/foreign', 'чужой') })
    F.tender = fid(0x4f2)
    seed.file({ owner: S.tender, ownerType: 'tender', id: F.tender, name: 'Файл тендера.xlsx', category: 'general', key: 'k/tender', etag: put('k/tender', 'тендер') })
    F.orphan = fid(0x4f3)
    seed.file({ owner: db.id('req'), ownerType: 'doc_check_request', id: F.orphan, name: 'Файл без заявки.docx', category: 'general', key: 'k/orphan', etag: put('k/orphan', 'сирота') })
    F.missing = '99999999-0000-4000-8000-000000000999'

    app = await makeApp()
    const issue = (name, scopes) => app.apiKeys.issue({ actor, name, scopes })
    K.ok = await issue('ПК юриста ОСП, к. 305', ['doc_review'])
    K.other = await issue('Другой ПК', ['doc_review'])
    K.rates = await issue('Ключ расценок', ['kp'])
    K.journal = await issue('ПК для журнала', ['doc_review'])
  })

  after(async () => {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db?.stop()
  })

  describe('200: содержимое и заголовки ТЗ, п. 4.6', () => {
    it('файл заявки: байты без изменений, заголовки ТЗ, без перенаправления; GetObject — с IfMatch: ETag из HeadObject', async () => {
      s3.reset()
      const res = await get(F.doc)
      assert.equal(res.statusCode, 200, res.body.slice(0, 200))
      assert.ok(res.rawPayload.equals(DOC_BYTES), 'байты те же')
      const etag = md5(DOC_BYTES)
      assert.equal(res.headers['content-type'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      assert.equal(res.headers['content-length'], String(DOC_BYTES.length))
      assert.equal(res.headers['accept-ranges'], 'bytes')
      assert.equal(res.headers.etag, etag)
      assert.equal(res.headers['cache-control'], 'no-store')
      assert.equal(res.headers['x-content-type-options'], 'nosniff')
      assert.equal(res.headers.location, undefined, 'перенаправления на хранилище нет')
      assert.equal(res.headers['content-encoding'], undefined, 'сжатия нет')
      const disposition = res.headers['content-disposition']
      assert.equal(disposition, `attachment; filename*=UTF-8''${encodeURIComponent(NAME).replace(/[()'*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
      assert.ok(!/filename=/.test(disposition) && !disposition.includes('«') && !disposition.includes('"'), 'сырого имени с кириллицей и кавычками нет')
      assert.equal(decodeURIComponent(disposition.split("''")[1]), NAME, 'имя восстанавливается без потерь')
      assert.deepEqual(s3.calls.map((c) => c.name), ['HeadObjectCommand', 'GetObjectCommand'])
      assert.deepEqual(s3.calls[0].input, { Bucket: 'osp-test', Key: 'k/doc' })
      assert.deepEqual(s3.calls[1].input, { Bucket: 'osp-test', Key: 'k/doc', IfMatch: etag }, 'без Range, с IfMatch')
    })

    it('идентификатор в верхнем регистре принимается; файл записи реестра, вложение отправленного сообщения, файл без MIME и без отпечатка записи', async () => {
      const upper = await get(F.doc.toUpperCase())
      assert.equal(upper.statusCode, 200)
      const contract = await get(F.contract)
      assert.equal(contract.statusCode, 200)
      assert.equal(contract.body, 'ДОГОВОР-ДС3')
      assert.equal(contract.headers['content-type'], 'application/pdf')
      const chat = await get(F.chat)
      assert.equal(chat.statusCode, 200)
      assert.equal(chat.body, 'PNG-1')
      const legacy = await get(F.legacy)
      assert.equal(legacy.statusCode, 200, 'отпечатка записи нет — сверять не с чем, файл выдаётся')
      assert.equal(legacy.body, 'старый файл без отпечатка')
      assert.equal(legacy.headers['content-type'], 'application/octet-stream', 'MIME не сохранён — octet-stream')
      assert.equal(legacy.headers['content-disposition'], "attachment; filename*=UTF-8''%D0%9F%D1%80%D0%B5%D0%B6%D0%BD%D0%B8%D0%B9%20%D1%84%D0%B0%D0%B9%D0%BB")
      assert.equal(legacy.headers.etag, md5(Buffer.from('старый файл без отпечатка')), 'ETag объекта есть у каждого файла')
    })

    it('пустой файл: 200 без тела с Content-Length: 0; любой диапазон — 416 с «bytes */0»', async () => {
      const res = await get(F.empty)
      assert.equal(res.statusCode, 200)
      assert.equal(res.rawPayload.length, 0)
      assert.equal(res.headers['content-length'], '0')
      const range = await get(F.empty, { range: 'bytes=0-' })
      assert.equal(range.statusCode, 416)
      assert.equal(range.headers['content-range'], 'bytes */0')
    })
  })

  describe('HEAD: те же заголовки без тела, содержимое не читается', () => {
    it('заголовки равны заголовкам GET, тела нет, GetObject не вызывается ни разу; в хранилище — один HeadObject', async () => {
      const whole = await get(F.doc)
      s3.reset()
      const res = await head(F.doc)
      assert.equal(res.statusCode, 200)
      assert.equal(res.rawPayload.length, 0, 'тела нет')
      for (const name of ['content-type', 'content-length', 'accept-ranges', 'etag', 'content-disposition', 'cache-control', 'x-content-type-options']) {
        assert.equal(res.headers[name], whole.headers[name], name)
      }
      assert.equal(res.headers['content-length'], String(DOC_BYTES.length), 'длина — файла, а не пустого тела')
      assert.deepEqual(s3.calls.map((c) => c.name), ['HeadObjectCommand'])
      assert.equal(s3.count('GetObjectCommand'), 0)
    })

    it('HEAD с Range и If-Range отвечает теми же заголовками, что GET (206 или 200), без тела и без GetObject', async () => {
      s3.reset()
      const part = await head(F.doc, { range: 'bytes=10-19' })
      assert.equal(part.statusCode, 206)
      assert.equal(part.headers['content-range'], `bytes 10-19/${DOC_BYTES.length}`)
      assert.equal(part.headers['content-length'], '10')
      assert.equal(part.rawPayload.length, 0)
      const whole = await head(F.doc, { range: 'bytes=10-19', 'if-range': '"другой"' })
      assert.equal(whole.statusCode, 200)
      assert.equal(whole.headers['content-length'], String(DOC_BYTES.length))
      const out = await head(F.doc, { range: `bytes=${DOC_BYTES.length}-` })
      assert.equal(out.statusCode, 416)
      assert.equal(out.headers['content-range'], `bytes */${DOC_BYTES.length}`)
      assert.equal(s3.count('GetObjectCommand'), 0)
    })

    it('HEAD: нет объекта — 410, подмена — 409, не в выгрузке — 404, не UUID — 400, ключа нет — 401; ни байта из хранилища', async () => {
      s3.reset()
      assert.equal((await head(F.gone)).statusCode, 410)
      assert.equal((await head(F.changed)).statusCode, 409)
      assert.equal((await head(F.contractChanged)).statusCode, 409)
      for (const id of [F.draft, F.tender, F.foreign, F.orphan, F.missing]) assert.equal((await head(id)).statusCode, 404, id)
      assert.equal((await head('abc')).statusCode, 400)
      assert.equal((await head(F.doc, {}, { key: null })).statusCode, 401)
      assert.equal((await head(F.doc, {}, { key: K.rates })).statusCode, 403)
      assert.equal(s3.count('GetObjectCommand'), 0)
    })
  })

  describe('Range и If-Range (ТЗ, п. 4.6)', () => {
    const size = DOC_BYTES.length
    const slice = (a, b) => DOC_BYTES.subarray(a, b + 1)

    it('bytes=N-, bytes=N-M и bytes=-K — 206 с Content-Range и нужными байтами; хранилищу уходит тот же диапазон', async () => {
      for (const [header, a, b] of [['bytes=100-', 100, size - 1], ['bytes=100-199', 100, 199], ['bytes=-50', size - 50, size - 1], ['bytes=0-0', 0, 0],
        ['bytes=990-5000', 990, size - 1], ['bytes=-5000', 0, size - 1], ['BYTES=7-8', 7, 8]]) {
        s3.reset()
        const res = await get(F.doc, { range: header })
        assert.equal(res.statusCode, 206, header)
        assert.equal(res.headers['content-range'], `bytes ${a}-${b}/${size}`, header)
        assert.equal(res.headers['content-length'], String(b - a + 1), header)
        assert.ok(res.rawPayload.equals(slice(a, b)), `${header}: байты диапазона`)
        assert.equal(res.headers.etag, md5(DOC_BYTES))
        assert.equal(res.headers['accept-ranges'], 'bytes')
        assert.equal(res.headers['content-disposition'].startsWith("attachment; filename*=UTF-8''"), true)
        assert.deepEqual(s3.calls[1].input, { Bucket: 'osp-test', Key: 'k/doc', IfMatch: md5(DOC_BYTES), Range: `bytes=${a}-${b}` }, header)
      }
    })

    it('If-Range совпал с ETag объекта — 206; не совпал, слабая форма, дата — 200 с файлом целиком и без Range к хранилищу', async () => {
      const etag = md5(DOC_BYTES)
      const matched = await get(F.doc, { range: 'bytes=100-199', 'if-range': etag })
      assert.equal(matched.statusCode, 206)
      assert.ok(matched.rawPayload.equals(slice(100, 199)))
      for (const value of ['"чужой"', `W/${etag}`, 'Wed, 21 Oct 2026 07:28:00 GMT', etag.slice(1, -1)]) {
        s3.reset()
        const res = await get(F.doc, { range: 'bytes=100-199', 'if-range': value })
        assert.equal(res.statusCode, 200, `If-Range ${value}`)
        assert.ok(res.rawPayload.equals(DOC_BYTES), 'файл целиком')
        assert.equal(res.headers['content-range'], undefined)
        assert.equal(s3.calls[1].input.Range, undefined, 'хранилище читается без диапазона')
      }
      // Без Range заголовок If-Range ничего не меняет.
      const plain = await get(F.doc, { 'if-range': etag })
      assert.equal(plain.statusCode, 200)
      assert.ok(plain.rawPayload.equals(DOC_BYTES))
    })

    it('несколько диапазонов, другая единица и негодная запись игнорируются: 200 с файлом целиком', async () => {
      for (const header of ['bytes=0-1,3-4', 'bytes=0-1, 5-6', 'items=0-1', 'bytes=5-3', 'bytes=', 'bytes=-', 'нечто']) {
        const res = await get(F.doc, { range: header })
        assert.equal(res.statusCode, 200, header)
        assert.ok(res.rawPayload.equals(DOC_BYTES), header)
        assert.equal(res.headers['content-range'], undefined)
      }
    })

    it('диапазон вне файла — 416 с Content-Range: bytes */<размер>; байты не читаются; тело — ошибка по-русски', async () => {
      for (const header of [`bytes=${size}-`, `bytes=${size + 500}-`, `bytes=${size}-${size + 10}`, 'bytes=-0']) {
        s3.reset()
        const res = await get(F.doc, { range: header })
        assert.equal(res.statusCode, 416, header)
        assert.equal(res.headers['content-range'], `bytes */${size}`, header)
        assert.equal(res.headers.etag, md5(DOC_BYTES))
        assert.equal(res.headers['cache-control'], 'no-store')
        assert.match(res.json().error, /[А-Яа-яЁё]/)
        assert.equal(s3.count('GetObjectCommand'), 0, 'GetObject не вызывался')
      }
    })
  })

  describe('409 OSP_FILE_CHANGED, 410 OSP_FILE_MISSING, 404, 400, доступ', () => {
    it('отпечаток записи ≠ ETag объекта: 409 для файла заявки и для файла записи реестра, байты не отдаются, GetObject не вызывается', async () => {
      for (const id of [F.changed, F.contractChanged]) {
        s3.reset()
        const res = await get(id)
        const body = assertError(res, 409, 'OSP_FILE_CHANGED')
        assert.match(body.error, /изменён/)
        assert.ok(!res.body.includes('подменённое') && !res.body.includes('другое содержимое'), 'содержимого в ответе нет')
        assert.equal(res.headers.etag, undefined)
        assert.deepEqual(s3.calls.map((c) => c.name), ['HeadObjectCommand'])
        // Диапазон не обходит проверку.
        assertError(await get(id, { range: 'bytes=0-3' }), 409, 'OSP_FILE_CHANGED')
      }
    })

    it('объект подменили между HeadObject и GetObject: IfMatch не проходит — 409, байты не отдаются', async () => {
      const key = 'k/swap'
      const old = s3.put(key, 'ПЕРВОНАЧАЛЬНОЕ')
      const id = fid(0x1a0)
      db.seed.file({ owner: S.R1, id, name: 'Подмена на лету.docx', category: 'general', key, etag: old })
      assert.equal((await get(id)).statusCode, 200, 'пока объект тот же — выдаётся')
      s3.hooks.afterHead = async () => { s3.hooks.afterHead = null; s3.put(key, 'ПОДМЕНЁННОЕ СОДЕРЖИМОЕ') }
      s3.reset()
      const res = await get(id)
      assertError(res, 409, 'OSP_FILE_CHANGED')
      assert.ok(!res.body.includes('ПОДМЕНЁННОЕ'))
      assert.deepEqual(s3.calls.map((c) => c.name), ['HeadObjectCommand', 'GetObjectCommand'])
      assert.equal(s3.calls[1].input.IfMatch, old, 'GetObject запрошен с ETag из HeadObject')
      // Объект исчез между вызовами — 410.
      s3.put(key, 'ПЕРВОНАЧАЛЬНОЕ-2')
      db.sql(`UPDATE public.s3_documents SET content_etag = '${md5(Buffer.from('ПЕРВОНАЧАЛЬНОЕ-2'))}' WHERE id = '${id}'`)
      s3.hooks.afterHead = async () => { s3.hooks.afterHead = null; s3.remove(key) }
      assertError(await get(id), 410, 'OSP_FILE_MISSING')
    })

    it('объекта нет в хранилище: 410 OSP_FILE_MISSING для GET и HEAD (раскрытия чужих данных нет: файл виден в пакете)', async () => {
      s3.reset()
      assertError(await get(F.gone), 410, 'OSP_FILE_MISSING')
      assertError(await head(F.gone), 410, 'OSP_FILE_MISSING')
      assert.equal(s3.count('GetObjectCommand'), 0)
    })

    it('черновик обсуждения, файл тендера, файл вне охвата, файл несуществующей заявки и нет ID — 404 с одним и тем же ответом; хранилище не трогается', async () => {
      s3.reset()
      const bodies = new Set()
      for (const id of [F.draft, F.tender, F.foreign, F.orphan, F.missing, S.R1, S.D1, S.P1]) {
        const res = await get(id)
        assertError(res, 404, 'OSP_NOT_FOUND')
        bodies.add(res.body)
      }
      assert.equal(bodies.size, 1, 'причины «нет», «чужое» и «черновик» не различаются')
      assert.equal(s3.calls.length, 0, 'до хранилища дело не дошло')
    })

    it('ID не UUID — 400 OSP_BAD_REQUEST (после проверки ключа)', async () => {
      for (const id of ['abc', '123', 'f1f1f1f1-0000-4000-8000-0000000010f', `${F.doc}x`, '%20', 'null']) assertError(await get(id), 400, 'OSP_BAD_REQUEST')
      assertError(await get('abc', {}, { key: null }), 401, 'OSP_API_KEY_MISSING')
    })

    it('ключ без раздела doc_review — 403 OSP_API_KEY_SCOPE; без ключа и с ключом только в ?key= — 401; хранилище не трогается', async () => {
      s3.reset()
      assertError(await get(F.doc, {}, { key: K.rates }), 403, 'OSP_API_KEY_SCOPE')
      assertError(await get(F.doc, {}, { key: null }), 401, 'OSP_API_KEY_MISSING')
      const viaQuery = await app.inject({ method: 'GET', url: `${BASE}/files/${F.doc}?key=${K.ok.secret}`, remoteAddress: '203.0.113.61' })
      assertError(viaQuery, 401, 'OSP_API_KEY_MISSING')
      assert.equal(s3.calls.length, 0)
    })

    it('методы кроме GET и HEAD на /files/:id не обслуживаются', async () => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const res = await app.inject({ method, url: `${BASE}/files/${F.doc}`, headers: withKey(), remoteAddress: '203.0.113.62', ...(method === 'OPTIONS' ? {} : { payload: {} }) })
        assert.ok(res.statusCode >= 400, `${method}: ${res.statusCode}`)
        assert.equal(res.headers['access-control-allow-origin'], undefined)
      }
    })
  })

  describe('хранилище недоступно или не настроено: 503 OSP_UNAVAILABLE с Retry-After', () => {
    it('хранилище не настроено (нет настроек S3): GET и HEAD — 503, слот скачивания не занят', async () => {
      const bare = await tmpApp({ s3Config: false, limits: { docReviewDownloadsPerKey: 1 } })
      for (const method of ['GET', 'HEAD', 'GET', 'GET']) {
        const res = await get(F.doc, {}, { target: bare, method })
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], RETRY)
      }
    })

    it('хранилище не отвечает (таймаут, отказ службы): GET и HEAD — 503; слот освобождён; не путается с «файла нет»', async () => {
      const limited = await tmpApp({ limits: { docReviewDownloadsPerKey: 1 } })
      s3.hooks.failWith = Object.assign(new Error('Socket timed out'), { name: 'TimeoutError' })
      try {
        for (const method of ['GET', 'HEAD', 'GET', 'GET']) {
          const res = await get(F.doc, {}, { target: limited, method })
          assertError(res, 503, 'OSP_UNAVAILABLE')
          assert.equal(res.headers['retry-after'], RETRY, method)
        }
        s3.hooks.failWith = Object.assign(new Error('Internal'), { name: 'InternalError', $metadata: { httpStatusCode: 500 } })
        assertError(await get(F.doc, {}, { target: limited }), 503, 'OSP_UNAVAILABLE')
      } finally { s3.hooks.failWith = null }
      assert.equal((await get(F.doc, {}, { target: limited })).statusCode, 200, 'хранилище ожило — слот свободен, файл выдаётся')
    })
  })

  // У ключа службы может не быть права ListBucket: тогда хранилище отвечает 403, а не 404, на отсутствующий объект (src/app.js: HeadBucket
  // требует ListBucket). Один и тот же 403 — «нет объекта» (410) или «нет прав» (503): решает проба несуществующего ключа.
  describe('403 хранилища на HeadObject: калибровка «как хранилище сообщает об отсутствующем объекте»', () => {
    const probes = () => s3.calls.filter((c) => c.name === 'HeadObjectCommand' && c.input.Key.startsWith(PROBE))
    const calibrationLines = (from) => logs.slice(from).flatMap((chunk) => String(chunk).split('\n')).filter(Boolean).map((l) => JSON.parse(l))
      .filter((l) => String(l.msg).startsWith('doc-review storage: absent object answers'))
    const reset = () => { Object.assign(s3.hooks, { absentAs403: false, denyKeys: new Set(), probeFails: null, afterHead: null }); s3.reset() }

    it('хранилище отвечает 403 на любой отсутствующий ключ: 403 на файле — 410 OSP_FILE_MISSING (GET и HEAD); проба одна, результат кешируется, раз в час — заново; в журнале службы одна строка', async () => {
      const clock = { t: Date.parse('2026-12-14T06:00:00Z') }
      const instance = await tmpApp({ now: () => clock.t })
      reset()
      s3.hooks.absentAs403 = true
      const from = logs.length
      try {
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 1, 'первая проба')
        assert.match(probes()[0].input.Key, new RegExp(`^${PROBE}[0-9a-f-]{36}$`), 'ключ пробы — случайный, в служебном каталоге')
        assert.equal(probes()[0].input.Bucket, 'osp-test')
        assertError(await head(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 1, 'результат калибровки кешируется: повторных проб нет')
        assert.equal(s3.count('GetObjectCommand'), 0)
        // Существующие файлы выдаются как обычно, пробы им не нужны.
        assert.equal((await get(F.doc, {}, { target: instance })).statusCode, 200)
        assert.equal(probes().length, 1)
        // Через час проба повторяется при очередном 403; тот же результат — новой строки в журнале нет.
        clock.t += 60 * 60_000 - 1
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 1, 'без малого час — кеш действует')
        clock.t += 1
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 2, 'час прошёл — калибровка заново')
        await settle(instance)
        const lines = calibrationLines(from)
        assert.equal(lines.length, 1, 'в журнале службы одна строка — при первой калибровке, не при каждой')
        assert.equal(lines[0].absentObjectAnswers, 403)
        assert.ok(!JSON.stringify(lines).includes('k/gone') && !JSON.stringify(lines).includes(K.ok.secret))
        const rows = await calls(K.ok, 1)
        assert.ok(rows.filter((r) => r.reason === 'file_missing').length >= 5, 'журнал ключа: причина file_missing')
      } finally { reset() }
    })

    it('403 только на одном файле, а отсутствующий ключ даёт 404: это сбой прав — 503 OSP_UNAVAILABLE; отсутствующий объект по-прежнему 410', async () => {
      const instance = await tmpApp()
      reset()
      s3.hooks.denyKeys = new Set(['k/doc'])
      const from = logs.length
      try {
        for (const method of ['GET', 'HEAD']) {
          const res = await get(F.doc, {}, { target: instance, method })
          assert.equal(res.statusCode, 503, method)
          assert.equal(res.headers['retry-after'], RETRY)
          if (method === 'GET') assertError(res, 503, 'OSP_UNAVAILABLE')
        }
        assert.equal(probes().length, 1, 'проба одна, результат (404) кешируется')
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 1)
        await settle(instance)
        const lines = calibrationLines(from)
        assert.equal(lines.length, 1)
        assert.equal(lines[0].absentObjectAnswers, 404)
        const rows = await calls(K.ok, 1)
        assert.ok(rows.some((r) => r.status === 503 && r.reason === 'storage_unavailable'))
      } finally { reset() }
    })

    it('смена ответа хранилища между калибровками: результат пересматривается через час, в журнале службы строка при смене', async () => {
      const clock = { t: Date.parse('2026-12-14T06:00:00Z') }
      const instance = await tmpApp({ now: () => clock.t })
      reset()
      const from = logs.length
      try {
        s3.hooks.denyKeys = new Set(['k/doc'])
        assert.equal((await get(F.doc, {}, { target: instance })).statusCode, 503, 'проба 404 — сбой прав')
        s3.hooks.denyKeys = new Set()
        s3.hooks.absentAs403 = true
        assertError(await get(F.gone, {}, { target: instance }), 503, 'OSP_UNAVAILABLE')
        assert.equal(probes().length, 1, 'пока кеш действует, хранилище считается отвечающим 404: 403 на отсутствующем объекте — сбой прав')
        clock.t += 60 * 60_000
        assertError(await get(F.gone, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        assert.equal(probes().length, 2)
        await settle(instance)
        assert.deepEqual(calibrationLines(from).map((l) => l.absentObjectAnswers), [404, 403], 'строка при каждой смене')
      } finally { reset() }
    })

    it('проба не удалась (хранилище не отвечает, неожиданная ошибка): 503, результат не кешируется — следующий 403 пробует снова; одновременные 403 делят одну пробу', async () => {
      const instance = await tmpApp()
      reset()
      s3.hooks.absentAs403 = true
      s3.hooks.probeFails = Object.assign(new Error('Socket timed out'), { name: 'TimeoutError' })
      try {
        assertError(await get(F.gone, {}, { target: instance }), 503, 'OSP_UNAVAILABLE')
        assertError(await get(F.gone, {}, { target: instance }), 503, 'OSP_UNAVAILABLE')
        assert.equal(probes().length, 2, 'неудачная проба не запоминается')
        s3.hooks.probeFails = null
        const parallel = await Promise.all([get(F.gone, {}, { target: instance }), get(F.gone, {}, { target: instance }), head(F.gone, {}, { target: instance })])
        assert.deepEqual(parallel.map((r) => r.statusCode), [410, 410, 410])
        assert.equal(probes().length, 3, 'три одновременных запроса — одна проба')
      } finally { reset() }
    })

    it('403 на GetObject после удачного HeadObject (объект исчез между вызовами) при хранилище, отвечающем 403 на отсутствующее, — 410; без такого хранилища — 503', async () => {
      const key = 'k/vanish'
      const etag = s3.put(key, 'ИСЧЕЗАЮЩИЙ')
      const id = fid(0x1c0)
      db.seed.file({ owner: S.R1, id, name: 'Исчезающий.bin', category: 'general', key, etag })
      const instance = await tmpApp()
      reset()
      try {
        s3.hooks.absentAs403 = true
        s3.hooks.afterHead = async () => { s3.hooks.afterHead = null; s3.remove(key) }
        assertError(await get(id, {}, { target: instance }), 410, 'OSP_FILE_MISSING')
        s3.put(key, 'ИСЧЕЗАЮЩИЙ')
        const strict = await tmpApp()
        s3.hooks.absentAs403 = false
        s3.hooks.denyKeys = new Set([key])
        assert.equal((await get(id, {}, { target: strict })).statusCode, 503)
      } finally { reset(); s3.remove(key) }
    })

    it('без 403 проб не бывает: обычные ответы 200, 404 хранилища (410) и 412 проб не вызывают', async () => {
      reset()
      assert.equal((await get(F.doc)).statusCode, 200)
      assertError(await get(F.gone), 410, 'OSP_FILE_MISSING')
      assert.equal(probes().length, 0)
    })
  })

  describe('хранилище отдало не то, что просили: длина и Content-Range проверяются', () => {
    const restore = () => Object.assign(s3.hooks, { ignoreRange: false, lengthDelta: 0, wrongContentRange: null })

    it('хранилище проигнорировало Range и отдало объект целиком: 503 OSP_UNAVAILABLE, поток закрыт, байты клиенту не уходят, слот скачивания свободен', async () => {
      const instance = await tmpApp({ limits: { docReviewDownloadsPerKey: 1 } })
      s3.hooks.ignoreRange = true
      const mark = s3.state.bodies.length
      const from = logs.length
      try {
        const res = await get(F.doc, { range: 'bytes=100-199' }, { target: instance })
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], RETRY)
        assert.ok(!res.rawPayload.equals(DOC_BYTES) && res.rawPayload.length < 400, 'тело — только ошибка, не содержимое файла')
        assert.equal(res.headers['content-range'], undefined)
        assert.equal(s3.state.bodies.slice(mark).length, 1)
        assert.ok(s3.state.bodies.at(-1).destroyed, 'поток хранилища закрыт')
        await settle(instance)
        const error = logs.slice(from).flatMap((c) => String(c).split('\n')).filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.msg === 'doc-review storage returned not what was asked')
        assert.ok(error, 'в журнале службы — строка о несовпадении')
        assert.deepEqual([error.expected, error.got, error.partial, error.rangeMatches], [100, DOC_BYTES.length, true, false])
        assert.ok(!JSON.stringify(error).includes(K.ok.secret) && !JSON.stringify(error).includes('k/doc'), 'ни ключа API, ни ключа объекта в журнале нет')
        s3.hooks.ignoreRange = false
        const next = await get(F.doc, { range: 'bytes=100-199' }, { target: instance })
        assert.equal(next.statusCode, 206, 'слот освобождён, без отказа хранилища всё работает')
        assert.ok(next.rawPayload.equals(DOC_BYTES.subarray(100, 200)))
      } finally { restore() }
    })

    it('длина ответа хранилища не равна запрошенной (на 200 и на 206) или Content-Range другой — 503, поток закрыт', async () => {
      const instance = await tmpApp()
      try {
        for (const [hook, headers] of [[{ lengthDelta: -1 }, {}], [{ lengthDelta: 1 }, {}], [{ lengthDelta: -1 }, { range: 'bytes=0-9' }],
          [{ wrongContentRange: 'bytes 0-99/1000' }, { range: 'bytes=100-199' }], [{ wrongContentRange: `bytes 100-199/${DOC_BYTES.length + 1}` }, { range: 'bytes=100-199' }]]) {
          Object.assign(s3.hooks, hook)
          const mark = s3.state.bodies.length
          const res = await get(F.doc, headers, { target: instance })
          assertError(res, 503, 'OSP_UNAVAILABLE')
          assert.ok(s3.state.bodies.slice(mark).every((b) => b.destroyed), JSON.stringify(hook))
          restore()
        }
        // Верные ответы проходят: 200 целиком и 206 с тем же Content-Range.
        assert.equal((await get(F.doc, {}, { target: instance })).statusCode, 200)
        assert.equal((await get(F.doc, { range: 'bytes=0-9' }, { target: instance })).statusCode, 206)
        const rows = await calls(K.ok, 1)
        assert.ok(rows.some((r) => r.status === 503 && r.reason === 'storage_mismatch'))
      } finally { restore() }
    })
  })

  describe('поток, слоты скачивания и обрыв клиента', () => {
    it('передача потоком: хранилище не вычитывается заранее — пока клиент не читает, порождается ограниченный объём; весь файл доходит без искажений', async () => {
      const port = await listen(await tmpApp())
      s3.state.produced = 0
      const mark = s3.state.bodies.length
      const { res } = await rawRequest(port, `${BASE}/files/${F.big}`, { headers: withKey() })
      assert.equal(res.statusCode, 200)
      assert.equal(res.headers['content-length'], String(40 * 1024 * 1024))
      res.pause()
      await new Promise((resolve) => setTimeout(resolve, 400))
      // Читай служба объект целиком в память, хранилище отдало бы все 40 МБ сразу; потоком — только то, что влезло в буферы сокета.
      assert.ok(s3.state.produced > 0 && s3.state.produced < 24 * 1024 * 1024, `порождено ${s3.state.produced} байт из 40 МБ, пока клиент не читает`)
      // Дочитываем: хеш равен хешу порождённого содержимого.
      const expected = crypto.createHash('sha256')
      for (let i = 0; i * 65536 < 40 * 1024 * 1024; i++) expected.update(Buffer.alloc(65536, i & 0xff))
      const actual = crypto.createHash('sha256')
      let total = 0
      res.on('data', (c) => { actual.update(c); total += c.length })
      res.resume()
      await new Promise((resolve) => res.on('end', resolve))
      assert.equal(total, 40 * 1024 * 1024)
      assert.equal(actual.digest('hex'), expected.digest('hex'))
      await until(() => s3.state.bodies.slice(mark).every((b) => b.destroyed), 'закрытие потока хранилища после передачи')
    })

    it('не больше 4 одновременных скачиваний на ключ: пятое — 429 OSP_RATE_LIMIT с Retry-After; другой ключ и HEAD не затронуты', async () => {
      const instance = await tmpApp()
      const port = await listen(instance)
      const gate = s3.gate()
      const etag = s3.putLazy('k/held', { size: 1024 * 1024, gate })
      const id = fid(0x1b0)
      db.seed.file({ owner: S.R1, id, name: 'Удерживаемый.bin', category: 'general', key: 'k/held', etag })
      const held = []
      const mark = s3.state.bodies.length
      const heldBodies = () => s3.state.bodies.slice(mark).filter((b) => !b.readableEnded)
      try {
        for (let i = 0; i < 4; i++) {
          const { req, res } = await rawRequest(port, `${BASE}/files/${id}`, { headers: withKey(K.ok) })
          assert.equal(res.statusCode, 200)
          assert.ok(await firstChunk(res), 'первый кусок получен — скачивание началось')
          held.push({ req, res })
        }
        const fifth = await rawRequest(port, `${BASE}/files/${id}`, { headers: withKey(K.ok) })
        assert.equal(fifth.res.statusCode, 429)
        assert.equal(fifth.res.headers['retry-after'], '10')
        const body = JSON.parse((await readAll(fifth.res)).toString('utf8'))
        assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
        assert.equal(body.code, 'OSP_RATE_LIMIT')
        assert.match(body.error, /[А-Яа-яЁё]/)
        // Предел — на ключ, а не на адрес или службу; HEAD слота не занимает; другие запросы того же ключа (me, пакеты) работают.
        const other = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.other) })
        assert.equal(other.res.statusCode, 200)
        await readAll(other.res)
        const headRes = await rawRequest(port, `${BASE}/files/${id}`, { method: 'HEAD', headers: withKey(K.ok) })
        assert.equal(headRes.res.statusCode, 200)
        assert.equal((await rawRequest(port, `${BASE}/me`, { headers: withKey(K.ok) })).res.statusCode, 200)
        // Обрыв одного скачивания освобождает слот: шестое проходит.
        held[0].req.destroy()
        await until(async () => {
          const probe = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.ok) })
          const code = probe.res.statusCode
          await readAll(probe.res)
          return code === 200
        }, 'слот освобождён после обрыва клиента')
        // Закрылся и поток хранилища оборванного скачивания.
        await until(() => heldBodies().some((b) => b.destroyed), 'поток хранилища закрыт')
      } finally {
        gate.release()
        for (const { req } of held) req.destroy()
      }
      // Все скачивания закончены или оборваны — слоты свободны: снова четыре подряд.
      for (let i = 0; i < 5; i++) {
        const res = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.ok) })
        assert.equal(res.res.statusCode, 200, `скачивание ${i + 1} после освобождения`)
        await readAll(res.res)
      }
    })

    it('слот освобождается при завершении, обрыве клиента и ошибке потока хранилища (предел — одно скачивание на ключ)', async () => {
      const one = await tmpApp({ limits: { docReviewDownloadsPerKey: 1 } })
      const port = await listen(one)
      // Завершение: подряд три скачивания.
      for (let i = 0; i < 3; i++) {
        const { res } = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.other) })
        assert.equal(res.statusCode, 200, `после завершения ${i}`)
        assert.ok((await readAll(res)).equals(DOC_BYTES))
      }
      // Обрыв клиента: удерживаемое скачивание рвём — следующее проходит; журнал помнит обрыв.
      const gate = s3.gate()
      const key = 'k/held-one'
      const heldId = fid(0x1b1)
      db.seed.file({ owner: S.R1, id: heldId, name: 'Один слот.bin', category: 'general', key, etag: s3.putLazy(key, { size: 1024 * 1024, gate }) })
      const held = await rawRequest(port, `${BASE}/files/${heldId}`, { headers: withKey(K.other) })
      assert.ok(await firstChunk(held.res))
      const busy = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.other) })
      assert.equal(busy.res.statusCode, 429, 'слот занят удерживаемым скачиванием')
      await readAll(busy.res)
      const heldBody = s3.state.bodies.at(-1)
      held.req.destroy()
      await until(async () => {
        const probe = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.other) })
        const code = probe.res.statusCode
        await readAll(probe.res)
        return code === 200
      }, 'слот освобождён после обрыва')
      await until(() => heldBody.destroyed, 'поток хранилища закрыт при обрыве клиента')
      gate.release()
      // Ошибка потока хранилища посреди передачи: клиент получает оборванный ответ, слот освобождается.
      const failing = fid(0x1b2)
      db.seed.file({ owner: S.R1, id: failing, name: 'Падающий.bin', category: 'general', key: 'k/failing',
        etag: s3.putLazy('k/failing', { size: 1024 * 1024, failAfterFirst: true }) })
      const broken = await rawRequest(port, `${BASE}/files/${failing}`, { headers: withKey(K.other) })
      const got = await readAll(broken.res)
      assert.ok(got.length < 1024 * 1024, `получено ${got.length} байт из ${broken.res.headers['content-length']}: ответ оборван`)
      assert.equal(broken.res.complete, false, 'ответ не завершён — клиент увидит обрыв и докачает')
      await until(async () => {
        const probe = await rawRequest(port, `${BASE}/files/${F.doc}`, { headers: withKey(K.other) })
        const code = probe.res.statusCode
        await readAll(probe.res)
        return code === 200
      }, 'слот освобождён после ошибки потока')
    })

    it('обрыв клиента во время скачивания пишется в журнал ключа: код начатого ответа и причина aborted', async () => {
      const instance = await tmpApp()
      const port = await listen(instance)
      const gate = s3.gate()
      const id = fid(0x1b3)
      db.seed.file({ owner: S.R1, id, name: 'Обрыв.bin', category: 'general', key: 'k/abort', etag: s3.putLazy('k/abort', { size: 1024 * 1024, gate }) })
      const { req, res } = await rawRequest(port, `${BASE}/files/${id}`, { headers: withKey(K.journal) })
      assert.ok(await firstChunk(res))
      req.destroy()
      const rows = await calls(K.journal, 1)
      gate.release()
      assert.deepEqual(rows.at(-1), { resource: 'doc_review:file', status: 200, rows: 1, reason: 'aborted' })
    })
  })

  describe('журнал вызовов и журнал службы', () => {
    it('строки doc_review:file: код ответа, число файлов и причина отказа; ключа и адреса с параметрами нет', async () => {
      const ip = '203.0.113.70'
      const call = (id, headers = {}, method = 'GET') => app.inject({ method, url: `${BASE}/files/${id}`, headers: { ...withKey(K.journal), ...headers }, remoteAddress: ip })
      await call(F.doc)
      await call(F.doc, { range: 'bytes=10-19' })
      await call(F.doc, {}, 'HEAD')
      await call(F.missing)
      await call('abc')
      await call(F.changed)
      await call(F.gone)
      await call(F.doc, { range: 'bytes=5000-' })
      const rows = await calls(K.journal, 9)
      assert.deepEqual(rows.slice(-8), [
        { resource: 'doc_review:file', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:file', status: 206, rows: 1, reason: '' },
        { resource: 'doc_review:file', status: 200, rows: 1, reason: '' },
        { resource: 'doc_review:file', status: 404, rows: 0, reason: 'not_found' },
        { resource: 'doc_review:file', status: 400, rows: null, reason: 'bad_param' },
        { resource: 'doc_review:file', status: 409, rows: null, reason: 'file_changed' },
        { resource: 'doc_review:file', status: 410, rows: null, reason: 'file_missing' },
        { resource: 'doc_review:file', status: 416, rows: 0, reason: 'range' },
      ])
      const text = db.sql(`SELECT concat_ws('|', resource, status, row_count, ms, ip, reason) FROM osp_private.api_key_calls WHERE key_id = '${K.journal.key.id}'`)
      assert.ok(!text.includes(K.journal.secret) && !/key=|\?/.test(text))
    })

    it('журнал службы: строки ответов перехвачены, ключа, ключа хранилища и адреса с параметрами в них нет', async () => {
      await settle()
      const from = logs.length
      await app.inject({ method: 'GET', url: `${BASE}/files/${F.doc}?key=${K.ok.secret}`, remoteAddress: '203.0.113.71' })
      await get(F.doc, {}, { key: K.ok })
      await get(F.gone, {}, { key: K.ok })
      await settle()
      const lines = logs.slice(from).flatMap((chunk) => String(chunk).split('\n')).filter(Boolean).map((line) => JSON.parse(line))
      const answered = lines.filter((l) => l.msg === 'request')
      assert.deepEqual(answered.map((l) => [l.method, l.route, l.status]), [
        ['GET', `${BASE}/files/:id`, 401], ['GET', `${BASE}/files/:id`, 200], ['GET', `${BASE}/files/:id`, 410],
      ])
      const text = logs.slice(from).join('\n')
      for (const key of Object.values(K)) assert.ok(!text.includes(key.secret), 'ключ в журнале службы')
      assert.ok(!/key=/i.test(text), 'адрес с ?key= в журнале службы')
      assert.ok(!text.includes('k/doc') && !text.includes('osp-test'), 'ключ объекта и имя бакета в журнале службы не пишутся')
    })
  })

  describe('чтение и запись базы', () => {
    it('после обхода выдачи таблицы портала прежние; файлы не меняются; отметки о прочтении не тронуты', async () => {
      const TABLES = ['doc_check_requests', 'doc_check_request_comments', 'doc_check_request_audit_log', 'doc_check_talk_reads', 'contracts', 's3_documents']
      const digest = () => db.sql(TABLES.map((t) => `SELECT '${t}', count(*), md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.${t} x`).join('\nUNION ALL\n'))
      const before = digest()
      for (const id of [F.doc, F.chat, F.contract, F.legacy, F.gone, F.changed, F.draft, F.tender]) { await get(id); await head(id); await get(id, { range: 'bytes=1-3' }) }
      await settle()
      assert.equal(digest(), before)
    })
  })
})
