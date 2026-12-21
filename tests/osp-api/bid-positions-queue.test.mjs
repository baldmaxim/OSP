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
  //   д — закрытый без заявки и цен (в очередь не входит), ни разу не разобран, самый ранний срок.
  const FILES = {
    a: { n: 1, status: CLOSED, request: true, parsed: 'bid:1', end: '2026-01-10' },
    b: { n: 2, status: OPEN, request: false, parsed: 'bid:1', end: '2026-03-01' },
    c: { n: 3, status: CLOSED, request: true, parsed: null, end: '2026-05-01' },
    d: { n: 4, status: OPEN, request: false, parsed: null, end: '2026-04-01' },
    e: { n: 5, status: CLOSED, request: false, parsed: null, end: '2025-12-01' },
  }
  const tender = (f) => id(10 + f.n)
  const doc = (f) => id(20 + f.n)
  const keyOf = (name) => `tenders/queue/${name}.xlsx`

  function seed(names) {
    const list = names.map((name) => [name, FILES[name]])
    const tenders = list.map(([, f]) => `('${tender(f)}', 'Очередь разбора ${f.n}', '${OBJ}', '${f.status}', ${9900 + f.n}, '${f.end}')`)
    const requests = list.filter(([, f]) => f.request).map(([, f]) => `('${tender(f)}', '${CP}')`)
    const docs = list.map(([name, f]) => `('${doc(f)}', 'tender', '${tender(f)}', '${keyOf(name)}', 'ВОР ${name}.xlsx', 'vor_statement')`)
    const parsed = list.filter(([, f]) => f.parsed).map(([, f]) => `('${doc(f)}', '${tender(f)}', '${f.parsed}', 'ok')`)
    q(`INSERT INTO public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date) VALUES ${tenders.join(', ')};
       ${requests.length ? `INSERT INTO public.tender_bid_requests (tender_id, counterparty_id) VALUES ${requests.join(', ')};` : ''}
       INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category) VALUES ${docs.join(', ')};
       ${parsed.length ? `INSERT INTO osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status) VALUES ${parsed.join(', ')};` : ''}`)
  }

  // Служба с подставными хранилищем и разбором: порядок обработки — порядок скачивания.
  function service(options = {}) {
    const gets = []
    const s3 = { send: async (cmd) => {
      if (cmd.constructor.name === 'HeadObjectCommand') return { ContentLength: 10 }
      gets.push(cmd.input.Key)
      return { Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } }
    } }
    const parse = async () => ({ materials: [], works: [], structure: [], conditions: [] })
    const job = createBidPositions({ db: pool, s3, bucket: 'osp', log: quiet, parse, options })
    return { job, gets, taken: () => gets.map((k) => path.basename(k, '.xlsx')) }
  }

  it('открытость — настоящая public.bid_tender_open: открыты только б и г', () => {
    seed(['a', 'b', 'c', 'd', 'e'])
    const open = Object.values(FILES).map((f) => q(`SELECT public.bid_tender_open('${tender(f)}')::text`))
    assert.deepEqual(open, ['false', 'true', 'false', 'true', 'false'])
  })

  it('порядок: г, в (ни разу не разобранные, открытый раньше закрытого), затем б, а (разобранные, открытый раньше закрытого)', async () => {
    seed(['a', 'b', 'c', 'd', 'e'])
    const { job, taken } = service({ maxFilesPerRun: 100 })
    const stats = await job.runOnce()
    // Со старым «ORDER BY t.tender_end_date nulls last, d.id» выходило бы а, б, г, в. Файл д — закрытый тендер без заявки — не берётся.
    assert.deepEqual(taken(), ['d', 'c', 'b', 'a'])
    assert.deepEqual(stats, { ok: 4, failed: 0, retry: 0 })
    for (const name of ['a', 'b', 'c', 'd']) {
      assert.equal(q(`SELECT status || ':' || source_version FROM osp_private.bid_vor_files WHERE s3_document_id = '${doc(FILES[name])}'`), `ok:${BID_PARSER_VERSION}`, name)
    }
    assert.equal(q(`SELECT count(*) FROM osp_private.bid_vor_files WHERE s3_document_id = '${doc(FILES.e)}'`), '0', 'закрытый без заявки — не разбирается')
  })

  it('новая публикация не ждёт перечитывания: при пределе в 2 файла за проход первым берутся неразобранные, разобранные — следом', async () => {
    seed(['a', 'b', 'c', 'd'])
    const { job, taken, gets } = service({ maxFilesPerRun: 2 })
    await job.runOnce()
    assert.deepEqual(taken(), ['d', 'c'])
    gets.length = 0
    await job.runOnce()
    assert.deepEqual(taken(), ['b', 'a'])
    gets.length = 0
    await job.runOnce()
    assert.deepEqual(taken(), [], 'разобранные текущей версией заново не берутся')
  })

  it('версия разбора — bid:2: файлы, разобранные bid:1, перечитываются, текущей версии — нет', async () => {
    assert.equal(BID_PARSER_VERSION, 'bid:2')
    seed(['b'])
    q(`UPDATE osp_private.bid_vor_files SET source_version = '${BID_PARSER_VERSION}'`)
    const { job, taken } = service({ maxFilesPerRun: 100 })
    await job.runOnce()
    assert.deepEqual(taken(), [])
  })
})
