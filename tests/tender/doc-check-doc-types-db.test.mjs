// 20270430_doc_check_doc_types (решение владельца 29.12.2026): шесть типов документа в двух группах, прежние ДП, ДС и «Заключение ДП» —
// архивные. На слепке схемы прода: проверка для прода до миграции — FAIL, а не ошибка; архивный тип не назначить никому и никак,
// заменить его новым можно; запись в реестр заводят все шесть; замена на тип того же поведения реестр и окна не трогает; окно о
// новой заявке — по всем заключениям; инженер тендера — только у договора подряда; повтор безопасен; откат. Нужны Docker и psql.
// Форма и доска в браузере — tests/tender/doc-check-doc-types.test.mjs. Люди и объекты вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { ARCHIVED_DOC_TYPES, DOC_TYPES, DOC_TYPE_GROUPS, docTypeBase } from '../../src/utils/docCheckHelpers.js'

const NAME = '20270430_doc_check_doc_types'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', '20270430.sql')
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
// Прежние проверки прода по тем же функциям, триггерам и правилам: новая миграция не должна уронить ни одну строку.
const EARLIER = ['20270219', '20270221', '20270225', '20270226', '20270228', '20270426'].map((v) => file('migration', 'backup', 'checks', `${v}.sql`))
// Миграции доски после списка кандидатов — те, на которых стоит эта; 20270419 есть только в базе Яндекса.
const BOARD = [['migration', 'yandex', '20270419_doc_check_contract_party.sql'], ['supabase', 'migrations', '20270426_doc_check_alert_reasons.sql']]

const uuid = (n) => `00000000-0000-4000-8000-000000ec${String(n).padStart(4, '0')}`
const O = { a: uuid(601), b: uuid(602) }
const CP = { a: uuid(801), b: uuid(802) }
const U = { admin: uuid(101), lawyer: uuid(111), author: uuid(133), eng: uuid(131), boss: uuid(141) }
const T = uuid(501)
const NEW = DOC_TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.value))
const OLD = ARCHIVED_DOC_TYPES.map((t) => t.value)
const CONCLUDE = DOC_TYPE_GROUPS.find((g) => g.key === 'conclude').types.map((t) => t.value)

const SEED = `
  insert into public.roles (key, label, is_system) values ('lawyer', 'Юрист ОСП', true), ('dct_author', 'Тест: подаёт заявки', false),
    ('dct_viewer', 'Тест: смотрит доску', false) on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('lawyer', 'doc_check_requests', true, true), ('dct_viewer', 'doc_check_requests', true, false),
    ('dct_author', 'doc_check_requests', true, false), ('dct_author', 'doc_check_requests_create', true, true)
    on conflict (role, section) do update set can_view = excluded.can_view, can_edit = excluded.can_edit;
  insert into public.objects (id, name, address, status) values
    ('${O.a}', 'Тест: ЖК Альфа', 'Москва', 'main_construction'), ('${O.b}', 'Тест: ЖК Бета', 'Москва', 'main_construction');
  insert into public.counterparties (id, name) values ('${CP.a}', 'ООО Тест Фасад'), ('${CP.b}', 'ООО Тест Кровля');
  insert into public.user_roles (user_id, role, is_approved, full_name, email) values
    ('${U.admin}', 'admin', true, 'Админов Андрей Андреевич', 'dct-admin@example.invalid'),
    ('${U.lawyer}', 'lawyer', true, 'Юристова Юлия Юрьевна', 'dct-lawyer@example.invalid'),
    ('${U.author}', 'dct_author', true, 'Прорабов Павел Петрович', 'dct-author@example.invalid'),
    ('${U.eng}', 'dct_viewer', true, 'Инженеров Игорь Игоревич', 'dct-eng@example.invalid'),
    ('${U.boss}', 'dct_viewer', true, 'Получателев Петр Петрович', 'dct-boss@example.invalid');
  insert into public.dp_request_alert_recipients (user_id) values ('${U.boss}');
  insert into public.contacts (id, full_name, position) values ('${uuid(701)}', 'Инженеров Игорь Игоревич', 'Инженер ОСП');
  insert into public.tenders (id, object_id, work_description, public_tender_number, responsible_contact_id)
    values ('${T}', '${O.a}', 'Тест: фасад', 9931, '${uuid(701)}');`
const lit = (v) => (v == null ? 'null' : `'${v}'`)
const createSql = (type, o = {}) => `insert into public.doc_check_requests (object_id, counterparty_id, doc_type, doc_number, status, sort_order, notes, tender_id)
  values (${lit(o.object ?? O.a)}, ${lit(o.cp)}, '${type}', ${lit(o.number)}, '${o.status || 'new'}', 1, 'Тест: заявка', ${lit(o.tender)}) returning id`

