// Экран тендера подрядчика (поток B2a, миграция 20270402_contractor_tender_result, только база Яндекса) — база:
//   • bid_tender_result(p_tender, p_account): вид итога (win / second / summing / restart / closed), «победитель дешевле на N %»
//     (округление, минимум 1, null при нескольких победителях / без суммы / у победителя дороже / у сумм разного вида),
//     сумма организации — КП из файла по текущему составу ВОР, иначе расценка с сайта без цен снабжения (решение 21.12.2026);
//     отказы: чужой тендер, идущий тендер, отказ, заявка отклонена или на рассмотрении, нет КП, учётка с регистрации;
//     кто вызывает: подрядчик (p_account — отказ), администратор (только с p_account, ответы те же, что у самой учётки),
//     прочие сотрудники и вошедшие без организации — 42501;
//   • bid_can_edit (В11): отказавшаяся организация цены и анкету не записывает;
//   • проверка миграции (.check.sql), откат с возвратом прежнего тела bid_can_edit, повтор безопасен.
// Имена сотрудников в разрешении на цены снабжения (В11, шлюз) — tests/osp-api/db-sections.test.mjs.
// Как у соседних «Яндекс-заготовок» (estimate-consumers-db): слепок схемы прода плюс миграции-кандидаты линии Supabase, к ним —
// только то, что даёт линия Яндекса и нужно функциям (колонка «с регистрации», osp_self_registered, цена «supply», superseded_at).
// Это не замена migrate.sh на проверенной копии прода (её в migration/dumps нет). Нужны Docker и psql.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270402_contractor_tender_result'
const MIGRATION = path.join(ROOT, 'migration', 'yandex', `${NAME}.sql`)
const CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const YANDEX = (n) => path.join(ROOT, 'migration', 'yandex', n)
const skip = skipReason()

// Идентификаторы: последняя группа — 12 символов (метка вида + номер).
const id = (kind, n) => `00000000-0000-4000-8000-0000000e${kind}${String(n).padStart(3, '0')}`
const ORGS = ['WA', 'WB', 'WC', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'V', 'X', 'Y']
const CP = Object.fromEntries(ORGS.map((k, i) => [k, id('b', i + 1)]))
const USER = Object.fromEntries(ORGS.map((k, i) => [k, id('a', i + 1)]))
const U = { admin: id('a', 100), staff: id('a', 101), noorg: id('a', 102), blocked: id('a', 103), nobody: id('a', 199) }
const OBJ = id('f', 1)
const T = Object.fromEntries(['one', 'round', 'site', 'site2', 'multi', 'nowin', 'legacy', 'sum', 'restart', 'running', 'pause', 'prep', 'gone', 'mat', 'open']
  .map((k, i) => [k, id('c', i + 1)]))
const ITEM = { i1: id('d', 1), i2: id('d', 2), old: id('d', 3), sec: id('d', 4), r1: id('d', 5), m1: id('d', 6), l1: id('d', 7), s1: id('d', 8), st1: id('d', 9), nw1: id('d', 10) }

