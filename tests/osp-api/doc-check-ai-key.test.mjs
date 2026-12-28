// «ИИ-анализ», методы ключа выгрузки /api/doc-review/v1/analysis/* на настоящем приложении и PostgreSQL (стенд —
// tests/osp-api/lib/doc-check-ai-app.mjs). Проверяем:
//   • очередь: свои и ждущие задания, нынешняя версия документов, без ФИО и без удалённых заявок;
//   • захват по свежим данным, а не по кешу индекса; продление; чужой ключ; лишнее поле в теле любого метода — 400, комментарий
//     юриста не меняется;
//   • файлы: типы по расширению и содержимому, имя, размер, повтор, предел, общая очередь загрузок с вложениями обсуждения;
//   • результат: отказ чужим ссылкам и файлам с перечнем недоступных документов, повтор, конфликт, прежний вердикт виден до нового,
//     прежние объекты уходят в уборку; уборка не трогает живой файл анализа, в том числе загруженный заново после отбора записей;
//   • сбой, аренда, отозванное задание, удалённая заявка; ключ, выключатели, барьер записи, журнал вызовов;
//   • настоящие ответы всех пяти методов — по схемам OpenAPI (docs/doc-review-api.v1.yaml).
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { checkSchema } from './lib/openapi-check.mjs'
import { docCheckAiDbSkip } from './lib/doc-check-ai-db.mjs'
import { ANALYSES, BUCKET, DOCX, FILES, PDF, sha, startStand } from './lib/doc-check-ai-app.mjs'
import { cleanupUploadIntents } from '../../server/osp-api/src/lib/uploadIntents.js'

const MIB = 1024 * 1024

