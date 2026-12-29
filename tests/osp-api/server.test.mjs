// osp-api (server/osp-api): маршруты вместо Edge Functions Supabase. Проверяем, что перенос
// повторяет поведение функций (тот же запрос, ответ, коды, проверка доступа), а отличия — только
// задуманные: ai-assist — только сотрудникам; rates-api без limit / price_min / price_max работает по
// документации (в функции Number(null) = 0 давало limit 1 и фильтр «цена ≤ 0»).
//
// supabase-js в osp-api настоящий и ходит в подделку «как Supabase» (tests/osp-api/lib/fakes.mjs).
// Нужны зависимости сервера: npm ci --prefix server/osp-api — без них набор пропускается.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeSupabase, startFakeS3 } from './lib/fakes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'

const U = {
  emp: { token: 'tok-emp', id: '11111111-1111-4111-8111-111111111111' },
  admin: { token: 'tok-admin', id: '22222222-2222-4222-8222-222222222222' },
  unapproved: { token: 'tok-unapproved', id: '33333333-3333-4333-8333-333333333333' },
  contractor: { token: 'tok-contractor', id: '44444444-4444-4444-8444-444444444444' },
  contractorNoOrg: { token: 'tok-cnoorg', id: '55555555-5555-4555-8555-555555555555' },
  noRole: { token: 'tok-norole', id: '66666666-6666-4666-8666-666666666666' },
  viewer: { token: 'tok-viewer', id: '77777777-7777-4777-8777-777777777777' },
  blocked: { token: 'tok-blocked', id: '88888888-8888-4888-8888-888888888888' },
  economist: { token: 'tok-economist', id: '99999999-9999-4999-8999-999999999999' },
  materials: { token: 'tok-materials', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
}
const CONTRACT_MINE = 'c0000000-0000-4000-8000-000000000001'
const CONTRACT_OTHER = 'c0000000-0000-4000-8000-000000000002'
const TENDER_1 = 'a0000000-0000-4000-8000-000000000001'
const TENDER_HIDDEN = 'a0000000-0000-4000-8000-000000000002'
const GDOC_1 = 'b0000000-0000-4000-8000-000000000001'
const DC_REQUEST_1 = 'b0000000-0000-4000-8000-0000000000dc'
const PSDC_1 = 'd0000000-0000-4000-8000-000000000001'
const VOR_1 = 'e0000000-0000-4000-8000-000000000001'
const TPL_1 = 'e1000000-0000-4000-8000-000000000001' // шаблон раздела (section_templates)
const KPM_1 = 'e2000000-0000-4000-8000-000000000001' // расценка реестра КП, добавленная вручную (kp_manual_rates, 20261122)
const REF_1 = 'e3000000-0000-4000-8000-000000000001' // загрузка «Обмена справочников» (ref_exchange_imports, 20270316): строку видит только администратор
const REF_2 = 'e3000000-0000-4000-8000-000000000002' // она же, но строка видна всем (проверка права сервера отдельно от правила базы)
const TDOC_1 = 'a1000000-0000-4000-8000-000000000001' // строка tender_docs (вкладка «Документы» тендера)
const OBJECT_1 = 'f0000000-0000-4000-8000-000000000001'
const TASK_1 = 'f1000000-0000-4000-8000-000000000001'
// Ключи файлов — в каталоге своего владельца (иначе файл переставлен на чужого владельца: скачивает только администратор).
const KEY_T1 = `tenders/${TENDER_1}/a-plan.pdf`
const KEY_SHARED = `tenders/${TENDER_HIDDEN}/shared.pdf`
const KEY_VOR = `tenders/${TENDER_HIDDEN}/vor.xlsx`
const KEY_HIDDEN_VOR = `tenders/${TENDER_HIDDEN}/hidden-vor.xlsx`
// Ключ операции загрузки (UUIDv7 из браузера).
const OP = (n) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SHA = (c) => c.repeat(64)

function supabaseState() {
  return {
    users: Object.fromEntries(Object.values(U).map((u) => [u.token, { id: u.id }])),
    roles: {
      [U.emp.id]: { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Инженер Тестовый' },
      [U.admin.id]: { role: 'admin', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Админ' },
      [U.unapproved.id]: { role: 'engineer', counterparty_id: null, is_approved: false },
      [U.contractor.id]: { role: 'contractor', counterparty_id: 'cp-1', is_approved: true },
      [U.contractorNoOrg.id]: { role: 'contractor', counterparty_id: null, is_approved: true },
      [U.viewer.id]: { role: 'viewer', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Зритель' },
      [U.blocked.id]: { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: true },
      [U.economist.id]: { role: 'economist', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Экономист Тестовый' },
      [U.materials.id]: { role: 'supply', counterparty_id: null, is_approved: true, is_blocked: false, full_name: 'Снабженец Тестовый' },
    },
    docs: {
      [KEY_T1]: { row: { id: 'd1', owner_type: 'tender', owner_id: TENDER_1 }, visibleTo: [U.emp.id, U.admin.id, U.viewer.id] },
      [`contracts/${CONTRACT_MINE}/x.docx`]: { row: { id: 'd2', owner_type: 'contract', owner_id: CONTRACT_MINE }, visibleTo: 'all' },
      [`contracts/${CONTRACT_OTHER}/y.docx`]: { row: { id: 'd3', owner_type: 'contract', owner_id: CONTRACT_OTHER }, visibleTo: 'all' },
      [KEY_SHARED]: { row: { id: 'd4', owner_type: 'tender', owner_id: TENDER_HIDDEN }, visibleTo: 'all' },
      [KEY_VOR]: { row: { id: 'd6', owner_type: 'tender', owner_id: TENDER_HIDDEN, doc_category: 'vor_statement' }, visibleTo: 'all' },
      [KEY_HIDDEN_VOR]: { row: { id: 'd7', owner_type: 'tender', owner_id: TENDER_HIDDEN, doc_category: 'vor_statement' }, visibleTo: [U.emp.id] },
      [`general-documents/${GDOC_1}/g.pdf`]: { row: { id: 'd5', owner_type: 'general_document', owner_id: GDOC_1, file_name: 'g.pdf' }, visibleTo: 'all' },
      [`dc-requests/${DC_REQUEST_1}/n.pdf`]: { row: { id: 'd8', owner_type: 'dc_request', owner_id: DC_REQUEST_1, file_name: 'n.pdf', notes: 'КП' }, visibleTo: 'all' },
    },
    // Права разделов (osp_can): инженер — тендеры, договоры, документы, объекты; зритель — только чтение.
    can: {
      [U.emp.id]: ['tenders:view', 'tenders:edit', 'contracts:view', 'contracts:edit', 'general_documents:edit', 'objects:edit', 'dc_requests:edit'],
      [U.admin.id]: 'all',
      [U.viewer.id]: ['tenders:view', 'contracts:view'],
      // Право на документы «Расчёта ПЗ» — и никаких других: без правки «Объектов» проверка видна точнее.
      [U.economist.id]: ['cost_plan_docs:edit'],
      // Снабжение: правка «Тендеров на материалы» и больше ничего (проверка категории work_doc — правка «Тендеров»).
      [U.materials.id]: ['tenders_materials:view', 'tenders_materials:edit'],
    },
    myContracts: { [U.contractor.id]: [CONTRACT_MINE] },
    owners: {
      tenders: { [TENDER_1]: [U.emp.id, U.admin.id, U.viewer.id, U.materials.id], [TENDER_HIDDEN]: [U.admin.id] },
      tender_docs: { [TDOC_1]: 'all' },
      general_documents: { [GDOC_1]: 'all' },
      dc_requests: { [DC_REQUEST_1]: 'all' },
      psdc: { [PSDC_1]: [U.emp.id] },
      vor_requests: { [VOR_1]: [U.emp.id] },
      section_templates: { [TPL_1]: 'all' },
      kp_manual_rates: { [KPM_1]: 'all' },
      ref_exchange_imports: { [REF_1]: [U.admin.id], [REF_2]: 'all' },
      contracts: { [CONTRACT_MINE]: 'all' },
      objects: { [OBJECT_1]: 'all' },
      tasks: { [TASK_1]: [U.viewer.id] },
    },
    views: {
      kp_rates_registry: Array.from({ length: 3 }, (_, i) => ({
        id: `k${i}`, object_id: 'o1', object_name: 'Объект', counterparty_id: 'cp-1', counterparty_name: 'ООО «Тест»; филиал',
        tender_id: 't1', tender_desc: 'Описание "в кавычках"', item_type: i % 2 ? 'work' : 'material',
        item_name: `Позиция ${i}`, unit: 'м3', price: 100 + i, proposal_date: '2026-09-01', secret_col: 'не отдавать',
      })),
      supply_rates_registry: [{ id: 's0', object_id: 'o1', object_name: 'Объект', tender_id: 't1', tender_desc: 'd', item_name: 'Бетон', unit: 'м3', price: 50, rate_date: '2026-09-02' }],
    },
    viewTotal: 3,
  }
}

describe('osp-api: маршруты вместо Edge Functions', { skip }, () => {
  let buildApp
  let supa
  let s3
  let state
  let app
  let logs
  let aiCalls
  let aiResponse

  const config = (over = {}) => ({
    host: '127.0.0.1', port: 0,
    supabaseUrl: supa.url, supabaseAnonKey: 'anon-test-key', supabaseServiceKey: 'service-test-key',
    s3: { endpoint: s3.url, region: 'ru-central-1', bucket: 'osp', accessKeyId: 'AKIDTEST', secretAccessKey: 'secret-test' },
    anthropicApiKey: 'anthropic-test-key',
    ratesApiKeys: ['rk-one', 'rk-two'],
    // Ключи из настроек без базы — прежнее поведение, только явно (по умолчанию db: src/lib/apiKeys.js).
    security: { apiKeysSource: 'env' },
    ...over,
  })

  let aiGate = null // промис: ответ модели ждёт его (проверка одновременности)
  let anthropicDown = false

  async function makeApp(over = {}, { limits } = {}) {
    const { defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
    const deps = {
      ...defaultDeps,
      createAnthropic: () => ({
        beta: { messages: { create: async (params) => {
          aiCalls.push(params)
          if (aiGate) await aiGate
          if (aiResponse instanceof Error) throw aiResponse
          return aiResponse
        } } },
        models: { list: async () => { if (anthropicDown) throw new Error('401 invalid x-api-key'); return { data: [] } } },
      }),
    }
    await app?.close()
    app = buildApp({ config: config(over), deps, ...(limits ? { limits } : {}), logger: { level: 'info', stream: { write: (line) => logs.push(line) } } })
    await app.ready()
    return app
  }

  // Поля файла для upload / confirm (ключ операции, владелец, отпечаток).
  const fileBody = (over = {}) => ({
    operation_id: OP(1), owner_type: 'tender', owner_id: TENDER_1, file_name: 'План.pdf',
    mime_type: 'application/pdf', size_bytes: 5, sha256: SHA('a'), ...over,
  })

  const fn = (name, who, body, raw) => app.inject({
    method: 'POST', url: `/api/fn/${name}`,
    headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
    payload: raw ?? JSON.stringify(body ?? {}),
  })

  before(async () => {
    ;({ buildApp } = await import(path.join(SERVER, 'src', 'app.js')))
    state = supabaseState()
    supa = await startFakeSupabase(state)
    s3 = await startFakeS3()
  })
  after(async () => {
    await app?.close()
    await supa?.close()
    await s3?.close()
  })
  beforeEach(async () => {
    logs = []
    aiCalls = []
    aiResponse = { model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ПРЕДЛАГАЕМАЯ РЕДАКЦИЯ:\n1.1 …' }], usage: { input_tokens: 10, output_tokens: 20 } }
    supa.reset()
    s3.requests.length = 0
    s3.objects.clear()
    s3.failDelete = false
    // Каждый тест — с чистыми строками и правами: вставки и удаления не переходят в следующий.
    Object.assign(state, supabaseState())
    delete state.noOspCan
    delete state.onInsert
    delete state.noFolderDateColumn
    delete state.noVersionColumn
    await makeApp()
  })

  it('health: что настроено — да/нет, без значений секретов', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { ok: true, service: 'osp-api', configured: { supabase: true, supabaseService: true, s3: true, anthropic: true, rates: true, db: false, token: false, gateway: false, larix: false, signal: false, auth: false, oidc: false, accessSync: false, webGate: false } })
    for (const secret of ['anon-test-key', 'service-test-key', 'secret-test', 'anthropic-test-key', 'rk-one']) {
      assert.ok(!res.body.includes(secret), secret)
    }
  })

  it('сверка Signal (В-8): SIGNAL_SYNC=1 без OSP_DB_URL и неверные SIGNAL_* не роняют службу — health: signal «config_invalid» без имён и значений, в журнале имена переменных, администратору — причина', async () => {
    const { parseSignal } = await import(path.join(SERVER, 'src', 'config.js'))
    const secretValue = 'значение-которое-не-должно-попасть-в-ответы-и-журнал'
    const status = (who) => app.inject({ method: 'GET', url: '/api/signal/status', headers: { authorization: `Bearer ${who.token}` } })
    // Нет своей базы: сверка работает только на ней.
    await makeApp({ signal: parseSignal({ SIGNAL_SYNC: '1' }) })
    let health = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(health.statusCode, 200)
    assert.equal(health.json().configured.signal, 'config_invalid')
    assert.equal(health.json().ok, true)
    let admin = await status(U.admin)
    assert.equal(admin.statusCode, 200, admin.body)
    assert.deepEqual(admin.json(), { enabled: false, disabledReason: 'config_invalid', configErrors: ['OSP_DB_URL'] })
    assert.deepEqual((await status(U.emp)).json(), { enabled: false }, 'сотруднику причина не показывается')
    assert.equal((await status(U.contractor)).statusCode, 403)
    assert.equal((await app.inject({ method: 'GET', url: '/api/signal/marks', headers: { authorization: `Bearer ${U.admin.token}` } })).statusCode, 503)
    // Неверная настройка (и нет базы): названы обе переменные, значения нигде нет.
    logs.length = 0
    await makeApp({ signal: parseSignal({ SIGNAL_SYNC: '1', SIGNAL_DAY_MODE: secretValue, SIGNAL_CLIENT_SECRET: secretValue }) })
    health = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(health.json().configured.signal, 'config_invalid')
    assert.ok(!health.body.includes(secretValue) && !/SIGNAL_/.test(health.body), 'открытый health не раскрывает ни значений, ни имён')
    admin = await status(U.admin)
    assert.deepEqual(admin.json().configErrors.sort(), ['OSP_DB_URL', 'SIGNAL_CLIENT_ID', 'SIGNAL_DAY_MODE'].sort())
    const errors = logs.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter((l) => l && l.level >= 50)
    assert.equal(errors.length, 1, 'одна запись ошибки при запуске')
    assert.deepEqual([...errors[0].vars].sort(), ['OSP_DB_URL', 'SIGNAL_CLIENT_ID', 'SIGNAL_DAY_MODE'].sort())
    assert.ok(!logs.join('\n').includes(secretValue) && !admin.body.includes(secretValue))
    // Сверка не включена вовсе: причина not_enabled, ошибок нет; прочий портал работает как раньше.
    await makeApp({ signal: parseSignal({}) })
    assert.deepEqual((await status(U.admin)).json(), { enabled: false, disabledReason: 'not_enabled', configErrors: [] })
    assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).json().configured.signal, false)
  })

  describe('s3-presign: доступ и скачивание', () => {
    it('без токена и с чужим токеном — 401', async () => {
      assert.equal((await fn('s3-presign', null, { action: 'upload' })).statusCode, 401)
      assert.equal((await fn('s3-presign', { token: 'forged' }, { action: 'upload' })).statusCode, 401)
    })

    it('неодобренный, заблокированный и учётка без роли — 403', async () => {
      for (const who of [U.unapproved, U.blocked, U.noRole]) {
        for (const body of [fileBody(), { action: 'download', s3_key: KEY_T1 }]) {
          const res = await fn('s3-presign', who, { action: 'upload', ...body })
          assert.equal(res.statusCode, 403, who.token)
          assert.deepEqual(res.json(), { error: 'Forbidden' })
        }
      }
    })

    it('строки базы читаются под токеном пользователя (действует RLS), не служебным ключом', async () => {
      await fn('s3-presign', U.emp, { action: 'download', s3_key: KEY_T1 })
      await fn('s3-presign', U.emp, { action: 'upload', ...fileBody() })
      const rest = supa.requests.filter((r) => r.path.startsWith('/rest/v1/'))
      assert.ok(rest.some((r) => r.path === '/rest/v1/rpc/osp_can'), 'право проверено')
      assert.ok(rest.length >= 5)
      for (const r of rest) {
        assert.equal(r.auth, `Bearer ${U.emp.token}`, r.path)
        assert.equal(r.apikey, 'anon-test-key', r.path)
      }
    })

    it('download: только файл из s3_documents, видимый пользователю; GET на 60 минут', async () => {
      const hidden = await fn('s3-presign', U.emp, { action: 'download', s3_key: 'tenders/t9/guess.pdf' })
      assert.equal(hidden.statusCode, 404)
      assert.deepEqual(hidden.json(), { error: 'Файл не найден' })
      const ok = await fn('s3-presign', U.emp, { action: 'download', s3_key: KEY_T1 })
      assert.equal(ok.statusCode, 200)
      const url = new URL(ok.json().presigned_url)
      assert.equal(url.searchParams.get('X-Amz-Expires'), '3600')
      assert.equal(url.searchParams.get('response-content-disposition'), null, 'превью — без attachment')
    })

    it('download с download=true — исходное имя: ASCII и UTF-8', async () => {
      const res = await fn('s3-presign', U.emp, { action: 'download', s3_key: KEY_T1, file_name: 'План работ.pdf', download: true })
      const cd = new URL(res.json().presigned_url).searchParams.get('response-content-disposition')
      assert.equal(cd, `attachment; filename="Plan_rabot.pdf"; filename*=UTF-8''${encodeURIComponent('План работ.pdf')}`)
    })

    it('подрядчик: файл ВОР тендера — если строку показали правила базы; прочие категории и скрытые строки — нет', async () => {
      const get = (s3_key) => fn('s3-presign', U.contractor, { action: 'download', s3_key })
      assert.equal((await get(KEY_VOR)).statusCode, 200, 'пакет, ВОР и РД')
      assert.equal((await get(KEY_HIDDEN_VOR)).statusCode, 404, 'строка не видна правилам базы')
      assert.equal((await get(KEY_SHARED)).statusCode, 404, 'другая категория файла тендера')
    })

    // Миграция 20270301 (аудит кабинета 24.11.2026): файлов договоров подрядчику нет — раздела договоров в кабинете нет с 03.11.2026, а
    // среди файлов договора есть внутренние (понятийное соглашение). Второй замок — здесь, даже если строку покажут правила базы.
    it('подрядчик: только скачивание и только пакета, ВОР и РД тендера — файлов договоров, даже своих, нет', async () => {
      const up = await fn('s3-presign', U.contractor, { action: 'upload', ...fileBody({ owner_type: 'contract', owner_id: CONTRACT_MINE }) })
      assert.equal(up.statusCode, 403)
      assert.deepEqual(up.json(), { error: 'Действие доступно только сотрудникам' })
      for (const action of ['confirm', 'delete']) {
        const res = await fn('s3-presign', U.contractor, { action, ...fileBody(), s3_key: `contracts/${CONTRACT_MINE}/x.docx` })
        assert.equal(res.statusCode, 403, action)
      }
      assert.equal((await fn('s3-presign', U.contractor, { action: 'download', s3_key: `contracts/${CONTRACT_MINE}/x.docx` })).statusCode, 404, 'свой договор — тоже нет')
      assert.equal((await fn('s3-presign', U.contractor, { action: 'download', s3_key: `contracts/${CONTRACT_OTHER}/y.docx` })).statusCode, 404, 'чужой договор')
      assert.equal((await fn('s3-presign', U.contractor, { action: 'download', s3_key: KEY_SHARED })).statusCode, 404, 'не договор')
      assert.equal(s3.requests.length, 0)
      assert.ok(state.docs[`contracts/${CONTRACT_MINE}/x.docx`], 'строка на месте')
    })

    it('неизвестное действие и неверный JSON — 400', async () => {
      assert.deepEqual((await fn('s3-presign', U.emp, { action: 'list' })).json(), { error: 'Unknown action: list' })
      const bad = await fn('s3-presign', U.emp, null, '{oops')
      assert.equal(bad.statusCode, 400)
      assert.deepEqual(bad.json(), { error: 'Invalid JSON' })
      const notObject = await fn('s3-presign', U.emp, null, '[1,2]')
      assert.equal(notObject.statusCode, 400)
    })

    it('не настроены Supabase или S3 — 500 с тем же текстом, что у функции', async () => {
      await makeApp({ supabaseUrl: '' })
      assert.deepEqual((await fn('s3-presign', U.emp, { action: 'upload' })).json(), { error: 'Supabase env not configured' })
      await makeApp({ s3: { endpoint: '', region: 'x', bucket: '', accessKeyId: '', secretAccessKey: '' } })
      const res = await fn('s3-presign', U.emp, { action: 'upload', ...fileBody() })
      assert.equal(res.statusCode, 500)
      assert.match(res.json().error, /^S3 secrets are not configured/)
    })
  })

  describe('загрузка с ключом операции (заход Б): повтор не создаёт второй документ', () => {
    const presign = (who, over) => fn('s3-presign', who, { action: 'upload', ...fileBody(over) })
    const confirm = (who, over) => fn('s3-presign', who, { action: 'confirm', ...fileBody(over) })
    const docsOf = (op) => Object.values(state.docs).filter((d) => d.row.id === op)

    it('upload: ключ «каталог/владелец/operation_id-имя», кириллица — латиницей, PUT на 15 минут', async () => {
      const res = await presign(U.emp, { owner_type: 'general_document', owner_id: GDOC_1, file_name: 'Акт №5 (итог).pdf' })
      assert.equal(res.statusCode, 200, res.body)
      const out = res.json()
      assert.equal(out.s3_key, `general-documents/${GDOC_1}/${OP(1)}-Akt_5_itog_.pdf`)
      assert.equal(out.expires_in, 900)
      const url = new URL(out.presigned_url)
      assert.equal(url.origin, s3.url)
      assert.equal(decodeURIComponent(url.pathname), `/osp/${out.s3_key}`)
      assert.equal(url.searchParams.get('X-Amz-Expires'), '900')
      assert.ok(url.searchParams.get('X-Amz-Signature'))
      assert.equal((await presign(U.emp, { owner_type: 'general_document', owner_id: GDOC_1, file_name: 'Акт №5 (итог).pdf' })).json().s3_key, out.s3_key, 'повтор — тот же ключ')
    })

    it('upload и confirm: неверные поля — 400', async () => {
      const cases = [
        [{ owner_type: 'secret' }, 'Unsupported owner_type: secret'],
        [{ owner_type: 'constructor' }, 'Unsupported owner_type: constructor'],
        [{ owner_id: '' }, 'Missing owner_id'],
        [{ file_name: '' }, 'Missing file_name'],
        [{ operation_id: '' }, 'Нет ключа операции (operation_id) — обновите страницу'],
        [{ operation_id: 'abc' }, 'Нет ключа операции (operation_id) — обновите страницу'],
        [{ size_bytes: undefined }, 'Invalid size_bytes'],
        [{ size_bytes: -1 }, 'Invalid size_bytes'],
        [{ size_bytes: 1.5 }, 'Invalid size_bytes'],
        [{ sha256: 'xyz' }, 'Invalid sha256'],
        [{ category: 'Bad Category' }, 'Invalid category'],
        [{ folder_date: '19.11.2026' }, 'Invalid folder_date'],
        [{ folder_date: '2026-02-30' }, 'Invalid folder_date'],
        [{ folder_date: '1999-12-31' }, 'Папка с такой датой недоступна'],
        [{ folder_date: '2999-01-01' }, 'Папка с такой датой недоступна'],
      ]
      for (const action of ['upload', 'confirm']) {
        for (const [over, error] of cases) {
          const res = await fn('s3-presign', U.emp, { action, ...fileBody(over) })
          assert.equal(res.statusCode, 400, `${action} ${JSON.stringify(over)}`)
          assert.deepEqual(res.json(), { error })
        }
      }
      assert.equal(s3.requests.length, 0)
    })

    it('upload → PUT → confirm: строка с id = operation_id; повторы — та же строка, без второго объекта', async () => {
      const up = (await presign(U.emp)).json()
      assert.equal((await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })).status, 200)
      const first = await confirm(U.emp, { category: 'vor', notes: 'Примечание' })
      assert.equal(first.statusCode, 200, first.body)
      const doc = first.json().document
      assert.equal(doc.id, OP(1))
      assert.equal(doc.s3_key, up.s3_key)
      assert.equal(doc.owner_id, TENDER_1)
      assert.equal(doc.size_bytes, 5)
      assert.equal(doc.sha256, SHA('a'))
      assert.equal(doc.doc_category, 'vor')
      assert.equal(doc.notes, 'Примечание')
      assert.equal(doc.uploaded_by, U.emp.id)
      assert.equal(doc.uploaded_by_name, 'Инженер Тестовый', 'имя — с сервера, не из запроса')

      const again = await confirm(U.emp, { category: 'vor', notes: 'Примечание' })
      assert.deepEqual(again.json(), { already: true, document: doc })
      const reUpload = await presign(U.emp)
      assert.deepEqual(reUpload.json(), { already: true, document: doc }, 'новой ссылки на PUT нет')
      assert.equal(docsOf(OP(1)).length, 1)
      assert.equal(s3.requests.filter((r) => r.method === 'PUT').length, 1)
    })

    it('тот же operation_id для другого файла — 409 OSP_KEY_REUSE, строка не меняется', async () => {
      const up = (await presign(U.emp)).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      assert.equal((await confirm(U.emp)).statusCode, 200)
      for (const over of [{ file_name: 'Другой.pdf' }, { size_bytes: 6 }, { sha256: SHA('b') }, { owner_id: TDOC_1 }, { mime_type: 'text/plain' }]) {
        for (const action of [presign, confirm]) {
          const res = await action(U.emp, over)
          assert.equal(res.statusCode, 409, JSON.stringify(over))
          assert.equal(res.json().code, 'OSP_KEY_REUSE')
        }
      }
      assert.equal(docsOf(OP(1)).length, 1)
      assert.equal(docsOf(OP(1))[0].row.file_name, 'План.pdf')
    })

    it('confirm без объекта в бакете или с другим размером — 409, строки нет', async () => {
      const missing = await confirm(U.emp)
      assert.equal(missing.statusCode, 409)
      assert.equal(missing.json().code, 'OSP_NOT_UPLOADED')
      const up = (await presign(U.emp)).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello!!' })
      const wrong = await confirm(U.emp)
      assert.equal(wrong.statusCode, 409)
      assert.equal(wrong.json().code, 'OSP_SIZE_MISMATCH')
      assert.equal(docsOf(OP(1)).length, 0)
    })

    it('параллельный повтор вставил строку первым (23505) — та же строка; чужая — 409', async () => {
      const up = (await presign(U.emp)).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      state.onInsert = (row) => { state.docs[row.s3_key] = { row: { ...row }, visibleTo: 'all' }; state.onInsert = null }
      const res = await confirm(U.emp)
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().already, true)
      assert.equal(res.json().document.id, OP(1))

      const up2 = (await presign(U.emp, { operation_id: OP(2) })).json()
      await fetch(up2.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      state.onInsert = (row) => { state.docs[row.s3_key] = { row: { ...row, file_name: 'Чужой.pdf' }, visibleTo: 'all' }; state.onInsert = null }
      const clash = await confirm(U.emp, { operation_id: OP(2) })
      assert.equal(clash.statusCode, 409)
      assert.equal(clash.json().code, 'OSP_KEY_REUSE')
    })

    it('повтор подтверждения после записи хеша сервером (src/lib/docReviewHashes.js): без заявленного sha256 — already; заявленный иной — 409', async () => {
      // Файл больше 256 МБ браузер подтверждает без отпечатка; потом (не раньше чем через час) сервер записывает SHA-256 в строку.
      const up = (await presign(U.emp, { sha256: null })).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      const first = await confirm(U.emp, { sha256: null })
      assert.equal(first.statusCode, 200, first.body)
      assert.equal(first.json().document.sha256, null)
      state.docs[up.s3_key].row.sha256 = SHA('c')
      const stored = { ...state.docs[up.s3_key].row }

      for (const action of [confirm, presign]) {
        const again = await action(U.emp, { sha256: null })
        assert.equal(again.statusCode, 200, again.body)
        assert.deepEqual(again.json(), { already: true, document: { s3_key: up.s3_key, ...stored } }, 'без заявленного отпечатка — тот же файл, строка с хешем сервера')
        const same = await action(U.emp, { sha256: SHA('c') })
        assert.equal(same.json().already, true, 'заявлен тот же, что записал сервер')
        for (const claimed of [SHA('b'), SHA('d')]) {
          const other = await action(U.emp, { sha256: claimed })
          assert.equal(other.statusCode, 409, 'заявленный иной — другой файл')
          assert.equal(other.json().code, 'OSP_KEY_REUSE')
        }
        // Остальные поля по-прежнему сравниваются: пустой отпечаток их не ослабляет.
        for (const over of [{ file_name: 'Другой.pdf' }, { size_bytes: 6 }, { mime_type: 'text/plain' }, { owner_id: TDOC_1 }]) {
          const other = await action(U.emp, { sha256: null, ...over })
          assert.equal(other.statusCode, 409, JSON.stringify(over))
          assert.equal(other.json().code, 'OSP_KEY_REUSE')
        }
      }
      assert.equal(docsOf(OP(1)).length, 1)
      assert.deepEqual(state.docs[up.s3_key].row, stored, 'строка не менялась')
    })

    it('без категории — категория по умолчанию; без sha256 — тоже можно (большой файл)', async () => {
      const up = (await presign(U.emp, { sha256: null })).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      const doc = (await confirm(U.emp, { sha256: null })).json().document
      assert.equal(doc.doc_category, 'general')
      assert.equal(doc.sha256, null)
      assert.equal(doc.notes, null)
    })
  })

  describe('удаление (заход Б): сначала строка, затем объект; повтор безопасен', () => {
    const del = (who, key) => fn('s3-presign', who, { action: 'delete', s3_key: key })
    const KEY = `general-documents/${GDOC_1}/g.pdf`

    it('удаляет строку и объект; повтор — уже удалено, хранилище не трогается', async () => {
      const ok = await del(U.emp, KEY)
      assert.equal(ok.statusCode, 200, ok.body)
      assert.deepEqual(ok.json(), { ok: true })
      assert.equal(state.docs[KEY], undefined, 'строки нет')
      assert.deepEqual(s3.requests.map((r) => `${r.method} ${r.path}`), [`DELETE /osp/${KEY}`])
      assert.match(s3.requests[0].auth, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\//)
      const again = await del(U.emp, KEY)
      assert.deepEqual(again.json(), { ok: true, already: true })
      assert.equal(s3.requests.length, 1)
    })

    it('ключ без строки (угаданный) — объект не трогаем', async () => {
      assert.deepEqual((await del(U.emp, 'tenders/t9/guess.pdf')).json(), { ok: true, already: true })
      assert.equal(s3.requests.length, 0)
    })

    it('сбой хранилища после удаления строки — документа нет, объект останется сиротой', async () => {
      s3.failDelete = true
      const res = await del(U.emp, KEY)
      assert.equal(res.statusCode, 200)
      assert.deepEqual(res.json(), { ok: true, object_deleted: false })
      assert.equal(state.docs[KEY], undefined, 'строка удалена первой')
      assert.match(logs.join(''), /s3 object left without row/)
    })

    it('без права раздела — 403, строка и объект на месте', async () => {
      const res = await del(U.viewer, KEY)
      assert.equal(res.statusCode, 403)
      assert.deepEqual(res.json(), { error: 'Нет права на файлы этого раздела' })
      assert.ok(state.docs[KEY])
      assert.equal(s3.requests.length, 0)
    })
  })

  describe('права на файлы: изменение — правкой раздела, скачивание — видя владельца (11.11.2026)', () => {
    const del = (who, key) => fn('s3-presign', who, { action: 'delete', s3_key: key })
    const rename = (who, key, name) => fn('s3-presign', who, { action: 'rename', s3_key: key, file_name: name })
    const download = (who, key) => fn('s3-presign', who, { action: 'download', s3_key: key })
    const CONTRACT_KEY = `contracts/${CONTRACT_MINE}/x.docx`

    it('просмотр договоров: файл договора не удалить и не переименовать; правка — можно', async () => {
      assert.equal((await del(U.viewer, CONTRACT_KEY)).statusCode, 403)
      assert.equal((await rename(U.viewer, CONTRACT_KEY, 'Другое.docx')).statusCode, 403)
      assert.ok(state.docs[CONTRACT_KEY], 'строка на месте')
      assert.equal(s3.requests.filter((r) => r.method === 'DELETE').length, 0, 'объект не трогали')
      const calls = supa.requests.filter((r) => r.path === '/rest/v1/rpc/osp_can').map((r) => JSON.parse(r.body))
      assert.ok(calls.every((c) => !(c.p_section === 'contracts' && c.p_kind === 'view')), 'просмотр для изменения не спрашивается')
      state.docs[CONTRACT_KEY].row.file_name = 'x.docx'
      const renamed = await rename(U.emp, CONTRACT_KEY, 'Другое.docx')
      assert.equal(renamed.statusCode, 200, renamed.body)
      assert.equal((await del(U.emp, CONTRACT_KEY)).statusCode, 200)
    })

    it('просмотр тендеров: файлы тендера не меняет; «ВОРы и РД» меняют только ВОР и РД, не КП', async () => {
      assert.equal((await del(U.viewer, KEY_T1)).statusCode, 403, 'просмотр «Тендеров»')
      const kp = `tenders/${TENDER_1}/kp.xlsx`
      const vor = `tenders/${TENDER_1}/vor.xlsx`
      state.docs[kp] = { row: { id: 'dk', owner_type: 'tender', owner_id: TENDER_1, doc_category: 'general' }, visibleTo: 'all' }
      state.docs[vor] = { row: { id: 'dv', owner_type: 'tender', owner_id: TENDER_1, doc_category: 'vor' }, visibleTo: 'all' }
      state.can[U.viewer.id] = ['tenders:view', 'vors:edit']
      assert.equal((await del(U.viewer, kp)).statusCode, 403, 'КП тендера — не правкой «ВОРов и РД»')
      assert.equal((await del(U.viewer, vor)).statusCode, 200, 'ВОР — правкой «ВОРов и РД»')
    })

    it('файл задачи: просмотр задачи не даёт удалить чужой файл; загрузивший и постановщик — могут', async () => {
      const key = (n) => `tasks/${TASK_1}/f${n}.pdf`
      state.docs[key(1)] = { row: { id: 't1', owner_type: 'task', owner_id: TASK_1, uploaded_by: U.admin.id }, visibleTo: 'all' }
      state.docs[key(2)] = { row: { id: 't2', owner_type: 'task', owner_id: TASK_1, uploaded_by: U.viewer.id }, visibleTo: 'all' }
      state.docs[key(3)] = { row: { id: 't3', owner_type: 'task', owner_id: TASK_1, uploaded_by: U.admin.id }, visibleTo: 'all' }
      assert.equal((await del(U.viewer, key(1))).statusCode, 403, 'чужой файл видимой задачи')
      assert.equal((await rename(U.viewer, key(1), 'Другое.pdf')).statusCode, 403)
      assert.equal((await del(U.viewer, key(2))).statusCode, 200, 'свой файл')
      state.ownerRows = { tasks: { [TASK_1]: { created_by_user_id: U.viewer.id } } }
      assert.equal((await del(U.viewer, key(3))).statusCode, 200, 'постановщик задачи')
    })

    it('скачивание: владелец не виден — 404; ключ не в каталоге владельца — только администратор; нет права раздела — нет ссылки', async () => {
      // Строка видна всем, а тендер — только администратору.
      assert.equal((await download(U.emp, KEY_SHARED)).statusCode, 404, 'владелец не виден')
      assert.equal((await download(U.admin, KEY_SHARED)).statusCode, 200)
      // Строку «переставили» на другого владельца: ключ лежит в каталоге другого тендера.
      const moved = `tenders/${TENDER_HIDDEN}/moved.pdf`
      state.docs[moved] = { row: { id: 'dm', owner_type: 'tender', owner_id: TENDER_1 }, visibleTo: 'all' }
      assert.equal((await download(U.emp, moved)).statusCode, 404, 'сотруднику — нет')
      assert.equal((await download(U.admin, moved)).statusCode, 200, 'администратору — да')
      // Договор виден, но права «Договоров» нет.
      state.can[U.viewer.id] = ['tenders:view']
      assert.equal((await download(U.viewer, `contracts/${CONTRACT_MINE}/x.docx`)).statusCode, 404)
      assert.equal((await download(U.viewer, KEY_T1)).statusCode, 200, 'файл тендера при просмотре «Тендеров»')
    })

    it('подрядчик: файл договора — нет ссылки ни в каталоге своего договора, ни вне его (20270301)', async () => {
      const moved = `contracts/${CONTRACT_OTHER}/moved.docx`
      state.docs[moved] = { row: { id: 'dc', owner_type: 'contract', owner_id: CONTRACT_MINE }, visibleTo: 'all' }
      assert.equal((await download(U.contractor, moved)).statusCode, 404)
      assert.equal((await download(U.contractor, `contracts/${CONTRACT_MINE}/x.docx`)).statusCode, 404)
      assert.equal((await download(U.contractor, KEY_VOR)).statusCode, 200, 'ВОР тендера — как раньше')
    })

    it('заявка на проверку ДП/ДС: файл в обсуждение — правом просмотра раздела, в «Документы» — только правкой', async () => {
      const DCR = 'b1000000-0000-4000-8000-0000000000dc'
      state.owners.doc_check_requests = { [DCR]: 'all' }
      state.can[U.viewer.id] = ['doc_check_requests:view']
      const body = (over) => fileBody({ owner_type: 'doc_check_request', owner_id: DCR, category: 'doc_check_chat', ...over })
      const chat = await fn('s3-presign', U.viewer, { action: 'upload', ...body() })
      assert.equal(chat.statusCode, 200, chat.body)
      assert.match(chat.json().s3_key, new RegExp(`^doc-check-requests/${DCR}/`))
      for (const category of [null, 'doc_check_concept_agreement']) {
        const doc = await fn('s3-presign', U.viewer, { action: 'upload', ...body({ category, operation_id: OP(2) }) })
        assert.equal(doc.statusCode, 403, String(category))
      }
      // Удаление файла обсуждения — тоже просмотром раздела: отправленный ли это файл и свой ли черновик, решает база.
      state.docs[`doc-check-requests/${DCR}/c.pdf`] = { row: { id: 'dcc', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'doc_check_chat' }, visibleTo: 'all' }
      state.docs[`doc-check-requests/${DCR}/d.pdf`] = { row: { id: 'dcd', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'general' }, visibleTo: 'all' }
      assert.equal((await del(U.viewer, `doc-check-requests/${DCR}/d.pdf`)).statusCode, 403, 'документ заявки — правкой раздела')
      assert.equal((await del(U.viewer, `doc-check-requests/${DCR}/c.pdf`)).statusCode, 200)
    })

    it('заявка на ДС: файл в обсуждение — просмотром раздела, документы заявки — по-прежнему только правкой (20270424)', async () => {
      state.can[U.viewer.id] = ['dc_requests:view']
      const body = (over) => fileBody({ owner_type: 'dc_request', owner_id: DC_REQUEST_1, category: 'dc_request_chat', ...over })
      const chat = await fn('s3-presign', U.viewer, { action: 'upload', ...body() })
      assert.equal(chat.statusCode, 200, chat.body)
      assert.match(chat.json().s3_key, new RegExp(`^dc-requests/${DC_REQUEST_1}/`))
      for (const category of [null, 'general', 'final', 'check_report', 'dc_request_chat2']) {
        const doc = await fn('s3-presign', U.viewer, { action: 'upload', ...body({ category, operation_id: OP(2) }) })
        assert.equal(doc.statusCode, 403, String(category))
      }
      const row = (id, category) => ({ row: { id, owner_type: 'dc_request', owner_id: DC_REQUEST_1, doc_category: category }, visibleTo: 'all' })
      state.docs[`dc-requests/${DC_REQUEST_1}/c.pdf`] = row('dsc', 'dc_request_chat')
      state.docs[`dc-requests/${DC_REQUEST_1}/d.pdf`] = row('dsd', 'general')
      assert.equal((await del(U.viewer, `dc-requests/${DC_REQUEST_1}/d.pdf`)).statusCode, 403, 'документ заявки — правкой раздела')
      assert.equal((await del(U.viewer, `dc-requests/${DC_REQUEST_1}/c.pdf`)).statusCode, 200, 'свой ли это черновик — решает база')
      state.can[U.viewer.id] = ['doc_check_requests:view', 'doc_check_requests:edit']
      assert.equal((await fn('s3-presign', U.viewer, { action: 'upload', ...body({ operation_id: OP(3) }) })).statusCode, 403, 'раздел ДП/ДС сюда не пускает')
    })

    // Заявки на заключение ДП перенесены на доску (20270219) с тем же id: строки файлов — у заявки доски, объекты остались в
    // каталоге dp-requests/<id>/. Прежний каталог принимается только у заявки доски и только с тем же id.
    it('заявка на проверку ДП/ДС: файл перенесённой заявки на ДП (каталог dp-requests/<тот же id>/) скачивается и удаляется по правилам доски', async () => {
      const DCR = 'b1000000-0000-4000-8000-0000000000d9'
      const OTHER = 'b1000000-0000-4000-8000-0000000000d8'
      state.owners.doc_check_requests = { [DCR]: 'all', [OTHER]: 'all' }
      state.can[U.viewer.id] = ['doc_check_requests:view']
      const moved = `dp-requests/${DCR}/0190-Понятийка.pdf`
      state.docs[moved] = { row: { id: 'dpm', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'doc_check_concept_agreement' }, visibleTo: 'all' }
      assert.equal((await download(U.viewer, moved)).statusCode, 200, 'прежний каталог той же заявки')
      assert.equal((await del(U.viewer, moved)).statusCode, 403, 'удаление — правкой раздела, как у файлов доски')
      // Каталог другой заявки на ДП — переставленная строка: только администратору.
      const foreign = `dp-requests/${OTHER}/x.pdf`
      state.docs[foreign] = { row: { id: 'dpf', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'general' }, visibleTo: 'all' }
      assert.equal((await download(U.viewer, foreign)).statusCode, 404)
      assert.equal((await download(U.admin, foreign)).statusCode, 200)
      // Прежний каталог — только у заявки доски: у договора тот же приём не проходит.
      const contractInDp = `dp-requests/${CONTRACT_MINE}/y.pdf`
      state.docs[contractInDp] = { row: { id: 'dpc', owner_type: 'contract', owner_id: CONTRACT_MINE }, visibleTo: 'all' }
      assert.equal((await download(U.contractor, contractInDp)).statusCode, 404)
      state.can[U.viewer.id] = ['doc_check_requests:view', 'doc_check_requests:edit']
      assert.equal((await del(U.viewer, moved)).statusCode, 200)
    })

    // Рукстрой и экономист объекта (право создания, без правки): окно своей заявки в «Новых» грузит, переименовывает и удаляет
    // файлы (12.11.2026). Чья заявка и в какой колонке — решает база (s3_documents_doc_check_guard), служба пускает правом.
    it('заявка на проверку ДП/ДС: право создания — загрузка в обе части, переименование и удаление (заявку проверяет база)', async () => {
      const DCR = 'b1000000-0000-4000-8000-0000000000df'
      state.owners.doc_check_requests = { [DCR]: 'all' }
      state.can[U.viewer.id] = ['doc_check_requests:view', 'doc_check_requests_create:edit']
      for (const [i, category] of [null, 'doc_check_concept_agreement'].entries()) {
        const up = await fn('s3-presign', U.viewer, { action: 'upload', ...fileBody({ owner_type: 'doc_check_request', owner_id: DCR, category, operation_id: OP(950 + i) }) })
        assert.equal(up.statusCode, 200, `${category}: ${up.body}`)
      }
      const key = `doc-check-requests/${DCR}/a.pdf`
      state.docs[key] = { row: { id: 'dca', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'general', file_name: 'a.pdf' }, visibleTo: 'all' }
      const renamed = await fn('s3-presign', U.viewer, { action: 'rename', s3_key: key, file_name: 'ДС № 2.pdf' })
      assert.equal(renamed.statusCode, 200, renamed.body)
      assert.equal((await del(U.viewer, key)).statusCode, 200)
      // Без права создания — только просмотр.
      state.can[U.viewer.id] = ['doc_check_requests:view']
      state.docs[key] = { row: { id: 'dca', owner_type: 'doc_check_request', owner_id: DCR, doc_category: 'general', file_name: 'a.pdf' }, visibleTo: 'all' }
      assert.equal((await del(U.viewer, key)).statusCode, 403)
    })

    it('отпечаток: подтверждение записывает ETag; объект перезаписан по ещё живой ссылке — файл заявки не отдаётся (409)', async () => {
      const DCR = 'b1000000-0000-4000-8000-0000000000dd'
      state.owners.doc_check_requests = { [DCR]: 'all' }
      state.can[U.viewer.id] = ['doc_check_requests:view']
      const body = fileBody({ owner_type: 'doc_check_request', owner_id: DCR, category: 'doc_check_chat', file_name: 'Акт.pdf' })
      const up = (await fn('s3-presign', U.viewer, { action: 'upload', ...body })).json()
      const put = (text) => fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: text })
      assert.equal((await put('hello')).status, 200)
      const doc = (await fn('s3-presign', U.viewer, { action: 'confirm', ...body })).json().document
      assert.equal(doc.content_etag, '"5d41402abc4b2a76b9719d911017c592"', 'MD5 «hello» — как ответило хранилище')
      assert.equal((await download(U.viewer, up.s3_key)).statusCode, 200)
      // Та же ссылка на загрузку ещё действует (15 минут): то же имя и размер, другое содержимое.
      assert.equal((await put('HELLO')).status, 200)
      const changed = await download(U.viewer, up.s3_key)
      assert.equal(changed.statusCode, 409)
      assert.deepEqual(changed.json(), { error: 'Файл в хранилище изменён после загрузки — открыть его нельзя. Сообщите администратору.', code: 'OSP_FILE_CHANGED' })
      assert.ok(logs.some((l) => /s3 object differs from the confirmed upload/.test(l)), 'случай — в журнале службы')
      s3.objects.delete(`/osp/${up.s3_key}`)
      assert.equal((await download(U.viewer, up.s3_key)).statusCode, 404, 'объекта нет')
      // Файлы без отпечатка (прежний портал) и других разделов — как раньше, без лишнего запроса к хранилищу.
      s3.requests.length = 0
      assert.equal((await download(U.emp, KEY_T1)).statusCode, 200)
      assert.equal(s3.requests.length, 0)
    })

    it('папка с датой (20270220): confirm пишет folder_date; без поля — как прежде; база без колонки — 409, строки нет', async () => {
      const presign = (who, over) => fn('s3-presign', who, { action: 'upload', ...fileBody(over) })
      const confirm = (who, over) => fn('s3-presign', who, { action: 'confirm', ...fileBody(over) })
      const docsOf = (op) => Object.values(state.docs).filter((d) => d.row.id === op)
      const up = (await presign(U.emp)).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      state.noFolderDateColumn = true
      const refused = await confirm(U.emp, { folder_date: '2025-03-14' })
      assert.equal(refused.statusCode, 409, refused.body)
      assert.equal(refused.json().code, 'OSP_NO_FOLDER_DATE')
      assert.equal(docsOf(OP(1)).length, 0, 'файл не лёг молча в папку сегодняшнего дня')
      state.noFolderDateColumn = false
      const res = await confirm(U.emp, { folder_date: '2025-03-14' })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().document.folder_date, '2025-03-14')
      const up2 = (await presign(U.emp, { operation_id: OP(2) })).json()
      await fetch(up2.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      const plain = await confirm(U.emp, { operation_id: OP(2) })
      assert.equal(plain.statusCode, 200, plain.body)
      assert.equal('folder_date' in plain.json().document, false, 'без папки поле не пишется (прежняя база его не знает)')
    })

    it('база без колонки отпечатка (раньше миграции 20270216): подтверждение — строка без него, скачивание — без сверки', async () => {
      state.noEtagColumn = true
      const up = (await fn('s3-presign', U.emp, { action: 'upload', ...fileBody() })).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
      const res = await fn('s3-presign', U.emp, { action: 'confirm', ...fileBody() })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().document.content_etag, undefined)
      const DCR = 'b1000000-0000-4000-8000-0000000000de'
      state.owners.doc_check_requests = { [DCR]: 'all' }
      state.can[U.emp.id] = [...state.can[U.emp.id], 'doc_check_requests:edit']
      const key = `doc-check-requests/${DCR}/f.pdf`
      state.docs[key] = { row: { id: 'dce', owner_type: 'doc_check_request', owner_id: DCR }, visibleTo: 'all' }
      assert.equal((await download(U.emp, key)).statusCode, 200)
    })

    it('загрузка: больше предела — 413; РД — свой предел; ссылка подписывает тип и длину', async () => {
      const big = await fn('s3-presign', U.emp, { action: 'upload', ...fileBody({ size_bytes: 100 * 1024 * 1024 + 1 }) })
      assert.equal(big.statusCode, 413)
      const rd = await fn('s3-presign', U.emp, { action: 'upload', ...fileBody({ size_bytes: 200 * 1024 * 1024, category: 'rd', operation_id: OP(901) }) })
      assert.equal(rd.statusCode, 200, rd.body)
      const signed = new URL(rd.json().presigned_url).searchParams.get('X-Amz-SignedHeaders')
      assert.match(signed, /content-length/)
      assert.match(signed, /content-type/)
    })

  })

  describe('заметки снабжения: только файл расценки, только правкой тендеров (supply-notes)', () => {
    const DOC = 'f9000000-0000-4000-8000-000000000001'
    const KEY = `tenders/${TENDER_1}/invoice.xlsx`
    const save = (who, body) => fn('s3-presign', who, { action: 'supply-notes', document_id: DOC, ...body })
    beforeEach(() => {
      state.docs[KEY] = { row: { id: DOC, owner_type: 'tender', owner_id: TENDER_1, doc_category: 'supply_doc', notes: null }, visibleTo: 'all' }
    })

    it('правка тендеров — записывает; просмотр — 403; чужая категория — 403', async () => {
      assert.equal((await save(U.viewer, { notes: '{"v":1}' })).statusCode, 403)
      const ok = await save(U.emp, { notes: '{"v":1}', only_if: null })
      assert.equal(ok.statusCode, 200, ok.body)
      assert.equal(state.docs[KEY].row.notes, '{"v":1}')
      state.docs[KEY].row.doc_category = 'general'
      assert.equal((await save(U.emp, { notes: '{"v":2}' })).statusCode, 403, 'не документ поставщика')
    })

    it('only_if: при файле уже другое — ничего не меняется', async () => {
      state.docs[KEY].row.notes = '{"human":1}'
      const res = await save(U.emp, { notes: '{"auto":1}', only_if: null })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().changed, 0)
      assert.equal(state.docs[KEY].row.notes, '{"human":1}')
    })
  })

  describe('переименование: только подпись файла, право как у удаления', () => {
    const rename = (who, key, name) => fn('s3-presign', who, { action: 'rename', s3_key: key, file_name: name })
    const KEY = `general-documents/${GDOC_1}/g.pdf`

    it('меняет file_name в строке; объект и ключ в хранилище не трогает; повтор безопасен', async () => {
      const res = await rename(U.emp, KEY, 'Новое имя (ред. 2).pdf')
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().document.file_name, 'Новое имя (ред. 2).pdf')
      assert.equal(res.json().document.s3_key, KEY)
      assert.equal(state.docs[KEY].row.file_name, 'Новое имя (ред. 2).pdf')
      assert.equal(s3.requests.length, 0, 'к хранилищу не обращались')
      assert.equal((await rename(U.emp, KEY, 'Новое имя (ред. 2).pdf')).statusCode, 200)
    })

    it('без права раздела — 403, имя прежнее; подрядчику — 403 до чтения строки', async () => {
      const before = state.docs[KEY].row.file_name
      const denied = await rename(U.viewer, KEY, 'Чужое.pdf')
      assert.equal(denied.statusCode, 403)
      assert.deepEqual(denied.json(), { error: 'Нет права на файлы этого раздела' })
      assert.equal((await rename(U.contractor, KEY, 'Чужое.pdf')).statusCode, 403)
      assert.equal(state.docs[KEY].row.file_name, before)
    })

    it('другое расширение, пустое имя, запрещённые и невидимые знаки — 400, имя прежнее', async () => {
      const before = state.docs[KEY].row.file_name
      for (const [name, text] of [
        ['Смета.xlsx', /Расширение/],
        ['Смета', /Расширение/],
        ['', /Укажите имя/],
        ['.pdf', /Укажите имя/],
        ['../../secret.pdf', /нельзя использовать/],
        ['a‮fdp.pdf', /нельзя использовать/],
        [`${'я'.repeat(252)}.pdf`, /длиннее/],
      ]) {
        const res = await rename(U.emp, KEY, name)
        assert.equal(res.statusCode, 400, name)
        assert.match(res.json().error, text, name)
      }
      assert.equal(state.docs[KEY].row.file_name, before)
    })

    it('ключ без строки — 404; расширение в другом регистре — можно', async () => {
      assert.equal((await rename(U.emp, 'tenders/t9/guess.pdf', 'x.pdf')).statusCode, 404)
      assert.equal((await rename(U.emp, KEY, 'Смета.PDF')).statusCode, 200)
    })

    it('нет osp_can — 503: без проверки прав не пишем', async () => {
      state.noOspCan = true
      const before = state.docs[KEY].row.file_name
      const res = await rename(U.emp, KEY, 'x.pdf')
      assert.equal(res.statusCode, 503)
      assert.equal(res.json().code, 'OSP_RIGHTS_UNAVAILABLE')
      assert.equal(state.docs[KEY].row.file_name, before)
    })
  })

  // Версии файлов (20270307, решение пользователя 26.11.2026): новая версия ВОР — к прежнему файлу; файл — версия другого файла того
  // же списка или самостоятельный. Право — как у удаления; версии — только у ВОР тендера и заявки на ВОР; база без колонки — 409.
  describe('версии файлов: новая версия при загрузке, связь и отделение', () => {
    const VKEY = (n) => `tenders/${TENDER_1}/vor-${n}.xlsx`
    const VID = (n) => `0190b000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
    const vorDoc = (n, over = {}) => ({ row: { id: VID(n), owner_type: 'tender', owner_id: TENDER_1, doc_category: 'vor_statement', file_name: `ВОР ${n}.xlsx`, ...over }, visibleTo: 'all' })
    const xlsx = (over) => fileBody({ file_name: 'ВОР изм.1.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', category: 'vor_statement', ...over })
    const upload = async (who, over) => {
      const up = (await fn('s3-presign', who, { action: 'upload', ...xlsx(over) })).json()
      await fetch(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': xlsx().mime_type }, body: 'hello' })
      return fn('s3-presign', who, { action: 'confirm', ...xlsx(over) })
    }
    const version = (who, id, of) => fn('s3-presign', who, { action: 'version', document_id: id, version_of: of })
    const groupOf = (n) => state.docs[VKEY(n)].row.version_group_id ?? null

    beforeEach(() => {
      state.docs[VKEY(1)] = vorDoc(1)
      state.docs[VKEY(2)] = vorDoc(2)
    })

    it('confirm с version_of: у прежнего файла заводится группа, новый — в ней; к той же группе — следующая версия', async () => {
      const res = await upload(U.emp, { version_of: VID(1) })
      assert.equal(res.statusCode, 200, res.body)
      const group = groupOf(1)
      assert.equal(group, VID(1), 'одиночная ВОР тендера сохраняет id цели живого слота')
      assert.equal(res.json().document.version_group_id, group)
      const next = await upload(U.emp, { operation_id: OP(2), version_of: OP(1) })
      assert.equal(next.statusCode, 200, next.body)
      assert.equal(next.json().document.version_group_id, group, 'версия версии — та же группа')
      // Повтор подтверждения — тот же документ, вторая строка не появляется.
      const again = await fn('s3-presign', U.emp, { action: 'confirm', ...xlsx({ version_of: VID(1) }) })
      assert.equal(again.json().already, true)
    })

    it('version_of: чужой список, другой раздел, невидимый файл, не-uuid — 400; категория без версий — 400; база без колонки — 409, строки нет', async () => {
      state.docs[`tenders/${TENDER_1}/rd.pdf`] = { row: { id: VID(9), owner_type: 'tender', owner_id: TENDER_1, doc_category: 'rd' }, visibleTo: 'all' }
      state.docs[`tenders/${TENDER_HIDDEN}/v.xlsx`] = { row: { id: VID(8), owner_type: 'tender', owner_id: TENDER_HIDDEN, doc_category: 'vor_statement' }, visibleTo: [U.admin.id] }
      for (const [over, code, text] of [
        [{ version_of: VID(9) }, 400, /не найден в этом списке/],
        [{ version_of: VID(8) }, 400, /не найден в этом списке/],
        [{ version_of: 'abc' }, 400, /Invalid version_of/],
        [{ version_of: VID(1), category: 'tender_package' }, 400, /нет версий/],
      ]) {
        const res = await fn('s3-presign', U.emp, { action: 'confirm', ...xlsx(over) })
        assert.equal(res.statusCode, code, `${JSON.stringify(over)}: ${res.body}`)
        assert.match(res.json().error, text)
      }
      state.noVersionColumn = true
      const refused = await upload(U.emp, { version_of: VID(1) })
      assert.equal(refused.statusCode, 409, refused.body)
      assert.equal(refused.json().code, 'OSP_NO_VERSIONS')
      assert.equal(Object.values(state.docs).filter((d) => d.row.id === OP(1)).length, 0, 'отдельным файлом молча не лёг')
      // Без version_of — как прежде, и в базе без колонки.
      assert.equal((await upload(U.emp, {})).statusCode, 200)
    })

    it('version: файл — версия другого; затем самостоятельный (своя новая группа), остальные версии — вместе', async () => {
      state.docs[VKEY(3)] = vorDoc(3)
      const linked = await version(U.emp, VID(2), VID(1))
      assert.equal(linked.statusCode, 200, linked.body)
      const group = groupOf(1)
      assert.ok(group)
      assert.equal(groupOf(2), group)
      assert.equal((await version(U.emp, VID(3), VID(2))).statusCode, 200)
      assert.equal(groupOf(3), group, 'к версии группы — в ту же группу')
      assert.equal((await version(U.emp, VID(3), VID(1))).statusCode, 200, 'уже в группе — ничего не меняется')
      const own = await version(U.emp, VID(2), null)
      assert.equal(own.statusCode, 200, own.body)
      assert.ok(groupOf(2) && groupOf(2) !== group, 'самостоятельный — своя группа, связь снята явно')
      assert.equal(groupOf(1), group)
      assert.equal(groupOf(3), group)
      // Файл без группы самостоятельным делать нечего; один в своей группе — тоже.
      const before = groupOf(2)
      assert.equal((await version(U.emp, VID(2), null)).statusCode, 200)
      assert.equal(groupOf(2), before)
    })

    it('version: без права правки — 403, подрядчику — 403; сам себе, чужой список, без версий — 400; база без колонки — 409', async () => {
      assert.equal((await version(U.viewer, VID(2), VID(1))).statusCode, 403)
      assert.equal((await version(U.contractor, VID(2), VID(1))).statusCode, 403)
      assert.equal(groupOf(1), null)
      assert.equal((await version(U.emp, VID(1), VID(1))).statusCode, 400)
      state.docs[`general-documents/${GDOC_1}/v.xlsx`] = { row: { id: VID(7), owner_type: 'general_document', owner_id: GDOC_1, doc_category: 'vor_statement' }, visibleTo: 'all' }
      assert.equal((await version(U.emp, VID(2), VID(7))).statusCode, 400, 'другой владелец')
      assert.equal((await version(U.emp, VID(7), VID(2))).statusCode, 400, 'у его списка версий нет')
      assert.equal((await version(U.emp, 'nope', VID(1))).statusCode, 400)
      assert.equal((await version(U.emp, VID(5), VID(1))).statusCode, 404)
      state.noVersionColumn = true
      const refused = await version(U.emp, VID(2), VID(1))
      assert.equal(refused.statusCode, 409)
      assert.equal(refused.json().code, 'OSP_NO_VERSIONS')
    })

    it('заявка на ВОР без тендера: версии у её ВОР (vor_request_vor), у РД заявки — нет', async () => {
      state.can[U.emp.id] = [...state.can[U.emp.id], 'vors:view', 'vors:edit']
      state.docs[`general/${VOR_1}/a.xlsx`] = { row: { id: VID(11), owner_type: 'general', owner_id: VOR_1, doc_category: 'vor_request_vor' }, visibleTo: 'all' }
      state.docs[`general/${VOR_1}/b.xlsx`] = { row: { id: VID(12), owner_type: 'general', owner_id: VOR_1, doc_category: 'vor_request_vor' }, visibleTo: 'all' }
      state.docs[`general/${VOR_1}/rd.pdf`] = { row: { id: VID(13), owner_type: 'general', owner_id: VOR_1, doc_category: 'vor_request_rd' }, visibleTo: 'all' }
      const ok = await version(U.emp, VID(12), VID(11))
      assert.equal(ok.statusCode, 200, ok.body)
      assert.equal((await version(U.emp, VID(13), VID(11))).statusCode, 400)
    })
  })

  describe('описание файла заявки: только notes, право как у удаления, только файлы заявок', () => {
    const describeFile = (who, key, notes) => fn('s3-presign', who, { action: 'describe', s3_key: key, notes })
    const KEY = `dc-requests/${DC_REQUEST_1}/n.pdf`

    it('меняет notes; имя файла и хранилище не трогает; пустое снимает описание', async () => {
      const res = await describeFile(U.emp, KEY, '  КП от подрядчика ')
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().document.notes, 'КП от подрядчика')
      assert.equal(state.docs[KEY].row.notes, 'КП от подрядчика')
      assert.equal(state.docs[KEY].row.file_name, 'n.pdf')
      assert.equal(s3.requests.length, 0, 'к хранилищу не обращались')
      assert.equal((await describeFile(U.emp, KEY, '')).json().document.notes, null)
      assert.equal(state.docs[KEY].row.notes, null)
    })

    it('без права раздела — 403; подрядчику — 403; длиннее 500 знаков — 400; описание прежнее', async () => {
      state.docs[KEY].row.notes = 'КП'
      const denied = await describeFile(U.viewer, KEY, 'Чужое')
      assert.equal(denied.statusCode, 403)
      assert.deepEqual(denied.json(), { error: 'Нет права на файлы этого раздела' })
      assert.equal((await describeFile(U.contractor, KEY, 'Чужое')).statusCode, 403)
      const long = await describeFile(U.emp, KEY, 'я'.repeat(501))
      assert.equal(long.statusCode, 400)
      assert.match(long.json().error, /длиннее 500/)
      assert.equal(state.docs[KEY].row.notes, 'КП')
      assert.equal((await describeFile(U.emp, KEY, 'я'.repeat(500))).statusCode, 200)
    })

    it('файл не заявки — 400: там в notes служебные данные; ключ без строки — 404', async () => {
      const other = `general-documents/${GDOC_1}/g.pdf`
      const before = state.docs[other].row.notes
      const res = await describeFile(U.emp, other, 'Описание')
      assert.equal(res.statusCode, 400)
      assert.deepEqual(res.json(), { error: 'У этого файла нет описания' })
      assert.equal(state.docs[other].row.notes, before)
      assert.equal((await describeFile(U.emp, 'dc-requests/x/guess.pdf', 'x')).statusCode, 404)
    })
  })

  describe('владелец файла и право записи (рецензии, п. 2 и п. 4)', () => {
    const up = (who, ownerType, ownerId) => fn('s3-presign', who, { action: 'upload', ...fileBody({ owner_type: ownerType, owner_id: ownerId }) })

    it('owner_id — только uuid', async () => {
      for (const bad of ['t1', 'x/../y', `${TENDER_1},${TENDER_HIDDEN}`, `${TENDER_1}/sub`]) {
        const res = await up(U.emp, 'tender', bad)
        assert.equal(res.statusCode, 400, bad)
        assert.deepEqual(res.json(), { error: 'Invalid owner_id' })
      }
    })

    it('сущность должна существовать и быть видна пользователю (под его токеном)', async () => {
      assert.equal((await up(U.emp, 'tender', TENDER_1)).statusCode, 200)
      for (const id of [TENDER_HIDDEN, 'a0000000-0000-4000-8000-0000000000ff']) {
        const res = await up(U.emp, 'tender', id)
        assert.equal(res.statusCode, 404, id)
        assert.deepEqual(res.json(), { error: 'Владелец файла не найден' })
      }
      assert.equal((await up(U.admin, 'tender', TENDER_HIDDEN)).statusCode, 200, 'админу видна')
      const lookups = supa.requests.filter((r) => r.path === '/rest/v1/tenders')
      assert.ok(lookups.length >= 3)
      for (const r of lookups) assert.match(r.auth, /^Bearer tok-(emp|admin)$/)
    })

    it("'tender' — и тендер, и документ вкладки «Документы» (tender_docs, рецензия 2 — блокер)", async () => {
      assert.equal((await up(U.emp, 'tender', TENDER_1)).statusCode, 200)
      const doc = await up(U.emp, 'tender', TDOC_1)
      assert.equal(doc.statusCode, 200, doc.body)
      assert.match(doc.json().s3_key, new RegExp(`^tenders/${TDOC_1}/`))
    })

    it("'general' — ПСДЦ, заявка на ВОР, шаблон раздела или ручная расценка реестра КП; 'customer' не поддерживается", async () => {
      assert.equal((await up(U.emp, 'general', PSDC_1)).statusCode, 200)
      assert.equal((await up(U.emp, 'general', VOR_1)).statusCode, 200)
      // Шаблон раздела виден каждому сотруднику, а прикрепить файл может только администратор.
      assert.equal((await up(U.emp, 'general', TPL_1)).statusCode, 403, 'инженер — не администратор')
      assert.equal((await up(U.admin, 'general', TPL_1)).statusCode, 200)
      // Документ ручной расценки — право правки «Реестра расценок» (у инженера стенда его нет).
      assert.equal((await up(U.emp, 'general', KPM_1)).statusCode, 403, 'без правки реестра расценок')
      assert.equal((await up(U.admin, 'general', KPM_1)).statusCode, 200)
      const asked = supa.requests.filter((r) => r.path === '/rest/v1/rpc/osp_can').map((r) => JSON.parse(r.body))
      assert.ok(asked.some((c) => c.p_section === 'rates_registry' && c.p_kind === 'edit'))
      assert.equal((await up(U.emp, 'general', GDOC_1)).statusCode, 404, 'документ раздела — не владелец general')
      assert.deepEqual((await up(U.emp, 'customer', GDOC_1)).json(), { error: 'Unsupported owner_type: customer' })
    })

    describe('«Обмен справочников» — книга загрузки (ref_exchange_imports, 20270316)', () => {
      const body = (ownerId, over = {}) => fileBody({ owner_type: 'general', owner_id: ownerId, operation_id: OP(70), category: 'ref_exchange', ...over })
      const send = (who, action, ownerId, over) => fn('s3-presign', who, { action, ...body(ownerId, over) })
      const hasRow = (op) => Object.values(state.docs).some((d) => d.row.id === OP(op))

      it('строка журнала видна только администратору: сотруднику владелец не найден (404), администратору — 200', async () => {
        const denied = await send(U.emp, 'upload', REF_1)
        assert.equal(denied.statusCode, 404)
        assert.deepEqual(denied.json(), { error: 'Владелец файла не найден' })
        const ok = await send(U.admin, 'upload', REF_1)
        assert.equal(ok.statusCode, 200, ok.body)
        assert.match(ok.json().s3_key, new RegExp(`^general/${REF_1}/`))
      })

      it('право — администратор (правка раздела «admin»): загрузка, подтверждение, изменение и скачивание; сотрудник видит строку — отказ', async () => {
        for (const action of ['upload', 'confirm']) {
          const res = await send(U.emp, action, REF_2)
          assert.equal(res.statusCode, 403, action)
          assert.deepEqual(res.json(), { error: 'Нет права на файлы этого раздела' })
        }
        assert.equal(hasRow(70), false, 'строки нет')
        const asked = supa.requests.filter((r) => r.path === '/rest/v1/rpc/osp_can').map((r) => JSON.parse(r.body))
        assert.ok(asked.some((c) => c.p_section === 'admin' && c.p_kind === 'edit'))
        // Файл книги уже лежит: скачивает и меняет только администратор.
        const key = `general/${REF_2}/book.xlsx`
        state.docs[key] = { row: { id: 'dref', owner_type: 'general', owner_id: REF_2, file_name: 'book.xlsx', doc_category: 'ref_exchange' }, visibleTo: 'all' }
        const get = (who, action, extra = {}) => fn('s3-presign', who, { action, s3_key: key, ...extra })
        assert.equal((await get(U.emp, 'download')).statusCode, 404, 'скачивание — право чтения раздела (администратор)')
        assert.equal((await get(U.emp, 'delete')).statusCode, 403)
        assert.equal((await get(U.emp, 'rename', { file_name: 'other.xlsx' })).statusCode, 403)
        assert.ok(state.docs[key], 'строка на месте')
        assert.equal((await get(U.admin, 'download')).statusCode, 200)
        assert.equal((await get(U.admin, 'rename', { file_name: 'other.xlsx' })).statusCode, 200)
        assert.equal((await get(U.admin, 'delete')).statusCode, 200)
      })

      it('категория ref_exchange обязательна на загрузке и подтверждении: без неё и с чужой — 400, строка не создаётся', async () => {
        for (const category of [undefined, null, '', 'general', 'kp_manual_rate']) {
          for (const action of ['upload', 'confirm']) {
            const res = await send(U.admin, action, REF_1, { category })
            assert.equal(res.statusCode, 400, `${action}: ${String(category)}`)
            assert.deepEqual(res.json(), { error: 'Для файла этого владельца нужна категория ref_exchange' })
          }
        }
        for (const action of ['upload', 'confirm']) {
          assert.equal((await send(U.admin, action, REF_1, { category: 'Ref_Exchange' })).statusCode, 400, 'неверный вид категории')
        }
        assert.equal(hasRow(70), false, 'строки нет')
      })

      it('полный путь администратора: ссылка на PUT, PUT, подтверждение — строка с категорией ref_exchange и автором', async () => {
        const up = await send(U.admin, 'upload', REF_1)
        assert.equal(up.statusCode, 200, up.body)
        assert.equal((await fetch(up.json().presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })).status, 200)
        const done = await send(U.admin, 'confirm', REF_1)
        assert.equal(done.statusCode, 200, done.body)
        assert.equal(done.json().document.doc_category, 'ref_exchange')
        assert.equal(done.json().document.owner_type, 'general')
        assert.equal(done.json().document.owner_id, REF_1)
        assert.equal(done.json().document.uploaded_by, U.admin.id)
      })

      it('прежний портал (таблицы ref_exchange_imports нет): загрузка и удаление файлов других общих владельцев — как раньше, без 500', async () => {
        state.missingTables = ['ref_exchange_imports']
        const GONE = 'e3000000-0000-4000-8000-0000000000ff' // владелец общего файла, которого уже нет ни в одной таблице
        // Владелец не найден ни в одной таблице: 404, а не ошибка из-за отсутствующей таблицы.
        const none = await fn('s3-presign', U.emp, { action: 'upload', ...fileBody({ owner_type: 'general', owner_id: GONE }) })
        assert.equal(none.statusCode, 404, none.body)
        assert.deepEqual(none.json(), { error: 'Владелец файла не найден' })
        assert.equal((await fn('s3-presign', U.emp, { action: 'upload', ...fileBody({ owner_type: 'general', owner_id: PSDC_1 }) })).statusCode, 200)
        // Файл общего владельца, которого уже нет: удаляет тот, у кого есть право по прежним владельцам (ownerExists не считает «владелец есть»).
        const key = `general/${GONE}/old.pdf`
        state.docs[key] = { row: { id: 'dgone', owner_type: 'general', owner_id: GONE, file_name: 'old.pdf' }, visibleTo: 'all' }
        const del = await fn('s3-presign', U.emp, { action: 'delete', s3_key: key })
        assert.equal(del.statusCode, 200, del.body)
        assert.equal(state.docs[key], undefined)
        state.missingTables = []
      })

      it('другие владельцы общих файлов этой категории не требуют: ПСДЦ и расценка КП грузят как раньше', async () => {
        assert.equal((await fn('s3-presign', U.emp, { action: 'upload', ...fileBody({ owner_type: 'general', owner_id: PSDC_1 }) })).statusCode, 200)
        assert.equal((await fn('s3-presign', U.admin, { action: 'upload', ...fileBody({ owner_type: 'general', owner_id: KPM_1, category: 'kp_manual_rate' }) })).statusCode, 200)
      })
    })

    it('право раздела: зритель тендеров грузит в пакет тендера, но не в разделы, где нужна правка', async () => {
      assert.equal((await up(U.viewer, 'tender', TENDER_1)).statusCode, 200, 'тендер — достаточно видеть раздел')
      for (const [type, id] of [['general_document', GDOC_1], ['object', OBJECT_1]]) {
        const res = await up(U.viewer, type, id)
        assert.equal(res.statusCode, 403, type)
        assert.deepEqual(res.json(), { error: 'Нет права на файлы этого раздела' })
      }
      assert.equal((await up(U.admin, 'object', OBJECT_1)).statusCode, 200)
      const calls = supa.requests.filter((r) => r.path === '/rest/v1/rpc/osp_can').map((r) => JSON.parse(r.body))
      assert.ok(calls.some((c) => c.p_section === 'objects' && c.p_kind === 'edit'))
    })

    describe('документы «Расчёта ПЗ» объекта — право cost_plan_docs вместо правки «Объектов»', () => {
      const objectFile = (op, category, over = {}) => fileBody({
        owner_type: 'object', owner_id: OBJECT_1, operation_id: OP(op), ...(category ? { category } : {}), ...over,
      })
      // Все шаги, как у страницы: ссылка на PUT, сам PUT, подтверждение. Отказ ссылки — сразу ответ.
      const put = async (who, body) => {
        const up = await fn('s3-presign', who, { action: 'upload', ...body })
        if (up.statusCode !== 200) return up
        await fetch(up.json().presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
        return fn('s3-presign', who, { action: 'confirm', ...body })
      }
      const hasRow = (op) => Object.values(state.docs).some((d) => d.row.id === OP(op))

      it('прикрепляет обладатель права, хотя правки «Объектов» у него нет; строка — с его именем', async () => {
        for (const [op, category] of [[20, 'cost_plan_direct_costs'], [21, 'cost_plan_kp_before_transfers']]) {
          const res = await put(U.economist, objectFile(op, category))
          assert.equal(res.statusCode, 200, res.body)
          assert.equal(res.json().document.doc_category, category)
          assert.equal(res.json().document.uploaded_by, U.economist.id)
          assert.equal(res.json().document.uploaded_by_name, 'Экономист Тестовый')
        }
      })

      it('правка «Объектов» этого права не даёт — ни ссылку на PUT, ни строку, ни в обход первого шага', async () => {
        for (const category of ['cost_plan_direct_costs', 'cost_plan_kp_before_transfers']) {
          const body = objectFile(22, category)
          for (const action of ['upload', 'confirm']) {
            const denied = await fn('s3-presign', U.emp, { action, ...body })
            assert.equal(denied.statusCode, 403, `инженер с правкой «Объектов»: ${action}, ${category}`)
            assert.deepEqual(denied.json(), { error: 'Нет права на файлы этого раздела' })
          }
        }
        assert.equal(hasRow(22), false, 'строки нет')
        assert.equal((await put(U.emp, objectFile(23, 'dgp'))).statusCode, 200, 'ДГП объекта — как раньше')
        assert.equal((await put(U.admin, objectFile(24, 'cost_plan_direct_costs'))).statusCode, 200, 'администратор — всегда')
      })

      it('право не открывает другие файлы: без категории, с другой категорией, другого владельца — отказ', async () => {
        for (const [label, body] of [
          ['файл объекта без категории', objectFile(25, null)],
          ['другая категория объекта', objectFile(26, 'dgp')],
          ['похожее имя категории', objectFile(27, 'cost_plan_direct_costs_x')],
          ['служебное имя вместо категории', objectFile(28, 'constructor')],
          ['эта категория у другого владельца', objectFile(29, 'cost_plan_direct_costs', { owner_type: 'general_document', owner_id: GDOC_1 })],
        ]) {
          const res = await fn('s3-presign', U.economist, { action: 'upload', ...body })
          assert.equal(res.statusCode, 403, label)
        }
        // Ссылку получил с категорией, а подтверждает без неё — строки нет.
        const body = objectFile(30, 'cost_plan_direct_costs')
        assert.equal((await fn('s3-presign', U.economist, { action: 'upload', ...body })).statusCode, 200)
        const { category: _category, ...withoutCategory } = body
        assert.equal((await fn('s3-presign', U.economist, { action: 'confirm', ...withoutCategory })).statusCode, 403)
        assert.equal(hasRow(30), false, 'строки нет')
      })

      it('открепляет обладатель права; инженер с правкой «Объектов» — нет; чужой файл объекта право не открывает', async () => {
        const mine = (await put(U.admin, objectFile(31, 'cost_plan_kp_before_transfers'))).json().document.s3_key
        const del = (who, s3Key) => fn('s3-presign', who, { action: 'delete', s3_key: s3Key })
        assert.equal((await del(U.emp, mine)).statusCode, 403, 'инженер')
        assert.ok(state.docs[mine], 'строка на месте')
        assert.deepEqual((await del(U.economist, mine)).json(), { ok: true })
        assert.equal(state.docs[mine], undefined)

        const dgp = (await put(U.admin, objectFile(32, 'dgp'))).json().document.s3_key
        assert.equal((await del(U.economist, dgp)).statusCode, 403, 'ДГП объекта — правка «Объектов»')
        assert.ok(state.docs[dgp], 'строка на месте')
      })
    })

    describe('«+ документ» у цены работы (work_doc) — только правка «Тендеров»', () => {
      const workFile = (op, over = {}) => fileBody({ operation_id: OP(op), category: 'work_doc', ...over })
      const put = async (who, body) => {
        const up = await fn('s3-presign', who, { action: 'upload', ...body })
        if (up.statusCode !== 200) return up
        await fetch(up.json().presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
        return fn('s3-presign', who, { action: 'confirm', ...body })
      }
      const del = (who, s3Key) => fn('s3-presign', who, { action: 'delete', s3_key: s3Key })
      const hasRow = (op) => Object.values(state.docs).some((d) => d.row.id === OP(op))

      it('загружает и удаляет обладатель правки «Тендеров» и администратор; строка — с категорией work_doc и владельцем-тендером', async () => {
        const res = await put(U.emp, workFile(40))
        assert.equal(res.statusCode, 200, res.body)
        assert.equal(res.json().document.doc_category, 'work_doc')
        assert.equal(res.json().document.owner_type, 'tender')
        assert.equal(res.json().document.owner_id, TENDER_1)
        const key = res.json().document.s3_key
        assert.match(key, new RegExp(`^tenders/${TENDER_1}/`))
        assert.deepEqual((await del(U.emp, key)).json(), { ok: true })
        assert.equal(state.docs[key], undefined, 'строки нет')

        const adm = await put(U.admin, workFile(41))
        assert.equal(adm.statusCode, 200, adm.body)
        assert.deepEqual((await del(U.admin, adm.json().document.s3_key)).json(), { ok: true })
      })

      it('правка только «Тендеров на материалы» и просмотр «Тендеров» — отказ на ссылке, подтверждении и удалении; обычные файлы тендера — как прежде', async () => {
        for (const who of [U.materials, U.viewer]) {
          for (const action of ['upload', 'confirm']) {
            const denied = await fn('s3-presign', who, { action, ...workFile(42) })
            assert.equal(denied.statusCode, 403, `${who.token}: ${action}`)
            assert.deepEqual(denied.json(), { error: 'Нет права на файлы этого раздела' })
          }
        }
        assert.equal(hasRow(42), false, 'строки нет')

        // Файл уже есть (его загрузила правка «Тендеров») — другие его не удаляют, строка остаётся.
        const mine = (await put(U.emp, workFile(43))).json().document.s3_key
        for (const who of [U.materials, U.viewer]) assert.equal((await del(who, mine)).statusCode, 403, who.token)
        assert.ok(state.docs[mine], 'строка на месте')

        // Сужение только для work_doc: прочие файлы тендера правка «Тендеров на материалы» меняет, а просмотр «Тендеров» грузит в пакет.
        const plain = (await put(U.emp, fileBody({ operation_id: OP(44), category: 'tender_package' }))).json().document.s3_key
        assert.equal((await put(U.materials, fileBody({ operation_id: OP(45), category: 'tender_package' }))).statusCode, 200, 'снабжение — пакет тендера')
        assert.equal((await put(U.viewer, fileBody({ operation_id: OP(46), category: 'tender_package' }))).statusCode, 200, 'зритель — пакет тендера')
        assert.deepEqual((await del(U.materials, plain)).json(), { ok: true }, 'снабжение удаляет обычный файл тендера')
      })

      it('сужение — только для категории work_doc: похожее имя и подтверждение без категории дают обычный файл тендера, а не work_doc', async () => {
        const body = workFile(47)
        const up = await fn('s3-presign', U.emp, { action: 'upload', ...body })
        assert.equal(up.statusCode, 200, up.body)
        await fetch(up.json().presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
        const { category: _category, ...withoutCategory } = body
        const plain = await fn('s3-presign', U.materials, { action: 'confirm', ...withoutCategory })
        assert.equal(plain.statusCode, 200, plain.body)
        assert.equal(plain.json().document.doc_category, 'general', 'строка без категории — общий файл тендера, не work_doc')
        const similar = await put(U.materials, workFile(48, { category: 'work_doc_x' }))
        assert.equal(similar.statusCode, 200, similar.body)
        assert.equal(similar.json().document.doc_category, 'work_doc_x')
      })
    })

    describe('work_doc: скачивание — просмотр «Тендеров»; загрузка к карточке документов тендера — правка «Тендеров»', () => {
      const put = async (who, body) => {
        const up = await fn('s3-presign', who, { action: 'upload', ...body })
        if (up.statusCode !== 200) return up
        await fetch(up.json().presigned_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: 'hello' })
        return fn('s3-presign', who, { action: 'confirm', ...body })
      }
      const get = (who, s3Key) => fn('s3-presign', who, { action: 'download', s3_key: s3Key })

      it('скачивают просмотр «Тендеров» и администратор; правка только «Тендеров на материалы» — нет; обычные файлы тендера ей по-прежнему доступны', async () => {
        const work = (await put(U.emp, fileBody({ operation_id: OP(60), category: 'work_doc' }))).json().document.s3_key
        const plain = (await put(U.emp, fileBody({ operation_id: OP(61), category: 'tender_package' }))).json().document.s3_key
        for (const who of [U.emp, U.viewer, U.admin]) {
          const res = await get(who, work)
          assert.equal(res.statusCode, 200, `${who.token}: ${res.body}`)
          assert.ok(res.json().presigned_url)
        }
        const denied = await get(U.materials, work)
        assert.equal(denied.statusCode, 404, 'без права чтения категории файл «не найден», как у чужого файла')
        assert.equal((await get(U.materials, plain)).statusCode, 200, 'прочие файлы тендера — по общему правилу')
        assert.equal((await get(U.viewer, plain)).statusCode, 200)
        // Подрядчик work_doc не скачивает ни при какой организации (его список категорий — пакет, ВОР, РД, ведомость).
        assert.equal((await get(U.contractor, work)).statusCode, 404)
      })

      it('файл к карточке документов тендера (tender_docs) с категорией work_doc — тоже только правка «Тендеров» (загрузка, удаление, скачивание)', async () => {
        const body = (op) => fileBody({ operation_id: OP(op), owner_id: TDOC_1, category: 'work_doc' })
        for (const who of [U.materials, U.viewer]) {
          const denied = await fn('s3-presign', who, { action: 'upload', ...body(62) })
          assert.equal(denied.statusCode, 403, who.token)
          assert.deepEqual(denied.json(), { error: 'Нет права на файлы этого раздела' })
        }
        const ok = await put(U.emp, body(63))
        assert.equal(ok.statusCode, 200, ok.body)
        assert.equal(ok.json().document.doc_category, 'work_doc')
        const key = ok.json().document.s3_key
        assert.equal((await get(U.materials, key)).statusCode, 404)
        assert.equal((await get(U.viewer, key)).statusCode, 200)
        assert.equal((await fn('s3-presign', U.materials, { action: 'delete', s3_key: key })).statusCode, 403)
        assert.ok(state.docs[key], 'строка на месте')
        // Обычная карточка документов тендера — как прежде: «Тендеры на материалы» грузит и скачивает.
        const plain = await put(U.materials, fileBody({ operation_id: OP(64), owner_id: TDOC_1, category: 'tender_package' }))
        assert.equal(plain.statusCode, 200, plain.body)
        assert.equal((await get(U.materials, plain.json().document.s3_key)).statusCode, 200)
        assert.deepEqual((await fn('s3-presign', U.emp, { action: 'delete', s3_key: key })).json(), { ok: true })
      })
    })

    it('задача — тому, кому она видна, без права раздела', async () => {
      assert.equal((await up(U.viewer, 'task', TASK_1)).statusCode, 200)
      assert.equal((await up(U.emp, 'task', TASK_1)).statusCode, 404, 'задача не видна')
    })

    it('нет osp_can (Р2a не применена) — 503 на загрузку, подтверждение, удаление и скачивание: без проверки прав файлов не выдаём', async () => {
      state.noOspCan = true
      for (const body of [{ action: 'upload', ...fileBody() }, { action: 'confirm', ...fileBody() }, { action: 'delete', s3_key: `general-documents/${GDOC_1}/g.pdf` }]) {
        const res = await fn('s3-presign', U.emp, body)
        assert.equal(res.statusCode, 503, body.action)
        assert.equal(res.json().code, 'OSP_RIGHTS_UNAVAILABLE')
      }
      assert.ok(state.docs[`general-documents/${GDOC_1}/g.pdf`], 'строка не удалена')
      // Скачивание теперь проверяет право чтения раздела владельца (READ_RULES): без osp_can — тоже 503.
      assert.equal((await fn('s3-presign', U.emp, { action: 'download', s3_key: KEY_T1 })).statusCode, 503)
      assert.equal(s3.requests.length, 0)
    })
  })

  describe('все места загрузки в интерфейсе: тип владельца → таблица → право (рецензия 2)', () => {
    it('по каждому сочетанию: с правом раздела — загрузка, без права — 403', async () => {
      const { UPLOAD_PAIRS } = await import('./lib/upload-sites.mjs')
      const { WRITE_RULES } = await import(path.join(SERVER, 'src', 'routes', 's3Presign.js'))
      let n = 0
      for (const { owner, table, category } of UPLOAD_PAIRS) {
        n += 1
        const id = `c1000000-0000-4000-8000-${String(n).padStart(12, '0')}`
        state.owners[table] = { ...(state.owners[table] || {}), [id]: [U.viewer.id] }
        const rules = WRITE_RULES[table]
        assert.ok(rules, `правило для ${table}`)
        state.can[U.viewer.id] = rules.length ? [rules[0].join(':')] : []
        const body = { action: 'upload', ...fileBody({ owner_type: owner, owner_id: id, operation_id: OP(100 + n), ...(category ? { category } : {}) }) }
        const ok = await fn('s3-presign', U.viewer, body)
        assert.equal(ok.statusCode, 200, `${owner} → ${table}: ${ok.body}`)
        if (rules.length) {
          state.can[U.viewer.id] = []
          assert.equal((await fn('s3-presign', U.viewer, body)).statusCode, 403, `${owner} → ${table} без права`)
        }
      }
      assert.ok(n >= 10, `сочетаний: ${n}`)
    })
  })

  describe('ai-assist', () => {
    const body = { action: 'clause_suggest', mode: 'risks', clause_label: '5.2', our_text: 'Срок 10 дней', counterparty_text: 'Срок 30 дней', counterparty_name: 'ООО Ромашка', contract: { number: 'Д-1' }, comments: [{ side: 'employee', name: 'Юрист', body: 'Не согласны' }] }

    it('только одобренный сотрудник (и администратор): иначе 401 / 403', async () => {
      assert.equal((await fn('ai-assist', null, body)).statusCode, 401)
      for (const who of [U.unapproved, U.contractor, U.contractorNoOrg, U.noRole]) {
        const res = await fn('ai-assist', who, body)
        assert.equal(res.statusCode, 403, who.token)
        assert.deepEqual(res.json(), { error: 'ИИ-помощник доступен только сотрудникам' })
      }
      for (const who of [U.emp, U.admin]) assert.equal((await fn('ai-assist', who, body)).statusCode, 200, who.token)
      assert.equal(aiCalls.length, 2, 'в модель ушли только запросы сотрудников')
    })

    it('ответ и запрос к модели — как у функции', async () => {
      const res = await fn('ai-assist', U.emp, body)
      assert.deepEqual(res.json(), { text: 'ПРЕДЛАГАЕМАЯ РЕДАКЦИЯ:\n1.1 …', model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 20 } })
      const p = aiCalls[0]
      assert.equal(p.model, 'claude-opus-5')
      assert.equal(p.max_tokens, 16000)
      assert.deepEqual(p.output_config, { effort: 'medium' })
      assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01'])
      assert.equal(p.fallbacks, 'default')
      assert.match(p.system, /юрист строительной компании СУ-10/)
      const prompt = p.messages[0].content
      assert.match(prompt, /ПУНКТ: 5\.2/)
      assert.match(prompt, /РЕДАКЦИЯ ООО РОМАШКА:\nСрок 30 дней/)
      assert.match(prompt, /— СУ-10, Юрист: Не согласны/)
      assert.match(prompt, /РИСКИ:/)
    })

    it('ошибки — те же коды и тексты', async () => {
      assert.deepEqual((await fn('ai-assist', U.emp, { ...body, action: 'x' })).json(), { error: 'Unknown action: x' })
      assert.equal((await fn('ai-assist', U.emp, { ...body, our_text: '', counterparty_text: '' })).statusCode, 400)
      aiResponse = { ...aiResponse, stop_reason: 'refusal', content: [] }
      assert.equal((await fn('ai-assist', U.emp, body)).statusCode, 422)
      aiResponse = { ...aiResponse, stop_reason: 'end_turn', content: [{ type: 'text', text: '  ' }] }
      assert.equal((await fn('ai-assist', U.emp, body)).statusCode, 502)
      aiResponse = new Error('overloaded')
      const fail = await fn('ai-assist', U.emp, body)
      assert.equal(fail.statusCode, 500)
      // Текст исключения внешней службы клиенту не уходит — только в журнал службы.
      assert.deepEqual(fail.json(), { error: 'Ошибка обращения к ИИ — повторите позже' })
      await makeApp({ anthropicApiKey: '' })
      assert.deepEqual((await fn('ai-assist', U.emp, body)).json(), { error: 'ANTHROPIC_API_KEY не задан в секретах функции' })
    })
  })

  describe('rates-api → /api/rates', () => {
    const get = (url, headers = {}) => app.inject({ method: 'GET', url, headers })

    it('ключ: заголовок или ?key=, неверный — 401; CORS как у функции', async () => {
      const none = await get('/api/rates/kp')
      assert.equal(none.statusCode, 401)
      assert.equal(none.headers['access-control-allow-origin'], '*')
      assert.equal((await get('/api/rates/kp', { 'x-api-key': 'rk-wrong' })).statusCode, 401)
      assert.equal((await get('/api/rates/kp', { 'x-api-key': 'rk-two' })).statusCode, 200)
      assert.equal((await get('/api/rates/kp?key=rk-one')).statusCode, 200)
      const pre = await app.inject({ method: 'OPTIONS', url: '/api/rates/kp' })
      assert.equal(pre.statusCode, 200)
      assert.equal(pre.headers['access-control-allow-headers'], 'x-api-key, content-type')
    })

    it('health и неизвестный ресурс', async () => {
      assert.deepEqual((await get('/api/rates/health?key=rk-one')).json(), { ok: true, resources: ['kp', 'supply'] })
      assert.deepEqual((await get('/api/rates?key=rk-one')).json(), { ok: true, resources: ['kp', 'supply'] })
      assert.equal((await get('/api/rates/users?key=rk-one')).statusCode, 404)
    })

    it('kp: явные колонки, фильтры, порядок, страница; служебный ключ, а не пользователь', async () => {
      const res = await get('/api/rates/kp?key=rk-one&search=бетон&type=work&counterparty=cp-1&object=o1&tender=t1&price_min=10&price_max=500&date_from=2026-01-01&date_to=2026-12-31&limit=2&offset=1')
      assert.equal(res.statusCode, 200, res.body)
      const out = res.json()
      assert.equal(out.limit, 2)
      assert.equal(out.offset, 1)
      assert.equal(out.count, 3)
      assert.equal(out.has_more, true)
      assert.ok(!('secret_col' in out.rows[0]), 'колонки — только из списка')
      const [data, head] = supa.requests
      assert.equal(data.path, '/rest/v1/kp_rates_registry')
      assert.equal(data.auth, 'Bearer service-test-key')
      const q = data.params
      assert.equal(q.get('select').replace(/\s+/g, ''), 'id,object_id,object_name,counterparty_id,counterparty_name,tender_id,tender_desc,item_type,item_name,unit,price,proposal_date')
      assert.equal(q.get('item_name'), 'ilike.%бетон%')
      assert.equal(q.get('item_type'), 'eq.work')
      assert.equal(q.get('counterparty_id'), 'eq.cp-1')
      assert.equal(q.get('object_id'), 'eq.o1')
      assert.equal(q.get('tender_id'), 'eq.t1')
      assert.deepEqual(q.getAll('price'), ['gte.10', 'lte.500'])
      assert.deepEqual(q.getAll('proposal_date'), ['gte.2026-01-01', 'lte.2026-12-31'])
      assert.equal(q.get('order'), 'item_name.asc,id.asc')
      assert.equal(q.get('offset'), '1')
      assert.equal(q.get('limit'), '2')
      assert.equal(head.method, 'HEAD')
      assert.match(head.prefer, /count=exact/)
    })

    it('без limit / price_* — 500 строк и без фильтра цены (исправление ошибки функции)', async () => {
      await get('/api/rates/kp?key=rk-one')
      const q = supa.requests[0].params
      assert.equal(q.get('limit'), '500')
      assert.equal(q.get('offset'), '0')
      assert.deepEqual(q.getAll('price'), [])
      await get('/api/rates/kp?key=rk-one&limit=5000')
      assert.equal(supa.requests.at(-2).params.get('limit'), '1000')
    })

    it('supply: дата — rate_date, тип и контрагент не применяются', async () => {
      const res = await get('/api/rates/supply?key=rk-one&type=work&counterparty=cp-1&date_from=2026-01-01')
      assert.equal(res.statusCode, 200)
      const q = supa.requests[0].params
      assert.equal(supa.requests[0].path, '/rest/v1/supply_rates_registry')
      assert.equal(q.get('item_type'), null)
      assert.equal(q.get('counterparty_id'), null)
      assert.equal(q.get('rate_date'), 'gte.2026-01-01')
    })

    it('подсчёт не уложился — count: null, строки отдаются', async () => {
      state.countFails = true
      try {
        const out = (await get('/api/rates/kp?key=rk-one')).json()
        assert.equal(out.count, null)
        assert.equal(out.rows.length, 3)
      } finally {
        state.countFails = false
      }
    })

    it('csv: BOM, «;», экранирование, имя файла', async () => {
      const res = await get('/api/rates/kp?key=rk-one&format=csv&limit=1')
      assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8')
      assert.equal(res.headers['content-disposition'], 'attachment; filename="kp_rates_registry.csv"')
      assert.ok(res.body.startsWith('﻿id;object_id;'))
      assert.match(res.body, /;"ООО «Тест»; филиал";/)
      assert.match(res.body, /;"Описание ""в кавычках""";/)
    })

    it('csv: текст, похожий на формулу, — с апострофом; числа и обычный текст — как есть', async () => {
      const { csvCell, toCsv } = await import(path.join(SERVER, 'src', 'routes', 'rates.js'))
      for (const [value, cell] of [
        ['=HYPERLINK("http://x","y")', `"'=HYPERLINK(""http://x"",""y"")"`],
        ['+7 (900) 000-00-00', "'+7 (900) 000-00-00"],
        ['-ГОСТ', "'-ГОСТ"],
        ['@SUM(A1)', "'@SUM(A1)"],
        ['\tтаб', "'\tтаб"],
        ['\r\n=1', `"'\r\n=1"`],
        // Числа: и числом, и строкой (numeric из базы приходит строкой), в том числе отрицательные и с запятой.
        [-5, '-5'], ['-5.50', '-5.50'], ['+3', '+3'], ['-1,5', '"-1,5"'], ['1e-3', '1e-3'],
        ['Бетон В25 = 100 м3', 'Бетон В25 = 100 м3'], ['', ''], [null, ''], [undefined, ''],
      ]) assert.equal(csvCell(value), cell, JSON.stringify(value))
      assert.equal(toCsv([{ name: '=1+1', price: '-2.00' }]), "name;price\n'=1+1;-2.00")
    })

    it('нет представления (42P01) — 503 с понятным текстом', async () => {
      state.missingView = true
      try {
        const res = await get('/api/rates/kp?key=rk-one')
        assert.equal(res.statusCode, 503)
        assert.deepEqual(res.json(), { error: 'Представление kp_rates_registry недоступно — не применены миграции реестра расценок' })
      } finally {
        state.missingView = false
      }
    })

    it('не настроен служебный ключ — 500 с тем же текстом', async () => {
      await makeApp({ supabaseServiceKey: '' })
      assert.deepEqual((await get('/api/rates/kp?key=rk-one')).json(), { error: 'Функция не настроена: нет SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' })
    })

    it('шлюз (база Яндекса): kp — через свой PostgREST ролью service_role, служебный ключ Supabase не нужен', async () => {
      await makeApp({ supabaseServiceKey: '', dbGateway: { upstream: `${supa.url}/rest/v1`, secret: 'g'.repeat(40), dbRole: 'portal_owner' } })
      const res = await get('/api/rates/kp?key=rk-one&limit=1')
      assert.equal(res.statusCode, 200, res.body)
      const [data] = supa.requests
      assert.equal(data.path, '/rest/v1/kp_rates_registry')
      const claims = JSON.parse(Buffer.from(data.auth.replace('Bearer ', '').split('.')[1], 'base64url').toString('utf8'))
      assert.equal(claims.osp_role, 'service_role')
      assert.ok(!data.auth.includes('service-test-key'))
    })

    it('ключ с перечнем ресурсов: открыто только перечисленное; прежний ключ договорные расценки не получает', async () => {
      await makeApp({ ratesApiKeys: ['rk-one', 'rk-three:kp+larix', 'rk-bad:kp+lorix'] })
      assert.deepEqual((await get('/api/rates/health', { 'x-api-key': 'rk-three' })).json(), { ok: true, resources: ['kp', 'larix'] })
      assert.equal((await get('/api/rates/kp', { 'x-api-key': 'rk-three' })).statusCode, 200)
      const supply = await get('/api/rates/supply', { 'x-api-key': 'rk-three' })
      assert.equal(supply.statusCode, 403)
      assert.deepEqual(supply.json(), { error: 'Этому ключу ресурс «supply» не открыт. Открыты: kp, larix' })
      assert.equal(supply.headers['access-control-allow-origin'], '*')
      assert.equal((await get('/api/rates/larix?key=rk-one')).statusCode, 403, 'ключ без перечня — только kp и supply')
      // Без своей базы договорных расценок нет — понятный отказ, а не пустой список.
      const larix = await get('/api/rates/larix', { 'x-api-key': 'rk-three' })
      assert.equal(larix.statusCode, 503)
      assert.match(larix.json().error, /OSP_DB_URL/)
      // Запись с опечаткой в ресурсе не принимается целиком: ни ключ, ни ключ с хвостом не подходят.
      assert.equal((await get('/api/rates/kp', { 'x-api-key': 'rk-bad' })).statusCode, 401)
      assert.equal((await get('/api/rates/kp', { 'x-api-key': 'rk-bad:kp+lorix' })).statusCode, 401)
      const all = logs.join('\n')
      assert.match(all, /RATES_API_KEYS: запись пропущена/)
      assert.ok(!all.includes('rk-bad') && !all.includes('rk-three'), 'ключей в журнале нет')
    })
  })

  describe('лимиты (рецензия, п. 4)', () => {
    const tiny = {
      aiPerUser: { max: 2, windowMs: 60_000 }, aiConcurrentPerUser: 1, aiConcurrentTotal: 1,
      presignPerUser: { max: 2, windowMs: 60_000 }, ratesPerKey: { max: 2, windowMs: 60_000 }, ratesConcurrentPerKey: 1,
    }
    const aiBody = { action: 'clause_suggest', our_text: 'a', counterparty_text: 'b' }

    it('presign — частота на пользователя', async () => {
      await makeApp({}, { limits: tiny })
      const body = { action: 'download', s3_key: KEY_T1 }
      assert.equal((await fn('s3-presign', U.emp, body)).statusCode, 200)
      assert.equal((await fn('s3-presign', U.emp, body)).statusCode, 200)
      const third = await fn('s3-presign', U.emp, body)
      assert.equal(third.statusCode, 429)
      assert.match(third.json().error, /подождите минуту/)
      assert.equal((await fn('s3-presign', U.admin, body)).statusCode, 200, 'у другого пользователя свой счётчик')
    })

    it('ИИ — частота на пользователя, один ответ за раз, общий предел', async () => {
      await makeApp({}, { limits: tiny })
      let open
      aiGate = new Promise((r) => { open = r })
      const first = fn('ai-assist', U.emp, aiBody)
      await new Promise((r) => setTimeout(r, 50))
      const same = await fn('ai-assist', U.emp, aiBody)
      assert.equal(same.statusCode, 429)
      assert.match(same.json().error, /уже готовит ответ/)
      const other = await fn('ai-assist', U.admin, aiBody)
      assert.equal(other.statusCode, 429)
      assert.match(other.json().error, /занят/)
      open()
      aiGate = null
      assert.equal((await first).statusCode, 200)
      assert.equal((await fn('ai-assist', U.emp, aiBody)).statusCode, 200)
      const third = await fn('ai-assist', U.emp, aiBody)
      assert.equal(third.statusCode, 429, 'третий за минуту')
      assert.equal(aiCalls.length, 2, 'в модель ушли только разрешённые запросы')
    })

    it('реестр — частота и одновременность на ключ', async () => {
      await makeApp({}, { limits: tiny })
      state.viewDelayMs = 150
      try {
        const a = app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-one' })
        await new Promise((r) => setTimeout(r, 30))
        const b = await app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-one' })
        assert.equal(b.statusCode, 429, 'второй одновременный')
        assert.equal((await a).statusCode, 200)
        assert.equal((await app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-two' })).statusCode, 200, 'другой ключ')
        assert.equal((await app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-one' })).statusCode, 429, 'третий за минуту')
      } finally {
        state.viewDelayMs = 0
      }
    })
  })

  describe('готовность /api/ready (рецензия, п. 5)', () => {
    const ready = (headers = {}) => app.inject({ method: 'GET', url: '/api/ready', headers })
    // Своя база и проверка токена на сервере здесь не настроены (их набор — tests/osp-api/identity.test.mjs).
    const OFF = { db: 'not_configured', token: 'not_configured', gateway: 'not_configured', auth: 'not_configured' }

    it('все настроенные зависимости отвечают — 200; S3 — запись и удаление служебного объекта', async () => {
      const res = await ready()
      assert.equal(res.statusCode, 200, res.body)
      assert.deepEqual(res.json(), { ok: true, checks: { supabase: 'ok', s3: 'ok', anthropic: 'ok', ...OFF }, required: ['supabase', 's3', 'anthropic'] })
      assert.deepEqual(s3.requests.map((r) => `${r.method} ${r.path}`), ['PUT /osp/osp-api/ready-check', 'DELETE /osp/osp-api/ready-check'])
    })

    it('неверный ключ или недоступная зависимость — 503 и что именно', async () => {
      anthropicDown = true
      try {
        const res = await ready()
        assert.equal(res.statusCode, 503)
        assert.deepEqual(res.json(), { ok: false, checks: { supabase: 'ok', s3: 'ok', anthropic: 'fail', ...OFF }, required: ['supabase', 's3', 'anthropic'] })
      } finally {
        anthropicDown = false
      }
      await makeApp({ supabaseUrl: 'http://127.0.0.1:9' })
      const down = await ready()
      assert.equal(down.statusCode, 503)
      assert.equal(down.json().checks.supabase, 'fail')
    })

    it('обязательная не настроена — 503 (рецензия 2, п. 2); суженный явно список — 200', async () => {
      const noKeys = { anthropicApiKey: '', s3: { endpoint: '', region: 'x', bucket: '', accessKeyId: '', secretAccessKey: '' } }
      await makeApp(noKeys)
      const res = await ready()
      assert.equal(res.statusCode, 503)
      assert.deepEqual(res.json(), { ok: false, checks: { supabase: 'ok', s3: 'not_configured', anthropic: 'not_configured', ...OFF }, required: ['supabase', 's3', 'anthropic'] })
      await makeApp({ ...noKeys, required: ['supabase'] })
      assert.equal((await ready()).statusCode, 200)
      // Необязательная проверяется и видна, но не решает.
      anthropicDown = true
      try {
        await makeApp({ required: ['supabase', 's3'] })
        const partial = await ready()
        assert.equal(partial.statusCode, 200)
        assert.deepEqual(partial.json(), { ok: true, checks: { supabase: 'ok', s3: 'ok', anthropic: 'fail', ...OFF }, required: ['supabase', 's3'] })
      } finally {
        anthropicDown = false
      }
    })

    it('через nginx (X-Forwarded-For) — 404', async () => {
      assert.equal((await ready({ 'x-forwarded-for': '203.0.113.5' })).statusCode, 404)
    })
  })

  describe('ответы и запросы (рецензия, прочее)', () => {
    it('Cache-Control: no-store во всех ответах', async () => {
      for (const res of [
        await app.inject({ method: 'GET', url: '/api/health' }),
        await fn('s3-presign', U.emp, { action: 'download', s3_key: KEY_T1 }),
        await app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-one' }),
        await app.inject({ method: 'GET', url: '/api/nope' }),
      ]) assert.equal(res.headers['cache-control'], 'no-store')
    })

    it('тело до 2 МБ принимается (длинный пункт договора), больше — 413 JSON', async () => {
      const big = 'Пункт договора. '.repeat(50_000) // ≈ 1,5 МБ в UTF-8
      const ok = await fn('ai-assist', U.emp, { action: 'clause_suggest', our_text: big, counterparty_text: 'x' })
      assert.equal(ok.statusCode, 200, ok.body.slice(0, 200))
      const tooBig = await fn('ai-assist', U.emp, { action: 'clause_suggest', our_text: big + big, counterparty_text: 'x' })
      assert.equal(tooBig.statusCode, 413)
      assert.deepEqual(tooBig.json(), { error: 'Слишком большой запрос' })
    })

    it('без устаревших опций Fastify (FSTDEP)', async () => {
      const warnings = []
      const onWarning = (w) => warnings.push(w)
      process.on('warning', onWarning)
      try {
        await makeApp()
        await new Promise((r) => setImmediate(r))
      } finally {
        process.off('warning', onWarning)
      }
      assert.deepEqual(warnings.filter((w) => String(w.code || '').startsWith('FSTDEP')).map((w) => w.code), [])
    })
  })

  it('журнал: ни ключа из ?key=, ни токена, ни текста договора', async () => {
    await app.inject({ method: 'GET', url: '/api/rates/kp?key=rk-one&search=x' })
    await fn('ai-assist', U.emp, { action: 'clause_suggest', our_text: 'КОНФИДЕНЦИАЛЬНЫЙ ПУНКТ', counterparty_text: 'x' })
    await fn('s3-presign', U.emp, null, '{oops')
    const all = logs.join('')
    assert.ok(logs.length >= 3, 'по строке на запрос')
    for (const secret of ['rk-one', U.emp.token, 'КОНФИДЕНЦИАЛЬНЫЙ', 'anon-test-key', 'service-test-key']) {
      assert.ok(!all.includes(secret), `в журнале: ${secret}`)
    }
    assert.match(all, /"route":"\/api\/rates\/\*"/)
  })
})

describe('osp-api: настройки готовности (OSP_API_REQUIRE)', () => {
  let parseRequired, loadConfig
  before(async () => {
    ({ parseRequired, loadConfig } = await import(path.join(SERVER, 'src', 'config.js')))
  })

  it('по умолчанию и пустая строка — все три', () => {
    assert.deepEqual(parseRequired(undefined), ['supabase', 's3', 'anthropic'])
    assert.deepEqual(parseRequired(''), ['supabase', 's3', 'anthropic'])
    assert.deepEqual(loadConfig({}).required, ['supabase', 's3', 'anthropic'])
  })

  it('явный список — как задан, порядок и повторы не важны', () => {
    assert.deepEqual(parseRequired(' s3 , supabase,s3'), ['supabase', 's3'])
    assert.deepEqual(loadConfig({ OSP_API_REQUIRE: 'supabase' }).required, ['supabase'])
    // Своя база и проверка токена — только по явному требованию.
    assert.deepEqual(parseRequired('token,db,supabase'), ['supabase', 'db', 'token'])
  })

  it('опечатка или без supabase — служба не запускается', () => {
    assert.throws(() => parseRequired('supabase,anthropc'), /неизвестные зависимости anthropc/)
    assert.throws(() => parseRequired('s3,anthropic'), /supabase обязателен/)
    assert.throws(() => loadConfig({ OSP_API_REQUIRE: 'rates' }), /OSP_API_REQUIRE/)
  })
})
