// Внешний API «Заявки на ДС» (server/osp-api/src/lib/dcRequestsApi.js; допуск — lib/serviceApi.js): служебный ключ dc_requests.
//   • решение по настоящей карте разделов (db-sections.json): заявки — чтение, создание, правка (в том числе «Статус ОКС»), история — чтение
//     и запись; безвозвратного удаления, чужих разделов, настроек и строк файлов — нет;
//   • шлюз /api/db/*: два вида служебных ключей не открывают таблицы друг друга; журнал — с разделом ключа;
//   • файлы: только владелец dc_request; файл чужого владельца не скачать, не изменить и не удалить; автор — «API: <название>»; ключ
//     «Тендеры» на этих адресах — 403 и наоборот.
// Таблицы ключей на настоящей базе — tests/osp-api/api-keys.test.mjs; коды без ключа — tests/osp-api/access.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const load = (...p) => import(path.join(SERVER, 'src', ...p))
const SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const DC_ID = '7b000000-0000-4000-8000-000000000001'
const TN_ID = '7b000000-0000-4000-8000-000000000002'
const KEYS = {
  'dc-good': { ok: true, key: { id: DC_ID, limitKey: DC_ID, name: 'Робот ДС', prefix: 'osp_AAAABBBB', expiresOn: '2027-12-31', resources: ['dc_requests'] } },
  'tn-good': { ok: true, key: { id: TN_ID, limitKey: TN_ID, name: 'Робот тендеров', resources: ['tenders'] } },
  'dc-revoked': { ok: false, key: { id: DC_ID, name: 'Робот ДС', resources: ['dc_requests'] }, reason: 'revoked' },
  'kp-key': { ok: false, key: { id: TN_ID, name: 'Расценки', resources: [] }, reason: 'forbidden_resource' },
}
// Как resolveService хранилища ключей: действующий ключ другого раздела маршруту не годится.
const keyStore = (logged) => ({
  resolveService: async (secret, scope = null) => {
    const found = KEYS[secret] || null
    return found?.ok && scope && found.key.resources[0] !== scope ? { ok: false, key: found.key, reason: 'forbidden_resource' } : found
  },
  logCall: (row) => logged.push(row),
})
const tick = () => new Promise((r) => setImmediate(r))

