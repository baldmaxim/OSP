// Подтверждение КП подрядчиком (долгая волна, поток А; миграция 20270413_bid_kp_confirm, только база Яндекса) — база:
//   • bid_kp_confirm: 100 % расценки и анкеты; отказы — анкета, без цены, позиция вне ВОР, закрытый тендер, отказавшийся,
//     чужая организация, вошедший без организации; неполный разбор ВОР — состав не сверяется;
//   • отметку снимает правка: цена, удаление цены, примечание, цены снабжения, анкета, сведения о компании; пересохранение
//     тех же значений — нет; строка остаётся с reset_at, новое подтверждение его обнуляет; одновременные правка и
//     подтверждение — в обоих порядках;
//   • подтверждается показанное на странице: набор ведомостей сверяется с базой; неразобранные ведомости запоминаются;
//     ключи позиций — короткими отпечатками;
//   • два сохранения цен одной организации не блокируют друг друга;
//   • «устарело»: новая версия ВОР, новый или удалённый файл, новое поле анкеты; у закрытого тендера — только то, что
//     случилось не позже конца дня окончания процедуры;
//   • доступ: своя отметка — подрядчику, чужая — только администратору; прямой записи в таблицу нет;
//   • версии разбора bid:5 (20270420, накатывается следом): перечитанное подтверждённое КП не устаревает, разобранная заново
//     пропущенная ведомость — устарела у идущего тендера и нет у закрытого; учётке с регистрации новые поля и примечания —
//     только при доступе, набор файлов тот же, что до миграции;
//   • проверка миграции (.check.sql), повтор и откат.
// Как у соседних «Яндекс-заготовок»: слепок схемы прода плюс миграции-кандидаты линии Supabase, к ним — только то, что
// даёт линия Яндекса и нужно функциям. Это не замена migrate.sh на проверенной копии прода. Нужны Docker и psql.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { kpHashes } from '../../src/utils/bidKpReady.js'
import { currentVorFiles } from '../../src/utils/bidFiles.js'
import { withoutOlderVersions } from '../../src/utils/docVersions.js'

