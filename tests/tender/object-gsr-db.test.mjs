// ГСР объекта (миграция 20270315), база. Первый блок — слепок схемы прода (Supabase): проверка для прода до миграции —
// FAIL, а не ошибка; позиции и подрядчики пишет только администратор, читает право «Объекты» по объектам своего охвата,
// подрядчик и гость — ничего; кто и когда — от сервера; исходный график ставится при создании и не меняется обычной
// правкой дат; группа — того же объекта, без петель, не глубже 8 уровней (с подпозициями переносимой); тендер — этого
// объекта, «№ N» и имя подрядчика — слепком; история «было / стало» пишется только триггером, порядок не пишется,
// удаление группы — одной записью; загрузка из Excel — только администратор, только в пустой ГСР, всё или ничего, в
// истории одна запись; удаление контрагента и объекта не ломается; откат и повтор. Второй блок — копия прода как база
// Яндекса: настоящий migrate.sh с проверкой прав под одну учётку и те же правила от имени вошедшего.
// С 11.12.2026 таблицы ГСР — это ГПР объекта (одна вкладка «ГПР»): 20270321 — «№ п/п» и «Вид работ» (обе линии),
// 20270322 — ГПР «Событие 6.2» миграцией (только Яндекс; на копии прода объект есть — 236 позиций), их откаты и повторы.
// Утилиты вкладки — object-gsr.test.mjs. Нужны Docker и psql. Данные вымышленные (кроме строк графика 6.2 из миграции).
import { describe, it, before, after } from 'node:test'
import process from 'node:process'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter, latestVerifiedCopy, startSingleOwner } from '../db/lib/stand.mjs'

