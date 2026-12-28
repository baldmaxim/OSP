// 20270419_doc_check_contract_party: контрагента сменили в «Заявке на проверку ДП/ДС» — документ «Реестра по договорам»,
// заведённый из неё, и его ДС меняют контрагента вслед; третьего контрагента, «Завершено» и ДС к чужому договору не трогаем —
// причина в «Истории» заявки. Слепок схемы прода и миграции-кандидаты, к ним — сама миграция линии Яндекса; нужны Docker и psql.
// Объекты и подрядчики вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270419_doc_check_contract_party'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('migration', 'yandex', `${NAME}.sql`)
const CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const id = (kind, n) => `00000000-0000-4000-8000-000000a${kind}${String(n).padStart(4, '0')}`
const O = id('b', 1)
const CP = { a: id('c', 1), b: id('c', 2), c: id('c', 3) }

describe('Контрагент документа реестра — вслед за заявкой на проверку', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  let n = 0
  const sql = (text) => psqlAt(db.port, text)
  // Заявка «Проверка ДП» → документ реестра создаёт база (20270228).
  const request = (cp = CP.a) => {
    const rid = id('d', ++n)
    sql(`insert into public.doc_check_requests (id, object_id, counterparty_id, doc_type, doc_number, status, sort_order)
      values ('${rid}', '${O}', '${cp}', 'dp', 'ТП-${n}', 'new', ${n})`)
    return { rid, doc: sql(`select id from public.contracts where doc_check_request_id = '${rid}'`) }
  }
  const setParty = (rid, cp) => sql(`update public.doc_check_requests set counterparty_id = '${cp}' where id = '${rid}'`)
  const partyOf = (doc) => sql(`select c.counterparty_id || '|' || coalesce((select string_agg(cc.counterparty_id::text, ',' order by cc.sort_order)
    from public.contract_counterparties cc where cc.contract_id = c.id), '') from public.contracts c where c.id = '${doc}'`)
  const requestParty = (rid) => sql(`select counterparty_id from public.doc_check_requests where id = '${rid}'`)
  const kept = (rid) => sql(`select coalesce(string_agg(description, ';'), '') from public.doc_check_request_audit_log
    where request_id = '${rid}' and event_type = 'registry_party_kept'`)
  // ДС к договору doc; cp — его контрагент, link — заявка, из которой он заведён.
  const amendment = (doc, cp, { link = null, status = 'in_work' } = {}) => {
    const did = id('e', ++n)
    sql(`insert into public.contracts (id, record_type, parent_contract_id, object_id, counterparty_id, contract_number, status, doc_check_request_id)
      values ('${did}', 'ds_extra', '${doc}', '${O}', '${cp}', '${n}', '${status}', ${link ? `'${link}'` : 'null'});
      insert into public.contract_counterparties (contract_id, counterparty_id, sort_order) values ('${did}', '${cp}', 0)`)
    return did
  }

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    sql(`insert into public.objects (id, name, address) values ('${O}', 'Объект Т', 'Адрес Т');
      insert into public.counterparties (id, name, inn) values ('${CP.a}', 'ООО «Ромашка»', '7700000001'),
        ('${CP.b}', 'ООО «Ромашка»', '7700000002'), ('${CP.c}', 'АО «Лютик»', null)`)
  })
  after(() => db?.stop())

  it('до миграции — FAIL, документ остаётся у прежнего; после — все OK, повтор безопасен', () => {
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m)
    const { rid, doc } = request()
    setParty(rid, CP.b)
    assert.equal(partyOf(doc), `${CP.a}|${CP.a}`)
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal((out.match(/^OK /gm) || []).length, 4, out)
  })

  it('договор и его ДС — вслед за заявкой, сторона та же одна, в «Истории» — оба ИНН; ДС с другим контрагентом — как был', () => {
    const { rid, doc } = request()
    const own = amendment(doc, CP.a)
    const foreign = amendment(doc, CP.c)
    setParty(rid, CP.b)
    assert.equal(partyOf(doc), `${CP.b}|${CP.b}`)
    assert.equal(partyOf(own), `${CP.b}|${CP.b}`)
    assert.equal(partyOf(foreign), `${CP.c}|${CP.c}`)
    const log = sql(`select description from public.contract_audit_log where contract_id = '${doc}' and field_name = 'counterparty_id'`)
    assert.match(log, /ИНН 7700000001\) → .*ИНН 7700000002\) \(сменён в заявке «.*» ID \d+\)/)
    assert.equal(kept(rid), '')
  })

  it('документ без контрагента получает его из заявки', () => {
    const { rid, doc } = request()
    sql(`update public.contracts set counterparty_id = null where id = '${doc}'; delete from public.contract_counterparties where contract_id = '${doc}'`)
    setParty(rid, CP.b)
    assert.equal(partyOf(doc), `${CP.b}|${CP.b}`)
  })

  it('в реестре поставили третьего или документ завершён — не трогаем, причина в «Истории», заявка сохранена', () => {
    const third = request()
    sql(`update public.contracts set counterparty_id = '${CP.c}' where id = '${third.doc}'`)
    setParty(third.rid, CP.b)
    assert.match(partyOf(third.doc), new RegExp(`^${CP.c}`))
    assert.match(kept(third.rid), /стоит другой контрагент — АО «Лютик»/)
    const done = request()
    sql(`update public.contracts set status = 'completed' where id = '${done.doc}'`)
    setParty(done.rid, CP.b)
    assert.equal(partyOf(done.doc), `${CP.a}|${CP.a}`)
    assert.match(kept(done.rid), /документ завершён/)
    assert.equal(requestParty(done.rid), CP.b)
  })

  it('ДС: новый контрагент — сторона договора — меняется, нет — остаётся', () => {
    const { doc } = request()
    const rid = id('d', ++n)
    sql(`insert into public.doc_check_requests (id, object_id, counterparty_id, doc_type, status, sort_order, deleted_at)
      values ('${rid}', '${O}', '${CP.a}', 'ds', 'new', ${n}, now());
      update public.doc_check_requests set deleted_at = null, status = 'in_progress' where id = '${rid}'`)
    sql(`update public.contracts set doc_check_request_id = null, deleted_at = now() where doc_check_request_id = '${rid}'`)
    const ds = amendment(doc, CP.a, { link: rid })
    setParty(rid, CP.b)
    assert.equal(partyOf(ds), `${CP.a}|${CP.a}`)
    assert.match(kept(rid), /договор этого ДС заключён с другим контрагентом/)
    sql(`update public.doc_check_requests set counterparty_id = '${CP.a}' where id = '${rid}';
      insert into public.contract_counterparties (contract_id, counterparty_id, sort_order) values ('${doc}', '${CP.c}', 1)`)
    setParty(rid, CP.c)
    assert.equal(partyOf(ds), `${CP.c}|${CP.c}`)
  })

  it('откат: контрагент документа снова сам по себе', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    const { rid, doc } = request()
    setParty(rid, CP.b)
    assert.equal(partyOf(doc), `${CP.a}|${CP.a}`)
  })
})
