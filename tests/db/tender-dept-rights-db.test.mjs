// Права по направлениям тендеров (миграция 20270329_tender_dept_rights, обе базы; хотфикс 17.12.2026): каждой роли с
// «Тендеры: просмотр» выдаются четыре строки направлений (tenders_dept_construction|warranty|joint|other) с просмотром и без правки.
// Проверяем на минимальной схеме (roles + role_permissions с уникальным (role, section)) в Docker PostgreSQL 17:
//   • файлы: у Supabase — BEGIN/COMMIT, у Яндекса — без транзакции, команд psql и ролей Supabase; тело вставки одно;
//     проверки только читают; откат удаляет только четыре раздела направлений;
//   • проверка до миграции — FAIL, а не ошибка; после — только OK; повтор безопасен и ручную настройку (снятая галочка) не затирает;
//     роль без направлений (строгий режим, заведена после миграции) проверку не краснит — число таких ролей только сведением;
//   • строки получают роли с просмотром «Тендеров» (в том числе без правки) и не получают роли без просмотра и без права «Тендеры»;
//   • вариант Яндекса даёт тот же набор строк; откат убирает ровно четыре раздела, остальные права на месте; миграция ложится снова;
//   • проверка отмечает FAIL у строки направления с правкой; роль без направлений — OK со сведением, миграция повтором выдаёт ей все четыре.
// Нужны Docker и psql. Роли и их ключи вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startEmpty, psqlAt } from './lib/stand.mjs'

