// 20270406_doc_check_request_processing (журнал обработки ИИ по хешу корпуса документов заявки ДП/ДС, только база Яндекса) на слепке схемы
// прода (Docker). Слепок — Supabase-вариант, поэтому до миграции на него накатывается мини-заготовка базы Яндекса — та же, что у
// tests/db/counterparty-focus-db.test.mjs (tests/db/lib/focus-stand.mjs): закрытая схема osp_private (bypass, role_in), osp_meta, журналы
// действий 20270121 и ключи API (20261111, 20270320, 20270327 — ключи doc_review, 20270328). Заявки ДП/ДС (public.doc_check_requests) есть в
// самом слепке. Проверяем:
//   • файлы: без BEGIN/COMMIT, команд psql, CONCURRENTLY, ролей Supabase, выдач прав, записей в список шлюза и DROP … CASCADE; Supabase-варианта
//     нет, дата свободна во всех линиях; проверка совпадает с проверкой для копий и только читает каталог; откат — без CASCADE и TRUNCATE, с
//     транзакцией, блокировкой, lock_timeout и отказом; таблица шлюзу не открыта;
//   • накат: проверка до — девять FAIL (а не ошибка; и в пустой базе тоже), после — только OK при любом search_path; повтор безопасен и ничего не
//     меняет (отпечаток каталога); заявки и их триггеры, правила и журнал изменений не тронуты;
//   • проверка не пустая: испорченная таблица (снятое ограничение, ослабленное, внешний ключ без каскада, потерянный индекс, выключенный FORCE RLS,
//     лишнее правило, выдача, одноимённая таблица в public, лишний NOT NULL, потерянный комментарий) краснеет ровно по своему пункту;
//   • ограничения: формат хеша (63 и 65 знаков, верхний регистр, не-шестнадцатеричный знак), статус, согласованность дат статусам, порядок дат,
//     уникальность (заявка, хеш, ключ), два ключа — две записи, внешние ключи; запись журнала не меняет заявки;
//   • каскад: удаление заявки и удаление ключа уносят записи (в том числе без служебного пропуска — проверки целостности правила по строкам
//     не применяют); мягкое удаление ключа записи оставляет;
//   • закрытость: правила по строкам действуют и на владельца (без пропуска нет ни чтения, ни записи, ни правки, ни удаления), выдач нет ни
//     ролям Supabase, ни PUBLIC, таблицы нет в public;
//   • откат: при записях — отказ без изменений; занятая таблица — отказ по lock_timeout; на пустой таблице — удаление без CASCADE; проверка после
//     отката — только FAIL; повторный откат безопасен; повторный накат после отката проходит.
// Нужны Docker и psql. Заявки, ключи и хеши вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, psqlAt, startEmpty } from './lib/stand.mjs'
import { startFocusBaseStand } from './lib/focus-stand.mjs'

const NAME = '20270406_doc_check_request_processing'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  migration: file('migration', 'yandex', `${NAME}.sql`),
  check: file('migration', 'yandex', `${NAME}.check.sql`),
  backup: file('migration', 'backup', 'checks', `${NAME}.sql`),
  rollback: file('migration', 'rollback', `${NAME}_rollback.sql`),
}
const JOURNAL = 'osp_private.doc_check_request_processing'
const ITEMS = 9 // число пунктов проверки

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const sha = (text) => createHash('sha256').update(text).digest('hex')
let idCounter = 0
const newId = (prefix = 'dp') => {
  const p = [...prefix].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').slice(-8)
  return `${p}-0000-4000-8000-${(++idCounter + 0x100).toString(16).padStart(12, '0')}`
}
// Хеш корпуса: 64 знака нижнего регистра. Другой вход — другой хеш.
const hashOf = (text) => sha(`корпус ${text}`)
// Даты событий: по возрастанию.
const T1 = '2026-12-20T10:00:00Z'
const T2 = '2026-12-20T10:05:00Z'
const T3 = '2026-12-20T10:10:00Z'

