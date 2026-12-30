// Внешний API «Контрагенты» — чтение (/api/counterparties/v1: список, карточка, отчёт Контур.Фокуса, проверка ключа) на настоящем
// приложении (buildApp) и настоящем PostgreSQL: таблица карточек с колонками этапа 2 и ключи API — из настоящих миграций Яндекса
// 20261111, 20270320, 20270327, 20270328, 20270330 и 20270331 (аудит базы заменён заглушкой записи: он не предмет этого теста).
// Данные вымышленные, ИНН и ОГРН — с верными контрольными цифрами. Проверяем обещанное (план этапа 2, §5):
//   • список: порядок «наименование, id», страницы по курсору при одинаковых наименованиях без пропусков и повторов; поиск по ИНН
//     (точный, нормализованный; неуникальный ИНН — список совпадений) и по части наименования (без учёта регистра, «%» и «_» —
//     обычные знаки); курсор от другого запроса — 400; неудалённые карточки; поля id, name, inn, kpp, status;
//   • карточка: плюс ogrn, fullName, legalAddress, actualAddress, website; удалённая и несуществующая — одинаково 404;
//   • отчёт: ready / empty / no-inn, форма FocusReport (дата отчёта без сдвига пояса при TZ America/Los_Angeles и Asia/Kamchatka,
//     время загрузки — ISO с поясом, имя, ИНН, КПП и ОГРН — из колонок карточки, лишнее из focus_data не выдаётся); source.kind (по умолчанию «registry»)
//     и расширенные сведения details (колонка focus_details, белый список; нет значения — null; базу без колонки читаем без неё, не 503);
//   • ключи: право на метод, семейство «Контрагенты» (ключи расценок, EstiMat и выгрузки заявок не открывают эти адреса, а ключ
//     «Контрагентов» не открывает расценки, в том числе health), отозванный, просроченный, удалённый, неизвестный, ключ в адресе,
//     вход пользователя вместо ключа; лимит запросов и одновременных запросов на ключ, неверных ключей; журнал вызовов с кодом права;
//   • отказы базы: недоступна — 503 OSP_UNAVAILABLE, нет колонок или таблицы — 503 OSP_SCHEMA_MISSING, служба не падает;
//   • только чтение: данные таблицы после обхода всех методов прежние, записей в карточки код не делает.
// Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { getFocusState, getVisibleChecks } from '../../src/components/counterparty/focus/focusModel.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const depsOk = ['pg', 'fastify'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skip = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)'

const BASE = '/api/counterparties/v1'
const DB_PASSWORD = 'counterparties-api-test-db-password'
const ACTOR = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
const UUID = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const MISSING = UUID(0xdead)

// Вымышленные ИНН и ОГРН с верными контрольными цифрами.
const inn10 = (base9) => {
  const w = [2, 4, 10, 3, 5, 9, 4, 6, 8]
  return `${base9}${([...base9].reduce((a, c, i) => a + Number(c) * w[i], 0) % 11) % 10}`
}
const inn12 = (base10) => {
  const w11 = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
  const n11 = ([...base10].reduce((a, c, i) => a + Number(c) * w11[i], 0) % 11) % 10
  const w12 = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
  const d11 = `${base10}${n11}`
  return `${d11}${([...d11].reduce((a, c, i) => a + Number(c) * w12[i], 0) % 11) % 10}`
}
const ogrn13 = (base12) => `${base12}${Number(BigInt(base12) % 11n) % 10}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)

const INN = {
  alpha: inn10('770000001'),
  beta: inn10('770000002'),   // у двух карточек сразу — «неуникальный ИНН»
  spaced: inn10('770000003'), // в карточке записан с обычным и неразрывным пробелом
  ready: inn10('770000004'),
  empty: inn10('770000005'),
  deleted: inn10('770000006'),
  person: inn12('7700000007'),
  odd: inn10('770000008'),
}
const REPORT = {
  company: {
    status: 'Действующая организация', registeredOn: '2015-03-02', liquidatedOn: null, okvedCode: '41.20',
    okvedName: 'Строительство жилых и нежилых зданий', smeCategory: 'Малое предприятие', staff: 120, authorizedCapital: '10000.00',
    otherInfo: 'Первая строка\nВторая строка',
  },
  checks: [{ text: 'Проверка пройдена', tone: 'positive' }, { text: 'Есть арбитражные дела', tone: 'warning' }],
  finance: { year: 2025, revenue: '125000000.40', netProfit: '-310000.00', balance: '98000000' },
  arbitration: { defendant: { count: 2, amount: '150000.00' }, plaintiff: { count: 0, amount: null } },
  enforcement: { count: 1, amount: '20000.00' },
  source: { fileName: 'выгрузка-тест.xlsx', sheet: 'Список организаций', row: 7, jobId: '0b0b0b0b-0000-4000-8000-00000000b0b0' },
}
const IMPORTED_AT = '2026-12-17 23:30:00+00'
// Расширенные сведения (контракт §3) с лишними ключами: наружу выходят только перечисленные поля.
const LEAK = 'не должно выйти из focus_details'
const DETAILS = {
  version: 1,
  reportDate: '2026-12-22',
  lists: ['Реестр субъектов МСП'],
  names: { foreign: null },
  registration: { authorityCode: '7700', taxAuthorityCode: '7701', taxRegisteredAt: '2021-03-29', hidden: LEAK },
  contacts: { address: 'г. Тестоград, ул. Вымышленная, д. 1', addressSince: '2022-05-10', phones: ['+7 (000) 000-00-01'], emails: [], sites: ['example.invalid'], fax: LEAK },
  heads: [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29', passport: LEAK }],
  founders: [{ name: 'Петров Пётр Петрович', inn: '500100732161', ogrn: null, sharePercent: 50, amountRub: 5000, since: '2021-03-29' }],
  finance: { years: [2025], rows: [{ form: 1, code: '1600', name: 'Баланс', values: { 2025: 123, 2019: 5 } }], hidden: LEAK },
  arbitration: { plaintiff: [{ date: '2026-01-15', number: 'А40-1/2026', category: 'Взыскание', amountRub: 1000, status: 'Рассмотрено', parties: [LEAK] }], defendant: [] },
  ekg: { grade: 'BB - Пример', status: 'Присвоен', score: 61, ecology: 20, staff: 11, state: 30 },
  warnings: ['Неизвестное поле пропущено'],
  truncated: { 'arbitration.plaintiff': 340 },
  jobId: LEAK,
}

// База — как в Яндексе под одной учёткой: всё принадлежит api_login. Таблица карточек — столбцы реестра, нужные API; поля этапа 2
// (ogrn, full_name, focus_*), индекс списка и таблица заданий — из настоящей миграции 20270330, колонка focus_details — из 20270405. Запись журнала аудита — заглушка.
const FOCUS_DETAILS_MIGRATION = read('migration', 'yandex', '20270405_counterparty_focus_details.sql')

const SETUP_SQL = `
create role api_login login password '${DB_PASSWORD}';
grant create, connect on database psdc_test to api_login;
grant create on schema public to api_login;
set role api_login;
${read('migration', 'target', 'compat', 'auth.sql')}
create schema osp_private;
create function osp_private.bypass() returns boolean language sql stable
  as $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' or coalesce(auth.role(), '') = 'service_role' $$;
create function osp_private.data_audit_write(p_table text, p_row uuid, p_op text, p_actor uuid, p_program text, p_changes jsonb)
  returns void language sql as $$ select $$;
