// Правки этапа 6б по судейству (раунд 1): указатель pending.json не обходит срок повтора, повторное использование файлов из
// «9. Редакции» и «Прежних связей с реестром», оригинал рядом с правкой опознаётся после потери буфера, метка «из интернета»
// (порядок «метка → stat», повтор раз в сутки), описание отвязанной записи в архиве не затирается, поиск пропавшего файла по ID.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startFakeApi, sha256 } from './lib/fake-api.mjs'
import { makeApplyEnv, storedFile, treeOf } from './lib/helpers.mjs'
import { hashFile } from '../../clients/doc-sync/lib/download.js'

const FOLDER = 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС'
const UPLOADS = `${FOLDER}/2. Загружаемые документы`
const SECTION = `${FOLDER}/5. Основания и согласования`
const ARCHIVE = `${FOLDER}/9. Редакции/Прежние связи с реестром`
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`
const DAY = 24 * 3600 * 1000

describe('правки этапа 6б по судейству', () => {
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
  const advance = (ms) => { env.clock.value = new Date(env.clock.value.getTime() + ms) }
  const settles = () => env.log.records.filter((r) => r.event === 'request_applied' && r.reason === 'reconcile').length
  const fileCalls = () => api.calls.filter((c) => c.path.includes('/files/')).length
  const withEnv = async (opts) => {
    env.cleanup()
    env = await makeApplyEnv(api, opts)
  }

  describe('Б1: указатель — подсказка, а не обход срока', () => {
    it('410 на файле: три цикла при 304 не сводят заявку заново (ни одного reason reconcile); через сутки — одно сведение и один запрос файла', async () => {
      const gone = storedFile(api, { n: 1, id: idN(1), name: 'Нет.docx', content: 'А' })
      const ok = storedFile(api, { n: 2, id: idN(2), name: 'Есть.docx', content: 'Б' })
      api.addRequest({ n: 1051, files: [gone, ok] })
      api.setFileStatus(gone.id, 410)
      await env.cycle()
      await env.cycle() // первый шаг 0 после появления записи: указатель ещё не читался
      const before = settles()
      const calls = api.fileCalls(gone.id).length
      for (let i = 0; i < 3; i++) {
        advance(5 * 60 * 1000)
        assert.equal((await env.cycle()).outcome, 'not_modified')
      }
      assert.equal(settles(), before, 'указатель в файле есть, но срок не наступил')
      assert.equal(api.fileCalls(gone.id).length, calls)
      // Новый процесс читает тот же указатель с пунктом «retry-410» — срок по-прежнему не наступил.
      await env.restart()
      advance(5 * 60 * 1000)
      await env.cycle()
      assert.equal(settles(), before)
      advance(DAY)
      await env.cycle()
      assert.equal(settles(), before + 1)
      assert.equal(api.fileCalls(gone.id).length, calls + 1)
    })

    it('изменённый на ПК файл с переименованием на портале: «ожидает переноса» — отметка карточки, а не работа на каждый цикл', async () => {
      const edited = storedFile(api, { n: 2, id: idN(2), name: 'Старое.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [edited] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
      api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.docx' })
      await env.cycle()
      const rec = (await layoutOf(id)).files[edited.id]
      assert.equal(rec.modifiedOnPc, true)
      assert.equal(rec.pendingMove, true)
      assert.match(read(`${FOLDER}/0. Карточка заявки.md`), /на портале; изменён на ПК; ожидает переноса/)
      await env.cycle()
      const file = path.join(env.root, '.sync', 'pending.json')
      const entities = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).entities : []
      assert.deepEqual(entities, [], 'в указателе нет пункта «move» для файла сотрудника')
      const before = settles()
      for (let i = 0; i < 3; i++) {
        advance(5 * 60 * 1000)
        await env.cycle()
      }
      assert.equal(settles(), before, 'три цикла без сведений')
      assert.match(read(`${FOLDER}/0. Карточка заявки.md`), /на портале; изменён на ПК; ожидает переноса/, 'отметка осталась')
      assert.equal(read(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
    })

    it('оригинал не получить (410 на файле): срок повтора originalNextTryAt уважается, заявка не сводится каждый цикл', async () => {
      const edited = storedFile(api, { n: 2, id: idN(2), name: 'Старое.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [edited] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Старое.docx`), 'ПРАВКА СОТРУДНИКА, ДЛИННЕЕ')
      api.setFileStatus(edited.id, 410)
      await env.cycle()
      await env.cycle()
      assert.ok((await layoutOf(id)).files[edited.id].originalNextTryAt)
      const before = settles()
      for (let i = 0; i < 3; i++) {
        advance(5 * 60 * 1000)
        await env.cycle()
      }
      assert.equal(settles(), before)
    })

    it('5xx: файл повторяется через 15 минут, а не каждый цикл', async () => {
      const bad = storedFile(api, { n: 1, id: idN(1), name: 'Сбой.docx', content: 'А' })
      api.addRequest({ n: 1051, files: [bad] })
      api.fault({ match: `/files/${bad.id}`, status: 500, times: 1000 })
      await env.cycle()
      await env.cycle()
      const before = settles()
      advance(5 * 60 * 1000)
      await env.cycle()
      advance(5 * 60 * 1000)
      await env.cycle()
      assert.equal(settles(), before)
      advance(6 * 60 * 1000)
      await env.cycle()
      assert.equal(settles(), before + 1)
    })

    it('300 заявок с 410 у файла: шаг 0 не сводит ни одной после первого цикла', async () => {
      const idOf = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
      for (let i = 0; i < 300; i++) {
        const a = storedFile(api, { n: 1, id: idOf(i * 2 + 1), name: 'А.docx', content: `А${i}` })
        const b = storedFile(api, { n: 2, id: idOf(i * 2 + 2), name: 'Б.docx', content: `Б${i}` })
        api.addRequest({ n: 2000 + i, files: [a, b] })
        api.setFileStatus(b.id, 410)
      }
      await env.cycle()
      await env.cycle()
      const before = settles()
      for (let k = 0; k < 3; k++) {
        advance(5 * 60 * 1000)
        await env.cycle()
      }
      assert.equal(settles(), before)
    })
  })

  describe('Б2: файлы из «9. Редакции» и «Прежних связей» служат источником копии', () => {
    it('тот же файл вернулся под новым ID после удаления: копия из «9. Редакции», загрузки нет', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ' })
      api.patchRequest(id, (pkg) => { pkg.files = [b] })
      await env.cycle()
      assert.equal(api.downloads(b.id), 0)
      assert.equal(read(`${UPLOADS}/Смета.xlsx`), 'ОДНИ И ТЕ ЖЕ БАЙТЫ')
      assert.equal(read(`${FOLDER}/9. Редакции/Смета (до 14.12.2026).xlsx`), 'ОДНИ И ТЕ ЖЕ БАЙТЫ')
    })

    it('файл удалён в одной заявке (лежит в «9. Редакции»), такой же появился в другой: копия, загрузки нет', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ 2' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.files = [] })
      await env.cycle()
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ 2' })
      api.addRequest({ n: 1052, files: [b] })
      await env.cycle()
      assert.equal(api.downloads(b.id), 0)
      assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Смета.xlsx'), 'ОДНИ И ТЕ ЖЕ БАЙТЫ 2')
    })

    it('источник в «9. Редакции» изменён сотрудником: хеш при копировании не совпал — файл скачивается, источник помечен', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ 3' })
      const id = api.addRequest({ n: 1051, files: [a] })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.files = [] })
      await env.cycle()
      fs.writeFileSync(at(`${FOLDER}/9. Редакции/Смета (до 14.12.2026).xlsx`), 'правка сотрудника в архиве')
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Смета.xlsx', content: 'ОДНИ И ТЕ ЖЕ БАЙТЫ 3' })
      api.addRequest({ n: 1052, files: [b] })
      await env.cycle({ reconcile: async () => {} })
      assert.equal(api.downloads(b.id), 1)
      assert.equal(read('ЖК Тестовый/ООО «Тест»/ID 1052 — ДС/2. Загружаемые документы/Смета.xlsx'), 'ОДНИ И ТЕ ЖЕ БАЙТЫ 3')
      assert.equal((await layoutOf(id)).files[a.id].modifiedOnPc, true)
    })

    it('связь ДС → основной → ДС → основной: файл ДС возвращается из «Прежних связей» без загрузок; повторная отвязка не затирает архивное описание', async () => {
      const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ДОГОВОР' })
      const childFile = storedFile(api, { n: 2, id: idN(2), name: 'ДС.docx', content: 'ТЕКСТ ДС' })
      const root = api.addContract({ n: 134, type: 'dp', files: [rootFile] })
      const child = api.addContract({ n: 2168, type: 'ds_extra', parentId: root, rootId: root, files: [childFile] })
      const id = api.addRequest({ n: 1051, contractId: child })
      await env.cycle()
      const downloaded = fileCalls()
      api.patchRequest(id, (pkg) => { pkg.request.contractId = root })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.contractId = child })
      await env.cycle()
      assert.equal(fileCalls(), downloaded, 'ни одной загрузки за три смены связи')
      assert.equal(read(`${SECTION}/ДС № 2168 от 10.12.2026 (ID 2168)/ДС.docx`), 'ТЕКСТ ДС')
      assert.deepEqual(treeOf(env.root).filter((p) => /\(ID [0-9a-f]{8}\)/.test(p)), [], 'дублей с припиской ID нет')
      // Описание записи изменилось и запись отвязана снова: архивное описание не затёрто, новое лежит рядом.
      const archive = `${ARCHIVE}/ДС № 2168 от 10.12.2026 (ID 2168)`
      const firstSnapshot = read(`${archive}/0. Запись реестра.md`)
      advance(2 * DAY)
      api.patchContract(child, (pkg) => { pkg.contract.subject = 'Изменённый предмет' })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.contractId = root })
      await env.cycle()
      assert.equal(read(`${archive}/0. Запись реестра.md`), firstSnapshot, 'прежний архивный снимок цел')
      assert.match(read(`${archive}/0. Запись реестра (до 16.12.2026).md`), /Изменённый предмет/)
      assert.equal(fileCalls(), downloaded)
    })
  })

  describe('Б3: оригинал рядом с правкой опознаётся', () => {
    const origins = () => treeOf(env.root).filter((p) => p.includes('(с портала'))

    it('потеря .sync после того, как оригинал уже лежит рядом: загрузок нет, оригинал один, запись знает его путь', async () => {
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
      api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
      advance(3 * DAY)
      await env.cycle()
      assert.deepEqual(origins(), [`${UPLOADS}/Правлен (с портала 17.12.2026).docx`])
      const downloaded = api.downloads(f.id)
      fs.rmSync(path.join(env.root, '.sync'), { recursive: true })
      await env.restart()
      advance(DAY)
      await env.cycle()
      assert.equal(api.downloads(f.id), downloaded, 'лишней загрузки нет')
      assert.deepEqual(origins(), [`${UPLOADS}/Правлен (с портала 17.12.2026).docx`], 'второго оригинала нет')
      const rec = Object.values((await env.buffer.readEntity('request', [...api.state.requests.keys()][0])).layout.files)[0]
      assert.equal(rec.modifiedOnPc, true)
      assert.equal(rec.originalPath, `${UPLOADS}/Правлен (с портала 17.12.2026).docx`)
      assert.equal(read(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
    })

    it('оригинал с припиской « (ID …)» тоже опознаётся; чужой файл с похожим именем и другим содержимым оригиналом не считается', async () => {
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
      api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
      fs.writeFileSync(at(`${UPLOADS}/Правлен (с портала 01.12.2026).docx`), 'чужое содержимое')
      fs.writeFileSync(at(`${UPLOADS}/Правлен (с портала 02.12.2026) (ID a1b2c3d1).docx`), 'ОРИГИНАЛ')
      const downloaded = api.downloads(f.id)
      await env.cycle()
      assert.equal(api.downloads(f.id), downloaded)
      const rec = Object.values((await layoutOf([...api.state.requests.keys()][0])).files)[0]
      assert.equal(rec.originalPath, `${UPLOADS}/Правлен (с портала 02.12.2026) (ID a1b2c3d1).docx`)
    })

    it('замена байтов у изменённого на ПК файла, процесс убит после переноса нового оригинала на место (запись originalPlacingTo): следующий цикл принимает его, без второй загрузки и копий', async () => {
      let renames = 0
      let kill = false
      await withEnv({
        fsp: {
          ...fs.promises,
          rename: async (from, to) => {
            const result = await fs.promises.rename(from, to)
            if (kill && String(from).endsWith('.part') && String(to).includes('(с портала')) renames++
            return result
          },
          stat: async (p, ...rest) => {
            if (kill && renames === 1 && String(p).includes('(с портала')) { kill = false; throw Object.assign(new Error('процесс убит'), { code: 'EIO' }) }
            return fs.promises.stat(p, ...rest)
          },
        },
      })
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
      api.setFile(f.id, { content: 'НОВЫЕ БАЙТЫ ПОРТАЛА', etag: '"e2"' })
      api.patchRequest(id, (pkg) => { pkg.files[0].sha256 = sha256('НОВЫЕ БАЙТЫ ПОРТАЛА'); pkg.files[0].size = Buffer.byteLength('НОВЫЕ БАЙТЫ ПОРТАЛА') })
      kill = true
      const interrupted = await env.cycle()
      assert.notEqual(interrupted.outcome, 'complete')
      assert.equal(origins().length, 1, 'новый оригинал уже лежит')
      const downloaded = api.downloads(f.id)
      const done = await env.cycle()
      assert.equal(done.outcome, 'complete')
      assert.equal(api.downloads(f.id), downloaded, 'без новой загрузки')
      assert.equal(origins().length, 1, 'второй копии нет')
      const rec = (await layoutOf(id)).files[f.id]
      assert.equal(rec.sha256, sha256('НОВЫЕ БАЙТЫ ПОРТАЛА'))
      assert.ok(rec.originalPath && read(rec.originalPath) === 'НОВЫЕ БАЙТЫ ПОРТАЛА')
      assert.equal(rec.originalPlacingTo, undefined)
      assert.equal(read(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
    })

    it('процесс убит между переносом оригинала на место и записью раскладки (шаг 0): следующий цикл принимает лежащий оригинал без второй загрузки', async () => {
      let placed = false
      let kill = true
      await withEnv({
        fsp: {
          ...fs.promises,
          rename: async (from, to) => {
            const result = await fs.promises.rename(from, to)
            if (String(from).endsWith('.part') && String(to).includes('(с портала')) placed = true
            return result
          },
          stat: async (p, ...rest) => {
            if (kill && placed && String(p).includes('(с портала')) { kill = false; throw Object.assign(new Error('процесс убит'), { code: 'EIO' }) }
            return fs.promises.stat(p, ...rest)
          },
        },
      })
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Правлен.docx', content: 'ОРИГИНАЛ' })
      const id = api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      fs.writeFileSync(at(`${UPLOADS}/Правлен.docx`), 'ПРАВКА СОТРУДНИКА')
      const interrupted = await env.cycle()
      assert.equal(interrupted.errors[0]?.event, 'reconcile_failed')
      assert.equal(origins().length, 1, 'оригинал уже лежит')
      const downloaded = api.downloads(f.id)
      await env.cycle()
      assert.equal(api.downloads(f.id), downloaded)
      assert.equal(origins().length, 1)
      const rec = (await layoutOf(id)).files[f.id]
      assert.equal(rec.originalPath, `${UPLOADS}/Правлен (с портала 14.12.2026).docx`)
      assert.equal(rec.originalPlacingTo, undefined)
    })
  })

  describe('м2: архивное описание записи не затирается', () => {
    it('описание в «9. Редакции» не считается файлом программы: при занятом имени — приписка « (до <дата>)»', async () => {
      const root = api.addContract({ n: 134, type: 'dp', files: [] })
      const child = api.addContract({ n: 2168, type: 'ds_extra', parentId: root, rootId: root, files: [] })
      const id = api.addRequest({ n: 1051, contractId: child })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.contractId = root })
      await env.cycle()
      const archive = `${ARCHIVE}/ДС № 2168 от 10.12.2026 (ID 2168)`
      assert.ok(fs.existsSync(at(`${archive}/0. Запись реестра.md`)))
      fs.writeFileSync(at(`${archive}/0. Запись реестра.md`), 'заметка юриста в архивном описании')
      api.patchRequest(id, (pkg) => { pkg.request.contractId = child })
      await env.cycle()
      api.patchRequest(id, (pkg) => { pkg.request.contractId = root })
      await env.cycle()
      assert.equal(read(`${archive}/0. Запись реестра.md`), 'заметка юриста в архивном описании')
      assert.ok(fs.existsSync(at(`${archive}/0. Запись реестра (до 14.12.2026).md`)))
    })
  })

  describe('м3: метка «из интернета»', () => {
    const ZONE = ':Zone.Identifier'
    // Запись потока на NTFS меняет время изменения основного файла: подмена делает то же (+1 с).
    const ntfs = ({ fail = 0 } = {}) => {
      const written = []
      let failures = fail
      const real = fs.promises
      return {
        written,
        fsp: {
          ...real,
          writeFile: async (file, data, ...rest) => {
            if (String(file).endsWith(ZONE)) {
              if (failures > 0) { failures--; throw Object.assign(new Error('не NTFS'), { code: 'EINVAL' }) }
              written.push(String(file))
              const main = String(file).slice(0, -ZONE.length)
              const st = await real.stat(main)
              await real.utimes(main, st.atime, new Date(st.mtimeMs + 1000))
              return undefined
            }
            return real.writeFile(file, data, ...rest)
          },
        },
      }
    }

    it('метка пишется до stat: итоговое время изменения записано в раскладке, следующие циклы файл не хешируют', async () => {
      const sim = ntfs()
      let hashed = 0
      await withEnv({ fsp: sim.fsp, engine: { platform: 'win32', hash: async (file, ...rest) => { hashed++; return hashFile(file, ...rest) } } })
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      assert.equal(sim.written.length, 1)
      const rec = (await layoutOf(id)).files[f.id]
      assert.equal(Math.floor(rec.mtimeMs), Math.floor(fs.statSync(at(`${UPLOADS}/Один.docx`)).mtimeMs), 'время в раскладке — после записи метки')
      const afterFirst = hashed
      await env.cycle()
      await env.cycle()
      assert.equal(hashed, afterFirst, 'без правок файл не хешируется')
      assert.equal((await layoutOf(id)).files[f.id].modifiedOnPc, undefined)
    })

    it('сбой записи метки: motw: false в записи файла, повтор на шаге 0 раз в сутки; удался — отметка снята, время изменения обновлено', async () => {
      const sim = ntfs({ fail: 2 })
      await withEnv({ fsp: sim.fsp, engine: { platform: 'win32' } })
      const f = storedFile(api, { n: 1, id: idN(1), name: 'Один.docx', content: 'ОДИН' })
      const id = api.addRequest({ n: 1051, files: [f] })
      await env.cycle()
      let rec = (await layoutOf(id)).files[f.id]
      assert.equal(rec.motw, false)
      assert.equal(rec.motwTryAt, '2026-12-15T10:00:00.000Z')
      assert.equal(env.log.records.filter((r) => r.event === 'motw_failed').length, 1)
      const pointer = JSON.parse(fs.readFileSync(path.join(env.root, '.sync', 'pending.json'), 'utf8'))
      assert.deepEqual(pointer.entities[0].items.map((i) => i.reason), ['motw'])
      advance(60 * 60 * 1000)
      await env.cycle()
      assert.equal(env.log.records.filter((r) => r.event === 'motw_failed').length, 1, 'раньше суток не повторяется')
      advance(DAY)
      await env.cycle() // 2-я попытка: сбой
      assert.equal(env.log.records.filter((r) => r.event === 'motw_failed').length, 2)
      assert.equal((await layoutOf(id)).files[f.id].motw, false)
      advance(DAY + 60 * 1000)
      assert.equal((await env.cycle()).outcome, 'not_modified')
      rec = (await layoutOf(id)).files[f.id]
      assert.equal(rec.motw, undefined)
      assert.equal(rec.motwTryAt, undefined)
      assert.equal(sim.written.length, 1)
      assert.equal(Math.floor(rec.mtimeMs), Math.floor(fs.statSync(at(`${UPLOADS}/Один.docx`)).mtimeMs))
      assert.equal(read(`${UPLOADS}/Один.docx`), 'ОДИН')
    })
  })

  describe('м4: пропавший файл ищется по ID файла', () => {
    it('файл лежит под « (ID <8 знаков>)», а запись указывает на пустое место: принят без загрузки', async () => {
      const a = storedFile(api, { n: 1, id: idN(1), name: 'Договор.docx', content: 'ПЕРВЫЙ' })
      const b = storedFile(api, { n: 2, id: idN(2), name: 'Договор.docx', content: 'ВТОРОЙ' })
      const id = api.addRequest({ n: 1051, files: [a, b] })
      // Хеш второго файла портал не посчитал: принять его по заявленному SHA-256 нельзя, остаётся поиск по записи.
      api.patchRequest(id, (pkg) => { pkg.files[1].sha256 = null })
      await env.cycle()
      assert.equal(read(`${UPLOADS}/Договор (ID a1b2c3d2).docx`), 'ВТОРОЙ')
      const layout = structuredClone(await layoutOf(id))
      layout.files[b.id].path = `${UPLOADS}/Договор (потерян).docx`
      await env.buffer.updateLayout('request', id, layout, {})
      await env.restart()
      const downloaded = api.downloads(b.id)
      await env.cycle()
      assert.equal(api.downloads(b.id), downloaded)
      assert.equal((await layoutOf(id)).files[b.id].path, `${UPLOADS}/Договор (ID a1b2c3d2).docx`)
      assert.deepEqual(treeOf(env.root).filter((p) => p.includes('Договор')), [`${UPLOADS}/Договор (ID a1b2c3d2).docx`, `${UPLOADS}/Договор.docx`].sort())
    })
  })

})