describe('Типы документа: файлы миграции и справочник страницы', () => {
  const body = (text) => text.slice(text.indexOf('\nDO $$'), text.indexOf('-- ── Права'))

  it('тело одно в обеих базах; в базе Яндекса транзакцию задаёт migrate.sh, ролей Supabase в теле нет', () => {
    const a = read(MIGRATION)
    const b = read(YANDEX)
    assert.ok(body(b).length > 20000)
    assert.equal(body(a), body(b))
    assert.doesNotMatch(b, /^\s*(BEGIN|COMMIT)\s*;/m)
    assert.doesNotMatch(body(b), /\b(anon|authenticated|service_role)\b/, 'база Яндекса: одна учётка')
    assert.match(b, /^-- osp:allow rpc dp_request_my_alerts authenticated$/m)
    assert.ok(fs.existsSync(YANDEX_CHECK))
  })

  it('группы и порядок — как в постановке; архивных среди выбираемых нет', () => {
    assert.deepEqual(DOC_TYPE_GROUPS.map((g) => [g.label, g.types.map((t) => t.name + (t.hint ? ` (${t.hint})` : ''))]), [
      ['Проверка документов', ['Договоры (подряда, услуг, аренды и т.д.)', 'Договор реализации', 'Доп. соглашение']],
      ['Заключение договора', ['Договор подряда', 'Договор реализации', 'Прочие договоры (аренда, услуги и т.д.)']],
    ])
    assert.deepEqual(OLD, ['dp', 'ds', 'dp_conclusion'])
    assert.equal(NEW.filter((t) => OLD.includes(t)).length, 0)
  })
})

