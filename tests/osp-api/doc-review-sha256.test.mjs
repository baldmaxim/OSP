// Пересчёт SHA-256 файлов заявок и записей реестра на сервере (ТЗ «API выгрузки заявок ДП/ДС», п. 4.5 и 7.6): команда
// server/osp-api/src/doc-review-cli.js (backfill-sha256, verify-sha256), общая логика server/osp-api/src/lib/docReviewHashes.js и такт
// службы (src/app.js) — на настоящем PostgreSQL (tests/osp-api/lib/doc-review-db.mjs: настоящие миграции заявок, плюс настоящий триггер
// s3_documents_user_guard из 20270120/20270307) и поддельном хранилище S3 со счётчиком вызовов. Проверяем обещанное:
//   • пробный режим ничего не пишет и в хранилище не ходит; барьер записи ему не мешает;
//   • запись порциями (--limit), по возрастанию времени загрузки; хеш равен SHA-256 байтов; повторный запуск ничего не делает;
//   • байты читаются одним GetObject с IfMatch: content_etag; файл без отпечатка объекта (старый) — без IfMatch;
//   • отпечаток не совпал (412), нет объекта (404), размер не совпал с записанным — в отчёте (ID), в базу ничего не пишется, код 3;
//   • строки моложе часа не трогаются; барьер записи останавливает запись (в том числе закрывшийся посреди запуска);
//   • служебная запись проходит мимо s3_documents_user_guard, запись пользователя — нет;
//   • verify-sha256 без --fix ничего не пишет и находит подменённое значение; --fix исправляет там, где объект подтверждён отпечатком;
//   • отчёт — счётчики и ID: ни имён файлов, ни ключей хранилища;
//   • такт службы: без OSP_DOC_REVIEW не создаётся и ничего не читает; с флагом обрабатывает порцию (20 файлов или 2 ГБ), не
//     параллельно сам с собой, не пишет при барьере, откладывает неудавшиеся файлы, останавливается при закрытии службы.
// Повтор подтверждения загрузки после записи хеша (sameFile в routes/s3Presign.js) — tests/osp-api/server.test.mjs.
// Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { Readable } from 'node:stream'
import { startDocReviewDb, docReviewDbSkip, ROOT, SERVER } from './lib/doc-review-db.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { runDocReviewCli } from '../../server/osp-api/src/doc-review-cli.js'
import { createDocReviewHashes, createDocReviewHashTick } from '../../server/osp-api/src/lib/docReviewHashes.js'

