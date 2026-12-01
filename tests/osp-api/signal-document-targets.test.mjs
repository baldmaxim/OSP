import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FOLDER_FORMAT, folderUrl, nodeTree, startSignalApp } from './lib/signal-app.mjs'
import { signalDbSkip, startSignalDb } from './lib/signal-db.mjs'

const MIGRATION = '20270301_signal_document_targets'
const sql = (subdir, file) => readFileSync(new URL(`../../migration/${subdir}/${file}`, import.meta.url), 'utf8')

describe('Signal: выбор документа и дерево по снимку', { skip: signalDbSkip, timeout: 120_000 }, () => {
  let db, h, editor, viewer, contractor, dp, ds, oldLink, source, foreignRoot
  let company, dpFolder, signedFolder, dpFile, dsFile, deletedId, otherNumberFile

  const picker = (contractId, query = {}, uid = editor) => h.get(uid, `/api/signal/folders?${new URLSearchParams({ contractId, ...query })}`)
  const card = (id) => h.get(editor, `/api/signal/contracts/${id}`).then((res) => {
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  })
  const decision = (current, nodeId) => ({
    nodeId, replace: !!current.signalLink, expectedSignalLink: current.signalLink, expectedStateVersion: current.stateVersion,
    ...(current.revision != null && { expectedRevision: current.revision }), idempotencyKey: crypto.randomUUID(),
  })
  const confirm = (id, body, uid = editor) => h.post(uid, `/api/signal/contracts/${id}/confirm`, body)

  before(async () => {
    db = await startSignalDb()
    const a = db.seed.object({ name: 'Тестовый объект А' })
    const b = db.seed.object({ name: 'Закрытый объект Б' })
    const cp = db.seed.counterparty({ name: 'ООО Пример' })
    editor = db.seed.user({ contracts: 'edit', objectIds: [a], objectScoped: true })
    viewer = db.seed.user({ contracts: 'view', objectIds: [a] })
    contractor = db.seed.contractor({ objectIds: [a] })
    source = db.seed.source({ objectIds: [a] })
    const number = 'СУ-2-ИНДЖ-И-Э021-14'
    dp = db.seed.contract({ number: `№ ${number}`, objectId: a, counterparties: [cp] })
    ds = db.seed.contract({ number: 'ДС №1', objectId: a, parent: dp, recordType: 'ds_extra' })
    const numberFolder = `Договор N${number}`
    const snap = db.seed.snapshot(source.id, await nodeTree({ name: 'Договоры подряда', children: [
      { name: 'ООО Пример', items: [{ name: 'Реквизиты.pdf' }], children: [
        { name: numberFolder, children: [
          { name: 'Основной договор', items: [{ name: 'Подписанный.pdf' }, { name: 'Удалённый.pdf', deleted: true }] },
          { name: 'ДС 1', items: [{ name: 'Скан ДС.pdf' }] },
          { name: 'ДС 2', items: [{ name: 'Другой ДС.pdf' }] },
        ] },
        { name: 'Договор №А-12345', items: [{ name: 'Другой договор.pdf' }] },
      ] },
    ] }))
    const path = `Договоры подряда / ООО Пример / ${numberFolder}`
    company = snap.ids['Договоры подряда / ООО Пример']
    dpFolder = snap.ids[path]
    signedFolder = snap.ids[`${path} / Основной договор`]
    dpFile = snap.ids[`${path} / Основной договор / Подписанный.pdf`]
    deletedId = snap.ids[`${path} / Основной договор / Удалённый.pdf`]
    dsFile = snap.ids[`${path} / ДС 1 / Скан ДС.pdf`]
    otherNumberFile = snap.ids['Договоры подряда / ООО Пример / Договор №А-12345 / Другой договор.pdf']
    oldLink = db.seed.contract({ number: 'А-12345', objectId: a, signalLink: folderUrl(source.projectId, company) })
    const secret = db.seed.source({ objectIds: [b] })
    foreignRoot = db.seed.snapshot(secret.id, { name: 'Закрытая ветка', items: [{ name: 'Закрытый.pdf' }] }).rootId

    db.sql(sql('yandex', `${MIGRATION}.sql`))
    assert.doesNotMatch(db.sql(sql('yandex', `${MIGRATION}.check.sql`)), /FAIL/)
    assert.doesNotMatch(db.sql(sql('backup/checks', '20270228_signal_integration.sql')), /FAIL/)
    assert.doesNotMatch(db.sql(sql('backup/checks', `${MIGRATION}.sql`)), /FAIL/)
    const fileFormat = `${FOLDER_FORMAT}/items/{itemId}`
    h = await startSignalApp(db, { signal: { uiFileUrl: fileFormat, urlFormats: [FOLDER_FORMAT, fileFormat] } })
  })

  after(async () => { await h?.close(); await db?.stop() })

  it('очередь и ручной /match предлагают файлы ДП и ДС по ближайшему номеру в ветке', async () => {
    const tick = await h.tick()
    assert.ok(tick.total >= 3 && !tick.error, JSON.stringify(tick))
    const current = await card(dp)
    assert.equal(current.targetPicker, true)
    assert.equal(current.fileConfirmAvailable, true)
    assert.deepEqual(current.candidates.map((n) => [n.nodeId, n.kind]), [[dpFile, 'item']])
    assert.deepEqual((await card(ds)).candidates.map((n) => n.nodeId), [dsFile])
    const { sources } = db.sqlJson('SELECT osp_private.signal_document_sources()')
    assert.ok(sources.find((s) => s.id === source.id).knownFolderIds.includes(signedFolder))
    assert.equal((await card(oldLink)).reason, 'choose_document')
    const res = await h.post(editor, '/api/signal/match', { contractIds: [dp, ds] })
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(new Set(res.json().items.map((n) => `${n.kind}:${n.nodeId}`)), new Set([`item:${dpFile}`, `item:${dsFile}`]))
  })

  it('дерево показывает вложенные ветки в охвате и постранично выдаёт файлы', async () => {
    const roots = await picker(dp, { view: 'tree' })
    assert.equal(roots.statusCode, 200, roots.body)
    assert.deepEqual(roots.json().items.map((n) => [n.nodeId, n.selectable]), [[source.folderId, false]])
    const group = (await picker(dp, { view: 'tree', parentId: source.folderId })).json().items.find((n) => n.nodeId === company)
    assert.equal(group.hasChildren, true)
    assert.equal(group.selectable, false, 'группировка с договорами и реквизитами не выбирается')
    const branches = (await picker(dp, { view: 'tree', parentId: dpFolder, limit: 2 })).json()
    const next = (await picker(dp, { view: 'tree', parentId: dpFolder, limit: 2, after: branches.next })).json()
    assert.deepEqual([...branches.items, ...next.items].map((n) => n.name).sort(), ['ДС 1', 'ДС 2', 'Основной договор'])
    const file = (await picker(dp, { view: 'tree', parentId: signedFolder })).json().items
    assert.deepEqual(file.map((n) => [n.nodeId, n.selectable]), [[dpFile, true]])
    const search = (await picker(dp, { view: 'search', q: 'ООО Пример' })).json().items
    assert.ok(search.some((n) => n.nodeId === dpFile) && search.every((n) => n.selectable))
    assert.equal((await picker(dp, { view: 'tree', parentId: foreignRoot })).statusCode, 404)
    assert.equal((await picker(dp, { view: 'tree' }, viewer)).statusCode, 403)
    assert.equal((await picker(dp, { view: 'tree' }, contractor)).statusCode, 403)
  })

  it('без формата адреса файла предлагает только его непосредственную папку', async () => {
    const foldersOnly = await startSignalApp(db, { signal: { uiFileUrl: '', urlFormats: [FOLDER_FORMAT] } })
    try {
      const res = await foldersOnly.post(editor, '/api/signal/match', { contractIds: [dp] })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().items[0].nodeId, signedFolder)
    } finally { await foldersOnly.close() }
  })

  it('подтверждает папку с файлом и заменяет связь полным URL выбранного PDF', async () => {
    const view = await card(dp)
    const group = await confirm(dp, decision(view, company))
    assert.equal(group.json().code, 'choose_document', group.body)
    assert.equal((await confirm(dp, decision(view, deletedId))).statusCode, 409)
    assert.equal((await confirm(dp, decision(view, otherNumberFile))).json().code, 'hard_conflict')
    const dir = await confirm(dp, decision(view, signedFolder))
    assert.equal(dir.statusCode, 200, dir.body)
    assert.equal(dir.json().signalLink, folderUrl(source.projectId, signedFolder))
    const body = decision(await card(dp), dpFile)
    const result = await confirm(dp, body)
    assert.equal(result.statusCode, 200, result.body)
    const url = `${folderUrl(source.projectId, signedFolder)}/items/${dpFile}`
    assert.equal(result.json().signalLink, url)
    assert.equal((await card(dp)).node.kind, 'item')
    assert.deepEqual((await confirm(dp, body)).json(), result.json())
    assert.equal(db.sql(`SELECT count(*) FROM public.contract_audit_log WHERE contract_id = '${dp}' AND event_type = 'signal_link'`), '2')
  })

  it('откат сохраняет уже записанную ссылку', async () => {
    const saved = (await card(dp)).signalLink
    db.sql(sql('rollback', `${MIGRATION}_rollback.sql`))
    assert.equal(db.sql(`SELECT signal_link FROM public.contracts WHERE id = '${dp}'`), saved)
    await h.app.signal.capability.refresh()
    assert.equal(h.app.signal.capability.active(), true)
    assert.equal(h.app.signal.capability.documentTargets(), false)
  })
})
