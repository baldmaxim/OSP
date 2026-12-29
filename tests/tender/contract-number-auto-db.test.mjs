// Номера договоров присваивает база (миграция 20270431_contract_number_auto, решения владельца 29 и 30.12.2026) на слепке схемы прода.
// Люди, объекты и подрядчики вымышленные. Одни и те же проверки — на двух стендах:
//   • «Supabase» — supabase/migrations/20270431…;
//   • «база Яндекса» — тот же слепок с заготовкой закрытой схемы, счётчик — по migration/yandex/20270110 (правила действуют и на
//     владельца), таблицы и функции — у учётки без прав суперпользователя, миграция — migration/yandex/20270431….
//     Это не копия прода: роли и загрузка настоящими инструментами переноса — блок «на копии прода» внизу (нужна копия).
// Что держит база:
//   • вид договора — подряд (ДП), реализация (ДР), аренда (ДА), услуги (ДУ); у каждого вида на объекте свой счётчик;
//   • прежняя страница (без вида) — подряд; из заявки с неизвестным видом — без вида и номера, вид выбирают в реестре;
//   • двое одновременно — разные номера; отменённая запись номер возвращает;
//   • свой номер — только администратор; импорт — номера из файла; «Присвоить» — следующий номер, второй раз не выдаётся;
//   • полный номер не повторяется ни на одном пути, прежние повторы не мешают править другие поля;
//   • заявки на заключение и проверку — номер при подаче; отказ нумерации заявку не роняет; ДС — как раньше.
// Миграция стоит на 20270430 (шесть типов документа). Нужны Docker и psql. Страница — contract-numbering.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import * as page from '../../src/utils/contractNumbering.js'

const { fullNumberKey, moscowYear } = page

const NAME = '20270431_contract_number_auto'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270431.sql')
const TYPES_ROLLBACK = file('migration', 'rollback', '20270430_doc_check_doc_types_rollback.sql')
// Миграции доски после списка кандидатов: статусы, смена контрагента (только в базе Яндекса), поводы окон — на них стоит 20270430.
const BOARD = [['supabase', 'migrations', '20270407_doc_check_no_iv_visa.sql'], ['migration', 'yandex', '20270419_doc_check_contract_party.sql'],
  ['supabase', 'migrations', '20270421_doc_check_cancelled.sql'], ['supabase', 'migrations', '20270426_doc_check_alert_reasons.sql']]
const TYPES_MIGRATION = file('supabase', 'migrations', '20270430_doc_check_doc_types.sql')
// Прежние проверки прода по тем же таблицам и функциям: миграция не должна уронить ни одну строку.
const EARLIER = ['20270110', '20270219', '20270221', '20270225', '20270226', '20270228', '20270426', '20270430']
  .map((v) => file('migration', 'backup', 'checks', `${v}.sql`))
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const OWNER = 'num_owner'

const YEAR = moscowYear()
const YY = String(YEAR % 100).padStart(2, '0')
const no = (code, n, mark = 'ДП') => `${code}-${mark}-${YY}-${String(n).padStart(3, '0')}`
const MARKS = { podryad: 'ДП', sale: 'ДР', lease: 'ДА', service: 'ДУ' }

const U = {
  admin: '00000000-0000-4000-8000-0000000ca101',
  editor: '00000000-0000-4000-8000-0000000ca102', // правит реестр и доску
  author: '00000000-0000-4000-8000-0000000ca103', // только подаёт заявки
  viewer: '00000000-0000-4000-8000-0000000ca104', // сотрудник: реестр только смотрит
  contractor: '00000000-0000-4000-8000-0000000ca105', // подрядчик
}
const O = {
  king: '00000000-0000-4000-8000-0000000ca201', enjoy: '00000000-0000-4000-8000-0000000ca202',
  bare: '00000000-0000-4000-8000-0000000ca203', req: '00000000-0000-4000-8000-0000000ca204',
  race: '00000000-0000-4000-8000-0000000ca205', kinds: '00000000-0000-4000-8000-0000000ca206',
  types: '00000000-0000-4000-8000-0000000ca207', imp: '00000000-0000-4000-8000-0000000ca208',
  cap: '00000000-0000-4000-8000-0000000ca209', gap: '00000000-0000-4000-8000-0000000ca210',
  yo: '00000000-0000-4000-8000-0000000ca211', dup: '00000000-0000-4000-8000-0000000ca212',
  access: '00000000-0000-4000-8000-0000000ca213', seed: '00000000-0000-4000-8000-0000000ca214',
  series: '00000000-0000-4000-8000-0000000ca215', limit: '00000000-0000-4000-8000-0000000ca216',
}
const CP = { a: '00000000-0000-4000-8000-0000000ca301', b: '00000000-0000-4000-8000-0000000ca302' }
// Договоры, внесённые до миграции: без номера, два с одним номером, номер по схеме, записанный с «№» и пробелами (счётчик его не видел).
const OLD = {
  empty: '00000000-0000-4000-8000-0000000ca401', twin1: '00000000-0000-4000-8000-0000000ca402', twin2: '00000000-0000-4000-8000-0000000ca403',
  loose: '00000000-0000-4000-8000-0000000ca404', gone: '00000000-0000-4000-8000-0000000ca405',
  sale: '00000000-0000-4000-8000-0000000ca406',
}
const PEOPLE = `
  insert into public.roles (key, label, is_system) values ('num_editor', 'Тест: реестр', false), ('num_author', 'Тест: подаёт заявки', false),
    ('num_viewer', 'Тест: смотрит реестр', false)
    on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('num_editor', 'contracts', true, true), ('num_editor', 'doc_check_requests', true, true),
    ('num_author', 'doc_check_requests', true, false), ('num_author', 'doc_check_requests_create', true, true),
    ('num_viewer', 'contracts', true, false)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'num-a@example.invalid', '{}'),
    ('${U.editor}', 'num_editor', true, false, 'Правкин П. П.', 'num-e@example.invalid', '{}'),
    ('${U.author}', 'num_author', true, false, 'Подающий П. П.', 'num-s@example.invalid', '{}'),
    ('${U.viewer}', 'num_viewer', true, false, 'Смотрящий С. С.', 'num-v@example.invalid', '{}');
  insert into public.objects (id, name, address, status, contract_code) values
    ('${O.king}', 'Тест: Кинг', 'А', 'main_construction', 'ТКИНГ'), ('${O.enjoy}', 'Тест: Инджой', 'Б', 'main_construction', 'ТИНДЖ'),
    ('${O.bare}', 'Тест: без кода', 'В', 'main_construction', null), ('${O.req}', 'Тест: заявки', 'Г', 'main_construction', 'ТЗАЯВ'),
    ('${O.race}', 'Тест: гонка', 'Д', 'main_construction', 'ТГОНК'),
    ('${O.kinds}', 'Тест: виды', 'Е', 'main_construction', 'ТВИДЫ'), ('${O.types}', 'Тест: типы заявок', 'Ж', 'main_construction', 'ТТИП'),
    ('${O.imp}', 'Тест: импорт', 'З', 'main_construction', 'ТИМП'),
    ('${O.cap}', 'Тест: дальние номера', 'И', 'main_construction', 'ТПОТОЛ'), ('${O.gap}', 'Тест: полоса', 'К', 'main_construction', 'ТПОЛОС'),
    ('${O.yo}', 'Тест: ё', 'Л', 'main_construction', 'ТЁЛКА'), ('${O.dup}', 'Тест: дубли', 'М', 'main_construction', 'ТДУБЛ'),
    ('${O.access}', 'Тест: доступ', 'Н', 'main_construction', 'ТДОСТ'), ('${O.seed}', 'Тест: прежние номера', 'О', 'main_construction', 'ТЗАЛИВ'),
    ('${O.series}', 'Тест: серии', 'П', 'main_construction', 'ТСЕРИЯ'),
    ('${O.limit}', 'Тест: предел соседей', 'Р', 'main_construction', 'ТПРЕДЕЛ');
  insert into public.counterparties (id, name) values ('${CP.a}', 'ООО Тест Альфа'), ('${CP.b}', 'ООО Тест Бета');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id) values
    ('${U.contractor}', 'contractor', true, false, 'Подрядный П. П.', 'num-c@example.invalid', '${CP.a}');`
const LEGACY = `
  insert into public.contracts (id, record_type, object_id, counterparty_id, status, contract_number, deleted_at) values
    ('${OLD.empty}', 'dp', '${O.king}', '${CP.a}', 'in_work', null, null),
    ('${OLD.twin1}', 'dp', '${O.king}', '${CP.a}', 'in_work', 'СТАР-5', null),
    ('${OLD.twin2}', 'dp', '${O.enjoy}', '${CP.b}', 'in_work', '№ стар - 5', null),
    ('${OLD.loose}', 'dp', '${O.enjoy}', '${CP.b}', 'in_work', '№ ТИНДЖ - ДП-${YY}-002', null),
    ('${OLD.gone}', 'dp', '${O.king}', '${CP.b}', 'in_work', 'УШЁЛ-1', now()),
    ('${OLD.sale}', 'dp', '${O.enjoy}', '${CP.b}', 'in_work', '№ ТИНДЖ - ДР-${YY}-004', null);
  insert into public.contracts (record_type, object_id, status, contract_number) values
    ('dp', '${O.seed}', 'in_work', '№ ТЗАЛИВ-ДП-${YY}-005'), ('dp', '${O.seed}', 'in_work', '№ ТЗАЛИВ-ДП-${YY}-105'),
    ('dp', '${O.seed}', 'in_work', '№ ТЗАЛИВ-ДП-${YY}-206'), ('dp', '${O.seed}', 'in_work', '№ ТЗАЛИВ-ДП-${YY}-202601'),
    ('dp', '${O.seed}', 'in_work', 'X|${YEAR}|0');
  insert into public.contracts (record_type, object_id, status, contract_number)
    select 'dp', '${O.seed}', 'in_work', '№ ТЗАЛИВ-ДА-${YY}-' || g from generate_series(101, 116) g;`

