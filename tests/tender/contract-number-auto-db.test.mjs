// Номер договора присваивает база (миграция 20270429_contract_number_auto, решения владельца 29.12.2026) на слепке схемы прода.
// Люди, объекты и подрядчики вымышленные. Одни и те же проверки — на двух стендах:
//   • «Supabase» — supabase/migrations/20270429…;
//   • «база Яндекса» — тот же слепок с заготовкой закрытой схемы, счётчик — по migration/yandex/20270110 (правила действуют и на
//     владельца), таблицы и функции — у учётки без прав суперпользователя, миграция — migration/yandex/20270429….
//     Это не копия прода: роли и загрузка настоящими инструментами переноса — блок «на копии прода» внизу (нужна копия).
// Что держит база:
//   • двое одновременно — разные номера; отменённая запись номер возвращает; у каждого кода свой счётчик;
//   • свой номер — только администратор; импорт — номера из файла; «Присвоить» — следующий номер, второй раз не выдаётся;
//   • полный номер не повторяется ни на одном пути, прежние повторы не мешают править другие поля;
//   • «Заключение ДП» и «Проверка ДП» — номер при подаче; отказ нумерации заявку не роняет; ДС — как раньше.
// Нужны Docker и psql. Страница — contract-numbering.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { fullNumberKey, moscowYear } from '../../src/utils/contractNumbering.js'

const NAME = '20270429_contract_number_auto'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270429.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const OWNER = 'num_owner'

const YEAR = moscowYear()
const YY = String(YEAR % 100).padStart(2, '0')
const no = (code, n) => `${code}-ДП-${YY}-${String(n).padStart(3, '0')}`

const U = {
  admin: '00000000-0000-4000-8000-0000000ca101',
  editor: '00000000-0000-4000-8000-0000000ca102', // правит реестр и доску
  author: '00000000-0000-4000-8000-0000000ca103', // только подаёт заявки
}
const O = {
  king: '00000000-0000-4000-8000-0000000ca201', enjoy: '00000000-0000-4000-8000-0000000ca202',
  bare: '00000000-0000-4000-8000-0000000ca203', req: '00000000-0000-4000-8000-0000000ca204',
  race: '00000000-0000-4000-8000-0000000ca205',
}
const CP = { a: '00000000-0000-4000-8000-0000000ca301', b: '00000000-0000-4000-8000-0000000ca302' }
// Договоры, внесённые до миграции: без номера, два с одним номером, номер по схеме, записанный с «№» и пробелами (счётчик его не видел).
const OLD = {
  empty: '00000000-0000-4000-8000-0000000ca401', twin1: '00000000-0000-4000-8000-0000000ca402', twin2: '00000000-0000-4000-8000-0000000ca403',
  loose: '00000000-0000-4000-8000-0000000ca404', gone: '00000000-0000-4000-8000-0000000ca405',
}
const PEOPLE = `
  insert into public.roles (key, label, is_system) values ('num_editor', 'Тест: реестр', false), ('num_author', 'Тест: подаёт заявки', false)
    on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('num_editor', 'contracts', true, true), ('num_editor', 'doc_check_requests', true, true),
    ('num_author', 'doc_check_requests', true, false), ('num_author', 'doc_check_requests_create', true, true)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'num-a@example.invalid', '{}'),
    ('${U.editor}', 'num_editor', true, false, 'Правкин П. П.', 'num-e@example.invalid', '{}'),
    ('${U.author}', 'num_author', true, false, 'Подающий П. П.', 'num-s@example.invalid', '{}');
  insert into public.objects (id, name, address, status, contract_code) values
    ('${O.king}', 'Тест: Кинг', 'А', 'main_construction', 'ТКИНГ'), ('${O.enjoy}', 'Тест: Инджой', 'Б', 'main_construction', 'ТИНДЖ'),
    ('${O.bare}', 'Тест: без кода', 'В', 'main_construction', null), ('${O.req}', 'Тест: заявки', 'Г', 'main_construction', 'ТЗАЯВ'),
    ('${O.race}', 'Тест: гонка', 'Д', 'main_construction', 'ТГОНК');
  insert into public.counterparties (id, name) values ('${CP.a}', 'ООО Тест Альфа'), ('${CP.b}', 'ООО Тест Бета');`
