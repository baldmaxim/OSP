// «Заявки на ДС», доска: запросы страницы — настоящим клиентом (src/api/ownDb.js, postgrest-js) через настоящий PostgREST
// (образ из deploy/docker/postgrest.image) в PostgreSQL 17 на слепке схемы прода с настоящей миграцией 20270423.
// Браузерный стенд триггер и условия записи (wherePrevious) только изображает; здесь их выполняют сервер и база:
// пустое и прежнее значения в фильтре, checked_at с микросекундами, ноль строк у чужой правки, раздвижка соседей, база без
// миграции. Обработчики страницы повторены ниже; что страница строит те же запросы, сверяет первый набор по её тексту.
// Нужны Docker, psql и образ PostgREST: без них набор пропущен (пропуск — не прохождение).
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { SECRET, userToken } from '../osp-api/lib/tokens.mjs'
import { createOwnDb } from '../../src/api/ownDb.js'
import { BOARD_SETS, COLUMN_SORTS, canPlaceIn, hasOrderColumns, placeFor, wherePrevious } from '../../src/pages/dc-requests-board/model/board.js'
import { writeWithin } from '../../src/pages/dc-requests-board/model/writes.js'
import { hasVerdict, stoStatusOf, submissionOf, SUBMISSION_DEFAULT } from '../../src/utils/dcRequestOptions.js'