// Номера для сверки ключа базы и страницы.
const SAMPLES = [
  'АЛИЯ-ДП-26-001', '№ алия-дп-26-1', ' АЛИЯ - ДП - 26 - 0001 ', 'CБ2-ДП-26-007', '«СБ2-ДП-26-7»', 'ЁЛКА-ДП-26-001', '№ ЁЛКА-ДП-26-001',
  'СУ10-ВЭЙВ-СП-Э1-25', 'cу10-вэйв-сп-э1-25', '5', '№5', '№ 5', '', ' ', 'б/н', 'Б/Н', 'б / н', 'бн', 'б.н.', 'б\\н', 'Без номера', 'без  номера',
  '-', '—', '– –', '№', 'б/н-1', 'БН-5', 'б/н от 01.02.2026', 'Без номера от 5 мая 2026 г.', 'б.н. от «05» мая 2026 года',
  'б/н от 2026-02-01', 'б/н от Альфы', '12 от 01.02.2026', '№ ЁЛКА-ДП-26-1', 'X|2026|0', '№ X | 2026 | 1', 'АЛИЯ-ДП-26-000', 'АЛИЯ-ДП-26-1234567', '15/26 от 01.02.2026', 'A\u200bB-1', 'А\u00a0В-1', "О'К-1", 'Ü-1',
]
// Номера других видов по схеме: ключ базы — «КОД/ДР|ГГГГ|N»; contract_number_key их не разбирает.
const KIND_SAMPLES = [
  ['АЛИЯ-ДР-26-001', 'АЛИЯ/ДР|2026|1'], ['№ алия-др-26-1', 'АЛИЯ/ДР|2026|1'], [' АЛИЯ - ДA - 26 - 0002 ', 'АЛИЯ/ДА|2026|2'],
  ['СБ2-ДУ-26-012', 'СБ2/ДУ|2026|12'], ['«CБ2-ДY-26-12»', 'СБ2/ДУ|2026|12'], ['ЗИЛ18-19-27-ДА-27-003', 'ЗИЛ18-19-27/ДА|2027|3'],
  ['ЁЛКА-ДР-26-001', 'ЁЛКА/ДР|2026|1'], ['№ ЁЛКА-ДР-26-001', 'ЁЛКА/ДР|2026|1'], ['АЛИЯ-ДР-26-000', 'АЛИЯ-ДР-26-000'],
  ['АЛИЯ-ДС-26-001', 'АЛИЯ-ДС-26-001'], ['X-ДР-ДП-26-1', 'Х-ДР|2026|1'],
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
    assert.equal((b.match(/SECURITY DEFINER\n {2}SET search_path = public, pg_temp\n {2}SET application_name = 'osp:internal'/g) || []).length, 7)
    assert.equal((b.match(/SET application_name/g) || []).length, 7)
  })

  it('откат возвращает триггер счётчика 20270110 слово в слово', () => {
    const name = 'contracts_number_counter'
    assert.equal(fn(ROLLBACK, name), fn(file('migration', 'yandex', '20270110_contract_number_scheme.sql'), name))
  })

  it('PostgREST перечитывает схему после миграции и отката', () => {
    for (const p of [SUPABASE, ROLLBACK]) assert.match(read(p), /\nNOTIFY pgrst, 'reload schema';\nCOMMIT;/, p)
  })

  it('откат возвращает функции заявок 20270430 слово в слово', () => {
    for (const name of ['dp_conclusion_contract_create', 'doc_check_registry_doc_create', 'doc_check_dp_conclusion_contract']) {
      assert.equal(fn(ROLLBACK, name), fn(file('migration', 'yandex', '20270430_doc_check_doc_types.sql'), name), name)
    }
  })
})

