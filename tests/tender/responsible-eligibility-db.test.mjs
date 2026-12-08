// 20270313_responsible_eligibility (решение владельца 08.12.2026): кого можно назначать ответственным — настройка /admin →
// «Ответственные»: роль целиком или человек (добавлен / исключён); список для страницы — responsible_candidates(ключ); ответственный
// заявки на ДС — пользователь портала (перенос из «Сотрудников» по ФИО). На слепке схемы прода: проверка для прода до миграции —
// FAIL, а не ошибка; начальная настройка = прежние правила (роли ОКС и СТО, «Инженер ОСП» по ФИО); исключение сильнее роли;
// пишет и читает настройку только администратор; список — только тому, кто видит раздел выбора; перенос; повтор и откат.
// Нужны Docker и psql. Люди вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { RESPONSIBLE_PICKERS } from '../../src/utils/responsiblePickers.js'

const NAME = '20270313_responsible_eligibility'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270313.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const okLines = (out) => out.split('\n').filter((l) => l.startsWith('OK ')).length

const U = {
  eng1: '00000000-0000-4000-8000-0000000f0101', // «Инженер ОСП» в «Сотрудниках» без отчества, роль engineer
  eng2: '00000000-0000-4000-8000-0000000f0102', // роль engineer, в «Сотрудниках» не «Инженер ОСП»
  adm: '00000000-0000-4000-8000-0000000f0103', // администратор, в «Сотрудниках» — «инженер осп» (регистр, пробелы)
  amb1: '00000000-0000-4000-8000-0000000f0104', // однофамильцы: «Инженер ОСП» «Двойнов Илья» — неоднозначно
  amb2: '00000000-0000-4000-8000-0000000f0105',
  cost: '00000000-0000-4000-8000-0000000f0106', // отдел по удорожанию (по названию роли)
  sto: '00000000-0000-4000-8000-0000000f0107', // СТО (ключ sto…)
  smeta: '00000000-0000-4000-8000-0000000f0108', // СТО (по названию роли «сметн»)
  blocked: '00000000-0000-4000-8000-0000000f0109', // СТО, учётка заблокирована
  cpty: '00000000-0000-4000-8000-0000000f0110', // учётка подрядчика с ролью СТО — не сотрудник
  otiz: '00000000-0000-4000-8000-0000000f0111', // ОТИЗ
  viewer: '00000000-0000-4000-8000-0000000f0112', // видит заявки на ДС
  noview: '00000000-0000-4000-8000-0000000f0113', // сотрудник без раздела заявок
}
const C = {
  eng1: '00000000-0000-4000-8000-0000000f0201', adm: '00000000-0000-4000-8000-0000000f0202', amb: '00000000-0000-4000-8000-0000000f0203',
  ghost: '00000000-0000-4000-8000-0000000f0204', cost: '00000000-0000-4000-8000-0000000f0205', eng2: '00000000-0000-4000-8000-0000000f0206',
}
const R = {
  eng1: '00000000-0000-4000-8000-0000000f0301', amb: '00000000-0000-4000-8000-0000000f0302', ghost: '00000000-0000-4000-8000-0000000f0303',
  cost: '00000000-0000-4000-8000-0000000f0304', none: '00000000-0000-4000-8000-0000000f0305',
}
const O = '00000000-0000-4000-8000-0000000f0401'
const CP = '00000000-0000-4000-8000-0000000f0402'
const PEOPLE = `
  insert into public.roles (key, label, is_system) values
    ('admin', 'Администратор', true), ('engineer', 'Инженер ОСП', true), ('contractor', 'Подрядчик', true),
    ('rsp_cost', 'Тест: Отдел по Удорожанию', false), ('stox_test', 'Тест: СТО', false), ('rsp_smeta', 'Тест: Сметно-технический', false),
    ('otiz', 'ОТИЗ', false), ('rsp_viewer', 'Тест: смотрит заявки', false), ('rsp_noview', 'Тест: без заявок', false)
    on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('rsp_viewer', 'dc_requests', true, false), ('rsp_cost', 'dc_requests', true, false), ('rsp_noview', 'tasks', true, false)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;
  insert into public.counterparties (id, name) values ('${CP}', 'ООО Тест Подрядчик') on conflict (id) do nothing;
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids) values
    ('${U.eng1}', 'engineer', true, false, 'Инженеров Иван Иванович', 'rsp-1@example.invalid', null, '{}'),
    ('${U.eng2}', 'engineer', true, false, 'Новиков Пётр Петрович', 'rsp-2@example.invalid', null, '{}'),
    ('${U.adm}', 'admin', true, false, 'Админов Олег Олегович', 'rsp-3@example.invalid', null, '{}'),
    ('${U.amb1}', 'engineer', true, false, 'Двойнов Илья Сергеевич', 'rsp-4@example.invalid', null, '{}'),
    ('${U.amb2}', 'rsp_viewer', true, false, 'Двойнов Илья Петрович', 'rsp-5@example.invalid', null, '{}'),
    ('${U.cost}', 'rsp_cost', true, false, 'Удорожанова Анна Андреевна', 'rsp-6@example.invalid', null, '{}'),
    ('${U.sto}', 'stox_test', true, false, 'Сметов Сергей Сергеевич', 'rsp-7@example.invalid', null, '{}'),
    ('${U.smeta}', 'rsp_smeta', true, false, 'Сметнова Вера Викторовна', 'rsp-8@example.invalid', null, '{}'),
    ('${U.blocked}', 'rsp_smeta', false, true, 'Уволенова Зоя Захаровна', 'rsp-9@example.invalid', null, '{}'),
    ('${U.cpty}', 'stox_test', true, false, 'Подрядов Пётр Петрович', 'rsp-10@example.invalid', '${CP}', '{}'),
    ('${U.otiz}', 'otiz', true, false, 'Отизова Ольга Олеговна', 'rsp-11@example.invalid', null, '{}'),
    ('${U.viewer}', 'rsp_viewer', true, false, 'Смотров Виктор Викторович', 'rsp-12@example.invalid', null, '{}'),
    ('${U.noview}', 'rsp_noview', true, false, 'Безразделов Борис Борисович', 'rsp-13@example.invalid', null, '{}');`
