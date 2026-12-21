// Порядок «как в Signal» и файлы папки для окна загрузки (миграция 20270403_signal_upload_files_order) на настоящей базе (PostgreSQL 17):
//   • ключ osp_private.signal_order_key — IMMUTABLE; «1, 2, 10, 11», «ё» = «е», регистр и нули слева не важны, длинные числа, пустое имя;
//   • все шесть выдач (папки загрузки, выбор документа, поиск папки, карточка договора, дерево разметки, папки без объекта) идут по ключу;
//     ничьи — по node_id; на границе страницы строки не теряются и не повторяются;
//   • курсор списка папок загрузки — «k1»-вид, прежний вид — SG422; сигнатуры и права функций до и после миграции совпадают, а на
//     «нейтральных» именах (без цифр и заглавных) ответы старой и новой функции равны — менялся только порядок;
//   • файлы папки: {name, ext}, правило «файл» — как у сверки (тип «File» или без типа), удалённые и ссылки не входят, предел 500;
//   • проверка миграции, проверка для прода и откат (прежние тела, новые функции удалены).
// Без PostgreSQL — skip (это не прохождение). Люди, объекты и имена вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startSignalDb, signalDbSkip } from './lib/signal-db.mjs'
import { installSignalUpload, ORDER_MIGRATION, ORDER_CHECK, ORDER_BACKUP_CHECK, ORDER_ROLLBACK } from './lib/signal-upload-db.mjs'

const SIX = ['signal_upload_folders', 'signal_targets', 'signal_folders_search', 'signal_contract_view', 'signal_tree', 'signal_unassigned']
const SEP = '\u001f'
// Текст SQL со знаком chr(31) внутри строки (psql не любит его в тексте запроса).
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
// «k1», знак 31, ключ, знак 31, node_id — новый курсор списка папок загрузки; «путь, знак 31, node_id» — прежний.
const isNewCursor = (c) => typeof c === 'string' && c.startsWith(`k1${SEP}`) && c.at(-37) === SEP && UUID.test(c.slice(-36))
const isOldCursor = (c) => typeof c === 'string' && !c.startsWith(`k1${SEP}`) && c.at(-37) === SEP && UUID.test(c.slice(-36)) && !c.slice(0, -37).includes(SEP)
const text = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''").replaceAll(SEP, "' || chr(31) || '")}'`)

