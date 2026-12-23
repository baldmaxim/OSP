// Внешний API «Контрагенты» — загрузка выгрузки «Контур.Фокус» (POST /api/counterparties/v1/imports, GET /imports/:jobId) на настоящем
// приложении (buildApp, настоящий сокет, настоящий воркер и разбор XLSX в дочернем процессе) и настоящем PostgreSQL: таблицы и ключи — из настоящих
// миграций Яндекса 20261111, 20270320, 20270327, 20270328, 20270330, 20270331, 20270401, 20270405 и 20270410 (аудит базы заменён заглушкой записи). Книги вымышленные
// (tests/osp-api/lib/focus-xlsx-builder.mjs), ИНН и ОГРН — с верными контрольными цифрами. Проверяем обещанное (план этапа 2, §4 п. 1 и 6, §5, §7 п. 4):
//   • сквозной сценарий «загрузка → воркер → отчёт»: 202 с ID, воркер в процессе, затем succeeded с тем же ID; обе вымышленные компании получают отчёт,
//     GET /:id/focus (чтение) отдаёт ready с верными суммами и датами; итог задания — счётчики и постраничные пропуски без содержимого ячеек;
//   • повтор: тот же Idempotency-Key и данные — тот же ID (200, repeated), другие данные — 409; два параллельных одинаковых POST — одно задание; потеря
//     подтверждения COMMIT разрешается по ключу, без ключа — 503; две загрузки на последний слот квоты — одна принята, другая 429;
//   • до чтения тела (настоящий сокет, заявлено 20 МиБ, передано 64 КиБ — ответ приходит сразу): неверный ключ, чужое семейство, нет права, флаг приёма
//     выключен, граница выпуска не закреплена, барьер записи, нет схемы, база недоступна, неверные заголовки, тип, размер;
//   • бюджет принимаемых байтов: тело без Content-Length резервирует предел файла; бюджет освобождается при ответе, обрыве и ошибке чтения;
//     барьер, появившийся после начала передачи, и барьер между записью задания и COMMIT — 503, задания нет;
//   • чужое задание и несуществующее — одинаковый 404; перекрёстные отказы семейств; журнал вызовов; логи службы без ключа и содержимого;
//   • журнал вызовов не ждёт блокировки ключа (FOR SHARE применения импорта): запись журнала есть, ожидания lock_timeout нет.
// Нужны зависимости сервера (npm ci --prefix server/osp-api) и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них БД-часть пропускается — это
// не прохождение; проверки заголовков (без базы) идут всегда.
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { SECRET, projectKey } from './lib/tokens.mjs'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'
import { GUARD_CAPABILITY } from '../../server/osp-api/src/lib/dbProtectedColumns.js'
import { FOCUS_PARSE_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import { safeFileName, MAX_FILE_NAME_CHARS } from '../../server/osp-api/src/lib/focus/focusData.js'
import { focusBook, text, num, STYLE, fakeInn10, fakeOgrn13 } from './lib/focus-xlsx-builder.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const require = createRequire(import.meta.url)
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const depsOk = ['pg', 'fastify', 'zod'].every((m) => fs.existsSync(path.join(SERVER, 'node_modules', m)))
const skipDeps = !depsOk ? 'нет зависимостей: npm ci --prefix server/osp-api' : false
const skip = skipDeps || (pgAvailable() ? false : 'нет PostgreSQL (бинарники или Docker)')

const BASE = '/api/counterparties/v1'
const UPLOAD = `${BASE}/imports`
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MIB = 1024 * 1024
const DB_PASSWORD = 'counterparties-imports-test-db-password'
const ACTOR = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
const UUID = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const REPORT_DATE = '2026-12-10'
const NAME_OF = (date = REPORT_DATE) => `Мои_контрагенты-${date}.xlsx`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// Следующий вымышленный ИНН: у каждого теста свои компании, остатки прежних тестов не влияют на сверку.
let counter = 0
const nextInn = () => fakeInn10(String(992000000 + ++counter))

// Строка выгрузки: полный набор полей образца; значения вымышленные. Деньги в тысячах рублей (Z, AA, AB, AE, AG) переводятся в рубли разбором.
const companyRow = ({ name, inn, kpp = null, ogrn = null, fullName = null, ...over }) => ({
  A: text(name), B: text(inn), ...(kpp ? { C: text(kpp) } : {}), ...(ogrn ? { D: text(ogrn) } : {}), E: text(fullName ?? `Общество «${name}»`),
  F: text('Действующая организация'), G: num('44197', STYLE.date), I: text('Строительство жилых и нежилых зданий'), J: text('41.20'),
  K: text('Малое предприятие'), L: num('120'), T: num('10000'), Y: num('2025'), Z: num('327500'), AA: num('125000'), AB: num('-310'),
  AC: text('1250,40'), AD: num('1'), AE: num('150'), AF: num('2'), AG: num('0'), AH: num('0'),
  BD: text('Активность в течение года\nПрочая отметка'), BE: text('Первая строка\nВторая строка'), ...over,
})

// Пустое тело нужной длины для проверок границ (содержимое воркеру не важно: ему нужно лишь «не XLSX»).
const junk = (size, seed = 1) => Buffer.alloc(size, seed)

// ── Заголовки (без базы) ─────────────────────────────────────────────────────────────────────────────────────
describe('приём выгрузки: имя файла, дата отчёта и ключ повтора в заголовках', { skip: skipDeps }, () => {
  let mod
  before(async () => { mod = await import(path.join(SERVER, 'src', 'routes', 'counterpartiesImports.js')) })
  const enc = encodeURIComponent
  const fakeRequest = (headers) => ({ headers, raw: { rawHeaders: Object.entries(headers).flat() } })
  const parse = (headers, today = '2026-12-18') => mod.parseUploadHeaders(fakeRequest(headers), today)

  it('имя: percent-кодировка UTF-8 декодируется один раз; NFD (macOS) приводится к NFC', () => {
    assert.equal(mod.decodeFileName(enc('Мои_контрагенты-2026-12-10.xlsx')), 'Мои_контрагенты-2026-12-10.xlsx')
    assert.equal(mod.decodeFileName('%2541.xlsx'), '%41.xlsx', 'повторного декодирования нет')
    assert.equal(mod.decodeFileName('a+b%20c.xlsx'), 'a+b c.xlsx', '«+» остаётся плюсом')
    // «й» и «ё» в NFD — две буквы: имя утверждённого формата macOS отдаёт именно так.
    const nfd = 'Мой_отчёт-2026-12-10.xlsx'.normalize('NFD')
    assert.notEqual(nfd, 'Мой_отчёт-2026-12-10.xlsx')
    assert.equal(mod.decodeFileName(enc(nfd)), 'Мой_отчёт-2026-12-10.xlsx')
    assert.equal(mod.decodeFileName('%20a.xlsx%20'), 'a.xlsx', 'пробелы по краям отбрасываются')
    // Предел — предел хранилища (200): имя длиннее оно резало бы вместе с расширением. Принятое имя хранилище не меняет ни на знак.
    assert.equal(MAX_FILE_NAME_CHARS, 200)
    const longest = `${'х'.repeat(MAX_FILE_NAME_CHARS - 5)}.xlsx`
    assert.equal(mod.decodeFileName(enc(longest)), longest)
    assert.equal(safeFileName(longest), longest)
    const emoji = '😀'.repeat(MAX_FILE_NAME_CHARS)
    assert.equal(mod.decodeFileName(enc(emoji)), emoji, 'знаки по четыре байта (по 12 знаков в percent-кодировке) укладываются в предел заголовка')
    assert.equal(safeFileName(emoji), emoji)
    assert.equal(mod.decodeFileName(enc(`${longest}х`)), null, 'на знак длиннее — отказ, а не обрезка с потерей «.xlsx»')
    for (const ok of ['Мои_контрагенты-2026-12-10.xlsx', 'a b.xlsx', 'а.xlsx', 'file(1).xlsx', "o'brien.xlsx"]) assert.equal(safeFileName(ok), ok)
  })

  it('имя: неверная кодировка, пустое, путь, управляющие и невидимые знаки, слишком длинное, не ASCII в заголовке — отказ', () => {
    for (const bad of ['%FF.xlsx', '%C0%AF.xlsx', '%ED%A0%80.xlsx', 'a%.xlsx', 'a%2.xlsx', '', '%20%20', '%09', '%2E%2E%2Fx.xlsx', 'a%5Cb.xlsx', '%2Fetc%2Fpasswd',
      '%00a.xlsx', 'a%0Ab.xlsx', 'a%0D%0Ab.xlsx', 'a%E2%80%AEgnp.xlsx', 'a%E2%80%8Bb.xlsx', 'a%E2%80%A8b.xlsx', 'a%C2%85b.xlsx', '..', '.', enc('х'.repeat(201)),
      'Мои_контрагенты.xlsx', 'a\tb', 'a\u0001b']) {
      assert.equal(mod.decodeFileName(bad), null, JSON.stringify(bad))
    }
    assert.equal(mod.decodeFileName(undefined), null)
    assert.equal(mod.decodeFileName('a'.repeat(2049)), null)
  })

  it('дата: из имени утверждённого формата, из заголовка или из обоих (совпадают); будущая по Москве, несовпадение и нет даты — отказ', () => {
    const name = enc(NAME_OF('2026-12-10'))
    assert.deepEqual(parse({ 'x-focus-file-name': name }), { ok: true, fileName: NAME_OF('2026-12-10'), reportDate: '2026-12-10', idempotencyKey: null })
    assert.equal(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': '2026-12-09' }).reportDate, '2026-12-09')
    assert.equal(parse({ 'x-focus-file-name': name, 'x-focus-report-date': '2026-12-10' }).ok, true)
    assert.match(parse({ 'x-focus-file-name': name, 'x-focus-report-date': '2026-12-11' }).text, /не совпадает/)
    assert.match(parse({ 'x-focus-file-name': enc('выгрузка.xlsx') }).text, /Не указана дата/)
    assert.equal(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': '2026-12-18' }).ok, true, 'сегодня по Москве — не будущее')
    assert.match(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': '2026-12-19' }).text, /в будущем/)
    assert.match(parse({ 'x-focus-file-name': enc(NAME_OF('2027-01-01')) }).text, /в будущем/)
    // Нижняя граница — 2000-01-01: год 0000 календарно «верен», но PostgreSQL отвечает 22008 уже после всего тела.
    for (const old of ['0000-01-01', '0001-06-15', '1999-12-31']) {
      assert.match(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': old }).text, /раньше 2000-01-01/, old)
    }
    assert.equal(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': '2000-01-01' }).ok, true)
    assert.match(parse({ 'x-focus-file-name': enc('Мои_контрагенты-0000-01-01.xlsx') }).text, /раньше 2000-01-01/)
    for (const bad of ['2026-1-1', '2026-02-30', '2026-13-01', '10.12.2026', '2026-12-10T00:00:00Z', '', '2026-12-10, 2026-12-10']) {
      assert.match(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': bad }).text, /ГГГГ-ММ-ДД/, JSON.stringify(bad))
    }
    // Имя утверждённого формата с несуществующей датой — отказ, а не «даты в имени нет».
    assert.match(parse({ 'x-focus-file-name': enc('Мои_контрагенты-2026-02-30.xlsx'), 'x-focus-report-date': '2026-12-10' }).text, /ГГГГ-ММ-ДД/)
    assert.equal(mod.dateFromFileName('Мои_контрагенты-2026-12-10.xlsx'), '2026-12-10')
    assert.equal(mod.dateFromFileName('Мои_контрагенты-2026-12-10 (1).xlsx'), undefined)
    assert.equal(mod.dateFromFileName('Мои_контрагенты-2026-02-30.xlsx'), null)
  })

  it('дата из имени детальной выгрузки «Название-ОГРН-ГГГГ-ММ-ДД.xlsx» (ОГРН 13 цифр, ОГРНИП 15); реестровый шаблон не изменился', () => {
    const COMPANY = 'ООО_Ромашка-1999000000001-2026-12-10.xlsx'
    assert.deepEqual(parse({ 'x-focus-file-name': enc(COMPANY) }), { ok: true, fileName: COMPANY, reportDate: '2026-12-10', idempotencyKey: null })
    assert.equal(parse({ 'x-focus-file-name': enc(COMPANY), 'x-focus-report-date': '2026-12-10' }).ok, true)
    assert.match(parse({ 'x-focus-file-name': enc(COMPANY), 'x-focus-report-date': '2026-12-09' }).text, /не совпадает/)
    assert.equal(mod.dateFromFileName(COMPANY), '2026-12-10')
    assert.equal(mod.dateFromFileName('ИП-319999900000007-2026-12-10.xlsx'), '2026-12-10', 'ОГРНИП — 15 цифр')
    assert.equal(mod.dateFromFileName('Название с пробелами и - дефисом-1999000000001-2026-12-10.xlsx'), '2026-12-10')
    assert.equal(mod.dateFromFileName('Мои_контрагенты-2026-12-10.xlsx'), '2026-12-10')
    // Несуществующая дата в имени этого вида — отказ, а не «даты в имени нет».
    assert.equal(mod.dateFromFileName('ООО-1999000000001-2026-02-30.xlsx'), null)
    assert.match(parse({ 'x-focus-file-name': enc('ООО-1999000000001-2026-02-30.xlsx'), 'x-focus-report-date': '2026-12-10' }).text, /ГГГГ-ММ-ДД/)
    assert.match(parse({ 'x-focus-file-name': enc('ООО-1999000000001-2027-01-01.xlsx') }).text, /в будущем/)
    assert.match(parse({ 'x-focus-file-name': enc('ООО-1999000000001-0000-01-01.xlsx') }).text, /раньше 2000-01-01/)
    // Самопроверка на заведомо плохих именах: не ОГРН (12/14 цифр, буквы), не по порядку, не .xlsx, лишнее в конце, нет названия — даты в имени нет.
    for (const bad of ['ООО-199900000000-2026-12-10.xlsx', 'ООО-19990000000012-2026-12-10.xlsx', 'ООО-19990000000012345-2026-12-10.xlsx', 'ООО-199900000000A-2026-12-10.xlsx',
      'ООО-2026-12-10-1999000000001.xlsx', 'ООО-1999000000001-2026-12-10.xls', 'ООО-1999000000001-2026-12-10 (1).xlsx', '-1999000000001-2026-12-10.xlsx',
      '1999000000001-2026-12-10.xlsx', 'ООО-1999000000001-2026-1-10.xlsx', 'ООО-1999000000001-26-12-10.xlsx']) {
      assert.equal(mod.dateFromFileName(bad), undefined, bad)
    }
    assert.match(parse({ 'x-focus-file-name': enc('ООО-199900000000-2026-12-10.xlsx') }).text, /Не указана дата/)
    assert.match(parse({ 'x-focus-file-name': enc('ООО-199900000000-2026-12-10.xlsx') }).text, /Название-ОГРН-ГГГГ-ММ-ДД/, 'подсказка называет оба вида имени')
  })

  it('день по Москве: в 23:30 UTC 18 декабря по Москве уже 19-е — выгрузка 19-го числа не «будущая»', async () => {
    const { moscowToday } = await import(path.join(SERVER, 'src', 'lib', 'apiKeys.js'))
    assert.equal(moscowToday(Date.parse('2026-12-18T23:30:00Z')), '2026-12-19')
    assert.equal(moscowToday(Date.parse('2026-12-18T20:59:59Z')), '2026-12-18')
    assert.equal(parse({ 'x-focus-file-name': enc('выгрузка.xlsx'), 'x-focus-report-date': '2026-12-19' }, moscowToday(Date.parse('2026-12-18T23:30:00Z'))).ok, true)
  })

  it('Idempotency-Key: 1–200 печатных знаков ASCII, повтор любого из трёх заголовков — отказ', () => {
    const base = { 'x-focus-file-name': enc(NAME_OF()) }
    assert.equal(parse({ ...base, 'idempotency-key': 'a' }).idempotencyKey, 'a')
    assert.equal(parse({ ...base, 'idempotency-key': 'k'.repeat(200) }).ok, true)
    assert.equal(parse({ ...base, 'idempotency-key': 'k'.repeat(201) }).ok, false)
    assert.equal(parse({ ...base, 'idempotency-key': 'ключ' }).ok, false)
    assert.equal(parse({ ...base, 'idempotency-key': 'a\u0001b' }).ok, false)
    assert.equal(parse({ ...base, 'idempotency-key': 'прогон 2026-12-10 / 1' }).ok, false)
    assert.equal(parse({ ...base, 'idempotency-key': 'run 2026-12-10 / 1' }).idempotencyKey, 'run 2026-12-10 / 1')
    // Node склеивает повтор заголовка через запятую; rawHeaders видит оба.
    for (const name of ['x-focus-file-name', 'x-focus-report-date', 'idempotency-key']) {
      const request = { headers: { ...base, 'x-focus-report-date': '2026-12-10' }, raw: { rawHeaders: [name, 'a', name, 'b'] } }
      assert.match(mod.parseUploadHeaders(request, '2026-12-18').text, /несколько раз/, name)
    }
  })

  it('исходный текст маршрута: не пишет в карточки, не берёт ключ из адреса, не логирует тело, имя и ключ', () => {
    const code = read('server', 'osp-api', 'src', 'routes', 'counterpartiesImports.js').replace(/\/\/.*$/gm, '')
    assert.ok(!/db\.write|\.write\(/.test(code), 'писать в базу умеет только очередь (src/lib/focusImportStore.js)')
    assert.ok(!/request\.query\.key|\?key=|request\.url/.test(code), 'ключ только из заголовка')
    for (const m of code.matchAll(/request\.log\.\w+\(([^)]*)\)/g)) assert.ok(!/body|bytes|fileName|secret|x-api-key/i.test(m[1]), `в журнал службы: ${m[0]}`)
  })
})

// ── Настоящая служба и база ──────────────────────────────────────────────────────────────────────────────────
// База — как в Яндексе под одной учёткой: всё принадлежит api_login. Таблица карточек — столбцы реестра, нужные API; поля этапа 2, таблица заданий
// (с владельцем-сотрудником, 20270401; таблица учёток — заглушка из одного столбца), расширенные сведения (20270405, 20270410) и ключи API — из
// настоящих миграций.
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
create type counterparty_status as enum ('active', 'limited', 'blacklist', 'inactive');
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
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
${read('migration', 'yandex', '20270401_counterparty_focus_user_jobs.sql')}
${read('migration', 'yandex', '20270405_counterparty_focus_details.sql')}
${read('migration', 'yandex', '20270410_counterparty_focus_details_limit.sql')}
`

describe('внешний API «Контрагенты»: загрузка выгрузки на настоящей службе и базе', { skip, timeout: 1800000 }, () => {
  let pgdb
  let dbUrl
  let tmp
  let buildApp
  let defaultDeps
  let runFocusParseChild
  let DB_COMMIT_UNCERTAIN
  let pgLib
  let app
  const apps = []
  const direct = [] // прямые подключения теста
  let logs = []
  const K = {}
  let parseGate = null // не null — разбор ждёт (задания остаются активными)

  const sql = (query) => pgdb.exec(`set role api_login;\n${query}`).trim()
  const internal = (query) => sql(`set application_name = 'osp:internal';\n${query}`).split('\n').filter(Boolean).at(-1) ?? ''
  const table = (query) => sql(`set application_name = 'osp:internal';\n${query}`).split('\n').filter(Boolean).map((l) => l.split('|'))
  const jobsOf = (key) => Number(internal(`select count(*) from osp_private.counterparty_focus_import_jobs where api_key_id = '${key.key.id}'`))
  const jobRow = (id) => table(`select status, coalesce(error_code, ''), file_bytes is null, coalesce(attempts::text, '') from osp_private.counterparty_focus_import_jobs where id = '${id}'`)[0]

  function insertCard(n, { name, inn = null, kpp = null, ogrn = null, status = 'active' }) {
    const id = UUID(n)
    internal(`insert into public.counterparties (id, name, inn, kpp, ogrn, status) values (${lit(id)}, ${lit(name)}, ${lit(inn)}, ${lit(kpp)}, ${lit(ogrn)}, ${lit(status)})`)
    return id
  }
  let cardSeq = 0x1000
  const newCard = (over = {}) => {
    const inn = over.inn ?? nextInn()
    return { id: insertCard(cardSeq++, { name: over.name ?? `ООО «Тест ${inn}»`, inn, kpp: over.kpp ?? null, ogrn: over.ogrn ?? null }), inn }
  }

  // Приложение. flag/pinned — приём и граница выпуска; worker — настройки воркера; parse — свой разбор (по умолчанию настоящий, с ожиданием parseGate).
  async function makeApp({ limits = {}, createDb = null, flag = true, pinned = true, worker = {}, schemaTtl = 0, imports = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'app-'))
    const readOnlyFile = path.join(dir, 'db-readonly')
    if (pinned) fs.writeFileSync(path.join(dir, 'required-capabilities'), `${GUARD_CAPABILITY}\n`)
    const instance = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: {}, anthropicApiKey: '', ratesApiKeys: [],
        db: { url: dbUrl, caFile: '', poolMax: 6, secondLockRole: '' }, userStatusTtlMs: 0,
        dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile },
        focusImport: { enabled: flag, capabilitiesFile: '' },
        estimat: { live: false, inbound: false, timers: false },
      },
      deps: {
        ...defaultDeps, ...(createDb ? { createDb } : {}),
        focusImport: { parseChild: (bytes, options) => Promise.resolve(parseGate).then(() => runFocusParseChild(bytes, options)), options: { worker: { firstDelayMs: 20, tickMs: 60, schemaRecheckMs: 100, retryDelaysMs: [0, 0], ...worker } } },
        counterpartiesImports: { schemaCheckMs: { ok: schemaTtl, miss: schemaTtl }, ...imports },
      },
      limits: {
        ...DEFAULT_LIMITS, counterpartiesPerKey: { max: 1e6, windowMs: 60_000 }, counterpartiesImportPerKey: { max: 1e6, windowMs: 60_000 },
        authFailPerIp: { max: 1e6, windowMs: 60_000 }, ...limits,
      },
      logger: { level: 'info', stream: { write: (line) => logs.push(line) } },
    })
    await instance.ready()
    await instance.listen({ port: 0, host: '127.0.0.1' })
    instance.testDir = dir
    instance.barrierFile = readOnlyFile
    apps.push(instance)
    return instance
  }

  // Запрос к настоящему сокету. body — Buffer; chunked — без Content-Length. → { status, headers, text, json() }.
  function call(target, { method = 'GET', url, headers = {}, body = null, chunked = false }) {
    return new Promise((resolve, reject) => {
      const { port } = target.server.address()
      const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => { const t = Buffer.concat(parts).toString('utf8'); resolve({ status: res.statusCode, headers: res.headers, text: t, json: () => JSON.parse(t) }) })
      })
      req.on('error', reject)
      if (body && chunked) { req.write(body); req.end() } else if (body) { req.setHeader('content-length', body.length); req.end(body) } else req.end()
    })
  }
  const get = (url, key, { target = app, headers = {} } = {}) => call(target, { url, headers: { ...(key ? { 'x-api-key': key.secret } : {}), ...headers } })

  // Загрузка. date — заголовок даты (по умолчанию — из имени файла); name — имя (декодированное); idem — Idempotency-Key.
  function upload(key, body, { target = app, name = NAME_OF(), date = null, idem = null, type = XLSX_TYPE, chunked = false, headers = {} } = {}) {
    return call(target, {
      method: 'POST', url: UPLOAD, body, chunked,
      headers: {
        ...(key ? { 'x-api-key': key.secret } : {}), ...(type ? { 'content-type': type } : {}),
        ...(name !== null ? { 'x-focus-file-name': encodeURIComponent(name) } : {}), ...(date ? { 'x-focus-report-date': date } : {}),
        ...(idem ? { 'idempotency-key': idem } : {}), ...headers,
      },
    })
  }
  const issue = (name, scopes) => app.apiKeys.issue({ actor: ACTOR, name, scopes })

  function assertError(res, status, code) {
    assert.equal(res.status, status, res.text)
    const body = res.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'error'])
    assert.equal(body.code, code)
    assert.match(body.error, /[А-Яа-яЁё]/, 'текст ошибки по-русски')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.match(res.headers['content-type'], /^application\/json; charset=utf-8$/)
    return body
  }

  // Сырой запрос по сокету: заголовки и sendBytes байт тела, остальное не отправляется. declared — Content-Length; null — chunked.
  // response — Promise ответа { status, headers, json } (приходит, как только получена строка состояния, заголовки и тело по Content-Length).
  function raw(target, { key, declared = 20 * MIB, sendBytes = 64 * 1024, name = NAME_OF(), extra = [], type = XLSX_TYPE, path: urlPath = UPLOAD, keyHeader = null }) {
    const { port } = target.server.address()
    const socket = net.connect({ host: '127.0.0.1', port })
    const t0 = Date.now()
    const response = new Promise((resolve) => {
      let got = Buffer.alloc(0)
      const settle = (value) => resolve(value)
      socket.on('data', (c) => {
        got = Buffer.concat([got, c])
        const end = got.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = got.subarray(0, end).toString('latin1')
        const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)
        if (got.length < end + 4 + length) return
        const bodyText = got.subarray(end + 4, end + 4 + length).toString('utf8')
        settle({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)[1]), head, ms: Date.now() - t0, json: () => JSON.parse(bodyText) })
      })
      socket.on('error', () => settle({ status: null, ms: Date.now() - t0 }))
      socket.on('close', () => settle({ status: null, ms: Date.now() - t0 }))
    })
    const closed = new Promise((resolve) => socket.on('close', () => resolve(Date.now() - t0)))
    const lines = [`POST ${urlPath} HTTP/1.1`, 'Host: 127.0.0.1', ...(keyHeader !== null ? [keyHeader] : key ? [`X-API-Key: ${key.secret}`] : []),
      ...(type ? [`Content-Type: ${type}`] : []), ...(name !== null ? [`X-Focus-File-Name: ${encodeURIComponent(name)}`] : []),
      declared === null ? 'Transfer-Encoding: chunked' : `Content-Length: ${declared}`, ...extra]
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    const send = (n) => {
      if (!n) return
      socket.write(declared === null ? Buffer.concat([Buffer.from(`${n.toString(16)}\r\n`), junk(n), Buffer.from('\r\n')]) : junk(n))
    }
    send(sendBytes)
    return { socket, response, send, closed, destroy: () => socket.destroy() }
  }
  // Отказ приходит до конца тела: заявлено много, передано мало, ответ — сразу.
  async function refusedBeforeBody(target, key, status, code, opts = {}) {
    const r = raw(target, { key, ...opts })
    try {
      const res = await Promise.race([r.response, sleep(4000).then(() => ({ status: undefined, timeout: true }))])
      assert.ok(!res.timeout, 'ответа до конца тела нет')
      assert.equal(res.status, status, res.json ? JSON.stringify(res.json()) : res.head)
      const body = res.json()
      assert.equal(body.code, code)
      assert.match(res.head, /cache-control: no-store/i)
      assert.ok(res.ms < 3000, `ответ за ${res.ms} мс`)
      return { res, body }
    } finally {
      r.destroy()
    }
  }

  async function calls(key, n = null) {
    let rows = []
    for (let i = 0; i < 100; i++) {
      await Promise.all(apps.map((instance) => instance.apiKeys.idle()))
      rows = table(`select resource, status, coalesce(row_count::text, ''), coalesce(reason, '') from osp_private.api_key_calls where key_id = '${key.key.id}' order by id`)
        .map(([resource, status, count, reason]) => ({ resource, status: Number(status), rows: count === '' ? null : Number(count), reason }))
      if (n === null || rows.length >= n) return rows
      await sleep(20)
    }
    throw new Error(`в журнале нет ожидаемых строк: ${rows.length} из ${n}: ${JSON.stringify(rows)}`)
  }

  // Ждёт конца задания. → итог задания (GET).
  async function waitJob(key, jobId, { target = app, timeoutMs = 40000 } = {}) {
    const until = Date.now() + timeoutMs
    for (;;) {
      const res = await get(`${UPLOAD}/${jobId}?skipsLimit=1000`, key, { target })
      assert.equal(res.status, 200, res.text)
      const job = res.json()
      if (job.status === 'succeeded' || job.status === 'failed') return job
      if (Date.now() > until) throw new Error(`задание не завершилось: ${JSON.stringify(job)}`)
      await sleep(50)
    }
  }
  // Ждёт, пока в очереди не останется активных заданий (воркеры всех приложений теста).
  async function idle(timeoutMs = 60000) {
    const until = Date.now() + timeoutMs
    for (;;) {
      if (Number(internal("select count(*) from osp_private.counterparty_focus_import_jobs where status in ('queued', 'running')")) === 0) return
      if (Date.now() > until) throw new Error('очередь не опустела')
      await sleep(100)
    }
  }
  const holdParse = () => { let release; parseGate = new Promise((resolve) => { release = resolve }); return () => { parseGate = null; release() } }

  before(async () => {
    ;({ buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js')))
    ;({ runFocusParseChild } = await import(path.join(SERVER, 'src', 'lib', 'focus', 'index.js')))
    ;({ DB_COMMIT_UNCERTAIN } = await import(path.join(SERVER, 'src', 'lib', 'db.js')))
    pgLib = require(path.join(SERVER, 'node_modules', 'pg'))
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-cpimports-'))
    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP_SQL)
    dbUrl = `postgres://api_login:${DB_PASSWORD}@127.0.0.1:${pgdb.port}/psdc_test`
    app = await makeApp()
    K.import = await issue('Загрузка', ['counterparties_focus_import'])
    K.import2 = await issue('Загрузка, второй ключ', ['counterparties_focus_import'])
    K.import3 = await issue('Загрузка, третий ключ', ['counterparties_focus_import'])
    K.read = await issue('Чтение', ['counterparties_read'])
    K.focus = await issue('Отчёт', ['counterparties_focus_read'])
    K.all = await issue('Всё', ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import'])
    K.rates = await issue('Расценки', ['kp', 'supply', 'larix'])
    K.estimat = await issue('EstiMat', ['estimat'])
    K.docs = await issue('Выгрузка заявок', ['doc_review'])
  })

  // Каждому тесту — свои дополнительные приложения (у каждого свой пул подключений): без закрытия они исчерпали бы max_connections базы (53300).
  afterEach(async () => {
    for (const instance of apps.splice(1)) await instance.close().catch(() => {})
  })

  after(async () => {
    parseGate = null
    for (const c of direct) { try { await c.end() } catch { /* уже закрыто */ } }
    for (const instance of apps) await instance.close().catch(() => {})
    pgdb?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('маршруты: POST /imports и GET /imports/:jobId, оба — ключом с причиной из утверждённого списка; другие методы адреса не заведены', async () => {
    const mine = app.accessTable.filter((r) => r.url.startsWith(`${BASE}/imports`))
    assert.deepEqual(mine.map((r) => `${r.method} ${r.url} ${r.kind}`).sort(), [`GET ${BASE}/imports/:jobId apiKey`, `POST ${BASE}/imports apiKey`])
    assert.ok(mine.every((r) => r.require === null && /counterparties_focus_import/.test(r.reason)))
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const res = await call(app, { method, url: UPLOAD, headers: { 'x-api-key': K.import.secret } })
      assert.ok(res.status >= 400 && res.status < 500 && res.status !== 401, `${method}: ${res.status}`) // GET /imports попадает на /:id (не UUID) — 400
    }
    // Вход пользователя — не ключ: без X-API-Key — «ключ не передан», ещё до чтения тела.
    const noKey = await call(app, { method: 'POST', url: UPLOAD, headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x', cookie: 'osp_session=synthetic', 'content-type': XLSX_TYPE }, body: junk(10) })
    assertError(noKey, 401, 'OSP_API_KEY_MISSING')
  })

  it('сквозной сценарий: 202 с ID → воркер → succeeded с тем же ID; обе компании получают отчёт; GET /:id/focus отдаёт ready с верными суммами и датами', async () => {
    const a = newCard({ name: 'ООО «Альфа Сквозная»', kpp: '770101001' })
    const b = newCard({ name: 'ООО «Бета Сквозная»' })
    const ogrnA = fakeOgrn13('199000000101')
    const book = focusBook([
      companyRow({ name: 'Альфа Сквозная', inn: a.inn, kpp: '770101001', ogrn: ogrnA, fullName: 'Общество с ограниченной ответственностью «Альфа Сквозная»' }),
      companyRow({ name: 'Бета Сквозная', inn: b.inn, Z: num('1000'), AA: num('2000'), AB: num('0'), AC: text('') }),
      companyRow({ name: 'Гамма Неизвестная', inn: nextInn() }),
    ])
    const res = await upload(K.all, book)
    assert.equal(res.status, 202, res.text)
    assert.equal(res.headers['cache-control'], 'no-store')
    const accepted = res.json()
    assert.deepEqual(Object.keys(accepted).sort(), ['jobId', 'status'])
    assert.equal(accepted.status, 'queued')
    assert.match(accepted.jobId, /^[0-9a-f-]{36}$/)
    assert.equal(res.headers.location, `${UPLOAD}/${accepted.jobId}`)

    const job = await waitJob(K.all, accepted.jobId)
    assert.equal(job.jobId, accepted.jobId, 'тот же ID')
    assert.equal(job.status, 'succeeded', JSON.stringify(job))
    assert.deepEqual(Object.keys(job).sort(), ['attempts', 'createdAt', 'errorCode', 'fileName', 'fileSize', 'finishedAt', 'jobId', 'maxAttempts', 'reportDate', 'result', 'skips', 'startedAt', 'status'])
    assert.equal(job.reportDate, REPORT_DATE)
    assert.equal(job.fileName, NAME_OF())
    assert.equal(job.fileSize, book.length)
    assert.equal(job.errorCode, null)
    assert.match(job.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.match(job.finishedAt, /Z$/)
    assert.equal(job.result.rows, 3)
    assert.equal(job.result.updated, 2)
    assert.equal(job.result.unchanged, 0)
    assert.equal(job.result.skipped, 1)
    assert.deepEqual(job.skips.items.map((s) => [s.row, s.code]), [[4, 'card_not_found']])
    assert.deepEqual(Object.keys(job.skips.items[0]).sort(), ['code', 'field', 'row'])
    assert.equal(job.skips.total, 1)
    assert.equal(job.skips.nextAfter, null)
    // Ни байтов файла, ни содержимого ячеек, ни ИНН в ответе нет.
    assert.ok(!JSON.stringify(job).includes(a.inn) && !JSON.stringify(job).includes('Альфа'), 'в итоге задания нет данных организаций')
    assert.equal(jobRow(accepted.jobId)[2], 't', 'байты файла очищены')

    // Отчёт: чтение API D1 отдаёт ready с суммами в рублях и датами.
    for (const [card, over] of [[a, {}], [b, { balance: '1000000', revenue: '2000000', netProfit: '0' }]]) {
      const focus = await get(`${BASE}/${card.id}/focus`, K.all)
      assert.equal(focus.status, 200, focus.text)
      const body = focus.json()
      assert.equal(body.state, 'ready')
      const r = body.report
      assert.equal(r.reportDate, REPORT_DATE)
      assert.match(r.source.importedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      assert.equal(r.source.fileName, NAME_OF())
      assert.equal(r.source.sheet, 'Список организаций')
      assert.equal(r.company.inn, card.inn)
      assert.equal(r.company.registeredOn, '2021-01-01')
      assert.equal(r.company.status, 'Действующая организация')
      assert.equal(r.company.staff, 120)
      assert.equal(r.finance.year, 2025)
      assert.equal(r.finance.balance, over.balance ?? '327500000')
      assert.equal(r.finance.revenue, over.revenue ?? '125000000')
      assert.equal(r.finance.netProfit, over.netProfit ?? '-310000')
      assert.deepEqual(r.checks, [{ text: 'Активность в течение года', tone: 'positive' }, { text: 'Прочая отметка', tone: 'neutral' }])
      assert.equal(r.company.otherInfo, 'Первая строка\nВторая строка')
    }
    const first = (await get(`${BASE}/${a.id}/focus`, K.all)).json().report
    assert.equal(first.company.ogrn, ogrnA)
    assert.deepEqual(first.enforcement, { count: 1, amount: '1250.40' })
    assert.deepEqual(first.arbitration.defendant, { count: 2, amount: '150000' })
    const card = (await get(`${BASE}/${a.id}`, K.all)).json()
    assert.equal(card.ogrn, ogrnA)
    assert.equal(card.fullName, 'Общество с ограниченной ответственностью «Альфа Сквозная»')

    // Второй раз тот же файл тем же днём — карточки не меняются: unchanged.
    const again = await upload(K.all, book)
    assert.equal(again.status, 202)
    const second = await waitJob(K.all, again.json().jobId)
    assert.equal(second.result.updated, 0)
    assert.equal(second.result.unchanged, 2)
    assert.equal(second.result.skipped, 1)

    // Журнал вызовов: ресурс — право загрузки, коды и число строк.
    const log = await calls(K.all)
    const mineLog = log.filter((c) => c.resource === 'counterparties_focus_import')
    assert.ok(mineLog.filter((c) => c.status === 202).length >= 2)
    assert.ok(mineLog.filter((c) => c.status === 200).length >= 2)
    assert.ok(mineLog.every((c) => c.reason === ''), JSON.stringify(mineLog))
    await idle()
  })

  it('итог задания: пропуски постранично (skipsAfter, skipsLimit, nextAfter), параметры — только по схеме, чужое и несуществующее задание — одинаковый 404', async () => {
    const book = focusBook(Array.from({ length: 5 }, (_, i) => companyRow({ name: `Нет в реестре ${i}`, inn: nextInn() })))
    const res = await upload(K.import, book)
    assert.equal(res.status, 202)
    const { jobId } = res.json()
    const done = await waitJob(K.import, jobId)
    assert.equal(done.result.skipped, 5)
    assert.equal(done.skips.total, 5)
    const page = async (query) => (await get(`${UPLOAD}/${jobId}${query}`, K.import))
    const p1 = (await page('?skipsLimit=2')).json()
    assert.deepEqual(p1.skips.items.map((s) => s.row), [2, 3])
    assert.equal(p1.skips.nextAfter, 2)
    const p2 = (await page('?skipsLimit=2&skipsAfter=2')).json()
    assert.deepEqual(p2.skips.items.map((s) => s.row), [4, 5])
    assert.equal(p2.skips.nextAfter, 4)
    const p3 = (await page('?skipsLimit=2&skipsAfter=4')).json()
    assert.deepEqual(p3.skips.items.map((s) => s.row), [6])
    assert.equal(p3.skips.nextAfter, null)
    assert.equal(p3.skips.total, 5)
    for (const bad of ['?skipsLimit=0', '?skipsLimit=1001', '?skipsLimit=x', '?skipsAfter=-1', '?foo=1', '?skipsLimit=2&skipsLimit=3']) {
      assertError(await page(bad), 400, 'OSP_BAD_REQUEST')
    }
    assertError(await get(`${UPLOAD}/not-a-uuid`, K.import), 400, 'OSP_BAD_REQUEST')
    // Чужое задание (другой ключ с тем же правом) и несуществующее — одинаковый ответ.
    const foreign = await get(`${UPLOAD}/${jobId}`, K.import2)
    const missing = await get(`${UPLOAD}/${UUID(0xdead)}`, K.import2)
    assertError(foreign, 404, 'OSP_NOT_FOUND')
    assert.deepEqual(foreign.json(), missing.json())
    assert.equal(foreign.text, missing.text)
    assertError(await get(`${UPLOAD}/${UUID(0xdead)}`, K.import), 404, 'OSP_NOT_FOUND')
    // Регистр ID не важен.
    assert.equal((await get(`${UPLOAD}/${jobId.toUpperCase()}`, K.import)).status, 200)
    await idle()
  })

  it('содержимое проверяет воркер: не XLSX и книга без обязательных столбцов принимаются (202) и заканчиваются failed с кодом, ключ и тело в журнал службы не попадают', async () => {
    logs = []
    const notZip = await upload(K.import, Buffer.from('это не книга Excel'))
    assert.equal(notZip.status, 202)
    const noHeaders = await upload(K.import, focusBook([], { headers: { B: null } }))
    assert.equal(noHeaders.status, 202)
    const a = await waitJob(K.import, notZip.json().jobId)
    const b = await waitJob(K.import, noHeaders.json().jobId)
    assert.deepEqual([a.status, a.errorCode, a.result], ['failed', 'not_zip', null])
    assert.equal(b.status, 'failed')
    assert.equal(b.errorCode, 'header_missing')
    assert.equal(jobRow(a.jobId)[2], 't', 'байты файла очищены и у неудачного задания')
    const text_ = logs.join('\n')
    assert.ok(!text_.includes(K.import.secret) && !text_.includes('это не книга'), 'ни ключа, ни тела в журнале службы')
    await idle()
  })

  it('повтор: тот же Idempotency-Key и данные — тот же ID (200, repeated, текущий статус); другие данные — 409; другой ключ API — отдельное задание', async () => {
    const book = focusBook([companyRow({ name: 'Повтор', inn: nextInn() })])
    const first = await upload(K.import, book, { idem: 'run-1' })
    assert.equal(first.status, 202)
    const { jobId } = first.json()
    const repeat = await upload(K.import, book, { idem: 'run-1' })
    assert.equal(repeat.status, 200, repeat.text)
    assert.equal(repeat.headers['cache-control'], 'no-store')
    assert.equal(repeat.headers.location, `${UPLOAD}/${jobId}`)
    const body = repeat.json()
    assert.deepEqual(Object.keys(body).sort(), ['jobId', 'repeated', 'status'])
    assert.equal(body.jobId, jobId)
    assert.equal(body.repeated, true)
    assert.ok(['queued', 'running', 'succeeded'].includes(body.status))
    await waitJob(K.import, jobId)
    const late = await upload(K.import, book, { idem: 'run-1' })
    assert.equal(late.status, 200)
    assert.deepEqual([late.json().jobId, late.json().status], [jobId, 'succeeded'], 'повтор после завершения: тот же ID и итоговый статус')
    // Те же данные другим составом — конфликт (дата, имя, файл).
    const other = await upload(K.import, book, { idem: 'run-1', date: '2026-12-09', name: 'другое-имя.xlsx' })
    assertError(other, 409, 'OSP_IDEMPOTENCY_CONFLICT')
    assertError(await upload(K.import, focusBook([companyRow({ name: 'Иной', inn: nextInn() })]), { idem: 'run-1' }), 409, 'OSP_IDEMPOTENCY_CONFLICT')
    assertError(await upload(K.import, book, { idem: 'run-1', name: 'Мои_контрагенты-2026-12-09.xlsx' }), 409, 'OSP_IDEMPOTENCY_CONFLICT')
    // Тот же ключ у другого ключа API — не пересекается.
    const mine2 = await upload(K.import2, book, { idem: 'run-1' })
    assert.equal(mine2.status, 202)
    assert.notEqual(mine2.json().jobId, jobId)
    await waitJob(K.import2, mine2.json().jobId)
    // Без Idempotency-Key два запроса — два задания.
    const x = await upload(K.import, book)
    const y = await upload(K.import, book)
    assert.notEqual(x.json().jobId, y.json().jobId)
    const log = await calls(K.import)
    assert.deepEqual(log.filter((c) => c.status === 409).map((c) => c.reason), ['conflict', 'conflict', 'conflict'])
    await idle()
  })

  it('два параллельных одинаковых POST с одним ключом повтора — одно задание: 202 и 200 с одним ID', async () => {
    const book = focusBook([companyRow({ name: 'Параллель', inn: nextInn() })])
    const before = jobsOf(K.import3)
    const results = await Promise.all([upload(K.import3, book, { idem: 'parallel-1' }), upload(K.import3, book, { idem: 'parallel-1' })])
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 202])
    assert.equal(results[0].json().jobId, results[1].json().jobId)
    assert.equal(jobsOf(K.import3), before + 1)
    await waitJob(K.import3, results[0].json().jobId)
    await idle()
  })

  it('потеря подтверждения COMMIT: с ключом повтора — тот же ID по ключу (202), без ключа — 503 OSP_COMMIT_UNCERTAIN; задание в обоих случаях записано', async () => {
    let arm = false
    const wrapDb = (opts) => {
      const real = defaultDeps.createDb(opts)
      return { ...real, write: async (who, fn, o) => {
        const result = await real.write(who, fn, o)
        if (arm && o?.reportCommitUncertain) { arm = false; throw Object.assign(new Error('подтверждение COMMIT потеряно'), { code: DB_COMMIT_UNCERTAIN }) }
        return result
      } }
    }
    const lossy = await makeApp({ createDb: wrapDb })
    const book = focusBook([companyRow({ name: 'Потеря ответа', inn: nextInn() })])
    arm = true
    const before = jobsOf(K.import2)
    const withKey = await upload(K.import2, book, { target: lossy, idem: 'lost-1' })
    assert.equal(withKey.status, 202, withKey.text)
    assert.equal(jobsOf(K.import2), before + 1, 'задание записано один раз')
    // Клиент мог не получить ответ и повторяет запрос: тот же ID.
    const repeat = await upload(K.import2, book, { target: lossy, idem: 'lost-1' })
    assert.equal(repeat.status, 200)
    assert.equal(repeat.json().jobId, withKey.json().jobId)
    arm = true
    const withoutKey = await upload(K.import2, book, { target: lossy })
    const body = assertError(withoutKey, 503, 'OSP_COMMIT_UNCERTAIN')
    assert.match(body.error, /Idempotency-Key/)
    assert.equal(withoutKey.headers['retry-after'], '5')
    assert.equal(jobsOf(K.import2), before + 2, 'задание без ключа записано, но ответ неизвестен')
    await idle()
  })

  it('две загрузки на последний слот квоты ключа: одна принята, другая — 429 OSP_IMPORT_QUOTA; после освобождения места — снова 202', async () => {
    await idle()
    const release = holdParse()
    try {
      const keyed = await issue('Квота', ['counterparties_focus_import'])
      const files = [1, 2, 3, 4, 5].map((n) => junk(1000 + n, n))
      assert.equal((await upload(keyed, files[0])).status, 202)
      assert.equal((await upload(keyed, files[1])).status, 202)
      // Два параллельных запроса на третий (последний) слот.
      const race = await Promise.all([upload(keyed, files[2]), upload(keyed, files[3])])
      assert.deepEqual(race.map((r) => r.status).sort(), [202, 429])
      const refused = race.find((r) => r.status === 429)
      const body = assertError(refused, 429, 'OSP_IMPORT_QUOTA')
      assert.match(body.error, /3 заданий/)
      assert.equal(refused.headers['retry-after'], '60')
      assert.equal(jobsOf(keyed), 3)
      // Квота чужого ключа не затронута.
      assert.equal((await upload(K.import2, files[4])).status, 202)
      const log = await calls(keyed)
      assert.ok(log.some((c) => c.status === 429 && c.reason === 'quota'))
    } finally {
      release()
    }
    await idle()
  })

  it('квота очереди целиком: при заполнении очереди — 429 OSP_IMPORT_QUOTA без привязки к ключу; файлы не принимаются сверх очереди', async () => {
    await idle()
    const release = holdParse()
    try {
      const keys = []
      for (let i = 0; i < 4; i++) keys.push(await issue(`Очередь ${i}`, ['counterparties_focus_import']))
      let accepted = 0
      let refused = null
      for (let i = 0; i < 12 && !refused; i++) {
        const res = await upload(keys[i % 4], junk(2000 + i, i + 1))
        if (res.status === 202) accepted += 1
        else refused = res
      }
      assert.equal(accepted, 10, 'в очереди не больше 10 активных заданий')
      const body = assertError(refused, 429, 'OSP_IMPORT_QUOTA')
      assert.match(body.error, /Очередь обработки/)
    } finally {
      release()
    }
    await idle()
  })

  it('запрос без Content-Length (chunked) принимается; тело больше предела — 413 OSP_PAYLOAD_TOO_LARGE; пустое — 400', async () => {
    const book = focusBook([companyRow({ name: 'Потоком', inn: nextInn() })])
    const res = await upload(K.import, book, { chunked: true })
    assert.equal(res.status, 202, res.text)
    assert.equal((await waitJob(K.import, res.json().jobId)).fileSize, book.length)
    const tooBig = await upload(K.import, junk(FOCUS_PARSE_LIMITS.fileBytes + 1), { chunked: true })
    assertError(tooBig, 413, 'OSP_PAYLOAD_TOO_LARGE')
    // Ровно предел (с Content-Length) принимается.
    const exact = await upload(K.import, junk(FOCUS_PARSE_LIMITS.fileBytes, 9))
    assert.equal(exact.status, 202, exact.text)
    assert.equal(exact.json().status, 'queued')
    const empty = await upload(K.import, Buffer.alloc(0))
    assertError(empty, 400, 'OSP_BAD_REQUEST')
    await idle()
  })

  it('до чтения тела (настоящий сокет, заявлено 20 МиБ, передано 64 КиБ): неверный и чужой ключ, нет права, заголовки, тип, размер — ответ сразу', async () => {
    const before = jobsOf(K.import)
    await refusedBeforeBody(app, null, 401, 'OSP_API_KEY_MISSING')
    await refusedBeforeBody(app, { secret: 'osp_неверный-ключ-для-проверки-0000000000' }, 401, 'OSP_API_KEY_INVALID', { keyHeader: 'X-API-Key: osp_wrong-key-for-the-test-0000000000000000' })
    for (const [key, status, code] of [[K.read, 403, 'OSP_API_KEY_SCOPE'], [K.focus, 403, 'OSP_API_KEY_SCOPE'], [K.rates, 403, 'OSP_API_KEY_SCOPE'],
      [K.estimat, 403, 'OSP_API_KEY_SCOPE'], [K.docs, 403, 'OSP_API_KEY_SCOPE']]) {
      await refusedBeforeBody(app, key, status, code)
    }
    // Заголовки: имя, дата, ключ повтора, тип, длина.
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { name: null })
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { name: 'книга.xlsx' }) // даты нет ни в имени, ни в заголовке
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { name: 'книга.xlsx', extra: ['X-Focus-Report-Date: 2999-01-01'] }) // будущая дата
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { name: 'книга.xlsx', extra: ['X-Focus-Report-Date: 0000-01-01'] }) // год 0000: PostgreSQL отвечал бы 22008 после тела
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { name: `${'х'.repeat(196)}.xlsx`, extra: ['X-Focus-Report-Date: 2026-12-10'] }) // 201 знак: хранилище отрезало бы «.xlsx»
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { extra: ['X-Focus-Report-Date: 2026-12-09'] }) // имя говорит 2026-12-10
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { extra: ['Idempotency-Key: ' + 'k'.repeat(201)] })
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { extra: ['X-Focus-Report-Date: 2026-12-10', 'X-Focus-Report-Date: 2026-12-10'] })
    await refusedBeforeBody(app, K.import, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', { type: 'application/json' })
    await refusedBeforeBody(app, K.import, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', { type: null })
    await refusedBeforeBody(app, K.import, 413, 'OSP_PAYLOAD_TOO_LARGE', { declared: FOCUS_PARSE_LIMITS.fileBytes + 1 })
    await refusedBeforeBody(app, K.import, 400, 'OSP_BAD_REQUEST', { declared: 0, sendBytes: 0 })
    assert.equal(jobsOf(K.import), before, 'ни одного задания')
    // Подходящие типы проходят проверку заголовков (тело не дочитано — ждём, что ответа нет, а не отказ).
    for (const type of [XLSX_TYPE, 'application/octet-stream', 'Application/Octet-Stream; charset=binary']) {
      const r = raw(app, { key: K.import, type, declared: 20 * MIB })
      const got = await Promise.race([r.response, sleep(400).then(() => 'ждёт тело')])
      r.destroy()
      assert.equal(got, 'ждёт тело', `${type}: принят до тела`)
    }
    // Журнал: отказы записаны с причиной; ключа и тела там нет.
    const log = await calls(K.read)
    assert.ok(log.some((c) => c.resource === 'counterparties_focus_import' && c.status === 403 && c.reason === 'forbidden_resource'))
    await idle()
  })

  it('до чтения тела: флаг приёма выключен, граница выпуска не закреплена (нет файла, чужое имя, повреждён) — 503 OSP_IMPORT_DISABLED без причины в ответе; ход задания читается', async () => {
    const doneJob = (await upload(K.import, focusBook([companyRow({ name: 'Читается', inn: nextInn() })]))).json().jobId
    await waitJob(K.import, doneJob)
    const variants = [
      ['флаг выключен', await makeApp({ flag: false })],
      ['нет файла границы', await makeApp({ pinned: false })],
    ]
    const stranger = await makeApp({ pinned: false })
    fs.writeFileSync(path.join(stranger.testDir, 'required-capabilities'), 'other-capability\n')
    const broken = await makeApp({ pinned: false })
    fs.writeFileSync(path.join(broken.testDir, 'required-capabilities'), 'не имя!\n')
    variants.push(['чужое имя возможности', stranger], ['повреждённый файл', broken])
    for (const [title, target] of variants) {
      const { body, res } = await refusedBeforeBody(target, K.import, 503, 'OSP_IMPORT_DISABLED')
      assert.equal(res.head.match(/retry-after: (\d+)/i)?.[1], '60', title)
      assert.ok(!/not_pinned|flag_off|missing|corrupt|OSP_FOCUS_IMPORT|required-capabilities/i.test(body.error), `${title}: причина — устройство выкладки, в ответ не идёт`)
      // Ход уже созданных заданий читается и при выключенном приёме.
      assert.equal((await get(`${UPLOAD}/${doneJob}`, K.import, { target })).status, 200, title)
    }
    const log = await calls(K.import)
    assert.ok(log.some((c) => c.status === 503 && c.reason === 'import_disabled'))
    // Закрепили границу — приём заработал без перезапуска.
    fs.writeFileSync(path.join(stranger.testDir, 'required-capabilities'), `${GUARD_CAPABILITY}\n`)
    const ok = await upload(K.import, focusBook([companyRow({ name: 'После закрепления', inn: nextInn() })]), { target: stranger })
    assert.equal(ok.status, 202, ok.text)
    await idle()
  })

  it('барьер записи: файл есть к началу запроса — 503 OSP_READONLY до тела; появился после начала передачи — 503 при постановке; заданий нет; после снятия — 202', async () => {
    const before = jobsOf(K.import)
    const book = focusBook([companyRow({ name: 'Барьер', inn: nextInn() })])
    fs.writeFileSync(app.barrierFile, '')
    try {
      const refused = await refusedBeforeBody(app, K.import, 503, 'OSP_READONLY')
      assert.equal(refused.res.head.match(/retry-after: (\d+)/i)?.[1], '60')
    } finally {
      fs.rmSync(app.barrierFile, { force: true })
    }
    // Передача началась при открытом барьере (проверка до тела прошла, секундный кэш — «закрыт»), файл появился посреди передачи.
    const half = Math.floor(book.length / 2)
    const r = raw(app, { key: K.import, declared: book.length, sendBytes: 0 })
    r.socket.write(book.subarray(0, half))
    await sleep(150)
    fs.writeFileSync(app.barrierFile, '')
    try {
      r.socket.write(book.subarray(half))
      const res = await Promise.race([r.response, sleep(5000).then(() => ({ status: undefined }))])
      assert.equal(res.status, 503, res.head)
      assert.equal(res.json().code, 'OSP_READONLY')
    } finally {
      fs.rmSync(app.barrierFile, { force: true })
      r.destroy()
    }
    assert.equal(jobsOf(K.import), before, 'задание не создано')
    const ok = await upload(K.import, book)
    assert.equal(ok.status, 202)
    // Журнал вызовов при барьере не пишется вовсе (logCall — запись в базу, а база на время переноса только читается): отказов read_only в нём нет.
    const log = await calls(K.import)
    assert.equal(log.filter((c) => c.reason === 'read_only').length, 0)
    assert.ok(log.some((c) => c.status === 202), 'после снятия барьера журнал снова пишется')
    await waitJob(K.import, ok.json().jobId)
    await idle()
  })

  it('барьер между записью задания и COMMIT (в пределах секундного кэша): файл появился сразу после INSERT — 503, транзакция откатилась, задания и ключа повтора нет', async () => {
    let barrierAfterInsert = false
    const wrapDb = (opts) => {
      const real = defaultDeps.createDb(opts)
      const wrap = (tx) => ({ ...tx, query: async (text_, ...rest) => {
        const result = await tx.query(text_, ...rest)
        if (barrierAfterInsert && /^\s*insert into osp_private\.counterparty_focus_import_jobs/i.test(String(text_))) fs.writeFileSync(late.barrierFile, '')
        return result
      } })
      return { ...real, write: (who, fn, o) => real.write(who, (tx) => fn(wrap(tx)), o) }
    }
    const late = await makeApp({ createDb: wrapDb })
    const before = jobsOf(K.import3)
    barrierAfterInsert = true
    try {
      const res = await upload(K.import3, focusBook([companyRow({ name: 'Барьер в COMMIT', inn: nextInn() })]), { target: late, idem: 'late-barrier' })
      assertError(res, 503, 'OSP_READONLY')
    } finally {
      barrierAfterInsert = false
      fs.rmSync(late.barrierFile, { force: true })
    }
    assert.equal(jobsOf(K.import3), before, 'задание откатилось вместе с транзакцией')
    // Ключ повтора свободен: тот же запрос после снятия барьера создаёт задание.
    const again = await upload(K.import3, focusBook([companyRow({ name: 'Барьер в COMMIT', inn: nextInn() })]), { target: late, idem: 'late-barrier' })
    assert.equal(again.status, 202)
    await waitJob(K.import3, again.json().jobId)
    await idle()
  })

  it('бюджет принимаемых байтов: тело без Content-Length резервирует предел файла; освобождается при ответе, обрыве клиента и ошибке чтения', async () => {
    const small = await makeApp({ limits: { counterpartiesImportBodyBudgetBytes: 30 * MIB } })
    const body = focusBook([companyRow({ name: 'Бюджет', inn: nextInn() })])
    // 1. Передача без Content-Length: резерв — весь предел (25 МиБ из 30).
    const hold = raw(small, { key: K.import, declared: null, sendBytes: 1024 })
    await sleep(200)
    // 2. Второй, заявленный 6 МиБ, уже не помещается; маленький (по Content-Length) — помещается.
    const refused = await refusedBeforeBody(small, K.import2, 429, 'OSP_RATE_LIMIT', { declared: 6 * MIB })
    assert.equal(refused.res.head.match(/retry-after: (\d+)/i)?.[1], '5')
    assert.match(refused.body.error, /принимает другие файлы/)
    const fits = await upload(K.import2, body, { target: small })
    assert.equal(fits.status, 202, fits.text)
    // 3. Обрыв клиента посреди тела освобождает резерв.
    hold.destroy()
    let released = null
    for (let i = 0; i < 40 && !released; i++) {
      const res = await upload(K.import3, junk(6 * MIB, 3), { target: small })
      if (res.status === 202) released = res
      else { assert.equal(res.status, 429); await sleep(50) }
    }
    assert.ok(released, 'после обрыва бюджет освобождён')
    // 4. Ответ освобождает резерв: два файла по 20 МиБ подряд при бюджете 30 МиБ (оба идут целиком, второй — после ответа на первый).
    for (let i = 0; i < 2; i++) assert.equal((await upload(K.import3, junk(20 * MIB, 10 + i), { target: small })).status, 202, `файл ${i}`)
    // К шагу 5 у ключа K.import3 ≈ 46 МиБ мусорных заданий (шаги 3 и 4); новый файл на весь предел (25 МиБ) не помещается в квоту ключа (60 МиБ),
    // пока воркер их не закрыл. Бюджет тела здесь ни при чём — ждём пустую очередь, иначе исход зависит от скорости воркера (429 вместо 202).
    await idle()
    // 5. Ошибка чтения: заявлено 10 МиБ, передано меньше и сокет закрыт — резерв освобождён.
    const cut = raw(small, { key: K.import, declared: 10 * MIB, sendBytes: 2 * MIB })
    await sleep(200)
    cut.destroy()
    await sleep(100)
    assert.equal((await upload(K.import3, junk(25 * MIB, 7), { target: small })).status, 202, 'после обрыва поместился файл на весь предел')
    // 6. Отказ до тела (неверный тип) резерва не занимает.
    await idle() // файл шага 5 (25 МиБ) мог ещё лежать в очереди; вместе с новым — 50 МиБ из 60 квоты ключа, но исход не должен зависеть от воркера
    await refusedBeforeBody(small, K.import, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', { type: 'text/plain', declared: 25 * MIB })
    assert.equal((await upload(K.import3, junk(25 * MIB, 8), { target: small })).status, 202)
    const log = await calls(K.import2)
    assert.ok(log.some((c) => c.status === 429 && c.reason === 'body_budget'))
    await idle()
  })

  it('пределы загрузки на ключ — свои: 2 одновременные загрузки, третья — 429 busy; запросы чтения хода задания их не занимают; окно запросов — отдельное от чтения', async () => {
    const lim = await makeApp({ limits: { counterpartiesImportPerKey: { max: 4, windowMs: 60_000 }, counterpartiesPerKey: { max: 1e6, windowMs: 60_000 } } })
    const key = await issue('Пределы загрузки', ['counterparties_focus_import'])
    const a = raw(lim, { key, declared: 5 * MIB })
    const b = raw(lim, { key, declared: 5 * MIB })
    await sleep(200)
    const third = await refusedBeforeBody(lim, key, 429, 'OSP_RATE_LIMIT')
    assert.match(third.body.error, /ещё выполняются/)
    assert.equal(third.res.head.match(/retry-after: (\d+)/i)?.[1], '5')
    // Чтение хода занимает место чтения, а не загрузки: не отказано.
    assert.equal((await get(`${UPLOAD}/${UUID(0xdead)}`, key, { target: lim })).status, 404)
    a.destroy()
    b.destroy()
    await sleep(150)
    // Окно запросов загрузки (здесь 4 в минуту; три уже потрачены выше): четвёртый проходит проверку (400 по заголовку), пятый — 429, чтение не затронуто.
    await refusedBeforeBody(lim, key, 400, 'OSP_BAD_REQUEST', { name: null })
    const over = await upload(key, junk(10), { target: lim })
    assertError(over, 429, 'OSP_RATE_LIMIT')
    assert.equal(over.headers['retry-after'], '60')
    assert.equal((await get(`${UPLOAD}/${UUID(0xdead)}`, key, { target: lim })).status, 404, 'чтение — по своему окну')
  })

  it('семейства не смешиваются: ключи расценок, EstiMat, выгрузки заявок, «чтение» и «отчёт» не открывают загрузку и ход задания; ключ загрузки не открывает чтение и расценки', async () => {
    const mine = (await upload(K.import, focusBook([companyRow({ name: 'Семейства', inn: nextInn() })]))).json().jobId
    for (const [title, key] of [['расценки', K.rates], ['EstiMat', K.estimat], ['выгрузка заявок', K.docs], ['чтение', K.read], ['отчёт', K.focus]]) {
      assertError(await upload(key, junk(10)), 403, 'OSP_API_KEY_SCOPE')
      assertError(await get(`${UPLOAD}/${mine}`, key), 403, 'OSP_API_KEY_SCOPE')
      assert.ok(title)
    }
    for (const url of [BASE, `${BASE}/${UUID(1)}`, `${BASE}/${UUID(1)}/focus`]) assertError(await get(url, K.import), 403, 'OSP_API_KEY_SCOPE')
    const me = await get(`${BASE}/me`, K.import)
    assert.deepEqual(me.json().resources, ['counterparties_focus_import'])
    for (const url of ['/api/rates/health', '/api/doc-review/v1/me']) {
      const res = await get(url, K.import)
      assert.ok([401, 403, 503].includes(res.status), `${url}: ${res.status}`)
      assert.notEqual(res.status, 200)
    }
    assert.equal((await get(`${UPLOAD}/${mine}`, K.all)).status, 404, 'задание чужого ключа — 404, даже если у ключа есть и другие права')
    // Отозванный и просроченный ключи — отказ до тела.
    const revoked = await issue('К отзыву', ['counterparties_focus_import'])
    await app.apiKeys.revoke(revoked.key.id, ACTOR, 'Проверка')
    await refusedBeforeBody(app, revoked, 401, 'OSP_API_KEY_REVOKED')
    await idle()
  })

  it('недоступная база: ключ нельзя проверить, схему нельзя проверить, запись не прошла — 503 OSP_UNAVAILABLE с Retry-After; служба жива', async () => {
    const lookup = { id: UUID(0x900), name: 'Ключ без базы', key_prefix: 'osp_Fake1234', expires_on: null, scopes: ['counterparties_focus_import'], source: 'portal', revoked: false, expired: false }
    const refuse = (code) => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code })
    const fakeDb = (failOn) => () => ({
      read: async (_who, fn) => fn({ query: async (text_) => {
        if (/osp_private\.api_keys/.test(text_)) {
          if (failOn === 'keys') throw refuse('ECONNREFUSED')
          return { rows: [lookup] }
        }
        if (/to_regclass/.test(text_)) {
          if (failOn === 'probe') throw refuse('08006')
          return { rows: [{ ok: true }] }
        }
        return { rows: [] }
      } }),
      write: async () => { throw refuse('ECONNREFUSED') },
      close: async () => {}, recovery: () => null, stats: () => ({}),
    })
    const fakeKey = { secret: 'osp_fake-key-for-down-database' }
    for (const failOn of ['keys', 'probe', 'data']) {
      const down = await makeApp({ createDb: fakeDb(failOn) })
      const res = failOn === 'data'
        ? await upload(fakeKey, focusBook([companyRow({ name: 'Нет базы', inn: nextInn() })]), { target: down })
        : (await refusedBeforeBody(down, fakeKey, 503, 'OSP_UNAVAILABLE')).res
      if (failOn === 'data') assertError(res, 503, 'OSP_UNAVAILABLE')
      assert.equal(failOn === 'data' ? res.headers['retry-after'] : res.head.match(/retry-after: (\d+)/i)?.[1], '60', failOn)
      assert.equal((await get('/api/health', null, { target: down })).status, 200, 'служба жива')
    }
    assert.ok(!logs.join('\n').includes('osp_fake-key'), 'ключа нет в журнале службы')
  })

  it('место не освобождается, пока тело держит обработчик: клиент оборвал запрос во время постановки — байты и место ключа свободны только после её конца, а отменённая запись задания не создаёт', async () => {
    await idle()
    let armed = null
    // База, которая «зависает» на постановке и не слышит отмену (запись, которую нельзя оборвать вовремя): держит тело файла в памяти.
    const wrapDb = (opts) => {
      const real = defaultDeps.createDb(opts)
      return { ...real, write: async (who, fn, o) => {
        if (armed && o?.reportCommitUncertain && !armed.taken) {
          armed.taken = true
          armed.entered()
          await armed.gate
        }
        return real.write(who, fn, o)
      } }
    }
    const held = await makeApp({ createDb: wrapDb, limits: { counterpartiesImportBodyBudgetBytes: 30 * MIB, counterpartiesImportConcurrentPerKey: 1 } })
    let entered
    let open
    armed = { taken: false, entered: () => entered(), gate: new Promise((resolve) => { open = resolve }) }
    const inQueue = new Promise((resolve) => { entered = resolve })
    const before = jobsOf(K.import)
    // A: файл 20 МиБ передан целиком, постановка зависла; клиент уходит.
    const a = raw(held, { key: K.import, declared: 20 * MIB, sendBytes: 20 * MIB })
    await Promise.race([inQueue, sleep(10000).then(() => { throw new Error('постановка не началась') })])
    a.destroy()
    await a.closed
    await sleep(200)
    // Соединение закрыто, но тело ещё в памяти: бюджет (30 − 20 < 20) и место ключа (одна одновременная загрузка) заняты.
    const noBudget = await refusedBeforeBody(held, K.import2, 429, 'OSP_RATE_LIMIT', { declared: 20 * MIB })
    assert.match(noBudget.body.error, /принимает другие файлы/, 'общий бюджет держится за тело, а не за соединение')
    const noSlot = await refusedBeforeBody(held, K.import, 429, 'OSP_RATE_LIMIT', { declared: 1024, sendBytes: 512 })
    assert.match(noSlot.body.error, /ещё выполняются/, 'место ключа держится, пока тело в памяти')
    // Постановка закончилась (запись отменена обрывом клиента) — место свободно; задания для ушедшего клиента нет.
    open()
    let freed = null
    for (let i = 0; i < 60 && !freed; i++) {
      const res = await upload(K.import2, junk(20 * MIB, 5), { target: held })
      if (res.status === 202) freed = res
      else { assert.equal(res.status, 429); await sleep(100) }
    }
    assert.ok(freed, 'после конца постановки бюджет освобождён')
    assert.equal(jobsOf(K.import), before, 'обрыв клиента отменил запись: задания нет')
    assert.equal((await upload(K.import, junk(1024, 6), { target: held })).status, 202, 'место ключа освобождено')
    await idle()
  })

  it('общий срок постановки меньше срока прокси: зависшая запись отменяется по сроку — 503 OSP_UNAVAILABLE, задание не создано, место свободно', async () => {
    await idle()
    let armed = false
    const wrapDb = (opts) => {
      const real = defaultDeps.createDb(opts)
      return { ...real, write: async (who, fn, o) => {
        if (armed && o?.reportCommitUncertain) {
          await new Promise((resolve, reject) => {
            o.signal.addEventListener('abort', () => reject(Object.assign(new Error('отмена'), { code: 'OSP_DB_CANCELLED' })), { once: true })
          })
        }
        return real.write(who, fn, o)
      } }
    }
    const slow = await makeApp({ createDb: wrapDb, imports: { enqueueDeadlineMs: 400 } })
    const before = jobsOf(K.import3)
    armed = true
    const t0 = Date.now()
    const res = await upload(K.import3, focusBook([companyRow({ name: 'Срок', inn: nextInn() })]), { target: slow, idem: 'deadline-1' })
    armed = false
    assertError(res, 503, 'OSP_UNAVAILABLE')
    assert.equal(res.headers['retry-after'], '60')
    assert.ok(Date.now() - t0 < 5000, 'ответ службы пришёл по сроку, а не после 60 секунд прокси')
    assert.equal(jobsOf(K.import3), before)
    // Повтор с тем же ключом повтора — обычная постановка.
    const again = await upload(K.import3, focusBook([companyRow({ name: 'Срок', inn: nextInn() })]), { target: slow, idem: 'deadline-1' })
    assert.equal(again.status, 202, again.text)
    await waitJob(K.import3, again.json().jobId)
    // Значение по умолчанию — меньше proxy_read_timeout обоих nginx (60 и 65 с).
    const code = read('server', 'osp-api', 'src', 'routes', 'counterpartiesImports.js')
    assert.match(code, /ENQUEUE_DEADLINE_MS = 45_000/)
    await idle()
  })

  it('срок на передачу тела: стоящая и «капающая» по килобайту передача обрывается по сроку (а не по паузе между чтениями), место освобождается, в журнале — 408 body_timeout; быстрая загрузка не затронута', async () => {
    // Срок = база 300 мс + заявленный размер при 10 МиБ/с: 20 МиБ → 2,3 с; без длины — предел файла: 25 МиБ → 3,3 с.
    const quick = await makeApp({ limits: { counterpartiesImportBodyBaseMs: 300, counterpartiesImportBodyMinBytesPerSec: 10 * MIB } })
    const key = await issue('Срок тела', ['counterparties_focus_import'])
    // 1. Стоит: заголовки и 64 КиБ, дальше тишина.
    const idleOne = raw(quick, { key, declared: 20 * MIB, sendBytes: 64 * 1024 })
    const idleMs = await Promise.race([idleOne.closed, sleep(8000).then(() => null)])
    assert.ok(idleMs !== null, 'соединение закрыто службой')
    assert.ok(idleMs >= 2000 && idleMs < 5000, `закрыто через ${idleMs} мс (срок — около 2300)`)
    // 2. Капает: 1 КиБ каждые 50 мс — паузы короткие (client_body_timeout не сработал бы), но срок общий.
    const drip = raw(quick, { key, declared: 20 * MIB, sendBytes: 1024 })
    const tick = setInterval(() => { try { drip.send(1024) } catch { /* соединение уже закрыто */ } }, 50)
    const dripMs = await Promise.race([drip.closed, sleep(8000).then(() => null)])
    clearInterval(tick)
    assert.ok(dripMs !== null && dripMs >= 2000 && dripMs < 5000, `капающая передача закрыта через ${dripMs} мс`)
    // 3. Без Content-Length срок — как для предела файла (25 МиБ → около 3,3 с).
    const chunked = raw(quick, { key, declared: null, sendBytes: 1024 })
    const chunkedMs = await Promise.race([chunked.closed, sleep(9000).then(() => null)])
    assert.ok(chunkedMs !== null && chunkedMs >= 3000 && chunkedMs < 6000, `chunked закрыт через ${chunkedMs} мс`)
    // Место ключа и бюджет свободны: полный файл принимается сразу.
    const body = focusBook([companyRow({ name: 'Срок тела', inn: nextInn() })])
    const ok = await upload(key, body, { target: quick })
    assert.equal(ok.status, 202, ok.text)
    // Журнал: три записи 408 с причиной body_timeout (строка пишется сразу — ответа у оборванного запроса нет).
    const log = await calls(key, 4)
    assert.deepEqual(log.filter((c) => c.status === 408).map((c) => [c.resource, c.reason]), Array(3).fill(['counterparties_focus_import', 'body_timeout']))
    await waitJob(key, ok.json().jobId, { target: quick })
    await idle()
  })

  it('доля одного ключа в бюджете — не больше одного предела файла: ключ с файлом на 25 МиБ в передаче не выбирает весь бюджет (50 МиБ), другой ключ принимается', async () => {
    await idle()
    // Ключ A передаёт файл без длины (резерв 25 МиБ из 50).
    const a1 = raw(app, { key: K.import, declared: null, sendBytes: 1024 })
    await sleep(200)
    // Второй такой же у A — у ключа уже предельная доля (одновременных загрузок по настройке две, но байт больше нет).
    const second = await refusedBeforeBody(app, K.import, 429, 'OSP_RATE_LIMIT', { declared: null, sendBytes: 1024 })
    assert.match(second.body.error, /уже передаёт файл/)
    // Даже небольшой файл сверх предельной доли отказан, пока она занята.
    await refusedBeforeBody(app, K.import, 429, 'OSP_RATE_LIMIT', { declared: 1024, sendBytes: 512 })
    // Ключ B: 20 МиБ помещаются (25 + 20 ≤ 50) — запрос ждёт тело, а не получает отказ.
    const b = raw(app, { key: K.import2, declared: 20 * MIB, sendBytes: 64 * 1024 })
    assert.equal(await Promise.race([b.response, sleep(400).then(() => 'ждёт тело')]), 'ждёт тело')
    // Ключ C: ещё 20 МиБ — общий бюджет (25 + 20 + 20 > 50) отказывает по общей причине, не по доле ключа.
    const c = await refusedBeforeBody(app, K.import3, 429, 'OSP_RATE_LIMIT', { declared: 20 * MIB })
    assert.match(c.body.error, /принимает другие файлы/)
    // Журнал: отказ по доле ключа — причина busy.
    const log = await calls(K.import)
    assert.ok(log.some((c2) => c2.status === 429 && c2.reason === 'busy'))
    a1.destroy()
    b.destroy()
    await a1.closed
    await sleep(100)
    assert.equal((await upload(K.import, focusBook([companyRow({ name: 'Доля ключа', inn: nextInn() })]))).status, 202, 'после освобождения доля свободна')
    await idle()
  })

  it('дата отчёта: год 0000 и раньше 2000-01-01 отказаны до тела (400) и самим хранилищем (invalid_request), а не 500 после всего тела', async () => {
    const before = jobsOf(K.import)
    for (const date of ['0000-01-01', '0001-12-31', '1999-12-31']) {
      const res = await upload(K.import, junk(100), { name: 'книга.xlsx', date })
      assert.match(assertError(res, 400, 'OSP_BAD_REQUEST').error, /раньше 2000-01-01/, date)
      await assert.rejects(app.focusImport.enqueue({ owner: { type: 'apiKey', id: K.import.key.id }, idempotencyKey: null, fileName: 'a.xlsx', reportDate: date, bytes: junk(10), sha256: sha(junk(10)) }),
        (e) => e.code === 'invalid_request' && e.why === 'report_date', date)
    }
    assert.equal(jobsOf(K.import), before)
    const edge = await upload(K.import, junk(100, 4), { name: 'книга.xlsx', date: '2000-01-01' })
    assert.equal(edge.status, 202, edge.text)
    assert.equal(table(`select to_char(report_date, 'YYYY-MM-DD') from osp_private.counterparty_focus_import_jobs where id = '${edge.json().jobId}'`)[0][0], '2000-01-01')
    await idle()
  })

  it('схемы нет: таблицы заданий нет — 503 OSP_SCHEMA_MISSING до тела и при чтении хода; после возврата таблицы приём работает без перезапуска', async () => {
    await idle()
    try {
      internal('alter table osp_private.counterparty_focus_import_jobs rename to counterparty_focus_import_jobs_moved')
      await refusedBeforeBody(app, K.import, 503, 'OSP_SCHEMA_MISSING')
      assertError(await get(`${UPLOAD}/${UUID(0xdead)}`, K.import), 503, 'OSP_SCHEMA_MISSING')
      assert.equal((await get('/api/health', null)).status, 200, 'служба жива')
    } finally {
      internal(`do $$ begin if to_regclass('osp_private.counterparty_focus_import_jobs') is null then alter table osp_private.counterparty_focus_import_jobs_moved rename to counterparty_focus_import_jobs; end if; end $$`)
    }
    const ok = await upload(K.import, focusBook([companyRow({ name: 'После схемы', inn: nextInn() })]))
    assert.equal(ok.status, 202, ok.text)
    await waitJob(K.import, ok.json().jobId, { timeoutMs: 60000 })
  })

  it('журнал вызовов не ждёт блокировки ключа: пока применение держит FOR SHARE на строке ключа, запись журнала проходит сразу (последнее использование — позже)', async () => {
    const key = await issue('Журнал при блокировке', ['counterparties_focus_import'])
    const holder = new pgLib.Client({ connectionString: dbUrl, application_name: 'osp:internal' })
    await holder.connect()
    direct.push(holder)
    const lastUsed = () => internal(`select coalesce(last_used_at::text, '') from osp_private.api_keys where id = '${key.key.id}'`)
    assert.equal(lastUsed(), '')
    await holder.query('begin')
    await holder.query('select id from osp_private.api_keys where id = $1 for share', [key.key.id])
    try {
      const t0 = Date.now()
      app.apiKeys.logCall({ keyId: key.key.id, resource: 'counterparties_focus_import', status: 202, rows: 1, ms: 5, ip: '203.0.113.7', reason: null })
      await app.apiKeys.idle()
      const took = Date.now() - t0
      assert.ok(took < 2000, `запись журнала ждала ${took} мс (lock_timeout службы — 5000)`)
      const rows = table(`select resource, status from osp_private.api_key_calls where key_id = '${key.key.id}'`)
      assert.deepEqual(rows, [['counterparties_focus_import', '202']], 'запись журнала есть')
      assert.equal(lastUsed(), '', 'метка «последнее использование» при чужой блокировке пропущена, а не ждёт')
    } finally {
      await holder.query('rollback')
    }
    app.apiKeys.logCall({ keyId: key.key.id, resource: 'counterparties_focus_import', status: 200, rows: 0, ms: 3, ip: null, reason: null })
    await app.apiKeys.idle()
    assert.notEqual(lastUsed(), '', 'без блокировки метка обновляется')
    assert.equal(table(`select 1 from osp_private.api_key_calls where key_id = '${key.key.id}'`).length, 2)
    // Тот же сценарий на настоящем применении: задание применяется, пока журнал пишет вызовы этого же ключа.
    const card = newCard({ name: 'ООО «Журнал и применение»' })
    const res = await upload(key, focusBook([companyRow({ name: 'Журнал и применение', inn: card.inn })]))
    assert.equal(res.status, 202)
    const job = await waitJob(key, res.json().jobId)
    assert.equal(job.result.updated, 1)
    const log = await calls(key, 4)
    assert.ok(log.length >= 4)
    await idle()
  })

  it('посторонние потребители журнала не задеты: расценки, EstiMat, выгрузка заявок и «Контрагенты» пишут вызовы тем же logCall — строки есть, метка «последнее использование» ставится (и без блокировки, и при ней — строка всё равно записана)', async () => {
    // Поведение, а не текст: по одному ключу на каждое семейство, вызов с ресурсом этого семейства, как его пишут их маршруты.
    const cases = [
      [K.rates, 'kp', 200], [K.rates, 'health', 200], [K.estimat, 'estimat', 200], [K.docs, 'doc_review:index', 200], [K.docs, 'doc_review:file', 206],
      [K.read, 'counterparties_read', 200], [K.focus, 'counterparties_focus_read', 404], [K.import2, 'counterparties_focus_import', 202],
    ]
    for (const [key, resource, status] of cases) {
      const before = table(`select count(*) from osp_private.api_key_calls where key_id = '${key.key.id}' and resource = '${resource}'`)[0][0]
      app.apiKeys.logCall({ keyId: key.key.id, resource, status, rows: 1, ms: 4, ip: '203.0.113.9', reason: null })
      await app.apiKeys.idle()
      assert.equal(Number(table(`select count(*) from osp_private.api_key_calls where key_id = '${key.key.id}' and resource = '${resource}'`)[0][0]), Number(before) + 1, resource)
      assert.notEqual(internal(`select coalesce(last_used_at::text, '') from osp_private.api_keys where id = '${key.key.id}'`), '', `${resource}: last_used_at`)
    }
    // Ключ из настроек сервера без базы и отключённый барьером журнал по-прежнему не пишут (прежнее поведение logCall).
    app.apiKeys.logCall({ keyId: null, resource: 'kp', status: 200 })
    await app.apiKeys.idle()
  })

  it('журнал службы: запросы загрузки не оставляют в нём ключ, имя файла и данные организаций', async () => {
    const text_ = logs.join('\n')
    for (const needle of [K.import.secret, K.all.secret, 'Мои_контрагенты', 'Альфа Сквозная', 'encodeURIComponent']) assert.ok(!text_.includes(needle), needle)
  })
})