describe('API «Заявки на ДС»: права служебного ключа по карте разделов', { skip }, () => {
  let decide
  before(async () => {
    const { decideSections, loadSectionMap } = await load('lib', 'dbSections.js')
    const { DC_REQUESTS_PROFILE: p } = await load('lib', 'dcRequestsApi.js')
    const map = loadSectionMap()
    const ACTION = { GET: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' }
    decide = (method, kind, name, select = '') => decideSections(map, p.rights, {
      kind, name, method, actions: kind === 'rpc' ? [] : [ACTION[method]], select, params: new URLSearchParams(select ? { select } : {}), modes: p.modes,
    })
  })
  const ok = (...a) => assert.deepEqual(decide(...a).denied, [], `${a[0]} ${a[2]} ${a[3] || ''}`)
  const no = (...a) => assert.ok(decide(...a).denied.length > 0, `${a[0]} ${a[2]} ${a[3] || ''} должно быть закрыто`)

  it('заявки, история, справочники выбора — как у раздела; запрос реестра страницы проходит целиком', () => {
    ok('GET', 'table', 'dc_requests', '*, objects(id, name), counterparties(id, name), responsible:contacts!responsible_contact_id(id, full_name), dc_request_tasks(id, task_text)')
    ok('POST', 'table', 'dc_requests')
    ok('PATCH', 'table', 'dc_requests')
    assert.equal(decide('PATCH', 'table', 'dc_requests').bodyColumns, null, 'правка — всеми колонками, в том числе статус ОКС (решение владельца 25.12.2026)')
    ok('GET', 'table', 'dc_request_audit_log')
    ok('POST', 'table', 'dc_request_audit_log')
    ok('GET', 'table', 'objects')
    ok('GET', 'table', 'contacts')
    ok('GET', 'table', 'counterparties', 'id, name, inn')
    ok('GET', 'table', 'counterparty_contacts')
    ok('GET', 'table', 'employee_directory')
    ok('GET', 'table', 'contract_counterparties', 'id, contract_id, counterparty_id')
    ok('GET', 'table', 'contracts', 'id, display_id, record_type, deleted_at, status, counterparty_id, object_id, contract_number, contract_date, parent_contract_id, root_contract_id')
  })

  it('обсуждение (20270424): читать и писать — да, править, удалять и чужие отметки — нет (решение владельца 29.12.2026)', () => {
    ok('GET', 'table', 'dc_request_comments', '*')
    ok('POST', 'table', 'dc_request_comments')
    no('PATCH', 'table', 'dc_request_comments')
    no('DELETE', 'table', 'dc_request_comments')
    for (const method of ['GET', 'POST']) no(method, 'table', 'dc_request_talk_reads')
    no('GET', 'table', 'doc_check_request_comments')
    no('POST', 'rpc', 'doc_check_talk_state')
  })

  it('безвозвратное удаление, правка истории, чужие разделы, настройки, файлы, пользователи — отказ', () => {
    no('DELETE', 'table', 'dc_requests')
    no('PATCH', 'table', 'dc_request_audit_log')
    no('DELETE', 'table', 'dc_request_audit_log')
    no('POST', 'table', 'dc_request_tasks')
    no('GET', 'table', 'contracts', '*')
    no('GET', 'table', 'contracts', 'id, notes')
    no('POST', 'table', 'contracts')
    no('PATCH', 'table', 'contracts')
    no('POST', 'table', 'counterparties')
    no('PATCH', 'table', 'counterparties')
    no('POST', 'table', 'objects')
    no('PATCH', 'table', 'contacts')
    for (const t of ['tenders', 'tasks', 'app_settings', 'user_roles', 'doc_check_requests', 's3_documents', 'object_documents', 'vor_requests']) {
      no('GET', 'table', t)
      no('POST', 'table', t)
    }
    no('GET', 'table', 'dc_requests', '*, s3:s3_documents(id)')
    no('POST', 'rpc', 'tender_compare_proposals')
    no('POST', 'rpc', 'dp_request_my_alerts')
  })
})

describe('API «Заявки на ДС»: шлюз /api/db/* с двумя видами служебных ключей', { skip }, () => {
  let app
  const upstream = []
  const logged = []
  before(async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens, SECTION_MAP } = await load('routes', 'dbGateway.js')
    const { createServiceApi } = await load('lib', 'serviceApi.js')
    app = Fastify({ logger: false })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: 'http://127.0.0.1:9' }, auth: {} },
      gatewayOn: true,
      allow: JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', 'allow.json'), 'utf8')),
      sectionMap: SECTION_MAP,
      mint: createInternalTokens({ secret: SECRET, dbRole: 'api_login' }),
      serviceApi: createServiceApi({ apiKeys: keyStore(logged), limiters: {} }),
      fetch: async (url, init) => {
        const token = init.headers.authorization.slice('Bearer '.length)
        upstream.push({ url, method: init.method, claims: JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) })
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await app.ready()
  })
  after(async () => { await app?.close() })
  const call = (key, method, url, body = {}) => {
    upstream.length = 0
    logged.length = 0
    return app.inject({ method, url, headers: { 'content-type': 'application/json', 'x-api-key': key }, payload: method === 'GET' ? undefined : JSON.stringify(body) })
  }

  it('чтение, создание, правка, «в Удаленные», статус ОКС — в PostgREST служебной ролью без пользователя, в журнале — раздел dc_requests', async () => {
    for (const [method, url, body] of [
      ['GET', '/api/db/dc_requests?select=id,request_number,objects(name)&deleted_at=is.null&order=created_at,id'],
      ['POST', '/api/db/dc_requests', { object_id: DC_ID, status: 'contract_check' }],
      ['PATCH', '/api/db/dc_requests?id=eq.1', { deleted_at: '2026-12-25T00:00:00Z' }],
      ['PATCH', '/api/db/dc_requests?id=eq.1', { submission_check: 'accepted', submission_comment: 'Принято' }],
    ]) {
      const res = await call('dc-good', method, url, body)
      assert.equal(res.statusCode, 200, `${method} ${url}: ${res.body}`)
      assert.equal(upstream.length, 1)
      assert.equal(upstream[0].claims.osp_role, 'service_role')
      assert.equal(upstream[0].claims.sub, undefined)
      await tick()
      assert.deepEqual(logged.map((l) => [l.keyId, l.resource, l.status, l.reason]), [[DC_ID, 'dc_requests:dc_requests', 200, null]])
    }
  })

  it('обсуждение: сообщение ключа доходит до базы без пользователя; правка, удаление и таблица отметок — 403', async () => {
    const sentOk = await call('dc-good', 'POST', '/api/db/dc_request_comments', { request_id: DC_ID, body: 'Из программы', attachments: [DC_ID], author_name: 'Обмен' })
    assert.equal(sentOk.statusCode, 200, sentOk.body)
    assert.deepEqual([upstream[0].claims.osp_role, upstream[0].claims.sub], ['service_role', undefined], 'по этому база ставит подпись «API: …»')
    for (const [method, url] of [['PATCH', '/api/db/dc_request_comments?id=eq.1'], ['DELETE', '/api/db/dc_request_comments?id=eq.1'], ['GET', '/api/db/dc_request_talk_reads?select=seen']]) {
      const res = await call('dc-good', method, url, { body: 'x' })
      assert.ok([403, 404].includes(res.statusCode), `${method} ${url}: ${res.statusCode}`)
      assert.equal(upstream.length, 0, `${method} ${url} до PostgREST не дошло`)
    }
    assert.equal((await call('tn-good', 'GET', '/api/db/dc_request_comments?select=id')).statusCode, 403)
  })

  it('каждый запрос GET из docs/DC_REQUESTS_API.md ключу открыт', async () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs', 'DC_REQUESTS_API.md'), 'utf8')
    const urls = doc.split('\n').filter((l) => l.startsWith('GET /api/db/')).map((l) => l.slice(4).replace(/<[a-z_]+>/g, DC_ID))
    assert.ok(urls.length >= 5, `примеров ${urls.length}`)
    for (const url of urls) {
      const res = await call('dc-good', 'GET', url)
      assert.equal(res.statusCode, 200, `${url}: ${res.body}`)
    }
    // Договоры открыты перечнем колонок: сложное условие шлюз не разбирает по колонкам и отказывает — в документе так и сказано.
    assert.equal((await call('dc-good', 'GET', `/api/db/contracts?select=id&or=(root_contract_id.eq.${DC_ID},parent_contract_id.eq.${DC_ID})`)).statusCode, 403)
  })

  it('ключи не открывают таблицы друг друга; удаление заявки — 403; отказ называет свой API и пишется в журнал', async () => {
    for (const [key, id, method, url, resource, title] of [
      ['dc-good', DC_ID, 'GET', '/api/db/tenders?select=id', 'dc_requests:tenders', '«Заявки на ДС»'],
      ['dc-good', DC_ID, 'DELETE', '/api/db/dc_requests?id=eq.1', 'dc_requests:dc_requests', '«Заявки на ДС»'],
      ['dc-good', DC_ID, 'GET', '/api/db/app_settings?select=key,value', 'dc_requests:app_settings', '«Заявки на ДС»'],
      ['tn-good', TN_ID, 'GET', '/api/db/dc_requests?select=id', 'tenders:dc_requests', '«Тендеры»'],
      ['tn-good', TN_ID, 'PATCH', '/api/db/dc_requests?id=eq.1', 'tenders:dc_requests', '«Тендеры»'],
    ]) {
      const res = await call(key, method, url)
      assert.equal(res.statusCode, 403, `${key} ${method} ${url}: ${res.body}`)
      assert.equal(res.json().code, '42501')
      assert.ok(res.json().message.includes(`ключ API ${title}`), res.json().message)
      assert.equal(upstream.length, 0, 'до PostgREST не дошло')
      await tick()
      assert.deepEqual(logged.map((l) => [l.keyId, l.resource, l.status, l.reason]), [[id, resource, 403, 'forbidden_resource']])
    }
    assert.equal((await call('tn-good', 'GET', '/api/db/tenders?select=id')).statusCode, 200, 'ключ «Тендеры» работает как прежде')
  })

  it('закрытые колонки контрагентов ключу не отдаются; отозванный ключ — 401, ключ расценок — 403', async () => {
    assert.equal((await call('dc-good', 'GET', '/api/db/counterparties?select=id,ogrn')).statusCode, 403)
    assert.equal((await call('dc-good', 'GET', '/api/db/dc_requests?select=id,counterparties(id,focus_data)')).statusCode, 403)
    const revoked = await call('dc-revoked', 'GET', '/api/db/dc_requests?select=id')
    assert.deepEqual([revoked.statusCode, revoked.json().code], [401, 'OSP_API_KEY_REVOKED'])
    await tick()
    assert.deepEqual(logged.map((l) => [l.resource, l.reason]), [['dc_requests:dc_requests', 'revoked']])
    const rates = await call('kp-key', 'GET', '/api/db/dc_requests?select=id')
    assert.deepEqual([rates.statusCode, rates.json().code], [403, 'OSP_API_KEY_SCOPE'])
    await tick()
    assert.deepEqual(logged.map((l) => l.resource), ['api:dc_requests'])
    assert.equal(upstream.length, 0)
  })
})

