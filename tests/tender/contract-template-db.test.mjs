// Шаблон договора подряда в тендерном пакете (миграция 20270414_contract_template, только база Яндекса) — база:
//   • строка section_templates «Шаблон договора подряда» (tenders_contract_works) и служебная функция bid_contract_template;
//   • кому функция отдаёт файл: участнику (приглашённому) и заявке в ожидании / принятой — как файлы тендерного пакета; отклонённой
//     заявке, чужой организации — нет; учётке с регистрации — только пока идёт приём; тендер на материалы и удалённый — нет;
//   • нет файла — ни строки; несколько файлов — последний; вошедший без организации, сотрудник и аноним — отказ 42501;
//   • проверка миграции (.check.sql) до и после, копия в migration/backup/checks, повтор безопасен, откат.
// Как у соседних «Яндекс-заготовок» (contractor-tender-result-db): слепок схемы прода плюс миграции-кандидаты линии Supabase, к ним —
// только то, что даёт линия Яндекса и нужно функции (колонка «с регистрации», osp_self_registered). Это не замена migrate.sh на
// проверенной копии прода (её в migration/dumps нет). Нужны Docker и psql. Маршрут — tests/osp-api/db-gateway.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270414_contract_template'
const MIGRATION = path.join(ROOT, 'migration', 'yandex', `${NAME}.sql`)
const CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const BACKUP_CHECK = path.join(ROOT, 'migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const YANDEX = (n) => path.join(ROOT, 'migration', 'yandex', n)
const skip = skipReason()

const id = (kind, n) => `00000000-0000-4000-8000-0000000c${kind}${String(n).padStart(3, '0')}`
const ORGS = ['invited', 'pending', 'accepted', 'rejected', 'stranger', 'self', 'selfNone', 'selfRejected']
const CP = Object.fromEntries(ORGS.map((k, i) => [k, id('b', i + 1)]))
const USER = Object.fromEntries(ORGS.map((k, i) => [k, id('a', i + 1)]))
const U = { admin: id('a', 100), staff: id('a', 101), noorg: id('a', 102) }
const OBJ = id('f', 1)
const T = { running: id('c', 1), done: id('c', 2), materials: id('c', 3), deleted: id('c', 4) }

describe('Шаблон договора подряда: база (слепок + кандидаты)', { skip, timeout: 900000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text) => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
    set local role authenticated;
    ${text};
    commit;`)
  // «имя|размер|ключ» или '' (ни строки).
  const got = (org, tender) => as(USER[org], `select coalesce(string_agg(file_name || '|' || coalesce(size_bytes::text, '') || '|' || s3_key, ';'), '')
    from public.bid_contract_template('${T[tender]}')`)
  const templateId = () => sql(`select id from public.section_templates where code = 'tenders_contract_works'`)
  const addFile = (n, name, size, createdAt) => sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category, size_bytes, created_at)
    values ('${id('d', n)}', 'general', '${templateId()}', 'general/tpl/${n}.docx', '${name}', 'section_template', ${size}, '${createdAt}')`)
  const request = (tender, org, status) => `insert into public.tender_bid_requests (tender_id, counterparty_id, status)
    values ('${T[tender]}', '${CP[org]}', '${status}');`
  const member = (tender, org) => `insert into public.tender_counterparties (tender_id, counterparty_id, status)
    values ('${T[tender]}', '${CP[org]}', 'request_sent');`

  before(() => {
    db = startSnapshot()
    for (const m of [...appliedAfter(), ...candidateMigrations()]) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : 'supabase/migrations/' + m) })
    }
    const selfSql = fs.readFileSync(YANDEX('20261204_contractor_self_access.sql'), 'utf8')
    const selfFn = selfSql.slice(selfSql.indexOf('CREATE OR REPLACE FUNCTION public.osp_self_registered()'))
    sql('ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS self_registered boolean NOT NULL DEFAULT false')
    sql(selfFn.slice(0, selfFn.indexOf('$$;') + 3))
    sql(`
      insert into public.roles (key, label, is_system) values ('ct_staff', 'Тест: тендерный отдел', false) on conflict (key) do nothing;
      insert into public.counterparties (id, name, inn) values
        ${ORGS.map((k, i) => `('${CP[k]}', 'ООО Шаблон ${i + 1}', '77030${String(i + 1).padStart(5, '0')}')`).join(',\n        ')};
      insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id, self_registered) values
        ${ORGS.map((k) => `('${USER[k]}', 'contractor', true, false, 'Подрядчик ${k}', '${CP[k]}', ${k.startsWith('self')})`).join(',\n        ')},
        ('${U.admin}', 'admin', true, false, 'Админов А. А.', null, false),
        ('${U.staff}', 'ct_staff', true, false, 'Инженеров И. И.', null, false),
        ('${U.noorg}', 'contractor', true, false, 'Безорг Б. Б.', null, false);
      insert into public.objects (id, name, address, status) values ('${OBJ}', 'ЖК Шаблоны', 'Москва', 'main_construction');
      insert into public.tenders (id, work_description, object_id, status, public_tender_number) values
        ('${T.running}', 'Идущий', '${OBJ}', 'Идет тендерная процедура', 99401),
        ('${T.done}', 'Завершённый', '${OBJ}', 'Завершен', 99402);
      insert into public.tenders (id, work_description, object_id, status, public_tender_number, deleted_at) values
        ('${T.deleted}', 'Удалённый', '${OBJ}', 'Идет тендерная процедура', 99404, now());
      insert into public.tenders (id, work_description, object_id, status, tender_type, parent_tender_id, public_tender_number) values
        ('${T.materials}', 'Материалы', '${OBJ}', 'Идет тендерная процедура', 'materials', '${T.running}', 99403);`)
    for (const t of Object.keys(T)) sql(member(t, 'invited'))
    sql([
      request('running', 'pending', 'pending'), request('done', 'pending', 'pending'),
      request('running', 'accepted', 'accepted'),
      request('running', 'rejected', 'rejected'),
      request('running', 'self', 'pending'), member('done', 'self'), request('materials', 'self', 'pending'),
      request('running', 'selfRejected', 'rejected'),
    ].join('\n'))

    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
  })
  after(() => db?.stop())

  it('проверка миграции: до неё — FAIL, а не ошибка; после — все OK; миграция повторяется; копия проверки совпадает', () => {
    assert.match(checkBefore, /^FAIL /m)
    assert.equal(checkBefore.split('\n').filter((l) => /^(OK|FAIL) /.test(l)).length, 5)
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 5, out)
    assert.equal(fs.readFileSync(BACKUP_CHECK, 'utf8'), fs.readFileSync(CHECK, 'utf8'))
    assert.equal(sql(`select count(*) from public.section_templates where code = 'tenders_contract_works'`), '1', 'повтор не плодит строк')
  })

  it('файл не прикреплён — ни строки; прикрепили — отдаётся последний', () => {
    assert.equal(got('invited', 'running'), '')
    addFile(1, 'Шаблон договора подряда (старый).docx', 100, '2026-12-20 10:00+03')
    addFile(2, 'Шаблон договора подряда.docx', 245, '2026-12-23 10:00+03')
    assert.equal(got('invited', 'running'), 'Шаблон договора подряда.docx|245|general/tpl/2.docx')
  })

  const FILE = 'Шаблон договора подряда.docx|245|general/tpl/2.docx'

  it('подрядчик от администратора: участник — всегда, заявка в ожидании или принята — пока идёт приём; отклонённый и чужой — нет', () => {
    assert.equal(got('invited', 'running'), FILE)
    assert.equal(got('invited', 'done'), FILE, 'участнику файлы пакета видны и после приёма')
    assert.equal(got('pending', 'running'), FILE)
    assert.equal(got('pending', 'done'), '', 'по заявке — только пока идёт приём')
    assert.equal(got('accepted', 'running'), FILE)
    assert.equal(got('rejected', 'running'), '')
    assert.equal(got('stranger', 'running'), '', 'без заявки и приглашения')
  })

  it('учётка с регистрации: как у файла ВОР — идущий тендер и заявка не отклонена; в закрытом — нет', () => {
    assert.equal(got('self', 'running'), FILE)
    assert.equal(got('self', 'done'), '', 'даже участнику закрытого тендера')
    assert.equal(got('selfNone', 'running'), '')
    assert.equal(got('selfRejected', 'running'), '')
  })

  it('тендер на материалы и удалённый — ни строки', () => {
    assert.equal(got('invited', 'materials'), '')
    assert.equal(got('self', 'materials'), '')
    assert.equal(got('invited', 'deleted'), '')
  })

  it('без организации — отказ: сотрудник, администратор, подрядчик без организации, аноним', () => {
    for (const uid of [U.staff, U.admin, U.noorg]) {
      assert.throws(() => as(uid, `select * from public.bid_contract_template('${T.running}')`), /только для подрядчика/)
    }
    assert.throws(() => psqlAt(db.port, `begin;
      set local "request.jwt.claims" = '${JSON.stringify({ role: 'anon' })}';
      set local role anon;
      select * from public.bid_contract_template('${T.running}');
      commit;`), /только для подрядчика|permission denied/)
  })

  it('откат: функции и строки шаблона нет, строк его файла нет, другие шаблоны целы; повтор безопасен и миграция накатывается снова', () => {
    const others = sql(`select count(*) from public.section_templates where code <> 'tenders_contract_works'`)
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select to_regprocedure('public.bid_contract_template(uuid)') is null`), 't')
    assert.equal(sql(`select count(*) from public.section_templates where code = 'tenders_contract_works'`), '0')
    assert.equal(sql(`select count(*) from public.s3_documents where doc_category = 'section_template'`), '0')
    assert.equal(sql(`select count(*) from public.section_templates where code <> 'tenders_contract_works'`), others)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
  })
})
