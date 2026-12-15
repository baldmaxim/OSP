// Буфер (buffer.js) и атомарная запись (util.js): .sync, сущности, индекс последним, повреждённое, Windows.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createBuffer, hideDirectory } from '../../clients/doc-sync/lib/buffer.js'
import { atomicWriteFile, readJsonFile, removeStaleTemp, CorruptFileError } from '../../clients/doc-sync/lib/util.js'
import { memoryLog, makeDirs } from './lib/helpers.mjs'
import { uuid, makeRequest } from './lib/fake-api.mjs'
import { stateHash } from '../../clients/doc-sync/lib/hash.js'

const entityOf = (n) => {
  const body = makeRequest({ n })
  return { kind: 'request', id: body.request.id, hash: stateHash(body), package: { ...body, hash: stateHash(body) } }
}

describe('Атомарная запись файла', () => {
  it('пишет содержимое, не оставляет временных файлов, заменяет прежнее', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'a.json')
      await atomicWriteFile(file, '{"v":1}')
      await atomicWriteFile(file, '{"v":2}')
      assert.equal(fs.readFileSync(file, 'utf8'), '{"v":2}')
      assert.deepEqual(fs.readdirSync(dirs.dataDir), ['a.json'])
    } finally {
      dirs.cleanup()
    }
  })

  it('сбой при переименовании: прежний файл цел, временный удалён', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'a.json')
      fs.writeFileSync(file, 'старое')
      const fsp = { ...fs.promises, rename: async () => { throw Object.assign(new Error('диск'), { code: 'EIO' }) } }
      await assert.rejects(atomicWriteFile(file, 'новое', { fsp }), /диск/)
      assert.equal(fs.readFileSync(file, 'utf8'), 'старое')
      assert.deepEqual(fs.readdirSync(dirs.dataDir), ['a.json'])
    } finally {
      dirs.cleanup()
    }
  })

  it('занятый файл (EBUSY, EPERM) при переименовании повторяется и в итоге записывается', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'a.json')
      let tries = 0
      const fsp = { ...fs.promises, rename: async (...args) => {
        tries++
        if (tries < 3) throw Object.assign(new Error('занят'), { code: tries === 1 ? 'EBUSY' : 'EPERM' })
        return fs.promises.rename(...args)
      } }
      await atomicWriteFile(file, 'готово', { fsp, pause: async () => {} })
      assert.equal(tries, 3)
      assert.equal(fs.readFileSync(file, 'utf8'), 'готово')
    } finally {
      dirs.cleanup()
    }
  })

  it('removeStaleTemp убирает только следы оборванной записи', async () => {
    const dirs = makeDirs()
    try {
      fs.writeFileSync(path.join(dirs.dataDir, '.index.json.1.ab.tmp'), 'x')
      fs.writeFileSync(path.join(dirs.dataDir, 'index.json'), 'x')
      fs.writeFileSync(path.join(dirs.dataDir, 'заметка.tmp'), 'x')
      assert.equal(await removeStaleTemp(dirs.dataDir), 1)
      assert.deepEqual(fs.readdirSync(dirs.dataDir).sort(), ['index.json', 'заметка.tmp'])
      assert.equal(await removeStaleTemp(path.join(dirs.dataDir, 'нет такой')), 0)
    } finally {
      dirs.cleanup()
    }
  })

  it('readJsonFile: нет файла — null, не JSON — CorruptFileError, BOM допустим', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'x.json')
      assert.equal(await readJsonFile(file), null)
      fs.writeFileSync(file, '{ плохо')
      await assert.rejects(readJsonFile(file), CorruptFileError)
      fs.writeFileSync(file, '\ufeff{"a":1}')
      assert.deepEqual(await readJsonFile(file), { a: 1 })
    } finally {
      dirs.cleanup()
    }
  })
})

