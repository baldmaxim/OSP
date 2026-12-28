// «Заявки на ДС», доска: свой порядок карточек (миграция 20270423, обе базы; решение владельца 29.12.2026). Три места —
// по этапу, статусу СТО и статусу ОКС; смена статуса без нового места ставит заявку наверх новой колонки (триггер
// dc_requests_board_order). Тела миграций обеих баз совпадают; откат снимает триггер, колонки и данные остаются.
// Временный PostgreSQL (локальный или Docker). Файл Яндекса и его .check.sql выполняются одной транзакцией, как в
// migration/target/migrate.sh: на копии прода (tests/db/yandex-migrations) это без копии не проверить.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { REPO as ROOT } from './lib/stand.mjs'

const file = (p) => path.join(ROOT, p)
const read = (p) => fs.readFileSync(p, 'utf8')
const BEFORE = ['20261108_dc_request_submission_check', '20261117_dc_request_submission_responsible',
  '20261118_dc_request_submission_access', '20270311_dc_request_sto_status']
  .map((n) => file(`supabase/migrations/${n}.sql`))
const SUPABASE = file('supabase/migrations/20270423_dc_request_board_order.sql')
const YANDEX = file('migration/yandex/20270423_dc_request_board_order.sql')
const YANDEX_CHECK = file('migration/yandex/20270423_dc_request_board_order.check.sql')
const PROD_CHECK = file('migration/backup/checks/20270423.sql')
const ROLLBACK = file('migration/rollback/20270423_dc_request_board_order_rollback.sql')
const code = (f) => read(f).replace(/--.*$/gm, '')