create type counterparty_status as enum ('active', 'limited', 'blacklist');
create table public.counterparties (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  inn text,
  kpp text,
  legal_address text,
  actual_address text,
  website text,
  status counterparty_status default 'active',
  deleted_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index idx_counterparties_name on public.counterparties (name);
create index idx_counterparties_inn on public.counterparties (inn);
${read('migration', 'yandex', '20261111_api_keys.sql')}
${read('migration', 'yandex', '20270320_estimat_api_key_scope.sql')}
${read('migration', 'yandex', '20270327_api_keys_doc_review.sql')}
${read('migration', 'yandex', '20270328_api_keys_tenders.sql')}
${read('migration', 'yandex', '20270330_counterparty_focus.sql')}
${read('migration', 'yandex', '20270331_api_keys_counterparties.sql')}
-- Расширенные сведения отчёта: настоящая миграция 20270405 (колонка focus_details, CHECK формы, очистка триггером, скрытый столбец журнала).
${FOCUS_DETAILS_MIGRATION}
`

describe('внешний API «Контрагенты»: чтение на настоящей базе', { skip, timeout: 900000 }, () => {
  let pgdb
  let dbUrl
  let buildApp
  let defaultDeps
  let lib
  let app
  const apps = []
  let logs = []
  const K = {}
  const ids = {}

  const sql = (text) => pgdb.exec(`set role api_login;\n${text}`).trim()
  const internal = (text) => sql(`set application_name = 'osp:internal';\n${text}`).split('\n').filter(Boolean).at(-1) ?? ''
  const table = (text) => sql(`set application_name = 'osp:internal';\n${text}`).split('\n').filter(Boolean).map((l) => l.split('|'))

  function insertCard(n, { name, inn = null, kpp = null, ogrn = null, fullName = null, legal = null, actual = null, website = null, status = 'active',
    deleted = false, report = null, reportDate = null, importedAt = null, details = null }) {
    const id = UUID(n)
    internal(`insert into public.counterparties (id, name, inn, kpp, ogrn, full_name, legal_address, actual_address, website, status, deleted_at,
        focus_data, focus_report_date, focus_imported_at, focus_details)
      values (${lit(id)}, ${lit(name)}, ${lit(inn)}, ${lit(kpp)}, ${lit(ogrn)}, ${lit(fullName)}, ${lit(legal)}, ${lit(actual)}, ${lit(website)},
        ${lit(status)}, ${deleted ? 'now()' : 'null'}, ${report ? `${lit(JSON.stringify(report))}::jsonb` : 'null'}, ${lit(reportDate)}, ${lit(importedAt)},
        ${details ? `${lit(JSON.stringify(details))}::jsonb` : 'null'})`)
    return id
  }

  async function makeApp({ limits = {}, createDb = null } = {}) {
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: dbUrl, caFile: '', poolMax: 4, secondLockRole: '' }, userStatusTtlMs: 0,
        // Новый портал: своя база и шлюз (PostgREST здесь не нужен — адрес пустой, до него никто не доходит).
        dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login' },
        estimat: { live: false, inbound: false, timers: false },
      },
      deps: { ...defaultDeps, ...(createDb ? { createDb } : {}) },
      limits: { ...DEFAULT_LIMITS, ...limits },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    apps.push(instance)
    return instance
  }

  const get = (url, key = null, { target = app, headers = {}, remoteAddress } = {}) => target.inject({
    method: 'GET', url, headers: { ...(key ? { 'x-api-key': key.secret } : {}), ...headers }, ...(remoteAddress ? { remoteAddress } : {}),
  })
  const issue = (name, scopes) => app.apiKeys.issue({ actor: ACTOR, name, scopes })

  // Тело ошибки: { error, code }, по-русски, без кеширования.
  function assertError(res, status, code) {
    assert.equal(res.statusCode, status, res.body)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/, 'текст ошибки по-русски')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    return body
  }
  const ok = (res) => {
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    return res.json()
  }

  // Журнал вызовов ключа (запись идёт после ответа и отдельно): ждём нужное число строк.
  async function calls(key, n = null) {
    let rows = []
    for (let i = 0; i < 100; i++) {
      await Promise.all(apps.map((instance) => instance.apiKeys.idle()))
      rows = table(`select resource, status, coalesce(row_count::text, ''), coalesce(reason, ''), coalesce(ip, '')
        from osp_private.api_key_calls where key_id = '${key.key.id}' order by id`)
        .map(([resource, status, count, reason, ip]) => ({ resource, status: Number(status), rows: count === '' ? null : Number(count), reason, ip }))
      if (n === null || rows.length >= n) return rows
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(`в журнале вызовов не появились ожидаемые строки: ${rows.length} из ${n}: ${JSON.stringify(rows.map((r) => [r.status, r.reason]))}`)
  }

  // Строка журнала каждого запроса пишется после ответа, без ожидания и своей транзакцией, поэтому соседние строки могут поменяться местами.
  // Сверяется весь набор без учёта порядка: каждая ожидаемая строка на месте (столько раз, сколько ждём), лишних нет.
  const anyOrder = (rows) => rows.map((row) => JSON.stringify(row)).sort()

  // Дождаться записей журнала вызовов: psql в тестах работает синхронно и блокирует цикл событий, а запись журнала держит строку ключа.
  const settle = () => Promise.all(apps.map((instance) => instance.apiKeys.idle()))

  // Содержимое таблицы карточек: после обхода всех методов оно не должно измениться.
  const digest = () => table(`select count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.counterparties x`)[0].join('|')

  // Выдача списка до конца страницами по limit: [ids], число страниц.
  async function walk(query, limit, key = K.read) {
    const seen = []
    const onPage = []
    let cursor = null
    let pages = 0
    do {
      const q = new URLSearchParams({ ...query, limit: String(limit), ...(cursor ? { cursor } : {}) })
      const body = ok(await get(`${BASE}?${q}`, key))
      assert.deepEqual(Object.keys(body).sort(), ['items', 'nextCursor'])
      assert.ok(body.items.length <= limit)
      if (body.nextCursor) assert.equal(body.items.length, limit, 'неполная страница — только последняя')
      seen.push(...body.items)
      onPage.push(body.items.map((i) => i.id))
      cursor = body.nextCursor
      pages += 1
      assert.ok(pages < 100, 'курсор зациклился')
    } while (cursor)
    return { items: seen, pages, onPage }
  }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    lib = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP_SQL)
    dbUrl = `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`

    // Пять карточек с одним наименованием — страницы не должны терять и повторять их при любом размере страницы.
    for (let i = 1; i <= 5; i++) ids[`same${i}`] = insertCard(0x10 + i, { name: 'ООО «Одинаковое имя»', inn: inn10(`77100000${i}`), kpp: '770101001' })
    ids.alpha = insertCard(0x20, { name: 'ООО «Альфа-Строй»', inn: INN.alpha, kpp: '770201001', ogrn: ogrn13('102770000001'), fullName: 'Общество с ограниченной ответственностью «Альфа-Строй»',
      legal: 'г. Тестоград, ул. Вымышленная, д. 1', actual: 'г. Тестоград, ул. Придуманная, д. 2', website: 'https://alpha.example.invalid', status: 'limited' })
    ids.beta1 = insertCard(0x21, { name: 'ООО «Бета Монтаж»', inn: INN.beta, kpp: '770301001' })
    ids.beta2 = insertCard(0x22, { name: 'ООО «Бета Монтаж» филиал', inn: INN.beta, kpp: '770302002', status: 'blacklist' })
    ids.spaced = insertCard(0x23, { name: 'ООО «Пробелы в ИНН»', inn: `${INN.spaced.slice(0, 4)} ${INN.spaced.slice(4, 7)}\u00a0${INN.spaced.slice(7)}`, kpp: ' 7704 a1001\u00a0' })
    ids.empty = insertCard(0x24, { name: 'ООО «Отчёта нет»', inn: INN.empty, kpp: '770501001' })
    ids.noInn = insertCard(0x25, { name: 'ООО «Без ИНН»', inn: null })
    ids.blankInn = insertCard(0x26, { name: 'ООО «ИНН из пробелов»', inn: '   ' })
    ids.deleted = insertCard(0x27, { name: 'ООО «Удалённая»', inn: INN.deleted, deleted: true })
    ids.person = insertCard(0x28, { name: 'ИП Тестов Т. Т.', inn: INN.person })
    ids.special = insertCard(0x29, { name: 'ООО «Скидка 100% на _всё_»', inn: INN.odd })
    // Наименования длиннее 255 знаков (name — text): курсор обязан их переносить, страница может кончаться на таком наименовании.
    ids.long1 = insertCard(0x2a, { name: `ООО «Очень длинное наименование ${'Х'.repeat(330)}»`, inn: inn10('770000011') })
    ids.long2 = insertCard(0x2b, { name: `ООО «Очень длинное наименование ${'Х'.repeat(330)}Ы»`, inn: inn10('770000012') })
    ids.ready = insertCard(0x30, { name: 'ООО «Отчёт готов»', inn: INN.ready, kpp: '770601001', ogrn: ogrn13('102770000002'),
      report: REPORT, reportDate: '2026-12-17', importedAt: IMPORTED_AT })
    ids.broken = insertCard(0x31, { name: 'ООО «Отчёт повреждён»', inn: inn10('770000009'), kpp: null, ogrn: ogrn13('102770000003'),
      report: {
        company: { status: 5, registeredOn: 'вчера', staff: -5, authorizedCapital: 'много', okvedCode: ['41.20'] },
        checks: [{ text: 'Одна отметка', tone: 'странный тон' }, { tone: 'positive' }, 'строка', null],
        finance: { year: '2025', revenue: 1000, netProfit: '12.50' },
        arbitration: { defendant: { count: 1.5, amount: '-' } },
        enforcement: { count: 3, amount: '7' },
        source: { fileName: 7, sheet: null, row: 'пять', jobId: 'не должно выйти наружу', extra: 'и это тоже' },
      }, reportDate: '2026-12-18', importedAt: '2026-12-18 00:00:00+00' })
    // Детальная выгрузка: отчёт вида «company» и расширенные сведения со своей датой, среди них лишнее (не должно выйти наружу).
    ids.company = insertCard(0x32, { name: 'ООО «Карточка компании»', inn: inn10('770000013'), kpp: '770701001', ogrn: ogrn13('102770000004'),
      report: { ...REPORT, source: { ...REPORT.source, sheet: 'Сводка и история', kind: 'company', row: 1 } }, reportDate: '2026-12-22', importedAt: '2026-12-22 07:00:00+00',
      details: DETAILS })
    // Реестровая выгрузка новее детальной: отчёт — «registry» (ключа kind нет), расширенные сведения прежние, на свою дату.
    ids.mixed = insertCard(0x33, { name: 'ООО «Реестр поверх карточки»', inn: inn10('770000014'), kpp: null, ogrn: ogrn13('102770000005'),
      report: REPORT, reportDate: '2026-12-23', importedAt: '2026-12-23 07:00:00+00', details: DETAILS })
    // Ключи: «Контрагенты» (каждое право отдельно и все три), расценки, EstiMat и выгрузка заявок.
    // Основное приложение — без пределов: тесты бьют одним ключом и одного адреса десятки запросов; сами пределы — в своём тесте.
    app = await makeApp({ limits: { counterpartiesPerKey: { max: 1e6, windowMs: 60_000 }, authFailPerIp: { max: 1e6, windowMs: 60_000 } } })
    K.read = await issue('Чтение', ['counterparties_read'])
    K.focus = await issue('Отчёт', ['counterparties_focus_read'])
    K.import = await issue('Загрузка', ['counterparties_focus_import'])
    K.all = await issue('Всё', ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import'])
    K.rates = await issue('Расценки', ['kp', 'supply', 'larix'])
    K.estimat = await issue('EstiMat', ['estimat'])
    K.docs = await issue('Выгрузка заявок', ['doc_review'])
  })

  after(async () => {
    for (const instance of apps) await instance.close().catch(() => {})
    pgdb?.stop()
  })

  it('маршруты: четыре адреса, только GET, каждый объявлен ключом с причиной из утверждённого списка; сессии пользователей не принимаются', async () => {
    // Загрузка выгрузки (POST /imports, GET /imports/:jobId) — отдельный файл и тест (counterparties-imports.test.mjs); здесь — четыре адреса чтения.
    const mine = app.accessTable.filter((r) => r.url.startsWith('/api/counterparties/') && !r.url.startsWith('/api/counterparties/v1/imports'))
    assert.deepEqual(mine.map((r) => `${r.method} ${r.url} ${r.kind}`).sort(), [
      'GET /api/counterparties/v1 apiKey', 'GET /api/counterparties/v1/:id apiKey', 'GET /api/counterparties/v1/:id/focus apiKey', 'GET /api/counterparties/v1/me apiKey',
    ])
    assert.ok(mine.every((r) => r.require === null && /counterparties/.test(r.reason)))
    // Вход пользователя — не ключ: токен или cookie без X-API-Key — «ключ не передан».
    for (const url of [BASE, `${BASE}/me`, `${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) {
      const res = await get(url, null, { headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x', cookie: 'osp_session=synthetic' } })
      assertError(res, 401, 'OSP_API_KEY_MISSING')
    }
    // Остальные методы адресов не заведены и ничего не пишут.
    const before = digest()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const url of [BASE, `${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) {
        const res = await app.inject({ method, url, headers: { 'x-api-key': K.all.secret }, payload: method === 'DELETE' ? undefined : {} })
        assert.ok(res.statusCode >= 400 && res.statusCode < 500, `${method} ${url}: ${res.statusCode}`)
      }
    }
    assert.equal(digest(), before)
    // Код чтения не пишет в карточки: db.write в этих файлах нет.
    for (const file of ['routes/counterparties.js', 'lib/counterpartiesData.js']) {
      const code = fs.readFileSync(path.join(SERVER, 'src', file), 'utf8').replace(/\/\/.*$/gm, '')
      assert.doesNotMatch(code, /\.write\(|\binsert\s+into\b|\bupdate\s+public\b|\bdelete\s+from\b/i, file)
    }
  })

  it('список: страницы по курсору при одинаковых наименованиях — без пропусков и повторов, порядок «наименование, id», удалённых нет', async () => {
    const expected = table(`select id from public.counterparties where deleted_at is null order by name, id`).map(([id]) => id)
    assert.equal(expected.length, 20)
    for (const limit of [1, 2, 3, 5, 6, 100]) {
      const { items, pages } = await walk({}, limit)
      assert.deepEqual(items.map((i) => i.id), expected, `limit=${limit}`)
      assert.equal(pages, Math.ceil(expected.length / limit), `limit=${limit}: страниц`)
    }
    // Одинаковые наименования лежат в порядке id и делятся между страницами (по две карточки на странице: пять равных — на трёх страницах).
    const sameIds = [1, 2, 3, 4, 5].map((i) => ids[`same${i}`])
    const byTwo = await walk({}, 2)
    const pagesWithSame = byTwo.onPage.map((page, n) => (page.some((id) => sameIds.includes(id)) ? n : -1)).filter((n) => n >= 0)
    assert.ok(pagesWithSame.length >= 3, `равные наименования разошлись по страницам: ${pagesWithSame}`)
    assert.deepEqual(byTwo.items.filter((i) => i.name === 'ООО «Одинаковое имя»').map((i) => i.id), sameIds.slice().sort())
    // Поля списка — ровно пять; ИНН и КПП без пробелов, пустые — null; удалённой карточки нет.
    const all = (await walk({}, 100)).items
    for (const item of all) assert.deepEqual(Object.keys(item), ['id', 'name', 'inn', 'kpp', 'status'])
    assert.ok(!all.some((i) => i.id === ids.deleted))
    assert.deepEqual(all.find((i) => i.id === ids.spaced), { id: ids.spaced, name: 'ООО «Пробелы в ИНН»', inn: INN.spaced, kpp: '7704A1001', status: 'active' })
    assert.deepEqual(all.find((i) => i.id === ids.blankInn), { id: ids.blankInn, name: 'ООО «ИНН из пробелов»', inn: null, kpp: null, status: 'active' })
    assert.equal(all.find((i) => i.id === ids.alpha).status, 'limited')
    assert.equal(all.find((i) => i.id === ids.beta2).status, 'blacklist')
    // Размер страницы по умолчанию и предел.
    assert.equal(ok(await get(BASE, K.read)).items.length, 20)
    for (const limit of ['0', '101', '-1', '1.5', 'много', '', '1000']) assertError(await get(`${BASE}?limit=${limit}`, K.read), 400, 'OSP_BAD_REQUEST')
    assert.equal(ok(await get(`${BASE}?limit=100`, K.read)).items.length, 20)
  })

  it('поиск по ИНН: точный нормализованный, неуникальный ИНН — список совпадений; поиск по части наименования без учёта регистра; оба условия вместе', async () => {
    const byInn = async (value, key = K.read) => ok(await get(`${BASE}?inn=${encodeURIComponent(value)}`, key)).items.map((i) => i.id)
    assert.deepEqual(await byInn(INN.alpha), [ids.alpha])
    assert.deepEqual(await byInn(INN.beta), [ids.beta1, ids.beta2], 'неуникальный ИНН — обе карточки, порядок «наименование, id»')
    assert.deepEqual(await byInn(INN.person), [ids.person], '12 цифр')
    // В карточке ИНН записан с пробелами (в том числе неразрывным), в запросе — любой вид: находится и отдаётся без пробелов.
    assert.deepEqual(await byInn(INN.spaced), [ids.spaced])
    assert.deepEqual(await byInn(` ${INN.spaced.slice(0, 5)} ${INN.spaced.slice(5)}\u00a0`), [ids.spaced])
    assert.deepEqual(await byInn('0000000000'), [])
    assert.deepEqual(await byInn(INN.deleted), [], 'удалённая карточка не находится')
    // Не ИНН — 400, а не пустой список.
    for (const bad of ['', '123', '77000000012', '7700000001234', 'abcdefghij', '77000000a1', '1234567890123']) {
      assertError(await get(`${BASE}?inn=${encodeURIComponent(bad)}`, K.read), 400, 'OSP_BAD_REQUEST')
    }
    // Точное равенство, а не вхождение: другой ИНН (последняя цифра иная) ничего не находит, девять цифр — не ИНН (400).
    assert.deepEqual(await byInn(`${INN.alpha.slice(0, 9)}${(Number(INN.alpha[9]) + 1) % 10}`), [])
    assertError(await get(`${BASE}?inn=${INN.alpha.slice(0, 9)}`, K.read), 400, 'OSP_BAD_REQUEST')
    // Часть наименования.
    const byName = async (q, extra = '') => ok(await get(`${BASE}?q=${encodeURIComponent(q)}${extra}`, K.read)).items.map((i) => i.id)
    assert.deepEqual(await byName('альфа'), [ids.alpha], 'без учёта регистра')
    assert.deepEqual(await byName('АЛЬФА-СТРОЙ'), [ids.alpha])
    assert.deepEqual(await byName('Бета'), [ids.beta1, ids.beta2])
    assert.deepEqual(await byName('  филиал  '), [ids.beta2], 'пробелы по краям отбрасываются')
    assert.deepEqual(await byName('Одинаковое'), [1, 2, 3, 4, 5].map((i) => ids[`same${i}`]).sort())
    assert.deepEqual(await byName('нет такого'), [])
    // «%», «_» и «\» — обычные знаки, не подстановочные.
    assert.deepEqual(await byName('100%'), [ids.special])
    assert.deepEqual(await byName('%'), [ids.special])
    assert.deepEqual(await byName('_всё_'), [ids.special])
    assert.deepEqual(await byName('_'), [ids.special])
    assert.deepEqual(await byName('\\'), [])
    assert.deepEqual(await byName('альф_'), [], '«_» не заменяет букву')
    // Оба условия — «и».
    assert.deepEqual(await byName('Бета', `&inn=${INN.beta}`), [ids.beta1, ids.beta2])
    assert.deepEqual(await byName('Филиал', `&inn=${INN.beta}`), [ids.beta2])
    assert.deepEqual(await byName('Альфа', `&inn=${INN.beta}`), [])
    // Пустой и слишком длинный q, лишние и повторяющиеся параметры — 400.
    for (const bad of ['q=', 'q=%20%20', `q=${'я'.repeat(101)}`, 'q=а&q=б', 'inn=1&inn=2', 'foo=1', `key=${K.read.secret}`]) {
      assertError(await get(`${BASE}?${bad}`, K.read), 400, 'OSP_BAD_REQUEST')
    }
    // Страницы поиска доходят до конца.
    const pages = await walk({ q: 'Бета' }, 1)
    assert.deepEqual(pages.items.map((i) => i.id), [ids.beta1, ids.beta2])
    assert.equal(pages.pages, 2)
  })

  it('курсор привязан к параметрам поиска и порядку: чужой, повреждённый и слишком длинный — 400; размер страницы менять можно', async () => {
    const page = ok(await get(`${BASE}?q=${encodeURIComponent('Бета')}&limit=1`, K.read))
    assert.ok(page.nextCursor)
    const withCursor = (query) => get(`${BASE}?${query}&cursor=${page.nextCursor}`, K.read)
    // Тот же поиск — продолжение, в том числе с другим размером страницы.
    assert.deepEqual(ok(await withCursor(`q=${encodeURIComponent('Бета')}&limit=5`)).items.map((i) => i.id), [ids.beta2])
    assert.equal(ok(await withCursor(`q=${encodeURIComponent('  Бета ')}`)).items.length, 1, 'пробелы по краям q не меняют запрос')
    // Другие параметры — отказ.
    for (const query of [`q=${encodeURIComponent('Альфа')}`, `q=${encodeURIComponent('бета')}`, `q=${encodeURIComponent('Бета')}&inn=${INN.beta}`, 'limit=1', `inn=${INN.beta}`]) {
      const body = assertError(await withCursor(query), 400, 'OSP_BAD_CURSOR')
      assert.match(body.error, /Курсор не подходит/)
    }
    // Курсор без параметров не подходит поиску, а поиска — списку.
    const plain = ok(await get(`${BASE}?limit=1`, K.read))
    assertError(await get(`${BASE}?limit=1&cursor=${plain.nextCursor}&q=${encodeURIComponent('Бета')}`, K.read), 400, 'OSP_BAD_CURSOR')
    assertError(await get(`${BASE}?limit=1&cursor=${plain.nextCursor}&inn=${INN.alpha}`, K.read), 400, 'OSP_BAD_CURSOR')
    assert.equal(ok(await get(`${BASE}?limit=1&cursor=${plain.nextCursor}`, K.read)).items.length, 1)
    // Повреждённые курсоры.
    const body = JSON.parse(Buffer.from(plain.nextCursor, 'base64url').toString('utf8'))
    const forge = (patch) => Buffer.from(JSON.stringify({ ...body, ...patch }), 'utf8').toString('base64url')
    for (const bad of ['abc', 'AAAA', Buffer.from('не json').toString('base64url'), Buffer.from('[]').toString('base64url'), Buffer.from('{}').toString('base64url'),
      forge({ v: 2 }), forge({ f: '0'.repeat(16) }), forge({ i: 'не-uuid' }), forge({ n: 7 }), forge({ extra: 1 }),
      Buffer.from(JSON.stringify({ v: 1, f: body.f, n: body.n })).toString('base64url')]) {
      assertError(await get(`${BASE}?limit=1&cursor=${bad}`, K.read), 400, 'OSP_BAD_CURSOR')
    }
    // Длина курсора ограничена 16 КиБ (nginx по умолчанию пропускает строку запроса до 8 КиБ); длинное наименование — не повод для отказа.
    for (const bad of ['a'.repeat(16385), 'не+base64', 'a b', 'a=']) assertError(await get(`${BASE}?cursor=${encodeURIComponent(bad)}`, K.read), 400, 'OSP_BAD_REQUEST')
    // Наименование длиннее 255 знаков (name — text) в курсоре допустимо: страницы, кончающиеся на таком наименовании, продолжаются.
    const long = (await walk({ q: 'Очень длинное' }, 1)).items
    assert.deepEqual(long.map((i) => i.id), [ids.long1, ids.long2])
    assert.ok([...long[0].name].length > 300)
    assert.equal(ok(await get(`${BASE}?limit=1&cursor=${forge({ n: 'Я'.repeat(300), i: ids.long1 })}`, K.read)).items.length, 0, 'после любого наименования «Я…» строк нет')
    // Курсор подделать можно, но выдаёт он ту же таблицу: любой «после (name, id)» даёт только строки после него.
    const mid = forge({ n: 'ООО «Бета Монтаж»', i: ids.beta1 })
    const rest = ok(await get(`${BASE}?limit=100&cursor=${mid}`, K.read)).items.map((i) => i.name)
    assert.ok(rest.every((n) => n > 'ООО «Бета Монтаж»' || n === 'ООО «Бета Монтаж»'))
  })

  it('карточка: поля списка плюс ogrn, fullName, адреса и сайт; удалённая и несуществующая — одинаково 404; ID не UUID — 400', async () => {
    const card = ok(await get(`${BASE}/${ids.alpha}`, K.read))
    assert.deepEqual(card, {
      id: ids.alpha, name: 'ООО «Альфа-Строй»', inn: INN.alpha, kpp: '770201001', status: 'limited', ogrn: ogrn13('102770000001'),
      fullName: 'Общество с ограниченной ответственностью «Альфа-Строй»', legalAddress: 'г. Тестоград, ул. Вымышленная, д. 1',
      actualAddress: 'г. Тестоград, ул. Придуманная, д. 2', website: 'https://alpha.example.invalid',
    })
    // Пустое — null; пробелы (в том числе неразрывные) в ИНН и КПП убраны.
    assert.deepEqual(ok(await get(`${BASE}/${ids.spaced}`, K.read)), {
      id: ids.spaced, name: 'ООО «Пробелы в ИНН»', inn: INN.spaced, kpp: '7704A1001', status: 'active', ogrn: null, fullName: null,
      legalAddress: null, actualAddress: null, website: null,
    })
    // ID в верхнем регистре — та же карточка.
    assert.equal(ok(await get(`${BASE}/${ids.alpha.toUpperCase()}`, K.read)).id, ids.alpha)
    const gone = assertError(await get(`${BASE}/${ids.deleted}`, K.read), 404, 'OSP_NOT_FOUND')
    const missing = assertError(await get(`${BASE}/${MISSING}`, K.read), 404, 'OSP_NOT_FOUND')
    assert.deepEqual(gone, missing, 'удалённая и несуществующая — один ответ')
    for (const bad of ['не-uuid', '123', `${ids.alpha}x`, 'me2']) assertError(await get(`${BASE}/${bad}`, K.read), 400, 'OSP_BAD_REQUEST')
    assertError(await get(`${BASE}/${ids.alpha}?inn=1`, K.read), 400, 'OSP_BAD_REQUEST')
    // Права отчёта карточку не открывают.
    assertError(await get(`${BASE}/${ids.alpha}`, K.focus), 403, 'OSP_API_KEY_SCOPE')
  })

  it('отчёт: ready — форма FocusReport; empty и no-inn; удалённая и несуществующая — 404; лишнее из focus_data не выдаётся', async () => {
    const body = ok(await get(`${BASE}/${ids.ready}/focus`, K.focus))
    assert.deepEqual(Object.keys(body), ['id', 'state', 'report'])
    assert.deepEqual(body, {
      id: ids.ready,
      state: 'ready',
      report: {
        reportDate: '2026-12-17',
        refreshWarning: null,
        source: { fileName: 'выгрузка-тест.xlsx', sheet: 'Список организаций', row: 7, kind: 'registry', importedAt: '2026-12-17T23:30:00.000Z' },
        company: {
          name: 'ООО «Отчёт готов»', fullName: null, inn: INN.ready, kpp: '770601001', ogrn: ogrn13('102770000002'),
          status: 'Действующая организация', registeredOn: '2015-03-02', liquidatedOn: null, okvedCode: '41.20',
          okvedName: 'Строительство жилых и нежилых зданий', smeCategory: 'Малое предприятие', staff: 120, authorizedCapital: '10000.00',
          otherInfo: 'Первая строка\nВторая строка',
        },
        checks: [{ text: 'Проверка пройдена', tone: 'positive' }, { text: 'Есть арбитражные дела', tone: 'warning' }],
        finance: { year: 2025, revenue: '125000000.40', netProfit: '-310000.00', balance: '98000000' },
        arbitration: { defendant: { count: 2, amount: '150000.00' }, plaintiff: { count: 0, amount: null } },
        enforcement: { count: 1, amount: '20000.00' },
        details: null,
        keptFields: {},
      },
    })
    assert.ok(!JSON.stringify(body).includes(REPORT.source.jobId), 'идентификатор задания наружу не выходит')
    // Интерфейс принимает ответ: состояние и отметки вычисляются из него без правок (с этапа 3 состояние называет сервер — поле state).
    assert.equal(getFocusState({ status: body.state, report: body.report }), 'ready')
    assert.deepEqual(getVisibleChecks(body.report.checks).visible.map((c) => c.tone), ['warning', 'positive'])

    const empty = ok(await get(`${BASE}/${ids.empty}/focus`, K.focus))
    assert.deepEqual(empty, { id: ids.empty, state: 'empty', report: null })
    const noInn = ok(await get(`${BASE}/${ids.noInn}/focus`, K.focus))
    assert.deepEqual(noInn, { id: ids.noInn, state: 'no-inn', report: null })
    assert.deepEqual(ok(await get(`${BASE}/${ids.blankInn}/focus`, K.focus)), { id: ids.blankInn, state: 'no-inn', report: null }, 'ИНН из одних пробелов — нет ИНН')
    // Клиент берёт состояние из ответа сервера: «нет ИНН» и «отчёта ещё нет» им различаются, а не по снимку ИНН в карточке.
    assert.equal(getFocusState({ status: noInn.state, report: noInn.report }), 'no-inn')
    assert.equal(getFocusState({ status: empty.state, report: empty.report }), 'empty')
    assertError(await get(`${BASE}/${ids.deleted}/focus`, K.focus), 404, 'OSP_NOT_FOUND')
    assertError(await get(`${BASE}/${MISSING}/focus`, K.focus), 404, 'OSP_NOT_FOUND')
    assertError(await get(`${BASE}/не-uuid/focus`, K.focus), 400, 'OSP_BAD_REQUEST')
    // Карточка с отчётом, но без права «чтение» тоже читается отчётом: права независимы.
    assert.equal(ok(await get(`${BASE}/${ids.ready}/focus`, K.all)).state, 'ready')
    assertError(await get(`${BASE}/${ids.ready}/focus`, K.read), 403, 'OSP_API_KEY_SCOPE')

    // Повреждённый или неожиданный JSON не ломает ответ: значения неверного типа — null, лишние ключи отброшены.
    const broken = ok(await get(`${BASE}/${ids.broken}/focus`, K.focus)).report
    assert.equal(broken.reportDate, '2026-12-18')
    assert.deepEqual(broken.source, { fileName: '', sheet: '', row: null, kind: 'registry', importedAt: '2026-12-18T00:00:00.000Z' })
    assert.equal(broken.details, null)
    assert.deepEqual(broken.company, {
      name: 'ООО «Отчёт повреждён»', fullName: null, inn: inn10('770000009'), kpp: null, ogrn: ogrn13('102770000003'), status: null, registeredOn: null, liquidatedOn: null,
      okvedCode: null, okvedName: null, smeCategory: null, staff: null, authorizedCapital: null, otherInfo: null,
    })
    assert.deepEqual(broken.checks, [{ text: 'Одна отметка', tone: 'neutral' }])
    assert.deepEqual(broken.finance, { year: null, revenue: null, netProfit: '12.50', balance: null })
    assert.deepEqual(broken.arbitration, { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } })
    assert.deepEqual(broken.enforcement, { count: 3, amount: '7' })
    assert.ok(!JSON.stringify(broken).includes('не должно выйти наружу') && !JSON.stringify(broken).includes('и это тоже'))
  })

  it('расширенные сведения: детальный отчёт — kind «company» и details белым списком (лишних ключей нет), реестровый поверх детального — «registry» со своими сведениями', async () => {
    const body = ok(await get(`${BASE}/${ids.company}/focus`, K.focus))
    assert.equal(body.state, 'ready')
    assert.equal(body.report.reportDate, '2026-12-22')
    assert.equal(body.report.source.kind, 'company')
    assert.equal(body.report.source.sheet, 'Сводка и история')
    const d = body.report.details
    assert.equal(d.version, 1)
    assert.equal(d.reportDate, '2026-12-22')
    assert.equal(d.heads[0].name, 'Иванов Иван Иванович')
    assert.deepEqual(Object.keys(d.heads[0]), ['position', 'name', 'inn', 'ogrn', 'sharePercent', 'amountRub', 'since', 'firstRecordAt', 'group', 'note'])
    assert.deepEqual(d.finance, { years: [2025], rows: [{ form: 1, code: '1600', name: 'Баланс', group: null, values: { 2025: 123 }, startValues: {} }], notes: [] }, 'значения — только по перечисленным годам')
    assert.deepEqual(d.arbitration.plaintiff, [{
      date: '2026-01-15', number: 'А40-1/2026', category: 'Взыскание', amountRub: 1000, status: 'Рассмотрено',
      plaintiffs: [], defendants: [], thirdParties: [], interestedParties: [], instances: null, annotation: null, note: null,
    }])
    assert.deepEqual([d.registryDate, d.sources.heads, d.sources.finance], [null, 'company', 'company'])
    assert.deepEqual(d.arbitration.defendant, [])
    assert.deepEqual(d.truncated, { 'arbitration.plaintiff': 340 })
    assert.deepEqual(d.names, { short: null, foreign: null })
    assert.ok(!JSON.stringify(body).includes(LEAK), 'лишних ключей focus_details нет в ответе')
    assert.ok(!('jobId' in d) && !('hidden' in d.registration) && !('fax' in d.contacts))

    // Реестровый отчёт новее: источник — реестр, а расширенные сведения прежние и несут свою дату.
    const mixed = ok(await get(`${BASE}/${ids.mixed}/focus`, K.focus)).report
    assert.equal(mixed.reportDate, '2026-12-23')
    assert.equal(mixed.source.kind, 'registry')
    assert.equal(mixed.details.reportDate, '2026-12-22')

    // Читает тот же ключ counterparties_focus_read, что и отчёт: отдельного права на сведения нет.
    assertError(await get(`${BASE}/${ids.company}/focus`, K.read), 403, 'OSP_API_KEY_SCOPE')
    assert.equal(ok(await get(`${BASE}/${ids.company}/focus`, K.all)).report.details.reportDate, '2026-12-22')
  })

  it('образ раньше migrate: нет колонки focus_details — отчёт читается без неё (details: null), а не 503; без самой схемы — 503 как прежде', async () => {
    await settle()
    try {
      internal('alter table public.counterparties drop column focus_details')
      const body = ok(await get(`${BASE}/${ids.company}/focus`, K.focus))
      assert.equal(body.state, 'ready')
      assert.equal(body.report.source.kind, 'company')
      assert.equal(body.report.details, null)
      assert.equal(body.report.reportDate, '2026-12-22')
      assert.equal(ok(await get(`${BASE}/${ids.empty}/focus`, K.focus)).state, 'empty')
    } finally {
      internal(FOCUS_DETAILS_MIGRATION) // миграция идемпотентна: возвращает колонку вместе с CHECK формы и триггерами (drop column снёс ограничение)
      internal(`update public.counterparties set focus_details = ${lit(JSON.stringify(DETAILS))}::jsonb where id in ('${ids.company}', '${ids.mixed}')`)
    }
    assert.equal(ok(await get(`${BASE}/${ids.company}/focus`, K.focus)).report.details.version, 1, 'после migrate сведения снова выдаются')
  })

  it('даты отчёта не зависят от часового пояса службы: America/Los_Angeles и Asia/Kamchatka — тот же календарный день и то же время загрузки', async () => {
    const original = process.env.TZ
    const answers = []
    try {
      for (const zone of ['America/Los_Angeles', 'Asia/Kamchatka', 'UTC']) {
        process.env.TZ = zone
        // Пояс процесса действительно сменился (смещение в декабре: Лос-Анджелес UTC−8, Камчатка UTC+12).
        assert.equal(new Date('2026-12-17T12:00:00Z').getTimezoneOffset(), { 'America/Los_Angeles': 480, 'Asia/Kamchatka': -720, UTC: 0 }[zone], `TZ=${zone} применён`)
        const report = ok(await get(`${BASE}/${ids.ready}/focus`, K.focus)).report
        answers.push([zone, report.reportDate, report.source.importedAt])
      }
    } finally {
      if (original === undefined) delete process.env.TZ
      else process.env.TZ = original
    }
    for (const [zone, reportDate, importedAt] of answers) {
      assert.equal(reportDate, '2026-12-17', zone)
      assert.equal(importedAt, '2026-12-17T23:30:00.000Z', zone)
    }
  })

  it('проверка ключа /me: любое право семейства — название, префикс, срок и права ключа; без параметров', async () => {
    const me = ok(await get(`${BASE}/me`, K.import))
    assert.deepEqual(me, {
      key: { id: K.import.key.id, name: 'Загрузка', prefix: K.import.secret.slice(0, 12), expiresOn: null },
      resources: ['counterparties_focus_import'],
    })
    assert.deepEqual(ok(await get(`${BASE}/me`, K.all)).resources, ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import'])
    assert.deepEqual(ok(await get(`${BASE}/me`, K.read)).resources, ['counterparties_read'])
    assert.ok(!JSON.stringify(me).includes(K.import.secret.slice(12)), 'ключа в ответе нет')
    const dated = await issue('Со сроком', ['counterparties_read'])
    await settle()
    internal(`update osp_private.api_keys set expires_on = ((now() at time zone 'Europe/Moscow')::date + 30) where id = '${dated.key.id}'`)
    const expiresOn = ok(await get(`${BASE}/me`, dated)).key.expiresOn
    assert.match(expiresOn, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(internal(`select (expires_on::text = '${expiresOn}')::text from osp_private.api_keys where id = '${dated.key.id}'`), 'true')
    assertError(await get(`${BASE}/me?x=1`, K.all), 400, 'OSP_BAD_REQUEST')
    // Ключ другого семейства не проходит даже проверку.
    for (const key of [K.rates, K.estimat, K.docs]) assertError(await get(`${BASE}/me`, key), 403, 'OSP_API_KEY_SCOPE')
  })

  it('права и семейства в обе стороны: право на метод; ключи расценок, EstiMat и выгрузки заявок — 403 на всех адресах; ключ «Контрагентов» не открывает расценки, даже health', async () => {
    const urls = {
      list: BASE, card: `${BASE}/${ids.alpha}`, focus: `${BASE}/${ids.ready}/focus`, me: `${BASE}/me`,
    }
    const expected = {
      read: { list: 200, card: 200, focus: 403, me: 200 },
      focus: { list: 403, card: 403, focus: 200, me: 200 },
      import: { list: 403, card: 403, focus: 403, me: 200 },
      all: { list: 200, card: 200, focus: 200, me: 200 },
      rates: { list: 403, card: 403, focus: 403, me: 403 },
      estimat: { list: 403, card: 403, focus: 403, me: 403 },
      docs: { list: 403, card: 403, focus: 403, me: 403 },
    }
    for (const [name, row] of Object.entries(expected)) {
      for (const [route, status] of Object.entries(row)) {
        const res = await get(urls[route], K[name])
        assert.equal(res.statusCode, status, `${name} → ${route}: ${res.body}`)
        if (status === 403) {
          const body = assertError(res, 403, 'OSP_API_KEY_SCOPE')
          // Чужое семейство и недостающее право различаются текстом.
          if (['rates', 'estimat', 'docs'].includes(name)) assert.match(body.error, /нужен отдельный ключ с правами «Контрагентов»/)
          else assert.match(body.error, /не хватает права/)
        }
      }
    }
    // Журнал: отказ записан с причиной и ключом (само семейство видно по ключу).
    const deniedRates = await calls(K.rates, 4)
    assert.ok(deniedRates.every((c) => c.status === 403 && c.reason === 'forbidden_resource'))
    // Обратное направление: ключ «Контрагентов» не открывает расценки (включая health), EstiMat и выгрузку заявок.
    for (const url of ['/api/rates/health', '/api/rates', '/api/rates/kp', '/api/rates/supply', '/api/rates/larix']) {
      const res = await app.inject({ method: 'GET', url, headers: { 'x-api-key': K.all.secret } })
      assert.equal(res.statusCode, 403, url)
      assert.equal(res.json().code, 'OSP_API_KEY_SCOPE', url)
      assert.match(res.json().error, /«Контрагентов»/)
    }
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/rates/health', headers: { 'x-api-key': K.rates.secret } })).json(), { ok: true, resources: ['kp', 'supply', 'larix'] })
    assert.equal((await app.inject({ method: 'GET', url: '/api/integration/v1/tenders', headers: { 'x-api-key': K.all.secret } })).statusCode >= 400, true)
    assert.equal((await app.apiKeys.resolveDocReview(K.all.secret)).reason, 'forbidden_resource')
    assert.equal((await app.apiKeys.resolveEstimat(K.all.secret)).reason, 'forbidden_resource')
  })

  it('ключ: нет, в адресе, неизвестный, отозван, срок истёк, удалён; последний день срока — по Москве; ключ из заголовка — не из адреса', async () => {
    assertError(await get(BASE), 401, 'OSP_API_KEY_MISSING')
    assertError(await get(`${BASE}?key=${K.all.secret}`), 401, 'OSP_API_KEY_MISSING')
    assertError(await get(`${BASE}/me`, null, { headers: { authorization: `Bearer ${K.all.secret}` } }), 401, 'OSP_API_KEY_MISSING')
    assertError(await get(BASE, null, { headers: { 'x-api-key': '   ' } }), 401, 'OSP_API_KEY_MISSING')
    assertError(await get(BASE, null, { headers: { 'x-api-key': `${K.all.secret}x` } }), 401, 'OSP_API_KEY_INVALID')

    const key = await issue('Для проверки состояний', ['counterparties_read', 'counterparties_focus_read'])
    ok(await get(BASE, key))
    await settle()
    // Срок: вчера по Москве — истёк, сегодня — ещё действует.
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date - 1 where id = '${key.key.id}'`)
    assert.match(assertError(await get(BASE, key), 401, 'OSP_API_KEY_EXPIRED').error, /Срок действия/)
    await settle()
    internal(`update osp_private.api_keys set expires_on = (now() at time zone 'Europe/Moscow')::date where id = '${key.key.id}'`)
    ok(await get(BASE, key))
    await settle()
    internal(`update osp_private.api_keys set expires_on = null where id = '${key.key.id}'`)
    // Отзыв — со следующего запроса, на всех методах.
    await app.apiKeys.revoke(key.key.id, ACTOR, 'Проверка')
    for (const url of [BASE, `${BASE}/me`, `${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) {
      assert.match(assertError(await get(url, key), 401, 'OSP_API_KEY_REVOKED').error, /отозван/)
    }
    // Удалённый из списка — отозван, а не неизвестен.
    await app.apiKeys.remove(key.key.id, ACTOR)
    assertError(await get(BASE, key), 401, 'OSP_API_KEY_REVOKED')
    // Журнал: отказы записаны с причиной, успешные вызовы — без.
    const journal = await calls(key, 8)
    assert.deepEqual(anyOrder(journal.map((c) => [c.status, c.reason])), anyOrder([
      [200, ''], [401, 'expired'], [200, ''], [401, 'revoked'], [401, 'revoked'], [401, 'revoked'], [401, 'revoked'], [401, 'revoked'],
    ]))
  })

  it('журнал вызовов: ресурс — код права метода, у проверки ключа — counterparties_me; строки, причина, адрес; ключа в журнале и в журнале службы нет', async () => {
    const key = await issue('Журнал', ['counterparties_read', 'counterparties_focus_read'])
    ok(await get(`${BASE}?limit=4`, key))
    ok(await get(`${BASE}/${ids.alpha}`, key))
    ok(await get(`${BASE}/${ids.ready}/focus`, key))
    ok(await get(`${BASE}/${ids.empty}/focus`, key))
    ok(await get(`${BASE}/me`, key))
    assertError(await get(`${BASE}/${MISSING}`, key), 404, 'OSP_NOT_FOUND')
    assertError(await get(`${BASE}/${ids.alpha}?x=1`, key), 400, 'OSP_BAD_REQUEST')
    assertError(await get(`${BASE}?limit=0`, key), 400, 'OSP_BAD_REQUEST')
    const seen = await calls(key, 8)
    assert.deepEqual(anyOrder(seen.map((c) => [c.resource, c.status, c.rows, c.reason])), anyOrder([
      ['counterparties_read', 200, 4, ''],
      ['counterparties_read', 200, 1, ''],
      ['counterparties_focus_read', 200, 1, ''],
      ['counterparties_focus_read', 200, 0, ''],
      ['counterparties_me', 200, 1, ''],
      ['counterparties_read', 404, 0, 'not_found'],
      ['counterparties_read', 400, null, 'bad_param'],
      ['counterparties_read', 400, null, 'bad_param'],
    ]))
    assert.ok(seen.every((c) => c.resource.startsWith('counterparties') && c.ip))
    assert.ok(!logs.join('\n').includes(key.secret.slice(12)), 'ключа нет в журнале службы')
    assert.ok(!logs.join('\n').includes(K.all.secret.slice(12)))
    // Журнал показывается администратору в «Доступе к API»: подписи ресурсов есть у каждого кода права.
    const labels = Object.fromEntries(lib.API_RESOURCES.map((r) => [r.code, r.label]))
    for (const c of seen.filter((s) => s.resource !== 'counterparties_me')) assert.ok(labels[c.resource], c.resource)
  })

  it('пределы: запросы на ключ — 429 с Retry-After (другой ключ не затронут), неверные ключи с одного адреса — 429 без обращения к базе', async () => {
    const limited = await makeApp({ limits: { counterpartiesPerKey: { max: 3, windowMs: 60_000 }, authFailPerIp: { max: 2, windowMs: 60_000 } } })
    const a = await limited.apiKeys.issue({ actor: ACTOR, name: 'Предел А', scopes: ['counterparties_read'] })
    const b = await limited.apiKeys.issue({ actor: ACTOR, name: 'Предел Б', scopes: ['counterparties_read'] })
    for (let i = 0; i < 3; i++) assert.equal((await get(`${BASE}?limit=1`, a, { target: limited })).statusCode, 200)
    const over = await get(`${BASE}?limit=1`, a, { target: limited })
    assertError(over, 429, 'OSP_RATE_LIMIT')
    assert.equal(over.headers['retry-after'], '60')
    assert.equal((await get(`${BASE}?limit=1`, b, { target: limited })).statusCode, 200, 'предел — на ключ')
    const journal = await calls(a, 4)
    assert.deepEqual(anyOrder(journal.map((c) => [c.status, c.reason])), anyOrder([[200, ''], [200, ''], [200, ''], [429, 'rate_limit']]))
    // Неверный ключ тратит предел адреса; третья попытка с этого адреса — 429 даже с верным ключом.
    for (let i = 0; i < 2; i++) assertError(await get(BASE, null, { target: limited, headers: { 'x-api-key': 'osp_неверный' }, remoteAddress: '203.0.113.9' }), 401, 'OSP_API_KEY_INVALID')
    const blocked = await get(BASE, b, { target: limited, remoteAddress: '203.0.113.9' })
    assertError(blocked, 429, 'OSP_RATE_LIMIT')
    assert.equal(blocked.headers['retry-after'], '60')
    assert.equal((await get(BASE, b, { target: limited, remoteAddress: '203.0.113.10' })).statusCode, 200, 'другой адрес не затронут')
  })

  it('предел одновременных запросов на ключ: третий — 429 busy с Retry-After, места освобождаются после ответа', async () => {
    const lookup = { id: UUID(0x901), name: 'Ключ параллельных запросов', key_prefix: 'osp_Fake5678', expires_on: null, scopes: ['counterparties_read'],
      source: 'portal', revoked: false, expired: false }
    let started = 0
    let release = () => {}
    const gate = new Promise((resolve) => { release = resolve })
    const fakeDb = () => ({
      read: async (_who, fn) => fn({ query: async (text) => {
        if (/osp_private\.api_keys/.test(text)) return { rows: [lookup] }
        started += 1
        await gate
        return { rows: [] }
      } }),
      write: async () => { throw Object.assign(new Error('Нет схемы'), { code: '42P01' }) },
      close: async () => {}, recovery: () => null, stats: () => ({}),
    })
    const busy = await makeApp({ createDb: fakeDb })
    const logged = []
    busy.apiKeys.logCall = (entry) => logged.push(entry)
    const key = { secret: 'osp_fake-key-for-busy-limit' }
    const requests = [1, 2, 3].map(() => get(`${BASE}?limit=1`, key, { target: busy }))
    // Два запроса заняли места и ждут базу; третий отвечен сразу.
    for (let i = 0; i < 200 && started < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(started, 2, 'в базе ждут два запроса')
    release()
    const answers = await Promise.all(requests)
    assert.deepEqual(answers.map((r) => r.statusCode).sort(), [200, 200, 429])
    const refused = answers.find((r) => r.statusCode === 429)
    assertError(refused, 429, 'OSP_RATE_LIMIT')
    assert.match(refused.json().error, /ещё выполняются/)
    assert.equal(refused.headers['retry-after'], '5')
    // Места освобождены: следующие запросы проходят (по два одновременно).
    const next = await Promise.all([1, 2].map(() => get(`${BASE}?limit=1`, key, { target: busy })))
    assert.deepEqual(next.map((r) => r.statusCode), [200, 200])
    // Отказ записывается в журнал вызовов ключа причиной busy (запись журнала подменена: у этого ключа настоящей базы нет).
    assert.deepEqual(logged.filter((e) => e.status === 429).map((e) => [e.resource, e.reason]), [['counterparties_read', 'busy']])
    assert.equal(logged.filter((e) => e.status === 200).length, 4)
  })

  it('место одновременных запросов не теряется при обрыве клиента — ни во время проверки ключа, ни во время чтения данных (настоящий сервер)', async () => {
    const lookup = { id: UUID(0x902), name: 'Ключ с обрывами', key_prefix: 'osp_Fake9012', expires_on: null, scopes: ['counterparties_read'],
      source: 'portal', revoked: false, expired: false }
    let keyDelay = 300
    let dataGate = null
    const fakeDb = () => ({
      read: async (_who, fn) => fn({ query: async (text) => {
        if (/osp_private\.api_keys/.test(text)) {
          await sleep(keyDelay)
          return { rows: [lookup] }
        }
        if (dataGate) await dataGate
        return { rows: [] }
      } }),
      write: async () => { throw Object.assign(new Error('Нет схемы'), { code: '42P01' }) },
      close: async () => {}, recovery: () => null, stats: () => ({}),
    })
    const live = await makeApp({ createDb: fakeDb })
    await live.listen({ port: 0, host: '127.0.0.1' })
    const { port } = live.server.address()
    const headers = { 'x-api-key': 'osp_fake-key-with-aborts' }
    const fetchList = () => fetch(`http://127.0.0.1:${port}${BASE}?limit=1`, { headers })
    // Клиент уходит через ms после отправки запроса: сокет закрыт, «close» ответа уже был, когда обработчик получит управление.
    const abortAfter = (ms) => new Promise((resolve) => {
      const req = http.request({ port, host: '127.0.0.1', path: `${BASE}?limit=1`, headers })
      req.on('error', () => {})
      req.end()
      setTimeout(() => { req.destroy(); resolve() }, ms)
    })
    // 1. Два обрыва за время проверки ключа (мест у ключа — два): после них запросы идут как обычно.
    await abortAfter(50)
    await abortAfter(50)
    await sleep(700)
    keyDelay = 0
    const parallel = await Promise.all([fetchList(), fetchList()])
    assert.deepEqual(parallel.map((r) => r.status), [200, 200], 'два обрыва во время проверки ключа место не заняли')
    for (const r of parallel) await r.text()
    // 2. Четыре обрыва подряд, по два одновременно: мест нет в утечке и через несколько кругов.
    keyDelay = 200
    for (let i = 0; i < 4; i++) await Promise.all([abortAfter(30), abortAfter(30)])
    await sleep(600)
    keyDelay = 0
    assert.equal((await fetchList()).status, 200)
    // 3. Обрыв во время чтения данных (место занято, ответа ещё нет): освобождается по закрытию соединения.
    let open
    dataGate = new Promise((resolve) => { open = resolve })
    await Promise.all([abortAfter(150), abortAfter(150)])
    open()
    dataGate = null
    await sleep(100)
    const after = await Promise.all([fetchList(), fetchList()])
    assert.deepEqual(after.map((r) => r.status), [200, 200], 'обрыв во время чтения данных место не оставил занятым')
    for (const r of after) await r.text()
    // 4. Запросы по одному соединению (keep-alive), подряд, — тоже без потерь.
    for (let i = 0; i < 6; i++) {
      const r = await fetchList()
      assert.equal(r.status, 200, `подряд ${i}`)
      await r.text()
    }
  })

  it('отказ «не хватает права» у подлинного ключа считается в пределе самого ключа, а не в общем пределе неверных ключей адреса', async () => {
    const limited = await makeApp({ limits: { counterpartiesPerKey: { max: 4, windowMs: 60_000 }, authFailPerIp: { max: 2, windowMs: 60_000 } } })
    const key = await limited.apiKeys.issue({ actor: ACTOR, name: 'Только чтение', scopes: ['counterparties_read'] })
    const ip = '203.0.113.50'
    // Три отказа по праву с одного адреса: общий предел неверных ключей (2) они не тратят — иначе третий стал бы 429 «неверный ключ».
    for (let i = 0; i < 3; i++) {
      const res = await get(`${BASE}/${ids.ready}/focus`, key, { target: limited, remoteAddress: ip })
      assertError(res, 403, 'OSP_API_KEY_SCOPE')
    }
    // Адрес не заблокирован: неверные ключи проходят до своего предела (2), и только они его тратят.
    assertError(await get(BASE, null, { target: limited, remoteAddress: ip, headers: { 'x-api-key': 'osp_неверный-1' } }), 401, 'OSP_API_KEY_INVALID')
    assertError(await get(BASE, null, { target: limited, remoteAddress: ip, headers: { 'x-api-key': 'osp_неверный-2' } }), 401, 'OSP_API_KEY_INVALID')
    assertError(await get(BASE, null, { target: limited, remoteAddress: ip, headers: { 'x-api-key': 'osp_неверный-3' } }), 429, 'OSP_RATE_LIMIT')
    // С другого адреса: у ключа осталось одно место в окне (три отказа по праву уже посчитаны), затем отказы по праву тоже упираются в предел ключа.
    const other = '203.0.113.51'
    assert.equal((await get(`${BASE}?limit=1`, key, { target: limited, remoteAddress: other })).statusCode, 200)
    const over = await get(`${BASE}/${ids.ready}/focus`, key, { target: limited, remoteAddress: other })
    assertError(over, 429, 'OSP_RATE_LIMIT')
    assert.equal(over.headers['retry-after'], '60')
    const journal = await calls(key)
    assert.deepEqual(anyOrder(journal.map((c) => [c.resource, c.status, c.reason])), anyOrder([
      ['counterparties_focus_read', 403, 'forbidden_resource'], ['counterparties_focus_read', 403, 'forbidden_resource'], ['counterparties_focus_read', 403, 'forbidden_resource'],
      ['counterparties_read', 200, ''], ['counterparties_focus_read', 429, 'rate_limit'],
    ]))
    // Ключ другого семейства по-прежнему тратит предел неверных ключей адреса (он не «подлинный» для этого API).
    const blockedIp = '203.0.113.52'
    for (let i = 0; i < 2; i++) assertError(await get(BASE, K.rates, { target: limited, remoteAddress: blockedIp }), 403, 'OSP_API_KEY_SCOPE')
    assertError(await get(BASE, K.rates, { target: limited, remoteAddress: blockedIp }), 429, 'OSP_RATE_LIMIT')
  })

  it('дата и время отчёта не зависят от DateStyle сеанса базы (SQL, DMY; German, DMY; Postgres, MDY), срок ключа в /me — тоже', async () => {
    const styles = ['SQL, DMY', 'German, DMY', 'Postgres, MDY']
    try {
      for (const style of styles) {
        // Новое приложение — новый пул: соединения получают DateStyle роли при подключении.
        pgdb.exec(`alter role api_login set datestyle = '${style}'`)
        await settle()
        const styled = await makeApp({ limits: { counterpartiesPerKey: { max: 1e6, windowMs: 60_000 } } })
        const key = await styled.apiKeys.issue({ actor: ACTOR, name: `DateStyle ${style}`, scopes: ['counterparties_focus_read'], expiresOn: '2031-02-03' })
        const report = ok(await get(`${BASE}/${ids.ready}/focus`, key, { target: styled })).report
        assert.equal(report.reportDate, '2026-12-17', style)
        assert.equal(report.source.importedAt, '2026-12-17T23:30:00.000Z', style)
        assert.equal(ok(await get(`${BASE}/me`, key, { target: styled })).key.expiresOn, '2031-02-03', style)
        // Вкладка «Доступ к API»: ответ выпуска, список и ответ правки показывают срок ключа в ISO при любом DateStyle.
        assert.equal(key.key.expiresOn, '2031-02-03', `выпуск: ${style}`)
        assert.equal((await styled.apiKeys.list()).find((k) => k.id === key.key.id).expiresOn, '2031-02-03', `список: ${style}`)
        assert.equal((await styled.apiKeys.update(key.key.id, { note: 'правка' }, ACTOR)).expiresOn, '2031-02-03', `правка: ${style}`)
        assert.equal((await styled.apiKeys.resolveCounterparties(key.secret, null)).key.expiresOn, '2031-02-03', `проверка: ${style}`)
      }
      // Контроль: при таком стиле «date::text» действительно не ISO — тест различает (прежний код падал на нём с «17/12/2026»).
      const raw = pgdb.exec("set datestyle = 'SQL, DMY'; select (date '2026-12-17')::text").trim().split('\n').at(-1)
      assert.notEqual(raw, '2026-12-17', `контроль DateStyle: ${raw}`)
    } finally {
      pgdb.exec('alter role api_login reset datestyle')
    }
  })

  it('до миграций: без ключей «Контрагентов» запрос — 401 OSP_API_KEY_INVALID; без таблицы ключей — 503 OSP_UNAVAILABLE', async () => {
    // Ключ, которого нет в базе (миграция 20270331 не применена — выпустить ключ нельзя вовсе, это проверяет api-keys.test.mjs).
    assertError(await get(BASE, { secret: 'osp_ключа-нет-в-базе' }), 401, 'OSP_API_KEY_INVALID')
    await settle()
    try {
      internal('alter table osp_private.api_keys rename to api_keys_moved')
      const res = await get(BASE, K.all)
      assertError(res, 503, 'OSP_UNAVAILABLE')
      assert.equal(res.headers['retry-after'], '60')
      assertError(await get(`${BASE}/me`, K.all), 503, 'OSP_UNAVAILABLE')
    } finally {
      internal(`do $$ begin if to_regclass('osp_private.api_keys') is null then alter table osp_private.api_keys_moved rename to api_keys; end if; end $$`)
    }
    assert.equal((await get(BASE, K.all)).statusCode, 200)
  })

  it('отказ базы: нет подключения — 503 OSP_UNAVAILABLE с Retry-After (и при проверке ключа, и при чтении), служба не падает', async () => {
    const lookup = { id: UUID(0x900), name: 'Ключ без базы', key_prefix: 'osp_Fake1234', expires_on: null, scopes: ['counterparties_read', 'counterparties_focus_read'],
      source: 'portal', revoked: false, expired: false }
    const refuse = (code) => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code })
    const fakeDb = (failOn) => () => ({
      read: async (_who, fn) => fn({ query: async (text) => {
        if (/osp_private\.api_keys/.test(text)) {
          if (failOn === 'keys') throw refuse('ECONNREFUSED')
          return { rows: [lookup] }
        }
        throw refuse(failOn === 'timeout' ? '57014' : failOn === 'data' ? 'ECONNREFUSED' : '08006')
      } }),
      write: async () => { throw Object.assign(new Error('Нет схемы'), { code: '42P01' }) },
      close: async () => {}, recovery: () => null, stats: () => ({}),
    })
    for (const failOn of ['keys', 'data', 'connection']) {
      const down = await makeApp({ createDb: fakeDb(failOn) })
      const fakeKey = { secret: 'osp_fake-key-for-down-database' }
      for (const url of [BASE, `${BASE}/me`, `${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) {
        const res = await get(url, fakeKey, { target: down })
        if (failOn !== 'keys' && url === `${BASE}/me`) { assert.equal(res.statusCode, 200, `${failOn} ${url}`); continue }
        assertError(res, 503, 'OSP_UNAVAILABLE')
        assert.equal(res.headers['retry-after'], '60', `${failOn} ${url}`)
      }
      assert.equal((await down.inject({ method: 'GET', url: '/api/health' })).statusCode, 200, 'служба жива')
    }
    // Временные отказы базы (срок запроса, блокировка при migrate) — тоже «повторите позже», а не 500.
    const slow = await makeApp({ createDb: fakeDb('timeout') })
    assertError(await get(BASE, { secret: 'osp_fake-key-for-down-database' }, { target: slow }), 503, 'OSP_UNAVAILABLE')
    assert.ok(!logs.join('\n').includes('osp_fake-key'), 'ключа нет в журнале службы')
  })

  it('схемы нет: без колонок этапа 2 или без таблицы — 503 OSP_SCHEMA_MISSING с Retry-After, остальное работает; после возврата схемы — снова 200', async () => {
    await settle()
    try {
      // Нет колонок ogrn и full_name (миграция 20270330 не применена или откачена): карточка и отчёт — 503, список читается.
      internal('alter table public.counterparties drop column ogrn, drop column full_name')
      for (const url of [`${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) {
        const res = await get(url, K.all)
        assertError(res, 503, 'OSP_SCHEMA_MISSING')
        assert.equal(res.headers['retry-after'], '60')
      }
      assert.equal(ok(await get(`${BASE}?limit=2`, K.all)).items.length, 2)
      assert.equal(ok(await get(`${BASE}/me`, K.all)).resources.length, 3)
      // Нет самой таблицы карточек.
      internal('alter table public.counterparties rename to counterparties_moved')
      for (const url of [BASE, `${BASE}/${ids.alpha}`, `${BASE}/${ids.ready}/focus`]) assertError(await get(url, K.all), 503, 'OSP_SCHEMA_MISSING')
      assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 200, 'служба жива')
    } finally {
      internal(`do $$ begin if to_regclass('public.counterparties') is null then alter table public.counterparties_moved rename to counterparties; end if; end $$`)
      internal(`alter table public.counterparties add column if not exists ogrn text, add column if not exists full_name text`)
    }
    assert.equal(ok(await get(`${BASE}/${ids.empty}/focus`, K.all)).state, 'empty')
    assert.equal(ok(await get(`${BASE}?limit=1`, K.all)).items.length, 1)
  })

  it('только чтение: после всех проверок карточки не изменились, а запросы журнала — только в таблице вызовов', async () => {
    assert.equal(internal(`select count(*) from public.counterparties where deleted_at is null`), '20')
    assert.equal(internal(`select count(*) from public.counterparties where focus_data is not null`), '4')
    assert.equal(internal(`select count(*) from osp_private.counterparty_focus_import_jobs`), '0', 'задания импорта этот API не создаёт')
  })
})
