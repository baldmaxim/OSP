// Номера договоров проверяет сервер, а не база (миграция 20270432_contract_number_server, решение владельца 30.12.2026) — на слепке схемы
// прода. Люди, объекты и подрядчики вымышленные. Одни и те же проверки на двух стендах:
//   • «Supabase» — supabase/migrations/…, проверка — migration/backup/checks/20270432.sql;
//   • «база Яндекса» — тот же слепок с заготовкой закрытой схемы, таблицы и функции — у учётки без прав суперпользователя, миграция и
//     проверка — migration/yandex/…. Это не копия прода: она — в блоке внизу (нужна проверенная копия).
// Миграция встаёт поверх 20270431 с её данными (номера ДР, вид договора, счётчики видов). Что проверяется:
//   • из базы ушло всё, что выдавало и проверяло номера, а счётчик и индекс 20270110 остались; номера договоров не изменились;
//   • «Заключение: договор подряда» — договор с номером из заявки; остальные пять типов — как в 20270430; отмена заявки — не работа;
//   • модуль сервера (server/osp-api/src/lib/contractNumbers.js) на стенде базы Яндекса: следующий номер, повторы, охват, одновременность;
//   • повтор миграции, установка без 20270431, откат и повторная установка.
// Нужны Docker и psql. Модуль и шлюз на подделках — tests/osp-api/contract-numbers.test.mjs.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { moscowYear } from '../../src/utils/contractNumbering.js'

const NAME = '20270432_contract_number_server'
const PREV = '20270431_contract_number_auto'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270432.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const TYPES_MIGRATION = file('supabase', 'migrations', '20270430_doc_check_doc_types.sql')
// Миграции доски после списка кандидатов: на них стоит 20270430.
const BOARD = [['supabase', 'migrations', '20270407_doc_check_no_iv_visa.sql'], ['migration', 'yandex', '20270419_doc_check_contract_party.sql'],
  ['supabase', 'migrations', '20270421_doc_check_cancelled.sql'], ['supabase', 'migrations', '20270426_doc_check_alert_reasons.sql']]
