// Команда `doc-sync objects`: объекты из буфера — ID, наименование, текущая папка (ТЗ, п. 5.1; план, п. 6.3).
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { main } from '../../clients/doc-sync/lib/cli.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { formatObjects, listObjects } from '../../clients/doc-sync/lib/objects.js'
import { fakeSleep, makeDirs } from './lib/helpers.mjs'
import { TEST_KEY, startFakeApi, uuid } from './lib/fake-api.mjs'

const collector = () => { const chunks = []; return { write: (text) => { chunks.push(String(text)); return true }, text: () => chunks.join('') } }
const KING = uuid(0x40)
const NORD = uuid(0x41)

describe('Команда objects', () => {
  let api
  let dirs
  let env

  beforeEach(async () => {
    api = await startFakeApi()
    dirs = makeDirs()
    env = { OSP_DOC_SYNC_HOME: dirs.dataDir }
    const a = api.addRequest({ n: 1051 })
    const b = api.addRequest({ n: 1052 })
    const c = api.addRequest({ n: 1053 })
    api.patchRequest(a, (pkg) => { pkg.request.object = { id: KING, name: 'ЖК King & Sons', code: 'KS' } })
    api.patchRequest(b, (pkg) => { pkg.request.object = { id: KING, name: 'ЖК King & Sons', code: 'KS' } })
    api.patchRequest(c, (pkg) => { pkg.request.object = { id: NORD, name: 'Склад «Норд»', code: null } })
  })
  afterEach(async () => {
    await api.close()
    dirs.cleanup()
  })

  const writeConfig = (objectFolders) => fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ apiBase: api.baseUrl, root: dirs.root, objectFolders }))
  const fill = async () => {
    const deps = { secret: createMemorySecretStore(TEST_KEY), sleep: fakeSleep(), apiOptions: { maxPerMinute: null } }
    assert.equal(await main(['once'], { env, stdout: collector(), stderr: collector(), deps }), 0)
  }

  it('выводит ID, наименование и папку; объект из таблицы настроек — с именем папки из неё, остальные — по наименованию с подписью', async () => {
    writeConfig({ [KING]: '1. Кинг' })
    await fill()
    const out = collector()
    assert.equal(await main(['objects'], { env, stdout: out, stderr: collector() }), 0)
    const lines = out.text().split('\n')
    assert.equal(lines[0], 'ID\tНаименование\tПапка\tИсточник папки\tЗаявок')
    assert.ok(lines.includes(`${KING}\tЖК King & Sons\t1. Кинг\tнастройки\t2`), out.text())
    assert.ok(lines.includes(`${NORD}\tСклад «Норд»\tСклад «Норд»\tпо наименованию\t1`), out.text())
    assert.match(out.text(), /Для 1 объект\(ов\) папка не задана: впишите ID и имя папки в objectFolders/)
  })

  it('вывод совпадает с тем, куда apply на самом деле кладёт заявки; после правки настроек папка в выводе другая', async () => {
    writeConfig({ [KING]: '1. Кинг' })
    await fill()
    assert.ok(fs.existsSync(path.join(dirs.root, '1. Кинг')), 'заявки объекта лежат в папке из таблицы')
    assert.ok(fs.existsSync(path.join(dirs.root, 'Склад «Норд»')), 'остальные — по наименованию')
    writeConfig({ [KING]: '1. Кинг', [NORD]: '2. Норд' })
    const out = collector()
    await main(['objects'], { env, stdout: out, stderr: collector() })
    assert.ok(out.text().includes(`${NORD}\tСклад «Норд»\t2. Норд\tнастройки\t1`))
    assert.ok(!out.text().includes('папка не задана'))
  })

  it('команда только читает: ключ не нужен, замок и status.json не создаются, буфер не меняется', async () => {
    writeConfig({})
    await fill()
    const entities = fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).sort()
    const statusBefore = fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8')
    const out = collector()
    assert.equal(await main(['objects'], { env, stdout: out, stderr: collector(), deps: { secret: { load: async () => assert.fail('ключ не нужен') } } }), 0)
    assert.deepEqual(fs.readdirSync(path.join(dirs.root, '.sync', 'entities')).sort(), entities)
    assert.equal(fs.existsSync(path.join(dirs.root, '.sync', 'doc-sync.lock')), false)
    assert.equal(fs.readFileSync(path.join(dirs.dataDir, 'status.json'), 'utf8'), statusBefore)
  })

  it('пустой буфер — понятная подсказка и код 0; аргументы не принимаются', async () => {
    writeConfig({})
    const out = collector()
    assert.equal(await main(['objects'], { env, stdout: out, stderr: collector() }), 0)
    assert.match(out.text(), /В буфере нет заявок с объектами/)
    const err = collector()
    assert.equal(await main(['objects', 'лишнее'], { env, stdout: collector(), stderr: err }), 2)
    assert.equal(formatObjects([]), out.text())
  })

  it('listObjects: объекты без записи в таблице сортируются по наименованию, затем по ID; заявки без объекта пропускаются', async () => {
    writeConfig({})
    const lone = api.addRequest({ n: 1054 })
    api.patchRequest(lone, (pkg) => { pkg.request.object = null })
    await fill()
    const { createBuffer } = await import('../../clients/doc-sync/lib/buffer.js')
    const buffer = createBuffer({ root: dirs.root })
    await buffer.load()
    const objects = await listObjects({ config: { objectFolders: {} }, buffer: buffer.facade() })
    assert.deepEqual(objects.map((o) => o.name), ['ЖК King & Sons', 'Склад «Норд»'])
    assert.deepEqual(objects.map((o) => o.requests), [2, 1])
  })
})