const NAME = '20270315_object_gsr'
const MIGRATION = path.join(ROOT, 'supabase', 'migrations', `${NAME}.sql`)
const YANDEX_CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270315.sql')
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const YANDEX_ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_yandex_rollback.sql`)
// ГПР: № п/п и вид работ (обе линии) и ГПР «Событие 6.2» миграцией (только Яндекс).
const GPR = '20270321_object_gpr_positions'
const GPR_MIGRATION = path.join(ROOT, 'supabase', 'migrations', `${GPR}.sql`)
const GPR_CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270321.sql')
const GPR_ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${GPR}_rollback.sql`)
const GPR_YANDEX = path.join(ROOT, 'migration', 'yandex', `${GPR}.sql`)
const GPR_YANDEX_CHECK = path.join(ROOT, 'migration', 'yandex', `${GPR}.check.sql`)
const GPR_YANDEX_ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${GPR}_yandex_rollback.sql`)
const SEED62 = path.join(ROOT, 'migration', 'yandex', '20270322_object_gpr_6_2.sql')
const SEED62_CHECK = path.join(ROOT, 'migration', 'yandex', '20270322_object_gpr_6_2.check.sql')
const SEED62_ROLLBACK = path.join(ROOT, 'migration', 'rollback', '20270322_object_gpr_6_2_yandex_rollback.sql')
const OBJ62 = 'b36691aa-3be5-4be1-9d95-51b66da602e1'
const OBJ3 = '00000000-0000-4000-8000-00000000fb03'
const read = (file) => fs.readFileSync(file, 'utf8')

const U = {
  admin: '00000000-0000-4000-8000-00000000fa01',
  engineer: '00000000-0000-4000-8000-00000000fa02',
  contractor: '00000000-0000-4000-8000-00000000fa03',
  scoped: '00000000-0000-4000-8000-00000000fa04',
  noview: '00000000-0000-4000-8000-00000000fa05',
}
const OBJ = '00000000-0000-4000-8000-00000000fb01'
const OBJ2 = '00000000-0000-4000-8000-00000000fb02'
const CP = '00000000-0000-4000-8000-00000000fc01'
const CP2 = '00000000-0000-4000-8000-00000000fc02'
const T1 = '00000000-0000-4000-8000-00000000fd01'
const T2 = '00000000-0000-4000-8000-00000000fd02'
const I = (n) => `00000000-0000-4000-8000-0000000fe${String(n).padStart(3, '0')}`
const C = (n) => `00000000-0000-4000-8000-0000000ff${String(n).padStart(3, '0')}`

const SEED_USERS = `
  insert into public.counterparties (id, name) values ('${CP}', 'ООО Альфа-Строй'), ('${CP2}', 'ООО Гамма-Монолит');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids) values
    ('${U.admin}', 'admin', true, false, 'Админов А. А.', 'a@example.invalid', null, '{}'),
    ('${U.engineer}', 'engineer', true, false, 'Инженеров И. И.', 'i@example.invalid', null, '{}'),
    ('${U.contractor}', 'contractor', true, false, 'Подрядов П. П.', 'c@example.invalid', '${CP}', '{}'),
    ('${U.scoped}', 'engineer', true, false, 'Чужой Ч. Ч.', 's@example.invalid', null, array['${OBJ2}']::uuid[]),
    ('${U.noview}', 'gsr_none', true, false, 'Безправов Б. Б.', 'n@example.invalid', null, '{}');
  insert into public.objects (id, name, address, status) values
    ('${OBJ}', 'ЖК Пример', 'Москва', 'main_construction'), ('${OBJ2}', 'ЖК Другой', 'Москва', 'main_construction');
  insert into public.tenders (id, work_description, object_id, status, public_tender_number) values
    ('${T1}', 'Монолит', '${OBJ}', 'Заявка на тендер', 970501), ('${T2}', 'Фасад', '${OBJ2}', 'Заявка на тендер', 970502);`

// Группа «1 Подготовка» → позиция «1.1 Ограждение» → подпозиция «1.1-1 Ворота»; позиция «2 Котлован» отдельно.
const SEED_ITEMS = `insert into public.object_gsr_items (id, object_id, parent_id, sort_order, code, name, customer_start, customer_end) values
  ('${I(1)}', '${OBJ}', null, 1, ' 1 ', ' Подготовка ', '2027-01-10', '2027-03-31'),
  ('${I(2)}', '${OBJ}', '${I(1)}', 2, '1.1', 'Ограждение', '2027-01-10', '2027-02-15'),
  ('${I(3)}', '${OBJ}', '${I(2)}', 3, '1.1-1', 'Ворота', '2027-02-01', null),
  ('${I(4)}', '${OBJ}', null, 4, '2', 'Котлован', '2027-03-01', '2027-05-31')`

describe('ГСР объекта — база (слепок схемы прода)', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  const log = (where) => sql(`select string_agg(entity || ':' || action || ':' || coalesce(item_label, '-'), ',' order by id)
    from public.object_gsr_log where ${where}`)

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: path.join(ROOT, 'supabase', 'migrations', m) })
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    sql(`
      insert into public.roles (key, label, is_system) values ('engineer', 'Инженер ОСП', true), ('gsr_none', 'Без прав', false)
        on conflict (key) do nothing;
      insert into public.role_permissions (role, section, can_view, can_edit) values ('engineer', 'objects', true, false)
        on conflict (role, section) do update set can_view = true, can_edit = false;
      delete from public.role_permissions where role = 'gsr_none';
      ${SEED_USERS}`)
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка для прода до миграции — FAIL, а не ошибка; после — все OK; повтор безопасен', () => {
    assert.match(checkBefore, /^FAIL /m)
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 5, out)
  })

  it('позиции пишет администратор: кто и когда, шифр и наименование без пробелов, исходный график = срокам, история создания', () => {
    as(U.admin, SEED_ITEMS)
    assert.equal(sql(`select code || '|' || name || '|' || created_by_name || '|' || updated_by_name || '|' || baseline_start || '|' || baseline_end
      from public.object_gsr_items where id = '${I(1)}'`), '1|Подготовка|Админов А. А.|Админов А. А.|2027-01-10|2027-03-31')
    assert.equal(sql(`select coalesce(baseline_end::text, 'веха') from public.object_gsr_items where id = '${I(3)}'`), 'веха')
    assert.equal(log(`object_id = '${OBJ}'`), 'item:insert:1 Подготовка,item:insert:1.1 Ограждение,item:insert:1.1-1 Ворота,item:insert:2 Котлован')
    assert.equal(sql(`select changes -> 'customer_end' ->> 'new' || '|' || (changes -> 'customer_end' -> 'old')::text || '|' || changed_by_name
      from public.object_gsr_log where item_id = '${I(1)}'`), '2027-03-31|null|Админов А. А.')
    assert.equal(sql(`select changes -> '_parent' ->> 'new' from public.object_gsr_log where item_id = '${I(2)}'`), '1 Подготовка')
  })

  it('правка дат: исходный график не меняется, «было / стало» в истории; порядок не пишется; исходный — только явно', () => {
    as(U.admin, `update public.object_gsr_items set customer_end = '2027-04-15' where id = '${I(1)}'`)
    assert.equal(sql(`select customer_end || '|' || baseline_end from public.object_gsr_items where id = '${I(1)}'`), '2027-04-15|2027-03-31')
    assert.equal(sql(`select changes::text from public.object_gsr_log where item_id = '${I(1)}' and action = 'update'`),
      '{"customer_end": {"new": "2027-04-15", "old": "2027-03-31"}}')
    const before = sql(`select count(*) from public.object_gsr_log`)
    as(U.admin, `update public.object_gsr_items set sort_order = 10 where id = '${I(4)}'`)
    assert.equal(sql(`select count(*) from public.object_gsr_log`), before, 'перестановка — не история')
    // Веха получила окончание — пустой исходный заполняется им; «Сделать текущие сроки исходными» — явной записью.
    as(U.admin, `update public.object_gsr_items set customer_end = '2027-02-20' where id = '${I(3)}'`)
    assert.equal(sql(`select baseline_end from public.object_gsr_items where id = '${I(3)}'`), '2027-02-20')
    as(U.admin, `update public.object_gsr_items set baseline_end = customer_end where id = '${I(1)}'`)
    assert.equal(sql(`select baseline_end from public.object_gsr_items where id = '${I(1)}'`), '2027-04-15')
    assert.equal(sql(`select changes -> 'baseline_end' ->> 'old' from public.object_gsr_log where item_id = '${I(1)}' order by id desc limit 1`), '2027-03-31')
    assert.throws(() => as(U.admin, `update public.object_gsr_items set customer_start = '2027-06-15' where id = '${I(4)}'`), /object_gsr_items_customer_dates/)
  })

  it('вложенность: группа того же объекта, без петель, не глубже 8 уровней (с подпозициями переносимой); объект не меняется', () => {
    as(U.admin, `insert into public.object_gsr_items (id, object_id, name) values ('${I(50)}', '${OBJ2}', 'Чужая группа')`)
    assert.throws(() => as(U.admin, `insert into public.object_gsr_items (object_id, parent_id, name) values ('${OBJ}', '${I(50)}', 'x')`), /object_gsr_parent_object/)
    assert.throws(() => as(U.admin, `update public.object_gsr_items set parent_id = '${I(3)}' where id = '${I(1)}'`), /object_gsr_cycle/)
    assert.throws(() => as(U.admin, `update public.object_gsr_items set object_id = '${OBJ2}' where id = '${I(4)}'`), /object_gsr_object_fixed/)
    // Цепочка D1 → … → D8: девятый уровень — отказ.
    as(U.admin, Array.from({ length: 8 }, (_, k) => `insert into public.object_gsr_items (id, object_id, parent_id, name)
      values ('${I(61 + k)}', '${OBJ}', ${k ? `'${I(60 + k)}'` : 'null'}, 'Уровень ${k + 1}')`).join(';\n'))
    assert.throws(() => as(U.admin, `insert into public.object_gsr_items (object_id, parent_id, name) values ('${OBJ}', '${I(68)}', 'Уровень 9')`), /object_gsr_depth/)
    // «1 Подготовка» — три уровня: под 6-й уровень встанет на 7–9 — отказ; под 5-й — 6–8, можно.
    assert.throws(() => as(U.admin, `update public.object_gsr_items set parent_id = '${I(66)}' where id = '${I(1)}'`), /object_gsr_depth/)
    as(U.admin, `update public.object_gsr_items set parent_id = '${I(65)}' where id = '${I(1)}'`)
    assert.equal(sql(`select changes -> '_parent' ->> 'new' from public.object_gsr_log where item_id = '${I(1)}' order by id desc limit 1`), 'Уровень 5')
    as(U.admin, `update public.object_gsr_items set parent_id = null where id = '${I(1)}'`)
  })

  it('подрядчики: тендер этого объекта («№ N» слепком), имя из реестра; без подрядчика и тендера — отказ; позиция не меняется; история', () => {
    as(U.admin, `insert into public.object_gsr_contractors (id, item_id, object_id, counterparty_id, counterparty_name, tender_id, tender_label, start_date, end_date)
      values ('${C(1)}', '${I(2)}', '${OBJ2}', '${CP}', 'подмена', '${T1}', '№ 999', '2027-01-15', '2027-02-25')`)
    assert.equal(sql(`select object_id || '|' || counterparty_name || '|' || tender_label || '|' || created_by_name from public.object_gsr_contractors where id = '${C(1)}'`),
      `${OBJ}|ООО Альфа-Строй|№ 970501|Админов А. А.`, 'объект — от позиции, слепки — из справочников')
    as(U.admin, `insert into public.object_gsr_contractors (id, item_id, object_id, counterparty_name) values ('${C(2)}', '${I(2)}', '${OBJ}', '  Бета-Гео  ')`)
    as(U.admin, `insert into public.object_gsr_contractors (id, item_id, object_id, tender_id) values ('${C(3)}', '${I(4)}', '${OBJ}', '${T1}')`)
    assert.equal(sql(`select coalesce(counterparty_name, '-') || '|' || tender_label from public.object_gsr_contractors where id = '${C(3)}'`), '-|№ 970501', 'тендер без победителя')
    assert.throws(() => as(U.admin, `insert into public.object_gsr_contractors (item_id, object_id, tender_id) values ('${I(4)}', '${OBJ}', '${T2}')`), /object_gsr_tender_object/)
    assert.throws(() => as(U.admin, `insert into public.object_gsr_contractors (item_id, object_id, counterparty_name) values ('${I(4)}', '${OBJ}', '  ')`), /object_gsr_contractors_target/)
    assert.throws(() => as(U.admin, `update public.object_gsr_contractors set item_id = '${I(4)}' where id = '${C(2)}'`), /object_gsr_item_fixed/)
    assert.throws(() => as(U.admin, `update public.object_gsr_contractors set end_date = '2027-01-01' where id = '${C(1)}'`), /object_gsr_contractors_dates/)
    as(U.admin, `update public.object_gsr_contractors set end_date = '2027-03-05' where id = '${C(1)}'`)
    assert.equal(sql(`select item_label || '|' || contractor_label || '|' || (changes -> 'end_date' ->> 'old') || '→' || (changes -> 'end_date' ->> 'new')
      from public.object_gsr_log where contractor_id = '${C(1)}' and action = 'update'`), '1.1 Ограждение|ООО Альфа-Строй · № 970501|2027-02-25→2027-03-05')
  })

  it('права: «Объекты» — только смотреть; чужой объект, без права, подрядчик и гость — ничего; историю не переписать никому', () => {
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_items where object_id = '${OBJ}'`), sql(`select count(*) from public.object_gsr_items where object_id = '${OBJ}'`))
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_contractors`), '3')
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_log where object_id = '${OBJ}'`), sql(`select count(*) from public.object_gsr_log where object_id = '${OBJ}'`))
    assert.throws(() => as(U.engineer, `insert into public.object_gsr_items (object_id, name) values ('${OBJ}', 'x')`), /row-level security/)
    assert.equal(as(U.engineer, `update public.object_gsr_items set name = 'x' returning id`), '')
    assert.equal(as(U.engineer, `delete from public.object_gsr_contractors returning id`), '')
    assert.throws(() => as(U.engineer, `select public.object_gsr_import('${OBJ2}', '[{"key":"1","name":"x"}]', null)`), /object_gsr_admin/)
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_items where object_id = '${OBJ}'`), '0', 'не его объект')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_items where object_id = '${OBJ2}'`), '1')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_log where object_id = '${OBJ}'`), '0')
    assert.equal(as(U.noview, 'select count(*) from public.object_gsr_items'), '0', 'без права «Объекты»')
    assert.equal(as(U.contractor, 'select count(*) from public.object_gsr_items'), '0')
    assert.equal(as(U.contractor, 'select count(*) from public.object_gsr_log'), '0')
    assert.throws(() => as(U.admin, `insert into public.object_gsr_log (object_id, entity, action) values ('${OBJ}', 'item', 'insert')`), /permission denied/)
    assert.throws(() => as(U.admin, `update public.object_gsr_log set item_label = 'x'`), /permission denied/)
    assert.throws(() => as(U.admin, `delete from public.object_gsr_log`), /permission denied/)
    assert.throws(() => psqlAt(db.port, `begin; set local role anon; select count(*) from public.object_gsr_items; commit;`), /permission denied/)
  })

  it('удаление группы — одна запись в истории (подпозиции и подрядчики уходят с ней), запись переживает позицию', () => {
    const last = sql('select max(id) from public.object_gsr_log')
    as(U.admin, `delete from public.object_gsr_items where id = '${I(1)}'`)
    assert.equal(sql(`select count(*) from public.object_gsr_items where id in ('${I(1)}', '${I(2)}', '${I(3)}')`), '0')
    assert.equal(sql(`select count(*) from public.object_gsr_contractors where item_id = '${I(2)}'`), '0')
    assert.equal(log(`id > ${last}`), 'item:delete:1 Подготовка')
    assert.equal(sql(`select changes -> 'name' ->> 'old' || '|' || coalesce(changes -> 'name' ->> 'new', 'null') from public.object_gsr_log
      where item_id = '${I(1)}' and action = 'delete'`), 'Подготовка|null')
    assert.ok(Number(sql(`select count(*) from public.object_gsr_log where item_id = '${I(2)}'`)) > 0, 'история удалённой подпозиции на месте')
  })

  it('загрузка из Excel: только в пустой; ошибка в середине — ничего; иначе всё, группы по ключу, исходный = датам, одна запись истории', () => {
    const items = [
      { key: 'r1', parent_key: null, code: '01', name: 'Подготовка', start: '2027-01-10', end: '2027-03-31' },
      { key: 'r2', parent_key: 'r1', code: '01.01', name: 'Передача площадки', start: '2027-01-10', end: null },
      { key: 'r3', parent_key: 'r1', code: '01.01', name: 'Ограждение (повтор шифра)', start: '2027-01-12', end: '2027-02-01' },
      { key: 'r4', parent_key: null, code: '02', name: 'Без дат', start: '', end: '' },
    ]
    const imp = (uid, obj, list) => as(uid, `select public.object_gsr_import('${obj}', '${JSON.stringify(list)}'::jsonb, 'ГСР.xlsx')`)
    assert.throws(() => imp(U.admin, OBJ, items), /object_gsr_not_empty/)
    as(U.admin, `delete from public.object_gsr_items where object_id = '${OBJ2}'`)
    const logBefore = sql(`select count(*) from public.object_gsr_log where object_id = '${OBJ2}'`)
    assert.throws(() => imp(U.admin, OBJ2, [...items, { key: 'r5', parent_key: 'r9', name: 'Сирота' }]), /object_gsr_import_parent/)
    assert.throws(() => imp(U.admin, OBJ2, [items[0], { ...items[1], key: 'r1' }]), /object_gsr_import_key/)
    assert.throws(() => imp(U.admin, OBJ2, [items[0], { ...items[2], end: '2027-01-01' }]), /object_gsr_items_customer_dates/)
    assert.equal(sql(`select count(*) from public.object_gsr_items where object_id = '${OBJ2}'`), '0', 'всё или ничего')
    assert.equal(sql(`select count(*) from public.object_gsr_log where object_id = '${OBJ2}'`), logBefore)
    const last = sql('select max(id) from public.object_gsr_log')
    assert.equal(imp(U.admin, OBJ2, items), '4')
    assert.equal(sql(`select string_agg(coalesce(p.code, '-') || '>' || i.name || ':' || coalesce(i.baseline_start::text, '-') || '..' || coalesce(i.baseline_end::text, '-'), ',' order by i.sort_order)
      from public.object_gsr_items i left join public.object_gsr_items p on p.id = i.parent_id where i.object_id = '${OBJ2}'`),
    '->Подготовка:2027-01-10..2027-03-31,01>Передача площадки:2027-01-10..-,01>Ограждение (повтор шифра):2027-01-12..2027-02-01,->Без дат:-..-')
    assert.equal(sql(`select string_agg(entity || ':' || action, ',') from public.object_gsr_log where id > ${last}`), 'import:import',
      'одна запись, построчной истории при загрузке нет')
    assert.equal(sql(`select concat_ws('|', changes ->> 'items', changes ->> 'groups', changes ->> 'source', changed_by_name, object_id)
      from public.object_gsr_log where id > ${last}`), `4|1|ГСР.xlsx|Админов А. А.|${OBJ2}`)
    assert.equal(sql(`select coalesce(current_setting('osp.object_gsr_import', true), '')`), '', 'отметка загрузки не протекает в сеанс')
  })

  it('удаление контрагента и тендера — ссылки обнуляются, слепки на месте; удаление объекта уносит ГСР и историю', () => {
    as(U.admin, `insert into public.object_gsr_contractors (id, item_id, object_id, counterparty_id) values ('${C(4)}', '${I(4)}', '${OBJ}', '${CP2}')`)
    sql(`delete from public.tenders where id = '${T1}'`)
    sql(`delete from public.counterparties where id = '${CP2}'`)
    assert.equal(sql(`select coalesce(counterparty_id::text, '-') || '|' || counterparty_name from public.object_gsr_contractors where id = '${C(4)}'`), '-|ООО Гамма-Монолит')
    assert.equal(sql(`select coalesce(counterparty_id::text, '-') || '|' || coalesce(counterparty_name, '-') || '|' || coalesce(tender_id::text, '-') || '|' || tender_label
      from public.object_gsr_contractors where id = '${C(3)}'`), '-|-|-|№ 970501')
    sql(`delete from public.objects where id = '${OBJ2}'`)
    assert.equal(sql(`select count(*) from public.object_gsr_items where object_id = '${OBJ2}'`), '0')
    assert.equal(sql(`select count(*) from public.object_gsr_log where object_id = '${OBJ2}'`), '0')
  })

  it('откат: права у вошедших сняты, данные на месте; повтор миграции возвращает', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m)
    assert.throws(() => as(U.admin, 'select count(*) from public.object_gsr_items'), /permission denied/)
    assert.throws(() => as(U.admin, `select public.object_gsr_import('${OBJ}', '[]', null)`), /permission denied/)
    assert.ok(Number(sql('select count(*) from public.object_gsr_items')) > 0)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
  })

  it('ГПР (20270321): проверка до — FAIL, после — OK, повтор безопасен; № п/п и вид работ — без пробелов, в истории и в загрузке; откат — функции 20270315, данные на месте', () => {
    const gprCheck = () => psqlAt(db.port, null, { file: GPR_CHECK })
    assert.match(gprCheck(), /^FAIL /m)
    assert.ok(gprCheck().split('\n').filter(Boolean).every((l) => /^(OK|FAIL) /.test(l)))
    psqlAt(db.port, null, { file: GPR_MIGRATION })
    psqlAt(db.port, null, { file: GPR_MIGRATION })
    const out = gprCheck()
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 3, out)
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m, 'проверка 20270315 после 20270321 — тоже OK')

    as(U.admin, `insert into public.object_gsr_items (id, object_id, pos_no, work_type, code, name)
      values ('${I(20)}', '${OBJ}', ' 66 ', '   ', '06.02-24', 'Облицовка 19-го этажа')`)
    assert.equal(sql(`select pos_no || '|' || coalesce(work_type, 'NULL') from public.object_gsr_items where id = '${I(20)}'`), '66|NULL')
    as(U.admin, `update public.object_gsr_items set pos_no = '66а', work_type = ' 06.02 ' where id = '${I(20)}'`)
    assert.equal(sql(`select changes::text from public.object_gsr_log where item_id = '${I(20)}' and action = 'update'`),
      '{"pos_no": {"new": "66а", "old": "66"}, "work_type": {"new": "06.02", "old": null}}')
    assert.throws(() => as(U.admin, `update public.object_gsr_items set pos_no = repeat('1', 51) where id = '${I(20)}'`), /object_gsr_items_pos_no_len/)
    assert.throws(() => as(U.admin, `update public.object_gsr_items set work_type = repeat('в', 301) where id = '${I(20)}'`), /object_gsr_items_work_type_len/)

    sql(`insert into public.objects (id, name, address, status) values ('${OBJ3}', 'ЖК Третий', 'Москва', 'main_construction')`)
    const items = [{ key: 'a', pos_no: '1', work_type: '01', code: '01', name: 'Подготовка', start: '2027-01-10', end: '2027-03-31' },
      { key: 'b', parent_key: 'a', pos_no: ' 1.1 ', work_type: '', code: '01.01', name: 'Передача площадки', start: '2027-01-10' }]
    const imp = (uid) => as(uid, `select public.object_gsr_import('${OBJ3}', '${JSON.stringify(items)}'::jsonb, 'ГПР.xlsx')`)
    assert.throws(() => imp(U.engineer), /object_gsr_admin: ГПР меняет только администратор/)
    assert.equal(imp(U.admin), '2')
    assert.equal(sql(`select string_agg(pos_no || ':' || coalesce(work_type, '-'), ',' order by sort_order) from public.object_gsr_items
      where object_id = '${OBJ3}'`), '1:01,1.1:-')
    assert.throws(() => imp(U.admin), /object_gsr_not_empty: ГПР объекта уже заполнен/)

    psqlAt(db.port, null, { file: GPR_ROLLBACK })
    psqlAt(db.port, null, { file: GPR_ROLLBACK })
    assert.match(gprCheck(), /^FAIL /m)
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m, 'после отката ГСР 20270315 цел')
    assert.equal(sql(`select pos_no || '|' || work_type from public.object_gsr_items where id = '${I(20)}'`), '66а|06.02', 'колонки и данные на месте')
    psqlAt(db.port, null, { file: GPR_MIGRATION })
    assert.doesNotMatch(gprCheck(), /^FAIL/m)
  })
})

describe('ГСР объекта — база Яндекса (одна учётка)', { skip: skipReason({ needCopy: true }), timeout: 30 * 60 * 1000 }, () => {
  let db
  let tmp
  const internal = (text) => db.sql(text, { appName: 'osp:internal' })
  // Запрос от имени вошедшего, как его передаёт шлюз: роль и пользователь — в токене (osp_role, sub).
  const as = (sub, text) => db.sql(`begin;
    select set_config('request.jwt.claims', '${JSON.stringify(sub ? { osp_role: 'authenticated', sub } : { osp_role: 'anon' })}', true);
    ${text};
    commit;`, { appName: 'osp-test' }).split('\n').filter((l) => l !== '' && !/^\{/.test(l)).join('\n')

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-gsr-'))
    db = startSingleOwner(latestVerifiedCopy())
    const res = spawnSync('bash', [path.join(ROOT, 'migration', 'target', 'migrate.sh'), db.envFile, '--yes'], {
      encoding: 'utf8', cwd: ROOT, timeout: 25 * 60 * 1000,
      env: { ...process.env, PROBE_REPORT_DIR: path.join(tmp, 'reports'), BACKUP_OUT_DIR: path.join(tmp, 'exports'), PROBE_CONNECT_TIMEOUT: '5' } })
    assert.equal(res.status, 0, res.stdout.slice(-4000) + res.stderr.slice(-4000))
    assert.match(res.stdout, new RegExp(`OK ${NAME}: применена`))
    internal(`
      insert into public.counterparties (id, name) values ('${CP}', 'ООО Альфа-Строй');
      insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids) values
        ('${U.admin}', 'admin', true, false, 'Админов А. А.', 'a@example.invalid', null, '{}'),
        ('${U.engineer}', 'engineer', true, false, 'Инженеров И. И.', 'i@example.invalid', null, '{}'),
        ('${U.contractor}', 'contractor', true, false, 'Подрядов П. П.', 'c@example.invalid', '${CP}', '{}'),
        ('${U.scoped}', 'engineer', true, false, 'Чужой Ч. Ч.', 's@example.invalid', null, array['${OBJ2}']::uuid[]);
      insert into public.objects (id, name, address, status) values
        ('${OBJ}', 'ЖК Пример', 'Москва', 'main_construction'), ('${OBJ2}', 'ЖК Другой', 'Москва', 'main_construction');
      insert into public.tenders (id, work_description, object_id, status, public_tender_number) values
        ('${T1}', 'Монолит', '${OBJ}', 'Заявка на тендер', 970501), ('${T2}', 'Фасад', '${OBJ2}', 'Заявка на тендер', 970502);
      insert into public.role_permissions (role, section, can_view, can_edit) values ('engineer', 'objects', true, false)
        on conflict (role, section) do update set can_view = true, can_edit = false;`)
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

  it('администратор пишет позиции и подрядчиков; история от его имени; инженер смотрит; подрядчик и гость — ничего', () => {
    as(U.admin, SEED_ITEMS)
    as(U.admin, `insert into public.object_gsr_contractors (id, item_id, object_id, counterparty_id, tender_id, start_date, end_date)
      values ('${C(1)}', '${I(2)}', '${OBJ}', '${CP}', '${T1}', '2027-01-15', '2027-02-25')`)
    as(U.admin, `update public.object_gsr_items set customer_end = '2027-04-15' where id = '${I(1)}'`)
    assert.equal(internal(`select counterparty_name || '|' || tender_label from public.object_gsr_contractors where id = '${C(1)}'`), 'ООО Альфа-Строй|№ 970501')
    assert.equal(internal(`select customer_end || '|' || baseline_end || '|' || updated_by_name from public.object_gsr_items where id = '${I(1)}'`),
      '2027-04-15|2027-03-31|Админов А. А.')
    assert.equal(internal(`select string_agg(entity || ':' || action || ':' || changed_by_name, ',' order by id) from public.object_gsr_log where object_id = '${OBJ}'`),
      'item:insert:Админов А. А.,item:insert:Админов А. А.,item:insert:Админов А. А.,item:insert:Админов А. А.,contractor:insert:Админов А. А.,item:update:Админов А. А.')
    assert.throws(() => as(U.admin, `insert into public.object_gsr_contractors (item_id, object_id, tender_id) values ('${I(4)}', '${OBJ}', '${T2}')`), /object_gsr_tender_object/)
    assert.throws(() => as(U.admin, `update public.object_gsr_items set parent_id = '${I(3)}' where id = '${I(1)}'`), /object_gsr_cycle/)
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_items where object_id = '${OBJ}'`), '4', 'на копии есть и ГПР 6.2 (20270322)')
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_log where object_id = '${OBJ}'`), '6')
    assert.throws(() => as(U.engineer, `insert into public.object_gsr_items (object_id, name) values ('${OBJ}', 'x')`), /row-level security/)
    assert.equal(as(U.engineer, `update public.object_gsr_items set name = 'x' returning id`), '')
    assert.throws(() => as(U.admin, `insert into public.object_gsr_log (object_id, entity, action) values ('${OBJ}', 'item', 'insert')`), /row-level security/)
    assert.equal(as(U.admin, `delete from public.object_gsr_log returning id`), '')
    assert.equal(as(U.contractor, 'select count(*) from public.object_gsr_items'), '0')
    assert.equal(as(null, 'select count(*) from public.object_gsr_items'), '0')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_items where object_id = '${OBJ}'`), '0', 'не его объект')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_contractors where object_id = '${OBJ}'`), '0')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_log where object_id = '${OBJ}'`), '0')
  })

  it('загрузка из Excel: не администратор — отказ; в пустой — всё, одна запись истории; повтор — отказ', () => {
    const items = [{ key: 'a', code: '01', name: 'Подготовка', start: '2027-01-10', end: '2027-03-31' },
      { key: 'b', parent_key: 'a', code: '01.01', name: 'Передача площадки', start: '2027-01-10' }]
    const imp = (uid) => as(uid, `select public.object_gsr_import('${OBJ2}', '${JSON.stringify(items)}'::jsonb, 'ГСР.xlsx')`)
    assert.throws(() => imp(U.engineer), /object_gsr_admin/)
    assert.equal(imp(U.admin), '2')
    assert.equal(internal(`select string_agg(entity || ':' || (changes ->> 'items'), ',') from public.object_gsr_log where object_id = '${OBJ2}'`), 'import:2')
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_items where object_id = '${OBJ2}' and parent_id is not null`), '1')
    assert.equal(as(U.scoped, `select count(*) from public.object_gsr_items where object_id = '${OBJ2}'`), '2', 'свой объект видит')
    assert.throws(() => imp(U.admin), /object_gsr_not_empty/)
  })

  // ГПР 6.2 на копии — ровно то, что внесла миграция (одна её запись в истории, правок нет). Копию сняли после правок в портале —
  // проверки ниже про данные 6.2 пропускаются с пояснением (проверка миграции всё равно должна быть OK).
  const fresh62 = () => internal(`select count(*) filter (where changed_by_name = 'Миграция 20270322') || '|' || count(*)
    from public.object_gsr_log where object_id = '${OBJ62}'`) === '1|1'
  const NOT_FRESH = 'на копии прода ГПР 6.2 уже правили (или его нет) — данные миграции не сверить'

  it('ГПР (20270321, 20270322): проверки на копии — все OK; ГПР 6.2 — 236 позиций, №66 — 19-й этаж, одна запись истории; видит инженер, не подрядчик', (t) => {
    for (const [file, n] of [[GPR_YANDEX_CHECK, 6], [SEED62_CHECK, 4]]) {
      const out = internal(read(file))
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, n, out)
    }
    if (!fresh62()) return t.skip(NOT_FRESH)
    assert.equal(internal(`select count(*) || '|' || count(*) filter (where parent_id is null) || '|' || count(*) filter (where pos_no is null)
      from public.object_gsr_items where object_id = '${OBJ62}'`), '236|21|2', 'без № в документе — две строки')
    assert.equal(internal(`select concat_ws('|', code, name, customer_start, customer_end, baseline_start, baseline_end)
      from public.object_gsr_items where object_id = '${OBJ62}' and pos_no = '66'`),
    '06.02-24|Монтаж облицовки на 19-м этаже (жилая часть)|2028-01-24|2028-02-22|2028-01-24|2028-02-22')
    assert.equal(internal(`select string_agg(concat_ws(':', entity, action, changed_by_name, changes ->> 'items', changes ->> 'groups'), ',')
      from public.object_gsr_log where object_id = '${OBJ62}'`), 'import:import:Миграция 20270322:236:32')
    assert.equal(as(U.engineer, `select count(*) from public.object_gsr_items where object_id = '${OBJ62}'`), '236')
    assert.equal(as(U.contractor, `select count(*) from public.object_gsr_items where object_id = '${OBJ62}'`), '0')
  })

  it('ГПР: № п/п и вид работ — без пробелов, пустое — NULL, правка — в истории; загрузка из Excel их пишет, отказы — «ГПР»', () => {
    as(U.admin, `insert into public.object_gsr_items (id, object_id, pos_no, work_type, code, name)
      values ('${I(20)}', '${OBJ}', ' 66 ', '   ', '06.02-24', 'Облицовка 19-го этажа')`)
    assert.equal(internal(`select pos_no || '|' || coalesce(work_type, 'NULL') from public.object_gsr_items where id = '${I(20)}'`), '66|NULL')
    as(U.admin, `update public.object_gsr_items set pos_no = '66а', work_type = ' 06.02 ' where id = '${I(20)}'`)
    assert.equal(internal(`select changes::text || '|' || changed_by_name from public.object_gsr_log where item_id = '${I(20)}' and action = 'update'`),
      '{"pos_no": {"new": "66а", "old": "66"}, "work_type": {"new": "06.02", "old": null}}|Админов А. А.')
    assert.throws(() => as(U.admin, `update public.object_gsr_items set pos_no = repeat('1', 51) where id = '${I(20)}'`), /object_gsr_items_pos_no_len/)
    internal(`insert into public.objects (id, name, address, status) values ('${OBJ3}', 'ЖК Третий', 'Москва', 'main_construction')`)
    const items = [{ key: 'a', pos_no: '1', work_type: '01', code: '01', name: 'Подготовка', start: '2027-01-10', end: '2027-03-31' },
      { key: 'b', parent_key: 'a', pos_no: ' 1.1 ', work_type: '', code: '01.01', name: 'Передача площадки', start: '2027-01-10' }]
    const imp = (uid) => as(uid, `select public.object_gsr_import('${OBJ3}', '${JSON.stringify(items)}'::jsonb, 'ГПР.xlsx')`)
    assert.throws(() => imp(U.engineer), /ГПР меняет только администратор/)
    assert.equal(imp(U.admin), '2')
    assert.equal(internal(`select string_agg(pos_no || ':' || coalesce(work_type, '-'), ',' order by sort_order) from public.object_gsr_items
      where object_id = '${OBJ3}'`), '1:01,1.1:-')
    assert.throws(() => imp(U.admin), /ГПР объекта уже заполнен/)
  })

  it('откат 20270322: без правок — ГПР 6.2 убран вместе с записью миграции, повтор безопасен; миграция заполняет заново; после правки — отказ, данные целы', (t) => {
    if (!fresh62()) return t.skip(NOT_FRESH)
    internal(read(SEED62_ROLLBACK))
    internal(read(SEED62_ROLLBACK))
    assert.equal(internal(`select (select count(*) from public.object_gsr_items where object_id = '${OBJ62}') || '|'
      || (select count(*) from public.object_gsr_log where object_id = '${OBJ62}')`), '0|0')
    assert.match(internal(read(SEED62_CHECK)), /^FAIL ГПР 6\.2: 236 позиций/m, 'после отката проверка видит, что ГПР 6.2 нет')
    internal(read(SEED62))
    internal(read(SEED62))
    assert.equal(internal(`select count(*) from public.object_gsr_items where object_id = '${OBJ62}'`), '236', 'повтор миграции не дублирует')
    assert.doesNotMatch(internal(read(SEED62_CHECK)), /^FAIL/m)
    assert.equal(internal(`select count(*) from public.object_gsr_log where object_id = '${OBJ62}'`), '1')
    as(U.admin, `update public.object_gsr_items set customer_end = '2028-02-25' where object_id = '${OBJ62}' and pos_no = '66'`)
    assert.throws(() => internal(read(SEED62_ROLLBACK)), /уже правили после миграции/)
    assert.equal(internal(`select count(*) || '|' || max(customer_end) filter (where pos_no = '66') from public.object_gsr_items
      where object_id = '${OBJ62}'`), '236|2028-02-25')
  })

  it('откат 20270321: функции — как в 20270315, колонки и данные на месте, проверка ГСР — OK; повтор миграции возвращает', () => {
    internal(read(GPR_YANDEX_ROLLBACK))
    internal(read(GPR_YANDEX_ROLLBACK))
    assert.match(internal(read(GPR_YANDEX_CHECK)), /^FAIL /m)
    assert.doesNotMatch(internal(read(YANDEX_CHECK)), /^FAIL/m)
    assert.equal(internal(`select pos_no || '|' || work_type from public.object_gsr_items where id = '${I(20)}'`), '66а|06.02')
    internal(read(GPR_YANDEX))
    assert.doesNotMatch(internal(read(GPR_YANDEX_CHECK)), /^FAIL/m)
  })

  it('откат: вошедшим ничего не видно, загрузки нет, данные на месте; повтор отката безопасен', () => {
    const rows = internal('select count(*) from public.object_gsr_items')
    internal(fs.readFileSync(YANDEX_ROLLBACK, 'utf8'))
    internal(fs.readFileSync(YANDEX_ROLLBACK, 'utf8'))
    assert.equal(as(U.admin, 'select count(*) from public.object_gsr_items'), '0')
    assert.equal(as(U.engineer, 'select count(*) from public.object_gsr_log'), '0')
    assert.throws(() => as(U.admin, `insert into public.object_gsr_items (object_id, name) values ('${OBJ}', 'x')`), /row-level security/)
    assert.throws(() => as(U.admin, `select public.object_gsr_import('${OBJ}', '[]', null)`), /does not exist/)
    assert.equal(internal('select count(*) from public.object_gsr_items'), rows)
    assert.match(internal(fs.readFileSync(YANDEX_CHECK, 'utf8')), /^FAIL /m)
  })
})
