// Окно «Загрузка в Signal» как проводник: маршрут GET /api/signal/requests/:requestId/upload/files и порядок списка папок на настоящей базе
// (PostgreSQL 17, миграции 20270301, 20270308, 20270312 и 20270403) и настоящем приложении osp-api с поддельным SIGNAL (план B3, п. 6, В7):
//   • строка файла — ровно { name, ext }, весь ответ — { items, more }: ни nodeId, ни пути, ни типа; порядок «1, 2, 10» (числа как числа);
//   • файл — как у сверки: тип «File» или без типа; ссылки, группы и удалённые не входят; папка только с подпапками — пусто;
//   • предел 500 и признак «есть ещё»; чужая заявка, чужая папка, роль без права загрузки, подрядчик, кривые параметры — отказ;
//   • исполнитель заявки видит файлы так же, как редактор (В7); список папок (/folders) файлов по-прежнему не показывает;
//   • курсор /folders — новый вид; курсор прежнего вида — 400; страницы без потерь и повторов;
//   • совместимость: база без signal_upload_files — контекст «filesList: false», маршрут файлов — 503, список папок, контекст и обе проверки
//     перед загрузкой работают (загрузка до результата — в signal-upload-db.test.mjs, он идёт и на базе без 20270403).
// Без PostgreSQL — skip (это не прохождение). Люди, объекты и файлы вымышлены.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { startSignalDb, signalDbSkip } from './lib/signal-db.mjs'
import { startSignalApp, nodeTree, FOLDER_FORMAT } from './lib/signal-app.mjs'
import { startFakeSignal, WRITE_CLIENT_ID, WRITE_CLIENT_SECRET } from './lib/fake-signal.mjs'
import { fakeStorage } from './lib/fake-upload.mjs'
import { installSignalUpload, ORDER_MIGRATION, ORDER_ROLLBACK } from './lib/signal-upload-db.mjs'

const FILE_FORMAT = 'https://signal.example.test/projects/{projectId}/folders/{folderId}/items/{itemId}'
const BYTES = Buffer.from('Синтетический файл заявки: акт сверки для теста загрузки в Signal.')
const SEP = '\u001f'