// Слепок и миграции до этой. «База Яндекса»: заготовка закрытой схемы, счётчик с правилами на владельца, владелец — не суперпользователь.
function prepare(db, yandex) {
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  for (const m of BOARD) psqlAt(db.port, null, { file: file(...m) })
  // Без шести типов документа (20270430) миграция не ставится.
  assert.throws(() => psqlAt(db.port, null, { file: SUPABASE }), /сначала 20270430_doc_check_doc_types/)
  psqlAt(db.port, null, { file: TYPES_MIGRATION })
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
    let earlierBefore = []
    const WAS = {} // заявки с архивными типами и их договоры, заведённые до миграции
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
    const checkOut = () => (stand.yandex ? sql(read(stand.check)) : psqlAt(db.port, null, { file: stand.check }))
    const earlierFails = () => EARLIER.flatMap((f) => psqlAt(db.port, null, { file: f }).split('\n')
      .filter((l) => l.startsWith('FAIL')).map((l) => `${path.basename(f)}: ${l}`))
    const values = (cols) => Object.values(cols).map((v) => (v === null ? 'null' : lit(v))).join(', ')
    const insert = (extra = {}, returning = 'contract_number') => {
      const cols = { record_type: 'dp', object_id: O.king, counterparty_id: CP.a, status: 'new_request', ...extra }
      return `insert into public.contracts (${Object.keys(cols).join(', ')}) values (${values(cols)}) returning ${returning}`
    }
    const both = `concat_ws(' ', coalesce(contract_number, '—'), coalesce(number_source, '—'))`
    const triple = `concat_ws(' ', coalesce(contract_number, '—'), coalesce(number_source, '—'), coalesce(contract_kind, '—'))`
    const update = (id, set, returning = both) => `update public.contracts set ${set} where id = '${id}' returning ${returning}`
    // «Присвоить» со страницы: номер — в той же записи, вид — по желанию.
    const assign = (id, set = '') => update(id, `number_source = 'assign', contract_number = contract_number${set && `, ${set}`}`, triple)
    const displayOf = (number) => sql(`select display_id from public.contracts where contract_number = ${lit(number)}`)
    const counter = (code, year = YEAR) => Number(sql(`select coalesce((select last_number from public.contract_number_counters where code_key = ${lit(code)} and year = ${year}), 0)`))
    const request = (uid, o) => as(uid, `insert into public.doc_check_requests (object_id, counterparty_id, doc_type, doc_number, status, sort_order)
      values (${o.object ? lit(o.object) : 'null'}, ${o.cp === null ? 'null' : lit(o.cp || CP.a)}, ${lit(o.type)}, ${o.number ? lit(o.number) : 'null'}, 'new', 1) returning id`)
    const docOf = (id, cols = both) => sql(`select ${cols} from public.contracts where doc_check_request_id = '${id}'`)
    const requestLog = (id) => sql(`select string_agg(description, ' | ' order by changed_at, id) from public.doc_check_request_audit_log
      where request_id = '${id}' and event_type in ('contract_created', 'registry_skipped')`)
    const contractLog = (id, event = 'created') => sql(`select l.description from public.contract_audit_log l join public.contracts c on c.id = l.contract_id
      where c.doc_check_request_id = '${id}' and l.event_type = '${event}'`)
    const retype = (id, type) => as(U.editor, `update public.doc_check_requests set doc_type = '${type}' where id = '${id}'`)

    before(() => {
      db = startSnapshot()
      prepare(db, stand.yandex)
      sql(PEOPLE)
      sql(LEGACY)
      // Заявки прежних типов, поданные до «Типов документа»: их договоры — без номера и без вида.
      sql('alter table public.doc_check_requests disable trigger doc_check_type_archived')
      WAS.conclusion = request(U.author, { object: O.req, type: 'dp_conclusion' })
      WAS.check = request(U.author, { object: O.req, cp: CP.b, type: 'dp', number: 'АРХИВ-1' })
      WAS.other = request(U.author, { object: O.req, type: 'dp_conclusion' })
      sql('alter table public.doc_check_requests enable trigger doc_check_type_archived')
      checkBefore = psqlAt(db.port, null, { file: CHECK })
      earlierBefore = earlierFails()
      apply()
    })
    after(() => db?.stop())

    it('проверка: до миграции — FAIL, а не ошибка; после — все OK; повтор безопасен; прежние договоры без вида и номера', () => {
      assert.match(checkBefore, /^FAIL /m)
      assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
      const counters = () => sql(`select string_agg(code_key || year || '=' || last_number, ' ' order by code_key, year) from public.contract_number_counters`)
      const first = counters()
      apply()
      assert.equal(counters(), first, 'повторный прогон миграции счётчики не двигает')
      const out = checkOut()
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 13, out)
      assert.match(out, /без номера: 3 из 29; номеров, которые повторяются: 1/)
      assert.match(out, new RegExp(`больше счётчика: 1 \\(ТЗАЛИВ за ${YEAR} год — счётчик 105, наибольший номер 202601\\)`))
      assert.match(out, new RegExp(`на 100: 1 \\(ТЗАЛИВ за ${YEAR} год — 105 при договорах: 4\\)`))
      assert.equal(sql(`select string_agg(${both}, ' | ' order by id) from public.contracts where id::text like '%ca40_'`),
        `— — | СТАР-5 — | № стар - 5 — | № ТИНДЖ - ДП-${YY}-002 — | УШЁЛ-1 — | № ТИНДЖ - ДР-${YY}-004 —`)
      assert.equal(sql('select count(*) from public.contracts where contract_kind is not null'), '0')
      assert.equal(docOf(WAS.check), 'АРХИВ-1 —')
      assert.equal(counter('ТИНДЖ/ДР'), 4, 'номер реализации, вписанный раньше вручную, счётчик увидел')
      assert.equal(counter('ТЗАЛИВ'), 105, 'начальное заполнение: не дальше чем на 100 за шаг; 206 и 202601 — опечатки')
      assert.equal(counter('ТЗАЛИВ/ДА'), 116, 'начальное заполнение: серия, начатая не с 001')
    })

    it('прежние проверки прода (20270110…20270430) после миграции не получили ни одного нового FAIL', () => {
      assert.deepEqual(earlierFails().filter((l) => !earlierBefore.includes(l)), [])
    })

    it('ключ номера базы = ключ страницы', () => {
      for (const s of SAMPLES) {
        assert.equal(sql(`select coalesce(public.contract_number_full_key(${lit(s)}), '<null>')`), fullNumberKey(s) ?? '<null>', `номер «${s}»`)
      }
    })

    it('номера реализации, аренды и услуг разбирает только ключ полного номера', () => {
      for (const [number, key] of KIND_SAMPLES) {
        assert.equal(sql(`select public.contract_number_full_key(${lit(number)})`), key, `номер «${number}»`)
        if (!number.includes('-ДП-')) assert.equal(sql(`select coalesce(public.contract_number_key(${lit(number)}), '<null>')`), '<null>', number)
      }
    })

    it('ключ номера других видов — тот же, что у страницы', { skip: page.CONTRACT_KINDS ? false : 'в этой ветке у страницы ещё нет видов договора' }, () => {
      for (const [number, key] of KIND_SAMPLES) assert.equal(fullNumberKey(number), key, `номер «${number}»`)
    })

    it('год номера — по Москве; в новом году счётчик каждого вида начинается с 001', () => {
      assert.equal(sql(`select public.contract_number_year('2026-12-31 20:59:59+00') || ' ' || public.contract_number_year('2026-12-31 21:00:00+00')`), '2026 2027')
      sql(`insert into public.contract_number_counters (code_key, year, last_number) values ('ТКИНГ/ДА', ${YEAR - 1}, 40)`)
      assert.equal(as(U.editor, insert({ contract_kind: 'lease' })), no('ТКИНГ', 1, 'ДА'))
      assert.equal(counter('ТКИНГ/ДА', YEAR - 1), 40)
    })

    it('новый договор подряда: номер по схеме объекта; счётчики кодов независимы; занятый номер, записанный с «№», пропускается', () => {
      assert.equal(as(U.editor, insert({ contract_kind: 'podryad' }, triple)), `${no('ТКИНГ', 1)} scheme podryad`)
      assert.equal(as(U.editor, insert({ object_id: O.enjoy, contract_kind: 'podryad' }, both)), `${no('ТИНДЖ', 3)} scheme`, 'счётчик поднят до 002 миграцией')
      assert.equal(as(U.admin, insert({ contract_number: 'б/н' }, both)), `${no('ТКИНГ', 2)} scheme`, '«б/н» — номера нет')
      assert.equal(as(U.editor, insert({ object_id: O.bare }, triple)), '— scheme podryad', 'у объекта нет кода — договор без номера')
      assert.equal(as(U.editor, insert({ object_id: O.enjoy, contract_kind: 'sale' })), no('ТИНДЖ', 5, 'ДР'))
    })

    it('прежняя страница (вида не присылает) — договор подряда; подделать «договор из заявки» без вида нельзя', () => {
      assert.equal(as(U.editor, insert({ contract_number: no('ТКИНГ', 1) }, triple)), `${no('ТКИНГ', 3)} scheme podryad`,
        'прежняя страница прислала номер по схеме — база выдаёт следующий, а не отказ')
      assert.equal(as(U.admin, insert({ contract_number: 'СТРАНИЦА-1' }, triple)), 'СТРАНИЦА-1 manual podryad')
      // Заявка, у которой документа реестра нет, — вставить договор с её номером может тот, кто правит реестр.
      const free = request(U.author, { object: null, cp: null, type: 'check_ds' })
      assert.equal(docOf(free), '')
      assert.equal(as(U.editor, insert({ object_id: O.types, doc_check_request_id: free }, 'contract_kind')), 'podryad')
      sql(`delete from public.contracts where doc_check_request_id = '${free}'`)
      assert.throws(() => as(U.editor, insert({ contract_kind: 'other' })), /contracts_contract_kind_check/)
    })

    it('четыре вида по одному объекту — четыре независимых счётчика', () => {
      for (const n of [1, 2]) {
        for (const [kind, mark] of Object.entries(MARKS)) {
          assert.equal(as(U.editor, insert({ object_id: O.kinds, contract_kind: kind }, triple)), `${no('ТВИДЫ', n, mark)} scheme ${kind}`)
        }
      }
      assert.equal(sql(`select string_agg(code_key || '=' || last_number, ' ' order by code_key collate "C") from public.contract_number_counters
        where code_key like 'ТВИДЫ%' and year = ${YEAR}`), 'ТВИДЫ=2 ТВИДЫ/ДА=2 ТВИДЫ/ДР=2 ТВИДЫ/ДУ=2')
      for (const bad of ['ТВИДЫ/ДП', 'ТВИДЫ/ЗЗ', 'ТВИДЫ/ДР/ДА', '/ДР', 'ТВ ИДЫ', 'ТВ ИДЫ/ДУ']) {
        assert.throws(() => sql(`insert into public.contract_number_counters (code_key, year, last_number) values (${lit(bad)}, ${YEAR}, 1)`),
          /contract_number_counters_code_key_check/, bad)
      }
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

    it('два одновременных сохранения одного вида — разные номера; отменённая запись номер возвращает', async () => {
      // Первая запись держит счётчик секунду: вторая начинается при ней и ждёт.
      const pair = (kind) => Promise.all([U.editor, U.admin].map((uid) => asAsync(uid,
        `with x as (${insert({ object_id: O.race, contract_kind: kind })}) select contract_number from x; select pg_sleep(1)`)))
      for (const kind of ['sale', 'lease', 'service']) {
        const runs = await pair(kind)
        assert.deepEqual(runs.map((r) => r.code), [0, 0], runs.map((r) => r.err).join('\n'))
        assert.deepEqual(runs.map((r) => r.out.split('\n')[0]).sort(), [no('ТГОНК', 1, MARKS[kind]), no('ТГОНК', 2, MARKS[kind])], kind)
      }
      assert.equal(as(U.editor, insert({ object_id: O.race, contract_kind: 'sale' }), 'rollback'), no('ТГОНК', 3, 'ДР'))
      assert.equal(as(U.editor, insert({ object_id: O.race, contract_kind: 'sale' })), no('ТГОНК', 3, 'ДР'))
    })

    it('встречные записи — выдача и ручной номер с тем же ключом — не ждут друг друга намертво', async () => {
      for (const [kind, key, mark] of [['podryad', 'ТГОНК', 'ДП'], ['sale', 'ТГОНК/ДР', 'ДР']]) {
        const next = counter(key) + 1
        const runs = await Promise.all([
          ...Array.from({ length: 4 }, () => asAsync(U.editor, insert({ object_id: O.race, contract_kind: kind }))),
          asAsync(U.admin, insert({ object_id: O.race, contract_kind: kind, contract_number: no('ТГОНК', next, mark) })),
        ])
        assert.ok(runs.every((r) => !/deadlock/.test(r.err)), runs.map((r) => r.err).join('\n'))
        assert.ok(runs.slice(0, 4).every((r) => r.code === 0), 'выдача проходит всегда')
        const got = runs.filter((r) => r.code === 0).map((r) => r.out)
        assert.equal(new Set(got).size, got.length)
      }
    })

    it('свой номер в новом договоре — только администратор; источник номера страница подделать не может', () => {
      assert.throws(() => as(U.editor, insert({ contract_number: 'СВОЙ-1' })), /Свой номер договора вписывает администратор/)
      assert.throws(() => as(U.editor, insert({ contract_number: no('ТИНДЖ', 77) })), /вписывает администратор/, 'номер по схеме чужого объекта')
      assert.throws(() => as(U.editor, insert({ contract_kind: 'sale', contract_number: no('ТКИНГ', 77) })), /вписывает администратор/, 'номер другого вида')
      assert.equal(as(U.editor, insert({ contract_kind: 'service', contract_number: no('ТКИНГ', 77, 'ДУ') }, triple)),
        `${no('ТКИНГ', 1, 'ДУ')} scheme service`, 'номер своего объекта и вида — просьба присвоить')
      for (const source of ['manual', 'request', 'scheme']) {
        assert.throws(() => as(U.editor, insert({ contract_number: 'СВОЙ-1', number_source: source })), /вписывает администратор/, source)
      }
      assert.equal(as(U.admin, insert({ contract_number: 'СВОЙ-1' }, both)), 'СВОЙ-1 manual')
      assert.throws(() => as(U.admin, insert({ contract_number: ' № свой-1' })), new RegExp(`Номер «№ свой-1» уже есть у договора ID ${displayOf('СВОЙ-1')}\\. `))
    })

    it('полный номер не повторяется и между видами: записанный иначе, латиницей, под другим видом — отказ; разные метки — разные номера', () => {
      assert.equal(as(U.admin, insert({ contract_kind: 'sale', contract_number: 'ПОВТОР-ДР-26-001' }, triple)), 'ПОВТОР-ДР-26-001 manual sale')
      for (const [kind, number] of [['sale', 'повтор - др-26-1'], ['podryad', '№ ПОВТОР-ДР-26-001'], ['lease', 'ПOBTOP-ДP-26-001']]) {
        assert.throws(() => as(U.admin, insert({ contract_kind: kind, contract_number: number })), /уже есть у договора ID/, number)
      }
      for (const mark of ['ДП', 'ДА', 'ДУ']) as(U.admin, insert({ contract_number: `ПОВТОР-${mark}-26-001` }))
      assert.equal(counter('ПОВТОР/ДР', 2026), 1, 'ручной номер по схеме двигает счётчик своего вида')
      const mine = as(U.editor, insert({ object_id: O.kinds, contract_kind: 'sale' }))
      assert.throws(() => as(U.admin, insert({ object_id: O.kinds, contract_number: mine })), /уже есть у договора ID/)
    })

    it('импорт: номер из файла, пустой остаётся пустым; вид — из файла или не указан; повтор — отказ, в том числе внутри одной пачки', () => {
      const imported = (extra) => as(U.editor, insert({ object_id: O.imp, number_source: 'import', ...extra }, triple))
      assert.equal(imported({ contract_number: 'ФАЙЛ-1' }), 'ФАЙЛ-1 import —')
      assert.equal(imported({ contract_number: 'ФАЙЛ-4', contract_kind: 'lease' }), 'ФАЙЛ-4 import lease')
      assert.equal(imported({}), '— import —')
      assert.equal(imported({ contract_kind: 'service' }), '— import service', 'пустой номер остаётся пустым и при известном виде')
      assert.equal(counter('ТИМП/ДУ'), 0)
      assert.equal(imported({ contract_number: 'б/н' }), 'б/н import —')
      assert.equal(imported({ contract_number: 'б/н' }), 'б/н import —', 'второй «б/н» — не повтор')
      assert.equal(imported({ contract_number: no('ТИМП', 7, 'ДР'), contract_kind: 'sale' }), `${no('ТИМП', 7, 'ДР')} import sale`)
      assert.equal(as(U.editor, insert({ object_id: O.imp, contract_kind: 'sale' })), no('ТИМП', 8, 'ДР'))
      assert.throws(() => imported({ contract_number: 'файл - 1' }), /уже есть у договора ID/)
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

    it('удалённые: номер не по схеме свободен, вернуть договор с занятым номером нельзя; номер по схеме любого вида занят навсегда', () => {
      assert.equal(as(U.admin, insert({ contract_number: 'УШЕЛ-1' }, both)), 'УШЕЛ-1 manual')
      assert.throws(() => as(U.editor, update(OLD.gone, 'deleted_at = null')), new RegExp(`уже есть у договора ID ${displayOf('УШЕЛ-1')}\\.`))
      for (const contract_kind of ['podryad', 'service']) {
        const id = as(U.editor, insert({ contract_kind }, 'id'))
        const own = sql(`select contract_number from public.contracts where id = '${id}'`)
        as(U.editor, update(id, 'deleted_at = now()'))
        assert.throws(() => as(U.admin, insert({ contract_number: own })), /уже есть у договора ID \d+ \(в «Удалённых»\)/)
        assert.equal(as(U.editor, update(id, 'deleted_at = null')), `${own} scheme`)
      }
    })

    it('«Присвоить» без вида — отказ «Выберите вид договора», номер не потрачен; вид можно выбрать той же записью', () => {
      const before = [counter('ТКИНГ'), counter('ТКИНГ/ДУ')]
      let code = ''
      try {
        as(U.editor, `do $t$ begin update public.contracts set number_source = 'assign', contract_number = null where id = '${OLD.empty}';
          exception when others then raise exception '% %', sqlstate, sqlerrm; end $t$`)
      } catch (e) { code = e.message }
      assert.match(code, /23514 Выберите вид договора/)
      assert.deepEqual([counter('ТКИНГ'), counter('ТКИНГ/ДУ')], before)
      assert.equal(as(U.editor, update(OLD.empty, `contract_kind = 'service'`, triple)), '— — service', 'сам выбор вида номера не даёт')
      assert.equal(as(U.editor, assign(OLD.empty)), `${no('ТКИНГ', before[1] + 1, 'ДУ')} scheme service`)
    })

    it('«Присвоить»: договору без номера — следующий; второй раз не выдаётся; сменили объект или вид — новый номер; нет кода — отказ', () => {
      const id = as(U.editor, insert({ number_source: 'import' }, 'id'))
      const next = counter('ТКИНГ') + 1
      assert.equal(as(U.editor, assign(id, `contract_kind = 'podryad'`)), `${no('ТКИНГ', next)} scheme podryad`)
      assert.equal(as(U.editor, assign(id)), `${no('ТКИНГ', next)} scheme podryad`)
      assert.equal(counter('ТКИНГ'), next)
      const enjoy = counter('ТИНДЖ') + 1
      assert.equal(as(U.editor, assign(id, `object_id = '${O.enjoy}'`)), `${no('ТИНДЖ', enjoy)} scheme podryad`)
      // Объект и вид сразу — одна выдача.
      const sale = counter('ТКИНГ/ДР') + 1
      assert.equal(as(U.editor, assign(id, `object_id = '${O.king}', contract_kind = 'sale'`)), `${no('ТКИНГ', sale, 'ДР')} scheme sale`)
      assert.equal(counter('ТИНДЖ'), enjoy)
      const bare = as(U.editor, insert({ object_id: O.bare }, 'id'))
      assert.throws(() => as(U.editor, assign(bare)), /у объекта нет кода/)
      assert.throws(() => as(U.editor, update(bare, `contract_number = 'СВОЙ-9'`)), /меняет администратор/, 'номер ещё не выдан — вписать свой может администратор')
      const manual = as(U.admin, insert({ contract_number: 'СВОЙ-2' }, 'id'))
      assert.throws(() => as(U.editor, assign(manual, `contract_kind = 'lease'`)), /меняет администратор/)
      assert.equal(sql(`select count(*) from public.contracts where number_source not in ('scheme', 'manual', 'request', 'import')`), '0')
    })

    it('смена вида номер не меняет; «Присвоить по новому виду» выдаёт номер нового вида, прежний снова не выдаётся', () => {
      const id = as(U.editor, insert({ object_id: O.kinds, contract_kind: 'podryad' }, 'id'))
      const own = sql(`select contract_number from public.contracts where id = '${id}'`)
      const counters = () => sql(`select string_agg(code_key || '=' || last_number, ' ' order by code_key collate "C") from public.contract_number_counters
        where code_key like 'ТВИДЫ%' and year = ${YEAR}`)
      const before = counters()
      for (const [uid, kind] of [[U.editor, 'sale'], [U.admin, 'lease'], [U.editor, 'service']]) {
        assert.equal(as(uid, update(id, `contract_kind = '${kind}'`, triple)), `${own} scheme ${kind}`)
      }
      assert.equal(as(U.editor, update(id, `contract_kind = 'sale', contract_number = '${own}', number_source = 'scheme', notes = 'правка'`, triple)), `${own} scheme sale`)
      assert.equal(counters(), before)
      assert.equal(as(U.editor, update(id, `notes = 'прежняя страница'`, triple)), `${own} scheme sale`, 'вид без присылки остаётся')
      const sale = counter('ТВИДЫ/ДР') + 1
      assert.equal(as(U.editor, assign(id)), `${no('ТВИДЫ', sale, 'ДР')} scheme sale`)
      assert.equal(as(U.editor, assign(id)), `${no('ТВИДЫ', sale, 'ДР')} scheme sale`)
      const podryad = counter('ТВИДЫ') + 1
      assert.equal(as(U.editor, assign(id, `contract_kind = 'podryad'`)), `${no('ТВИДЫ', podryad)} scheme podryad`)
      assert.notEqual(no('ТВИДЫ', podryad), own)
    })

    it('«Присвоить» завершённому договору — отказ, номер не потрачен', () => {
      const id = sql(insert({ object_id: O.enjoy, number_source: 'import', status: 'completed', contract_kind: 'podryad' }, 'id'))
      const before = counter('ТИНДЖ')
      assert.throws(() => as(U.editor, update(id, `number_source = 'assign'`)), /завершён/)
      assert.equal(counter('ТИНДЖ'), before)
    })

    it('ДС: номер как раньше, по схеме не присваивается, с номерами договоров не сверяется; вида нет', () => {
      const root = as(U.editor, insert({}, 'id'))
      const before = counter('ТКИНГ')
      const ds = (extra, returning = both) => as(U.editor, insert({ record_type: 'ds_extra', parent_contract_id: root, ...extra }, returning))
      assert.equal(ds({ contract_number: '1' }), '1 —')
      assert.equal(ds({}), '— —')
      assert.equal(ds({ contract_number: 'СВОЙ-1' }), 'СВОЙ-1 —')
      const id = ds({ contract_kind: 'sale' }, 'id')
      assert.equal(sql(`select coalesce(contract_kind, '—') from public.contracts where id = '${id}'`), '—')
      assert.equal(as(U.editor, update(id, `contract_kind = 'lease'`, `coalesce(contract_kind, '—')`)), '—')
      assert.equal(counter('ТКИНГ'), before)
    })

    it('без вошедшего (служебные задания) — без ограничений, но без повторов', () => {
      assert.equal(sql(insert({ contract_number: 'СЛУЖ-1' }, triple)), 'СЛУЖ-1 — podryad')
      assert.throws(() => sql(insert({ contract_number: 'служ-1' })), /уже есть у договора ID/)
    })

    it('каждый тип заявки → вид и номер: подряд — ДП, реализация — ДР, у «договора» и «прочего» вида и номера нет', () => {
      const want = {
        conclude_dp: `${no('ТТИП', counter('ТТИП') + 1)} scheme podryad`,
        check_sale: `${no('ТТИП', counter('ТТИП/ДР') + 1, 'ДР')} scheme sale`,
        conclude_sale: `${no('ТТИП', counter('ТТИП/ДР') + 2, 'ДР')} scheme sale`,
        check_contract: '— scheme —',
        conclude_other: '— scheme —',
      }
      const before = [counter('ТТИП/ДА'), counter('ТТИП/ДУ')]
      const ids = {}
      for (const [type, value] of Object.entries(want)) {
        ids[type] = request(U.author, { object: O.types, type })
        assert.equal(docOf(ids[type], triple), value, type)
      }
      assert.deepEqual([counter('ТТИП/ДА'), counter('ТТИП/ДУ')], before)
      for (const type of ['check_contract', 'conclude_other']) {
        assert.match(contractLog(ids[type]), /^Создан договор \(без номера\) .*; номер не присвоен: вид договора выбирают в «Реестре по договорам», после этого — «Присвоить»/, type)
        assert.match(requestLog(ids[type]), /, без номера; номер не присвоен: вид договора выбирают в «Реестре по договорам», после этого — «Присвоить»$/, type)
      }
      assert.match(contractLog(ids.conclude_sale), new RegExp(`^Создан договор № ${no('ТТИП', counter('ТТИП/ДР'), 'ДР')} автоматически: подана заявка «Заключение: договор реализации» ID \\d+; номер присвоен по схеме объекта`))
      const root = docOf(ids.conclude_dp, 'contract_number')
      const ds = request(U.author, { object: O.types, type: 'check_ds', number: `ДС №1 к ${root}` })
      assert.equal(docOf(ds, `concat_ws(' ', record_type, contract_number, coalesce(number_source, '—'), coalesce(contract_kind, '—'))`), 'ds_extra 1 — —')
    })

    it('заявка без объекта: вид по типу, номера нет — и причина', () => {
      const known = request(U.author, { object: null, type: 'conclude_dp' })
      assert.equal(docOf(known, triple), '— scheme podryad')
      assert.match(requestLog(known), /, без номера; номер не присвоен: в заявке нет объекта$/)
      const unknown = request(U.author, { object: null, type: 'conclude_other' })
      assert.equal(docOf(unknown, triple), '— scheme —')
      assert.match(requestLog(unknown), /, без номера; номер не присвоен: в заявке нет объекта; вид договора выбирают в «Реестре по договорам»$/)
    })

    it('юрист выбирает вид в реестре и нажимает «Присвоить» — номер этого вида; номер из документа остаётся', () => {
      for (const [type, kind, mark] of [['check_contract', 'service', 'ДУ'], ['conclude_other', 'lease', 'ДА']]) {
        const request_ = request(U.author, { object: O.types, cp: CP.b, type })
        const id = docOf(request_, 'id')
        assert.throws(() => as(U.editor, assign(id)), /Выберите вид договора/)
        const next = counter(`ТТИП/${mark}`) + 1
        assert.equal(as(U.editor, assign(id, `contract_kind = '${kind}'`)), `${no('ТТИП', next, mark)} scheme ${kind}`)
        sql(`delete from public.contracts where id = '${id}'`)
      }
      const doc = request(U.author, { object: O.types, type: 'check_contract', number: 'ДОК-ВИД-1' })
      assert.equal(docOf(doc, triple), 'ДОК-ВИД-1 request —')
      const id = docOf(doc, 'id')
      assert.equal(as(U.editor, update(id, `contract_kind = 'service'`, triple)), 'ДОК-ВИД-1 request service')
      assert.throws(() => as(U.editor, assign(id)), /меняет администратор/)
    })

    it('«Проверка»: свободный номер документа — остаётся; пустой и «б/н» — по схеме; занятый — по схеме, номер документа в примечании', () => {
      const own = request(U.author, { object: O.req, type: 'check_sale', number: 'ДОК-1' })
      assert.equal(docOf(own, triple), 'ДОК-1 request sale')
      assert.match(contractLog(own), /^Создан договор № ДОК-1 автоматически: подана заявка «Проверка: договор реализации» ID \d+$/)
      const n = counter('ТЗАЯВ/ДР')
      const empty = request(U.author, { object: O.req, cp: CP.b, type: 'check_sale' })
      assert.equal(docOf(empty), `${no('ТЗАЯВ', n + 1, 'ДР')} scheme`)
      const taken = request(U.author, { object: O.king, cp: CP.b, type: 'check_sale', number: '№ док-1' })
      assert.match(docOf(taken), /^ТКИНГ-ДР-\d\d-\d{3} scheme$/)
      assert.match(docOf(taken, 'notes'), /№ в заявке: № док-1 — такой номер в реестре уже занят/)
      assert.match(requestLog(taken), /, № ТКИНГ-ДР-\d\d-\d{3}; номер из заявки «№ док-1» занят другим договором; номер присвоен по схеме объекта$/)
      const unknown = request(U.author, { object: O.enjoy, cp: CP.a, type: 'check_contract', number: 'док-1' })
      assert.equal(docOf(unknown, triple), '— scheme —', 'номер занят, вид неизвестен — без номера, не «ДП»')
      assert.match(requestLog(unknown), /, без номера; номер из заявки «док-1» занят другим договором; номер не присвоен: вид договора выбирают/)
      const same = request(U.author, { object: O.req, type: 'check_sale', number: 'док - 1' })
      assert.equal(docOf(same), '', 'тот же объект, контрагент и номер — договор не создаётся, как раньше')
      assert.match(requestLog(same), /с тем же номером, объектом и контрагентом/)
      sql(`delete from public.contracts where doc_check_request_id = '${empty}'`)
      const bn = request(U.author, { object: O.req, cp: CP.b, type: 'check_sale', number: 'б/н' })
      assert.equal(docOf(bn), `${no('ТЗАЯВ', n + 2, 'ДР')} scheme`, 'номер удалённого снова не выдаётся')
      const bnUnknown = request(U.author, { object: O.req, type: 'check_contract', number: 'б/н' })
      assert.equal(docOf(bnUnknown, triple), '— scheme —')
    })

    it('номер из заявки правит только администратор; ДС из заявки находит договор по номеру, как раньше', () => {
      const dp = request(U.author, { object: O.enjoy, type: 'check_contract', number: 'ДЛЯДС-77' })
      const id = docOf(dp, 'id')
      assert.throws(() => as(U.editor, update(id, `contract_number = 'ДРУГОЙ-9'`)), /меняет администратор/)
      const ds = request(U.author, { object: O.enjoy, type: 'check_ds', number: 'ДС №3 к ДЛЯДС-77' })
      assert.equal(docOf(ds, `concat_ws(' ', record_type, contract_number, coalesce(number_source, '—'), parent_contract_id = '${id}')`), 'ds_extra 3 — t')
    })

    it('замена типа заявки проставляет пустой вид, если тип его называет; заданный вид и номер не меняются', () => {
      const state = (id) => docOf(id, `concat_ws(' ', id, coalesce(contract_number, '—'), coalesce(number_source, '—'))`)
      const kindOf = (id) => docOf(id, `coalesce(contract_kind, '—')`)
      const before = sql(`select string_agg(code_key || year || '=' || last_number, ' ' order by code_key, year) from public.contract_number_counters`)
      for (const [name, type, kind] of [['conclusion', 'conclude_dp', 'podryad'], ['check', 'check_sale', 'sale'], ['other', 'conclude_other', '—']]) {
        const was = state(WAS[name])
        assert.equal(kindOf(WAS[name]), '—', name)
        retype(WAS[name], type)
        assert.equal(state(WAS[name]), was, `${name}: номер и договор прежние`)
        assert.equal(kindOf(WAS[name]), kind, name)
      }
      assert.match(contractLog(WAS.conclusion, 'field_updated'), /^Вид договора: «Подряд» — по типу заявки «Заключение: договор подряда» ID \d+$/)
      assert.match(contractLog(WAS.check, 'field_updated'), /^Вид договора: «Реализация» — по типу заявки «Проверка: договор реализации» ID \d+$/)
      retype(WAS.other, 'conclude_sale') // не только вместо архивного: вид пуст, а новый тип его называет
      assert.equal(kindOf(WAS.other), 'sale')
      retype(WAS.other, 'conclude_dp')
      assert.equal(kindOf(WAS.other), 'sale', 'заданный вид тип заявки не меняет')
      assert.equal(sql(`select string_agg(code_key || year || '=' || last_number, ' ' order by code_key, year) from public.contract_number_counters`), before)
    })

    // Решение владельца 29.12.2026: раньше договор становился «В работе» при любом уходе заявки из «Новых».
    it('заявка ушла в «Отмену» или «Нет визы ИВ» — договор и ДС остаются «Новой заявкой»; потом взяли в работу — «В работе» с датой', () => {
      const state = (id) => docOf(id, `concat_ws(' ', status, coalesce(accepted_date::text, '—'))`)
      const move = (id, status) => as(U.editor, `update public.doc_check_requests set status = '${status}' where id = '${id}'`)
      const today = sql(`select (now() at time zone 'Europe/Moscow')::date`)
      const dpc = request(U.author, { object: O.req, type: 'conclude_dp' })
      const base = request(U.author, { object: O.bare, cp: CP.b, type: 'check_sale', number: 'ОТМЕНА-1' })
      const ds = request(U.author, { object: O.bare, cp: CP.b, type: 'check_ds', number: 'ДС №4 к ОТМЕНА-1' })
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
      // Документ создаётся по уже отменённой заявке (тип сменили на заключение) — тоже «Новая заявка».
      const late = request(U.author, { object: null, cp: CP.a, type: 'check_ds' })
      assert.equal(docOf(late), '')
      move(late, 'cancelled')
      retype(late, 'conclude_dp')
      assert.equal(state(late), 'new_request —')
      assert.match(checkOut(), /^OK документов «В работе» по заявкам в «Отмене заявки» и «Нет визы ИВ»: 3 /m)
    })

    it('восстановили заявку, а номер её договора уже занят: заявка сохранена, договор — в «Удалённых», причина в «Истории»', () => {
      const dp = request(U.author, { object: O.enjoy, cp: CP.b, type: 'check_contract', number: 'ВЕРНИ-1' })
      as(U.editor, `update public.doc_check_requests set deleted_at = now() where id = '${dp}'`)
      as(U.admin, insert({ contract_number: 'ВЕРНИ-1' }))
      as(U.editor, `update public.doc_check_requests set deleted_at = null where id = '${dp}'`)
      assert.equal(sql(`select deleted_at is null from public.doc_check_requests where id = '${dp}'`), 't')
      assert.equal(docOf(dp, 'deleted_at is not null'), 't')
      assert.match(requestLog(dp), /остался в «Удалённых»: Номер «ВЕРНИ-1» уже есть у договора ID \d+/)
    })

    it('сбой нумерации заявку не роняет', () => {
      sql(`alter table public.contract_number_counters add constraint num_break check (code_key not like 'ТЗАЯВ%') not valid`)
      try {
        for (const type of ['conclude_dp', 'check_sale']) {
          const id = request(U.author, { object: O.req, type })
          assert.match(id, /^[0-9a-f-]{36}$/)
          assert.match(requestLog(id), /^В «Реестр по договорам» не внесена: /)
        }
      } finally {
        sql('alter table public.contract_number_counters drop constraint num_break')
      }
    })

    const session_ = (claims, role, text) => psqlAt(db.port, `begin; set local "request.jwt.claims" = '${JSON.stringify(claims)}';
      set local role ${role}; ${text}; commit;`)

    it('кто не правит реестр, получает один и тот же отказ на занятый и свободный номер — и при вставке, и при правке', () => {
      const taken = as(U.editor, insert({ object_id: O.access }))
      const id = sql(`select id from public.contracts where contract_number = ${lit(taken)}`)
      const other = as(U.editor, insert({ object_id: O.access, number_source: 'import', contract_number: 'ДОСТ-1' }, 'id'))
      const free = no('ТДОСТ', 50)
      const last = counter('ТДОСТ')
      const who = {
        'подрядчик': (text) => as(U.contractor, text),
        'сотрудник без права правки': (text) => as(U.viewer, text),
        'подающий заявки': (text) => as(U.author, text),
        ...(stand.yandex ? {} : { 'без входа': (text) => session_({ role: 'anon' }, 'anon', text) }),
      }
      const refusal = (run, text) => {
        try { run(text) } catch (e) { return e.message }
        return 'без отказа'
      }
      for (const [name, run] of Object.entries(who)) {
        for (const number of [taken, free, 'ДОСТ-1', 'СВОБОДНЫЙ-1', null]) {
          for (const source of ['import', 'request', 'assign', null]) {
            // returning не нужен: посторонний строк не читает.
            const text = insert({ object_id: O.access, contract_number: number, number_source: source }).replace(/ returning .*$/, '')
            assert.match(refusal(run, text), /Нет права менять договоры этого объекта или реестр договоров/, `${name}: ${number} ${source}`)
          }
        }
      }
      // Правка: сотруднику без права строки видны и правилами таблицы доступны — отказывает проверка; подрядчик и аноним строк не получают.
      for (const set of [`contract_number = ${lit(taken)}`, `contract_number = ${lit(free)}`, 'deleted_at = null', `number_source = 'assign'`]) {
        assert.match(refusal(who['сотрудник без права правки'], `update public.contracts set ${set} where id = '${other}'`),
          /Нет права менять договоры этого объекта или реестр договоров/, set)
      }
      for (const name of Object.keys(who).filter((n) => n === 'подрядчик' || n === 'без входа')) {
        for (const number of [taken, free]) {
          assert.equal(who[name](`update public.contracts set contract_number = ${lit(number)} where id = '${other}' returning id`)
            .split('\n').filter((l) => /^[0-9a-f-]{36}$/.test(l)).length, 0, `${name}: ${number}`)
        }
      }
      assert.equal(counter('ТДОСТ'), last)
      assert.equal(sql(`select contract_number from public.contracts where id = '${other}'`), 'ДОСТ-1')
      // Прочие поля проверка не трогает; служебный ключ пишет, как раньше.
      as(U.viewer, `update public.contracts set notes = 'правка' where id = '${id}'`)
      if (!stand.yandex) {
        assert.equal(session_({ role: 'service_role' }, 'service_role', insert({ object_id: O.access })).split('\n').pop(), no('ТДОСТ', last + 1))
      }
    })

    if (stand.yandex) {
      it('чужой объект (охват по объектам нового портала) — тот же отказ; свой — пишет', () => {
        sql(`create function public.osp_object_scope() returns uuid[] language sql stable security definer set search_path = public, pg_temp
          as $f$ select case when public.is_admin() then null else array['${O.access}']::uuid[] end $f$`)
        try {
          for (const number of [no('ТКИНГ', 1), no('ТКИНГ', 60)]) {
            assert.throws(() => as(U.editor, insert({ object_id: O.king, number_source: 'import', contract_number: number })),
              /Нет права менять договоры этого объекта или реестр договоров/, number)
          }
          assert.match(as(U.editor, insert({ object_id: O.access })), /^ТДОСТ-ДП-/)
          assert.match(as(U.admin, insert({ object_id: O.king })), /^ТКИНГ-ДП-/)
        } finally {
          sql('drop function public.osp_object_scope()')
        }
      })

      it('служебная операция (пропуск osp:internal) пишет без права правки; страница той же учётки — нет', () => {
        sql('create policy osp_internal on public.contracts for all to public using (osp_private.bypass()) with check (osp_private.bypass())')
        try {
          assert.match(as(U.viewer, `set local application_name = 'osp:internal'; ${insert({ object_id: O.access })}`), /^ТДОСТ-ДП-/)
          assert.throws(() => as(U.viewer, insert({ object_id: O.access })), /Нет права менять договоры этого объекта или реестр договоров/)
        } finally {
          sql('drop policy osp_internal on public.contracts')
        }
      })
    }

    it('номер по схеме другого года у не администратора — отказ, а не подмена на номер этого года; номер не тратится', () => {
      const old = (year) => `ТДУБЛ-ДП-${String(year % 100).padStart(2, '0')}-014`
      const last = counter('ТДУБЛ')
      for (const year of [YEAR - 1, YEAR + 1]) {
        const text = `do $t$ begin ${insert({ object_id: O.dup, contract_number: old(year) }).replace(/ returning .*$/, '')};
          exception when others then raise exception '% %', sqlstate, sqlerrm; end $t$`
        assert.throws(() => as(U.editor, text), /42501 Свой номер договора вписывает администратор/, old(year))
      }
      // Правка: у договора с закрытым номером (вписан администратором, по схеме не разбирается как свой) — тот же отказ.
      const id = as(U.editor, insert({ object_id: O.bare }, 'id'))
      assert.throws(() => as(U.editor, update(id, `object_id = '${O.dup}', contract_number = '${old(YEAR - 1)}'`)), /меняет администратор/)
      assert.equal(counter('ТДУБЛ'), last)
      assert.equal(as(U.editor, update(id, `object_id = '${O.dup}', contract_number = '${no('ТДУБЛ', 14)}'`)), `${no('ТДУБЛ', last + 1)} scheme`)
      // Администратор и импорт записывают прошлогодний номер как есть.
      assert.equal(as(U.admin, insert({ object_id: O.dup, contract_number: old(YEAR - 1) }, both)), `${old(YEAR - 1)} manual`)
      assert.equal(as(U.editor, insert({ object_id: O.dup, number_source: 'import', contract_number: old(YEAR - 2) }, both)), `${old(YEAR - 2)} import`)
    })

    it('номер не из счётчика поднимает его не дальше чем на 100 — из заявки, импорта и от администратора; дальний номер выдача пропустит', () => {
      const issue = (kind = 'podryad') => as(U.editor, insert({ object_id: O.cap, contract_kind: kind }))
      const imported = (n) => as(U.editor, insert({ object_id: O.cap, number_source: 'import', contract_number: no('ТПОТОЛ', n) }))
      const typed = (n, mark = 'ДП') => as(U.admin, insert({ object_id: O.cap, contract_number: no('ТПОТОЛ', n, mark) }))
      assert.equal(issue(), no('ТПОТОЛ', 1))
      const far = request(U.author, { object: O.cap, type: 'check_contract', number: no('ТПОТОЛ', 999999) })
      assert.equal(docOf(far), `${no('ТПОТОЛ', 999999)} request`, 'номер из документа остаётся')
      assert.equal(counter('ТПОТОЛ'), 1, 'из заявки')
      imported(102)
      assert.equal(counter('ТПОТОЛ'), 1, 'импорт: дальше чем на 100')
      typed(500)
      const id = as(U.editor, insert({ object_id: O.cap, number_source: 'import' }, 'id'))
      as(U.admin, update(id, `contract_number = '${no('ТПОТОЛ', 700)}'`))
      assert.equal(counter('ТПОТОЛ'), 1, 'администратор: новый номер и правка; 500, 700 и 999999 — одиночные')
      imported(101)
      assert.equal(counter('ТПОТОЛ'), 102, 'ровно на 100 — поднимает; 102, бывший за пределом, теперь рядом — как при обратном порядке')
      assert.equal(issue(), no('ТПОТОЛ', 103))
      typed(300, 'ДР')
      assert.equal(counter('ТПОТОЛ/ДР'), 0)
      assert.equal(issue('sale'), no('ТПОТОЛ', 1, 'ДР'))
    })

    const bulk = (mark, from, to, year = YY) => `insert into public.contracts (record_type, object_id, status, contract_number, number_source)
      select 'dp', '${O.series}', 'in_work', 'ТСЕРИЯ-${mark}-${year}-' || g, 'import' from generate_series(${from}, ${to}, ${from <= to ? 1 : -1}) g`

    it('серия, начатая не с 001, двигает счётчик: одной командой в любом порядке и из заявок', () => {
      as(U.editor, bulk('ДП', 120, 135))
      assert.equal(counter('ТСЕРИЯ'), 135, 'по возрастанию')
      assert.equal(as(U.editor, insert({ object_id: O.series })), no('ТСЕРИЯ', 136), '001–119 могут быть на бумаге — не выдаются')
      as(U.editor, bulk('ДР', 135, 120))
      assert.equal(counter('ТСЕРИЯ/ДР'), 135, 'по убыванию')
      assert.equal(as(U.editor, insert({ object_id: O.series, contract_kind: 'sale' })), no('ТСЕРИЯ', 136, 'ДР'))
      const filed = (n) => request(U.author, { object: O.series, type: 'check_contract', number: no('ТСЕРИЯ', n, 'ДА') })
      filed(240)
      assert.equal(counter('ТСЕРИЯ/ДА'), 0, 'первая заявка серии — одиночный номер')
      filed(230)
      assert.equal(counter('ТСЕРИЯ/ДА'), 240)
      // Прошлый год: 101 — за пределом, пока не записан 100; итог тот же, что по возрастанию.
      const past = String((YEAR - 1) % 100).padStart(2, '0')
      as(U.editor, bulk('ДП', 101, 100, past))
      assert.equal(counter('ТСЕРИЯ', YEAR - 1), 101)
    })

    it('сосед — в пределах 100 в любую сторону, и в «Удалённых»; одиночный дальний номер и сосед за 101 счётчик не двигают', () => {
      const typed = (n, extra = {}) => as(U.admin, insert({ object_id: O.series, contract_kind: 'service', contract_number: no('ТСЕРИЯ', n, 'ДУ'), ...extra }))
      const at = () => counter('ТСЕРИЯ/ДУ')
      typed(500)
      typed(601)
      assert.equal(at(), 0, 'между 500 и 601 — 101')
      typed(400)
      assert.equal(at(), 500, 'сосед выше ровно на 100: счётчик — к большему из двух')
      typed(900, { deleted_at: new Date().toISOString() })
      assert.equal(at(), 500)
      typed(1000)
      assert.equal(at(), 1000, 'сосед ниже — в «Удалённых»')
    })

    it('«Присвоить» из формы, открытой до чужой смены номера, — отказ: вписанный номер не затирается', () => {
      // Так пишет страница: вместе с «Присвоить» — номер, который у договора был при открытии формы.
      const stale = (id, value) => update(id, `number_source = 'assign', contract_kind = 'lease', contract_number = ${value}`)
      const refused = (id, value) => `do $t$ begin ${stale(id, value).replace(/ returning .*$/, '')};
        exception when others then raise exception '% %', sqlstate, sqlerrm; end $t$`
      const number = (id) => sql(`select coalesce(contract_number, '—') from public.contracts where id = '${id}'`)
      const was = counter('ТСЕРИЯ/ДА')
      const id = as(U.editor, insert({ object_id: O.series, number_source: 'import' }, 'id'))
      as(U.editor, update(id, `contract_number = '15/26-АР'`))
      for (const [uid, value] of [[U.editor, 'null'], [U.editor, `''`], [U.admin, `'15/26'`]]) {
        assert.throws(() => as(uid, refused(id, value)), /23514 Номер договора уже изменили — откройте договор заново/, value)
      }
      assert.deepEqual([number(id), counter('ТСЕРИЯ/ДА')], ['15/26-АР', was])
      assert.equal(as(U.editor, stale(id, `'15/26-АР'`)), `${no('ТСЕРИЯ', was + 1, 'ДА')} scheme`, 'свежая форма')
      // Пусто и NULL — одно и то же.
      const blank = as(U.editor, insert({ object_id: O.series, number_source: 'import', contract_number: '' }, 'id'))
      assert.equal(as(U.editor, stale(blank, 'null')), `${no('ТСЕРИЯ', was + 2, 'ДА')} scheme`)
    })

    it('завершённый договор без вида и number_source — импорт прежней страницы: номер как прислан, пустой остаётся пустым', () => {
      const old = (contract_number, extra = {}) => insert({ object_id: O.imp, status: 'completed', ...(contract_number === null ? {} : { contract_number }), ...extra }, triple)
      const past = `ТИМП-ДП-${String((YEAR - 1) % 100).padStart(2, '0')}-077`
      const was = counter('ТИМП')
      assert.equal(as(U.editor, old(null)), '— import —')
      assert.equal(as(U.editor, old('б/н')), 'б/н import —')
      assert.equal(as(U.editor, old(past)), `${past} import —`, 'номер другого года — не отказ')
      const own = no('ТИМП', was + 50)
      assert.equal(as(U.editor, old(own)), `${own} import —`, 'номер по схеме не подменяется следующим')
      assert.equal(as(U.editor, old('№ 77/25')), '№ 77/25 import —')
      assert.throws(() => as(U.editor, old('№77/25')), /уже есть у договора ID/, 'повтор по-прежнему отказ')
      assert.equal(counter('ТИМП'), was + 50)
      // Не завершён, с видом (так пишет нынешняя форма) или администратором с видом — номер по схеме, как раньше.
      assert.equal(as(U.editor, insert({ object_id: O.imp }, triple)), `${no('ТИМП', was + 51)} scheme podryad`)
      assert.equal(as(U.editor, old(null, { contract_kind: 'podryad' })), `${no('ТИМП', was + 52)} scheme podryad`)
    })

    // Заявку с номером документа подаёт и тот, кто реестр не правит: двумя заявками он не должен увести счётчик серии.
    const filed = (n, mark) => request(U.author, { object: O.limit, type: 'check_contract', number: no('ТПРЕДЕЛ', n, mark) })
    const issued = (contract_kind) => as(U.editor, insert({ object_id: O.limit, contract_kind }))

    for (const [kind, mark, series, pair] of [['podryad', 'ДП', 'ТПРЕДЕЛ', [999998, 999999]], ['sale', 'ДР', 'ТПРЕДЕЛ/ДР', [202601, 202602]]]) {
      it(`номера больше 9999 соседями не подтверждаются: заявки ${pair.join(' и ')} счётчик не уводят, выдача работает`, () => {
        assert.equal(issued(kind), no('ТПРЕДЕЛ', 1, mark))
        for (const n of pair) assert.equal(docOf(filed(n, mark)), `${no('ТПРЕДЕЛ', n, mark)} request`)
        assert.equal(counter(series), 1)
        assert.equal(issued(kind), no('ТПРЕДЕЛ', 2, mark))
      })
    }

    it('предел соседей — 9999: пара под ним счётчик поднимает, номер 10000 соседом не считается', () => {
      filed(10000, 'ДУ')
      filed(9999, 'ДУ')
      assert.equal(counter('ТПРЕДЕЛ/ДУ'), 0)
      filed(9998, 'ДУ')
      assert.equal(counter('ТПРЕДЕЛ/ДУ'), 9999)
      assert.equal(issued('service'), no('ТПРЕДЕЛ', 10001, 'ДУ'), '10000 занят — пропущен')
    })

    it('в большой серии соседи ищутся по ключам, а не перебором договоров', () => {
      sql(bulk('ДП', 5000, 8999, '33'))
      assert.equal(counter('ТСЕРИЯ', 2033), 8999)
      sql(`delete from public.contract_number_counters where code_key = 'ТСЕРИЯ' and year = 2033; analyze public.contracts`)
      const [, read] = as(U.admin, `${insert({ object_id: O.series, contract_number: 'ТСЕРИЯ-ДП-33-9050' })};
        select 'строк перебором: ' || seq_tup_read from pg_stat_xact_user_tables where relname = 'contracts'`).split('\n')
      assert.equal(counter('ТСЕРИЯ', 2033), 9050)
      assert.ok(Number(read.split(': ')[1]) < 4000, read)
    })

    it('занятая далеко впереди полоса: выдача проходит её одним шагом, свободный номер внутри не пропускает', () => {
      sql(`insert into public.contracts (record_type, object_id, status, contract_number, number_source)
        select 'dp', '${O.gap}', 'in_work', 'ТПОЛОС-ДП-${YY}-' || lpad(g::text, greatest(3, length(g::text)), '0'), 'import' from generate_series(102, 1500) g where g <> 700`)
      assert.equal(counter('ТПОЛОС'), 1500, 'серия, начатая не с 001')
      // Служебная операция опускает счётчик (как в заголовке проверки): занятые номера выдача пропускает.
      sql(`update public.contract_number_counters set last_number = 101 where code_key = 'ТПОЛОС' and year = ${YEAR}`)
      const issue = () => as(U.editor, `with x as (${insert({ object_id: O.gap })}) select contract_number from x;
        select 'правок счётчика: ' || n_tup_upd from pg_stat_xact_user_tables where relname = 'contract_number_counters'`).split('\n')
      for (const n of [700, 1501]) {
        const [number, updates] = issue()
        assert.equal(number, no('ТПОЛОС', n))
        assert.ok(Number(updates.split(': ')[1]) <= 3, updates)
      }
    })

    it('после 999999 — понятный отказ, а не номер не по схеме; заявка при этом сохраняется', () => {
      sql(`insert into public.contract_number_counters (code_key, year, last_number) values ('ТПОТОЛ/ДУ', ${YEAR}, 999998)`)
      const issue = () => as(U.editor, insert({ object_id: O.cap, contract_kind: 'service' }))
      assert.equal(issue(), no('ТПОТОЛ', 999999, 'ДУ'))
      assert.throws(issue, new RegExp(`номера серии ТПОТОЛ-ДУ за ${YEAR} год закончились`))
      assert.equal(counter('ТПОТОЛ/ДУ'), 999999)
      const was = counter('ТПОТОЛ')
      sql(`update public.contract_number_counters set last_number = 999999 where code_key = 'ТПОТОЛ' and year = ${YEAR}`)
      try {
        const id = request(U.author, { object: O.cap, cp: CP.b, type: 'conclude_dp' })
        assert.match(requestLog(id), /^В «Реестр по договорам» не внесена: Номер не присвоен: номера серии ТПОТОЛ-ДП за/)
      } finally {
        sql(`update public.contract_number_counters set last_number = ${was} where code_key = 'ТПОТОЛ' and year = ${YEAR}`)
      }
    })

    it('«Проверка» с тем же номером без ведущих нулей — второй договор не создаётся', () => {
      const n = counter('ТДУБЛ') + 1
      assert.equal(as(U.editor, insert({ object_id: O.dup })), no('ТДУБЛ', n))
      const count = () => sql(`select count(*) from public.contracts where object_id = '${O.dup}'`)
      const [was, sale] = [count(), counter('ТДУБЛ/ДР')]
      for (const [type, number] of [['check_contract', `ТДУБЛ-ДП-${YY}-${n}`], ['check_sale', `№ тдубл-дп-${YY}-${n}`]]) {
        const id = request(U.author, { object: O.dup, type, number })
        assert.equal(docOf(id), '', `${type} ${number}`)
        assert.match(requestLog(id), /с тем же номером, объектом и контрагентом/)
      }
      assert.deepEqual([count(), counter('ТДУБЛ/ДР')], [was, sale])
    })

    it('«б/н от <дата>» — номера нет: повторы не мешают, договор из заявки получает номер по схеме', () => {
      const next = counter('ТДУБЛ/ДР') + 1
      // Заявка — раньше ручных: у «номера нет» дублем считается любой внесённый вручную договор того же объекта и контрагента.
      const id = request(U.author, { object: O.dup, cp: CP.b, type: 'check_sale', number: 'без номера от 05.05.2026' })
      assert.equal(docOf(id), `${no('ТДУБЛ', next, 'ДР')} scheme`)
      const bn = 'б/н от 01.02.2026'
      for (const counterparty_id of [CP.a, CP.b]) {
        assert.equal(as(U.editor, insert({ object_id: O.dup, counterparty_id, number_source: 'import', contract_number: bn })), bn)
      }
    })

    it('код объекта с «Ё»: тот же номер, записанный с «№», — повтор', () => {
      const own = as(U.editor, insert({ object_id: O.yo }))
      assert.equal(own, no('ТЁЛКА', 1))
      for (const number of [`№ ${own}`, `«ТЁЛКА - ДП - ${YY} - 1»`]) {
        assert.throws(() => as(U.admin, insert({ object_id: O.yo, contract_number: number })), /уже есть у договора ID/, number)
      }
    })

    it('номер с «|» — обычный номер, а не служебный ключ: договор из заявки создаётся', () => {
      const id = request(U.author, { object: O.dup, cp: CP.a, type: 'check_contract', number: `Щ|${YEAR}|0` })
      assert.equal(docOf(id), `Щ|${YEAR}|0 request`)
      assert.equal(counter('Щ'), 0)
    })

    it('тип заявки сменили с одного известного вида на другой: вид и номер прежние, в «Истории» договора — пометка', () => {
      const id = request(U.author, { object: O.dup, cp: CP.b, type: 'conclude_dp' })
      const state = () => docOf(id, `concat_ws(' ', contract_number, number_source, contract_kind)`)
      const was = state()
      const notes = () => sql(`select count(*) from public.contract_audit_log l join public.contracts c on c.id = l.contract_id
        where c.doc_check_request_id = '${id}' and l.event_type = 'field_updated'`)
      retype(id, 'conclude_sale')
      assert.equal(state(), was)
      assert.match(contractLog(id, 'field_updated'), /^Тип заявки ID \d+ сменён на «Заключение: договор реализации», вид договора прежний — «Подряд»: проверьте вид и при необходимости нажмите «Присвоить по новому виду»$/)
      for (const type of ['check_sale', 'check_contract', 'conclude_dp']) retype(id, type)
      assert.equal(notes(), '1', 'тот же вид, неизвестный вид и возврат к своему — без пометок')
      retype(id, 'conclude_other')
      assert.equal(notes(), '2', '«Прочий договор» с подрядом не сходится')
      assert.equal(state(), was)
    })

    it('новый тип своего вида не называет, но прежний с ним не сходится — пометка; сбой пометки правку заявки не отменяет', () => {
      const id = request(U.author, { object: O.dup, cp: CP.b, type: 'conclude_sale' })
      const notes = () => Number(sql(`select count(*) from public.contract_audit_log l join public.contracts c on c.id = l.contract_id
        where c.doc_check_request_id = '${id}' and l.event_type = 'field_updated' and l.description like 'Тип заявки ID%'`))
      retype(id, 'check_contract')
      assert.equal(notes(), 1, 'реализация под «Проверкой договора»')
      retype(id, 'conclude_other')
      assert.equal(notes(), 2, 'реализация под «Прочим договором»')
      for (const kind of ['lease', 'service']) {
        retype(id, 'check_contract')
        sql(`set application_name = 'osp:internal'; update public.contracts set contract_kind = '${kind}' where doc_check_request_id = '${id}'`)
        const was = notes()
        retype(id, 'conclude_other')
        assert.equal(notes(), was, `${kind} под «Прочим договором» — без пометки`)
      }
      sql(`set application_name = 'osp:internal'; update public.contracts set contract_kind = 'sale' where doc_check_request_id = '${id}';
        alter table public.contract_audit_log add constraint num_test_no_note check (description not like 'Тип заявки ID%') not valid`)
      try {
        retype(id, 'check_contract')
        assert.equal(sql(`select doc_type from public.doc_check_requests where id = '${id}'`), 'check_contract')
        assert.match(requestLog(id), /Пометка о смене типа в «Историю» договора ID \d+ не записана: .*num_test_no_note/)
      } finally {
        sql('alter table public.contract_audit_log drop constraint num_test_no_note')
      }
    })

    it('откат к 20270430: номера и счётчики остаются, договоры из заявок без номера; миграция встаёт снова и номеров не повторяет', () => {
      const state = () => sql(`select count(*) || ' ' || count(contract_number) from public.contracts`)
      const counters = () => sql(`select string_agg(code_key || year || '=' || last_number, ' ' order by code_key, year) from public.contract_number_counters`)
      const was = [state(), counters()]
      const sale = counter('ТКИНГ/ДР')
      // Счётчик опущен служебной операцией: сразу за ним — занятая полоса 102–1501; дальше — одиночный номер.
      sql(`update public.contract_number_counters set last_number = 101 where code_key = 'ТПОЛОС' and year = ${YEAR}`)
      as(U.admin, insert({ object_id: O.gap, contract_number: no('ТПОЛОС', 3000) }))
      const expected = [state(), was[1]]
      // Откат на базе Яндекса выполняет владелец таблиц, правила по строкам действуют и на него.
      const rollback = () => {
        const res = spawnSync('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
          ...(stand.yandex ? ['-c', `set session authorization ${OWNER}`] : []), '-f', ROLLBACK],
        { encoding: 'utf8', env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable', PGOPTIONS: '-c client_min_messages=notice' } })
        assert.equal(res.status, 0, res.stderr)
        return res.stderr
      }
      assert.match(rollback(), new RegExp(`Серия ТПОЛОС-ДП за ${YEAR} год: счётчик 1501, дальше заняты номера 3000\\.`))
      rollback()
      assert.deepEqual([state(), counters()], expected)
      assert.equal(counter('ТПОЛОС'), 1501, 'прежняя страница получит свободный номер')
      assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'contracts'
        and column_name in ('number_source', 'number_key', 'contract_kind')`), '0')
      assert.equal(sql(`select count(*) from pg_proc where proname in ('contract_number_issue', 'contract_kind_mark', 'contract_kind_of_request',
        'contracts_number_assign', 'contract_number_full_key', 'contract_number_note', 'contracts_number_access',
        'contract_number_counter_raise')`), '0')
      assert.doesNotMatch(psqlAt(db.port, null, { file: file('migration', 'backup', 'checks', '20270430.sql') }), /^FAIL/m)
      const id = request(U.author, { object: O.req, type: 'conclude_dp' })
      assert.equal(docOf(id, `coalesce(contract_number, 'без номера') || ' ' || status`), 'без номера new_request')
      assert.equal(as(U.editor, insert({ contract_number: 'ОТКАТ-1' })), 'ОТКАТ-1')
      apply()
      assert.doesNotMatch(checkOut(), /^FAIL/m)
      assert.equal(sql(`select ${triple} from public.contracts where contract_number = 'ОТКАТ-1'`), 'ОТКАТ-1 — —', 'прежние — без вида')
      assert.equal(as(U.editor, insert({ contract_kind: 'sale' })), no('ТКИНГ', sale + 1, 'ДР'))
      assert.match(as(U.editor, insert()), /^ТКИНГ-ДП-/)
    })

    it('откат не по порядку — после отката типов документа — отклоняется; с ними на месте проходит', () => {
      psqlAt(db.port, null, { file: TYPES_ROLLBACK })
      assert.throws(() => psqlAt(db.port, null, { file: ROLLBACK }), /сначала применить её снова/)
      psqlAt(db.port, null, { file: TYPES_MIGRATION })
      psqlAt(db.port, null, { file: ROLLBACK })
      assert.equal(sql(`select to_regprocedure('public.contracts_number_assign()') is null`), 't')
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

  it('миграция применилась с проверкой прав; сотрудник получает номер по виду, свой — отказ, повтор — отказ', () => {
    assert.match(applied, new RegExp(`OK ${NAME}: применена`))
    const row = (extra = '', value = '') => `insert into public.contracts (record_type, object_id, status${extra}) values ('dp', '${O.king}', 'new_request'${value}) returning contract_number`
    assert.equal(as(U.admin, row()), no('ТКИНГ', 1))
    assert.equal(as(U.admin, row(', contract_kind', `, 'sale'`)), no('ТКИНГ', 1, 'ДР'))
    assert.equal(as(U.admin, row(', contract_number', `, 'КОПИЯ-1'`)), 'КОПИЯ-1')
    assert.throws(() => as(U.admin, row(', contract_number', `, 'копия-1'`)), /уже есть у договора ID/)
  })
})