const NAME = '20270329_tender_dept_rights'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const BACKUP_CHECK = file('migration', 'backup', 'checks', '20270329.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const plain = (text) => stripComments(text).replace(/\s+/g, ' ').trim()
const skip = skipReason()

const DEPT_SECTIONS = ['tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other']

describe('Права по направлениям тендеров: файлы миграции, проверок и отката', () => {
  it('Яндекс: только SQL без транзакции, команд psql и ролей Supabase; Supabase — в транзакции', () => {
    const code = stripComments(read(YANDEX))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.match(code, /ON CONFLICT \(role, section\) DO NOTHING/)
    // Прав, политик и служебных функций у миграции нет: меняются только строки role_permissions.
    assert.doesNotMatch(code, /\b(POLICY|GRANT|REVOKE|SECURITY DEFINER|osp:allow|ALTER TABLE|CREATE TABLE)\b/)
    assert.match(read(MIGRATION), /^BEGIN;/m)
    assert.match(read(MIGRATION), /^COMMIT;/m)
  })

  it('тело вставки в обеих базах одно и то же', () => {
    const body = (p) => plain(read(p)).replace(/^BEGIN; /, '').replace(/ COMMIT;$/, '')
    assert.equal(body(YANDEX), body(MIGRATION))
  })

  it('проверки только читают, у Яндекса и у копии прода одинаковые', () => {
    for (const f of [YANDEX_CHECK, BACKUP_CHECK]) {
      const code = stripComments(read(f)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
      assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/, f)
    }
    assert.equal(plain(read(BACKUP_CHECK)), plain(read(YANDEX_CHECK)))
  })

  it('откат удаляет только четыре раздела направлений; предупреждает об откате вместе с интерфейсом', () => {
    const rb = read(ROLLBACK)
    const code = stripComments(rb)
    assert.match(code, /DELETE FROM public\.role_permissions/)
    for (const s of DEPT_SECTIONS) assert.match(code, new RegExp(`'${s}'`))
    assert.doesNotMatch(code, /DROP TABLE|TRUNCATE|UPDATE /i)
    assert.match(rb, /вместе с откатом интерфейса/)
  })
})

describe('Права по направлениям тендеров: миграция на минимальной схеме (Docker)', { skip, timeout: 300000 }, () => {
  let db
  const sql = (q) => psqlAt(db.port, q)
  const run = (f) => psqlAt(db.port, null, { file: f })
  const rowsOf = (role) => sql(`select section || ':' || can_view || ':' || can_edit from public.role_permissions
    where role = '${role}' and section like 'tenders_dept_%' order by section`).split('\n').filter(Boolean)
  const reset = () => sql(`delete from public.role_permissions where section like 'tenders_dept_%'`)

  before(() => {
    db = startEmpty()
    sql(`
      create table public.roles (key text primary key, label text not null);
      create table public.role_permissions (
        id uuid primary key default gen_random_uuid(),
        role text not null,
        section text not null,
        can_view boolean not null default true,
        can_edit boolean not null default false,
        created_at timestamptz default now(),
        constraint unique_role_section unique (role, section)
      );
      insert into public.roles (key, label) values
        ('engineer', 'Инженер'), ('economist', 'Экономист'), ('go_dept', 'Роль гарантийного отдела'),
        ('supply', 'Снабжение'), ('hidden', 'Тендеры скрыты'), ('legal', 'Без тендеров');
      insert into public.role_permissions (role, section, can_view, can_edit) values
        ('engineer', 'tenders', true, true),
        ('economist', 'tenders', true, false),
        ('go_dept', 'tenders', true, false),
        ('supply', 'tenders_materials', true, true),
        ('hidden', 'tenders', false, false),
        ('legal', 'contracts', true, false);`)
  })
  after(() => db?.stop())

  it('до миграции проверка отвечает FAIL, а не ошибкой (строк направлений ещё нет)', () => {
    for (const f of [YANDEX_CHECK, BACKUP_CHECK]) {
      let out
      assert.doesNotThrow(() => { out = run(f) }, f)
      const lines = out.split('\n').filter(Boolean)
      assert.ok(lines.every((l) => /^(OK|FAIL) /.test(l)), lines.join(' | '))
      assert.match(out, /^FAIL направления тендеров выданы: строк 0, ролей с «Тендеры: просмотр» без направлений 3/m, 'направлений ещё нет')
    }
  })

  it('миграция выдаёт четыре направления ролям с просмотром «Тендеров»: просмотр без правки; остальным — ничего', () => {
    run(MIGRATION)
    const expected = DEPT_SECTIONS.map((s) => `${s}:true:false`).sort() // порядок выборки — по названию раздела
    for (const role of ['engineer', 'economist', 'go_dept']) assert.deepEqual(rowsOf(role), expected, role)
    for (const role of ['supply', 'hidden', 'legal']) assert.deepEqual(rowsOf(role), [], `${role}: направлений нет`)
    // Правка роли «Тендеры: редактирование» осталась, право «Тендеры» не тронуто.
    assert.equal(sql(`select can_view || ':' || can_edit from public.role_permissions where role = 'engineer' and section = 'tenders'`), 'true:true')
    assert.equal(sql(`select count(*) from public.role_permissions where section like 'tenders_dept_%'`), '12')
    for (const f of [YANDEX_CHECK, BACKUP_CHECK]) {
      const out = run(f)
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.match(out, /^OK направления тендеров выданы: строк 12, ролей с «Тендеры: просмотр» без направлений 0/m)
      assert.match(out, /^OK у строк направлений нет «Редактирования»/m)
    }
  })

  it('повтор безопасен и ручную настройку не затирает: снятая у роли ГО галочка ОС остаётся снятой', () => {
    sql(`update public.role_permissions set can_view = false where role = 'go_dept' and section in
      ('tenders_dept_construction', 'tenders_dept_joint', 'tenders_dept_other')`)
    run(MIGRATION)
    run(MIGRATION)
    assert.deepEqual(rowsOf('go_dept'), [
      'tenders_dept_construction:false:false', 'tenders_dept_joint:false:false', 'tenders_dept_other:false:false', 'tenders_dept_warranty:true:false',
    ])
    assert.equal(sql(`select count(*) from public.role_permissions where section like 'tenders_dept_%'`), '12')
    // Проверка смотрит на наличие строк, а не на галочки: ручная настройка — не сбой миграции.
    assert.doesNotMatch(run(BACKUP_CHECK), /^FAIL/m)
  })

  it('роль без направлений после миграции — строгий режим, проверка OK со сведением (restore-copy.sh не накатит миграцию заново); строка с правкой — FAIL', () => {
    sql(`insert into public.roles (key, label) values ('late', 'Новая роль');
         insert into public.role_permissions (role, section, can_view, can_edit) values ('late', 'tenders', true, false)`)
    for (const f of [YANDEX_CHECK, BACKUP_CHECK]) {
      const out = run(f)
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.match(out, /^OK направления тендеров выданы: строк 12, ролей с «Тендеры: просмотр» без направлений 1 \(/m)
    }
    assert.deepEqual(rowsOf('late'), [], 'проверка роль не меняет')
    // Повтор самой миграции выдаёт такой роли все четыре направления (его запускает администратор осознанно).
    run(MIGRATION)
    assert.equal(rowsOf('late').length, 4)
    assert.match(run(BACKUP_CHECK), /без направлений 0 \(/)
    sql(`update public.role_permissions set can_edit = true where role = 'late' and section = 'tenders_dept_joint'`)
    assert.match(run(BACKUP_CHECK), /^FAIL у строк направлений нет «Редактирования»/m)
    sql(`update public.role_permissions set can_edit = false where role = 'late' and section = 'tenders_dept_joint'`)
    assert.doesNotMatch(run(BACKUP_CHECK), /^FAIL/m)
  })

  it('вариант Яндекса (без транзакции) даёт тот же набор строк', () => {
    const snapshot = () => sql(`select role || ':' || section || ':' || can_view || ':' || can_edit
      from public.role_permissions where section like 'tenders_dept_%' order by 1`)
    reset()
    run(MIGRATION)
    const supabase = snapshot()
    reset()
    run(YANDEX)
    run(YANDEX)
    assert.equal(snapshot(), supabase)
    assert.doesNotMatch(run(YANDEX_CHECK), /^FAIL/m)
  })

  it('откат убирает ровно четыре раздела направлений, остальные права на месте; повтор безопасен; миграция ложится снова', () => {
    const others = () => sql(`select count(*) from public.role_permissions where section not like 'tenders_dept_%'`)
    const before = others()
    run(ROLLBACK)
    run(ROLLBACK)
    assert.equal(sql(`select count(*) from public.role_permissions where section like 'tenders_dept_%'`), '0')
    assert.equal(others(), before)
    assert.match(run(BACKUP_CHECK), /^FAIL направления тендеров выданы: строк 0/m, 'после отката направлений нет')
    run(MIGRATION)
    assert.doesNotMatch(run(BACKUP_CHECK), /^FAIL/m)
  })
})
