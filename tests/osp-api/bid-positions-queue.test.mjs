// Очередь разбора файлов ВОР для кабинета подрядчика (server/osp-api/src/lib/bidPositions.js, DUE_SQL) на настоящем PostgreSQL.
//
// После смены версии разбора (BID_PARSER_VERSION: bid:1 → bid:2) перечитывается вся база; новая публикация не должна ждать за этой
// очередью. Порядок: сначала файлы, ни разу не разобранные, затем файлы открытых тендеров, затем прежний порядок — по сроку тендера.
// Закрытый тендер попадает в очередь только с заявкой (или ценами) подрядчика.
//
// База — одноразовый PostgreSQL 17 (tests/psdc/lib/pg.mjs: бинарники из PG_BIN либо контейнер Docker; PG_TEST_MODE=docker),
// минимальная заготовка таблиц и НАСТОЯЩИЕ определения public.bid_tender_open и osp_private.bid_parser_known: они вырезаются
// во время теста из migration/yandex/20261102_contractor_bids.sql и 20270420_bid_parser_v5.sql (нет определения — тест падает,
// а не пропускается). Служба — настоящая
// createBidPositions; хранилище и разбор файла подставные (порядок видно по порядку скачивания). Тот же порядок на настоящей схеме
// с копией прода проверяет tests/tender/contractor-self-access-db.test.mjs (при наличии копии). Нужны зависимости сервера
// (npm ci --prefix server/osp-api).
import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const MIGRATION = path.join(ROOT, 'migration', 'yandex', '20261102_contractor_bids.sql')
const PARSER_MIGRATION = path.join(ROOT, 'migration', 'yandex', '20270420_bid_parser_v5.sql')
const skip = !fs.existsSync(path.join(SERVER, 'node_modules', 'pg')) ? 'нет зависимостей: npm ci --prefix server/osp-api'
  : !pgAvailable() ? 'нет PostgreSQL (бинарники PG_BIN или Docker)' : false

const id = (n) => `00000000-0000-4000-8000-0000000d${String(n).padStart(4, '0')}`
const OBJ = id(1)
const CP = id(2)
const OPEN = 'Идет тендерная процедура'
const CLOSED = 'Завершен'

// Настоящий текст public.bid_tender_open: от «CREATE OR REPLACE FUNCTION public.bid_tender_open» до конца определения («$$;»).
function bidTenderOpenSql() {
  const text = fs.readFileSync(MIGRATION, 'utf8')
  const start = text.indexOf('CREATE OR REPLACE FUNCTION public.bid_tender_open(')
  assert.ok(start >= 0, 'в migration/yandex/20261102_contractor_bids.sql нет определения public.bid_tender_open')
  const end = text.indexOf('\n$$;', start)
  assert.ok(end > start, 'не найден конец определения public.bid_tender_open')
  return text.slice(start, end + '\n$$;'.length)
}

// Настоящий текст osp_private.bid_parser_known: от «CREATE OR REPLACE FUNCTION» до конца тела.
function bidParserKnownSql() {
  const text = fs.readFileSync(PARSER_MIGRATION, 'utf8')
  const found = text.match(/CREATE OR REPLACE FUNCTION osp_private\.bid_parser_known\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1[^;]*;/)
  assert.ok(found, 'в migration/yandex/20270420_bid_parser_v5.sql нет определения osp_private.bid_parser_known')
  return found[0]
}

// Заготовка: только то, что читает очередь (DUE_SQL) и функция открытости; колонки — подмножество настоящих таблиц.
const SCHEMA = `
CREATE SCHEMA osp_private;
CREATE TABLE public.objects (id uuid PRIMARY KEY, name text, address text, status text);
CREATE TABLE public.tenders (
  id uuid PRIMARY KEY, work_description text, object_id uuid REFERENCES public.objects(id), status text,
  public_tender_number integer, tender_end_date date, deleted_at timestamptz, tender_type text);
CREATE TABLE public.counterparties (id uuid PRIMARY KEY, name text);
CREATE TABLE public.s3_documents (id uuid PRIMARY KEY, owner_type text, owner_id uuid, s3_key text, file_name text, doc_category text);
CREATE TABLE public.tender_bid_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  counterparty_id uuid NOT NULL REFERENCES public.counterparties(id), status text NOT NULL DEFAULT 'pending',
  UNIQUE (tender_id, counterparty_id));
CREATE TABLE public.tender_bid_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE, counterparty_id uuid);
CREATE TABLE osp_private.bid_vor_files (
  s3_document_id uuid PRIMARY KEY REFERENCES public.s3_documents(id) ON DELETE CASCADE,
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  source_version text NOT NULL, status text NOT NULL CHECK (status IN ('ok', 'error')), error text,
  positions jsonb NOT NULL DEFAULT '[]'::jsonb, structure jsonb NOT NULL DEFAULT '[]'::jsonb, conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  parsed_at timestamptz NOT NULL DEFAULT now());`

