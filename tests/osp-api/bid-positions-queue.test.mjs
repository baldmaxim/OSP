// Очередь разбора файлов ВОР для кабинета подрядчика (server/osp-api/src/lib/bidPositions.js, DUE_SQL) на настоящем PostgreSQL.
//
// После смены версии разбора (BID_PARSER_VERSION: bid:1 → bid:2) перечитывается вся база; новая публикация не должна ждать за этой
// очередью. Порядок: сначала файлы, ни разу не разобранные, затем файлы открытых тендеров, затем прежний порядок — по сроку тендера.
// Закрытый тендер попадает в очередь только с заявкой (или ценами) подрядчика.
//
// База — одноразовый PostgreSQL 17 (tests/psdc/lib/pg.mjs: бинарники из PG_BIN либо контейнер Docker; PG_TEST_MODE=docker),
// минимальная заготовка таблиц и НАСТОЯЩЕЕ определение public.bid_tender_open: оно вырезается во время теста из
// migration/yandex/20261102_contractor_bids.sql (нет определения — тест падает, а не пропускается). Служба — настоящая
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
  const quiet = { info() {}, warn() {}, error() {} }
  const q = (text) => pg.exec(text).trim()

  before(async () => {
    const definition = bidTenderOpenSql()
    pg = new TestDatabase()
    try {
      pg.start()
      q(SCHEMA)
      q(definition)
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

  // Перечитывание после смены версии не должно снимать позиции у действующей расценки из-за преходящего сбоя.
  it('сбой перечитывания не затирает рабочий разбор: был ok — остаётся, обновляются версия и время; не было ok — error, как раньше; missing — error:missing', async () => {
    const OLD = {
      positions: [{ kind: 'material', key: 'material|бетон|м3', itemKey: 'бетон', unitKey: 'м3', name: 'Бетон', unit: 'м3', volume: 10, rows: 1 }],
      structure: [{ type: 'section', name: 'Плита' }, { type: 'material', name: 'Бетон', unit: 'м3', volume: 10 }],
      conditions: ['ГУ 5 %'],
    }
    const tid = id(40)
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date)
       VALUES ('${tid}', 'Перечитывание', '${OBJ}', '${OPEN}', 9950, '2026-06-01')`)
    // k* — был ok: timeout, memory, слишком большой файл, слишком много позиций; n — не разбирался; r — раньше была ошибка; m — был ok, файла нет.
    const names = ['k1', 'k2', 'k3', 'k4', 'n', 'r', 'm']
    const docId = (name) => id(60 + names.indexOf(name))
    q(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES
       ${names.map((name) => `('${docId(name)}', 'tender', '${tid}', '${keyOf(name)}', 'Секретное имя ${name}.xlsx', 'vor')`).join(', ')}`)
    const prior = (name, status, error) => `('${docId(name)}', '${tid}', 'bid:1', '${status}', ${error ? `'${error}'` : 'NULL'},
      '${status === 'ok' ? JSON.stringify(OLD.positions) : '[]'}'::jsonb, '${status === 'ok' ? JSON.stringify(OLD.structure) : '[]'}'::jsonb,
      '${status === 'ok' ? JSON.stringify(OLD.conditions) : '[]'}'::jsonb, '2026-01-01T00:00:00Z')`
    q(`INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, error, positions, structure, conditions, parsed_at) VALUES
       ${[prior('k1', 'ok'), prior('k2', 'ok'), prior('k3', 'ok'), prior('k4', 'ok'), prior('r', 'error', 'timeout'), prior('m', 'ok')].join(', ')}`)
    const two = [{ kind: 'material', key: 'a' }, { kind: 'material', key: 'b' }]
    const behavior = {
      [keyOf('k1')]: { result: { error: 'timeout' } },
      [keyOf('k2')]: { result: { error: 'memory' } },
      [keyOf('k3')]: { size: 5000 },
      [keyOf('k4')]: { result: { materials: two, works: [], structure: [], conditions: [] } },
      [keyOf('n')]: { result: { error: 'timeout' } },
      [keyOf('r')]: { result: { error: 'memory' } },
      [keyOf('m')]: { missing: true },
    }
    const warns = []
    const log = { info() {}, error() {}, warn: (...args) => warns.push(args) }
    const { job, taken } = service({ maxFilesPerRun: 100, maxFileBytes: 1000, maxPositions: 1 }, behavior, log)
    const stats = await job.runOnce()
    assert.deepEqual(stats, { ok: 0, failed: 3, retry: 0, kept: 4, due: 7 })
    assert.deepEqual([...taken()].sort(), [...names].sort().filter((n) => n !== 'm' && n !== 'k3'), 'm — без объекта, k3 — не скачивается (длина по HEAD)')

    const row = (name) => JSON.parse(q(`SELECT row_to_json(f) FROM osp_private.bid_vor_files f WHERE s3_document_id = '${docId(name)}'`))
    for (const name of ['k1', 'k2', 'k3', 'k4']) {
      const r = row(name)
      assert.equal(r.status, 'ok', name)
      assert.equal(r.error, null, name)
      assert.deepEqual([r.positions, r.structure, r.conditions], [OLD.positions, OLD.structure, OLD.conditions], `${name}: рабочий разбор на месте`)
      assert.equal(r.source_version, BID_PARSER_VERSION, `${name}: версия обновлена — файл не крутится в каждом проходе`)
      assert.ok(new Date(r.parsed_at) > new Date('2026-06-01'), `${name}: время обновлено`)
    }
    // Не было ok — ошибка, как раньше.
    assert.deepEqual([row('n').status, row('n').error, row('n').positions], ['error', 'timeout', []])
    assert.deepEqual([row('r').status, row('r').error], ['error', 'memory'], 'прежняя ошибка заменена новой')
    // Файла в хранилище больше нет — разбор уходит, как и раньше.
    assert.deepEqual([row('m').status, row('m').error, row('m').positions, row('m').structure, row('m').conditions], ['error', 'missing', [], [], []])
    // В журнал — причина и id документа, без имени файла.
    assert.deepEqual(warns.map(([fields]) => [fields.doc, fields.error]).sort(), [['k1', 'timeout'], ['k2', 'memory'], ['k3', 'too_large'], ['k4', 'too_many']]
      .map(([name, error]) => [docId(name), error]).sort())
    assert.ok(!JSON.stringify(warns).includes('Секретное имя'))
    // Следующий проход их не берёт.
    const next = service({ maxFilesPerRun: 100, maxFileBytes: 1000, maxPositions: 1 }, behavior, log)
    assert.deepEqual(await next.job.runOnce(), { ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })
    assert.deepEqual(next.taken(), [])
  })
})
