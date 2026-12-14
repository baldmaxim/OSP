// Шаг 0 (reconcile.js, ТЗ, п. 5.3 и раздел 6): идёт до запроса индекса и не зависит от 304. Занятые файлы, правки сотрудников,
// повторы 409/410/404/5xx, смена objectFolders, указатель .sync/pending.json, осиротевшие .part, восстановление буфера.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startFakeApi, sha256, uuid } from './lib/fake-api.mjs'
import { makeApplyEnv, storedFile, treeOf } from './lib/helpers.mjs'

const FOLDER = 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС'
const UPLOADS = `${FOLDER}/2. Загружаемые документы`
const REVISIONS = `${FOLDER}/9. Редакции`
const MOVED = 'ЖК Новый/ООО «Тест»/ID 1051 — ДС'
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`
const NEW_OBJECT = { id: uuid(0x99), name: 'ЖК Новый', code: 'NW' }
const DAY = 24 * 3600 * 1000

describe('шаг 0: сведение к желаемому состоянию', () => {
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
  const layoutOf = async (id) => (await env.buffer.readEntity('request', id)).layout
  const card = (folder = FOLDER) => read(`${folder}/0. Карточка заявки.md`)
  const pendingFile = () => path.join(env.root, '.sync', 'pending.json')
  const pointer = () => JSON.parse(fs.readFileSync(pendingFile(), 'utf8'))
  const events = (name) => env.log.records.filter((r) => r.event === name)
  const withFsp = async (patch, opts = {}) => {
    env.cleanup()
    env = await makeApplyEnv(api, { ...opts, fsp: patch(fs.promises) })
  }
  const advance = (ms) => { env.clock.value = new Date(env.clock.value.getTime() + ms) }

  it('файл открыт в Word, на портале он удалён: пакет принят, ETag сохранён; следующий цикл — 304, но шаг 0 после закрытия переносит файл в «9. Редакции»', async () => {
    let busy = false
    await withFsp((real) => ({
      ...real,
      rename: async (from, to) => {
        if (busy && String(from).endsWith('Открыт.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
        return real.rename(from, to)
      },
    }))
    const open = storedFile(api, { n: 1, id: idN(1), name: 'Открыт.docx', content: 'ОТКРЫТ В WORD' })
    const keep = storedFile(api, { n: 2, id: idN(2), name: 'Остаётся.docx', content: 'ОСТАЁТСЯ' })
    const id = api.addRequest({ n: 1051, files: [open, keep] })
    await env.cycle()
    busy = true
    api.patchRequest(id, (pkg) => { pkg.files = [pkg.files[1]] })
    const second = await env.cycle()
    assert.equal(second.outcome, 'complete', 'пакет принят')
    assert.equal(second.indexSaved, true, 'ETag сохранён')
    assert.equal(read(`${UPLOADS}/Открыт.docx`), 'ОТКРЫТ В WORD')
    assert.equal((await layoutOf(id)).files[open.id].pendingMove, true)
    assert.match(card(), /удалён на портале 14\.12\.2026; ожидает переноса/)
    assert.deepEqual(pointer().entities.map((e) => [e.id, e.items.map((i) => [i.fileId, i.reason])]), [[id, [[open.id, 'move']]]])
    assert.ok(pointer().entities[0].since, 'указатель помнит, с какого времени')
    // Повторный запрос индекса — 304; файл ещё открыт: шаг 0 пробует и не может.
    const third = await env.cycle()
    assert.equal(third.outcome, 'not_modified')
    assert.equal(read(`${UPLOADS}/Открыт.docx`), 'ОТКРЫТ В WORD')
    // Файл закрыли: индекс по-прежнему 304, но шаг 0 уже перенёс.
    busy = false
    const fourth = await env.cycle()
    assert.equal(fourth.outcome, 'not_modified')
    assert.equal(read(`${REVISIONS}/Открыт (до 14.12.2026).docx`), 'ОТКРЫТ В WORD')
    assert.ok(!fs.existsSync(at(`${UPLOADS}/Открыт.docx`)))
    assert.equal((await layoutOf(id)).files[open.id].pendingMove, undefined)
    assert.match(card(), /удалён на портале 14\.12\.2026 \|/)
    assert.deepEqual(pointer().entities, [], 'указатель пуст')
  })

  it('сотрудник изменил и сохранил скачанный файл: в ближайшем цикле (шаг 0, при 304) файл не перезаписан, рядом оригинал «(с портала …)», в карточке «изменён на ПК»', async () => {
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'ОРИГИНАЛ С ПОРТАЛА' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await env.cycle()
    fs.writeFileSync(at(`${UPLOADS}/Договор.docx`), 'ПРАВКА ЮРИСТА, ДЛИННЕЕ ОРИГИНАЛА')
    const result = await env.cycle()
    assert.equal(result.outcome, 'not_modified')
    assert.equal(read(`${UPLOADS}/Договор.docx`), 'ПРАВКА ЮРИСТА, ДЛИННЕЕ ОРИГИНАЛА')
    assert.equal(read(`${UPLOADS}/Договор (с портала 14.12.2026).docx`), 'ОРИГИНАЛ С ПОРТАЛА')
    assert.match(card(), /Договор\.docx \| .* \| на портале; изменён на ПК \|/)
    const rec = (await layoutOf(id)).files[file.id]
    assert.equal(rec.modifiedOnPc, true)
    assert.equal(rec.originalPath, `${UPLOADS}/Договор (с портала 14.12.2026).docx`)
    assert.equal(events('file_deleted_locally').length, 0)
    // Дальше ничего не меняется: ни новых оригиналов, ни перезаписей, ни загрузок.
    const snapshot = () => treeOf(env.root).map((rel) => [rel, fs.statSync(at(rel)).mtimeMs])
    const before = snapshot()
    const calls = api.calls.length
    await env.cycle()
    await env.cycle()
    assert.deepEqual(snapshot(), before)
    assert.equal(api.downloads(file.id), 2, 'оригинал скачан один раз')
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 2)
    assert.ok(api.calls.length >= calls)
    // Изменённый файл не служит источником копии: новая заявка с теми же байтами скачивает файл с портала.
    const copy = storedFile(api, { n: 2, id: idN(2), name: 'Копия.docx', content: 'ОРИГИНАЛ С ПОРТАЛА' })
    api.addRequest({ n: 1052, files: [copy] })
    await env.cycle()
    assert.equal(api.downloads(copy.id), 1, 'изменённый на ПК файл не служит источником копии: файл скачан с портала')
    assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Копия.docx'), 'ОРИГИНАЛ С ПОРТАЛА')
  })

  it('правку откатили до оригинала — файл снова «на портале»; удалили с диска — шаг 0 восстанавливает и пишет в журнал', async () => {
    const file = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'ОРИГИНАЛ С ПОРТАЛА' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await env.cycle()
    fs.writeFileSync(at(`${UPLOADS}/Договор.docx`), 'ПРАВКА ЮРИСТА')
    await env.cycle()
    assert.equal((await layoutOf(id)).files[file.id].modifiedOnPc, true)
    fs.writeFileSync(at(`${UPLOADS}/Договор.docx`), 'ОРИГИНАЛ С ПОРТАЛА')
    await env.cycle()
    assert.equal((await layoutOf(id)).files[file.id].modifiedOnPc, undefined)
    assert.match(card(), /Договор\.docx \| .* \| на портале \|/)
    // Сотрудник удалил файл: восстановление и запись в журнал.
    fs.rmSync(at(`${UPLOADS}/Договор.docx`))
    const result = await env.cycle()
    assert.equal(result.outcome, 'not_modified')
    assert.equal(read(`${UPLOADS}/Договор.docx`), 'ОРИГИНАЛ С ПОРТАЛА')
    assert.equal(events('file_deleted_locally').length, 1)
    assert.equal((await layoutOf(id)).files[file.id].state, 'ok')
  })

  it('смена объекта при открытом файле: остальное, изменённый на ПК файл и заметка сотрудника перенесены; открытый остался с отметкой и перенесён после закрытия (при 304); прежняя папка удалена, когда опустела', async () => {
    let busy = false
    await withFsp((real) => ({
      ...real,
      rename: async (from, to) => {
        if (busy && String(from).endsWith('Открыт.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
        return real.rename(from, to)
      },
    }))
    const open = storedFile(api, { n: 1, id: idN(1), name: 'Открыт.docx', content: 'ОТКРЫТ' })
    const edited = storedFile(api, { n: 2, id: idN(2), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
    const plain = storedFile(api, { n: 3, id: idN(3), name: 'Обычный.docx', content: 'ОБЫЧНЫЙ' })
    const id = api.addRequest({ n: 1051, files: [open, edited, plain] })
    await env.cycle()
    fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
    fs.writeFileSync(at(`${FOLDER}/Мои заметки.txt`), 'заметка')
    busy = true
    api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
    const second = await env.cycle()
    assert.equal(second.outcome, 'complete')
    assert.equal(read(`${UPLOADS}/Открыт.docx`), 'ОТКРЫТ', 'открытый остался на месте')
    assert.equal(read(`${MOVED}/2. Загружаемые документы/Обычный.docx`), 'ОБЫЧНЫЙ')
    assert.equal(read(`${MOVED}/2. Загружаемые документы/Правлен.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ', 'изменённый на ПК файл переехал и не перезаписан')
    assert.equal(read(`${MOVED}/2. Загружаемые документы/Правлен (с портала 14.12.2026).docx`), 'ОРИГИНАЛ')
    assert.equal(read(`${MOVED}/Мои заметки.txt`), 'заметка')
    assert.match(card(MOVED), /Открыт\.docx \| .* \| на портале; ожидает переноса \|/)
    assert.ok(fs.existsSync(at(FOLDER)), 'прежняя папка остаётся, пока не пуста')
    // Шаг 0 при 304: файл всё ещё открыт.
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.equal(read(`${UPLOADS}/Открыт.docx`), 'ОТКРЫТ')
    busy = false
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.equal(read(`${MOVED}/2. Загружаемые документы/Открыт.docx`), 'ОТКРЫТ')
    assert.ok(!fs.existsSync(at('ЖК Тестовый')), 'прежняя папка удалена, когда опустела')
    assert.deepEqual((await layoutOf(id)).oldFolders, [])
    assert.match(card(MOVED), /Открыт\.docx \| .* \| на портале \|/)
    assert.equal(api.downloads(open.id) + api.downloads(plain.id), 2)
  })

  it('смена objectFolders: перенос по файлам в следующем цикле — и при 304', async () => {
    const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
    api.addRequest({ n: 1051, files: [a] })
    await env.cycle()
    env.config.objectFolders = { [uuid(0x20)]: '1. Тест' }
    fs.writeFileSync(at(`${FOLDER}/Мои заметки.txt`), 'заметка')
    const result = await env.cycle()
    assert.equal(result.outcome, 'not_modified')
    const moved = '1. Тест/ООО «Тест»/ID 1051 — ДС'
    assert.equal(read(`${moved}/2. Загружаемые документы/Один.docx`), 'ОДИН')
    assert.equal(read(`${moved}/Мои заметки.txt`), 'заметка')
    assert.ok(fs.existsSync(at(`${moved}/0. Карточка заявки.md`)))
    assert.ok(!fs.existsSync(at('ЖК Тестовый')))
    assert.equal(api.downloads(a.id), 1)
  })

  it('две замены файла при выключенном ПК: в разделе последний файл, полученный ранее — в «9. Редакции»; промежуточный не получен', async () => {
    const first = storedFile(api, { n: 1, id: idN(1), name: 'ДС.docx', content: 'ПЕРВАЯ' })
    const id = api.addRequest({ n: 1051, files: [first] })
    await env.cycle()
    const middle = storedFile(api, { n: 2, id: idN(2), name: 'ДС.docx', content: 'ПРОМЕЖУТОЧНАЯ' })
    const last = storedFile(api, { n: 3, id: idN(3), name: 'ДС.docx', content: 'ПОСЛЕДНЯЯ' })
    api.patchRequest(id, (pkg) => { pkg.files = [last] })
    advance(DAY)
    await env.cycle()
    assert.equal(read(`${UPLOADS}/ДС.docx`), 'ПОСЛЕДНЯЯ')
    assert.equal(read(`${REVISIONS}/ДС (до 15.12.2026).docx`), 'ПЕРВАЯ')
    assert.equal(api.fileCalls(middle.id).length, 0, 'промежуточный файл не получен (граница ТЗ, п. 5.6)')
    assert.deepEqual(treeOf(env.root).filter((p) => p.includes('ПРОМЕЖУТОЧНАЯ')), [])
  })

  describe('повторы', () => {
    it('409 повторяется каждый цикл — и после 304; файл появляется, как только объект починили', async () => {
      const bad = storedFile(api, { n: 1, id: idN(1), name: 'Изменён.docx', content: 'ТЕЛО' })
      const id = api.addRequest({ n: 1051, files: [bad] })
      api.setFileStatus(bad.id, 409)
      await env.cycle()
      assert.equal(api.fileCalls(bad.id).length, 1)
      for (let n = 2; n <= 4; n++) {
        const result = await env.cycle()
        assert.equal(result.outcome, 'not_modified')
        assert.equal(api.fileCalls(bad.id).length, n, `цикл ${n}: повтор`)
      }
      assert.equal((await layoutOf(id)).files[bad.id].state, 'changed-in-storage')
      assert.deepEqual(pointer().entities[0].items.map((i) => i.reason), ['retry-409'])
      api.setFileStatus(bad.id, null)
      const result = await env.cycle()
      assert.equal(result.outcome, 'not_modified')
      assert.equal(read(`${UPLOADS}/Изменён.docx`), 'ТЕЛО')
      assert.match(card(), /Изменён\.docx \| .* \| на портале \|/)
      assert.deepEqual(pointer().entities, [])
    })

    it('410 и 404 повторяются не чаще раза в сутки; 5xx — через 15 минут; после срока файл получен при 304', async () => {
      const gone = storedFile(api, { n: 1, id: idN(1), name: 'Нет объекта.docx', content: 'А' })
      const lost = storedFile(api, { n: 2, id: idN(2), name: 'Не найден.docx', content: 'Б' })
      const broken = storedFile(api, { n: 3, id: idN(3), name: 'Сбой.docx', content: 'В' })
      api.addRequest({ n: 1051, files: [gone, lost, broken] })
      api.setFileStatus(gone.id, 410)
      api.setFileStatus(lost.id, 404)
      api.fault({ match: `/files/${broken.id}`, status: 500, times: 1000 })
      await env.cycle()
      const counts = () => [gone, lost, broken].map((f) => api.fileCalls(f.id).length)
      const first = counts()
      advance(10 * 60 * 1000)
      await env.cycle()
      assert.equal(counts()[0], first[0], '410 — не чаще раза в сутки')
      assert.equal(counts()[1], first[1], '404 — не чаще раза в сутки')
      assert.equal(counts()[2], first[2], '5xx — раньше 15 минут не повторяется')
      advance(6 * 60 * 1000)
      await env.cycle()
      assert.ok(counts()[2] > first[2], '5xx — через 15 минут')
      assert.equal(counts()[0], first[0])
      advance(DAY)
      api.setFileStatus(gone.id, null)
      api.setFileStatus(lost.id, null)
      api.clearFaults()
      const result = await env.cycle()
      assert.equal(result.outcome, 'not_modified')
      assert.equal(read(`${UPLOADS}/Нет объекта.docx`), 'А')
      assert.equal(read(`${UPLOADS}/Не найден.docx`), 'Б')
      assert.equal(read(`${UPLOADS}/Сбой.docx`), 'В')
    })

    it('файл «отпечаток не совпал» шаг 0 не качает заново, пока не сменился ETag объекта: проверка HEAD раз в час; сменился — новая загрузка', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      assert.equal(api.downloads(file.id), 2)
      await env.cycle()
      await env.cycle()
      assert.equal(api.downloads(file.id), 2)
      assert.equal(api.fileCalls(file.id, 'HEAD').length, 1, 'HEAD один раз за час')
      advance(61 * 60 * 1000)
      await env.cycle()
      assert.equal(api.fileCalls(file.id, 'HEAD').length, 2)
      assert.equal(api.downloads(file.id), 2, 'ETag прежний — загрузки нет')
      api.setFile(file.id, { content: 'ФАКТИЧЕСКИЕ', etag: '"new-etag"' })
      advance(61 * 60 * 1000)
      const result = await env.cycle()
      assert.equal(result.outcome, 'not_modified')
      assert.equal(api.downloads(file.id), 4, 'новая загрузка (две проверки) при смене ETag')
      assert.equal((await layoutOf(id)).files[file.id].etag, '"new-etag"')
    })
  })

  describe('указатель .sync/pending.json', () => {
    const setup = async () => {
      const bad = storedFile(api, { n: 1, id: idN(1), name: 'Изменён.docx', content: 'ТЕЛО' })
      const id = api.addRequest({ n: 1051, files: [bad] })
      api.setFileStatus(bad.id, 409)
      await env.cycle()
      await env.cycle()
      return { bad, id }
    }

    it('формат: сущность, причина, с какого времени, срок повтора; записей путей нет', async () => {
      const { bad, id } = await setup()
      const data = pointer()
      assert.equal(data.format, 1)
      assert.ok(data.updatedAt)
      assert.deepEqual(data.entities, [{
        kind: 'request', id, since: '2026-12-14T10:00:00.000Z',
        items: [{ fileId: bad.id, reason: 'retry-409', since: '2026-12-14T10:00:00.000Z', nextTryAt: '2026-12-14T10:00:00.000Z' }],
      }])
      assert.ok(!JSON.stringify(data).includes('Изменён.docx'), 'указатель не хранит пути и имена')
    })

    it('потерянный указатель восстанавливается из буфера; повреждённый — тоже, с предупреждением; работа по нему не теряется', async () => {
      const { bad } = await setup()
      const expected = JSON.stringify({ ...pointer(), updatedAt: null })
      fs.rmSync(pendingFile())
      await env.cycle()
      assert.equal(JSON.stringify({ ...pointer(), updatedAt: null }), expected)
      fs.writeFileSync(pendingFile(), '{ не json')
      await env.cycle()
      assert.equal(JSON.stringify({ ...pointer(), updatedAt: null }), expected)
      assert.equal(events('pending_rebuilt').length, 2)
      assert.equal(events('pending_rebuilt')[1].reason, 'corrupt')
      // Новый процесс, указателя нет — буфер всё равно знает, что файл ждёт повтора.
      fs.rmSync(pendingFile())
      await env.restart()
      api.setFileStatus(bad.id, null)
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Изменён.docx`), 'ТЕЛО')
    })
  })

  describe('осиротевшие .part', () => {
    it('.part, ID которого нет ни в одном пакете, удаляется вместе с .part.json, если он старше суток; свежий и .part известного файла остаются; файл сотрудника в папке цел', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.writeFileSync(at(`${FOLDER}/Мои заметки.txt`), 'заметка')
      const parts = path.join(env.root, '.sync', 'parts')
      const old = uuid(0x7001)
      const fresh = uuid(0x7002)
      for (const id of [old, fresh, a.id]) {
        fs.writeFileSync(path.join(parts, `${id}.part`), 'недокачано')
        fs.writeFileSync(path.join(parts, `${id}.part.json`), '{"etag":"\\"x\\"","attempt":1,"complete":false}')
      }
      const past = new Date('2026-12-01T00:00:00Z')
      for (const id of [old, a.id]) for (const suffix of ['.part', '.part.json']) fs.utimesSync(path.join(parts, `${id}${suffix}`), past, past)
      fs.writeFileSync(path.join(parts, `${uuid(0x7003)}.part.json`), '{"etag":"\\"y\\""}') // метаданные без .part
      await env.cycle()
      assert.deepEqual(fs.readdirSync(parts).sort(), [`${a.id}.part`, `${a.id}.part.json`, `${fresh}.part`, `${fresh}.part.json`].sort())
      assert.equal(read(`${FOLDER}/Мои заметки.txt`), 'заметка')
      assert.equal(events('orphan_parts_removed')[0].count, 3)
      // Свежий осиротевший становится старым — удаляется.
      advance(2 * DAY)
      fs.utimesSync(path.join(parts, `${fresh}.part`), past, past)
      fs.utimesSync(path.join(parts, `${fresh}.part.json`), past, past)
      await env.cycle()
      assert.ok(!fs.existsSync(path.join(parts, `${fresh}.part`)))
    })
  })

  describe('восстановление буфера', () => {
    const setup = async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Два.docx', content: 'ДВА' })
      const edited = storedFile(api, { n: 3, id: idN(3), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
      const first = api.addRequest({ n: 1051, files: [a, b, edited] })
      const second = api.addRequest({ n: 1052, files: [storedFile(api, { n: 4, id: idN(4), name: 'Третий.docx', content: 'ТРЕТИЙ' })] })
      await env.cycle()
      return { a, b, edited, first, second }
    }
    const downloadsOf = (...files) => files.reduce((sum, f) => sum + api.downloads(f.id), 0)

    it('потерян .sync: цикл без единой загрузки для совпавших файлов; изменённый файл не перезаписан, оригинал рядом; ИИ не запускается (ctx.initial)', async () => {
      const { a, b, edited } = await setup()
      fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА — ДЛИННЕЕ')
      fs.rmSync(path.join(env.root, '.sync'), { recursive: true })
      await env.restart()
      const initial = []
      const real = env.apply
      env.apply = async (args) => { initial.push(args.ctx.initial); return real(args) }
      api.resetCalls()
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(initial, [true, true], 'обе заявки — исходное состояние: ИИ не запускается')
      assert.equal(downloadsOf(a, b), 0, 'совпавшие файлы не скачивались')
      assert.equal(read(`${UPLOADS}/Один.docx`), 'ОДИН')
      assert.equal(read(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА — ДЛИННЕЕ', 'изменённый не перезаписан')
      assert.equal(read(`${UPLOADS}/Правлен (с портала 14.12.2026).docx`), 'ОРИГИНАЛ')
      assert.equal(api.downloads(edited.id), 1, 'скачан только оригинал для изменённого')
      assert.deepEqual(treeOf(env.root).filter((p) => p.includes('(ID ')), [], 'приписок « (ID …)» нет')
      const layout = (await env.buffer.readEntity('request', [...api.state.requests.keys()][0])).layout
      assert.equal(layout.files[a.id].state, 'ok')
      assert.equal(layout.files[edited.id].modifiedOnPc, true)
      assert.match(card(), /Правлен\.docx \| .* \| на портале; изменён на ПК \|/)
      // Следующие циклы ничего не меняют.
      api.resetCalls()
      assert.equal((await env.cycle()).outcome, 'not_modified')
      assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0)
    })

    it('потерян файл одной сущности (остальной буфер цел): её файлы принимаются по SHA-256 без загрузок, чужой индекс не мешает', async () => {
      const { a, b, edited, first } = await setup()
      fs.rmSync(path.join(env.root, '.sync', 'entities', `request-${first}.json`))
      await env.restart()
      api.resetCalls()
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(downloadsOf(a, b, edited), 0)
      assert.equal((await env.buffer.readEntity('request', first)).layout.files[b.id].path, `${UPLOADS}/Два.docx`)
    })

    it('.part с готовым содержимым и пустой буфер: тот же файл не скачивается дважды и не получает « (ID …)»', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.rmSync(path.join(env.root, '.sync'), { recursive: true })
      await env.restart()
      api.resetCalls()
      await env.cycle()
      assert.equal(api.downloads(a.id), 0)
      assert.deepEqual(treeOf(env.root).filter((p) => p.includes('Один')), [`${UPLOADS}/Один.docx`])
    })
  })

  describe('шаг 0 и ошибки', () => {
    it('сбой шага 0 у одной заявки: попадает в ошибки цикла (reconcile_failed), остальные заявки шага 0 обработаны, приём пакетов и сохранение ETag не страдают', async () => {
      let busy = true
      let broken = false
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (String(from).endsWith('Открыт.docx')) {
            if (broken) throw Object.assign(new Error('диск сломан'), { code: 'EIO' })
            if (busy) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
          }
          return real.rename(from, to)
        },
      }))
      const open = storedFile(api, { n: 1, id: idN(1), name: 'Открыт.docx', content: 'ОТКРЫТ' })
      const other = storedFile(api, { n: 2, id: idN(2), name: 'Другой.docx', content: 'ДРУГОЙ' })
      const first = api.addRequest({ n: 1051, files: [open] })
      const second = api.addRequest({ n: 1052, files: [other] })
      await env.cycle()
      api.patchRequest(first, (pkg) => { pkg.files = [] })
      await env.cycle()
      assert.equal((await layoutOf(first)).files[open.id].pendingMove, true)
      // Файл «закрыли», но диск отказывает; параллельно портал присылает изменение второй заявки.
      busy = false
      broken = true
      fs.writeFileSync(at('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/Мои заметки.txt'), 'заметка')
      api.patchRequest(second, (pkg) => { pkg.request.notes = 'новая правка' })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete', 'ETag сохранён вопреки сбою шага 0')
      assert.equal(result.indexSaved, true)
      assert.equal(result.counts.accepted, 1)
      assert.deepEqual(result.errors.map((e) => e.event), ['reconcile_failed'])
      assert.match(result.errors[0].message, /сбой у 1 заявок/)
      assert.equal(read(`${UPLOADS}/Открыт.docx`), 'ОТКРЫТ', 'файл цел, перенос повторится')
      broken = false
      const done = await env.cycle()
      assert.equal(done.outcome, 'not_modified')
      assert.equal(read(`${REVISIONS}/Открыт (до 14.12.2026).docx`), 'ОТКРЫТ')
    })

    it('корневая папка архива недоступна (диск отключён): шаг 0 пропущен одной ошибкой, ничего не «восстанавливается» и не пересоздаётся', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      const moved = `${env.root}-отключён`
      fs.renameSync(env.root, moved)
      let caught = null
      try {
        await env.cycle({ reconcile: async (ctx) => { await env.reconcile(ctx).catch((err) => { caught = err }) } }).catch(() => {})
        assert.match(caught?.message ?? '', /Корневая папка архива недоступна/)
        assert.ok(!fs.existsSync(env.root), 'папка не пересоздана')
        assert.equal(api.downloads(a.id), 1, 'ничего не скачано заново')
      } finally {
        fs.renameSync(moved, env.root)
      }
      assert.equal((await env.cycle()).outcome, 'not_modified')
      assert.equal(api.downloads(a.id), 1)
    })

    it('сбой принятия пакета у одной заявки не мешает остальным: пакет второй принят, индекс не сохранён — следующий цикл доведёт', async () => {
      let fail = false
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (fail && String(from).endsWith('Первый.docx')) throw Object.assign(new Error('диск сломан'), { code: 'EIO' })
          return real.rename(from, to)
        },
      }))
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Первый.docx', content: 'ПЕРВЫЙ' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Второй.docx', content: 'ВТОРОЙ' })
      const first = api.addRequest({ n: 1051, files: [a] })
      const second = api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      fail = true
      api.patchRequest(first, (pkg) => { pkg.files[0].name = 'Переименован.docx' })
      api.patchRequest(second, (pkg) => { pkg.files[0].name = 'Другое имя.docx' })
      // Принятие пакета упадёт на первой заявке, вторая выгружена; индекс не сохранён — следующий цикл доведёт.
      const result = await env.cycle()
      assert.notEqual(result.outcome, 'complete')
      assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Другое имя.docx'), 'ВТОРОЙ')
      fail = false
      assert.equal((await env.cycle()).outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Переименован.docx`), 'ПЕРВЫЙ')
    })

    it('у заявки с контрольной точкой (прерванный apply нового пакета) шаг 0 ничего не трогает', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      // Контрольная точка нового пакета: новая папка, прежняя ещё не перенесена.
      const point = structuredClone(await layoutOf(id))
      point.folder = MOVED
      point.oldFolders = [FOLDER]
      await env.buffer.checkpointLayout('request', id, point, { baseRev: (await env.buffer.readEntity('request', id)).layoutRev, targetHash: null })
      const layout = await env.buffer.readLayout('request', id)
      assert.equal(layout.folder, MOVED)
      await env.cycle({ apply: async () => { throw new Error('apply не должен успеть') } }).catch(() => {})
      assert.ok(fs.existsSync(at(`${UPLOADS}/Один.docx`)), 'шаг 0 не перенёс файл по устаревшему пакету')
    })
  })

  it('sha256 расходится на диске, а пакет прежний: шаг 0 — это только stat; SHA-256 файла считается лишь при расхождении размера или времени', async () => {
    const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
    api.addRequest({ n: 1051, files: [a] })
    let hashed = 0
    await withFsp((real) => real, {
      engine: {
        hash: async (file, ...rest) => {
          hashed++
          const { hashFile } = await import('../../clients/doc-sync/lib/download.js')
          return hashFile(file, ...rest)
        },
      },
    })
    await env.cycle()
    const afterFirst = hashed
    await env.cycle()
    await env.cycle()
    assert.equal(hashed, afterFirst, 'без изменений на диске хеширования нет')
    fs.writeFileSync(at(`${UPLOADS}/Один.docx`), 'ОДИН!')
    await env.cycle()
    assert.ok(hashed > afterFirst, 'размер изменился — хеш пересчитан')
    assert.equal(sha256(fs.readFileSync(at(`${UPLOADS}/Один.docx`))), sha256('ОДИН!'))
  })
})
