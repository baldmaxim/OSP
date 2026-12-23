// 20270411_doc_check_file_md («.md» к PDF заявки ДП/ДС, только база Яндекса) на настоящем PostgreSQL. Стенд —
// tests/osp-api/lib/doc-check-md-db.mjs: настоящие миграции заявок, ключей API и очереди уборки, настоящее правило чтения строк
// файлов сотрудником. Проверяем:
//   • файлы: проверка только читает и совпадает с копией; откат — с транзакцией, блокировкой, lock_timeout и отказом; таблица
//     шлюзу не открыта; дата свободна во всех линиях;
//   • накат: проверка до — только FAIL (а не ошибка), после — только OK; повтор безопасен; порча краснеет по своему пункту;
//   • один «.md» на PDF: вторая строка невозможна; две параллельные загрузки — одна строка, ключ проигравшего в очереди уборки;
//   • каскад от PDF и удаление PDF во время загрузки;
//   • права: правка раздела, автор своей заявки в «Новых» и после них, только просмотр, чужой объект, подрядчик;
//   • источник: не PDF, файл реестра, черновик обсуждения, удалённая заявка;
//   • сотрудник видит «.md» под настоящими правилами по строкам; ключ отозван, истёк, чужого раздела;
//   • 25 замен подряд проходят; история сотрудника и ключа;
//   • откат: при строках — отказ без изменений, на пустой таблице — удаление; повторный накат проходит.
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них тесты пропускаются — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MD_MIGRATION as NAME, ROOT, docCheckMdDbSkip, startDocCheckMdDb } from '../osp-api/lib/doc-check-md-db.mjs'
import { createDocCheckMd } from '../../server/osp-api/src/lib/docCheckMd.js'

const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  migration: file('migration', 'yandex', `${NAME}.sql`),
  check: file('migration', 'yandex', `${NAME}.check.sql`),
  backup: file('migration', 'backup', 'checks', `${NAME}.sql`),
  rollback: file('migration', 'rollback', `${NAME}_rollback.sql`),
}
const TABLE = 'osp_private.doc_check_file_md'
const ITEMS = 9
const ZERO = '00000000-0000-0000-0000-000000000000'
const sha = (text) => createHash('sha256').update(text).digest('hex')

describe('«.md» к PDF: файлы миграции, проверки и отката', () => {
  it('миграция — только Яндекс, без выдач прав и ролей Supabase; дата свободна во всех линиях', () => {
    const code = stripComments(read(F.migration))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m, 'команды psql')
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/i, 'роли Supabase')
    assert.doesNotMatch(code, /\bGRANT\b/i, 'выдач нет: таблица и функции закрыты')
    assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b|\bTRUNCATE\b/i)
    assert.equal(fs.existsSync(file('supabase', 'migrations', `${NAME}.sql`)), false, 'Supabase-варианта нет')
    const same = [file('migration', 'yandex'), file('supabase', 'migrations'), file('migration', 'rollback'), file('migration', 'backup', 'checks')]
      .flatMap((dir) => fs.readdirSync(dir)).filter((f) => f.startsWith(NAME.slice(0, 8)))
    assert.deepEqual(same.sort(), [`${NAME}.check.sql`, `${NAME}.sql`, `${NAME}.sql`, `${NAME}_rollback.sql`].sort())
  })

  it('проверка совпадает с проверкой для копий и только читает; откат — транзакция, блокировка, lock_timeout и отказ', () => {
    assert.equal(read(F.check), read(F.backup))
    const check = stripComments(read(F.check)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(check, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|lock|set)\b/)
    const rollback = stripComments(read(F.rollback))
    assert.match(rollback, /^\s*BEGIN;/m)
    assert.match(rollback, /COMMIT;\s*$/)
    assert.match(rollback, /lock_timeout/)
    assert.match(rollback, /LOCK TABLE/)
    assert.match(rollback, /RAISE EXCEPTION/)
    assert.doesNotMatch(rollback, /\bCASCADE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
  })

  it('шлюзу данных таблица и функции не открыты', () => {
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      assert.doesNotMatch(read(file('server', 'osp-api', 'src', 'data', name)), /doc_check_file_md|doc_check_md/, name)
    }
  })
})

