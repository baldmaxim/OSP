// Загрузка файла заявки в SIGNAL на настоящей базе (PostgreSQL 17, миграция 20270308_signal_upload) и настоящем приложении osp-api
// с поддельным SIGNAL и подставным хранилищем. Сценарии плана (К-14): права Р-4/Р-5/Р-7 (редактор, исполнитель, самоназначенный,
// чужая заявка, подрядчик; исполнитель без «Договоров» не может confirm / unlink / match), Р-1 (замена ссылки, «История»), Р-2 (занятое
// имя), Р-3 (статус заявки прежний), Р-9 (противоречие: загружено и привязано, conflict, «История»), К-1 (файл), К-15 (stale),
// двойное нажатие, повтор после сбоя без дублей, uploaded_not_linked, равенство подтверждения и финализации, гонка с обходом
// (правка signalMatch.js, К-10), проверка и откат миграции. Без PostgreSQL — skip (это не прохождение).
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { startSignalDb, signalDbSkip } from './lib/signal-db.mjs'
import { startSignalApp, nodeTree, FOLDER_FORMAT } from './lib/signal-app.mjs'
import { startFakeSignal, WRITE_CLIENT_ID, WRITE_CLIENT_SECRET } from './lib/fake-signal.mjs'
import { fakeStorage } from './lib/fake-upload.mjs'
import {
  installSignalUpload, UPLOAD_CHECK, UPLOAD_BACKUP_CHECK, UPLOAD_ROLLBACK, UPLOAD_MIGRATION, LINK_MIGRATION, LINK_CHECK, LINK_BACKUP_CHECK, LINK_ROLLBACK,
} from './lib/signal-upload-db.mjs'

const FILE_FORMAT = 'https://signal.example.test/projects/{projectId}/folders/{folderId}/items/{itemId}'
const BYTES = Buffer.from('Синтетический файл заявки: акт сверки для теста загрузки в Signal.')

