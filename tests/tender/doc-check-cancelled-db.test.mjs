// Заявки на проверку ДП/ДС: колонка «Отмена заявки» (статус cancelled, миграция 20270421, решение пользователя 28.12.2026) —
// самая левая на доске. Первый блок — файлы: тела миграций обеих баз совпадают, перечень статусов базы — это колонки доски
// (DOC_CHECK_STATUSES) в том же порядке, откат возвращает прежние восемь. Второй — слепок схемы прода (Supabase): статус
// записывается, чужой — нет, заявки не тронуты, проверка миграции, повтор, откат отказывает, пока в колонке есть заявки.
// Нужны Docker и psql. Страница — doc-check-board.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'
import { DOC_CHECK_STATUSES, CANCELLED } from '../../src/utils/docCheckHelpers.js'

const NAME = '20270421_doc_check_cancelled'
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations')
const MIGRATION = path.join(MIGRATIONS, `${NAME}.sql`)
const YANDEX = path.join(ROOT, 'migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = path.join(ROOT, 'migration', 'yandex', `${NAME}.check.sql`)
const ROLLBACK = path.join(ROOT, 'migration', 'rollback', `${NAME}_rollback.sql`)
const PREVIOUS = path.join(MIGRATIONS, '20270407_doc_check_no_iv_visa.sql')
const BEFORE = ['no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan']

const read = (file) => fs.readFileSync(file, 'utf8')
const statusList = (text) => [...text.matchAll(/doc_check_requests_status_check\s+CHECK \(status IN \(([^)]*)\)\)/g)]
  .map((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]))

describe('«Отмена заявки» в базе: файлы', () => {
  it('тело миграции в обеих базах одно; в файле базы Яндекса нет BEGIN/COMMIT', () => {
    const body = (file) => {
      const text = read(file).replace(/\nCOMMIT;\s*$/, '').trimEnd()
      return text.slice(text.indexOf('ALTER TABLE public.doc_check_requests DROP'))
    }
    assert.equal(body(YANDEX), body(MIGRATION))
    assert.doesNotMatch(read(YANDEX), /^\s*(BEGIN|COMMIT)\s*;/m, 'транзакцию задаёт migrate.sh')
    assert.ok(fs.existsSync(YANDEX_CHECK))
  })

  it('перечень статусов базы — колонки доски в том же порядке; «Отмена заявки» первая; откат — прежние восемь', () => {
    assert.equal(CANCELLED, 'cancelled')
    assert.deepEqual(statusList(read(YANDEX)), [DOC_CHECK_STATUSES.map((s) => s.value)])
    assert.equal(DOC_CHECK_STATUSES[0].value, CANCELLED)
    assert.equal(DOC_CHECK_STATUSES[0].label, 'Отмена заявки')
    assert.deepEqual(statusList(read(ROLLBACK)), [BEFORE])
    assert.deepEqual(statusList(read(PREVIOUS)), [BEFORE], 'до миграции — восемь статусов 20270407')
  })
})

describe('«Отмена заявки» в базе: слепок', { skip: skipReason(), timeout: 600000 }, () => {
  let db
  const sql = (text) => psqlAt(db.port, text)
  const id = (n) => `00000000-0000-4000-8000-0000000de${String(n).padStart(3, '0')}`
  const STATE = `select string_agg(right(id::text, 3) || '=' || status, ' ' order by id) from public.doc_check_requests
    where id in ('${id(1)}', '${id(2)}')`
  const check = () => psqlAt(db.port, null, { file: YANDEX_CHECK })

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: path.join(MIGRATIONS, m) })
    for (const m of candidateMigrations()) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    psqlAt(db.port, null, { file: PREVIOUS })   // восемь статусов доски, как на проде до 20270421
    sql(`insert into public.doc_check_requests (id, doc_type, doc_number, status, created_by_name) values
      ('${id(1)}', 'ds', '1', 'new', 'Тест'), ('${id(2)}', 'dp', '2', 'awaiting_scan', 'Тест')`)
  })
  after(() => db?.stop())

  it('до миграции статус cancelled не записать, проверка — FAIL, а не ошибка', () => {
    assert.throws(() => sql(`update public.doc_check_requests set status = 'cancelled' where id = '${id(1)}'`),
      /doc_check_requests_status_check/)
    assert.match(check(), /^FAIL в списке статусов/m)
  })

  it('после миграции: статус записывается, чужой — нет, заявки не тронуты; проверка — OK по статусам; повтор безопасен', () => {
    psqlAt(db.port, null, { file: MIGRATION })
    assert.equal(sql(STATE), '001=new 002=awaiting_scan')
    const out = check()
    for (const line of ['в списке статусов', 'прежние восемь статусов', 'заявок со статусом вне списка нет']) {
      assert.match(out, new RegExp(`^OK ${line}`, 'm'), out)
    }
    sql(`update public.doc_check_requests set status = 'cancelled' where id = '${id(1)}'`)
    assert.throws(() => sql(`update public.doc_check_requests set status = 'bogus' where id = '${id(2)}'`),
      /doc_check_requests_status_check/)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.equal(sql(STATE), '001=cancelled 002=awaiting_scan')
  })

  it('откат отказывает, пока в колонке есть заявки; после переноса — прежние восемь статусов, повтор безопасен', () => {
    assert.throws(() => psqlAt(db.port, null, { file: ROLLBACK }), /Откат 20270421 отклонён: в колонке «Отмена заявки» заявок — 1/)
    assert.equal(sql(STATE), '001=cancelled 002=awaiting_scan', 'отказ ничего не меняет')
    sql(`update public.doc_check_requests set status = 'new' where id = '${id(1)}'`)
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.throws(() => sql(`update public.doc_check_requests set status = 'cancelled' where id = '${id(1)}'`),
      /doc_check_requests_status_check/)
    assert.match(check(), /^FAIL в списке статусов/m)
  })
})
