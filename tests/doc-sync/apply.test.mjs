// apply заявок (apply.js, ТЗ п. 5.3 шаги 4–6, п. 5.4–5.6): настоящий цикл против фальшивого API и настоящей папки архива.
// Сценарии приёмки раздела 6: одноимённые файлы, замена и удаление файла, докачка, повторное использование по SHA-256,
// неверный SHA-256 (ровно две загрузки), 409, 410, 404, 429 без Retry-After, sha256: null, удаление и восстановление заявки,
// смена объекта, занятые файлы, идемпотентность, контрольные точки.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { TEST_KEY, startFakeApi, sha256, uuid } from './lib/fake-api.mjs'
import { baseConfig, dirsOf, fakeSleep, makeApplyEnv, makeDirs, readAllFiles, storedFile, treeOf } from './lib/helpers.mjs'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { EXIT, runOnce } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'

const FOLDER = 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС'
const UPLOADS = `${FOLDER}/2. Загружаемые документы`
const REVISIONS = `${FOLDER}/9. Редакции`
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`

describe('apply заявки: раскладка и скачивание', () => {
  let api
  let env

  beforeEach(async () => {
    api = await startFakeApi()
    env = await makeApplyEnv(api)
  })
  afterEach(async () => {
    await api.close()
    env.cleanup()
  })

  const at = (rel) => path.join(env.root, ...rel.split('/'))
  const read = (rel) => fs.readFileSync(at(rel), 'utf8')
  const sha = (rel) => sha256(fs.readFileSync(at(rel)))
  const layoutOf = async (requestId) => (await env.buffer.readEntity('request', requestId)).layout
  const card = (folder = FOLDER) => read(`${folder}/0. Карточка заявки.md`)
  const events = (name) => env.log.records.filter((r) => r.event === name)

  it('первая выгрузка: папка заявки, разделы, файлы по разделам, SHA-256 каждого файла = полученным байтам, карточка, переписка, история', async () => {
    const concept = storedFile(api, { n: 1, name: 'Понятийное соглашение.docx', content: 'ПС-ПС-ПС', category: 'doc_check_concept_agreement' })
    const doc = storedFile(api, { n: 2, name: 'ДС № 3.docx', content: 'ДС-ДС-ДС' })
    const shot = storedFile(api, { n: 3, name: 'скриншот.png', content: 'PNG-PNG', category: 'doc_check_chat' })
    const id = api.addRequest({
      n: 1051, files: [concept, doc, shot],
      messages: [{ id: uuid(0x7001), at: '2026-12-11T08:00:00.000Z', author: { id: uuid(0x11), name: 'Юрист ОСП' }, text: 'Замечания во вложении', fileIds: [shot.id] }],
    })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.deepEqual(result.errors, [])
    assert.deepEqual(treeOf(env.root), [
      `${FOLDER}/0. Карточка заявки.md`,
      `${FOLDER}/1. Понятийное соглашение/Понятийное соглашение.docx`,
      `${FOLDER}/2. Загружаемые документы/ДС № 3.docx`,
      `${FOLDER}/3. Обсуждение/Вложения/скриншот.png`,
      `${FOLDER}/3. Обсуждение/Переписка.md`,
      `${FOLDER}/4. История изменений/История изменений.md`,
    ])
    assert.deepEqual(dirsOf(env.root).filter((d) => d.startsWith(`${FOLDER}/`) && d.split('/').length === 4).map((d) => d.split('/')[3]),
      ['1. Понятийное соглашение', '2. Загружаемые документы', '3. Обсуждение', '4. История изменений', '5. Основания и согласования', '6. Проверка ИИ', '9. Редакции'])
    for (const [file, rel] of [[concept, '1. Понятийное соглашение/Понятийное соглашение.docx'], [doc, '2. Загружаемые документы/ДС № 3.docx'], [shot, '3. Обсуждение/Вложения/скриншот.png']]) {
      assert.equal(sha(`${FOLDER}/${rel}`), file.sha256, `SHA-256 ${rel}`)
    }
    const layout = await layoutOf(id)
    assert.equal(layout.folder, FOLDER)
    assert.equal(layout.files[doc.id].state, 'ok')
    assert.equal(layout.files[doc.id].sha256, doc.sha256)
    assert.equal(layout.files[doc.id].path, `${UPLOADS}/ДС № 3.docx`)
    assert.equal(layout.files[doc.id].size, Buffer.byteLength('ДС-ДС-ДС'))
    assert.ok(layout.files[doc.id].mtimeMs > 0)
    assert.match(card(), new RegExp(`\\| ${doc.id} \\| 2\\. Загружаемые документы/ДС № 3\\.docx \\| ${Buffer.byteLength('ДС-ДС-ДС')} Б \\| ${doc.sha256} \\| на портале \\|`))
    assert.match(read(`${FOLDER}/3. Обсуждение/Переписка.md`), /Вложения\/скриншот\.png/)
    assert.match(read(`${FOLDER}/4. История изменений/История изменений.md`), /Заявка создана/)
    assert.ok(events('object_folder_missing').length === 1, 'объекта нет в таблице — предупреждение в журнал')
    assert.ok(!fs.existsSync(path.join(env.root, '.sync', 'parts', `${doc.id}.part`)), '.part убран после переноса')
    assert.deepEqual(fs.readdirSync(path.join(env.root, '.sync', 'checkpoints')), [])
  })

  it('имена папок: объект из таблицы настроек, заявка без объекта и контрагента — «Без объекта» и «Без контрагента»', async () => {
    env.config.objectFolders = { [uuid(0x20)]: '1. Тест' }
    const a = api.addRequest({ n: 1051 })
    const b = api.addRequest({ n: 1052, type: 'dp' })
    api.patchRequest(b, (pkg) => { pkg.request.object = null; pkg.request.counterparty = null })
    await env.cycle()
    assert.ok(fs.existsSync(at('1. Тест/ООО «Тест»/ID 1051 — ДС/0. Карточка заявки.md')))
    assert.ok(fs.existsSync(at('Без объекта/Без контрагента/ID 1052 — ДП/0. Карточка заявки.md')))
    assert.equal(events('object_folder_missing').length, 0)
    assert.equal((await layoutOf(a)).folder, '1. Тест/ООО «Тест»/ID 1051 — ДС')
    assert.equal((await layoutOf(b)).folder, 'Без объекта/Без контрагента/ID 1052 — ДП')
  })

  it('два одноимённых файла: разные ID, оба лежат, ни один не перезаписан, SHA-256 каждого = байтам; имена устойчивы между циклами и перезапусками', async () => {
    const first = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'ПЕРВЫЙ' })
    const second = storedFile(api, { n: 2, id: idN(2), name: 'Договор.docx', content: 'ВТОРОЙ' })
    const id = api.addRequest({ n: 1051, files: [first, second] })
    await env.cycle()
    const plain = `${UPLOADS}/Договор.docx`
    const suffixed = `${UPLOADS}/Договор (ID a1b2c3d2).docx`
    assert.equal(read(plain), 'ПЕРВЫЙ')
    assert.equal(read(suffixed), 'ВТОРОЙ')
    assert.equal(sha(plain), first.sha256)
    assert.equal(sha(suffixed), second.sha256)
    assert.notEqual(first.id, second.id)
    // Следующие циклы и новый процесс ничего не переименовывают.
    api.patchRequest(id, (pkg) => { pkg.request.notes = 'правка' })
    await env.cycle()
    await env.restart()
    api.patchRequest(id, (pkg) => { pkg.request.notes = 'ещё правка' })
    await env.cycle()
    assert.deepEqual(treeOf(env.root).filter((p) => p.startsWith(UPLOADS)), [plain, suffixed].sort())
    assert.equal(api.downloads(first.id) + api.downloads(second.id), 2, 'файлы не качались повторно')
    // Первый файл удалён на портале — второй остаётся под своим именем, а освободившееся простое имя достаётся новому файлу.
    const third = storedFile(api, { n: 3, id: idN(3), name: 'Договор.docx', content: 'ТРЕТИЙ' })
    api.patchRequest(id, (pkg) => { pkg.files = [pkg.files[1], third] })
    await env.cycle()
    assert.equal(read(suffixed), 'ВТОРОЙ', 'прежний сосед не переименован')
    assert.equal(read(plain), 'ТРЕТИЙ', 'новый файл занял освободившееся простое имя')
    assert.equal(read(`${REVISIONS}/Договор (до 14.12.2026).docx`), 'ПЕРВЫЙ', 'удалённый на портале — в 9. Редакции')
  })

  it('замена файла: прежний в «9. Редакции» под именем «<имя> (до <дата>)» с отметкой «удалён на портале», новый — в разделе; повторный цикл ничего не меняет', async () => {
    const old = storedFile(api, { n: 1, id: idN(1), name: 'ДС № 3.docx', content: 'ДО ЗАМЕНЫ' })
    const id = api.addRequest({ n: 1051, files: [old] })
    await env.cycle()
    assert.equal(read(`${UPLOADS}/ДС № 3.docx`), 'ДО ЗАМЕНЫ')
    env.clock.value = new Date('2026-12-15T09:00:00.000Z')
    const fresh = storedFile(api, { n: 2, id: idN(2), name: 'ДС № 3.docx', content: 'ПОСЛЕ ЗАМЕНЫ' })
    api.patchRequest(id, (pkg) => {
      pkg.files = [fresh]
      pkg.history.push({ id: uuid(0x5100), at: '2026-12-15T08:59:00.000Z', actor: { name: 'Юрист ОСП', role: 'lawyer' }, event: 'file_replaced', field: null, old: null, new: null, description: 'Файл заменён' })
    })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(read(`${UPLOADS}/ДС № 3.docx`), 'ПОСЛЕ ЗАМЕНЫ')
    assert.equal(read(`${REVISIONS}/ДС № 3 (до 15.12.2026).docx`), 'ДО ЗАМЕНЫ')
    assert.equal(sha(`${REVISIONS}/ДС № 3 (до 15.12.2026).docx`), old.sha256, 'прежние байты не тронуты')
    const layout = await layoutOf(id)
    assert.equal(layout.files[old.id].goneAt, '2026-12-15T09:00:00.000Z')
    assert.equal(layout.files[old.id].path, `${REVISIONS}/ДС № 3 (до 15.12.2026).docx`)
    assert.equal(layout.files[fresh.id].path, `${UPLOADS}/ДС № 3.docx`)
    assert.match(card(), new RegExp(`\\| ${old.id} \\| 9\\. Редакции/ДС № 3 \\(до 15\\.12\\.2026\\)\\.docx \\| .* \\| удалён на портале 15\\.12\\.2026 \\|`))
    assert.match(card(), new RegExp(`\\| ${fresh.id} \\| 2\\. Загружаемые документы/ДС № 3\\.docx \\| .* \\| на портале \\|`))
    assert.match(read(`${FOLDER}/4. История изменений/История изменений.md`), /Файл заменён/)
    assert.equal(api.downloads(old.id), 1, 'прежний файл с портала заново не запрашивался')
    // Повтор на том же пакете: файлы и карточка не меняются.
    const before = treeOf(env.root).map((rel) => [rel, fs.statSync(at(rel)).mtimeMs])
    api.patchRequest(id, (pkg) => { pkg.request.steps[0].id = uuid(0x4999) })
    env.clock.value = new Date('2026-12-16T09:00:00.000Z')
    await env.cycle()
    assert.deepEqual(treeOf(env.root).map((rel) => [rel, fs.statSync(at(rel)).mtimeMs]), before)
    assert.equal((await layoutOf(id)).files[old.id].goneAt, '2026-12-15T09:00:00.000Z', 'дата ухода не сдвигается')
  })

  it('удаление файла на портале: он остаётся на диске в «9. Редакции», в карточке «удалён на портале <дата>»; локально ничего не удаляется', async () => {
    const keep = storedFile(api, { n: 1, id: idN(1), name: 'Остаётся.pdf', content: 'ОСТАЁТСЯ' })
    const gone = storedFile(api, { n: 2, id: idN(2), name: 'Удалён.pdf', content: 'УДАЛЁН' })
    const id = api.addRequest({ n: 1051, files: [keep, gone] })
    await env.cycle()
    api.patchRequest(id, (pkg) => { pkg.files = [pkg.files[0]] })
    await env.cycle()
    assert.deepEqual(treeOf(env.root).filter((p) => /\.pdf$/.test(p)), [`${UPLOADS}/Остаётся.pdf`, `${REVISIONS}/Удалён (до 14.12.2026).pdf`])
    assert.equal(read(`${REVISIONS}/Удалён (до 14.12.2026).pdf`), 'УДАЛЁН')
    assert.match(card(), /удалён на портале 14\.12\.2026/)
    assert.equal(events('file_gone_from_portal').length, 1)
  })

  it('файл переименован на портале: он переименован локально, байты те же, заново не качается; одноимённый сосед не мешает', async () => {
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Старое имя.docx', content: 'БАЙТЫ' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await env.cycle()
    const before = fs.statSync(at(`${UPLOADS}/Старое имя.docx`))
    api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое имя.docx' })
    await env.cycle()
    assert.equal(fs.existsSync(at(`${UPLOADS}/Старое имя.docx`)), false)
    assert.equal(read(`${UPLOADS}/Новое имя.docx`), 'БАЙТЫ')
    assert.equal(fs.statSync(at(`${UPLOADS}/Новое имя.docx`)).mtimeMs, before.mtimeMs, 'переименование, а не копия')
    assert.equal(api.downloads(file.id), 1)
    const rec = (await layoutOf(id)).files[file.id]
    assert.equal(rec.name, 'Новое имя.docx')
    assert.equal(rec.path, `${UPLOADS}/Новое имя.docx`)
  })

  it('файл изменён сотрудником и переименован на портале: не переименовывается, отметки «изменён на ПК» и «ожидает переноса», правка цела, пакет принят', async () => {
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Старое.docx', content: 'ОРИГИНАЛ' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await env.cycle()
    fs.writeFileSync(at(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
    api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.docx' })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(read(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
    assert.equal(fs.existsSync(at(`${UPLOADS}/Новое.docx`)), false)
    const rec = (await layoutOf(id)).files[file.id]
    assert.equal(rec.modifiedOnPc, true)
    assert.equal(rec.pendingMove, true)
    assert.match(card(), /на портале; изменён на ПК; ожидает переноса/)
  })

  describe('докачка и повторные попытки', () => {
    it('обрыв посреди тела: докачка с места обрыва (If-Range), в папке заявки нет неполных файлов и дублей', async () => {
      const file = storedFile(api, { n: 1, name: 'Большой.bin', content: 'x'.repeat(24) + 'ЖЖЖЖ', chunkSize: 4, delayMs: 5 })
      api.addRequest({ n: 1051, files: [file] })
      api.fault({ match: '/files/', dropAfterBytes: 8 })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Большой.bin`), 'x'.repeat(24) + 'ЖЖЖЖ')
      const calls = api.fileCalls(file.id)
      assert.equal(calls.length, 2)
      assert.match(calls[1].range, /^bytes=\d+-$/)
      assert.ok(calls[1].ifRange)
      assert.deepEqual(treeOf(env.root).filter((p) => p.includes('Большой')), [`${UPLOADS}/Большой.bin`])
    })

    it('обрывы сверх предела: пакет не принят, неполный файл готовым не считается — в папке заявки его нет, .part остался; следующий цикл докачивает', async () => {
      const file = storedFile(api, { n: 1, name: 'Большой.bin', content: 'y'.repeat(60), chunkSize: 4, delayMs: 5 })
      const id = api.addRequest({ n: 1051, files: [file] })
      api.fault({ match: '/files/', dropAfterBytes: 8, times: 10 })
      const failed = await env.cycle()
      assert.notEqual(failed.outcome, 'complete')
      assert.equal(await env.buffer.readEntity('request', id), null, 'пакет не принят')
      assert.equal(treeOf(env.root).filter((p) => p.includes('Большой')).length, 0, 'в папке заявки нет ни готового, ни неполного файла')
      const part = path.join(env.root, '.sync', 'parts', `${file.id}.part`)
      const kept = fs.statSync(part).size
      assert.ok(kept > 0 && kept < 60)
      api.clearFaults()
      api.resetCalls()
      const done = await env.cycle()
      assert.equal(done.outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Большой.bin`), 'y'.repeat(60))
      assert.equal(api.fileCalls(file.id)[0].range, `bytes=${kept}-`, 'докачка с места обрыва')
      assert.equal(fs.existsSync(part), false)
    })

    it('контрольные точки: сбой на втором файле — первый уже разложен и записан в раскладку; следующий цикл его не качает', async () => {
      const first = storedFile(api, { n: 1, id: idN(1), name: 'Первый.docx', content: 'ПЕРВЫЙ' })
      const second = storedFile(api, { n: 2, id: idN(2), name: 'Второй.docx', content: 'ВТОРОЙ-ФАЙЛ-ДЛИННЕЕ', chunkSize: 4, delayMs: 5 })
      const id = api.addRequest({ n: 1051, files: [first, second] })
      api.fault({ match: `/files/${second.id}`, dropAfterBytes: 4, times: 10 })
      const failed = await env.cycle()
      assert.notEqual(failed.outcome, 'complete')
      assert.equal(await env.buffer.readEntity('request', id), null)
      assert.equal(read(`${UPLOADS}/Первый.docx`), 'ПЕРВЫЙ')
      const point = JSON.parse(fs.readFileSync(path.join(env.root, '.sync', 'checkpoints', `request-${id}.json`), 'utf8'))
      assert.equal(point.layout.files[first.id].path, `${UPLOADS}/Первый.docx`)
      assert.equal(point.layout.files[second.id], undefined)
      api.clearFaults()
      await env.restart()
      const done = await env.cycle()
      assert.equal(done.outcome, 'complete')
      assert.equal(api.downloads(first.id), 1, 'первый файл не скачан повторно')
      assert.equal(read(`${UPLOADS}/Второй.docx`), 'ВТОРОЙ-ФАЙЛ-ДЛИННЕЕ')
      assert.deepEqual(fs.readdirSync(path.join(env.root, '.sync', 'checkpoints')), [])
    })

    it('429 без Retry-After (ответ nginx): пауза 10 секунд, затем файл получен; пакет принят', async () => {
      const file = storedFile(api, { n: 1, name: 'Файл.docx', content: 'ТЕЛО' })
      api.addRequest({ n: 1051, files: [file] })
      api.fault({ match: '/files/', status: 429, html: true, times: 1 })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(env.sleep.waits, [10_000])
      assert.equal(read(`${UPLOADS}/Файл.docx`), 'ТЕЛО')
    })
  })

  describe('повторное использование по SHA-256', () => {
    it('файл с известным SHA-256 копируется, а не скачивается: байты те же, запросов к файлу нет; карта строится из буфера после перезапуска', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Копия образца.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      const second = api.addRequest({ n: 1052, files: [b] })
      await env.restart()
      await env.cycle()
      const folder2 = 'ЖК Тестовый/ООО «Тест»/ID 1052 — ДС'
      assert.equal(read(`${folder2}/2. Загружаемые документы/Копия образца.docx`), 'ОДИНАКОВЫЕ БАЙТЫ')
      assert.equal(api.downloads(b.id), 0, 'второй файл не скачивался')
      assert.equal(api.fileCalls(b.id).length, 0)
      assert.equal(api.downloads(a.id), 1)
      const rec = (await layoutOf(second)).files[b.id]
      assert.equal(rec.sha256, a.sha256)
      assert.equal(rec.etag, null, 'ETag есть только у скачанного')
      assert.ok(fs.existsSync(at(`${UPLOADS}/Образец.docx`)), 'источник на месте')
    })

    it('источник изменён сотрудником: перед копированием хеш пересчитывается, источник не используется и помечается «изменён на ПК»; файл скачивается с портала', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      const first = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Образец.docx`), 'сотрудник что-то дописал в этот файл')
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Копия образца.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      const second = api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      assert.equal(api.downloads(b.id), 1, 'изменённый источник не использован — скачано с портала')
      assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Копия образца.docx'), 'ОДИНАКОВЫЕ БАЙТЫ', 'байты с портала, а не правка сотрудника')
      assert.equal(read(`${UPLOADS}/Образец.docx`), 'сотрудник что-то дописал в этот файл', 'правка цела')
      const source = (await layoutOf(first)).files[a.id]
      assert.equal(source.modifiedOnPc, true)
      assert.equal((await layoutOf(second)).files[b.id].state, 'ok')
      assert.ok(events('reuse_source_changed').length === 1)
    })

    it('пометка источника у заявки с прерванным apply: файлы, разложенные им (контрольная точка), не теряются и не скачиваются заново', async () => {
      const UPLOADS_X = 'ЖК Тестовый/ООО «Тест»/ID 1060 — ДС/2. Загружаемые документы'
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'ОБРАЗЕЦ-БАЙТЫ' })
      const x = api.addRequest({ n: 1060, files: [a] })
      await env.cycle()
      // Пакет X пополнился: файл c скачивается и раскладывается, на d обрыв — apply прерван, точка хранит a и c.
      const c = storedFile(api, { n: 3, id: idN(3), name: 'Третий.docx', content: 'ТРЕТИЙ' })
      const d = storedFile(api, { n: 4, id: idN(4), name: 'Четвёртый.docx', content: 'ЧЕТВЁРТЫЙ-ДЛИННЫЙ-ФАЙЛ', chunkSize: 4, delayMs: 5 })
      api.patchRequest(x, (pkg) => { pkg.files.push(c, d) })
      api.fault({ match: `/files/${d.id}`, dropAfterBytes: 4, times: 99 })
      await env.cycle()
      const point = JSON.parse(fs.readFileSync(path.join(env.root, '.sync', 'checkpoints', `request-${x}.json`), 'utf8'))
      assert.ok(point.layout.files[c.id], 'точка знает файл c')
      // Сотрудник правит источник a; новая заявка Y с теми же байтами идёт раньше X и пытается его использовать.
      fs.writeFileSync(at(`${UPLOADS_X}/Образец.docx`), 'правка сотрудника')
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Копия.docx', content: 'ОБРАЗЕЦ-БАЙТЫ' })
      api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      const record = await env.buffer.readEntity('request', x)
      assert.equal(record.layout.files[a.id].modifiedOnPc, true, 'источник помечен')
      assert.equal(record.layout.files[c.id]?.state, 'ok', 'файл прерванного apply не потерян при updateLayout')
      assert.equal(api.downloads(c.id), 1, 'файл c не скачан повторно')
      assert.equal(read(`${UPLOADS_X}/Третий.docx`), 'ТРЕТИЙ')
    })

    it('источник пропал с диска: не используется, файл скачивается; запись источника без пути', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'БАЙТЫ-ОБРАЗЦА' })
      const first = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.rmSync(at(`${UPLOADS}/Образец.docx`))
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Другой.docx', content: 'БАЙТЫ-ОБРАЗЦА' })
      api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      assert.equal(api.downloads(b.id), 1)
      assert.equal((await layoutOf(first)).files[a.id].path, null)
    })
  })

  describe('проверка SHA-256', () => {
    it('неверный заявленный SHA-256: ровно две загрузки за всё время (через несколько циклов и перезапуск), байты сохранены с отметкой и фактическим хешем', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      assert.equal(Buffer.byteLength('ФАКТИЧЕСКИЕ'), Buffer.byteLength('ЗАЯВЛЕННЫЕЕ'))
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete', 'пакет принят')
      assert.equal(api.downloads(file.id), 2)
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ФАКТИЧЕСКИЕ')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.state, 'hash-mismatch')
      assert.equal(rec.sha256, sha256('ФАКТИЧЕСКИЕ'))
      assert.equal(rec.declared, sha256('ЗАЯВЛЕННЫЕЕ'))
      assert.match(card(), new RegExp(`отпечаток не совпал с заявленным \\(заявлен ${sha256('ЗАЯВЛЕННЫЕЕ')}, получен ${sha256('ФАКТИЧЕСКИЕ')}\\)`))
      for (let n = 0; n < 3; n++) {
        api.patchRequest(id, (pkg) => { pkg.request.notes = `правка ${n}` })
        if (n === 1) await env.restart()
        await env.cycle()
      }
      assert.equal(api.downloads(file.id), 2, 'ровно две загрузки за все циклы')
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ФАКТИЧЕСКИЕ')
    })

    it('конечное состояние снимается сменой sha256 в пакете или ETag объекта; исправленный на сервере отпечаток, равный байтам, возвращает файлу «на портале» без новой загрузки', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      assert.equal(api.downloads(file.id), 2)
      // Сменился ETag объекта (содержимое прежнее): HEAD сообщает об этом, файл скачивается заново — ещё две загрузки.
      api.setFile(file.id, { content: 'ФАКТИЧЕСКИЕ', etag: '"new-etag"' })
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'после смены ETag' })
      await env.cycle()
      assert.equal(api.downloads(file.id), 4)
      assert.ok(api.fileCalls(file.id, 'HEAD').length >= 1)
      assert.equal((await layoutOf(id)).files[file.id].etag, '"new-etag"')
      // Сервер исправил отпечаток (--fix): заявленный стал равен нашим байтам.
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('ФАКТИЧЕСКИЕ') })
      await env.cycle()
      assert.equal(api.downloads(file.id), 4, 'без новой загрузки')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.state, 'ok')
      assert.match(card(), /\| на портале \|/)
      // Заявленный отпечаток, не равный байтам, появился у файла «ок»: ОДНА повторная загрузка (ТЗ, п. 5.4), затем конечное состояние.
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('ТРЕТИЙ-ВАРИАНТ') })
      await env.cycle()
      assert.equal(api.downloads(file.id), 5, 'одна повторная загрузка')
      assert.equal((await layoutOf(id)).files[file.id].state, 'hash-mismatch')
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'ещё одна правка' })
      await env.cycle()
      assert.equal(api.downloads(file.id), 5, 'дальше загрузок нет: конечное состояние')
    })

    it('sha256: null — хеш считается по байтам и запоминается в буфере; позже портал присылает хеш: совпал — запоминается, не совпал — «отпечаток не совпал», загрузки нет', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Старый файл.doc', content: 'БЕЗ-ХЕША' })
      const id = api.addRequest({ n: 1051, files: [file] })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = null })
      await env.cycle()
      let rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.state, 'ok')
      assert.equal(rec.sha256, sha256('БЕЗ-ХЕША'))
      assert.equal(rec.declared, null)
      assert.match(card(), new RegExp(`\\| ${sha256('БЕЗ-ХЕША')} \\| на портале \\|`))
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('БЕЗ-ХЕША') })
      await env.cycle()
      rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.declared, sha256('БЕЗ-ХЕША'))
      assert.equal(rec.state, 'ok')
      assert.equal(api.downloads(file.id), 1)
    })
  })

  describe('409, 410, 404: пакет принимается', () => {
    it('409 — «изменён в хранилище» и 410 — «нет в хранилище»: пакет принят (ETag индекса сохранён), файла нет, отметки в карточке; 409 повторяется сразу, 410 — раз в сутки', async () => {
      const changed = storedFile(api, { n: 1, id: idN(1), name: 'Изменён.docx', content: 'A' })
      const missing = storedFile(api, { n: 2, id: idN(2), name: 'Нет объекта.docx', content: 'B' })
      const ok = storedFile(api, { n: 3, id: idN(3), name: 'Обычный.docx', content: 'C' })
      api.setFileStatus(changed.id, 409)
      api.setFileStatus(missing.id, 410)
      const id = api.addRequest({ n: 1051, files: [changed, missing, ok] })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete', 'пакет принят вопреки 409 и 410')
      assert.equal(result.indexSaved, true)
      assert.deepEqual(result.errors, [])
      assert.deepEqual(treeOf(env.root).filter((p) => p.startsWith(UPLOADS)), [`${UPLOADS}/Обычный.docx`])
      let layout = await layoutOf(id)
      assert.equal(layout.files[changed.id].state, 'changed-in-storage')
      assert.equal(layout.files[changed.id].path, null)
      assert.equal(layout.files[missing.id].state, 'missing-in-storage')
      assert.equal(layout.files[changed.id].nextTryAt, '2026-12-14T10:00:00.000Z', '409: повторить в следующем цикле')
      assert.equal(layout.files[missing.id].nextTryAt, '2026-12-15T10:00:00.000Z', '410: повторить через сутки')
      assert.match(card(), new RegExp(`\\| ${changed.id} \\| Изменён\\.docx \\| 1 Б \\| ${changed.sha256} \\| изменён в хранилище \\|`))
      assert.match(card(), new RegExp(`\\| ${missing.id} \\| Нет объекта\\.docx \\| 1 Б \\| ${missing.sha256} \\| нет в хранилище \\|`))
      // Следующий apply (пакет изменился): 409 запрашивается снова и получен, 410 ещё рано.
      api.setFileStatus(changed.id, null)
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'новая правка' })
      env.clock.value = new Date('2026-12-14T11:00:00.000Z')
      await env.cycle()
      layout = await layoutOf(id)
      assert.equal(layout.files[changed.id].state, 'ok')
      assert.equal(read(`${UPLOADS}/Изменён.docx`), 'A')
      assert.equal(api.fileCalls(missing.id).length, 1, '410 сутки не повторяется')
      api.setFileStatus(missing.id, null)
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'ещё правка' })
      env.clock.value = new Date('2026-12-15T10:00:01.000Z')
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Нет объекта.docx`), 'B', 'через сутки файл получен')
    })

    it('404 на файл из пакета: отметка «не найден», пакет принят, в записи — признак «перечитать пакет»', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Был.docx', content: 'А' })
      const id = api.addRequest({ n: 1051, files: [file] })
      api.setFileStatus(file.id, 404)
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal((await layoutOf(id)).files[file.id].state, 'not-found')
      assert.equal((await env.buffer.readEntity('request', id)).marks.refetchPackage, true)
      assert.match(card(), /не найден на портале \(404\)/)
      api.setFileStatus(file.id, null)
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'после 404' })
      await env.cycle()
      assert.equal(api.fileCalls(file.id).length, 1, '404 повторяется не чаще раза в сутки')
      env.clock.value = new Date('2026-12-15T10:00:01.000Z')
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'через сутки' })
      await env.cycle()
      assert.equal((await env.buffer.readEntity('request', id)).marks.refetchPackage, false)
      assert.equal(read(`${UPLOADS}/Был.docx`), 'А')
    })

    it('файл, у которого 409 был, а потом он удалён на портале: уходит в «9. Редакции» без байтов, карточка показывает обе отметки', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Изменён.docx', content: 'А' })
      const id = api.addRequest({ n: 1051, files: [file] })
      api.setFileStatus(file.id, 409)
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.files = [] })
      await env.cycle()
      assert.match(card(), /удалён на портале 14\.12\.2026; изменён в хранилище/)
      assert.equal(treeOf(env.root).filter((p) => p.includes('Изменён')).length, 0)
    })
  })

  describe('удаление, архивирование и исчезновение заявки', () => {
    it('deletedAt: папка и файлы остаются, в карточке «Удалена на портале <дата>»; восстановление снимает отметку', async () => {
      const file = storedFile(api, { n: 1, name: 'Файл.docx', content: 'ТЕЛО' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      const before = treeOf(env.root).filter((p) => !p.endsWith('.md'))
      api.patchRequest(id, (pkg) => { pkg.request.deletedAt = '2026-12-12T08:00:00.000Z' })
      await env.cycle()
      assert.ok(card().includes('- **Удалена на портале 12.12.2026**'))
      assert.deepEqual(treeOf(env.root).filter((p) => !p.endsWith('.md')), before, 'файлы и папка на месте')
      api.patchRequest(id, (pkg) => { pkg.request.deletedAt = null })
      await env.cycle()
      assert.ok(!card().includes('Удалена на портале'), 'отметка снята')
      assert.equal(read(`${UPLOADS}/Файл.docx`), 'ТЕЛО')
    })

    it('ID исчез из индекса: ничего не удалено, в карточке «Нет на портале с <дата>»; вернулся — отметка снимается', async () => {
      const file = storedFile(api, { n: 1, name: 'Файл.docx', content: 'ТЕЛО' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      const saved = structuredClone(api.state.requests.get(id))
      const before = treeOf(env.root).filter((p) => !p.endsWith('.md'))
      api.removeRequest(id)
      env.clock.value = new Date('2026-12-20T10:00:00.000Z')
      const missing = await env.cycle()
      assert.equal(missing.counts.missing, 1)
      assert.ok(card().includes('- **Нет на портале с 20.12.2026**'))
      assert.deepEqual(treeOf(env.root).filter((p) => !p.endsWith('.md')), before)
      api.state.requests.set(id, saved)
      await env.cycle()
      assert.ok(!card().includes('Нет на портале'))
      assert.equal(api.downloads(file.id), 1, 'файл не качался заново')
    })

    it('архивная заявка: в карточке «В архиве с <дата>»', async () => {
      api.addRequest({ n: 1051, archivedAt: '2026-12-13T08:00:00.000Z' })
      await env.cycle()
      assert.ok(card().includes('- **В архиве с 13.12.2026**'))
    })
  })

  describe('смена объекта: перенос по файлам', () => {
    it('объект сменился: файлы переносятся по одному (переименованием, а не копией), карточка переезжает, опустевшая прежняя папка удаляется', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Два.docx', content: 'ДВА' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      await env.cycle()
      const mtime = fs.statSync(at(`${UPLOADS}/Один.docx`)).mtimeMs
      api.patchRequest(id, (pkg) => { pkg.request.object = { id: uuid(0x99), name: 'ЖК Новый', code: 'NW' } })
      await env.cycle()
      const moved = 'ЖК Новый/ООО «Тест»/ID 1051 — ДС'
      assert.equal(read(`${moved}/2. Загружаемые документы/Один.docx`), 'ОДИН')
      assert.equal(read(`${moved}/2. Загружаемые документы/Два.docx`), 'ДВА')
      assert.equal(fs.statSync(at(`${moved}/2. Загружаемые документы/Один.docx`)).mtimeMs, mtime)
      assert.ok(fs.existsSync(at(`${moved}/0. Карточка заявки.md`)))
      assert.match(card(moved), /\| Объект \| ЖК Новый \(код NW\) \|/)
      assert.deepEqual(dirsOf(env.root).filter((d) => d.startsWith('ЖК Тестовый')), [], 'прежняя папка удалена, когда опустела')
      assert.equal((await layoutOf(id)).folder, moved)
      assert.deepEqual((await layoutOf(id)).oldFolders, [])
      assert.equal(api.downloads(a.id) + api.downloads(b.id), 2)
    })

    it('занятый файл (EBUSY) остаётся на прежнем месте с отметкой «ожидает переноса», остальные переносятся, пакет принят; после освобождения файл переносится, прежняя папка удаляется', async () => {
      env.cleanup()
      let busy = true
      const real = fs.promises
      const fsp = { ...real, rename: async (from, to) => {
        if (busy && String(from).endsWith('Занят.docx')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return real.rename(from, to)
      } }
      env = await makeApplyEnv(api, { fsp })
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Занят.docx', content: 'ОТКРЫТ В WORD' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Свободен.docx', content: 'СВОБОДЕН' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.object = { id: uuid(0x99), name: 'ЖК Новый', code: 'NW' } })
      const moved = 'ЖК Новый/ООО «Тест»/ID 1051 — ДС'
      const second = await env.cycle()
      assert.equal(second.outcome, 'complete', 'пакет принят, ETag сохранён')
      assert.equal(read(`${UPLOADS}/Занят.docx`), 'ОТКРЫТ В WORD', 'занятый остался на месте')
      assert.equal(read(`${moved}/2. Загружаемые документы/Свободен.docx`), 'СВОБОДЕН')
      let layout = await layoutOf(id)
      assert.equal(layout.files[a.id].pendingMove, true)
      assert.equal(layout.files[a.id].path, `${UPLOADS}/Занят.docx`)
      assert.deepEqual(layout.oldFolders, [FOLDER])
      assert.match(card(moved), /на портале; ожидает переноса/)
      // Файл закрыли: следующий apply его переносит и снимает отметку.
      busy = false
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'после закрытия' })
      await env.cycle()
      assert.equal(read(`${moved}/2. Загружаемые документы/Занят.docx`), 'ОТКРЫТ В WORD')
      layout = await layoutOf(id)
      assert.equal(layout.files[a.id].pendingMove, undefined)
      assert.deepEqual(layout.oldFolders, [])
      assert.deepEqual(dirsOf(env.root).filter((d) => d.startsWith('ЖК Тестовый')), [])
    })

    it('в прежней папке лежит файл сотрудника: папка заявки переезжает целиком — заметка перенесена, цела, не перезаписана; прежняя папка удалена', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.writeFileSync(at(`${FOLDER}/Мои заметки.txt`), 'заметки юриста')
      fs.mkdirSync(at(`${FOLDER}/Мои материалы`))
      fs.writeFileSync(at(`${FOLDER}/Мои материалы/Расчёт.xlsx`), 'расчёт')
      fs.mkdirSync(at(`${FOLDER}/Пустая папка сотрудника`))
      api.patchRequest(id, (pkg) => { pkg.request.counterparty = { id: uuid(0x55), name: 'ООО «Другой»', inn: '7700000001' } })
      await env.cycle()
      const moved = 'ЖК Тестовый/ООО «Другой»/ID 1051 — ДС'
      assert.equal(read(`${moved}/Мои заметки.txt`), 'заметки юриста')
      assert.equal(read(`${moved}/Мои материалы/Расчёт.xlsx`), 'расчёт')
      assert.ok(fs.existsSync(at(`${moved}/Пустая папка сотрудника`)), 'пустая папка сотрудника тоже переехала')
      assert.equal(read(`${moved}/2. Загружаемые документы/Один.docx`), 'ОДИН')
      assert.deepEqual(dirsOf(env.root).filter((d) => d.startsWith('ЖК Тестовый/ООО «Тест»')), [], 'прежняя папка удалена, когда опустела')
      assert.deepEqual((await layoutOf(id)).oldFolders, [])
    })

    it('в новой папке уже есть файл с таким же именем: переносимый файл получает приписку, ничего не перезаписано', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.writeFileSync(at(`${FOLDER}/Заметка.txt`), 'из прежней')
      const moved = 'ЖК Тестовый/ООО «Другой»/ID 1051 — ДС'
      fs.mkdirSync(at(moved), { recursive: true })
      fs.writeFileSync(at(`${moved}/Заметка.txt`), 'уже здесь')
      api.patchRequest(id, (pkg) => { pkg.request.counterparty = { id: uuid(0x55), name: 'ООО «Другой»', inn: '7700000001' } })
      await env.cycle()
      assert.equal(read(`${moved}/Заметка.txt`), 'уже здесь')
      assert.equal(read(`${moved}/Заметка (из прежней папки).txt`), 'из прежней')
    })
  })

  it('восстановление буфера: на ожидаемом месте лежит файл с тем же именем и другим содержимым — он считается правкой сотрудника, не перезаписывается, оригинал рядом', async () => {
    fs.mkdirSync(at(UPLOADS), { recursive: true })
    fs.writeFileSync(at(`${UPLOADS}/Договор.docx`), 'файл сотрудника')
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'С ПОРТАЛА' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await env.cycle()
    assert.equal(read(`${UPLOADS}/Договор.docx`), 'файл сотрудника')
    assert.equal(read(`${UPLOADS}/Договор (с портала 14.12.2026).docx`), 'С ПОРТАЛА')
    const rec = (await layoutOf(id)).files[file.id]
    assert.equal(rec.modifiedOnPc, true)
    assert.match(card(), /на портале; изменён на ПК/)
  })

  it('заявка уже принята: новый файл портала с именем, под которым лежит чужой файл, получает приписку с ID, чужой файл не затронут', async () => {
    const first = storedFile(api, { n: 1, id: idN(1), name: 'Первый.docx', content: 'ПЕРВЫЙ' })
    const id = api.addRequest({ n: 1051, files: [first] })
    await env.cycle()
    fs.writeFileSync(at(`${UPLOADS}/Договор.docx`), 'файл сотрудника')
    const file = storedFile(api, { n: 2, id: idN(2), name: 'Договор.docx', content: 'С ПОРТАЛА' })
    api.patchRequest(id, (pkg) => { pkg.files.push(file) })
    await env.cycle()
    assert.equal(read(`${UPLOADS}/Договор.docx`), 'файл сотрудника')
    assert.equal(read(`${UPLOADS}/Договор (ID a1b2c3d2).docx`), 'С ПОРТАЛА')
  })

  it('apply идемпотентен: изменение, которое ни в карточке, ни в файлах не видно, не переписывает ни один файл (время изменения прежнее) и ничего не качает', async () => {
    const file = storedFile(api, { n: 1, name: 'Файл.docx', content: 'ТЕЛО' })
    const id = api.addRequest({ n: 1051, files: [file], messages: [{ id: uuid(0x7002), at: '2026-12-11T08:00:00.000Z', author: { id: uuid(1), name: 'Юрист' }, text: 'Привет', fileIds: [] }] })
    await env.cycle()
    const snapshot = () => treeOf(env.root).map((rel) => { const s = fs.statSync(at(rel)); return [rel, s.mtimeMs, s.ino] })
    const before = snapshot()
    api.resetCalls()
    api.patchRequest(id, (pkg) => { pkg.request.steps[0].id = uuid(0x4888) })
    const result = await env.cycle()
    assert.equal(result.counts.accepted, 1, 'пакет изменился и принят')
    assert.deepEqual(snapshot(), before)
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0)
  })

  it('детерминированность: два независимых прогона на пустых архивах дают карточку, переписку и историю байт в байт', async () => {
    const shot = storedFile(api, { n: 3, id: idN(3), name: 'скриншот.png', content: 'PNG', category: 'doc_check_chat' })
    const doc = storedFile(api, { n: 2, id: idN(2), name: 'Файл.docx', content: 'ТЕЛО' })
    const same = storedFile(api, { n: 4, id: idN(4), name: 'Файл.docx', content: 'ДРУГОЕ' })
    api.addRequest({
      n: 1051, files: [doc, same, shot], deletedAt: '2026-12-12T08:00:00.000Z',
      messages: [{ id: uuid(0x7001), at: '2026-12-11T08:00:00.000Z', author: { id: uuid(0x11), name: 'Юрист ОСП' }, text: 'Строка 1\nСтрока 2', fileIds: [shot.id] }],
    })
    await env.cycle()
    const other = await makeApplyEnv(api)
    try {
      other.clock.value = new Date('2027-01-05T05:00:00.000Z')
      await other.cycle()
      for (const rel of ['0. Карточка заявки.md', '3. Обсуждение/Переписка.md', '4. История изменений/История изменений.md']) {
        assert.equal(fs.readFileSync(other.path(...FOLDER.split('/'), ...rel.split('/'))).toString('hex'), fs.readFileSync(at(`${FOLDER}/${rel}`)).toString('hex'), rel)
      }
      assert.deepEqual(treeOf(other.root), treeOf(env.root))
    } finally {
      other.cleanup()
    }
  })

  it('runner без apply и makeApply раскладывает заявки сам; makeApply: null отключает раскладку (ядро без этапа 6)', async () => {
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Файл.docx', content: 'ТЕЛО' })
    api.addRequest({ n: 1051, files: [file] })
    const dirs = makeDirs()
    try {
      const base = { config: baseConfig({ apiBase: api.baseUrl, root: dirs.root }), paths: resolvePaths({ dataDir: dirs.dataDir }), secret: createMemorySecretStore(TEST_KEY), sleep: fakeSleep(), apiOptions: { maxPerMinute: null } }
      const bare = await runOnce({ ...base, makeApply: null })
      assert.equal(bare.exitCode, EXIT.OK)
      assert.deepEqual(treeOf(dirs.root), [], 'без раскладки в архиве только .sync')
      fs.rmSync(path.join(dirs.root, '.sync'), { recursive: true })
      const full = await runOnce(base)
      assert.equal(full.exitCode, EXIT.OK)
      assert.equal(fs.readFileSync(path.join(dirs.root, ...UPLOADS.split('/'), 'Файл.docx'), 'utf8'), 'ТЕЛО')
    } finally {
      dirs.cleanup()
    }
  })

  it('не больше config.downloads одновременных скачиваний', async () => {
    env.cleanup()
    env = await makeApplyEnv(api, { downloads: 2 })
    const files = Array.from({ length: 8 }, (_, i) => storedFile(api, { n: i + 1, name: `Файл ${i + 1}.bin`, content: String(i).repeat(40), chunkSize: 4, delayMs: 6 }))
    api.addRequest({ n: 1051, files })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.ok(api.maxActiveFiles() <= 2, `одновременно ${api.maxActiveFiles()}`)
    assert.ok(api.maxActiveFiles() === 2, 'параллельность используется')
    assert.equal(treeOf(env.root).filter((p) => p.endsWith('.bin')).length, 8)
  })

  it('записи реестра на этом этапе не раскладываются: их файлы не запрашиваются (раздел «5. Основания и согласования» — этап 6б)', async () => {
    const f = storedFile(api, { n: 1, id: idN(1), name: 'Приложение.pdf', content: 'ПРИЛОЖЕНИЕ' })
    const contract = api.addContract({ n: 2168, files: [f] })
    api.addRequest({ n: 1051, contractId: contract })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(api.fileCalls(f.id).length, 0)
    assert.match(card(), /## Запись реестра/)
    assert.match(card(), /ДС № 2168 от 10\.12\.2026 \(ID 2168\): https:\/\/tender\.su10\.ru\/contracts\/registry\?id=2168/)
  })

  it('запись реестра изменилась, заявка нет: карточка заявки обновляется сразу (номер и дата записи), файлы не качаются', async () => {
    const contract = api.addContract({ n: 2168 })
    const request = api.addRequest({ n: 1051, contractId: contract })
    api.patchContract(contract, (pkg) => { pkg.contract.requestId = request })
    await env.cycle()
    assert.match(card(), /ДС № 2168 от 10\.12\.2026 \(ID 2168\)/)
    api.patchContract(contract, (pkg) => { pkg.contract.number = '3-А'; pkg.contract.date = '2026-12-18' })
    const result = await env.cycle()
    assert.equal(result.counts.changed, 1, 'изменилась только запись реестра')
    assert.match(card(), /ДС № 3-А от 18\.12\.2026 \(ID 2168\)/)
  })

  it('в журнале и во всех файлах архива и .sync нет ключа; в журнале нет имён файлов и содержимого', async () => {
    const file = storedFile(api, { n: 1, name: 'Секретное имя.docx', content: 'СЕКРЕТНОЕ СОДЕРЖИМОЕ' })
    const lost = storedFile(api, { n: 2, id: idN(2), name: 'Недоступный.docx', content: 'X' })
    api.setFileStatus(lost.id, 409)
    api.addRequest({ n: 1051, files: [file, lost] })
    await env.cycle()
    const logged = JSON.stringify(env.log.records)
    assert.ok(!logged.includes('Секретное имя') && !logged.includes('СЕКРЕТНОЕ'))
    assert.ok(!logged.includes('osp_FakeKey'))
    const files = readAllFiles(env.root)
    assert.ok(files.some((f) => f.file.includes(`${path.sep}.sync${path.sep}entities${path.sep}`)), 'буфер просмотрен')
    assert.ok(files.length > 5)
    for (const { file: name, text } of files) assert.ok(!text.includes(TEST_KEY) && !text.includes('osp_FakeKey'), `ключ в файле ${name}`)
  })
})