describe('«ИИ-анализ»: методы ключа выгрузки на настоящем приложении и базе', { skip: docCheckAiDbSkip, timeout: 900000 }, () => {
  let stand
  let db
  let seed
  let S
  let U
  let K

  const queue = async (key = K.ok) => {
    const res = await stand.keyApi('GET', '/analysis/queue', { key })
    assert.equal(res.statusCode, 200, res.body)
    return res.json().items
  }
  const claimWith = (job, payload, options) => stand.keyApi('PUT', `/analysis/jobs/${job}/claim`, { ...options, payload })
  const fail = (job, code = 'timeout', options) => stand.keyApi('PUT', `/analysis/jobs/${job}/failure`, { ...options, payload: { code } })
  const state = async (request) => (await stand.portal('GET', `/requests/${request}`, U.lawyer)).json()
  const assertError = (res, status, code, label = '') => {
    assert.equal(res.statusCode, status, `${label} ${res.body}`)
    assert.equal(res.json().code, code, `${label} ${res.body}`)
    assert.equal(res.headers['cache-control'], 'no-store', label)
  }
  const intents = () => db.sql('SELECT s3_key FROM osp_private.s3_upload_intents ORDER BY s3_key').split('\n').filter(Boolean)
  const objectKey = (request, job, id) => `doc-check-requests/${request}/ai/${job}/${id}`
  const expireLease = (request) => db.sql(`UPDATE ${ANALYSES} SET lease_until = clock_timestamp() - interval '1 second' WHERE request_id = '${request}'`)
  const cleanup = () => stand.app.docReviewData && db.serverDb().then((sdb) => cleanupUploadIntents({ db: sdb, s3: stand.s3.client,
    bucket: BUCKET, finalLoad: true, now: () => Date.now() + 2 * 60 * 60 * 1000 }))
  // Ждёт, пока какой-нибудь сеанс не встанет на блокировку базы, — или пока не завершится сам запрос (тогда ждать было нечего).
  async function lockWaiter(request) {
    let done = false
    request.then(() => { done = true }, () => { done = true })
    for (let i = 0; i < 100 && !done; i++) {
      if (db.sql(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`) !== '0') return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  // Очередь и уборка общие: перед тестом заданий и записей уборки нет.
  const clean = () => { db.sql(`DELETE FROM ${ANALYSES}`); db.sql('DELETE FROM osp_private.s3_upload_intents') }

  before(async () => {
    stand = await startStand()
    ;({ db, seed, S, U, K } = stand)
  })
  beforeEach(() => {
    stand.hooks.beforeCommit = null
    stand.hooks.afterPut = null
    stand.s3.hooks.put = null
    fs.rmSync(stand.app.barrierFile, { force: true })
    clean()
  })
  after(async () => { await stand?.stop() })

  it('очередь: пусто; задание с нынешней версией документов и без ФИО; чужое в работе и удалённая заявка не видны', async () => {
    assert.deepEqual(await queue(), [])
    const first = stand.scenario()
    const second = stand.scenario()
    const deleted = stand.scenario()
    const jobs = []
    for (const scene of [first, second, deleted]) jobs.push(await stand.ask(scene.request))
    seed.updateRequest(deleted.request, { deletedAt: '2026-12-27T00:00:00Z' })

    const res = await stand.keyApi('GET', '/analysis/queue')
    assert.deepEqual(Object.keys(res.json()), ['schema', 'items'])
    assert.equal(res.json().schema, 1)
    const items = res.json().items
    assert.deepEqual(items.map((i) => i.jobId), jobs.slice(0, 2), 'раньше оставленные — первыми')
    assert.deepEqual(Object.keys(items[0]).sort(), ['corpusHash', 'jobId', 'leaseUntil', 'number', 'requestId', 'requestedAt', 'state'])
    assert.deepEqual([items[0].requestId, items[0].state, items[0].leaseUntil], [first.request, 'waiting', null])
    assert.equal(items[0].corpusHash, (await stand.pack(first.request)).corpusHash)
    assert.equal(items[0].number, (await stand.pack(first.request)).request.number)
    assert.doesNotMatch(res.body, /Юрист|Тестов/)

    assert.equal((await stand.claim(jobs[0], first.request)).statusCode, 200)
    assert.deepEqual((await queue()).map((i) => [i.jobId, i.state]), [[jobs[0], 'processing'], [jobs[1], 'waiting']])
    assert.deepEqual((await queue(K.second)).map((i) => i.jobId), [jobs[1]])
    expireLease(first.request)
    assert.deepEqual((await queue(K.second)).map((i) => [i.jobId, i.state]), [[jobs[0], 'waiting'], [jobs[1], 'waiting']])
  })

  it('захват: по свежим данным, а не по кешу индекса; комментарий; продление; чужой ключ; лишнее поле — 400, комментарий цел', async () => {
    const scene = stand.scenario()
    const res = await stand.portal('POST', `/requests/${scene.request}/job`, U.lawyer, { payload: { comment: 'Проверьте аванс', commentVersion: 0 } })
    const job = res.json().job.id
    // Индекс попадает в кеш, затем в заявке появляется новый файл.
    const cached = (await stand.keyApi('GET', '/index')).json().requests.find((r) => r.id === scene.request).corpusHash
    seed.file({ owner: scene.request, name: 'ДС № 4.pdf', mime: 'application/pdf' })
    const stale = await claimWith(job, { corpusHash: cached })
    assertError(stale, 409, 'OSP_ANALYSIS_CORPUS_CHANGED')
    const fresh = (await stand.pack(scene.request)).corpusHash
    assert.notEqual(fresh, cached)
    assert.equal(stale.json().corpusHash, fresh)
    assert.equal(stand.row(scene.request).job_state, 'waiting')

    for (const [payload, label] of [[{ corpusHash: fresh, comment: 'подмена' }, 'лишнее поле'], [{}, 'без хеша'],
      [{ corpusHash: 'abc' }, 'не хеш']]) {
      assertError(await claimWith(job, payload), 400, 'OSP_BAD_REQUEST', label)
    }
    assertError(await claimWith(job, 'corpusHash', { headers: { 'content-type': 'text/plain' } }), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE')
    assertError(await claimWith(job, '{', { headers: { 'content-type': 'application/json' } }), 400, 'OSP_BAD_REQUEST')
    assertError(await claimWith(job, { corpusHash: 'a'.repeat(2000) }), 413, 'OSP_PAYLOAD_TOO_LARGE')
    assertError(await claimWith('1051', { corpusHash: fresh }), 400, 'OSP_BAD_REQUEST')
    assert.equal(stand.row(scene.request).job_state, 'waiting')

    const taken = await claimWith(job, { corpusHash: fresh })
    assert.equal(taken.statusCode, 200, taken.body)
    const body = taken.json()
    assert.deepEqual(Object.keys(body).sort(), ['attempt', 'comment', 'jobId', 'leaseUntil', 'requestId', 'schema', 'state'])
    assert.deepEqual([body.schema, body.jobId, body.requestId, body.state, body.attempt], [1, job, scene.request, 'processing', 1])
    assert.deepEqual(Object.keys(body.comment).sort(), ['at', 'text'])
    assert.equal(body.comment.text, 'Проверьте аванс')
    assert.doesNotMatch(taken.body, /Юрист|Тестов/)

    seed.file({ owner: scene.request, name: 'ДС № 5.pdf', mime: 'application/pdf' })
    const renewed = await claimWith(job, { corpusHash: fresh })
    assert.equal(renewed.statusCode, 200, renewed.body)
    assert.equal(renewed.json().attempt, 1, 'продление попытку не тратит, новые файлы анализ не обрывают')
    assertError(await claimWith(job, { corpusHash: fresh }, { key: K.second }), 409, 'OSP_ANALYSIS_TAKEN')

    // Р4: ни один метод ключа не принимает комментарий.
    const put = (tail, payload) => stand.keyApi('PUT', `/analysis/jobs/${job}/${tail}`, { payload })
    assertError(await put('result', { verdict: 'Текст', fileIds: [], documentIds: [], comment: 'подмена' }), 400, 'OSP_BAD_REQUEST')
    assertError(await put('failure', { code: 'timeout', comment: 'подмена' }), 400, 'OSP_BAD_REQUEST')
    assert.deepEqual([stand.row(scene.request).comment, stand.row(scene.request).comment_version,
      stand.row(scene.request).job_state], ['Проверьте аванс', 1, 'processing'])
  })

  it('файл: типы по расширению и содержимому, тип в хранилище — от сервера, повтор и занятый ID', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    const text = Buffer.from('обычный текст')
    const good = [
      ['Отчёт.pdf', PDF, 'application/pdf'],
      ['Отчёт.DOCX', DOCX, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['Расчёт.xlsx', DOCX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      ['Заметки.md', text, 'text/markdown; charset=utf-8'],
      ['Заметки.txt', text, 'text/plain; charset=utf-8'],
      ['Схема.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), 'image/png'],
      ['Фото.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), 'image/jpeg'],
      ['Фото.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe1, 1]), 'image/jpeg'],
    ]
    for (const [name, bytes, mime] of good) {
      const id = randomUUID()
      const res = await stand.putFile(job, id, name, bytes, { headers: { 'content-type': 'text/html' } })
      assert.equal(res.statusCode, 201, `${name}: ${res.body}`)
      assert.deepEqual(res.json(), { schema: 1, created: true, file: { id, name, size: bytes.length, sha256: sha(bytes) } })
      assert.equal(stand.s3.objects.get(objectKey(scene.request, job, id)).type, mime, name)
      const again = await stand.putFile(job, id, name, bytes)
      assert.equal(again.statusCode, 200, again.body)
      assert.equal(again.json().created, false)
    }
    assert.equal(stand.s3.calls.filter((c) => c.name === 'PutObjectCommand').length >= good.length, true)
    assert.deepEqual(intents(), [], 'записанные файлы уборке не отданы')

    const objects = stand.s3.objects.size
    const bad = [
      ['Страница.html', Buffer.from('<html>')], ['Картинка.svg', Buffer.from('<svg/>')], ['Программа.exe', Buffer.from('MZ')],
      ['Без расширения', text], ['Подделка.pdf', Buffer.from('<html>')], ['Подделка.docx', PDF], ['Подделка.xlsx', text],
      ['Подделка.png', PDF], ['Подделка.jpg', PDF], ['Двоичный.txt', Buffer.from([0x61, 0, 0x62])],
      ['Не UTF-8.md', Buffer.from([0xc3, 0x28])],
    ]
    for (const [name, bytes] of bad) {
      assertError(await stand.putFile(job, randomUUID(), name, bytes), 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', name)
    }
    assertError(await stand.putFile(job, randomUUID(), 'a.pdf', Buffer.alloc(0)), 400, 'OSP_BAD_REQUEST')
    for (const rawName of ['', 'a/b.pdf', '%D0']) {
      const res = await stand.keyApi('PUT', `/analysis/jobs/${job}/files/${randomUUID()}`, { payload: PDF, headers: { 'x-file-name': rawName } })
      assertError(res, 400, 'OSP_BAD_REQUEST', rawName)
    }
    assertError(await stand.putFile(job, 'один', 'a.pdf', PDF), 400, 'OSP_BAD_REQUEST')
    assertError(await stand.putFile(job, randomUUID(), 'a.pdf', Buffer.alloc(25 * MIB + 1, 0x20)), 413, 'OSP_PAYLOAD_TOO_LARGE')
    assert.equal(stand.s3.objects.size, objects, 'отказы объектов не оставили')

    const id = randomUUID()
    assert.equal((await stand.putFile(job, id, 'a.pdf', PDF)).statusCode, 201)
    assertError(await stand.putFile(job, id, 'b.pdf', PDF), 409, 'OSP_FILE_CONFLICT')
    assertError(await stand.putFile(job, randomUUID(), 'a.pdf', PDF, { key: K.second }), 409, 'OSP_ANALYSIS_TAKEN')
    // Ровно 25 МиБ принимается.
    const big = Buffer.alloc(25 * MIB, 0x20)
    big.write('%PDF-')
    assert.equal((await stand.putFile(job, randomUUID(), 'Большой.pdf', big)).statusCode, 201)
  })

  it('не больше 60 файлов в задании; сбой хранилища — 503, объект убирает уборка', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    stand.s3.hooks.put = async () => { throw new Error('хранилище не отвечает') }
    assertError(await stand.putFile(job, randomUUID(), 'a.pdf', PDF), 503, 'OSP_UNAVAILABLE')
    assert.equal(intents().length, 1)
    stand.s3.hooks.put = null
    for (let i = 0; i < 60; i++) assert.equal((await stand.putFile(job, randomUUID(), `Файл ${i}.pdf`, PDF)).statusCode, 201, String(i))
    const extra = await stand.putFile(job, randomUUID(), 'Лишний.pdf', PDF)
    assertError(extra, 409, 'OSP_ANALYSIS_FILE_LIMIT')
    assert.match(extra.json().error, /60/)
  })

  it('очередь загрузок общая с вложениями обсуждения: две идущие загрузки анализа — третья вложением получает 429', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let started = 0
    stand.s3.hooks.put = async (input) => { if (input.Key.includes('/ai/')) { started++; await gate } }
    const running = [1, 2].map((i) => stand.putFile(job, randomUUID(), `${i}.pdf`, PDF).then((res) => res))
    for (let i = 0; i < 200 && started < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(started, 2)
    const third = await stand.keyApi('PUT', `/requests/${scene.request}/files/${randomUUID()}`,
      { payload: PDF, headers: { 'x-file-name': 'a.pdf', 'content-type': 'application/pdf' } })
    release()
    assert.deepEqual((await Promise.all(running)).map((r) => r.statusCode), [201, 201])
    assertError(third, 429, 'OSP_RATE_LIMIT')
  })

  it('результат: чужие ссылки и файлы — отказ; повтор; другой результат — конфликт; комментарий и заявка не меняются', async () => {
    const scene = stand.scenario()
    const foreign = stand.scenario()
    const outside = seed.contract({ type: 'dp', number: '99-26', object: S.obj })
    const outsideFile = seed.file({ owner: outside, ownerType: 'contract', name: 'Чужой.pdf', mime: 'application/pdf' })
    const draft = seed.file({ owner: scene.request, name: 'Черновик.pdf', category: 'doc_check_chat' })
    const otherJob = await stand.taken(foreign.request)
    const otherFile = randomUUID()
    assert.equal((await stand.putFile(otherJob, otherFile, 'Чужой отчёт.pdf', PDF)).statusCode, 201)
    const job = await stand.taken(scene.request)
    const own = randomUUID()
    assert.equal((await stand.putFile(job, own, 'Отчёт.pdf', PDF)).statusCode, 201)

    const body = (more) => ({ verdict: 'Вердикт', fileIds: [], documentIds: [], ...more })
    const put = (payload) => stand.keyApi('PUT', `/analysis/jobs/${job}/result`, { payload })
    // documentIds отказа — названные в запросе ID, которых нет в документах заявки, в порядке запроса; виноваты только fileIds — пусто.
    const unknown = randomUUID()
    for (const [payload, missing, label] of [
      [body({ documentIds: [foreign.source] }), [foreign.source], 'файл другой заявки'],
      [body({ documentIds: [scene.source, outsideFile, scene.registry, unknown] }), [outsideFile, unknown], 'договор вне цепочки и нет такого файла'],
      [body({ documentIds: [draft] }), [draft], 'черновик обсуждения'],
      [body({ fileIds: [otherFile], documentIds: [scene.source] }), [], 'файл чужого задания'],
      [body({ fileIds: [scene.source] }), [], 'файл портала в fileIds'],
      [body({ fileIds: [otherFile], documentIds: [unknown] }), [unknown], 'и то и другое'],
    ]) {
      const res = await put(payload)
      assertError(res, 409, 'OSP_FILE_UNAVAILABLE', label)
      assert.deepEqual(Object.keys(res.json()), ['error', 'code', 'documentIds'], label)
      assert.deepEqual(res.json().documentIds, missing, label)
    }
    for (const [payload, label] of [
      [body({ documentIds: ['https://example.invalid/file.pdf'] }), 'веб-адрес'], [body({ verdict: '   ' }), 'пустой'],
      [body({ verdict: 'x'.repeat(20001) }), 'длинный'], [body({ verdict: 'нуль\u0000' }), 'нуль'], [body({ verdict: '\ud800' }), 'суррогат'],
      [body({ fileIds: [own, own] }), 'повтор'], [body({ documentIds: Array.from({ length: 20 }, () => randomUUID()), fileIds: [own] }), '21'],
      [{ verdict: 'Вердикт', fileIds: [] }, 'без documentIds'],
    ]) assertError(await put(payload), 400, 'OSP_BAD_REQUEST', label)
    assert.equal(stand.row(scene.request).job_state, 'processing')

    const sent = body({ verdict: `  ${'я'.repeat(20000)}  `, fileIds: [own], documentIds: [scene.registry, scene.source] })
    const done = await put(sent)
    assert.equal(done.statusCode, 201, done.body)
    assert.deepEqual(Object.keys(done.json()), ['schema', 'created', 'jobId', 'verdictAt'])
    assert.deepEqual([done.json().schema, done.json().created, done.json().jobId], [1, true, job])
    assert.equal(stand.row(scene.request).verdict.length, 20000)
    const again = await put(sent)
    assert.equal(again.statusCode, 200, again.body)
    assert.deepEqual([again.json().created, again.json().verdictAt], [false, done.json().verdictAt])
    assertError(await put(body({ verdict: 'Другой' })), 409, 'OSP_ANALYSIS_CONFLICT')
    assertError(await fail(job), 409, 'OSP_ANALYSIS_CONFLICT')
    // Повтор после повторной заявки юриста — тот же ответ, новое задание не тронуто.
    const next = await stand.ask(scene.request)
    const repeated = await put(sent)
    assert.equal(repeated.statusCode, 200, repeated.body)
    assert.equal(repeated.json().created, false)
    assert.equal(stand.row(scene.request).job_id, next)
  })

  it('документ удалён, пока писался результат: отказ называет его, ничего не записано; без него результат принимается', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    // Строка анализа заперта чужой транзакцией: служба уже прочитала корпус и ждёт внутри записи результата.
    const other = await db.connect()
    await other.query('BEGIN')
    await other.query(`SELECT 1 FROM ${ANALYSES} WHERE request_id = $1 FOR UPDATE`, [scene.request])
    const sent = stand.finish(job, { documentIds: [scene.source, scene.registry] }).then((res) => res)
    await lockWaiter(sent)
    await other.query('DELETE FROM public.s3_documents WHERE id = $1', [scene.source])
    await other.query('COMMIT')
    const res = await sent
    assertError(res, 409, 'OSP_FILE_UNAVAILABLE')
    assert.deepEqual(res.json().documentIds, [scene.source])
    assert.deepEqual([stand.row(scene.request).job_state, stand.row(scene.request).verdict], ['processing', null])
    assert.equal((await stand.finish(job, { documentIds: [scene.registry] })).statusCode, 201)
  })

  // Загрузка, оборванная после записи объекта и состарившаяся в очереди уборки: объект есть, строки файла нет.
  async function abandoned(job, id, name) {
    stand.hooks.afterPut = async () => { throw new Error('обрыв после записи объекта') }
    assert.equal((await stand.putFile(job, id, name, PDF)).statusCode, 500)
    stand.hooks.afterPut = null
  }
  const age = () => db.sql(`UPDATE osp_private.s3_upload_intents SET created_at = now() - interval '2 hours'`)
  // Уборка настоящим временем; beforeDelete(key) — действие, пока хранилище ещё не удалило объект.
  const sweep = async (beforeDelete) => cleanupUploadIntents({ db: await db.serverDb(), bucket: BUCKET, finalLoad: true,
    s3: { send: async (command) => { await beforeDelete(command.input.Key); return stand.s3.client.send(command) } } })
  const live = (request, job, id) => [stand.s3.objects.has(objectKey(request, job, id)),
    db.sql(`SELECT count(*) FROM ${FILES} WHERE id = '${id}'`)]

  it('уборка: загрузку повторили между отбором записей и удалением — объект и строка файла целы', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()]
    await abandoned(job, first, 'Первый.pdf')
    await abandoned(job, second, 'Второй.pdf')
    await abandoned(job, third, 'Третий.pdf')
    age()
    db.sql(`UPDATE osp_private.s3_upload_intents SET created_at = created_at - interval '1 minute' WHERE s3_key LIKE '%${first}'`)
    // Пока удаляется первый объект: вторую загрузку повторили до конца, третью — начали, но строки файла ещё нет.
    // Проверки — после уборки: ошибку внутри удаления она приняла бы за отказ хранилища.
    const deleted = []
    let repeated = null
    const out = await sweep(async (key) => {
      deleted.push(key)
      if (deleted.length > 1) return
      repeated = await stand.putFile(job, second, 'Второй.pdf', PDF)
      await abandoned(job, third, 'Третий.pdf')
    })
    assert.equal(repeated?.statusCode, 201, repeated?.body)
    assert.deepEqual(deleted, [objectKey(scene.request, job, first)], 'удаляется только брошенный объект')
    assert.deepEqual(out, { checked: 3, removed: 1 })
    assert.equal(stand.s3.objects.has(objectKey(scene.request, job, first)), false)
    assert.deepEqual(live(scene.request, job, second), [true, '1'])
    assert.equal(stand.s3.objects.has(objectKey(scene.request, job, third)), true)
    assert.deepEqual(intents(), [objectKey(scene.request, job, third)])
  })

  it('уборка: повтор загрузки, начатый во время удаления, ждёт его и пишет объект заново', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    const id = randomUUID()
    await abandoned(job, id, 'Отчёт.pdf')
    age()
    let repeat
    const out = await sweep(async () => {
      repeat = stand.putFile(job, id, 'Отчёт.pdf', PDF).then((res) => res)
      await lockWaiter(repeat)
    })
    assert.deepEqual(out, { checked: 1, removed: 1 })
    assert.equal((await repeat).statusCode, 201, (await repeat).body)
    assert.deepEqual(live(scene.request, job, id), [true, '1'])
    assert.deepEqual(intents(), [])
  })

  it('прежний вердикт виден, пока не записан новый; затем прежние объекты уходят в уборку, а живой файл она не трогает', async () => {
    const scene = stand.scenario()
    let job = await stand.taken(scene.request)
    const old = randomUUID()
    await stand.putFile(job, old, 'Старый.pdf', PDF)
    assert.equal((await stand.finish(job, { verdict: 'Прежний', fileIds: [old] })).statusCode, 201)
    const oldKey = objectKey(scene.request, job, old)

    job = await stand.taken(scene.request)
    const fresh = randomUUID()
    await stand.putFile(job, fresh, 'Новый.pdf', PDF)
    let view = await state(scene.request)
    assert.equal(view.result.verdict, 'Прежний')
    assert.deepEqual(view.result.files.map((f) => f.id), [old])
    assert.deepEqual(intents(), [])

    assert.equal((await stand.finish(job, { verdict: 'Новый', fileIds: [fresh] })).statusCode, 201)
    view = await state(scene.request)
    assert.deepEqual([view.result.verdict, view.result.files.map((f) => f.id)], ['Новый', [fresh]])
    const freshKey = objectKey(scene.request, job, fresh)
    assert.deepEqual(intents(), [oldKey])
    // Запись уборки с ключом живого файла (повтор загрузки после потерянного ответа) объект не удаляет.
    db.sql(`INSERT INTO osp_private.s3_upload_intents (s3_key, user_id, size_bytes, created_at)
      VALUES ('${freshKey}', '00000000-0000-0000-0000-000000000000', 1, now() - interval '2 hours')`)
    assert.deepEqual(await cleanup(), { checked: 2, removed: 1 })
    assert.equal(stand.s3.objects.has(oldKey), false)
    assert.equal(stand.s3.objects.has(freshKey), true)
    assert.deepEqual(intents(), [])
  })

  it('сбой: коды, повтор, черновики удаляются; lease_expired ключом не пишется', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    const id = randomUUID()
    await stand.putFile(job, id, 'Черновик.pdf', PDF)
    for (const code of ['lease_expired', 'oops', '']) assertError(await fail(job, code), 400, 'OSP_BAD_REQUEST', code)
    const res = await fail(job, 'files_missing')
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(res.json(), { schema: 1, changed: true, jobId: job })
    assert.equal(db.sql(`SELECT count(*) FROM ${FILES} WHERE request_id = '${scene.request}'`), '0')
    assert.deepEqual(intents(), [objectKey(scene.request, job, id)])
    assert.equal((await fail(job, 'files_missing')).json().changed, false)
    assertError(await fail(job, 'timeout'), 409, 'OSP_ANALYSIS_CONFLICT')
    assertError(await stand.finish(job), 409, 'OSP_ANALYSIS_CONFLICT')
    assertError(await stand.claim(job, scene.request), 409, 'OSP_ANALYSIS_CONFLICT')
    assert.deepEqual((await state(scene.request)).job.failure, { code: 'files_missing', text: 'части файлов заявки нет в хранилище портала' })
  })

  it('аренда истекла — файл, результат и сбой ждут нового захвата; отозванное — 404; удалённая заявка — GONE', async () => {
    const scene = stand.scenario()
    const job = await stand.taken(scene.request)
    expireLease(scene.request)
    for (const res of [await stand.putFile(job, randomUUID(), 'a.pdf', PDF), await stand.finish(job), await fail(job)]) {
      assertError(res, 409, 'OSP_ANALYSIS_LEASE')
    }
    assert.equal((await stand.claim(job, scene.request)).json().attempt, 2)

    const other = stand.scenario()
    const withdrawn = await stand.ask(other.request)
    await stand.portal('DELETE', `/requests/${other.request}/job`, U.lawyer)
    assertError(await claimWith(withdrawn, { corpusHash: 'a'.repeat(64) }), 404, 'OSP_NOT_FOUND')
    assertError(await fail(randomUUID()), 404, 'OSP_NOT_FOUND')

    seed.updateRequest(scene.request, { deletedAt: '2026-12-27T00:00:00Z' })
    for (const res of [await stand.claim(job, scene.request), await stand.putFile(job, randomUUID(), 'a.pdf', PDF),
      await stand.finish(job), await fail(job)]) {
      assertError(res, 409, 'OSP_ANALYSIS_GONE')
    }
  })

  it('ключ и выключатели: без ключа и чужим ключом — отказ, выключено — 503 раньше проверки ключа; барьер; журнал вызовов', async () => {
    const scene = stand.scenario()
    const job = await stand.ask(scene.request)
    const calls = (options) => [
      stand.keyApi('GET', '/analysis/queue', options),
      claimWith(job, { corpusHash: 'a'.repeat(64) }, options),
      stand.putFile(job, randomUUID(), 'a.pdf', PDF, options),
      stand.keyApi('PUT', `/analysis/jobs/${job}/result`, { ...options, payload: { verdict: 'x', fileIds: [], documentIds: [] } }),
      fail(job, 'timeout', options),
    ]
    for (const res of await Promise.all(calls({ key: null }))) assertError(res, 401, 'OSP_API_KEY_MISSING')
    for (const res of await Promise.all(calls({ key: K.rates }))) assertError(res, 403, 'OSP_API_KEY_SCOPE')
    for (const off of ['ai', 'review']) {
      const target = await stand.makeApp({ off })
      for (const res of await Promise.all(calls({ target, key: null }))) assertError(res, 503, 'OSP_UNAVAILABLE', off)
      for (const res of await Promise.all(calls({ target }))) assertError(res, 503, 'OSP_UNAVAILABLE', off)
    }
    const old = await stand.makeApp({ ownDb: false })
    for (const res of await Promise.all(calls({ target: old }))) assert.equal(res.statusCode, 503, res.body)
    assert.equal(stand.row(scene.request).job_state, 'waiting')

    fs.writeFileSync(stand.app.barrierFile, '1')
    for (const res of await Promise.all(calls({}))) assertError(res, 503, 'OSP_READONLY')
    fs.rmSync(stand.app.barrierFile)

    // Журнал пишется после ответа: строки прежних отказов дописываются, затем таблица очищается.
    await new Promise((resolve) => setTimeout(resolve, 300))
    await stand.quiet()
    db.sql('DELETE FROM osp_private.api_key_calls')
    assert.equal((await stand.claim(job, scene.request)).statusCode, 200)
    await queue()
    assert.equal((await stand.putFile(job, randomUUID(), 'a.pdf', PDF)).statusCode, 201)
    assert.equal((await fail(job)).statusCode, 200)
    assert.equal((await stand.finish(job)).statusCode, 409)
    let log = ''
    for (let i = 0; i < 100; i++) {
      log = db.sql(`SELECT resource || ' ' || status FROM osp_private.api_key_calls
        WHERE resource LIKE 'doc_review:analysis%' AND status IN (200, 201, 409) ORDER BY 1`)
      if (log.split('\n').length === 5) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.deepEqual(log.split('\n'), ['doc_review:analysis_claim 200', 'doc_review:analysis_failure 200', 'doc_review:analysis_file 201',
      'doc_review:analysis_queue 200', 'doc_review:analysis_result 409'])
  })

  it('настоящие ответы методов и отказы — по схемам OpenAPI: те же поля, без лишних', async () => {
    const { default: yaml } = await import('js-yaml')
    const { components } = yaml.load(fs.readFileSync(new URL('../../docs/doc-review-api.v1.yaml', import.meta.url), 'utf8'))
    // checkSchema лишние поля пропускает, поэтому набор полей сверяется отдельно.
    const fits = (res, status, name, value = res.json(), schema = components.schemas[name]) => {
      assert.equal(res.statusCode, status, res.body)
      assert.deepEqual(checkSchema(schema, value, components), [], name)
      assert.deepEqual(Object.keys(value).sort(), [...schema.required].sort(), `${name}: поля`)
    }
    const scene = stand.scenario()
    const job = (await stand.portal('POST', `/requests/${scene.request}/job`, U.lawyer, { payload: { comment: 'Проверьте аванс', commentVersion: 0 } })).json().job.id
    const listed = await stand.keyApi('GET', '/analysis/queue')
    fits(listed, 200, 'AnalysisQueue')
    fits(listed, 200, 'AnalysisQueue.items', listed.json().items[0], components.schemas.AnalysisQueue.properties.items.items)

    const stale = await claimWith(job, { corpusHash: 'a'.repeat(64) })
    assert.deepEqual(checkSchema(components.schemas.Error, stale.json(), components), [], stale.body)
    assert.deepEqual(Object.keys(stale.json()).sort(), ['code', 'corpusHash', 'error'])
    const taken = await stand.claim(job, scene.request)
    fits(taken, 200, 'AnalysisClaimResult')
    fits(taken, 200, 'AnalysisClaimResult.comment', taken.json().comment, components.schemas.AnalysisClaimResult.properties.comment)

    const unavailable = await stand.finish(job, { documentIds: [randomUUID()] })
    assert.equal(unavailable.statusCode, 409, unavailable.body)
    assert.deepEqual(checkSchema(components.schemas.Error, unavailable.json(), components), [], unavailable.body)
    assert.deepEqual(Object.keys(unavailable.json()).sort(), ['code', 'documentIds', 'error'])
    for (const name of ['corpusHash', 'documentIds']) assert.ok(components.schemas.Error.properties[name], `Error.${name}`)

    const id = randomUUID()
    const file = await stand.putFile(job, id, 'Отчёт.pdf', PDF)
    fits(file, 201, 'AnalysisFilePutResult')
    fits(file, 201, 'AnalysisFilePutResult.file', file.json().file, components.schemas.AnalysisFilePutResult.properties.file)
    fits(await stand.finish(job, { fileIds: [id], documentIds: [scene.source] }), 201, 'AnalysisResultPutResult')

    const second = stand.scenario()
    fits(await fail(await stand.taken(second.request)), 200, 'AnalysisFailureResult')
  })

  it('без миграции 20270422 — 503 на всех методах анализа, остальная выгрузка работает', async () => {
    const scene = stand.scenario()
    await stand.quiet()
    db.rollbackAi()
    try {
      const job = randomUUID()
      for (const res of [await stand.keyApi('GET', '/analysis/queue'), await claimWith(job, { corpusHash: 'a'.repeat(64) }),
        await stand.putFile(job, randomUUID(), 'a.pdf', PDF), await stand.finish(job), await fail(job)]) {
        assertError(res, 503, 'OSP_UNAVAILABLE')
      }
      assert.equal((await stand.keyApi('GET', `/requests/${scene.request}`)).statusCode, 200)
    } finally {
      db.applyAi()
    }
    assert.deepEqual(await queue(), [])
  })
})
