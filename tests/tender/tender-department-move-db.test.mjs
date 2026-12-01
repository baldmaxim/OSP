// Раздел тендера меняет только администратор (миграция 20270310), на слепке схемы прода и на копии прода как база
// Яндекса (одна учётка, настоящий migrate.sh с проверками прав). Перенос не меняет № тендера и не даёт задвоений;
// перевод ОС ↔ ГО триггером объектов и служебные операции не задеты; откат оставляет данные. Правила формы —
// tender-department-move.test.mjs. Нужны Docker и psql.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'

const NAME = '20270310_tender_department_admin_guard'
const MIGRATION = path.join(ROOT, 'supabase', 'migrations', `${NAME}.sql`)
const YANDEX_CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270310.sql')
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)

const ADMIN = '00000000-0000-4000-8000-0000000d1a01'
const ENGINEER = '00000000-0000-4000-8000-0000000d1a02'
const OBJ_OS = '00000000-0000-4000-8000-0000000d3a01'
const OBJ_SWITCH = '00000000-0000-4000-8000-0000000d3a02'
const T = {
  main: '00000000-0000-4000-8000-0000000d4a01',
  kid: '00000000-0000-4000-8000-0000000d4a02',
  onSwitch: '00000000-0000-4000-8000-0000000d4a03',
  joint: '00000000-0000-4000-8000-0000000d4a04',
}

const SEED = `
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email) values
    ('${ADMIN}', 'admin', true, false, 'Админов А. А.', 'a@example.invalid'),
    ('${ENGINEER}', 'engineer', true, false, 'Инженеров И. И.', 'e@example.invalid');
  insert into public.objects (id, name, address, status) values
    ('${OBJ_OS}', 'Событие 6.2', 'Москва', 'main_construction'),
    ('${OBJ_SWITCH}', 'ЖК Передаваемый', 'Москва', 'main_construction');
  insert into public.tenders (id, work_description, object_id, status, public_tender_number, department, tender_type, parent_tender_id) values
    ('${T.main}', 'Обслуживание временных подъемников', '${OBJ_OS}', 'Подготовка ВОР', 9991, 'construction', 'main', null),
    ('${T.kid}', 'Обслуживание временных подъемников', '${OBJ_OS}', 'Не начат', 9992, 'construction', 'materials', '${T.main}'),
    ('${T.onSwitch}', 'Тендер объекта, который уйдёт в гарантию', '${OBJ_SWITCH}', 'Подготовка ВОР', 9993, 'construction', 'main', null),
    ('${T.joint}', 'Совместный на том же объекте', '${OBJ_SWITCH}', 'Подготовка ВОР', 9994, 'joint', 'main', null);`

const deptOf = (id) => `select department from public.tenders where id = '${id}'`
const numberOf = (id) => `select public_tender_number from public.tenders where id = '${id}'`
const move = (id, dept) => `update public.tenders set department = '${dept}' where id = '${id}' returning department`

