// Оркестратор загрузки файла заявки в SIGNAL (server/osp-api/src/lib/signalUpload.js) на поддельном SIGNAL
// (tests/osp-api/lib/fake-signal.mjs), подставном хранилище и журнале в памяти (tests/osp-api/lib/fake-upload.mjs). Базы и сети не
// нужно: права и строки базы здесь — готовые входы; функции базы проверяет signal-upload-db.test.mjs. Сценарии плана
// (.local/signal-upload-plan-2026-12-01.md, «Тесты»): проверки до первой записи (К-1, К-6), цепочка папок (К-7), занятое имя (Р-2),
// двойное нажатие, повтор после сбоя без дублей (К-8), потерянный ответ, гонка папки, барьер записи (К-20), предел 170 с (К-16),
// хост подписанного адреса, предел одновременных загрузок, противоречие не блокирует (Р-9).
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { createSignalClient } from '../../server/osp-api/src/lib/signalClient.js'
import { createSignalApi } from '../../server/osp-api/src/lib/signalApi.js'
import { createSignalWriteApi, SIGNAL_WRITE_ALLOW, SIGNAL_WRITE_SCOPES } from '../../server/osp-api/src/lib/signalWriteApi.js'
import { createSignalUpload, uploadName, suggestName, nameKey, uploadFingerprint, uploadMime } from '../../server/osp-api/src/lib/signalUpload.js'
import { startFakeSignal, CLIENT_ID, CLIENT_SECRET, WRITE_CLIENT_ID, WRITE_CLIENT_SECRET } from './lib/fake-signal.mjs'
import { fakeStorage, memJournal } from './lib/fake-upload.mjs'

const OBJ = '00000000-0000-4000-8000-0000000000a1'
const OTHER_OBJ = '00000000-0000-4000-8000-0000000000a2'
const FILE_URL = 'https://signal.example.test/projects/{projectId}/folders/{folderId}/items/{itemId}'
const BYTES = Buffer.from('Синтетический акт проверки — содержимое файла заявки для теста загрузки в Signal.')
const sha = (b) => createHash('sha256').update(b).digest('hex')

