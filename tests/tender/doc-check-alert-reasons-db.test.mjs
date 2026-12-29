// 20270426_doc_check_alert_reasons (решение владельца 29.12.2026): обязательное окно по заявкам доски ДП/ДС получают исполнитель
// (ДП, ДС, «Заключение ДП»), ответственный за согласование ПСДЦ (все три вида) и ответственный инженер тендера («Заключение ДП» с
// тендером: по ФИО из «Сотрудников», ровно одно совпадение). На слепке схемы прода: проверка для прода до миграции — FAIL, а не
// ошибка; миграция сама уведомлений не заводит; о своём действии не оповещают; сняли до прочтения — нет; назначили снова — снова;
// без раздела или объекта окно заявку не отдаёт; не юристу — поводом «исполнитель», не экономисту — поводом «ПСДЦ» тоже; чужое не видно и не гасится; повтор безопасен; откат возвращает 20270225. Второй
// блок — копия прода как база Яндекса: настоящий migrate.sh и то же под учёткой-владельцем (FORCE RLS). Нужны Docker и psql
// (второй блок — и проверенная копия прода). Окно в браузере — tests/tender/dp-alerts.test.mjs. Люди и объекты вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { withCurrentTypes } from './lib/doc-check-types.mjs'

const NAME = '20270426_doc_check_alert_reasons'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270426.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')

const uuid = (n) => `00000000-0000-4000-8000-000000ea${String(n).padStart(4, '0')}`
const O = { a: uuid(601), b: uuid(602) }
const U = {
  lawyer: uuid(111), lawyer2: uuid(112),
  econ: uuid(121), econ2: uuid(122),
  eng: uuid(131), eng2: uuid(132), author: uuid(133),
  noview: uuid(141), scoped: uuid(142), contractor: uuid(143),
  blockedTwin: uuid(151), freshTwin: uuid(152), twinA: uuid(153), twinB: uuid(154),
}
const C = { eng: uuid(701), eng2: uuid(702), none: uuid(703), twin: uuid(704), self: uuid(705), noview: uuid(706) }
const CP = uuid(801)
// a, a2 — один инженер; b — другой; none — ФИО без учётки; twin — два совпадения; empty — без инженера; self — инженер сам
// подаёт заявку; gone — удаляют; noview — инженеру раздел заявок закрыт; blockedTwin и freshTwin — тёзки инженеров, которые не в счёт (заблокирован, не подтверждён).
const T = { a: uuid(501), a2: uuid(502), b: uuid(503), none: uuid(504), twin: uuid(505), empty: uuid(506), self: uuid(507), gone: uuid(508), noview: uuid(509) }

const ROLES = `
  insert into public.roles (key, label, is_system) values
    ('lawyer', 'Юрист ОСП', true), ('dcar_viewer', 'Тест: смотрит доску', false), ('dcar_author', 'Тест: подаёт заявки', false),
    ('dcar_none', 'Тест: без доски', false), ('economist', 'Экономист ОСП', true)
    on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('lawyer', 'doc_check_requests', true, true), ('dcar_viewer', 'doc_check_requests', true, false),
    ('dcar_author', 'doc_check_requests', true, false), ('dcar_author', 'doc_check_requests_create', true, true),
    ('dcar_none', 'doc_check_requests', false, false), ('economist', 'doc_check_requests', true, true)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;`
const person = (id, role, name, extra = {}) => `('${id}', '${role}', ${extra.approved ?? true}, ${extra.blocked ?? false}, '${name}',
  '${id.slice(-4)}@example.invalid', ${extra.cp ? `'${extra.cp}'` : 'null'}, ${extra.objects ? `array['${extra.objects}']::uuid[]` : "'{}'"})`
