// 20270401_counterparty_focus_user_jobs (этап 3 «Контур.Фокус», только база Яндекса) на слепке схемы прода (Docker): очередь заданий импорта
// принимает второго владельца — сотрудника портала. Расширяет схему этапа 2 (20270330 и 20270331 накатываются как есть), поэтому проверки
// этапа 2 не трогаются: их запускает tests/db/counterparty-focus-db.test.mjs на состоянии до расширения. Проверяем:
//   • файлы: без BEGIN/COMMIT, команд psql, CONCURRENTLY, ролей Supabase, выдач прав и записей в список шлюза; проверка только читает каталог
//     и совпадает с проверкой для копий; откат без CASCADE и TRUNCATE, с блокировкой очереди и отказом; даты свободны в обеих линиях;
//   • накат на очередь с прежним заданием ключа API: проверка до — FAIL (а не ошибка; и без таблицы тоже), после — только OK при любом
//     search_path; повтор безопасен и ничего не меняет; прежнее задание остаётся заданием ключа API;
//   • «плохие образцы»: испорченная схема (NOT NULL на ключе, снятые ограничения владельца, внешний ключ без каскада, потерянный индекс,
//     открытая таблица, прежняя функция журнала) даёт FAIL именно по своему пункту;
//   • таблица: ограничения владельца и согласованности входа, внешний ключ на учётку (каскад), закрытость (FORCE RLS, без выдач);
//   • журнал базы: запись о карточке в транзакции с параметром osp.focus_import_job называет задание рядом с именами скрытых столбцов, без их
//     значений; без параметра, с пустым и неверным значением ключа нет, правка карточки не ломается; параметр не переживает транзакцию;
//   • откат: без заданий сотрудников возвращает схему 20270330 (проверки 20270330 снова все OK, функция журнала — прежняя, задание ключа
//     цело), повторный запуск безопасен; при любом задании сотрудника (в том числе завершённом) отказывает и ничего не меняет; очередь
//     блокируется (ACCESS EXCLUSIVE) на время отката; повторный накат после отката.
// Нужны Docker и psql. Организации, ИНН, люди, ключи и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, psqlAt } from './lib/stand.mjs'
import { startFocusBaseStand } from './lib/focus-stand.mjs'

const FOCUS = '20270330_counterparty_focus'
const KEYS = '20270331_api_keys_counterparties'
const USER_JOBS = '20270401_counterparty_focus_user_jobs'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  focus: file('migration', 'yandex', `${FOCUS}.sql`),
  focusCheck: file('migration', 'yandex', `${FOCUS}.check.sql`),
  keys: file('migration', 'yandex', `${KEYS}.sql`),
  migration: file('migration', 'yandex', `${USER_JOBS}.sql`),
  check: file('migration', 'yandex', `${USER_JOBS}.check.sql`),
  backup: file('migration', 'backup', 'checks', `${USER_JOBS}.sql`),
  rollback: file('migration', 'rollback', `${USER_JOBS}_rollback.sql`),
  focusRollback: file('migration', 'rollback', `${FOCUS}_rollback.sql`),
  keysRollback: file('migration', 'rollback', `${KEYS}_rollback.sql`),
}
const JOBS = 'osp_private.counterparty_focus_import_jobs'
// Названия пунктов проверки 20270401 (начало текста после OK/FAIL) — по ним видно, какой пункт покраснел.
const ITEM = {
  columns: 'таблица заданий импорта: 26 столбцов',
  owner: 'задание: ровно один владелец',
  fields: 'задание: у ключа API способ входа',
  checks: 'задания импорта: 12 прежних ограничений',
  fk: 'владелец задания: ключ API и учётка',
  indexes: 'задания импорта: ключ повтора уникален отдельно',
  closed: 'таблица заданий импорта закрыта',
  audit: 'журнал базы: запись о карточке',
}
const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const sha = (text) => createHash('sha256').update(text).digest('hex')
let idCounter = 0
const newId = (prefix = 'uj') => {
  const p = [...prefix].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').slice(-8)
  return `${p}-0000-4000-8000-${(++idCounter + 0x100).toString(16).padStart(12, '0')}`
}
const SSO = { issuer: 'https://sso.example.invalid/realms/test', subject: '5b1f0c2e-7d3a-4c58-9a46-0d2e8f6b1a01', grant: '9c4e7a10-2b6d-4f83-8e15-3a7d0b9c5e22' }

