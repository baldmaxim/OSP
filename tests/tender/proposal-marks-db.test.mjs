// Цвет шапки компании в «Сводных КП» (миграция 20270415_tender_proposal_marks, только база Яндекса) — база и шлюз:
//   • один цвет на тендер × компанию (green / yellow / red), «без цвета» — удаление строки, кто и когда менял — из базы;
//   • права: читает просмотр «Тендеров», пишет только правка «Тендеров»; «Тендеры на материалы», роль без разделов,
//     заблокированный и подрядчик (даже с правами роли: osp_can у него ложно) не видят и не пишут ничего;
//   • цвет уходит вместе с тендером и с компанией;
//   • .check.sql до миграции — FAIL, а не ошибка, после — все OK; повтор безопасен; откат и повторное применение;
//   • шлюз: таблица открыта только вошедшему, правила разделов — просмотр и правка «Тендеров», в списках подрядчика её нет.
// Как у work-rates-db: слепок схемы прода с миграциями-кандидатами плюс заготовка закрытой схемы Яндекса (osp_private,
// osp_meta); запросы вошедшего идут под учёткой без прав суперпользователя. Это не замена migrate.sh на проверенной копии
// прода (её в migration/dumps нет). Нужны Docker и psql. Люди, тендеры и компании вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270415_tender_proposal_marks'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('migration', 'yandex', `${NAME}.sql`)
const CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK_COPY = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const skip = skipReason()

const U = {
  editor: '00000000-0000-4000-8000-00000000e501', // правка «Тендеров»
  view: '00000000-0000-4000-8000-00000000e502', // просмотр «Тендеров»
  materials: '00000000-0000-4000-8000-00000000e503', // правка «Тендеров на материалы», «Тендеров» нет
  none: '00000000-0000-4000-8000-00000000e504', // роль без разделов
  contractor: '00000000-0000-4000-8000-00000000e505', // организация подрядчика; у роли права на «Тендеры» выданы
  blocked: '00000000-0000-4000-8000-00000000e506', // правка «Тендеров», но заблокирован
}
const OBJ = '00000000-0000-4000-8000-00000000f501'
const T1 = '00000000-0000-4000-8000-00000000f601'
const T2 = '00000000-0000-4000-8000-00000000f602'
const CP1 = '00000000-0000-4000-8000-00000000f701'
const CP2 = '00000000-0000-4000-8000-00000000f702'

const SEED = `
  insert into public.roles (key, label, is_system) values
    ('m_editor', 'Тест: тендерный отдел', false), ('m_view', 'Тест: просмотр тендеров', false),
    ('m_materials', 'Тест: снабжение', false), ('m_none', 'Тест: без разделов', false),
    ('m_contractor', 'Тест: роль подрядчика с правами', false)
  on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('m_editor', 'tenders', true, true), ('m_view', 'tenders', true, false),
    ('m_materials', 'tenders_materials', true, true), ('m_contractor', 'tenders', true, true);
  insert into public.counterparties (id, name) values ('${CP1}', 'ООО Первый пример'), ('${CP2}', 'ООО Второй пример');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id) values
    ('${U.editor}', 'm_editor', true, false, 'Тендеров Т. Т.', null),
    ('${U.view}', 'm_view', true, false, 'Смотров С. С.', null),
    ('${U.materials}', 'm_materials', true, false, 'Снабженцев С. С.', null),
    ('${U.none}', 'm_none', true, false, 'Безразделов Б. Б.', null),
    ('${U.contractor}', 'm_contractor', true, false, 'Подрядов П. П.', '${CP1}'),
    ('${U.blocked}', 'm_editor', false, true, 'Блокиров Б. Б.', null);
  insert into public.objects (id, name, address) values ('${OBJ}', 'ЖК Цвета', 'Москва');
  insert into public.tenders (id, work_description, object_id, status) values
    ('${T1}', 'Отделка фасада', '${OBJ}', 'Идет тендерная процедура'),
    ('${T2}', 'Кровля', '${OBJ}', 'Идет тендерная процедура');`