const PEOPLE = `
  insert into public.objects (id, name, address, status) values
    ('${O.a}', 'Тест: ЖК Омега', 'Москва', 'main_construction'), ('${O.b}', 'Тест: ЖК Сигма', 'Москва', 'main_construction');
  insert into public.counterparties (id, name) values ('${CP}', 'ООО Тест Фасад');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids) values
    ${[
    person(U.lawyer, 'lawyer', 'Юристова Юлия Юрьевна'),
    person(U.lawyer2, 'lawyer', 'Правова Полина Павловна'),
    person(U.econ, 'economist', 'Экономов Эдуард Эдуардович'),
    person(U.econ2, 'economist', 'Сметов Семен Семенович'),
    person(U.eng, 'dcar_viewer', 'Инженеров Игорь Игоревич'),
    person(U.eng2, 'dcar_viewer', 'Семёнова Алёна Петровна'),
    person(U.author, 'dcar_author', 'Прорабов Павел Петрович'),
    person(U.noview, 'dcar_none', 'Безправов Борис Борисович'),
    person(U.scoped, 'lawyer', 'Участков Умар Умарович', { objects: O.b }),
    person(U.contractor, 'contractor', 'Подрядов Петр', { cp: CP }),
    person(U.blockedTwin, 'dcar_viewer', 'Инженеров Игорь Игоревич', { approved: false, blocked: true }),
    person(U.freshTwin, 'dcar_viewer', 'Семенова Алена Петровна', { approved: false }),
    person(U.twinA, 'dcar_viewer', 'Двойников Денис Денисович'),
    person(U.twinB, 'dcar_viewer', 'Двойников Денис Денисович'),
  ].join(',\n    ')};
  insert into public.contacts (id, full_name, position) values
    ('${C.eng}', '  инженеров   ИГОРЬ ', 'Инженер ОСП'), ('${C.eng2}', 'Семенова Алена Петровна', 'Инженер ОСП'),
    ('${C.none}', 'Никтоев Никита', 'Инженер ОСП'), ('${C.twin}', 'Двойников Денис', 'Инженер ОСП'),
    ('${C.self}', 'Прорабов Павел', 'Инженер ОСП'), ('${C.noview}', 'Безправов Борис', 'Инженер ОСП');
  insert into public.tenders (id, object_id, work_description, public_tender_number, responsible_contact_id) values
    ${[[T.a, 9901, C.eng], [T.a2, 9902, C.eng], [T.b, 9903, C.eng2], [T.none, 9904, C.none], [T.twin, 9905, C.twin],
    [T.empty, 9906, null], [T.self, 9907, C.self], [T.gone, 9908, C.eng], [T.noview, 9909, C.noview]]
    .map(([id, n, c]) => `('${id}', '${O.a}', 'Тест: работы ${n}', ${n}, ${c ? `'${c}'` : 'null'})`).join(', ')};`

const lit = (v) => (v == null ? 'null' : `'${v}'`)
const ids = (list) => `array[${list.map((x) => `'${x}'`).join(',')}]::uuid[]`
const createSql = (o = {}) => `insert into public.doc_check_requests (object_id, doc_type, status, sort_order, notes, tender_id, psdc_responsible_id, assignee_ids)
  values (${lit(o.object === undefined ? O.a : o.object)}, '${o.type || 'dp_conclusion'}', 'new', 1, 'Тест: заявка', ${lit(o.tender)},
  ${lit(o.psdc)}, ${o.assignees ? ids(o.assignees) : "'{}'"}) returning id`
// Уведомления заявки: «метка:повод:состояние» по порядку меток.
const LABEL = Object.fromEntries(Object.entries(U).map(([k, v]) => [v, k]))
const ALERTS = (id) => `select coalesce(string_agg(user_id || ':' || reason || ':' || case when read_at is null then 'new' else 'read' end,
  ' ' order by reason, user_id), '') from public.doc_check_assign_alerts where request_id = '${id}'`
const named = (out) => out.replace(/[0-9a-f-]{36}/g, (x) => LABEL[x] || x)
const TYPES = ['dp', 'ds', 'dp_conclusion']