describe('Буфер .sync', () => {
  it('создаёт .sync/entities; принятая сущность хранит пакет как получен, хеш, раскладку и отметки; читается новым экземпляром', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      await buffer.writeEntity(entity)
      const file = path.join(dirs.root, '.sync', 'entities', `request-${entity.id}.json`)
      assert.ok(fs.existsSync(file))
      const record = JSON.parse(fs.readFileSync(file, 'utf8'))
      assert.deepEqual(record.package, entity.package, 'пакет — как получен')
      assert.equal(record.hash, entity.hash)
      assert.deepEqual(record.layout, { folder: null, files: {} })
      assert.deepEqual(record.marks, { missingSince: null })
      assert.equal(record.format, 1)
      assert.ok(record.acceptedAt)

      const fresh = createBuffer({ root: dirs.root })
      assert.deepEqual(await fresh.load(), { requests: 1, contracts: 0 })
      assert.equal(fresh.header('request', entity.id).hash, entity.hash)
      assert.deepEqual((await fresh.readEntity('request', entity.id)).package, entity.package)
      assert.equal(await fresh.readEntity('request', uuid(777)), null)
      assert.deepEqual(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')), [`request-${entity.id}.json`], 'временных файлов нет')
    } finally {
      dirs.cleanup()
    }
  })

  it('индекс и ETag: нет файла или он повреждён — null; сохранённый читается', async () => {
    const dirs = makeDirs()
    try {
      const log = memoryLog()
      const buffer = createBuffer({ root: dirs.root, log })
      await buffer.init()
      assert.equal(await buffer.loadIndex(), null)
      await buffer.saveIndex({ etag: '"abc"', index: { schema: 1, requests: [], contracts: [] } })
      const loaded = await buffer.loadIndex()
      assert.equal(loaded.etag, '"abc"')
      assert.deepEqual(loaded.index, { schema: 1, requests: [], contracts: [] })
      fs.writeFileSync(buffer.indexFile, '{ обрыв')
      assert.equal(await buffer.loadIndex(), null)
      assert.ok(log.records.some((r) => r.event === 'buffer_index_corrupt'))
    } finally {
      dirs.cleanup()
    }
  })

  it('повреждённая или чужая сущность пропускается при чтении и будет получена заново', async () => {
    const dirs = makeDirs()
    try {
      const log = memoryLog()
      const buffer = createBuffer({ root: dirs.root, log })
      await buffer.init()
      await buffer.load()
      const good = entityOf(1)
      const bad = entityOf(2)
      await buffer.writeEntity(good)
      await buffer.writeEntity(bad)
      fs.writeFileSync(path.join(buffer.entitiesDir, `request-${bad.id}.json`), '{"kind":"request"')
      fs.writeFileSync(path.join(buffer.entitiesDir, 'заметка.txt'), 'не сущность')
      const fresh = createBuffer({ root: dirs.root, log })
      assert.deepEqual(await fresh.load(), { requests: 1, contracts: 0 })
      assert.equal(fresh.header('request', bad.id), undefined)
      assert.equal(await fresh.readEntity('request', bad.id), null)
      assert.ok(log.records.some((r) => r.event === 'buffer_entity_corrupt'))
    } finally {
      dirs.cleanup()
    }
  })

  it('имена файлов сущностей строятся только из UUID: выход из папки невозможен', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      await assert.rejects(buffer.readEntity('request', '../../escape'), /Недопустимая сущность/)
      await assert.rejects(buffer.writeEntity({ kind: 'file', id: uuid(1), hash: 'x', package: {} }), /Недопустимая сущность/)
    } finally {
      dirs.cleanup()
    }
  })

  it('сохранённому ETag верят, только если для каждого ID индекса есть принятая сущность', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      await buffer.writeEntity(entity)
      assert.equal(buffer.consistentWith({ requests: [{ id: entity.id }], contracts: [] }), true)
      assert.equal(buffer.consistentWith({ requests: [{ id: entity.id }, { id: uuid(9) }], contracts: [] }), false)
      assert.equal(buffer.consistentWith({ requests: [], contracts: [{ id: uuid(5) }] }), false)
      assert.equal(buffer.consistentWith(null), false)
    } finally {
      dirs.cleanup()
    }
  })

  it('сохранённому ETag не верят, если у какого-либо ID сохранённого индекса есть отметка «нет на портале»', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const a = entityOf(1)
      const b = entityOf(2)
      await buffer.writeEntity(a)
      await buffer.writeEntity(b)
      const index = { requests: [{ id: a.id }, { id: b.id }], contracts: [] }
      assert.equal(buffer.consistentWith(index), true)
      await buffer.writeEntity({ ...b, marks: { missingSince: '2026-12-14T10:00:00.000Z' } })
      assert.equal(buffer.consistentWith(index), false)
      assert.equal(buffer.consistentWith({ requests: [{ id: a.id }], contracts: [] }), true, 'отметка у ID вне сохранённого индекса не мешает')
    } finally {
      dirs.cleanup()
    }
  })

  it('cleanTemp убирает следы оборванной записи в .sync и entities', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      fs.writeFileSync(path.join(buffer.dir, '.index.json.1.ab.tmp'), 'x')
      fs.writeFileSync(path.join(buffer.entitiesDir, `.request-${uuid(1)}.json.1.ab.tmp`), 'x')
      fs.writeFileSync(path.join(buffer.checkpointsDir, `.request-${uuid(1)}.json.1.ab.tmp`), 'x')
      assert.equal(await buffer.cleanTemp(), 3)
    } finally {
      dirs.cleanup()
    }
  })

  it('в Windows .sync скрывается командой attrib +H; в других системах — нет', async () => {
    const calls = []
    const execFile = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null) }
    assert.equal(await hideDirectory('D:\\Архив\\.sync', { platform: 'win32', execFile }), true)
    assert.deepEqual(calls[0].args, ['+H', 'D:\\Архив\\.sync'])
    assert.equal(calls[0].cmd, 'attrib')
    assert.equal(await hideDirectory('/x/.sync', { platform: 'linux', execFile }), false)
    assert.equal(calls.length, 1)
    assert.equal(await hideDirectory('D:\\x', { platform: 'win32', execFile: (c, a, o, cb) => cb(new Error('нет прав')) }), false, 'сбой скрытия не мешает работе')
  })

  it('state.json: базовый список исходной выгрузки сохраняется отдельно от индекса; нет файла, повреждение и чужие значения — безопасно', async () => {
    const dirs = makeDirs()
    try {
      const log = memoryLog()
      const buffer = createBuffer({ root: dirs.root, log })
      await buffer.init()
      assert.deepEqual(await buffer.loadState(), { baseline: null, baselineDone: false })
      await buffer.saveState({ baseline: { requests: [uuid(1)], contracts: [uuid(2)] }, baselineDone: true })
      assert.deepEqual(await buffer.loadState(), { baseline: { requests: [uuid(1)], contracts: [uuid(2)] }, baselineDone: true })
      assert.equal(await buffer.loadIndex(), null, 'индекс не затронут')
      fs.writeFileSync(buffer.stateFile, JSON.stringify({ baseline: { requests: [uuid(1), 'мусор', 5], contracts: 'x' }, baselineDone: 'да' }))
      assert.deepEqual(await buffer.loadState(), { baseline: { requests: [uuid(1)], contracts: [] }, baselineDone: false })
      fs.writeFileSync(buffer.stateFile, '{ обрыв')
      assert.deepEqual(await buffer.loadState(), { baseline: null, baselineDone: false })
      assert.ok(log.records.some((r) => r.event === 'buffer_state_corrupt'))
    } finally {
      dirs.cleanup()
    }
  })

  it('layoutRev: растёт при каждом принятии пакета и при updateLayout; старые записи без него считаются нулевыми', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      assert.equal((await buffer.writeEntity(entity)).layoutRev, 1)
      assert.equal((await buffer.writeEntity({ ...entity, hash: 'a'.repeat(64) })).layoutRev, 2)
      assert.equal((await buffer.updateLayout('request', entity.id, { folder: 'x', files: {} }, {})).layoutRev, 3)
      assert.equal((await buffer.readEntity('request', entity.id)).layoutRev, 3)
      // Запись прежнего формата (без layoutRev).
      const file = path.join(buffer.entitiesDir, `request-${entity.id}.json`)
      const old = JSON.parse(fs.readFileSync(file, 'utf8'))
      delete old.layoutRev
      fs.writeFileSync(file, JSON.stringify(old))
      assert.equal((await buffer.updateLayout('request', entity.id, { folder: 'y', files: {} }, {})).layoutRev, 1)
    } finally {
      dirs.cleanup()
    }
  })

  it('контрольные точки раскладки: действуют, пока layoutRev записи равен baseRev; принятие пакета и updateLayout их устаревают, устаревшая снимается с предупреждением', async () => {
    const dirs = makeDirs()
    try {
      const log = memoryLog()
      const buffer = createBuffer({ root: dirs.root, log })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      const accepted = await buffer.writeEntity({ ...entity, layout: { folder: 'принятая', files: {} } })
      assert.deepEqual(await buffer.freshestLayout('request', entity.id, accepted), { folder: 'принятая', files: {} })

      await buffer.checkpointLayout('request', entity.id, { folder: 'точка', files: { a: {} } }, { baseRev: accepted.layoutRev, targetHash: 'f'.repeat(64) })
      assert.equal((await buffer.freshestLayout('request', entity.id, accepted)).folder, 'точка')
      assert.equal((await buffer.readEntity('request', entity.id)).layout.folder, 'принятая', 'сущность контрольной точкой не меняется')
      assert.equal((await buffer.readLayout('request', entity.id)).folder, 'точка')

      // updateLayout (шаг 0) увеличивает layoutRev: точка устарела и не откатывает перенос.
      await buffer.updateLayout('request', entity.id, { folder: 'перенесённая', files: {} }, {})
      const layout = await buffer.readLayout('request', entity.id)
      assert.equal(layout.folder, 'перенесённая')
      assert.deepEqual(fs.readdirSync(buffer.checkpointsDir), [], 'устаревшая точка снята')
      const warning = log.records.find((r) => r.event === 'checkpoint_stale')
      assert.equal(warning.level, 'warn')
      assert.deepEqual([warning.kind, warning.id, warning.baseRev, warning.layoutRev], ['request', entity.id, 1, 2])

      // Принятие пакета тоже увеличивает layoutRev: точка, оставшаяся после обрыва между записью и очисткой, не подменяет итог.
      const current = await buffer.readEntity('request', entity.id)
      await buffer.checkpointLayout('request', entity.id, { folder: 'до принятия', files: {} }, { baseRev: current.layoutRev })
      const after = await buffer.writeEntity({ ...entity, layout: { folder: 'итог', files: {} } })
      assert.equal((await buffer.freshestLayout('request', entity.id, after)).folder, 'итог')
      assert.equal(log.records.filter((r) => r.event === 'checkpoint_stale').length, 2)

      assert.equal(await buffer.freshestLayout('request', uuid(99), null).then((l) => l.folder), null, 'нет ни точки, ни записи — пустая раскладка')
      await assert.rejects(buffer.checkpointLayout('request', entity.id, 'не объект', { baseRev: 1 }), /объектом/)
      await assert.rejects(buffer.checkpointLayout('request', entity.id, { files: {} }, { baseRev: -1 }), /baseRev/)
      // Повреждённая точка считается отсутствующей.
      fs.writeFileSync(path.join(buffer.checkpointsDir, `request-${entity.id}.json`), '{ обрыв')
      assert.equal((await buffer.freshestLayout('request', entity.id, after)).folder, 'итог')
    } finally {
      dirs.cleanup()
    }
  })

  it('listCheckpoints: точки сущностей, которых в буфере нет (apply нового пакета прервался), видны; устаревшие и чужие файлы — нет', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const fresh = uuid(0x71)
      await buffer.checkpointLayout('request', fresh, { folder: 'новая', files: { f: { path: 'новая/f' } } }, { baseRev: 0, targetHash: 'a'.repeat(64) })
      const accepted = await buffer.writeEntity(entityOf(2))
      await buffer.checkpointLayout('request', accepted.id, { folder: 'обновляемая', files: {} }, { baseRev: accepted.layoutRev })
      const stale = await buffer.writeEntity(entityOf(3))
      await buffer.checkpointLayout('request', stale.id, { folder: 'давняя', files: {} }, { baseRev: stale.layoutRev - 1 })
      fs.writeFileSync(path.join(buffer.checkpointsDir, 'заметка.txt'), 'не точка')
      const list = await buffer.facade().listCheckpoints()
      assert.deepEqual(list.map((p) => [p.kind, p.id, p.baseRev, p.layout.folder]).sort(), [['request', fresh, 0, 'новая'], ['request', accepted.id, 1, 'обновляемая']].sort())
      assert.equal(list.find((p) => p.id === fresh).targetHash, 'a'.repeat(64))
      assert.equal(await buffer.readEntity('request', fresh), null, 'сущности в буфере нет')
      assert.deepEqual(buffer.facade().listEntities('request').map((e) => e.id).includes(fresh), false)
      assert.equal(fs.existsSync(path.join(buffer.checkpointsDir, `request-${stale.id}.json`)), false, 'устаревшая снята при просмотре')
    } finally {
      dirs.cleanup()
    }
  })

  it('принятие пакета с expectRev не затирает правку раскладки, сделанную мимо правил посреди apply', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      const first = await buffer.writeEntity({ ...entity, expectRev: 0 })
      await buffer.updateLayout('request', entity.id, { folder: 'правка во время apply', files: {} }, { note: 1 })
      await assert.rejects(buffer.writeEntity({ ...entity, hash: 'b'.repeat(64), layout: { folder: 'итог apply', files: {} }, expectRev: first.layoutRev }), /изменена во время apply/)
      const record = await buffer.readEntity('request', entity.id)
      assert.equal(record.layout.folder, 'правка во время apply', 'правка не затёрта')
      assert.equal(record.hash, entity.hash, 'пакет не принят')
      assert.equal(record.marks.note, 1)
      await buffer.writeEntity({ ...entity, hash: 'b'.repeat(64), expectRev: record.layoutRev })
    } finally {
      dirs.cleanup()
    }
  })

  it('записи одной сущности идут по очереди: параллельные updateLayout не обгоняют друг друга, итог — последний вызов', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const entity = entityOf(1)
      await buffer.writeEntity(entity)
      const facade = buffer.facade()
      await Promise.all(Array.from({ length: 25 }, (_, i) => facade.updateLayout('request', entity.id, { folder: `v${i}`, files: {} }, { [`mark${i}`]: i })))
      const record = await buffer.readEntity('request', entity.id)
      assert.equal(record.layout.folder, 'v24')
      assert.equal(Object.keys(record.marks).filter((k) => k.startsWith('mark')).length, 25, 'все отметки сохранены: чтение-изменение-запись не теряет соседей')
      assert.equal(record.hash, entity.hash)
      assert.deepEqual(fs.readdirSync(buffer.entitiesDir), [`request-${entity.id}.json`])
    } finally {
      dirs.cleanup()
    }
  })

  it('фасад: listEntities по видам и по порядку, только чтение/правка раскладки; заморожен', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      await buffer.load()
      const a = entityOf(2)
      const b = entityOf(1)
      await buffer.writeEntity(a)
      await buffer.writeEntity(b)
      await buffer.writeEntity({ kind: 'contract', id: uuid(0x2001), hash: 'c'.repeat(64), package: { contract: { id: uuid(0x2001) } } })
      const facade = buffer.facade()
      assert.deepEqual(facade.listEntities('contract').map((e) => e.id), [uuid(0x2001)])
      assert.deepEqual(facade.listEntities('request').map((e) => e.id), [a.id, b.id].sort())
      assert.equal(facade.listEntities().length, 3)
      assert.deepEqual(Object.keys(facade.listEntities('contract')[0]).sort(), ['acceptedAt', 'hash', 'id', 'kind', 'missingSince'])
      assert.throws(() => facade.listEntities('file'), /Неизвестный вид/)
      assert.equal(Object.isFrozen(facade), true)
      assert.deepEqual(Object.keys(facade).sort(), ['listCheckpoints', 'listEntities', 'readEntity', 'readLayout', 'updateLayout'])
    } finally {
      dirs.cleanup()
    }
  })

})