const SETUP = `${PEOPLE}
  insert into public.contacts (id, full_name, position) values
    ('${C.eng1}', ' Инженеров  Иван', 'Инженер ОСП'), ('${C.adm}', 'админов олег олегович', ' инженер осп '),
    ('${C.amb}', 'Двойнов Илья', 'Инженер ОСП'), ('${C.ghost}', 'Призраков Пётр', 'Инженер ОСП'),
    ('${C.cost}', 'Удорожанова Анна Андреевна', 'Экономист'), ('${C.eng2}', 'Новиков Пётр Петрович', 'Ведущий инженер');
  insert into public.objects (id, name, address, status) values ('${O}', 'Тест: ЖК Ответственных', 'Москва', 'main_construction');
  insert into public.dc_requests (id, object_id, responsible_contact_id) values
    ('${R.eng1}', '${O}', '${C.eng1}'), ('${R.amb}', '${O}', '${C.amb}'), ('${R.ghost}', '${O}', '${C.ghost}'),
    ('${R.cost}', '${O}', '${C.cost}'), ('${R.none}', '${O}', null);`

describe('Ответственные по настройке из /admin: файлы миграции и шлюз', () => {
  const body = (text) => text.slice(text.indexOf('\n-- ── 1. Каталог'), text.indexOf('-- ── Права'))

  it('тело одно в обеих базах; в базе Яндекса транзакцию задаёт migrate.sh, ролей Supabase в теле нет; функция служебная', () => {
    const a = read(MIGRATION)
    const b = read(YANDEX)
    assert.ok(body(b).length > 5000)
    assert.equal(body(a), body(b))
    assert.doesNotMatch(b, /^\s*(BEGIN|COMMIT)\s*;/m)
    assert.doesNotMatch(body(b), /\b(anon|authenticated|service_role)\b/, 'база Яндекса: одна учётка')
    assert.equal((b.match(/SECURITY DEFINER\n {2}SET search_path = public, pg_temp\n {2}SET application_name = 'osp:internal'/g) || []).length, 1)
    assert.ok(fs.existsSync(YANDEX_CHECK) && fs.existsSync(CHECK) && fs.existsSync(ROLLBACK))
  })

  it('каталог в коде и в базе — те же ключи, подписи и разделы', () => {
    const rows = [...read(MIGRATION).matchAll(/\('(dc_request_[a-z_]+)', '([^']+)', '([^']+)', \d+, '([a-z_]+)'\)/g)]
      .map((m) => ({ key: m[1], label: m[2], section: m[3] }))
    assert.deepEqual(rows, RESPONSIBLE_PICKERS.map(({ key, label, section }) => ({ key, label, section })))
  })

  it('шлюз: каталог и настройка — только администратору; список — праву просмотра заявок на ДС; подрядчику — ничего', () => {
    const allow = JSON.parse(read(file('server', 'osp-api', 'src', 'data', 'allow.json')))
    assert.deepEqual(allow.tables.responsible_pickers, { authenticated: ['select'] })
    assert.deepEqual(allow.tables.responsible_eligibility, { authenticated: ['delete', 'insert', 'select', 'update'] })
    assert.deepEqual(allow.rpc.responsible_candidates, ['authenticated'])
    const sections = JSON.parse(read(file('server', 'osp-api', 'src', 'data', 'db-sections.json')))
    const pick = ({ select, insert, update, delete: del }) => ({ select, insert, update, delete: del })
    assert.deepEqual(pick(sections.tables.responsible_eligibility), { select: 'admin', insert: 'admin', update: 'admin', delete: 'admin' })
    assert.deepEqual(pick(sections.tables.responsible_pickers), { select: 'admin', insert: 'none', update: 'none', delete: 'none' })
    assert.deepEqual(sections.rpc.responsible_candidates.call, [{ any: [['dc_requests', 'view']] }])
    for (const name of ['allow-contractor.json', 'allow-self-contractor.json']) {
      const p = file('server', 'osp-api', 'src', 'data', name)
      if (!fs.existsSync(p)) continue
      assert.doesNotMatch(read(p), /responsible_(pickers|eligibility|candidates)/, name)
    }
  })
})

