// Безопасность записи на диск (правки по судейству этапа 6а): поверх файла не пишем никогда, обрыв посреди apply не плодит
// дубли, сбой одного файла не останавливает выгрузку, занятые файлы не срывают приём пакета, метка «из интернета»,
// перенос папки заявки по файлам, число загрузок при неверном SHA-256.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { startFakeApi, sha256, uuid } from './lib/fake-api.mjs'
import { makeApplyEnv, storedFile, treeOf } from './lib/helpers.mjs'

const FOLDER = 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС'
const UPLOADS = `${FOLDER}/2. Загружаемые документы`
const REVISIONS = `${FOLDER}/9. Редакции`
const MOVED = 'ЖК Новый/ООО «Тест»/ID 1051 — ДС'
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`
const NEW_OBJECT = { id: uuid(0x99), name: 'ЖК Новый', code: 'NW' }

describe('запись на диск: безопасность', () => {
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
  const withFsp = async (patch, opts = {}) => {
    env.cleanup()
    const real = fs.promises
    env = await makeApplyEnv(api, { ...opts, fsp: patch(real) })
  }
  const card = (folder = FOLDER) => read(`${folder}/0. Карточка заявки.md`)

  describe('К1: поверх файла не пишем', () => {
    it('hash-mismatch, правка сотрудника, сменился ETag объекта: правка цела, прежние байты не потеряны, число загрузок не растёт', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Подмена.docx`), 'ПРАВКА ЮРИСТА — ВАЖНО')
      api.setFile(file.id, { content: 'ФАКТИЧЕСКИЕ', etag: '"new-etag"' })
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'x' })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ПРАВКА ЮРИСТА — ВАЖНО')
      // Шаг 0 заметил правку; смена ETag — две проверочные загрузки, и эти же байты кладутся рядом оригиналом (без пятой загрузки).
      assert.equal(read(`${UPLOADS}/Подмена (с портала 14.12.2026).docx`), 'ФАКТИЧЕСКИЕ')
      assert.equal(api.downloads(file.id), 4)
      assert.equal((await layoutOf(id)).files[file.id].etag, '"new-etag"')
      assert.equal((await layoutOf(id)).files[file.id].modifiedOnPc, true)
    })

    it('hash-mismatch, правка сотрудника, сменился sha256 в пакете и байты на сервере: правка цела, новые байты — рядом « (с портала <дата>)»', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Подмена.docx`), 'ПРАВКА ЮРИСТА — ВАЖНО')
      api.setFile(file.id, { content: 'НОВЫЕ БАЙТЫ ПОРТАЛА', etag: '"e2"' })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('НОВЫЕ БАЙТЫ ПОРТАЛА'); pkg.files[0].size = Buffer.byteLength('НОВЫЕ БАЙТЫ ПОРТАЛА') })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ПРАВКА ЮРИСТА — ВАЖНО', 'правка цела')
      assert.equal(read(`${UPLOADS}/Подмена (с портала 14.12.2026).docx`), 'НОВЫЕ БАЙТЫ ПОРТАЛА')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.modifiedOnPc, true)
      assert.equal(rec.state, 'ok')
      assert.equal(rec.sha256, sha256('НОВЫЕ БАЙТЫ ПОРТАЛА'))
      assert.match(card(), /на портале; изменён на ПК/)
    })

    it('сменился sha256, файл не менялся на ПК: прежние байты — в «9. Редакции» как «<имя> (до <дата>)», новые — на месте; ничего не потеряно', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      api.setFile(file.id, { content: 'НОВЫЕ БАЙТЫ ПОРТАЛА', etag: '"e2"' })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('НОВЫЕ БАЙТЫ ПОРТАЛА'); pkg.files[0].size = Buffer.byteLength('НОВЫЕ БАЙТЫ ПОРТАЛА') })
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'НОВЫЕ БАЙТЫ ПОРТАЛА')
      assert.equal(read(`${REVISIONS}/Подмена (до 14.12.2026).docx`), 'ФАКТИЧЕСКИЕ')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.path, `${UPLOADS}/Подмена.docx`)
      assert.equal(rec.state, 'ok')
      assert.equal(rec.modifiedOnPc, undefined)
    })

    it('файл занят: замена не выполняется, pendingMove; готовый .part ждёт, число загрузок не растёт (4 → 4 → 4); после закрытия замена выполнена без новой загрузки', async () => {
      let busy = false
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (busy && String(from).endsWith('Подмена.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
          return real.rename(from, to)
        },
      }))
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      api.setFile(file.id, { content: 'ФАКТИЧЕСКИЕ2', etag: '"new-etag"' })
      busy = true
      const counts = []
      for (let i = 0; i < 3; i++) {
        api.patchRequest(id, (pkg) => { pkg.request.notes = `x${i}` })
        const result = await env.cycle()
        assert.equal(result.outcome, 'complete')
        counts.push(api.downloads(file.id))
        assert.equal((await layoutOf(id)).files[file.id].pendingMove, true)
        assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ФАКТИЧЕСКИЕ', 'занятый файл не тронут')
      }
      assert.deepEqual(counts, [4, 4, 4])
      assert.ok(fs.existsSync(path.join(env.root, '.sync', 'parts', `${file.id}.part`)), 'готовый .part сохранён')
      const meta = JSON.parse(fs.readFileSync(path.join(env.root, '.sync', 'parts', `${file.id}.part.json`), 'utf8'))
      assert.equal(meta.verified.sha256, sha256('ФАКТИЧЕСКИЕ2'), 'в метаданных — фактический SHA-256')
      busy = false
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'после закрытия' })
      await env.cycle()
      assert.equal(api.downloads(file.id), 4)
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ФАКТИЧЕСКИЕ2')
      assert.equal(read(`${REVISIONS}/Подмена (до 14.12.2026).docx`), 'ФАКТИЧЕСКИЕ')
      assert.equal((await layoutOf(id)).files[file.id].pendingMove, undefined)
      assert.ok(!fs.existsSync(path.join(env.root, '.sync', 'parts', `${file.id}.part`)))
    })

    it('отложенная замена выполняется на шаге 0 при 304, как только файл закрыт: готовый .part берётся без новой загрузки', async () => {
      let busy = false
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (busy && String(from).endsWith('Подмена.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
          return real.rename(from, to)
        },
      }))
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.docx', content: 'ФАКТИЧЕСКИЕ', declaredContent: 'ЗАЯВЛЕННЫЕЕ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      api.setFile(file.id, { content: 'ФАКТИЧЕСКИЕ2', etag: '"new-etag"' })
      busy = true
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'x' })
      await env.cycle()
      assert.equal(api.downloads(file.id), 4)
      assert.equal((await layoutOf(id)).files[file.id].pendingMove, true)
      assert.equal((await env.cycle()).outcome, 'not_modified')
      assert.equal(api.downloads(file.id), 4)
      busy = false
      assert.equal((await env.cycle()).outcome, 'not_modified')
      assert.equal(read(`${UPLOADS}/Подмена.docx`), 'ФАКТИЧЕСКИЕ2')
      assert.equal(read(`${REVISIONS}/Подмена (до 14.12.2026).docx`), 'ФАКТИЧЕСКИЕ')
      assert.equal(api.downloads(file.id), 4, 'новых загрузок нет')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.pendingMove, undefined)
      assert.equal(rec.replacePending, undefined)
    })

    it('режима «поверх» нет: занятое имя при размещении нового файла — приписка с ID, существующий файл цел', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'ПЕРВЫЙ' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      // Файл другого содержимого получает то же имя: прежнему файлу ничего не грозит.
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Договор.docx', content: 'ВТОРОЙ' })
      api.patchRequest(id, (pkg) => { pkg.files.push(b) })
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Договор.docx`), 'ПЕРВЫЙ')
      assert.equal(read(`${UPLOADS}/Договор (ID a1b2c3d2).docx`), 'ВТОРОЙ')
    })
  })

  describe('Б1: обрыв посреди apply', () => {
    const setup = async (patch) => {
      await withFsp(patch)
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Два.docx', content: 'ДВА' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      await env.cycle()
      return { a, b, id }
    }
    const noDuplicates = () => assert.deepEqual(treeOf(env.root).filter((p) => p.includes('(ID ')), [], 'приписок « (ID …)» нет')

    it('процесс убит перед переносом второго файла папки: следующий цикл переносит остаток, дублей нет, загрузок не прибавилось', async () => {
      let kill = false
      let renames = 0
      const { a, b, id } = await setup((real) => ({
        ...real,
        rename: async (from, to) => {
          if (kill && String(from).includes('Загружаемые') && ++renames === 2) throw Object.assign(new Error('процесс убит'), { code: 'EIO' })
          return real.rename(from, to)
        },
      }))
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      kill = true
      const interrupted = await env.cycle()
      assert.notEqual(interrupted.outcome, 'complete')
      kill = false
      const done = await env.cycle()
      assert.equal(done.outcome, 'complete')
      noDuplicates()
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Один.docx`), 'ОДИН')
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Два.docx`), 'ДВА')
      assert.equal(api.downloads(a.id) + api.downloads(b.id), 2)
      assert.ok(!fs.existsSync(at('ЖК Тестовый')), 'прежняя папка удалена')
      const rec = (await layoutOf(id)).files[a.id]
      assert.equal(rec.path, `${MOVED}/2. Загружаемые документы/Один.docx`)
      assert.equal(rec.movingTo, undefined)
    })

    it('процесс убит сразу ПОСЛЕ rename, до записи раскладки: файл принят там, куда его переносили (запись movingTo), без дублей и загрузок', async () => {
      let kill = false
      let renames = 0
      const { a, b, id } = await setup((real) => ({
        ...real,
        rename: async (from, to) => {
          const result = await real.rename(from, to)
          if (kill && String(from).includes('Загружаемые') && ++renames === 2) throw Object.assign(new Error('процесс убит'), { code: 'EIO' })
          return result
        },
      }))
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      kill = true
      await env.cycle()
      kill = false
      const done = await env.cycle()
      assert.equal(done.outcome, 'complete')
      noDuplicates()
      assert.equal(api.downloads(a.id) + api.downloads(b.id), 2)
      for (const [file, name] of [[a, 'Один.docx'], [b, 'Два.docx']]) {
        assert.equal((await layoutOf(id)).files[file.id].path, `${MOVED}/2. Загружаемые документы/${name}`)
      }
    })

    it('процесс убит между переносом .part в папку и контрольной точкой: следующий цикл принимает лежащий файл — без второй загрузки и без « (ID …)»', async () => {
      let placed = false
      let kill = true
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          const result = await real.rename(from, to)
          if (String(from).endsWith('.part')) placed = true
          return result
        },
        stat: async (p, ...rest) => {
          if (kill && placed && String(p).endsWith('Один.docx')) { kill = false; throw Object.assign(new Error('процесс убит'), { code: 'EIO' }) }
          return real.stat(p, ...rest)
        },
      }))
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      const first = await env.cycle()
      assert.notEqual(first.outcome, 'complete')
      assert.ok(fs.existsSync(at(`${UPLOADS}/Один.docx`)), 'файл уже лежит')
      const second = await env.cycle()
      assert.equal(second.outcome, 'complete')
      assert.equal(api.downloads(a.id), 1, 'повторной загрузки нет')
      noDuplicates()
      assert.deepEqual(treeOf(env.root).filter((p) => p.includes('Один')), [`${UPLOADS}/Один.docx`])
    })

    it('пропал и .part, и запись о файле, а файл лежит на месте (контрольной точки нет): принимается по SHA-256, без скачивания', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      fs.mkdirSync(at(UPLOADS), { recursive: true })
      fs.writeFileSync(at(`${UPLOADS}/Один.docx`), 'ОДИН')
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(api.downloads(a.id), 0)
      noDuplicates()
    })
  })

  describe('Б2: сбой одного файла не останавливает выгрузку', () => {
    it('постоянный 500 на файле заявки 1051: заявка 1052 выгружена, ETag индекса сохранён, файл — «сбой сервера» с nextTryAt', async () => {
      const bad = storedFile(api, { n: 1, id: idN(1), name: 'Битый.docx', content: 'X' })
      const good = storedFile(api, { n: 2, id: idN(2), name: 'Хороший.docx', content: 'Y' })
      const bigId = api.addRequest({ n: 1051, files: [bad] })
      api.addRequest({ n: 1052, files: [good] })
      api.fault({ match: `/files/${bad.id}`, status: 500, times: 1000 })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(result.indexSaved, true)
      assert.equal(result.counts.accepted, 2)
      assert.deepEqual(result.errors, [])
      assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Хороший.docx'), 'Y')
      const rec = (await layoutOf(bigId)).files[bad.id]
      assert.equal(rec.state, 'server-error')
      assert.equal(rec.nextTryAt, '2026-12-14T10:15:00.000Z')
      assert.match(card(), /Битый\.docx \| 1 Б \|.*\| сбой сервера, будет повторено \|/)
      // До срока файл не запрашивается; после срока — повтор (портал починили).
      const calls = api.fileCalls(bad.id).length
      api.patchRequest(bigId, (pkg) => { pkg.request.notes = 'правка' })
      await env.cycle()
      assert.equal(api.fileCalls(bad.id).length, calls)
      api.clearFaults()
      env.clock.value = new Date('2026-12-14T10:15:01.000Z')
      api.patchRequest(bigId, (pkg) => { pkg.request.notes = 'позже' })
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Битый.docx`), 'X')
      assert.equal((await layoutOf(bigId)).files[bad.id].state, 'ok')
    })

    it('неожиданный ответ (418) на файл — то же: файл помечен, пакет принят; 503 всего портала по-прежнему прерывает цикл', async () => {
      const bad = storedFile(api, { n: 1, id: idN(1), name: 'Странный.docx', content: 'X' })
      const id = api.addRequest({ n: 1051, files: [bad] })
      api.fault({ match: `/files/${bad.id}`, status: 418, times: 1000 })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal((await layoutOf(id)).files[bad.id].state, 'server-error')
      api.clearFaults()
      env.clock.value = new Date('2026-12-14T11:00:00.000Z')
      api.fault({ match: `/files/${bad.id}`, status: 503, retryAfter: 1, times: 1000 })
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'ещё' })
      const down = await env.cycle()
      assert.notEqual(down.outcome, 'complete', 'портал недоступен целиком — пакет не принят, следующий цикл довершит')
    })
  })

  describe('Б3: занятые файлы не срывают приём пакета', () => {
    it('карточка занята (EPERM при переименовании): повтор, затем отметка «дописать на шаге 0»; пакет принят, ETag сохранён, временного файла нет', async () => {
      let busy = false
      let attempts = 0
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (busy && String(to).endsWith('Карточка заявки.md')) { attempts++; throw Object.assign(new Error('занят'), { code: 'EPERM' }) }
          return real.rename(from, to)
        },
      }))
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      busy = true
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'новое примечание' })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(result.indexSaved, true)
      assert.deepEqual(result.errors, [])
      assert.ok(attempts >= 2, `переименование повторено (${attempts})`)
      assert.equal((await layoutOf(id)).ownedPending, true)
      assert.ok(!card().includes('новое примечание'), 'карточка прежняя')
      assert.deepEqual(fs.readdirSync(path.join(env.root, '.sync')).filter((n) => n.endsWith('.tmp')), [], 'временных файлов нет')
      // Освободилась: следующий apply дописывает карточку и снимает отметку.
      busy = false
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'ещё правка' })
      await env.cycle()
      assert.ok(card().includes('ещё правка'))
      assert.equal((await layoutOf(id)).ownedPending, undefined)
    })

    it('источник копии занят (открыт в Word): он непригоден сейчас — файл скачивается; источник не помечен изменённым и пригоден позже', async () => {
      let busySource = true
      await withFsp((real) => real, {
        engine: {
          readStream: (file, ...rest) => {
            if (busySource && String(file).endsWith('Образец.docx')) {
              return new Readable({ read() { this.destroy(Object.assign(new Error('занят'), { code: 'EBUSY' })) } })
            }
            return fs.createReadStream(file, ...rest)
          },
        },
      })
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      const first = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Копия.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      api.addRequest({ n: 1052, files: [b] })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(api.downloads(b.id), 1, 'источник занят — скачано с портала')
      assert.equal((await layoutOf(first)).files[a.id].modifiedOnPc, undefined, 'источник не помечен изменённым')
      busySource = false
      const c = storedFile(api, { n: 3, id: idN(3), name: 'Ещё копия.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      api.addRequest({ n: 1053, files: [c] })
      await env.cycle()
      assert.equal(api.downloads(c.id), 0, 'источник освободился — файл скопирован')
    })

    it('проверка изменённого файла занята (хеш не посчитать): pendingMove, файл не переносится и не трогается, пакет принят', async () => {
      let busyHash = false
      await withFsp((real) => real, {
        engine: {
          hash: async (file, ...rest) => {
            if (busyHash && String(file).endsWith('Старое.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
            const { hashFile } = await import('../../clients/doc-sync/lib/download.js')
            return hashFile(file, ...rest)
          },
        },
      })
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Старое.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Старое.docx`), 'ПРАВКА, ДЛИННЕЕ ОРИГИНАЛА')
      busyHash = true
      api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.docx' })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.pendingMove, true)
      assert.equal(rec.modifiedOnPc, undefined, 'правка пока не подтверждена хешем')
      assert.equal(read(`${UPLOADS}/Старое.docx`), 'ПРАВКА, ДЛИННЕЕ ОРИГИНАЛА')
      assert.match(card(), /на портале; ожидает переноса/)
    })
  })

  describe('Б4: метка «получено из интернета» (Zone.Identifier)', () => {
    const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://tender.su10.ru/\r\n'
    const windowsFsp = (written, { fail = false } = {}) => (real) => ({
      ...real,
      writeFile: async (file, data, ...rest) => {
        if (String(file).endsWith(':Zone.Identifier')) {
          if (fail) throw Object.assign(new Error('не NTFS'), { code: 'EINVAL' })
          written.push({ file: String(file), data: String(data) })
          return undefined
        }
        return real.writeFile(file, data, ...rest)
      },
    })

    it('на win32 после переноса .part на место и после каждой копии пишется поток Zone.Identifier с зоной 3; .md программы метку не получают; SHA-256 не меняется', async () => {
      const written = []
      await withFsp(windowsFsp(written), { engine: { platform: 'win32' } })
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Образец.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Копия.docx', content: 'ОДИНАКОВЫЕ БАЙТЫ' })
      api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      assert.equal(api.downloads(b.id), 0, 'вторая — копия')
      assert.deepEqual(written.map((w) => path.relative(env.root, w.file).replaceAll(path.sep, '/')).sort(), [
        'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС/2. Загружаемые документы/Образец.docx:Zone.Identifier',
        'ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Копия.docx:Zone.Identifier',
      ])
      for (const w of written) assert.equal(w.data, ZONE)
      assert.ok(!written.some((w) => w.file.includes('.md')))
      assert.equal(sha256(fs.readFileSync(at(`${UPLOADS}/Образец.docx`))), a.sha256)
    })

    it('оригинал рядом с изменённым файлом тоже помечается; не Windows и markOfTheWeb: false — метки нет', async () => {
      const written = []
      await withFsp(windowsFsp(written), { engine: { platform: 'win32' } })
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Файл.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      written.length = 0
      fs.writeFileSync(at(`${UPLOADS}/Файл.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
      api.setFile(file.id, { content: 'НОВЫЙ ОРИГИНАЛ', etag: '"e2"' })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('НОВЫЙ ОРИГИНАЛ'); pkg.files[0].size = Buffer.byteLength('НОВЫЙ ОРИГИНАЛ') })
      await env.cycle()
      assert.deepEqual(written.map((w) => path.relative(env.root, w.file).replaceAll(path.sep, '/')), [`${UPLOADS}/Файл (с портала 14.12.2026).docx:Zone.Identifier`])

      const other = [] // другая платформа
      await withFsp(windowsFsp(other), { engine: { platform: 'linux' } })
      api.addRequest({ n: 1060, files: [storedFile(api, { n: 5, id: idN(5), name: 'Пять.docx', content: 'ПЯТЬ' })] })
      await env.cycle()
      assert.deepEqual(other, [])
      const off = []
      await withFsp(windowsFsp(off), { engine: { platform: 'win32' }, config: { markOfTheWeb: false } })
      api.addRequest({ n: 1061, files: [storedFile(api, { n: 6, id: idN(6), name: 'Шесть.docx', content: 'ШЕСТЬ' })] })
      await env.cycle()
      assert.deepEqual(off, [])
    })

    it('ошибка записи метки — предупреждение в журнале, приём файла не страдает', async () => {
      await withFsp(windowsFsp([], { fail: true }), { engine: { platform: 'win32' } })
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      api.addRequest({ n: 1051, files: [a] })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(result.errors, [])
      assert.equal(read(`${UPLOADS}/Один.docx`), 'ОДИН')
      assert.equal(env.log.records.filter((r) => r.event === 'motw_failed').length, 1)
    })
  })

  describe('Б5: папка заявки переезжает целиком, по файлам', () => {
    it('смена объекта: файлы, изменённый на ПК файл, заметка сотрудника и созданное программой переехали; ничего не перезаписано; прежняя папка удалена', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Два.docx', content: 'ДВА' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Один.docx`), 'ПРАВКА СОТРУДНИКА — ДЛИННЕЕ')
      fs.writeFileSync(at(`${FOLDER}/Мои заметки.txt`), 'заметки')
      fs.writeFileSync(at(`${FOLDER}/6. Проверка ИИ/Результат.md`), 'результат ИИ')
      fs.mkdirSync(at(`${FOLDER}/5. Основания и согласования/ДС № 7 от 01.01.2026 (ID 7)`), { recursive: true })
      fs.writeFileSync(at(`${FOLDER}/5. Основания и согласования/ДС № 7 от 01.01.2026 (ID 7)/Приложение.pdf`), 'приложение')
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      const rec = (await layoutOf(id)).files[a.id]
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Один.docx`), 'ПРАВКА СОТРУДНИКА — ДЛИННЕЕ', 'правка переехала целой, не перезаписана')
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Один (с портала 14.12.2026).docx`), 'ОДИН', 'оригинал рядом тоже переехал')
      assert.equal(rec.modifiedOnPc, true)
      assert.equal(read(`${MOVED}/Мои заметки.txt`), 'заметки')
      assert.equal(read(`${MOVED}/6. Проверка ИИ/Результат.md`), 'результат ИИ')
      assert.equal(read(`${MOVED}/5. Основания и согласования/ДС № 7 от 01.01.2026 (ID 7)/Приложение.pdf`), 'приложение')
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Два.docx`), 'ДВА')
      assert.ok(fs.existsSync(at(`${MOVED}/0. Карточка заявки.md`)))
      assert.ok(!fs.existsSync(at('ЖК Тестовый')), 'прежняя папка удалена, когда опустела')
      assert.equal(rec.path, `${MOVED}/2. Загружаемые документы/Один.docx`)
      assert.equal(api.downloads(a.id) + api.downloads(b.id), 3, 'переезд ничего не качает: третья загрузка — оригинал рядом с правкой')
    })

    it('открытый файл остаётся на месте с отметкой и переезжает позже; папка заявки одна — прежняя остаётся, пока не опустеет', async () => {
      let busy = true
      await withFsp((real) => ({
        ...real,
        rename: async (from, to) => {
          if (busy && String(from).endsWith('Занят.docx')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
          return real.rename(from, to)
        },
      }))
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Занят.docx', content: 'ОТКРЫТ' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Свободен.docx', content: 'СВОБОДЕН' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      const result = await env.cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(read(`${UPLOADS}/Занят.docx`), 'ОТКРЫТ')
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Свободен.docx`), 'СВОБОДЕН')
      assert.equal((await layoutOf(id)).files[a.id].pendingMove, true)
      assert.deepEqual((await layoutOf(id)).oldFolders, [FOLDER])
      assert.match(card(MOVED), /на портале; ожидает переноса/)
      busy = false
      api.patchRequest(id, (pkg) => { pkg.request.notes = 'после закрытия' })
      await env.cycle()
      assert.equal(read(`${MOVED}/2. Загружаемые документы/Занят.docx`), 'ОТКРЫТ')
      assert.ok(!fs.existsSync(at('ЖК Тестовый')))
      assert.deepEqual((await layoutOf(id)).oldFolders, [])
    })

    it('пустая папка сотрудника в прежней папке не мешает: она переносится, прежняя папка удаляется', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      fs.mkdirSync(at(`${FOLDER}/Черновики`))
      api.patchRequest(id, (pkg) => { pkg.request.object = NEW_OBJECT })
      await env.cycle()
      assert.ok(fs.statSync(at(`${MOVED}/Черновики`)).isDirectory())
      assert.ok(!fs.existsSync(at('ЖК Тестовый')))
    })
  })

  describe('м1: «ровно две загрузки» через сбои и поздний хеш', () => {
    const fullDownloads = (id) => api.fileCalls(id).filter((c) => c.status === 200 && !c.range).length

    it('неверный SHA-256 и обрыв на второй загрузке: номер попытки хранится в .part.json — вторая докачивается, третьей нет', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Подмена.bin', content: 'Q'.repeat(40), declaredContent: 'W'.repeat(40), chunkSize: 4, delayMs: 2 })
      api.addRequest({ n: 1051, files: [file] })
      api.fault({ match: '/files/', skip: 1, times: 4, dropAfterBytes: 8 })
      const first = await env.cycle()
      assert.notEqual(first.outcome, 'complete', 'обрывы сверх предела — пакет не принят')
      const meta = JSON.parse(fs.readFileSync(path.join(env.root, '.sync', 'parts', `${file.id}.part.json`), 'utf8'))
      assert.equal(meta.attempt, 2)
      api.clearFaults()
      const second = await env.cycle()
      assert.equal(second.outcome, 'complete')
      assert.equal(fullDownloads(file.id), 2, 'две загрузки с нуля за всё время')
      assert.ok(api.fileCalls(file.id).some((c) => c.status === 206), 'вторая докачана с места обрыва')
      assert.equal(read(`${UPLOADS}/Подмена.bin`), 'Q'.repeat(40))
    })

    it('файл «ок», у которого позже появился несовпавший sha256: ОДНА повторная загрузка, затем конечное состояние', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Старый.doc', content: 'БАЙТЫ-ФАЙЛА' })
      const id = api.addRequest({ n: 1051, files: [file] })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = null })
      await env.cycle()
      assert.equal(api.downloads(file.id), 1)
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('ЧУЖИЕ БАЙТЫ') })
      await env.cycle()
      assert.equal(api.downloads(file.id), 2, 'одна повторная загрузка')
      const rec = (await layoutOf(id)).files[file.id]
      assert.equal(rec.state, 'hash-mismatch')
      assert.equal(rec.sha256, sha256('БАЙТЫ-ФАЙЛА'))
      assert.equal(rec.declared, sha256('ЧУЖИЕ БАЙТЫ'))
      for (let n = 0; n < 3; n++) {
        api.patchRequest(id, (pkg) => { pkg.request.notes = `правка ${n}` })
        await env.cycle()
      }
      assert.equal(api.downloads(file.id), 2, 'конечное состояние')
    })
  })

  describe('м2: «ожидает переноса» у изменённого на ПК файла не слетает', () => {
    it('переименован на портале, изменён на ПК: отметка держится и после второго, и после третьего apply, пока файл стоит под прежним именем', async () => {
      const file = storedFile(api, { n: 1, id: idN(1), name: 'Старое.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [file] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
      api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.docx' })
      await env.cycle()
      assert.equal((await layoutOf(id)).files[file.id].pendingMove, true)
      for (const note of ['ещё', 'и ещё']) {
        api.patchRequest(id, (pkg) => { pkg.request.notes = note })
        await env.cycle()
        assert.equal((await layoutOf(id)).files[file.id].pendingMove, true, `после apply «${note}»`)
        assert.match(card(), /на портале; изменён на ПК; ожидает переноса/)
      }
      assert.equal(read(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
    })
  })
})
