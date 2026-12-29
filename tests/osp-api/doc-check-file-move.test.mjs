// Перенос файла заявки на проверку ДП/ДС и заявки на ДС между разделами «Документов», включая «Из обсуждения» (s3-presign, действие
// move) на настоящем приложении (buildApp) и настоящем PostgreSQL с боевыми триггерами строк файлов. Проверяем:
//   • прямую правку категории вошедшим база запрещает (s3_documents_user_guard), а действие move переносит — туда и обратно;
//     меняется только doc_category, в истории заявки — «Файл перенесён» с автором, «.md» остаётся у файла;
//   • право — правка файлов заявки: просмотр раздела и чужой объект не переносят, автор с правом «только создавать» — только свою
//     заявку в «Новых»; чужой владелец и лишняя категория — 400; барьер записи — 503;
//   • «Из обсуждения» (миграции 20270424 и 20270428): отправленный файл — в раздел и обратно, удалить его нельзя нигде; черновик
//     вложения и файл раздела в категорию обсуждения не пускает база (403), файлу раздела — своя категория «…_moved»;
//   • заявка на ДС: «Рабочие документы», «Отчёт по документам», «Итоговые документы»; право — правка раздела «Заявки на ДС»;
//   • скачивание файла переписки ДС, стоящего в разделе, по-прежнему сверяет содержимое с подтверждённой загрузкой;
//   • «.md» к файлу понятийного соглашения добавляется и заменяется ключом (PUT /api/doc-review/v1/files/:id/md).
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { startDocCheckMdDb, docCheckMdDbSkip, ROOT, SERVER } from './lib/doc-check-md-db.mjs'
import { SECRET, projectKey, userToken } from './lib/tokens.mjs'

const SUPABASE_URL = 'http://127.0.0.1:9'
const CONCEPT = 'doc_check_concept_agreement'
const yandex = (name) => fs.readFileSync(path.join(ROOT, 'migration', 'yandex', name), 'utf8')

// Триггер строки файла — как на рабочей базе: тело функции из 20270307, сам триггер из 20270120.
function userGuard() {
  const body = yandex('20270307_s3_document_versions.sql').match(/CREATE OR REPLACE FUNCTION public\.s3_documents_user_guard\(\)[\s\S]*?\$\$;/)
  assert.ok(body, 'функция s3_documents_user_guard')
  return `${body[0]}
CREATE TRIGGER s3_documents_user_guard BEFORE INSERT OR UPDATE ON public.s3_documents
  FOR EACH ROW EXECUTE FUNCTION public.s3_documents_user_guard();
ALTER TABLE public.s3_documents ADD COLUMN IF NOT EXISTS version_group_id uuid;`
}

function memoryS3() {
  const objects = new Map()
  return {
    async send(command) {
      const name = command.constructor.name
      const input = command.input
      if (name === 'PutObjectCommand') {
        const etag = `"${crypto.createHash('md5').update(input.Body).digest('hex')}"`
        objects.set(input.Key, { etag, size: input.Body.length })
        return { ETag: etag }
      }
      const object = objects.get(input.Key)
      if (!object) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })
      return { ETag: object.etag, ContentLength: object.size }
    },
  }
}

// PostgREST поверх той же базы: маршрут файлов читает им строку, владельца, роль и osp_can под правилами по строкам — здесь
// тем же db.read по пользователю из внутреннего токена. Только запросы этого маршрута (фильтры eq и cs, rpc osp_can, удаление строки).
function postgrest(sdb) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://pgrst')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    try {
      const claims = JSON.parse(Buffer.from(String(req.headers.authorization || '').split('.')[1], 'base64url'))
      const who = claims.sub ? { userId: claims.sub, email: claims.email || '' } : null
      const read = (sql, values) => sdb.read(who, async (tx) => (await tx.query(sql, values)).rows)
      const name = url.pathname.replace(/^\//, '')
      if (name === 'rpc/osp_can') {
        const args = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        return send(200, (await read('select public.osp_can($1, $2) as ok', [args.p_section, args.p_kind]))[0].ok)
      }
      const filters = [...url.searchParams].filter(([, value]) => /^(eq|cs)\./.test(value))
      const where = filters.map(([column, value], i) => (value.startsWith('cs.') ? `${column} @> $${i + 1}::jsonb` : `${column} = $${i + 1}`)).join(' and ')
      const values = filters.map(([, value]) => value.slice(3))
      const columns = url.searchParams.get('select') || '*'
      if (req.method === 'DELETE') {
        return send(200, await sdb.write(who, async (tx) => (await tx.query(`delete from public.${name} where ${where} returning ${columns}`, values)).rows))
      }
      return send(200, await read(`select ${columns} from public.${name} where ${where}`, values))
    } catch (err) {
      return send(err.code === '42501' ? 403 : 400, { code: err.code || 'XX000', message: String(err.message), hint: err.hint || null })
    }
  })
}