describe('«.md» к PDF: миграция на настоящей базе', { skip: docCheckMdDbSkip, timeout: 900000 }, () => {
  let db
  let seen
  const oks = (lines) => lines.filter((l) => l.startsWith('OK ')).length
  // Порча и проверка в одной транзакции, затем откат: номера пунктов, ставших FAIL.
  const broken = (mutation) => {
    const out = db.sql(`BEGIN;\n${mutation};\n${read(F.check)}\nROLLBACK;`).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
    assert.equal(out.length, ITEMS, mutation)
    return out.map((l, i) => (l.startsWith('FAIL') ? i + 1 : 0)).filter(Boolean)
  }

  before(async () => {
    db = await startDocCheckMdDb({ md: false })
    seen = db.checkMd()
    db.applyMd()
  })
  after(async () => { await db?.stop() })

  it('до миграции — девять строк FAIL, а не ошибка; после — только OK; повтор безопасен', () => {
    assert.equal(seen.length, ITEMS, seen.join('\n'))
    assert.equal(oks(seen), 0, seen.join('\n'))
    assert.equal(oks(db.checkMd()), ITEMS, db.checkMd().join('\n'))
    db.applyMd()
    assert.equal(oks(db.checkMd()), ITEMS)
  })

  it('испорченная таблица краснеет по своему пункту', () => {
    const cases = [
      [`ALTER TABLE ${TABLE} DROP CONSTRAINT doc_check_file_md_source_uniq`, 2],
      [`ALTER TABLE ${TABLE} DROP CONSTRAINT doc_check_file_md_s3_key_check`, 3],
      [`ALTER TABLE ${TABLE} NO FORCE ROW LEVEL SECURITY`, 5],
      [`GRANT SELECT ON ${TABLE} TO PUBLIC`, 6],
      [`ALTER FUNCTION osp_private.doc_check_md_save(uuid, uuid, text, bigint, text, text, uuid, boolean) RESET application_name`, 7],
      [`DROP TRIGGER doc_check_file_md_cleanup ON ${TABLE}`, 8],
      [`COMMENT ON COLUMN ${TABLE}.sha256 IS NULL`, 9],
    ]
    for (const [mutation, item] of cases) assert.ok(broken(mutation).includes(item), `${mutation}: пункт ${item} не покраснел`)
    assert.equal(oks(db.checkMd()), ITEMS, 'порча откатилась')
  })

  it('откат: при строке — отказ без изменений; на пустой таблице удаляет; повторный откат и накат проходят', () => {
    const request = db.seed.request({ type: 'ds', object: db.seed.object({ name: 'Тест: откат' }) })
    const source = db.seed.file({ owner: request, name: 'Откат.pdf', mime: 'application/pdf' })
    const id = randomUUID()
    db.sql(`INSERT INTO ${TABLE} (id, source_document_id, s3_key, size_bytes, sha256, uploaded_by_name)
      VALUES ('${id}', '${source}', 'doc-check-requests/${request}/md/${source}/${id}.md', 3, '${sha('abc')}', 'Тест')`)
    assert.throws(() => db.rollbackMd(), /Откат запрещён/)
    assert.equal(oks(db.checkMd()), ITEMS, 'отказ ничего не изменил')
    db.sql(`DELETE FROM ${TABLE}`)
    db.rollbackMd()
    assert.equal(oks(db.checkMd()), 0, db.checkMd().join('\n'))
    db.rollbackMd()
    db.applyMd()
    assert.equal(oks(db.checkMd()), ITEMS)
  })
})