// ── Файлы миграции, проверки и отката (Docker не нужен) ───────────────────────────────────────────────────────
describe('Журнал обработки ИИ, схема: файлы миграции, проверки и отката', () => {
  it('миграция: только Яндекс, чистый SQL, без выдач прав, ролей Supabase, записей в список шлюза и DROP … CASCADE; дата свободна во всех линиях', () => {
    const code = stripComments(read(F.migration))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m, 'команды psql')
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i, 'роли Supabase')
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/i, 'роли Supabase')
    assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b/, 'выдач нет: таблица закрыта')
    assert.doesNotMatch(read(F.migration), /^--\s*osp:allow\b/m, 'запись в список шлюза')
    assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b/i)
    assert.doesNotMatch(code, /\bTRUNCATE\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+\S+\s+SET\b/i, 'данные не меняются')
    // Миграция касается только своей таблицы: каждый ALTER TABLE, CREATE INDEX, CREATE POLICY, DROP POLICY и COMMENT — про журнал.
    for (const m of code.matchAll(/\b(ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+\S+\s+ON|CREATE\s+POLICY\s+\S+\s+ON|DROP\s+POLICY(?:\s+IF\s+EXISTS)?\s+\S+\s+ON|COMMENT\s+ON\s+(?:TABLE|COLUMN))\s+(\S+)/gi)) {
      assert.match(m[2].replace(/[;(,]+$/, ''), /^osp_private\.doc_check_request_processing(?:\.\w+)?$/, `чужой объект: ${m[0]}`)
    }
    assert.doesNotMatch(code, /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|TRIGGER|VIEW|SCHEMA)\b/i, 'ни функций, ни триггеров, ни представлений')
    assert.equal(fs.existsSync(file('supabase', 'migrations', `${NAME}.sql`)), false, 'Supabase-варианта нет (только Яндекс)')
    const same = [file('migration', 'yandex'), file('supabase', 'migrations'), file('migration', 'rollback'), file('migration', 'backup', 'checks')]
      .flatMap((dir) => fs.readdirSync(dir)).filter((f) => f.startsWith(NAME.slice(0, 8)))
    assert.deepEqual(same.sort(), [`${NAME}.check.sql`, `${NAME}.sql`, `${NAME}.sql`, `${NAME}_rollback.sql`].sort(), 'дата свободна во всех линиях')
  })

  it('миграция: таблица закрыта — ENABLE и FORCE ROW LEVEL SECURITY, единственная политика osp_internal на служебный пропуск; ограничения заданы в самой таблице', () => {
    const code = stripComments(read(F.migration))
    assert.match(code, /CREATE TABLE IF NOT EXISTS osp_private\.doc_check_request_processing\b/)
    assert.match(code, /ALTER TABLE osp_private\.doc_check_request_processing ENABLE ROW LEVEL SECURITY;/)
    assert.match(code, /ALTER TABLE osp_private\.doc_check_request_processing FORCE ROW LEVEL SECURITY;/)
    assert.equal((code.match(/\bCREATE POLICY\b/g) || []).length, 1)
    assert.match(code, /DROP POLICY IF EXISTS osp_internal ON osp_private\.doc_check_request_processing;/)
    assert.match(code, /CREATE POLICY osp_internal ON osp_private\.doc_check_request_processing FOR ALL TO PUBLIC\s+USING \(\(SELECT osp_private\.bypass\(\)\)\) WITH CHECK \(\(SELECT osp_private\.bypass\(\)\)\);/)
    // Повтор безопасен: ограничения живут внутри CREATE TABLE IF NOT EXISTS, отдельных ADD CONSTRAINT нет.
    assert.doesNotMatch(code, /ADD\s+CONSTRAINT/i)
    assert.equal((code.match(/CREATE INDEX IF NOT EXISTS/g) || []).length, 2)
    assert.doesNotMatch(code, /CREATE\s+(UNIQUE\s+)?INDEX(?!\s+IF\s+NOT\s+EXISTS)/i)
    // По-русски: комментарий таблицы и каждого из десяти столбцов.
    assert.equal((code.match(/COMMENT ON TABLE\b/g) || []).length, 1)
    assert.equal((code.match(/COMMENT ON COLUMN\b/g) || []).length, 10)
    for (const m of code.matchAll(/COMMENT ON (?:TABLE|COLUMN) \S+ IS\s+'((?:[^']|'')*)'/g)) assert.match(m[1], /[А-Яа-яЁё]/, m[0])
  })

  it('проверка совпадает с проверкой для копий и только читает каталог; откат — с транзакцией, блокировкой, lock_timeout и отказом, без CASCADE и TRUNCATE', () => {
    assert.equal(read(F.check), read(F.backup))
    const check = stripComments(read(F.backup)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(check, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|lock|set)\b/)
    assert.match(check, /^\s*with\b/)
    const rb = stripComments(read(F.rollback))
    assert.doesNotMatch(rb, /\bCASCADE\b|\bTRUNCATE\b/i)
    assert.match(rb, /^BEGIN;/m)
    assert.match(rb, /^COMMIT;/m)
    assert.match(rb, /SET LOCAL lock_timeout = '\d+s';/)
    assert.match(rb, /SET LOCAL application_name = 'osp:internal';/)
    // Порядок блокировок: родительские таблицы внешних ключей, затем журнал — так же, как их взял бы DROP TABLE, без взаимной блокировки с PUT.
    assert.match(rb, /LOCK TABLE public\.doc_check_requests, osp_private\.api_keys, osp_private\.doc_check_request_processing IN ACCESS EXCLUSIVE MODE/)
    assert.match(rb, /osp_private\.bypass\(\)/)
    assert.match(rb, /RAISE EXCEPTION 'Откат запрещён: в osp_private\.doc_check_request_processing есть записи/)
    assert.match(rb, /DROP TABLE IF EXISTS osp_private\.doc_check_request_processing;/)
    assert.doesNotMatch(rb, /\b(DELETE|INSERT|UPDATE)\b/, 'откат данные не трогает и не переписывает')
    assert.doesNotMatch(rb, /\bDROP\s+(?!TABLE IF EXISTS osp_private\.doc_check_request_processing;)/i, 'откат удаляет только журнал')
    // Запись в osp_meta.schema_migrations откат не трогает; в шапке сказано, как её убрать.
    assert.doesNotMatch(rb, /schema_migrations/)
    assert.match(read(F.rollback), /osp_meta\.schema_migrations/)
    assert.match(read(F.rollback), /delete from osp_meta\.schema_migrations where name = '20270406_doc_check_request_processing'/)
  })

  it('журнал шлюзу не открыт: нет ни в списке таблиц, ни в карте разделов, ни в списках подрядчика', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json', 'db-protected-columns.json']) {
      if (!fs.existsSync(path.join(dir, name))) continue
      assert.doesNotMatch(read(path.join(dir, name)), /doc_check_request_processing/, name)
    }
  })
})

