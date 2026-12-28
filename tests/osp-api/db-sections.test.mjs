// Права разделов в шлюзе данных (server/osp-api/src/lib/dbSections.js, sectionRights.js, routes/dbGateway.js):
//   • без входа приватного не прочитать; просмотр раздела не даёт создавать, менять и удалять; отказ — до PostgREST;
//   • связанная таблица в select проверяется так же, как верхняя; колонки — где правило ограничивает колонками;
//   • запись колонками (план затрат тендера по просмотру «Тендеров») и по роли; функции — своим правилом;
//   • роли и права (user_roles, role_permissions) пишет только администратор; «none» не проходит никто;
//   • подрядчик — только по своему явному списку; права не прочитались — 503;
//   • пробный режим справочного чтения — пропуск и строка журнала, чувствительное чтение он не открывает;
//   • полнота: у каждой таблицы и функции allow.json есть правило, разделы — из списка интерфейса.
// PostgREST — подделка, которая запоминает, что до неё дошло.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECRET, userToken, projectKey } from './lib/tokens.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'jose')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const lib = (name) => import(path.join(SERVER, 'src', 'lib', name))

const GATEWAY_SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const SUPABASE_URL = 'https://testproject.supabase.co'
const U = {
  admin: '11111111-1111-4111-8111-111111111111',
  viewer: '22222222-2222-4222-8222-222222222222',   // просмотр договоров и тендеров
  editor: '33333333-3333-4333-8333-333333333333',   // правка договоров
  tasks: '44444444-4444-4444-8444-444444444444',    // только задачи
  economist: '55555555-5555-4555-8555-555555555555', // роль economist, без раздела
  guest: '66666666-6666-4666-8666-666666666666',    // одобрен, прав нет
  contractor: '77777777-7777-4777-8777-777777777777',
  unapproved: '88888888-8888-4888-8888-888888888888',
  dcEditor: '99999999-9999-4999-8999-999999999999', // правка «Заявок на ДС»
  sto: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',      // роль СТО, заявки — только просмотр
  cost: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',     // «Отдел по удорожанию», заявки — только просмотр
}
const ROWS = {
  [U.admin]: { role: 'admin', is_approved: true, perms: {} },
  [U.viewer]: { role: 'viewer', is_approved: true, perms: { contracts: [true, false], tenders: [true, false], dc_requests: [true, false] } },
  [U.editor]: { role: 'lawyer', is_approved: true, perms: { contracts: [true, true], dc_requests: [true, false] } },
  [U.tasks]: { role: 'engineer', is_approved: true, perms: { tasks: [true, true] } },
  [U.economist]: { role: 'economist', is_approved: true, perms: { tenders: [true, false] } },
  [U.guest]: { role: 'guest', is_approved: true, perms: {} },
  [U.contractor]: { role: 'contractor', counterparty_id: 'c0000000-0000-4000-8000-000000000001', is_approved: true, perms: {} },
  [U.unapproved]: { role: 'engineer', is_approved: false, perms: { contracts: [true, true] } },
  [U.dcEditor]: { role: 'engineer', is_approved: true, perms: { dc_requests: [true, true] } },
  [U.sto]: { role: 'sto', is_approved: true, perms: { dc_requests: [true, false] } },
  [U.cost]: { role: 'udorojanie', is_approved: true, perms: { dc_requests: [true, false] } },
}

