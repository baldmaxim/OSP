// 20270422_doc_check_ai_analysis («ИИ-анализ» заявки ДП/ДС, только база Яндекса) на настоящем PostgreSQL. Стенд —
// tests/osp-api/lib/doc-check-ai-db.mjs. Проверяем функции базы напрямую, служебным сеансом и сеансом сотрудника:
//   • файлы: проверка только читает и совпадает с копией; откат — с транзакцией, блокировкой, lock_timeout и отказом; таблицы
//     шлюзу не открыты; дата свободна во всех линиях;
//   • накат: проверка до — только FAIL (а не ошибка), после — только OK; повтор безопасен; порча краснеет по своему пункту;
//   • все переходы состояний, аренда (первая и третья), гонка отзыва и захвата на двух соединениях, захват чужим ключом, повтор
//     результата и сбоя, результат после повторной заявки юриста, замена вердикта и очередь уборки прежних объектов;
//   • кто пишет: юрист, администратор и суперадминистратор — да; остальные сотрудники, подрядчик, негодный ключ — нет;
//   • комментарий с версией; удалённая заявка; каскады; откат при строках отказывает.
// Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker). Без них тесты пропускаются — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AI_MIGRATION as NAME, ROOT, docCheckAiDbSkip, startDocCheckAiDb } from '../osp-api/lib/doc-check-ai-db.mjs'

const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  migration: file('migration', 'yandex', `${NAME}.sql`),
  check: file('migration', 'yandex', `${NAME}.check.sql`),
  backup: file('migration', 'backup', 'checks', `${NAME}.sql`),
  rollback: file('migration', 'rollback', `${NAME}_rollback.sql`),
}
const ANALYSES = 'osp_private.doc_check_ai_analyses'
const FILES = 'osp_private.doc_check_ai_analysis_files'
const LINKS = 'osp_private.doc_check_ai_analysis_links'
const ITEMS = 10
const ZERO = '00000000-0000-0000-0000-000000000000'
const sha = (text) => createHash('sha256').update(text).digest('hex')
const CORPUS = sha('корпус 1')
const DOCS = sha('документы 1')

describe('«ИИ-анализ»: файлы миграции, проверки и отката', () => {
  it('миграция — только Яндекс, без выдач прав и ролей Supabase; дата свободна во всех линиях', () => {
    const code = stripComments(read(F.migration))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m, 'команды psql')
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/i, 'роли Supabase')
    assert.doesNotMatch(code, /\bGRANT\b/i, 'выдач нет: таблицы и функции закрыты')
    assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b|\bTRUNCATE\b/i)
    assert.doesNotMatch(code, /doc_check_request_audit_log|INSERT INTO public\./, 'в историю заявки и таблицы портала миграция не пишет')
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

  it('шлюзу данных таблицы и функции не открыты', () => {
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      assert.doesNotMatch(read(file('server', 'osp-api', 'src', 'data', name)), /doc_check_ai_/, name)
    }
  })
})