describe('Поводы обязательного окна: файлы миграции и шлюз', () => {
  const body = (text) => text.slice(text.indexOf('\nDO $$'), text.indexOf('-- ── Права'))

  it('тело одно в обеих базах (различаются права); в базе Яндекса транзакцию задаёт migrate.sh, ролей Supabase в теле нет', () => {
    const a = read(MIGRATION)
    const b = read(YANDEX)
    assert.ok(body(b).length > 5000)
    assert.equal(body(a), body(b))
    assert.doesNotMatch(b, /^\s*(BEGIN|COMMIT)\s*;/m)
    assert.doesNotMatch(body(b), /\b(anon|authenticated|service_role)\b/, 'база Яндекса: одна учётка')
    assert.match(b, /^-- osp:allow rpc doc_check_assign_my_alerts authenticated$/m)
    assert.equal((b.match(/SECURITY DEFINER\n {2}SET search_path = public, pg_temp\n {2}SET application_name = 'osp:internal'/g) || []).length, 2)
    assert.match(a, /^REVOKE ALL ON FUNCTION public\.doc_check_assign_my_alerts\(\) FROM PUBLIC, anon;$/m)
    assert.match(a, /^GRANT EXECUTE ON FUNCTION public\.doc_check_assign_my_alerts\(\) TO authenticated, service_role;$/m)
    assert.ok(read(YANDEX_CHECK).includes('миграция уведомлений не завела'))
  })

  it('доступ шлюза прежний: функции окна — любому сотруднику, таблица — никому', () => {
    const allow = JSON.parse(read(file('server', 'osp-api', 'src', 'data', 'allow.json')))
    assert.deepEqual(allow.rpc.doc_check_assign_my_alerts, ['authenticated'])
    assert.deepEqual(allow.rpc.doc_check_assign_alerts_ack, ['authenticated'])
    assert.equal(allow.tables.doc_check_assign_alerts, undefined)
    const sections = JSON.parse(read(file('server', 'osp-api', 'src', 'data', 'db-sections.json')))
    assert.equal(sections.rpc.doc_check_assign_my_alerts.call, 'employee')
    assert.equal(sections.rpc.doc_check_assign_alerts_ack.call, 'employee')
  })
})