const LEGACY = `
  insert into public.contracts (id, record_type, object_id, counterparty_id, status, contract_number, deleted_at) values
    ('${OLD.empty}', 'dp', '${O.king}', '${CP.a}', 'in_work', null, null),
    ('${OLD.twin1}', 'dp', '${O.king}', '${CP.a}', 'in_work', 'СТАР-5', null),
    ('${OLD.twin2}', 'dp', '${O.enjoy}', '${CP.b}', 'in_work', '№ стар - 5', null),
    ('${OLD.loose}', 'dp', '${O.enjoy}', '${CP.b}', 'in_work', '№ ТИНДЖ - ДП-${YY}-002', null),
    ('${OLD.gone}', 'dp', '${O.king}', '${CP.b}', 'in_work', 'УШЁЛ-1', now());`

// Номера для сверки ключа базы и страницы.
const SAMPLES = [
  'АЛИЯ-ДП-26-001', '№ алия-дп-26-1', ' АЛИЯ - ДП - 26 - 0001 ', 'CБ2-ДП-26-007', '«СБ2-ДП-26-7»', 'ЁЛКА-ДП-26-001', '№ ЁЛКА-ДП-26-001',
  'СУ10-ВЭЙВ-СП-Э1-25', 'cу10-вэйв-сп-э1-25', '5', '№5', '№ 5', '', ' ', 'б/н', 'Б/Н', 'б / н', 'бн', 'б.н.', 'б\\н', 'Без номера', 'без  номера',
  '-', '—', '– –', '№', 'б/н-1', 'БН-5', 'АЛИЯ-ДП-26-000', 'АЛИЯ-ДП-26-1234567', '15/26 от 01.02.2026', 'A\u200bB-1', 'А\u00a0В-1', "О'К-1", 'Ü-1',
]
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`

describe('Номер договора присваивает база: файлы миграции', () => {
  const body = (text) => text.slice(text.indexOf('\nDO $$'), text.indexOf('-- ── Права'))
  const fn = (p, name) => {
    const text = read(p)
    const from = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`)
    return text.slice(from, text.indexOf('\n$$;', from))
  }

  it('тело одно в обеих базах; файл Яндекса — без транзакции и ролей Supabase; служебные — с отметкой, чистые — без неё', () => {
    const a = read(SUPABASE)
    const b = read(YANDEX)
    assert.ok(body(b).length > 10000)
    assert.equal(body(a), body(b))
    const code = b.replace(/--.*$/gm, '')
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/)
    assert.doesNotMatch(b, /osp:allow/, 'страница новых таблиц и функций не вызывает')
    assert.equal((b.match(/SECURITY DEFINER\n {2}SET search_path = public, pg_temp\n {2}SET application_name = 'osp:internal'/g) || []).length, 5)
    assert.equal((b.match(/SET application_name/g) || []).length, 5)
  })

  it('откат возвращает прежние функции заявок слово в слово', () => {
    const before = [['dp_conclusion_contract_create', '20270226_registry_osp_lawyers'], ['doc_check_registry_doc_create', '20270228_doc_check_registry_docs'],
      ['doc_check_dp_conclusion_contract', '20270228_doc_check_registry_docs']]
    for (const [name, from] of before) assert.equal(fn(ROLLBACK, name), fn(file('migration', 'yandex', `${from}.sql`), name), name)
  })
})

// Слепок и миграции до этой. «База Яндекса»: заготовка закрытой схемы, счётчик с правилами на владельца, владелец — не суперпользователь.
function prepare(db, yandex) {
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  // Колонки доски «Нет визы ИВ» и «Отмена заявки».
  for (const m of ['20270407_doc_check_no_iv_visa.sql', '20270421_doc_check_cancelled.sql']) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  if (!yandex) return
  psqlAt(db.port, `
    CREATE SCHEMA IF NOT EXISTS osp_private;
    CREATE SCHEMA IF NOT EXISTS osp_meta;
    CREATE TABLE osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
      PRIMARY KEY (schema_name, table_name, policy_name));
    CREATE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' $$;
    CREATE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;
    CREATE ROLE ${OWNER} LOGIN NOSUPERUSER;
    GRANT USAGE ON SCHEMA osp_private, osp_meta, auth TO ${OWNER}, authenticated;
    GRANT SELECT, INSERT, UPDATE ON osp_meta.policy_roles TO ${OWNER};
    GRANT CREATE, USAGE ON SCHEMA public TO ${OWNER};
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO ${OWNER};
    GRANT ALL ON ALL TABLES IN SCHEMA auth TO ${OWNER};`)
  psqlAt(db.port, `set application_name = 'osp:internal'; begin; ${read(file('migration', 'yandex', '20270110_contract_number_scheme.sql'))}; commit;`)
  psqlAt(db.port, `DO $own$ DECLARE r record; BEGIN
    FOR r IN SELECT c.oid::regclass AS n FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') LOOP
      EXECUTE format('ALTER TABLE %s OWNER TO ${OWNER}', r.n); END LOOP;
    FOR r IN SELECT p.oid::regprocedure AS n FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
      EXECUTE format('ALTER FUNCTION %s OWNER TO ${OWNER}', r.n); END LOOP;
  END $own$`)
}

