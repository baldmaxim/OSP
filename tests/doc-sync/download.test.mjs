// Скачивание файлов (download.js, ТЗ п. 5.4) против фальшивого API: .part в .sync и ETag рядом, докачка Range + If-Range,
// 200 вместо 206, 416, проверка размера и SHA-256, ровно две загрузки при неверном хеше, sha256: null, 404/409/410,
// 429 без Retry-After, предел одновременных скачиваний, копия по SHA-256 с проверкой источника.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { ApiError } from '../../clients/doc-sync/lib/api.js'
import { MAX_VERIFIED_DOWNLOADS, createDownloader, createLimiter, hashFile } from '../../clients/doc-sync/lib/download.js'
import { makeCycleEnv, memoryLog } from './lib/helpers.mjs'
import { startFakeApi, sha256, uuid } from './lib/fake-api.mjs'

const CONTENT = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' // 40 байт
const ID = uuid(0x3001)

describe('Скачивание файлов', () => {
  let api
  let env
  let log
  let syncDir

  beforeEach(async () => {
    api = await startFakeApi()
    env = await makeCycleEnv(api)
    syncDir = path.join(env.root, '.sync')
    log = memoryLog()
  })
  afterEach(async () => {
    await api.close()
    env.cleanup()
  })

  const downloader = (extra = {}) => createDownloader({ api: env.api, syncDir, log, limit: 4, ...extra })
  const partPath = (id = ID) => path.join(syncDir, 'parts', `${id}.part`)
  const metaPath = (id = ID) => `${partPath(id)}.json`
  const spec = (extra = {}) => ({ id: ID, size: CONTENT.length, sha256: sha256(CONTENT), ...extra })

  it('чистая загрузка: тело пишется в .sync/parts/<id>.part, рядом ETag ответа; размер и SHA-256 сверены; в папку заявки ничего не попало', async () => {
    api.setFile(ID, { content: CONTENT, chunkSize: 7 })
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(got.downloads, 1)
    assert.equal(got.size, 40)
    assert.equal(got.sha256, sha256(CONTENT))
    assert.equal(got.part, partPath())
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
    assert.equal(JSON.parse(fs.readFileSync(metaPath(), 'utf8')).etag, got.etag)
    assert.match(got.etag, /^"e-[0-9a-f]{16}"$/)
    assert.deepEqual(fs.readdirSync(env.root), ['.sync'])
    assert.equal(api.fileCalls(ID)[0].range, null)
    assert.equal(api.downloads(ID), 1)
  })

  it('обрыв посреди тела: докачка с места обрыва — Range: bytes=<n>- и If-Range: <ETag>; дублей и неполных файлов нет', async () => {
    api.setFile(ID, { content: CONTENT, chunkSize: 4, delayMs: 5 })
    api.fault({ match: '/files/', dropAfterBytes: 12 })
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(got.downloads, 1, 'докачка — та же загрузка')
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT, 'ни потерь, ни дублей: байты один в один')
    const calls = api.fileCalls(ID)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].range, null)
    assert.match(calls[1].range, /^bytes=(\d+)-$/)
    const from = Number(/^bytes=(\d+)-$/.exec(calls[1].range)[1])
    assert.ok(from > 0 && from < 40, `продолжили с ${from}`)
    assert.equal(calls[1].ifRange, got.etag, 'If-Range — ETag из прежнего ответа')
    assert.equal(calls[1].status, 206)
    assert.ok(log.records.some((r) => r.event === 'file_resume'))
    assert.equal(fs.existsSync(path.join(env.root, 'ЖК')), false)
  })

  it('обрывы подряд сверх предела: ошибка наверх, .part и ETag остаются; следующий вызов (следующий цикл) продолжает с места обрыва', async () => {
    api.setFile(ID, { content: CONTENT, chunkSize: 4, delayMs: 5 })
    api.fault({ match: '/files/', dropAfterBytes: 8, times: 2 })
    const dl = downloader({ resumeAttempts: 1 })
    await assert.rejects(dl.fetchFile(spec()), (err) => err instanceof ApiError && err.kind === 'network')
    const partial = fs.statSync(partPath()).size
    assert.ok(partial > 0 && partial < 40, `в .part ${partial} байт`)
    assert.ok(fs.existsSync(metaPath()), 'ETag сохранён рядом')
    api.resetCalls()
    const got = await dl.fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
    const calls = api.fileCalls(ID)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].range, `bytes=${partial}-`)
    assert.equal(calls[0].status, 206)
  })

  it('ETag объекта сменился: сервер ответил 200 на Range + If-Range — файл скачивается заново целиком, а не склеивается', async () => {
    api.setFile(ID, { content: CONTENT, etag: '"new-etag"' })
    fs.mkdirSync(path.dirname(partPath()), { recursive: true })
    fs.writeFileSync(partPath(), CONTENT.slice(0, 15))
    fs.writeFileSync(metaPath(), JSON.stringify({ etag: '"old-etag"' }))
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(got.etag, '"new-etag"')
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
    const [call] = api.fileCalls(ID)
    assert.equal(call.range, 'bytes=15-')
    assert.equal(call.ifRange, '"old-etag"')
    assert.equal(call.status, 200)
    assert.equal(JSON.parse(fs.readFileSync(metaPath(), 'utf8')).etag, '"new-etag"')
  })

  it('416 (диапазон вне файла): .part выбрасывается, файл скачивается заново целиком', async () => {
    // Объект короче, чем .part: так бывает, когда в хранилище подменили файл, а ETag случайно совпал.
    const real = 'коротко'
    api.setFile(ID, { content: real, etag: '"same"' })
    fs.mkdirSync(path.dirname(partPath()), { recursive: true })
    fs.writeFileSync(partPath(), 'x'.repeat(20))
    fs.writeFileSync(metaPath(), JSON.stringify({ etag: '"same"' }))
    const got = await downloader().fetchFile({ id: ID, size: 40, sha256: sha256(real) })
    assert.equal(got.status, 'ok', 'совпал SHA-256 пакета; расхождение размера — только предупреждение')
    assert.equal(fs.readFileSync(partPath(), 'utf8'), real)
    const calls = api.fileCalls(ID)
    assert.deepEqual(calls.map((c) => c.status), [416, 200])
    assert.equal(calls[0].range, 'bytes=20-')
    assert.equal(calls[1].range, null)
    assert.ok(log.records.some((r) => r.event === 'file_size_differs'))
  })

  it('неверный SHA-256: одна повторная загрузка, затем байты сохраняются как есть (mismatch) с фактическим хешем; всего две загрузки', async () => {
    const stored = 'ПОДМЕНА'.padEnd(40, '!')
    api.setFile(ID, { content: stored })
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'mismatch')
    assert.equal(got.reason, 'sha256')
    assert.equal(got.downloads, MAX_VERIFIED_DOWNLOADS)
    assert.equal(got.sha256, sha256(stored), 'фактический SHA-256')
    assert.equal(api.downloads(ID), 2, 'ровно две загрузки')
    assert.equal(fs.readFileSync(partPath(), 'utf8'), stored, 'байты сохранены')
    assert.ok(log.records.some((r) => r.event === 'file_verify_retry'))
    assert.ok(log.records.some((r) => r.event === 'file_hash_mismatch' && r.actual === sha256(stored)))
  })

  it('первая загрузка неверна, вторая верна — файл принят, загрузок две', async () => {
    api.setFile(ID, { content: CONTENT, firstContent: 'x'.repeat(40) })
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(got.downloads, 2)
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
    assert.equal(api.downloads(ID), 2)
  })

  it('sha256: null — хеш считается по полученным байтам и возвращается; размер всё равно проверяется', async () => {
    api.setFile(ID, { content: CONTENT })
    const got = await downloader().fetchFile(spec({ sha256: null }))
    assert.equal(got.status, 'ok')
    assert.equal(got.sha256, sha256(CONTENT))
    const wrongSize = uuid(0x3002)
    api.setFile(wrongSize, { content: CONTENT })
    const bad = await downloader().fetchFile({ id: wrongSize, size: 41, sha256: null })
    assert.equal(bad.status, 'mismatch')
    assert.equal(bad.reason, 'size')
    assert.equal(api.downloads(wrongSize), 2)
  })

  it('пустой файл (0 байт): скачивается и проверяется как обычный, без запроса к несуществующему .part', async () => {
    api.setFile(ID, { content: '' })
    const got = await downloader().fetchFile({ id: ID, size: 0, sha256: sha256('') })
    assert.equal(got.status, 'ok')
    assert.equal(got.size, 0)
    assert.equal(fs.readFileSync(partPath()).length, 0)
    assert.equal(api.downloads(ID), 1)
  })

  it('полный .part от прерванного переноса проверяется без запроса: совпал по SHA-256 — в дело; не совпал — выбрасывается и качается заново', async () => {
    api.setFile(ID, { content: CONTENT })
    fs.mkdirSync(path.dirname(partPath()), { recursive: true })
    fs.writeFileSync(partPath(), CONTENT)
    fs.writeFileSync(metaPath(), JSON.stringify({ etag: '"e-old"' }))
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.equal(got.downloads, 0)
    assert.equal(got.etag, '"e-old"')
    assert.equal(api.fileCalls(ID).length, 0)
    fs.writeFileSync(partPath(), 'Z'.repeat(40))
    const again = await downloader().fetchFile(spec())
    assert.equal(again.status, 'ok')
    assert.equal(again.downloads, 1)
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
  })

  it('404, 409 и 410 на файл — результаты без исключения, с кодом сервера; .part не остаётся', async () => {
    api.setFileStatus(ID, 409)
    const changed = await downloader().fetchFile(spec())
    assert.equal(changed.status, 'changed')
    assert.equal(changed.http, 409)
    assert.equal(changed.code, 'OSP_FILE_CHANGED')
    api.setFileStatus(ID, 410)
    const missing = await downloader().fetchFile(spec())
    assert.equal(missing.status, 'missing')
    assert.equal(missing.code, 'OSP_FILE_MISSING')
    api.setFileStatus(ID, null)
    const notFound = await downloader().fetchFile(spec())
    assert.equal(notFound.status, 'not_found')
    assert.equal(notFound.http, 404)
    assert.equal(fs.existsSync(partPath()), false)
  })

  it('429 без Retry-After (ответ nginx) — пауза 10 секунд с нарастанием; с Retry-After — столько, сколько просили', async () => {
    api.setFile(ID, { content: CONTENT })
    api.fault({ match: '/files/', status: 429, html: true, times: 2 })
    const got = await downloader().fetchFile(spec())
    assert.equal(got.status, 'ok')
    assert.deepEqual(env.sleep.waits, [10_000, 20_000])
    env.sleep.waits.length = 0
    api.fault({ match: '/files/', status: 429, code: 'OSP_RATE_LIMIT', error: 'Предел', retryAfter: 3 })
    await downloader().fetchFile(spec({ id: uuid(0x3003) }))
    // Файла нет в хранилище (404), но сначала отработал 429 с Retry-After.
    assert.deepEqual(env.sleep.waits, [3000])
  })

  it('остановка по сигналу посреди тела: AbortedError, .part остаётся для докачки', async () => {
    api.setFile(ID, { content: 'q'.repeat(400), chunkSize: 4, delayMs: 10 })
    const controller = new AbortController()
    const dl = downloader()
    const pending = dl.fetchFile({ id: ID, size: 400, sha256: sha256('q'.repeat(400)), signal: controller.signal })
    setTimeout(() => controller.abort(), 60)
    await assert.rejects(pending, AbortedError)
    assert.ok(fs.statSync(partPath()).size > 0)
    assert.ok(fs.existsSync(metaPath()))
  })

  it('одновременно не больше limit скачиваний (config.downloads ≤ 4)', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => uuid(0x3100 + i))
    for (const id of ids) api.setFile(id, { content: CONTENT, chunkSize: 4, delayMs: 8 })
    const dl = downloader({ limit: 3 })
    const results = await Promise.all(ids.map((id) => dl.fetchFile({ id, size: 40, sha256: sha256(CONTENT) })))
    assert.ok(results.every((r) => r.status === 'ok'))
    assert.ok(api.maxActiveFiles() <= 3, `одновременно ${api.maxActiveFiles()}`)
    assert.ok(api.maxActiveFiles() >= 2, 'и параллельность действительно используется')
  })

  it('ограничитель: задачи выполняются по очереди не более max одновременно, ошибка одной не мешает остальным', async () => {
    const run = createLimiter(2)
    let active = 0
    let peak = 0
    const task = (fail) => run(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      if (fail) throw new Error('сбой')
      return 'ок'
    })
    const out = await Promise.allSettled([task(false), task(true), task(false), task(false), task(false)])
    assert.equal(peak, 2)
    assert.deepEqual(out.map((o) => o.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled'])
  })

  it('копия по SHA-256: хеш считается по копируемым байтам — совпал, копия в .part; источник изменён — не используется; источника нет — missing', async () => {
    const src = path.join(env.root, 'источник.bin')
    fs.writeFileSync(src, CONTENT)
    const dl = downloader()
    const ok = await dl.copyForReuse({ id: ID, src, size: 40, sha256: sha256(CONTENT) })
    assert.equal(ok.ok, true)
    assert.equal(fs.readFileSync(partPath(), 'utf8'), CONTENT)
    await dl.discard(ID)
    fs.writeFileSync(src, 'сотрудник правил этот файл')
    const changed = await dl.copyForReuse({ id: ID, src, size: 40, sha256: sha256(CONTENT) })
    assert.deepEqual(changed, { ok: false, reason: 'changed' })
    assert.equal(fs.existsSync(partPath()), false, 'неверная копия не остаётся')
    const missing = await dl.copyForReuse({ id: ID, src: path.join(env.root, 'нет.bin'), size: 40, sha256: sha256(CONTENT) })
    assert.deepEqual(missing, { ok: false, reason: 'missing' })
    assert.equal(api.calls.length, 0, 'копирование не ходит на портал')
  })

  it('источник копии занят (EBUSY, EPERM): reason busy — не «изменён» и не «нет»; .part не остаётся', async () => {
    const src = path.join(env.root, 'источник.bin')
    fs.writeFileSync(src, CONTENT)
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      const readStream = () => new Readable({ read() { this.destroy(Object.assign(new Error('занят'), { code })) } })
      const dl = downloader({ readStream })
      assert.deepEqual(await dl.copyForReuse({ id: ID, src, size: 40, sha256: sha256(CONTENT) }), { ok: false, reason: 'busy' }, code)
      assert.equal(fs.existsSync(partPath()), false)
    }
  })

  it('готовый проверенный .part (место назначения было занято) берётся без нового копирования и без запроса', async () => {
    const src = path.join(env.root, 'источник.bin')
    fs.writeFileSync(src, CONTENT)
    const dl = downloader()
    assert.equal((await dl.copyForReuse({ id: ID, src, size: 40, sha256: sha256(CONTENT) })).ok, true)
    fs.rmSync(src)
    const again = await dl.copyForReuse({ id: ID, src, size: 40, sha256: sha256(CONTENT) })
    assert.equal(again.ok, true)
    assert.equal(again.kept, true)
    assert.equal(api.calls.length, 0)
  })

  it('HEAD: ETag объекта без чтения тела; 409, 410 и сбой дают null', async () => {
    api.setFile(ID, { content: CONTENT, etag: '"head-etag"' })
    const dl = downloader()
    assert.equal(await dl.headEtag(ID), '"head-etag"')
    assert.equal(api.fileCalls(ID, 'HEAD').length, 1)
    assert.equal(api.downloads(ID), 0)
    api.setFileStatus(ID, 409)
    assert.equal(await dl.headEtag(ID), null)
    api.setFileStatus(ID, 410)
    assert.equal(await dl.headEtag(ID), null)
  })

  it('placePart: переносит проверенный .part и убирает сведения о нём; поверх существующего файла не пишет', async () => {
    api.setFile(ID, { content: CONTENT })
    const dl = downloader()
    await dl.fetchFile(spec())
    const dest = path.join(env.root, 'Папка', 'Файл.docx')
    await dl.placePart(ID, dest)
    assert.equal(fs.readFileSync(dest, 'utf8'), CONTENT)
    assert.equal(fs.existsSync(partPath()), false)
    assert.equal(fs.existsSync(metaPath()), false)
    await dl.fetchFile(spec())
    await assert.rejects(dl.placePart(ID, dest), (err) => err.code === 'EEXIST')
    assert.equal(fs.readFileSync(dest, 'utf8'), CONTENT, 'прежний файл не тронут')
    assert.ok(fs.existsSync(partPath()), 'проверенный .part ждёт другого имени')
    await assert.rejects(dl.placePart(ID, dest, { overwrite: true }), (err) => err.code === 'EEXIST', 'режима «поверх» нет')
    assert.equal(fs.readFileSync(dest, 'utf8'), CONTENT)
  })

  it('фальшивый API отдаёт файл по ТЗ, п. 4.6: ETag, Accept-Ranges, Content-Length, Content-Disposition; Range + If-Range → 206; диапазон вне файла → 416; HEAD без тела', async () => {
    api.setFile(ID, { content: CONTENT, name: 'ДС № 3 к ДП.docx', etag: '"abc"' })
    const get = (headers = {}, method = 'GET') => fetch(`${api.baseUrl}/files/${ID}`, { method, headers: { 'x-api-key': 'osp_FakeKeyForTests_0123456789abcdef', ...headers } })
    const full = await get()
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('etag'), '"abc"')
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.equal(full.headers.get('content-length'), '40')
    assert.equal(full.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent('ДС № 3 к ДП.docx')}`)
    assert.equal(Buffer.from(await full.arrayBuffer()).toString('utf8'), CONTENT)
    const part = await get({ range: 'bytes=30-', 'if-range': '"abc"' })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 30-39/40')
    assert.equal(Buffer.from(await part.arrayBuffer()).toString('utf8'), CONTENT.slice(30))
    const changed = await get({ range: 'bytes=30-', 'if-range': '"other"' })
    assert.equal(changed.status, 200, 'ETag не совпал — полный файл')
    assert.equal((await changed.arrayBuffer()).byteLength, 40)
    const outside = await get({ range: 'bytes=40-' })
    assert.equal(outside.status, 416)
    assert.equal(outside.headers.get('content-range'), 'bytes */40')
    const head = await get({}, 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('etag'), '"abc"')
    assert.equal(head.headers.get('content-length'), '40')
    assert.equal((await head.arrayBuffer()).byteLength, 0)
  })

  it('hashFile считает SHA-256 и размер потоком', async () => {
    const file = path.join(env.root, 'h.bin')
    fs.writeFileSync(file, CONTENT)
    assert.deepEqual(await hashFile(file), { sha256: sha256(CONTENT), size: 40 })
  })
})
