// 20270330_counterparty_focus и 20270331_api_keys_counterparties (этап 2 «Контур.Фокус», только база Яндекса) на слепке схемы прода
// (Docker). Слепок — Supabase-вариант, поэтому до миграций на него накатывается мини-заготовка базы Яндекса — та же, что у
// tests/db/ref-exchange-db.test.mjs: закрытая схема osp_private (bypass, role_in), osp_meta, журналы действий 20270121, реестры, ключи
// API (20261111, 20270320, 20270327) и «Обмен справочников» (20270316). Проверяем:
//   • файлы: без BEGIN/COMMIT, команд psql, CONCURRENTLY, ролей Supabase, выдач прав и записей в список шлюза; проверки только читают
//     каталог; откаты без CASCADE; таблица заданий шлюзу не открыта;
//   • накат на схему с уже существующими карточками и повторный накат: проверки до — FAIL (а не ошибка), после — только OK, прежние
//     проверки ключей (20261111, 20270320, 20270327) не краснеют; существующие карточки остаются пустыми;
//   • согласованность отчёта: три поля вместе; объект ровно с шестью ключами; частично заполненный отчёт и другие формы отклоняются;
//   • инвалидация: смена ИНН очищает отчёт, даты, ОГРН и полное наименование; смена КПП — отчёт и даты; правка форматирования
//     (обычные и неразрывные пробелы) и других полей — ничего; то же при записи через ref_exchange_apply; обмен новые поля не пишет;
//   • журнал базы: после двух «импортов», смены ИНН и удаления в нём нет значений новых полей и их ключей, но есть записи о смене с
//     именами столбцов (changes._hidden_columns); штатные поля и другие таблицы журналируются как прежде;
//   • таблица заданий: ограничения и инварианты статусов, файла, срока хранения и ключа повтора, уникальность ключа повтора, каскад от
//     ключа, закрытость (FORCE RLS, без выдач), индексы;
//   • индекс списка внешнего API;
//   • семейство ключей «Контрагенты»: допустимые подмножества, смешение, source = 'env', смена семейства, прежние семейства;
//     статический сторож: последние миграции с api_keys_scopes_check и триггерной функцией семейств содержат права всех прежних;
//   • откаты: порядок (сначала ключи), отказ при каждом виде данных отдельно, чистая схема — прежние определения функции журнала,
//     триггеров и ограничения ключей совпадают с теми, что были до наката; повторный накат после отката.
// Нужны Docker и psql. Организации, ИНН (с верными контрольными цифрами), люди, ключи и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from './lib/stand.mjs'
import { candidateMigrations } from './lib/rights.mjs'

const FOCUS = '20270330_counterparty_focus'
const KEYS = '20270331_api_keys_counterparties'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  focus: file('migration', 'yandex', `${FOCUS}.sql`),
  focusCheck: file('migration', 'yandex', `${FOCUS}.check.sql`),
  focusBackup: file('migration', 'backup', 'checks', `${FOCUS}.sql`),
  focusRollback: file('migration', 'rollback', `${FOCUS}_rollback.sql`),
  keys: file('migration', 'yandex', `${KEYS}.sql`),
  keysCheck: file('migration', 'yandex', `${KEYS}.check.sql`),
  keysBackup: file('migration', 'backup', 'checks', `${KEYS}.sql`),
  keysRollback: file('migration', 'rollback', `${KEYS}_rollback.sql`),
}
const FOCUS_COLUMNS = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name']
const SCOPES = ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']
const AUDIT_TABLES = ['contracts', 'tenders', 'counterparties', 'dc_requests', 'doc_check_requests', 'tasks']

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const jlit = (v) => (v === null || v === undefined ? 'null' : `${lit(JSON.stringify(v))}::jsonb`)
let idCounter = 0
const newId = (prefix = 'cf') => {
  const p = [...prefix].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').slice(-8)
  return `${p}-0000-4000-8000-${(++idCounter + 0x100).toString(16).padStart(12, '0')}`
}
// Вымышленные ИНН и ОГРН с верными контрольными цифрами.
const inn10 = (base9) => {
  const w = [2, 4, 10, 3, 5, 9, 4, 6, 8]
  const sum = [...base9].reduce((a, c, i) => a + Number(c) * w[i], 0)
  return `${base9}${(sum % 11) % 10}`
}
const ogrn13 = (base12) => `${base12}${Number(BigInt(base12) % 11n) % 10}`
const sha = (text) => createHash('sha256').update(text).digest('hex')
// Отчёт с уникальной строкой-меткой: по ней ищем утечки в журнале.
const report = (mark) => ({
  company: { status: 'Действующая организация', registeredOn: '2015-03-02', otherInfo: mark },
  checks: [{ text: 'Проверка пройдена', tone: 'neutral' }],
  finance: { year: 2025, revenue: '12500000.40', netProfit: '-310000.00', balance: '9800000' },
  arbitration: { defendant: { count: 1, amount: '150000.00' }, plaintiff: { count: 0, amount: null } },
  enforcement: { count: 0, amount: null },
  source: { fileName: 'тестовая-выгрузка.xlsx', sheet: 'Список организаций', row: 2, jobId: null },
})

// ── Файлы миграций, проверок и откатов (Docker не нужен) ──────────────────────────────────────────────
describe('Контур.Фокус, схема: файлы миграций, проверок и откатов', () => {
  it('миграции: только Яндекс, чистый SQL, без выдач прав, ролей Supabase и записей в список шлюза; даты свободны', () => {
    for (const p of [F.focus, F.keys]) {
      const code = stripComments(read(p))
      assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im, p)
      assert.doesNotMatch(code, /^\s*\\/m, p)
      assert.doesNotMatch(code, /concurrently/i, p)
      assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i, p)
      assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b/, p)
      assert.doesNotMatch(read(p), /^--\s*osp:allow\b/m, `${p}: запись в список шлюза`)
      assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b/i, p)
    }
    for (const n of [FOCUS, KEYS]) {
      assert.equal(fs.existsSync(file('supabase', 'migrations', `${n}.sql`)), false, `${n}: Supabase-варианта нет (только Яндекс)`)
      const same = [...fs.readdirSync(file('migration', 'yandex')), ...fs.readdirSync(file('supabase', 'migrations'))]
        .filter((f) => f.startsWith(n.slice(0, 8)))
      assert.deepEqual(same.sort(), [`${n}.check.sql`, `${n}.sql`], `${n}: дата свободна в обеих линиях`)
    }
  })

  it('проверки только читают каталог и совпадают с проверками для копий; откаты — без CASCADE и TRUNCATE, с отказом и блокировкой', () => {
    assert.equal(read(F.focusCheck), read(F.focusBackup))
    assert.equal(read(F.keysCheck), read(F.keysBackup))
    for (const p of [F.focusBackup, F.keysBackup]) {
      const code = stripComments(read(p)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
      assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/, p)
    }
    for (const p of [F.focusRollback, F.keysRollback]) {
      const rb = stripComments(read(p))
      assert.doesNotMatch(rb, /\bCASCADE\b|\bTRUNCATE\b/i, p)
      assert.match(rb, /^BEGIN;/m)
      assert.match(rb, /^COMMIT;/m)
      assert.match(rb, /ACCESS EXCLUSIVE MODE/)
      assert.match(rb, /RAISE EXCEPTION 'Откат запрещён/)
    }
    // Порядок отката: откат 20270330 отказывает, пока ограничение ключей допускает «Контрагентов».
    assert.match(read(F.focusRollback), /сначала выполните откат 20270331_api_keys_counterparties/)
  })

  it('семейства ключей: последняя миграция ограничения и триггерной функции содержит права всех прежних (чужая ветка не выкинет семейство молча)', () => {
    const dir = file('migration', 'yandex')
    const names = fs.readdirSync(dir).filter((f) => /^\d{8}_[a-z0-9_]+\.sql$/.test(f)).sort()
    const literals = (text) => new Set([...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))
    const constraintOf = (n) => {
      const body = stripComments(read(path.join(dir, n)))
      const from = body.indexOf('ADD CONSTRAINT api_keys_scopes_check')
      return from < 0 ? null : literals(body.slice(from, body.indexOf(';', from)))
    }
    const guardOf = (n) => {
      const body = stripComments(read(path.join(dir, n)))
      const from = body.indexOf('CREATE OR REPLACE FUNCTION osp_private.api_key_scope_family_guard()')
      if (from < 0) return null
      const start = body.indexOf('AS $$', from)
      return literals(body.slice(start, body.indexOf('$$;', start + 5)))
    }
    const checks = [
      ['ограничение api_keys_scopes_check', constraintOf, ['kp', 'supply', 'larix', 'estimat', 'doc_review', ...SCOPES]],
      ['триггерная функция api_key_scope_family_guard', guardOf, ['estimat', 'doc_review', ...SCOPES]],
    ]
    for (const [what, pick, required] of checks) {
      const defs = names.map((n) => [n, pick(n)]).filter(([, set]) => set)
      assert.ok(defs.length >= 3, `${what}: определений ${defs.length}`)
      const [lastName, last] = defs.at(-1)
      const union = new Set(defs.slice(0, -1).flatMap(([, set]) => [...set]))
      assert.deepEqual([...union].filter((l) => !last.has(l)), [], `${what}: в ${lastName} нет прав из прежних миграций — пересоберите список семейств`)
      assert.deepEqual(required.filter((l) => !last.has(l)), [], `${what}: в ${lastName} нет известных семейств`)
    }
  })

  it('таблица заданий импорта шлюзу не открыта: нет ни в списке таблиц, ни в карте разделов, ни в списках подрядчика', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      if (!fs.existsSync(path.join(dir, name))) continue
      assert.doesNotMatch(read(path.join(dir, name)), /counterparty_focus_import_jobs/, name)
    }
  })
})