for (const stand of [
  { title: 'Supabase', yandex: false, check: CHECK },
  { title: 'база Яндекса (заготовка)', yandex: true, check: YANDEX_CHECK },
]) {
  describe(`Номер договора присваивает база: ${stand.title}`, { skip: skipReason(), timeout: 900000 }, () => {
    let db
    let checkBefore = ''
    const sql = (text) => psqlAt(db.port, text)
    const session = (uid, text, end = 'commit') => `begin;
      set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
      set local role authenticated;
      ${text};
      ${end};`
    const as = (uid, text, end) => psqlAt(db.port, session(uid, text, end))
    const asAsync = (uid, text) => new Promise((resolve) => {
      const p = spawn('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1',
        '-c', session(uid, text)], { env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => { out += d })
      p.stderr.on('data', (d) => { err += d })
      p.on('close', (code) => resolve({ code, out: out.trim(), err }))
    })
    const apply = () => {
      if (!stand.yandex) return psqlAt(db.port, null, { file: SUPABASE })
      psqlAt(db.port, `set session authorization ${OWNER}; set application_name = 'osp:internal'; begin; ${read(YANDEX)}; commit;`)
      // На базе Яндекса страница и владелец — одна учётка; здесь запросы идут ролью authenticated, ключ номера считает она.
      return psqlAt(db.port, `grant execute on function public.contract_number_full_key(text), public.doc_check_number_key(text),
        public.doc_check_number_spaced(text), public.doc_check_number_clean(text) to authenticated`)
    }
    const values = (cols) => Object.values(cols).map((v) => (v === null ? 'null' : lit(v))).join(', ')
    const insert = (extra = {}, returning = 'contract_number') => {
      const cols = { record_type: 'dp', object_id: O.king, counterparty_id: CP.a, status: 'new_request', ...extra }
      return `insert into public.contracts (${Object.keys(cols).join(', ')}) values (${values(cols)}) returning ${returning}`
    }
    const update = (id, set) => `update public.contracts set ${set} where id = '${id}' returning concat_ws(' ', coalesce(contract_number, '—'), coalesce(number_source, '—'))`
    const both = `concat_ws(' ', coalesce(contract_number, '—'), coalesce(number_source, '—'))`
    const displayOf = (number) => sql(`select display_id from public.contracts where contract_number = ${lit(number)}`)
    const counter = (code) => Number(sql(`select coalesce((select last_number from public.contract_number_counters where code_key = ${lit(code)} and year = ${YEAR}), 0)`))
    const request = (uid, o) => as(uid, `insert into public.doc_check_requests (object_id, counterparty_id, doc_type, doc_number, status, sort_order)
      values (${o.object ? lit(o.object) : 'null'}, ${o.cp === null ? 'null' : lit(o.cp || CP.a)}, ${lit(o.type)}, ${o.number ? lit(o.number) : 'null'}, 'new', 1) returning id`)
    const docOf = (id, cols = both) => sql(`select ${cols} from public.contracts where doc_check_request_id = '${id}'`)
    const requestLog = (id) => sql(`select string_agg(description, ' | ' order by changed_at, id) from public.doc_check_request_audit_log
      where request_id = '${id}' and event_type in ('contract_created', 'registry_skipped')`)
    const contractLog = (id) => sql(`select l.description from public.contract_audit_log l join public.contracts c on c.id = l.contract_id
      where c.doc_check_request_id = '${id}' and l.event_type = 'created'`)

    before(() => {
      db = startSnapshot()
      prepare(db, stand.yandex)
      sql(PEOPLE)
      sql(LEGACY)
      checkBefore = psqlAt(db.port, null, { file: CHECK })
      apply()
    })
    after(() => db?.stop())

    it('проверка: до миграции — FAIL, а не ошибка; после — все OK; повтор безопасен; прежние договоры не меняются', () => {
      assert.match(checkBefore, /^FAIL /m)
      assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
      apply()
      const out = stand.yandex ? sql(read(stand.check)) : psqlAt(db.port, null, { file: stand.check })
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 9, out)
      assert.match(out, /без номера: 1 из 4; номеров, которые повторяются: 1/)
      assert.equal(sql(`select string_agg(${both}, ' | ' order by id) from public.contracts where id::text like '%ca40_'`),
        `— — | СТАР-5 — | № стар - 5 — | № ТИНДЖ - ДП-${YY}-002 — | УШЁЛ-1 —`)
    })

    it('ключ номера базы = ключ страницы', () => {
      for (const s of SAMPLES) {
        assert.equal(sql(`select coalesce(public.contract_number_full_key(${lit(s)}), '<null>')`), fullNumberKey(s) ?? '<null>', `номер «${s}»`)
      }
    })

    it('год номера — по Москве', () => {
      assert.equal(sql(`select public.contract_number_year('2026-12-31 20:59:59+00') || ' ' || public.contract_number_year('2026-12-31 21:00:00+00')`), '2026 2027')
    })

    it('новый договор: номер по схеме объекта; счётчики кодов независимы; занятый номер, записанный с «№», пропускается', () => {
      assert.equal(as(U.editor, insert({}, both)), `${no('ТКИНГ', 1)} scheme`)
      assert.equal(as(U.editor, insert({ object_id: O.enjoy }, both)), `${no('ТИНДЖ', 3)} scheme`, 'счётчик поднят до 002 миграцией')
      assert.equal(as(U.admin, insert({ contract_number: 'б/н' }, both)), `${no('ТКИНГ', 2)} scheme`, '«б/н» — номера нет')
      assert.equal(as(U.editor, insert({ contract_number: no('ТКИНГ', 1) }, both)), `${no('ТКИНГ', 3)} scheme`,
        'прежняя страница прислала номер по схеме — база выдаёт следующий, а не отказ')
      assert.equal(as(U.editor, insert({ object_id: O.bare }, both)), '— scheme', 'у объекта нет кода — договор без номера')
    })

    it('двое одновременно — разные номера; отменённая запись номер возвращает', async () => {
      const n = 8
      const runs = await Promise.all(Array.from({ length: n }, (_, i) => asAsync(i % 2 ? U.editor : U.admin,
        `with x as (${insert({ object_id: O.race })}) select contract_number from x; select pg_sleep(0.05)`)))
      assert.deepEqual(runs.map((r) => r.code), Array(n).fill(0), runs.map((r) => r.err).join('\n'))
      assert.deepEqual(runs.map((r) => r.out.split('\n')[0]).sort(), Array.from({ length: n }, (_, i) => no('ТГОНК', i + 1)))
      assert.equal(as(U.editor, insert({ object_id: O.race }), 'rollback'), no('ТГОНК', n + 1))
      assert.equal(as(U.editor, insert({ object_id: O.race })), no('ТГОНК', n + 1))
    })

    it('встречные записи — выдача и ручной номер с тем же ключом — не ждут друг друга намертво', async () => {
      const next = counter('ТГОНК') + 1
      const runs = await Promise.all([
        ...Array.from({ length: 4 }, () => asAsync(U.editor, insert({ object_id: O.race }))),
        asAsync(U.admin, insert({ object_id: O.race, contract_number: no('ТГОНК', next) })),
      ])
      assert.ok(runs.every((r) => !/deadlock/.test(r.err)), runs.map((r) => r.err).join('\n'))
      assert.ok(runs.slice(0, 4).every((r) => r.code === 0), 'выдача проходит всегда')
      const got = runs.filter((r) => r.code === 0).map((r) => r.out)
      assert.equal(new Set(got).size, got.length)
    })

    it('свой номер в новом договоре — только администратор; источник номера страница подделать не может', () => {
      assert.throws(() => as(U.editor, insert({ contract_number: 'СВОЙ-1' })), /Свой номер договора вписывает администратор/)
      assert.throws(() => as(U.editor, insert({ contract_number: no('ТИНДЖ', 77) })), /вписывает администратор/, 'номер по схеме чужого объекта')
      for (const source of ['manual', 'request', 'scheme']) {
        assert.throws(() => as(U.editor, insert({ contract_number: 'СВОЙ-1', number_source: source })), /вписывает администратор/, source)
      }
      assert.equal(as(U.admin, insert({ contract_number: 'СВОЙ-1' }, both)), 'СВОЙ-1 manual')
      assert.throws(() => as(U.admin, insert({ contract_number: ' № свой-1' })), new RegExp(`Номер «№ свой-1» уже есть у договора ID ${displayOf('СВОЙ-1')}\\. `))
    })

    it('импорт: номер из файла — у любого, кто правит реестр; пустой остаётся пустым; повтор — отказ, в том числе внутри одной пачки', () => {
      assert.equal(as(U.editor, insert({ contract_number: 'ФАЙЛ-1', number_source: 'import' }, both)), 'ФАЙЛ-1 import')
      assert.equal(as(U.editor, insert({ number_source: 'import' }, both)), '— import')
      assert.equal(as(U.editor, insert({ contract_number: 'б/н', number_source: 'import' }, both)), 'б/н import')
      assert.equal(as(U.editor, insert({ contract_number: 'б/н', number_source: 'import' }, both)), 'б/н import', 'второй «б/н» — не повтор')
      assert.throws(() => as(U.editor, insert({ contract_number: 'файл - 1', number_source: 'import' })), /уже есть у договора ID/)
      assert.throws(() => as(U.editor, `insert into public.contracts (record_type, object_id, status, contract_number, number_source) values
        ('dp', '${O.king}', 'in_work', 'ПАЧКА-1', 'import'), ('dp', '${O.king}', 'in_work', 'пачка-1', 'import')`), /уже есть у договора ID/)
    })

    it('правка: номер, присвоенный базой, меняет только администратор; другие поля — все; импортированный и прежний номер — все', () => {
      const id = as(U.editor, insert({}, 'id'))
      const own = sql(`select contract_number from public.contracts where id = '${id}'`)
      assert.equal(as(U.editor, update(id, `notes = 'правка', contract_number = '${own}', number_source = 'import'`)), `${own} scheme`, 'признак не сменить')
      for (const value of [`'ДРУГОЙ-1'`, 'null', `'${no('ТКИНГ', 500)}'`]) {
        assert.throws(() => as(U.editor, update(id, `contract_number = ${value}`)), /меняет администратор/, value)
      }
      assert.equal(as(U.admin, update(id, `contract_number = 'ДРУГОЙ-1'`)), 'ДРУГОЙ-1 manual')
      const imported = as(U.editor, insert({ contract_number: 'ФАЙЛ-2', number_source: 'import' }, 'id'))
      assert.equal(as(U.editor, update(imported, `contract_number = 'ФАЙЛ-3'`)), 'ФАЙЛ-3 import')
      assert.equal(as(U.editor, update(OLD.twin1, `contract_number = 'СТАР-6'`)), 'СТАР-6 —')
      as(U.editor, update(OLD.twin1, `contract_number = 'СТАР-7'`))
    })

    it('прежние повторы не мешают править другие поля; сменить номер на занятый нельзя', () => {
      sql(`alter table public.contracts disable trigger contracts_number_assign;
        update public.contracts set contract_number = 'СТАР-5' where id = '${OLD.twin1}';
        alter table public.contracts enable trigger contracts_number_assign`)
      assert.equal(as(U.editor, update(OLD.twin2, `notes = 'правка', contract_number = '№ стар - 5'`)), '№ стар - 5 —')
      assert.equal(as(U.editor, update(OLD.twin2, `contract_number = 'СТАР-5'`)), 'СТАР-5 —', 'тот же номер, записан иначе')
      assert.throws(() => as(U.editor, update(OLD.empty, `contract_number = 'стар-5'`)), /уже есть у договора ID/)
    })

    it('удалённые: номер не по схеме свободен, вернуть договор с занятым номером нельзя; номер по схеме занят навсегда', () => {
      assert.equal(as(U.admin, insert({ contract_number: 'УШЕЛ-1' }, both)), 'УШЕЛ-1 manual')
      assert.throws(() => as(U.editor, update(OLD.gone, 'deleted_at = null')), new RegExp(`уже есть у договора ID ${displayOf('УШЕЛ-1')}\\.`))
      const id = as(U.editor, insert({}, 'id'))
      const own = sql(`select contract_number from public.contracts where id = '${id}'`)
      as(U.editor, update(id, 'deleted_at = now()'))
      assert.throws(() => as(U.admin, insert({ contract_number: own })), /уже есть у договора ID \d+ \(в «Удалённых»\)/)
      assert.equal(as(U.editor, update(id, 'deleted_at = null')), `${own} scheme`)
    })

    it('«Присвоить»: договору без номера — следующий; второй раз не выдаётся; сменили объект — номер нового; нет кода — отказ', () => {
      const next = counter('ТКИНГ') + 1
      assert.equal(as(U.editor, update(OLD.empty, `contract_number = null, number_source = 'assign'`)), `${no('ТКИНГ', next)} scheme`)
      assert.equal(as(U.editor, update(OLD.empty, `contract_number = null, number_source = 'assign'`)), `${no('ТКИНГ', next)} scheme`)
      assert.equal(counter('ТКИНГ'), next)
      const enjoy = counter('ТИНДЖ') + 1
      assert.equal(as(U.editor, update(OLD.empty, `object_id = '${O.enjoy}', number_source = 'assign', contract_number = '${no('ТКИНГ', next)}'`)), `${no('ТИНДЖ', enjoy)} scheme`)
      const bare = as(U.editor, insert({ object_id: O.bare }, 'id'))
      assert.throws(() => as(U.editor, update(bare, `number_source = 'assign'`)), /у объекта нет кода/)
      assert.throws(() => as(U.editor, update(bare, `contract_number = 'СВОЙ-9'`)), /меняет администратор/, 'номер ещё не выдан — вписать свой может администратор')
      const manual = as(U.admin, insert({ contract_number: 'СВОЙ-2' }, 'id'))
      assert.throws(() => as(U.editor, update(manual, `number_source = 'assign'`)), /меняет администратор/)
      assert.equal(sql(`select count(*) from public.contracts where number_source not in ('scheme', 'manual', 'request', 'import')`), '0')
    })

    it('«Присвоить» завершённому договору — отказ, номер не потрачен', () => {
      const id = sql(insert({ object_id: O.enjoy, number_source: 'import', status: 'completed' }, 'id'))
      const before = counter('ТИНДЖ')
      assert.throws(() => as(U.editor, update(id, `number_source = 'assign'`)), /завершён/)
      assert.equal(counter('ТИНДЖ'), before)
    })

    it('ДС: номер как раньше, по схеме не присваивается, с номерами договоров не сверяется', () => {
      const root = as(U.editor, insert({}, 'id'))
      const before = counter('ТКИНГ')
      assert.equal(as(U.editor, insert({ record_type: 'ds_extra', parent_contract_id: root, contract_number: '1' }, both)), '1 —')
      assert.equal(as(U.editor, insert({ record_type: 'ds_extra', parent_contract_id: root }, both)), '— —')
      assert.equal(as(U.editor, insert({ record_type: 'ds_extra', parent_contract_id: root, contract_number: 'СВОЙ-1' }, both)), 'СВОЙ-1 —')
      assert.equal(counter('ТКИНГ'), before)
    })

    it('без вошедшего (служебные задания) — без ограничений, но без повторов', () => {
      assert.equal(sql(insert({ contract_number: 'СЛУЖ-1' }, both)), 'СЛУЖ-1 —')
      assert.throws(() => sql(insert({ contract_number: 'служ-1' })), /уже есть у договора ID/)
    })

    it('«Заключение ДП»: номер — сразу при подаче, номер — в обеих «Историях»; нет кода или объекта — договор без номера и причина', () => {
      const id = request(U.author, { object: O.req, type: 'dp_conclusion', number: 'не переносится' })
      assert.equal(docOf(id), `${no('ТЗАЯВ', 1)} scheme`)
      assert.match(contractLog(id), new RegExp(`^Создан договор № ${no('ТЗАЯВ', 1)} автоматически: подана заявка «Заключение ДП» ID \\d+; номер присвоен по схеме объекта`))
      assert.match(requestLog(id), new RegExp(`^Договор создан в «Реестре по договорам»: ID \\d+, № ${no('ТЗАЯВ', 1)}$`))
      const bare = request(U.author, { object: O.bare, type: 'dp_conclusion' })
      assert.equal(docOf(bare), '— scheme')
      assert.match(contractLog(bare), /^Создан договор \(без номера\) .*; номер не присвоен: у объекта нет кода/)
      assert.match(requestLog(bare), /, без номера; номер не присвоен: у объекта нет кода$/)
      const none = request(U.author, { object: null, type: 'dp_conclusion' })
      assert.match(requestLog(none), /, без номера; номер не присвоен: в заявке нет объекта$/)
    })

    it('«Проверка ДП»: свободный номер документа — остаётся; пустой и «б/н» — по схеме; занятый — по схеме, номер документа в примечании', () => {
      const own = request(U.author, { object: O.req, type: 'dp', number: 'ДОК-1' })
      assert.equal(docOf(own), 'ДОК-1 request')
      assert.match(contractLog(own), /^Создан договор № ДОК-1 автоматически: подана заявка «Проверка ДП» ID \d+$/)
      const n = counter('ТЗАЯВ')
      const empty = request(U.author, { object: O.req, cp: CP.b, type: 'dp' })
      assert.equal(docOf(empty), `${no('ТЗАЯВ', n + 1)} scheme`)
      const taken = request(U.author, { object: O.king, cp: CP.b, type: 'dp', number: '№ док-1' })
      assert.match(docOf(taken), /^ТКИНГ-ДП-\d\d-\d{3} scheme$/)
      assert.match(docOf(taken, 'notes'), /№ в заявке: № док-1 — такой номер в реестре уже занят/)
      assert.match(requestLog(taken), /, № ТКИНГ-ДП-\d\d-\d{3}; номер из заявки «№ док-1» занят другим договором; номер присвоен по схеме объекта$/)
      const same = request(U.author, { object: O.req, type: 'dp', number: 'док - 1' })
      assert.equal(docOf(same), '', 'тот же объект, контрагент и номер — договор не создаётся, как раньше')
      assert.match(requestLog(same), /с тем же номером, объектом и контрагентом/)
      sql(`delete from public.contracts where doc_check_request_id = '${empty}'`)
      const bn = request(U.author, { object: O.req, cp: CP.b, type: 'dp', number: 'б/н' })
      assert.equal(docOf(bn), `${no('ТЗАЯВ', n + 2)} scheme`, 'номер удалённого снова не выдаётся')
    })

    it('номер из заявки правит только администратор; ДС из заявки находит договор по номеру, как раньше', () => {
      const dp = request(U.author, { object: O.enjoy, type: 'dp', number: 'ДЛЯДС-77' })
      const id = docOf(dp, 'id')
      assert.throws(() => as(U.editor, update(id, `contract_number = 'ДРУГОЙ-9'`)), /меняет администратор/)
      const ds = request(U.author, { object: O.enjoy, type: 'ds', number: 'ДС №3 к ДЛЯДС-77' })
      assert.equal(docOf(ds, `concat_ws(' ', record_type, contract_number, coalesce(number_source, '—'), parent_contract_id = '${id}')`), 'ds_extra 3 — t')
    })

    // Решение владельца 29.12.2026: раньше договор становился «В работе» при любом уходе заявки из «Новых».
    it('заявка ушла в «Отмену» или «Нет визы ИВ» — договор и ДС остаются «Новой заявкой»; потом взяли в работу — «В работе» с датой', () => {
      const state = (id) => docOf(id, `concat_ws(' ', status, coalesce(accepted_date::text, '—'))`)
      const move = (id, status) => as(U.editor, `update public.doc_check_requests set status = '${status}' where id = '${id}'`)
      const today = sql(`select (now() at time zone 'Europe/Moscow')::date`)
      const dpc = request(U.author, { object: O.req, type: 'dp_conclusion' })
      const base = request(U.author, { object: O.bare, cp: CP.b, type: 'dp', number: 'ОТМЕНА-1' })
      const ds = request(U.author, { object: O.bare, cp: CP.b, type: 'ds', number: 'ДС №4 к ОТМЕНА-1' })
      for (const [id, away] of [[dpc, 'cancelled'], [base, 'no_iv_visa'], [ds, 'cancelled']]) {
        assert.equal(state(id), 'new_request —')
        move(id, away)
        assert.equal(state(id), 'new_request —', away)
        move(id, 'new')
        move(id, away)
        move(id, 'in_progress')
        assert.equal(state(id), `in_work ${today}`)
        move(id, away)
        assert.equal(state(id), `in_work ${today}`, 'уже взятый в работу документ отмена не трогает')
      }
      // Документ создаётся по уже отменённой заявке (вид сменили на «Заключение ДП») — тоже «Новая заявка».
      const late = request(U.author, { object: null, cp: CP.a, type: 'ds' })
      assert.equal(docOf(late), '')
      as(U.editor, `update public.doc_check_requests set status = 'cancelled' where id = '${late}'`)
      as(U.editor, `update public.doc_check_requests set doc_type = 'dp_conclusion' where id = '${late}'`)
      assert.equal(state(late), 'new_request —')
      const out = stand.yandex ? sql(read(stand.check)) : psqlAt(db.port, null, { file: stand.check })
      assert.match(out, /^OK документов «В работе» по заявкам в «Отмене заявки» и «Нет визы ИВ»: 3 /m)
    })

    it('восстановили заявку, а номер её договора уже занят: заявка сохранена, договор — в «Удалённых», причина в «Истории»', () => {
      const dp = request(U.author, { object: O.enjoy, cp: CP.b, type: 'dp', number: 'ВЕРНИ-1' })
      as(U.editor, `update public.doc_check_requests set deleted_at = now() where id = '${dp}'`)
      as(U.admin, insert({ contract_number: 'ВЕРНИ-1' }))
      as(U.editor, `update public.doc_check_requests set deleted_at = null where id = '${dp}'`)
      assert.equal(sql(`select deleted_at is null from public.doc_check_requests where id = '${dp}'`), 't')
      assert.equal(docOf(dp, 'deleted_at is not null'), 't')
      assert.match(requestLog(dp), /остался в «Удалённых»: Номер «ВЕРНИ-1» уже есть у договора ID \d+/)
    })

    it('сбой нумерации заявку не роняет', () => {
      sql(`alter table public.contract_number_counters add constraint num_break check (code_key <> 'ТЗАЯВ') not valid`)
      try {
        for (const type of ['dp_conclusion', 'dp']) {
          const id = request(U.author, { object: O.req, type })
          assert.match(id, /^[0-9a-f-]{36}$/)
          assert.match(requestLog(id), /^В «Реестр по договорам» не внесена: /)
        }
      } finally {
        sql('alter table public.contract_number_counters drop constraint num_break')
      }
    })

    it('откат: номера остаются, договоры из заявок снова без номера, свой номер вписывает любой; миграция встаёт снова', () => {
      const before = sql(`select count(*) || ' ' || count(contract_number) from public.contracts`)
      psqlAt(db.port, null, { file: ROLLBACK })
      psqlAt(db.port, null, { file: ROLLBACK })
      assert.equal(sql(`select count(*) || ' ' || count(contract_number) from public.contracts`), before)
      assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'contracts' and column_name in ('number_source', 'number_key')`), '0')
      const id = request(U.author, { object: O.req, type: 'dp_conclusion' })
      assert.equal(docOf(id, `coalesce(contract_number, 'без номера')`), 'без номера')
      assert.equal(as(U.editor, insert({ contract_number: 'ОТКАТ-1' })), 'ОТКАТ-1')
      apply()
      assert.equal(sql(`select ${both} from public.contracts where contract_number = 'ОТКАТ-1'`), 'ОТКАТ-1 —')
      assert.match(as(U.editor, insert()), /^ТКИНГ-ДП-/)
    })
  })
}

describe('Номер договора присваивает база: на копии прода (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db
  let tmp
  let applied = ''
  const internal = (text) => db.sql(text, { appName: 'osp:internal' })
  const as = (sub, text) => db.sql(`begin;
    select set_config('request.jwt.claims', '${JSON.stringify({ osp_role: 'authenticated', sub })}', true);
    ${text};
    commit;`, { appName: 'osp-test' }).split('\n').filter((l) => l !== '' && !/^\{/.test(l)).join('\n')

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-number-auto-'))
    db = startSingleOwner(latestVerifiedCopy())
    const res = spawnSync('bash', [file('migration', 'target', 'migrate.sh'), db.envFile, '--yes'], {
      encoding: 'utf8', cwd: ROOT, timeout: 20 * 60 * 1000,
      env: { ...process.env, PROBE_REPORT_DIR: path.join(tmp, 'reports'), BACKUP_OUT_DIR: path.join(tmp, 'exports'), PROBE_CONNECT_TIMEOUT: '5' } })
    applied = res.stdout + res.stderr
    assert.equal(res.status, 0, applied)
    internal(PEOPLE)
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('миграция применилась с проверкой прав; сотрудник получает номер, свой — отказ, повтор — отказ', () => {
    assert.match(applied, new RegExp(`OK ${NAME}: применена`))
    const row = (extra = '', value = '') => `insert into public.contracts (record_type, object_id, status${extra}) values ('dp', '${O.king}', 'new_request'${value}) returning contract_number`
    assert.equal(as(U.admin, row()), no('ТКИНГ', 1))
    assert.equal(as(U.admin, row(', contract_number', `, 'КОПИЯ-1'`)), 'КОПИЯ-1')
    assert.throws(() => as(U.admin, row(', contract_number', `, 'копия-1'`)), /уже есть у договора ID/)
  })
})