// ── Файлы (Docker не нужен) ──────────────────────────────────────────────────────────────────────────
describe('Контур.Фокус, очередь сотрудников: файлы миграции, проверки и отката', () => {
  it('миграция: только Яндекс, чистый SQL, без выдач прав, ролей Supabase и записей в список шлюза; дата свободна в обеих линиях', () => {
    const code = stripComments(read(F.migration))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b/)
    assert.doesNotMatch(read(F.migration), /^--\s*osp:allow\b/m, 'запись в список шлюза')
    assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b/i)
    assert.equal(fs.existsSync(file('supabase', 'migrations', `${USER_JOBS}.sql`)), false, 'Supabase-варианта нет (только Яндекс)')
    const same = [...fs.readdirSync(file('migration', 'yandex')), ...fs.readdirSync(file('supabase', 'migrations'))].filter((f) => f.startsWith('20270401'))
    assert.deepEqual(same.sort(), [`${USER_JOBS}.check.sql`, `${USER_JOBS}.sql`])
    // Расширение очереди — по контракту: владелец-сотрудник через внешний ключ, ровно один владелец, ключ повтора отдельно на тип.
    assert.match(code, /REFERENCES auth\.users\(id\) ON DELETE CASCADE/)
    assert.match(code, /num_nonnulls\(api_key_id, user_id\) = 1/)
    assert.match(code, /counterparty_focus_import_jobs_user_idem_idx/)
    assert.match(code, /current_setting\('osp\.focus_import_job', true\)/)
  })

  it('проверка только читает каталог и совпадает с проверкой для копий; проверки этапа 2 не изменены этим шагом', () => {
    assert.equal(read(F.check), read(F.backup))
    const code = stripComments(read(F.backup)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/)
    assert.equal(read(F.focusCheck), read(file('migration', 'backup', 'checks', `${FOCUS}.sql`)))
  })

  it('откат: транзакция, блокировка очереди, отказ при заданиях сотрудников, без CASCADE и TRUNCATE; порядок откатов назван', () => {
    const rb = stripComments(read(F.rollback))
    assert.doesNotMatch(rb, /\bCASCADE\b|\bTRUNCATE\b/i)
    assert.match(rb, /^BEGIN;/m)
    assert.match(rb, /^COMMIT;/m)
    assert.match(rb, /LOCK TABLE osp_private\.counterparty_focus_import_jobs IN ACCESS EXCLUSIVE MODE/)
    assert.match(rb, /RAISE EXCEPTION 'Откат запрещён/)
    assert.match(read(F.rollback), /сначала этот откат, затем откат 20270330_counterparty_focus/)
    // Откат 20270330 сам отказывает при расширенной очереди; откат 20270401 ставит прежнюю функцию журнала только поверх своей.
    assert.match(read(F.focusRollback), /сначала выполните её откат/)
    assert.match(read(F.focusRollback), /a\.attname = 'user_id'/)
    assert.match(read(F.rollback), /prosrc LIKE '%_focus_import_job%'/)
  })
})