describe('Поводы обязательного окна: база', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  let countBefore = ''
  const OLD = {}
  let oldNotLawyer = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  const create = (o = {}, uid = U.lawyer) => as(uid, createSql(o)).split('\n')[0]
  const set = (id, patch, uid = U.lawyer) => as(uid, `update public.doc_check_requests set ${patch} where id = '${id}'`)
  const alerts = (id) => named(sql(ALERTS(id)))
  const mine = (uid, id) => as(uid, `select coalesce(string_agg(reason || '/' || doc_type, ',' order by reason), '')
    from public.doc_check_assign_my_alerts() where request_id = '${id}'`)
  const ack = (uid, id) => as(uid, `select public.doc_check_assign_alerts_ack(${ids([id])})`)

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) {
      if (path.basename(m) >= `${NAME}.sql`) continue
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    sql(ROLES)
    sql(PEOPLE)
    // До миграции: назначение «Заключения ДП» (непрочитанное и прочитанное) и заявки с тендером и ответственным за ПСДЦ.
    OLD.unread = create()
    set(OLD.unread, `assignee_ids = ${ids([U.lawyer2])}`)
    OLD.read = create()
    set(OLD.read, `assignee_ids = ${ids([U.lawyer2])}`)
    ack(U.lawyer2, OLD.read)
    OLD.quiet = create({ tender: T.a, psdc: U.econ })
    OLD.ds = create({ type: 'ds', psdc: U.econ, assignees: [U.lawyer2] })
    // Исполнитель не юрист: строка заведена 20270225, но прежняя страница такого не спрашивала.
    OLD.notLawyer = create()
    set(OLD.notLawyer, `assignee_ids = ${ids([U.eng])}`)
    oldNotLawyer = as(U.eng, `select count(*) from public.doc_check_assign_my_alerts()`)
    countBefore = sql(`select count(*) from public.doc_check_assign_alerts`)
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка для прода: до миграции — FAIL, а не ошибка; после — все OK; тендеры без учётки — только числами', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 11, out)
    // С инженером: a, a2, b, none, twin, self, gone, noview; без единственной учётки: none, twin; раздел закрыт: noview.
    assert.match(out, /с ответственным инженером — 8, из них без единственной учётки по ФИО \(окна не будет\) — 2, с учёткой без права смотреть раздел заявок \(окна не будет\) — 1$/m)
    assert.doesNotMatch(out, /Инженеров|Семенова|Двойников|Никтоев|Безправов/)
  })

  it('миграция уведомлений не заводит; прежняя непрочитанная строка — повод «исполнитель», прежняя страница её получает', () => {
    assert.equal(sql(`select count(*) from public.doc_check_assign_alerts`), countBefore)
    assert.equal(sql(`select string_agg(distinct reason, ',') from public.doc_check_assign_alerts`), 'assignee')
    assert.equal(alerts(OLD.quiet), '', 'тендер и ПСДЦ, поставленные до миграции, окна не вызывают')
    assert.equal(alerts(OLD.ds), '')
    assert.equal(alerts(OLD.unread), 'lawyer2:assignee:new')
    assert.equal(alerts(OLD.read), 'lawyer2:assignee:read')
    // Вызов прежней страницы: те же колонки в прежнем порядке — и две новые в конце.
    assert.equal(sql(`select pg_get_function_result('public.doc_check_assign_my_alerts()'::regprocedure)`),
      'TABLE(request_id uuid, request_number integer, status text, object_name text, counterparty_name text, notes text, '
      + 'created_by_name text, assigned_by_name text, contract_id uuid, contract_display_id bigint, alerted_at timestamp with time zone, '
      + 'reason text, doc_type text)')
    assert.equal(mine(U.lawyer2, OLD.unread), 'assignee/dp_conclusion')
    assert.equal(ack(U.lawyer2, OLD.unread), '1')
    assert.equal(oldNotLawyer, '1', 'прежняя функция эту строку отдавала')
    assert.equal(alerts(OLD.notLawyer), 'eng:assignee:new')
    assert.equal(mine(U.eng, OLD.notLawyer), '', 'после миграции не юристу прежнее назначение не всплывает')
    // Та же правка без смены значений (окно заявки сохраняет все поля) уведомлений не заводит.
    set(OLD.quiet, `tender_id = '${T.a}', psdc_responsible_id = '${U.econ}', doc_type = 'dp_conclusion'`)
    assert.equal(alerts(OLD.quiet), '')
    set(OLD.ds, `psdc_responsible_id = '${U.econ}', assignee_ids = ${ids([U.lawyer2])}`)
    assert.equal(alerts(OLD.ds), '', 'прежний исполнитель и прежний ответственный — не новое назначение')
  })

  it('исполнитель — по всем трём видам; себя — нет; сняли до прочтения — нет; назначили снова — снова', () => {
    for (const type of TYPES) {
      const id = create({ type })
      set(id, `assignee_ids = ${ids([U.lawyer, U.lawyer2])}`)
      assert.equal(alerts(id), 'lawyer2:assignee:new', type)
      assert.equal(mine(U.lawyer2, id), `assignee/${type}`)
      set(id, `assignee_ids = ${ids([U.lawyer])}`)
      assert.equal(alerts(id), '', `${type}: сняли до прочтения`)
      set(id, `assignee_ids = ${ids([U.lawyer, U.lawyer2])}`)
      assert.equal(ack(U.lawyer2, id), '1')
      const first = sql(`select created_at from public.doc_check_assign_alerts where request_id = '${id}'`)
      set(id, `assignee_ids = ${ids([U.lawyer])}`)
      assert.equal(alerts(id), 'lawyer2:assignee:read', 'прочитанное не трогаем')
      set(id, `assignee_ids = ${ids([U.lawyer2])}`)
      assert.equal(alerts(id), 'lawyer2:assignee:new', `${type}: назначили снова`)
      assert.equal(sql(`select created_at > '${first}' from public.doc_check_assign_alerts where request_id = '${id}'`), 't')
    }
    // Сразу с исполнителем при подаче.
    assert.equal(alerts(create({ type: 'ds', assignees: [U.lawyer2] })), 'lawyer2:assignee:new')
  })

  it('ответственный за ПСДЦ — по всем трём видам; себя — нет; сменили до прочтения — прежнему нет; назначили снова — снова', () => {
    for (const type of TYPES) {
      const id = create({ type, psdc: U.econ })
      assert.equal(alerts(id), 'econ:psdc:new', `${type}: при подаче`)
      assert.equal(mine(U.econ, id), `psdc/${type}`)
      set(id, `psdc_responsible_id = '${U.econ2}'`)
      assert.equal(alerts(id), 'econ2:psdc:new', `${type}: сменили`)
      assert.equal(ack(U.econ2, id), '1')
      set(id, `psdc_responsible_id = null`)
      set(id, `psdc_responsible_id = '${U.econ2}'`)
      assert.equal(alerts(id), 'econ2:psdc:new', `${type}: назначили снова`)
      set(id, `psdc_responsible_id = null`)
      assert.equal(alerts(id), '', `${type}: сняли`)
      set(id, `psdc_responsible_id = '${U.econ}'`, U.econ)
      assert.equal(alerts(id), '', `${type}: сам себя`)
    }
  })

  it('инженер тендера — только «Заключению ДП»: подана с тендером, привязали, сменили; отвязали — нет', () => {
    for (const type of ['dp', 'ds']) assert.equal(alerts(create({ type, tender: T.a })), '', type)
    const id = create({ tender: T.a })
    assert.equal(alerts(id), 'eng:tender_engineer:new', 'тёзка заблокирован — совпадение одно')
    assert.equal(mine(U.eng, id), 'tender_engineer/dp_conclusion')
    set(id, `tender_id = '${T.b}'`)
    assert.equal(alerts(id), 'eng2:tender_engineer:new', 'тёзка не подтверждён; «ё» = «е»')
    assert.equal(mine(U.eng, id), '')
    set(id, 'tender_id = null')
    assert.equal(alerts(id), '')
    set(id, `tender_id = '${T.a}'`)
    assert.equal(alerts(id), 'eng:tender_engineer:new', 'привязали к заявке без тендера')
    assert.equal(ack(U.eng, id), '1')
    set(id, `tender_id = '${T.a}', notes = 'Тест: правка'`)
    assert.equal(alerts(id), 'eng:tender_engineer:read', 'тендер тот же — окно не повторяется')
    set(id, `tender_id = '${T.a2}'`)
    assert.equal(alerts(id), 'eng:tender_engineer:new', 'другой тендер того же инженера — окно снова')
    // Вид сменили: не «Заключение ДП» — уведомление недействительно; вернули с тендером — снова.
    set(id, `doc_type = 'dp'`)
    assert.equal(alerts(id), '')
    set(id, `doc_type = 'dp_conclusion'`)
    assert.equal(alerts(id), 'eng:tender_engineer:new')
    const dp = create({ type: 'dp', tender: T.b })
    set(dp, `doc_type = 'dp_conclusion'`)
    assert.equal(alerts(dp), 'eng2:tender_engineer:new', 'стала «Заключением ДП» с тендером')
  })

  it('инженер не оповещается: нет учётки, две учётки, тендер без инженера, сам подал; смена инженера в тендере ничего не заводит', () => {
    for (const tender of [T.none, T.twin, T.empty]) {
      const id = create({ tender })
      assert.equal(alerts(id), '')
      assert.equal(sql(`select count(*) from public.doc_check_requests where id = '${id}'`), '1', 'заявка сохранилась')
    }
    assert.equal(alerts(create({ tender: T.self }, U.author)), '')
    assert.equal(alerts(create({ tender: T.self })), 'author:tender_engineer:new', 'подал другой — окно есть')
    const id = create({ tender: T.a })
    ack(U.eng, id)
    sql(`update public.tenders set responsible_contact_id = '${C.eng2}' where id = '${T.a}'`)
    set(id, `notes = 'Тест: после смены инженера', tender_id = '${T.a}'`)
    assert.equal(alerts(id), 'eng:tender_engineer:read')
    sql(`update public.tenders set responsible_contact_id = '${C.eng}' where id = '${T.a}'`)
  })

  it('тендер удалили — ссылка опустела, непрочитанное уведомление инженера убрано', () => {
    const id = create({ tender: T.gone })
    assert.equal(alerts(id), 'eng:tender_engineer:new')
    sql(`delete from public.tenders where id = '${T.gone}'`)
    assert.equal(sql(`select coalesce(tender_id::text, 'нет') from public.doc_check_requests where id = '${id}'`), 'нет')
    assert.equal(alerts(id), '')
  })

  it('окно отдаёт заявку только тому, кому открыты раздел и объект; удалённой нет', () => {
    const id = create({ assignees: [U.noview, U.scoped, U.contractor, U.lawyer2] })
    assert.equal(mine(U.lawyer2, id), 'assignee/dp_conclusion')
    assert.equal(mine(U.noview, id), '', 'не юрист и без раздела')
    const view = (on) => sql(`update public.role_permissions set can_view = ${on} where role = 'lawyer' and section = 'doc_check_requests'`)
    view(false)
    assert.equal(mine(U.lawyer2, id), '', 'раздел доски закрыт')
    view(true)
    assert.equal(mine(U.scoped, id), '', 'объект вне привязки')
    assert.equal(mine(U.contractor, id), '', 'подрядчик')
    set(id, `object_id = null`)
    assert.equal(mine(U.scoped, id), '', 'без объекта сотруднику с привязкой не видна, как на доске')
    assert.equal(mine(U.lawyer2, id), 'assignee/dp_conclusion', 'без привязки — видна')
    set(id, `object_id = '${O.b}'`)
    assert.equal(mine(U.scoped, id), 'assignee/dp_conclusion')
    set(id, `deleted_at = now()`)
    assert.equal(mine(U.scoped, id), '')
    assert.equal(mine(U.lawyer2, id), '')
    // Удалённой заявке уведомлений не заводят.
    set(id, `psdc_responsible_id = '${U.econ}'`)
    assert.doesNotMatch(alerts(id), /econ:psdc/)
  })

  it('сменили роль — исполнителю-не-юристу и ответственному-не-экономисту окна нет; вернули роль — снова; инженеру роль не важна', () => {
    const role = (uid, key) => sql(`update public.user_roles set role = '${key}' where user_id = '${uid}'`)
    const id = create({ tender: T.a, psdc: U.econ, assignees: [U.lawyer2] })
    assert.equal(mine(U.lawyer2, id), 'assignee/dp_conclusion')
    assert.equal(mine(U.econ, id), 'psdc/dp_conclusion')
    try {
      // Раздел доски новой роли открыт: мешает только сама роль.
      role(U.lawyer2, 'dcar_viewer')
      assert.equal(mine(U.lawyer2, id), '', 'бывший юрист')
      assert.equal(mine(U.econ, id), 'psdc/dp_conclusion')
      role(U.econ, 'dcar_viewer')
      assert.equal(mine(U.econ, id), '', 'бывший экономист')
      role(U.eng, 'economist')
      assert.equal(mine(U.eng, id), 'tender_engineer/dp_conclusion', 'инженер — при любой роли')
    } finally {
      role(U.lawyer2, 'lawyer')
      role(U.econ, 'economist')
      role(U.eng, 'dcar_viewer')
    }
    assert.equal(mine(U.lawyer2, id), 'assignee/dp_conclusion', 'роль вернули')
    assert.equal(mine(U.econ, id), 'psdc/dp_conclusion', 'роль вернули')
  })

  it('чужое не видно и не гасится; «прочитано» гасит все свои поводы заявки; таблица вошедшему закрыта', () => {
    // Два действующих повода у одного человека: юрист, он же инженер тендера (тендер и «сотрудник» — только для этого случая).
    const tender = uuid(520)
    sql(`insert into public.contacts (id, full_name, position) values ('${uuid(720)}', 'Правова Полина', 'Инженер ОСП');
      insert into public.tenders (id, object_id, work_description, public_tender_number, responsible_contact_id)
      values ('${tender}', '${O.a}', 'Тест: работы 9920', 9920, '${uuid(720)}')`)
    const two = create({ tender, assignees: [U.lawyer2] })
    assert.equal(mine(U.lawyer2, two), 'assignee/dp_conclusion,tender_engineer/dp_conclusion')
    assert.equal(ack(U.lawyer2, two), '2')
    assert.equal(alerts(two), 'lawyer2:assignee:read lawyer2:tender_engineer:read')
    const id = create({ psdc: U.econ, assignees: [U.econ, U.lawyer2] })
    assert.equal(alerts(id), 'lawyer2:assignee:new econ:assignee:new econ:psdc:new')
    assert.equal(mine(U.econ, id), 'psdc/dp_conclusion', 'экономист-«исполнитель» на доске не показан')
    assert.equal(mine(U.econ2, id), '')
    assert.equal(ack(U.econ2, id), '0')
    assert.equal(alerts(id), 'lawyer2:assignee:new econ:assignee:new econ:psdc:new')
    assert.equal(ack(U.econ, id), '2')
    assert.equal(alerts(id), 'lawyer2:assignee:new econ:assignee:read econ:psdc:read')
    assert.throws(() => as(U.econ, `select count(*) from public.doc_check_assign_alerts`), /permission denied/)
    assert.throws(() => as(U.econ, `select public.doc_check_assign_alert()`), /permission denied|trigger/)
  })

  it('повтор миграции безопасен; откат возвращает окно 20270225, убрав лишние уведомления; после отката миграция встаёт снова', () => {
    const id = create({ psdc: U.econ, assignees: [U.econ, U.lawyer2] })
    const ds = create({ type: 'ds', assignees: [U.lawyer2] })
    const total = sql(`select count(*) from public.doc_check_assign_alerts`)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.equal(sql(`select count(*) from public.doc_check_assign_alerts`), total)
    assert.equal(alerts(id), 'lawyer2:assignee:new econ:assignee:new econ:psdc:new')

    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'doc_check_assign_alerts'
      and column_name in ('reason', 'tender_id')`), '0')
    assert.equal(sql(`select string_agg(pg_get_constraintdef(oid), ';') from pg_constraint
      where conrelid = 'public.doc_check_assign_alerts'::regclass and contype = 'u'`), 'UNIQUE (request_id, user_id)')
    assert.equal(sql(`select string_agg(user_id::text, ',' order by user_id) from public.doc_check_assign_alerts where request_id = '${id}'`),
      `${U.lawyer2},${U.econ}`, 'по строке на человека')
    assert.equal(sql(`select count(*) from public.doc_check_assign_alerts where request_id = '${ds}'`), '0', 'прежнее окно ДС не называет')
    assert.equal(as(U.lawyer2, `select count(*) from public.doc_check_assign_my_alerts() where request_id = '${id}'`), '1')
    assert.equal(sql(`select has_function_privilege('anon', 'public.doc_check_assign_my_alerts()', 'execute')`), 'f')
    const after225 = create()
    set(after225, `psdc_responsible_id = '${U.econ}', assignee_ids = ${ids([U.lawyer2])}`)
    assert.equal(sql(`select string_agg(user_id::text, ',') from public.doc_check_assign_alerts where request_id = '${after225}'`), U.lawyer2)
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m)

    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(mine(U.lawyer2, after225), 'assignee/dp_conclusion')
  })
})

describe('Поводы обязательного окна — база Яндекса (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db
  let tmp
  let applied = ''
  const internal = (text) => db.sql(text, { appName: 'osp:internal' })
  const as = (sub, text) => db.sql(`begin;
    select set_config('request.jwt.claims', '${JSON.stringify({ osp_role: 'authenticated', sub })}', true);
    ${text};
    commit;`, { appName: 'osp-test' }).split('\n').filter((l) => l !== '' && !/^\{/.test(l)).join('\n')

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-alert-reasons-'))
    db = startSingleOwner(latestVerifiedCopy())
    const res = spawnSync('bash', [file('migration', 'target', 'migrate.sh'), db.envFile, '--yes'], {
      encoding: 'utf8', cwd: ROOT, timeout: 20 * 60 * 1000,
      env: { ...process.env, PROBE_REPORT_DIR: path.join(tmp, 'reports'), BACKUP_OUT_DIR: path.join(tmp, 'exports'), PROBE_CONNECT_TIMEOUT: '5' } })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    applied = res.stdout
    internal(ROLES)
    internal(PEOPLE)
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('миграция применена с проверкой прав; проверка для прода на копии — все OK', () => {
    assert.match(applied, new RegExp(`OK ${NAME}: применена`))
    const backup = internal(read(CHECK))
    assert.doesNotMatch(backup, /^FAIL/m, backup)
  })

  it('под учёткой-владельцем (FORCE RLS): три повода заводятся, окно отдаёт своё с поводом и видом, «прочитано» гасит', () => {
    const id = as(U.author, withCurrentTypes(createSql({ tender: T.a }))).split('\n')[0]
    assert.match(id, /^[0-9a-f-]{36}$/, id)
    as(U.lawyer, `update public.doc_check_requests set psdc_responsible_id = '${U.econ}', assignee_ids = ${ids([U.lawyer2])} where id = '${id}'`)
    assert.equal(named(internal(ALERTS(id))), 'lawyer2:assignee:new econ:psdc:new eng:tender_engineer:new')
    for (const [uid, reason] of [[U.lawyer2, 'assignee'], [U.econ, 'psdc'], [U.eng, 'tender_engineer']]) {
      assert.equal(as(uid, `select reason || '/' || doc_type from public.doc_check_assign_my_alerts()`), `${reason}/conclude_dp`)
      assert.equal(as(uid, `select public.doc_check_assign_alerts_ack(${ids([id])})`), '1')
    }
    assert.equal(as(U.econ, `select count(*) from public.doc_check_assign_alerts`), '0', 'таблица вошедшему не видна')
  })
})