describe('Типы документа: база', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const WAS = {}
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  const create = (type, o = {}, uid = U.lawyer) => as(uid, createSql(type, o)).split('\n')[0]
  const retype = (id, type, uid = U.lawyer) => as(uid, `update public.doc_check_requests set doc_type = '${type}' where id = '${id}'`)
  const typeOf = (id) => sql(`select doc_type from public.doc_check_requests where id = '${id}'`)
  const docOf = (id, cols) => sql(`select ${cols} from public.contracts where doc_check_request_id = '${id}'`)
  const count = (table) => sql(`select count(*) from public.${table}`)
  const engineerAlerts = (id) => sql(`select count(*) from public.doc_check_assign_alerts where request_id = '${id}' and reason = 'tender_engineer'`)
  const archived = /архивный, назначить его нельзя/

  const earlierFails = () => EARLIER.flatMap((f) => psqlAt(db.port, null, { file: f }).split('\n')
    .filter((l) => l.startsWith('FAIL')).map((l) => `${path.basename(f)}: ${l}`))

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    for (const m of BOARD) psqlAt(db.port, null, { file: file(...m) })
    sql(SEED)
    // Прежние заявки: каждого типа; завершённое заключение, чей договор из реестра отвязан, — замена типа не должна завести новый.
    for (const t of OLD) WAS[t] = create(t, { object: O.b, cp: CP.b, number: t === 'ds' ? 'ДС №1' : `СТАР-${t}` })
    WAS.orphan = create('dp_conclusion', { object: O.b })
    sql(`update public.contracts set doc_check_request_id = null where doc_check_request_id = '${WAS.orphan}'`)
    sql(`update public.doc_check_requests set status = 'done' where id = '${WAS.orphan}'`)
    WAS.tender = create('dp_conclusion', { tender: T })
    WAS.fails = earlierFails()
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка для прода: до миграции — FAIL, а не ошибка; после — все OK; прежние заявки не изменились', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.ok(checkBefore.split('\n').every((l) => /^(OK|FAIL) /.test(l)), checkBefore)
    for (const f of [CHECK, YANDEX_CHECK]) {
      const out = psqlAt(db.port, null, { file: f })
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 10, out)
    }
    for (const t of OLD) assert.equal(typeOf(WAS[t]), t)
  })

  it('прежние проверки прода (20270219…20270426) после миграции не получили ни одного нового FAIL', () => {
    assert.deepEqual(earlierFails().filter((l) => !WAS.fails.includes(l)), [])
  })

  it('архивный тип не назначить: ни новой заявке, ни вместо другого — подающему, юристу, администратору, служебной операции', () => {
    for (const t of OLD) {
      for (const uid of [U.author, U.lawyer, U.admin]) assert.throws(() => create(t, {}, uid), archived, `${t}: новая`)
      assert.throws(() => sql(createSql(t)), archived, `${t}: служебная операция`)
    }
    const id = create('check_contract', { cp: CP.a, number: 'ЗАПРЕТ-1' })
    for (const t of OLD) {
      for (const uid of [U.lawyer, U.admin]) assert.throws(() => retype(id, t, uid), archived, `${t}: вместо нового`)
      assert.throws(() => sql(`update public.doc_check_requests set doc_type = '${t}' where id = '${id}'`), archived)
    }
    assert.throws(() => retype(WAS.dp, 'ds'), archived, 'архивный вместо другого архивного')
    assert.equal(typeOf(id), 'check_contract')
    assert.throws(() => create('dogovor'), /doc_check_requests_doc_type_check/, 'посторонних значений нет')
  })

  it('прежняя заявка с архивным типом правится как раньше, в том числе когда форма шлёт прежний тип', () => {
    as(U.lawyer, `update public.doc_check_requests set doc_type = 'dp', notes = 'Поправлено' where id = '${WAS.dp}'`)
    assert.equal(sql(`select doc_type || ' ' || notes from public.doc_check_requests where id = '${WAS.dp}'`), 'dp Поправлено')
  })

  it('архивный заменяется новым того же поведения: в «Истории» — запись, реестр и окна не тронуты; обратно — нельзя', () => {
    const before = ['contracts', 'doc_check_assign_alerts', 'dp_request_alerts'].map(count)
    const doc = docOf(WAS.dp, `id || ' ' || updated_at`)
    retype(WAS.dp, 'check_sale')
    retype(WAS.ds, 'check_ds')
    retype(WAS.dp_conclusion, 'conclude_other')
    retype(WAS.tender, 'conclude_dp')
    retype(WAS.orphan, 'conclude_sale')
    assert.deepEqual(['contracts', 'doc_check_assign_alerts', 'dp_request_alerts'].map(count), before)
    assert.equal(docOf(WAS.dp, `id || ' ' || updated_at`), doc, 'документ реестра прежний')
    assert.equal(docOf(WAS.orphan, 'count(*)'), '0', 'завершённой заявке без договора новый не заводится')
    assert.equal(sql(`select (old_value #>> '{}') || '→' || (new_value #>> '{}') from public.doc_check_request_audit_log
      where request_id = '${WAS.dp}' and field_name = 'doc_type'`), 'dp→check_sale')
    assert.throws(() => retype(WAS.dp, 'dp', U.admin), archived)
  })

  it('запись в реестр заводят все шесть: договор, у доп. соглашения — ДС; вид — в примечании, в «Истории» — запись', () => {
    const title = {
      check_contract: 'Проверка: договор', check_sale: 'Проверка: договор реализации', check_ds: 'Проверка: доп. соглашение',
      conclude_dp: 'Заключение: договор подряда', conclude_sale: 'Заключение: договор реализации', conclude_other: 'Заключение: прочий договор',
    }
    assert.deepEqual(Object.keys(title).sort(), [...NEW].sort())
    const ids = {}
    for (const t of ['check_contract', 'check_sale', 'conclude_dp', 'conclude_sale', 'conclude_other']) {
      ids[t] = create(t, { cp: CP.a, number: `РЕЕСТР-${t}` }, U.author)
      assert.equal(docOf(ids[t], `concat_ws(' ', record_type, status)`), 'dp new_request', t)
    }
    ids.check_ds = create('check_ds', { cp: CP.a, number: 'ДС №3 к РЕЕСТР-check_contract' }, U.author)
    assert.equal(docOf(ids.check_ds, `concat_ws(' ', record_type, status, contract_number)`), 'ds_extra new_request 3')
    assert.equal(docOf(ids.check_sale, 'contract_number'), 'РЕЕСТР-check_sale', 'номер документа — как у прежней «Проверки ДП»')
    assert.equal(docOf(ids.conclude_sale, `coalesce(contract_number, 'пусто')`), 'пусто', 'номер — как у прежнего «Заключения ДП»')
    for (const t of NEW) {
      assert.ok(docOf(ids[t], 'notes').startsWith(`Из заявки «${title[t]}» ID `), docOf(ids[t], 'notes'))
      assert.equal(sql(`select count(*) from public.doc_check_request_audit_log where request_id = '${ids[t]}' and event_type = 'contract_created'`), '1', t)
    }
  })

  it('сменили поведение, пока документ — «Новая заявка»: ДС — в «Удалённые», вместо него договор', () => {
    const main = create('check_contract', { object: O.b, cp: CP.a, number: 'СМЕНА-1' })
    assert.equal(docOf(main, 'count(*)'), '1')
    const id = create('check_ds', { object: O.b, cp: CP.a, number: 'ДС №5 к СМЕНА-1' })
    const ds = docOf(id, 'id')
    retype(id, 'conclude_sale')
    assert.equal(sql(`select deleted_at is not null and doc_check_request_id is null from public.contracts where id = '${ds}'`), 't')
    assert.equal(docOf(id, 'record_type'), 'dp')
  })

  it('заявка взята в работу, удалена, восстановлена — документ нового типа следует за ней', () => {
    const id = create('conclude_other', { object: O.b })
    as(U.lawyer, `update public.doc_check_requests set deleted_at = now() where id = '${id}'`)
    assert.equal(docOf(id, 'deleted_at is not null'), 't')
    as(U.lawyer, `update public.doc_check_requests set deleted_at = null, status = 'in_progress' where id = '${id}'`)
    assert.equal(docOf(id, `status || ' ' || (deleted_at is null)`), 'in_work true')
  })

  it('окно о новой заявке — по всем трём заключениям, с видом; по проверкам — нет', () => {
    const mine = (id) => as(U.boss, `select coalesce(string_agg(doc_type, ','), '') from public.dp_request_my_alerts() where request_id = '${id}'`)
    for (const t of NEW) assert.equal(mine(create(t, { object: O.b, cp: CP.a, number: `ОКНО-${t}` }, U.author)), CONCLUDE.includes(t) ? t : '', t)
    assert.equal(as(U.eng, 'select count(*) from public.dp_request_my_alerts()'), '0', 'не получателю — пусто')
  })

  it('инженер тендера: у заключения договора подряда — окно, у прочих с тем же тендером — нет; смена типа убирает непрочитанное', () => {
    for (const t of NEW) assert.equal(engineerAlerts(create(t, { tender: T }, U.author)), t === 'conclude_dp' ? '1' : '0', t)
    const id = create('conclude_dp', { tender: T }, U.author)
    assert.equal(as(U.eng, `select reason || '/' || doc_type from public.doc_check_assign_my_alerts() where request_id = '${id}'`), 'tender_engineer/conclude_dp')
    retype(id, 'conclude_other')
    assert.equal(engineerAlerts(id), '0')
  })

  it('поведение типов в базе и на странице одно', () => {
    for (const { value } of DOC_TYPES) assert.equal(sql(`select public.doc_check_type_base('${value}')`), docTypeBase(value), value)
    assert.equal(sql(`select coalesce(public.doc_check_type_base('x'), 'нет')`), 'нет')
  })

  it('повтор безопасен; откат возвращает прежние три типа, реестр не трогает и оставляет след; миграция встаёт снова', () => {
    const contracts = () => sql(`select count(*) || ' ' || coalesce(max(updated_at)::text, '') from public.contracts`)
    const alerts = () => count('doc_check_assign_alerts') + ' ' + count('dp_request_alerts')
    const was = [contracts(), alerts()]
    psqlAt(db.port, null, { file: MIGRATION })
    assert.deepEqual([contracts(), alerts()], was)

    const expected = sql(`select string_agg(id || public.doc_check_type_base(doc_type), ',' order by id) from public.doc_check_requests`)
    const sale = sql(`select id from public.doc_check_requests where doc_type = 'conclude_sale' order by id limit 1`)
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.deepEqual([contracts(), alerts()], was, 'документы реестра и уведомления остались')
    assert.equal(sql(`select string_agg(id || doc_type, ',' order by id) from public.doc_check_requests`), expected)
    assert.match(sql(`select description from public.doc_check_request_audit_log where request_id = '${sale}' and description like 'Откат%'`),
      /стоял «Заключение: договор реализации»/)
    assert.equal(sql(`select to_regprocedure('public.doc_check_type_base(text)') is null and to_regprocedure('public.doc_check_type_archived()') is null`), 't')
    assert.throws(() => create('check_sale'), /doc_check_requests_doc_type_check/)
    const dpc = create('dp_conclusion', { tender: T }, U.author)
    assert.match(docOf(dpc, 'notes'), /^Из заявки «Заключение ДП» ID /)
    assert.equal(engineerAlerts(dpc), '1')
    assert.equal(as(U.boss, `select count(*) from public.dp_request_my_alerts() where request_id = '${dpc}'`), '1')
    assert.equal(docOf(create('ds', { cp: CP.a, number: 'ДС №8 к РЕЕСТР-check_contract' }), 'contract_number'), '8')

    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.throws(() => create('dp'), archived)
  })
})
