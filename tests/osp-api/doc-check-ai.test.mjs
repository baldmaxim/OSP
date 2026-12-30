// «ИИ-анализ» заявки ДП/ДС, маршруты сотрудника /api/doc-check-ai/* на настоящем приложении и PostgreSQL (стенд —
// tests/osp-api/lib/doc-check-ai-app.mjs). Проверяем:
//   • права на каждом маршруте: юрист и администратор (и суперадминистратор — по требованию маршрута) проходят; остальные сотрудники, подрядчик и юрист без
//     доступа к объекту — отказ; без входа — 401;
//   • заявка на анализ, отзыв, комментарий с версией, негодные тела, удалённая заявка, барьер записи;
//   • результат виден сразу, без подтверждения и без сообщений обсуждения; ссылки на файлы анализа; файл портала, невидимый
//     сотруднику, в список не входит;
//   • пометка «документы изменились»: файл заявки и договора — да; досчитанный sha256 и вложение обсуждения — нет; новое задание
//     само не появляется;
//   • пакет и индекс выгрузки не меняются от задания, комментария, файла, результата и сбоя;
//   • выключено, нет своей базы, нет миграции — 503.
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { docCheckAiDbSkip } from './lib/doc-check-ai-db.mjs'
import { ANALYSES, BUCKET, DOCX, FILES, PDF, startStand } from './lib/doc-check-ai-app.mjs'
import { REQUIREMENTS } from '../../server/osp-api/src/lib/access.js'