// ── База ────────────────────────────────────────────────────────────────────────────────────────────
describe('Контур.Фокус, очередь сотрудников: миграция 20270401 на слепке схемы прода', { skip: skipReason(), timeout: 3600000 }, () => {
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
  const internalJson = (text) => JSON.parse(internal(text).split('\n').filter(Boolean).at(-1))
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
  const defs = () => ({
    audit: sql(`select pg_get_functiondef('osp_private.data_audit_row()'::regprocedure)`),
    auditTriggers: sql(`select string_agg(c.relname || ': ' || pg_get_triggerdef(t.oid), E'\\n' order by c.relname)
      from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'osp_data_audit' and not t.tgisinternal`),
  })
  // Состояние таблицы заданий: столбцы, ограничения, индексы — одной строкой для сравнения до и после.
  const shape = () => sql(`select (select string_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull, ',' order by attnum)
        from pg_attribute where attrelid = '${JOBS}'::regclass and attnum > 0 and not attisdropped)
      || E'\\n' || (select string_agg(conname || ':' || pg_get_constraintdef(oid), E'\\n' order by conname) from pg_constraint where conrelid = '${JOBS}'::regclass)
      || E'\\n' || (select string_agg(indexdef, E'\\n' order by indexname) from pg_indexes where schemaname = 'osp_private' and tablename = 'counterparty_focus_import_jobs')`)

  const seed = {
    key() {
      const id = newId('key')
      internal(`INSERT INTO osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source)
        VALUES (${lit(id)}, 'Ключ теста', 'osp_test', ${lit(sha(id))}, ARRAY['counterparties_focus_import']::text[], 'portal')`)
      return id
    },
    user() {
      const id = newId('usr')
      internal(`INSERT INTO auth.users (id, aud, role, email) VALUES (${lit(id)}, 'authenticated', 'authenticated', ${lit(`${id}@example.invalid`)})`)
      return id
    },
    counterparty({ name = 'ООО «Тест-Очередь»', notes = null } = {}) {
      const id = newId('cp')
      internal(`INSERT INTO public.counterparties (id, name, notes) VALUES (${lit(id)}, ${lit(name)}, ${lit(notes)})`)
      return id
    },
    // Задание: владелец задаётся столбцами; завершённое — по флагу.
    job(cols, { done = false } = {}) {
      const id = newId('job')
      const base = { id, report_date: '2026-12-10', file_name: 'a.xlsx', file_sha256: sha(id), file_size: 1, ...cols }
      const tail = done
        ? { status: "'failed'", error_code: "'x'", file_bytes: 'null', finished_at: 'now()', retain_until: "now() + interval '1 day'" }
        : { file_bytes: "'\\x00'::bytea" }
      const names = [...Object.keys(base), ...Object.keys(tail)]
      const values = [...Object.values(base).map(lit), ...Object.values(tail)]
      internal(`INSERT INTO ${JOBS} (${names.join(', ')}) VALUES (${values.join(', ')})`)
      return id
    },
  }
  const jobCount = (where = 'true') => internalJson(`select to_jsonb(count(*)::int) from ${JOBS} where ${where}`)
  // Запись журнала по карточке: последняя по порядку.
  const auditOf = (id) => internalJson(`select coalesce(jsonb_agg(jsonb_build_object('op', op, 'changes', changes) order by id), '[]'::jsonb)
    from osp_private.data_audit_log where table_name = 'counterparties' and row_id = ${lit(id)}`)
  const oldAuditFunction = () => {
    const text = read(F.rollback)
    return text.slice(text.indexOf('CREATE OR REPLACE FUNCTION osp_private.data_audit_row()'), text.indexOf('$$;', text.indexOf('RETURN NULL;')) + 3)
  }

  before(() => {
    ;({ db, tmp } = startFocusBaseStand())
    S.defsBase = defs() // функция журнала до этапа 2 (20270121)
    // Проверка 20270401 без схемы этапа 2 (нет ни таблицы заданий, ни полей карточки): строки OK/FAIL, а не ошибка.
    S.checkNoSchema = fileOut(F.check)
    psqlAt(db.port, null, { file: F.focus })
    psqlAt(db.port, null, { file: F.keys })
    S.defsStage2 = defs()
    S.shapeStage2 = shape()
    S.checkBefore = fileOut(F.check)
    // Прежнее задание ключа API — до расширения очереди.
    S.key = seed.key()
    S.oldJob = seed.job({ api_key_id: S.key })
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверка до миграции — строки OK/FAIL и хотя бы один FAIL (без схемы и на схеме этапа 2), а не ошибка базы', () => {
    for (const out of [S.checkNoSchema, S.checkBefore]) {
      assert.ok(lines(out).every((l) => /^(OK|FAIL) /.test(l)), out)
      assert.match(out, /^FAIL /m, out)
    }
    assert.ok(fails(S.checkBefore).length >= 6, 'на схеме этапа 2 краснеют почти все пункты')
  })

  it('накат: проверки — только OK при любом search_path; задание ключа API остаётся заданием ключа; повтор безопасен и ничего не меняет', () => {
    psqlAt(db.port, null, { file: F.migration })
    for (const searchPath of ['public', '"$user", public', 'osp_private, public', 'auth, public']) {
      const out = sql(`SET search_path = ${searchPath};\n${read(F.check)}`)
      assert.equal(oks(out), 8, `${searchPath}: ${out}`)
      assert.deepEqual(fails(out), [], searchPath)
    }
    assert.equal(oks(fileOut(F.backup)), 8, 'проверка для копий — та же')
    assert.deepEqual(internalJson(`select to_jsonb(j) - 'file_bytes' - 'created_at' - 'not_before' from ${JOBS} j where id = ${lit(S.oldJob)}`).api_key_id, S.key)
    const row = internalJson(`select jsonb_build_object('user_id', user_id, 'src', owner_auth_source, 'iss', owner_kc_issuer, 'sub', owner_kc_subject, 'grant', owner_access_grant)
      from ${JOBS} where id = ${lit(S.oldJob)}`)
    assert.deepEqual(row, { user_id: null, src: null, iss: null, sub: null, grant: null })
    S.defsStage3 = defs()
    S.shapeStage3 = shape()
    assert.notEqual(S.shapeStage3, S.shapeStage2)
    assert.notEqual(S.defsStage3.audit, S.defsStage2.audit, 'функция журнала заменена')
    assert.equal(S.defsStage3.auditTriggers, S.defsStage2.auditTriggers, 'привязка триггеров не менялась')
    psqlAt(db.port, null, { file: F.migration })
    assert.equal(shape(), S.shapeStage3, 'повторный накат ничего не меняет')
    assert.equal(defs().audit, S.defsStage3.audit)
    assert.equal(oks(fileOut(F.check)), 8)
    assert.equal(jobCount(), 1, 'данные не тронуты')
  })

  it('«плохие образцы»: испорченная схема даёт FAIL по своему пункту, остальные остаются OK', () => {
    const spoilt = (spoil) => {
      const r = run(`BEGIN;\n${spoil.trim().replace(/;?$/, ';')}\n${read(F.check)}\nROLLBACK;`)
      assert.ok(r.ok, r.err)
      return r.out.filter((l) => /^(OK|FAIL) /.test(l))
    }
    const expectFail = (spoil, items, what) => {
      const out = spoilt(spoil)
      assert.equal(out.length, 8, what)
      for (const [name, text] of Object.entries(ITEM)) {
        const line = out.find((l) => l.slice(l.indexOf(' ') + 1).startsWith(text))
        assert.ok(line, `${what}: нет пункта «${name}»`)
        assert.equal(line.startsWith('FAIL '), items.includes(name), `${what}: пункт «${name}» — ${line.slice(0, 40)}`)
      }
    }
    expectFail(`DELETE FROM ${JOBS}; ALTER TABLE ${JOBS} ALTER COLUMN api_key_id SET NOT NULL`, ['columns'], 'NOT NULL на ключе API')
    expectFail(`ALTER TABLE ${JOBS} DROP COLUMN owner_access_grant`, ['columns', 'fields', 'checks'], 'нет столбца допуска')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_owner_check`, ['owner', 'checks'], 'нет «ровно один владелец»')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_owner_source_check`, ['owner', 'checks'], 'нет перечня способов входа')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_owner_fields_check`, ['fields', 'checks'], 'нет согласованности входа')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_status_check`, ['checks'], 'нет прежнего ограничения')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_user_id_fkey;
      ALTER TABLE ${JOBS} ADD CONSTRAINT counterparty_focus_import_jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)`, ['fk'], 'внешний ключ без каскада')
    expectFail(`ALTER TABLE ${JOBS} DROP CONSTRAINT counterparty_focus_import_jobs_api_key_id_fkey`, ['fk'], 'нет внешнего ключа ключа API')
    expectFail('DROP INDEX osp_private.counterparty_focus_import_jobs_user_idem_idx', ['indexes'], 'нет уникальности ключа повтора сотрудника')
    expectFail('DROP INDEX osp_private.counterparty_focus_import_jobs_user_quota_idx', ['indexes'], 'нет индекса квоты')
    expectFail(`ALTER TABLE ${JOBS} NO FORCE ROW LEVEL SECURITY`, ['closed'], 'RLS не принудительна')
    expectFail(`GRANT SELECT ON ${JOBS} TO PUBLIC`, ['closed'], 'таблица открыта')
    expectFail(oldAuditFunction(), ['audit'], 'функция журнала прежняя')
  })

  it('ограничения владельца: смешанные и пустые строки отклоняются, строки обоих типов принимаются; внешний ключ — на учётку', () => {
    const user = seed.user()
    const key = seed.key()
    const refused = (cols) => {
      const names = ['report_date', 'file_name', 'file_sha256', 'file_size', 'file_bytes', ...Object.keys(cols)]
      const values = ["'2026-12-10'", "'a.xlsx'", lit(sha('x')), '1', "'\\x00'::bytea", ...Object.values(cols).map(lit)]
      return failsWith(`INSERT INTO ${JOBS} (${names.join(', ')}) VALUES (${values.join(', ')})`, /23514|23503/)
    }
    const kc = { owner_auth_source: 'keycloak', owner_kc_issuer: SSO.issuer, owner_kc_subject: SSO.subject, owner_access_grant: SSO.grant }
    assert.equal(refused({}).code, '23514', 'ни одного владельца')
    assert.equal(refused({ api_key_id: key, user_id: user, owner_auth_source: 'password' }).code, '23514', 'оба владельца')
    assert.equal(refused({ user_id: user }).code, '23514', 'сотрудник без способа входа')
    assert.equal(refused({ user_id: user, owner_auth_source: 'sso' }).code, '23514', 'неизвестный способ входа')
    assert.equal(refused({ user_id: user, owner_auth_source: 'password', owner_kc_issuer: SSO.issuer }).code, '23514', 'password с издателем')
    assert.equal(refused({ user_id: user, ...kc, owner_access_grant: null }).code, '23514', 'keycloak без допуска')
    assert.equal(refused({ user_id: user, ...kc, owner_kc_issuer: '' }).code, '23514', 'keycloak с пустым издателем')
    assert.equal(refused({ api_key_id: key, owner_auth_source: 'password' }).code, '23514', 'ключ API со способом входа')
    assert.equal(refused({ user_id: newId('ghost'), owner_auth_source: 'password' }).code, '23503', 'учётки нет')
    seed.job({ api_key_id: key })
    seed.job({ user_id: user, owner_auth_source: 'password' })
    seed.job({ user_id: user, ...kc })
    assert.equal(jobCount(`user_id = ${lit(user)}`), 2)
    // Ключ повтора уникален отдельно у каждого типа: одинаковый — у двух сотрудников и ключа API можно, у одного владельца — нет.
    const idem = (cols) => seed.job({ idempotency_key: 'один', request_fingerprint: 'f', ...cols })
    const other = seed.user()
    idem({ user_id: user, owner_auth_source: 'password' })
    idem({ user_id: other, owner_auth_source: 'password' })
    idem({ api_key_id: key })
    assert.throws(() => idem({ user_id: user, owner_auth_source: 'password' }), /user_idem_idx/)
    assert.throws(() => idem({ api_key_id: key }), /counterparty_focus_import_jobs_idem_idx/)
  })

  it('удаление учётки удаляет её задания каскадом (в том числе завершённые); задания ключей API целы', () => {
    const user = seed.user()
    const key = seed.key()
    seed.job({ user_id: user, owner_auth_source: 'password' })
    seed.job({ user_id: user, owner_auth_source: 'keycloak', owner_kc_issuer: SSO.issuer, owner_kc_subject: SSO.subject, owner_access_grant: SSO.grant }, { done: true })
    const byKey = seed.job({ api_key_id: key })
    assert.equal(jobCount(`user_id = ${lit(user)}`), 2)
    internal(`DELETE FROM auth.users WHERE id = ${lit(user)}`)
    assert.equal(jobCount(`user_id = ${lit(user)}`), 0)
    assert.equal(jobCount(`id = ${lit(byKey)}`), 1)
  })

  it('таблица закрыта и для заданий сотрудников: без служебного пропуска строк нет даже у владельца, роли без выдач таблицу не читают и не пишут', () => {
    const user = seed.user()
    seed.job({ user_id: user, owner_auth_source: 'password' })
    sql(`CREATE ROLE uj_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE uj_probe NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, osp_private, auth TO uj_owner, uj_probe;
      ALTER TABLE ${JOBS} OWNER TO uj_owner`)
    try {
      const count = (app, role) => must(txn(app, `select count(*) from ${JOBS}`, role)).join('')
      const total = sql(`select count(*) from ${JOBS}`)
      assert.ok(Number(total) > 0)
      assert.equal(count('osp-api', 'uj_owner'), '0', 'владелец без пропуска не видит ни строки')
      assert.equal(count('osp:internal', 'uj_owner'), total, 'со служебным пропуском строки видны')
      const insert = `INSERT INTO ${JOBS} (user_id, owner_auth_source, report_date, file_name, file_sha256, file_size, file_bytes)
        VALUES (${lit(user)}, 'password', '2026-12-01', 'владелец.xlsx', ${lit(sha('владелец'))}, 1, decode('00', 'hex'))`
      failsWith(insert, /42501.*row-level security/, { app: 'osp-api', role: 'uj_owner' })
      must(txn('osp:internal', insert, 'uj_owner'))
      failsWith(`select count(*) from ${JOBS}`, /42501.*permission denied/, { app: 'osp:internal', role: 'uj_probe' })
      failsWith(insert, /42501.*permission denied/, { app: 'osp:internal', role: 'uj_probe' })
    } finally {
      sql(`ALTER TABLE ${JOBS} OWNER TO postgres`)
    }
    assert.equal(sql(`select relacl is null and relrowsecurity and relforcerowsecurity from pg_class where oid = '${JOBS}'::regclass`), 't')
    assert.equal(sql(`select count(*) from pg_policy where polrelid = '${JOBS}'::regclass`), '1')
    assert.equal(sql(`select has_table_privilege('authenticated', '${JOBS}', 'SELECT') or has_table_privilege('anon', '${JOBS}', 'SELECT')`), 'f')
  })

  it('журнал базы: запись о карточке в транзакции задания называет задание, значений скрытых полей в ней нет; без параметра или с неверным значением — ключа нет', () => {
    const job = newId('audit')
    const mark = 'метка-скрытого-значения'
    const report = JSON.stringify({ company: { otherInfo: mark }, checks: [], finance: {}, arbitration: {}, enforcement: {}, source: { fileName: 'f.xlsx', sheet: 's', row: 2, jobId: job } })
    const write = (id, over = '') => `UPDATE public.counterparties SET focus_data = ${lit(report)}::jsonb, focus_report_date = '2026-12-10', focus_imported_at = now(),
      ogrn = ${lit(mark)}, full_name = ${lit(mark)}${over} WHERE id = ${lit(id)}`
    const last = (id) => auditOf(id).at(-1)

    // С параметром: ID задания рядом с именами скрытых столбцов (по возрастанию кодов символов).
    const a = seed.counterparty()
    internal(`select set_config('osp.focus_import_job', ${lit(job)}, true);\n${write(a)}`)
    const withJob = last(a)
    assert.equal(withJob.op, 'UPDATE')
    assert.equal(withJob.changes._focus_import_job, job)
    assert.deepEqual(withJob.changes._hidden_columns, ['focus_data', 'focus_imported_at', 'focus_report_date', 'full_name', 'ogrn'])
    assert.deepEqual(Object.keys(withJob.changes).sort(), ['_focus_import_job', '_hidden_columns'], 'значений и ключей скрытых полей нет')
    assert.ok(!JSON.stringify(withJob).includes(mark), 'значения скрытых полей в журнал не попали')
    // Заглавные буквы приводятся к нижнему регистру.
    const b = seed.counterparty()
    internal(`select set_config('osp.focus_import_job', ${lit(job.toUpperCase())}, true);\n${write(b)}`)
    assert.equal(last(b).changes._focus_import_job, job)
    // Без параметра, с пустым и неверным значением ключа нет, правка проходит.
    for (const [what, setup] of [['без параметра', ''], ['пустой', "select set_config('osp.focus_import_job', '', true);"], ['не UUID', "select set_config('osp.focus_import_job', 'drop table x', true);"],
      ['UUID с хвостом', `select set_config('osp.focus_import_job', '${job}-x', true);`]]) {
      const c = seed.counterparty()
      internal(`${setup}\n${write(c)}`)
      assert.equal(last(c).changes._focus_import_job, undefined, what)
      assert.deepEqual(last(c).changes._hidden_columns, ['focus_data', 'focus_imported_at', 'focus_report_date', 'full_name', 'ogrn'], what)
    }
    // Параметр действует до конца транзакции: следующая транзакция того же сеанса (значение стало пустой строкой) ключа не пишет.
    const d = seed.counterparty()
    must(`BEGIN;\nSET LOCAL application_name = 'osp:internal';\nselect set_config('osp.focus_import_job', ${lit(job)}, true);\nCOMMIT;
      ${txn('osp:internal', write(d))}`)
    assert.equal(last(d).changes._focus_import_job, undefined, 'параметр не пережил транзакцию')
    // Обычная правка карточки (не импорт) журналируется как прежде; правка в транзакции с параметром называет задание рядом со значениями открытых полей.
    const e = seed.counterparty({ notes: 'до' })
    internal(`UPDATE public.counterparties SET notes = 'после' WHERE id = ${lit(e)}`)
    assert.deepEqual(last(e).changes, { notes: ['до', 'после'] })
    internal(`select set_config('osp.focus_import_job', ${lit(job)}, true);\nUPDATE public.counterparties SET notes = 'ещё' WHERE id = ${lit(e)}`)
    assert.deepEqual(last(e).changes, { notes: ['после', 'ещё'], _focus_import_job: job })
    // Правка, не менявшая ничего, как и прежде, в журнал не попадает.
    const before = auditOf(e).length
    internal(`select set_config('osp.focus_import_job', ${lit(job)}, true);\nUPDATE public.counterparties SET notes = 'ещё' WHERE id = ${lit(e)}`)
    assert.equal(auditOf(e).length, before)
    // Вставка и удаление строки в транзакции с параметром: ID тоже есть, значения скрытых полей — нет.
    const f = newId('cp')
    internal(`select set_config('osp.focus_import_job', ${lit(job)}, true);\nINSERT INTO public.counterparties (id, name) VALUES (${lit(f)}, 'ООО «Вставка»')`)
    assert.equal(last(f).op, 'INSERT')
    assert.equal(last(f).changes._focus_import_job, job)
  })

  it('откат без заданий сотрудников: схема 20270330 (проверки этапа 2 снова все OK), функция журнала прежняя, задание ключа API цело; повтор безопасен', () => {
    // Очередь — только задание ключа API: заданий сотрудников нет (прежние тесты оставили записи — убираем их).
    internal(`DELETE FROM ${JOBS} WHERE user_id IS NOT NULL`)
    const keyJobs = jobCount('api_key_id IS NOT NULL')
    assert.ok(keyJobs >= 1)
    fileOut(F.rollback)
    assert.equal(shape(), S.shapeStage2, 'таблица — как после 20270330')
    assert.equal(defs().audit, S.defsStage2.audit, 'функция журнала — прежняя')
    assert.equal(defs().auditTriggers, S.defsStage2.auditTriggers)
    const stage2 = fileOut(F.focusCheck)
    assert.equal(oks(stage2), 9, stage2)
    assert.deepEqual(fails(stage2), [])
    const after = fileOut(F.check)
    assert.ok(fails(after).length >= 6, 'проверка 20270401 после отката краснеет')
    assert.equal(jobCount('api_key_id IS NOT NULL'), keyJobs, 'задания ключей API сохранены')
    fileOut(F.rollback) // повтор: ничего не меняет и не падает
    assert.equal(shape(), S.shapeStage2)
  })

  it('повторный накат после отката; откат отказывает при любом задании сотрудника (ожидающем и завершённом) и ничего не меняет; очередь блокируется на время отката', () => {
    psqlAt(db.port, null, { file: F.migration })
    assert.equal(oks(fileOut(F.check)), 8)
    const stage3 = shape()
    const auditFn = defs().audit
    const user = seed.user()
    const refused = () => {
      const r = run(read(F.rollback))
      const e = errOf(r)
      assert.match(e.message, /Откат запрещён.*задания сотрудников/)
      assert.equal(shape(), stage3, 'отказ ничего не менял')
      assert.equal(defs().audit, auditFn)
      assert.equal(oks(fileOut(F.check)), 8)
    }
    const queued = seed.job({ user_id: user, owner_auth_source: 'password' })
    refused()
    internal(`DELETE FROM ${JOBS} WHERE id = ${lit(queued)}`)
    const finished = seed.job({ user_id: user, owner_auth_source: 'keycloak', owner_kc_issuer: SSO.issuer, owner_kc_subject: SSO.subject, owner_access_grant: SSO.grant }, { done: true })
    refused()
    assert.equal(jobCount(`id = ${lit(finished)}`), 1, 'задание сотрудника не удалено откатом')
    // Блокировка: внутри транзакции отката (без её COMMIT) на очередь взята ACCESS EXCLUSIVE.
    internal(`DELETE FROM ${JOBS} WHERE user_id IS NOT NULL`)
    const probe = run(read(F.rollback).replace(/^COMMIT;\s*$/m,
      `SELECT mode FROM pg_locks WHERE relation = '${JOBS}'::regclass AND pid = pg_backend_pid() AND granted;\nROLLBACK;`))
    assert.ok(probe.ok, probe.err)
    assert.ok(probe.out.includes('AccessExclusiveLock'), probe.out.join(' | '))
    assert.equal(shape(), stage3, 'проба с ROLLBACK ничего не изменила')
    // Откат без заданий сотрудников проходит.
    fileOut(F.rollback)
    assert.equal(shape(), S.shapeStage2)
  })

  it('порядок откатов: откат 20270330 отказывает, пока очередь расширена 20270401, и ничего не меняет; после отката 20270401 проходит; повторный откат 20270401 функцию журнала не трогает', () => {
    psqlAt(db.port, null, { file: F.migration })
    const stage3 = shape()
    const auditFn = defs().audit
    // Неверный порядок: отказывает первым, даже когда есть и другие причины отказа (ключи «Контрагенты» и их журнал, данные отчётов).
    const wrong = errOf(run(read(F.focusRollback)))
    assert.match(wrong.message, /Откат запрещён: очередь заданий расширена миграцией 20270401_counterparty_focus_user_jobs.*сначала выполните её откат/)
    assert.equal(shape(), stage3, 'отказ ничего не менял')
    assert.equal(defs().audit, auditFn)
    assert.equal(oks(fileOut(F.check)), 8)
    // Верный порядок: 20270401 → 20270331 → 20270330.
    internal(`DELETE FROM ${JOBS}`)
    fileOut(F.rollback)
    assert.equal(shape(), S.shapeStage2)
    internal(`DELETE FROM osp_private.api_key_calls WHERE resource LIKE 'counterparties%';
      DELETE FROM osp_private.api_keys WHERE scopes && ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[];
      UPDATE public.counterparties SET focus_data = NULL, focus_report_date = NULL, focus_imported_at = NULL, ogrn = NULL, full_name = NULL`)
    fileOut(F.keysRollback)
    fileOut(F.focusRollback)
    assert.equal(sql(`select to_regclass('${JOBS}') is null`), 't', 'таблица заданий убрана откатом 20270330')
    assert.equal(defs().audit, S.defsBase.audit, 'функция журнала — как в 20270121')
    // Повторный откат 20270401 после отката 20270330: таблицы нет, функция журнала остаётся прежней (не 20270330), триггеры — тоже.
    for (let i = 0; i < 2; i++) {
      fileOut(F.rollback)
      assert.equal(defs().audit, S.defsBase.audit, `повтор ${i + 1}: тело 20270330 поверх 20270121 не ставится`)
      assert.equal(defs().auditTriggers, S.defsBase.auditTriggers)
    }
    assert.doesNotMatch(defs().audit, /_hidden_columns|_focus_import_job/)
  })
})