describe('«ИИ-анализ»: миграция на настоящей базе', { skip: docCheckAiDbSkip, timeout: 900000 }, () => {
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
    db = await startDocCheckAiDb({ ai: false })
    seen = db.checkAi()
    db.applyAi()
  })
  after(async () => { await db?.stop() })

  it('до миграции — все строки FAIL, а не ошибка; после — только OK; повтор безопасен', () => {
    assert.equal(seen.length, ITEMS, seen.join('\n'))
    assert.equal(oks(seen), 0, seen.join('\n'))
    assert.equal(oks(db.checkAi()), ITEMS, db.checkAi().join('\n'))
    db.applyAi()
    assert.equal(oks(db.checkAi()), ITEMS)
  })

  it('испорченная таблица краснеет по своему пункту', () => {
    const cases = [
      [`ALTER TABLE ${ANALYSES} ADD COLUMN extra text`, 1],
      [`ALTER TABLE ${LINKS} ADD COLUMN extra text`, 2],
      [`ALTER TABLE ${ANALYSES} DROP CONSTRAINT doc_check_ai_analyses_lease_check`, 3],
      [`ALTER TABLE ${FILES} DROP CONSTRAINT doc_check_ai_analysis_files_s3_key_check`, 4],
      [`ALTER TABLE ${LINKS} DROP CONSTRAINT doc_check_ai_analysis_links_document_id_fkey`, 5],
      [`ALTER TABLE ${FILES} NO FORCE ROW LEVEL SECURITY`, 6],
      [`GRANT SELECT ON ${ANALYSES} TO PUBLIC`, 7],
      [`ALTER FUNCTION osp_private.doc_check_ai_claim(uuid, uuid, text, text, text) RESET application_name`, 8],
      [`DROP TRIGGER doc_check_ai_analysis_files_cleanup ON ${FILES}`, 9],
      [`COMMENT ON COLUMN ${ANALYSES}.verdict IS NULL`, 10],
    ]
    for (const [mutation, item] of cases) assert.ok(broken(mutation).includes(item), `${mutation}: пункт ${item} не покраснел`)
    assert.equal(oks(db.checkAi()), ITEMS, 'порча откатилась')
  })

  it('откат: при строке — отказ без изменений; на пустых таблицах удаляет; повторный откат и накат проходят', () => {
    const request = db.seed.request({ type: 'ds', object: db.seed.object({ name: 'Тест: откат' }) })
    db.sql(`INSERT INTO ${ANALYSES} (request_id, comment) VALUES ('${request}', 'Тест')`)
    assert.throws(() => db.rollbackAi(), /Откат запрещён/)
    assert.equal(oks(db.checkAi()), ITEMS, 'отказ ничего не изменил')
    db.sql(`DELETE FROM ${ANALYSES}`)
    db.rollbackAi()
    assert.equal(oks(db.checkAi()), 0, db.checkAi().join('\n'))
    db.rollbackAi()
    db.applyAi()
    assert.equal(oks(db.checkAi()), ITEMS)
  })
})