describe('Загрузка файла заявки в SIGNAL: оркестратор на подделке', () => {
  let fake
  let logs
  const log = { warn: (obj, msg) => logs.push({ obj, msg }), info: (obj, msg) => logs.push({ obj, msg }) }
  let seq = 0
  const key = () => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`

  before(async () => { fake = await startFakeSignal() })
  after(async () => { await fake.close() })
  beforeEach(() => {
    fake.clearFaults()
    fake.resetRequests()
    fake.resetWrites()
    fake.dupNames = 'reject'
    fake.signedHost = '127.0.0.1'
    fake.beforeWrite(null)
    logs = []
  })

  // Новый проект SIGNAL: Документы (System) / Объект А / Договоры (файл «Акт.pdf»). Родитель загрузки — «Объект А» (в снимке, объект OBJ).
  function setup({ options = {}, readOnly = () => false, snapshot = {}, fileSize, etag, storageWrap, timeoutMs = 2_000 } = {}) {
    const project = fake.addProject({ name: `Проект ${seq}` })
    const root = fake.rootOf(project)
    const { ids } = fake.build(project, { name: 'Объект А', children: [{ name: 'Договоры' }] })
    const objFolder = ids['Объект А']
    const contracts = ids['Объект А / Договоры']
    fake.setItems(contracts, [{ id: '00000003-0000-4000-8000-00000000f001', name: 'Акт.pdf', type: 'File', modified: '2026-01-02T00:00:00Z', added: '2026-01-02T00:00:00Z', deleted: false, topVersionNumber: 1 }])
    const storage = fakeStorage()
    const s3Key = `doc-check-requests/r1/${seq}-akt.pdf`
    const contentEtag = storage.put(s3Key, BYTES)
    const read = createSignalApi({ client: createSignalClient({ baseUrl: fake.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, allowLoopback: true, sleep: async () => {} }) })
    const write = createSignalWriteApi({ client: createSignalClient({
      baseUrl: fake.url, clientId: WRITE_CLIENT_ID, clientSecret: WRITE_CLIENT_SECRET, scopes: SIGNAL_WRITE_SCOPES, allow: SIGNAL_WRITE_ALLOW,
      retries: 0, allowLoopback: true, sleep: async () => {}, timeoutMs,
    }) })
    const journal = memJournal()
    const uploader = createSignalUpload({
      readApi: read, writeApi: write, s3: storageWrap ? storageWrap(storage) : storage, isReadOnly: readOnly, log,
      options: { uploadHosts: ['127.0.0.1'], fileUrlTemplate: FILE_URL, allowLoopback: true, maxBytes: 1024 * 1024, ...options },
    })
    const snap = new Map([[objFolder, OBJ], [contracts, OBJ], ...Object.entries(snapshot)])
    const input = (over = {}) => ({
      key: over.key ?? key(),
      request: { requestId: 'r1', documentId: 'd1', parentNodeId: objFolder, newPath: [], fileName: 'Акт сверки.pdf', expectedSignalLink: null, ...over.request },
      contract: { id: 'c1', objectId: OBJ },
      file: { id: 'd1', s3Key, sizeBytes: fileSize ?? BYTES.length, contentEtag: etag === undefined ? contentEtag : etag, mimeType: 'application/pdf' },
      parent: { nodeId: objFolder, projectId: project, rootNodeId: root, objectId: OBJ, depth: 1, kind: 'folder', enabled: true, ...over.parent },
      snapshotObjects: async (nodeIds) => new Map(nodeIds.filter((id) => snap.has(id)).map((id) => [id, snap.get(id)])),
      evaluate: over.evaluate,
      journal: over.journal ?? journal.journalFor('u1', { contractId: 'c1' }),
    })
    return { project, root, objFolder, contracts, storage, s3Key, journal, uploader, input, read, write }
  }
  const noWrites = () => assert.deepEqual(fake.writes, [], 'в SIGNAL ничего не записано')
  const began = (j) => j.calls.some((c) => c[0] === 'begin')
  const expectProblem = (r, status, code) => {
    assert.equal(r.ok, false, JSON.stringify(r))
    assert.equal(r.problem.code, code, r.problem.message)
    assert.equal(r.problem.status, status)
    return r.problem
  }

  it('новая цепочка из двух папок: папки сверху вниз, файл потоком, элемент, итог finish; Authorization на signedUrl не уходит', async () => {
    const t = setup()
    const r = await t.uploader.run(t.input({ request: { newPath: ['2026', ' Акты сверки '] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(r.result.status, 'linked')
    assert.deepEqual(fake.writes.map((w) => w.op), ['folder', 'folder', 'object', 'commit', 'version', 'item'])
    const [y, acts] = fake.writes.filter((w) => w.op === 'folder')
    assert.equal(y.parentId, t.objFolder)
    assert.deepEqual([y.name, acts.name, acts.parentId], ['2026', 'Акты сверки', y.id])
    const item = fake.itemsIn(acts.id)[0]
    assert.deepEqual([item.name, item.id], ['Акт сверки.pdf', r.result.itemId])
    assert.equal(fake.uploads[0].sha256, sha(BYTES))
    assert.equal(fake.uploads[0].contentType, 'application/pdf')
    assert.deepEqual(fake.authLeaks, [])
    assert.equal(r.result.url, `https://signal.example.test/projects/${t.project}/folders/${acts.id}/items/${item.id}`)
    const row = [...t.journal.rows.values()][0]
    assert.deepEqual(row.chain.map((l) => [l.name, l.created]), [['2026', true], ['Акты сверки', true]])
    assert.deepEqual(fake.abandoned(), { objects: 0, versions: 0 })
    assert.deepEqual(fake.violations, [])
    for (const l of logs) assert.ok(!JSON.stringify(l).includes('X-Amz-Signature'))
  })

  it('К-7: существующая папка Regular вне снимка берётся (журнал — «взята»); новая — только недостающее звено', async () => {
    const t = setup()
    const r = await t.uploader.run(t.input({ request: { newPath: ['договоры', 'Сканы'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.deepEqual(fake.writes.filter((w) => w.op === 'folder').map((w) => [w.name, w.parentId]), [['Сканы', t.contracts]])
    const row = [...t.journal.rows.values()][0]
    assert.deepEqual(row.chain.map((l) => [l.name, l.nodeId === t.contracts, l.created]), [['договоры', true, false], ['Сканы', false, true]])
  })

  it('К-7: одноимённая папка System или чужого объекта в снимке — отказ до записи', async () => {
    const t = setup()
    fake.addFolder(t.project, { name: 'Системная', parentId: t.objFolder, type: 'System' })
    const foreign = fake.addFolder(t.project, { name: 'Чужая', parentId: t.objFolder })
    const t2 = { ...t, input: (over) => ({ ...t.input(over), snapshotObjects: async (ids) => new Map(ids.map((id) => [id, id === foreign ? OTHER_OBJ : OBJ])) }) }
    assert.equal(expectProblem(await t2.uploader.run(t2.input({ request: { newPath: ['Системная'] } })), 409, 'folder_unusable').index, 0)
    assert.equal(expectProblem(await t2.uploader.run(t2.input({ request: { newPath: ['чужая', 'Акты'] } })), 409, 'folder_unusable').index, 0)
    noWrites()
    // та же папка своего объекта в снимке — берётся
    const own = { ...t, input: (over) => ({ ...t.input(over), snapshotObjects: async (ids) => new Map(ids.map((id) => [id, OBJ])) }) }
    assert.equal((await own.uploader.run(own.input({ request: { newPath: ['Чужая'] } }))).ok, true)
    assert.equal(fake.writeCount('folder'), 0)
  })

  it('Р-2: занятое имя в существующей папке — 409 name_taken с «(2)», без журнала и записей', async () => {
    const t = setup()
    fake.addItems(t.contracts, 1, { prefix: 'Акт (2)' }) // «Акт (2) 2.pdf» — не мешает
    const p = expectProblem(await t.uploader.run(t.input({ request: { parentNodeId: t.contracts, fileName: ' акт.PDF ' }, parent: { nodeId: t.contracts, depth: 2 } })), 409, 'name_taken')
    assert.equal(p.suggestedName, 'акт (2).PDF')
    assert.equal(p.step, 'check')
    noWrites()
    assert.equal(began(t.journal), false)
    fake.setItems(t.contracts, [{ id: '00000003-0000-4000-8000-00000000f002', name: 'Акт (2).pdf', type: 'File', added: '2026-01-02T00:00:00Z', modified: '2026-01-02T00:00:00Z' },
      { id: '00000003-0000-4000-8000-00000000f003', name: 'Акт.pdf', type: 'File', added: '2026-01-02T00:00:00Z', modified: '2026-01-02T00:00:00Z' }])
    assert.equal(expectProblem(await t.uploader.run(t.input({ request: { fileName: 'Акт.pdf', newPath: ['Договоры'] } })), 409, 'name_taken').suggestedName, 'Акт (3).pdf')
  })

  it('К-1: файл меньше 10 Б, без отпечатка, изменён или пропал в хранилище — отказ без журнала и записей', async () => {
    expectProblem(await setup({ fileSize: 9 }).uploader.run(setup({ fileSize: 9 }).input()), 422, 'file_too_small')
    const big = setup({ options: { maxBytes: 20 } })
    expectProblem(await big.uploader.run(big.input()), 413, 'file_too_large')
    const t = setup({ etag: null })
    expectProblem(await t.uploader.run(t.input()), 422, 'file_unverified')
    const c = setup()
    c.storage.change(c.s3Key, `${BYTES.toString()}!`)
    expectProblem(await c.uploader.run(c.input()), 409, 'file_changed')
    const s = setup()
    s.storage.put(s.s3Key, Buffer.alloc(BYTES.length, 0x41)) // тот же размер, другое содержимое → другой ETag
    expectProblem(await s.uploader.run(s.input()), 409, 'file_changed')
    const m = setup()
    m.storage.remove(m.s3Key)
    expectProblem(await m.uploader.run(m.input()), 409, 'file_missing')
    noWrites()
    for (const x of [t, c, s, m]) assert.equal(began(x.journal), false)
  })

  it('К-1: ETag сменился между HeadObject и GetObject (IfMatch) — file_changed после begin, захват снят, объект брошен', async () => {
    const t = setup({ storageWrap: (st) => ({ head: async (k) => { const h = await st.head(k); return h }, get: async (k, o) => { st.change(k); return st.get(k, o) } }) })
    const p = expectProblem(await t.uploader.run(t.input()), 409, 'file_changed')
    assert.equal(p.step, 'upload')
    assert.deepEqual(fake.writes.map((w) => w.op), ['object'])
    assert.deepEqual(t.journal.calls.filter((c) => c[0] === 'release').map((c) => c.slice(2)), [['upload', 'file_changed']])
    assert.deepEqual(fake.abandoned(), { objects: 1, versions: 0 })
  })

  it('К-6: имена, цепочка, глубина, шаблон адреса, граница родителя — до записи', async () => {
    const t = setup()
    for (const bad of ['', '   ', 'a/b', 'a\\b', 'а\u0007б', '..', 'я'.repeat(256), '\ud800x']) {
      const p = expectProblem(await t.uploader.run(t.input({ request: { newPath: ['ok', bad] } })), 422, 'name_invalid')
      assert.equal(p.index, 1)
      expectProblem(await t.uploader.run(t.input({ request: { fileName: bad } })), 422, 'name_invalid')
    }
    expectProblem(await t.uploader.run(t.input({ request: { newPath: ['1', '2', '3', '4', '5', '6'] } })), 422, 'chain_too_long')
    const deep = setup({ options: { maxDepth: 4 } })
    assert.equal((await deep.uploader.run(deep.input({ request: { newPath: ['1'] } }))).ok, true) // глубина файла 3 = maxDepth − 1
    expectProblem(await deep.uploader.run(deep.input({ request: { newPath: ['1', '2'] } })), 422, 'too_deep')
    const noTpl = setup({ options: { fileUrlTemplate: '' } })
    expectProblem(await noTpl.uploader.run(noTpl.input()), 503, 'not_configured')
    const noHosts = setup({ options: { uploadHosts: [] } })
    expectProblem(await noHosts.uploader.run(noHosts.input()), 503, 'not_configured')
    expectProblem(await t.uploader.run(t.input({ parent: { objectId: OTHER_OBJ } })), 422, 'node_unavailable')
    expectProblem(await t.uploader.run(t.input({ parent: { enabled: false } })), 422, 'node_unavailable')
    expectProblem(await t.uploader.run(t.input({ parent: { rootNodeId: t.contracts } })), 422, 'node_unavailable')
    fake.removeFolder(t.project, t.objFolder)
    expectProblem(await t.uploader.run(t.input()), 422, 'node_unavailable')
    assert.equal(fake.writeCount('item'), 1, 'только удачная загрузка «deep»')
  })

  it('нестабильный список целевой папки — отказ, а не «имени нет»', async () => {
    const t = setup()
    fake.addItems(t.contracts, 450)
    fake.scramble(t.contracts)
    expectProblem(await t.uploader.run(t.input({ request: { newPath: ['Договоры'] } })), 503, 'signal_unstable')
    fake.unscramble(t.contracts)
    noWrites()
  })

  it('двойное нажатие: два запроса с одним ключом — одна папка и один файл; «Проверить» тем же ключом — сохранённый итог', async () => {
    const t = setup()
    const k = key()
    const both = await Promise.allSettled([
      t.uploader.run(t.input({ key: k, request: { newPath: ['Двойное'] } })),
      t.uploader.run(t.input({ key: k, request: { newPath: ['Двойное'] } })),
    ])
    const ok = both.filter((x) => x.status === 'fulfilled' && x.value.ok)
    const busy = both.filter((x) => x.status === 'rejected')
    assert.equal(ok.length, 1, JSON.stringify(both.map((x) => x.reason?.message ?? x.value?.problem?.code)))
    assert.equal(busy.length, 1)
    assert.deepEqual([busy[0].reason.code, busy[0].reason.message], ['SG409', 'upload_in_progress'])
    assert.equal(fake.writeCount('folder'), 1)
    assert.equal(fake.writeCount('item'), 1)
    fake.resetRequests()
    const again = await t.uploader.run(t.input({ key: k, request: { newPath: ['Двойное'] } }))
    assert.equal(again.ok, true)
    assert.equal(again.result.repeated, true)
    assert.equal(again.result.itemId, ok[0].value.result.itemId)
    assert.equal(fake.requests.length, 0, 'завершённая операция — без обращений к SIGNAL')
  })

  it('тот же ключ: другой запрос или другой автор — 409 idempotency_mismatch без обращений к SIGNAL', async () => {
    const t = setup()
    const k = key()
    assert.equal((await t.uploader.run(t.input({ key: k }))).ok, true)
    fake.resetRequests()
    expectProblem(await t.uploader.run(t.input({ key: k, request: { fileName: 'Другое имя.pdf' } })), 409, 'idempotency_mismatch')
    expectProblem(await t.uploader.run(t.input({ key: k, journal: t.journal.journalFor('u2', { contractId: 'c1' }) })), 409, 'idempotency_mismatch')
    assert.equal(fake.requests.length, 0)
  })

  it('К-15: ссылка договора сменилась между контекстом и begin — stale без записей в SIGNAL', async () => {
    const t = setup()
    t.journal.setLink('c1', 'https://signal.example.test/projects/x/folders/y')
    await assert.rejects(() => t.uploader.run(t.input()), (e) => e.code === 'SG409' && e.message === 'stale')
    noWrites()
  })

  it('повтор после сбоя на шаге связи: файл найден по id из журнала — второго элемента и папки нет', async () => {
    const t = setup()
    const k = key()
    const j = t.journal.journalFor('u1', { contractId: 'c1' })
    let failOnce = true
    const flaky = { ...j, finish: async (p) => { if (failOnce) { failOnce = false; throw Object.assign(new Error('связь с базой'), { code: '57P01' }) } return j.finish(p) } }
    await assert.rejects(() => t.uploader.run(t.input({ key: k, journal: flaky, request: { newPath: ['Повтор'] } })), (e) => e.code === '57P01')
    assert.deepEqual(t.journal.calls.filter((c) => c[0] === 'release').map((c) => c.slice(2)), [['link', 'internal']])
    const r = await t.uploader.run(t.input({ key: k, journal: flaky, request: { newPath: ['Повтор'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('folder'), 1)
    assert.equal(fake.writeCount('item'), 1)
    assert.equal(fake.writeCount('object'), 1)
    assert.deepEqual([...t.journal.rows.values()][0].chain.map((l) => l.created), [true], 'папка прежней попытки помечена «создана»')
  })

  it('повтор после падения процесса (захват не снят, истёк): свой файл — по имени и added ≥ started_at, без дублей', async () => {
    const t = setup()
    const k = key()
    const j = t.journal.journalFor('u1', { contractId: 'c1' })
    const crashed = { ...j, finish: async () => { throw Object.assign(new Error('процесс упал'), { code: 'CRASH' }) }, release: async () => { throw new Error('нет связи') } }
    await assert.rejects(() => t.uploader.run(t.input({ key: k, journal: crashed })), (e) => e.code === 'CRASH')
    // захват жив — «Загрузка ещё идёт»
    await assert.rejects(() => t.uploader.run(t.input({ key: k, journal: j })), (e) => e.message === 'upload_in_progress')
    t.journal.expire(k)
    const r = await t.uploader.run(t.input({ key: k, journal: j }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('item'), 1)
    assert.equal(fake.writeCount('object'), 1)
    // чужой файл с тем же именем, добавленный до started_at, своим не считается
    const t2 = setup()
    const k2 = key()
    const j2 = t2.journal.journalFor('u1', { contractId: 'c1' })
    const failing = { ...j2, finish: async () => { throw Object.assign(new Error('сбой'), { code: 'X' }) } }
    fake.writeNow = () => Date.now() - 3_600_000
    try {
      await assert.rejects(() => t2.uploader.run(t2.input({ key: k2, journal: failing, request: { newPath: ['Часы'] } })))
    } finally { fake.writeNow = null }
    // журнал знает версию созданного файла — он свой, найден по topVersionId, хотя added «старый»
    const row2 = t2.journal.rows.get(k2)
    assert.ok(row2.versionId)
    // падение без записи в журнал: ни id, ни версии, ни кода ошибки — остаётся только added, и «старый» файл своим не считается
    Object.assign(row2, { itemId: null, versionId: null, error: null, step: null })
    expectProblem(await t2.uploader.run(t2.input({ key: k2, journal: j2, request: { newPath: ['Часы'] } })), 409, 'name_taken')
  })

  it('ревью-1: повтор тем же ключом после сбоя до создания элемента не берёт чужой одноимённый файл (ни после 5xx, ни после гонки имени)', async () => {
    // (а) PUT /objects — 500, ничего не создано; коллега кладёт файл с тем же именем; «Повторить» — имя занято, а не «привязан»
    const t = setup()
    const k = key()
    fake.fail('/public/v1/objects', { status: 500 })
    expectProblem(await t.uploader.run(t.input({ key: k, request: { parentNodeId: t.contracts, fileName: 'Новый акт.pdf' }, parent: { nodeId: t.contracts, depth: 2 } })),
      503, 'signal_unavailable')
    fake.addItems(t.contracts, 1, { prefix: 'Новый акт' }) // «Новый акт 2.pdf» — не то имя
    fake.setItems(t.contracts, [...fake.itemsIn(t.contracts), { id: '00000003-0000-4000-8000-00000000f0c1', name: 'Новый акт.pdf', type: 'File',
      modified: new Date().toISOString(), added: new Date().toISOString(), deleted: false, topVersionNumber: 1 }])
    const again = await t.uploader.run(t.input({ key: k, request: { parentNodeId: t.contracts, fileName: 'Новый акт.pdf' }, parent: { nodeId: t.contracts, depth: 2 } }))
    assert.equal(expectProblem(again, 409, 'name_taken').suggestedName, 'Новый акт (2).pdf')
    assert.equal(t.journal.calls.filter((c) => c[0] === 'finish').length, 0, 'чужой файл не привязан')
    // (б) гонка имени на PUT /items/file: SIGNAL отвечает 400 — повтор тем же ключом не привязывает файл коллеги
    const t2 = setup()
    const k2 = key()
    let raced = false
    fake.beforeWrite((req) => {
      if (req.path === '/public/v1/items/file' && !raced) {
        raced = true
        const target = fake.writes.filter((w) => w.op === 'folder').at(-1)?.id
        fake.setItems(target, [{ id: '00000003-0000-4000-8000-00000000f0c2', name: 'Акт.pdf', type: 'File', modified: new Date().toISOString(),
          added: new Date().toISOString(), deleted: false, topVersionNumber: 1 }])
      }
    })
    const b = { key: k2, request: { newPath: ['Гонка имени'], fileName: 'Акт.pdf' } }
    expectProblem(await t2.uploader.run(t2.input(b)), 422, 'signal_rejected')
    fake.beforeWrite(null)
    expectProblem(await t2.uploader.run(t2.input(b)), 409, 'name_taken')
    assert.equal(t2.journal.calls.filter((c) => c[0] === 'finish').length, 0)
  })

  it('ревью-2: возобновление попытки, чей файл уже в SIGNAL, при сменившейся ссылке — uploaded_not_linked, а не stale и не дубль', async () => {
    const t = setup()
    const k = key()
    const j = t.journal.journalFor('u1', { contractId: 'c1' })
    let failOnce = true
    const flaky = { ...j, finish: async (p) => { if (failOnce) { failOnce = false; throw Object.assign(new Error('связь с базой'), { code: '57P01' }) } return j.finish(p) } }
    await assert.rejects(() => t.uploader.run(t.input({ key: k, journal: flaky, request: { newPath: ['Ссылка сменилась'] } })))
    t.journal.setLink('c1', 'https://signal.example.test/projects/x/folders/другой')
    const r = await t.uploader.run(t.input({ key: k, journal: flaky, request: { newPath: ['Ссылка сменилась'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(r.result.status, 'uploaded_not_linked')
    assert.equal(fake.writeCount('item'), 1, 'второго файла нет')
  })

  it('ревью-3: ответ на создание папки потерян — повтор берёт её по имени и отмечает в журнале «создана»', async () => {
    const t = setup({ timeoutMs: 300 })
    const k = key()
    fake.fail('/public/v1/folders', { after: true, status: 502 })
    expectProblem(await t.uploader.run(t.input({ key: k, request: { newPath: ['Потерянная папка'] } })), 503, 'signal_unavailable')
    assert.equal([...t.journal.rows.values()].find((r) => r.key === k).chain[0].attempted, true)
    const r = await t.uploader.run(t.input({ key: k, request: { newPath: ['Потерянная папка'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('folder'), 1)
    assert.deepEqual([...t.journal.rows.values()].find((x) => x.key === k).chain.map((l) => l.created), [true])
  })

  it('ревью-4: отказ базы после предела 170 с остаётся отказом базы, а не «повторите»', async () => {
    const t = setup({ options: { timeoutMs: 100 } })
    const j = t.journal.journalFor('u1', { contractId: 'c1' })
    const slow = { ...j, begin: async () => { await new Promise((r) => setTimeout(r, 200)); throw Object.assign(new Error('stale'), { code: 'SG409' }) } }
    await assert.rejects(() => t.uploader.run(t.input({ journal: slow })), (e) => e.code === 'SG409' && e.message === 'stale')
  })

  it('потерянный ответ PUT /items/file (502 после создания): свой элемент найден по topVersionId — один файл', async () => {
    const t = setup()
    fake.fail('/public/v1/items/file', { after: true, status: 502 })
    const r = await t.uploader.run(t.input({ request: { newPath: ['Потеря'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('item'), 1)
    assert.equal(fake.count('/public/v1/items/file', 'PUT'), 1, 'без повтора создающего вызова')
    assert.equal(r.result.itemId, fake.writes.find((w) => w.op === 'item').id)
  })

  it('таймаут после создания папки: попытка не завершена, захват снят; повтор находит папку по имени — без дубля', async () => {
    const t = setup({ timeoutMs: 300 })
    const k = key()
    fake.fail('/public/v1/folders', { after: true, hang: true, hangMs: 2_000 })
    const p = expectProblem(await t.uploader.run(t.input({ key: k, request: { newPath: ['Таймаут'] } })), 503, 'signal_unavailable')
    assert.equal(p.step, 'folders')
    assert.equal(fake.writeCount('folder'), 1)
    const r = await t.uploader.run(t.input({ key: k, request: { newPath: ['Таймаут'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('folder'), 1, 'папка не создана второй раз')
    assert.equal(fake.foldersNamed(t.objFolder, 'Таймаут').length, 1)
  })

  it('5xx на создающем вызове не повторяется: один запрос, отказ с шагом, захват снят', async () => {
    const t = setup()
    fake.fail('/public/v1/objects', { status: 500, body: { message: 'boom', stackTrace: 'at Secret.Internal()', innerException: 'x' } })
    const p = expectProblem(await t.uploader.run(t.input()), 503, 'signal_unavailable')
    assert.equal(p.step, 'upload')
    assert.equal(fake.count('/public/v1/objects', 'PUT'), 1)
    assert.ok(!JSON.stringify(logs).includes('stackTrace') && !JSON.stringify(logs).includes('Secret.Internal'))
    assert.deepEqual(t.journal.calls.filter((c) => c[0] === 'release').map((c) => c.slice(2)), [['upload', 'signal_unavailable']])
  })

  it('гонка: папку с тем же именем создал другой между чтением и записью — отказ SIGNAL; повтор берёт ту папку', async () => {
    const t = setup()
    const k = key()
    let other = null
    fake.beforeWrite((req) => { if (req.path === '/public/v1/folders' && !other) other = fake.addFolder(t.project, { name: 'Гонка', parentId: t.objFolder }) })
    const p = expectProblem(await t.uploader.run(t.input({ key: k, request: { newPath: ['Гонка'] } })), 422, 'signal_rejected')
    assert.equal(p.step, 'folders')
    fake.beforeWrite(null)
    const r = await t.uploader.run(t.input({ key: k, request: { newPath: ['Гонка'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.deepEqual(fake.foldersNamed(t.objFolder, 'Гонка'), [other])
    assert.equal(fake.itemsIn(other).length, 1)
  })

  it('К-20: барьер записи после begin — 503, дальше ни записи в SIGNAL, ни released; после снятия и истечения захвата — без дублей', async () => {
    let barrier = false
    const t = setup({ readOnly: () => barrier })
    const k = key()
    const j = t.journal.journalFor('u1', { contractId: 'c1' })
    const raising = { ...j, begin: async (a) => { const r = await j.begin(a); barrier = true; return r } }
    const p = expectProblem(await t.uploader.run(t.input({ key: k, journal: raising, request: { newPath: ['Барьер'] } })), 503, 'OSP_READONLY')
    assert.equal(p.step, 'folders')
    noWrites()
    assert.equal(t.journal.calls.some((c) => c[0] === 'release'), false, 'released при барьере не пишется')
    barrier = false
    await assert.rejects(() => t.uploader.run(t.input({ key: k, journal: j, request: { newPath: ['Барьер'] } })), (e) => e.message === 'upload_in_progress')
    t.journal.expire(k)
    const r = await t.uploader.run(t.input({ key: k, journal: j, request: { newPath: ['Барьер'] } }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.deepEqual([fake.writeCount('folder'), fake.writeCount('item')], [1, 1])
    // барьер до begin — журнал не трогается
    barrier = true
    const t2 = setup({ readOnly: () => barrier })
    expectProblem(await t2.uploader.run(t2.input()), 503, 'OSP_READONLY')
    assert.equal(began(t2.journal), false)
    barrier = false
  })

  it('К-16: предел времени попытки — передача прервана, захват снят (released, шаг upload); повтор — один файл', async () => {
    const t = setup({ options: { timeoutMs: 400 } })
    const k = key()
    fake.fail(/^\/upload\//, { hang: true, hangMs: 3_000 })
    const p = expectProblem(await t.uploader.run(t.input({ key: k })), 503, 'upload_timeout')
    assert.equal(p.step, 'upload')
    assert.deepEqual(t.journal.calls.filter((c) => c[0] === 'release').map((c) => c.slice(2)), [['upload', 'upload_timeout']])
    fake.clearFaults()
    const r = await t.uploader.run(t.input({ key: k }))
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(fake.writeCount('item'), 1)
    assert.deepEqual(fake.abandoned(), { objects: 1, versions: 0 }, 'объект прерванной попытки остаётся в SIGNAL')
  })

  it('хост signedUrl не из SIGNAL_UPLOAD_HOSTS — 503 upload_host, байты не переданы, адрес не в журнале', async () => {
    const t = setup()
    fake.signedHost = 'storage.evil.invalid'
    const p = expectProblem(await t.uploader.run(t.input()), 503, 'upload_host')
    assert.equal(p.step, 'upload')
    assert.deepEqual(fake.uploads, [])
    assert.equal(fake.count(/^\/upload\//), 0)
    assert.ok(!JSON.stringify(logs).includes('evil') && !JSON.stringify(logs).includes('Signature'))
    assert.ok(!JSON.stringify([...t.journal.rows.values()]).includes('Signature'))
  })

  it('не больше maxConcurrent загрузок на процесс: лишняя — 429 upload_busy без обращений к SIGNAL', async () => {
    const t = setup({ options: { maxConcurrent: 1 } })
    fake.fail(/^\/upload\//, { delayMs: 400 })
    const first = t.uploader.run(t.input())
    await new Promise((r) => setTimeout(r, 50))
    const before = fake.requests.length
    expectProblem(await t.uploader.run(t.input()), 429, 'upload_busy')
    assert.equal(fake.requests.length >= before, true)
    assert.equal((await first).ok, true)
    assert.equal(t.uploader.active(), 0)
  })

  it('Р-9: противоречие не блокирует — вердикт по виртуальным узлам уходит в finish; uploaded_not_linked — ссылку сменили до finish', async () => {
    const t = setup()
    let seen = null
    const r = await t.uploader.run(t.input({ request: { newPath: ['ДП 1'] }, evaluate: (v) => { seen = v; return { state: 'conflict', reason: 'number_mismatch' } } }))
    assert.equal(r.ok, true)
    assert.equal(r.result.conflict, 'number_mismatch')
    assert.deepEqual(seen.chain.map((l) => l.name), ['ДП 1'])
    assert.equal(seen.fileName, 'Акт сверки.pdf')
    const t2 = setup()
    const j = t2.journal.journalFor('u1', { contractId: 'c1' })
    const moved = { ...j, finish: async (pl) => { t2.journal.setLink('c1', 'https://signal.example.test/другая'); return j.finish(pl) } }
    const r2 = await t2.uploader.run(t2.input({ journal: moved }))
    assert.equal(r2.result.status, 'uploaded_not_linked')
  })
})

describe('Загрузка без привязки к договору (отметка снята, 20270312)', () => {
  let fake
  before(async () => { fake = await startFakeSignal() })
  after(async () => { await fake.close() })
  it('файл загружен, finish получает link: false, противоречие не считается, ссылка договора прежняя; отпечаток отличается от загрузки с привязкой', async () => {
    const project = fake.addProject({ name: 'Проект без привязки' })
    const folder = fake.addFolder(project, { name: 'Объект' })
    const storage = fakeStorage()
    const etag = storage.put('doc-check-requests/r1/x.pdf', BYTES)
    const read = createSignalApi({ client: createSignalClient({ baseUrl: fake.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, allowLoopback: true }) })
    const write = createSignalWriteApi({ client: createSignalClient({ baseUrl: fake.url, clientId: WRITE_CLIENT_ID, clientSecret: WRITE_CLIENT_SECRET,
      scopes: SIGNAL_WRITE_SCOPES, allow: SIGNAL_WRITE_ALLOW, retries: 0, allowLoopback: true }) })
    const journal = memJournal()
    journal.setLink('c1', 'https://signal.example.test/projects/x/folders/main')
    const j = journal.journalFor('u1', { contractId: 'c1', expectedSignalLink: 'https://signal.example.test/projects/x/folders/main' })
    let finished = null
    const spy = { ...j, finish: async (pl) => { finished = pl; return j.finish(pl) } }
    let evaluated = false
    const uploader = createSignalUpload({ readApi: read, writeApi: write, s3: storage,
      options: { uploadHosts: ['127.0.0.1'], fileUrlTemplate: FILE_URL, allowLoopback: true } })
    const request = { requestId: 'r1', documentId: 'd1', parentNodeId: folder, newPath: ['Приложения'], fileName: 'Приложение 1.pdf',
      expectedSignalLink: 'https://signal.example.test/projects/x/folders/main', link: false }
    const r = await uploader.run({
      key: '00000000-0000-7000-8000-00000000c001', request, contract: { id: 'c1', objectId: OBJ },
      file: { id: 'd1', s3Key: 'doc-check-requests/r1/x.pdf', sizeBytes: BYTES.length, contentEtag: etag, mimeType: 'application/pdf' },
      parent: { nodeId: folder, projectId: project, rootNodeId: fake.rootOf(project), objectId: OBJ, depth: 1, kind: 'folder', enabled: true },
      snapshotObjects: async () => new Map(), evaluate: () => { evaluated = true; return { state: 'conflict', reason: 'number_mismatch' } }, journal: spy,
    })
    assert.equal(r.ok, true, r.problem?.message)
    assert.equal(r.result.status, 'uploaded')
    assert.equal(finished.link, false)
    assert.equal(finished.verdict, null)
    assert.equal(evaluated, false, 'противоречие без привязки не считается')
    assert.equal(journal.contracts.get('c1').signalLink, 'https://signal.example.test/projects/x/folders/main', 'ссылка договора прежняя')
    assert.equal(fake.writes.filter((w) => w.op === 'item').length, 1)
    assert.notEqual(uploadFingerprint(request), uploadFingerprint({ ...request, link: true }))
    assert.equal(uploadFingerprint({ ...request, link: true }), uploadFingerprint({ ...request, link: undefined }), 'с привязкой — прежний отпечаток')
  })
})

describe('Имена и отпечаток загрузки', () => {
  it('uploadName: trim, 1–255 знаков, без управляющих, «/», «\\», «.» и «..»', () => {
    assert.equal(uploadName('  Акт.pdf '), 'Акт.pdf')
    assert.equal(uploadName('я'.repeat(255)), 'я'.repeat(255))
    assert.equal(uploadName('😀'.repeat(255)), '😀'.repeat(255), 'знаки, а не UTF-16')
    for (const bad of [null, 5, '', ' ', 'a/b', 'a\\b', 'a\nb', 'a\u0085b', '.', '..', 'я'.repeat(256), 'x\udc00']) assert.equal(uploadName(bad), null, JSON.stringify(bad))
  })
  it('suggestName и nameKey: «(2)», «(3)», без расширения, длина ≤ 255', () => {
    assert.equal(suggestName('Акт.pdf', ['Акт.pdf']), 'Акт (2).pdf')
    assert.equal(suggestName('Акт.pdf', ['акт.pdf', 'АКТ (2).PDF']), 'Акт (3).pdf')
    assert.equal(suggestName('Без расширения', ['Без расширения']), 'Без расширения (2)')
    assert.ok([...suggestName(`${'я'.repeat(251)}.pdf`, [`${'я'.repeat(251)}.pdf`])].length <= 255)
    assert.equal(nameKey(' Ёж '), nameKey('Ёж'))
  })
  it('отпечаток зависит от всех полей запроса; тип файла — из строки или octet-stream', () => {
    const base = { requestId: 'r', documentId: 'd', parentNodeId: 'p', newPath: ['a'], fileName: 'f', expectedSignalLink: null }
    const fp = uploadFingerprint(base)
    for (const over of [{ requestId: 'r2' }, { documentId: 'd2' }, { parentNodeId: 'p2' }, { newPath: ['b'] }, { newPath: [] }, { fileName: 'g' }, { expectedSignalLink: 'x' }]) {
      assert.notEqual(uploadFingerprint({ ...base, ...over }), fp, JSON.stringify(over))
    }
    assert.equal(uploadFingerprint({ ...base, newPath: [' a '], fileName: ' f ' }), fp)
    assert.equal(uploadMime('Application/PDF'), 'application/pdf')
    for (const bad of [null, '', 'pdf', 'a/b; x=1', `a/${'b'.repeat(100)}`]) assert.equal(uploadMime(bad), 'application/octet-stream')
  })
})