const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', '20270423_dc_request_board_order.sql')
const PAGE = fs.readFileSync(file('src', 'pages', 'DcRequestsPage.jsx'), 'utf8')
// Выборка списка заявок — тем же текстом, что у fetchRequests.
const LIST_SELECT = /const data = await fetchAllRows\(\(from, to\) => \{\s*let query = db\s*\.from\('dc_requests'\)\s*\.select\(`([^`]+)`\)/.exec(PAGE)?.[1]

describe('Доска заявок на ДС: тест повторяет запросы страницы', () => {
  it('обработчики DcRequestsPage строят запросы так же, как повторено в этом файле', () => {
    assert.ok(LIST_SELECT, 'выборка списка в fetchRequests')
    const page = PAGE.replace(/\s+/g, ' ')
    for (const fragment of [
      // handleStatusChange и handleSaveStoStatus
      ".update({ ...(place.value == null ? {} : { board_order_stage: place.value }), status: newStatus, updated_at: new Date().toISOString() }) .eq('id', id), { status: oldStatus, deleted_at: null }) .select(ordered ? 'id, board_order_stage' : 'id'))",
      ".update({ ...(place.value == null ? {} : { board_order_sto: place.value }), sto_status: value, updated_at: new Date().toISOString() }) .eq('id', id), { sto_status: seen, deleted_at: null }) .select(ordered ? 'id, board_order_sto' : 'id'))",
      // handleSaveSubmission
      ".update({ ...(place.value == null ? {} : { board_order_oks: place.value }), [field]: next, ...resp, updated_at: new Date().toISOString() }) .eq('id', id)",
      'if (isCheck) query = wherePrevious(query, { submission_check: seen, deleted_at: null })',
      "const selected = query.select(`id, ${columns}${ordered ? ', board_order_oks' : ''}`)",
      '(isCheck ? selected : selected.single())',
      // openVerdictModal и handleSaveVerdict
      'seen: { status: board ? board.seen : req.status ?? null, check_status: req.check_status ?? null, checked_at: req.checked_at ?? null }',
      "db.from('dc_requests').update(full).eq('id', req.id), { check_status: seen.check_status, checked_at: seen.checked_at, ...(nextStatus ? { status: seen.status } : {}), deleted_at: null, }).select(ordered ? 'id, board_order_stage' : 'id'))",
      // placeForDrop, writeShifts и movePlace
      'const seenOf = id => rows.find(r => r.id === id)[target.field] ?? null',
      'return { value: place.value, shifts: place.shifts.map(shift => ({ ...shift, seen: seenOf(shift.id) })) }',
      "db.from('dc_requests').update({ [target.order]: shift.value }).eq('id', shift.id), { [target.field]: shift.seen, deleted_at: null }, ).select('id'))",
      "db.from('dc_requests').update({ [target.order]: place.value }).eq('id', id), { [target.field]: seen, deleted_at: null }, ).select('id'))",
    ]) assert.ok(page.includes(fragment), `страница изменилась, тест надо обновить: ${fragment}`)
  })
})

const PGRST_IMAGE = fs.readFileSync(file('deploy', 'docker', 'postgrest.image'), 'utf8')
  .split('\n').find((l) => l.trim() && !l.startsWith('#')).trim().replace(/@.*$/, '')
const hasImage = () => spawnSync('docker', ['image', 'inspect', PGRST_IMAGE], { stdio: 'ignore' }).status === 0
const skip = skipReason() || (!hasImage() && `нет образа ${PGRST_IMAGE} (docker pull)`)

const U = {
  editor: '00000000-0000-4000-8000-0000000b0a01', // правка раздела, юрист
  cost: '00000000-0000-4000-8000-0000000b0a02',   // «Отдел по удорожанию»
}
const OBJ = '00000000-0000-4000-8000-0000000b0c01'
const SEED = `
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email) values
    ('${U.editor}', 'lawyer', true, false, 'Юристов Юрий Юрьевич', 'l@example.invalid'),
    ('${U.cost}', 'udorojanie', true, false, 'Удорожаев Иван Петрович', 'u@example.invalid');
  insert into public.objects (id, name, address, status) values ('${OBJ}', 'ЖК Досочный', 'Москва', 'main_construction');`

const NO_PLACE = { value: null, shifts: [] }

// Страница в минимуме: сохранённые строки (requestsRef) и её обработчики, которые пишут заявку. Отличия — только без React:
// вместо сообщений и перечитывания обработчик возвращает ответ сервера.
function openPage(db, userId) {
  let rows = []
  const who = { canEdit: true, isSto: false, isCost: userId === U.cost }
  const write = (query) => query
  const boardWrite = (query) => writeWithin(query)
  const row = (id) => rows.find((r) => r.id === id)
  const patchRow = (id, patch) => { rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }

  const load = async () => {
    const { data, error } = await db.from('dc_requests').select(LIST_SELECT)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(0, 999)
    assert.equal(error, null, error?.message)
    rows = data
    return rows
  }
  const placeForDrop = (key, req, drop) => {
    if (!drop) return NO_PLACE
    const target = BOARD_SETS[key]
    const list = rows.filter((r) => !r.deleted_at && r.id !== req.id && target.valueOf(r) === drop.column)
    const place = placeFor(target, list, drop.beforeId, row(req.id))
    const seenOf = (id) => list.find((r) => r.id === id)[target.field] ?? null
    return { value: place.value, shifts: place.shifts.map((shift) => ({ ...shift, seen: seenOf(shift.id) })) }
  }
  const writeShifts = async (key, shifts) => {
    const target = BOARD_SETS[key]
    const written = []
    for (const shift of shifts) {
      const { data, error } = await boardWrite(wherePrevious(
        db.from('dc_requests').update({ [target.order]: shift.value }).eq('id', shift.id),
        { [target.field]: shift.seen, deleted_at: null },
      ).select('id'))
      if (error) throw error
      written.push(data.length)
      // Пока ответ шёл, соседа могли увести: в новой колонке у него своё место.
      const current = row(shift.id)
      if (data?.length && current && (current[target.field] ?? null) === shift.seen) patchRow(shift.id, { [target.order]: shift.value })
    }
    return written
  }
  const movePlace = async (key, id, seen, drop) => {
    const target = BOARD_SETS[key]
    const place = placeForDrop(key, { id }, drop)
    if (place.value == null) return { sent: false, place }
    const shifted = await writeShifts(key, place.shifts)
    const res = await boardWrite(wherePrevious(
      db.from('dc_requests').update({ [target.order]: place.value }).eq('id', id),
      { [target.field]: seen, deleted_at: null },
    ).select('id'))
    if (res.data?.length) patchRow(id, { [target.order]: place.value })
    return { ...res, sent: true, place, shifted }
  }

  const openVerdictModal = (req, nextStatus = null, board = null) => ({
    board,
    seen: { status: board ? board.seen : req.status ?? null, check_status: req.check_status ?? null, checked_at: req.checked_at ?? null },
    requestId: req.id,
    nextStatus,
    verdict: hasVerdict(req) ? req.check_status : '',
    notes: req.check_result_notes || '',
  })
  const saveVerdict = async (verdictModal) => {
    const req = row(verdictModal.requestId)
    const { nextStatus, board, seen } = verdictModal
    const checkedAt = new Date().toISOString()
    const patch = {
      check_status: verdictModal.verdict,
      check_result_notes: verdictModal.notes.trim() || null,
      checked_by_name: 'Юристов Юрий Юрьевич',
      checked_at: checkedAt,
      updated_at: checkedAt,
    }
    const send = board ? boardWrite : write
    const place = board ? placeForDrop('stage', req, board.drop) : NO_PLACE
    await writeShifts('stage', place.shifts)
    const full = {
      ...patch,
      ...(place.value == null ? {} : { board_order_stage: place.value }),
      ...(nextStatus ? { status: nextStatus } : {}),
    }
    const ordered = !!nextStatus && hasOrderColumns(rows)
    const res = await send(wherePrevious(db.from('dc_requests').update(full).eq('id', req.id), {
      check_status: seen.check_status, checked_at: seen.checked_at, ...(nextStatus ? { status: seen.status } : {}), deleted_at: null,
    }).select(ordered ? 'id, board_order_stage' : 'id'))
    if (res.data?.length) {
      patchRow(req.id, {
        ...patch,
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(ordered ? { board_order_stage: res.data[0].board_order_stage ?? null } : {}),
      })
    }
    return { ...res, place }
  }

  const changeStage = async (id, newStatus, move = null) => {
    const req = row(id)
    if (req.status === 'contract_check' && newStatus !== 'contract_check' && !hasVerdict(req)) {
      return { modal: openVerdictModal(req, newStatus, move && { seen: move.seen, drop: move.drop }) }
    }
    const oldStatus = move ? move.seen : req.status ?? null
    const place = move ? placeForDrop('stage', req, move.drop) : NO_PLACE
    const shifted = await writeShifts('stage', place.shifts)
    const ordered = hasOrderColumns(rows)
    const res = await (move ? boardWrite : write)(wherePrevious(db
      .from('dc_requests')
      .update({ ...(place.value == null ? {} : { board_order_stage: place.value }), status: newStatus, updated_at: new Date().toISOString() })
      .eq('id', id), { status: oldStatus, deleted_at: null })
      .select(ordered ? 'id, board_order_stage' : 'id'))
    if (res.data?.length) patchRow(id, { status: newStatus, ...(ordered ? { board_order_stage: res.data[0].board_order_stage ?? null } : {}) })
    return { ...res, place, shifted }
  }

  const saveStoStatus = async (id, value, move = null) => {
    const req = row(id)
    const seen = move ? move.seen : req.sto_status ?? null
    assert.notEqual(stoStatusOf({ sto_status: seen }), value, 'страница то же значение не посылает')
    const place = move ? placeForDrop('sto', req, move.drop) : NO_PLACE
    await writeShifts('sto', place.shifts)
    const ordered = hasOrderColumns(rows)
    const res = await (move ? boardWrite : write)(wherePrevious(db
      .from('dc_requests')
      .update({ ...(place.value == null ? {} : { board_order_sto: place.value }), sto_status: value, updated_at: new Date().toISOString() })
      .eq('id', id), { sto_status: seen, deleted_at: null })
      .select(ordered ? 'id, board_order_sto' : 'id'))
    if (res.data?.length) patchRow(id, { sto_status: value, ...(ordered ? { board_order_sto: res.data[0].board_order_sto ?? null } : {}) })
    return { ...res, place }
  }

  const saveSubmission = async (id, field, rawValue, move = null) => {
    const req = row(id)
    const isCheck = field === 'submission_check'
    const next = isCheck ? (rawValue || SUBMISSION_DEFAULT) : (rawValue.trim() || null)
    const seen = move ? move.seen : req.submission_check ?? null
    assert.notEqual(isCheck ? submissionOf({ submission_check: seen }) : (req.submission_comment ?? null), next)
    const withResp = isCheck
    const resp = withResp ? { submission_resp_user_id: userId, submission_resp_name: 'Удорожаев Иван Петрович' } : {}
    const place = move ? placeForDrop('oks', req, move.drop) : NO_PLACE
    await writeShifts('oks', place.shifts)
    const ordered = isCheck && hasOrderColumns(rows)
    const columns = `submission_check, submission_comment, submission_by_name, submission_at${withResp ? ', submission_resp_user_id, submission_resp_name' : ''}`
    let query = db
      .from('dc_requests')
      .update({ ...(place.value == null ? {} : { board_order_oks: place.value }), [field]: next, ...resp, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (isCheck) query = wherePrevious(query, { submission_check: seen, deleted_at: null })
    const selected = query.select(`id, ${columns}${ordered ? ', board_order_oks' : ''}`)
    const res = await (move ? boardWrite : write)(isCheck ? selected : selected.single())
    const saved = isCheck ? res.data?.[0] : res.data
    if (saved) {
      patchRow(id, isCheck ? {
        submission_check: saved.submission_check,
        ...(ordered ? { board_order_oks: saved.board_order_oks ?? null } : {}),
      } : { submission_comment: saved.submission_comment })
    }
    return { ...res, saved, place }
  }

  // moveOnBoard: beforeId — перед какой карточкой бросили (null — в конец), undefined — без места (меню).
  const moveOnBoard = (key, id, column, beforeId, seen = row(id)[BOARD_SETS[key].field]) => {
    const target = BOARD_SETS[key]
    const drop = beforeId !== undefined && canPlaceIn(key, { ...who, ordered: hasOrderColumns(rows) }) ? { column, beforeId } : null
    const moved = target.valueOf({ [target.field]: seen }) !== column
    if (!moved && !drop) return Promise.resolve({ sent: false })
    if (!moved) return movePlace(key, id, seen, drop)
    const move = { seen, drop }
    if (key === 'stage') return changeStage(id, column, move)
    if (key === 'sto') return saveStoStatus(id, column, move)
    return saveSubmission(id, 'submission_check', column, move)
  }

  // Колонка доски в «Своём порядке»: сверху вниз.
  const column = (key, value) => {
    const target = BOARD_SETS[key]
    return rows.filter((r) => !r.deleted_at && target.valueOf(r) === value).sort(COLUMN_SORTS.manual.compare(target))
  }
  const order = (key, value) => column(key, value).map((r) => r.ds_number)

  return { load, row, column, order, changeStage, openVerdictModal, saveVerdict, saveStoStatus, saveSubmission, movePlace, writeShifts, moveOnBoard }
}

describe('Доска заявок на ДС: запросы страницы через настоящий PostgREST', { skip, timeout: 900000 }, () => {
  let pg
  let container
  let url
  let seq = 0

  const sql = (text) => psqlAt(pg.port, text)
  const stored = (id) => JSON.parse(sql(`select row_to_json(r) from public.dc_requests r where id = '${id}'`))
  // Заявки вымышленные; created_at — по порядку добавления, с шагом в минуту, чтобы порядок «по времени создания» был ясен.
  const add = (ds, values = {}) => {
    const id = crypto.randomUUID()
    seq += 1
    const data = { created_at: new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString(), ...values }
    const names = ['id', 'object_id', 'ds_number', ...Object.keys(data)]
    const literal = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`)
    sql(`insert into public.dc_requests (${names.join(', ')}) values (${[id, OBJ, ds, ...Object.values(data)].map(literal).join(', ')})`)
    return id
  }
  const client = (userId) => createOwnDb({ baseUrl: url, getToken: async () => userToken('https://testproject.supabase.co', userId), fetchImpl: fetch })
  const page = async (userId = U.editor) => {
    const opened = openPage(client(userId), userId)
    await opened.load()
    return opened
  }
  const oneRow = (res) => {
    assert.equal(res.error, null, res.error?.message)
    assert.equal(res.data.length, 1, 'записана одна строка')
    return res.data[0]
  }
  const waitFor = async (probe, what) => {
    const deadline = Date.now() + 60000
    for (;;) {
      if (await fetch(`${url}/${probe}`).then((r) => r.status === 200, () => false)) return
      if (Date.now() > deadline) throw new Error(what)
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  before(async () => {
    pg = startSnapshot()
    try {
      for (const m of [...appliedAfter(), ...candidateMigrations().filter((n) => !n.includes('/')), '20270311_dc_request_sto_status.sql']) {
        psqlAt(pg.port, null, { file: file('supabase', 'migrations', m) })
      }
      sql(SEED)
      // Пояс не UTC: отметки времени приходят со смещением «+03:00», и «+» уходит в фильтр.
      sql("alter database postgres set timezone to 'Europe/Moscow'")
      const port = 31000 + Math.floor(Math.random() * 1000) // ниже портов исходящих соединений (32768–60999)
      container = `osp-test-pgrst-board-${process.pid}-${port}`
      const run = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '--network', 'host',
        '-e', `PGRST_DB_URI=postgres://postgres@127.0.0.1:${pg.port}/postgres`, '-e', 'PGRST_DB_SCHEMAS=public',
        '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${SECRET}`, '-e', `PGRST_SERVER_PORT=${port}`,
        '-e', 'PGRST_DB_MAX_ROWS=1000', PGRST_IMAGE], { encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
      url = `http://127.0.0.1:${port}`
      await waitFor('dc_requests?select=id&limit=1', 'PostgREST не поднялся')
    } catch (e) {
      if (container) spawnSync('docker', ['rm', '-fv', container], { stdio: 'ignore' })
      pg.stop()
      throw e
    }
  })
  after(() => {
    if (container) spawnSync('docker', ['rm', '-fv', container], { stdio: 'ignore' })
    pg?.stop()
  })
  beforeEach(() => sql('delete from public.dc_requests'))

  describe('база без миграции 20270423', () => {
    it('те же обработчики без колонок места работают, а запрос board_order_stage отвергается целиком', async () => {
      const a = add('a', { status: 'in_work' })
      const b = add('b', { status: 'in_work' })
      const check = add('check')
      const editor = await page()
      assert.equal(hasOrderColumns([editor.row(a)]), false)

      // Реестр и окно.
      assert.deepEqual(oneRow(await editor.changeStage(a, 'completed')), { id: a })
      assert.deepEqual(oneRow(await editor.saveStoStatus(a, 'in_progress')), { id: a })
      const { modal } = await editor.changeStage(check, 'in_work')
      assert.deepEqual(oneRow(await editor.saveVerdict({ ...modal, verdict: 'matches', notes: '' })), { id: check })
      // Доска: бросок в другую колонку меняет только статус, в своей колонке — ничего не посылается.
      const moved = await editor.moveOnBoard('stage', b, 'completed', a)
      assert.deepEqual(oneRow(moved), { id: b })
      assert.equal(moved.place.value, null)
      assert.equal((await editor.moveOnBoard('stage', b, 'completed', a)).sent, false)
      const cost = await page(U.cost)
      const submitted = await cost.saveSubmission(a, 'submission_check', 'submitted')
      assert.equal(oneRow(submitted).submission_check, 'submitted')
      assert.equal((await cost.saveSubmission(a, 'submission_comment', 'письмо № 1')).saved.submission_comment, 'письмо № 1')
      assert.deepEqual([stored(a).status, stored(a).sto_status, stored(check).status, stored(b).status],
        ['completed', 'in_progress', 'in_work', 'completed'])

      // Почему страница не спрашивает колонку, которой нет: не только чтение — и сама запись пропадает.
      const db = client(U.editor)
      const read = await db.from('dc_requests').select('id, board_order_stage')
      assert.equal(read.error?.code, '42703', JSON.stringify(read))
      const written = await db.from('dc_requests').update({ status: 'in_work' }).eq('id', a).select('id, board_order_stage')
      assert.equal(written.error?.code, '42703', JSON.stringify(written))
      assert.equal(stored(a).status, 'completed', 'запись отменена вместе с выборкой')
      const placed = await db.from('dc_requests').update({ board_order_stage: 1 }).eq('id', a).select('id')
      assert.equal(placed.error?.code, 'PGRST204', JSON.stringify(placed))
    })
  })

  describe('с миграцией 20270423', () => {
    before(async () => {
      psqlAt(pg.port, null, { file: MIGRATION })
      // Перечитать структуру — как scripts/deploy-server.sh migrate.
      spawnSync('docker', ['kill', '-s', 'SIGUSR1', container], { stdio: 'ignore' })
      await waitFor('dc_requests?select=board_order_stage&limit=1', 'структура не перечитана')
    })

    const future = () => Math.floor(Date.now() / 1000) + 1_000_000

    it('смена статуса без места: в ответе место, поставленное триггером, и карточка сверху', async () => {
      const high = future()
      const head = add('head', { status: 'completed', sto_status: 'completed', submission_check: 'accepted', board_order_stage: high, board_order_sto: high, board_order_oks: high })
      const id = add('moved', { status: 'in_work' })
      const editor = await page()
      const cost = await page(U.cost)

      const stage = oneRow(await editor.changeStage(id, 'completed'))
      assert.equal(stage.board_order_stage, high + 1)
      const sto = oneRow(await editor.saveStoStatus(id, 'completed'))
      assert.equal(sto.board_order_sto, high + 1)
      const oks = oneRow(await cost.saveSubmission(id, 'submission_check', 'accepted'))
      assert.equal(oks.board_order_oks, high + 1)
      for (const key of ['stage', 'sto', 'oks']) assert.equal(editor.row(id)[BOARD_SETS[key].order] ?? cost.row(id)[BOARD_SETS[key].order], high + 1, key)

      await editor.load()
      assert.deepEqual(editor.order('stage', 'completed'), ['moved', 'head'])
      assert.deepEqual(editor.order('sto', 'completed'), ['moved', 'head'])
      assert.deepEqual(editor.order('oks', 'accepted'), ['moved', 'head'])
      assert.equal(editor.row(head).board_order_stage, high)

      // Комментарий ОКС — тем же обработчиком с .single(): место не трогается.
      assert.equal((await cost.saveSubmission(id, 'submission_comment', 'срок — январь')).saved.submission_comment, 'срок — январь')
      // Из меню доски (без места) и из окна результата проверки без броска — то же.
      const menu = oneRow(await editor.moveOnBoard('stage', head, 'in_work', undefined))
      assert.ok(menu.board_order_stage > Date.now() / 1000 - 600 && menu.board_order_stage < high, `${menu.board_order_stage} — время сервера`)
      const check = add('check')
      await editor.load()
      const { modal } = await editor.changeStage(check, 'in_work')
      const verdict = oneRow(await editor.saveVerdict({ ...modal, verdict: 'matches', notes: 'замечаний нет' }))
      assert.equal(typeof verdict.board_order_stage, 'number')
      await editor.load()
      assert.deepEqual(editor.order('stage', 'in_work'), ['check', 'head'])
    })

    it('бросок между двумя карточками: место сохраняется, после перечитывания порядок как бросили', async () => {
      for (const [key, value, from, userId] of [
        ['stage', 'in_work', 'completed', U.editor], ['sto', 'in_progress', 'not_started', U.editor], ['oks', 'accepted', 'not_checked', U.cost],
      ]) {
        sql('delete from public.dc_requests')
        const { field, order } = BOARD_SETS[key]
        const at = { [field]: value }
        add('low', at)
        const mid = add('mid', at)
        const top = add('top', at)
        const moved = add('moved', { [field]: from })
        const own = add('own', at)
        const view = await page(userId)
        assert.deepEqual(view.order(key, value), ['own', 'top', 'mid', 'low'])

        // Из другой колонки — перед «mid».
        const res = await view.moveOnBoard(key, moved, value, mid)
        assert.equal(oneRow(res)[order] ?? res.saved[order], res.place.value, `${key}: триггер место из запроса не меняет`)
        assert.equal(stored(moved)[order], res.place.value)
        // Внутри колонки — «own» перед «top» и затем в конец.
        oneRow(await view.moveOnBoard(key, own, value, top))
        assert.deepEqual(view.order(key, value), ['own', 'top', 'moved', 'mid', 'low'])
        oneRow(await view.moveOnBoard(key, own, value, null))
        await view.load()
        assert.deepEqual(view.order(key, value), ['top', 'moved', 'mid', 'low', 'own'], key)
      }
      // Из «Проверки по договору» место броска доживает до сохранения окна результата.
      sql('delete from public.dc_requests')
      add('low', { status: 'in_work' })
      const top = add('top', { status: 'in_work' })
      const check = add('check')
      const editor = await page()
      const { modal } = await editor.moveOnBoard('stage', check, 'in_work', null)
      assert.ok(modal.board.drop)
      const res = await editor.saveVerdict({ ...modal, verdict: 'matches', notes: '' })
      assert.equal(oneRow(res).board_order_stage, res.place.value)
      await editor.load()
      assert.deepEqual(editor.order('stage', 'in_work'), ['top', 'low', 'check'])
      assert.equal(editor.row(top).board_order_stage, null)
    })

    it('первый итог проверки (checked_at пуст) и правка с checked_at, как его вернул PostgREST — строка находится', async () => {
      const id = add('check')
      const editor = await page()
      assert.equal(editor.row(id).checked_at, null)
      const first = (await editor.changeStage(id, 'check_result')).modal
      assert.equal(first.seen.checked_at, null)
      oneRow(await editor.saveVerdict({ ...first, verdict: 'matches_with_remarks', notes: 'замечание' }))
      assert.deepEqual([stored(id).status, stored(id).check_status], ['check_result', 'matches_with_remarks'])
      // Первый итог без смены этапа (окно открыто кнопкой «+ Итог проверки»).
      const plain = add('plain')
      await editor.load()
      oneRow(await editor.saveVerdict({ ...editor.openVerdictModal(editor.row(plain)), verdict: 'matches', notes: '' }))

      // Микросекунды и смещение пояса.
      sql(`update public.dc_requests set checked_at = '2026-12-01 10:11:12.123456+03' where id = '${id}'`)
      await editor.load()
      const loaded = editor.row(id).checked_at
      assert.equal(loaded, '2026-12-01T10:11:12.123456+03:00')
      const edit = editor.openVerdictModal(editor.row(id))
      assert.equal(edit.seen.checked_at, loaded)
      assert.deepEqual(oneRow(await editor.saveVerdict({ ...edit, notes: 'исправлено' })), { id })
      assert.equal(stored(id).check_result_notes, 'исправлено')
      // Сразу вторая правка: в строке уже отметка браузера (toISOString), а не ответ сервера.
      oneRow(await editor.saveVerdict({ ...editor.openVerdictModal(editor.row(id)), notes: 'ещё раз' }))
      assert.equal(stored(id).check_result_notes, 'ещё раз')
    })

    it('прежний статус устарел или заявка удалена: ноль строк без ошибки, ничего не меняется', async () => {
      const nothing = (res, what) => {
        assert.equal(res.error, null, `${what}: ${res.error?.message}`)
        assert.deepEqual(res.data, [], what)
      }
      const attempts = async (editor, cost, ids, what) => {
        const before_ = ids.all.map(stored)
        nothing(await editor.changeStage(ids.work, 'completed'), `${what}: этап`)
        nothing(await editor.moveOnBoard('stage', ids.work, 'completed', ids.done), `${what}: бросок в другую колонку`)
        nothing(await editor.moveOnBoard('stage', ids.work, 'in_work', ids.other), `${what}: бросок в своей колонке`)
        nothing(await editor.saveStoStatus(ids.work, 'completed'), `${what}: СТО`)
        nothing(await cost.saveSubmission(ids.work, 'submission_check', 'submitted'), `${what}: ОКС`)
        const modal = editor.openVerdictModal(editor.row(ids.check), 'in_work')
        nothing(await editor.saveVerdict({ ...modal, verdict: 'matches', notes: '' }), `${what}: итог проверки`)
        // Только заключение, без смены этапа: у удалённой заявки прежние значения те же — не пускает одно deleted_at.
        nothing(await editor.saveVerdict({ ...editor.openVerdictModal(editor.row(ids.check)), verdict: 'matches', notes: 'правка' }),
          `${what}: итог без смены этапа`)
        // seen — статус соседа, каким он был при расчёте сдвигов.
        assert.deepEqual(await editor.writeShifts('stage', [{ id: ids.work, value: 5, seen: 'in_work' }]), [0], `${what}: раздвижка соседа`)
        assert.deepEqual(ids.all.map(stored), before_, `${what}: строки не тронуты`)
      }
      const seed = () => {
        sql('delete from public.dc_requests')
        const ids = {
          work: add('work', { status: 'in_work' }), other: add('other', { status: 'in_work' }),
          done: add('done', { status: 'completed' }), check: add('check'),
        }
        return { ...ids, all: Object.values(ids) }
      }

      let ids = seed()
      let editor = await page()
      let cost = await page(U.cost)
      // Коллега: увёл заявку с этапа, поставил другие статусы и свой итог проверки.
      sql(`update public.dc_requests set status = 'check_result', sto_status = 'not_required', submission_check = 'incomplete' where id = '${ids.work}'`)
      sql(`update public.dc_requests set check_status = 'not_matches', checked_at = now() where id = '${ids.check}'`)
      await attempts(editor, cost, ids, 'устаревшее значение')

      ids = seed()
      editor = await page()
      cost = await page(U.cost)
      sql(`update public.dc_requests set deleted_at = now() where id in ('${ids.work}', '${ids.check}')`)
      await attempts(editor, cost, ids, 'удалённая')

      // Комментарий ОКС идёт с .single() и без условий: у удалённой он пишется, как в реестре «Удаленные».
      assert.equal((await cost.saveSubmission(ids.work, 'submission_comment', 'после удаления')).error, null)
    })

    it('30 бросков в один промежуток с раздвижкой соседей по одной записи: порядок как бросали', async () => {
      for (const side of ['над нижней', 'под верхней']) {
        sql('delete from public.dc_requests')
        const base = Math.floor(Date.now() / 1000)
        const bottom = add('bottom', { status: 'in_work', board_order_stage: base })
        add('top', { status: 'in_work', board_order_stage: base + 1 })
        // Половина заявок — из своей колонки (только место), половина — из другой (статус и место).
        const cards = Array.from({ length: 30 }, (_, i) => {
          const ds = `n${i + 1}`
          return { ds, id: add(ds, i % 2 ? { status: 'completed' } : { status: 'in_work', board_order_stage: base - 100 - i }) }
        })
        const editor = await page()
        const dropped = []
        let shifts = 0
        for (const card of cards) {
          const before_ = side === 'над нижней' ? bottom : dropped.length ? dropped[dropped.length - 1].id : bottom
          const res = await editor.moveOnBoard('stage', card.id, 'in_work', before_)
          oneRow(res)
          assert.ok(res.shifted.every((n) => n === 1), `${side}, ${card.ds}: каждый сдвиг записан`)
          shifts += res.shifted.length
          dropped.push(card)
          const names = dropped.map((c) => c.ds)
          const expected = ['top', ...(side === 'над нижней' ? names : [...names].reverse()), 'bottom']
          await editor.load()
          assert.deepEqual(editor.order('stage', 'in_work').filter((ds) => expected.includes(ds)), expected, `${side}, ${card.ds}`)
          assert.equal(editor.row(card.id).board_order_stage, res.place.value, `${side}, ${card.ds}: число дошло без потерь`)
        }
        assert.ok(shifts > 0, `${side}: до раздвижки дошло`)
        const places = editor.column('stage', 'in_work').map((r) => r.board_order_stage)
        assert.equal(new Set(places).size, places.length, `${side}: совпавших мест не осталось`)
      }
    })
  })
})
