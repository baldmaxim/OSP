// Доверенные версии разбора ВОР одной функцией и bid:5 (миграция 20270420_bid_parser_v5, только база Яндекса) — база:
//   • до миграции bid:5 закрыт во всех четырёх функциях (позиции, проверка ключей, изменения ВОР, «устарело»), bid:4 открыт;
//     после — открыты оба, bid:2 и пустая версия закрыты; миграция повторяется; проверка до неё — FAIL, а не ошибка;
//   • откат при живых bid:5: рабочие, stale и архивные строки — bid:4, перечня примечаний в условиях нет, позиции, структура
//     и parsed_at прежние, тела четырёх функций — исходные;
//   • откат и проверка 20270409 проходят и со списком версий в телах, и с вызовом bid_parser_known.
// Малая заготовка (копия прода не нужна): пустой PostgreSQL, таблицы из одних нужных полей, проверки доступа — заглушки, а
// сами функции и таблицы разбора — из файлов миграций. Права учёток — в bid-kp-confirm-db. Нужны Docker и psql.
// Версии здесь написаны дословно: константа службы меняется отдельно от базы.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startEmpty, psqlAt } from '../db/lib/stand.mjs'

const NAME = '20270420_bid_parser_v5'
const yandex = (name) => path.join(ROOT, 'migration', 'yandex', `${name}.sql`)
const MIGRATION = yandex(NAME)
const CHECK = yandex(`${NAME}.check`)
const CHECK_COPY = path.join(ROOT, 'migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const CHECK_0409 = yandex('20270409_bid_visible_sheets.check')
const ROLLBACK_0409 = path.join(ROOT, 'migration', 'rollback', '20270409_bid_visible_sheets_rollback.sql')
const skip = skipReason()

// Идентификаторы: последняя группа — метка вида и номер.
const id = (kind, n) => `00000000-0000-4000-8000-0000000b${kind}${String(n).padStart(3, '0')}`
const TENDER = id('c', 1)
const VERSIONS = ['bid:2', '', 'bid:3', 'bid:4', 'bid:5']
const STALE = id('9', 901)
const BROKEN = id('9', 902)
const FUNCTIONS = ['osp_private.bid_known_positions(uuid,text[])', 'public.bid_positions(uuid)', 'public.bid_vor_changes(uuid)',
  'osp_private.bid_kp_grown(uuid,uuid[],uuid[],uuid[],timestamptz)']
// Что отдают четыре функции по разбору доверенной версии и по всякому другому.
const OPEN = { positions: 'ok:-:1', known: true, prior: true, archive: true, grown: true }
const CLOSED = { positions: 'error:preparing:0', known: false, prior: false, archive: false, grown: false }
const expected = (...trusted) => Object.fromEntries(VERSIONS.map((v) => [v, trusted.includes(v) ? OPEN : CLOSED]))

const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
const positions = (key) => json([{ kind: 'material', key, itemKey: key, unitKey: 'м', name: key, unit: 'м', volume: 1 }])
const slice = (name, from, to) => {
  const text = fs.readFileSync(yandex(name), 'utf8')
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  assert.ok(start >= 0 && end > start, `${name}: раздел «${from}» на месте`)
  return text.slice(start, end + to.length)
}

describe('Версии разбора ВОР одной функцией, bid:5 — база Яндекса (малая заготовка)', { skip, timeout: 600000 }, () => {
  let db
  let bodiesBefore
  let checkBefore
  const sql = (text) => psqlAt(db.port, text)
  const run = (file) => psqlAt(db.port, null, { file })
  const bodies = () => FUNCTIONS.map((f) => sql(`select pg_get_functiondef('${f}'::regprocedure)`))
  // По каждой версии: ведомость этой версии, заменённая ею прежняя той же версии и архивный разбор удалённой ведомости.
  const probe = () => JSON.parse(sql(`with v(n, version) as (values ${VERSIONS.map((v, i) => `(${i + 1}, '${v}')`).join(', ')}),
    ids as (select n, version, ('${id('1', 0).slice(0, -3)}' || lpad(n::text, 3, '0'))::uuid as cur,
                   ('${id('2', 0).slice(0, -3)}' || lpad(n::text, 3, '0'))::uuid as old,
                   ('${id('3', 0).slice(0, -3)}' || lpad(n::text, 3, '0'))::uuid as next,
                   ('${id('4', 0).slice(0, -3)}' || lpad(n::text, 3, '0'))::uuid as gone from v),
    pos as materialized (select * from public.bid_positions('${TENDER}')),
    chg as materialized (select * from public.bid_vor_changes('${TENDER}')),
    kn as materialized (select known from osp_private.bid_known_positions('${TENDER}',
      array(select 'ключ ' || n from v)))
    select json_object_agg(i.version, json_build_object(
      'positions', (select p.status || ':' || coalesce(p.error, '-') || ':' || jsonb_array_length(p.positions) from pos p where p.file_id = i.cur),
      'known', (select known ? ('ключ ' || i.n) from kn),
      'prior', (select c.positions is not null from chg c where c.file_id = i.cur and c.prior_id = i.old),
      'archive', (select c.positions is not null from chg c where c.file_id = i.next and c.prior_id = i.gone),
      'grown', osp_private.bid_kp_grown('${TENDER}', '{}', '{}', array[i.cur], now() + interval '1 minute')))
    from ids i`))
  // Все строки разбора: рабочие и архивные.
  const stored = () => ({
    files: JSON.parse(sql(`select json_agg(f order by f.s3_document_id) from osp_private.bid_vor_files f`)),
    archive: JSON.parse(sql(`select json_agg(a order by a.s3_document_id) from osp_private.bid_vor_archive a`)),
  })
  const check0409 = () => {
    const out = run(CHECK_0409)
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 3, out)
    run(ROLLBACK_0409)
  }

  before(() => {
    db = startEmpty()
    sql(`
      create schema osp_private;
      create schema osp_meta;
      create table osp_meta.schema_migrations (name text primary key);
      create table public.tenders (id uuid primary key);
      create table public.s3_documents (id uuid primary key, owner_type text, owner_id uuid, doc_category text, file_name text,
        created_at timestamptz not null default now(), version_group_id uuid);
      create table public.tender_supply_sources (id uuid, tender_id uuid, s3_document_id uuid, updated_at timestamptz,
        estimate_name text, prior_document_ids uuid[], separate_at timestamptz);
      create table public.tender_supply_revisions (tender_id uuid, estimate_name text, old_document_id uuid);
      create table public.tender_vor_supply_rates (tender_id uuid, estimate_name text);
      create table public.test_superseded (file_id uuid);
      create function public.bid_vor_superseded(uuid) returns table (file_id uuid) language sql as $$ select file_id from public.test_superseded $$;
      create function public.osp_counterparty_id() returns uuid language sql as $$ select '${id('b', 1)}'::uuid $$;
      create function public.bid_access(uuid) returns text language sql as $$ select 'accepted'::text $$;
      create function public.osp_self_registered() returns boolean language sql as $$ select false $$;
      create function public.bid_tender_open(uuid) returns boolean language sql as $$ select true $$;
      create function public.is_admin() returns boolean language sql as $$ select false $$;
      create function public.osp_is_employee() returns boolean language sql as $$ select false $$;`)
    sql(slice('20261204_contractor_self_access', 'CREATE TABLE IF NOT EXISTS osp_private.bid_vor_files', 'parsed_at timestamptz NOT NULL DEFAULT now()\n);'))
    sql(slice('20270301_bid_site_pricing', 'CREATE TABLE IF NOT EXISTS osp_private.bid_vor_archive', 'EXECUTE FUNCTION osp_private.bid_vor_archive_keep();'))
    run(yandex('20270408_bid_archive_origin'))
    run(yandex('20270409_bid_visible_sheets'))
    sql(slice('20270413_bid_kp_confirm', 'CREATE OR REPLACE FUNCTION osp_private.bid_kp_grown(', '$$;'))

    sql(`insert into public.tenders values ('${TENDER}')`)
    const doc = (docId, title, days, group = null) => sql(`insert into public.s3_documents
      (id, owner_type, owner_id, doc_category, file_name, created_at, version_group_id)
      values ('${docId}', 'tender', '${TENDER}', 'vor', '${title}.xlsx', now() - interval '${days} days', ${group ? `'${group}'` : 'null'})`)
    const parsed = (docId, version, key, { status = 'ok', error = null, conditions = ['ГУ 5 %'] } = {}) => sql(`insert into osp_private.bid_vor_files
      (s3_document_id, tender_id, source_version, status, error, positions, structure, conditions, parsed_at)
      values ('${docId}', '${TENDER}', '${version}', '${status}', ${error ? `'${error}'` : 'null'}, ${positions(key)},
        ${json([{ type: 'work', name: key, factor: 1.05, workType: 'Монолит', note: 'строка\nещё строка' }])}, ${json(conditions)},
        now() - interval '1 hour')`)
    const archived = (docId, title, version, key) => sql(`insert into osp_private.bid_vor_archive
      (s3_document_id, tender_id, title, doc_created_at, positions, source_version)
      values ('${docId}', '${TENDER}', '${title}', now() - interval '3 days', ${positions(key)}, ${version === null ? 'null' : `'${version}'`})`)
    const NOTES = ['ГУ 5 %', 'Важно !!!!!! не отметка', '!!!!!! Примечания из ВОР', 'первый пункт', 'второй пункт']
    VERSIONS.forEach((version, i) => {
      const n = i + 1
      const group = id('8', n)
      doc(id('1', n), `Ведомость ${n}`, 1, group)
      doc(id('2', n), `Ведомость ${n}`, 2, group)
      sql(`insert into public.test_superseded values ('${id('2', n)}')`)
      parsed(id('1', n), version, `ключ ${n}`, { conditions: NOTES })
      // В заменённой — только перечень, без условий перед отметкой.
      parsed(id('2', n), version, `прежний ключ ${n}`, { conditions: ['!!!!!! Примечания из ВОР', 'пункт'] })
      doc(id('3', n), `Удалённая ${n}`, 1)
      parsed(id('3', n), 'bid:4', `соседний ключ ${n}`)
      archived(id('4', n), `Удалённая ${n}`, version, `архивный ключ ${n}`)
    })
    archived(id('4', 100), 'Без происхождения', null, 'без происхождения')
    doc(STALE, 'Не перечитана', 1)
    parsed(STALE, 'bid:5', 'stale', { error: 'stale:projection', conditions: NOTES })
    doc(BROKEN, 'Не разобрана', 1)
    parsed(BROKEN, 'bid:5', 'broken', { status: 'error', error: 'no_positions', conditions: [] })

    bodiesBefore = bodies()
    checkBefore = run(CHECK)
  })
  after(() => db?.stop())

  it('до миграции bid:5 закрыт во всех четырёх функциях, bid:4 открыт; проверка — FAIL, а не ошибка; 20270409 проходит', () => {
    assert.deepEqual(probe(), expected('bid:3', 'bid:4'))
    assert.match(checkBefore, /^FAIL /m)
    assert.equal(checkBefore.split('\n').filter((l) => /^(OK|FAIL) /.test(l)).length, 5, checkBefore)
    check0409()
  })

  it('после миграции открыты bid:4 и bid:5, bid:2 и пустая версия закрыты; повтор безопасен; проверка без FAIL; 20270409 проходит', () => {
    const data = stored()
    run(MIGRATION)
    run(MIGRATION)
    assert.deepEqual(probe(), expected('bid:3', 'bid:4', 'bid:5'))
    assert.deepEqual(stored(), data, 'данные не меняются')
    assert.equal(sql(`select coalesce(osp_private.bid_parser_known(null)::text, 'null')`), 'null')
    const out = run(CHECK)
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 5, out)
    assert.match(out, /разборов по версиям: .*bid:5 — \d+/)
    assert.equal(fs.readFileSync(CHECK_COPY, 'utf8'), fs.readFileSync(CHECK, 'utf8'))
    check0409()
  })

  it('откат при живых bid:5: строки — bid:4 без примечаний, позиции и parsed_at прежние, тела исходные; повторяется', () => {
    run(MIGRATION)
    sql(`insert into osp_meta.schema_migrations values ('${NAME}') on conflict do nothing`)
    const before = stored()
    const relabel = (row) => (row.source_version === 'bid:5' ? { ...row, source_version: 'bid:4' } : row)
    const cut = (row) => {
      if (row.source_version !== 'bid:5') return row
      const at = row.conditions.findIndex((line) => line.startsWith('!!!!!! '))
      return relabel(at < 0 ? row : { ...row, conditions: row.conditions.slice(0, at) })
    }
    const fiveFiles = before.files.filter((f) => f.source_version === 'bid:5')
    assert.equal(fiveFiles.length, 4, 'рабочая, заменённая, stale и неразобранная')
    assert.ok(before.archive.some((a) => a.source_version === 'bid:5'), 'есть архивная')

    run(ROLLBACK)
    const after = stored()
    assert.deepEqual(after, { files: before.files.map(cut), archive: before.archive.map(relabel) })
    assert.deepEqual(after.files.find((f) => f.s3_document_id === STALE).conditions, ['ГУ 5 %', 'Важно !!!!!! не отметка'])
    assert.deepEqual(after.files.find((f) => f.s3_document_id === id('2', 5)).conditions, [])
    assert.equal(after.files.find((f) => f.s3_document_id === STALE).error, 'stale:projection')
    assert.deepEqual(bodies(), bodiesBefore)
    assert.equal(sql(`select coalesce(to_regprocedure('osp_private.bid_parser_known(text)')::text, '')`), '')
    assert.equal(sql(`select count(*) from osp_meta.schema_migrations where name = '${NAME}'`), '0')
    // Бывшие bid:5 видны прежним телам — как bid:4.
    assert.deepEqual(probe(), expected('bid:3', 'bid:4', 'bid:5'))
    check0409()

    run(ROLLBACK)
    assert.deepEqual(stored(), after, 'повтор отката ничего не меняет')
    assert.deepEqual(bodies(), bodiesBefore)
    run(MIGRATION)
    assert.doesNotMatch(run(CHECK), /^FAIL/m)
  })
})
