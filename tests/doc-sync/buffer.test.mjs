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

  it('cleanTemp убирает следы оборванной записи в .sync и entities', async () => {
    const dirs = makeDirs()
    try {
      const buffer = createBuffer({ root: dirs.root })
      await buffer.init()
      fs.writeFileSync(path.join(buffer.dir, '.index.json.1.ab.tmp'), 'x')
      fs.writeFileSync(path.join(buffer.entitiesDir, `.request-${uuid(1)}.json.1.ab.tmp`), 'x')
      assert.equal(await buffer.cleanTemp(), 2)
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
})