describe('Файлы папки для окна загрузки в Signal: маршрут, права, предел, порядок, старая база', { skip: signalDbSkip, timeout: 300_000 }, () => {
  let db, up, h, fake, storage
  let objA, objB, editor, executor, stranger, viewer, contractor, admin
  let project, root, folderA, contractsF, onlyFolders, many, exact500, source, seq = 0
  let request, requestB

  const base = (r) => `/api/signal/requests/${r}/upload`
  const filesUrl = (r, parent) => `${base(r)}/files${parent === undefined ? '' : `?parent=${parent}`}`
  const foldersUrl = (r, q = '') => `${base(r)}/folders${q}`
  const flush = () => h.app.signal.capability.refresh()
  // Строки файлов одной папки напрямую в снимок (служебная вставка); recompute — объект узла по границе.
  const addFiles = (parentId, rows) => {
    for (const r of rows) {
      db.sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type, version_number, deleted,
          number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
        SELECT '00000003-0000-4000-8000-${String(0xf000 + (++seq)).padStart(12, '0')}', p.project_id, p.source_id, 'item', p.node_id, ${lit(r.name)}, p.path || ' / ' || ${lit(r.name)},
          p.path_ids || p.node_id, p.depth + 1, now(), ${lit(r.type === undefined ? 'File' : r.type)}, 1, ${r.deleted ? 'true' : 'false'}, '{}'::text[], lower(${lit(r.name)}), '{}'::jsonb,
          p.first_gen, p.seen_gen, 0
        FROM osp_private.signal_nodes p WHERE p.node_id = '${parentId}'`)
    }
    db.sql(`SELECT osp_private.signal_recompute_objects(${source.id})`)
  }
  const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
  // Много однотипных файлов в папке одной вставкой (по одной psql-командой это минуты).
  const bulkFiles = (parentId, count) => db.sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type,
      version_number, deleted, number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
    SELECT gen_random_uuid(), p.project_id, p.source_id, 'item', p.node_id, 'Файл ' || g || '.pdf', p.path || ' / Файл ' || g || '.pdf', p.path_ids || p.node_id, p.depth + 1, now(), 'File',
      1, false, '{}'::text[], lower('Файл ' || g || '.pdf'), '{}'::jsonb, p.first_gen, p.seen_gen, 0
    FROM osp_private.signal_nodes p, generate_series(1, ${count}) g WHERE p.node_id = '${parentId}'`)

  before(async () => {
    db = await startSignalDb()
    up = installSignalUpload(db, { order: true })
    objA = db.seed.object({ name: 'Тест: объект А', code: 'АЛИЯ' })
    objB = db.seed.object({ name: 'Тест: объект Б', code: 'ЗИЛ' })
    editor = db.seed.user({ contracts: 'edit', objectIds: [objA], objectScoped: true })
    executor = up.executor({ objectIds: [objA] })
    stranger = up.executor({ objectIds: [objA] })
    viewer = db.seed.user({ contracts: 'view', objectIds: [objA], objectScoped: true })
    contractor = db.seed.contractor({ objectIds: [objA] })
    admin = db.seed.admin()

    fake = await startFakeSignal()
    project = fake.addProject({ name: 'Тест: проект' })
    root = fake.rootOf(project)
    folderA = fake.addFolder(project, { name: 'Объект А' })
    contractsF = fake.addFolder(project, { name: 'Договоры', parentId: folderA })
    onlyFolders = fake.addFolder(project, { name: 'Только папки', parentId: folderA })
    many = fake.addFolder(project, { name: 'Много', parentId: folderA })
    exact500 = fake.addFolder(project, { name: 'Ровно 500', parentId: folderA })
    const existing = '00000003-0000-4000-8000-0000000ea001'
    fake.setItems(contractsF, [{ id: existing, name: 'Акт.pdf', type: 'File', modified: '2026-11-01T00:00:00Z', added: '2026-11-01T00:00:00Z', deleted: false, topVersionNumber: 1 }])
    source = db.seed.source({ projectId: project, folderId: root, objectIds: [objA] })
    db.seed.snapshot(source.id, await nodeTree({ name: 'Документы', children: [
      { id: folderA, name: 'Объект А', children: [
        { id: contractsF, name: 'Договоры', items: [{ id: existing, name: 'Акт.pdf' }] },
        { id: onlyFolders, name: 'Только папки', children: [{ name: 'Вложенная 1' }, { name: 'Вложенная 2' }] },
        { id: many, name: 'Много' },
        { id: exact500, name: 'Ровно 500' },
        { name: 'Корпус 2' }, { name: 'Корпус 10' }, { name: 'Корпус 1' }, { name: 'корпус 11' },
      ] },
    ] }))
    request = up.request({ objectId: objA, assignees: [executor] })
    up.contractOf(request, { number: 'АЛИЯ-ДП-26-001', objectId: objA })
    requestB = up.request({ objectId: objB, assignees: [] })
    up.contractOf(requestB, { number: 'ЗИЛ-ДП-26-001', objectId: objB })

    // Файлы «Договоров»: числа, регистр, «ё»; без типа — файл; ссылка, группа и удалённый — не файлы.
    addFiles(contractsF, [
      { name: 'Приложение 10.pdf' }, { name: 'приложение 2.PDF' }, { name: 'Приложение 1.docx' }, { name: 'Ёлка 3.xlsx' }, { name: 'Елка 12' },
      { name: 'Без типа', type: null }, { name: 'Ссылка на файл', type: 'Link' }, { name: 'Группа файлов', type: 'Group' }, { name: 'Удалённый.pdf', deleted: true },
      { name: 'Архив.тест.ZIP' },
    ])
    bulkFiles(many, 502)
    bulkFiles(exact500, 500)
    db.sql(`SELECT osp_private.signal_recompute_objects(${source.id})`)

    storage = fakeStorage()
    h = await startSignalApp(db, {
      fake, readOnly: true,
      signal: {
        uiFileUrl: FILE_FORMAT, urlFormats: [FOLDER_FORMAT, FILE_FORMAT],
        upload: { enabled: true, clientId: WRITE_CLIENT_ID, clientSecret: WRITE_CLIENT_SECRET, hosts: ['127.0.0.1'], maxBytes: 1024 * 1024, issues: [] },
      },
      deps: { signalUpload: { s3: storage, options: { allowLoopback: true } } },
    })
  })
  after(async () => {
    await h?.close()
    await fake?.close()
    await db?.stop()
  })
  beforeEach(() => {
    fake.clearFaults()
    fake.resetRequests()
    fake.resetWrites()
  })

  it('ответ: ровно { items, more }, строка — { name, ext }; порядок «числа как числа»; без типа — файл, ссылки, группы и удалённые не входят', async () => {
    const res = await h.get(editor, filesUrl(request, contractsF))
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.headers['cache-control'], 'private, no-store')
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['items', 'more'])
    assert.equal(body.more, false)
    for (const row of body.items) assert.deepEqual(Object.keys(row), ['name', 'ext'])
    assert.deepEqual(body.items, [
      { name: 'Акт.pdf', ext: 'pdf' },
      { name: 'Архив.тест.ZIP', ext: 'zip' },
      { name: 'Без типа', ext: '' },
      { name: 'Ёлка 3.xlsx', ext: 'xlsx' },
      { name: 'Елка 12', ext: '' },
      { name: 'Приложение 1.docx', ext: 'docx' },
      { name: 'приложение 2.PDF', ext: 'pdf' },
      { name: 'Приложение 10.pdf', ext: 'pdf' },
    ])
    // Ни путей, ни идентификаторов узлов, ни типа элемента в ответе нет — ни в ключах, ни в значениях.
    assert.doesNotMatch(res.body, /nodeId|node_id|path|itemType|Объект А|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i)
  })

  it('папка с файлами и без подпапок — файлы; папка только с подпапками — пусто; список папок тех же узлов файлов не показывает', async () => {
    assert.deepEqual((await h.get(editor, filesUrl(request, onlyFolders))).json(), { items: [], more: false })
    const folders = (await h.get(editor, foldersUrl(request, `?parentId=${contractsF}`))).json()
    assert.deepEqual(folders.items, [], 'в «Договорах» нет подпапок — и файлов в списке папок нет')
    const top = (await h.get(editor, foldersUrl(request, `?parentId=${folderA}`))).json().items
    assert.deepEqual(Object.keys(top[0]).sort(), ['hasChildren', 'name', 'nodeId', 'path'], 'контракт /folders прежний')
    assert.equal(top.find((f) => f.nodeId === contractsF).hasChildren, false, 'файлы не влияют на признак подпапок')
  })

  it('порядок списка папок — «числа как числа»: Корпус 1, 2, 10, затем «корпус 11» (регистр не важен)', async () => {
    const items = (await h.get(editor, foldersUrl(request, `?parentId=${folderA}`))).json().items
    assert.deepEqual(items.map((i) => i.name), ['Договоры', 'Корпус 1', 'Корпус 2', 'Корпус 10', 'корпус 11', 'Много', 'Ровно 500', 'Только папки'])
  })

  it('предел 500: ровно 500 — без признака «есть ещё», 502 — 500 строк и признак; первые по порядку «числа как числа»', async () => {
    const exact = (await h.get(editor, filesUrl(request, exact500))).json()
    assert.deepEqual([exact.items.length, exact.more], [500, false])
    const more = (await h.get(editor, filesUrl(request, many))).json()
    assert.deepEqual([more.items.length, more.more], [500, true])
    assert.deepEqual(more.items.slice(0, 3).map((i) => i.name), ['Файл 1.pdf', 'Файл 2.pdf', 'Файл 3.pdf'])
    assert.equal(more.items.at(-1).name, 'Файл 500.pdf')
  })

  it('В7: исполнитель заявки видит те же файлы, что редактор и администратор; чужой исполнитель и просмотр «Договоров» — 404, подрядчик — 403', async () => {
    const want = (await h.get(editor, filesUrl(request, contractsF))).body
    for (const uid of [executor, admin]) {
      const res = await h.get(uid, filesUrl(request, contractsF))
      assert.equal(res.statusCode, 200, `${uid}: ${res.body}`)
      assert.equal(res.body, want)
    }
    for (const uid of [stranger, viewer]) assert.equal((await h.get(uid, filesUrl(request, contractsF))).statusCode, 404, uid)
    assert.equal((await h.get(contractor, filesUrl(request, contractsF))).statusCode, 403)
    assert.equal((await h.call(null, 'GET', filesUrl(request, contractsF))).statusCode, 401)
  })

  it('чужая заявка и чужая папка: заявка другого объекта, папка другого объекта, нет такой заявки, не папка, неизвестный узел — 404; кривые параметры — 400', async () => {
    // Исполнитель заявки объекта А — на заявку объекта Б не назначен; администратор вправе, но папка принадлежит объекту А.
    assert.equal((await h.get(executor, filesUrl(requestB, contractsF))).statusCode, 404)
    assert.equal((await h.get(editor, filesUrl(requestB, contractsF))).statusCode, 404)
    assert.equal((await h.get(admin, filesUrl(requestB, contractsF))).statusCode, 404, 'папка не объекта договора заявки')
    assert.equal((await h.get(executor, filesUrl(randomUUID(), contractsF))).statusCode, 404)
    assert.equal((await h.get(executor, filesUrl(request, randomUUID()))).statusCode, 404)
    const file = db.sql(`select node_id from osp_private.signal_nodes where kind = 'item' and name = 'Акт.pdf'`).split('\n')[0]
    assert.equal((await h.get(executor, filesUrl(request, file))).statusCode, 404, 'файл — не папка')
    assert.deepEqual((await h.get(executor, filesUrl(request, root))).json(), { items: [], more: false }, 'у корня объекта своих файлов нет')
    for (const url of [filesUrl(request), filesUrl(request, 'не-uuid'), filesUrl('не-uuid', contractsF), `${filesUrl(request, contractsF)}&parent=${contractsF}x`]) {
      assert.equal((await h.get(executor, url)).statusCode, 400, url)
    }
  })

  it('/folders: страницы по 100 без потерь и повторов, курсор — «k1…»; курсор прежнего вида и чужой — 400; обычная первая страница — как прежде', async () => {
    // 130 папок в одной: порядок «Раздел 1 … Раздел 130» (числа как числа), две страницы.
    db.sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type, version_number, deleted,
        number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
      SELECT gen_random_uuid(), p.project_id, p.source_id, 'folder', p.node_id, 'Раздел ' || g, p.path || ' / Раздел ' || g, p.path_ids || p.node_id, p.depth + 1, now(), NULL, NULL, false,
        '{}'::text[], lower('Раздел ' || g), '{}'::jsonb, p.first_gen, p.seen_gen, 0
      FROM osp_private.signal_nodes p, generate_series(1, 130) g WHERE p.node_id = '${contractsF}'`)
    db.sql(`SELECT osp_private.signal_recompute_objects(${source.id})`)
    const first = (await h.get(executor, foldersUrl(request, `?parentId=${contractsF}`))).json()
    assert.equal(first.items.length, 100)
    assert.ok(first.next.startsWith(`k1${SEP}`) && first.next.at(-37) === SEP, 'курсор — «k1», ключ, node_id')
    const second = (await h.get(executor, foldersUrl(request, `?parentId=${contractsF}&after=${encodeURIComponent(first.next)}`))).json()
    assert.equal(second.items.length, 30)
    assert.equal(second.next, null)
    const got = [...first.items, ...second.items].map((i) => i.name)
    assert.deepEqual(got, Array.from({ length: 130 }, (_, i) => `Раздел ${i + 1}`))
    // Курсор прежнего вида (путь + node_id), чужие и кривые — 400 без тела с данными; список можно прочитать с начала.
    const oldCursor = `${first.items.at(-1).path}${SEP}${first.items.at(-1).nodeId}`
    for (const bad of [oldCursor, `k9${SEP}ключ${SEP}${first.items[0].nodeId}`, 'мусор']) {
      const res = await h.get(executor, foldersUrl(request, `?parentId=${contractsF}&after=${encodeURIComponent(bad)}`))
      assert.deepEqual([res.statusCode, res.json().code], [400, 'invalid'], JSON.stringify(bad))
      assert.doesNotMatch(res.body, /Раздел/)
    }
    assert.equal((await h.get(executor, foldersUrl(request, `?parentId=${contractsF}`))).statusCode, 200)
  })

  it('старая база (без signal_upload_files): filesList: false, маршрут файлов — 503 «Список файлов недоступен»; папки, контекст и проверка имени перед загрузкой работают', async () => {
    assert.equal((await h.get(editor, base(request))).json().filesList, true, 'новая база')
    db.sql(fs.readFileSync(ORDER_ROLLBACK, 'utf8'))
    await flush()
    try {
      const ctx = await h.get(editor, base(request))
      assert.equal(ctx.statusCode, 200, ctx.body)
      assert.equal(ctx.json().filesList, false)
      const files = await h.get(editor, filesUrl(request, contractsF))
      assert.deepEqual([files.statusCode, files.json().code, files.json().error], [503, 'files_unavailable', 'Список файлов недоступен'])
      assert.doesNotMatch(files.body, /Приложение|Акт/)
      // Список папок и порядок прежние (по строке), курсор прежнего вида.
      const folders = await h.get(executor, foldersUrl(request, `?parentId=${folderA}`))
      assert.equal(folders.statusCode, 200, folders.body)
      assert.deepEqual(Object.keys(folders.json().items[0]).sort(), ['hasChildren', 'name', 'nodeId', 'path'])
      // Обе проверки перед загрузкой — контекст и папка назначения: занятое имя в живой папке → 409, неизвестная папка → 422.
      const s = { request: up.request({ objectId: objA, assignees: [executor] }) }
      s.contract = up.contractOf(s.request, { number: null, objectId: objA })
      const key = `doc-check-requests/${s.request}/f${++seq}.pdf`
      const etag = storage.put(key, BYTES)
      const doc = up.document(s.request, { key, etag, size: BYTES.length, name: 'Акт.pdf' })
      const body = (over) => ({ documentId: doc.id, parentNodeId: contractsF, newPath: [], fileName: 'акт.PDF', idempotencyKey: randomUUID(), expectedSignalLink: null, link: false, ...over })
      const taken = await h.post(executor, base(s.request), body())
      assert.deepEqual([taken.statusCode, taken.json().code, taken.json().suggestedName], [409, 'name_taken', 'акт (2).PDF'], taken.body)
      const lost = await h.post(executor, base(s.request), body({ parentNodeId: randomUUID() }))
      assert.deepEqual([lost.statusCode, lost.json().code], [422, 'node_unavailable'])
    } finally {
      db.sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
      await flush()
    }
    assert.equal((await h.get(editor, base(request))).json().filesList, true, 'после миграции возможность вернулась')
    assert.equal((await h.get(editor, filesUrl(request, contractsF))).statusCode, 200)
  })

  it('функцию убрали после пробы возможности: маршрут файлов — 503 «недоступен», а не 500', async () => {
    db.sql(fs.readFileSync(ORDER_ROLLBACK, 'utf8'))
    try {
      const res = await h.get(editor, filesUrl(request, contractsF))
      assert.deepEqual([res.statusCode, res.json().code], [503, 'files_unavailable'])
    } finally {
      db.sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
      await flush()
    }
  })
})