describe('«.md» к PDF: права, гонки и история на настоящей базе', { skip: docCheckMdDbSkip, timeout: 900000 }, () => {
  let db
  let sdb
  let md
  const S = {}
  const puts = []

  const rows = (source) => Number(db.sql(`SELECT count(*) FROM ${TABLE}${source ? ` WHERE source_document_id = '${source}'` : ''}`))
  const queued = (key) => db.sql(`SELECT user_id FROM osp_private.s3_upload_intents WHERE s3_key = '${key}'`)
  const current = (source) => {
    const out = db.sql(`SELECT row_to_json(x) FROM (SELECT id, s3_key, uploaded_by, api_key_id, uploaded_by_name, sha256 FROM ${TABLE}
      WHERE source_document_id = '${source}') x`)
    return out ? JSON.parse(out) : null
  }
  const history = (request) => db.sql(`SELECT coalesce(json_agg(json_build_array(event_type, field_name, changed_by_name, changed_by_role, description)
    ORDER BY changed_at, id), '[]') FROM public.doc_check_request_audit_log WHERE request_id = '${request}' AND field_name = 'file_md'`)
  const pdf = (request, name = `Документ ${puts.length}-${randomUUID().slice(0, 4)}.pdf`, more = {}) =>
    db.seed.file({ owner: request, name, mime: 'application/pdf', ...more })
  const request = (more = {}) => db.seed.request({ type: 'ds', status: 'in_progress', object: S.obj, ...more })
  const key = (name, { scopes = ['doc_review'], expires = null, revoked = false } = {}) => {
    const id = randomUUID()
    db.sql(`INSERT INTO osp_private.api_keys (id, name, key_prefix, key_hash, scopes, expires_on${revoked ? ', revoked_at' : ''})
      VALUES ('${id}', ${db.lit(name)}, 'osp_test', '${sha(id)}', ARRAY[${scopes.map((s) => db.lit(s)).join(',')}]::text[], ${db.lit(expires)}${revoked ? ', now()' : ''})`)
    return id
  }
  const who = (userId) => ({ userId })
  const save = (actor, source, text) => md.save({ ...(actor.keyId ? { keyId: actor.keyId } : { who: actor }), sourceId: source, bytes: Buffer.from(text) })
  const refused = (promise, kind) => assert.rejects(promise, (err) => { assert.equal(err.kind, kind, `${err.kind || err.message}`); return true })
  const mdKey = (request_, source, id) => `doc-check-requests/${request_}/md/${source}/${id}.md`
  // Начало загрузки служебным сеансом (как первая транзакция osp-api) — для гонок на двух соединениях.
  const begin = (client, source, s3Key, text, keyId) => client.query('select osp_private.doc_check_md_begin($1, $2, $3, $4, $5) as r',
    [source, s3Key, text.length, sha(text), keyId])
  const finish = (client, source, id, s3Key, text, keyId) => client.query('select osp_private.doc_check_md_save($1, $2, $3, $4, $5, $6, $7) as r',
    [source, id, s3Key, text.length, sha(text), '"e"', keyId])
  const blocked = async (promise) => {
    let done = false
    promise.then(() => { done = true }, () => { done = true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    return !done
  }

  before(async () => {
    db = await startDocCheckMdDb()
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный' })
    S.other = seed.object({ name: 'Тест: чужой объект' })
    S.editor = seed.employee({ role: 'lawyer', docCheck: 'edit', fullName: 'Юрист Тестов' })
    S.viewer = seed.employee({ role: 'economist', docCheck: 'view', fullName: 'Экономист Тестова' })
    S.author = seed.employee({ role: 'engineer', docCheck: 'view', fullName: 'Инженер Тестов' })
    S.scoped = seed.employee({ role: 'lawyer', fullName: 'Юрист чужого объекта' })
    db.sql(`INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES ('engineer', 'doc_check_requests_create', true, true)
      ON CONFLICT (role, section) DO UPDATE SET can_edit = true`)
    db.sql(`UPDATE public.user_roles SET object_ids = ARRAY['${S.other}']::uuid[] WHERE user_id = '${S.scoped}'`)
    S.contractor = seed.employee({ role: 'contractor', counterparty: seed.counterparty({ name: 'ООО «Подрядчик»' }), fullName: 'Подрядчик Тестов' })
    S.key = key('Бот распознавания')
    sdb = await db.serverDb()
    md = createDocCheckMd({ db: sdb, bucket: 'test', getS3: () => ({ send: async (command) => { if (command.constructor.name === 'PutObjectCommand') puts.push(command.input); return { ETag: '"e"' } } }) })
  })
  after(async () => { await db?.stop() })

  it('второй «.md» у одного PDF невозможен; ключ объекта — только в каталоге своего PDF', () => {
    const r = request()
    const source = pdf(r)
    const insert = (id, s3Key) => db.sql(`INSERT INTO ${TABLE} (id, source_document_id, s3_key, size_bytes, sha256, uploaded_by_name)
      VALUES ('${id}', '${source}', '${s3Key}', 3, '${sha('abc')}', 'Тест')`)
    const [a, b] = [randomUUID(), randomUUID()]
    insert(a, mdKey(r, source, a))
    assert.throws(() => insert(b, mdKey(r, source, b)), /doc_check_file_md_source_uniq/)
    assert.throws(() => insert(randomUUID(), `doc-check-requests/${r}/чужой.docx`), /doc_check_file_md_s3_key_check/)
  })

  it('две параллельные загрузки к одному PDF: вторая ждёт первую, строка одна, объект проигравшей — в очереди уборки', async () => {
    const r = request()
    const source = pdf(r)
    const [idA, idB] = [randomUUID(), randomUUID()]
    const [keyA, keyB] = [mdKey(r, source, idA), mdKey(r, source, idB)]
    const a = await db.connect()
    const b = await db.connect()
    await begin(a, source, keyA, 'первый', S.key)
    await begin(b, source, keyB, 'второй', S.key)
    await a.query('BEGIN')
    await finish(a, source, idA, keyA, 'первый', S.key)
    const second = finish(b, source, idB, keyB, 'второй', S.key)
    assert.ok(await blocked(second), 'вторая запись ждёт блокировку PDF')
    await a.query('COMMIT')
    assert.equal((await second).rows[0].r.status, 'replaced')
    assert.equal(rows(source), 1)
    assert.equal(current(source).id, idB)
    assert.equal(queued(keyA), ZERO, 'объект проигравшей загрузки уберёт такт')
    assert.equal(queued(keyB), '', 'действующий объект в очереди не стоит')
  })

  it('удаление PDF уносит «.md» и ставит объект в очередь уборки', async () => {
    const r = request()
    const source = pdf(r)
    await save({ keyId: S.key }, source, '# текст')
    const { s3_key: objectKey } = current(source)
    db.sql(`DELETE FROM public.s3_documents WHERE id = '${source}'`)
    assert.equal(rows(source), 0)
    assert.equal(queued(objectKey), ZERO)
  })

  it('PDF удаляют во время загрузки: запись отказывает, объект остаётся в очереди уборки', async () => {
    const r = request()
    const source = pdf(r)
    const id = randomUUID()
    const objectKey = mdKey(r, source, id)
    const a = await db.connect()
    const b = await db.connect()
    await begin(b, source, objectKey, 'текст', S.key)
    await a.query('BEGIN')
    await a.query('DELETE FROM public.s3_documents WHERE id = $1', [source])
    const write = finish(b, source, id, objectKey, 'текст', S.key).then(() => null, (err) => err)
    assert.ok(await blocked(write), 'запись ждёт удаление PDF')
    await a.query('COMMIT')
    assert.equal((await write)?.code, 'MD404')
    assert.equal(rows(source), 0)
    assert.equal(queued(objectKey), ZERO)
  })

  it('записи загрузки нет или она старше 50 минут — отказ без строки', async () => {
    const r = request()
    const source = pdf(r)
    const id = randomUUID()
    const objectKey = mdKey(r, source, id)
    const client = await db.connect()
    await assert.rejects(finish(client, source, id, objectKey, 'текст', S.key), { code: 'MD410' })
    await begin(client, source, objectKey, 'текст', S.key)
    db.sql(`UPDATE osp_private.s3_upload_intents SET created_at = now() - interval '51 minutes' WHERE s3_key = '${objectKey}'`)
    await assert.rejects(finish(client, source, id, objectKey, 'текст', S.key), { code: 'MD410' })
    assert.equal(rows(source), 0)
  })

  it('права: правка раздела и автор своей заявки в «Новых» — можно; автор после «Новых», только просмотр, чужой объект, подрядчик — нет', async () => {
    const own = request({ status: 'new', createdBy: S.author })
    const source = pdf(own)
    assert.equal((await save(who(S.editor), source, 'редактор')).status, 'created')
    assert.equal((await save(who(S.author), source, 'автор')).status, 'replaced')
    assert.equal(current(source).uploaded_by, S.author)
    await refused(save(who(S.viewer), source, 'просмотр'), 'forbidden')
    await refused(save(who(S.scoped), source, 'чужой объект'), 'not_found')
    await refused(save(who(S.contractor), source, 'подрядчик'), 'not_found')
    await refused(md.remove(who(S.viewer), source), 'forbidden')
    await refused(md.remove(who(S.contractor), source), 'not_found')
    // Подрядчик и в обход библиотеки: функция базы сама проверяет право правки.
    await assert.rejects(sdb.write(who(S.contractor), (tx) => tx.query('select osp_private.doc_check_md_delete($1)', [source])), { code: 'MD403' })
    db.sql(`UPDATE public.doc_check_requests SET status = 'in_progress' WHERE id = '${own}'`)
    await refused(save(who(S.author), source, 'поздно'), 'forbidden')
    await refused(md.remove(who(S.author), source), 'forbidden')
    assert.equal(current(source).sha256, sha('автор'), 'отказы ничего не изменили')
    assert.deepEqual(await md.remove(who(S.editor), source), { deleted: true })
    assert.deepEqual(await md.remove(who(S.editor), source), { deleted: false })
  })

  it('источник: не PDF — 409, файл реестра — 409, черновик обсуждения — 404, удалённая заявка — 409; вложение сообщения — можно', async () => {
    const r = request()
    const doc = db.seed.file({ owner: r, name: 'Смета.docx' })
    await refused(save(who(S.editor), doc, 't'), 'not_pdf')
    await refused(save({ keyId: S.key }, doc, 't'), 'not_pdf')
    const byName = db.seed.file({ owner: r, name: 'Скан.PDF', mime: 'application/octet-stream' })
    assert.equal((await save({ keyId: S.key }, byName, 't')).status, 'created')

    const contract = db.seed.contract({ type: 'dp', object: S.obj, request: r })
    const registry = db.seed.file({ owner: contract, ownerType: 'contract', name: 'Договор.pdf', mime: 'application/pdf' })
    await refused(save({ keyId: S.key }, registry, 't'), 'not_request_file')

    const draft = pdf(r, 'Черновик.pdf', { category: 'doc_check_chat' })
    await refused(save(who(S.editor), draft, 't'), 'not_found')
    await refused(save({ keyId: S.key }, draft, 't'), 'not_found')
    const attached = pdf(r, 'Вложение.pdf', { category: 'doc_check_chat' })
    db.seed.message({ request: r, files: [attached] })
    assert.equal((await save({ keyId: S.key }, attached, 't')).status, 'created')

    const gone = request({ deletedAt: '2026-12-20T00:00:00Z' })
    const goneFile = pdf(gone)
    await refused(save(who(S.editor), goneFile, 't'), 'request_deleted')
    await refused(save({ keyId: S.key }, goneFile, 't'), 'request_deleted')
    assert.equal(rows(goneFile) + rows(doc) + rows(registry) + rows(draft), 0)
  })

  it('сотрудник видит «.md» своих объектов под настоящими правилами по строкам, чужих — нет', async () => {
    const r = request()
    const source = pdf(r)
    await save({ keyId: S.key }, source, 'виден')
    assert.deepEqual((await md.list(who(S.viewer), r)).map((m) => m.sourceId), [source])
    assert.deepEqual(await md.list(who(S.scoped), r), [])
    assert.deepEqual(await md.list(who(S.contractor), r), [])
    await refused(md.read(who(S.scoped), source), 'not_found')
    // Таблица напрямую сотруднику закрыта, в том числе на чтение.
    const direct = await sdb.read(who(S.editor), (tx) => tx.query(`select count(*)::int as n from ${TABLE}`))
    assert.equal(direct.rows[0].n, 0)
  })

  it('ключ отозван, истёк или чужого раздела — отказ без строки; действующий со сроком — можно', async () => {
    const r = request()
    const source = pdf(r)
    for (const [name, options] of [['отозван', { revoked: true }], ['истёк', { expires: '2026-01-01' }], ['расценки', { scopes: ['kp'] }]]) {
      await refused(save({ keyId: key(name, options) }, source, 't'), 'key_invalid')
    }
    await refused(save({ keyId: randomUUID() }, source, 't'), 'key_invalid')
    assert.equal(rows(source), 0)
    assert.equal((await save({ keyId: key('со сроком', { expires: '2099-01-01' }) }, source, 't')).status, 'created')
  })

  it('25 замен подряд проходят; повтор тех же байтов ничего не пишет; объекты прежних — в очереди уборки', async () => {
    const r = request()
    const source = pdf(r)
    const keys = []
    for (let i = 0; i < 25; i++) {
      assert.equal((await save({ keyId: S.key }, source, `редакция ${i}`)).status, i === 0 ? 'created' : 'replaced')
      keys.push(current(source).s3_key)
    }
    const before_ = puts.length
    assert.equal((await save({ keyId: S.key }, source, 'редакция 24')).status, 'unchanged')
    assert.equal(puts.length, before_)
    assert.equal(rows(source), 1)
    for (const old of keys.slice(0, -1)) assert.equal(queued(old), ZERO)
    assert.equal(queued(keys.at(-1)), '')
  })

  it('история заявки: сотрудник и ключ, приложен — заменён — удалён; каскад записи не даёт', async () => {
    const r = request()
    const source = pdf(r, 'Договор с историей.pdf')
    await save(who(S.editor), source, 'один')
    await save({ keyId: S.key }, source, 'два')
    assert.equal(current(source).api_key_id, S.key)
    assert.equal(current(source).uploaded_by, null)
    await md.remove(who(S.editor), source)
    const description = 'Текст .md: Договор с историей.pdf'
    assert.deepEqual(JSON.parse(history(r)), [
      ['file_attached', 'file_md', 'Юрист Тестов', 'lawyer', description],
      ['file_replaced', 'file_md', 'Бот распознавания', null, description],
      ['file_removed', 'file_md', 'Юрист Тестов', 'lawyer', description],
    ])
    await save(who(S.editor), source, 'снова')
    db.sql(`DELETE FROM public.s3_documents WHERE id = '${source}'`)
    assert.equal(JSON.parse(history(r)).length, 4, 'каскад от PDF отдельной записи не даёт')
  })
})