describe('Порядок «как в Signal»: ключ имени, шесть выдач, файлы папки (20270403)', { skip: signalDbSkip, timeout: 600_000 }, () => {
  let db, up
  let objA, objB, editor, executor, admin, request, contract
  let src, snap, srcMulti
  let before6 // сигнатуры, права и ответы на нейтральных именах — до миграции
  const sql = (t) => db.sql(t)
  const ids = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const id = (path) => snap.ids[path]
  const BASE = 'Документы / Объект А'
  const P = `${BASE} / Папки`
  const NEUTRAL = `${BASE} / Нейтральная`

  // Дерево источника: «Папки» — подпапки с цифрами, регистром, «ё» и ничьей, файлы; «Секции» — корпуса для поиска; «Нейтральная» — имена без цифр и заглавных.
  const FOLDER_NAMES = ['11', '10', '2', '1', 'Б', 'а', 'В', 'Ёлка', 'елка 12', 'Елка 3', 'Акт', 'акт']
  const FOLDERS_ORDER = ['1', '2', '10', '11', 'а', 'акт', 'Акт', 'Б', 'В', 'Ёлка', 'Елка 3', 'елка 12']
  const FILE_NAMES = ['Файл 10.pdf', 'файл 2.pdf', 'Файл 1.pdf', 'Ёж 5', 'еж 40.xlsx']
  const FILES_ORDER = ['Ёж 5', 'еж 40.xlsx', 'Файл 1.pdf', 'файл 2.pdf', 'Файл 10.pdf']

  const uploadFolders = (uid, parent, after, limit) => db.asJson(uid, `select osp_private.signal_upload_folders(${text(request)}, ${text(parent)}, ${text(after)}, ${limit})`)
  const uploadFiles = (uid, parent) => db.asJson(uid, `select osp_private.signal_upload_files(${text(request)}, ${text(parent)})`)
  const targets = (uid, { q = null, parent = null, after = null, limit = 100 } = {}) => db.asJson(uid, `select osp_private.signal_targets(${text(contract)}, ${text(q)}, ${text(parent)}, ${text(after)}, ${limit})`)
  const search = (uid, { q = null, after = null, limit = 50 } = {}) => db.asJson(uid, `select osp_private.signal_folders_search(${text(contract)}, ${text(q)}, ${text(after)}, ${limit})`)
  const view = (uid, node, limit = 200) => db.asJson(uid, `select osp_private.signal_contract_view(${text(contract)}, ${text(node)}, ${limit})`)
  const tree = (uid, { source = src.id, parent = null, q = null, after = null, limit = 100 } = {}) => db.asJson(uid, `select osp_private.signal_tree(${source}, ${text(parent)}, ${text(q)}, ${text(after)}, ${limit})`)
  const unassigned = (uid, { after = null, limit = 50 } = {}) => db.asJson(uid, `select osp_private.signal_unassigned(${srcMulti.id}, ${text(after)}, ${limit})`)
  // Все страницы по курсору: [страница, …]; бесконечный курсор — ошибка.
  const pages = (call) => {
    const out = []
    let after = null
    for (let i = 0; i < 30; i++) {
      const r = call(after)
      out.push(r)
      if (!r.next) return out
      after = r.next
    }
    throw new Error('курсор не кончается')
  }
  const names = (rows, key = 'name') => rows.map((r) => r[key])
  const signatures = () => JSON.parse(sql(`SELECT jsonb_object_agg(p.proname, jsonb_build_object(
      'args', pg_get_function_identity_arguments(p.oid), 'ret', p.prorettype::regtype::text, 'acl', coalesce(p.proacl::text, ''), 'secdef', p.prosecdef,
      'config', coalesce(p.proconfig, '{}'), 'volatile', p.provolatile))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'osp_private' AND p.proname IN (${SIX.map((f) => `'${f}'`).join(',')})`).split('\n').at(-1))

  before(async () => {
    db = await startSignalDb()
    up = installSignalUpload(db, { order: false })
    objA = db.seed.object({ name: 'Тест: объект А', code: 'АЛИЯ' })
    objB = db.seed.object({ name: 'Тест: объект Б', code: 'ЗИЛ' })
    editor = db.seed.user({ contracts: 'edit', objectIds: [objA], objectScoped: true })
    admin = db.seed.admin()
    executor = up.executor({ objectIds: [objA] })
    request = up.request({ objectId: objA, assignees: [executor] })
    contract = up.contractOf(request, { number: 'АЛИЯ-ДП-26-001', objectId: objA })
    src = db.seed.source({ objectIds: [objA] })
    // Ничья «Акт» / «акт»: порядок — по node_id (у «акт» он меньше).
    const folder = (name, extra = {}) => ({ name, ...extra })
    snap = db.seed.snapshot(src.id, {
      name: 'Документы',
      children: [{
        name: 'Объект А',
        children: [
          {
            name: 'Папки',
            children: FOLDER_NAMES.map((n) => folder(n, n === 'акт' ? { id: ids(7001) } : n === 'Акт' ? { id: ids(7002) } : {})),
            items: FILE_NAMES.map((n) => ({ name: n })),
          },
          { name: 'Секции', children: ['Корпус 10', 'Корпус 2', 'Корпус 1'].map((n) => folder(n, { items: [{ name: `Акт ${n}.pdf` }] })) },
          { name: 'Нейтральная', children: ['гамма', 'альфа', 'бета'].map((n) => folder(n)), items: [{ name: 'эпсилон.pdf' }, { name: 'дельта.pdf' }] },
          // Только подпапки, без файлов.
          { name: 'Только папки', children: [folder('вложенная 1'), folder('вложенная 2')] },
        ],
      }],
    })
    // Договор связан с папкой объекта (карточка договора раскрывает связанный узел и его потомков).
    sql(`INSERT INTO osp_private.signal_contracts (contract_id, state, reason, node_id) VALUES ('${contract}', 'verified', 'matched', '${id(BASE)}')`)
    // Корень с двумя объектами: неразмеченные подпапки — «папки без объекта».
    srcMulti = db.seed.source({ objectIds: [objA, objB] })
    db.seed.snapshot(srcMulti.id, { name: 'Общий корень', children: ['Н 10', 'Н 2', 'Н 1', 'Н 11'].map((n) => ({ name: n })) }, { generation: 1 })
    before6 = {
      signatures: signatures(),
      neutral: {
        upload: uploadFolders(executor, id(NEUTRAL), null, 100),
        targets: targets(editor, { parent: id(NEUTRAL) }),
        search: search(editor, { q: 'нейтральная' }),
        view: view(editor, id(NEUTRAL)),
        tree: tree(admin, { parent: id(NEUTRAL) }),
        unassigned: unassigned(admin),
        viewOldOrder: names(view(editor, id(P)).files),
        uploadOldOrder: names(uploadFolders(executor, id(P), null, 100).items),
        treeOldOrder: names(tree(admin, { parent: id(P) }).items),
      },
    }
    sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
  })
  after(async () => { await db?.stop() })

  it('ключ: неизменяемая функция; «1, 2, 10, 11», «ё» = «е», регистр и нули слева не важны; длинные числа и пустое имя', () => {
    const key = (v) => sql(`select osp_private.signal_order_key(${text(v)})`).split('\n').at(-1)
    assert.equal(sql(`select p.provolatile from pg_proc p where p.proname = 'signal_order_key' and p.pronamespace = 'osp_private'::regnamespace`).split('\n').at(-1), 'i', 'IMMUTABLE')
    assert.equal(key('Акт 2'), `акт ${'2'.padStart(20, '0')}`)
    const keys = ['11', '10', '2', '1'].map(key)
    assert.deepEqual([...keys].sort(), [key('1'), key('2'), key('10'), key('11')])
    assert.equal(key('Ёлка 07'), key('елка 7'))
    assert.equal(key('ЁЛКА'), key('елка'))
    assert.equal(key('Договор № 10-А'), `договор № ${'10'.padStart(20, '0')}-а`)
    assert.equal(key(''), '')
    assert.equal(key(null), '')
    // Число длиннее 20 цифр — без усечения (lpad усёк бы его): две длинные цифровые цепочки различаются.
    assert.notEqual(key('№ 123456789012345678901'), key('№ 123456789012345678902'))
    assert.equal(key('№ 000000000000000000000000001'), key('№ 1'), 'нули слева у длинной записи срезаются до сравнения')
    // Русские заглавные — таблицей замен, не только lower(): ключ не зависит от локали базы.
    assert.equal(key('АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'), 'абвгдежзийклмнопрстуфхцчшщъыьэюя')
  })

  it('каждый вызов ключа в выдачах — с COLLATE "C": порядок не зависит от сортировки базы', () => {
    const body = fs.readFileSync(ORDER_MIGRATION, 'utf8').replace(/--.*$/gm, '')
    let calls = 0
    for (let i = body.indexOf('osp_private.signal_order_key('); i >= 0; i = body.indexOf('osp_private.signal_order_key(', i + 1)) {
      let depth = 0
      let j = i + 'osp_private.signal_order_key'.length
      for (; j < body.length; j++) {
        if (body[j] === '(') depth++
        if (body[j] === ')' && --depth === 0) break
      }
      const rest = body.slice(j + 1, j + 20)
      calls++
      // Само определение ключа — «CREATE OR REPLACE FUNCTION osp_private.signal_order_key(p_name text)»: сюда не относится.
      if (/FUNCTION\s+$/.test(body.slice(Math.max(0, i - 20), i))) continue
      assert.match(rest, /^\s*COLLATE "C"/, `вызов без COLLATE "C": …${body.slice(i, j + 20).replace(/\s+/g, ' ')}`)
    }
    assert.ok(calls >= 12, `вызовов ключа: ${calls}`)
  })

  it('«1, 2, 10, 11»: список папок загрузки — по ключу, ничьи — по node_id; контракт строк прежний (nodeId, name, path, hasChildren)', () => {
    for (const uid of [editor, executor, admin]) {
      const r = uploadFolders(uid, id(P), null, 100)
      assert.deepEqual(names(r.items), FOLDERS_ORDER, uid)
      assert.deepEqual(Object.keys(r.items[0]).sort(), ['hasChildren', 'name', 'nodeId', 'path'])
      assert.equal(r.next, null)
    }
    const r = uploadFolders(executor, id(P), null, 100)
    assert.deepEqual([r.items[5].nodeId, r.items[6].nodeId], [ids(7001), ids(7002)], 'ничья «акт» / «Акт» — по node_id')
    // Контекст: договор, роль и ссылка — как прежде.
    assert.deepEqual(Object.keys(r).sort(), ['contract', 'current', 'generation', 'items', 'next', 'role', 'signalLink'])
    assert.equal(r.role, 'executor')
    // Прежняя функция давала «1, 10, 11, 2»: тест различает ключ и строку (для мутационной проверки).
    assert.deepEqual(before6.neutral.uploadOldOrder.slice(0, 4), ['1', '10', '11', '2'])
  })

  it('границы страницы списка папок загрузки: строки не теряются и не повторяются (в том числе ничья на границе), курсор — «k1»', () => {
    for (const limit of [1, 2, 3, 5, 7, 12]) {
      const all = pages((after) => uploadFolders(executor, id(P), after, limit))
      const got = all.flatMap((p) => names(p.items))
      assert.deepEqual(got, FOLDERS_ORDER, `предел ${limit}`)
      assert.equal(new Set(all.flatMap((p) => names(p.items, 'nodeId'))).size, FOLDERS_ORDER.length)
      for (const p of all.slice(0, -1)) assert.ok(isNewCursor(p.next), `префикс версии, ключ и node_id: ${JSON.stringify(p.next)}`)
    }
    // Граница ровно на ничье: первая страница кончается «акт», вторая начинается с «Акт».
    const first = uploadFolders(executor, id(P), null, 6)
    assert.equal(names(first.items).at(-1), 'акт')
    assert.equal(names(uploadFolders(executor, id(P), first.next, 6).items)[0], 'Акт')
  })

  it('курсор прежнего вида (путь + node_id) и посторонние курсоры — SG422 без ответа; кривой node_id — тоже', () => {
    const old = `${BASE} / Папки / 1${SEP}${id(`${P} / 1`)}`
    for (const bad of [old, `k2${SEP}ключ${SEP}${id(`${P} / 1`)}`, `k1${SEP}ключ`, `k1${SEP}ключ${SEP}не-uuid`, `${SEP}${id(`${P} / 1`)}`, 'k1', `k1${SEP}${id(`${P} / 1`)}`]) {
      const e = db.asError(executor, `select osp_private.signal_upload_folders(${text(request)}, ${text(id(P))}, ${text(bad)}, 100)`)
      assert.deepEqual([e?.code, e?.message], ['SG422', 'invalid'], JSON.stringify(bad))
    }
    // Пустой ключ допустим по виду (имя не бывает пустым, но разбор не должен падать иначе, чем SG422 / ответом).
    const empty = uploadFolders(executor, id(P), `k1${SEP}${SEP}${id(`${P} / 1`)}`, 100)
    assert.equal(empty.items.length, FOLDERS_ORDER.length, 'пустой ключ — до всех имён')
  })

  it('выбор документа: папки раньше файлов, внутри — «1, 2, 10»; поиск — по ключу пути; страницы без потерь', () => {
    const r = targets(editor, { parent: id(P) })
    assert.deepEqual(r.items.map((i) => [i.kind, i.name]), [...FOLDERS_ORDER.map((n) => ['folder', n]), ...FILES_ORDER.map((n) => ['item', n])])
    for (const limit of [1, 2, 4, 6]) {
      const got = pages((after) => targets(editor, { parent: id(P), after, limit })).flatMap((p) => names(p.items))
      assert.deepEqual(got, [...FOLDERS_ORDER, ...FILES_ORDER], `предел ${limit}`)
    }
    const found = targets(editor, { q: 'файл' })
    assert.deepEqual(names(found.items), ['Файл 1.pdf', 'файл 2.pdf', 'Файл 10.pdf'], 'поиск: «файл 1, 2, 10» по ключу пути')
    const pagedSearch = pages((after) => targets(editor, { q: 'файл', after, limit: 1 })).flatMap((p) => names(p.items))
    assert.deepEqual(pagedSearch, names(found.items))
  })

  it('поиск папки договора: корпуса «1, 2, 10» по ключу пути; страницы без потерь', () => {
    const r = search(editor, { q: 'корпус' })
    assert.deepEqual(r.items.map((i) => i.path.split(' / ').at(-1)), ['Корпус 1', 'Корпус 2', 'Корпус 10'])
    assert.deepEqual(r.items.map((i) => i.files), [1, 1, 1], 'число файлов папки — как прежде')
    for (const limit of [1, 2]) {
      const got = pages((after) => search(editor, { q: 'корпус', after, limit })).flatMap((p) => p.items.map((i) => i.path))
      assert.deepEqual(got, r.items.map((i) => i.path), `предел ${limit}`)
    }
    // Без запроса — все папки объекта: путь с «Папки / 2» раньше «Папки / 10».
    const all = search(editor, { q: '', limit: 100 }).items.map((i) => i.path)
    const at = (tail) => all.findIndex((p) => p.endsWith(tail))
    assert.ok(at('Папки / 2') >= 0 && at('Папки / 2') < at('Папки / 10') && at('Папки / 10') < at('Папки / 11'))
  })

  it('карточка договора: папки раньше файлов, внутри — «1, 2, 10, 11»; в подпапке — тоже; «ещё» по пределу', () => {
    const r = view(editor, id(P))
    assert.deepEqual(r.files.map((f) => [f.kind, f.name]), [...FOLDERS_ORDER.map((n) => ['folder', n]), ...FILES_ORDER.map((n) => ['item', n])])
    assert.equal(r.more, false)
    assert.deepEqual(names(view(editor, id(`${BASE} / Секции`)).files), ['Корпус 1', 'Корпус 2', 'Корпус 10'], 'в подпапке связанного узла')
    assert.deepEqual(names(view(editor, null).files), ['Нейтральная', 'Папки', 'Секции', 'Только папки'], 'сам связанный узел')
    const few = view(editor, id(P), 3)
    assert.deepEqual(names(few.files), FOLDERS_ORDER.slice(0, 3))
    assert.equal(few.more, true)
    assert.deepEqual(before6.neutral.viewOldOrder.slice(0, 4), ['1', '10', '11', '2'], 'прежняя карточка: по строке')
  })

  it('дерево разметки (администратор): дети папки — «1, 2, 10, 11»; поиск — по ключу пути; страницы без потерь', () => {
    const r = tree(admin, { parent: id(P) })
    assert.deepEqual(names(r.items), FOLDERS_ORDER)
    for (const limit of [1, 3, 5]) {
      const got = pages((after) => tree(admin, { parent: id(P), after, limit })).flatMap((p) => names(p.items))
      assert.deepEqual(got, FOLDERS_ORDER, `предел ${limit}`)
    }
    const found = tree(admin, { q: 'корпус' })
    assert.deepEqual(names(found.items), ['Корпус 1', 'Корпус 2', 'Корпус 10'])
    const got = pages((after) => tree(admin, { q: 'корпус', after, limit: 2 })).flatMap((p) => names(p.items))
    assert.deepEqual(got, ['Корпус 1', 'Корпус 2', 'Корпус 10'])
    assert.deepEqual(names(tree(admin, { q: 'папки / ' }).items.filter((i) => /Папки \/ \d+$/.test(i.path))), ['1', '2', '10', '11'], 'поиск по пути: «Папки / 1, 2, 10, 11»')
    assert.deepEqual(before6.neutral.treeOldOrder.slice(0, 4), ['1', '10', '11', '2'], 'прежнее дерево: по строке')
  })

  it('папки без объекта (администратор): «Н 1, Н 2, Н 10, Н 11»; страницы без потерь', () => {
    const r = unassigned(admin)
    assert.deepEqual(r.items.map((i) => i.path.split(' / ').at(-1)), ['Н 1', 'Н 2', 'Н 10', 'Н 11'])
    for (const limit of [1, 3]) {
      const got = pages((after) => unassigned(admin, { after, limit })).flatMap((p) => p.items.map((i) => i.path.split(' / ').at(-1)))
      assert.deepEqual(got, ['Н 1', 'Н 2', 'Н 10', 'Н 11'], `предел ${limit}`)
    }
  })

  it('только порядок: сигнатуры, права и «нейтральные» ответы шести функций до и после миграции совпадают', () => {
    assert.deepEqual(signatures(), before6.signatures)
    const now = {
      upload: uploadFolders(executor, id(NEUTRAL), null, 100),
      targets: targets(editor, { parent: id(NEUTRAL) }),
      search: search(editor, { q: 'нейтральная' }),
      view: view(editor, id(NEUTRAL)),
      tree: tree(admin, { parent: id(NEUTRAL) }),
    }
    for (const k of Object.keys(now)) assert.deepEqual(now[k], before6.neutral[k], k)
    // «Папки без объекта»: те же строки с теми же полями, меняется только порядок («Н 10» после «Н 2»).
    const byId = (r) => [...r.items].sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1))
    const afterUnassigned = unassigned(admin)
    assert.deepEqual(byId(afterUnassigned), byId(before6.neutral.unassigned))
    assert.deepEqual([afterUnassigned.next, before6.neutral.unassigned.next], [null, null])
    assert.deepEqual(before6.neutral.unassigned.items.map((i) => i.path.split(' / ').at(-1)), ['Н 1', 'Н 10', 'Н 11', 'Н 2'], 'прежняя выдача: по строке')
    assert.deepEqual(names(now.upload.items), ['альфа', 'бета', 'гамма'])
    // Новые функции закрыты «всем», как соседние.
    for (const f of ['signal_order_key', 'signal_upload_files']) {
      assert.equal(sql(`select has_function_privilege('public', p.oid, 'EXECUTE') from pg_proc p where p.proname = '${f}' and p.pronamespace = 'osp_private'::regnamespace`).split('\n').at(-1), 'f', f)
    }
  })

  it('файлы папки: только name и ext; порядок «как в Signal»; без типа — файл, ссылки и удалённые не входят; пусто там, где одни подпапки', () => {
    sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type, version_number, deleted,
        number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
      SELECT x.node_id, p.project_id, p.source_id, 'item', p.node_id, x.name, p.path || ' / ' || x.name, p.path_ids || p.node_id, p.depth + 1, now(), x.item_type, 1, x.deleted,
        '{}'::text[], lower(x.name), '{}'::jsonb, p.first_gen, p.seen_gen, 0
      FROM osp_private.signal_nodes p,
        (VALUES ('${ids(8001)}'::uuid, 'Без типа', NULL, false), ('${ids(8002)}'::uuid, 'Ссылка на файл', 'Link', false), ('${ids(8003)}'::uuid, 'Удалённый.pdf', 'File', true),
                ('${ids(8004)}'::uuid, 'Группа файлов', 'Group', false), ('${ids(8005)}'::uuid, 'Архив.тест.ZIP', 'File', false)) AS x(node_id, name, item_type, deleted)
      WHERE p.node_id = '${id(P)}'`)
    sql(`SELECT osp_private.signal_recompute_objects(${src.id})`)
    for (const uid of [editor, executor, admin]) {
      const r = uploadFiles(uid, id(P))
      assert.deepEqual(Object.keys(r).sort(), ['items', 'more'], uid)
      assert.equal(r.more, false)
      for (const row of r.items) assert.deepEqual(Object.keys(row).sort(), ['ext', 'name'])
      assert.deepEqual(r.items.map((i) => i.name), ['Архив.тест.ZIP', 'Без типа', 'Ёж 5', 'еж 40.xlsx', 'Файл 1.pdf', 'файл 2.pdf', 'Файл 10.pdf'], uid)
      assert.deepEqual(r.items.map((i) => i.ext), ['zip', '', '', 'xlsx', 'pdf', 'pdf', 'pdf'])
      // Ни node_id, ни пути, ни типа элемента наружу не выходят.
      const raw = JSON.stringify(r)
      assert.doesNotMatch(raw, /nodeId|node_id|path|itemType|[0-9a-f]{8}-[0-9a-f]{4}-/i)
    }
    assert.deepEqual(uploadFiles(executor, id(`${BASE} / Только папки`)), { items: [], more: false }, 'папка с подпапками и без файлов')
    // Список папок тех же узлов файлов по-прежнему не показывает (контракт Р-5 у /folders не менялся).
    assert.deepEqual(names(uploadFolders(executor, id(P), null, 100).items), FOLDERS_ORDER)
  })

  it('файлы папки: предел 500 и признак «есть ещё»; ровно 500 — без признака', () => {
    for (const [name, count] of [['Ровно 500', 500], ['Больше 500', 503]]) {
      sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type, version_number, deleted,
          number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
        SELECT gen_random_uuid(), p.project_id, p.source_id, 'folder', p.node_id, '${name}', p.path || ' / ${name}', p.path_ids || p.node_id, p.depth + 1, now(), NULL, NULL, false,
          '{}'::text[], lower('${name}'), '{}'::jsonb, p.first_gen, p.seen_gen, 0
        FROM osp_private.signal_nodes p WHERE p.path = '${BASE}'`)
      sql(`INSERT INTO osp_private.signal_nodes (node_id, project_id, source_id, kind, parent_id, name, path, path_ids, depth, modified_at, item_type, version_number, deleted,
          number_keys, name_norm, features, first_gen, seen_gen, absent_nights)
        SELECT gen_random_uuid(), f.project_id, f.source_id, 'item', f.node_id, 'Файл ' || g || '.pdf', f.path || ' / Файл ' || g || '.pdf', f.path_ids || f.node_id, f.depth + 1, now(),
          'File', 1, false, '{}'::text[], lower('Файл ' || g || '.pdf'), '{}'::jsonb, f.first_gen, f.seen_gen, 0
        FROM osp_private.signal_nodes f, generate_series(1, ${count}) g WHERE f.path = '${BASE} / ${name}'`)
    }
    sql(`SELECT osp_private.signal_recompute_objects(${src.id})`)
    const exact = uploadFiles(executor, sql(`select node_id from osp_private.signal_nodes where path = '${BASE} / Ровно 500'`).split('\n').at(-1))
    assert.deepEqual([exact.items.length, exact.more], [500, false])
    const more = uploadFiles(executor, sql(`select node_id from osp_private.signal_nodes where path = '${BASE} / Больше 500'`).split('\n').at(-1))
    assert.deepEqual([more.items.length, more.more], [500, true])
    assert.deepEqual(more.items.slice(0, 3).map((i) => i.name), ['Файл 1.pdf', 'Файл 2.pdf', 'Файл 3.pdf'])
    assert.equal(more.items[499].name, 'Файл 500.pdf', 'первые 500 по порядку «числа как числа»: «Файл 500» последний, не «Файл 99»')
  })

  it('файлы папки: права и граница — как у списка папок', () => {
    const uid = db.seed.user({ contracts: 'view', objectIds: [objA], objectScoped: true })
    const stranger = up.executor({ objectIds: [objA] })
    const contractor = db.seed.contractor({ objectIds: [objA] })
    const other = up.request({ objectId: objB, assignees: [executor] })
    up.contractOf(other, { number: 'ЗИЛ-ДП-26-001', objectId: objB })
    const call = (who, req, parent) => db.asError(who, `select osp_private.signal_upload_files(${text(req)}, ${text(parent)})`)
    for (const who of [uid, stranger]) assert.deepEqual([call(who, request, id(P))?.code, call(who, request, id(P))?.message], ['SG404', 'not_found'], 'чужой исполнитель и просмотр «Договоров»')
    assert.equal(call(contractor, request, id(P))?.code, 'SG404', 'подрядчик')
    assert.equal(call(executor, other, id(P))?.code, 'SG404', 'заявка другого объекта вне охвата исполнителя')
    assert.equal(call(admin, other, id(P))?.code, 'SG404', 'заявка объекта Б, папка объекта А: папка не принадлежит объекту договора')
    assert.equal(call(executor, request, id(`${P} / 1`)), null, 'пустая папка — не ошибка')
    assert.equal(call(executor, request, ids(9999))?.code, 'SG404', 'неизвестная папка')
    assert.equal(call(executor, request, null)?.code, 'SG422', 'без папки — invalid')
    assert.equal(call(executor, '00000000-0000-4000-8000-000000000999', id(P))?.code, 'SG404', 'нет такой заявки')
    // Служебный вызов без вошедшего — SG403.
    assert.equal(db.sqlError(`select osp_private.signal_upload_files(${text(request)}, ${text(id(P))})`)?.code, 'SG403')
    // Узел-файл вместо папки — не папка.
    const file = sql(`select node_id from osp_private.signal_nodes where name = 'Файл 1.pdf' and path = '${P} / Файл 1.pdf'`).split('\n').at(-1)
    assert.equal(call(executor, request, file)?.code, 'SG404')
    // Папка, пропавшая из последнего обхода, и удалённая — тоже нет.
    sql(`UPDATE osp_private.signal_nodes SET seen_gen = seen_gen - 1 WHERE node_id = '${id(`${P} / 2`)}'`)
    assert.equal(call(executor, request, id(`${P} / 2`))?.code, 'SG404')
    sql(`UPDATE osp_private.signal_nodes SET seen_gen = seen_gen + 1 WHERE node_id = '${id(`${P} / 2`)}'`)
  })

  it('проверка миграции и проверка для прода — только OK; повтор миграции безопасен; откат возвращает прежние тела и убирает новые функции', () => {
    assert.doesNotMatch(sql(fs.readFileSync(ORDER_CHECK, 'utf8')), /FAIL/)
    assert.match(sql(fs.readFileSync(ORDER_CHECK, 'utf8')), /^OK /m)
    assert.doesNotMatch(sql(fs.readFileSync(ORDER_BACKUP_CHECK, 'utf8')), /FAIL/)
    sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
    assert.deepEqual(names(uploadFolders(executor, id(P), null, 100).items), FOLDERS_ORDER)
    sql(fs.readFileSync(ORDER_ROLLBACK, 'utf8'))
    assert.match(sql(fs.readFileSync(ORDER_BACKUP_CHECK, 'utf8')), /^FAIL /m, 'после отката проверка видит, что ключа и функции файлов нет')
    assert.equal(sql(`select count(*) from pg_proc where proname in ('signal_upload_files', 'signal_order_key') and pronamespace = 'osp_private'::regnamespace`).split('\n').at(-1), '0')
    // Старая сигнатура и права; порядок по строке; существующий signal_name_key (20270228) не тронут.
    assert.deepEqual(signatures(), before6.signatures)
    assert.deepEqual(names(uploadFolders(executor, id(P), null, 100).items).slice(0, 4), ['1', '10', '11', '2'])
    assert.equal(sql(`select osp_private.signal_name_key('  Ёлка  «Х» ')`).split('\n').at(-1), 'елка х')
    // Курсор прежнего вида после отката снова понятен.
    const first = uploadFolders(executor, id(P), null, 2)
    assert.ok(isOldCursor(first.next), 'прежний вид курсора: путь и node_id')
    // Откат и миграция повторно безопасны; после повторной миграции — снова новый порядок.
    sql(fs.readFileSync(ORDER_ROLLBACK, 'utf8'))
    sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
    assert.deepEqual(names(uploadFolders(executor, id(P), null, 100).items), FOLDERS_ORDER)
    assert.doesNotMatch(sql(fs.readFileSync(ORDER_CHECK, 'utf8')), /FAIL/)
  })
})