describe('«ИИ-анализ»: переходы, аренда, гонки и права на настоящей базе', { skip: docCheckAiDbSkip, timeout: 900000 }, () => {
  let db
  let sdb
  const S = {}

  const call = (who, fn, args) => {
    const marks = args.map((_, i) => `$${i + 1}`).join(', ')
    const query = (tx) => tx.query(`select osp_private.${fn}(${marks}) as r`, args).then((x) => x.rows[0]?.r)
    return sdb.write(who, query)
  }
  const lawyer = () => ({ userId: S.lawyer })
  const request = (more = {}) => db.seed.request({ type: 'ds', status: 'in_progress', object: S.obj, ...more })
  const row = (id) => {
    const out = db.sql(`SELECT row_to_json(x) FROM (SELECT * FROM ${ANALYSES} WHERE request_id = '${id}') x`)
    return out ? JSON.parse(out) : null
  }
  const files = (id) => JSON.parse(db.sql(`SELECT coalesce(json_agg(id::text ORDER BY position, id), '[]') FROM ${FILES} WHERE request_id = '${id}'`))
  const links = (id) => JSON.parse(db.sql(`SELECT coalesce(json_agg(document_id::text ORDER BY position), '[]') FROM ${LINKS} WHERE request_id = '${id}'`))
  const queued = (key) => db.sql(`SELECT user_id FROM osp_private.s3_upload_intents WHERE s3_key = '${key}'`)
  const objectKey = (req, job, id) => `doc-check-requests/${req}/ai/${job}/${id}`
  const key = (name, { scopes = ['doc_review'], expires = null, revoked = false } = {}) => {
    const id = randomUUID()
    db.sql(`INSERT INTO osp_private.api_keys (id, name, key_prefix, key_hash, scopes, expires_on${revoked ? ', revoked_at' : ''})
      VALUES ('${id}', ${db.lit(name)}, 'osp_test', '${sha(id)}', ARRAY[${scopes.map((s) => db.lit(s)).join(',')}]::text[], ${db.lit(expires)}${revoked ? ', now()' : ''})`)
    return id
  }
  const ask = async (req, comment = null, version = null) => {
    const out = await call(lawyer(), 'doc_check_ai_request', [req, comment, version])
    assert.equal(out.status, 'ok', JSON.stringify(out))
    return row(req).job_id
  }
  const withdraw = (req, who = lawyer()) => call(who, 'doc_check_ai_withdraw', [req])
  const claim = (job, keyId = S.key, corpus = CORPUS, current = CORPUS, docs = DOCS) =>
    call(null, 'doc_check_ai_claim', [job, keyId, corpus, current, docs])
  const upload = async (job, id = randomUUID(), { keyId = S.key, name = 'Отчёт.docx', text = 'отчёт' } = {}) => {
    const begin = await call(null, 'doc_check_ai_file_begin', [job, id, keyId, name, text.length, sha(text)])
    if (begin.status === 'exists') return { id, status: 'exists' }
    const saved = await call(null, 'doc_check_ai_file_save', [job, id, keyId, name, 'application/x-test', text.length, sha(text), '"e"'])
    return { id, status: saved.status, key: begin.key }
  }
  const result = (job, { keyId = S.key, verdict = 'Вердикт', fileIds = [], documentIds = [], corpus = documentIds } = {}) =>
    call(null, 'doc_check_ai_result', [job, keyId, verdict, fileIds, documentIds, corpus])
  const failure = (job, code = 'timeout', keyId = S.key) => call(null, 'doc_check_ai_failure', [job, keyId, code])
  const expireLease = (req) => db.sql(`UPDATE ${ANALYSES} SET lease_until = clock_timestamp() - interval '1 second' WHERE request_id = '${req}'`)
  const refused = (promise, code, message) => assert.rejects(promise, (err) => {
    assert.deepEqual([err.code, err.message], [code, message])
    return true
  })
  const blocked = async (promise) => {
    let done = false
    promise.then(() => { done = true }, () => { done = true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    return !done
  }

  before(async () => {
    db = await startDocCheckAiDb()
    const seed = db.seed
    S.obj = seed.object({ name: 'Тест: ЖК Северный' })
    S.lawyer = seed.employee({ role: 'lawyer', docCheck: 'edit', fullName: 'Юрист Тестов' })
    S.admin = seed.employee({ role: 'admin', fullName: 'Администратор Тестов' })
    S.economist = seed.employee({ role: 'economist', docCheck: 'edit', fullName: 'Экономист Тестова' })
    S.manager = seed.employee({ role: 'construction_manager', fullName: 'Рукстрой Тестов' })
    S.contractor = seed.employee({ role: 'contractor', counterparty: seed.counterparty({ name: 'ООО «Подрядчик»' }), fullName: 'Подрядчик Тестов' })
    S.blocked = seed.employee({ role: 'lawyer', approved: false, fullName: 'Юрист заблокированный' })
    db.sql(`UPDATE public.user_roles SET is_blocked = true WHERE user_id = '${S.blocked}'`)
    S.pending = seed.employee({ role: 'lawyer', approved: false, fullName: 'Юрист неодобренный' })
    S.superadmin = randomUUID()
    db.sql(`INSERT INTO public.superadmins (user_id) VALUES ('${S.superadmin}')`)
    S.key = key('Бот анализа')
    S.otherKey = key('Второй компьютер')
    sdb = await db.serverDb()
  })
  after(async () => { await db?.stop() })

  it('заявка: нет → ждёт с новым ID; пока ждёт или в работе — job_active; отзыв ждущей и повторный отзыв', async () => {
    const r = request()
    const job = await ask(r)
    let state = row(r)
    assert.deepEqual([state.job_state, state.attempts, state.requested_by, state.requested_by_name], ['waiting', 0, S.lawyer, 'Юрист Тестов'])
    await refused(ask(r), 'AI409', 'job_active')
    await withdraw(r)
    state = row(r)
    assert.deepEqual([state.job_id, state.job_state, state.requested_at, state.requested_by_name], [null, null, null, null])
    await withdraw(r)
    await withdraw(request())
    await refused(claim(job), 'AI404', 'not_found')
    const again = await ask(r)
    assert.notEqual(again, job)
    await claim(again)
    await refused(ask(r), 'AI409', 'job_active')
    await refused(withdraw(r), 'AI409', 'job_processing')
    assert.equal(row(r).job_state, 'processing')
  })

  it('захват: аренда 30 минут, продление не тратит попытку; другой ключ — taken; другая версия документов — corpus_changed', async () => {
    const r = request()
    const job = await ask(r, 'Проверьте аванс', 0)
    await refused(claim(job, S.key, sha('старый'), CORPUS), 'AI409', 'corpus_changed')
    assert.equal(row(r).job_state, 'waiting', 'отказ ничего не изменил')
    const first = await claim(job)
    assert.deepEqual([first.jobId, first.requestId, first.state, first.attempt], [job, r, 'processing', 1])
    assert.equal(first.comment.text, 'Проверьте аванс')
    const lease = () => Number(db.sql(`SELECT extract(epoch FROM lease_until - clock_timestamp()) FROM ${ANALYSES} WHERE request_id = '${r}'`))
    assert.ok(lease() > 29 * 60 && lease() <= 30 * 60, String(lease()))
    db.sql(`UPDATE ${ANALYSES} SET lease_until = clock_timestamp() + interval '1 minute' WHERE request_id = '${r}'`)
    // Продление сверяется с версией захвата: новые файлы заявки начатый анализ не обрывают.
    const renewed = await claim(job, S.key, CORPUS, sha('новая версия'), sha('другие документы'))
    assert.equal(renewed.attempt, 1)
    assert.ok(lease() > 29 * 60)
    assert.equal(row(r).job_docs_hash, DOCS, 'отпечаток документов — на момент захвата')
    await refused(claim(job, S.key, sha('новая версия'), sha('новая версия')), 'AI409', 'corpus_changed')
    await refused(claim(job, S.otherKey), 'AI409', 'taken')
    await refused(upload(job, randomUUID(), { keyId: S.otherKey }), 'AI409', 'taken')
    await refused(result(job, { keyId: S.otherKey }), 'AI409', 'taken')
    await refused(failure(job, 'timeout', S.otherKey), 'AI409', 'taken')
    assert.equal(row(r).job_state, 'processing')
  })

  it('аренда истекла: первая — снова ждёт с тем же ID, черновики целы; третья — сбой lease_expired, черновики в очереди уборки', async () => {
    const r = request()
    const job = await ask(r)
    await claim(job)
    const draft = await upload(job)
    expireLease(r)
    await refused(upload(job), 'AI409', 'lease')
    await refused(result(job), 'AI409', 'lease')
    await refused(failure(job), 'AI409', 'lease')
    const state = await call(lawyer(), 'doc_check_ai_state', [r])
    assert.deepEqual([state.job.id, state.job.state, state.job.startedAt], [job, 'waiting', null])
    assert.equal(row(r).claimed_key_id, null)
    assert.deepEqual(files(r), [draft.id])

    assert.equal((await claim(job, S.otherKey)).attempt, 2)
    expireLease(r)
    assert.equal((await claim(job)).attempt, 3)
    expireLease(r)
    const failed = await call(lawyer(), 'doc_check_ai_state', [r])
    assert.deepEqual([failed.job.id, failed.job.state, failed.job.failureCode], [job, 'failed', 'lease_expired'])
    assert.deepEqual(files(r), [])
    assert.equal(queued(draft.key), ZERO)
    await refused(claim(job), 'AI409', 'conflict')
    await refused(result(job), 'AI409', 'conflict')
    await refused(failure(job), 'AI409', 'conflict')
    const next = await ask(r)
    assert.notEqual(next, job)
    assert.deepEqual([row(r).attempts, row(r).failure_code], [0, null])
  })

  it('гонка отзыва и захвата на двух соединениях: проходит только первый', async () => {
    const key_ = S.key
    // Сначала захват: отзыв ждёт его и получает job_processing.
    const r = request()
    const job = await ask(r)
    const a = await db.connect()
    await a.query('BEGIN')
    await a.query('select osp_private.doc_check_ai_claim($1, $2, $3, $3, $4)', [job, key_, CORPUS, DOCS])
    const late = withdraw(r).then(() => null, (err) => err)
    assert.ok(await blocked(late), 'отзыв ждёт захват')
    await a.query('COMMIT')
    assert.equal((await late)?.message, 'job_processing')
    assert.equal(row(r).job_state, 'processing')

    // Сначала отзыв: захват ждёт его и получает gone.
    const r2 = request()
    const job2 = await ask(r2)
    let release
    const held = new Promise((resolve) => { release = resolve })
    let entered
    const inside = new Promise((resolve) => { entered = resolve })
    const revoke = sdb.write(lawyer(), async (tx) => {
      await tx.query('select osp_private.doc_check_ai_withdraw($1)', [r2])
      entered()
      await held
    })
    await inside
    const take = a.query('select osp_private.doc_check_ai_claim($1, $2, $3, $3, $4)', [job2, key_, CORPUS, DOCS]).then(() => null, (err) => err)
    assert.ok(await blocked(take), 'захват ждёт отзыв')
    release()
    await revoke
    assert.equal((await take)?.message, 'gone')
    assert.equal(row(r2).job_state, null)
  })

  it('результат: заменяет прежний целиком и только после записи; прежние объекты и лишние черновики — в очереди уборки', async () => {
    const r = request()
    const doc = db.seed.file({ owner: r, name: 'ДС.docx' })
    const doc2 = db.seed.file({ owner: r, name: 'Смета.docx' })
    const job = await ask(r)
    await claim(job)
    const old = await upload(job)
    const first = await result(job, { fileIds: [old.id], documentIds: [doc] })
    assert.deepEqual([first.created, first.jobId], [true, job])
    assert.deepEqual([row(r).job_state, row(r).verdict, row(r).verdict_docs_hash, row(r).lease_until], ['done', 'Вердикт', DOCS, null])

    // Юрист запросил повторно: прежний вердикт, файлы и ссылки на месте, пока не записан новый.
    const next = await ask(r)
    await claim(next, S.key, CORPUS, CORPUS, sha('документы 2'))
    const fresh = await upload(next, randomUUID(), { name: 'Новый.docx' })
    const second = await upload(next, randomUUID(), { name: 'Второй.docx', text: 'второй' })
    const extra = await upload(next, randomUUID(), { name: 'Лишний.docx', text: 'лишний' })
    const during = await call(lawyer(), 'doc_check_ai_state', [r])
    assert.deepEqual([during.result.verdict, during.result.files.map((f) => f.id), during.result.documentIds], ['Вердикт', [old.id], [doc]])
    assert.equal(queued(old.key), '')

    // Повтор прежнего результата после повторной заявки — без изменений, другой по тому же заданию — конфликт.
    assert.deepEqual(await result(job, { fileIds: [old.id], documentIds: [doc] }), { created: false, jobId: job, verdictAt: first.verdictAt })
    await refused(result(job, { fileIds: [old.id], documentIds: [doc], verdict: 'Иначе' }), 'AI409', 'conflict')
    assert.equal(row(r).job_state, 'processing')

    await result(next, { verdict: 'Новый вердикт', fileIds: [second.id, fresh.id], documentIds: [doc2, doc] })
    assert.deepEqual(files(r), [second.id, fresh.id], 'порядок — как прислала программа')
    assert.deepEqual(links(r), [doc2, doc])
    assert.equal(queued(old.key), ZERO)
    assert.equal(queued(extra.key), ZERO)
    assert.equal(queued(fresh.key), '')
    assert.equal(row(r).verdict_docs_hash, sha('документы 2'))
    await refused(result(job, { fileIds: [old.id], documentIds: [doc] }), 'AI404', 'not_found')
  })

  it('результат: чужой файл и документ вне корпуса — file_unavailable, повторы и пределы — invalid; в базе ничего не меняется', async () => {
    const r = request()
    const doc = db.seed.file({ owner: r, name: 'ДС.docx' })
    const job = await ask(r)
    await claim(job)
    const mine = await upload(job)
    const foreignRequest = request()
    const foreignJob = await ask(foreignRequest)
    await claim(foreignJob)
    const theirs = await upload(foreignJob)
    const foreignDoc = db.seed.file({ owner: foreignRequest, name: 'Чужой.docx' })
    await refused(result(job, { fileIds: [theirs.id] }), 'AI409', 'file_unavailable')
    await refused(result(job, { fileIds: [randomUUID()] }), 'AI409', 'file_unavailable')
    await refused(result(job, { documentIds: [foreignDoc], corpus: [doc] }), 'AI409', 'file_unavailable')
    await refused(result(job, { fileIds: [mine.id, mine.id] }), 'AI422', 'invalid')
    await refused(result(job, { documentIds: Array.from({ length: 20 }, () => randomUUID()), fileIds: [mine.id] }), 'AI422', 'invalid')
    await refused(result(job, { verdict: '' }), 'AI422', 'invalid')
    await refused(result(job, { verdict: 'a'.repeat(20001) }), 'AI422', 'invalid')
    assert.deepEqual([row(r).job_state, row(r).verdict, files(r)], ['processing', null, [mine.id]])
    assert.equal((await result(job, { verdict: 'a'.repeat(20000), fileIds: [mine.id] })).created, true)
  })

  it('файлы: повтор тех же байтов — exists, занятый ID — file_conflict, не больше 60 в задании; запись без свежей отметки — upload_expired', async () => {
    const r = request()
    const job = await ask(r)
    await refused(upload(job), 'AI409', 'lease')
    await claim(job)
    const first = await upload(job)
    assert.equal((await upload(job, first.id)).status, 'exists')
    await refused(upload(job, first.id, { text: 'другие байты' }), 'AI409', 'file_conflict')
    await refused(upload(job, first.id, { name: 'Другое имя.docx' }), 'AI409', 'file_conflict')
    for (let i = 1; i < 60; i++) await upload(job)
    await refused(upload(job), 'AI409', 'file_limit')
    assert.equal(files(r).length, 60)
    // Загружено по 20 на каждый из трёх захватов, а в результат входит по-прежнему не больше 20.
    await refused(result(job, { fileIds: files(r).slice(0, 21) }), 'AI422', 'invalid')

    const r2 = request()
    const job2 = await ask(r2)
    await claim(job2)
    const id = randomUUID()
    const s3Key = objectKey(r2, job2, id)
    const save = () => call(null, 'doc_check_ai_file_save', [job2, id, S.key, 'А.md', 'text/markdown', 1, sha('a'), '"e"'])
    await assert.rejects(save(), { code: 'AI410' }, 'без отметки о загрузке')
    await call(null, 'doc_check_ai_file_begin', [job2, id, S.key, 'А.md', 1, sha('a')])
    assert.equal(queued(s3Key), ZERO)
    db.sql(`UPDATE osp_private.s3_upload_intents SET created_at = now() - interval '51 minutes' WHERE s3_key = '${s3Key}'`)
    await assert.rejects(save(), { code: 'AI410' }, 'отметка старше 50 минут')
    assert.deepEqual(files(r2), [])
    // Новая попытка той же загрузки обновляет отметку.
    await call(null, 'doc_check_ai_file_begin', [job2, id, S.key, 'А.md', 1, sha('a')])
    assert.equal((await save()).status, 'created')
    assert.equal(queued(s3Key), '')
  })

  it('сбой: пишет код и удаляет черновики; повтор с тем же кодом — без изменений, с другим — конфликт; lease_expired ключу нельзя', async () => {
    const r = request()
    const job = await ask(r)
    await refused(failure(job), 'AI409', 'lease')
    await claim(job)
    const draft = await upload(job)
    await refused(failure(job, 'lease_expired'), 'AI422', 'invalid')
    await refused(failure(job, 'чужой'), 'AI422', 'invalid')
    assert.deepEqual(await failure(job), { changed: true, jobId: job })
    assert.deepEqual([row(r).job_state, row(r).failure_code, row(r).lease_until], ['failed', 'timeout', null])
    assert.deepEqual(files(r), [])
    assert.equal(queued(draft.key), ZERO)
    assert.deepEqual(await failure(job), { changed: false, jobId: job })
    await refused(failure(job, 'internal'), 'AI409', 'conflict')
    await refused(result(job), 'AI409', 'conflict')
    await withdraw(r)
    assert.equal(row(r).job_state, 'failed', 'отзывать нечего')
  })

  it('удалённая заявка: сотруднику менять нельзя, задание ключа — gone, в очереди его нет', async () => {
    const r = request()
    const job = await ask(r)
    const inQueue = async () => (await sdb.write(null, (tx) => tx.query('select osp_private.doc_check_ai_queue($1) as r', [S.key])))
      .rows.map((x) => x.r.jobId)
    assert.ok((await inQueue()).includes(job))
    db.sql(`UPDATE public.doc_check_requests SET deleted_at = now() WHERE id = '${r}'`)
    assert.ok(!(await inQueue()).includes(job))
    await refused(claim(job), 'AI409', 'gone')
    await refused(ask(r), 'AI409', 'request_deleted')
    await refused(withdraw(r), 'AI409', 'request_deleted')
    await refused(call(lawyer(), 'doc_check_ai_comment', [r, 'поздно', 0]), 'AI409', 'request_deleted')
    assert.equal(row(r).job_state, 'waiting')
  })

  it('очередь: ждущие и свои в работе, раньше оставленные — первыми; истёкшая аренда возвращает задание всем', async () => {
    db.sql(`DELETE FROM ${ANALYSES}`)
    const queue = async (keyId) => (await sdb.write(null, (tx) => tx.query('select osp_private.doc_check_ai_queue($1) as r', [keyId]))).rows.map((x) => x.r)
    const first = request({ number: 7001 })
    const second = request({ number: 7002 })
    const job1 = await ask(first)
    const job2 = await ask(second)
    assert.deepEqual((await queue(S.key)).map((x) => [x.jobId, x.number, x.state, x.leaseUntil]), [[job1, 7001, 'waiting', null], [job2, 7002, 'waiting', null]])
    await claim(job1)
    assert.deepEqual((await queue(S.key)).map((x) => x.state), ['processing', 'waiting'])
    assert.deepEqual((await queue(S.otherKey)).map((x) => x.jobId), [job2])
    expireLease(first)
    assert.deepEqual((await queue(S.otherKey)).map((x) => [x.jobId, x.state]), [[job1, 'waiting'], [job2, 'waiting']])
  })

  it('комментарий: версия растёт на каждом сохранении, устаревшая — отказ с действующим текстом; пустой удаляет', async () => {
    const r = request()
    const save = (text, version, who = lawyer()) => call(who, 'doc_check_ai_comment', [r, text, version])
    assert.deepEqual(await save('первый', 0), { status: 'ok' })
    const conflict = await save('второй', 0, { userId: S.admin })
    assert.deepEqual([conflict.status, conflict.comment.text, conflict.comment.by, conflict.commentVersion], ['comment_conflict', 'первый', 'Юрист Тестов', 1])
    assert.equal(row(r).comment, 'первый')
    // Заявка с устаревшим комментарием не создаётся вовсе.
    assert.equal((await call(lawyer(), 'doc_check_ai_request', [r, 'третий', 0])).status, 'comment_conflict')
    assert.equal(row(r).job_state, null)
    await save('', 1)
    assert.deepEqual([row(r).comment, row(r).comment_by, row(r).comment_at, row(r).comment_version], [null, null, null, 2])
    await refused(save('a'.repeat(4001), 2), 'AI422', 'invalid')
    await ask(r, 'с заявкой', 2)
    assert.deepEqual([row(r).comment, row(r).comment_version, row(r).job_state], ['с заявкой', 3, 'waiting'])
  })

  it('кто пишет: юрист, администратор и суперадминистратор — да; экономист, рукстрой, подрядчик, заблокированный, неодобренный — нет', async () => {
    const r = request()
    for (const userId of [S.lawyer, S.admin, S.superadmin]) {
      assert.equal((await call({ userId }, 'doc_check_ai_request', [r, null, null])).status, 'ok')
      await withdraw(r, { userId })
    }
    await ask(r)
    for (const userId of [S.economist, S.manager, S.contractor, S.blocked, S.pending, randomUUID()]) {
      for (const [fn, args] of [['doc_check_ai_state', [r]], ['doc_check_ai_request', [r, null, null]], ['doc_check_ai_withdraw', [r]],
        ['doc_check_ai_comment', [r, 'x', 0]], ['doc_check_ai_file', [randomUUID()]]]) {
        await refused(call({ userId }, fn, args), 'AI403', 'forbidden')
      }
    }
    await refused(call(null, 'doc_check_ai_request', [r, null, null]), 'AI403', 'forbidden')
    assert.deepEqual([row(r).job_state, row(r).comment], ['waiting', null])
  })

  it('ключ отозван, истёк или чужого раздела — отказ на каждой функции; действующий со сроком — можно', async () => {
    const r = request()
    const job = await ask(r)
    for (const [name, options] of [['отозван', { revoked: true }], ['истёк', { expires: '2026-01-01' }], ['расценки', { scopes: ['kp'] }]]) {
      const bad = key(name, options)
      await refused(sdb.write(null, (tx) => tx.query('select osp_private.doc_check_ai_queue($1)', [bad])), 'AI401', 'key_invalid')
      await refused(claim(job, bad), 'AI401', 'key_invalid')
      await refused(upload(job, randomUUID(), { keyId: bad }), 'AI401', 'key_invalid')
      await refused(result(job, { keyId: bad }), 'AI401', 'key_invalid')
      await refused(failure(job, 'timeout', bad), 'AI401', 'key_invalid')
    }
    assert.equal(row(r).job_state, 'waiting')
    assert.equal((await claim(job, key('со сроком', { expires: '2099-01-01' }))).attempt, 1)
  })

  it('удаление заявки уносит анализ и ставит объекты в очередь; удаление файла портала — только ссылку', async () => {
    const r = request()
    const doc = db.seed.file({ owner: r, name: 'ДС.docx' })
    const job = await ask(r)
    await claim(job)
    const own = await upload(job)
    await result(job, { fileIds: [own.id], documentIds: [doc] })
    db.sql(`DELETE FROM public.s3_documents WHERE id = '${doc}'`)
    assert.deepEqual([links(r), files(r)], [[], [own.id]])
    db.sql(`DELETE FROM public.doc_check_requests WHERE id = '${r}'`)
    assert.equal(row(r), null)
    assert.equal(queued(own.key), ZERO)
  })

  it('анализ не пишет ни в историю заявки, ни в s3_documents', async () => {
    const r = request()
    const counts = () => db.sql(`SELECT (SELECT count(*) FROM public.doc_check_request_audit_log WHERE request_id = '${r}')
      || '/' || (SELECT count(*) FROM public.s3_documents)`)
    const was = counts()
    const job = await ask(r, 'комментарий', 0)
    await claim(job)
    const own = await upload(job)
    await result(job, { fileIds: [own.id] })
    await ask(r)
    await withdraw(r)
    assert.equal(counts(), was)
  })
})