const ALLOW = {
  tables: {
    contracts: { authenticated: ['delete', 'insert', 'select', 'update'] },
    dc_requests: { authenticated: ['delete', 'insert', 'select', 'update'] },
    tasks: { authenticated: ['delete', 'insert', 'select', 'update'] },
    tenders: { anon: ['select'], authenticated: ['delete', 'insert', 'select', 'update'] },
    objects: { authenticated: ['delete', 'insert', 'select', 'update'] },
    user_roles: { authenticated: ['delete', 'insert', 'select', 'update'] },
    role_permissions: { authenticated: ['delete', 'insert', 'select', 'update'] },
    s3_documents: { authenticated: ['delete', 'insert', 'select', 'update'] },
    contract_audit_log: { authenticated: ['delete', 'insert', 'select', 'update'] },
    tender_bid_rates: { authenticated: ['select'] },
    tender_bid_supply_access: { authenticated: ['select'] },
  },
  rpc: { psdc_apply: ['authenticated'], osp_can: ['authenticated'], bid_rates_save: ['authenticated'], bid_tender_result: ['authenticated'] },
}
const C_VIEW = [['contracts', 'view']]
const MAP = {
  tables: {
    contracts: { read: 'sensitive', select: [{ any: C_VIEW }, { any: [['dc_requests', 'view']] }, { any: [['tasks', 'view']], columns: ['id', 'contract_number', 'object_id'] }],
      insert: [{ any: [['contracts', 'edit']] }], update: [{ any: [['contracts', 'edit']] }], delete: [{ any: [['contracts', 'edit']] }] },
    dc_requests: { read: 'sensitive', select: [{ any: [['dc_requests', 'view']] }], insert: [{ any: [['dc_requests', 'edit']] }], update: [{ any: [['dc_requests', 'edit']] }], delete: [{ any: [['dc_requests', 'edit']] }] },
    tasks: { read: 'reference', select: 'employee', insert: 'employee', update: 'employee', delete: 'employee' },
    tenders: { read: 'reference', select: [{ any: [['tenders', 'view']] }],
      insert: [{ any: [['tenders', 'edit']] }],
      update: [{ any: [['tenders', 'edit']] }, { any: [['tenders', 'view']], columns: ['cost_plan_link', 'cost_plan_status'] }, { role: ['economist', 'engineer'], columns: ['tg_published'] }],
      delete: 'admin' },
    objects: { read: 'reference', select: 'employee', insert: [{ any: [['objects', 'edit']] }], update: [{ any: [['objects', 'edit']] }], delete: 'admin' },
    user_roles: { read: 'sensitive', select: 'employee', insert: 'admin', update: 'admin', delete: 'admin' },
    role_permissions: { read: 'sensitive', select: 'employee', insert: 'admin', update: 'admin', delete: 'admin' },
    s3_documents: { read: 'sensitive', select: 'employee', insert: 'none', update: 'none', delete: 'none' },
    contract_audit_log: { read: 'sensitive', select: [{ any: C_VIEW }], insert: [{ any: [['contracts', 'edit']] }], update: 'none', delete: 'none' },
    tender_bid_rates: { read: 'sensitive', select: 'admin' },
    tender_bid_supply_access: { read: 'sensitive', select: [{ any: [['tenders', 'edit']] }] },
  },
  rpc: {
    psdc_apply: { kind: 'write', read: 'sensitive', call: [{ any: [['contracts', 'edit']] }] },
    osp_can: { kind: 'read', read: 'reference', call: 'employee' },
    bid_rates_save: { kind: 'write', read: 'sensitive', call: 'admin' },
    bid_tender_result: { kind: 'read', read: 'sensitive', call: 'admin' },
  },
}
// Колонки, которые подрядчику можно читать у таблицы разрешения на цены снабжения, — настоящий список из allow-contractor.json.
const REAL_CONTRACTOR = JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', 'allow-contractor.json'), 'utf8'))
const CONTRACTOR_ALLOW = {
  tables: { tender_bid_rates: { authenticated: ['select'] }, tender_bid_supply_access: { authenticated: ['select'] } },
  rpc: { bid_rates_save: ['authenticated'], bid_tender_result: ['authenticated'] },
  readColumns: REAL_CONTRACTOR.readColumns,
}

describe('права разделов: правила и разбор запроса', { skip }, () => {
  it('select разбирается в дерево: колонки, псевдонимы, связи; непонятное — отказ', async () => {
    const { parseSelect, embedsOf, queryColumnsFor } = await lib('dbSections.js')
    const tree = parseSelect('id, num:contract_number, objects(name), winner:counterparties!fk(id, contacts(full_name)), amount::text')
    assert.deepEqual(tree.cols.map((c) => [c.name, c.complex]), [['id', false], ['contract_number', false], ['amount', true]])
    assert.deepEqual(embedsOf(tree).map((e) => [e.path.join('.'), e.rel]), [['objects', 'objects'], ['winner', 'counterparties'], ['winner.contacts', 'contacts']])
    assert.equal(parseSelect('').star, true, 'без select — все колонки')
    assert.throws(() => parseSelect('a(b'), /скобка/)
    assert.throws(() => parseSelect('x::int(id)'), /приведение/)
    const q = queryColumnsFor(new URLSearchParams('select=id&contract_amount=gt.0&order=contract_date.desc,id&winner.name=eq.x&or=(a.eq.1)'), [])
    assert.deepEqual([...q.cols].sort(), ['contract_amount', 'contract_date', 'id'])
    assert.equal(q.logic, true)
    assert.deepEqual([...queryColumnsFor(new URLSearchParams('winner.name=eq.x&winner.order=id'), ['winner']).cols].sort(), ['id', 'name'])
  })

  it('расчёт прав повторяет osp_can: администратор — всё; заблокированный, не одобренный и подрядчик — ничего', async () => {
    const { rightsFromRow } = await lib('sectionRights.js')
    const perms = { contracts: [true, false] }
    assert.equal(rightsFromRow({ role: 'lawyer', is_approved: true, perms }).can('contracts', 'view'), true)
    assert.equal(rightsFromRow({ role: 'lawyer', is_approved: true, perms }).can('contracts', 'edit'), false)
    assert.equal(rightsFromRow({ role: 'lawyer', is_approved: true, is_blocked: true, perms }).can('contracts', 'view'), false)
    assert.equal(rightsFromRow({ role: 'lawyer', is_approved: false, perms }).employee, false)
    assert.equal(rightsFromRow({ role: 'lawyer', is_approved: true, counterparty_id: 'x', perms }).can('contracts', 'view'), false)
    assert.equal(rightsFromRow({ role: 'contractor', is_approved: true, perms }).contractor, true)
    const admin = rightsFromRow({ role: 'admin', is_approved: true, perms: {} })
    assert.equal(admin.admin && admin.can('anything', 'edit'), true)
    assert.equal(rightsFromRow({ role: 'admin', is_approved: false, perms: {} }).admin, false, 'неодобренный admin — не администратор')
    assert.equal(rightsFromRow(null, true).admin, true, 'суперадминистратор')
    assert.equal(rightsFromRow(null, false), null, 'нет учётки — прав нет')
  })

  it('карта проверяется при загрузке: неизвестный раздел, правило и колонки у функции — ошибка', async () => {
    const { validateSectionMap } = await lib('dbSections.js')
    const bad = (t) => ({ tables: { x: { read: 'sensitive', select: t } }, rpc: {} })
    assert.throws(() => validateSectionMap(bad([{ any: [['nope', 'view']] }])), /неизвестный раздел/)
    assert.throws(() => validateSectionMap(bad('everyone')), /правило/)
    assert.throws(() => validateSectionMap({ tables: {}, rpc: { f: { kind: 'read', read: 'sensitive', call: [{ any: C_VIEW, columns: ['a'] }] } } }), /колонки/)
    assert.doesNotThrow(() => validateSectionMap(MAP))
  })
})