// ── База ────────────────────────────────────────────────────────────────────────────────────────────
describe('Журнал обработки ИИ, схема: миграция 20270406 на слепке схемы прода', { skip: skipReason(), timeout: 3600000 }, () => {
  let db
  let tmp
  const S = {}
  const env = () => ({ ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' })
  const psqlArgs = () => ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1']
  const TAGS = /^(BEGIN|COMMIT|ROLLBACK|SET|DO|INSERT \d+ \d+|UPDATE \d+|DELETE \d+|SELECT \d+|(ALTER|CREATE|DROP) [A-Z ]+|COMMENT|GRANT|REVOKE|RESET|LOCK TABLE)$/
  const run = (script) => {
    const res = spawnSync('psql', [...psqlArgs(), '-f', '-'], {
      input: `\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${script}\n`, encoding: 'utf8', env: env(), maxBuffer: 512 * 1024 * 1024 })
    return { ok: res.status === 0, out: res.stdout.split('\n').filter((l) => l !== '' && !TAGS.test(l)), err: res.stderr || '' }
  }
  const must = (script) => {
    const r = run(script)
    assert.ok(r.ok, r.err.split('\n').find((l) => /ERROR/.test(l)) || r.err)
    return r.out
  }
  const errOf = (r) => {
    assert.equal(r.ok, false, `ожидалась ошибка, получено: ${r.out.join(' | ').slice(0, 300)}`)
    const m = r.err.match(/ERROR:\s+(?:([0-9A-Z]{5}):\s+)?(.*)/)
    return { code: m?.[1] || null, message: (m?.[2] || r.err).trim() }
  }
  const txn = (app, text, role = null) => `BEGIN;\nSET LOCAL application_name = '${app}';\n${role ? `SET LOCAL ROLE ${role};\n` : ''}${text.trim().replace(/;?$/, ';')}\nCOMMIT;`
  const internal = (text) => must(txn('osp:internal', text)).join('\n')
  const sql = (text) => must(text).join('\n')
  const failsWith = (text, re, { app = 'osp:internal', role = null } = {}) => {
    const e = errOf(run(txn(app, text, role)))
    assert.match(`${e.code} ${e.message}`, re)
    return e
  }
  const fileOut = (p) => psqlAt(db.port, null, { file: p })
  const lines = (out) => out.split('\n').filter(Boolean)
  const oks = (out) => lines(out).filter((l) => l.startsWith('OK ')).length
  const fails = (out) => lines(out).filter((l) => l.startsWith('FAIL '))
  const exists = () => sql(`select to_regclass('${JOURNAL}') is not null`) === 't'
  const count = (where = 'true') => Number(internal(`select count(*) from ${JOURNAL} where ${where}`))

  // Синтетика.
  const seed = {
    request({ docType = 'dp' } = {}) {
      const id = newId('req')
      internal(`INSERT INTO public.doc_check_requests (id, doc_type) VALUES (${lit(id)}, ${lit(docType)})`)
      return id
    },
    key({ scopes = ['doc_review'], name = 'Ключ журнала' } = {}) {
      const id = newId('key')
      internal(`INSERT INTO osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source)
        VALUES (${lit(id)}, ${lit(name)}, 'osp_test', ${lit(sha(id))}, ARRAY[${scopes.map(lit).join(', ')}]::text[], 'portal')`)
      return id
    },
  }
  const insert = ({ request, key, hash, status = 'exported', exported = null, started = null, finished = null }) =>
    `INSERT INTO ${JOURNAL} (request_id, corpus_hash, api_key_id, status, exported_at, started_at, finished_at)
     VALUES (${lit(request)}, ${lit(hash)}, ${lit(key)}, ${lit(status)}, ${lit(exported)}, ${lit(started)}, ${lit(finished)})`

  // Отпечаток таблицы журнала в каталоге: столбцы (тип, обязательность, значение по умолчанию, комментарий), ограничения, индексы, правило,
  // права, признаки правил по строкам, владелец, комментарий таблицы, триггеры.
  const shape = () => sql(`select concat_ws(E'\\n',
    (select string_agg(concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), col_description(a.attrelid, a.attnum), a.attacl), E'\\n' order by a.attnum)
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = '${JOURNAL}'::regclass and a.attnum > 0 and not a.attisdropped),
    (select string_agg(concat_ws(' ', conname, contype, convalidated, pg_get_constraintdef(oid)), E'\\n' order by conname) from pg_constraint where conrelid = '${JOURNAL}'::regclass),
    (select string_agg(indexdef, E'\\n' order by indexname) from pg_indexes where schemaname = 'osp_private' and tablename = 'doc_check_request_processing'),
    (select string_agg(concat_ws(' ', polname, polcmd, polroles, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)), E'\\n' order by polname) from pg_policy where polrelid = '${JOURNAL}'::regclass),
    (select concat_ws(' ', relacl, relrowsecurity, relforcerowsecurity, relowner::regrole, relkind, obj_description(oid, 'pg_class')) from pg_class where oid = '${JOURNAL}'::regclass),
    (select string_agg(pg_get_triggerdef(oid), E'\\n') from pg_trigger where tgrelid = '${JOURNAL}'::regclass and not tgisinternal))`)
  // Заявки: определение таблицы (столбцы, ограничения, индексы, триггеры, правила, права) и все строки — до и после журнала не меняются.
  const requestsDef = () => sql(`select concat_ws(E'\\n',
    (select string_agg(concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)), E'\\n' order by a.attnum)
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.doc_check_requests'::regclass and a.attnum > 0 and not a.attisdropped),
    (select string_agg(concat_ws(' ', conname, pg_get_constraintdef(oid)), E'\\n' order by conname) from pg_constraint where conrelid = 'public.doc_check_requests'::regclass),
    (select string_agg(indexdef, E'\\n' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'doc_check_requests'),
    (select string_agg(pg_get_triggerdef(oid), E'\\n' order by tgname) from pg_trigger where tgrelid = 'public.doc_check_requests'::regclass and not tgisinternal),
    (select string_agg(concat_ws(' ', polname, polcmd, polroles, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)), E'\\n' order by polname) from pg_policy where polrelid = 'public.doc_check_requests'::regclass),
    (select concat_ws(' ', relacl, relrowsecurity, relforcerowsecurity) from pg_class where oid = 'public.doc_check_requests'::regclass))`)
  const requestsRows = () => internal(`select count(*) || ' ' || coalesce(md5(string_agg(r::text, '|' order by r.id)), '') from public.doc_check_requests r`)
  const requestsAudit = () => internal(`select count(*) from osp_private.data_audit_log where table_name = 'doc_check_requests'`)

  before(() => {
    ;({ db, tmp } = startFocusBaseStand())
    S.requestsDef = requestsDef()
    S.checksBefore = [F.check, F.backup].map((p) => fileOut(p))
    S.requestsRowsBefore = requestsRows()
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверка до миграции — строки OK/FAIL, все пункты FAIL (а не ошибка базы); в пустой базе без схем и заявок — то же', () => {
    assert.equal(exists(), false)
    for (const out of S.checksBefore) {
      assert.ok(lines(out).every((l) => /^(OK|FAIL) /.test(l)), out)
      assert.equal(lines(out).length, ITEMS, out)
      assert.equal(fails(out).length, ITEMS, `до миграции каждый пункт — FAIL: ${out}`)
    }
    // Пустая база: ни osp_private, ни заявок, ни ключей.
    const empty = startEmpty()
    try {
      for (const p of [F.check, F.backup]) {
        const out = psqlAt(empty.port, null, { file: p })
        assert.ok(lines(out).every((l) => /^(OK|FAIL) /.test(l)), out)
        assert.equal(fails(out).length, ITEMS, out)
      }
    } finally {
      empty.stop()
    }
  })

  it('накат: проверки — только OK при любом search_path; повтор безопасен и ничего не меняет; заявки, их триггеры и журнал изменений не тронуты; данных нет', () => {
    psqlAt(db.port, null, { file: F.migration })
    for (const searchPath of ['public', '"$user", public', 'osp_private, public', 'pg_catalog']) {
      const out = must(`SET search_path = ${searchPath};\nSET application_name = 'osp:internal';\n${read(F.check)}`).join('\n')
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(oks(out), ITEMS, out)
    }
    assert.doesNotMatch(fileOut(F.backup), /^FAIL/m)
    assert.equal(oks(fileOut(F.backup)), ITEMS)
    const once = shape()
    psqlAt(db.port, null, { file: F.migration })
    assert.equal(shape(), once, 'повторный накат не изменил определение таблицы')
    assert.equal(oks(fileOut(F.check)), ITEMS)
    assert.equal(count(), 0, 'миграция данных не создаёт')
    // Заявки: определение и строки прежние; на журнале нет триггеров (updated_at пишет osp-api сам).
    assert.equal(requestsDef(), S.requestsDef)
    assert.equal(requestsRows(), S.requestsRowsBefore)
    assert.equal(sql(`select count(*) from pg_trigger where tgrelid = '${JOURNAL}'::regclass and not tgisinternal`), '0')
    // Одна таблица и два индекса сверх ключей; ничего лишнего в закрытой схеме не появилось.
    assert.equal(sql(`select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.relnamespace = 'osp_private'::regnamespace and c.relname like 'doc\\_check\\_request\\_processing%'`),
      'doc_check_request_processing,doc_check_request_processing_key_idx,doc_check_request_processing_pkey,doc_check_request_processing_uniq,doc_check_request_processing_updated_idx')
  })

  it('проверка не пустая: испорченная таблица краснеет ровно по своему пункту (порча применяется и откатывается в одной транзакции)', () => {
    const broken = (mutation) => {
      const out = must(`BEGIN;\n${mutation};\n${read(F.check)}\nROLLBACK;`).filter((l) => /^(OK|FAIL) /.test(l))
      assert.equal(out.length, ITEMS, out.join(' | '))
      return out.flatMap((l, i) => (l.startsWith('FAIL ') ? [i + 1] : []))
    }
    const T = JOURNAL
    const cases = [
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_state_check`, [3]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_state_check, ADD CONSTRAINT doc_check_request_processing_state_check CHECK (status IS NOT NULL)`, [3]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_order_check`, [3]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_hash_check, ADD CONSTRAINT doc_check_request_processing_hash_check CHECK (corpus_hash ~ '^[0-9a-fA-F]{64}$')`, [3]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_status_check, ADD CONSTRAINT doc_check_request_processing_status_check CHECK (status IN ('exported', 'processing', 'done'))`, [3]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_uniq`, [2, 5]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_request_id_fkey,
        ADD CONSTRAINT doc_check_request_processing_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.doc_check_requests(id)`, [4]],
      [`ALTER TABLE ${T} DROP CONSTRAINT doc_check_request_processing_api_key_id_fkey,
        ADD CONSTRAINT doc_check_request_processing_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES osp_private.api_keys(id) ON DELETE SET NULL`, [4]],
      [`DROP INDEX osp_private.doc_check_request_processing_updated_idx`, [5]],
      [`DROP INDEX osp_private.doc_check_request_processing_key_idx`, [5]],
      [`ALTER TABLE ${T} NO FORCE ROW LEVEL SECURITY`, [6]],
      [`ALTER TABLE ${T} DISABLE ROW LEVEL SECURITY`, [6]],
      [`CREATE POLICY osp_extra ON ${T} FOR SELECT TO PUBLIC USING (true)`, [6]],
      [`DROP POLICY osp_internal ON ${T}`, [6]],
      [`DROP POLICY osp_internal ON ${T}; CREATE POLICY osp_internal ON ${T} FOR ALL TO PUBLIC USING (true) WITH CHECK (true)`, [6]],
      [`GRANT SELECT ON ${T} TO authenticated`, [7]],
      [`GRANT INSERT ON ${T} TO anon`, [7]],
      [`GRANT SELECT ON ${T} TO service_role`, [7]],
      [`GRANT SELECT ON ${T} TO PUBLIC`, [7]],
      [`GRANT SELECT (status) ON ${T} TO authenticated`, [7]],
      [`GRANT USAGE ON SCHEMA osp_private TO PUBLIC`, [7]],
      [`CREATE TABLE public.doc_check_request_processing (id uuid)`, [8]],
      [`ALTER TABLE ${T} ALTER COLUMN started_at SET NOT NULL`, [1]],
      [`ALTER TABLE ${T} ALTER COLUMN status DROP NOT NULL`, [1]],
      [`ALTER TABLE ${T} ALTER COLUMN created_at DROP DEFAULT`, [1]],
      [`ALTER TABLE ${T} ALTER COLUMN finished_at SET DEFAULT now()`, [1]],
      [`ALTER TABLE ${T} DROP COLUMN finished_at`, [1, 3, 9]],
      [`COMMENT ON COLUMN ${T}.status IS NULL`, [9]],
      [`COMMENT ON TABLE ${T} IS NULL`, [9]],
    ]
    assert.deepEqual(broken('SELECT 1'), [], 'без порчи — все OK')
    for (const [mutation, expected] of cases) assert.deepEqual(broken(mutation), expected, mutation)
    assert.equal(oks(fileOut(F.check)), ITEMS, 'порча откатилась')
  })

  it('ограничения: формат хеша, статус, согласованность дат статусам, порядок дат; допустимые состояния проходят', () => {
    const request = seed.request()
    const key = seed.key()
    let n = 0
    const base = (over) => ({ request, key, hash: hashOf(`огр-${++n}`), ...over })
    const ok = (over) => internal(insert(base(over)))
    const bad = (over, constraint, code = '23514') => failsWith(insert(base(over)), new RegExp(`${code}.*${constraint}`))
    // Формат хеша: ровно 64 знака 0-9a-f.
    const good = hashOf('формат')
    bad({ hash: good.slice(1), exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: `${good}0`, exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: good.toUpperCase(), exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: `${good.slice(1)}g`, exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: ` ${good.slice(1)}`, exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: '', exported: T1 }, 'doc_check_request_processing_hash_check')
    bad({ hash: null, exported: T1 }, 'corpus_hash', '23502')
    assert.equal(count(`request_id = ${lit(request)}`), 0, 'отклонённые записи ничего не оставили')
    ok({ hash: good, exported: T1 })
    // Статус: один из четырёх.
    for (const status of ['queued', 'DONE', 'Exported', ' done', 'finished', '']) bad({ status, exported: T1, finished: T2 }, 'doc_check_request_processing_status_check')
    bad({ status: null, exported: T1 }, 'status', '23502')
    // Согласованность дат статусу.
    bad({ status: 'exported' }, 'doc_check_request_processing_state_check')
    bad({ status: 'exported', exported: T1, started: T2 }, 'doc_check_request_processing_state_check')
    bad({ status: 'exported', exported: T1, finished: T2 }, 'doc_check_request_processing_state_check')
    bad({ status: 'exported', started: T2, finished: T3 }, 'doc_check_request_processing_state_check')
    bad({ status: 'processing', exported: T1 }, 'doc_check_request_processing_state_check')
    bad({ status: 'processing' }, 'doc_check_request_processing_state_check')
    bad({ status: 'processing', exported: T1, started: T2, finished: T3 }, 'doc_check_request_processing_state_check')
    bad({ status: 'processing', started: T2, finished: T3 }, 'doc_check_request_processing_state_check')
    bad({ status: 'done', exported: T1, started: T2 }, 'doc_check_request_processing_state_check')
    bad({ status: 'done' }, 'doc_check_request_processing_state_check')
    bad({ status: 'failed', exported: T1, started: T2 }, 'doc_check_request_processing_state_check')
    bad({ status: 'failed' }, 'doc_check_request_processing_state_check')
    // Порядок дат: выгружено ≤ начато ≤ закончено (где обе даты есть).
    bad({ status: 'processing', exported: T2, started: T1 }, 'doc_check_request_processing_order_check')
    bad({ status: 'done', started: T2, finished: T1 }, 'doc_check_request_processing_order_check')
    bad({ status: 'done', exported: T2, finished: T1 }, 'doc_check_request_processing_order_check')
    bad({ status: 'failed', exported: T1, started: T3, finished: T2 }, 'doc_check_request_processing_order_check')
    bad({ status: 'done', exported: T3, started: T1, finished: T2 }, 'doc_check_request_processing_order_check')
    bad({ status: 'done', exported: T1, started: T3, finished: T2 }, 'doc_check_request_processing_order_check')
    // Допустимые состояния — в том числе запись, созданная сразу «в работе», «обработано» или «ошибка» (первое событие не обязано быть
    // «выгружено»), одинаковые даты и повторная обработка (после «обработано» снова «в работе» с прежней выгрузкой и без конца).
    const before = count()
    ok({ status: 'exported', exported: T1 })
    ok({ status: 'processing', exported: T1, started: T2 })
    ok({ status: 'processing', started: T2 })
    ok({ status: 'done', exported: T1, started: T2, finished: T3 })
    ok({ status: 'failed', exported: T1, started: T2, finished: T3 })
    ok({ status: 'done', finished: T3 })
    ok({ status: 'failed', started: T2, finished: T3 })
    ok({ status: 'done', exported: T1, finished: T3 })
    ok({ status: 'done', exported: T1, started: T1, finished: T1 })
    assert.equal(count() - before, 9)
    // Время сервера и идентификатор — по умолчанию; даты событий по умолчанию пусты.
    assert.equal(internal(`select id is not null and created_at = updated_at and started_at is null and finished_at is null
      from ${JOURNAL} where request_id = ${lit(request)} and corpus_hash = ${lit(good)}`), 't')
    // Правка, возвращающая запись в допустимое состояние, проходит; нарушающая — нет, и запись не меняется.
    const target = hashOf('правка')
    ok({ hash: target, status: 'done', exported: T1, started: T2, finished: T3 })
    internal(`UPDATE ${JOURNAL} SET status = 'processing', started_at = ${lit(T3)}, finished_at = NULL WHERE request_id = ${lit(request)} AND corpus_hash = ${lit(target)}`)
    failsWith(`UPDATE ${JOURNAL} SET status = 'done' WHERE request_id = ${lit(request)} AND corpus_hash = ${lit(target)}`, /23514.*doc_check_request_processing_state_check/)
    failsWith(`UPDATE ${JOURNAL} SET finished_at = ${lit(T1)}, status = 'failed' WHERE request_id = ${lit(request)} AND corpus_hash = ${lit(target)}`, /23514.*doc_check_request_processing_order_check/)
    assert.equal(internal(`select status from ${JOURNAL} where request_id = ${lit(request)} and corpus_hash = ${lit(target)}`), 'processing')
  })

  it('уникальность (заявка, хеш, ключ): повтор отклоняется; другой хеш, другая заявка — свободны; два ключа — две записи; внешние ключи', () => {
    const request = seed.request()
    const other = seed.request({ docType: 'ds' })
    const key1 = seed.key({ name: 'Ключ А' })
    const key2 = seed.key({ name: 'Ключ Б' })
    const hash = hashOf('уник')
    const exported = (over) => insert({ request, key: key1, hash, status: 'exported', exported: T1, ...over })
    internal(exported({}))
    failsWith(exported({}), /23505.*doc_check_request_processing_uniq/)
    failsWith(exported({ status: 'done', exported: null, finished: T2 }), /23505.*doc_check_request_processing_uniq/)
    // Хеш, заявка и ключ — части ключа уникальности.
    internal(exported({ hash: hashOf('уник-2') }))
    internal(exported({ request: other }))
    assert.equal(count(`corpus_hash = ${lit(hash)}`), 2)
    // Два ключа — две записи одного корпуса.
    internal(exported({ key: key2 }))
    assert.equal(count(`request_id = ${lit(request)} AND corpus_hash = ${lit(hash)}`), 2)
    assert.equal(internal(`select count(distinct api_key_id) from ${JOURNAL} where request_id = ${lit(request)} and corpus_hash = ${lit(hash)}`), '2')
    // Внешние ключи: заявка и ключ API должны существовать.
    failsWith(exported({ request: newId('нет') }), /23503.*doc_check_request_processing_request_id_fkey/)
    failsWith(exported({ key: newId('нет') }), /23503.*doc_check_request_processing_api_key_id_fkey/)
    failsWith(exported({ request: null }), /23502.*request_id/)
    failsWith(exported({ key: null }), /23502.*api_key_id/)
    // Запись журнала не меняет заявки и их журнал изменений.
    const rows = requestsRows()
    const audit = requestsAudit()
    internal(exported({ hash: hashOf('уник-3') }))
    internal(`UPDATE ${JOURNAL} SET status = 'processing', started_at = ${lit(T2)}, updated_at = now() WHERE request_id = ${lit(request)} AND corpus_hash = ${lit(hashOf('уник-3'))}`)
    internal(`DELETE FROM ${JOURNAL} WHERE request_id = ${lit(request)} AND corpus_hash = ${lit(hashOf('уник-3'))}`)
    assert.equal(requestsRows(), rows, 'строки заявок (в том числе updated_at) прежние')
    assert.equal(requestsAudit(), audit, 'журнал изменений заявок не пополнился')
    assert.equal(requestsDef(), S.requestsDef)
  })

  it('каскад: удаление заявки и удаление ключа уносят их записи, чужие остаются; мягкое удаление ключа записи оставляет', () => {
    const r1 = seed.request()
    const r2 = seed.request()
    const k1 = seed.key({ name: 'Ключ каскада 1' })
    const k2 = seed.key({ name: 'Ключ каскада 2' })
    let n = 0
    const put = (request, key) => internal(insert({ request, key, hash: hashOf(`каскад-${++n}`), status: 'exported', exported: T1 }))
    put(r1, k1); put(r1, k1); put(r1, k2); put(r2, k1); put(r2, k2)
    assert.equal(count(`request_id IN (${lit(r1)}, ${lit(r2)})`), 5)
    // Заявка: записи обоих ключей уходят, записи другой заявки остаются.
    internal(`DELETE FROM public.doc_check_requests WHERE id = ${lit(r1)}`)
    assert.equal(count(`request_id = ${lit(r1)}`), 0)
    assert.equal(count(`request_id = ${lit(r2)}`), 2)
    // Мягкое удаление ключа (как делает портал) записи оставляет: название ключа в ответах прежнее.
    internal(`UPDATE osp_private.api_keys SET deleted_at = now(), revoked_at = now() WHERE id = ${lit(k1)}`)
    assert.equal(count(`api_key_id = ${lit(k1)}`), 1)
    // Ключ удалён физически: записи уходят, записи другого ключа остаются.
    internal(`DELETE FROM osp_private.api_keys WHERE id = ${lit(k1)}`)
    assert.equal(count(`api_key_id = ${lit(k1)}`), 0)
    assert.equal(count(`request_id = ${lit(r2)}`), 1)
    assert.equal(count(`api_key_id = ${lit(k2)}`), 1)
    // Заявка удаляется и обычной правкой через портал (без служебного пропуска): целостность правила по строкам не применяет.
    internal(`DELETE FROM public.doc_check_requests WHERE id = ${lit(r2)}`)
    assert.equal(count(`request_id = ${lit(r2)}`), 0)
    const r3 = seed.request()
    const k3 = seed.key({ name: 'Ключ каскада 3' })
    put(r3, k3)
    must(txn('osp-api', `DELETE FROM public.doc_check_requests WHERE id = ${lit(r3)}`))
    assert.equal(count(`request_id = ${lit(r3)}`), 0, 'каскад от заявки без пропуска')
    const r4 = seed.request()
    put(r4, k3)
    must(txn('osp-api', `DELETE FROM osp_private.api_keys WHERE id = ${lit(k3)}`))
    assert.equal(count(`api_key_id = ${lit(k3)}`), 0, 'каскад от ключа без пропуска')
  })

  it('журнал закрыт: правила по строкам действуют и на владельца, без служебного пропуска нет ни чтения, ни записи, правки и удаления; выдач нет; в public таблицы нет', () => {
    const request = seed.request()
    const key = seed.key({ name: 'Ключ закрытости' })
    internal(insert({ request, key, hash: hashOf('закрыто-1'), status: 'exported', exported: T1 }))
    internal(insert({ request, key, hash: hashOf('закрыто-2'), status: 'done', finished: T2 }))
    sql(`CREATE ROLE dcp_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE dcp_probe NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, osp_private, auth TO dcp_owner, dcp_probe;
      ALTER TABLE ${JOURNAL} OWNER TO dcp_owner`)
    try {
      const total = internal(`select count(*) from ${JOURNAL}`)
      assert.ok(Number(total) >= 2)
      const countAs = (app, role) => must(txn(app, `select count(*) from ${JOURNAL}`, role)).join('')
      assert.equal(countAs('osp-api', 'dcp_owner'), '0', 'владелец без пропуска не видит ни строки')
      assert.equal(countAs('osp:internal', 'dcp_owner'), total, 'со служебным пропуском строки видны')
      failsWith(insert({ request, key, hash: hashOf('закрыто-3'), status: 'exported', exported: T1 }), /42501.*row-level security/, { app: 'osp-api', role: 'dcp_owner' })
      // Правка и удаление без пропуска не задевают ни одной строки (правило скрывает их, ошибки нет).
      assert.equal(must(txn('osp-api', `WITH u AS (UPDATE ${JOURNAL} SET updated_at = now() RETURNING 1) SELECT count(*) FROM u`, 'dcp_owner')).join(''), '0')
      assert.equal(must(txn('osp-api', `WITH d AS (DELETE FROM ${JOURNAL} RETURNING 1) SELECT count(*) FROM d`, 'dcp_owner')).join(''), '0')
      assert.equal(count(), Number(total), 'правка и удаление без пропуска ничего не изменили')
      // Со служебным пропуском владелец пишет.
      must(txn('osp:internal', insert({ request, key, hash: hashOf('закрыто-4'), status: 'exported', exported: T1 }), 'dcp_owner'))
      assert.equal(count(`corpus_hash = ${lit(hashOf('закрыто-4'))}`), 1)
      // Каскад: проверки целостности правила по строкам не применяют — заявка удаляется и без пропуска, записи уходят
      // (таблицей владеет не суперпользователь, правило FORCE действует на владельца).
      const doomed = seed.request()
      internal(insert({ request: doomed, key, hash: hashOf('закрыто-5'), status: 'exported', exported: T1 }))
      assert.equal(count(`request_id = ${lit(doomed)}`), 1)
      must(txn('osp-api', `DELETE FROM public.doc_check_requests WHERE id = ${lit(doomed)}`))
      assert.equal(count(`request_id = ${lit(doomed)}`), 0, 'каскад от заявки при владельце-не-суперпользователе и без пропуска')
      // Роли без выдач таблицу не читают и не пишут: ни портальные роли, ни произвольная роль.
      for (const role of ['dcp_probe', 'anon', 'authenticated', 'service_role']) {
        failsWith(`select count(*) from ${JOURNAL}`, /42501.*permission denied/, { app: 'osp:internal', role })
        failsWith(insert({ request, key, hash: hashOf('закрыто-6'), status: 'exported', exported: T1 }), /42501.*permission denied/, { app: 'osp:internal', role })
        failsWith(`update ${JOURNAL} set status = status`, /42501.*permission denied/, { app: 'osp:internal', role })
        failsWith(`delete from ${JOURNAL}`, /42501.*permission denied/, { app: 'osp:internal', role })
      }
    } finally {
      sql(`ALTER TABLE ${JOURNAL} OWNER TO postgres; DROP OWNED BY dcp_owner, dcp_probe; DROP ROLE dcp_owner, dcp_probe`)
    }
    assert.equal(sql(`select relacl is null and relrowsecurity and relforcerowsecurity from pg_class where oid = '${JOURNAL}'::regclass`), 't')
    assert.equal(sql(`select count(*) from pg_policy where polrelid = '${JOURNAL}'::regclass`), '1')
    for (const role of ['anon', 'authenticated', 'service_role', 'public']) {
      assert.equal(sql(`select has_table_privilege('${role}', '${JOURNAL}', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')`), 'f', role)
    }
    assert.equal(sql(`select to_regclass('public.doc_check_request_processing') is null`), 't', 'в public таблицы нет')
    assert.equal(sql(`select count(*) from pg_class where relname = 'doc_check_request_processing' and relnamespace <> 'osp_private'::regnamespace`), '0')
    assert.equal(oks(fileOut(F.check)), ITEMS)
  })

  it('откат: при записях — отказ без изменений; занятая таблица — отказ по lock_timeout; внутри отката таблица блокируется ACCESS EXCLUSIVE', async () => {
    const request = seed.request()
    const key = seed.key({ name: 'Ключ отката' })
    internal(insert({ request, key, hash: hashOf('откат-1'), status: 'exported', exported: T1 }))
    const total = count()
    assert.ok(total > 0)
    const stage = shape()
    const rows = internal(`select md5(string_agg(j::text, '|' order by j.id)) from ${JOURNAL} j`)
    const rollback = () => run(read(F.rollback))
    // Записи есть — откат отказывает и ничего не меняет.
    const refused = errOf(rollback())
    assert.match(refused.message, /Откат запрещён: в osp_private\.doc_check_request_processing есть записи журнала обработки/)
    assert.equal(shape(), stage)
    assert.equal(count(), total)
    assert.equal(internal(`select md5(string_agg(j::text, '|' order by j.id)) from ${JOURNAL} j`), rows)
    assert.equal(oks(fileOut(F.check)), ITEMS, 'отказ ничего не изменил: проверка по-прежнему вся OK')
    // Одна запись — тоже отказ; завершённая запись (done) — тоже.
    internal(`DELETE FROM ${JOURNAL} WHERE NOT (request_id = ${lit(request)})`)
    assert.equal(count(), 1)
    assert.match(errOf(rollback()).message, /Откат запрещён/)
    internal(`UPDATE ${JOURNAL} SET status = 'done', finished_at = ${lit(T2)}`)
    assert.match(errOf(rollback()).message, /Откат запрещён/)
    // Блокировка: до удаления таблицы взята ACCESS EXCLUSIVE (проба: вместо DROP TABLE читаем свои блокировки и откатываем).
    internal(`DELETE FROM ${JOURNAL}`)
    const stageEmpty = shape()
    const probe = run(read(F.rollback).replace(/^DROP TABLE IF EXISTS .*$/m,
      `SELECT l.relation::regclass::text || ' ' || l.mode FROM pg_locks l WHERE l.relation IN ('${JOURNAL}'::regclass, 'public.doc_check_requests'::regclass, 'osp_private.api_keys'::regclass)
        AND l.pid = pg_backend_pid() AND l.granted AND l.mode = 'AccessExclusiveLock' ORDER BY 1;\nROLLBACK;`).replace(/^COMMIT;\s*$/m, ''))
    assert.ok(probe.ok, probe.err)
    for (const table of [JOURNAL, 'doc_check_requests', 'osp_private.api_keys']) {
      assert.ok(probe.out.some((line) => line === `${table} AccessExclusiveLock`), `${table}: ${probe.out.join(' | ')}`)
    }
    assert.equal(shape(), stageEmpty, 'проба с ROLLBACK ничего не изменила')
    assert.equal(exists(), true)
    // Занятая таблица: читающая транзакция держит ACCESS SHARE — откат ждёт lock_timeout (10 с) и отказывает, не изменив ничего.
    const holder = spawn('psql', [...psqlArgs(), '-c', `BEGIN; SELECT count(*) FROM ${JOURNAL}; SELECT pg_sleep(60); COMMIT`], { env: env(), stdio: 'ignore' })
    const closed = new Promise((resolve) => holder.on('close', resolve))
    try {
      const held = () => internal(`select count(*) from pg_locks where relation = '${JOURNAL}'::regclass and mode = 'AccessShareLock' and pid <> pg_backend_pid() and granted`)
      for (let i = 0; i < 100 && held() === '0'; i++) await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(held(), '1', 'читающая транзакция заняла таблицу')
      const waited = errOf(rollback())
      assert.equal(waited.code, '55P03', waited.message)
      assert.match(waited.message, /lock timeout/)
      assert.equal(exists(), true, 'откат по lock_timeout ничего не удалил')
      assert.equal(shape(), stageEmpty)
    } finally {
      internal(`select pg_terminate_backend(pid) from pg_locks where relation = '${JOURNAL}'::regclass and mode = 'AccessShareLock' and pid <> pg_backend_pid()`)
      holder.kill()
      await closed
    }
    assert.equal(oks(fileOut(F.check)), ITEMS)
  })

  it('откат на пустом журнале: таблица, индексы и правило удалены без CASCADE; заявки и ключи не тронуты; проверка после — только FAIL; повторный откат безопасен; повторный накат проходит', () => {
    internal(`DELETE FROM ${JOURNAL}`)
    const shapeBefore = shape()
    const keysBefore = internal(`select count(*) from osp_private.api_keys`)
    const requestsBefore = requestsRows()
    fileOut(F.rollback)
    assert.equal(exists(), false, 'таблица удалена')
    assert.equal(sql(`select count(*) from pg_class where relname like 'doc\\_check\\_request\\_processing%'`), '0', 'вместе с индексами и ограничениями')
    assert.equal(sql(`select count(*) from pg_policy p where p.polname = 'osp_internal' and p.polrelid::regclass::text like '%doc_check_request_processing%'`), '0')
    assert.equal(sql(`select count(*) from pg_depend d join pg_class c on c.oid = d.refobjid where c.relname like 'doc\\_check\\_request\\_processing%'`), '0')
    // Заявки и ключи — как были: определение, строки, число ключей.
    assert.equal(requestsDef(), S.requestsDef)
    assert.equal(requestsRows(), requestsBefore)
    assert.equal(internal(`select count(*) from osp_private.api_keys`), keysBefore)
    // Проверка после отката — строки FAIL по всем пунктам, а не ошибка.
    for (const p of [F.check, F.backup]) {
      const out = fileOut(p)
      assert.ok(lines(out).every((l) => /^(OK|FAIL) /.test(l)), out)
      assert.equal(fails(out).length, ITEMS, out)
    }
    // Повторный откат (таблицы уже нет) безопасен.
    fileOut(F.rollback)
    assert.equal(exists(), false)
    // Повторный накат после отката проходит и возвращает прежнее определение.
    psqlAt(db.port, null, { file: F.migration })
    assert.equal(oks(fileOut(F.check)), ITEMS)
    assert.equal(oks(fileOut(F.backup)), ITEMS)
    assert.equal(shape(), shapeBefore, 'таблица после наката — как до отката')
    assert.equal(count(), 0)
    assert.equal(requestsDef(), S.requestsDef)
  })
})