describe('Очередь разбора ВОР кабинета: порядок DUE_SQL на PostgreSQL', { skip, timeout: 300_000 }, () => {
  let pg
  let pool
  let createBidPositions
  let BID_PARSER_VERSION
  let parserKnown
  const quiet = { info() {}, warn() {}, error() {} }
  const q = (text) => pg.exec(text).trim()

  before(async () => {
    const definition = bidTenderOpenSql()
    parserKnown = bidParserKnownSql()
    pg = new TestDatabase()
    try {
      pg.start()
      q(SCHEMA)
      q(definition)
      q(parserKnown)
      q(`INSERT INTO public.objects (id, name, address, status) VALUES ('${OBJ}', 'ЖК Очередь', 'Москва', 'main_construction');
         INSERT INTO public.counterparties (id, name) VALUES ('${CP}', 'ООО Очередь');`)
      ;({ createBidPositions, BID_PARSER_VERSION } = await import(path.join(SERVER, 'src', 'lib', 'bidPositions.js')))
      const { createDb } = await import(path.join(SERVER, 'src', 'lib', 'db.js'))
      pool = createDb({ url: `postgres://postgres@127.0.0.1:${pg.port}/psdc_test`, max: 2, logger: quiet })
    } catch (e) {
      await pool?.close().catch(() => {})
      pg.stop()
      throw e
    }
  })
  after(async () => {
    await pool?.close().catch(() => {})
    pg?.stop()
  })
  afterEach(() => {
    q('TRUNCATE osp_private.bid_vor_files, public.tender_bid_requests, public.tender_bid_rates, public.s3_documents, public.tenders CASCADE')
  })

  // Файлы одного прохода. Заявка — у закрытых тендеров а и в; сроки подобраны так, что по сроку, как раньше, шли бы а, б, г, в.
  //   а — закрытый тендер с заявкой, разобран прежней версией, самый ранний срок;
  //   б — открытый, разобран прежней версией;
  //   в — закрытый с заявкой, ни разу не разобран, самый поздний срок;
  //   г — открытый, ни разу не разобран;
  //   д — закрытый без заявки и цен (в очередь не входит), ни разу не разобран, самый ранний срок;
  //   е, ж — открытые, ни разу не разобраны, срока тендера нет (nulls last: после г; между собой — по id документа, е раньше ж).
  const FILES = {
    a: { n: 1, status: CLOSED, request: true, parsed: 'bid:1', end: '2026-01-10' },
    b: { n: 2, status: OPEN, request: false, parsed: 'bid:1', end: '2026-03-01' },
    c: { n: 3, status: CLOSED, request: true, parsed: null, end: '2026-05-01' },
    d: { n: 4, status: OPEN, request: false, parsed: null, end: '2026-04-01' },
    e: { n: 5, status: CLOSED, request: false, parsed: null, end: '2025-12-01' },
    f: { n: 6, status: OPEN, request: false, parsed: null, end: null },
    g: { n: 7, status: OPEN, request: false, parsed: null, end: null },
  }
  const tender = (f) => id(10 + f.n)
  const doc = (f) => id(20 + f.n)
  const keyOf = (name) => `tenders/queue/${name}.xlsx`
  const date = (v) => (v ? `'${v}'` : 'NULL')

  function seed(names) {
    const list = names.map((name) => [name, FILES[name]])
    const tenders = list.map(([, f]) => `('${tender(f)}', 'Очередь разбора ${f.n}', '${OBJ}', '${f.status}', ${9900 + f.n}, ${date(f.end)})`)
    const requests = list.filter(([, f]) => f.request).map(([, f]) => `('${tender(f)}', '${CP}')`)
    const docs = list.map(([name, f]) => `('${doc(f)}', 'tender', '${tender(f)}', '${keyOf(name)}', 'ВОР ${name}.xlsx', 'vor_statement')`)
    const parsed = list.filter(([, f]) => f.parsed).map(([, f]) => `('${doc(f)}', '${tender(f)}', '${f.parsed}', 'ok')`)
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date) VALUES ${tenders.join(', ')};
       ${requests.length ? `INSERT INTO public.tender_bid_requests (tender_id, counterparty_id) VALUES ${requests.join(', ')};` : ''}
       INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES ${docs.join(', ')};
       ${parsed.length ? `INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status) VALUES ${parsed.join(', ')};` : ''}`)
  }

  // Служба с подставными хранилищем и разбором: порядок обработки — порядок скачивания. behavior по ключу файла:
  // { size } — длина по HEAD, { missing: true } — объекта нет в хранилище, { result } — что вернёт разбор (по умолчанию пустой, успешный).
  function service(options = {}, behavior = {}, log = quiet) {
    const gets = []
    const s3 = { send: async (cmd) => {
      const key = cmd.input.Key
      if (behavior[key]?.missing) throw Object.assign(new Error('нет объекта'), { name: 'NoSuchKey' })
      if (cmd.constructor.name === 'HeadObjectCommand') return { ContentLength: behavior[key]?.size ?? 10 }
      gets.push(key)
      return { Body: { transformToByteArray: async () => new TextEncoder().encode(key) } }
    } }
    // Файл узнаётся по байтам: в подставном хранилище содержимое — сам ключ.
    const parse = async (bytes) => behavior[new TextDecoder().decode(bytes)]?.result ?? { materials: [], works: [], structure: [], conditions: [] }
    const job = createBidPositions({ db: pool, s3, bucket: 'osp', log, parse, options })
    return { job, gets, taken: () => gets.map((k) => path.basename(k, '.xlsx')) }
  }

  it('открытость — настоящая public.bid_tender_open: открыты только б, г, е, ж', () => {
    seed(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    const open = Object.values(FILES).map((f) => q(`SELECT public.bid_tender_open('${tender(f)}')::text`))
    assert.deepEqual(open, ['false', 'true', 'false', 'true', 'false', 'true', 'true'])
  })

  it('порядок: ни разу не разобранные (открытые раньше закрытых), затем разобранные (открытые раньше закрытых); внутри группы — срок, без срока — последними, затем id', async () => {
    // ж вставлен раньше е: порядок внутри группы без срока задаёт id документа, а не порядок вставки.
    seed(['a', 'b', 'c', 'd', 'e', 'g', 'f'])
    const { job, taken } = service({ maxFilesPerRun: 100 })
    const stats = await job.runOnce()
    // Со старым «ORDER BY t.tender_end_date nulls last, d.id» выходило бы а, б, г, в, е, ж. Файл д — закрытый тендер без заявки — не берётся.
    assert.deepEqual(taken(), ['d', 'f', 'g', 'c', 'b', 'a'])
    assert.deepEqual(stats, { ok: 6, failed: 0, retry: 0, kept: 0, due: 6 })
    for (const name of ['a', 'b', 'c', 'd', 'f', 'g']) {
      assert.equal(q(`SELECT status || ':' || source_version FROM osp_private.bid_vor_files WHERE s3_document_id = '${doc(FILES[name])}'`), `ok:${BID_PARSER_VERSION}`, name)
    }
    assert.equal(q(`SELECT count(*) FROM osp_private.bid_vor_files WHERE s3_document_id = '${doc(FILES.e)}'`), '0', 'закрытый без заявки — не разбирается')
  })

  it('новая публикация не ждёт перечитывания: при пределе в 2 файла за проход первым берутся неразобранные, разобранные — следом; due — сколько осталось', async () => {
    seed(['a', 'b', 'c', 'd'])
    const { job, taken, gets } = service({ maxFilesPerRun: 2 })
    const first = await job.runOnce()
    assert.deepEqual(taken(), ['d', 'c'])
    assert.equal(first.due, 4, 'due — всего к разбору до предела прохода, а не сколько взято')
    gets.length = 0
    const second = await job.runOnce()
    assert.deepEqual(taken(), ['b', 'a'])
    assert.equal(second.due, 2)
    gets.length = 0
    const third = await job.runOnce()
    assert.deepEqual(taken(), [], 'разобранные текущей версией заново не берутся')
    assert.deepEqual(third, { ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })
  })

  it('due — число подходящих файлов: закрытый тендер без заявки не считается, закрытый с ценами — считается', async () => {
    seed(['a', 'b', 'c', 'd', 'e'])
    const { job } = service({ maxFilesPerRun: 1 })
    assert.equal((await job.runOnce()).due, 4, 'а, б, в, г; д — закрытый без заявки и цен')
    // Цены подрядчика с сайта делают закрытый тендер частью очереди.
    q(`INSERT INTO public.tender_bid_rates (tender_id, counterparty_id) VALUES ('${tender(FILES.e)}', '${CP}')`)
    assert.equal((await job.runOnce()).due, 4, 'один файл уже разобран за первый проход, добавился д: снова четыре')
  })

  it('версия разбора отличается от bid:1: файлы, разобранные bid:1, перечитываются, текущей версии — нет', async () => {
    assert.notEqual(BID_PARSER_VERSION, 'bid:1')
    seed(['b'])
    q(`UPDATE osp_private.bid_vor_files SET source_version = '${BID_PARSER_VERSION}'`)
    const { job, taken } = service({ maxFilesPerRun: 100 })
    await job.runOnce()
    assert.deepEqual(taken(), [])
  })

  // Перечитывание после смены версии не должно снимать позиции у действующей расценки из-за сбоя — в том числе из-за «объекта нет»
  // (404 даёт и ошибка настройки бакета). Строка остаётся рабочей (status ok, позиции на месте), версия прежняя — файл по-прежнему
  // «к перечитыванию»; error = 'stale:<причина>', повтор — только после паузы.
  it('сбой перечитывания не затирает рабочий разбор: был ok — остаётся с error stale:<причина> и прежней версией, повтор после паузы; не было ok — error, как раньше', async () => {
    const OLD = {
      positions: [{ kind: 'material', key: 'material|бетон|м3', itemKey: 'бетон', unitKey: 'м3', name: 'Бетон', unit: 'м3', volume: 10, rows: 1 }],
      structure: [{ type: 'section', name: 'Плита' }, { type: 'material', name: 'Бетон', unit: 'м3', volume: 10 }],
      conditions: ['ГУ 5 %'],
    }
    const NEW = {
      positions: [{ kind: 'material', key: 'material|кирпич|шт', itemKey: 'кирпич', unitKey: 'шт', name: 'Кирпич', unit: 'шт', volume: 3, rows: 1 }],
      conditions: ['Новое условие'],
    }
    const tid = id(40)
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date)
       VALUES ('${tid}', 'Перечитывание', '${OBJ}', '${OPEN}', 9950, '2026-06-01')`)
    // k* — был ok: timeout, memory, слишком большой файл, слишком много позиций; m — был ok, объекта нет в хранилище;
    // n — не разбирался; r — раньше была ошибка.
    const names = ['k1', 'k2', 'k3', 'k4', 'm', 'n', 'r']
    const stale = ['k1', 'k2', 'k3', 'k4', 'm']
    const docId = (name) => id(60 + names.indexOf(name))
    q(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES
       ${names.map((name) => `('${docId(name)}', 'tender', '${tid}', '${keyOf(name)}', 'Секретное имя ${name}.xlsx', 'vor')`).join(', ')}`)
    const prior = (name, status, error) => `('${docId(name)}', '${tid}', 'bid:1', '${status}', ${error ? `'${error}'` : 'NULL'},
      '${status === 'ok' ? JSON.stringify(OLD.positions) : '[]'}'::jsonb, '${status === 'ok' ? JSON.stringify(OLD.structure) : '[]'}'::jsonb,
      '${status === 'ok' ? JSON.stringify(OLD.conditions) : '[]'}'::jsonb, '2026-01-01T00:00:00Z')`
    q(`INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, error, positions, structure, conditions, parsed_at) VALUES
       ${[...stale.map((name) => prior(name, 'ok')), prior('r', 'error', 'timeout')].join(', ')}`)
    const two = [{ kind: 'material', key: 'a' }, { kind: 'material', key: 'b' }]
    const good = { materials: NEW.positions, works: [], structure: [], conditions: NEW.conditions }
    const behavior = {
      [keyOf('k1')]: { result: { error: 'timeout' } },
      [keyOf('k2')]: { result: { error: 'memory' } },
      [keyOf('k3')]: { size: 5000 },
      [keyOf('k4')]: { result: { materials: two, works: [], structure: [], conditions: [] } },
      [keyOf('m')]: { missing: true },
      [keyOf('n')]: { result: { error: 'timeout' } },
      [keyOf('r')]: { result: { error: 'memory' } },
    }
    const warns = []
    const log = { info() {}, error() {}, warn: (...args) => warns.push(args) }
    const options = { maxFilesPerRun: 100, maxFileBytes: 1000, maxPositions: 1 }
    const run = async () => { const svc = service(options, behavior, log); const stats = await svc.job.runOnce(); return { stats, taken: svc.taken() } }
    const row = (name) => JSON.parse(q(`SELECT row_to_json(f) FROM osp_private.bid_vor_files f WHERE s3_document_id = '${docId(name)}'`))
    const reason = { k1: 'timeout', k2: 'memory', k3: 'too_large', k4: 'too_many', m: 'missing' }
    const assertStale = (name, why, at) => {
      const r = row(name)
      assert.equal(r.status, 'ok', name)
      assert.equal(r.error, `stale:${why}`, name)
      assert.deepEqual([r.positions, r.structure, r.conditions], [OLD.positions, OLD.structure, OLD.conditions], `${name}: рабочий разбор на месте`)
      assert.equal(r.source_version, 'bid:1', `${name}: версия прежняя — файл остаётся к перечитыванию`)
      assert.ok(new Date(r.parsed_at) > new Date(at), `${name}: время попытки обновлено`)
    }

    // 1. Первое перечитывание: все сбои.
    const first = await run()
    assert.deepEqual(first.stats, { ok: 0, failed: 2, retry: 0, kept: 5, due: 7 })
    assert.deepEqual([...first.taken].sort(), ['k1', 'k2', 'k4', 'n', 'r'], 'm — без объекта, k3 — не скачивается (длина по HEAD)')
    for (const name of stale) assertStale(name, reason[name], '2026-06-01')
    // Не было ok — ошибка, как раньше (в т.ч. «объекта нет» без прежнего ok — отдельный случай ниже).
    assert.deepEqual([row('n').status, row('n').error, row('n').positions], ['error', 'timeout', []])
    assert.deepEqual([row('r').status, row('r').error, row('r').source_version], ['error', 'memory', BID_PARSER_VERSION], 'прежняя ошибка заменена новой')
    // В журнал — причина и id документа, без имени файла.
    const key = (a, b) => `${a[0]}:${a[1]}`.localeCompare(`${b[0]}:${b[1]}`)
    assert.deepEqual(warns.map(([fields]) => [fields.doc, fields.error]).sort(key), stale.map((name) => [docId(name), reason[name]]).sort(key))
    assert.ok(!JSON.stringify(warns).includes('Секретное имя'))

    // 2. Сразу же — снова не берутся (пауза), ошибочные текущей версии — тоже.
    const second = await run()
    assert.deepEqual(second.stats, { ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })
    assert.deepEqual(second.taken, [])

    // 3. После паузы — берутся. k1 снова не удаётся (новая причина), остальные читаются.
    q(`UPDATE osp_private.bid_vor_files SET parsed_at = now() - interval '7 hours' WHERE error LIKE 'stale:%'`)
    behavior[keyOf('k1')] = { result: { error: 'memory' } }
    for (const name of ['k2', 'k3', 'k4', 'm']) behavior[keyOf(name)] = { result: good }
    const third = await run()
    assert.deepEqual(third.stats, { ok: 4, failed: 0, retry: 0, kept: 1, due: 5 })
    assertStale('k1', 'memory', Date.now() - 3600_000)
    for (const name of ['k2', 'k3', 'k4', 'm']) {
      const r = row(name)
      assert.deepEqual([r.status, r.error, r.source_version], ['ok', null, BID_PARSER_VERSION], `${name}: успешный повтор — обычный ok с новой версией`)
      assert.deepEqual([r.positions, r.conditions], [NEW.positions, NEW.conditions], `${name}: позиции новые`)
    }

    // 4. k1 снова на паузе; остальные разобраны текущей версией.
    const fourth = await run()
    assert.deepEqual(fourth.stats, { ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })
  })

  it('объекта нет в хранилище: у прежнего ok — разбор остаётся (stale:missing), у файла без прежнего ok — error:missing, как раньше', async () => {
    const tid = id(41)
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date)
       VALUES ('${tid}', 'Нет объекта', '${OBJ}', '${OPEN}', 9951, '2026-06-01')`)
    const had = id(70)
    const fresh = id(71)
    q(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES
       ('${had}', 'tender', '${tid}', '${keyOf('had')}', 'ВОР had.xlsx', 'vor'), ('${fresh}', 'tender', '${tid}', '${keyOf('fresh')}', 'ВОР fresh.xlsx', 'vor');
       INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, positions)
       VALUES ('${had}', '${tid}', 'bid:1', 'ok', '[{"kind":"work","key":"work|кладка|м3","name":"Кладка","volume":5}]'::jsonb)`)
    const { job } = service({ maxFilesPerRun: 100 }, { [keyOf('had')]: { missing: true }, [keyOf('fresh')]: { missing: true } })
    assert.deepEqual(await job.runOnce(), { ok: 0, failed: 1, retry: 0, kept: 1, due: 2 })
    assert.equal(q(`SELECT status || ':' || error || ':' || source_version || ':' || jsonb_array_length(positions) FROM osp_private.bid_vor_files WHERE s3_document_id = '${had}'`), 'ok:stale:missing:bid:1:1')
    assert.equal(q(`SELECT status || ':' || error || ':' || jsonb_array_length(positions) FROM osp_private.bid_vor_files WHERE s3_document_id = '${fresh}'`), 'error:missing:0')
  })

  // Хранилище недоступно: ни одного разобранного файла, но очередь есть — сводка прохода должна попасть в журнал (иначе due не виден).
  it('сводка прохода — в журнал и при retry: недоступное хранилище не прячет размер очереди', async () => {
    seed(['d'])
    const infos = []
    const s3 = { send: async () => { throw Object.assign(new Error('нет связи'), { name: 'TimeoutError' }) } }
    const log = { ...quiet, info: (...args) => infos.push(args) }
    const job = createBidPositions({ db: pool, s3, bucket: 'osp', log, parse: async () => ({}), options: { firstDelayMs: 1, intervalMs: 3_600_000 } })
    const stop = job.start()
    try {
      for (let i = 0; i < 100 && !infos.length; i++) await new Promise((resolve) => setTimeout(resolve, 50))
    } finally {
      await stop()
    }
    assert.deepEqual(infos[0], [{ ok: 0, failed: 0, retry: 1, kept: 0, due: 1 }, 'bid positions'])
  })
  // Служба, выкаченная раньше миграции, писала бы разбор, которого bid_positions не отдаёт: ведомости по одной пропадали бы из
  // расценки. Без ответа «да» от osp_private.bid_parser_known проход не скачивает и не пишет ничего.
  it('база не знает версию разбора (функции нет или «нет»): ничего не скачано и не записано, предупреждение одно; после миграции — работает', async () => {
    seed(['b', 'd'])
    const state = () => q(`SELECT string_agg(s3_document_id || ':' || source_version || ':' || status || ':' || parsed_at, ',') FROM osp_private.bid_vor_files`)
    const before = state()
    const signature = 'osp_private.bid_parser_known(text)'
    const answer = (body) => q(`CREATE OR REPLACE FUNCTION osp_private.bid_parser_known(p_version text) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN ${body}; END $$`)
    try {
      for (const prepare of [() => q(`DROP FUNCTION ${signature}`), () => answer('RETURN false'), () => answer('RETURN NULL')]) {
        prepare()
        const warns = []
        const { job, gets } = service({ maxFilesPerRun: 100 }, {}, { ...quiet, warn: (...args) => warns.push(args.at(-1)) })
        for (let pass = 0; pass < 2; pass++) assert.deepEqual(await job.runOnce(), { ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })
        assert.deepEqual(gets, [])
        assert.equal(state(), before)
        assert.deepEqual(warns, [`bid positions: база не знает версию разбора ${BID_PARSER_VERSION} (миграция 20270420 не применена)`])
        q(`DROP FUNCTION IF EXISTS ${signature}`)
      }
      // Та же служба после миграции — без перезапуска.
      const { job, taken } = service({ maxFilesPerRun: 100 })
      assert.equal((await job.runOnce()).due, 0)
      q(parserKnown)
      assert.deepEqual(await job.runOnce(), { ok: 2, failed: 0, retry: 0, kept: 0, due: 2 })
      assert.deepEqual(taken(), ['d', 'b'])
      // Прочая ошибка базы — не «миграция не применена»: проход падает, а не молчит.
      q(`DROP FUNCTION ${signature}`)
      answer("RAISE EXCEPTION 'сбой базы'")
      await assert.rejects(service().job.runOnce(), /сбой базы/)
    } finally {
      q(`DROP FUNCTION IF EXISTS ${signature}`)
      q(parserKnown)
    }
  })

  // По parsed_at функция bid_kp_stale решает, был ли разбор ведомости готов до закрытия приёма: перечитывание этого не меняет.
  it('перечитывание доверенной версии (bid:3, bid:4) не меняет parsed_at; первый разбор, прежняя ошибка и чужая версия получают текущее время', async () => {
    const tid = id(42)
    const AT = '2026-01-01 00:00:00.123456+00'
    const positions = [{ kind: 'material', key: 'material|бетон|м3', unitKey: 'м3', volume: 10 }]
    const priors = { three: ['bid:3', 'ok'], four: ['bid:4', 'ok'], broken: ['bid:4', 'error'], two: ['bid:2', 'ok'], fresh: null }
    const names = Object.keys(priors)
    const docId = (name) => id(80 + names.indexOf(name))
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date)
       VALUES ('${tid}', 'Время разбора', '${OBJ}', '${OPEN}', 9952, '2026-06-01');
       INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES
       ${names.map((name) => `('${docId(name)}', 'tender', '${tid}', '${keyOf(name)}', 'ВОР ${name}.xlsx', 'vor')`).join(', ')};
       INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, positions, parsed_at) VALUES
       ${names.filter((name) => priors[name]).map((name) => `('${docId(name)}', '${tid}', '${priors[name][0]}', '${priors[name][1]}',
         '${priors[name][1] === 'ok' ? JSON.stringify(positions) : '[]'}'::jsonb, '${AT}')`).join(', ')}`)
    const result = { materials: positions, works: [], structure: [], conditions: [] }
    const behavior = Object.fromEntries(names.map((name) => [keyOf(name), { result }]))
    const started = q('SELECT now()')
    const { job } = service({ maxFilesPerRun: 100 }, behavior)
    assert.deepEqual(await job.runOnce(), { ok: 5, failed: 0, retry: 0, kept: 0, due: 5 })
    for (const name of names) {
      const [version, status, same, fresh] = q(`SELECT source_version, status, parsed_at = '${AT}'::timestamptz, parsed_at >= '${started}'::timestamptz
        FROM osp_private.bid_vor_files WHERE s3_document_id = '${docId(name)}'`).split('|')
      const kept = name === 'three' || name === 'four'
      assert.deepEqual([version, status, same, fresh], [BID_PARSER_VERSION, 'ok', kept ? 't' : 'f', kept ? 'f' : 't'], name)
    }
  })

  it('состав позиций при перечитывании разошёлся: разбор и версия bid:4 остаются, stale:projection', async () => {
    seed(['b'])
    const positions = [{ kind: 'material', key: 'material|бетон|м3', unitKey: 'м3', volume: 10 }]
    q(`UPDATE osp_private.bid_vor_files SET source_version = 'bid:4', positions = '${JSON.stringify(positions)}'::jsonb`)
    const result = { materials: [{ ...positions[0], volume: 11 }], works: [], structure: [], conditions: ['Новое условие'] }
    const { job } = service({}, { [keyOf('b')]: { result } })
    assert.deepEqual(await job.runOnce(), { ok: 0, failed: 0, retry: 0, kept: 1, due: 1 })
    const row = JSON.parse(q(`SELECT row_to_json(f) FROM osp_private.bid_vor_files f WHERE s3_document_id = '${doc(FILES.b)}'`))
    assert.deepEqual([row.source_version, row.status, row.error], ['bid:4', 'ok', 'stale:projection'])
    assert.deepEqual([row.positions, row.conditions], [positions, []])
  })

  it('две миграции по очереди: старый ok закрыт, архив наследует происхождение, проверка ключей не отключается', () => {
    seed(['b'])
    const t = tender(FILES.b)
    const d = doc(FILES.b)
    const prev = id(600)
    const sql = (file) => fs.readFileSync(path.join(ROOT, 'migration/yandex', file + '.sql'), 'utf8')
    const site = sql('20270301_bid_site_pricing')
    q(`ALTER TABLE public.s3_documents ADD created_at timestamptz DEFAULT now(), ADD version_group_id uuid;
       CREATE TABLE public.tender_supply_sources(id uuid, tender_id uuid, s3_document_id uuid, updated_at timestamptz,
         estimate_name text, prior_document_ids uuid[], separate_at timestamptz);
       CREATE TABLE public.tender_supply_revisions(tender_id uuid, estimate_name text, old_document_id uuid);
       CREATE TABLE public.tender_vor_supply_rates(tender_id uuid, estimate_name text);
       CREATE FUNCTION public.bid_vor_superseded(uuid) RETURNS TABLE(file_id uuid) LANGUAGE sql AS $$ SELECT '${prev}'::uuid $$;
       CREATE FUNCTION public.osp_counterparty_id() RETURNS uuid LANGUAGE sql AS $$ SELECT '${CP}'::uuid $$;
       CREATE FUNCTION public.osp_self_registered() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
       CREATE FUNCTION public.bid_access(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'approved'::text $$;
       ${site.slice(site.indexOf('CREATE TABLE IF NOT EXISTS osp_private.bid_vor_archive'), site.indexOf('EXECUTE FUNCTION osp_private.bid_vor_archive_keep();') + 'EXECUTE FUNCTION osp_private.bid_vor_archive_keep();'.length)}
       UPDATE public.s3_documents SET version_group_id = '${d}';
       INSERT INTO public.s3_documents(id, owner_id, owner_type, doc_category, created_at, file_name, version_group_id)
       VALUES ('${prev}', '${t}', 'tender', 'vor', now() - interval '1 day', 'ВОР b.xlsx', '${d}');
       INSERT INTO osp_private.bid_vor_files(s3_document_id,tender_id,source_version,status) VALUES ('${prev}','${t}','bid:2','ok');
       UPDATE osp_private.bid_vor_files SET positions = '[{"key":"x","volume":5}]', structure='[{}]', conditions='["closed"]';`)
    for (const name of ['20270408_bid_archive_origin', '20270409_bid_visible_sheets']) {
      q(sql(name))
      assert.doesNotMatch(q(sql(name + '.check')), /FAIL/)
    }
    const prior = () => q(`SELECT positions IS NULL FROM public.bid_vor_changes('${t}')`)
    const known = () => q(`SELECT complete, known->'x'->>'volume' FROM osp_private.bid_known_positions('${t}', ARRAY['x'])`)
    const current = () => q(`SELECT status, positions, structure, conditions FROM public.bid_positions('${t}')`)
    assert.equal(current(), 'error|[]|[]|[]')
    assert.equal(known(), 't|')
    assert.equal(prior(), 't')
    q(`DELETE FROM public.s3_documents WHERE id='${prev}'`)
    assert.equal(q('SELECT source_version FROM osp_private.bid_vor_archive'), 'bid:2')
    assert.equal(prior(), 't')
    q("UPDATE osp_private.bid_vor_archive SET source_version = null")
    assert.equal(prior(), 't')
    q("UPDATE osp_private.bid_vor_archive SET source_version='bid:3'; UPDATE osp_private.bid_vor_files SET source_version='bid:3', error='stale:missing'")
    assert.equal(prior(), 'f')
    assert.match(current(), /^ok\|/)
    assert.equal(known(), 't|5.0000')
  })

})