// ── База ────────────────────────────────────────────────────────────────────────────────────────────
describe('Контур.Фокус, схема: миграции на слепке схемы прода', { skip: skipReason(), timeout: 3600000 }, () => {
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
  const txn = (app, claims, text, role = null) => `BEGIN;\nSET LOCAL application_name = '${app}';\n${claims ? `SET LOCAL "request.jwt.claims" = '${JSON.stringify(claims)}';\n` : ''}${role ? `SET LOCAL ROLE ${role};\n` : ''}${text.trim().replace(/;?$/, ';')}\nCOMMIT;`
  const internal = (text) => must(txn('osp:internal', null, text)).join('\n')
  const internalJson = (text) => JSON.parse(internal(text).split('\n').filter(Boolean).at(-1))
  const sql = (text) => must(text).join('\n')
  const failsWith = (text, re, { app = 'osp:internal', role = null } = {}) => {
    const e = errOf(run(txn(app, null, text, role)))
    assert.match(`${e.code} ${e.message}`, re)
    return e
  }
  const asUser = (uid, text) => must(txn('osp-api', { sub: uid, role: 'authenticated' }, text)).join('\n')
  const asUserJson = (uid, text) => JSON.parse(asUser(uid, text).split('\n').filter(Boolean).at(-1))
  const asUserErr = (uid, text) => errOf(run(txn('osp-api', { sub: uid, role: 'authenticated' }, text)))
  const fileOut = (p) => psqlAt(db.port, null, { file: p })
  const lines = (out) => out.split('\n').filter(Boolean)
  const oks = (out) => lines(out).filter((l) => l.startsWith('OK ')).length
  const fails = (out) => lines(out).filter((l) => l.startsWith('FAIL '))
  const defs = () => ({
    audit: sql(`select pg_get_functiondef('osp_private.data_audit_row()'::regprocedure)`),
    auditTriggers: sql(`select string_agg(c.relname || ': ' || pg_get_triggerdef(t.oid), E'\\n' order by c.relname)
      from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'osp_data_audit' and not t.tgisinternal`),
    scopesCheck: sql(`select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'osp_private.api_keys'::regclass and conname = 'api_keys_scopes_check'`),
    guard: sql(`select pg_get_functiondef('osp_private.api_key_scope_family_guard()'::regprocedure)`),
    guardTrigger: sql(`select pg_get_triggerdef(oid) from pg_trigger where tgname = 'api_key_scope_family_guard' and not tgisinternal`),
  })

  // Синтетика.
  const seed = {
    admin() {
      const id = newId('adm')
      internal(`INSERT INTO public.roles (key, label) VALUES ('admin', 'Администратор') ON CONFLICT (key) DO NOTHING;
        INSERT INTO public.user_roles (user_id, role, is_approved, full_name, email) VALUES (${lit(id)}, 'admin', true, 'Админов А. А.', ${lit(`a${idCounter}@example.invalid`)})`)
      return id
    },
    counterparty({ name = 'ООО «Тест-Фокус»', inn = null, kpp = null, notes = null } = {}) {
      const id = newId('cp')
      internal(`INSERT INTO public.counterparties (id, name, inn, kpp, notes) VALUES (${lit(id)}, ${lit(name)}, ${lit(inn)}, ${lit(kpp)}, ${lit(notes)})`)
      return id
    },
    // Карточка с принятым отчётом — как после записи воркера.
    reported(id, { mark = 'метка-отчёта', ogrn = ogrn13('102770000001'), fullName = 'Общество с ограниченной ответственностью «Тест-Фокус»', date = '2026-12-01' } = {}) {
      internal(`UPDATE public.counterparties SET focus_data = ${jlit(report(mark))}, focus_report_date = ${lit(date)}, focus_imported_at = now(),
        ogrn = ${lit(ogrn)}, full_name = ${lit(fullName)} WHERE id = ${lit(id)}`)
    },
    key(scopes, { source = 'portal', name = 'Ключ теста' } = {}) {
      const id = newId('key')
      internal(`INSERT INTO osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source)
        VALUES (${lit(id)}, ${lit(name)}, 'osp_test', ${lit(sha(id))}, ${`ARRAY[${scopes.map(lit).join(', ')}]::text[]`}, ${lit(source)})`)
      return id
    },
  }
  const card = (id) => internalJson(`select to_jsonb(c) from public.counterparties c where c.id = ${lit(id)}`)
  const focusOf = (id) => internalJson(`select jsonb_build_object('data', focus_data is not null, 'date', focus_report_date is not null,
    'at', focus_imported_at is not null, 'ogrn', ogrn, 'full_name', full_name) from public.counterparties where id = ${lit(id)}`)
  const FULL = (ogrn, name) => ({ data: true, date: true, at: true, ogrn, full_name: name })
  const EMPTY = { data: false, date: false, at: false, ogrn: null, full_name: null }
  const auditOf = (id) => internalJson(`select coalesce(jsonb_agg(jsonb_build_object('op', op, 'changes', changes) order by id), '[]'::jsonb)
    from osp_private.data_audit_log where table_name = 'counterparties' and row_id = ${lit(id)}`)

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-cf-db-'))
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    // Реестр СУ-10 берём из базы Яндекса (строки — в закрытой схеме): Supabase-варианты 20270224 и 20270227 пропускаем.
    for (const m of candidateMigrations()) {
      if (/^(20270224|20270227)_/.test(m)) continue
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE TABLE IF NOT EXISTS osp_meta.schema_migrations (name text PRIMARY KEY, sha256 text, applied_at timestamptz NOT NULL DEFAULT now(), tool_commit text);
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;
      -- Матпредставления реестров — в закрытой схеме, как на базе Яндекса (load-single-owner.sql).
      ALTER MATERIALIZED VIEW public.supply_rates_registry_mv SET SCHEMA osp_private;
      ALTER MATERIALIZED VIEW public.kp_rates_registry_mv SET SCHEMA osp_private;
      INSERT INTO osp_meta.policy_roles VALUES ('public', 's3_documents', 'portal_employee_all', ARRAY['authenticated']) ON CONFLICT DO NOTHING;`)
    // 20270120: охват по объектам и правило чтения файлов (п. 1 и п. 3); политики таблиц в слепке — Supabase-вида.
    const scope = read(file('migration', 'yandex', '20270120_object_scope_files.sql'))
    const cut = (from, to) => scope.slice(scope.indexOf(from), scope.indexOf(to, scope.indexOf(from)) + (to.length || 0))
    fs.writeFileSync(path.join(tmp, 'scope-1.sql'), scope.slice(0, scope.indexOf('-- ── 2. Договоры и привязанное к ним')))
    fs.writeFileSync(path.join(tmp, 'scope-3.sql'), `${cut('CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270120', 'DO $scope$').replace(/DO \$scope\$$/, '')}\n`
      + cut('DO $s3_read$', '$s3_read$;'))
    fs.writeFileSync(path.join(tmp, 'scope-4.sql'), cut('-- ── 4. Незавершённые загрузки', '-- ── 5. Настройки разделов'))
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-1.sql') })
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-3.sql') })
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-4.sql') })
    psqlAt(db.port, null, { file: file('migration', 'yandex', '20270121_audit_trail.sql') })
    // Начало каждого запроса шлюза (load-single-owner.sql): прежнее тело pre_request; миграция заменит его своим (предел записи и отмены).
    const single = read(file('migration', 'target', 'sql', 'load-single-owner.sql'))
    const preStart = single.indexOf('CREATE FUNCTION osp_private.pre_request()')
    psqlAt(db.port, single.slice(preStart, single.indexOf('END $$;', preStart) + 'END $$;'.length))
    // 20261203, п. 5: чёрный список закрывает учётки (триггер таблицы контрагентов) и признак учётки, заведённой регистрацией.
    const signup = read(file('migration', 'yandex', '20261203_contractor_signup.sql'))
    fs.writeFileSync(path.join(tmp, 'signup-5.sql'), `ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS self_registered boolean NOT NULL DEFAULT false;\n`
      + signup.slice(signup.indexOf('CREATE OR REPLACE FUNCTION osp_private.counterparty_closes_accounts()'),
        signup.indexOf('EXECUTE FUNCTION osp_private.counterparty_closes_accounts();') + 'EXECUTE FUNCTION osp_private.counterparty_closes_accounts();'.length))
    psqlAt(db.port, null, { file: path.join(tmp, 'signup-5.sql') })
    // Закрытая схема входа с одной связью организации (20270201): ограничение RESTRICT на контрагента и правило «только своя отметка».
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_auth;
      CREATE TABLE osp_auth.org_links (issuer text NOT NULL, su10_org_id uuid NOT NULL, counterparty_id uuid NOT NULL, PRIMARY KEY (issuer, su10_org_id),
        CONSTRAINT org_links_counterparty_fkey FOREIGN KEY (counterparty_id) REFERENCES public.counterparties (id) ON DELETE RESTRICT);
      ALTER TABLE osp_auth.org_links ENABLE ROW LEVEL SECURITY;
      ALTER TABLE osp_auth.org_links FORCE ROW LEVEL SECURITY;
      CREATE POLICY osp_auth_only ON osp_auth.org_links FOR ALL TO PUBLIC
        USING (current_setting('application_name', true) = 'osp:auth') WITH CHECK (current_setting('application_name', true) = 'osp:auth');
      -- Узлы Signal: ссылка на объект без внешнего ключа (20270228).
      CREATE TABLE osp_private.signal_nodes (node_id uuid PRIMARY KEY, object_id uuid);
      ALTER TABLE osp_private.signal_nodes ENABLE ROW LEVEL SECURITY;
      ALTER TABLE osp_private.signal_nodes FORCE ROW LEVEL SECURITY;
      CREATE POLICY osp_internal ON osp_private.signal_nodes FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));`)
    for (const m of ['20270224_supply_registry_import', '20270227_supply_registry_rate_details', '20270306_supply_registry_doc_lines', '20270313_object_gpr']) {
      psqlAt(db.port, null, { file: file('migration', 'yandex', `${m}.sql`) })
    }
    // Ключи API (20261111, 20270320, 20270327) и «Обмен справочников» (20270316) — как на базе Яндекса до этапа 2.
    for (const m of ['20261111_api_keys', '20270320_estimat_api_key_scope', '20270327_api_keys_doc_review']) {
      psqlAt(db.port, null, { file: file('migration', 'yandex', `${m}.sql`) })
    }
    psqlAt(db.port, null, { file: file('migration', 'yandex', '20270316_ref_exchange.sql') })
    S.before = defs()
    S.columnsBefore = sql(`select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.counterparties'::regclass and attnum > 0 and not attisdropped`)
    S.checksBefore = [F.focusCheck, F.focusBackup, F.keysCheck, F.keysBackup].map((p) => fileOut(p))
    S.admin = seed.admin()
    // Карточка до миграции: после неё поля отчёта у неё пустые.
    S.legacy = seed.counterparty({ name: 'ООО «Тест-Прежняя»', inn: inn10('770100001'), kpp: '770101001' })
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверки до миграций — строки OK/FAIL и хотя бы один FAIL (а не ошибка базы)', () => {
    for (const out of S.checksBefore) {
      assert.ok(lines(out).every((l) => /^(OK|FAIL) /.test(l)), out)
      assert.match(out, /^FAIL /m, out)
    }
  })

  // ── 20270330 ────────────────────────────────────────────────────────────────────────────────────────
  it('20270330: накат; проверки — только OK при любом search_path; повтор безопасен и ничего не меняет; прежние карточки пустые', () => {
    psqlAt(db.port, null, { file: F.focus })
    for (const searchPath of ['public', '"$user", public', 'osp_private, public']) {
      const out = must(`SET search_path = ${searchPath};\nSET application_name = 'osp:internal';\n${read(F.focusCheck)}`).join('\n')
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(oks(out), 9, out)
    }
    assert.doesNotMatch(fileOut(F.focusBackup), /^FAIL/m)
    assert.equal(oks(fileOut(F.focusBackup)), 9)
    const once = defs()
    const indexes = sql(`select string_agg(indexname || ' ' || indexdef, E'\\n' order by indexname) from pg_indexes
      where indexname like 'counterparty\\_focus\\_import\\_jobs\\_%' or indexname = 'idx_counterparties_active_name_id'`)
    psqlAt(db.port, null, { file: F.focus })
    assert.deepEqual(defs(), once)
    assert.equal(sql(`select string_agg(indexname || ' ' || indexdef, E'\\n' order by indexname) from pg_indexes
      where indexname like 'counterparty\\_focus\\_import\\_jobs\\_%' or indexname = 'idx_counterparties_active_name_id'`), indexes)
    assert.equal(oks(fileOut(F.focusCheck)), 9)
    assert.equal(sql(`select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.counterparties'::regclass and attnum > 0 and not attisdropped`),
      `${S.columnsBefore},ogrn,full_name,focus_data,focus_report_date,focus_imported_at`)
    assert.deepEqual(focusOf(S.legacy), EMPTY, 'прежняя карточка осталась без отчёта')
    assert.equal(sql(`select count(*) from public.counterparties where ogrn is not null or full_name is not null or focus_data is not null
      or focus_report_date is not null or focus_imported_at is not null`), '0')
    // Журнал других таблиц не тронут: их триггеры журнала — прежние, без аргументов.
    const other = (text) => text.split('\n').filter((l) => !l.startsWith('counterparties:')).join('\n')
    assert.equal(other(once.auditTriggers), other(S.before.auditTriggers))
    assert.match(once.auditTriggers, /counterparties: .*data_audit_row\('focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name'\)/)
    assert.equal(sql(`select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'osp_data_audit' and c.relname <> 'counterparties'
      and t.tgnargs <> 0`), '0')
  })

  it('согласованность: три поля отчёта — вместе; объект ровно с шестью ключами; частичный отчёт и другие формы отклоняются', () => {
    const cp = seed.counterparty({ inn: inn10('770200101') })
    const set = (assign) => `UPDATE public.counterparties SET ${assign} WHERE id = ${lit(cp)}`
    const bad = (assign) => failsWith(set(assign), /23514.*counterparties_focus_consistent/)
    const ok = jlit(report('метка'))
    bad(`focus_data = ${ok}`)
    bad(`focus_report_date = '2026-12-01'`)
    bad(`focus_imported_at = now()`)
    bad(`focus_data = ${ok}, focus_report_date = '2026-12-01'`)
    bad(`focus_data = ${ok}, focus_imported_at = now()`)
    bad(`focus_report_date = '2026-12-01', focus_imported_at = now()`)
    const dates = `focus_report_date = '2026-12-01', focus_imported_at = now()`
    // не объект; пустой объект; не хватает ключа; лишний ключ; JSON null (не SQL NULL)
    for (const value of [`'[]'::jsonb`, `'"текст"'::jsonb`, `'42'::jsonb`, `'true'::jsonb`, `'null'::jsonb`, `'{}'::jsonb`]) bad(`focus_data = ${value}, ${dates}`)
    const noKey = report('метка')
    delete noKey.source
    bad(`focus_data = ${jlit(noKey)}, ${dates}`)
    bad(`focus_data = ${jlit({ ...report('метка'), extra: {} })}, ${dates}`)
    assert.deepEqual(focusOf(cp), EMPTY, 'отклонённые записи ничего не оставили')
    must(set(`focus_data = ${ok}, ${dates}`))
    assert.equal(focusOf(cp).data, true)
    // Очистить можно только все три вместе.
    failsWith(set('focus_data = NULL'), /23514.*counterparties_focus_consistent/)
    must(set('focus_data = NULL, focus_report_date = NULL, focus_imported_at = NULL'))
    assert.deepEqual(focusOf(cp), EMPTY)
    // ogrn и full_name — свободные поля: правило отчёта их не касается.
    must(set(`ogrn = ${lit(ogrn13('102770000009'))}, full_name = 'Полное имя'`))
    assert.equal(focusOf(cp).ogrn, ogrn13('102770000009'))
  })

  it('смена ИНН очищает отчёт, даты, ОГРН и полное наименование; смена КПП — отчёт и даты; форматирование и прочие поля — ничего', () => {
    const inn = inn10('770200201')
    const ogrn = ogrn13('102770000002')
    const cp = seed.counterparty({ inn, kpp: '770201001' })
    const keep = FULL(ogrn, 'Полное имя А')
    const refill = () => seed.reported(cp, { ogrn, fullName: 'Полное имя А' })
    const upd = (assign) => internal(`UPDATE public.counterparties SET ${assign} WHERE id = ${lit(cp)}`)
    refill()
    assert.deepEqual(focusOf(cp), keep)
    // Форматирование: обычные, неразрывные (U+00A0, U+202F, U+3000, U+FEFF) пробелы, табуляция и перевод строки.
    upd(`inn = chr(160) || substr(inn, 1, 4) || ' ' || substr(inn, 5, 3) || chr(8239) || substr(inn, 8) || E'\\n' || chr(65279)`)
    assert.notEqual(card(cp).inn, inn, 'в карточке лежит написание с пробелами')
    assert.deepEqual(focusOf(cp), keep, 'правка форматирования ИНН отчёт не трогает')
    upd(`kpp = ' ' || substr(kpp, 1, 3) || chr(160) || substr(kpp, 4) || chr(12288) || E'\\t'`)
    assert.deepEqual(focusOf(cp), keep, 'правка форматирования КПП отчёт не трогает')
    upd(`inn = inn, kpp = kpp`)
    upd(`name = 'ООО «Тест-Фокус» (новое)', notes = 'заметка', website = 'https://example.invalid'`)
    assert.deepEqual(focusOf(cp), keep, 'прочие поля и повторная запись тех же значений отчёт не трогают')
    // Смена КПП: отчёт и даты — в NULL, ОГРН и полное наименование остаются.
    upd(`kpp = '770201002'`)
    assert.deepEqual(focusOf(cp), { ...EMPTY, ogrn, full_name: 'Полное имя А' })
    // Смена ИНН: всё пять полей — в NULL, дата изменения карточки обновляется (второй BEFORE-триггер работает).
    refill()
    const stamp = card(cp).updated_at
    upd(`inn = ${lit(inn10('770200202'))}`)
    assert.deepEqual(focusOf(cp), EMPTY)
    assert.equal(sql(`select updated_at > ${lit(stamp)}::timestamptz from public.counterparties where id = ${lit(cp)}`), 't')
    // ИНН → NULL и NULL → ИНН; пустая строка и NULL равны.
    refill()
    upd(`inn = NULL`)
    assert.deepEqual(focusOf(cp), EMPTY)
    upd(`inn = ${lit(inn)}`)
    assert.deepEqual(focusOf(cp), EMPTY)
    // Построчно: в одном операторе очищается только строка со сменой ИНН.
    const other = seed.counterparty({ inn: inn10('770200203'), kpp: '770201003' })
    refill()
    seed.reported(other, { ogrn: ogrn13('102770000005'), fullName: 'Полное имя Б' })
    internal(`UPDATE public.counterparties SET inn = CASE WHEN id = ${lit(cp)} THEN ${lit(inn10('770200204'))} ELSE inn END WHERE id IN (${lit(cp)}, ${lit(other)})`)
    assert.deepEqual(focusOf(cp), EMPTY)
    assert.deepEqual(focusOf(other), FULL(ogrn13('102770000005'), 'Полное имя Б'))
    // Ловушка для записи отчёта: UPDATE, который меняет ИНН (или КПП) и пишет отчёт, получит пустой отчёт — триггер обнуляет записанное.
    // Воркер пишет отчёт отдельным UPDATE, без смены ИНН и КПП.
    const trap = seed.counterparty({ inn: inn10('770200205'), kpp: '770201005' })
    internal(`UPDATE public.counterparties SET inn = ${lit(inn10('770200206'))}, ogrn = ${lit(ogrn13('102770000011'))}, full_name = 'Полное имя В',
      focus_data = ${jlit(report('метка'))}, focus_report_date = '2026-12-01', focus_imported_at = now() WHERE id = ${lit(trap)}`)
    assert.deepEqual(focusOf(trap), EMPTY, 'записанное вместе со сменой ИНН обнулено')
    internal(`UPDATE public.counterparties SET kpp = '770201006', focus_data = ${jlit(report('метка'))}, focus_report_date = '2026-12-01',
      focus_imported_at = now() WHERE id = ${lit(trap)}`)
    assert.deepEqual(focusOf(trap), EMPTY, 'то же при смене КПП')
    seed.reported(trap, { ogrn: ogrn13('102770000011'), fullName: 'Полное имя В' })
    assert.deepEqual(focusOf(trap), FULL(ogrn13('102770000011'), 'Полное имя В'), 'отдельный UPDATE без смены ИНН и КПП — отчёт записан')
  })

  it('«Обмен справочников»: смена ИНН и КПП очищает отчёт в той же записи, прочие правки — нет; новые поля обмен не пишет', () => {
    const inn = inn10('770200301')
    const ogrn = ogrn13('102770000006')
    const cp = seed.counterparty({ name: 'ООО «Тест-Обмен»', inn, kpp: '770201001' })
    const expectOf = (id) => internalJson(`select jsonb_build_object('name', t.name, 'inn', t.inn, 'kpp', t.kpp, 'legal_address', t.legal_address,
      'actual_address', t.actual_address, 'website', t.website, 'department', t.department, 'work_type', t.work_type, 'status', t.status,
      'vat_rate', t.vat_rate, 'vat_exempt', t.vat_exempt, 'notes', t.notes) from public.counterparties t where t.id = ${lit(id)}`)
    const upd = (id, values) => ({ op: 'update', id, values, expect: expectOf(id) })
    const exchange = (rows) => `select public.ref_exchange_apply('counterparties', ${jlit({ name: 'справочник.xlsx', rows_total: rows.length, excluded: 0 })}, ${jlit(rows)})`
    const apply = (rows) => asUserJson(S.admin, exchange(rows))
    const refill = () => seed.reported(cp, { ogrn, fullName: 'Полное имя обмена' })
    const keep = FULL(ogrn, 'Полное имя обмена')
    refill()
    assert.equal(apply([upd(cp, { name: 'ООО «Тест-Обмен» новое' })]).updated, 1)
    assert.deepEqual(focusOf(cp), keep, 'правка наименования отчёт не трогает')
    assert.equal(apply([upd(cp, { kpp: '770201005' })]).updated, 1)
    assert.deepEqual(focusOf(cp), { ...EMPTY, ogrn, full_name: 'Полное имя обмена' }, 'смена КПП: отчёт и даты очищены, ОГРН и полное наименование на месте')
    refill()
    const imp = apply([upd(cp, { inn: inn10('770200302') })])
    assert.equal(imp.updated, 1)
    assert.deepEqual(focusOf(cp), EMPTY, 'смена ИНН: очищены все пять полей')
    // Отмена загрузки возвращает ИНН, очищенный отчёт не восстанавливает (он относился к прежнему написанию данных до правки).
    assert.equal(asUserJson(S.admin, `select public.ref_exchange_revert(${lit(imp.import_id)})`).ok, true)
    assert.equal(card(cp).inn, inn)
    assert.deepEqual(focusOf(cp), EMPTY)
    // Обмен новые поля не знает: ни обновление, ни добавление.
    for (const col of FOCUS_COLUMNS) {
      const value = col === 'focus_data' ? report('метка') : col === 'focus_report_date' ? '2026-12-01' : col === 'focus_imported_at' ? '2026-12-01T10:00:00Z' : 'значение'
      const e1 = asUserErr(S.admin, exchange([upd(cp, { [col]: value })]))
      assert.match(e1.message, new RegExp(`ref_exchange_row: 1: неизвестное поле «${col}»`), col)
      const e2 = asUserErr(S.admin, exchange([{ op: 'insert', values: { name: 'ООО «Тест-Обмен-Новый»', [col]: value } }]))
      assert.match(e2.message, new RegExp(`неизвестное поле «${col}»`), col)
    }
    const added = apply([{ op: 'insert', values: { name: 'ООО «Тест-Обмен-Добавлен»', inn: inn10('770200303'), kpp: '770201003' } }])
    assert.equal(added.added, 1)
    const created = internalJson(`select to_jsonb(c) from public.counterparties c where c.name = 'ООО «Тест-Обмен-Добавлен»'`)
    for (const col of FOCUS_COLUMNS) assert.equal(created[col], null, `в добавленной обменом карточке ${col} пусто`)
    // Снимки загрузок хранят только отслеживаемые столбцы вида.
    assert.equal(sql(`select count(*) from osp_private.ref_exchange_rows r where r.kind = 'counterparties'
      and (r.after ?| array['ogrn', 'full_name', 'focus_data', 'focus_report_date', 'focus_imported_at'] or coalesce(r.before ?| array['ogrn', 'full_name', 'focus_data'], false))`), '0')
  })

  it('журнал базы: значения новых полей в нём не хранятся, но записи о смене есть и называют столбцы; штатные поля и другие таблицы — как прежде', () => {
    const marks = ['МЕТКА-ИМПОРТ-1', 'МЕТКА-ИМПОРТ-2', 'МЕТКА-ПОЛНОЕ-1', 'МЕТКА-ПОЛНОЕ-2', 'МЕТКА-ВСТАВКА', 'МЕТКА-УДАЛЕНИЕ', 'МЕТКА-СМЕШАННАЯ']
    const HIDDEN = [...FOCUS_COLUMNS].sort()
    const cp = seed.counterparty({ name: 'ООО «Тест-Журнал»', inn: inn10('770300001'), kpp: '770301001', notes: 'первая заметка' })
    // Два «импорта» подряд — UPDATE полей отчёта, как у воркера: каждый оставляет запись с именами столбцов, без значений.
    seed.reported(cp, { mark: marks[0], ogrn: ogrn13('102770000003'), fullName: marks[2] })
    seed.reported(cp, { mark: marks[1], ogrn: ogrn13('102770000004'), fullName: marks[3], date: '2026-12-02' })
    assert.deepEqual(auditOf(cp).map((e) => e.op), ['INSERT', 'UPDATE', 'UPDATE'])
    assert.deepEqual(auditOf(cp)[1].changes, { _hidden_columns: HIDDEN }, 'первый импорт: только имена пяти столбцов')
    assert.deepEqual(auditOf(cp)[2].changes, { _hidden_columns: HIDDEN }, 'второй импорт: то же')
    // Штатное поле — как прежде; штатное вместе со скрытым — оба вида в одной записи; повтор тех же значений записи не оставляет.
    internal(`UPDATE public.counterparties SET notes = 'вторая заметка' WHERE id = ${lit(cp)}`)
    internal(`UPDATE public.counterparties SET notes = 'третья заметка', ogrn = ${lit(ogrn13('102770000010'))} WHERE id = ${lit(cp)}`)
    internal(`UPDATE public.counterparties SET ogrn = ogrn, focus_data = focus_data, updated_at = now() WHERE id = ${lit(cp)}`)
    seed.reported(cp, { mark: marks[0], ogrn: ogrn13('102770000003'), fullName: marks[2], date: '2026-12-03' })
    internal(`UPDATE public.counterparties SET inn = ${lit(inn10('770300002'))} WHERE id = ${lit(cp)}`)
    assert.deepEqual(focusOf(cp), EMPTY)
    internal(`DELETE FROM public.counterparties WHERE id = ${lit(cp)}`)
    const entries = auditOf(cp)
    assert.deepEqual(entries.map((e) => e.op), ['INSERT', 'UPDATE', 'UPDATE', 'UPDATE', 'UPDATE', 'UPDATE', 'UPDATE', 'DELETE'])
    assert.deepEqual(entries[3].changes, { notes: ['первая заметка', 'вторая заметка'] })
    assert.deepEqual(entries[4].changes, { notes: ['вторая заметка', 'третья заметка'], _hidden_columns: ['ogrn'] })
    assert.deepEqual(entries[5].changes, { _hidden_columns: HIDDEN }, 'третий импорт после правок — снова только имена')
    assert.deepEqual(entries[6].changes, { inn: [inn10('770300001'), inn10('770300002')], _hidden_columns: HIDDEN },
      'смена ИНН: ИНН со значениями, очищенный отчёт — именами столбцов')
    for (const e of [entries[0], entries[7]]) {
      assert.equal(e.changes.name, 'ООО «Тест-Журнал»')
      assert.equal('_hidden_columns' in e.changes, false, `${e.op}: у карточки без отчёта списка скрытых столбцов нет`)
      for (const col of FOCUS_COLUMNS) assert.equal(col in e.changes, false, `${e.op}: ${col} в журнале`)
    }
    // Вставка и удаление строки с заполненным отчётом: значения не попадают, имена заполненных столбцов — да.
    const full = newId('cp')
    internal(`INSERT INTO public.counterparties (id, name, inn, ogrn, full_name, focus_data, focus_report_date, focus_imported_at)
      VALUES (${lit(full)}, 'ООО «Тест-Журнал-2»', ${lit(inn10('770300003'))}, ${lit(ogrn13('102770000007'))}, ${lit(marks[4])},
              ${jlit(report(marks[4]))}, '2026-12-01', now())`)
    assert.equal(focusOf(full).data, true)
    internal(`UPDATE public.counterparties SET full_name = ${lit(marks[5])}, focus_data = ${jlit(report(marks[5]))} WHERE id = ${lit(full)}`)
    internal(`UPDATE public.counterparties SET full_name = NULL, focus_data = NULL, focus_report_date = NULL, focus_imported_at = NULL WHERE id = ${lit(full)}`)
    internal(`UPDATE public.counterparties SET ogrn = ${lit(marks[6])}, full_name = ${lit(marks[6])}, focus_data = ${jlit(report(marks[6]))},
      focus_report_date = '2026-12-02', focus_imported_at = now() WHERE id = ${lit(full)}`)
    internal(`DELETE FROM public.counterparties WHERE id = ${lit(full)}`)
    const fullEntries = auditOf(full)
    assert.deepEqual(fullEntries.map((e) => e.op), ['INSERT', 'UPDATE', 'UPDATE', 'UPDATE', 'DELETE'])
    assert.deepEqual(fullEntries[0].changes._hidden_columns, HIDDEN, 'вставка: заполнены все пять')
    assert.deepEqual(fullEntries[1].changes, { _hidden_columns: ['focus_data', 'full_name'] }, 'изменились только два из пяти')
    assert.deepEqual(fullEntries[2].changes, { _hidden_columns: ['focus_data', 'focus_imported_at', 'focus_report_date', 'full_name'] }, 'очистка — тоже изменение')
    assert.deepEqual(fullEntries[3].changes, { _hidden_columns: HIDDEN })
    assert.deepEqual(fullEntries[4].changes._hidden_columns, HIDDEN, 'удаление: заполнены все пять')
    for (const e of fullEntries) {
      for (const col of FOCUS_COLUMNS) assert.equal(col in e.changes, false, `${e.op}: ${col} как ключ`)
    }
    // Ни значений, ни меток в журнале базы и в журнале карточки; в списках имён — только пять названных столбцов.
    for (const table of ['osp_private.data_audit_log', 'public.counterparty_audit_log']) {
      const text = sql(`select coalesce(string_agg(to_jsonb(l)::text, E'\\n'), '') from ${table} l`)
      for (const m of marks) assert.equal(text.includes(m), false, `${table}: метка ${m}`)
    }
    assert.equal(sql(`select count(*) from osp_private.data_audit_log where table_name = 'counterparties'
      and (changes ?| array['ogrn', 'full_name', 'focus_data', 'focus_report_date', 'focus_imported_at'])`), '0')
    assert.equal(sql(`select count(*) from osp_private.data_audit_log l where l.table_name = 'counterparties' and l.changes ? '_hidden_columns'
      and (jsonb_typeof(l.changes -> '_hidden_columns') <> 'array' or exists (select 1 from jsonb_array_elements(l.changes -> '_hidden_columns') e
           where jsonb_typeof(e) <> 'string' or (e #>> '{}') <> all (array['ogrn', 'full_name', 'focus_data', 'focus_report_date', 'focus_imported_at'])))`), '0')
    // Список исключений — аргумент триггера: без него функция пишет как прежде, с ним скрывает значения только названного столбца.
    internal(`CREATE TABLE public.cf_audit_probe (id uuid PRIMARY KEY, secret text, note text);
      CREATE TABLE public.cf_audit_probe_hidden (id uuid PRIMARY KEY, secret text, note text);
      CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.cf_audit_probe
        FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row();
      CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.cf_audit_probe_hidden
        FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row('secret')`)
    const pid = newId('pr')
    for (const t of ['cf_audit_probe', 'cf_audit_probe_hidden']) {
      internal(`INSERT INTO public.${t} (id, secret, note) VALUES (${lit(pid)}, 'СЕКРЕТ-1', 'заметка')`)
      internal(`UPDATE public.${t} SET secret = 'СЕКРЕТ-2' WHERE id = ${lit(pid)}`)
      internal(`UPDATE public.${t} SET note = 'другая' WHERE id = ${lit(pid)}`)
      internal(`UPDATE public.${t} SET note = note WHERE id = ${lit(pid)}`)
      internal(`DELETE FROM public.${t} WHERE id = ${lit(pid)}`)
    }
    const probe = (t) => internalJson(`select coalesce(jsonb_agg(jsonb_build_object('op', op, 'changes', changes) order by id), '[]'::jsonb)
      from osp_private.data_audit_log where table_name = '${t}' and row_id = ${lit(pid)}`)
    const plain = probe('cf_audit_probe')
    assert.deepEqual(plain.map((e) => e.op), ['INSERT', 'UPDATE', 'UPDATE', 'DELETE'], 'без аргументов — как прежде, пустое обновление не пишется')
    assert.deepEqual(plain[1].changes, { secret: ['СЕКРЕТ-1', 'СЕКРЕТ-2'] })
    assert.equal(plain[0].changes.secret, 'СЕКРЕТ-1')
    assert.equal(JSON.stringify(plain).includes('_hidden_columns'), false)
    const hidden = probe('cf_audit_probe_hidden')
    assert.deepEqual(hidden.map((e) => e.op), ['INSERT', 'UPDATE', 'UPDATE', 'DELETE'])
    assert.deepEqual(hidden[0].changes._hidden_columns, ['secret'])
    assert.deepEqual(hidden[1].changes, { _hidden_columns: ['secret'] }, 'правка только скрытого столбца — запись с именем, без значений')
    assert.deepEqual(hidden[2].changes, { note: ['заметка', 'другая'] })
    assert.deepEqual(hidden[3].changes._hidden_columns, ['secret'])
    for (const e of [hidden[0], hidden[3]]) assert.equal('secret' in e.changes, false)
    assert.equal(JSON.stringify(hidden).includes('СЕКРЕТ'), false)
    internal(`DROP TABLE public.cf_audit_probe; DROP TABLE public.cf_audit_probe_hidden`)
    // Единственный путь копирования строки контрагента целиком в базе — журнал базы (триггеры таблицы).
    assert.equal(sql(`select string_agg(p.proname, ',' order by p.proname) from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'public.counterparties'::regclass and not t.tgisinternal and (p.prosrc like '%to_jsonb(NEW)%' or p.prosrc like '%to_jsonb(OLD)%' or p.prosrc ~* 'row_to_json')`),
      'data_audit_row')
  })

  it('индекс списка внешнего API: порядок (name, id) у неудалённых карточек читается по новому индексу', () => {
    const plan = sql(`SET enable_seqscan = off;\nSET enable_bitmapscan = off;
      EXPLAIN (COSTS OFF) SELECT id, name FROM public.counterparties WHERE deleted_at IS NULL
        AND (name, id) > ('А', '00000000-0000-0000-0000-000000000000') ORDER BY name, id LIMIT 100`)
    assert.match(plan, /idx_counterparties_active_name_id/, plan)
    assert.doesNotMatch(plan, /Sort/, plan)
  })

  it('таблица заданий: ограничения, ключ повтора, каскад от ключа API', () => {
    S.rateKey = seed.key(['kp'], { name: 'Ключ расценок' })
    S.rateKey2 = seed.key(['supply'], { name: 'Ключ расценок 2' })
    // Файл из четырёх байт и его размер; конечное задание — без файла, с временем завершения и сроком хранения.
    const job = (o = {}) => {
      const d = { api_key_id: lit(S.rateKey), report_date: `'2026-12-01'`, file_name: `'тест.xlsx'`, file_sha256: lit(sha('тест')),
        file_size: '4', file_bytes: `decode('504b0304', 'hex')`, ...o }
      const cols = Object.keys(d)
      return `INSERT INTO osp_private.counterparty_focus_import_jobs (${cols.join(', ')}) VALUES (${cols.map((c) => d[c]).join(', ')}) RETURNING id`
    }
    const ok = (o) => internal(job(o)).split('\n').filter(Boolean).at(-1)
    const bad = (o, name, code = '23514') => failsWith(job(o), new RegExp(`${code}.*${name}`))
    const queued = ok()
    assert.deepEqual(internalJson(`select jsonb_build_object('status', status, 'attempts', attempts, 'max', max_attempts, 'bytes', file_bytes is not null,
      'nb', not_before <= now(), 'lease', lease_token) from osp_private.counterparty_focus_import_jobs where id = ${lit(queued)}`),
      { status: 'queued', attempts: 0, max: 3, bytes: true, nb: true, lease: null })
    const token = newId('lease')
    const keep = `now() + interval '30 days'`
    const done = { finished_at: 'now()', file_bytes: 'NULL', retain_until: keep }
    const failed = { status: `'failed'`, error_code: `'file_invalid'`, ...done }
    bad({ status: `'paused'` }, 'status_check')
    // Конечный статус: без файла, с временем завершения.
    bad({ status: `'succeeded'`, finished_at: 'now()', result: `'{}'::jsonb`, retain_until: keep }, 'terminal_check')
    bad({ ...failed, finished_at: 'NULL' }, 'terminal_check')
    bad({ ...failed, file_bytes: `decode('504b0304', 'hex')` }, 'terminal_check')
    // running — с токеном и сроком захвата.
    bad({ status: `'running'`, lease_expires_at: `now() + interval '5 minutes'` }, 'running_check')
    bad({ status: `'running'`, lease_token: lit(token) }, 'running_check')
    // succeeded — с итогом; конечные — со сроком хранения; failed — с кодом ошибки.
    bad({ status: `'succeeded'`, ...done }, 'result_check')
    bad({ status: `'succeeded'`, ...done, result: `'{}'::jsonb`, retain_until: 'NULL' }, 'retain_check')
    bad({ ...failed, retain_until: 'NULL' }, 'retain_check')
    bad({ ...failed, error_code: 'NULL' }, 'failed_check')
    // Ожидающее и выполняющееся — с файлом, размер которого записан.
    bad({ file_bytes: 'NULL' }, 'file_check')
    bad({ file_size: '5' }, 'file_check')
    bad({ status: `'running'`, lease_token: lit(token), lease_expires_at: `now() + interval '5 minutes'`, file_bytes: 'NULL' }, 'file_check')
    bad({ file_sha256: lit(sha('тест').toUpperCase()) }, 'sha256_check')
    bad({ file_sha256: lit(sha('тест').slice(1)) }, 'sha256_check')
    bad({ file_sha256: lit(`${sha('тест').slice(1)}z`) }, 'sha256_check')
    bad({ file_size: '0', file_bytes: `decode('', 'hex')` }, 'size_check')
    bad({ ...failed, file_size: '-5' }, 'size_check')
    bad({ attempts: '-1' }, 'attempts_check')
    bad({ attempts: '4' }, 'attempts_check')
    bad({ attempts: '2', max_attempts: '1' }, 'attempts_check')
    bad({ attempts: '0', max_attempts: '0' }, 'max_attempts_check')
    bad({ api_key_id: lit(newId('key')) }, 'api_key_id_fkey', '23503')
    ok({ status: `'running'`, lease_token: lit(token), lease_expires_at: `now() + interval '5 minutes'`, attempts: '1' })
    ok({ status: `'succeeded'`, result: `'{"updated": 0}'::jsonb`, ...done })
    ok({ ...failed })
    ok({ attempts: '3', max_attempts: '3' })
    // Ключ повтора — только с отпечатком запроса и непустой, не длиннее 200 знаков.
    const fp = lit(sha('тело'))
    bad({ idempotency_key: lit('idem-0') }, 'idempotency_check')
    bad({ idempotency_key: lit(''), request_fingerprint: fp }, 'idempotency_check')
    bad({ idempotency_key: lit('к'.repeat(201)), request_fingerprint: fp }, 'idempotency_check')
    ok({ idempotency_key: lit('к'.repeat(200)), request_fingerprint: fp })
    // Ключ повтора: уникален у одного ключа API, у другого — свободен; без ключа повторов сколько угодно.
    ok({ idempotency_key: lit('idem-1'), request_fingerprint: fp })
    failsWith(job({ idempotency_key: lit('idem-1'), request_fingerprint: fp }), /23505.*counterparty_focus_import_jobs_idem_idx/)
    ok({ idempotency_key: lit('idem-1'), request_fingerprint: fp, api_key_id: lit(S.rateKey2) })
    ok({ idempotency_key: lit('idem-2'), request_fingerprint: fp })
    ok({ idempotency_key: 'NULL' })
    ok({ idempotency_key: 'NULL' })
    // Ключ API удаляется — задания уходят вместе с ним.
    const gone = seed.key(['larix'], { name: 'Ключ на удаление' })
    ok({ api_key_id: lit(gone) })
    assert.equal(sql(`select count(*) from osp_private.counterparty_focus_import_jobs where api_key_id = ${lit(gone)}`), '1')
    internal(`DELETE FROM osp_private.api_keys WHERE id = ${lit(gone)}`)
    assert.equal(sql(`select count(*) from osp_private.counterparty_focus_import_jobs where api_key_id = ${lit(gone)}`), '0')
  })

  it('таблица заданий закрыта: правила по строкам действуют и на владельца, без служебного пропуска строк нет, выдач нет', () => {
    sql(`CREATE ROLE cf_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE cf_probe NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, osp_private, auth TO cf_owner, cf_probe;
      ALTER TABLE osp_private.counterparty_focus_import_jobs OWNER TO cf_owner`)
    try {
      const count = (app, role) => must(txn(app, null, 'select count(*) from osp_private.counterparty_focus_import_jobs', role)).join('')
      const total = sql('select count(*) from osp_private.counterparty_focus_import_jobs')
      assert.ok(Number(total) > 0)
      assert.equal(count('osp-api', 'cf_owner'), '0', 'владелец без пропуска не видит ни строки')
      assert.equal(count('osp:internal', 'cf_owner'), total, 'со служебным пропуском строки видны')
      const insert = `INSERT INTO osp_private.counterparty_focus_import_jobs (api_key_id, report_date, file_name, file_sha256, file_size, file_bytes)
        VALUES (${lit(S.rateKey)}, '2026-12-01', 'владелец.xlsx', ${lit(sha('владелец'))}, 1, decode('00', 'hex'))`
      failsWith(insert, /42501.*row-level security/, { app: 'osp-api', role: 'cf_owner' })
      must(txn('osp:internal', null, insert, 'cf_owner'))
      // Роль без выдач (в том числе из ролей портала) таблицу не читает и не пишет.
      failsWith('select count(*) from osp_private.counterparty_focus_import_jobs', /42501.*permission denied/, { app: 'osp:internal', role: 'cf_probe' })
      failsWith(insert, /42501.*permission denied/, { app: 'osp:internal', role: 'cf_probe' })
    } finally {
      sql('ALTER TABLE osp_private.counterparty_focus_import_jobs OWNER TO postgres')
    }
    assert.equal(sql(`select relacl is null and relrowsecurity and relforcerowsecurity from pg_class where oid = 'osp_private.counterparty_focus_import_jobs'::regclass`), 't')
    assert.equal(sql(`select count(*) from pg_policy where polrelid = 'osp_private.counterparty_focus_import_jobs'::regclass`), '1')
    assert.equal(sql(`select has_table_privilege('authenticated', 'osp_private.counterparty_focus_import_jobs', 'SELECT')
      or has_table_privilege('anon', 'osp_private.counterparty_focus_import_jobs', 'SELECT')`), 'f')
  })

  // ── 20270331 ────────────────────────────────────────────────────────────────────────────────────────
  it('20270331: накат; проверки — только OK (и прежние проверки ключей тоже); повтор безопасен', () => {
    psqlAt(db.port, null, { file: F.keys })
    for (const searchPath of ['public', '"$user", public', 'osp_private, public']) {
      const out = must(`SET search_path = ${searchPath};\nSET application_name = 'osp:internal';\n${read(F.keysCheck)}`).join('\n')
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(oks(out), 4, out)
    }
    assert.equal(oks(fileOut(F.keysBackup)), 4)
    const once = defs()
    psqlAt(db.port, null, { file: F.keys })
    assert.deepEqual(defs(), once)
    for (const prior of ['20261111_api_keys', '20270320_estimat_api_key_scope', '20270327_api_keys_doc_review']) {
      const out = must(`SET application_name = 'osp:internal';\n${read(file('migration', 'yandex', `${prior}.check.sql`))}`).join('\n')
      assert.doesNotMatch(out, /^FAIL/m, `${prior}: ${out}`)
    }
    assert.notEqual(once.scopesCheck, S.before.scopesCheck)
    assert.match(once.scopesCheck, /counterparties_read.*counterparties_focus_read.*counterparties_focus_import/s)
  })

  it('семейство «Контрагенты»: любое непустое подмножество трёх прав у ключа портала; смешение, другие права и source = env — отказ', () => {
    const subsets = []
    for (let m = 1; m < 8; m++) subsets.push(SCOPES.filter((_, i) => m & (1 << i)))
    for (const s of subsets) assert.ok(seed.key(s, { name: `Контрагенты ${s.length}` }), s.join('+'))
    const bad = (scopes, source = 'portal') => failsWith(`INSERT INTO osp_private.api_keys (name, key_prefix, key_hash, scopes, source)
      VALUES ('Отказ', 'osp_bad', ${lit(sha(newId('k')))}, ARRAY[${scopes.map(lit).join(', ')}]::text[], ${lit(source)})`, /23514.*api_keys_scopes_check/)
    for (const mix of ['kp', 'supply', 'larix', 'estimat', 'doc_review']) {
      bad([SCOPES[0], mix])
      bad([...SCOPES, mix])
    }
    bad([])
    bad(['counterparties_admin'])
    bad([SCOPES[0], 'counterparties_write'])
    bad(['counterparties'])
    for (const s of subsets) bad(s, 'env')
    // Прежние семейства — как были.
    for (const s of [['kp'], ['kp', 'supply', 'larix'], ['larix']]) assert.ok(seed.key(s, { name: 'Расценки' }))
    assert.ok(seed.key(['kp'], { source: 'env', name: 'Из настроек' }))
    assert.ok(seed.key(['estimat'], { name: 'EstiMat' }))
    assert.ok(seed.key(['doc_review'], { name: 'Заявки' }))
    bad(['estimat'], 'env')
    bad(['doc_review'], 'env')
    bad(['estimat', 'doc_review'])
  })

  it('смена права внутри семейства разрешена, смена семейства при UPDATE OF scopes — нет', () => {
    const setScopes = (id, scopes) => `UPDATE osp_private.api_keys SET scopes = ARRAY[${scopes.map(lit).join(', ')}]::text[] WHERE id = ${lit(id)}`
    const family = /23514.*(api_keys_scope_family|Тип ключа API нельзя менять)/
    const cp = seed.key([SCOPES[0]], { name: 'Контрагенты для смены' })
    must(txn('osp:internal', null, setScopes(cp, [SCOPES[0], SCOPES[1]])))
    must(txn('osp:internal', null, setScopes(cp, [SCOPES[2]])))
    must(txn('osp:internal', null, setScopes(cp, SCOPES)))
    for (const to of [['kp'], ['kp', 'supply'], ['estimat'], ['doc_review'], [SCOPES[0], 'kp'], []]) failsWith(setScopes(cp, to), family)
    assert.equal(sql(`select scopes::text from osp_private.api_keys where id = ${lit(cp)}`), `{${SCOPES.join(',')}}`)
    const rates = seed.key(['kp'], { name: 'Расценки для смены' })
    must(txn('osp:internal', null, setScopes(rates, ['kp', 'supply'])))
    for (const to of [[SCOPES[0]], SCOPES, ['estimat'], ['doc_review']]) failsWith(setScopes(rates, to), family)
    for (const kind of ['estimat', 'doc_review']) {
      const id = seed.key([kind], { name: `Вид ${kind}` })
      for (const to of [[SCOPES[0]], ['kp'], kind === 'estimat' ? ['doc_review'] : ['estimat']]) failsWith(setScopes(id, to), family)
    }
    // Источник у выданного ключа «Контрагенты» не меняется на env (иначе право осталось бы у ключа из настроек).
    failsWith(`UPDATE osp_private.api_keys SET source = 'env' WHERE id = ${lit(cp)}`, /23514.*api_keys_scopes_check/)
  })

  // ── Откаты ──────────────────────────────────────────────────────────────────────────────────────────
  it('откат 20270331: пока есть ключ «Контрагенты» (в том числе отозванный и удалённый) или журнал их вызовов — отказ; потом — прежнее состояние', () => {
    const rollback = () => run(read(F.keysRollback))
    const refused = (re) => assert.match(errOf(rollback()).message, re)
    // Ключи «Контрагенты» из прежних сценариев убираем жёстко, затем проверяем каждый вид данных отдельно.
    const dropFamily = () => internal(`DELETE FROM osp_private.api_keys WHERE scopes && ARRAY[${SCOPES.map(lit).join(', ')}]::text[]`)
    refused(/Откат запрещён: существуют метаданные ключей «Контрагенты»/)
    dropFamily()
    const cp = seed.key([SCOPES[1]], { name: 'Контрагенты на откат' })
    refused(/Откат запрещён: существуют метаданные ключей «Контрагенты»/)
    internal(`UPDATE osp_private.api_keys SET revoked_at = now(), revoke_reason = 'тест' WHERE id = ${lit(cp)}`)
    refused(/Откат запрещён: существуют метаданные ключей/)
    internal(`UPDATE osp_private.api_keys SET deleted_at = now() WHERE id = ${lit(cp)}`)
    refused(/Откат запрещён: существуют метаданные ключей/)
    dropFamily()
    // Журнал вызовов с ресурсом «Контрагентов» у ключа другого вида.
    internal(`INSERT INTO osp_private.api_key_calls (key_id, resource, status) VALUES (${lit(S.rateKey)}, 'counterparties_focus_read', 200)`)
    refused(/Откат запрещён: существует журнал вызовов API «Контрагенты»/)
    internal(`DELETE FROM osp_private.api_key_calls WHERE resource LIKE 'counterparties%'`)
    // Прежний вид ключей откат не мешает: ключи расценок, EstiMat и заявок остаются.
    assert.ok(Number(sql(`select count(*) from osp_private.api_keys`)) > 3)
    must(read(F.keysRollback))
    const after = defs()
    assert.equal(after.scopesCheck, S.before.scopesCheck, 'ограничение прав ключей — как в 20270327')
    assert.equal(after.guard, S.before.guard, 'триггерная функция семейств — как в 20270327')
    assert.equal(after.guardTrigger, S.before.guardTrigger)
    assert.match(fileOut(F.keysCheck), /^FAIL /m)
    assert.doesNotMatch(must(`SET application_name = 'osp:internal';\n${read(file('migration', 'yandex', '20270327_api_keys_doc_review.check.sql'))}`).join('\n'), /^FAIL/m)
    failsWith(`INSERT INTO osp_private.api_keys (name, key_prefix, key_hash, scopes, source)
      VALUES ('Отказ', 'osp_bad', ${lit(sha('после отката'))}, ARRAY['counterparties_read']::text[], 'portal')`, /23514.*api_keys_scopes_check/)
    assert.ok(seed.key(['estimat'], { name: 'EstiMat после отката' }))
  })

  it('откат 20270330: порядок, отказ при каждом виде данных отдельно; чистая схема — прежние определения; повторный накат после отката', () => {
    const rollback = () => run(read(F.focusRollback))
    const refused = (re) => assert.match(errOf(rollback()).message, re)
    const wipe = () => internal(`UPDATE public.counterparties SET focus_data = NULL, focus_report_date = NULL, focus_imported_at = NULL, ogrn = NULL, full_name = NULL;
      DELETE FROM osp_private.counterparty_focus_import_jobs`)
    // Порядок: ограничение ключей ещё допускает «Контрагентов» — сначала откат 20270331.
    wipe()
    psqlAt(db.port, null, { file: F.keys })
    refused(/сначала выполните откат 20270331_api_keys_counterparties/)
    // Ключ «Контрагенты» и журнал его вызовов останавливают и этот откат.
    const cpKey = seed.key([SCOPES[2]], { name: 'Контрагенты, импорт' })
    refused(/существуют метаданные ключей «Контрагенты»/)
    internal(`DELETE FROM osp_private.api_keys WHERE id = ${lit(cpKey)}`)
    internal(`INSERT INTO osp_private.api_key_calls (key_id, resource, status) VALUES (${lit(S.rateKey)}, 'counterparties', 200)`)
    refused(/существует журнал вызовов API «Контрагенты»/)
    internal(`DELETE FROM osp_private.api_key_calls WHERE resource LIKE 'counterparties%'`)
    must(read(F.keysRollback))
    // Данные: каждое поле карточки отдельно (в том числе у удалённой карточки), отчёт целиком, задание.
    const cp = seed.counterparty({ name: 'ООО «Тест-Откат»', inn: inn10('770400001') })
    const cleared = () => internal(`UPDATE public.counterparties SET focus_data = NULL, focus_report_date = NULL, focus_imported_at = NULL, ogrn = NULL, full_name = NULL`)
    const fill = {
      ogrn: `ogrn = ${lit(ogrn13('102770000008'))}`,
      full_name: `full_name = 'Полное имя'`,
      'focus_*': `focus_data = ${jlit(report('метка'))}, focus_report_date = '2026-12-01', focus_imported_at = now()`,
    }
    for (const assign of Object.values(fill)) {
      internal(`UPDATE public.counterparties SET ${assign} WHERE id = ${lit(cp)}`)
      refused(/Откат запрещён: у карточек контрагентов есть данные отчёта/)
      cleared()
    }
    internal(`UPDATE public.counterparties SET deleted_at = now(), ogrn = ${lit(ogrn13('102770000008'))} WHERE id = ${lit(cp)}`)
    refused(/Откат запрещён: у карточек контрагентов есть данные отчёта/)
    cleared()
    internal(`UPDATE public.counterparties SET deleted_at = NULL WHERE id = ${lit(cp)}`)
    internal(`INSERT INTO osp_private.counterparty_focus_import_jobs (api_key_id, report_date, file_name, file_sha256, file_size, file_bytes)
      VALUES (${lit(S.rateKey)}, '2026-12-01', 'откат.xlsx', ${lit(sha('откат'))}, 1, decode('00', 'hex'))`)
    refused(/Откат запрещён: в osp_private\.counterparty_focus_import_jobs есть задания импорта/)
    // Отказы ничего не изменили: поля, таблица и триггеры на месте.
    assert.equal(oks(fileOut(F.focusCheck)), 9)
    internal('DELETE FROM osp_private.counterparty_focus_import_jobs')
    // Чистая схема: откат проходит, определения — как до наката.
    must(read(F.focusRollback))
    const after = defs()
    assert.equal(after.audit, S.before.audit, 'функция журнала — как в 20270121')
    assert.equal(after.auditTriggers, S.before.auditTriggers, 'триггеры журнала шести таблиц — как в 20270121')
    assert.equal(sql(`select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.counterparties'::regclass and attnum > 0 and not attisdropped`),
      S.columnsBefore)
    assert.equal(sql(`select to_regclass('osp_private.counterparty_focus_import_jobs') is null
      and to_regprocedure('osp_private.counterparties_focus_invalidate()') is null
      and to_regclass('public.idx_counterparties_active_name_id') is null
      and not exists (select 1 from pg_trigger where tgname = 'counterparties_focus_invalidate')
      and not exists (select 1 from pg_constraint where conname = 'counterparties_focus_consistent')`), 't')
    assert.match(fileOut(F.focusCheck), /^FAIL /m)
    // Журнал снова пишет всю строку, как до миграции.
    const back = seed.counterparty({ name: 'ООО «Тест-После-Отката»', inn: inn10('770400002') })
    assert.equal(auditOf(back)[0].changes.inn, inn10('770400002'))
    // Повторный накат после отката и проверки.
    psqlAt(db.port, null, { file: F.focus })
    psqlAt(db.port, null, { file: F.keys })
    assert.equal(oks(fileOut(F.focusCheck)), 9)
    assert.equal(oks(fileOut(F.keysCheck)), 4)
    const again = seed.counterparty({ inn: inn10('770400003') })
    seed.reported(again)
    internal(`UPDATE public.counterparties SET inn = ${lit(inn10('770400004'))} WHERE id = ${lit(again)}`)
    assert.deepEqual(focusOf(again), EMPTY)
  })
})