describe('Цвет шапок «Сводных КП»: файлы, проверка, шлюз', () => {
  it('миграция — только SQL без BEGIN/COMMIT, команд psql и ролей Supabase; копия проверки дословная; откат есть', () => {
    const code = stripComments(read(MIGRATION))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently|\b(to|from)\s+(anon|authenticated|service_role)\b|SECURITY DEFINER/i)
    assert.equal(read(CHECK_COPY), read(CHECK))
    const checkCode = stripComments(read(CHECK)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(checkCode, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/)
    assert.match(read(ROLLBACK), /ТЕРЯЮТСЯ/)
    assert.doesNotMatch(stripComments(read(ROLLBACK)), /schema_migrations/)
  })

  it('шлюз: только вошедшему, чтение — просмотр «Тендеров», запись — правка; подрядчику ничего', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const json = (n) => JSON.parse(read(path.join(dir, n)))
    assert.deepEqual(json('allow.json').tables.tender_proposal_marks, { authenticated: ['delete', 'insert', 'select', 'update'] })
    const section = json('db-sections.json').tables.tender_proposal_marks
    const VIEW = [{ any: [['tenders', 'view']] }]
    const EDIT = [{ any: [['tenders', 'edit']] }]
    assert.deepEqual([section.read, section.select, section.insert, section.update, section.delete], ['sensitive', VIEW, EDIT, EDIT, EDIT])
    for (const n of ['allow-contractor.json', 'allow-self-contractor.json']) assert.doesNotMatch(read(path.join(dir, n)), /tender_proposal_marks/, n)
    assert.match(read(MIGRATION), /^-- osp:allow table tender_proposal_marks authenticated=select,insert,update,delete$/m)
  })
})