const NAME = '20270413_bid_kp_confirm'
const MIGRATION = path.join(ROOT, 'migration', 'yandex', `${NAME}.sql`)
const CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const CHECK_COPY = path.join(ROOT, 'migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const YANDEX = (n) => path.join(ROOT, 'migration', 'yandex', `${n}.sql`)
// Версии разбора одной функцией: тела bid_kp_grown и соседей из 20270409 — поверх 20270413.
const VERSIONS = YANDEX('20270420_bid_parser_v5')
const skip = skipReason()

// Идентификаторы: последняя группа — 12 символов (метка вида + номер).
const id = (kind, n) => `00000000-0000-4000-8000-0000000f${kind}${String(n).padStart(3, '0')}`
const ORGS = ['A', 'B', 'C', 'D', 'S']
const CP = Object.fromEntries(ORGS.map((k, i) => [k, id('b', i + 1)]))
const USER = Object.fromEntries(ORGS.map((k, i) => [k, id('a', i + 1)]))
const U = { admin: id('a', 100), staff: id('a', 101), noorg: id('a', 102) }
const OBJ = id('f', 1)
// Тендеры проверок bid:5: ведомости у них свои.
const RIGHTS = ['rights', 'closedRights', 'rejectedRights', 'declinedRights', 'foreignRights']
const TENDERS = ['main', 'partial', 'closed', 'closedForm', 'race', 'supply', 'docs', 'empty', 'gone', 'seen', 'held', 'skipped', 'locks', 'chain',
  'reread', 'grownOpen', 'closedGrown', ...RIGHTS]
const T = Object.fromEntries(TENDERS.map((k, i) => [k, id('c', i + 1)]))
const F = { term: id('e', 1), vat: id('e', 2), inn: id('e', 3), late: id('e', 4), lateClosed: id('e', 5), afterClose: id('e', 6) }

// Две позиции расценки: ключ — «вид|ключ|единица», как на сайте.
const PIPE = { kind: 'material', key: 'труба', unit_key: 'м', name: 'Труба', unit: 'м', volume: 10 }
const CRANE = { kind: 'work', key: 'монтаж', unit_key: 'шт', name: 'Монтаж', unit: 'шт', volume: 2 }
const keyOf = (p) => `${p.kind}|${p.key}|${p.unit_key}`
const KEYS = [keyOf(PIPE), keyOf(CRANE)]

const q = (s) => String(s).replace(/'/g, "''")
const json = (v) => `'${q(JSON.stringify(v))}'::jsonb`
const textArray = (a) => `array[${a.map((k) => `'${q(k)}'`).join(',')}]::text[]`
const uuidArray = (a) => `array[${a.map((k) => `'${k}'`).join(',')}]::uuid[]`
// Отпечаток ключа — как его считают страница (kpHashes) и bid_kp_confirm.
const hashOf = (key) => createHash('sha256').update(key).digest('hex').slice(0, 16)
// Позиции в разборе службы: ключ — «вид|ключ|единица».
const parsed = (positions) => positions.map((p) => ({ ...p, itemKey: p.key, unitKey: p.unit_key, key: keyOf(p) }))

describe('Подтверждение КП — база Яндекса (слепок + кандидаты)', { skip, timeout: 900000 }, () => {
  let db
  let checkBefore = ''
  let accessBefore
  const rightsDocs = {}
  let docNo = 0
  const sql = (text) => psqlAt(db.port, text)
  const sqlAs = (uid, text) => `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`
  const as = (uid, text) => psqlAt(db.port, sqlAs(uid, text))

  // Отметка → «items|reset|stale_vor|stale_form» («-» — нет значения) или '' (отметки нет или не видна).
  const STATE = `select coalesce(string_agg(items || '|' || (reset_at is not null) || '|' || stale_vor || '|' || stale_form, ';'), '')`
  const state = (org, tender) => as(USER[org], `${STATE} from public.bid_kp_state('${T[tender]}')`)
  // Что «на странице»: действующие ведомости тендера, все вошли в расценку (неразобранные и ждущие отдел тест называет сам).
  const pageOf = (tender) => {
    const docs = sql(`begin; set local "request.jwt.claims" = '${JSON.stringify({ sub: U.admin, role: 'authenticated' })}';
      select array_to_string(osp_private.bid_kp_vor_docs('${T[tender]}'), ','); commit;`).split(',').filter(Boolean)
    return { docs, priced: docs, skipped: [] }
  }
  const call = (tender, keys = KEYS, page = pageOf(tender), hashes = keys.map(hashOf)) => `public.bid_kp_confirm('${T[tender]}',
    ${uuidArray(page.docs)}, ${uuidArray(page.priced)}, ${uuidArray(page.skipped)}, ${textArray(hashes)})`
  const confirm = (org, tender, keys, page) => as(USER[org], `${STATE} from ${call(tender, keys, page)}`)
  const saveRates = (org, tender, rows) => as(USER[org], `select public.bid_rates_save('${T[tender]}', ${json(rows)})`)
  const saveForm = (org, tender, answers) => as(USER[org], `select public.bid_form_save('${T[tender]}', ${json(answers)})`)
  const priced = (org, tender, pipe = 100, crane = 500) => saveRates(org, tender, [{ ...PIPE, price: pipe }, { ...CRANE, price: crane }])
  const answered = (org, tender) => saveForm(org, tender, { [F.term]: '30 дней', [F.vat]: '20%', [F.inn]: '7702000001' })
  // 100 % и подтверждение.
  const full = (org, tender) => {
    priced(org, tender)
    answered(org, tender)
    return confirm(org, tender)
  }

  // Файл ВОР и его разбор службой (positions = null — разбора нет).
  const vorFile = (tender, { name = 'ВОР.xlsx', at = "now() - interval '20 days'", positions = [PIPE, CRANE], group = null, category = 'vor_statement', version = 'bid:5' } = {}) => {
    const doc = id('9', ++docNo)
    sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category, created_at, version_group_id)
      values ('${doc}', 'tender', '${T[tender]}', 'test/${doc}', '${q(name)}', '${category}', ${at}, ${group ? `'${group}'` : 'null'})`)
    if (positions) {
      sql(`insert into osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, positions)
        values ('${doc}', '${T[tender]}', '${version}', 'ok', ${json(parsed(positions))})`)
    }
    return doc
  }
  const field = (fid, { label, kind = 'text', options = null, code = null, scope = 'tender', source = null, at = "'2020-01-01'" }) =>
    sql(`insert into public.bid_form_fields (id, label, kind, options, code, scope, source, sort_order, created_at)
      values ('${fid}', '${label}', '${kind}', ${options ? json(options) : 'null'}, ${code ? `'${code}'` : 'null'}, '${scope}',
              ${source ? `'${source}'` : 'null'}, 10, ${at})`)
  const dropField = (fid) => sql(`delete from public.bid_form_fields where id = '${fid}'`)
  const setStatus = (tender, status) => sql(`update public.tenders set status = '${status}' where id = '${T[tender]}'`)

  // Что отдаётся организации по тендерам проверки прав: ведомости bid_positions (или отказ), файлы bid_vor_file и сколько
  // строк файлов портала ей видно напрямую.
  const access = () => Object.fromEntries(['S', 'C'].flatMap((org) => RIGHTS.map((tender) => {
    let listed
    try {
      listed = as(USER[org], `select coalesce(string_agg(file_id::text, ','), '') from public.bid_positions('${T[tender]}')`)
    } catch (e) {
      assert.match(e.message, /Сначала подайте заявку/)
      listed = 'отказ'
    }
    return [`${org} ${tender}`, {
      listed,
      file: as(USER[org], `select count(*) from public.bid_vor_file('${rightsDocs[tender]}')`),
      direct: as(USER[org], 'select count(*) from public.s3_documents'),
    }]
  })))

  before(() => {
    db = startSnapshot()
    for (const m of [...appliedAfter(), ...candidateMigrations()]) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : 'supabase/migrations/' + m) })
    }
    // Линия Яндекса: служебные функции пропуска и ролей, признаки «с регистрации», кабинет подрядчика. Из 20261204 и
    // 20270301 берётся всё до разделов реестра расценок (материализованное представление нужно не этому тесту).
    sql(`
      create schema if not exists osp_private;
      create schema if not exists osp_meta;
      create table if not exists osp_meta.policy_roles (schema_name text not null, table_name text not null, policy_name text not null,
        roles text[] not null, primary key (schema_name, table_name, policy_name));
      create table if not exists osp_meta.schema_migrations (name text primary key, sha256 text,
        applied_at timestamptz not null default now(), tool_commit text);
      create or replace function osp_private.bypass() returns boolean language sql stable as
        $$ select coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' $$;
      create or replace function osp_private.role_in(variadic p_roles text[]) returns boolean language sql stable as
        $$ select coalesce(nullif(auth.role(), ''), 'anon') = any (p_roles) $$;
      grant usage on schema osp_private to authenticated, anon;
      alter table public.user_roles add column if not exists self_registered boolean not null default false;
      alter table public.counterparties add column if not exists registered_via text;
      alter table public.counterparties add column if not exists registered_at timestamptz;`)
    const upTo = (name, marker) => {
      const text = fs.readFileSync(YANDEX(name), 'utf8')
      const at = text.indexOf(marker)
      assert.ok(at > 0, `${name}: раздел «${marker}» на месте`)
      sql(text.slice(0, at))
    }
    const whole = (name) => psqlAt(db.port, null, { file: YANDEX(name) })
    upTo('20261204_contractor_self_access', '-- ── 6.')
    whole('20270113_bid_vor_files')
    whole('20270114_bid_vor_current')
    whole('20270115_bid_form_company')
    upTo('20270301_bid_site_pricing', '-- ── 5.')
    for (const m of ['20270303_bid_supply_items', '20270307_s3_document_versions', '20270404_contractor_tender_result',
      '20270408_bid_archive_origin', '20270409_bid_visible_sheets']) whole(m)
    // Из 20261226 — только файл ВОР для расценки: карточка организации этому тесту не нужна.
    const org = fs.readFileSync(YANDEX('20261226_contractor_org_card_vor_file'), 'utf8')
    const vorFileFn = org.indexOf('CREATE OR REPLACE FUNCTION public.bid_vor_file(')
    assert.ok(vorFileFn > 0, '20261226: bid_vor_file на месте')
    sql(org.slice(vorFileFn))

    sql(`
      insert into public.roles (key, label, is_system) values ('tr_staff', 'Тест: тендерный отдел', false) on conflict (key) do nothing;
      insert into public.role_permissions (role, section, can_view, can_edit) values ('tr_staff', 'tenders', true, true);
      insert into public.counterparties (id, name, inn) values
        ${ORGS.map((k, i) => `('${CP[k]}', 'ООО Проверка ${k}', '77030${String(i + 1).padStart(5, '0')}')`).join(', ')};
      insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id, self_registered) values
        ${ORGS.map((k) => `('${USER[k]}', 'contractor', true, false, 'Подрядчик ${k}', '${CP[k]}', ${k === 'S'})`).join(', ')},
        ('${U.admin}', 'admin', true, false, 'Админов А. А.', null, false),
        ('${U.staff}', 'tr_staff', true, false, 'Инженеров И. И.', null, false),
        ('${U.noorg}', 'contractor', true, false, 'Безорг Б. Б.', null, false);
      insert into public.objects (id, name, address, status) values ('${OBJ}', 'ЖК Проверка', 'Москва', 'main_construction');`)
    TENDERS.forEach((k, i) => {
      sql(`insert into public.tenders (id, work_description, object_id, status, public_tender_number, tender_end_date)
        values ('${T[k]}', 'Тендер ${k}', '${OBJ}', 'Идет тендерная процедура', ${98000 + i},
                ${k.startsWith('closed') ? "(now() at time zone 'Europe/Moscow')::date - 3" : "'2099-01-01'"});
        insert into public.tender_counterparties (tender_id, counterparty_id, status) values
          ('${T[k]}', '${CP.A}', 'request_sent'), ('${T[k]}', '${CP.B}', 'request_sent'),
          ('${T[k]}', '${CP.D}', 'declined'), ('${T[k]}', '${CP.S}', 'request_sent');`)
    })
    // Свои поля анкеты вместо заведённых по умолчанию.
    sql('delete from public.bid_form_fields')
    field(F.term, { label: 'Срок выполнения' })
    field(F.vat, { label: 'Ставка НДС', kind: 'select', options: ['20%', '22%'], code: 'vat' })
    field(F.inn, { label: 'ИНН участника', scope: 'company', source: 'inn' })
    for (const k of TENDERS) if (!['docs', 'empty', 'partial', 'held', 'skipped', 'reread', 'grownOpen', 'closedGrown', ...RIGHTS].includes(k)) vorFile(k)
    // partial: один файл разобран, второй — нет (состав тендера неизвестен).
    vorFile('partial')
    vorFile('partial', { name: 'ВОР 2.xlsx', positions: null })

    // Права: у каждого тендера — разбор новой версии с полями строк и перечнем примечаний. S — учётка с регистрации:
    // в closedRights тендер завершён, в rejectedRights её заявка отклонена, в declinedRights отказалась от участия,
    // в foreignRights её нет вовсе.
    for (const tender of RIGHTS) {
      rightsDocs[tender] = vorFile(tender)
      sql(`update osp_private.bid_vor_files set
        structure = ${json([{ type: 'work', name: 'Монтаж', factor: 1.05, workType: 'Монолит', note: 'первая строка\nвторая' }])},
        conditions = ${json(['ГУ 5 %', '!!!!!! Примечания из ВОР', 'первый пункт'])}
        where s3_document_id = '${rightsDocs[tender]}'`)
    }
    setStatus('closedRights', 'Завершен')
    sql(`delete from public.tender_counterparties where counterparty_id = '${CP.S}' and tender_id in ('${T.rejectedRights}', '${T.foreignRights}');
      insert into public.tender_bid_requests (tender_id, counterparty_id, status, decided_by_name)
        values ('${T.rejectedRights}', '${CP.S}', 'rejected', 'Инженеров И. И.');
      update public.tender_counterparties set status = 'declined' where counterparty_id = '${CP.S}' and tender_id = '${T.declinedRights}'`)

    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
    accessBefore = access()
    psqlAt(db.port, null, { file: VERSIONS })
  })
  after(() => db?.stop())

  it('проверка миграции: до неё — FAIL, а не ошибка; после — все OK; миграция повторяется; копия проверки дословная', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.equal(checkBefore.split('\n').filter((l) => /^(OK|FAIL) /.test(l)).length, 9)
    // Повтор 20270413 возвращает bid_kp_grown список версий из её файла — следом снова 20270420.
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: VERSIONS })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 9, out)
    assert.equal(fs.readFileSync(CHECK_COPY, 'utf8'), fs.readFileSync(CHECK, 'utf8'))
  })

  it('до подтверждения отметки нет; при 100 % подтверждение проходит, учётке с регистрации — тоже', () => {
    assert.equal(state('A', 'main'), '')
    assert.equal(full('A', 'main'), '2|false|false|false')
    assert.equal(state('A', 'main'), '2|false|false|false')
    assert.equal(sql(`select confirmed_by || '|' || cardinality(vor_docs) from public.tender_bid_confirmations
      where tender_id = '${T.main}' and counterparty_id = '${CP.A}'`), `${USER.A}|1`)
    assert.equal(full('S', 'main'), '2|false|false|false')
    assert.equal(state('B', 'main'), '', 'чужая отметка подрядчику не видна')
  })

  it('отказы: анкета, позиция без цены, позиция вне ВОР, пустой список', () => {
    saveRates('B', 'main', [{ ...PIPE, price: 100 }])
    assert.throws(() => confirm('B', 'main'), /Анкета: не заполнено 3 поля/)
    saveForm('B', 'main', { [F.term]: '30 дней' })
    assert.throws(() => confirm('B', 'main'), /Анкета: не заполнено 2 поля/)
    saveForm('B', 'main', { [F.vat]: '20%' })
    assert.throws(() => confirm('B', 'main'), /Анкета: не заполнено 1 поле/)
    answered('B', 'main')
    assert.throws(() => confirm('B', 'main'), /Без цены 1 поз\./)
    // Примечание без цены — позиция не расценена.
    saveRates('B', 'main', [{ ...CRANE, price: null, note: 'уточняем' }])
    assert.throws(() => confirm('B', 'main'), /Без цены 1 поз\./)
    priced('B', 'main')
    assert.throws(() => confirm('B', 'main', [...KEYS, 'material|нет такой|м']), /Без цены 1 поз\./)
    sql(`insert into public.tender_bid_rates (tender_id, counterparty_id, kind, item_key, unit_key, name, unit, volume, price, total, source)
      values ('${T.main}', '${CP.B}', 'material', 'нет такой', 'м', 'Нет такой', 'м', 1, 5, 5, 'manual')`)
    assert.throws(() => confirm('B', 'main', [...KEYS, 'material|нет такой|м']), /ВОР обновились — обновите страницу/)
    assert.throws(() => confirm('B', 'main', []), /Неверный список позиций/)
    assert.equal(state('B', 'main'), '', 'после отказов отметки нет')
  })

  it('отказы: нет организации, отказавшийся, чужая организация, тендер не идёт', () => {
    assert.throws(() => as(U.noorg, `select * from ${call('main')}`), /КП подтверждает подрядчик/)
    assert.throws(() => as(U.admin, `select * from ${call('main')}`), /КП подтверждает подрядчик/)
    assert.throws(() => confirm('D', 'main'), /Расценка этого тендера закрыта/)
    assert.throws(() => confirm('C', 'main'), /Расценка этого тендера закрыта/)
    setStatus('empty', 'Завершен')
    assert.throws(() => confirm('A', 'empty'), /Расценка этого тендера закрыта/)
    setStatus('empty', 'Идет тендерная процедура')
  })

  it('разобраны не все ведомости — состав ключей не сверяется (как при сохранении цен)', () => {
    const extra = { kind: 'material', key: 'кабель', unit_key: 'м', name: 'Кабель', unit: 'м', volume: 1 }
    priced('A', 'partial')
    saveRates('A', 'partial', [{ ...extra, price: 7 }])
    answered('A', 'partial')
    assert.equal(confirm('A', 'partial', [...KEYS, keyOf(extra)]), '3|false|false|false')
  })

  it('отметку снимает правка цены, удаление и примечание; пересохранение той же цены — нет; строка остаётся с reset_at', () => {
    assert.equal(full('A', 'main'), '2|false|false|false')
    priced('A', 'main')
    assert.equal(state('A', 'main'), '2|false|false|false', 'те же цены')
    saveRates('A', 'main', [{ ...PIPE, price: 101 }])
    assert.equal(state('A', 'main'), '2|true|false|false', 'новая цена')
    assert.equal(confirm('A', 'main'), '2|false|false|false', 'новое подтверждение обнуляет reset_at')
    saveRates('A', 'main', [{ ...PIPE, price: 101, note: 'с доставкой' }])
    assert.equal(state('A', 'main'), '2|true|false|false', 'примечание')
    confirm('A', 'main')
    saveRates('A', 'main', [{ ...CRANE, price: null, note: null }])
    assert.equal(state('A', 'main'), '2|true|false|false', 'цена удалена')
    assert.equal(sql(`select count(*) from public.tender_bid_confirmations where tender_id = '${T.main}' and counterparty_id = '${CP.A}'`), '1')
    const reset = sql(`select reset_at from public.tender_bid_confirmations where tender_id = '${T.main}' and counterparty_id = '${CP.A}'`)
    saveRates('A', 'main', [{ ...CRANE, price: 500 }])
    assert.equal(sql(`select reset_at from public.tender_bid_confirmations where tender_id = '${T.main}' and counterparty_id = '${CP.A}'`), reset,
      'следующая правка время снятия не переписывает')
    assert.equal(state('S', 'main'), '2|false|false|false', 'чужая правка чужую отметку не трогает')
  })

  it('отметку снимают ответ анкеты и сведения о компании; тот же ответ — нет', () => {
    assert.equal(full('A', 'main'), '2|false|false|false')
    answered('A', 'main')
    assert.equal(state('A', 'main'), '2|false|false|false', 'тот же ответ')
    saveForm('A', 'main', { [F.term]: '45 дней' })
    assert.equal(state('A', 'main'), '2|true|false|false')
    confirm('A', 'main')
    as(USER.A, `select public.bid_company_save(${json({ [F.inn]: '7702000001' })})`)
    assert.equal(state('A', 'main'), '2|false|false|false', 'сведение о компании не изменилось')
    as(USER.A, `select public.bid_company_save(${json({ [F.inn]: '7702000009' })})`)
    assert.equal(state('A', 'main'), '2|true|false|false', 'сведение дописано в анкету тендера')
  })

  it('отметку снимают цены снабжения, взятые подрядчиком', () => {
    // Ключ материала у цен снабжения — нормализованное имя: тем же ключом должна быть позиция ВОР.
    const pipe = { ...PIPE, key: sql(`select public.supply_norm_name('труба')`) }
    sql(`update osp_private.bid_vor_files set positions = ${json(parsed([pipe, CRANE]))} where tender_id = '${T.supply}'`)
    saveRates('A', 'supply', [{ ...pipe, price: 100 }, { ...CRANE, price: 500 }])
    answered('A', 'supply')
    assert.equal(confirm('A', 'supply', [keyOf(pipe), keyOf(CRANE)]), '2|false|false|false')
    sql(`insert into public.tender_bid_supply_access (tender_id, counterparty_id, status) values ('${T.supply}', '${CP.A}', 'granted');
      insert into public.tender_bid_supply_items (tender_id, counterparty_id, item_key, unit_key)
        values ('${T.supply}', '${CP.A}', '${pipe.key}', 'м');
      insert into public.tender_vor_supply_rates (tender_id, estimate_name, material_name, unit, supply_price)
        values ('${T.supply}', 'ВОР', 'труба', 'м', 77)`)
    assert.equal(as(USER.A, `select public.bid_supply_take('${T.supply}', ${json([pipe])}, true)`), '1')
    assert.equal(state('A', 'supply'), '2|true|false|false')
  })

  it('идущий тендер: новая версия, новый и удалённый файл ВОР — «устарело»; новое подтверждение снимает пометку', () => {
    const group = id('8', 1)
    sql(`update public.s3_documents set version_group_id = '${group}' where owner_id = '${T.main}'`)
    assert.equal(full('A', 'main'), '2|false|false|false')
    const v2 = vorFile('main', { at: 'now()', group })
    assert.equal(state('A', 'main'), '2|false|true|false', 'новая версия')
    assert.equal(confirm('A', 'main'), '2|false|false|false')
    const added = vorFile('main', { name: 'ВОР кровля.xlsx', at: 'now()' })
    assert.equal(state('A', 'main'), '2|false|true|false', 'новый файл')
    confirm('A', 'main')
    sql(`delete from public.s3_documents where id = '${added}'`)
    assert.equal(state('A', 'main'), '2|false|true|false', 'файл удалён')
    assert.equal(confirm('A', 'main'), '2|false|false|false')
    assert.ok(v2)
  })

  it('идущий тендер: новое поле анкеты — «устарело», подтверждение отказывает, пока поле пустое', () => {
    assert.equal(full('A', 'main'), '2|false|false|false')
    field(F.late, { label: 'Гарантия', at: 'now()' })
    try {
      assert.equal(state('A', 'main'), '2|false|false|true')
      assert.throws(() => confirm('A', 'main'), /не заполнено 1 поле/)
      saveForm('A', 'main', { [F.late]: '5 лет' })
      assert.equal(state('A', 'main'), '2|true|false|false')
      assert.equal(confirm('A', 'main'), '2|false|false|false')
    } finally { dropField(F.late) }
  })

  it('закрытый тендер: то, что случилось после окончания процедуры, пометки не даёт', () => {
    const group = id('8', 2)
    const first = sql(`select id from public.s3_documents where owner_id = '${T.closed}'`)
    sql(`update public.s3_documents set version_group_id = '${group}' where id = '${first}'`)
    assert.equal(full('A', 'closed'), '2|false|false|false')
    setStatus('closed', 'Завершен')
    field(F.afterClose, { label: 'После закрытия', at: 'now()' })
    try {
      assert.equal(state('A', 'closed'), '2|false|false|false', 'новое поле после закрытия')
      vorFile('closed', { name: 'ВОР после.xlsx', at: 'now()' })
      assert.equal(state('A', 'closed'), '2|false|false|false', 'новый файл после закрытия')
      vorFile('closed', { at: 'now()', group })
      assert.equal(state('A', 'closed'), '2|false|false|false', 'новая версия после закрытия')
      sql(`delete from public.s3_documents where id = '${first}'`)
      assert.equal(state('A', 'closed'), '2|false|false|false', 'удаление после закрытия')
    } finally { dropField(F.afterClose) }
  })

  it('закрытый тендер: устаревшее до окончания процедуры остаётся устаревшим', () => {
    const before = "now() - interval '10 days'"
    const group = id('8', 3)
    sql(`update public.s3_documents set version_group_id = '${group}' where owner_id = '${T.closedForm}'`)
    assert.equal(full('A', 'closedForm'), '2|false|false|false')
    assert.equal(full('B', 'closedForm'), '2|false|false|false')
    setStatus('closedForm', 'Завершен')
    field(F.lateClosed, { label: 'До закрытия', at: before })
    try {
      assert.equal(state('A', 'closedForm'), '2|false|false|true')
    } finally { dropField(F.lateClosed) }
    const v2 = vorFile('closedForm', { at: before, group })
    assert.equal(state('A', 'closedForm'), '2|false|true|false', 'версия, загруженная до окончания')
    // Следующая версия после закрытия не отменяет пометку: прежняя замена была до него.
    vorFile('closedForm', { at: 'now()', group })
    assert.equal(state('A', 'closedForm'), '2|false|true|false')
    // Подтверждённый файл удалён до окончания процедуры — по следу в архиве разбора.
    sql(`delete from public.s3_documents where version_group_id = '${group}' and id <> '${v2}'`)
    sql(`delete from public.s3_documents where id = '${v2}'`)
    sql(`update osp_private.bid_vor_archive set archived_at = ${before} where tender_id = '${T.closedForm}'`)
    assert.equal(state('B', 'closedForm'), '2|false|true|false')
  })

  it('действующие файлы отметки — тот же набор, по которому сверяются позиции ВОР', () => {
    const only = (key) => ({ kind: 'material', key, unit_key: 'м', name: key, unit: 'м', volume: 1 })
    const group = id('8', 4)
    const old = vorFile('docs', { at: "now() - interval '9 days'", group, positions: [only('старая версия')] })
    const cur = vorFile('docs', { at: "now() - interval '8 days'", group, positions: [only('новая версия')] })
    const prior = vorFile('docs', { name: 'Прежняя.xlsx', at: "now() - interval '7 days'", positions: [only('заменена снабжением')] })
    const next = vorFile('docs', { name: 'Новая.xlsx', at: "now() - interval '6 days'", positions: [only('замена')] })
    vorFile('docs', { name: 'Смета.pdf', positions: [only('не книга')] })
    vorFile('docs', { name: 'Прочее.xlsx', category: 'general', positions: [only('не ВОР')] })
    // Прежний файл списка снабжение помечает само: сменили файл — прежний ушёл в prior_document_ids.
    sql(`insert into public.tender_supply_sources (tender_id, estimate_name, source, s3_document_id)
      values ('${T.docs}', 'ВОР', 'vor_file', '${prior}')`)
    sql(`update public.tender_supply_sources set s3_document_id = '${next}' where tender_id = '${T.docs}'`)
    assert.equal(sql(`select array_to_string(prior_document_ids, ',') from public.tender_supply_sources where tender_id = '${T.docs}'`), prior)
    // Заменённые файлы видны не всякому (bid_vor_superseded): вызываем от имени сотрудника — как из просмотра «как подрядчик».
    const asStaff = (text) => sql(`begin; set local "request.jwt.claims" = '${JSON.stringify({ sub: U.admin, role: 'authenticated' })}'; ${text}; commit;`)
    assert.equal(asStaff(`select array_to_string(osp_private.bid_kp_vor_docs('${T.docs}'), ',')`).split(',').sort().join(),
      [cur, next].sort().join())
    assert.ok(old)
    const keys = ['старая версия', 'новая версия', 'заменена снабжением', 'замена', 'не книга', 'не ВОР'].map((k) => keyOf(only(k)))
    const known = asStaff(`select string_agg(k, ',' order by k) from jsonb_object_keys(
      (select known from osp_private.bid_known_positions('${T.docs}', ${textArray(keys)}))) k`)
    // То же при подтверждении подрядчиком: в отметку записывается этот набор.
    assert.equal(known, ['новая версия', 'замена'].map((k) => keyOf(only(k))).sort().join())
    saveRates('A', 'docs', [only('новая версия'), only('замена')].map((p) => ({ ...p, price: 1 })))
    answered('A', 'docs')
    assert.equal(confirm('A', 'docs', ['новая версия', 'замена'].map((k) => keyOf(only(k)))), '2|false|false|false')
    assert.equal(sql(`select array_to_string(vor_docs, ',') from public.tender_bid_confirmations where tender_id = '${T.docs}'`)
      .split(',').sort().join(), [cur, next].sort().join())
  })

  it('замены цепочкой (отметка снабжения, затем версия): набор страницы — тот же, что у базы, подтверждение проходит', () => {
    const group = id('8', 7)
    const a = vorFile('chain', { name: 'Прежняя.xlsx', at: "now() - interval '9 days'" })
    const b = vorFile('chain', { name: 'Замена.xlsx', at: "now() - interval '8 days'", group })
    sql(`insert into public.tender_supply_sources (tender_id, estimate_name, source, s3_document_id)
      values ('${T.chain}', 'ВОР', 'vor_file', '${a}')`)
    sql(`update public.tender_supply_sources set s3_document_id = '${b}' where tender_id = '${T.chain}'`)
    const c = vorFile('chain', { name: 'Замена.xlsx', at: "now() - interval '7 days'", group })
    // Страница: список файлов без прежних версий (loadTenderFiles) и отметки замен, как их видит подрядчик.
    const rows = JSON.parse(sql(`select json_agg(d order by d.created_at) from (select id, file_name, version_group_id, created_at
      from public.s3_documents where owner_type = 'tender' and owner_id = '${T.chain}') d`))
    const superseded = as(USER.A, `select coalesce(string_agg(file_id || '>' || current_file_id, ','), '') from public.bid_vor_superseded('${T.chain}')`)
      .split(',').filter(Boolean).map((pair) => ({ file_id: pair.split('>')[0], current_file_id: pair.split('>')[1] }))
    const docs = currentVorFiles(withoutOlderVersions(rows), superseded).current.map((f) => f.id)
    // Кроме цепочки, у тендера — своя «ВОР.xlsx»: в наборе она и конец цепочки, без A и B.
    assert.equal(docs.length, 2)
    assert.ok(docs.includes(c) && !docs.includes(a) && !docs.includes(b), docs.join())
    assert.deepEqual([...docs].sort(), pageOf('chain').docs.sort(), 'тот же набор, что bid_kp_vor_docs')
    priced('A', 'chain')
    answered('A', 'chain')
    assert.equal(confirm('A', 'chain', KEYS, { docs, priced: docs, skipped: [] }), '2|false|false|false')
  })

  it('подтверждается только показанное: ведомость добавили или заменили более полной после открытия страницы — отказ', () => {
    priced('A', 'seen')
    answered('A', 'seen')
    const page = pageOf('seen')
    const added = vorFile('seen', { name: 'ВОР кровля.xlsx', at: 'now()' })
    assert.throws(() => confirm('A', 'seen', KEYS, page), /ВОР обновились — обновите страницу/, 'добавлена ведомость')
    sql(`delete from public.s3_documents where id = '${added}'`)
    // Новая версия той же ведомости: прежние позиции в ней есть, добавилась ещё одна — ключи страницы в ВОР по-прежнему есть.
    const group = id('8', 5)
    sql(`update public.s3_documents set version_group_id = '${group}' where owner_id = '${T.seen}'`)
    const cable = { kind: 'material', key: 'кабель', unit_key: 'м', name: 'Кабель', unit: 'м', volume: 1 }
    vorFile('seen', { at: 'now()', group, positions: [PIPE, CRANE, cable] })
    assert.throws(() => confirm('A', 'seen', KEYS, page), /ВОР обновились — обновите страницу/, 'ведомость заменена')
    assert.equal(state('A', 'seen'), '', 'отметки нет')
    // Неполный набор и чужой файл в списке.
    const now = pageOf('seen')
    assert.throws(() => confirm('A', 'seen', KEYS, { docs: [], priced: [], skipped: [] }), /ВОР обновились/)
    assert.throws(() => confirm('A', 'seen', KEYS, { ...now, priced: [...now.docs, page.docs[0]] }), /Неверный список ведомостей/)
    assert.throws(() => confirm('A', 'seen', KEYS, { ...now, skipped: now.docs }), /Неверный список ведомостей/)
    assert.equal(confirm('A', 'seen', KEYS, now), '2|false|false|false')
  })

  it('ведомость ждала отдел и вошла в расценку отдельным ВОР — «устарело» при том же наборе файлов', () => {
    const first = vorFile('held', { name: 'ВОР корпус.xlsx', at: "now() - interval '9 days'" })
    const next = vorFile('held', { name: 'ВОР корпус (версия 2).xlsx', at: "now() - interval '8 days'" })
    sql(`insert into public.tender_supply_sources (tender_id, estimate_name, source, s3_document_id)
      values ('${T.held}', 'ВОР корпус', 'vor_file', '${first}'), ('${T.held}', 'ВОР корпус (версия 2)', 'vor_file', '${next}')`)
    priced('A', 'held')
    answered('A', 'held')
    // На странице вторая версия ждёт отдел: в расценку вошла только первая.
    const page = { docs: pageOf('held').docs, priced: [first], skipped: [] }
    assert.equal(confirm('A', 'held', KEYS, page), '2|false|false|false')
    sql(`update public.tender_supply_sources set separate_at = now() where tender_id = '${T.held}' and s3_document_id = '${next}'`)
    assert.equal(state('A', 'held'), '2|false|true|false')
    assert.equal(as(U.admin, `select stale_vor from public.bid_admin_kp_confirmations() where tender_id = '${T.held}'`), 't')
    assert.throws(() => confirm('A', 'held', KEYS, page), /ВОР обновились — обновите страницу/, 'страница ещё считает ведомость ждущей')
    assert.equal(confirm('A', 'held', KEYS, pageOf('held')), '2|false|false|false')
  })

  it('неразобранные ведомости запоминаются названиями; разобрана позже — «устарело»', () => {
    const good = vorFile('skipped', { name: 'ВОР фасад.xlsx' })
    const bad = vorFile('skipped', { name: 'ВОР кровли.xlsx', positions: null })
    sql(`insert into osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, error)
      values ('${bad}', '${T.skipped}', 'bid:5', 'error', 'no_positions')`)
    priced('A', 'skipped')
    answered('A', 'skipped')
    const page = { docs: pageOf('skipped').docs, priced: [good], skipped: [bad] }
    assert.equal(confirm('A', 'skipped', KEYS, page), '2|false|false|false')
    const skippedOf = () => as(USER.A, `select array_to_string(skipped, ';') from public.bid_kp_state('${T.skipped}')`)
    assert.equal(skippedOf(), 'ВОР кровли')
    assert.equal(as(U.admin, `select array_to_string(skipped, ';') from public.bid_admin_kp_confirmations() where tender_id = '${T.skipped}'`), 'ВОР кровли')
    sql(`update osp_private.bid_vor_files set status = 'ok', error = null, positions = ${json(parsed([PIPE]))} where s3_document_id = '${bad}'`)
    assert.equal(state('A', 'skipped'), '2|false|true|false', 'разобрана позже')
    assert.throws(() => confirm('A', 'skipped', KEYS, page), /ВОР обновились — обновите страницу/)
    assert.equal(confirm('A', 'skipped', KEYS, pageOf('skipped')), '2|false|false|false')
    assert.equal(skippedOf(), '')
  })

  it('подтверждённое КП перечитали новой версией разбора — не устарело, повторное подтверждение проходит', () => {
    const doc = vorFile('reread', { version: 'bid:4' })
    assert.equal(full('A', 'reread'), '2|false|false|false')
    // Служба перечитала файл: версия и поля строк новые, состав позиций прежний.
    sql(`update osp_private.bid_vor_files set source_version = 'bid:5', parsed_at = now(),
      structure = ${json([{ type: 'material', name: 'Труба', factor: 1.1 }])} where s3_document_id = '${doc}'`)
    assert.equal(state('A', 'reread'), '2|false|false|false')
    assert.equal(confirm('A', 'reread'), '2|false|false|false')
  })

  it('пропущенную ведомость разобрала новая версия — «устарело» у идущего тендера, у закрытого — нет', () => {
    const bad = {}
    for (const tender of ['grownOpen', 'closedGrown']) {
      const good = vorFile(tender, { name: 'ВОР фасад.xlsx' })
      bad[tender] = vorFile(tender, { name: 'ВОР кровли.xlsx', positions: null })
      sql(`insert into osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, error)
        values ('${bad[tender]}', '${T[tender]}', 'bid:4', 'error', 'no_positions')`)
      priced('A', tender)
      answered('A', tender)
      assert.equal(confirm('A', tender, KEYS, { docs: pageOf(tender).docs, priced: [good], skipped: [bad[tender]] }), '2|false|false|false')
    }
    setStatus('closedGrown', 'Завершен')
    sql(`update osp_private.bid_vor_files set source_version = 'bid:5', status = 'ok', error = null, parsed_at = now(),
      positions = ${json(parsed([PIPE]))} where s3_document_id in ('${bad.grownOpen}', '${bad.closedGrown}')`)
    assert.equal(state('A', 'grownOpen'), '2|false|true|false')
    // У закрытого разбор появился после конца процедуры — переподтвердить там нельзя, пометки нет.
    assert.equal(state('A', 'closedGrown'), '2|false|false|false')
  })

  it('учётка с регистрации: поля строк и примечания — только у идущего тендера при доступе; набор файлов прежний', () => {
    const rows = (tender) => JSON.parse(as(USER.S, `select coalesce(json_agg(p), '[]') from public.bid_positions('${T[tender]}') p`))
    const [row, ...rest] = rows('rights')
    assert.equal(rest.length, 0)
    assert.equal(row.status, 'ok')
    assert.equal(row.positions.length, 2)
    assert.deepEqual(row.structure, [{ type: 'work', name: 'Монтаж', factor: 1.05, workType: 'Монолит', note: 'первая строка\nвторая' }])
    assert.deepEqual(row.conditions, ['ГУ 5 %', '!!!!!! Примечания из ВОР', 'первый пункт'])
    assert.deepEqual(rows('closedRights'), [], 'тендер завершён')
    assert.deepEqual(rows('rejectedRights'), [], 'заявку отклонили')
    for (const tender of RIGHTS) assert.throws(() => as(USER.C, `select * from public.bid_positions('${T[tender]}')`), /подайте заявку/, `чужая организация: ${tender}`)
    assert.throws(() => rows('foreignRights'), /подайте заявку/, 'тендер, где организации нет')

    // Миграция меняет только то, какие разборы доверенные: кому какие ведомости и файлы — как до неё. Участник со статусом
    // «Отказ» для этих функций по-прежнему участник (bid_access), и это тоже не меняется.
    const after = access()
    assert.deepEqual(after, accessBefore)
    assert.deepEqual(after['S rights'], { listed: rightsDocs.rights, file: '1', direct: '0' })
    for (const key of ['S closedRights', 'S rejectedRights']) assert.deepEqual(after[key], { listed: '', file: '0', direct: '0' }, key)
    assert.deepEqual(after['S foreignRights'], { listed: 'отказ', file: '0', direct: '0' })
    for (const tender of RIGHTS) assert.deepEqual(after[`C ${tender}`], { listed: 'отказ', file: '0', direct: '0' }, `C ${tender}`)
  })

  it('отпечатки ключей страницы сходятся с базой (кириллица, длинные наименования); ключ вместо отпечатка не принимается', async () => {
    const long = { kind: 'material', key: `кабель силовой ${'очень длинное наименование «с кавычками» и №1 '.repeat(8)}`.trim(), unit_key: 'м', name: 'Кабель', unit: 'м', volume: 1 }
    priced('B', 'partial')
    saveRates('B', 'partial', [{ ...long, price: 9 }])
    answered('B', 'partial')
    const hashes = await kpHashes([...KEYS, keyOf(long)])
    assert.deepEqual(hashes, [...KEYS, keyOf(long)].map(hashOf))
    assert.equal(as(USER.B, `${STATE} from ${call('partial', KEYS, pageOf('partial'), hashes)}`), '3|false|false|false')
    assert.throws(() => as(USER.B, `select * from ${call('partial', KEYS, pageOf('partial'), KEYS)}`), /Неверный список позиций/)
  })

  it('доступ: своя отметка — подрядчику, чужая и все — только администратору; таблицу напрямую не пишет никто', () => {
    assert.equal(full('A', 'gone'), '2|false|false|false')
    const byOrg = (uid, org) => as(uid, `${STATE} from public.bid_kp_state('${T.gone}', '${CP[org]}')`)
    assert.equal(byOrg(U.admin, 'A'), '2|false|false|false')
    assert.equal(byOrg(U.admin, 'B'), '')
    assert.throws(() => byOrg(USER.B, 'A'), /только для администратора/)
    assert.throws(() => byOrg(USER.A, 'A'), /только для администратора/)
    assert.throws(() => byOrg(U.staff, 'A'), /только для администратора/)
    assert.equal(as(U.staff, `${STATE} from public.bid_kp_state('${T.gone}')`), '')
    assert.equal(as(U.noorg, `${STATE} from public.bid_kp_state('${T.gone}')`), '')
    assert.equal(state('B', 'gone'), '')
    assert.equal(state('C', 'gone'), '')

    const list = (uid) => as(uid, `select coalesce(string_agg(counterparty_id::text, ',' order by counterparty_id), '')
      from public.bid_admin_kp_confirmations() where tender_id = '${T.gone}'`)
    assert.equal(list(U.admin), CP.A)
    for (const uid of [U.staff, USER.A, U.noorg]) assert.throws(() => list(uid), /только для администратора/)

    const own = (uid) => as(uid, `select count(*) from public.tender_bid_confirmations where tender_id = '${T.gone}'`)
    assert.equal(own(USER.A), '1')
    assert.equal(own(USER.B), '0')
    assert.equal(own(U.admin), '1')
    assert.throws(() => as(USER.B, `insert into public.tender_bid_confirmations (tender_id, counterparty_id, items)
      values ('${T.gone}', '${CP.B}', 1)`), /row-level security|permission denied/)
    assert.equal(as(USER.A, `with u as (update public.tender_bid_confirmations set reset_at = null, confirmed_at = now()
      where tender_id = '${T.gone}' returning 1) select count(*) from u`).trim(), '0')
  })

  // Два соединения: первое делает своё действие и ждёт перед COMMIT, второе приходит в это время.
  const held = (uid, text) => new Promise((resolve, reject) => {
    const child = spawn('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At',
      '-v', 'ON_ERROR_STOP=1', '-c', sqlAs(uid, `${text}; select pg_sleep(2)`)],
    { env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
    let err = ''
    child.stderr.on('data', (chunk) => { err += chunk })
    child.stdout.resume()
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.split('\n').find((l) => /ERROR/.test(l)) || `psql ${code}`))))
  })
  const pause = () => new Promise((resolve) => setTimeout(resolve, 800))

  it('гонка: цена сохраняется во время подтверждения — отметка снята', async () => {
    priced('A', 'race')
    answered('A', 'race')
    const first = held(USER.A, `select * from ${call('race')}`)
    await pause()
    saveRates('A', 'race', [{ ...PIPE, price: 111 }])
    await first
    assert.equal(state('A', 'race'), '2|true|false|false')
  })

  it('гонка: подтверждение во время удаления цены видит уже новые цены', async () => {
    priced('A', 'race')
    confirm('A', 'race')
    const first = held(USER.A, `select public.bid_rates_save('${T.race}', ${json([{ ...PIPE, price: null, note: null }])})`)
    await pause()
    assert.throws(() => confirm('A', 'race'), /Без цены 1 поз\./)
    await first
    assert.equal(state('A', 'race'), '2|true|false|false')
  })

  it('два пересекающихся сохранения цен одной организации не блокируют друг друга', async () => {
    priced('A', 'locks')
    const one = (p, price) => `public.bid_rates_save('${T.locks}', ${json([{ ...p, price }])})`
    // Первое соединение пишет две строки по очереди, второе в это время — те же строки в обратном порядке.
    const first = held(USER.A, `select ${one(PIPE, 11)}; select pg_sleep(1.5); select ${one(CRANE, 12)}`)
    await pause()
    saveRates('A', 'locks', [{ ...CRANE, price: 22 }, { ...PIPE, price: 21 }])
    await first
    assert.equal(sql(`select string_agg(price::text, ',' order by item_key) from public.tender_bid_rates
      where tender_id = '${T.locks}' and counterparty_id = '${CP.A}'`), '22.00,21.00', 'второе сохранение прошло следом за первым')
  })

  it('удаление тендера с отметкой и расценкой проходит', () => {
    assert.equal(full('A', 'empty').startsWith('2|'), true)
    sql(`delete from public.tenders where id = '${T.empty}'`)
    assert.equal(sql(`select count(*) from public.tender_bid_confirmations where tender_id = '${T.empty}'`), '0')
  })

  it('откат убирает таблицу, функции и триггеры; расценка пишется; миграция применяется снова', () => {
    sql(`insert into osp_meta.schema_migrations (name) values ('${NAME}') on conflict do nothing`)
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select coalesce(to_regclass('public.tender_bid_confirmations')::text, '') || coalesce(to_regprocedure('public.bid_kp_confirm(uuid,uuid[],uuid[],uuid[],text[])')::text, '')`), '')
    assert.equal(sql(`select count(*) from pg_proc where proname in ('bid_rates_save', 'bid_supply_take') and position('pg_advisory_xact_lock' in prosrc) > 0`), '0',
      'запись цен — прежние тела')
    assert.equal(sql(`select count(*) from pg_trigger where tgname like '%kp_reset%'`), '0')
    assert.equal(sql(`select count(*) from osp_meta.schema_migrations where name = '${NAME}'`), '0')
    saveRates('A', 'race', [{ ...PIPE, price: 222 }])
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: VERSIONS })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
  })
})