describe('Загрузка файла заявки в SIGNAL: база и маршруты', { skip: signalDbSkip, timeout: 300_000 }, () => {
  let db, up, h, fake, storage
  let objA, objB, editor, executor, selfAssigned, stranger, viewer, contractor, admin
  let project, root, folderA, contractsF, existingItem, source
  let seq = 0

  const ctxUrl = (r) => `/api/signal/requests/${r}/upload`
  const post = (uid, r, body) => h.post(uid, ctxUrl(r), body)
  const body = (over = {}) => ({ documentId: over.documentId, parentNodeId: over.parentNodeId ?? folderA, newPath: over.newPath ?? [],
    fileName: over.fileName ?? `Акт ${++seq}.pdf`, idempotencyKey: over.idempotencyKey ?? randomUUID(), expectedSignalLink: over.expectedSignalLink ?? null,
    ...(over.link !== undefined ? { link: over.link } : {}) })
  // Заявка с договором и файлом: { request, contract, doc }.
  function scene({ assignees = [executor], number = null, signalLink = null, objectId = objA, file = {} } = {}) {
    const request = up.request({ objectId, assignees })
    const contract = up.contractOf(request, { number, objectId, signalLink })
    const key = `doc-check-requests/${request}/f${++seq}.pdf`
    const bytes = file.bytes ?? BYTES
    const etag = storage.put(key, bytes)
    const doc = up.document(request, { key, etag: file.etag === undefined ? etag : file.etag, size: file.size ?? bytes.length, category: file.category ?? 'general',
      name: 'Акт.pdf', ...(file.key ? { key: file.key } : {}) })
    return { request, contract, doc }
  }
  const linkOf = (contract) => up.row(`SELECT coalesce(signal_link, '') FROM public.contracts WHERE id = '${contract}'`)
  const stateOf = (contract) => up.json(`SELECT to_jsonb(x) FROM (SELECT state, reason, node_id, confirmed_by, state_version FROM osp_private.signal_contracts
    WHERE contract_id = '${contract}') x`)
  const history = (contract) => JSON.parse(up.row(`SELECT coalesce(jsonb_agg(jsonb_build_object('old', old_value, 'new', new_value, 'desc', description)
    ORDER BY changed_at), '[]') FROM public.contract_audit_log WHERE contract_id = '${contract}' AND event_type = 'signal_link'`))
  const journalRows = (contract) => JSON.parse(up.row(`SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY started_at), '[]') FROM osp_private.signal_uploads u
    WHERE contract_id = '${contract}'`))

  before(async () => {
    db = await startSignalDb()
    up = installSignalUpload(db)
    objA = db.seed.object({ name: 'Тест: объект А', code: 'АЛИЯ' })
    objB = db.seed.object({ name: 'Тест: объект Б', code: 'ЗИЛ' })
    editor = db.seed.user({ contracts: 'edit', objectIds: [objA], objectScoped: true })
    executor = up.executor({ objectIds: [objA] })
    selfAssigned = up.executor({ objectIds: [objA], docCheck: 'edit' })
    stranger = up.executor({ objectIds: [objA] })
    viewer = db.seed.user({ contracts: 'view', objectIds: [objA], objectScoped: true })
    contractor = db.seed.contractor({ objectIds: [objA] })
    admin = db.seed.admin()

    fake = await startFakeSignal()
    project = fake.addProject({ name: 'Тест: проект' })
    root = fake.rootOf(project)
    folderA = fake.addFolder(project, { name: 'Объект А' })
    contractsF = fake.addFolder(project, { name: 'Договоры', parentId: folderA })
    existingItem = '00000003-0000-4000-8000-0000000ea001'
    fake.setItems(contractsF, [{ id: existingItem, name: 'Акт.pdf', type: 'File', modified: '2026-11-01T00:00:00Z', added: '2026-11-01T00:00:00Z', deleted: false, topVersionNumber: 1 }])
    source = db.seed.source({ projectId: project, folderId: root, objectIds: [objA] })
    db.seed.snapshot(source.id, await nodeTree({ name: 'Документы', children: [
      { id: folderA, name: 'Объект А', children: [{ id: contractsF, name: 'Договоры', items: [{ id: existingItem, name: 'Акт.pdf' }] }] },
    ] }))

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
    fake.beforeWrite(null)
  })

  it('контекст: редактор, исполнитель и администратор — 200; чужой исполнитель, просмотр «Договоров» — 404; подрядчик — 403', async () => {
    const s = scene()
    for (const uid of [editor, executor, admin]) {
      const res = await h.get(uid, ctxUrl(s.request))
      assert.equal(res.statusCode, 200, `${uid}: ${res.body}`)
      const ctx = res.json()
      assert.deepEqual(Object.keys(ctx).sort(), ['contract', 'current', 'dataAt', 'filesList', 'linkChoice', 'signalLink'])
      // Файлы папки есть только у базы с 20270403 (здесь — без неё, если не включён SIGNAL_UPLOAD_ORDER=1: тот же набор на новой базе).
      assert.equal(ctx.filesList, process.env.SIGNAL_UPLOAD_ORDER === '1')
      assert.equal(ctx.contract.id, s.contract)
      assert.equal(typeof ctx.contract.displayId, 'number')
      assert.equal(ctx.current, null)
      assert.equal(res.headers['cache-control'], 'private, no-store')
    }
    for (const uid of [stranger, viewer]) assert.equal((await h.get(uid, ctxUrl(s.request))).statusCode, 404, uid)
    assert.equal((await h.get(contractor, ctxUrl(s.request))).statusCode, 403)
    assert.equal((await h.get(editor, ctxUrl(randomUUID()))).statusCode, 404)
    assert.equal((await h.get(editor, ctxUrl('не-uuid'))).statusCode, 400)
    // заявка другого объекта — вне охвата редактора и исполнителя
    const other = scene({ objectId: objB, assignees: [executor] })
    for (const uid of [editor, executor]) assert.equal((await h.get(uid, ctxUrl(other.request))).statusCode, 404)
  })

  it('папки: верхний уровень объекта и дети — только папки (без файлов и их числа), чужой родитель — 404', async () => {
    const s = scene()
    const top = await h.get(executor, `${ctxUrl(s.request)}/folders`)
    assert.equal(top.statusCode, 200, top.body)
    const items = top.json().items
    assert.deepEqual(items.map((i) => i.nodeId), [root])
    assert.deepEqual(Object.keys(items[0]).sort(), ['hasChildren', 'name', 'nodeId', 'path'])
    const kids = (await h.get(executor, `${ctxUrl(s.request)}/folders?parentId=${root}`)).json().items
    assert.deepEqual(kids.map((i) => [i.nodeId, i.hasChildren]), [[folderA, true]])
    const deeper = (await h.get(executor, `${ctxUrl(s.request)}/folders?parentId=${folderA}`)).json().items
    assert.deepEqual(deeper.map((i) => [i.name, i.hasChildren]), [['Договоры', false]], 'файл «Акт.pdf» не показан')
    assert.equal((await h.get(executor, `${ctxUrl(s.request)}/folders?parentId=${existingItem}`)).statusCode, 404)
    assert.equal((await h.get(stranger, `${ctxUrl(s.request)}/folders`)).statusCode, 404)
  })

  it('Р-7, Р-3: исполнитель (в том числе назначивший себя) загружает в новую цепочку — связь, «История», снимок; статус заявки прежний', async () => {
    const s = scene({ assignees: [selfAssigned] })
    const res = await post(selfAssigned, s.request, body({ documentId: s.doc.id, newPath: ['2026', 'Акты'], fileName: 'Акт сверки.pdf' }))
    assert.equal(res.statusCode, 200, res.body)
    const r = res.json()
    assert.equal(r.status, 'linked')
    assert.equal(r.conflict, null)
    assert.equal(r.contract.id, s.contract)
    const [y, acts] = fake.writes.filter((w) => w.op === 'folder')
    assert.deepEqual([y.parentId, acts.parentId], [folderA, y.id])
    assert.equal(r.url, `https://signal.example.test/projects/${project}/folders/${acts.id}/items/${r.itemId}`)
    assert.equal(linkOf(s.contract), r.url)
    const st = stateOf(s.contract)
    assert.deepEqual([st.state, st.reason, st.node_id, st.confirmed_by], ['verified', 'confirmed', r.itemId, selfAssigned])
    const hist = history(s.contract)
    assert.equal(hist.length, 1)
    assert.deepEqual([hist[0].old, hist[0].new.url], [null, r.url])
    assert.match(hist[0].desc, /загружен из заявки/)
    assert.equal(up.row(`SELECT status FROM public.doc_check_requests WHERE id = '${s.request}'`), 'in_progress')
    const nodes = JSON.parse(up.row(`SELECT jsonb_agg(jsonb_build_object('id', node_id, 'kind', kind, 'obj', object_id, 'path', object_path, 'seen', seen_gen = (SELECT generation FROM osp_private.signal_meta))
      ORDER BY depth) FROM osp_private.signal_nodes WHERE node_id IN ('${y.id}', '${acts.id}', '${r.itemId}')`))
    assert.deepEqual(nodes.map((n) => [n.kind, n.obj, n.seen]), [['folder', objA, true], ['folder', objA, true], ['item', objA, true]])
    const basePath = up.row(`SELECT object_path FROM osp_private.signal_nodes WHERE node_id = '${folderA}'`)
    assert.deepEqual(nodes.map((n) => n.path), [`${basePath} / 2026`, `${basePath} / 2026 / Акты`, `${basePath} / 2026 / Акты / Акт сверки.pdf`])
    const [row] = journalRows(s.contract)
    assert.deepEqual([row.status, row.item_id, row.author_id], ['linked', r.itemId, selfAssigned])
    assert.deepEqual(row.chain.map((l) => [l.name, l.created]), [['2026', true], ['Акты', true]])
    // карточка договора видит связь (редактор)
    const card = (await h.get(editor, `/api/signal/contracts/${s.contract}`)).json()
    assert.deepEqual([card.state, card.signalLink], ['verified', r.url])
  })

  it('Р-4/Р-5: исполнитель чужой заявки того же объекта — 404; без «Договоров» confirm / unlink / match — 403', async () => {
    const mine = scene({ assignees: [executor] })
    const foreign = scene({ assignees: [stranger] })
    assert.equal((await post(executor, foreign.request, body({ documentId: foreign.doc.id }))).statusCode, 404)
    assert.equal((await post(executor, mine.request, body({ documentId: foreign.doc.id }))).statusCode, 404, 'файл другой заявки')
    assert.equal(fake.writes.length, 0)
    const confirm = await h.post(executor, `/api/signal/contracts/${mine.contract}/confirm`, { nodeId: contractsF, replace: false, expectedSignalLink: null,
      expectedStateVersion: 0, idempotencyKey: randomUUID() })
    assert.equal(confirm.statusCode, 403, confirm.body)
    assert.equal((await h.post(executor, `/api/signal/contracts/${mine.contract}/unlink`, { expectedSignalLink: 'x', expectedStateVersion: 0, idempotencyKey: randomUUID() })).statusCode, 403)
    assert.equal((await h.post(executor, '/api/signal/match', { contractIds: [mine.contract] })).statusCode, 403)
    assert.equal((await h.get(executor, `/api/signal/contracts/${mine.contract}`)).statusCode, 403)
  })

  it('Р-1: ссылка договора заменяется, в «Истории» прежняя и новая; контекст показывает текущий путь', async () => {
    const old = `https://signal.example.test/projects/${project}/folders/${contractsF}`
    const s = scene({ signalLink: old })
    db.sql(`INSERT INTO osp_private.signal_contracts (contract_id, state, reason, node_id) VALUES ('${s.contract}', 'verified', 'matched', '${contractsF}')`)
    const ctx = (await h.get(editor, ctxUrl(s.request))).json()
    assert.equal(ctx.signalLink, old)
    assert.equal(ctx.current.path, up.row(`SELECT object_path FROM osp_private.signal_nodes WHERE node_id = '${contractsF}'`))
    const res = await post(editor, s.request, body({ documentId: s.doc.id, parentNodeId: contractsF, fileName: 'Новый акт.pdf', expectedSignalLink: old }))
    assert.equal(res.statusCode, 200, res.body)
    const hist = history(s.contract)
    assert.deepEqual([hist.at(-1).old.url, hist.at(-1).new.url], [old, res.json().url])
    assert.match(hist.at(-1).desc, /ссылка заменена/)
  })

  it('Р-2: занятое имя в существующей папке — 409 с «(2)», без записей в SIGNAL и в журнал', async () => {
    const s = scene()
    const res = await post(editor, s.request, body({ documentId: s.doc.id, parentNodeId: contractsF, fileName: 'акт.PDF' }))
    assert.equal(res.statusCode, 409, res.body)
    assert.deepEqual([res.json().code, res.json().suggestedName, res.json().step], ['name_taken', 'акт (2).PDF', 'check'])
    assert.equal(fake.writes.length, 0)
    assert.deepEqual(journalRows(s.contract), [])
  })

  it('К-1: ключ вне каталога, изменённый ETag, файл меньше 10 Б, неотправленный файл обсуждения — отказ без записей', async () => {
    const outside = scene({ file: { key: 'doc-check-requests/00000000-0000-4000-8000-000000000999/x.pdf' } })
    assert.equal((await post(editor, outside.request, body({ documentId: outside.doc.id }))).statusCode, 404)
    const changed = scene()
    storage.change(up.row(`SELECT s3_key FROM public.s3_documents WHERE id = '${changed.doc.id}'`))
    const r2 = await post(editor, changed.request, body({ documentId: changed.doc.id }))
    assert.deepEqual([r2.statusCode, r2.json().code], [409, 'file_changed'])
    const small = scene({ file: { bytes: Buffer.from('мало') } })
    const r3 = await post(editor, small.request, body({ documentId: small.doc.id }))
    assert.deepEqual([r3.statusCode, r3.json().code], [422, 'file_too_small'])
    const draft = scene({ file: { category: 'doc_check_chat' } })
    assert.equal((await post(editor, draft.request, body({ documentId: draft.doc.id }))).statusCode, 404, 'черновик вложения')
    up.post(draft.request, draft.doc.id)
    assert.equal((await post(editor, draft.request, body({ documentId: draft.doc.id }))).statusCode, 200, 'отправленный файл обсуждения')
    assert.equal(fake.writes.filter((w) => w.op === 'item').length, 1, 'записан только отправленный файл')
    for (const s of [outside, changed, small]) assert.deepEqual(journalRows(s.contract), [])
  })

  it('К-15: ссылку сменили между контекстом и загрузкой — 409 stale без записей в SIGNAL', async () => {
    const s = scene()
    db.sql(`UPDATE public.contracts SET signal_link = 'https://signal.example.test/projects/x/folders/y' WHERE id = '${s.contract}'`)
    const res = await post(editor, s.request, body({ documentId: s.doc.id, newPath: ['Stale'] }))
    assert.deepEqual([res.statusCode, res.json().code], [409, 'stale'])
    assert.equal(fake.writes.length, 0)
  })

  it('Р-9: папка противоречит договору — файл загружен и привязан, состояние conflict, «История» отмечает', async () => {
    const s = scene({ number: 'АЛИЯ-ДП-26-001' })
    const res = await post(editor, s.request, body({ documentId: s.doc.id, newPath: ['ДП АЛИЯ-ДП-26-002'], fileName: 'Договор.pdf' }))
    assert.equal(res.statusCode, 200, res.body)
    const r = res.json()
    assert.equal(r.status, 'linked')
    assert.equal(r.conflict.reason, 'number_mismatch')
    assert.match(r.conflict.text, /номер/)
    const st = stateOf(s.contract)
    assert.deepEqual([st.state, st.reason, st.confirmed_by], ['conflict', 'number_mismatch', editor])
    assert.match(history(s.contract).at(-1).desc, /при противоречии/)
    assert.equal(linkOf(s.contract), r.url)
  })

  it('двойное нажатие: два запроса с одним ключом — одна папка и один файл; «Проверить» тем же ключом — тот же итог', async () => {
    const s = scene()
    const b = body({ documentId: s.doc.id, newPath: ['Двойное'] })
    const [a1, a2] = await Promise.all([post(editor, s.request, b), post(editor, s.request, b)])
    // Второй запрос либо застаёт захват (409 upload_in_progress), либо приходит после итога и получает его же (repeated).
    const second = [a1, a2].find((x) => x.statusCode !== 200 || x.json().repeated) || null
    assert.ok(second, `${a1.body} | ${a2.body}`)
    if (second.statusCode !== 200) assert.deepEqual([second.statusCode, second.json().code], [409, 'upload_in_progress'])
    assert.equal([a1, a2].filter((x) => x.statusCode === 200 && !x.json().repeated).length, 1)
    assert.equal(fake.writes.filter((w) => w.op === 'folder').length, 1)
    assert.equal(fake.writes.filter((w) => w.op === 'item').length, 1)
    const again = await post(editor, s.request, b)
    assert.equal(again.statusCode, 200)
    assert.equal(again.json().repeated, true)
    assert.equal(again.json().itemId, [a1, a2].find((x) => x.statusCode === 200 && !x.json().repeated).json().itemId)
    // тот же ключ, другой запрос — 409 idempotency_mismatch
    const other = await post(editor, s.request, { ...b, fileName: 'Другое.pdf' })
    assert.deepEqual([other.statusCode, other.json().code], [409, 'idempotency_mismatch'])
  })

  it('повтор после сбоя: 5xx на создании объекта снимает захват; повтор тем же ключом — без второй папки; живой захват — upload_in_progress', async () => {
    const s = scene()
    const b = body({ documentId: s.doc.id, newPath: ['Повтор'] })
    fake.fail('/public/v1/objects', { status: 500 })
    const first = await post(editor, s.request, b)
    assert.deepEqual([first.statusCode, first.json().code, first.json().step], [503, 'signal_unavailable', 'upload'])
    let [row] = journalRows(s.contract)
    assert.deepEqual([row.status, row.step, row.error], ['open', 'upload', 'signal_unavailable'])
    assert.ok(Date.parse(row.claimed_until) <= Date.now() + 1000, 'захват снят (released)')
    // падение процесса: захват жив — другой ключ того же договора и тот же ключ — «загрузка ещё идёт»
    db.sql(`UPDATE osp_private.signal_uploads SET claimed_until = now() + interval '5 minutes' WHERE key = '${b.idempotencyKey}'`)
    assert.equal((await post(editor, s.request, b)).json().code, 'upload_in_progress')
    assert.equal((await post(editor, s.request, body({ documentId: s.doc.id }))).json().code, 'upload_in_progress')
    db.sql(`UPDATE osp_private.signal_uploads SET claimed_until = now() - interval '1 second' WHERE key = '${b.idempotencyKey}'`)
    const again = await post(editor, s.request, b)
    assert.equal(again.statusCode, 200, again.body)
    assert.equal(fake.writes.filter((w) => w.op === 'folder').length, 1)
    ;[row] = journalRows(s.contract)
    assert.deepEqual([row.status, row.chain[0].created], ['linked', true])
  })

  it('uploaded_not_linked: ссылку договора сменили, пока шла загрузка — узлы в снимке, ссылка не тронута, item_id в журнале', async () => {
    const s = scene()
    const foreign = 'https://signal.example.test/projects/x/folders/changed'
    fake.beforeWrite((req) => { if (req.path === '/public/v1/items/file') db.sql(`UPDATE public.contracts SET signal_link = '${foreign}' WHERE id = '${s.contract}'`) })
    const res = await post(editor, s.request, body({ documentId: s.doc.id, newPath: ['Не привязан'] }))
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.json().status, 'uploaded_not_linked')
    assert.equal(linkOf(s.contract), foreign)
    const [row] = journalRows(s.contract)
    assert.deepEqual([row.status, row.item_id], ['uploaded_not_linked', res.json().itemId])
    assert.equal(up.row(`SELECT count(*) FROM osp_private.signal_nodes WHERE node_id = '${res.json().itemId}'`), '1')
    assert.deepEqual(history(s.contract), [])
  })

  it('ревью-2: begin — возобновление с известным файлом (item_id) при сменившейся ссылке не stale; без файла — stale', async () => {
    const s = scene()
    const item = '00000003-0000-4000-8000-0000000ab001'
    const row = (key, itemId) => db.sql(`INSERT INTO osp_private.signal_uploads (key, author_id, request_id, document_id, contract_id, parent_node_id,
        file_name, fingerprint, prev_link, item_id, claimed_until)
      VALUES ('${key}', '${editor}', '${s.request}', '${s.doc.id}', '${s.contract}', '${folderA}', 'Акт.pdf', 'fp-${key}', '', ${itemId ? `'${itemId}'` : 'null'},
              now() - interval '1 second')`)
    row('k-with-item', item)
    row('k-no-item', null)
    db.sql(`UPDATE public.contracts SET signal_link = 'https://signal.example.test/projects/x/folders/другая' WHERE id = '${s.contract}'`)
    const begin = (key) => `SELECT osp_private.signal_upload_begin('${key}', '${s.request}', '${s.doc.id}', '${folderA}', 'Акт.pdf', '[]'::jsonb, 'fp-${key}', null, false)`
    const r = db.asJson(editor, begin('k-with-item'))
    assert.deepEqual([r.status, r.itemId], ['resumed', item])
    db.sql("UPDATE osp_private.signal_uploads SET claimed_until = now() - interval '1 second' WHERE key = 'k-with-item'")
    assert.deepEqual([db.asError(editor, begin('k-no-item'))?.code, db.asError(editor, begin('k-no-item'))?.message], ['SG409', 'stale'])
    // просмотр строки отдаёт версию и код ошибки прежней попытки — по ним ищется свой файл
    db.sql("UPDATE osp_private.signal_uploads SET version_id = '00000000-0000-4000-8000-0000000ab0f1', error = 'signal_rejected', step = 'upload' WHERE key = 'k-no-item'")
    const peek = db.asJson(editor, begin('k-no-item').replace('false)', 'true)'))
    assert.deepEqual([peek.status, peek.versionId, peek.error, peek.step], ['open', '00000000-0000-4000-8000-0000000ab0f1', 'signal_rejected', 'upload'])
    db.sql("DELETE FROM osp_private.signal_uploads WHERE key IN ('k-with-item', 'k-no-item')")
  })

  it('ревью-5: «Проверить» после завершённой загрузки — сохранённый итог, даже если папка ушла из снимка', async () => {
    const s = scene()
    const b = body({ documentId: s.doc.id, parentNodeId: contractsF, fileName: 'Повтор итога.pdf' })
    const first = await post(editor, s.request, b)
    assert.equal(first.statusCode, 200, first.body)
    db.sql(`UPDATE osp_private.signal_nodes SET seen_gen = seen_gen - 1 WHERE node_id = '${contractsF}'`)
    try {
      fake.resetRequests()
      const again = await post(editor, s.request, b)
      assert.equal(again.statusCode, 200, again.body)
      assert.deepEqual([again.json().repeated, again.json().itemId], [true, first.json().itemId])
      assert.equal(fake.requests.length, 0, 'в SIGNAL не ходили')
      // другой запрос с тем же ключом — 409 до проверок
      const other = await post(editor, s.request, { ...b, fileName: 'Другое.pdf' })
      assert.deepEqual([other.statusCode, other.json().code], [409, 'idempotency_mismatch'])
    } finally {
      db.sql(`UPDATE osp_private.signal_nodes SET seen_gen = seen_gen + 1 WHERE node_id = '${contractsF}'`)
    }
  })

  it('без привязки (link: false): файл и папки в SIGNAL и снимке, ссылка, состояние и «История» договора прежние; журнал — uploaded', async () => {
    const main = `https://signal.example.test/projects/${project}/folders/${folderA}`
    const s = scene({ signalLink: main })
    const ctx = (await h.get(executor, ctxUrl(s.request))).json()
    assert.equal(ctx.linkChoice, true)
    const res = await post(executor, s.request, body({ documentId: s.doc.id, newPath: ['Приложения'], fileName: 'Приложение 1.xlsx', expectedSignalLink: main, link: false }))
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual([res.json().status, res.json().conflict], ['uploaded', null])
    assert.equal(linkOf(s.contract), main, 'ссылка договора не тронута')
    assert.deepEqual(history(s.contract), [])
    assert.equal(stateOf(s.contract), null, 'состояние сверки не заведено')
    const [row] = journalRows(s.contract)
    assert.deepEqual([row.status, row.item_id], ['uploaded', res.json().itemId])
    assert.equal(up.row(`SELECT count(*) FROM osp_private.signal_nodes WHERE node_id = '${res.json().itemId}'`), '1', 'файл в снимке')
    assert.equal(fake.writes.filter((w) => w.op === 'item').length, 1)
    // повтор тем же ключом — тот же итог; тот же ключ с привязкой — другой запрос
    const again = await post(executor, s.request, { ...body({ documentId: s.doc.id }), idempotencyKey: row.key, newPath: ['Приложения'], fileName: 'Приложение 1.xlsx', expectedSignalLink: main, link: false })
    assert.deepEqual([again.statusCode, again.json().status, again.json().repeated], [200, 'uploaded', true])
    const other = await post(executor, s.request, { ...body({ documentId: s.doc.id }), idempotencyKey: row.key, newPath: ['Приложения'], fileName: 'Приложение 1.xlsx', expectedSignalLink: main, link: true })
    assert.deepEqual([other.statusCode, other.json().code], [409, 'idempotency_mismatch'])
  })

  it('20270312: проверка — только OK; до миграции и после отката отметки нет, без привязки — 503, с привязкой работает; повтор миграции безопасен', async () => {
    assert.doesNotMatch(db.sql(fs.readFileSync(LINK_CHECK, 'utf8')), /FAIL/)
    db.sql(fs.readFileSync(LINK_ROLLBACK, 'utf8'))
    assert.match(db.sql(fs.readFileSync(LINK_BACKUP_CHECK, 'utf8')), /^FAIL /m, 'после отката проверка видит, что итога без привязки нет')
    await h.app.signal.capability.refresh()
    const s = scene()
    assert.equal((await h.get(editor, ctxUrl(s.request))).json().linkChoice, false)
    const no = await post(editor, s.request, body({ documentId: s.doc.id, link: false }))
    assert.deepEqual([no.statusCode, no.json().code], [503, 'link_choice_unavailable'])
    assert.equal(fake.writes.length, 0, 'в SIGNAL не ходили')
    const yes = await post(editor, s.request, body({ documentId: s.doc.id, fileName: 'Основной.pdf' }))
    assert.deepEqual([yes.statusCode, yes.json().status], [200, 'linked'])
    db.sql(fs.readFileSync(LINK_MIGRATION, 'utf8'))
    db.sql(fs.readFileSync(LINK_MIGRATION, 'utf8'))
    await h.app.signal.capability.refresh()
    assert.equal((await h.get(editor, ctxUrl(s.request))).json().linkChoice, true)
    assert.doesNotMatch(db.sql(fs.readFileSync(LINK_BACKUP_CHECK, 'utf8')), /FAIL/)
  })

  it('равенство подтверждения и финализации на одной заготовке: состояние, очередь, кандидаты и «История» одного вида', async () => {
    const make = () => {
      const s = scene({ number: 'АЛИЯ-ДП-26-007' })
      db.seed.enqueue(s.contract)
      db.sql(`INSERT INTO osp_private.signal_contracts (contract_id, state, reason) VALUES ('${s.contract}', 'suggested', 'candidates');
        INSERT INTO osp_private.signal_candidates (contract_id, node_id, status, score) VALUES ('${s.contract}', '${contractsF}', 'open', 50)`)
      return s
    }
    const viaConfirm = make()
    const viaUpload = make()
    const view = (await h.get(editor, `/api/signal/contracts/${viaConfirm.contract}`)).json()
    const conf = await h.post(editor, `/api/signal/contracts/${viaConfirm.contract}/confirm`, { nodeId: existingItem, replace: false, expectedSignalLink: null,
      expectedStateVersion: view.stateVersion, ...(view.revision != null ? { expectedRevision: view.revision } : {}), idempotencyKey: randomUUID() })
    assert.equal(conf.statusCode, 200, conf.body)
    const upl = await post(editor, viaUpload.request, body({ documentId: viaUpload.doc.id, newPath: ['ДП АЛИЯ-ДП-26-007'], fileName: 'Договор.pdf' }))
    assert.equal(upl.statusCode, 200, upl.body)
    const shape = (c) => up.json(`SELECT jsonb_build_object(
        'state', (SELECT jsonb_build_object('state', state, 'reason', reason, 'confirmed', confirmed_by IS NOT NULL, 'version', state_version,
                    'checked', checked_gen = (SELECT generation FROM osp_private.signal_meta), 'fp', fingerprint IS NOT NULL)
                    FROM osp_private.signal_contracts WHERE contract_id = '${c}'),
        'queue', (SELECT count(*) FROM osp_private.signal_queue WHERE contract_id = '${c}'),
        'open', (SELECT count(*) FROM osp_private.signal_candidates WHERE contract_id = '${c}' AND status = 'open'),
        'history', (SELECT jsonb_agg(jsonb_build_object('type', event_type, 'field', field_name, 'old', old_value IS NULL, 'newKeys', (SELECT jsonb_agg(k) FROM jsonb_object_keys(new_value) k),
                    'author', changed_by_name IS NOT NULL)) FROM public.contract_audit_log WHERE contract_id = '${c}'))`)
    assert.deepEqual(shape(viaUpload.contract), shape(viaConfirm.contract))
    assert.deepEqual(shape(viaUpload.contract).state, { state: 'verified', reason: 'confirmed', confirmed: true, version: 1, checked: true, fp: true })
  })

  it('К-10: гонка с обходом — прогон без новых узлов даёт «не наблюдается», следующий с ними — снова verified:confirmed', async () => {
    const s = scene()
    const res = await post(editor, s.request, body({ documentId: s.doc.id, parentNodeId: contractsF, fileName: 'Гонка.pdf' }))
    assert.equal(res.statusCode, 200, res.body)
    const item = res.json().itemId
    const tree = (withNew) => ({ id: root, name: 'Документы', children: [{ id: folderA, name: 'Объект А', children: [{ id: contractsF, name: 'Договоры',
      items: [{ id: existingItem, name: 'Акт.pdf' }, ...(withNew ? [{ id: item, name: 'Гонка.pdf' }] : [])] }] }] })
    const runSync = async (withNew) => {
      const r = db.seed.sync({ kind: 'day', mode: 'full', roots: [{ src: source, tree: await nodeTree(tree(withNew)) }] })
      assert.ok(['ok', 'partial'].includes(r.result.status), JSON.stringify(r.result))
      db.seed.enqueue(s.contract)
      await h.tick()
    }
    await runSync(false)
    let st = stateOf(s.contract)
    assert.deepEqual([st.state, st.reason, st.node_id, st.confirmed_by], ['unverified', 'not_observed', item, editor])
    await runSync(true)
    st = stateOf(s.contract)
    assert.deepEqual([st.state, st.reason, st.node_id, st.confirmed_by], ['verified', 'confirmed', item, editor])
  })

  it('барьер записи: загрузка — 503 до любых обращений; контекст и папки читаются', async () => {
    const s = scene()
    h.setReadOnly(true)
    try {
      await new Promise((r) => setTimeout(r, 1100))
      const res = await post(editor, s.request, body({ documentId: s.doc.id }))
      assert.deepEqual([res.statusCode, res.json().code], [503, 'OSP_READONLY'])
      assert.equal((await h.get(editor, ctxUrl(s.request))).statusCode, 200)
    } finally {
      h.setReadOnly(false)
      await new Promise((r) => setTimeout(r, 1100))
    }
    assert.equal(fake.requests.length, 0)
    assert.deepEqual(journalRows(s.contract), [])
  })

  it('проверка миграции — только OK; откат сохраняет непустой журнал и выключает загрузку; повтор миграции безопасен', async () => {
    const out = db.sql(fs.readFileSync(UPLOAD_CHECK, 'utf8'))
    assert.doesNotMatch(out, /FAIL/, out)
    assert.equal((out.match(/^OK /gm) || []).length, 4, out)
    assert.doesNotMatch(db.sql(fs.readFileSync(UPLOAD_BACKUP_CHECK, 'utf8')), /FAIL/)
    const rows = Number(up.row('SELECT count(*) FROM osp_private.signal_uploads'))
    assert.ok(rows > 0)
    db.sql(fs.readFileSync(UPLOAD_ROLLBACK, 'utf8'))
    assert.equal(up.row("SELECT to_regprocedure('osp_private.signal_upload_begin(text, uuid, uuid, uuid, text, jsonb, text, text, boolean)') IS NULL"), 't')
    assert.equal(Number(up.row('SELECT count(*) FROM osp_private.signal_uploads')), rows, 'журнал не удалён')
    assert.match(db.sql(fs.readFileSync(UPLOAD_BACKUP_CHECK, 'utf8')), /^FAIL /m, 'после отката проверка видит, что функций нет')
    await h.app.signal.capability.refresh()
    const s = scene()
    assert.equal((await h.get(editor, ctxUrl(s.request))).statusCode, 503)
    db.sql(fs.readFileSync(UPLOAD_MIGRATION, 'utf8'))
    db.sql(fs.readFileSync(UPLOAD_MIGRATION, 'utf8'))
    await h.app.signal.capability.refresh()
    assert.equal((await h.get(editor, ctxUrl(s.request))).statusCode, 200)
    assert.doesNotMatch(db.sql(fs.readFileSync(UPLOAD_CHECK, 'utf8')), /FAIL/)
    // пустой журнал откат удаляет
    db.sql('DELETE FROM osp_private.signal_uploads')
    db.sql(fs.readFileSync(UPLOAD_ROLLBACK, 'utf8'))
    assert.equal(up.row("SELECT to_regclass('osp_private.signal_uploads') IS NULL"), 't')
    db.sql(fs.readFileSync(UPLOAD_MIGRATION, 'utf8'))
    await h.app.signal.capability.refresh()
  })
})