const q = (s) => String(s).replace(/'/g, "''")
const lit = (v) => (v === null || v === undefined ? 'null' : `'${q(v)}'`)

describe('Итог тендера подрядчику и права В11 — база Яндекса (слепок + кандидаты)', { skip, timeout: 900000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  const asAnon = (text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ role: 'anon' })}';
    set local role anon;
    ${text};
    commit;`)
  // Итог → «kind|pct|scope» или '' (пусто).
  const result = (uid, tender, account = null) => as(uid, `select coalesce(string_agg(kind || '|' || coalesce(cheaper_pct::text, '') || '|' || coalesce(scope_note, ''), ';'), '')
    from public.bid_tender_result('${tender}'${account ? `, '${account}'` : ''})`)
  const mine = (org, tender) => result(USER[org], tender)
  const asAdmin = (org, tender) => result(U.admin, tender, USER[org])

  const tender = (key, status, extra = '') => `insert into public.tenders (id, work_description, object_id, status, public_tender_number${extra ? ', ' + extra.split('|')[0] : ''})
      values ('${T[key]}', 'Тендер ${key}', '${OBJ}', '${status}', ${99000 + Object.keys(T).indexOf(key)}${extra ? ', ' + extra.split('|')[1] : ''});`
  const member = (key, org, status = 'proposal_provided') => `insert into public.tender_counterparties (tender_id, counterparty_id, status)
      values ('${T[key]}', '${CP[org]}', '${status}');`
  const request = (key, org, status) => `insert into public.tender_bid_requests (tender_id, counterparty_id, status)
      values ('${T[key]}', '${CP[org]}', '${status}');`
  const winner = (key, org, scope = null) => `insert into public.tender_winners (tender_id, counterparty_id, scope_note)
      values ('${T[key]}', '${CP[org]}', ${lit(scope)});`
  // КП из файла: [[строка ВОР, сумма]]
  const kp = (key, org, rows) => rows.map(([item, cost]) => `insert into public.tender_counterparty_proposals
      (tender_id, counterparty_id, estimate_item_id, total_cost) values ('${T[key]}', '${CP[org]}', '${ITEM[item]}', ${cost});`).join('\n')
  // Расценка на сайте: итог строки — цена × объём (объём 1).
  const rate = (key, org, name, total, source = 'manual') => `insert into public.tender_bid_rates
      (tender_id, counterparty_id, kind, item_key, unit_key, name, unit, volume, price, total, source)
      values ('${T[key]}', '${CP[org]}', 'material', '${q(name)}', 'шт', '${q(name)}', 'шт', 1, ${total}, ${total}, '${source}');`

  before(() => {
    db = startSnapshot()
    for (const m of [...appliedAfter(), ...candidateMigrations()]) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : 'supabase/migrations/' + m) })
    }
    // Что даёт линия Яндекса и нужно функциям: колонка «с регистрации» (20261203), osp_self_registered (20261204),
    // цена снабжения «supply» (20270301), отметка заменённой версии строки ВОР (20270317).
    const selfSql = fs.readFileSync(YANDEX('20261204_contractor_self_access.sql'), 'utf8')
    const selfFn = selfSql.slice(selfSql.indexOf('CREATE OR REPLACE FUNCTION public.osp_self_registered()'))
    const pricing = fs.readFileSync(YANDEX('20270301_bid_site_pricing.sql'), 'utf8')
    const supply = pricing.slice(pricing.indexOf('ALTER TABLE public.tender_bid_rates DROP CONSTRAINT IF EXISTS tender_bid_rates_source_check'))
    sql('ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS self_registered boolean NOT NULL DEFAULT false')
    sql(selfFn.slice(0, selfFn.indexOf('$$;') + 3))
    sql(supply.slice(0, supply.indexOf(';', supply.indexOf('ADD CONSTRAINT tender_bid_rates_source_check')) + 1))
    sql('ALTER TABLE public.tender_estimate_items ADD COLUMN IF NOT EXISTS superseded_at timestamptz')
    // Служебные функции портала вызывает шлюз под своей учёткой; на слепке — под ролью authenticated.
    sql(`
      insert into public.roles (key, label, is_system) values ('tr_staff', 'Тест: тендерный отдел', false) on conflict (key) do nothing;
      insert into public.role_permissions (role, section, can_view, can_edit) values ('tr_staff', 'tenders', true, true);
      insert into public.counterparties (id, name, inn) values
        ${ORGS.map((k, i) => `('${CP[k]}', 'ООО ${k}', '77020${String(i + 1).padStart(5, '0')}')`).join(',\n        ')};
      insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id, self_registered) values
        ${ORGS.map((k) => `('${USER[k]}', 'contractor', true, false, 'Подрядчик ${k}', '${CP[k]}', ${k === 'K'})`).join(',\n        ')},
        ('${U.admin}', 'admin', true, false, 'Админов А. А.', null, false),
        ('${U.staff}', 'tr_staff', true, false, 'Инженеров И. И.', null, false),
        ('${U.noorg}', 'contractor', true, false, 'Безорг Б. Б.', null, false),
        ('${U.blocked}', 'contractor', false, true, 'Заблокированный', '${CP.A}', false);
      insert into public.objects (id, name, address, status) values ('${OBJ}', 'ЖК Итоги', 'Москва', 'main_construction');`)
    sql([
      tender('one', 'Завершен'), tender('round', 'Завершен'), tender('site', 'Завершен'), tender('site2', 'Завершен'),
      tender('multi', 'Завершен'), tender('nowin', 'Завершен'), tender('sum', 'Подведение итогов'), tender('restart', 'Перезапуск'),
      tender('running', 'Идет тендерная процедура'), tender('pause', 'Приостановка тендера'), tender('prep', 'Подготовка ВОР'),
      tender('open', 'Идет тендерная процедура'),
      tender('gone', 'Завершен', 'deleted_at|now()'),
      // Победитель — только в tenders.winner_counterparty_id (строк tender_winners нет): как в отчётах и карточке тендера.
      tender('legacy', 'Завершен', `winner_counterparty_id|'${CP.WA}'`),
      `insert into public.tenders (id, work_description, object_id, status, tender_type, parent_tender_id, public_tender_number)
         values ('${T.mat}', 'Материалы', '${OBJ}', 'Завершен', 'materials', '${T.one}', 99900);`,
    ].join('\n'))
    // Строки ВОР: две текущих, одна заменённая новой версией и заголовок раздела (в сумму не входят).
    const items = (key, list) => list.map(([name, , flags = '']) => `insert into public.tender_estimate_items
      (id, tender_id, row_number, cost_name, estimate_name, is_section${flags.includes('old') ? ', superseded_at' : ''})
      values ('${ITEM[name]}', '${T[key]}', ${Object.keys(ITEM).indexOf(name) + 1}, 'Позиция ${name}', 'ВОР', ${flags.includes('sec')}${flags.includes('old') ? ', now()' : ''});`).join('\n')
    sql([
      items('one', [['i1'], ['i2'], ['old', 0, 'old'], ['sec', 0, 'sec']]),
      items('round', [['r1']]), items('multi', [['m1']]), items('legacy', [['l1']]), items('site2', [['s1']]),
      items('site', [['st1']]), items('nowin', [['nw1']]),
    ].join('\n'))

    // ── Тендер one: победитель WA (файл 900 000); участники с разными суммами и состояниями ──
    sql([
      member('one', 'WA'), winner('one', 'WA'), kp('one', 'WA', [['i1', 500000], ['i2', 400000]]),
      // A: «файл» 1 000 000 (+ заменённая версия 123 000 и заголовок раздела 77 777 — не входят) и расценка на сайте 100 000.
      member('one', 'A'), kp('one', 'A', [['i1', 600000], ['i2', 400000], ['old', 123000], ['sec', 77777]]), rate('one', 'A', 'труба', 100000),
      member('one', 'B'), kp('one', 'B', [['i1', 1000000], ['i2', 350000]]),                  // 1 350 000 → 33 %
      member('one', 'C'), kp('one', 'C', [['i1', 900500]]),                                   // чуть дороже → меньше 1 % → 1
      member('one', 'D'), kp('one', 'D', [['i1', 800000]]),                                   // дешевле победителя → процента нет
      member('one', 'E'), kp('one', 'E', [['i1', 0], ['i2', 0]]),                             // КП есть, суммы нет
      member('one', 'F', 'declined'), kp('one', 'F', [['i1', 1000000]]),                      // отказалась
      request('one', 'G', 'rejected'), rate('one', 'G', 'труба', 1000000),                    // заявка отклонена
      request('one', 'H', 'pending'), rate('one', 'H', 'труба', 1000000),                     // заявка на рассмотрении
      member('one', 'I', 'request_sent'),                                                     // участник без КП
      member('one', 'K'), request('one', 'K', 'accepted'), kp('one', 'K', [['i1', 1000000]]), // учётка с регистрации
      // L: заявка отклонена, но отдел сделал её участником — итог у неё есть
      request('one', 'L', 'rejected'), member('one', 'L'), kp('one', 'L', [['i1', 1000000]]),
      // V: заявка принята (участник появился вместе с ней)
      request('one', 'V', 'accepted'), member('one', 'V'), kp('one', 'V', [['i1', 1000000], ['i2', 1]]),
    ].join('\n'))
    // ── Округление: победитель 1 000 000, организация 8 000 000 → 87,5 % → 88 ──
    sql([member('round', 'WA'), winner('round', 'WA', 'Весь объём работ'), kp('round', 'WA', [['r1', 1000000]]),
      member('round', 'M'), kp('round', 'M', [['r1', 8000000]])].join('\n'))
    // ── Расценка на сайте: победитель WB — только сайт (700 000; цена снабжения 999 999 не входит) ──
    sql([
      member('site', 'WB'), winner('site', 'WB'), rate('site', 'WB', 'труба', 400000), rate('site', 'WB', 'кран', 300000),
      rate('site', 'WB', 'снабжение', 999999, 'supply'),
      // N: КП из файла — одни нули, на сайте 1 000 000 (+ 5 000 000 цены снабжения): «сайт» с «сайтом» → 30 %
      member('site', 'N'), kp('site', 'N', [['st1', 0]]), rate('site', 'N', 'труба', 600000), rate('site', 'N', 'кран', 400000),
      rate('site', 'N', 'снабжение', 5000000, 'supply'),
      // O: КП из файла 1 000 000 против «сайта» победителя — суммы разного вида
      member('site', 'O'), kp('site', 'O', [['st1', 1000000]]),
      // P: на сайте 600 000 — дешевле победителя
      member('site', 'P'), rate('site', 'P', 'труба', 600000),
      // R: только цены, взятые у снабжения: КП есть (не closed), суммы нет
      member('site', 'R'), rate('site', 'R', 'снабжение', 800000, 'supply'),
    ].join('\n'))
    // ── site2: победитель WC — файл 900 000; Q — только сайт 1 000 000 (разного вида → процента нет) ──
    sql([member('site2', 'WC'), winner('site2', 'WC'), kp('site2', 'WC', [['s1', 900000]]),
      member('site2', 'Q'), rate('site2', 'Q', 'труба', 1000000)].join('\n'))
    // ── Несколько победителей: оба дешевле X (процент по любому из них был бы числом) ──
    sql([member('multi', 'WA'), winner('multi', 'WA', 'Корпус 1'), kp('multi', 'WA', [['m1', 900000]]),
      member('multi', 'WB'), winner('multi', 'WB', 'Корпус 2'), kp('multi', 'WB', [['m1', 950000]]),
      member('multi', 'X'), kp('multi', 'X', [['m1', 1000000]])].join('\n'))
    // ── Победителя нет ──
    sql([member('nowin', 'X'), kp('nowin', 'X', [['nw1', 1000000]])].join('\n'))
    // ── Победитель только в tenders.winner_counterparty_id ──
    sql([member('legacy', 'WA'), kp('legacy', 'WA', [['l1', 900000]]), member('legacy', 'Y'), kp('legacy', 'Y', [['l1', 1000000]])].join('\n'))
    // ── Прочие статусы: участник A; «Подведение итогов» — ещё отказавшаяся F и заявка H ──
    sql(['sum', 'restart', 'running', 'pause', 'prep', 'gone', 'mat', 'open'].map((k) => member(k, 'A')).join('\n'))
    sql(member('sum', 'F', 'declined') + request('sum', 'H', 'pending'))

    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка миграции: до неё — FAIL, а не ошибка; после — все OK; миграция повторяется', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.equal(checkBefore.split('\n').filter((l) => /^(OK|FAIL) /.test(l)).length, 6)
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 6, out)
  })

  it('«Завершен», победитель один: «Вы на 2-м месте» и «победитель дешевле на N %» — округление до целого, минимум 1', () => {
    assert.equal(mine('A', T.one), 'second|10|', 'КП из файла 1 000 000 (расценка на сайте 100 000 не мешает; заменённая версия ВОР и заголовок — не в сумме)')
    assert.equal(mine('B', T.one), 'second|33|', '1 350 000 против 900 000 → 33,33 → 33')
    assert.equal(mine('C', T.one), 'second|1|', '0,06 % → не меньше 1')
    assert.equal(mine('V', T.one), 'second|10|', 'заявка принята и участник — как участник')
    assert.equal(mine('M', T.round), 'second|88|', '87,5 % → 88 (половина — вверх)')
  })

  it('процента нет (null): победитель дороже, у организации нет суммы; победитель — «win» без цифр', () => {
    assert.equal(mine('D', T.one), 'second||', 'победитель дороже организации')
    assert.equal(mine('E', T.one), 'second||', 'КП из файла есть, но суммы нет (одни нули)')
    assert.equal(mine('WA', T.one), 'win||', 'победитель — без процента и без доли')
  })

  it('единственному победителю часть работ не отдаётся, даже если она заполнена; при нескольких — каждому своя', () => {
    assert.equal(sql(`select scope_note from public.tender_winners where tender_id = '${T.round}'`), 'Весь объём работ', 'часть работ у единственного победителя заполнена')
    assert.equal(mine('WA', T.round), 'win||', 'один победитель — «win» без части работ')
    assert.equal(mine('WA', T.multi), 'win||Корпус 1', 'победителей двое — со своей частью')
  })

  it('несколько победителей: каждому «win» со своей частью работ; остальным — второе место без процента', () => {
    assert.equal(mine('WA', T.multi), 'win||Корпус 1')
    assert.equal(mine('WB', T.multi), 'win||Корпус 2')
    assert.equal(mine('X', T.multi), 'second||', 'победителей двое — процента нет, хотя оба дешевле')
  })

  it('победитель только в tenders.winner_counterparty_id (нет строк tender_winners) — тоже победитель', () => {
    assert.equal(sql(`select count(*) from public.tender_winners where tender_id = '${T.legacy}'`), '0', 'строк tender_winners у тендера нет')
    assert.equal(mine('WA', T.legacy), 'win||')
    assert.equal(mine('Y', T.legacy), 'second|10|')
  })

  it('сумма организации: КП из файла, иначе расценка с сайта без цен снабжения; проценты — только у сумм одного вида', () => {
    // Победитель WB — только сайт (700 000), N: файл нулевой, сайт 1 000 000 → «сайт» с «сайтом»; цены снабжения в суммы не входят
    assert.equal(mine('N', T.site), 'second|30|')
    assert.equal(mine('O', T.site), 'second||', 'организация — «файл», победитель — «сайт»: разного вида')
    assert.equal(mine('P', T.site), 'second||', 'на сайте дешевле победителя')
    assert.equal(mine('WB', T.site), 'win||')
    // Победитель — «файл» (900 000), Q — только «сайт»: разного вида
    assert.equal(mine('Q', T.site2), 'second||')
  })

  it('организация только с ценами на сайте: win / second, а не closed; только цены снабжения — тоже «есть КП»', () => {
    assert.equal(mine('WB', T.site), 'win||', 'победитель только с расценкой на сайте')
    assert.equal(mine('Q', T.site2), 'second||')
    assert.equal(mine('R', T.site), 'second||', 'цены есть (взяты у снабжения), суммы нет')
  })

  it('closed: отказалась, заявка отклонена или на рассмотрении, нет КП, победителя нет', () => {
    assert.equal(mine('F', T.one), 'closed||', 'статус участника «Отказ»')
    assert.equal(mine('G', T.one), 'closed||', 'заявка отклонена, участником не сделана')
    assert.equal(mine('H', T.one), 'closed||', 'заявка на рассмотрении')
    assert.equal(mine('I', T.one), 'closed||', 'участник без КП')
    assert.equal(mine('X', T.nowin), 'closed||', 'победитель не выбран')
    assert.equal(mine('L', T.one), 'second|10|', 'заявка отклонена, но отдел сделал её участником — итог есть')
  })

  it('«Подведение итогов» — summing; «Перезапуск» — restart; прочие статусы, удалённый и материальный тендер — пусто', () => {
    assert.equal(mine('A', T.sum), 'summing||')
    assert.equal(mine('H', T.sum), 'summing||', 'заявка на рассмотрении: строка есть, цифр нет')
    assert.equal(mine('A', T.restart), 'restart||')
    for (const k of ['running', 'pause', 'prep', 'gone', 'mat', 'open']) assert.equal(mine('A', T[k]), '', k)
    assert.equal(mine('A', id('c', 900)), '', 'такого тендера нет')
  })

  it('чужой тендер: организация без доступа (не участник, заявки нет) — пусто, в том числе у завершённого', () => {
    for (const t of [T.one, T.sum, T.restart, T.multi, T.nowin]) assert.equal(mine('J', t), '', t)
    assert.equal(mine('A', T.multi), '', 'A не участвовала')
  })

  it('учётке с регистрации — пусто, хотя организация участвует и КП есть', () => {
    assert.equal(mine('K', T.one), '')
    assert.equal(mine('K', T.sum), '')
    assert.equal(sql(`select count(*) from public.tender_counterparties where counterparty_id = '${CP.K}' and tender_id = '${T.one}'`), '1')
  })

  it('кто вызывает: подрядчик с p_account, администратор без p_account, сотрудник, вошедший без организации, гость — отказ', () => {
    assert.throws(() => result(USER.A, T.one, USER.B), /42501|только для администратора/, 'подрядчик с p_account')
    assert.throws(() => result(USER.A, T.one, USER.A), /только для администратора/, 'даже со своей учёткой')
    assert.throws(() => result(U.admin, T.one), /только для подрядчика/, 'администратор без p_account')
    assert.throws(() => result(U.staff, T.one), /только для подрядчика/, 'сотрудник не администратор')
    assert.throws(() => result(U.staff, T.one, USER.A), /только для подрядчика/, 'сотрудник с p_account')
    assert.throws(() => result(U.noorg, T.one), /только для подрядчика/, 'вошедший без организации')
    assert.throws(() => result(U.blocked, T.one), /только для подрядчика/, 'заблокированная учётка')
    assert.throws(() => asAnon(`select * from public.bid_tender_result('${T.one}')`))
  })

  it('администратор от имени учётки: те же ответы, что у самой учётки; нет учётки, без организации, с регистрации — пусто', () => {
    for (const [org, t] of [['A', T.one], ['B', T.one], ['C', T.one], ['D', T.one], ['F', T.one], ['G', T.one], ['H', T.one], ['I', T.one],
      ['J', T.one], ['K', T.one], ['WA', T.one], ['M', T.round], ['N', T.site], ['O', T.site], ['WB', T.multi], ['X', T.multi],
      ['A', T.sum], ['A', T.restart], ['A', T.running], ['L', T.one]]) {
      assert.equal(asAdmin(org, t), mine(org, t), `${org} / ${t}`)
    }
    assert.equal(result(U.admin, T.one, U.staff), '', 'учётка сотрудника — без организации')
    assert.equal(result(U.admin, T.one, U.blocked), '', 'заблокированная учётка')
    assert.equal(result(U.admin, T.one, U.nobody), '', 'такой учётки нет')
  })

  it('в ответе только вид, целый процент и доля работ: сумму победителя точнее процента не восстановить', () => {
    // B (1 350 000) и C: ответ — целые числа; A и «A плюс 10 рублей» дают один и тот же процент
    assert.equal(as(USER.B, `select pg_typeof(cheaper_pct)::text from public.bid_tender_result('${T.one}')`), 'integer')
    assert.equal(sql(`select pg_get_function_result('public.bid_tender_result(uuid,uuid)'::regprocedure)`), 'TABLE(kind text, cheaper_pct integer, scope_note text)')
    sql(`update public.tender_counterparty_proposals set total_cost = total_cost + 10
         where tender_id = '${T.one}' and counterparty_id = '${CP.A}' and estimate_item_id = '${ITEM.i1}'`)
    assert.equal(mine('A', T.one), 'second|10|', '1 000 010 — тот же процент: рубли не видны')
    sql(`update public.tender_counterparty_proposals set total_cost = total_cost - 10
         where tender_id = '${T.one}' and counterparty_id = '${CP.A}' and estimate_item_id = '${ITEM.i1}'`)
    // Победитель не видит ни чужих сумм, ни имён: scope_note — только своя доля
    assert.equal(mine('WA', T.multi), 'win||Корпус 1')
    assert.equal(mine('X', T.multi), 'second||')
  })

  it('В11: отказавшаяся организация цены и анкету не записывает; участник и заявка — могут, пока идёт приём', () => {
    sql([member('open', 'F', 'declined'), member('open', 'B', 'proposal_provided'), request('open', 'G', 'pending'), request('open', 'H', 'rejected')].join('\n'))
    const row = (name) => ({ kind: 'material', key: name, unit_key: 'шт', name, unit: 'шт', volume: 2, price: 10 })
    const save = (org, name = 'труба') => as(USER[org], `select public.bid_rates_save('${T.open}', '${JSON.stringify([row(name)])}'::jsonb)`)
    const field = sql('select id from public.bid_form_fields order by sort_order limit 1')
    const form = (org) => as(USER[org], `select public.bid_form_save('${T.open}', '${JSON.stringify({ [field]: 'ответ' })}'::jsonb)`)
    assert.throws(() => save('F'), /Расценка этого тендера закрыта/, 'отказавшаяся: цены')
    assert.throws(() => form('F'), /Расценка этого тендера закрыта/, 'отказавшаяся: анкета')
    assert.equal(save('B'), '1', 'участник пишет')
    assert.equal(save('G'), '1', 'заявка на рассмотрении — пишет')
    assert.doesNotThrow(() => form('B'))
    assert.throws(() => save('H'), /закрыта/, 'заявка отклонена — как и раньше')
    assert.equal(sql(`select public.bid_can_edit('${T.open}')`), 'f', 'сотруднику, не подрядчику — нет')
    assert.equal(as(USER.F, `select public.bid_can_edit('${T.open}')`), 'f')
    assert.equal(as(USER.B, `select public.bid_can_edit('${T.open}')`), 't')
    // Сняла отметку «Отказ» — запись снова доступна (отметку подрядчик ставит и снимает сам, пока приём идёт).
    sql(`update public.tender_counterparties set status = 'proposal_provided' where tender_id = '${T.open}' and counterparty_id = '${CP.F}'`)
    assert.equal(save('F'), '1')
    sql(`update public.tender_counterparties set status = 'declined' where tender_id = '${T.open}' and counterparty_id = '${CP.F}'`)
    assert.throws(() => save('F', 'кран'), /закрыта/)
    assert.equal(sql(`select count(*) from public.tender_bid_rates where tender_id = '${T.open}' and counterparty_id = '${CP.F}' and item_key = 'кран'`), '0')
  })

  it('откат: функции итога нет, bid_can_edit — прежнее тело и отказавшаяся снова пишет; повторное применение безопасно', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK }) // повтор отката
    assert.equal(sql(`select to_regprocedure('public.bid_tender_result(uuid,uuid)') is null`), 't')
    assert.doesNotMatch(sql(`select pg_get_functiondef('public.bid_can_edit(uuid)'::regprocedure)`), /declined/)
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m, 'после отката проверка миграции сообщает FAIL')
    const rows = JSON.stringify([{ kind: 'material', key: 'откат', unit_key: 'шт', name: 'откат', unit: 'шт', volume: 1, price: 5 }])
    assert.equal(as(USER.F, `select public.bid_rates_save('${T.open}', '${rows}'::jsonb)`), '1', 'до миграции отказавшаяся записывала')
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
    assert.throws(() => as(USER.F, `select public.bid_rates_save('${T.open}', '${rows}'::jsonb)`), /закрыта/)
    assert.equal(mine('A', T.one), 'second|10|')
  })
})