it('в структуру уходят уровень раздела и поля показа работ и материалов; цена и прочие поля — нигде', { skip: !fs.existsSync(path.join(SERVER, 'node_modules', 'pg')) }, async () => {
  const { positionsPayload } = await import(path.join(SERVER, 'src/lib/bidPositions.js'))
  const hidden = { price: 10, total: 20, contractorNote: 'private', raw: { volume: 1 } }
  const shown = { factor: 1.05, workType: 'Основные', note: 'первая\nвторая' }
  const levels = [0, 1, -1, 8, 1.1, null]
  const { structure, conditions } = positionsPayload({
    structure: [
      ...levels.map((sectionLevel) => ({ type: 'section', sectionLevel, ...hidden, ...shown })),
      { type: 'work', sectionLevel: 2, ...hidden, ...shown },
      { type: 'material', ...hidden, ...shown },
      { type: 'material', ...hidden, factor: undefined, workType: '', note: '' },
    ],
    conditions: ['ГУ 5 %'],
    notes: { title: 'Примечания', items: ['Уборка мусора'] },
  })
  const sections = structure.slice(0, levels.length)
  assert.deepEqual(sections.map((s) => s.sectionLevel), [0, 1, undefined, undefined, undefined, undefined])
  assert.ok(sections.every((s) => !('factor' in s || 'workType' in s || 'note' in s)), 'у раздела полей показа нет')
  const [work, material, empty] = structure.slice(levels.length)
  for (const row of [work, material]) assert.deepEqual([row.factor, row.workType, row.note], [1.05, 'Основные', 'первая\nвторая'], row.type)
  assert.equal('sectionLevel' in work, false)
  assert.ok(!('factor' in empty || 'workType' in empty || 'note' in empty), 'пустые не передаются')
  const open = new Set(['type', 'num', 'code', 'name', 'unit', 'volume', 'sectionLevel', 'factor', 'workType', 'note'])
  assert.deepEqual(structure.flatMap(Object.keys).filter((key) => !open.has(key)), [])
  assert.deepEqual(conditions, ['ГУ 5 %', '!!!!!! Примечания', 'Уборка мусора'])
  assert.deepEqual(positionsPayload({ conditions: ['ГУ 5 %'] }).conditions, ['ГУ 5 %'])
})