// Один и тот же набор проверок на обеих базах: admin / engineer — запрос от имени вошедшего, service — служебная операция.
function behaves({ admin, engineer, service }) {
  it('не администратор раздел не меняет — отказ с причиной; полная запись формы с тем же разделом проходит', () => {
    assert.throws(() => engineer(move(T.main, 'other')), /Раздел тендера меняет только администратор/)
    assert.equal(service(deptOf(T.main)), 'construction')
    assert.equal(engineer(`update public.tenders set department = 'construction', notes = 'правка' where id = '${T.main}' returning department`),
      'construction')
  })

  it('администратор переносит тендер и тендер на материалы; № не меняются, задвоений нет', () => {
    assert.equal(admin(move(T.main, 'other')), 'other')
    assert.equal(admin(`update public.tenders set department = 'other' where parent_tender_id = '${T.main}' and tender_type = 'materials' returning department`), 'other')
    assert.equal(service(numberOf(T.main)), '9991')
    assert.equal(service(numberOf(T.kid)), '9992')
    assert.equal(admin(move(T.main, 'construction')), 'construction', 'обратно')
    assert.equal(admin(move(T.main, 'warranty')), 'warranty')
    assert.equal(admin(move(T.main, 'joint')), 'joint')
    assert.equal(service(numberOf(T.main)), '9991')
    assert.equal(service(`select count(*) from public.tenders where public_tender_number in (9991, 9992)`), '2')
    assert.equal(service(`select count(*) from public.tenders where parent_tender_id = '${T.main}'`), '1', 'второго тендера на материалы нет')
    assert.throws(() => admin(move(T.main, 'archive')), /valid_tender_department/, 'чужой раздел не записать')
    assert.equal(service(deptOf(T.main)), 'joint')
  })

  it('объект ушёл в гарантию у не-администратора — тендеры ОС переехали в ГО, совместный остался', () => {
    engineer(`update public.objects set status = 'warranty_service' where id = '${OBJ_SWITCH}'`)
    assert.equal(service(deptOf(T.onSwitch)), 'warranty')
    assert.equal(service(deptOf(T.joint)), 'joint')
    engineer(`update public.objects set status = 'main_construction' where id = '${OBJ_SWITCH}'`)
    assert.equal(service(deptOf(T.onSwitch)), 'construction')
  })

  it('служебная операция (без вошедшего) — без проверки', () => {
    assert.equal(service(move(T.onSwitch, 'other')), 'other')
    assert.equal(service(move(T.onSwitch, 'construction')), 'construction')
  })
}

describe('Раздел тендера — только администратор: база', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const asUser = (user) => (text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: user, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: path.join(ROOT, 'supabase', 'migrations', m) })
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    sql(SEED)
  })
  after(() => db?.stop())

  it('до миграции не администратор переносит (так было); проверка для прода — FAIL, а не ошибка', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.equal(checkBefore.split('\n').filter((l) => /^(OK|FAIL) /.test(l)).length, 4)
    assert.equal(asUser(ENGINEER)(move(T.main, 'other')), 'other')
    sql(move(T.main, 'construction'))
  })

  it('после миграции — все OK; повтор миграции безопасен', () => {
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 4, out)
  })

  behaves({ admin: asUser(ADMIN), engineer: asUser(ENGINEER), service: sql })

  it('откат: запрета нет, разделы на месте; повтор отката безопасен', () => {
    const before = sql(deptOf(T.main))
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select count(*) from pg_trigger where tgname = 'tenders_department_admin_guard'`), '0')
    assert.equal(sql(deptOf(T.main)), before)
    assert.equal(asUser(ENGINEER)(move(T.onSwitch, 'other')), 'other', 'без запрета — как раньше')
    psqlAt(db.port, null, { file: ROLLBACK })
  })
})

describe('Раздел тендера — только администратор: база Яндекса (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db
  let tmp
  const internal = (text) => db.sql(text, { appName: 'osp:internal' })
  // Запрос от имени вошедшего, как его передаёт шлюз: роль и пользователь — в токене (osp_role, sub).
  const asUser = (user) => (text) => db.sql(`begin;
    select set_config('request.jwt.claims', '${JSON.stringify({ osp_role: 'authenticated', sub: user })}', true);
    ${text};
    commit;`, { appName: 'osp-test' }).split('\n').filter((l) => l !== '' && !/^\{/.test(l)).join('\n')

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-dept-move-'))
    db = startSingleOwner(latestVerifiedCopy())
    const res = spawnSync('bash', [path.join(ROOT, 'migration', 'target', 'migrate.sh'), db.envFile, '--yes'], {
      encoding: 'utf8', cwd: ROOT, timeout: 20 * 60 * 1000,
      env: { ...process.env, PROBE_REPORT_DIR: path.join(tmp, 'reports'), BACKUP_OUT_DIR: path.join(tmp, 'exports'), PROBE_CONNECT_TIMEOUT: '5' } })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, new RegExp(`OK ${NAME}: применена`))
    internal(SEED)
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверка миграции на копии: все OK', () => {
    const out = internal(fs.readFileSync(YANDEX_CHECK, 'utf8'))
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 6, out)
  })

  behaves({ admin: asUser(ADMIN), engineer: asUser(ENGINEER), service: internal })
})