const BUCKET = 'osp-test'
const HOUR = 60 * 60 * 1000
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const md5 = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`
const notFound = () => Object.assign(new Error('NotFound'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } })
const preconditionFailed = () => Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } })

// Поддельное хранилище: объекты в памяти, GetObject с IfMatch (412), поток кусками; все вызовы — в calls.
function fakeS3() {
  const objects = new Map()
  const calls = []
  const bodies = []
  const hooks = { afterGet: null, failWith: null, failFor: null, lieLength: null, ignoreIfMatch: false, slowMs: null }
  return {
    calls,
    hooks,
    bodies,
    put(key, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes))
      const etag = md5(buf)
      objects.set(key, { buf, etag })
      return etag
    },
    remove(key) { objects.delete(key) },
    reset() { calls.length = 0; bodies.length = 0 },
    gets() { return calls.filter((c) => c.name === 'GetObjectCommand') },
    async send(command, options = {}) {
      const name = command.constructor.name
      const input = { ...command.input }
      calls.push({ name, input, signal: options.abortSignal })
      if (hooks.failWith) throw hooks.failWith
      const failure = hooks.failFor?.(input)
      if (failure) throw failure
      if (name !== 'GetObjectCommand') throw new Error(`неожиданная команда ${name}`)
      const object = objects.get(input.Key)
      if (!object) throw notFound()
      // ignoreIfMatch — хранилище без поддержки If-Match: условие молча игнорируется, ETag в ответе — настоящий.
      if (input.IfMatch && !hooks.ignoreIfMatch && input.IfMatch !== object.etag) throw preconditionFailed()
      const pieces = []
      for (let i = 0; i < object.buf.length; i += 7) pieces.push(object.buf.subarray(i, i + 7))
      // lieLength — хранилище называет другую длину, чем отдаёт потоком (проверка размера по ходу чтения).
      const length = hooks.lieLength?.[input.Key] ?? object.buf.length
      // slowMs — пауза перед каждым куском тела (медленное хранилище: срок прохода и остановка службы посреди чтения).
      const produced = { pieces: 0 }
      const source = hooks.slowMs ? (async function* slow() { for (const piece of pieces) { await new Promise((r) => setTimeout(r, hooks.slowMs)); produced.pieces += 1; yield piece } })() : pieces
      const body = Readable.from(source, { objectMode: false })
      bodies.push({ key: input.Key, body, produced })
      const result = { Body: body, ETag: object.etag, ContentLength: length, $metadata: { httpStatusCode: 200 } }
      await hooks.afterGet?.(input)
      if (options.abortSignal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      return result
    },
  }
}

describe('SHA-256 файлов заявок и договоров на сервере: команда, такт, барьер записи (настоящая база, поддельное хранилище)', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let sdb
  let s3
  let buildApp
  let defaultDeps
  const S = {}
  const apps = []
  const outputs = []
  let barrier = false
  let counter = 0
  const SECRET_NAME = 'Секретное имя договора №7.docx'

  const fid = () => db.uuid('hsh', 0x500 + (++counter))
  const hex = (n) => db.uuid('hsh', 0x500 + n)
  // Файл с байтами в хранилище. ageHours — возраст строки; etag: undefined — отпечаток по байтам, null — нет (старый файл).
  function addFile({ owner = S.request, ownerType = 'doc_check_request', bytes = `содержимое ${counter + 1}`, ageHours = 3, etag, size, sha256 = null, put = true, category = 'general' } = {}) {
    const id = fid()
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    const key = `${ownerType === 'contract' ? 'contracts' : 'dp-requests'}/${owner}/${id}-file.bin`
    const real = put ? s3.put(key, buf) : md5(buf)
    db.seed.file({
      owner, ownerType, id, name: SECRET_NAME, category, size: size === undefined ? buf.length : size, sha256,
      etag: etag === undefined ? real : etag, at: new Date(Date.now() - ageHours * HOUR - counter * 1000).toISOString(), key,
    })
    return { id, key, buf, etag: real }
  }
  // Много строк без объекта в хранилище одной вставкой: возраст растёт от fromHours с шагом 6 минут, размер и отпечаток записаны.
  function addBroken(n, { fromHours = 30 } = {}) {
    const ids = []
    const values = []
    for (let i = 0; i < n; i += 1) {
      const id = fid()
      ids.push(id)
      values.push(`('${id}', 'doc_check_request', '${S.request}', 'dp-requests/${S.request}/${id}-file.bin', 'Файл.bin', 'application/octet-stream', 5, 'Тест',
        now() - interval '${fromHours + i * 0.1} hours', 'general', '"x${i}"')`)
    }
    db.sql(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, uploaded_by_name, created_at, doc_category, content_etag)
      VALUES ${values.join(',\n')}`)
    return ids
  }
  const row = (id) => db.sql(`SELECT coalesce(sha256, '') FROM public.s3_documents WHERE id = '${id}'`)
  const digest = () => db.sql(`SELECT count(*), md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.s3_documents x`)
  const wipe = () => { db.sql('DELETE FROM public.s3_documents'); s3.reset(); s3.hooks.afterGet = null; s3.hooks.failWith = null; s3.hooks.lieLength = null; s3.hooks.failFor = null; s3.hooks.ignoreIfMatch = false; s3.hooks.slowMs = null; barrier = false }

  // Запуск команды: весь вывод собирается; имён файлов, ключей хранилища и адресов в нём быть не должно.
  async function cli(argv, { isReadOnly = () => barrier, deps = {} } = {}) {
    const stdout = []
    const stderr = []
    const code = await runDocReviewCli(argv, {
      env: { S3_BUCKET: BUCKET },
      deps: { db: sdb, s3, isReadOnly, stdout: (l) => stdout.push(l), stderr: (l) => stderr.push(l), ...deps },
    })
    const res = { code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), all: [...stdout, ...stderr].join('\n') }
    outputs.push(res.all)
    return res
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    db = await startDocReviewDb()
    sdb = await db.serverDb()
    s3 = fakeS3()
    // Настоящий триггер строки файла (s3_documents_user_guard): менять можно только имя, описание и группу версий; служебная операция
    // (auth.uid() пуст) и пропуск osp:internal — проходят. В тестовой базе его нет (20270120 не применяется целиком) — берём из миграций.
    const guard = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270307_s3_document_versions.sql'), 'utf8')
      .match(/CREATE OR REPLACE FUNCTION public\.s3_documents_user_guard\(\)[\s\S]*?\n\$\$;/)?.[0]
    const trigger = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270120_object_scope_files.sql'), 'utf8')
      .match(/CREATE TRIGGER s3_documents_user_guard[\s\S]*?;/)?.[0]
    assert.ok(guard && trigger, 'в миграциях найдены функция и триггер s3_documents_user_guard')
    db.sql(`${guard}\n${trigger}`)
    S.obj = db.seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.cp = db.seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    S.request = db.seed.request({ id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', object: S.obj, counterparty: S.cp })
    S.contract = db.seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', object: S.obj, counterparties: [S.cp] })
  })

  after(async () => {
    for (const app of apps) await app.close().catch(() => {})
    await db?.stop()
  })

  beforeEach(wipe)

  it('команда: неверные аргументы — код 1 и справка, база и хранилище не тронуты', async () => {
    for (const argv of [[], ['sync'], ['backfill-sha256', '--limit'], ['backfill-sha256', '--limit', '0'], ['backfill-sha256', '--limit', 'x'], ['backfill-sha256', '--limit', '2', '--limit', '3'],
      ['backfill-sha256', '--fix'], ['verify-sha256', '--dry-run'], ['verify-sha256', '--fix', '--fix'], ['backfill-sha256', 'extra'], ['verify-sha256', '--limit=5']]) {
      const res = await cli(argv)
      assert.equal(res.code, 1, argv.join(' '))
      assert.match(res.stderr, /Использование: node src\/doc-review-cli\.js backfill-sha256/)
    }
    assert.equal(s3.calls.length, 0)
  })

  describe('backfill-sha256', () => {
    it('пробный режим: только числа из базы, база и хранилище не тронуты, барьер записи не мешает', async () => {
      const a = addFile()
      addFile({ etag: null })
      addFile({ ageHours: 0.2 })
      addFile({ sha256: sha('x'), bytes: 'x' })
      const before = digest()
      barrier = true
      const res = await cli(['backfill-sha256', '--dry-run'])
      assert.equal(res.code, 0, res.all)
      assert.match(res.stdout, /Пробный режим/)
      assert.match(res.stdout, /файлов 2,/, 'к пересчёту две строки старше часа без хеша')
      assert.match(res.stdout, /с отпечатком объекта 1, без отпечатка 1/)
      assert.match(res.stdout, /Моложе часа \(ждут, пока не берутся\): 1; хеш уже записан: 1/)
      assert.equal(s3.calls.length, 0, 'в хранилище пробный режим не ходит')
      assert.equal(digest(), before, 'в базу пробный режим не пишет')
      assert.equal(row(a.id), '')
      const limited = await cli(['backfill-sha256', '--dry-run', '--limit', '1'])
      assert.match(limited.stdout, /В запуске с --limit 1: файлов 1,/)
    })

    it('записывает SHA-256 байтов; один GetObject на файл с IfMatch; файл без отпечатка объекта — без IfMatch; повторный запуск ничего не делает', async () => {
      const withEtag = addFile({ bytes: 'Договор подряда, редакция 3' })
      const old = addFile({ bytes: Buffer.from([0, 255, 1, 254, 2, 253]), etag: null, ownerType: 'contract', owner: S.contract, category: 'concept_agreement' })
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 0, res.all)
      assert.match(res.stdout, /Взято в работу файлов: 2;/)
      assert.match(res.stdout, /Хеш записан: 2/)
      assert.equal(row(withEtag.id), sha(withEtag.buf))
      assert.equal(row(old.id), sha(old.buf), 'у записи реестра — тоже')
      assert.deepEqual(s3.calls.map((c) => c.name), ['GetObjectCommand', 'GetObjectCommand'], 'ни HeadObject, ни повторных чтений')
      const byKey = Object.fromEntries(s3.calls.map((c) => [c.input.Key, c.input]))
      assert.deepEqual(byKey[withEtag.key], { Bucket: BUCKET, Key: withEtag.key, IfMatch: withEtag.etag })
      assert.deepEqual(byKey[old.key], { Bucket: BUCKET, Key: old.key }, 'у старого файла (нет content_etag) условия нет')

      s3.reset()
      const before = digest()
      const again = await cli(['backfill-sha256'])
      assert.equal(again.code, 0, again.all)
      assert.match(again.stdout, /Взято в работу файлов: 0;/)
      assert.equal(s3.calls.length, 0)
      assert.equal(digest(), before)
    })

    it('порциями: --limit берёт самые старые, следующий запуск — следующие', async () => {
      const files = [addFile({ ageHours: 10 }), addFile({ ageHours: 9 }), addFile({ ageHours: 8 }), addFile({ ageHours: 7 }), addFile({ ageHours: 6 })]
      const first = await cli(['backfill-sha256', '--limit', '2'])
      assert.equal(first.code, 0, first.all)
      assert.match(first.stdout, /Хеш записан: 2/)
      assert.match(first.stdout, /остановлено по пределу порции/)
      assert.deepEqual(files.map((f) => row(f.id) !== ''), [true, true, false, false, false])
      const second = await cli(['backfill-sha256', '--limit', '2'])
      assert.deepEqual(files.map((f) => row(f.id) !== ''), [true, true, true, true, false])
      assert.equal(second.code, 0)
      const rest = await cli(['backfill-sha256', '--limit', '2'])
      assert.deepEqual(files.map((f) => row(f.id) === sha(f.buf)), [true, true, true, true, true])
      assert.doesNotMatch(rest.stdout, /остановлено по пределу/, 'остался один файл при пределе в два — порция не исчерпана')
    })

    it('строки моложе часа не трогаются: ни чтения, ни записи', async () => {
      const young = addFile({ ageHours: 0.5 })
      const edge = addFile({ ageHours: 0.99 })
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 0, res.all)
      assert.equal(s3.calls.length, 0)
      assert.equal(row(young.id), '')
      assert.equal(row(edge.id), '')
      db.sql(`UPDATE public.s3_documents SET created_at = now() - interval '61 minutes' WHERE id = '${edge.id}'`)
      await cli(['backfill-sha256'])
      assert.equal(row(edge.id), sha(edge.buf), 'старше часа — берётся')
      assert.equal(row(young.id), '')
    })

    it('отпечаток объекта не совпал, нет объекта, размер не тот — в отчёте (ID), в базу ничего не пишется, код 3; остальные файлы хешируются', async () => {
      const good = addFile({ bytes: 'годный файл' })
      const swapped = addFile({ bytes: 'подмена', etag: '"etag-при-загрузке"' })
      const gone = addFile({ bytes: 'пропал', put: false })
      const wrongSize = addFile({ bytes: 'размер не тот', size: 999 })
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 3, res.all)
      assert.equal(row(good.id), sha(good.buf))
      for (const f of [swapped, gone, wrongSize]) assert.equal(row(f.id), '', 'без записи')
      assert.match(res.stdout, new RegExp(`Объект изменён после загрузки \\(отпечаток не совпал\\), хеш не записан: 1 — ID: ${swapped.id}`))
      assert.match(res.stdout, new RegExp(`Нет объекта в хранилище: 1 — ID: ${gone.id}`))
      assert.match(res.stdout, new RegExp(`Размер объекта не совпал с записанным: 1 — ID: ${wrongSize.id}`))
      assert.match(res.stdout, /Хеш записан: 1/)
      assert.equal(s3.gets().filter((c) => c.input.Key === swapped.key).length, 1, 'подмену читали один раз, без повторов')
    })

    it('размер: разный ContentLength отсекается до чтения, лишние и недостающие байты — по ходу потока; ничего не записывается', async () => {
      const early = addFile({ bytes: 'двенадцать байт в файле', size: 3 })
      const more = addFile({ bytes: 'больше, чем записано в базе', size: 4 })
      const less = addFile({ bytes: 'мало', size: 50 })
      s3.hooks.lieLength = { [more.key]: 4, [less.key]: 50 }
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 3)
      assert.match(res.stdout, /Размер объекта не совпал с записанным: 3 — ID: /)
      for (const f of [early, more, less]) { assert.ok(res.stdout.includes(f.id)); assert.equal(row(f.id), '') }
    })

    it('барьер записи закрыт: ничего не читается и не пишется, код 4', async () => {
      const a = addFile()
      barrier = true
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 4, res.all)
      assert.match(res.stderr, /запись закрыта барьером переноса/)
      assert.equal(s3.calls.length, 0)
      assert.equal(row(a.id), '')
    })

    it('барьер закрылся посреди запуска: запись следующего файла не выполняется, код 4', async () => {
      const files = [addFile({ ageHours: 5 }), addFile({ ageHours: 4 }), addFile({ ageHours: 3 })]
      let gets = 0
      s3.hooks.afterGet = async () => { gets += 1; if (gets === 1) barrier = true }
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 4, res.all)
      assert.match(res.stderr, /запись закрыта барьером переноса/)
      assert.deepEqual(files.map((f) => row(f.id)), ['', '', ''], 'барьер проверяется перед каждой записью — первый файл тоже не записан')
      assert.equal(gets, 1, 'после закрытия барьера хранилище больше не читается')
    })

    it('параллельный запуск не перезапишет: условная запись «sha256 is null», ID — в отчёте как пропущенный', async () => {
      const a = addFile({ bytes: 'гонка' })
      // Между чтением байтов и записью строку успел заполнить другой запуск.
      s3.hooks.afterGet = async () => { db.sql(`UPDATE public.s3_documents SET sha256 = '${'ab'.repeat(32)}' WHERE id = '${a.id}'`) }
      const res = await cli(['backfill-sha256'])
      assert.match(res.stdout, new RegExp(`Уже изменено параллельным запуском \\(пропущено\\): 1 — ID: ${a.id}`))
      assert.equal(row(a.id), 'ab'.repeat(32), 'чужое значение не перезаписано')
      assert.equal(res.code, 0)
    })

    it('м1: запись привязана к прочитанной строке: удалили и загрузили заново с тем же ключом операции, правка ключа, отпечатка или размера — хеш не записывается', async () => {
      const mutate = {
        'новая загрузка с тем же ключом операции (иной отпечаток)': (f) => {
          db.sql(`DELETE FROM public.s3_documents WHERE id = '${f.id}'`)
          db.seed.file({ owner: S.request, id: f.id, name: SECRET_NAME, size: f.buf.length, etag: '"загружено-заново"', key: f.key })
        },
        'иной content_etag': (f) => db.sql(`UPDATE public.s3_documents SET content_etag = '"новый"' WHERE id = '${f.id}'`),
        'иной s3_key': (f) => db.sql(`UPDATE public.s3_documents SET s3_key = s3_key || '-v2' WHERE id = '${f.id}'`),
        'иной размер': (f) => db.sql(`UPDATE public.s3_documents SET size_bytes = size_bytes + 1 WHERE id = '${f.id}'`),
      }
      for (const [title, change] of Object.entries(mutate)) {
        wipe()
        const f = addFile({ bytes: `старые байты ${title}` })
        s3.hooks.afterGet = async () => { s3.hooks.afterGet = null; change(f) }
        const res = await cli(['backfill-sha256'])
        assert.equal(res.code, 0, `${title}: ${res.all}`)
        assert.match(res.stdout, new RegExp(`Уже изменено параллельным запуском \\(пропущено\\): 1 — ID: ${f.id}`), title)
        assert.equal(row(f.id), '', `${title}: хеш старых байтов в строку не записан`)
      }
    })

    it('м3: хранилище без поддержки If-Match отдаёт другой объект — ETag ответа не совпал с отпечатком: объект изменён, без записи', async () => {
      const f = addFile({ bytes: 'подменённый объект', etag: '"при-загрузке"' })
      s3.hooks.ignoreIfMatch = true
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 3, res.all)
      assert.match(res.stdout, new RegExp(`Объект изменён после загрузки \\(отпечаток не совпал\\), хеш не записан: 1 — ID: ${f.id}`))
      assert.equal(row(f.id), '')
      assert.equal(s3.gets().length, 1)
      assert.deepEqual(s3.gets()[0].input.IfMatch, '"при-загрузке"', 'условие всё равно отправлено')
      assert.equal(s3.bodies[0].body.destroyed, true, 'тело закрыто без чтения')
    })

    it('хранилище отвечает ошибками: код 4, после трёх подряд запуск останавливается; в отчёте — код ошибки, не текст', async () => {
      const files = [1, 2, 3, 4, 5].map((i) => addFile({ ageHours: 10 - i }))
      s3.hooks.failWith = Object.assign(new Error('Socket timed out при обращении к https://s3.example.invalid/секретный-ключ'), { name: 'TimeoutError' })
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 4, res.all)
      assert.match(res.stdout, /Не прочитано из-за ошибки хранилища: 3 \(TimeoutError\)/)
      assert.match(res.stdout, /хранилище отвечает ошибками/)
      assert.equal(s3.gets().length, 3)
      assert.ok(!res.all.includes('секретный-ключ') && !res.all.includes('s3.example.invalid'))
      assert.deepEqual(files.map((f) => row(f.id)), ['', '', '', '', ''])
    })

    it('служебная запись проходит мимо s3_documents_user_guard; запись пользователя тем же запросом — отказ', async () => {
      // Запись реестра: защиту файлов заявок (s3_documents_doc_check_guard) раньше по алфавиту сработал бы отказ другого триггера.
      const a = addFile({ ownerType: 'contract', owner: S.contract })
      const userId = '0a0a0a0a-0000-4000-8000-00000000cc01'
      // Правило по строкам пропускает пользователя (в базе Яндекса его пропускают права раздела) — упирается именно триггер.
      db.sql('CREATE POLICY test_user_all ON public.s3_documents FOR ALL TO PUBLIC USING (true) WITH CHECK (true)')
      try {
        await assert.rejects(
          sdb.write({ userId, email: '' }, (tx) => tx.query('update public.s3_documents set sha256 = $2 where id = $1', [a.id, 'cd'.repeat(32)])),
          (err) => err.code === '42501' && err.hint === 's3_document_immutable' && /можно изменить только имя и описание/.test(err.message))
        assert.equal(row(a.id), '')
      } finally { db.sql('DROP POLICY test_user_all ON public.s3_documents') }
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 0, res.all)
      assert.equal(row(a.id), sha(a.buf), 'служебная операция (auth.uid() пуст) записала хеш')
    })

    it('отчёт — счётчики и ID: ни имён файлов, ни ключей хранилища', async () => {
      addFile()
      addFile({ etag: '"иной"' })
      addFile({ put: false })
      await cli(['backfill-sha256', '--dry-run'])
      await cli(['backfill-sha256'])
      await cli(['verify-sha256'])
      for (const text of outputs) {
        assert.ok(!text.includes(SECRET_NAME), 'имя файла в выводе')
        assert.ok(!/dp-requests\/|contracts\/|file\.bin/.test(text), 'ключ хранилища в выводе')
      }
    })
  })

  describe('verify-sha256', () => {
    it('без --fix ничего не пишет и находит подменённое значение; --fix исправляет там, где объект подтверждён отпечатком', async () => {
      const ok = addFile({ bytes: 'верный хеш' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${sha(ok.buf)}' WHERE id = '${ok.id}'`)
      const wrong = addFile({ bytes: 'хеш заявлен неверно' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'11'.repeat(32)}' WHERE id = '${wrong.id}'`)
      const oldWrong = addFile({ bytes: 'старый файл', etag: null })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'22'.repeat(32)}' WHERE id = '${oldWrong.id}'`)
      const swapped = addFile({ bytes: 'подменён', etag: '"было-иначе"' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${sha('до подмены')}' WHERE id = '${swapped.id}'`)
      const unhashed = addFile({ bytes: 'без хеша' })
      const before = digest()

      const report = await cli(['verify-sha256'])
      assert.equal(report.code, 3, report.all)
      assert.match(report.stdout, /Проверено файлов: 3 из взятых 4;/, 'файл без хеша в проверку не входит')
      assert.match(report.stdout, /Записанный хеш совпал с байтами: 1/)
      assert.match(report.stdout, /Записанный хеш НЕ совпал с байтами: 2 — ID: /)
      assert.ok(report.stdout.includes(wrong.id) && report.stdout.includes(oldWrong.id))
      assert.match(report.stdout, new RegExp(`Объект изменён после загрузки \\(отпечаток не совпал\\), хеш не записан: 1 — ID: ${swapped.id}`))
      assert.match(report.stdout, /Ничего не изменено\. Исправление — verify-sha256 --fix/)
      assert.equal(digest(), before, 'без --fix ничего не записано')

      const fixed = await cli(['verify-sha256', '--fix'])
      assert.equal(fixed.code, 3, 'остались подмена и файл без отпечатка объекта')
      assert.match(fixed.stdout, new RegExp(`Исправлено: 1 — ID: ${wrong.id}`))
      assert.match(fixed.stdout, new RegExp(`Не исправлено \\(нет отпечатка объекта[^)]*\\): 1 — ID: ${oldWrong.id}`))
      assert.equal(row(wrong.id), sha(wrong.buf))
      assert.equal(row(oldWrong.id), '22'.repeat(32), 'без отпечатка объекта подмену от ошибки не отличить — не исправляется')
      assert.equal(row(swapped.id), sha('до подмены'), 'подменённый объект значение не меняет')
      assert.equal(row(ok.id), sha(ok.buf))
      assert.equal(row(unhashed.id), '', 'verify-sha256 хеши не заполняет')
      for (const f of [ok, wrong, oldWrong, swapped]) assert.equal(s3.gets().filter((c) => c.input.Key === f.key).length, 2, 'один GetObject за запуск')
    })

    it('м2: --fix не трогает строки моложе часа (как расчёт): расхождение только в отчёте, код 3', async () => {
      const young = addFile({ ageHours: 0.3, bytes: 'молодая строка' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'44'.repeat(32)}' WHERE id = '${young.id}'`)
      const old = addFile({ ageHours: 3, bytes: 'старая строка' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'55'.repeat(32)}' WHERE id = '${old.id}'`)
      const plain = await cli(['verify-sha256'])
      assert.match(plain.stdout, /Записанный хеш НЕ совпал с байтами: 2 — ID: /, 'без --fix молодая строка в отчёте тоже есть')
      const res = await cli(['verify-sha256', '--fix'])
      assert.equal(res.code, 3, res.all)
      assert.match(res.stdout, new RegExp(`Исправлено: 1 — ID: ${old.id}`))
      assert.match(res.stdout, new RegExp(`Не исправлено \\(строка моложе часа[^)]*\\): 1 — ID: ${young.id}`))
      assert.equal(row(young.id), '44'.repeat(32), 'молодая строка не изменена')
      assert.equal(row(old.id), sha(old.buf))
      db.sql(`UPDATE public.s3_documents SET created_at = now() - interval '2 hours' WHERE id = '${young.id}'`)
      const later = await cli(['verify-sha256', '--fix'])
      assert.equal(later.code, 0, later.all)
      assert.equal(row(young.id), sha(young.buf), 'старше часа — исправляется')
    })

    it('м1: исправление тоже привязано к прочитанной строке: отпечаток сменился после чтения — не исправляется', async () => {
      const f = addFile({ bytes: 'файл для исправления' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'66'.repeat(32)}' WHERE id = '${f.id}'`)
      s3.hooks.afterGet = async () => { s3.hooks.afterGet = null; db.sql(`UPDATE public.s3_documents SET content_etag = '"новый"' WHERE id = '${f.id}'`) }
      const res = await cli(['verify-sha256', '--fix'])
      assert.equal(res.code, 3, res.all)
      assert.match(res.stdout, new RegExp(`Уже изменено параллельным запуском \\(пропущено\\): 1 — ID: ${f.id}`))
      assert.equal(row(f.id), '66'.repeat(32))
    })

    it('всё сошлось — код 0; --limit; пустое хранилище объектов — нет объекта в отчёте', async () => {
      const files = [addFile({ ageHours: 5 }), addFile({ ageHours: 4 }), addFile({ ageHours: 3 })]
      for (const f of files) db.sql(`UPDATE public.s3_documents SET sha256 = '${sha(f.buf)}' WHERE id = '${f.id}'`)
      const res = await cli(['verify-sha256', '--limit', '2'])
      assert.equal(res.code, 0, res.all)
      assert.match(res.stdout, /Проверено файлов: 2 из взятых 2;/)
      assert.equal(s3.gets().length, 2)
      s3.remove(files[0].key)
      const lost = await cli(['verify-sha256'])
      assert.equal(lost.code, 3)
      assert.match(lost.stdout, new RegExp(`Нет объекта в хранилище: 1 — ID: ${files[0].id}`))
    })

    it('барьер записи: без --fix работает (только чтение); с --fix — отказ, код 4, ничего не читается и не пишется', async () => {
      const a = addFile({ bytes: 'файл' })
      db.sql(`UPDATE public.s3_documents SET sha256 = '${'33'.repeat(32)}' WHERE id = '${a.id}'`)
      barrier = true
      const read = await cli(['verify-sha256'])
      assert.equal(read.code, 3, read.all)
      s3.reset()
      const fix = await cli(['verify-sha256', '--fix'])
      assert.equal(fix.code, 4, fix.all)
      assert.match(fix.stderr, /запись закрыта барьером переноса/)
      assert.equal(s3.calls.length, 0)
      assert.equal(row(a.id), '33'.repeat(32))
    })
  })

  describe('такт службы', () => {
    const tick = (over = {}, { readOnly = () => barrier } = {}) => createDocReviewHashTick({
      hashes: createDocReviewHashes({ db: sdb, s3, bucket: BUCKET, isReadOnly: readOnly }), isReadOnly: readOnly,
      log: { info() {}, warn() {} }, options: over,
    })

    async function makeApp({ docReview, deps = {}, withS3 = true } = {}) {
      const instance = buildApp({
        config: {
          host: '127.0.0.1', port: 0,
          supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
          s3: withS3 ? { endpoint: 'http://s3.test', bucket: BUCKET, region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' } : {},
          anthropicApiKey: '', ratesApiKeys: [],
          db: { url: db.url, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0,
          ...(docReview === undefined ? {} : { docReview }),
        },
        deps: { ...defaultDeps, createS3: () => s3, noBidPositions: true, ...deps },
        logger: { level: 'silent' },
      })
      await instance.ready()
      apps.push(instance)
      return instance
    }
    const until = async (check, what, ms = 8000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < ms) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.fail(`не дождались: ${what}`)
    }

    it('без OSP_DOC_REVIEW такта нет: ни декоратора, ни чтения хранилища, ни записи — даже с короткими сроками', async () => {
      const a = addFile()
      for (const docReview of [undefined, { enabled: false }]) {
        const app = await makeApp({ docReview, deps: { docReviewHashes: { firstDelayMs: 10, intervalMs: 20 } } })
        await new Promise((resolve) => setTimeout(resolve, 250))
        assert.equal(app.hasDecorator('docReviewHashes'), false)
        await app.close()
      }
      assert.equal(s3.calls.length, 0)
      assert.equal(row(a.id), '')
    })

    it('флаг есть, но хранилище не настроено — такта нет', async () => {
      const app = await makeApp({ docReview: { enabled: true }, withS3: false })
      assert.equal(app.hasDecorator('docReviewHashes'), false)
    })

    it('с флагом: по таймеру обрабатывает порцию сам; закрытие службы останавливает такт', async () => {
      const files = [addFile({ ageHours: 6 }), addFile({ ageHours: 5 })]
      const app = await makeApp({ docReview: { enabled: true }, deps: { docReviewHashes: { firstDelayMs: 30, intervalMs: 80 } } })
      assert.equal(app.hasDecorator('docReviewHashes'), true)
      await until(() => files.every((f) => row(f.id) === sha(f.buf)), 'хеши записаны тактом')
      await app.close()
      // После закрытия — тишина: новый файл тактом не берётся.
      const late = addFile({ ageHours: 4 })
      s3.reset()
      await new Promise((resolve) => setTimeout(resolve, 200))
      assert.equal(s3.calls.length, 0)
      assert.equal(row(late.id), '')
    })

    it('закрытие службы прерывает идущий расчёт и дожидается его окончания', async () => {
      const a = addFile({ ageHours: 6 })
      let release
      const gate = new Promise((resolve) => { release = resolve })
      let started
      const inGet = new Promise((resolve) => { started = resolve })
      s3.hooks.afterGet = async () => { started(); await gate }
      const app = await makeApp({ docReview: { enabled: true }, deps: { docReviewHashes: { firstDelayMs: 10, intervalMs: 60_000 } } })
      await inGet
      let closed = false
      const closing = app.close().then(() => { closed = true })
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(closed, false, 'закрытие ждёт окончания начатого расчёта')
      assert.equal(s3.gets()[0].signal.aborted, true, 'запрос в хранилище прерван сигналом остановки')
      release()
      await closing
      assert.equal(row(a.id), '', 'прерванный расчёт ничего не записал')
    })

    it('порция — не больше 20 файлов; остальные — в следующий проход', async () => {
      const files = Array.from({ length: 25 }, (_, i) => addFile({ ageHours: 40 - i }))
      const app = await makeApp({ docReview: { enabled: true }, deps: { docReviewHashes: { firstDelayMs: 1e9, intervalMs: 1e9 } } })
      const first = await app.docReviewHashes.runOnce()
      assert.equal(first.processed, 20)
      assert.equal(first.written.length, 20)
      assert.equal(first.stopped, 'limit')
      assert.deepEqual(files.map((f) => row(f.id) !== ''), [...Array(5).fill(false), ...Array(20).fill(true)], 'такт берёт самые новые первыми')
      const second = await app.docReviewHashes.runOnce()
      assert.equal(second.written.length, 5)
      assert.equal(second.stopped, null)
      assert.ok(files.every((f) => row(f.id) === sha(f.buf)))
      const third = await app.docReviewHashes.runOnce()
      assert.equal(third.processed, 0)
    })

    it('порция — не больше 2 ГБ по записанному размеру: третий файл по 900 МБ в проход не берётся; первый берётся всегда', async () => {
      const big = 900 * 1024 * 1024
      // Хранилище называет длину, равную записанной, а отдаёт мало байтов: файл читается (бюджет тратится) и отвергается по размеру.
      const files = [1, 2, 3].map((i) => addFile({ ageHours: 10 - i, size: big }))
      s3.hooks.lieLength = Object.fromEntries(files.map((f) => [f.key, big]))
      const report = await tick({ firstDelayMs: 1e9, intervalMs: 1e9 }).runOnce()
      assert.equal(report.processed, 2)
      assert.equal(report.stopped, 'bytes')
      assert.deepEqual(report.sizeMismatch, [files[2].id, files[1].id], 'прочитаны два самых новых; третий оставлен')
      assert.equal(s3.gets().length, 2)
      const huge = addFile({ ageHours: 1.5, size: 3 * 1024 ** 3 })
      s3.hooks.lieLength[huge.key] = 3 * 1024 ** 3
      s3.reset()
      const lone = await tick({ firstDelayMs: 1e9, intervalMs: 1e9 }).runOnce()
      assert.equal(lone.processed, 1, 'единственный файл больше бюджета всё же берётся — иначе не досчитался бы никогда')
      assert.deepEqual(lone.sizeMismatch, [huge.id])
      assert.equal(lone.stopped, 'bytes')
    })

    it('м4: файлы без записанного размера: бюджет считается по длине ответа; не поместившийся не читается и не пишется, тело закрыто', async () => {
      const older = addFile({ ageHours: 6, bytes: Buffer.alloc(60, 1), size: null })
      const newer = addFile({ ageHours: 5, bytes: Buffer.alloc(60, 2), size: null })
      const report = await tick({ firstDelayMs: 1e9, intervalMs: 1e9, maxBytes: 100 }).runOnce()
      assert.equal(report.stopped, 'bytes')
      assert.deepEqual(report.written, [newer.id], 'первый файл порции берётся всегда')
      assert.equal(row(newer.id), sha(newer.buf))
      assert.equal(row(older.id), '', 'второй (60 + 60 > 100) не записан')
      assert.equal(s3.gets().length, 2, 'о длине второго узнали из ответа')
      assert.equal(s3.bodies.find((b) => b.key === older.key).body.destroyed, true, 'тело закрыто, не прочитано')
      // Команда бюджета не имеет: тот же файл хешируется.
      const res = await cli(['backfill-sha256'])
      assert.equal(res.code, 0, res.all)
      assert.equal(row(older.id), sha(older.buf))
    })

    it('не параллельно сам с собой: два вызова — один проход, один GetObject на файл', async () => {
      const files = [addFile({ ageHours: 6 }), addFile({ ageHours: 5 })]
      const t = tick({ firstDelayMs: 1e9, intervalMs: 1e9 })
      const [a, b] = [t.runOnce(), t.runOnce()]
      assert.equal(a, b, 'второй вызов получил тот же проход')
      await a
      assert.equal(s3.gets().length, 2)
      assert.ok(files.every((f) => row(f.id) === sha(f.buf)))
      const next = t.runOnce()
      assert.notEqual(next, a, 'после окончания — новый проход')
      await next
    })

    it('при барьере записи не пишет и не читает; после снятия — работает', async () => {
      const a = addFile()
      const t = tick({ firstDelayMs: 1e9, intervalMs: 1e9 })
      barrier = true
      assert.deepEqual(await t.runOnce(), { skipped: 'read_only' })
      assert.equal(s3.calls.length, 0)
      assert.equal(row(a.id), '')
      barrier = false
      const report = await t.runOnce()
      assert.deepEqual(report.written, [a.id])
    })

    it('Б2: постоянные отказы откладываются на сутки и порции не занимают; временный сбой чтения — на 6 часов', async () => {
      const lost = addFile({ ageHours: 6, put: false })
      const swapped = addFile({ ageHours: 7, etag: '"было-иначе"' })
      const flaky = addFile({ ageHours: 8 })
      const good = addFile({ ageHours: 9 })
      s3.hooks.failFor = (input) => (input.Key === flaky.key ? Object.assign(new Error('Socket timed out'), { name: 'TimeoutError' }) : null)
      let clock = Date.now()
      const H = 3600_000
      const t = tick({ firstDelayMs: 1e9, intervalMs: 1e9, maxFiles: 2, now: () => clock })
      // maxFiles = 2: два постоянных отказа новее годного файла порцию не заняли — кроме сбоя чтения в неё вошёл и годный файл.
      const first = await t.runOnce()
      assert.deepEqual([first.missing, first.changed, first.written], [[lost.id], [swapped.id], [good.id]])
      assert.deepEqual(first.failed, [{ id: flaky.id, code: 'TimeoutError' }])
      assert.deepEqual(t.quarantined().sort(), [flaky.id, lost.id, swapped.id].sort())
      assert.equal((await t.runOnce()).processed, 0, 'все три отложены')
      clock += 5 * H
      assert.equal((await t.runOnce()).processed, 0, 'через 5 часов никто ещё не возвращается')
      clock += 2 * H
      const afterSeven = await t.runOnce()
      assert.deepEqual(afterSeven.failed.map((f) => f.id), [flaky.id], 'временный сбой — через 6 часов проверяется снова')
      assert.deepEqual([afterSeven.missing, afterSeven.changed], [[], []], 'постоянные отказы — ещё нет')
      clock += 16 * H // 23 часа от начала
      const at23 = await t.runOnce()
      assert.deepEqual([at23.failed.map((f) => f.id), at23.missing, at23.changed], [[flaky.id], [], []])
      clock += 2 * H // 25 часов
      const at25 = await t.runOnce()
      assert.deepEqual([at25.missing, at25.changed, at25.failed], [[lost.id], [swapped.id], []], 'через сутки постоянные отказы проверяются снова')
      assert.equal(row(lost.id) + row(swapped.id) + row(flaky.id), '')
    })

    it('Б2: 150 строк без объекта, одна новая и одна старая годные: новая получает хеш в первом проходе, старая — в разумное число проходов', async () => {
      const oldGood = addFile({ ageHours: 500 })
      const broken = addBroken(150, { fromHours: 50 })
      const newGood = addFile({ ageHours: 2 })
      const t = tick({ firstDelayMs: 1e9, intervalMs: 1e9, maxChecks: 100 })
      const first = await t.runOnce()
      assert.deepEqual(first.written, [newGood.id], 'новая — в первом проходе, хотя перед ней 150 «вечных» отказов')
      assert.equal(first.missing.length, 99, 'проверок за проход — не больше maxChecks')
      assert.equal(first.stopped, 'limit')
      assert.ok(s3.gets().length <= 100)
      let passes = 1
      while (row(oldGood.id) === '' && passes < 4) { passes += 1; await t.runOnce() }
      assert.equal(row(oldGood.id), sha(oldGood.buf), 'старая годная строка получила хеш')
      assert.ok(passes <= 3, `за ${passes} проходов`)
      assert.equal(broken.filter((id) => t.quarantined().includes(id)).length, 150, 'все 150 отложены на сутки')
      // Команда — прежний порядок (старые первыми) и без отложенных.
      const cliRun = await cli(['backfill-sha256', '--limit', '5'])
      assert.equal(cliRun.code, 3, 'отказы остаются в отчёте')
      assert.match(cliRun.stdout, /Нет объекта в хранилище: 150/)
    })

    it('Б1: тело ответа замолкает после заголовков и 10 байт — сторож простоя закрывает поток, проход завершается, следующий runOnce — новый проход', async () => {
      const served = new Map()
      const state = { stallClosed: false }
      const server = http.createServer((req, res) => {
        const key = decodeURIComponent(req.url.split('?')[0]).replace(`/${BUCKET}/`, '')
        const object = served.get(key)
        if (!object) { res.writeHead(404, { 'content-type': 'application/xml' }); res.end('<Error><Code>NoSuchKey</Code></Error>'); return }
        res.writeHead(200, { 'content-length': String(object.size), etag: object.etag })
        if (object.stall) {
          res.on('close', () => { state.stallClosed = true })
          res.write(object.buf.subarray(0, 10)) // и тишина: ни конца, ни остальных байтов
          return
        }
        res.end(object.buf)
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const client = defaultDeps.createS3({ endpoint: `http://127.0.0.1:${server.address().port}`, region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' })
      try {
        const stalled = addFile({ ageHours: 5, bytes: Buffer.alloc(1000, 7), etag: '"stall"', put: false })
        served.set(stalled.key, { buf: stalled.buf, size: 1000, etag: '"stall"', stall: true })
        const good = addFile({ ageHours: 6, put: false })
        served.set(good.key, { buf: good.buf, size: good.buf.length, etag: good.etag })
        const t = createDocReviewHashTick({
          hashes: createDocReviewHashes({ db: sdb, s3: client, bucket: BUCKET, options: { idleMs: 300 } }), isReadOnly: () => false,
          log: { info() {}, warn() {} }, options: { firstDelayMs: 1e9, intervalMs: 1e9 },
        })
        const guard = (promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('проход завис: сторожа простоя нет')), 8000))])
        const p1 = t.runOnce()
        const first = await guard(p1)
        assert.deepEqual(first.failed, [{ id: stalled.id, code: 'IdleTimeout' }])
        assert.deepEqual(first.written, [good.id], 'после зависшего файла проход идёт дальше')
        assert.equal(row(stalled.id), '')
        assert.equal(row(good.id), sha(good.buf))
        const until = Date.now() + 3000
        while (!state.stallClosed && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20))
        assert.equal(state.stallClosed, true, 'соединение с молчащим хранилищем закрыто')
        const p2 = t.runOnce()
        assert.notEqual(p2, p1, 'следующий runOnce — новый проход, а не прежний зависший')
        assert.equal((await guard(p2)).processed, 0, 'зависший файл отложен')
        assert.deepEqual(t.quarantined(), [stalled.id])
      } finally {
        server.closeAllConnections?.()
        server.close()
        client.destroy?.()
      }
    })

    it('Б1: срок прохода и остановка службы действуют и посреди чтения тела: без записи', async () => {
      const slow = addFile({ ageHours: 5, bytes: Buffer.alloc(35, 3) })
      s3.hooks.slowMs = 40 // пять кусков по 7 байт — около 200 мс
      const hashes = createDocReviewHashes({ db: sdb, s3, bucket: BUCKET })
      const late = await hashes.backfill({ deadlineAt: performance.now() + 100 })
      assert.equal(late.stopped, 'deadline')
      assert.deepEqual(late.written, [])
      assert.equal(late.processed, 0, 'недочитанный файл не считается обработанным')
      assert.ok(s3.bodies[0].produced.pieces < 5, 'чтение прекращено по сроку, а не дочитано до конца')
      assert.equal(row(slow.id), '')
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 100)
      const aborted = await hashes.backfill({ signal: controller.signal })
      assert.equal(aborted.stopped, 'aborted')
      assert.equal(row(slow.id), '')
      assert.ok(s3.bodies.at(-1).produced.pieces < 5, 'чтение прекращено по сигналу, а не дочитано до конца')
      assert.ok(s3.bodies.every(({ body }) => body.destroyed), 'тела закрыты')
      s3.hooks.slowMs = null
      assert.deepEqual((await hashes.backfill({})).written, [slow.id], 'без срока — файл хешируется')
    })

    it('ошибка базы не роняет такт: записывается в журнал, следующий проход работает', async () => {
      const warns = []
      const broken = { read: async () => { throw Object.assign(new Error('нет колонки'), { code: '42703' }) }, write: sdb.write }
      const t = createDocReviewHashTick({
        hashes: createDocReviewHashes({ db: broken, s3, bucket: BUCKET }), log: { info() {}, warn: (o, m) => warns.push([o, m]) },
        options: { firstDelayMs: 10, intervalMs: 1e9 },
      })
      const stop = t.start()
      await until(() => warns.length > 0, 'предупреждение в журнале')
      assert.equal(warns[0][0].code, '42703')
      await stop()
    })
  })
})