describe('Доска заявок на ДС: файлы миграции', () => {
  it('миграции Supabase и базы Яндекса делают одно и то же', () => {
    const body = (f) => code(f)
      .replace(/^\s*(BEGIN|COMMIT|SET LOCAL lock_timeout = '10s');\s*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
    assert.equal(body(YANDEX), body(SUPABASE))
  })

  it('файл Яндекса проходит запреты migrate.sh: без транзакций, psql, CONCURRENTLY и ролей Supabase', () => {
    const sql = code(YANDEX)
    assert.doesNotMatch(sql, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(sql, /^\s*\\/m)
    assert.doesNotMatch(sql, /concurrently/i)
    assert.doesNotMatch(sql, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
  })
})

// Окружение Supabase в минимуме (как в dc-request-submission-access.test.mjs), плюс колонки заявки, которые читает
// триггер: created_at, deleted_at, status с ограничением.
const BOOTSTRAP = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$f$;
GRANT USAGE ON SCHEMA auth, public TO authenticated;
CREATE TABLE public.user_roles (user_id uuid PRIMARY KEY, role text, full_name text, email text);
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_roles_select_self ON public.user_roles FOR SELECT TO authenticated USING (user_id = auth.uid());
GRANT SELECT ON public.user_roles TO authenticated;
CREATE TABLE public.roles (key text PRIMARY KEY, label text NOT NULL);
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY roles_select_auth ON public.roles FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.roles TO authenticated;
INSERT INTO public.roles VALUES ('udorojanie', 'Отдел по удорожанию'), ('sto', 'Сметно-технический отдел'), ('lawyer', 'Юрист');
CREATE TABLE public.dc_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ds_number text, notes text,
  status text NOT NULL DEFAULT 'contract_check' CHECK (status IN ('contract_check', 'check_result', 'in_work', 'completed')),
  created_at timestamptz DEFAULT now(), updated_at timestamptz, deleted_at timestamptz
);
ALTER TABLE public.dc_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dc_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY dc_requests_all ON public.dc_requests FOR ALL TO authenticated USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON public.dc_requests TO authenticated;
`
const COST = '44444444-4444-4444-8444-444444444444'
const LAWYER = '22222222-2222-4222-8222-222222222222'
const STO = '33333333-3333-4333-8333-333333333333'

// Три набора: колонка статуса, колонка места, значения «откуда» и «куда», кто меняет на странице.
const SETS = [
  { status: 'status', place: 'stage', column: 'board_order_stage', from: 'contract_check', to: 'in_work', who: LAWYER },
  { status: 'sto_status', place: 'sto', column: 'board_order_sto', from: 'not_started', to: 'in_progress', who: STO },
  { status: 'submission_check', place: 'oks', column: 'board_order_oks', from: 'not_checked', to: 'submitted', who: COST },
]
const TOP = 999999999999

describe('Доска заявок на ДС в базе: место карточки и триггер', { skip: pgAvailable() ? false : 'нет PostgreSQL (initdb/pg_ctl или Docker)', timeout: 300000 }, () => {
  let db
  const lines = (out) => out.split('\n').filter(Boolean)
  const json = (sql) => JSON.parse(db.exec(`SELECT coalesce(json_agg(r), '[]') FROM (${sql}) r;`).trim())
  const row = (ds) => json(`SELECT status, sto_status, submission_check, board_order_stage AS stage, board_order_sto AS sto,
    board_order_oks AS oks FROM public.dc_requests WHERE ds_number = '${ds}'`)[0]
  const serverNow = () => Number(db.exec('SELECT extract(epoch FROM now());').trim())
  const add = (ds, values = {}) => {
    const names = ['ds_number', ...Object.keys(values)]
    const sql = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : /^now\(\)/.test(v) ? v : `'${v}'`)
    db.exec(`INSERT INTO public.dc_requests (${names.join(', ')}) VALUES ('${ds}'${Object.values(values).map((v) => `, ${sql(v)}`).join('')});`)
  }
  const update = (who, ds, set) => db.asUser(who, `UPDATE public.dc_requests SET ${set} WHERE ds_number = '${ds}';`)
  // Заявка встала по часам сервера: между временем до и после запроса.
  const atServerTime = (act, ds, place) => {
    const from = serverNow()
    act()
    const to = serverNow()
    const value = row(ds)[place]
    assert.ok(value >= from && value <= to, `${ds}.${place} = ${value}, ожидалось время сервера ${from}…${to}`)
  }
  const assertChecks = (file_, expectOk) => {
    const out = lines(db.exec(read(file_)))
    const name = path.basename(file_)
    assert.ok(out.length === 8 && out.every((l) => /^(OK|FAIL) /.test(l)), `${name}:\n${out.join('\n')}`)
    if (expectOk) assert.ok(out.every((l) => l.startsWith('OK ')), `${name}:\n${out.join('\n')}`)
    else assert.ok(out.some((l) => l.startsWith('FAIL ')), `${name}:\n${out.join('\n')}`)
  }

  before(() => {
    db = new TestDatabase()
    db.start()
    db.exec(BOOTSTRAP)
    db.exec(`INSERT INTO public.user_roles VALUES
      ('${COST}', 'udorojanie', 'Удорожаев Иван Петрович', 'u@example.invalid'),
      ('${STO}', 'sto', 'Сметчиков Семён Семёнович', 's@example.invalid'),
      ('${LAWYER}', 'lawyer', 'Юристов Юрий Юрьевич', 'l@example.invalid');`)
    for (const f of BEFORE) db.applyFile(f)
  })
  after(() => db?.stop())
  beforeEach(() => db.exec('DELETE FROM public.dc_requests;'))

  it('проверки до миграции — FAIL, а не ошибка', () => {
    assertChecks(PROD_CHECK, false)
    assertChecks(YANDEX_CHECK, false)
  })

  it('файл Яндекса и его проверка — одной транзакцией, как в migrate.sh: только OK; вариант Supabase поверх — тоже', () => {
    add('old')
    const out = lines(db.exec(`BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '300s';
SET LOCAL application_name = 'osp:internal';
${read(YANDEX)}
${read(YANDEX_CHECK)}
COMMIT;`))
    assert.ok(out.length === 8 && out.every((l) => l.startsWith('OK ')), out.join('\n'))
    db.applyFile(SUPABASE)
    assertChecks(PROD_CHECK, true)
    assertChecks(YANDEX_CHECK, true)
    // Прежние заявки без места — стоят по времени создания.
    assert.deepEqual([row('old').stage, row('old').sto, row('old').oks], [null, null, null])
  })

  it('новая заявка — без места; правка без смены статуса место не меняет', () => {
    add('a')
    add('b', { status: 'in_work', board_order_stage: 10, board_order_sto: 20, board_order_oks: 30 })
    for (const ds of ['a', 'b']) {
      const before_ = row(ds)
      update(LAWYER, ds, `notes = 'примечание', updated_at = now()`)
      // Те же значения статусов (форма, выгрузка) — не смена.
      update(LAWYER, ds, 'status = status, sto_status = sto_status, submission_check = submission_check')
      assert.deepEqual(row(ds), before_)
    }
    assert.deepEqual([row('a').stage, row('a').sto, row('a').oks], [null, null, null])
    // Перестановка внутри колонки — пишется только место.
    update(LAWYER, 'b', 'board_order_stage = 11.5')
    assert.deepEqual([row('b').stage, row('b').sto, row('b').oks], [11.5, 20, 30])
  })

  it('смена статуса в пустую колонку — место по часам сервера; места других наборов не трогаются', () => {
    for (const set of SETS) {
      const ds = `empty-${set.place}`
      add(ds)
      atServerTime(() => update(set.who, ds, `${set.status} = '${set.to}'`), ds, set.place)
      for (const other of SETS.filter((s) => s !== set)) assert.equal(row(ds)[other.place], null, `${ds}: ${other.column}`)
    }
  })

  it('верх колонки выше часов сервера — новая на 1 выше; чужие колонки и удалённые не считаются', () => {
    const high = Math.floor(serverNow()) + 1_000_000
    for (const set of SETS) {
      db.exec('DELETE FROM public.dc_requests;')
      add('head', { [set.status]: set.to, [set.column]: high })
      add('low', { [set.status]: set.to, [set.column]: 5 })
      add('deleted', { [set.status]: set.to, [set.column]: high + 500, deleted_at: 'now()' })
      add('elsewhere', { [set.column]: high + 900 })
      // Своё прежнее место в старой колонке выше всех — на расчёт не влияет.
      add('moved', { [set.status]: set.from, [set.column]: high + 700 })
      update(set.who, 'moved', `${set.status} = '${set.to}'`)
      assert.equal(row('moved')[set.place], high + 1, set.column)
      assert.equal(row('head')[set.place], high, 'соседки не меняются')
    }
  })

  it('у верхней карточки без места — её время создания', () => {
    add('head', { status: 'in_work', created_at: `now() + interval '10 days'` })
    add('moved')
    const created = Number(db.exec(`SELECT extract(epoch FROM created_at) FROM public.dc_requests WHERE ds_number = 'head';`).trim())
    update(LAWYER, 'moved', `status = 'in_work'`)
    assert.ok(Math.abs(row('moved').stage - (created + 1)) < 0.001, `${row('moved').stage} и ${created}`)
  })

  it('крайнее значение у верхней карточки не запирает колонку: место не выше 999999999999', () => {
    for (const set of SETS) {
      for (const [n, extreme] of [999999999999.5, TOP, -1].entries()) {
        db.exec('DELETE FROM public.dc_requests;')
        add('head', { [set.status]: set.to, [set.column]: extreme })
        add('moved')
        if (n < 2) {
          update(set.who, 'moved', `${set.status} = '${set.to}'`)
          assert.equal(row('moved')[set.place], TOP, `${set.column} над ${extreme}`)
        } else {
          // Верх ниже часов — по часам сервера.
          atServerTime(() => update(set.who, 'moved', `${set.status} = '${set.to}'`), 'moved', set.place)
        }
      }
    }
  })

  it('место в том же запросе сохраняется; пересланное прежнее — как «без места», наверх', () => {
    const high = Math.floor(serverNow()) + 1_000_000
    for (const set of SETS) {
      db.exec('DELETE FROM public.dc_requests;')
      add('head', { [set.status]: set.to, [set.column]: high })
      add('dropped')
      update(set.who, 'dropped', `${set.status} = '${set.to}', ${set.column} = 123.5`)
      assert.equal(row('dropped')[set.place], 123.5, `${set.column}: бросок на место`)
      // Строку переслали целиком: статус новый, место прежнее.
      add('resent', { [set.column]: 7 })
      update(set.who, 'resent', `${set.status} = '${set.to}', ${set.column} = 7`)
      assert.equal(row('resent')[set.place], high + 1, `${set.column}: прежнее место`)
      add('empty')
      update(set.who, 'empty', `${set.status} = '${set.to}', ${set.column} = NULL`)
      assert.equal(row('empty')[set.place], high + 2, `${set.column}: прежнее пустое`)
    }
  })

  it('несколько заявок одним UPDATE встают друг над другом, а не на одно место', () => {
    const high = Math.floor(serverNow()) + 1_000_000
    add('head', { status: 'completed', board_order_stage: high })
    for (const ds of ['b1', 'b2', 'b3']) add(ds, { status: 'in_work', board_order_stage: 100 })
    add('stays', { status: 'completed', board_order_stage: 50 })
    db.asUser(LAWYER, `UPDATE public.dc_requests SET status = 'completed' WHERE ds_number <> 'head';`)
    assert.deepEqual(['b1', 'b2', 'b3'].map((ds) => row(ds).stage).sort((x, y) => x - y), [high + 1, high + 2, high + 3])
    assert.equal(row('stays').stage, 50, 'статус не менялся')
    assert.equal(row('head').stage, high)
    // В пустую колонку — тоже разные места, начиная с часов сервера.
    const from = serverNow()
    db.asUser(LAWYER, `UPDATE public.dc_requests SET status = 'check_result' WHERE ds_number LIKE 'b%';`)
    const places = ['b1', 'b2', 'b3'].map((ds) => row(ds).stage).sort((x, y) => x - y)
    assert.ok(places[0] >= from && places[0] <= serverNow(), `${places[0]}`)
    assert.ok(places[1] - places[0] > 0.999 && places[2] - places[1] > 0.999, places.join(', '))
  })

  it('вместе с подписью статуса ОКС: отдел — подпись и место; чужой — 42501, место не меняется', () => {
    add('r')
    const resp = () => json(`SELECT submission_by AS by, submission_resp_user_id AS resp, submission_at IS NOT NULL AS stamped
      FROM public.dc_requests WHERE ds_number = 'r'`)[0]
    const denied = db.tryAsUser(LAWYER, `UPDATE public.dc_requests SET submission_check = 'accepted' WHERE ds_number = 'r';`)
    assert.equal(denied.ok, false)
    assert.match(denied.error, /Статус ОКС меняет только отдел по удорожанию/)
    assert.deepEqual([row('r').submission_check, row('r').oks], ['not_checked', null])
    atServerTime(() => update(COST, 'r', `submission_check = 'accepted', status = 'in_work'`), 'r', 'oks')
    assert.equal(row('r').stage, row('r').oks, 'оба набора — по одним часам запроса')
    assert.deepEqual(resp(), { by: COST, resp: COST, stamped: true })
    // Только место статуса ОКС — подпись не трогается и не проверяется.
    update(LAWYER, 'r', 'board_order_oks = 3')
    assert.deepEqual([row('r').oks, resp().by], [3, COST])
  })

  it('служебная операция без вошедшего — тот же порядок', () => {
    add('r')
    atServerTime(() => db.exec(`UPDATE public.dc_requests SET status = 'completed' WHERE ds_number = 'r';`), 'r', 'stage')
  })

  it('ограничение: NaN, бесконечности и ±1e12 не проходят; крайние допустимые и пусто — проходят', () => {
    add('r')
    for (const { column } of SETS) {
      for (const bad of [`'NaN'`, `'Infinity'`, `'-Infinity'`, '1e12', '-1e12']) {
        const res = db.tryAsUser(LAWYER, `UPDATE public.dc_requests SET ${column} = ${bad} WHERE ds_number = 'r';`)
        assert.equal(res.ok, false, `${column} = ${bad}`)
        assert.match(res.error, /dc_requests_board_order_check/, `${column} = ${bad}`)
      }
      for (const good of [String(TOP), `-${TOP}`, '0', 'NULL']) update(LAWYER, 'r', `${column} = ${good}`)
    }
  })

  it('повтор миграций обеих баз ничего не меняет', () => {
    add('r', { status: 'in_work', board_order_stage: 10, board_order_sto: 20, board_order_oks: 30 })
    const before_ = row('r')
    db.applyFile(SUPABASE)
    db.applyFile(YANDEX)
    assert.deepEqual(row('r'), before_)
    assert.equal(json(`SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.dc_requests'::regclass AND tgname = 'dc_requests_board_order'`).length, 1)
    assertChecks(YANDEX_CHECK, true)
  })

  // Объект с нужным именем — ещё не нужная схема: обе проверки называют то, что не так.
  it('чужая схема под теми же именами — FAIL: пустое или слабое ограничение, функция без search_path, чужая функция или условие триггера', () => {
    const constraint = (check) => `ALTER TABLE public.dc_requests DROP CONSTRAINT dc_requests_board_order_check;
      ALTER TABLE public.dc_requests ADD CONSTRAINT dc_requests_board_order_check CHECK (${check});`
    const samples = [
      ['CHECK (true)', constraint('true'), /^FAIL ограничение/],
      ['без одной колонки', constraint('abs(board_order_stage) < 1e12 AND abs(board_order_sto) < 1e12'), /^FAIL ограничение/],
      ['другая граница', constraint('abs(board_order_stage) < 1e15 AND abs(board_order_sto) < 1e15 AND abs(board_order_oks) < 1e15'), /^FAIL ограничение/],
      ['условие обойдено через OR', constraint('abs(board_order_stage) < 1e12 AND abs(board_order_sto) < 1e12 AND abs(board_order_oks) < 1e12 OR true'), /^FAIL ограничение/],
      ['без search_path', 'ALTER FUNCTION public.dc_requests_board_order() RESET search_path;', /^FAIL функция триггера — с search_path/],
      ['триггер зовёт другую функцию', `CREATE FUNCTION public.dc_requests_other() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
        DROP TRIGGER dc_requests_board_order ON public.dc_requests;
        CREATE TRIGGER dc_requests_board_order BEFORE UPDATE OF status, sto_status, submission_check ON public.dc_requests
          FOR EACH ROW EXECUTE FUNCTION public.dc_requests_other();`, /^FAIL триггер dc_requests_board_order на месте/],
      ['триггер с условием WHEN (false)', `DROP TRIGGER dc_requests_board_order ON public.dc_requests;
        CREATE TRIGGER dc_requests_board_order BEFORE UPDATE OF status, sto_status, submission_check ON public.dc_requests
          FOR EACH ROW WHEN (false) EXECUTE FUNCTION public.dc_requests_board_order();`, /^FAIL триггер dc_requests_board_order на месте/],
    ]
    for (const [what, breakage, expected] of samples) {
      db.exec(breakage)
      for (const check of [PROD_CHECK, YANDEX_CHECK]) {
        const failed = lines(db.exec(read(check))).filter((l) => l.startsWith('FAIL '))
        assert.equal(failed.length, 1, `${what}, ${path.basename(check)}: ${failed.join(' | ')}`)
        assert.match(failed[0], expected, `${what}, ${path.basename(check)}`)
      }
      // Повторное применение миграции возвращает всё на место.
      db.applyFile(SUPABASE)
      assertChecks(PROD_CHECK, true)
      assertChecks(YANDEX_CHECK, true)
    }
    db.exec('DROP FUNCTION public.dc_requests_other();')
  })

  it('откат: триггера и функции нет, колонки, данные и ограничение на месте; повторное применение возвращает', () => {
    add('r', { board_order_stage: 10 })
    db.applyFile(ROLLBACK)
    db.applyFile(ROLLBACK)
    assert.equal(row('r').stage, 10)
    update(LAWYER, 'r', `status = 'in_work'`)
    assert.equal(row('r').stage, 10, 'смена статуса карточку не поднимает')
    assert.equal(db.tryAsUser(LAWYER, `UPDATE public.dc_requests SET board_order_stage = 'NaN' WHERE ds_number = 'r';`).ok, false)
    assert.equal(db.exec(`SELECT to_regprocedure('public.dc_requests_board_order()') IS NULL;`).trim(), 't')
    assertChecks(PROD_CHECK, false)
    db.applyFile(SUPABASE)
    assertChecks(PROD_CHECK, true)
    atServerTime(() => update(LAWYER, 'r', `status = 'completed'`), 'r', 'stage')
  })
})