describe('«ИИ-анализ»: маршруты сотрудника на настоящем приложении и базе', { skip: docCheckAiDbSkip, timeout: 900000 }, () => {
  let stand
  let db
  let seed
  let S
  let U

  const state = async (request, userId = U.lawyer) => {
    const res = await stand.portal('GET', `/requests/${request}`, userId)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const comment = (request, userId, text, version) => stand.portal('PUT', `/requests/${request}/comment`, userId, { payload: { text, version } })
  const assertError = (res, status, code) => {
    assert.equal(res.statusCode, status, res.body)
    assert.equal(res.json().code, code, res.body)
  }
  // Готовый вердикт с двумя файлами анализа и двумя файлами портала.
  async function analysed(scene = stand.scenario()) {
    const job = await stand.taken(scene.request)
    const report = randomUUID()
    const table = randomUUID()
    assert.equal((await stand.putFile(job, report, 'Отчёт.pdf', PDF)).statusCode, 201)
    assert.equal((await stand.putFile(job, table, 'Расчёт.xlsx', DOCX)).statusCode, 201)
    const done = await stand.finish(job, { verdict: 'Аванс расходится с договором', fileIds: [table, report],
      documentIds: [scene.registry, scene.source] })
    assert.equal(done.statusCode, 201, done.body)
    return { ...scene, job, report, table }
  }
  // Все маршруты сотрудника: [название, запрос(userId)].
  const routes = (request, fileId) => [
    ['состояние', (u, o) => stand.portal('GET', `/requests/${request}`, u, o)],
    ['заявка', (u, o) => stand.portal('POST', `/requests/${request}/job`, u, o)],
    ['отзыв', (u, o) => stand.portal('DELETE', `/requests/${request}/job`, u, o)],
    ['комментарий', (u, o) => stand.portal('PUT', `/requests/${request}/comment`, u, { ...o, payload: { text: 'Тест', version: 0 } })],
    ['ссылка', (u, o) => stand.portal('GET', `/files/${fileId}/link`, u, o)],
  ]

  before(async () => {
    stand = await startStand()
    ;({ db, seed, S, U } = stand)
  })
  beforeEach(() => { stand.hooks.beforeCommit = null; stand.s3.hooks.put = null; fs.rmSync(stand.app.barrierFile, { force: true }) })
  after(async () => { await stand?.stop() })

  // Суперадминистратор без строки ролей: признак есть только при своём входе, поэтому требование проверяется напрямую; право в базе —
  // tests/db/doc-check-ai-analysis-db.test.mjs.
  it('требование маршрутов: юрист-сотрудник или администратор (в том числе суперадминистратор), и никто другой', async () => {
    const check = (row, superadmin = false) => REQUIREMENTS.lawyerOrAdmin(row, { auth: { user: { id: 'u' } }, isSuperadmin: async () => superadmin })
    const row = (role, more = {}) => ({ role, is_approved: true, is_blocked: false, counterparty_id: null, ...more })
    assert.equal(await check(row('lawyer')), true)
    assert.equal(await check(row('admin')), true)
    assert.equal(await check(null, true), true)
    for (const refused of [row('economist'), row('construction_manager'), row('contractor'), row('lawyer', { counterparty_id: 'c' }),
      row('lawyer', { is_approved: false }), row('lawyer', { is_blocked: true }), row('admin', { is_blocked: true }), null]) {
      assert.equal(await check(refused), false, JSON.stringify(refused))
    }
  })

  it('права: юрист и администратор — да; остальные, подрядчик и юрист чужого объекта — отказ на каждом маршруте', async () => {
    const declared = stand.app.accessTable.filter((r) => r.url.startsWith('/api/doc-check-ai/'))
    assert.deepEqual(declared.map((r) => r.require), Array(5).fill('lawyerOrAdmin'), 'требование объявлено на каждом маршруте')
    const { request, report } = await analysed()
    for (const [title, call] of routes(request, report)) {
      for (const who of ['economist', 'manager', 'contractor']) assertStatus(await call(U[who]), 403, `${title}: ${who}`)
      const outsider = await call(U.outsider)
      assertStatus(outsider, 404, `${title}: чужой объект`)
      assert.equal(outsider.json().code, 'not_found', title)
      assertStatus(await call(null), 401, `${title}: без входа`)
    }
    const before = stand.row(request)
    assert.equal(before.job_state, 'done', 'отказы ничего не изменили')
    assert.equal(before.comment, null)
    for (const who of ['lawyer', 'admin']) {
      for (const [title, call] of routes(request, report)) {
        const res = await call(U[who])
        const label = `${title}: ${who}`
        if (title === 'комментарий') assert.ok([200, 409].includes(res.statusCode), `${label}: ${res.statusCode} ${res.body}`)
        else assertStatus(res, title === 'заявка' ? 201 : 200, label)
      }
    }
  })

  function assertStatus(res, status, label) {
    assert.equal(res.statusCode, status, `${label}: ${res.body}`)
  }

  it('заявка: пустое состояние; оставить с комментарием; повторно — job_active; отозвать и отозвать ещё раз', async () => {
    const { request } = stand.scenario()
    const empty = await state(request)
    const { contract, ...rest } = empty
    assert.deepEqual(rest, { requestId: request, readOnly: false, job: null, result: null, outdated: false, comment: null, commentVersion: 0 })
    assert.deepEqual([contract.state, contract.selected.number], ['registry', '15-26'])

    const asked = await stand.portal('POST', `/requests/${request}/job`, U.lawyer, { payload: { comment: '  Проверьте аванс  ', commentVersion: 0 } })
    assert.equal(asked.statusCode, 201, asked.body)
    assert.equal(asked.headers['cache-control'], 'no-store')
    const body = asked.json()
    assert.deepEqual(Object.keys(body.job), ['id', 'state', 'requestedBy', 'requestedAt', 'startedAt', 'failedAt', 'failure'])
    assert.deepEqual([body.job.state, body.job.requestedBy, body.job.startedAt, body.job.failure], ['waiting', 'Юрист Тестов', null, null])
    assert.deepEqual([body.comment.text, body.comment.by, body.commentVersion], ['Проверьте аванс', 'Юрист Тестов', 1])
    assertError(await stand.portal('POST', `/requests/${request}/job`, U.admin), 409, 'job_active')

    const withdrawn = await stand.portal('DELETE', `/requests/${request}/job`, U.lawyer)
    assert.equal(withdrawn.statusCode, 200, withdrawn.body)
    assert.equal(withdrawn.json().job, null)
    assert.equal(withdrawn.json().comment.text, 'Проверьте аванс', 'комментарий остаётся')
    assert.equal((await stand.portal('DELETE', `/requests/${request}/job`, U.lawyer)).statusCode, 200)

    const job = await stand.ask(request)
    assert.equal((await stand.claim(job, request)).statusCode, 200)
    assert.equal((await state(request)).job.state, 'processing')
    assert.ok((await state(request)).job.startedAt)
    assertError(await stand.portal('DELETE', `/requests/${request}/job`, U.lawyer), 409, 'job_processing')
    assertError(await stand.portal('GET', `/requests/${randomUUID()}`, U.lawyer), 404, 'not_found')
  })

  it('комментарий: второй одновременный — 409 с текстом коллеги; пустой текст удаляет; негодные тела — 400 и без изменений', async () => {
    const { request } = stand.scenario()
    const [first, second] = [await comment(request, U.lawyer, 'Текст юриста', 0), await comment(request, U.colleague, 'Текст коллеги', 0)]
    assert.equal(first.statusCode, 200, first.body)
    assertError(second, 409, 'comment_conflict')
    assert.deepEqual([second.json().comment.text, second.json().comment.by, second.json().commentVersion], ['Текст юриста', 'Юрист Тестов', 1])
    // Заявка на анализ с устаревшей версией комментария тоже отказывает и задания не заводит.
    const stale = await stand.portal('POST', `/requests/${request}/job`, U.colleague, { payload: { comment: 'Ещё', commentVersion: 0 } })
    assertError(stale, 409, 'comment_conflict')
    assert.equal((await state(request)).job, null)

    const cases = [
      ['POST', 'job', { comment: 'без версии' }], ['POST', 'job', { commentVersion: 1 }], ['POST', 'job', { extra: 1 }],
      ['POST', 'job', { comment: 'x'.repeat(4001), commentVersion: 1 }], ['PUT', 'comment', { text: 'x' }],
      ['PUT', 'comment', { text: 'x', version: -1 }], ['PUT', 'comment', { text: 'x', version: 1, extra: 1 }],
      ['PUT', 'comment', { text: 'нуль\u0000', version: 1 }], ['PUT', 'comment', { text: 'x'.repeat(4001), version: 1 }],
    ]
    for (const [method, tail, payload] of cases) {
      assertError(await stand.portal(method, `/requests/${request}/${tail}`, U.lawyer, { payload }), 400, 'invalid')
    }
    assertError(await stand.portal('PUT', `/requests/${request}/comment`, U.lawyer,
      { payload: '{', headers: { 'content-type': 'application/json' } }), 400, 'invalid')
    assertError(await stand.portal('GET', '/requests/1051', U.lawyer), 400, 'invalid')
    assert.deepEqual([stand.row(request).comment, stand.row(request).comment_version], ['Текст юриста', 1])

    assert.equal((await comment(request, U.colleague, 'x'.repeat(4000), 1)).statusCode, 200)
    const cleared = await comment(request, U.lawyer, '   ', 2)
    assert.equal(cleared.statusCode, 200, cleared.body)
    assert.deepEqual([cleared.json().comment, cleared.json().commentVersion], [null, 3])
  })

  it('результат виден сразу: порядок файлов, источники, ключ объекта только у файлов портала, сообщений обсуждения нет', async () => {
    const messages = () => db.sql('SELECT count(*) FROM public.doc_check_request_comments')
    const count = messages()
    const done = await analysed()
    const view = await state(done.request)
    assert.equal(view.job, null)
    assert.equal(view.outdated, false)
    assert.equal(view.result.verdict, 'Аванс расходится с договором')
    assert.match(view.result.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    assert.deepEqual(view.result.files.map((f) => [f.id, f.source]),
      [[done.table, null], [done.report, null], [done.registry, 'contract'], [done.source, 'request']])
    for (const file of view.result.files) {
      assert.deepEqual(Object.keys(file), ['id', 'source', 'name', 'mimeType', 'size', 'createdAt', 's3Key'])
      assert.equal(file.s3Key === null, file.source === null, file.name)
    }
    assert.deepEqual([view.result.files[1].name, view.result.files[1].mimeType, view.result.files[1].size],
      ['Отчёт.pdf', 'application/pdf', PDF.length])
    assert.equal(messages(), count, 'сообщений обсуждения результат не пишет')
  })

  it('файл портала, не видимый сотруднику, в список не входит', async () => {
    const done = await analysed(stand.scenario({ contractObject: S.other }))
    assert.equal((await state(done.request, U.lawyer)).result.files.length, 4)
    assert.deepEqual((await state(done.request, U.scoped)).result.files.map((f) => f.id), [done.table, done.report, done.source])
  })

  it('ссылка на файл анализа: просмотр и скачивание; чужой и заменённый файл — 404; подменённый и пропавший объект — отказ', async () => {
    const done = await analysed()
    const link = (id, query = '') => stand.portal('GET', `/files/${id}/link${query}`, U.lawyer)
    const view = await link(done.report)
    assert.equal(view.statusCode, 200, view.body)
    assert.deepEqual(Object.keys(view.json()), ['url', 'name', 'mimeType', 'size'])
    assert.deepEqual([view.json().name, view.json().mimeType, view.json().size], ['Отчёт.pdf', 'application/pdf', PDF.length])
    const url = new URL(view.json().url)
    assert.equal(url.pathname, `/${BUCKET}/doc-check-requests/${done.request}/ai/${done.job}/${done.report}`)
    assert.ok(url.searchParams.get('X-Amz-Signature'))
    assert.equal(url.searchParams.get('X-Amz-Expires'), '3600')
    assert.equal(url.searchParams.get('response-content-disposition'), null)
    const download = new URL((await link(done.report, '?download=1')).json().url)
    assert.match(download.searchParams.get('response-content-disposition'), /^attachment; .*filename\*=UTF-8''%D0%9E/)

    // Файл портала этим маршрутом не открывается.
    assertError(await link(done.source), 404, 'not_found')
    assertError(await link(randomUUID()), 404, 'not_found')
    const key = url.pathname.slice(BUCKET.length + 2)
    const object = stand.s3.objects.get(key)
    stand.s3.objects.set(key, { ...object, etag: '"другой"' })
    assertError(await link(done.report), 409, 'OSP_FILE_CHANGED')
    stand.s3.objects.delete(key)
    const missing = await link(done.report)
    assertError(missing, 404, 'not_found')
    assert.match(missing.json().error, /нет в хранилище/)

    // Новый вердикт заменяет прежний: прежняя ссылка больше не выдаётся.
    const job = await stand.taken(done.request)
    assert.equal((await stand.finish(job, { verdict: 'Новый' })).statusCode, 201)
    assertError(await link(done.table), 404, 'not_found')
  })

  it('пометка «документы изменились»: sha256 и вложение обсуждения — нет; файл заявки и файл договора — да; задание само не появляется', async () => {
    const queue = async () => (await stand.keyApi('GET', '/analysis/queue')).json().items.map((i) => i.requestId)
    for (const change of ['request', 'contract']) {
      const done = await analysed()
      seed.setSha256(done.source, 'b'.repeat(64))
      const attachment = seed.file({ owner: done.request, name: 'Скрин.png', category: 'doc_check_chat' })
      seed.message({ request: done.request, files: [attachment] })
      assert.equal((await state(done.request)).outdated, false, 'досчитанный sha256 и обсуждение')
      if (change === 'request') seed.file({ owner: done.request, name: 'ДС № 4.pdf', mime: 'application/pdf' })
      else seed.file({ owner: done.contract, ownerType: 'contract', name: 'Приложение.pdf', mime: 'application/pdf' })
      const view = await state(done.request)
      assert.equal(view.outdated, true, change)
      assert.equal(view.job, null, 'сам анализ не запускается')
      assert.ok(!(await queue()).includes(done.request))
    }
  })

  it('пакет и индекс выгрузки не меняются от задания, комментария, файла, результата и сбоя', async () => {
    const { request, source } = stand.scenario()
    const snapshot = async () => { const p = await stand.pack(request); return [p.hash, p.corpusHash, await stand.indexTag()] }
    const before = await snapshot()
    assert.ok(before.every(Boolean))
    const same = async (step) => assert.deepEqual(await snapshot(), before, step)

    assert.equal((await comment(request, U.lawyer, 'Комментарий', 0)).statusCode, 200)
    await same('комментарий')
    let job = await stand.taken(request)
    await same('задание взято')
    const id = randomUUID()
    assert.equal((await stand.putFile(job, id, 'Отчёт.pdf', PDF)).statusCode, 201)
    await same('файл')
    assert.equal((await stand.finish(job, { fileIds: [id], documentIds: [source] })).statusCode, 201)
    await same('результат')
    job = await stand.taken(request)
    assert.equal((await stand.keyApi('PUT', `/analysis/jobs/${job}/failure`, { payload: { code: 'timeout' } })).statusCode, 200)
    await same('сбой')
    const view = await state(request)
    assert.deepEqual([view.job.state, view.job.failure], ['failed', { code: 'timeout', text: 'истекло время ожидания ответа' }])
    assert.equal(view.result.verdict, 'Вердикт', 'прежний вердикт виден и после сбоя')
    assert.equal(db.sql(`SELECT count(*) FROM public.s3_documents WHERE s3_key LIKE '%/ai/%'`), '0')
  })

  it('удалённая заявка — только чтение; барьер записи: читать можно, менять нельзя', async () => {
    const done = await analysed()
    fs.writeFileSync(stand.app.barrierFile, '1')
    const view = await state(done.request)
    assert.equal(view.result.verdict, 'Аванс расходится с договором')
    assertError(await stand.portal('POST', `/requests/${done.request}/job`, U.lawyer), 503, 'OSP_READONLY')
    assertError(await comment(done.request, U.lawyer, 'x', 0), 503, 'OSP_READONLY')
    fs.rmSync(stand.app.barrierFile)

    seed.updateRequest(done.request, { deletedAt: '2026-12-27T00:00:00Z' })
    assert.equal((await state(done.request)).readOnly, true)
    assertError(await stand.portal('POST', `/requests/${done.request}/job`, U.lawyer), 409, 'request_deleted')
    assertError(await comment(done.request, U.lawyer, 'x', 0), 409, 'request_deleted')
    assertError(await stand.portal('DELETE', `/requests/${done.request}/job`, U.lawyer), 409, 'request_deleted')
  })

  it('выключено и без своей базы — 503 на всех маршрутах; выключенный сервер отвечает и без входа, не обращаясь к базе', async () => {
    const done = await analysed()
    const off = await stand.makeApp({ off: 'ai' })
    const old = await stand.makeApp({ ownDb: false })
    for (const [title, call] of routes(done.request, done.report)) {
      for (const userId of [U.lawyer, U.economist, null]) {
        const res = await call(userId, { target: off })
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.ok(res.headers['retry-after'], title)
      }
      assertError(await call(U.lawyer, { target: old }), 503, 'OSP_UNAVAILABLE')
    }
  })

  it('без миграции 20270422 — 503 на всех маршрутах, пакет выгрузки и уборка работают', async () => {
    const { request } = stand.scenario()
    db.sql(`DELETE FROM ${ANALYSES}`)
    db.sql(`DELETE FROM osp_private.s3_upload_intents`)
    await stand.quiet()
    db.rollbackAi()
    try {
      assert.equal(db.sql(`SELECT to_regclass('${FILES}') IS NULL`), 't')
      for (const [title, call] of routes(request, randomUUID())) {
        const res = await call(U.lawyer)
        assert.equal(res.statusCode, 503, `${title}: ${res.body}`)
        assert.equal(res.json().code, 'OSP_UNAVAILABLE', title)
      }
      assert.ok((await stand.pack(request)).corpusHash)
    } finally {
      db.applyAi()
    }
    assert.equal((await stand.portal('GET', `/requests/${request}`, U.lawyer)).statusCode, 200)
  })
})