describe('Ответственные по настройке из /admin: база', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  const list = (uid, key) => as(uid, `select coalesce(string_agg(user_id::text, ',' order by display_name), '') from public.responsible_candidates('${key}')`)
  const ids = (...xs) => xs.join(',')
  const setting = (key) => sql(`select coalesce(string_agg(x, ',' order by x collate "C"), '') from (
    select coalesce(role, user_id::text || case when allow then '+' else '-' end) as x
    from public.responsible_eligibility where picker_key = '${key}') s`)

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) {
      if (path.basename(m) >= `${NAME}.sql`) continue
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    sql(SETUP)
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка для прода: до миграции — FAIL, а не ошибка; после — все OK', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(okLines(out), 7, out)
  })

  it('начальная настройка — прежние правила: роли ОКС и СТО по ключу и названию; «Инженер ОСП» — однозначно найденные по ФИО', () => {
    assert.equal(setting('dc_request_submission_resp'), 'rsp_cost')
    assert.equal(setting('dc_request_sto'), 'rsp_smeta,stox_test')
    assert.equal(setting('dc_request_responsible'), [`${U.eng1}+`, `${U.adm}+`].sort().join(','),
      'без отчества и с другим регистром — найден; однофамильцы и не найденный — нет; роль engineer целиком — нет')
    assert.equal(sql(`select count(*) from public.responsible_pickers where seeded_at is not null`), '3')
  })

  it('список: подтверждённые сотрудники по настройке, по ФИО; заблокированный и подрядчик — нет; одинаков у зрителя и админа', () => {
    assert.equal(list(U.viewer, 'dc_request_responsible'), ids(U.adm, U.eng1))
    assert.equal(list(U.viewer, 'dc_request_submission_resp'), ids(U.cost))
    assert.equal(list(U.viewer, 'dc_request_sto'), ids(U.smeta, U.sto))
    assert.equal(list(U.adm, 'dc_request_sto'), ids(U.smeta, U.sto))
    assert.equal(as(U.viewer, `select string_agg(display_name || ' ' || role || ' ' || role_label, '|') from public.responsible_candidates('dc_request_submission_resp')`),
      'Удорожанова Анна Андреевна rsp_cost Тест: Отдел по Удорожанию')
    assert.equal(list(U.viewer, 'нет_такого'), '', 'неизвестный ключ — пусто')
  })

  it('список — только тому, кто видит раздел выбора; подрядчику и сотруднику без раздела — пусто', () => {
    for (const uid of [U.noview, U.cpty, U.blocked]) assert.equal(list(uid, 'dc_request_sto'), '', uid)
  })

  it('администратор: роль ОТИЗ добавляет всех её сотрудников, человека — лично; исключение сильнее роли', () => {
    as(U.adm, `insert into public.responsible_eligibility (picker_key, role) values ('dc_request_responsible', 'otiz')`)
    assert.equal(list(U.viewer, 'dc_request_responsible'), ids(U.adm, U.eng1, U.otiz))
    as(U.adm, `insert into public.responsible_eligibility (picker_key, role) values ('dc_request_responsible', 'engineer')`)
    assert.equal(list(U.viewer, 'dc_request_responsible'), ids(U.adm, U.amb1, U.eng1, U.eng2, U.otiz))
    as(U.adm, `update public.responsible_eligibility set allow = false where picker_key = 'dc_request_responsible' and user_id = '${U.eng1}'`)
    as(U.adm, `insert into public.responsible_eligibility (picker_key, user_id, allow) values ('dc_request_responsible', '${U.amb1}', false)`)
    assert.equal(list(U.viewer, 'dc_request_responsible'), ids(U.adm, U.eng2, U.otiz), 'исключённые не видны, хотя роль engineer в настройке')
    as(U.adm, `insert into public.responsible_eligibility (picker_key, user_id, allow) values ('dc_request_sto', '${U.viewer}', true)`)
    assert.equal(list(U.viewer, 'dc_request_sto'), ids(U.smeta, U.sto, U.viewer))
    assert.equal(sql(`select created_by from public.responsible_eligibility where picker_key = 'dc_request_sto' and user_id = '${U.viewer}'`), U.adm)
  })

  it('не администратор настройку не видит и не меняет; каталог не меняет никто из вошедших', () => {
    assert.equal(as(U.viewer, 'select count(*) from public.responsible_eligibility'), '0')
    assert.equal(as(U.viewer, 'select count(*) from public.responsible_pickers'), '0')
    assert.throws(() => as(U.viewer, `insert into public.responsible_eligibility (picker_key, role) values ('dc_request_sto', 'otiz')`),
      /row-level security/)
    const before = sql('select count(*) from public.responsible_eligibility')
    as(U.viewer, `delete from public.responsible_eligibility`)
    as(U.viewer, `update public.responsible_eligibility set allow = false`)
    assert.equal(sql('select count(*) from public.responsible_eligibility'), before)
    assert.equal(sql(`select count(*) from public.responsible_eligibility where not allow`), '2')
    assert.throws(() => as(U.adm, `insert into public.responsible_pickers (key, label, section, rights_section) values ('xx_test', 'Тест', 'Тест', 'tasks')`),
      /permission denied/)
  })

  it('ограничения: роль не исключается, строка — роль или человек; выбор — из каталога; роль переименовали — настройка следует', () => {
    assert.throws(() => sql(`insert into public.responsible_eligibility (picker_key, role, allow) values ('dc_request_sto', 'otiz', false)`), /role_allow_check/)
    assert.throws(() => sql(`insert into public.responsible_eligibility (picker_key, role, user_id) values ('dc_request_sto', 'otiz', '${U.otiz}')`), /target_check/)
    assert.throws(() => sql(`insert into public.responsible_eligibility (picker_key, user_id) values ('dc_request_sto', '${U.sto}'),
      ('dc_request_sto', '${U.sto}')`), /user_uniq/)
    assert.throws(() => sql(`insert into public.responsible_eligibility (picker_key, role) values ('нет_такого', 'otiz')`), /foreign key/)
    sql(`update public.roles set key = 'otiz_renamed' where key = 'otiz'; update public.user_roles set role = 'otiz_renamed' where role = 'otiz'`)
    assert.match(setting('dc_request_responsible'), /otiz_renamed/)
    assert.equal(list(U.viewer, 'dc_request_responsible'), ids(U.adm, U.eng2, U.otiz))
    sql(`update public.user_roles set role = 'otiz' where role = 'otiz_renamed'; update public.roles set key = 'otiz' where key = 'otiz_renamed'`)
  })

  it('перенос ответственного заявки: по ФИО на пользователя (с ФИО), неоднозначный и не найденный — по «Сотрудникам»; контакт не тронут', () => {
    const row = (id) => sql(`select concat_ws(' ', coalesce(responsible_user_id::text, 'нет'), coalesce(responsible_name, 'нет'),
      coalesce(responsible_contact_id::text, 'нет')) from public.dc_requests where id = '${id}'`)
    assert.equal(row(R.eng1), `${U.eng1} Инженеров Иван Иванович ${C.eng1}`)
    assert.equal(row(R.cost), `${U.cost} Удорожанова Анна Андреевна ${C.cost}`, 'любой сотрудник, не только из выбора')
    assert.equal(row(R.amb), `нет нет ${C.amb}`)
    assert.equal(row(R.ghost), `нет нет ${C.ghost}`)
    assert.equal(row(R.none), 'нет нет нет')
    assert.throws(() => sql(`update public.dc_requests set responsible_name = 'Без пользователя' where id = '${R.ghost}'`), /responsible_name_check/)
  })

  it('повтор: снятое администратором не возвращается, перенос не повторяется; откат — только функция, настройка и колонки остаются', () => {
    as(U.adm, `delete from public.responsible_eligibility where picker_key = 'dc_request_submission_resp'`)
    sql(`update public.dc_requests set responsible_user_id = null, responsible_name = null where id = '${R.eng1}'`)
    const before = setting('dc_request_responsible')
    psqlAt(db.port, null, { file: MIGRATION })
    assert.equal(setting('dc_request_submission_resp'), '')
    assert.equal(setting('dc_request_responsible'), before)
    assert.equal(sql(`select coalesce(responsible_user_id::text, 'нет') from public.dc_requests where id = '${R.eng1}'`), 'нет')

    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select to_regprocedure('public.responsible_candidates(text)') is null`), 't')
    assert.equal(setting('dc_request_responsible'), before, 'настройка сохранилась')
    assert.equal(sql(`select count(*) from public.dc_requests where responsible_user_id is not null`), '1')
    const failed = psqlAt(db.port, null, { file: CHECK }).split('\n').filter((l) => l.startsWith('FAIL'))
    assert.deepEqual(failed, ['FAIL responsible_candidates(text) — служебная функция (SECURITY DEFINER)'])
    psqlAt(db.port, null, { file: ROLLBACK })

    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
    assert.equal(setting('dc_request_responsible'), before, 'после отката и повторного применения настройка не заведена заново')
    assert.equal(list(U.viewer, 'dc_request_sto'), ids(U.smeta, U.sto, U.viewer))
  })
})

describe('Ответственные по настройке из /admin — база Яндекса (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db
  let tmp
  let applied = ''
  const internal = (text) => db.sql(text, { appName: 'osp:internal' })
  const as = (sub, text) => db.sql(`begin;
    select set_config('request.jwt.claims', '${JSON.stringify({ osp_role: 'authenticated', sub })}', true);
    ${text};
    commit;`, { appName: 'osp-test' }).split('\n').filter((l) => l !== '' && !/^\{/.test(l)).join('\n')

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-responsible-'))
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

  it('миграция применена с проверкой прав под одну учётку и своей проверкой; проверка для прода на копии — все OK', () => {
    assert.match(applied, new RegExp(`OK ${NAME}: применена`))
    const backup = internal(read(CHECK))
    assert.doesNotMatch(backup, /^FAIL/m, backup)
    const own = internal(read(YANDEX_CHECK))
    assert.doesNotMatch(own, /^FAIL/m, own)
  })

  it('под учёткой-владельцем (FORCE RLS): настройку пишет и читает только администратор; список — зрителю заявок', () => {
    assert.equal(as(U.viewer, 'select count(*) from public.responsible_eligibility'), '0')
    assert.throws(() => as(U.viewer, `insert into public.responsible_eligibility (picker_key, role) values ('dc_request_sto', 'otiz')`),
      /row-level security/)
    as(U.adm, `insert into public.responsible_eligibility (picker_key, user_id, allow) values ('dc_request_sto', '${U.otiz}', true)`)
    assert.ok(Number(as(U.adm, 'select count(*) from public.responsible_eligibility')) > 0)
    assert.match(as(U.viewer, `select string_agg(user_id::text, ',') from public.responsible_candidates('dc_request_sto')`), new RegExp(U.otiz))
    assert.equal(as(U.noview, `select count(*) from public.responsible_candidates('dc_request_sto')`), '0')
  })
})