describe('Перенос файла заявки между частями «Документов»: настоящее приложение и база', { skip: docCheckMdDbSkip, timeout: 900000 }, () => {
  let db
  let app
  let tmp
  let barrier
  let rest
  const S = {}
  const U = {}
  const s3 = memoryS3()
  let key

  before(async () => {
    const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-check-move-'))
    db = await startDocCheckMdDb()
    db.sql(userGuard())
    // Обсуждение заявок на ДС и перенос его файлов — настоящими миграциями; в стенде не хватает объекта заявки и даты учётки.
    db.sql(`ALTER TABLE public.dc_requests ADD COLUMN object_id uuid;
      ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`)
    for (const name of ['20270424_dc_request_talk.sql', '20270428_request_file_move_chat.sql']) db.sql(yandex(name))
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный' })
    S.other = seed.object({ name: 'Тест: чужой объект' })
    U.editor = seed.employee({ role: 'lawyer', docCheck: 'edit', fullName: 'Юрист Тестов' })
    U.viewer = seed.employee({ role: 'economist', docCheck: 'view', fullName: 'Экономист Тестова' })
    U.scoped = seed.employee({ role: 'lawyer', fullName: 'Юрист чужого объекта' })
    db.sql(`UPDATE public.user_roles SET object_ids = ARRAY['${S.other}']::uuid[] WHERE user_id = '${U.scoped}'`)
    U.author = seed.employee({ role: 'engineer', docCheck: 'view', fullName: 'Инженер Автор' })
    db.sql(`INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES ('engineer', 'doc_check_requests_create', true, true)`)
    S.R1 = seed.request({ type: 'ds', status: 'in_progress', object: S.obj })
    S.own = seed.request({ type: 'ds', status: 'new', object: S.obj, createdBy: U.author })
    // Ключ объекта — в каталоге своего владельца: иначе файл вправе менять только администратор.
    const file = (owner, name, more = {}) => {
      const id = db.id('fil')
      return seed.file({ id, owner, name, mime: 'application/pdf', key: `doc-check-requests/${owner}/${id}`, ...more })
    }
    S.file = file(S.R1, 'Соглашение.pdf')
    S.ownFile = file(S.own, 'Моё.pdf')
    S.chat = file(S.R1, 'Из переписки.pdf', { category: 'doc_check_chat' })
    S.contract = seed.contract({ type: 'dp', number: '15-26', object: S.obj, request: S.R1 })
    S.registry = seed.file({ owner: S.contract, ownerType: 'contract', name: 'Договор.pdf', mime: 'application/pdf' })

    rest = postgrest(await db.serverDb())
    await new Promise((resolve) => rest.listen(0, '127.0.0.1', resolve))
    barrier = path.join(tmp, 'db-readonly')
    app = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'http://s3.test', bucket: 'osp-test', region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' },
        anthropicApiKey: '', ratesApiKeys: [],
        db: { url: db.url, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        dbGateway: { upstream: `http://127.0.0.1:${rest.address().port}`, secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile: barrier },
        docReview: { enabled: true },
      },
      deps: { ...defaultDeps, createS3: () => s3 },
      logger: { level: 'silent' },
    })
    await app.ready()
    const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
    key = await app.apiKeys.issue({ actor, name: 'Бот распознавания', scopes: ['doc_review'] })
  })

  after(async () => {
    try { await app?.close() } catch { /* закрыто */ }
    rest?.close()
    await db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  const move = (userId, id, category) => app.inject({ method: 'POST', url: '/api/fn/s3-presign',
    headers: { authorization: `Bearer ${userToken(SUPABASE_URL, userId)}` }, payload: { action: 'move', document_id: id, category } })
  const act = (userId, payload) => app.inject({ method: 'POST', url: '/api/fn/s3-presign',
    headers: { authorization: `Bearer ${userToken(SUPABASE_URL, userId)}` }, payload })
  // Сообщение с файлом — от вошедшего (у ДП/ДС в этом стенде триггер снимка выключен: пишется то, что передано).
  const say = async (table, userId, request, file) => (await db.serverDb()).write({ userId, email: '' }, (tx) =>
    tx.query(`insert into public.${table} (request_id, body, attachments) values ($1, 'Файл', $2::jsonb)`, [request, JSON.stringify([{ id: file }])]))
  const category = (id) => db.sql(`SELECT doc_category FROM public.s3_documents WHERE id = '${id}'`)

  it('прямую правку категории вошедшим база запрещает', async () => {
    const sdb = await db.serverDb()
    await assert.rejects(sdb.write({ userId: U.editor, email: '' }, (tx) =>
      tx.query('update public.s3_documents set doc_category = $1 where id = $2', [CONCEPT, S.file])), { code: '42501' })
  })

  it('туда и обратно: меняется только часть, в истории — «Файл перенесён», «.md» остаётся', async () => {
    const before = db.sql(`SELECT s3_key, file_name, size_bytes FROM public.s3_documents WHERE id = '${S.file}'`)
    const there = await move(U.editor, S.file, CONCEPT)
    assert.equal(there.statusCode, 200, there.body)
    assert.equal(there.json().document.doc_category, CONCEPT)
    assert.equal(category(S.file), CONCEPT)

    const putMd = (text) => app.inject({ method: 'PUT', url: `/api/doc-review/v1/files/${S.file}/md`,
      headers: { 'x-api-key': key.secret, 'content-type': 'text/markdown' }, payload: text })
    const added = await putMd('# первая расшифровка')
    assert.equal(added.statusCode, 201, added.body)
    const replaced = await putMd('# вторая расшифровка')
    assert.equal(replaced.statusCode, 200, replaced.body)
    assert.equal(replaced.json().changed, true)
    assert.notEqual(replaced.json().md.id, added.json().md.id)

    const back = await move(U.editor, S.file, 'general')
    assert.equal(back.statusCode, 200, back.body)
    assert.equal(back.json().document.doc_category, 'general')
    assert.equal(db.sql(`SELECT s3_key, file_name, size_bytes FROM public.s3_documents WHERE id = '${S.file}'`), before)
    assert.equal(db.sql(`SELECT count(*) FROM osp_private.doc_check_file_md WHERE source_document_id = '${S.file}'`), '1')
    const history = db.sql(`SELECT changed_by_name || ' | ' || description FROM public.doc_check_request_audit_log
      WHERE request_id = '${S.R1}' AND event_type = 'file_moved' ORDER BY changed_at`).split('\n')
    assert.deepEqual(history, [
      'Юрист Тестов | Соглашение.pdf: Загружаемые документы → Понятийное соглашение',
      'Юрист Тестов | Соглашение.pdf: Понятийное соглашение → Загружаемые документы',
    ])
  })

  it('право — как у удаления: просмотр и чужой объект не переносят, автор — только свою в «Новых»', async () => {
    assert.equal((await move(U.viewer, S.file, CONCEPT)).statusCode, 403)
    assert.equal((await move(U.scoped, S.file, CONCEPT)).statusCode, 404)
    assert.equal((await move(U.author, S.file, CONCEPT)).statusCode, 403)
    assert.notEqual(category(S.file), CONCEPT)
    const own = await move(U.author, S.ownFile, CONCEPT)
    assert.equal(own.statusCode, 200, own.body)
    db.sql(`UPDATE public.doc_check_requests SET status = 'in_progress' WHERE id = '${S.own}'`)
    assert.equal((await move(U.author, S.ownFile, 'general')).statusCode, 403)
    assert.equal(category(S.ownFile), CONCEPT)
  })

  it('заявка на ДС: три раздела и «Из обсуждения»; просмотр и чужие категории — отказ', async () => {
    db.sql(`INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES ('pto', 'dc_requests', true, true), ('estimator', 'dc_requests', true, false)`)
    const editor = db.seed.employee({ role: 'pto', fullName: 'Редактор ДС' })
    const viewer = db.seed.employee({ role: 'estimator', fullName: 'Зритель ДС' })
    const owner = db.dcRequest()
    const file = (name, more = {}) => {
      const id = db.id('fil')
      return db.seed.file({ id, owner, ownerType: 'dc_request', name, key: `dc-requests/${owner}/${id}`, ...more })
    }
    const doc = file('Расчёт.xlsx')
    for (const part of ['final', 'check_report', 'general']) {
      const res = await move(editor, doc, part)
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().document.doc_category, part)
      assert.equal(category(doc), part)
    }
    assert.equal((await move(viewer, doc, 'final')).statusCode, 403)
    assert.equal((await move(editor, doc, CONCEPT)).statusCode, 400)
    assert.equal((await move(U.editor, S.file, 'final')).statusCode, 400)
    assert.equal(category(doc), 'general')
    assert.equal((await move(editor, doc, 'dc_request_chat')).statusCode, 403, 'в переписке его нет')
    assert.equal((await move(editor, doc, 'dc_request_chat_moved')).json().document.doc_category, 'dc_request_chat_moved')
    assert.equal((await move(editor, doc, 'final')).statusCode, 200)

    const draft = file('Черновик.xlsx', { category: 'dc_request_chat', uploadedBy: viewer })
    assert.equal((await move(editor, draft, 'final')).statusCode, 403, 'сообщение не отправлено')
    assert.equal(category(draft), 'dc_request_chat')

    const chat = file('Из переписки.xlsx', { category: 'dc_request_chat', uploadedBy: viewer })
    await say('dc_request_comments', viewer, owner, chat)
    assert.equal((await move(viewer, chat, 'final')).statusCode, 403, 'отправителю с одним просмотром — нет')
    for (const part of ['final', 'dc_request_chat', 'check_report', 'general', 'dc_request_chat', 'final']) {
      const res = await move(editor, chat, part)
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(category(chat), part)
    }
    const s3Key = `dc-requests/${owner}/${chat}`
    const removed = await act(editor, { action: 'delete', s3_key: s3Key })
    assert.equal(removed.statusCode, 403)
    assert.match(removed.json().error, /отправлен в обсуждении/)
    assert.equal(category(chat), 'final', 'файл на месте')

    // Подмена объекта в хранилище видна и у файла переписки, который стоит в разделе; у обычного файла раздела сверки нет, как раньше.
    // Отпечаток отправленного файла база не меняет и служебной операции — в стенде ставим его в обход триггера.
    db.sql(`ALTER TABLE public.s3_documents DISABLE TRIGGER s3_documents_request_posted_keep;
      UPDATE public.s3_documents SET content_etag = '"прежний"' WHERE id IN ('${chat}', '${doc}');
      ALTER TABLE public.s3_documents ENABLE TRIGGER s3_documents_request_posted_keep`)
    for (const id of [chat, doc]) await s3.send({ constructor: { name: 'PutObjectCommand' }, input: { Key: `dc-requests/${owner}/${id}`, Body: 'другое' } })
    const swapped = await act(editor, { action: 'download', s3_key: s3Key })
    assert.equal(swapped.statusCode, 409, swapped.body)
    assert.equal(swapped.json().code, 'OSP_FILE_CHANGED')
    // Ссылку на скачивание хранилище стенда не подписывает (500) — важно, что это не отказ сверки.
    assert.notEqual((await act(editor, { action: 'download', s3_key: `dc-requests/${owner}/${doc}` })).statusCode, 409)
  })

  it('ДП/ДС, «Из обсуждения»: отправленный — в разделы и обратно; черновик и файл раздела база не пускает; удалить нельзя', async () => {
    assert.equal((await move(U.editor, S.chat, CONCEPT)).statusCode, 403, 'черновик вложения')
    assert.equal((await move(U.editor, S.file, 'doc_check_chat')).statusCode, 403)
    assert.equal((await move(U.editor, S.file, 'doc_check_chat_moved')).statusCode, 200)
    assert.equal((await move(U.editor, S.file, 'general')).statusCode, 200)
    const id = db.id('fil')
    const s3Key = `doc-check-requests/${S.R1}/${id}`
    db.seed.file({ id, owner: S.R1, name: 'Письмо.pdf', mime: 'application/pdf', key: s3Key, category: 'doc_check_chat', uploadedBy: U.viewer })
    await say('doc_check_request_comments', U.viewer, S.R1, id)
    for (const part of [CONCEPT, 'doc_check_chat', 'general']) {
      const res = await move(U.editor, id, part)
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(category(id), part)
    }
    assert.equal((await move(U.viewer, id, 'doc_check_chat')).statusCode, 403)
    const removed = await act(U.editor, { action: 'delete', s3_key: s3Key })
    assert.equal(removed.statusCode, 403)
    assert.match(removed.json().error, /отправлен в обсуждении/)
    assert.equal(category(id), 'general')
  })

  it('чужой владелец, лишняя категория и барьер записи', async () => {
    assert.equal((await move(U.editor, S.registry, CONCEPT)).statusCode, 400)
    assert.equal((await move(U.editor, S.file, 'dc_request_chat')).statusCode, 400)
    assert.equal((await move(U.editor, S.file, null)).statusCode, 400)
    assert.equal(category(S.chat), 'doc_check_chat')
    // Барьер читает файл не чаще раза в секунду.
    fs.writeFileSync(barrier, '')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const refused = await move(U.editor, S.file, CONCEPT)
    fs.rmSync(barrier)
    assert.equal(refused.statusCode, 503, refused.body)
    assert.equal(refused.json().code, 'OSP_READONLY')
  })
})