describe('права разделов: шлюз', { skip }, () => {
  let buildApp
  let upstream
  let seen
  let app
  let logs
  let rightsFail
  let modes

  const call = (method, url, { who, body, headers = {} } = {}) => app.inject({
    method, url, payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(who ? { authorization: `Bearer ${userToken(SUPABASE_URL, who)}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  })
  const reached = () => seen.length

  async function makeApp(limits = undefined, sectionMap = MAP) {
    await app?.close()
    logs = []
    const { rightsFromRow } = await lib('sectionRights.js')
    app = buildApp({
      ...(limits ? { limits } : {}),
      logger: { level: 'info', stream: { write: (l) => logs.push(String(l)) } },
      config: {
        host: '127.0.0.1', port: 0, supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: projectKey('service_role'),
        supabaseJwtSecret: SECRET, anthropicApiKey: '', ratesApiKeys: [], required: ['supabase'], s3: {},
        dbGateway: { upstream: upstream.url, secret: GATEWAY_SECRET, dbRole: 'portal_owner' },
        security: { dbSectionsWrite: modes.write, dbSectionsReadReference: modes.readReference, apiKeysSource: 'env', uploadMaxBytes: 104857600, uploadMaxBytesRd: 314572800 },
      },
      deps: {
        allow: ALLOW, sectionMap, contractorAllow: CONTRACTOR_ALLOW,
        sectionRights: { get: async (id) => { if (rightsFail) throw Object.assign(new Error('down'), { code: '57P01' }); return rightsFromRow(ROWS[id] || null) } },
      },
    })
    await app.ready()
  }

  before(async () => {
    ;({ buildApp } = await import(path.join(SERVER, 'src', 'app.js')))
    seen = []
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end('[]')
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    upstream = { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
  })
  after(async () => {
    await app?.close()
    await upstream?.close()
  })
  beforeEach(async () => {
    seen.length = 0
    rightsFail = false
    modes = { write: 'enforce', readReference: 'enforce' }
    await makeApp()
  })

  it('без входа приватное не читается: 401 до PostgREST', async () => {
    for (const url of ['/api/db/contracts', '/api/db/user_roles', '/api/db/s3_documents', '/api/db/contract_audit_log']) {
      assert.equal((await call('GET', url)).statusCode, 401, url)
    }
    assert.equal((await call('POST', '/api/db/rpc/psdc_apply', { body: {} })).statusCode, 401)
    assert.equal(reached(), 0)
  })

  it('просмотр договоров: читать можно; создать, изменить, удалить, upsert — 403 до PostgREST', async () => {
    assert.equal((await call('GET', '/api/db/contracts?select=*', { who: U.viewer })).statusCode, 200)
    assert.equal(reached(), 1)
    seen.length = 0
    for (const [method, url, body, headers] of [
      ['POST', '/api/db/contracts', { contract_number: '1' }],
      ['PATCH', '/api/db/contracts?id=eq.x', { contract_number: '2' }],
      ['DELETE', '/api/db/contracts?id=eq.x'],
      ['POST', '/api/db/contracts', { id: 'x' }, { prefer: 'resolution=merge-duplicates' }],
    ]) {
      const res = await call(method, url, { who: U.viewer, body, headers })
      assert.equal(res.statusCode, 403, `${method} ${url}`)
      assert.equal(res.json().code, '42501')
    }
    assert.equal(reached(), 0, 'ни один запрос записи до PostgREST не дошёл')
    assert.equal((await call('PATCH', '/api/db/contracts?id=eq.x', { who: U.editor, body: { contract_number: '2' } })).statusCode, 200)
  })

  it('связанная таблица в select — по своему правилу; без права — 403 всего запроса', async () => {
    assert.equal((await call('GET', '/api/db/dc_requests?select=*,contracts(*)', { who: U.viewer })).statusCode, 200)
    const res = await call('GET', '/api/db/tasks?select=*,contracts(*)', { who: U.guest })
    assert.equal(res.statusCode, 403)
    assert.match(res.json().message, /contracts/)
  })

  it('чтение колонками: задачам — id и номер договора; «*», другая колонка, условие по ней, or — 403', async () => {
    assert.equal((await call('GET', '/api/db/contracts?select=id,contract_number', { who: U.tasks })).statusCode, 200)
    assert.equal((await call('GET', '/api/db/tasks?select=id,contracts(id,contract_number)', { who: U.tasks })).statusCode, 200)
    seen.length = 0
    for (const url of [
      '/api/db/contracts?select=*',
      '/api/db/contracts',
      '/api/db/contracts?select=id,contract_amount',
      '/api/db/contracts?select=id&contract_amount=gt.1000000',
      '/api/db/contracts?select=id&or=(contract_amount.gt.0,id.eq.1)',
      '/api/db/contracts?select=id&order=contract_amount.desc',
      '/api/db/tasks?select=id,contracts(*)',
      '/api/db/tasks?select=id,contracts(id)&contracts.contract_amount=gt.0',
    ]) {
      assert.equal((await call('GET', url, { who: U.tasks })).statusCode, 403, url)
    }
    assert.equal(reached(), 0)
  })

  it('запись колонками: просмотр «Тендеров» — только план затрат; роль — только своё; ключи тела проверяются', async () => {
    assert.equal((await call('PATCH', '/api/db/tenders?id=eq.t', { who: U.viewer, body: { cost_plan_link: 'https://x' } })).statusCode, 200)
    seen.length = 0
    assert.equal((await call('PATCH', '/api/db/tenders?id=eq.t', { who: U.viewer, body: { status: 'Завершен' } })).statusCode, 403)
    assert.equal((await call('PATCH', '/api/db/tenders?id=eq.t', { who: U.viewer, body: { cost_plan_link: 'x', status: 'y' } })).statusCode, 403)
    assert.equal((await call('POST', '/api/db/tenders', { who: U.viewer, body: [{ cost_plan_link: 'x' }] })).statusCode, 403, 'вставка — нужна правка')
    assert.equal(reached(), 0)
    // Роль economist: tg_published, а план затрат — по просмотру «Тендеров», который у неё есть.
    assert.equal((await call('PATCH', '/api/db/tenders?id=eq.t', { who: U.economist, body: { tg_published: true } })).statusCode, 200)
    assert.equal((await call('PATCH', '/api/db/tenders?id=eq.t', { who: U.guest, body: { tg_published: true } })).statusCode, 403)
  })

  // Настоящая карта: права на место карточки релиз не расширяет (миграция 20270423).
  it('доска «Заявок на ДС»: место карточки пишет правка раздела; СТО и отделу по удорожанию колонка места закрыта, их колонки — как были', async () => {
    const { loadSectionMap } = await lib('dbSections.js')
    await makeApp(undefined, loadSectionMap())
    const places = ['board_order_stage', 'board_order_sto', 'board_order_oks']
    const patch = (who, body, column) => call('PATCH', `/api/db/dc_requests?id=eq.x&select=${column}`, { who, body, headers: { prefer: 'return=representation' } })
    for (const [who, own, place] of [
      [U.sto, { sto_status: 'in_progress', updated_at: '2026-12-29T00:00:00Z' }, 'board_order_sto'],
      [U.cost, { submission_check: 'submitted', updated_at: '2026-12-29T00:00:00Z' }, 'board_order_oks'],
    ]) {
      // Свой статус меняется, и место, поставленное базой, из ответа читается.
      assert.equal((await patch(who, own, place)).statusCode, 200, place)
      seen.length = 0
      for (const column of places) {
        for (const body of [{ ...own, [column]: 1 }, { [column]: null }]) {
          const res = await patch(who, body, column)
          assert.equal(res.statusCode, 403, `${who} ${column}`)
          assert.equal(res.json().code, '42501')
        }
      }
      assert.equal(reached(), 0, 'запрос с колонкой места до PostgREST не дошёл')
    }
    for (const column of places) assert.equal((await patch(U.dcEditor, { [column]: 1 }, column)).statusCode, 200, column)
  })

  it('функции: без права — 403; служебная — любому сотруднику', async () => {
    assert.equal((await call('POST', '/api/db/rpc/psdc_apply', { who: U.viewer, body: {} })).statusCode, 403)
    assert.equal((await call('POST', '/api/db/rpc/psdc_apply', { who: U.editor, body: {} })).statusCode, 200)
    assert.equal((await call('POST', '/api/db/rpc/osp_can', { who: U.guest, body: {} })).statusCode, 200)
  })

  it('роли и права пишет только администратор; «none» не проходит никто', async () => {
    for (const who of [U.viewer, U.editor, U.guest]) {
      assert.equal((await call('PATCH', `/api/db/user_roles?user_id=eq.${who}`, { who, body: { role: 'admin' } })).statusCode, 403)
      assert.equal((await call('POST', '/api/db/role_permissions', { who, body: { role: 'guest', section: 'contracts', can_view: true } })).statusCode, 403)
    }
    assert.equal(reached(), 0)
    assert.equal((await call('PATCH', `/api/db/user_roles?user_id=eq.${U.guest}`, { who: U.admin, body: { role: 'viewer' } })).statusCode, 200)
    for (const who of [U.admin, U.editor]) {
      assert.equal((await call('PATCH', '/api/db/s3_documents?id=eq.x', { who, body: { s3_key: 'other' } })).statusCode, 403)
      assert.equal((await call('DELETE', '/api/db/contract_audit_log?id=eq.x', { who })).statusCode, 403)
      assert.equal((await call('PATCH', '/api/db/contract_audit_log?id=eq.x', { who, body: { description: 'правка' } })).statusCode, 403)
    }
  })

  it('не одобренный — 403; права не прочитались — 503', async () => {
    assert.equal((await call('GET', '/api/db/contracts', { who: U.unapproved })).statusCode, 403)
    rightsFail = true
    const res = await call('GET', '/api/db/objects', { who: U.viewer })
    assert.equal(res.statusCode, 503)
    assert.equal(res.json().code, 'OSP_RIGHTS_UNAVAILABLE')
    assert.equal(reached(), 0)
  })

  it('подрядчик — только по своему списку: всё остальное из allow.json — 403', async () => {
    assert.equal((await call('GET', '/api/db/tender_bid_rates?select=id', { who: U.contractor })).statusCode, 200)
    assert.equal((await call('POST', '/api/db/rpc/bid_rates_save', { who: U.contractor, body: {} })).statusCode, 200, 'функция подрядчика (в карте — admin)')
    seen.length = 0
    // Вне списка — как у учётки с регистрации: «такой таблицы / функции нет» (404) или 403; до PostgREST — ничего.
    for (const table of Object.keys(ALLOW.tables).filter((t) => !CONTRACTOR_ALLOW.tables[t])) {
      assert.ok([403, 404].includes((await call('GET', `/api/db/${table}?select=id`, { who: U.contractor })).statusCode), table)
    }
    for (const fn of Object.keys(ALLOW.rpc).filter((f) => !CONTRACTOR_ALLOW.rpc[f])) {
      assert.ok([403, 404].includes((await call('POST', `/api/db/rpc/${fn}`, { who: U.contractor, body: {} })).statusCode), fn)
    }
    assert.equal(reached(), 0)
  })

  it('В11: подрядчик читает разрешение на цены снабжения только по колонкам списка — имён сотрудников (decided_by…) не видит', async () => {
    const table = '/api/db/tender_bid_supply_access'
    // Запрос кабинета (loadSupplyAccess): колонки перечислены, условия — по организации и тендеру.
    for (const url of [
      `${table}?select=status%2Crequested_at%2Cdecided_at&tender_id=eq.t&counterparty_id=eq.c&limit=1`,
      `${table}?select=status,%20requested_at,%20decided_at&tender_id=eq.t&counterparty_id=eq.c&order=decided_at.desc.nullslast&limit=1`,
      `${table}?select=tender_id,status&status=eq.requested`,
    ]) assert.equal((await call('GET', url, { who: U.contractor })).statusCode, 200, url)
    assert.equal(reached(), 3)
    seen.length = 0
    // Без перечня колонок, «*», закрытая колонка в select, в условии, в сортировке — отказ до PostgREST: по значению имени можно было бы
    // подобрать фамилию фильтром или порядком строк.
    for (const url of [
      table,
      `${table}?select=*`,
      `${table}?select=status,decided_by_name`,
      `${table}?select=decided_by`,
      `${table}?select=requested_by_name&tender_id=eq.t`,
      `${table}?select=status&decided_by_name=eq.Иванов`,
      `${table}?select=status&decided_by_name=gt.A`,
      `${table}?select=status&decided_by=not.is.null`,
      `${table}?select=status&order=decided_by_name.asc`,
      `${table}?select=status&order=status.asc,requested_by.desc`,
    ]) {
      const res = await call('GET', url, { who: U.contractor })
      assert.equal(res.statusCode, 403, url)
      assert.equal(res.json().code, '42501', url)
    }
    assert.equal(reached(), 0, 'ни один запрос с закрытыми колонками до PostgREST не дошёл')
    // Сотрудника (и администратора в просмотре «как подрядчик») список колонок не касается; у таблиц без списка подрядчик читает как раньше.
    assert.equal((await call('GET', `${table}?select=*`, { who: U.admin })).statusCode, 200)
    assert.equal((await call('GET', '/api/db/tender_bid_rates?select=*&tender_id=eq.t', { who: U.contractor })).statusCode, 200)
  })

  // PostgREST разбирает select без требования конца строки: на непонятном первом элементе список пуст и уходит «SELECT *».
  it('select с пустым или неразобранным элементом — 400: договоры с ограничением по разделу и разрешение на цены у подрядчика', async () => {
    const broken = [',id', 'id,,status', 'id,', ',', '.,id', '(,id', '$,id', ':x,id', '...x', '%0Aid', '%C2%A0id', 'contracts(,id)', 'id,contracts()x']
    for (const value of broken) {
      for (const [who, table] of [[U.tasks, 'contracts'], [U.tasks, 'tasks'], [U.contractor, 'tender_bid_supply_access'], [U.admin, 'contracts']]) {
        const url = `/api/db/${table}?select=${value}`
        const res = await call('GET', url, { who })
        assert.equal(res.statusCode, 400, `${url} → ${res.body}`)
        assert.equal(res.json().code, 'PGRST100', url)
      }
    }
    assert.equal(reached(), 0)
  })

  // Отброшенный PostgREST хвост — это пропавшее условие: на PATCH и DELETE затронуло бы больше строк, чем написано.
  it('условие, которое PostgREST прочитал бы не целиком или выбросил, — 400 на изменении и удалении; «?» в значении не обрезает адрес', async () => {
    for (const query of [
      'and=(status.eq.x),id.eq.1', 'or=(id.eq.1)x', 'tenders.or=(id.eq.1),id.eq.2', 'and=id.eq.1', 'id=not.in.(1)x,2)', 'status=eq.x&id.eq.1',
      'status=eq.x&id', 'id)x=eq.1', 'columns=status)x', 'on_conflict=id)x,name', '?id=eq.1',
    ]) {
      for (const method of ['PATCH', 'DELETE']) {
        const res = await call(method, `/api/db/tenders?${query}`, { who: U.admin, ...(method === 'PATCH' ? { body: { status: 'x' } } : {}) })
        assert.equal(res.statusCode, 400, `${method} ${query} → ${res.body}`)
      }
    }
    assert.equal(reached(), 0)
    assert.equal((await call('DELETE', '/api/db/tenders?work_description=eq.why?&id=eq.1', { who: U.admin })).statusCode, 200)
    assert.match(seen.at(-1).url, /why\?&id=eq\.1$/, 'в PostgREST уходят оба условия')
  })

  // Проверки колонок сопоставляют каждую связь с параметрами, а процесс один: число тех и других ограничено.
  it('больше 200 параметров или 100 связей в select — 400, на самом пределе запрос проходит', async () => {
    const params = (count) => `/api/db/tenders?select=id&${Array(count - 1).fill('id=neq.1').join('&')}`
    const relations = (count) => `/api/db/tenders?select=${'o:objects(id),'.repeat(count)}id`
    for (const url of [params(200), relations(100)]) {
      const res = await call('GET', url, { who: U.admin })
      assert.equal(res.statusCode, 200, res.body)
    }
    const passed = reached()
    for (const [url, message] of [
      [params(201), /Слишком много параметров запроса \(больше 200\)/],
      [relations(101), /Слишком много связей в select \(больше 100\)/],
      [`${relations(60)}&select=${'b:objects(id),'.repeat(41)}id`, /Слишком много связей/],
    ]) {
      for (const who of [U.admin, U.contractor]) {
        const res = await call('GET', url, { who })
        assert.equal(res.statusCode, 400, res.body)
        assert.equal(res.json().code, 'PGRST100')
        assert.match(res.json().message, message)
      }
    }
    assert.equal(reached(), passed)
  })

  it('bid_tender_result: подрядчику по его списку; сотрудник — только администратор (просмотр «как подрядчик»); остальным — 403', async () => {
    const rpc = (who) => call('POST', '/api/db/rpc/bid_tender_result', { who, body: { p_tender: 't' } })
    assert.equal((await rpc(U.contractor)).statusCode, 200)
    assert.equal((await call('POST', '/api/db/rpc/bid_tender_result', { who: U.admin, body: { p_tender: 't', p_account: 'a' } })).statusCode, 200)
    seen.length = 0
    for (const who of [U.viewer, U.editor, U.economist, U.guest, U.unapproved]) assert.equal((await rpc(who)).statusCode, 403, who)
    assert.equal((await call('POST', '/api/db/rpc/bid_tender_result', { body: { p_tender: 't' } })).statusCode, 401, 'без входа')
    assert.equal(reached(), 0)
  })

  it('подрядчик от администратора — профиль недоверенного (25.11.2026): простые условия, тело до 2 МБ, свой лимит; сотрудника не касается', async () => {
    // Форма запроса кабинета проходит: простые условия, порядок, диапазон, not.is.null.
    for (const url of [
      '/api/db/tender_bid_rates?select=id,kind,price&tender_id=eq.t1&order=updated_at.desc,id.asc&limit=1000&offset=0',
      '/api/db/tender_bid_rates?select=*&price=not.is.null&tender_id=in.(a,b)',
    ]) assert.equal((await call('GET', url, { who: U.contractor })).statusCode, 200, url)
    seen.length = 0
    // Остальное — отказ до PostgREST.
    for (const url of [
      '/api/db/tender_bid_rates?select=id&or=(price.gt.0,id.eq.1)',
      '/api/db/tender_bid_rates?select=id&name=ilike.*бетон*',
      '/api/db/tender_bid_rates?select=id&name=match.^a',
      '/api/db/tender_bid_rates?select=id,tender_bid_rates(id)',
      '/api/db/tender_bid_rates?select=id,price::text',
    ]) {
      const res = await call('GET', url, { who: U.contractor })
      assert.equal(res.statusCode, 400, url)
      assert.equal(res.json().code, 'PGRST100', url)
    }
    const big = await app.inject({ method: 'POST', url: '/api/db/rpc/bid_rates_save', payload: Buffer.alloc(3 * 1024 * 1024, 0x20),
      headers: { authorization: `Bearer ${userToken(SUPABASE_URL, U.contractor)}`, 'content-type': 'application/json' } })
    assert.equal(big.statusCode, 413, 'тело больше 2 МБ')
    assert.equal(reached(), 0)
    // Сотрудник — как раньше: сложные условия проходят.
    assert.equal((await call('GET', '/api/db/contracts?select=id&or=(contract_amount.gt.0,id.eq.1)', { who: U.viewer })).statusCode, 200)

    // Свой лимит запросов: исчерпан у подрядчика — 429; сотрудник им не ограничен.
    const { DEFAULT_LIMITS } = await lib('limits.js')
    await makeApp({ ...DEFAULT_LIMITS, dbContractorPerUser: { max: 2, windowMs: 60_000 } })
    const q = () => call('GET', '/api/db/tender_bid_rates?select=id', { who: U.contractor })
    assert.equal((await q()).statusCode, 200)
    assert.equal((await q()).statusCode, 200)
    const over = await q()
    assert.deepEqual([over.statusCode, over.json().code], [429, 'OSP_RATE_LIMIT'])
    for (let i = 0; i < 4; i++) assert.equal((await call('GET', '/api/db/contracts?select=id', { who: U.viewer })).statusCode, 200)
  })

  it('пробный режим справочников: пропуск и строка журнала; чувствительное чтение — отказ и в нём', async () => {
    modes = { write: 'enforce', readReference: 'log' }
    await makeApp()
    assert.equal((await call('GET', '/api/db/tenders?select=id', { who: U.guest })).statusCode, 200, 'справочник — пропуск')
    assert.match(logs.join(''), /db section would deny/)
    assert.doesNotMatch(logs.join(''), /@/, 'без почты в журнале')
    assert.equal((await call('GET', '/api/db/contracts?select=id', { who: U.guest })).statusCode, 403, 'договоры — чувствительное')
    assert.equal((await call('PATCH', '/api/db/objects?id=eq.x', { who: U.guest, body: { name: 'x' } })).statusCode, 403, 'запись — по своему режиму')
  })

  it('аварийный режим записи (log): запись проходит, отказ — в журнал', async () => {
    modes = { write: 'log', readReference: 'enforce' }
    await makeApp()
    assert.equal((await call('PATCH', '/api/db/objects?id=eq.x', { who: U.guest, body: { name: 'x' } })).statusCode, 200)
    assert.match(logs.join(''), /db section would deny/)
  })
})

describe('права разделов: настоящая карта и списки', { skip }, () => {
  const read = (p) => JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', p), 'utf8'))

  it('у каждой таблицы и функции allow.json есть правило, и наоборот; разделы — из списка интерфейса', async () => {
    const { validateSectionMap, SECTION_KEYS } = await lib('dbSections.js')
    const allow = read('allow.json')
    const map = validateSectionMap(read('db-sections.json'))
    assert.deepEqual(Object.keys(map.tables).sort(), Object.keys(allow.tables).sort(), 'таблицы')
    assert.deepEqual(Object.keys(map.rpc).sort(), Object.keys(allow.rpc).sort(), 'функции')
    const ui = fs.readFileSync(path.join(ROOT, 'src', 'contexts', 'roleConstants.js'), 'utf8')
    const uiSections = new Set([...ui.slice(ui.indexOf('export const SECTIONS')).matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]))
    assert.deepEqual([...SECTION_KEYS].sort(), [...uiSections].sort(), 'список разделов = SECTIONS интерфейса')
  })

  it('итог тендера (20270404): подрядчику — да, учётке с регистрации — нет, сотруднику — только администратору; имена в разрешении снабжения закрыты', async () => {
    const { decide, SELF_REGISTERED_ALLOW } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const contractor = read('allow-contractor.json')
    const map = read('db-sections.json')
    assert.deepEqual(contractor.rpc.bid_tender_result, ['authenticated'])
    assert.equal(read('allow-self-contractor.json').rpc.bid_tender_result, undefined, 'учётке с регистрации функция не нужна: ей итога нет')
    assert.equal(decide(SELF_REGISTERED_ALLOW, 'authenticated', 'POST', 'rpc', 'bid_tender_result').status, 404)
    assert.equal(map.rpc.bid_tender_result.call, 'admin', 'сотрудник — только просмотр «как подрядчик»')
    assert.equal(map.rpc.bid_tender_result.read, 'sensitive')
    const open = contractor.readColumns.tender_bid_supply_access
    assert.ok(contractor.tables.tender_bid_supply_access, 'список колонок — у таблицы из списка подрядчика')
    for (const closed of ['decided_by', 'decided_by_name', 'requested_by', 'requested_by_name']) assert.ok(!open.includes(closed), `${closed} подрядчику закрыт`)
    // То, что читает кабинет (contractorBids.js, loadSupplyAccess), в списке есть.
    const client = fs.readFileSync(path.join(ROOT, 'src', 'services', 'contractorBids.js'), 'utf8')
    const read1 = client.slice(client.indexOf('export async function loadSupplyAccess'))
    const cols = /\.from\('tender_bid_supply_access'\)\s*\.select\('([^']+)'\)/.exec(read1)[1].split(',').map((c) => c.trim())
    for (const c of cols) assert.ok(open.includes(c), `кабинет читает ${c}`)
    for (const c of ['tender_id', 'counterparty_id']) assert.ok(open.includes(c), `условие по ${c}`)
  })

  // PostgREST читает путь связи в условии и order по псевдониму ИЛИ по имени отношения, без пробелов и кавычек: «только эти колонки»
  // действует при любом написании.
  it('«только эти колонки» связи: условие и порядок по имени отношения, в кавычках, order=связь(колонка) и путь мимо select — отказ', async () => {
    const { decideSections, loadSectionMap } = await lib('dbSections.js')
    const { rightsFromRow } = await lib('sectionRights.js')
    const rights = rightsFromRow({ role: 'engineer', is_approved: true, perms: { tenders: [true, false] } })
    const decide = (address) => {
      const [name, query] = address.split('?')
      const params = new URLSearchParams(query)
      return decideSections(loadSectionMap(), rights, { kind: 'table', name, method: 'GET', actions: ['select'], select: params.get('select'), params,
        modes: { write: 'enforce', readReference: 'enforce' } }).denied.map((d) => d.what)
    }
    // «Тендерам» без раздела «Объекты» у документов открыты только перечисленные колонки: file_url среди них нет.
    for (const address of [
      'objects?select=id,d:object_documents!inner(id)&d.file_url=like.*',
      'objects?select=id,d:object_documents!inner(id)&object_documents.file_url=like.*',
      'objects?select=id,d:object_documents!inner(id)&%22object_documents%22.file_url=like.*',
      'objects?select=id,d:object_documents!inner(id)&%22d%22.file_url=like.*',
      'objects?select=id,d:object_documents!inner(id)&%20object_documents%20.file_url=like.*',
      'objects?select=id,d:object_documents!inner(id)&object_documents.or=(file_url.like.*)',
      'objects?select=id,d:object_documents!inner(id)&object_documents.order=file_url',
      'objects?select=id,d:object_documents(id)&order=object_documents(file_url).desc',
      'objects?select=id,d:object_documents(id)&order=d(file_url)',
      'objects?select=id,d:object_documents(id)&nosuch.file_url=like.*',
      'objects?select=id,d:object_documents(id)&order=nosuch(file_url)',
    ]) {
      assert.ok(decide(address).some((w) => w.startsWith('object_documents.select')), `${address} → ${decide(address)}`)
    }
    // Разрешённые колонки тем же написанием и запросы без ограничения колонками проходят.
    for (const address of [
      'objects?select=id,d:object_documents!inner(id)&object_documents.name=ilike.*x*&object_documents.order=name',
      'objects?select=id,d:object_documents(id,name)&order=object_documents(name).desc&d.document_type=eq.x',
      'objects?select=id,d:object_documents(id)&order=name&name=ilike.*x*',
      'tenders?select=id,objects!inner(id,name)&objects.name=ilike.*x*&order=objects(name)',
    ]) assert.deepEqual(decide(address), [], address)
  })

  it('решения, принятые явно: роли и права — администратор; журналы и строки файлов через шлюз не меняются', () => {
    const map = read('db-sections.json')
    for (const t of ['user_roles', 'roles', 'role_permissions']) {
      for (const a of ['insert', 'update', 'delete']) if (map.tables[t]?.[a] !== undefined) assert.equal(map.tables[t][a], 'admin', `${t}.${a}`)
    }
    for (const t of Object.keys(map.tables).filter((x) => x.endsWith('_audit_log'))) {
      assert.equal(map.tables[t].update ?? 'none', 'none', `${t}.update`)
      assert.equal(map.tables[t].delete ?? 'none', 'none', `${t}.delete`)
    }
    for (const a of ['insert', 'update', 'delete']) assert.equal(map.tables.s3_documents[a] ?? 'none', 'none', `s3_documents.${a}`)
    assert.equal(map.tables.contracts.read, 'sensitive')
  })

  it('список подрядчика — часть allow.json; учётка с регистрации — часть списка подрядчика', () => {
    const allow = read('allow.json')
    const contractor = read('allow-contractor.json')
    const self = read('allow-self-contractor.json')
    for (const [t, roles] of Object.entries(contractor.tables)) {
      for (const a of roles.authenticated || []) assert.ok(allow.tables[t]?.authenticated?.includes(a), `${t}.${a} нет в allow.json`)
    }
    for (const f of Object.keys(contractor.rpc)) assert.ok(allow.rpc[f], `${f} нет в allow.json`)
    for (const [t, roles] of Object.entries(self.tables)) {
      for (const a of roles.authenticated || []) assert.ok(contractor.tables[t]?.authenticated?.includes(a), `учётка с регистрации: ${t}.${a} нет в списке подрядчика`)
    }
    for (const f of Object.keys(self.rpc)) assert.ok(contractor.rpc[f], `учётка с регистрации: ${f} нет в списке подрядчика`)
  })
})