const EARLIER = ['20270110', '20270219', '20270221', '20270225', '20270226', '20270228', '20270426', '20270430'].map((v) => file('migration', 'backup', 'checks', `${v}.sql`))
const OWNER = 'num_owner'
const SERVER = file('server', 'osp-api')
const noServer = fs.existsSync(path.join(SERVER, 'node_modules', 'pg')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
// Охват по объектам есть только в базе Яндекса — из той же миграции, что на проде.
const objectScope = () => {
  const text = read(file('migration', 'yandex', '20270120_object_scope_files.sql'))
  const from = text.indexOf('CREATE OR REPLACE FUNCTION public.osp_object_scope()')
  return `alter table public.roles add column if not exists object_scoped boolean not null default false;
    ${text.slice(from, text.indexOf('\n$$;', from) + 4)}`
}

const YEAR = moscowYear()
const YY = String(YEAR % 100).padStart(2, '0')
const no = (code, n, mark = 'ДП') => `${code}-${mark}-${YY}-${String(n).padStart(3, '0')}`
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const uid = (n) => `00000000-0000-4000-8000-0000000cb${n}`
const U = { admin: uid(101), editor: uid(102), author: uid(103), scoped: uid(104) }
const O = { king: uid(201), enjoy: uid(202), bare: uid(203), req: uid(204), gap: uid(205), race: uid(206) }
const CP = { a: uid(301), b: uid(302) }
const PEOPLE = `
  insert into public.roles (key, label, is_system) values ('num_editor', 'Тест: реестр', false), ('num_author', 'Тест: подаёт заявки', false) on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('num_editor', 'contracts', true, true), ('num_editor', 'doc_check_requests', true, true),
    ('num_author', 'doc_check_requests', true, false), ('num_author', 'doc_check_requests_create', true, true)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;
  insert into public.objects (id, name, address, status, contract_code) values
    ('${O.king}', 'Тест: Кинг', 'А', 'main_construction', 'ТКИНГ'), ('${O.enjoy}', 'Тест: Инджой', 'Б', 'main_construction', 'ТИНДЖ'),
    ('${O.bare}', 'Тест: без кода', 'В', 'main_construction', null), ('${O.req}', 'Тест: заявки', 'Г', 'main_construction', 'ТЗАЯВ'),
    ('${O.gap}', 'Тест: полоса', 'Д', 'main_construction', 'ТПОЛОС'), ('${O.race}', 'Тест: гонка', 'Е', 'main_construction', 'ТГОНК');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'ns-a@example.invalid', '{}'),
    ('${U.editor}', 'num_editor', true, false, 'Правкин П. П.', 'ns-e@example.invalid', '{}'),
    ('${U.author}', 'num_author', true, false, 'Подающий П. П.', 'ns-s@example.invalid', '{}'),
    ('${U.scoped}', 'num_editor', true, false, 'Объектный О. О.', 'ns-o@example.invalid', '{${O.enjoy}}');
  insert into public.counterparties (id, name) values ('${CP.a}', 'ООО Тест Альфа'), ('${CP.b}', 'ООО Тест Бета');`

const fn = (p, name) => {
  const text = read(p)
  const from = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`)
  assert.ok(from > 0, `${name} в ${path.basename(p)}`)
  return text.slice(from, text.indexOf('\n$$;', from))
}

describe('Номера договоров — на сервере: файлы миграции', () => {
  const body = (text) => text.slice(text.indexOf('\nDO $$'), text.indexOf('-- ── Права'))

  it('тело одно в обеих базах; файл Яндекса — без транзакции и ролей Supabase', () => {
    assert.ok(body(read(YANDEX)).length > 10000)
    assert.equal(body(read(SUPABASE)), body(read(YANDEX)))
    const code = read(YANDEX).replace(/--.*$/gm, '')
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/)
    for (const p of [SUPABASE, ROLLBACK]) assert.match(read(p), /\nNOTIFY pgrst, 'reload schema';\nCOMMIT;/, p)
  })

  it('счётчик — слово в слово 20270110; у функций заявок против 20270430 изменилось только задуманное', () => {
    const counter = 'contracts_number_counter'
    assert.equal(fn(YANDEX, counter), fn(file('migration', 'yandex', '20270110_contract_number_scheme.sql'), counter))
    const diff = (name) => {
      const was = new Set(fn(file('migration', 'yandex', '20270430_doc_check_doc_types.sql'), name).split('\n').map((l) => l.trim()))
      return fn(YANDEX, name).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--') && !was.has(l))
    }
    assert.deepEqual(diff('doc_check_registry_doc_create'), [
      `v_new := r.status IN ('new', 'cancelled', 'no_iv_visa'); -- отменённую заявку в работу не брали`,
      'OR public.contract_number_key(c.contract_number) = public.contract_number_key(r.doc_number)'])
    assert.deepEqual(diff('doc_check_dp_conclusion_contract'), [
      `IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('new', 'cancelled', 'no_iv_visa') AND k.status = 'new_request' THEN`])
  })
})

function prepare(db, yandex) {
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  for (const m of BOARD) psqlAt(db.port, null, { file: file(...m) })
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
  describe(`Номера договоров — на сервере: ${stand.title}`, { skip: skipReason(), timeout: 900000 }, () => {
    let db
    let checkBefore = ''
    let earlierBefore = []
    let numbersBefore = ''
    const sql = (text) => psqlAt(db.port, text)
    const as = (user, text) => psqlAt(db.port, `begin;
      set local "request.jwt.claims" = '${JSON.stringify({ sub: user, role: 'authenticated' })}';
      set local role authenticated;
      ${text};
      commit;`)
    const applyFile = (supabase, yandex) => (stand.yandex
      ? psqlAt(db.port, `set session authorization ${OWNER}; set application_name = 'osp:internal'; begin; ${read(yandex)}; commit;`)
      : psqlAt(db.port, null, { file: supabase }))
    const apply = () => applyFile(SUPABASE, YANDEX)
    const applyPrev = () => {
      applyFile(file('supabase', 'migrations', `${PREV}.sql`), file('migration', 'yandex', `${PREV}.sql`))
      if (stand.yandex) psqlAt(db.port, `grant execute on function public.contract_number_full_key(text), public.doc_check_number_key(text),
        public.doc_check_number_spaced(text), public.doc_check_number_clean(text) to authenticated`)
    }
    const rollback = () => {
      const res = spawnSync('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
        ...(stand.yandex ? ['-c', `set session authorization ${OWNER}`] : []), '-f', ROLLBACK],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
      assert.equal(res.status, 0, res.stderr)
    }
    const checkOut = () => (stand.yandex ? sql(read(stand.check)) : psqlAt(db.port, null, { file: stand.check }))
    const earlierFails = () => EARLIER.flatMap((f) => psqlAt(db.port, null, { file: f }).split('\n').filter((l) => l.startsWith('FAIL')).map((l) => `${path.basename(f)}: ${l}`))
    const insert = (extra = {}, returning = 'contract_number') => {
      const cols = { record_type: 'dp', object_id: O.king, counterparty_id: CP.a, status: 'new_request', ...extra }
      return `insert into public.contracts (${Object.keys(cols).join(', ')}) values (${Object.values(cols).map((v) => (v === null ? 'null' : lit(v))).join(', ')}) returning ${returning}`
    }
    const counter = (code) => Number(sql(`select coalesce((select last_number from public.contract_number_counters where code_key = ${lit(code)} and year = ${YEAR}), 0)`))
    const request = (user, o) => as(user, `insert into public.doc_check_requests (object_id, counterparty_id, doc_type, doc_number, status, sort_order)
      values (${o.object ? lit(o.object) : 'null'}, ${lit(o.cp || CP.a)}, ${lit(o.type)}, ${o.number ? lit(o.number) : 'null'}, 'new', 1) returning id`)
    const docOf = (id, cols = `coalesce(contract_number, '—')`) => sql(`select ${cols} from public.contracts where doc_check_request_id = '${id}'`)
    const requestLog = (id) => sql(`select string_agg(description, ' | ' order by changed_at, id) from public.doc_check_request_audit_log
      where request_id = '${id}' and event_type in ('contract_created', 'registry_skipped')`)
    const numbers = () => sql(`select string_agg(id || '=' || coalesce(contract_number, '—') || coalesce(deleted_at::text, ''), ' ' order by id) from public.contracts`)

    before(() => {
      db = startSnapshot()
      prepare(db, stand.yandex)
      sql(PEOPLE)
      applyPrev()
      // Работа под 20270431: номера выдаёт база, виды, счётчик ДР, дальний номер и полоса сразу за опущенным счётчиком.
      as(U.editor, insert({ contract_kind: 'podryad' }))
      as(U.editor, insert({ contract_kind: 'sale' }))
      as(U.admin, insert({ contract_number: '15/2-П', object_id: O.enjoy }))
      as(U.admin, insert({ contract_number: `№ ТИНДЖ - ДП-${YY}-002`, object_id: O.enjoy }))
      for (const n of [1, 2, 3, 900]) as(U.admin, insert({ contract_number: no('ТПОЛОС', n), object_id: O.gap }))
      sql(`update public.contract_number_counters set last_number = 1 where code_key = 'ТПОЛОС'`)
      assert.equal(counter('ТКИНГ/ДР'), 1)
      numbersBefore = numbers()
      checkBefore = psqlAt(db.port, null, { file: CHECK })
      earlierBefore = earlierFails()
      apply()
    })
    after(() => db?.stop())

    it('проверка: до миграции — FAIL, а не ошибка; после — все OK, повтор безопасен; номера договоров не изменились', () => {
      assert.match(checkBefore, /^FAIL /m)
      assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
      assert.equal(numbers(), numbersBefore)
      apply()
      assert.equal(numbers(), numbersBefore)
      const out = checkOut()
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 11, out)
      assert.match(out, /договоров без номера: 0 из 8; с номерами ДР, ДА и ДУ: 1$/m)
      assert.deepEqual([counter('ТКИНГ'), counter('ТКИНГ/ДР'), counter('ТИНДЖ'), counter('ТПОЛОС')], [1, 0, 2, 3], 'счётчик подряда — до конца примыкающей полосы')
      assert.deepEqual(earlierFails().filter((l) => !earlierBefore.includes(l)), [])
    })

    it('база номер больше не выдаёт и повтор не по схеме не ловит; повтор по схеме ловит индекс ноября', () => {
      assert.equal(as(U.editor, insert({ object_id: O.enjoy }, `coalesce(contract_number, '—')`)), '—')
      assert.equal(as(U.editor, insert({ object_id: O.enjoy, contract_number: '15/2-п' })), '15/2-п')
      assert.equal(as(U.editor, insert({ object_id: O.enjoy, contract_number: no('ТИНДЖ', 3) })), no('ТИНДЖ', 3), 'свой номер — любой, кто правит реестр')
      assert.equal(counter('ТИНДЖ'), 3)
      assert.throws(() => as(U.editor, insert({ object_id: O.enjoy, contract_number: `ТИНДЖ-ДП-${YY}-3` })), /contracts_scheme_number_uniq/)
      assert.throws(() => sql(insert({ contract_kind: 'sale' })), /contract_kind/)
    })

    it('«Заключение: договор подряда» — договор с номером из заявки; номер по схеме уже занят — договор без номера и причина', () => {
      const ok = request(U.author, { object: O.req, type: 'conclude_dp', number: ` ${no('ТЗАЯВ', 1)} ` })
      assert.equal(docOf(ok, `contract_number || ' ' || status`), `${no('ТЗАЯВ', 1)} new_request`)
      assert.equal(counter('ТЗАЯВ'), 1)
      assert.match(requestLog(ok), new RegExp(`Договор создан в «Реестре по договорам»: ID \\d+, № ${no('ТЗАЯВ', 1)}$`))
      const taken = request(U.author, { object: O.req, cp: CP.b, type: 'conclude_dp', number: no('ТЗАЯВ', 1) })
      assert.equal(docOf(taken), '—')
      assert.match(docOf(taken, 'notes'), new RegExp(`№ в заявке: ${no('ТЗАЯВ', 1)} — такой номер в реестре уже занят`))
      assert.match(requestLog(taken), /без номера: № .* уже занят другим договором/)
      const none = request(U.author, { object: O.req, type: 'conclude_dp' })
      assert.equal(docOf(none), '—')
      assert.match(requestLog(none), /, без номера$/)
    })

    it('остальные типы — как в 20270430: «Заключение: ДР» и «прочий» номера не несут, «Проверка» — номер документа', () => {
      for (const type of ['conclude_sale', 'conclude_other']) assert.equal(docOf(request(U.author, { object: O.req, type, number: 'НЕ-НОМЕР' })), '—', type)
      const doc = request(U.author, { object: O.bare, type: 'check_contract', number: '77/1-К' })
      assert.equal(docOf(doc), '77/1-К')
      const ds = request(U.author, { object: O.bare, type: 'check_ds', number: 'ДС №4 к 77/1-К' })
      assert.equal(docOf(ds, `record_type || ' ' || contract_number`), 'ds_extra 4')
      as(U.editor, insert({ object_id: O.bare, contract_number: `ТБЕЗ-ДП-${YY}-007` }))
      const zeros = request(U.author, { object: O.bare, type: 'check_contract', number: `ТБЕЗ-ДП-${YY}-7` })
      assert.equal(docOf(zeros), '', 'тот же номер без ведущих нулей — второй договор не создаётся')
      assert.match(requestLog(zeros), /уже есть договор ID \d+ с тем же номером/)
    })

    it('«Отмена заявки» и «Нет визы ИВ» — договор и ДС остаются «Новой заявкой»; взяли в работу — «В работе»', () => {
      const state = (id) => docOf(id, `concat_ws(' ', status, coalesce(accepted_date::text, '—'))`)
      const move = (id, status) => as(U.editor, `update public.doc_check_requests set status = '${status}' where id = '${id}'`)
      const today = sql(`select (now() at time zone 'Europe/Moscow')::date`)
      const dp = request(U.author, { object: O.req, type: 'conclude_dp' })
      const base = request(U.author, { object: O.bare, cp: CP.b, type: 'check_sale', number: 'ОТМЕНА-1' })
      const ds = request(U.author, { object: O.bare, cp: CP.b, type: 'check_ds', number: 'ДС №4 к ОТМЕНА-1' })
      for (const [id, away] of [[dp, 'cancelled'], [base, 'no_iv_visa'], [ds, 'cancelled']]) {
        move(id, away)
        assert.equal(state(id), 'new_request —', away)
        move(id, 'in_progress')
        assert.equal(state(id), `in_work ${today}`)
      }
      const late = request(U.author, { object: null, type: 'check_ds' })
      move(late, 'cancelled')
      as(U.editor, `update public.doc_check_requests set doc_type = 'conclude_dp' where id = '${late}'`)
      assert.equal(state(late), 'new_request —', 'договор создан по уже отменённой заявке')
    })

    // Прежний портал (Supabase) через osp-api к данным не ходит: модуль работает только с базой Яндекса.
    if (stand.yandex) describe('модуль сервера на этой базе', { skip: noServer }, () => {
      let pool, api
      const RIGHTS = { admin: { admin: true, can: () => true }, editor: { admin: false, can: () => true }, author: { admin: false, can: (s) => s !== 'contracts' }, scoped: { admin: false, can: () => true } }
      const guard = (user, name, method, body, query = '') => api.guard({ who: { userId: U[user], email: '' }, rights: RIGHTS[user], name, method,
        params: new URLSearchParams(query), body: Buffer.from(JSON.stringify(body)), contentType: 'application/json' })
      const next = (user, objectId) => api.next({ who: { userId: U[user], email: '' }, objectId })
      const text = (r) => r?.refusal && `${r.refusal.status} ${r.refusal.body.code} ${r.refusal.body.message}`
      const displayOf = (number) => sql(`select display_id from public.contracts where contract_number = ${lit(number)} order by created_at, id limit 1`)

      before(async () => {
        const { createDb } = await import(path.join(SERVER, 'src', 'lib', 'db.js'))
        const { createContractNumbers } = await import(path.join(SERVER, 'src', 'lib', 'contractNumbers.js'))
        sql(objectScope())
        // Сервер ходит учёткой-владельцем таблиц, не суперпользователем.
        pool = createDb({ url: `postgres://${OWNER}@127.0.0.1:${db.port}/postgres`, caFile: '', max: 4, secondLockRole: '' })
        api = createContractNumbers({ db: pool })
      })
      after(() => pool?.close?.())

      it('следующий номер: занятая полоса и дальний номер пропускаются; нет кода и чужой объект — причина', async () => {
        assert.equal((await next('editor', O.gap)).number, no('ТПОЛОС', 4))
        sql(`update public.contract_number_counters set last_number = 899 where code_key = 'ТПОЛОС'`)
        assert.equal((await next('editor', O.gap)).number, no('ТПОЛОС', 901))
        assert.deepEqual(await next('author', O.bare), { number: null, reason: 'no_code' })
        assert.deepEqual(await next('scoped', O.gap), { number: null, reason: 'no_object' })
        assert.equal((await next('scoped', O.enjoy)).number, no('ТИНДЖ', 4))
      })

      it('повтор: форма, импорт, смена номера и восстановление — отказ с ID; прежние повторы не мешают; чужой объект — без ID', async () => {
        const taken = new RegExp(`^409 23505 Номер «15/2-П» уже есть у договора ID \\d+\\.`)
        assert.match(text(await guard('editor', 'contracts', 'POST', { contract_number: '15/2-П', object_id: O.king })), taken)
        assert.match(text(await guard('editor', 'contracts', 'POST', [{ contract_number: 'НОВЫЙ-1', object_id: O.king }, { contract_number: '№ 15/2-п', object_id: O.king }])), /409 23505/)
        const twin = sql(`select id from public.contracts where contract_number = '15/2-п'`)
        assert.equal(await guard('editor', 'contracts', 'PATCH', { contract_number: '15/2-п', work_name: 'x' }, `id=eq.${twin}`), null)
        const gone = sql(insert({ contract_number: '15/2-П', deleted_at: '2026-12-01' }, 'id'))
        assert.match(text(await guard('editor', 'contracts', 'PATCH', { deleted_at: null }, `id=eq.${gone}`)), taken)
        const sale = no('ТКИНГ', 1)
        assert.match(text(await guard('editor', 'contracts', 'POST', { contract_number: sale, object_id: O.king })), new RegExp(`ID ${displayOf(sale)}\\.`))
        assert.match(text(await guard('scoped', 'contracts', 'POST', { contract_number: sale, object_id: O.enjoy })), /уже занят\. /)
      })

      it('восстановление заявки, с которой вернётся договор с занятым номером, — отказ', async () => {
        const dp = request(U.author, { object: O.enjoy, cp: CP.b, type: 'check_contract', number: 'ВЕРНИ-1' })
        as(U.editor, `update public.doc_check_requests set deleted_at = now() where id = '${dp}'`)
        assert.equal(docOf(dp, 'deleted_at is not null'), 't')
        const free = await guard('editor', 'doc_check_requests', 'PATCH', { deleted_at: null }, `id=eq.${dp}`)
        free.release()
        as(U.admin, insert({ contract_number: 'ВЕРНИ-1' }))
        assert.match(text(await guard('editor', 'doc_check_requests', 'PATCH', { deleted_at: null }, `id=eq.${dp}`)), /409 23505 .*ID \d+/)
      })

      it('«Проверка: ДС» стала заключением: сервер ждёт следующий номер, база уносит ДС и создаёт договор с ним; ДС в работе — остаётся', async () => {
        as(U.editor, insert({ object_id: O.gap, contract_number: 'СМЕНА-1' }))
        const ds = request(U.author, { object: O.gap, type: 'check_ds', number: 'ДС №9 к СМЕНА-1' })
        const linked = docOf(ds, 'id')
        assert.equal(docOf(ds, `record_type || ' ' || status`), 'ds_extra new_request')
        const ask = () => api.next({ who: { userId: U.editor, email: '' }, objectId: O.gap, requestId: ds })
        const retype = (number) => guard('editor', 'doc_check_requests', 'PATCH', { doc_type: 'conclude_dp', ...(number ? { doc_number: number } : {}) }, `id=eq.${ds}`)
        const { number } = await ask()
        assert.ok(number, 'ДС, с которым не работали, номеру не мешает')
        assert.match(text(await retype()), /^409 OSP_NUMBER_STALE/)

        as(U.editor, `update public.contracts set status = 'in_work' where id = '${linked}'`)
        assert.deepEqual(await ask(), { number: null, reason: 'has_contract' })
        assert.match(text(await retype(number)), /^403 42501/)
        as(U.editor, `update public.contracts set status = 'new_request' where id = '${linked}'`)

        const held = await retype(number)
        as(U.editor, `update public.doc_check_requests set doc_type = 'conclude_dp', doc_number = ${lit(number)} where id = '${ds}'`)
        held.release()
        assert.equal(docOf(ds, `record_type || ' ' || contract_number`), `dp ${number}`)
        assert.equal(sql(`select deleted_at is not null and doc_check_request_id is null from public.contracts where id = '${linked}'`), 't')
      })

      it('двадцать одновременных заявок и договоров с одним номером: у каждого свой, повторов и пропусков нет', async () => {
        const one = async (i) => {
          const isRequest = i % 2 === 0
          let number = no('ТГОНК', 1)
          for (let attempt = 0; attempt < 40; attempt += 1) {
            const body = isRequest ? { doc_type: 'conclude_dp', object_id: O.race, doc_number: number } : { object_id: O.race, contract_number: number }
            const r = await guard(isRequest ? 'author' : 'editor', isRequest ? 'doc_check_requests' : 'contracts', 'POST', body)
            if (r.release) {
              await new Promise((done) => setTimeout(done, 5))
              if (isRequest) request(U.author, { object: O.race, type: 'conclude_dp', number })
              else as(U.editor, insert({ object_id: O.race, contract_number: number }))
              r.release()
              return number
            }
            assert.equal(r.refusal.status, 409, text(r))
            number = (await next('editor', O.race)).number
          }
          throw new Error('номер не достался')
        }
        const got = await Promise.all(Array.from({ length: 20 }, (_, i) => one(i)))
        assert.deepEqual(got.sort(), Array.from({ length: 20 }, (_, i) => no('ТГОНК', i + 1)))
        assert.equal(sql(`select count(distinct contract_number) || ' ' || count(*) from public.contracts where object_id = '${O.race}'`), '20 20')
      })
    })

    it('откат — снова 20270431 (номер выдаёт база), номера на месте; миграция встаёт снова', () => {
      const was = numbers()
      rollback()
      rollback()
      assert.equal(numbers(), was)
      assert.equal(sql(`select count(*) from pg_trigger where tgname in ('contracts_number_access', 'contracts_number_assign')`), '2')
      assert.doesNotMatch(psqlAt(db.port, null, { file: file('migration', 'backup', 'checks', '20270431.sql') }), /^FAIL/m)
      if (stand.yandex) sql('grant execute on function public.contract_number_full_key(text), public.doc_check_number_key(text), public.doc_check_number_spaced(text), public.doc_check_number_clean(text) to authenticated')
      assert.equal(as(U.editor, insert({ contract_kind: 'sale' })), no('ТКИНГ', 2, 'ДР'), 'счётчик ДР восстановлен по номерам реестра')
      apply()
      assert.doesNotMatch(checkOut(), /^FAIL/m)
    })
  })
}