describe('Цвет шапок «Сводных КП»: база Яндекса (одна учётка, правила FORCE RLS)', { skip, timeout: 900000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const internal = (text) => psqlAt(db.port, `begin; set local application_name = 'osp:internal'; ${text}; commit;`)
  // Запрос вошедшего, как его передаёт шлюз: роль и пользователь — в токене; учётка без прав суперпользователя.
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local application_name = 'osp-api';
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role marks_probe;
    ${text};
    commit;`)
  const checkLines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const check = () => internal(read(CHECK).replace(/;\s*$/, ''))
  const rows = () => JSON.parse(sql(`select coalesce(json_agg(json_build_object('t', tender_id, 'cp', counterparty_id, 'color', color,
    'by', updated_by, 'name', updated_by_name) order by tender_id, counterparty_id), '[]') from public.tender_proposal_marks`))
  // Как upsert клиента (supabase-js: on_conflict по паре тендер × компания).
  const upsert = (uid, tender, cp, color, name = 'Тендеров Т. Т.') => as(uid, `insert into public.tender_proposal_marks
      (tender_id, counterparty_id, color, updated_by_name) values ('${tender}', '${cp}', '${color}', '${name}')
    on conflict (tender_id, counterparty_id) do update set color = excluded.color, updated_by_name = excluded.updated_by_name`)
  const changed = (uid, text) => Number(as(uid, `with x as (${text} returning 1) select count(*) from x`))

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    // Заготовка базы Яндекса: закрытая схема (пропуск и роль из токена), записи о ролях политик.
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;`)
    checkBefore = check()
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, `
      CREATE ROLE marks_probe NOLOGIN IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, auth, osp_private TO marks_probe;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.tender_proposal_marks TO marks_probe;`)
    sql(SEED)
  })
  after(() => db?.stop())

  it('.check.sql до миграции — FAIL, а не ошибка; после — все OK; повтор миграции безопасен', () => {
    assert.equal(checkLines(checkBefore).length, 8, checkBefore)
    assert.doesNotMatch(checkBefore, /^OK /m)
    const out = check()
    assert.equal(checkLines(out).filter((l) => l.startsWith('OK ')).length, 8, out)
  })

  it('правка «Тендеров» ставит и меняет цвет: одна строка на тендер и компанию, автор и время — из базы', () => {
    upsert(U.editor, T1, CP1, 'green')
    const first = sql(`select updated_at from public.tender_proposal_marks where tender_id = '${T1}' and counterparty_id = '${CP1}'`)
    upsert(U.editor, T1, CP1, 'red', 'Тендерова А. А.')
    upsert(U.editor, T1, CP2, 'yellow')
    upsert(U.editor, T2, CP1, 'green')
    assert.deepEqual(rows(), [
      { t: T1, cp: CP1, color: 'red', by: U.editor, name: 'Тендерова А. А.' },
      { t: T1, cp: CP2, color: 'yellow', by: U.editor, name: 'Тендеров Т. Т.' },
      { t: T2, cp: CP1, color: 'green', by: U.editor, name: 'Тендеров Т. Т.' },
    ])
    assert.equal(sql(`select (updated_at > '${first}'::timestamptz)::text from public.tender_proposal_marks where tender_id = '${T1}' and counterparty_id = '${CP1}'`), 'true')
    // Присланные клиентом «кто» и «когда» не действуют.
    as(U.editor, `update public.tender_proposal_marks set updated_by = '${U.view}', updated_at = '2000-01-01' where tender_id = '${T2}'`)
    assert.equal(sql(`select (updated_by = '${U.editor}' and updated_at > now() - interval '1 hour')::text from public.tender_proposal_marks where tender_id = '${T2}'`), 'true')
    assert.throws(() => upsert(U.editor, T2, CP2, 'blue'), /violates check constraint/)
    assert.throws(() => upsert(U.editor, T2, CP2, 'green', 'я'.repeat(201)), /violates check constraint/)
    assert.throws(() => upsert(U.editor, '00000000-0000-4000-8000-00000000f6ff', CP2, 'green'), /violates foreign key constraint/)
  })

  it('«без цвета» — удаление строки; другие цвета не трогаются', () => {
    assert.equal(changed(U.editor, `delete from public.tender_proposal_marks where tender_id = '${T1}' and counterparty_id = '${CP2}'`), 1)
    assert.deepEqual(rows().map((r) => `${r.t === T1 ? 1 : 2}:${r.color}`), ['1:red', '2:green'])
    upsert(U.editor, T1, CP2, 'yellow')
  })

  it('просмотр «Тендеров» только читает', () => {
    assert.equal(as(U.view, 'select count(*) from public.tender_proposal_marks'), '3')
    assert.throws(() => upsert(U.view, T2, CP2, 'green'), /row-level security/)
    assert.throws(() => upsert(U.view, T1, CP1, 'green'), /row-level security/)
    assert.equal(changed(U.view, `update public.tender_proposal_marks set color = 'green'`), 0)
    assert.equal(changed(U.view, 'delete from public.tender_proposal_marks'), 0)
    assert.equal(rows().length, 3)
  })

  it('подрядчик (osp_can ложно), «Тендеры на материалы», роль без разделов и заблокированный — ничего', () => {
    assert.equal(as(U.contractor, `select public.osp_can('tenders', 'view')::text || public.osp_can('tenders', 'edit')::text`), 'falsefalse')
    const before = rows()
    for (const who of ['contractor', 'materials', 'none', 'blocked']) {
      assert.equal(as(U[who], 'select count(*) from public.tender_proposal_marks'), '0', `${who}: не читает`)
      assert.throws(() => upsert(U[who], T2, CP2, 'green'), /row-level security/, `${who}: не добавляет`)
      assert.equal(changed(U[who], `update public.tender_proposal_marks set color = 'green'`), 0, `${who}: не меняет`)
      assert.equal(changed(U[who], 'delete from public.tender_proposal_marks'), 0, `${who}: не удаляет`)
    }
    assert.deepEqual(rows(), before)
    // Без токена учётка портала тоже не видит строк (FORCE RLS и отсутствие пропуска).
    assert.equal(psqlAt(db.port, `begin; set local application_name = 'osp-api'; set local role marks_probe; select count(*) from public.tender_proposal_marks; commit;`), '0')
  })

  it('цвет уходит вместе с тендером и с компанией', () => {
    sql(`delete from public.tenders where id = '${T2}'`)
    assert.equal(sql(`select count(*) from public.tender_proposal_marks where tender_id = '${T2}'`), '0')
    sql(`delete from public.user_roles where counterparty_id = '${CP1}'; delete from public.counterparties where id = '${CP1}'`)
    assert.deepEqual(rows().map((r) => r.cp), [CP2])
  })

  it('откат: таблицы, функции и записей о ролях нет, .check.sql — FAIL; повтор безопасен; миграция ложится снова', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select (to_regclass('public.tender_proposal_marks') is null and to_regprocedure('public.tender_proposal_marks_touch()') is null)::text`), 'true')
    assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name = 'tender_proposal_marks'`), '0')
    assert.match(check(), /^FAIL /m)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(check(), /^FAIL/m)
  })
})