describe('API «Заявки на ДС»: проверка ключа и файлы', { skip }, () => {
  const REQ = '0f0e0d0c-0b0a-4908-8706-050403020100'
  const TENDER = '0f0e0d0c-0b0a-4908-8706-050403020199'
  const OP = '019b5000-0000-7000-8000-000000000001'
  const FILES = '/api/dc-requests-api/v1/files'
  const logged = []
  let app
  let tables
  let sent
  let hold = null // пауза в проверке ключа: обрыв соединения до её конца
  const doc = (id, owner_type, owner_id, folder, extra = {}) => ({
    id, owner_type, owner_id, s3_key: `${folder}/${owner_id}/${id}-a.pdf`, file_name: 'a.pdf', mime_type: 'application/pdf', size_bytes: 3,
    doc_category: null, notes: null, created_at: '2026-12-01T00:00:00Z', uploaded_by: null, ...extra,
  })
  // Служебный клиент базы в памяти: столько, сколько нужно обработчику файлов.
  const client = () => ({
    from(table) {
      const filters = []
      const has = []
      let op = 'select'
      let values
      let one = false
      let range = null
      const run = () => {
        const rows = (tables[table] ||= [])
        if (op === 'insert') { rows.push({ ...values }); return { data: one ? rows.at(-1) : [rows.at(-1)], error: null } }
        const hit = rows.filter((r) => filters.every(([k, v]) => r[k] === v) && has.every(([k, id]) => r[k].some((x) => x.id === id)))
        if (op === 'update') hit.forEach((r) => Object.assign(r, values))
        if (op === 'delete') tables[table] = rows.filter((r) => !hit.includes(r))
        const data = range ? hit.slice(range[0], range[1] + 1) : hit
        return { data: one ? data[0] || null : data, error: null }
      }
      const q = {
        select: () => q, order: () => q,
        eq: (k, v) => { filters.push([k, v]); return q },
        contains: (k, v) => { has.push([k, JSON.parse(v)[0].id]); return q },
        limit: () => q,
        range: (a, b) => { range = [a, b]; return q },
        insert: (v) => { op = 'insert'; values = v; return q },
        update: (v) => { op = 'update'; values = v; return q },
        delete: () => { op = 'delete'; return q },
        single: () => { one = true; return q },
        maybeSingle: () => { one = true; return q },
        then: (res, rej) => Promise.resolve().then(run).then(res, rej),
      }
      return q
    },
    rpc: async () => { throw new Error('ключ не спрашивает права пользователя') },
  })
  before(async () => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { S3Client } = createRequire(path.join(SERVER, 'package.json'))('@aws-sdk/client-s3')
    const { registerS3Presign } = await load('routes', 's3Presign.js')
    const { createServiceApi } = await load('lib', 'serviceApi.js')
    const { createConcurrency } = await load('lib', 'limits.js')
    const s3 = new S3Client({ region: 'ru', endpoint: 'https://s3.example.invalid', credentials: { accessKeyId: 'x', secretAccessKey: 'y' } })
    s3.send = async (cmd) => { sent.push(cmd.constructor.name); return cmd.constructor.name === 'HeadObjectCommand' ? { ContentLength: 3, ETag: '"e"' } : {} }
    app = Fastify({ logger: false })
    // Проверка config.access — настоящая служба ставит её на все маршруты; здесь — только check ключа.
    app.addHook('onRequest', async (request, reply) => {
      const check = request.routeOptions.config?.access?.check
      if (check && !await check(request, reply)) return reply
    })
    registerS3Presign(app, {
      config: { s3: { bucket: 'b' } }, getS3: () => s3, gatewayOn: true, getServiceClient: client,
      serviceApi: createServiceApi({
        apiKeys: { ...keyStore(logged), resolveService: async (...a) => { await hold?.(); return keyStore(logged).resolveService(...a) } },
        limiters: { serviceApiConcurrent: createConcurrency(1) },
      }),
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
  })
  after(async () => { await app?.close() })
  const reset = () => {
    sent = []
    logged.length = 0
    tables = {
      dc_requests: [{ id: REQ }],
      dc_request_comments: [],
      tenders: [{ id: TENDER }],
      s3_documents: [
        doc('019b5000-0000-7000-8000-0000000000a1', 'dc_request', REQ, 'dc-requests', { notes: 'Письмо' }),
        doc('019b5000-0000-7000-8000-0000000000a2', 'tender', TENDER, 'tenders'),
        doc('019b5000-0000-7000-8000-0000000000a3', 'dc_request', REQ, 'tenders'),
      ],
    }
  }
  const post = (body, key = 'dc-good') => app.inject({ method: 'POST', url: FILES, headers: { 'x-api-key': key }, payload: body })

  it('/me: название, срок, раздел и адрес файлов; ключ «Тендеры» — 403, и наоборот', async () => {
    reset()
    const me = await app.inject({ method: 'GET', url: '/api/dc-requests-api/v1/me', headers: { 'x-api-key': 'dc-good' } })
    assert.equal(me.statusCode, 200, me.body)
    assert.deepEqual(me.json().key, { name: 'Робот ДС', prefix: 'osp_AAAABBBB', expiresOn: '2027-12-31' })
    assert.deepEqual([me.json().sections, me.json().files], [['dc_requests'], FILES])
    await tick()
    assert.deepEqual(logged.map((l) => [l.resource, l.status]), [['dc_requests:me', 200]])
    for (const [url, key] of [['/api/dc-requests-api/v1/me', 'tn-good'], ['/api/tenders-api/v1/me', 'dc-good']]) {
      const res = await app.inject({ method: 'GET', url, headers: { 'x-api-key': key } })
      assert.deepEqual([res.statusCode, res.json().code], [403, 'OSP_API_KEY_SCOPE'], url)
    }
    assert.equal((await post({ action: 'list', owner_type: 'dc_request', owner_id: REQ }, 'tn-good')).statusCode, 403)
  })

  it('обрыв соединения во время проверки ключа не занимает место одновременного запроса', { timeout: 20000 }, async () => {
    reset()
    for (const [method, url] of [['GET', '/api/dc-requests-api/v1/me'], ['POST', FILES]]) {
      let entered
      let go
      const started = new Promise((r) => { entered = r })
      const gate = new Promise((r) => { go = r })
      hold = async () => { entered(); await gate }
      const req = http.request({ host: '127.0.0.1', port: app.server.address().port, method, path: url, headers: { 'x-api-key': 'dc-good' } })
      const closed = new Promise((r) => app.server.once('request', (_, res) => res.once('close', r)))
      req.on('error', () => {})
      req.end()
      await started
      req.destroy()
      await closed
      hold = null
      go()
      await tick()
      await tick()
      // Предел стенда — один одновременный запрос: незакрытое место дало бы 429.
      const next = await app.inject({ method: 'GET', url: '/api/dc-requests-api/v1/me', headers: { 'x-api-key': 'dc-good' } })
      assert.equal(next.statusCode, 200, `${method}: ${next.body}`)
    }
  })

  it('list, download, describe, rename, delete — файл своей заявки', async () => {
    reset()
    const list = await post({ action: 'list', owner_type: 'dc_request', owner_id: REQ })
    assert.equal(list.statusCode, 200, list.body)
    assert.equal(list.json().files.length, 2)
    const own = tables.s3_documents[0]
    const got = await post({ action: 'download', s3_key: own.s3_key })
    assert.equal(got.statusCode, 200, got.body)
    assert.match(got.json().presigned_url, /dc-requests/)
    assert.equal((await post({ action: 'describe', s3_key: own.s3_key, notes: ' Счёт ' })).json().document.notes, 'Счёт')
    assert.equal((await post({ action: 'rename', s3_key: own.s3_key, file_name: 'b.pdf' })).json().document.file_name, 'b.pdf')
    assert.equal((await post({ action: 'rename', s3_key: own.s3_key, file_name: 'b.exe' })).statusCode, 400)
    assert.deepEqual((await post({ action: 'delete', s3_key: own.s3_key })).statusCode, 200)
    assert.ok(!tables.s3_documents.some((d) => d.id === own.id))
    await tick()
    assert.deepEqual([...new Set(logged.map((l) => l.resource))], ['list', 'download', 'describe', 'rename', 'delete'].map((a) => `dc_requests:files:${a}`))
  })

  it('upload и confirm: автор — «API: <название ключа>», без пользователя', async () => {
    reset()
    const file = { owner_type: 'dc_request', owner_id: REQ, file_name: 'Отчёт.pdf', operation_id: OP, size_bytes: 3, mime_type: 'application/pdf', category: 'check_report' }
    const up = await post({ action: 'upload', ...file })
    assert.equal(up.statusCode, 200, up.body)
    assert.ok(up.json().s3_key.startsWith(`dc-requests/${REQ}/${OP}-`))
    const done = await post({ action: 'confirm', ...file, notes: 'Сверка' })
    assert.equal(done.statusCode, 200, done.body)
    const d = done.json().document
    assert.deepEqual([d.uploaded_by, d.uploaded_by_name, d.doc_category, d.notes], [null, 'API: Робот ДС', 'check_report', 'Сверка'])
    assert.equal((await post({ action: 'confirm', ...file })).json().already, true, 'повтор безопасен')
    assert.equal((await post({ action: 'upload', ...file, owner_id: TENDER })).statusCode, 404, 'заявки нет')
  })

  it('файл обсуждения: ключ прикладывает и скачивает; скачивание сверяет объект с подтверждённой загрузкой, у прочих файлов — нет', async () => {
    reset()
    const file = { owner_type: 'dc_request', owner_id: REQ, file_name: 'Скрин.png', operation_id: OP, size_bytes: 3, mime_type: 'image/png', category: 'dc_request_chat' }
    assert.equal((await post({ action: 'upload', ...file })).statusCode, 200)
    const done = await post({ action: 'confirm', ...file })
    assert.equal(done.statusCode, 200, done.body)
    const d = done.json().document
    assert.deepEqual([d.doc_category, d.uploaded_by, d.uploaded_by_name, d.content_etag], ['dc_request_chat', null, 'API: Робот ДС', '"e"'])
    sent.length = 0
    assert.equal((await post({ action: 'download', s3_key: d.s3_key })).statusCode, 200)
    assert.deepEqual(sent, ['HeadObjectCommand'])
    tables.s3_documents.find((x) => x.id === d.id).content_etag = '"другой"'
    const changed = await post({ action: 'download', s3_key: d.s3_key })
    assert.deepEqual([changed.statusCode, changed.json().code], [409, 'OSP_FILE_CHANGED'])
    sent.length = 0
    tables.s3_documents[0].content_etag = '"другой"'
    assert.equal((await post({ action: 'download', s3_key: tables.s3_documents[0].s3_key })).statusCode, 200, 'документ заявки — как раньше')
    assert.deepEqual(sent, [])
    // Отправленный файл перенесли в раздел «Документов» (20270428): сверка остаётся.
    const moved = tables.s3_documents.find((x) => x.id === d.id)
    moved.doc_category = 'final'
    tables.dc_request_comments = [{ id: 'm1', request_id: REQ, attachments: [{ id: d.id }] }]
    assert.equal((await post({ action: 'download', s3_key: d.s3_key })).statusCode, 409)
    moved.content_etag = '"e"'
    assert.equal((await post({ action: 'download', s3_key: d.s3_key })).statusCode, 200)
  })

  it('файл другого владельца и файл не из каталога заявки: ни скачать, ни изменить, ни удалить', async () => {
    reset()
    for (const alien of [tables.s3_documents[1], tables.s3_documents[2]]) {
      assert.equal((await post({ action: 'download', s3_key: alien.s3_key })).statusCode, 404)
      for (const body of [{ action: 'delete' }, { action: 'rename', file_name: 'c.pdf' }, { action: 'describe', notes: 'x' }]) {
        assert.equal((await post({ ...body, s3_key: alien.s3_key })).statusCode, 403, `${body.action} ${alien.owner_type}`)
      }
    }
    const tenderFile = { file_name: 'a.pdf', operation_id: OP, size_bytes: 3 }
    for (const action of ['upload', 'confirm']) {
      assert.equal((await post({ action, owner_type: 'tender', owner_id: TENDER, ...tenderFile })).statusCode, 404, action)
    }
    const list = await post({ action: 'list', owner_type: 'tender', owner_id: TENDER })
    assert.equal(list.statusCode, 400)
    assert.match(list.json().error, /owner_type \(dc_request\)/)
    assert.equal((await post({ action: 'move', document_id: OP, category: 'general' })).statusCode, 400)
    assert.equal(tables.s3_documents.length, 3)
    assert.deepEqual(sent, [], 'к хранилищу обращений не было')
  })
})