describe('Номера договоров — на сервере: база, где 20270431 не было (прежний портал)', { skip: skipReason(), timeout: 900000 }, () => {
  let db
  before(() => { db = startSnapshot(); prepare(db, false); psqlAt(db.port, PEOPLE) })
  after(() => db?.stop())

  it('миграция встаёт поверх 20270430, проверка — все OK', () => {
    psqlAt(db.port, null, { file: SUPABASE })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
  })
})

describe('Номера договоров — на сервере: на копии прода (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db, tmp
  let applied = ''
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-number-server-'))
    db = startSingleOwner(latestVerifiedCopy())
    const res = spawnSync('bash', [file('migration', 'target', 'migrate.sh'), db.envFile, '--yes'], {
      encoding: 'utf8', cwd: ROOT, timeout: 20 * 60 * 1000,
      env: { ...process.env, PROBE_REPORT_DIR: path.join(tmp, 'reports'), BACKUP_OUT_DIR: path.join(tmp, 'exports'), PROBE_CONNECT_TIMEOUT: '5' } })
    applied = res.stdout + res.stderr
    assert.equal(res.status, 0, applied)
  })
  after(() => { db?.stop(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }) })

  it('обе миграции применились с проверкой прав', () => {
    for (const name of [PREV, NAME]) assert.match(applied, new RegExp(`OK ${name}: применена`))
  })
})
